use std::{
    collections::{HashMap, HashSet, VecDeque},
    sync::{Arc, Mutex},
};

use serde_json::{Value, json};

use super::daemon_turn::{
    MAX_DAEMON_TOOL_PAYLOAD_BYTES, is_daemon_tool_result_step, is_terminal_step_status, push_event,
    set_tool_item_input,
};
use crate::conversation::antigravity::{
    clean_antigravity_tool_output, format_antigravity_tool_details,
};

pub(crate) struct PendingDaemonTool {
    pub id: String,
    pub item_type: String,
    pub name: String,
    pub input: Option<String>,
}

/// Tracks incremental byte cursors for in-progress Antigravity daemon steps so
/// `PLANNER_RESPONSE` thoughts, tool starts, and assistant replies stream live
/// on every poll tick rather than waiting for step completion.
#[derive(Default)]
pub(crate) struct StepStreamState {
    pub pending_tool_ids: VecDeque<PendingDaemonTool>,
    pub emitted_waiting: HashSet<u64>,
    thinking_sent: HashMap<u64, usize>,
    reply_sent: HashMap<u64, usize>,
    tools_started: HashSet<(u64, usize)>,
    completed_steps: HashSet<u64>,
}

fn next_delta_slice<'a>(full: &'a str, sent_bytes: &mut usize) -> Option<&'a str> {
    if full.is_empty() {
        return None;
    }
    let mut cursor = (*sent_bytes).min(full.len());
    while cursor > 0 && !full.is_char_boundary(cursor) {
        cursor -= 1;
    }
    if full.len() <= cursor {
        *sent_bytes = full.len();
        return None;
    }
    let slice = &full[cursor..];
    *sent_bytes = full.len();
    Some(slice)
}

pub(crate) fn flush_pending_tool_calls(
    session_id: &str,
    turn_id: &str,
    pending_tool_ids: &mut VecDeque<PendingDaemonTool>,
    failed: bool,
    events_queue: &Arc<Mutex<VecDeque<Value>>>,
) {
    let st_str = if failed { "failed" } else { "completed" };
    while let Some(tool) = pending_tool_ids.pop_front() {
        let mut item_json = json!({
            "id": tool.id,
            "type": tool.item_type,
            "name": tool.name,
            "tool": tool.name,
            "status": st_str,
            "output": "",
            "aggregatedOutput": "",
        });
        if let Some(inp) = tool.input {
            set_tool_item_input(&mut item_json, &tool.item_type, &inp);
        }
        push_event(
            events_queue,
            json!({
                "method": "item/completed",
                "params": {
                    "threadId": session_id,
                    "turnId": turn_id,
                    "itemId": tool.id,
                    "item": item_json
                }
            }),
        );
    }
}

fn emit_waiting_interaction(
    session_id: &str,
    cascade_id: &str,
    turn_id: &str,
    step_idx: u64,
    step: &Value,
    events_queue: &Arc<Mutex<VecDeque<Value>>>,
) {
    let Some(req) = step
        .get("requestedInteraction")
        .or_else(|| step.pointer("/metadata/requestedInteraction"))
    else {
        return;
    };
    if req.get("runCommand").is_some() {
        let cmd = req
            .pointer("/runCommand/commandLine")
            .or_else(|| req.pointer("/runCommand/proposedCommandLine"))
            .and_then(Value::as_str)
            .unwrap_or("执行终端命令");
        push_event(
            events_queue,
            json!({
                "id": format!("antigravity_daemon_req_{cascade_id}:{step_idx}:run_command"),
                "method": "item/commandExecution/requestApproval",
                "params": {
                    "threadId": session_id,
                    "turnId": turn_id,
                    "toolName": "run_command",
                    "command": cmd,
                    "availableDecisions": ["accept", "decline"]
                }
            }),
        );
    } else if let Some(ask) = req.get("askQuestion") {
        let prompt = ask
            .pointer("/questions/0/question")
            .or_else(|| ask.get("question"))
            .and_then(Value::as_str)
            .unwrap_or("Antigravity 请求确认选项");
        let options: Vec<Value> = ask
            .pointer("/questions/0/options")
            .and_then(Value::as_array)
            .map(|arr| {
                arr.iter()
                    .filter_map(|o| {
                        o.as_str()
                            .or_else(|| o.get("text").and_then(Value::as_str))
                            .map(|label| json!({ "label": label }))
                    })
                    .collect()
            })
            .unwrap_or_default();
        push_event(
            events_queue,
            json!({
                "id": format!("antigravity_daemon_req_{cascade_id}:{step_idx}:ask_question"),
                "method": "item/askUserQuestion",
                "params": {
                    "threadId": session_id,
                    "turnId": turn_id,
                    "prompt": prompt,
                    "options": options
                }
            }),
        );
    } else if req.get("permission").is_some() {
        let desc = req
            .pointer("/permission/message")
            .or_else(|| req.pointer("/permission/absolutePathUri"))
            .and_then(Value::as_str)
            .unwrap_or("需要授权访问受保护路径或工具");
        push_event(
            events_queue,
            json!({
                "id": format!("antigravity_daemon_req_{cascade_id}:{step_idx}:permission"),
                "method": "item/fileChange/requestApproval",
                "params": {
                    "threadId": session_id,
                    "turnId": turn_id,
                    "toolName": "Permission",
                    "reason": desc,
                    "availableDecisions": ["accept", "decline"]
                }
            }),
        );
    }
}

pub(crate) fn emit_step_events(
    session_id: &str,
    cascade_id: &str,
    turn_id: &str,
    step_idx: u64,
    step: &Value,
    state: &mut StepStreamState,
    events_queue: &Arc<Mutex<VecDeque<Value>>>,
) {
    if state.completed_steps.contains(&step_idx) {
        return;
    }
    let step_type = step.get("type").and_then(Value::as_str).unwrap_or_default();
    let status = step
        .get("status")
        .and_then(Value::as_str)
        .unwrap_or_default();

    // Surface waiting approvals / user questions to Remote Console & Mobile
    if status.contains("WAITING") && state.emitted_waiting.insert(step_idx) {
        emit_waiting_interaction(
            session_id,
            cascade_id,
            turn_id,
            step_idx,
            step,
            events_queue,
        );
    }

    let terminal = is_terminal_step_status(status);

    if step_type.ends_with("PLANNER_RESPONSE") {
        let pr = step.get("plannerResponse").unwrap_or(step);
        let (raw_thinking, raw_reply) =
            crate::conversation::antigravity::antigravity_planner_text(step);

        if let Some(thinking) = raw_thinking {
            let think_id = format!("agy_think_{step_idx}");
            let sent = state.thinking_sent.entry(step_idx).or_insert(0);
            if let Some(delta) = next_delta_slice(thinking, sent) {
                push_event(
                    events_queue,
                    json!({
                        "method": "item/reasoning/delta",
                        "params": {
                            "threadId": session_id,
                            "turnId": turn_id,
                            "itemId": think_id,
                            "delta": delta
                        }
                    }),
                );
            }
        }

        if let Some(calls) = pr
            .get("toolCalls")
            .or_else(|| pr.get("tool_calls"))
            .or_else(|| step.get("tool_calls"))
            .and_then(Value::as_array)
        {
            for (c_idx, tc) in calls.iter().enumerate() {
                if !state.tools_started.insert((step_idx, c_idx)) {
                    continue;
                }
                let name = tc
                    .get("name")
                    .or_else(|| tc.get("toolName"))
                    .or_else(|| tc.pointer("/function/name"))
                    .and_then(Value::as_str)
                    .unwrap_or("tool");
                let args = tc
                    .get("args")
                    .or_else(|| tc.get("parameters"))
                    .or_else(|| tc.get("arguments"))
                    .or_else(|| tc.pointer("/function/arguments"));
                let formatted = format_antigravity_tool_details(name, args);
                let tool_id = format!("agy_tool_{step_idx}_{c_idx}");
                let item_type = if matches!(name, "edit_file" | "write_file") {
                    "fileChange"
                } else if name == "run_command" {
                    "commandExecution"
                } else {
                    "toolCall"
                };
                let mut item_json = json!({
                    "id": tool_id,
                    "type": item_type,
                    "name": name,
                    "tool": name,
                    "status": "running",
                });
                set_tool_item_input(&mut item_json, item_type, &formatted);
                push_event(
                    events_queue,
                    json!({
                        "method": "item/started",
                        "params": {
                            "threadId": session_id,
                            "turnId": turn_id,
                            "itemId": tool_id,
                            "item": item_json
                        }
                    }),
                );
                state.pending_tool_ids.push_back(PendingDaemonTool {
                    id: tool_id,
                    item_type: item_type.to_owned(),
                    name: name.to_owned(),
                    input: (!formatted.is_empty()).then_some(formatted),
                });
            }
        }

        if let Some(reply) = raw_reply {
            let msg_id = format!("agy_msg_{step_idx}");
            let sent = state.reply_sent.entry(step_idx).or_insert(0);
            if let Some(delta) = next_delta_slice(reply, sent) {
                push_event(
                    events_queue,
                    json!({
                        "method": "item/agentMessage/delta",
                        "params": {
                            "threadId": session_id,
                            "turnId": turn_id,
                            "itemId": msg_id,
                            "delta": delta
                        }
                    }),
                );
            }
        }

        if terminal && state.completed_steps.insert(step_idx) {
            state.thinking_sent.remove(&step_idx);
            state.reply_sent.remove(&step_idx);
            if let Some(thinking) = raw_thinking.map(str::trim).filter(|s| !s.is_empty()) {
                let think_id = format!("agy_think_{step_idx}");
                push_event(
                    events_queue,
                    json!({
                        "method": "item/completed",
                        "params": {
                            "threadId": session_id,
                            "turnId": turn_id,
                            "itemId": think_id,
                            "item": {
                                "id": think_id,
                                "type": "reasoning",
                                "text": thinking
                            }
                        }
                    }),
                );
            }
            if let Some(reply) = raw_reply.map(str::trim).filter(|s| !s.is_empty()) {
                let msg_id = format!("agy_msg_{step_idx}");
                push_event(
                    events_queue,
                    json!({
                        "method": "item/completed",
                        "params": {
                            "threadId": session_id,
                            "turnId": turn_id,
                            "itemId": msg_id,
                            "item": {
                                "id": msg_id,
                                "type": "agentMessage",
                                "text": reply,
                                "status": "completed"
                            }
                        }
                    }),
                );
            }
        }
        return;
    }

    if !terminal || !state.completed_steps.insert(step_idx) {
        return;
    }

    if is_daemon_tool_result_step(step_type) && !state.pending_tool_ids.is_empty() {
        let raw_out = step
            .pointer("/generic/content")
            .or_else(|| step.pointer("/generic/output"))
            .or_else(|| step.pointer("/runCommand/output"))
            .or_else(|| step.pointer("/runCommand/stdout"))
            .or_else(|| step.pointer("/viewFile/content"))
            .or_else(|| step.get("content"))
            .and_then(Value::as_str)
            .unwrap_or_default();
        let (mut clean_out, failed) = clean_antigravity_tool_output(raw_out);
        crate::collectors::truncate_utf8_bytes(&mut clean_out, MAX_DAEMON_TOOL_PAYLOAD_BYTES);
        let status_upper = status.to_ascii_uppercase();
        let st_str = if failed
            || status_upper.contains("ERROR")
            || status_upper.contains("FAILED")
            || status_upper.contains("CANCELED")
            || status_upper.contains("CANCELLED")
            || status_upper.contains("ABORTED")
        {
            "failed"
        } else {
            "completed"
        };
        if let Some(tool) = state.pending_tool_ids.pop_front() {
            let mut item_json = json!({
                "id": tool.id,
                "type": tool.item_type,
                "name": tool.name,
                "tool": tool.name,
                "status": st_str,
                "output": clean_out,
                "aggregatedOutput": clean_out,
            });
            if let Some(inp) = tool.input {
                set_tool_item_input(&mut item_json, &tool.item_type, &inp);
            }
            push_event(
                events_queue,
                json!({
                    "method": "item/completed",
                    "params": {
                        "threadId": session_id,
                        "turnId": turn_id,
                        "itemId": tool.id,
                        "item": item_json
                    }
                }),
            );
        }
    }
}
