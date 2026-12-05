use std::{
    collections::VecDeque,
    path::Path,
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
    },
    thread,
    time::{Duration, Instant},
};

use serde_json::{Value, json};

#[cfg(test)]
pub(crate) use super::daemon_turn_stream::PendingDaemonTool;
pub(crate) use super::daemon_turn_stream::flush_pending_tool_calls;
use super::{
    AntigravityDaemonEndpoint, call_daemon_rpc, cancel_daemon_cascade,
    daemon_turn_stream::{StepStreamState, emit_step_events},
    discover_antigravity_homes, read_antigravity_transcript_metrics,
    resolve_antigravity_context_window, resolve_brain_session_transcript,
    send_daemon_cascade_message, start_daemon_cascade,
};
use crate::collectors::CollectorError;

const POLL_INTERVAL: Duration = Duration::from_millis(150);
const STARTUP_IDLE_GRACE: Duration = Duration::from_secs(4);
pub(crate) const MAX_DAEMON_TOOL_PAYLOAD_BYTES: usize = 65_536;
const MAX_PREFLIGHT_RPC_RETRIES: usize = 3;
const MAX_CONSECUTIVE_RPC_ERRORS: usize = 10;
const MAX_IDLE_STALL_POLLS: usize = 8;

pub struct DaemonTurnSpec<'a> {
    pub session_id: &'a str,
    pub raw_id: &'a str,
    pub turn_id: &'a str,
    pub cwd: Option<&'a Path>,
    pub text: &'a str,
    pub image_blocks: &'a [Value],
    pub model: Option<&'a str>,
    pub session_exists: Option<bool>,
    pub cancel: &'a AtomicBool,
    pub events_queue: &'a Arc<Mutex<VecDeque<Value>>>,
}

fn bounded_tool_text(text: &str) -> String {
    let mut out = text.to_owned();
    crate::collectors::truncate_utf8_bytes(&mut out, MAX_DAEMON_TOOL_PAYLOAD_BYTES);
    out
}

pub(crate) fn set_tool_item_input(item_json: &mut Value, item_type: &str, text: &str) {
    let bounded = bounded_tool_text(text);
    match item_type {
        "commandExecution" => item_json["command"] = json!(bounded),
        "fileChange" => {
            item_json["diff"] = json!(bounded);
            item_json["input"] = json!(bounded);
        }
        _ => item_json["input"] = json!(bounded),
    }
}

pub(crate) fn push_event(events_queue: &Arc<Mutex<VecDeque<Value>>>, evt: Value) {
    if let Ok(mut q) = events_queue.lock() {
        q.push_back(evt);
    }
}

pub(crate) fn is_rpc_not_found(err: &CollectorError) -> bool {
    match err {
        CollectorError::Protocol { code, message, .. } => {
            if code == "http_404" {
                return true;
            }
            let lower = message.to_ascii_lowercase();
            code == "http_400"
                && (lower.contains("not_found")
                    || lower.contains("not found")
                    || lower.contains("does not exist"))
        }
        _ => false,
    }
}

pub(crate) fn is_terminal_step_status(status: &str) -> bool {
    let upper = status.to_ascii_uppercase();
    upper.contains("DONE")
        || upper.contains("ERROR")
        || upper.contains("FAILED")
        || upper.contains("CANCELED")
        || upper.contains("CANCELLED")
        || upper.contains("SKIPPED")
        || upper.contains("ABORTED")
}

pub(crate) fn extract_daemon_error_step_message(step: &Value) -> Option<String> {
    let step_type = step.get("type").and_then(Value::as_str).unwrap_or_default();
    if !step_type.ends_with("ERROR_MESSAGE") {
        return None;
    }
    step.pointer("/errorMessage/error/shortError")
        .or_else(|| step.pointer("/errorMessage/error/userErrorMessage"))
        .or_else(|| step.pointer("/errorMessage/error/modelErrorMessage"))
        .or_else(|| step.pointer("/errorMessage/message"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
        .or_else(|| Some("Antigravity 执行中断".to_owned()))
}

pub(crate) fn is_terminal_cascade_status(status_upper: &str) -> bool {
    !status_upper.contains("WAITING")
        && !status_upper.contains("RUNNING")
        && matches!(
            status_upper.rsplit('_').next(),
            Some("IDLE" | "DONE" | "COMPLETED" | "ERROR" | "FAILED" | "CANCELED" | "CANCELLED")
        )
}

pub(crate) fn query_live_session_busy(
    endpoint: &AntigravityDaemonEndpoint,
    raw_id: &str,
) -> Result<Option<bool>, CollectorError> {
    Ok(query_trajectory_status(endpoint, raw_id, true)?
        .map(|(_, status)| !is_terminal_cascade_status(&status.to_ascii_uppercase())))
}

pub(crate) fn query_step_count_and_status(
    ep: &AntigravityDaemonEndpoint,
    cascade_id: &str,
) -> Result<Option<(u64, String)>, CollectorError> {
    query_trajectory_status(ep, cascade_id, false)
}

pub(crate) fn query_trajectory_status(
    ep: &AntigravityDaemonEndpoint,
    cascade_id: &str,
    disable_rehydration: bool,
) -> Result<Option<(u64, String)>, CollectorError> {
    let val = match call_daemon_rpc(
        ep,
        "GetCascadeTrajectory",
        &json!({
            "cascadeId": cascade_id,
            "disableRehydration": disable_rehydration
        }),
        Duration::from_secs(4),
    ) {
        Ok(v) => v,
        Err(err) if is_rpc_not_found(&err) => return Ok(None),
        Err(err) => return Err(err),
    };
    let total_opt = val
        .get("numTotalSteps")
        .or_else(|| val.get("num_total_steps"))
        .and_then(Value::as_u64)
        .or_else(|| {
            val.pointer("/trajectory/steps")
                .and_then(Value::as_array)
                .map(|a| a.len() as u64)
        });
    let status_opt = val
        .get("status")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty());
    if total_opt.is_none() && status_opt.is_none() {
        return Ok(None);
    }
    Ok(Some((
        total_opt.unwrap_or(0),
        status_opt.unwrap_or_default().to_owned(),
    )))
}

pub(crate) fn fetch_steps_from(
    ep: &AntigravityDaemonEndpoint,
    cascade_id: &str,
    step_offset: u64,
) -> Result<Vec<Value>, CollectorError> {
    let val = call_daemon_rpc(
        ep,
        "GetCascadeTrajectorySteps",
        &json!({
            "cascadeId": cascade_id,
            "stepOffset": step_offset,
        }),
        Duration::from_secs(4),
    )?;
    Ok(val
        .get("steps")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default())
}

pub(crate) fn is_daemon_tool_result_step(step_type: &str) -> bool {
    if step_type.ends_with("GENERIC") {
        return true;
    }
    if !step_type.starts_with("CORTEX_STEP_TYPE_") {
        return false;
    }
    !matches!(
        step_type,
        "CORTEX_STEP_TYPE_PLANNER_RESPONSE"
            | "CORTEX_STEP_TYPE_USER_INPUT"
            | "CORTEX_STEP_TYPE_ERROR_MESSAGE"
            | "CORTEX_STEP_TYPE_CHECKPOINT"
            | "CORTEX_STEP_TYPE_EPHEMERAL_MESSAGE"
            | "CORTEX_STEP_TYPE_CONVERSATION_HISTORY"
            | "CORTEX_STEP_TYPE_TASK_BOUNDARY"
    )
}

/// Runs a full Antigravity turn through the local Antigravity 2.0 `language_server` ConnectRPC
/// daemon, streaming live thoughts, tool calls, diffs, approvals, and replies into `events_queue`.
pub fn run_antigravity_daemon_turn(
    endpoint: &AntigravityDaemonEndpoint,
    spec: DaemonTurnSpec<'_>,
) -> Result<String, CollectorError> {
    let (real_raw_id, mut next_step) = if spec.session_exists == Some(false) {
        (start_daemon_cascade(endpoint, spec.cwd, spec.model)?, 0)
    } else {
        let mut queried = None;
        let mut last_err = None;
        for attempt in 0..MAX_PREFLIGHT_RPC_RETRIES {
            if spec.cancel.load(Ordering::Relaxed) {
                return Err(CollectorError::Cancelled {
                    program: "antigravity-daemon".to_owned(),
                });
            }
            match query_step_count_and_status(endpoint, spec.raw_id) {
                Ok(result) => {
                    queried = result;
                    last_err = None;
                    break;
                }
                Err(err) => {
                    last_err = Some(err);
                    if attempt + 1 < MAX_PREFLIGHT_RPC_RETRIES {
                        thread::sleep(Duration::from_millis(200));
                    }
                }
            }
        }
        if let Some(err) = last_err {
            return Err(err);
        }
        let (count, status) = queried.ok_or_else(|| CollectorError::Protocol {
            program: "antigravity-daemon".to_owned(),
            code: "antigravity_session_not_found".to_owned(),
            message: "桌面 Antigravity 找不到原会话，请重新打开原会话后重试".to_owned(),
        })?;
        if !is_terminal_cascade_status(&status.to_ascii_uppercase()) {
            return Err(CollectorError::Protocol {
                program: "antigravity-daemon".to_owned(),
                code: "external_session_not_resumable".to_owned(),
                message: "桌面 Antigravity 正在处理原会话".to_owned(),
            });
        }
        (spec.raw_id.to_owned(), count)
    };

    send_daemon_cascade_message(
        endpoint,
        &real_raw_id,
        spec.text,
        spec.image_blocks,
        spec.model,
    )?;

    let started_at = Instant::now();
    let turn_timeout = Duration::from_secs(600);
    let deadline = started_at + turn_timeout;
    let mut saw_running_or_new_step = false;
    let mut completed = false;
    let mut consecutive_rpc_errors: usize = 0;
    let mut idle_stall_polls: usize = 0;
    let mut stream_state = StepStreamState::default();
    let mut step_error_message: Option<String> = None;

    while Instant::now() < deadline {
        if spec.cancel.load(Ordering::Relaxed) {
            let _ = cancel_daemon_cascade(&real_raw_id);
            return Err(CollectorError::Cancelled {
                program: "antigravity-daemon".to_owned(),
            });
        }

        let steps = match fetch_steps_from(endpoint, &real_raw_id, next_step) {
            Ok(steps) => {
                consecutive_rpc_errors = 0;
                steps
            }
            Err(err) => {
                consecutive_rpc_errors += 1;
                if consecutive_rpc_errors >= MAX_CONSECUTIVE_RPC_ERRORS {
                    return Err(err);
                }
                thread::sleep(POLL_INTERVAL);
                continue;
            }
        };
        let base_step = next_step;
        let mut progressed_in_pass = false;
        for (offset, step) in steps.iter().enumerate() {
            let idx = base_step + offset as u64;
            let st = step
                .get("status")
                .and_then(Value::as_str)
                .unwrap_or_default();
            emit_step_events(
                spec.session_id,
                &real_raw_id,
                spec.turn_id,
                idx,
                step,
                &mut stream_state,
                spec.events_queue,
            );
            if is_terminal_step_status(st) {
                if let Some(err_msg) = extract_daemon_error_step_message(step) {
                    step_error_message = Some(err_msg);
                }
                if idx == next_step {
                    next_step += 1;
                    saw_running_or_new_step = true;
                    progressed_in_pass = true;
                }
            } else {
                saw_running_or_new_step = true;
                break;
            }
        }

        match query_step_count_and_status(endpoint, &real_raw_id) {
            Ok(Some((total_steps, status))) => {
                consecutive_rpc_errors = 0;
                let status_upper = status.to_ascii_uppercase();
                if status_upper.contains("RUNNING") || status_upper.contains("WAITING") {
                    saw_running_or_new_step = true;
                    idle_stall_polls = 0;
                } else if progressed_in_pass {
                    idle_stall_polls = 0;
                } else if total_steps <= next_step
                    && (saw_running_or_new_step || started_at.elapsed() >= STARTUP_IDLE_GRACE)
                {
                    completed = true;
                    break;
                } else if is_terminal_cascade_status(&status_upper)
                    && (saw_running_or_new_step || started_at.elapsed() >= STARTUP_IDLE_GRACE)
                {
                    idle_stall_polls += 1;
                    if idle_stall_polls >= MAX_IDLE_STALL_POLLS {
                        completed = true;
                        break;
                    }
                } else {
                    idle_stall_polls = 0;
                }
            }
            Ok(None) => {
                consecutive_rpc_errors = 0;
                if !progressed_in_pass
                    && (saw_running_or_new_step || started_at.elapsed() >= STARTUP_IDLE_GRACE)
                {
                    idle_stall_polls += 1;
                    if idle_stall_polls >= MAX_IDLE_STALL_POLLS {
                        completed = true;
                        break;
                    }
                }
            }
            Err(err) => {
                consecutive_rpc_errors += 1;
                if consecutive_rpc_errors >= MAX_CONSECUTIVE_RPC_ERRORS {
                    return Err(err);
                }
            }
        }

        thread::sleep(POLL_INTERVAL);
    }

    if !completed {
        let _ = cancel_daemon_cascade(&real_raw_id);
        return Err(CollectorError::Timeout {
            program: "antigravity-daemon".to_owned(),
            timeout_ms: turn_timeout.as_millis(),
        });
    }

    // Flush updated token/context usage from on-disk transcript if present
    for ag_home in discover_antigravity_homes() {
        if let Some(tp) = resolve_brain_session_transcript(&ag_home, &real_raw_id)
            && let Ok(metrics) = read_antigravity_transcript_metrics(&tp)
            && metrics.context_used_tokens > 0
        {
            let window = metrics
                .model
                .as_deref()
                .or(spec.model)
                .map(resolve_antigravity_context_window)
                .unwrap_or(1_000_000);
            push_event(
                spec.events_queue,
                json!({
                    "method": "thread/tokenUsage/updated",
                    "params": {
                        "threadId": spec.session_id,
                        "turnId": spec.turn_id,
                        "tokenUsage": {
                            "used": metrics.context_used_tokens,
                            "last": { "inputTokens": metrics.context_used_tokens },
                            "window": window,
                            "modelContextWindow": window
                        }
                    }
                }),
            );
            break;
        }
    }

    flush_pending_tool_calls(
        spec.session_id,
        spec.turn_id,
        &mut stream_state.pending_tool_ids,
        step_error_message.is_some(),
        spec.events_queue,
    );

    if let Some(err_msg) = step_error_message {
        return Err(CollectorError::Protocol {
            program: "Antigravity daemon".to_owned(),
            code: "daemon_step_error".to_owned(),
            message: err_msg,
        });
    }

    Ok(real_raw_id)
}
