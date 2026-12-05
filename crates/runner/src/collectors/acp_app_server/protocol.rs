use super::*;

pub fn discover_acp_binary() -> Option<std::path::PathBuf> {
    if let Some(path) = std::env::var_os("ACP_SERVER_PATH").filter(|v| !v.is_empty()) {
        let candidate = std::path::PathBuf::from(path);
        if candidate.is_file() {
            return dunce::canonicalize(&candidate).ok().or(Some(candidate));
        }
    }
    None
}

pub fn build_permission_outcome(
    options: Option<&Vec<AcpPermissionOption>>,
    decision: &str,
) -> Value {
    if decision == "accept" {
        let chosen_opt = options.and_then(|opts| {
            opts.iter()
                .find(|o| o.kind == "allow_once" || o.kind == "allow_always")
                .map(|o| o.option_id.clone())
        });
        if let Some(option_id) = chosen_opt {
            json!({ "outcome": "selected", "optionId": option_id })
        } else {
            json!({ "outcome": "selected" })
        }
    } else {
        let chosen_opt = options.and_then(|opts| {
            opts.iter()
                .find(|o| o.kind == "reject_once" || o.kind == "reject_always")
                .map(|o| o.option_id.clone())
        });
        if let Some(option_id) = chosen_opt {
            json!({ "outcome": "selected", "optionId": option_id })
        } else {
            json!({ "outcome": "cancelled" })
        }
    }
}

fn resolve_active_turn_id(active_turns: &HashMap<String, String>, session_id: &str) -> String {
    if let Some(turn) = active_turns.get(session_id) {
        return turn.clone();
    }
    if !session_id.is_empty()
        && let Some((_, turn)) = active_turns.iter().find(|(key, _)| {
            !key.is_empty() && (session_id.ends_with(key.as_str()) || key.ends_with(session_id))
        })
    {
        return turn.clone();
    }
    if active_turns.len() == 1
        && let Some((_, turn)) = active_turns.iter().next()
    {
        return turn.clone();
    }
    "turn_unknown".to_string()
}

pub fn normalize_acp_message(
    msg: Value,
    pending_prompts: &mut HashMap<u64, PendingPromptInfo>,
    pending_permissions: &mut HashMap<String, PendingPermissionRequest>,
    active_turns: &mut HashMap<String, String>,
) -> Vec<Value> {
    let mut scratch_tools = HashMap::new();
    normalize_acp_message_with_tools(
        msg,
        pending_prompts,
        pending_permissions,
        active_turns,
        &mut scratch_tools,
    )
}

pub fn normalize_acp_message_with_tools(
    msg: Value,
    pending_prompts: &mut HashMap<u64, PendingPromptInfo>,
    pending_permissions: &mut HashMap<String, PendingPermissionRequest>,
    active_turns: &mut HashMap<String, String>,
    active_tools: &mut HashMap<String, AcpPendingTool>,
) -> Vec<Value> {
    let mut normalized = Vec::new();
    if msg.get("method").is_none() {
        if let Some(id) = msg.get("id").and_then(Value::as_u64) {
            if let Some(prompt_info) = pending_prompts.remove(&id) {
                let err_msg = msg
                    .get("error")
                    .and_then(|e| e.get("message"))
                    .and_then(Value::as_str)
                    .map(sanitize_protocol_message)
                    .filter(|s| !s.trim().is_empty());
                let is_err = msg.get("error").is_some();
                let stop_reason = msg
                    .get("result")
                    .and_then(|r| r.get("stopReason"))
                    .and_then(Value::as_str)
                    .unwrap_or("end_turn");

                let status_type = if is_err {
                    "failed"
                } else if stop_reason == "cancelled" {
                    "interrupted"
                } else {
                    "completed"
                };

                normalized.extend(flush_acp_session_tools(
                    active_tools,
                    &prompt_info.session_id,
                    is_err,
                ));

                if is_err {
                    let message = err_msg
                        .clone()
                        .unwrap_or_else(|| "ACP 执行失败".to_string());
                    normalized.push(json!({
                        "method": "error",
                        "params": {
                            "threadId": prompt_info.session_id,
                            "turnId": prompt_info.turn_id,
                            "willRetry": false,
                            "error": { "message": message }
                        }
                    }));
                }

                let mut turn_obj = json!({
                    "id": prompt_info.turn_id,
                    "status": status_type
                });
                if let Some(message) = err_msg {
                    turn_obj["error"] = json!(message);
                }

                normalized.push(json!({
                    "method": "turn/completed",
                    "params": {
                        "threadId": prompt_info.session_id,
                        "turn": turn_obj
                    }
                }));
                active_turns.remove(&prompt_info.session_id);
                pending_permissions.retain(|_, req| {
                    req.session_id.is_empty() || req.session_id != prompt_info.session_id
                });
                return normalized;
            }
        }
    }

    if let Some(method) = msg.get("method").and_then(Value::as_str) {
        let params = msg.get("params").cloned().unwrap_or(Value::Null);
        let session_id = params
            .get("sessionId")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string();
        let active_turn_id = resolve_active_turn_id(active_turns, &session_id);

        match method {
            "session/update" => {
                let update = &params["update"];
                let update_type = update
                    .get("sessionUpdate")
                    .and_then(Value::as_str)
                    .unwrap_or("");
                match update_type {
                    "agent_message_chunk" => {
                        let text = extract_acp_content_text(update.get("content"));
                        if !text.is_empty() {
                            normalized.push(json!({
                                "method": "item/agentMessage/delta",
                                "params": {
                                    "threadId": session_id,
                                    "turnId": active_turn_id,
                                    "itemId": format!("acp_msg:{active_turn_id}"),
                                    "delta": text
                                }
                            }));
                        }
                    }
                    "agent_thought_chunk" => {
                        let text = extract_acp_content_text(update.get("content"));
                        if !text.is_empty() {
                            normalized.push(json!({
                                "method": "item/reasoning/delta",
                                "params": {
                                    "threadId": session_id,
                                    "turnId": active_turn_id,
                                    "itemId": format!("acp_thinking:{active_turn_id}"),
                                    "delta": text
                                }
                            }));
                        }
                    }
                    "tool_call" => {
                        let tool_call_id = update
                            .get("toolCallId")
                            .and_then(Value::as_str)
                            .filter(|s| !s.trim().is_empty())
                            .unwrap_or("tool-1")
                            .to_string();
                        let kind = update
                            .get("kind")
                            .and_then(Value::as_str)
                            .unwrap_or("other");
                        let title = update
                            .get("title")
                            .and_then(Value::as_str)
                            .map(str::trim)
                            .filter(|s| !s.is_empty());
                        let raw_input = update.get("rawInput");
                        let item_type = classify_acp_tool_type(kind).to_string();
                        let name = title.unwrap_or(kind).chars().take(256).collect::<String>();
                        let command = if item_type == "commandExecution" {
                            extract_acp_tool_command(raw_input, title)
                        } else {
                            None
                        };
                        let path = if item_type == "fileChange" {
                            extract_acp_tool_path(update, raw_input)
                        } else {
                            None
                        };
                        let input = summarize_acp_raw_input(raw_input);
                        let tool = AcpPendingTool {
                            id: tool_call_id.clone(),
                            session_id: session_id.clone(),
                            turn_id: active_turn_id.clone(),
                            item_type,
                            name,
                            command,
                            path,
                            input,
                        };
                        let item = build_acp_started_item(&tool);
                        if active_tools.len() >= MAX_ACTIVE_TOOLS
                            && !active_tools.contains_key(&tool_call_id)
                            && let Some(drop_key) = active_tools.keys().next().cloned()
                        {
                            active_tools.remove(&drop_key);
                        }
                        active_tools.insert(tool_call_id.clone(), tool);
                        normalized.push(json!({
                            "method": "item/started",
                            "params": {
                                "threadId": session_id,
                                "turnId": active_turn_id,
                                "itemId": tool_call_id,
                                "item": item
                            }
                        }));
                    }
                    "tool_call_update" => {
                        let tool_call_id = update
                            .get("toolCallId")
                            .and_then(Value::as_str)
                            .filter(|s| !s.trim().is_empty())
                            .unwrap_or("tool-1")
                            .to_string();
                        let raw_status = update
                            .get("status")
                            .and_then(Value::as_str)
                            .unwrap_or("completed")
                            .trim()
                            .to_ascii_lowercase();
                        let is_in_progress = matches!(
                            raw_status.as_str(),
                            "in_progress" | "inprogress" | "pending" | "running"
                        );
                        let kind = update.get("kind").and_then(Value::as_str);
                        let title = update
                            .get("title")
                            .and_then(Value::as_str)
                            .map(str::trim)
                            .filter(|s| !s.is_empty());
                        let raw_input = update.get("rawInput");
                        let output = extract_acp_tool_output(update);

                        if is_in_progress {
                            let tool = if let Some(existing) = active_tools.get_mut(&tool_call_id) {
                                if let Some(k) = kind {
                                    existing.item_type = classify_acp_tool_type(k).to_string();
                                }
                                if let Some(t) = title {
                                    existing.name = t.chars().take(256).collect();
                                }
                                if let Some(cmd) = extract_acp_tool_command(raw_input, title)
                                    && existing.item_type == "commandExecution"
                                {
                                    existing.command = Some(cmd);
                                }
                                if let Some(path) = extract_acp_tool_path(update, raw_input)
                                    && existing.item_type == "fileChange"
                                {
                                    existing.path = Some(path);
                                }
                                if let Some(inp) = summarize_acp_raw_input(raw_input) {
                                    existing.input = Some(inp);
                                }
                                existing.clone()
                            } else {
                                let item_type =
                                    classify_acp_tool_type(kind.unwrap_or("other")).to_string();
                                let created = AcpPendingTool {
                                    id: tool_call_id.clone(),
                                    session_id: session_id.clone(),
                                    turn_id: active_turn_id.clone(),
                                    item_type: item_type.clone(),
                                    name: title
                                        .or(kind)
                                        .unwrap_or("tool")
                                        .chars()
                                        .take(256)
                                        .collect(),
                                    command: if item_type == "commandExecution" {
                                        extract_acp_tool_command(raw_input, title)
                                    } else {
                                        None
                                    },
                                    path: if item_type == "fileChange" {
                                        extract_acp_tool_path(update, raw_input)
                                    } else {
                                        None
                                    },
                                    input: summarize_acp_raw_input(raw_input),
                                };
                                active_tools.insert(tool_call_id.clone(), created.clone());
                                created
                            };
                            let item = build_acp_started_item(&tool);
                            normalized.push(json!({
                                "method": "item/started",
                                "params": {
                                    "threadId": session_id,
                                    "turnId": active_turn_id,
                                    "itemId": tool_call_id,
                                    "item": item
                                }
                            }));
                        } else {
                            let mut tool =
                                active_tools.remove(&tool_call_id).unwrap_or_else(|| {
                                    let item_type =
                                        classify_acp_tool_type(kind.unwrap_or("other")).to_string();
                                    AcpPendingTool {
                                        id: tool_call_id.clone(),
                                        session_id: session_id.clone(),
                                        turn_id: active_turn_id.clone(),
                                        item_type: item_type.clone(),
                                        name: title
                                            .or(kind)
                                            .unwrap_or("tool")
                                            .chars()
                                            .take(256)
                                            .collect(),
                                        command: if item_type == "commandExecution" {
                                            extract_acp_tool_command(raw_input, title)
                                        } else {
                                            None
                                        },
                                        path: if item_type == "fileChange" {
                                            extract_acp_tool_path(update, raw_input)
                                        } else {
                                            None
                                        },
                                        input: summarize_acp_raw_input(raw_input),
                                    }
                                });
                            if let Some(t) = title {
                                tool.name = t.chars().take(256).collect();
                            }
                            if tool.command.is_none() && tool.item_type == "commandExecution" {
                                tool.command = extract_acp_tool_command(raw_input, title);
                            }
                            if tool.path.is_none() && tool.item_type == "fileChange" {
                                tool.path = extract_acp_tool_path(update, raw_input);
                            }
                            if tool.input.is_none() {
                                tool.input = summarize_acp_raw_input(raw_input);
                            }
                            let final_status = match raw_status.as_str() {
                                "failed" | "error" | "cancelled" | "canceled" | "aborted" => {
                                    "failed"
                                }
                                _ => "completed",
                            };
                            let item =
                                build_acp_completed_item(&tool, final_status, output.as_deref());
                            normalized.push(json!({
                                "method": "item/completed",
                                "params": {
                                    "threadId": session_id,
                                    "turnId": active_turn_id,
                                    "itemId": tool_call_id,
                                    "item": item
                                }
                            }));
                        }
                    }
                    "usage_update" => {
                        let used = update
                            .get("used")
                            .or_else(|| update.get("inputTokens"))
                            .or_else(|| update.get("input_tokens"))
                            .and_then(Value::as_u64)
                            .filter(|n| *n > 0);
                        let size = update
                            .get("size")
                            .or_else(|| update.get("modelContextWindow"))
                            .or_else(|| update.get("window"))
                            .and_then(Value::as_u64)
                            .filter(|n| *n > 0);
                        if let Some(used) = used {
                            let mut usage_obj = json!({
                                "last": {"inputTokens": used}
                            });
                            if let Some(size) = size {
                                usage_obj["modelContextWindow"] = json!(size);
                            }
                            normalized.push(json!({
                                "method": "thread/tokenUsage/updated",
                                "params": {
                                    "threadId": session_id,
                                    "turnId": active_turn_id,
                                    "tokenUsage": usage_obj
                                }
                            }));
                        }
                    }
                    _ => {}
                }
            }
            "session/request_permission" => {
                let req_id_raw = msg.get("id").cloned().unwrap_or(json!("1"));
                let req_id_str = req_id_raw
                    .as_str()
                    .map(str::to_owned)
                    .or_else(|| req_id_raw.as_i64().map(|n| n.to_string()))
                    .or_else(|| req_id_raw.as_u64().map(|n| n.to_string()))
                    .unwrap_or_else(|| "1".to_string());

                let tool_call = &params["toolCall"];
                let kind = tool_call
                    .get("kind")
                    .and_then(Value::as_str)
                    .unwrap_or("execute");
                let title = tool_call
                    .get("title")
                    .and_then(Value::as_str)
                    .unwrap_or("Execute tool");
                let raw_input = &tool_call["rawInput"];

                let is_file = matches!(kind, "edit" | "write" | "fileChange");

                let mut opts = Vec::new();
                if let Some(options_array) = params.get("options").and_then(Value::as_array) {
                    for opt in options_array {
                        if let (Some(opt_id), Some(opt_kind)) = (
                            opt.get("optionId").and_then(Value::as_str),
                            opt.get("kind").and_then(Value::as_str),
                        ) {
                            opts.push(AcpPermissionOption {
                                option_id: opt_id.to_string(),
                                kind: opt_kind.to_string(),
                            });
                        }
                    }
                }
                while pending_permissions.len() >= MAX_PENDING_PERMISSIONS {
                    if let Some(oldest_key) = pending_permissions
                        .iter()
                        .min_by_key(|(_, req)| req.created_at)
                        .map(|(k, _)| k.clone())
                    {
                        pending_permissions.remove(&oldest_key);
                    } else {
                        break;
                    }
                }
                pending_permissions.insert(
                    req_id_str.clone(),
                    PendingPermissionRequest {
                        raw_id: req_id_raw.clone(),
                        options: opts,
                        session_id: session_id.to_owned(),
                        created_at: Instant::now(),
                    },
                );

                if is_file {
                    let file_path = raw_input
                        .get("file_path")
                        .or_else(|| raw_input.get("path"))
                        .or_else(|| raw_input.get("filePath"))
                        .and_then(Value::as_str);

                    let diff = if let (Some(old_str), Some(new_str)) = (
                        raw_input.get("old_string").and_then(Value::as_str),
                        raw_input.get("new_string").and_then(Value::as_str),
                    ) {
                        let mut old_clean = crate::privacy::redact_paths_inside_text(old_str);
                        let mut new_clean = crate::privacy::redact_paths_inside_text(new_str);
                        crate::collectors::truncate_utf8_bytes(&mut old_clean, 30_000);
                        crate::collectors::truncate_utf8_bytes(&mut new_clean, 30_000);
                        Some(
                            json!({
                                "old_string": old_clean,
                                "new_string": new_clean,
                            })
                            .to_string(),
                        )
                    } else if let Some(content) = raw_input.get("content").and_then(Value::as_str) {
                        let mut new_clean = crate::privacy::redact_paths_inside_text(content);
                        crate::collectors::truncate_utf8_bytes(&mut new_clean, 60_000);
                        Some(
                            json!({
                                "new_string": new_clean,
                            })
                            .to_string(),
                        )
                    } else if let Some(raw_diff) = raw_input
                        .get("diff")
                        .or_else(|| raw_input.get("patch"))
                        .and_then(Value::as_str)
                    {
                        let mut sanitized = crate::privacy::redact_paths_inside_text(raw_diff);
                        crate::collectors::truncate_utf8_bytes(&mut sanitized, 65_536);
                        Some(sanitized)
                    } else {
                        None
                    };

                    normalized.push(json!({
                        "id": format!("acp_req_{}", req_id_str),
                        "method": "item/fileChange/requestApproval",
                        "params": {
                            "threadId": session_id,
                            "turnId": active_turn_id,
                            "requestId": req_id_raw,
                            "toolName": "FileChange",
                            "filePath": file_path,
                            "diff": diff,
                            "reason": title,
                            "availableDecisions": ["accept", "decline"]
                        }
                    }));
                } else {
                    let command = raw_input
                        .get("command")
                        .or_else(|| raw_input.get("cmd"))
                        .and_then(Value::as_str)
                        .unwrap_or(title);

                    normalized.push(json!({
                        "id": format!("acp_req_{}", req_id_str),
                        "method": "item/commandExecution/requestApproval",
                        "params": {
                            "threadId": session_id,
                            "turnId": active_turn_id,
                            "requestId": req_id_raw,
                            "toolName": "Bash",
                            "command": command,
                            "reason": title,
                            "availableDecisions": ["accept", "decline"]
                        }
                    }));
                }
            }
            _ => {}
        }
    }

    normalized
}
