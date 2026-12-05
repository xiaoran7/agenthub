use super::*;

pub(crate) const MAX_DIFF_JSON_BYTES: usize = 65_536;
const MAX_CLAUDE_TOOL_OUTPUT_BYTES: usize = 65_536;
const MAX_CLAUDE_TOOL_INPUT_CHARS: usize = 4_096;

pub(crate) fn redact_bounded_claude(text: &str, max_bytes: usize) -> String {
    let mut cleaned = crate::privacy::redact_paths_inside_text(text);
    crate::collectors::truncate_utf8_bytes(&mut cleaned, max_bytes);
    cleaned
}

pub(crate) fn classify_claude_tool(
    name: &str,
    input: &Value,
) -> (&'static str, Option<String>, Option<String>, Option<String>) {
    let command = input
        .get("command")
        .or_else(|| input.get("cmd"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| redact_bounded_claude(s, 4096));
    let path = input
        .get("file_path")
        .or_else(|| input.get("path"))
        .or_else(|| input.get("notebook_path"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| redact_bounded_claude(s, 1024));
    let input_summary = if input.is_null() {
        None
    } else {
        let raw = serde_json::to_string(input).unwrap_or_default();
        if raw.is_empty() || raw == "{}" {
            None
        } else {
            let mut cleaned = crate::privacy::redact_paths_inside_text(&raw);
            if cleaned.chars().count() > MAX_CLAUDE_TOOL_INPUT_CHARS {
                cleaned = cleaned.chars().take(MAX_CLAUDE_TOOL_INPUT_CHARS).collect();
            }
            Some(cleaned)
        }
    };
    match name {
        "Bash" | "BashTool" => ("commandExecution", command, None, input_summary),
        "Edit" | "Write" | "MultiEdit" | "NotebookEdit" | "fileChange" => {
            ("fileChange", None, path, input_summary)
        }
        _ => ("toolCall", None, None, input_summary),
    }
}

pub(crate) fn extract_claude_tool_result_text(content: Option<&Value>) -> Option<String> {
    let val = content?;
    let raw = match val {
        Value::String(s) => s.clone(),
        Value::Array(items) => items
            .iter()
            .filter_map(|item| {
                item.as_str()
                    .or_else(|| item.get("text").and_then(Value::as_str))
                    .or_else(|| item.get("content").and_then(Value::as_str))
            })
            .collect::<Vec<_>>()
            .join("\n"),
        Value::Object(map) => map
            .get("text")
            .or_else(|| map.get("content"))
            .and_then(Value::as_str)
            .map(str::to_string)
            .unwrap_or_else(|| serde_json::to_string(val).unwrap_or_default()),
        _ => String::new(),
    };
    if raw.trim().is_empty() {
        None
    } else {
        Some(redact_bounded_claude(&raw, MAX_CLAUDE_TOOL_OUTPUT_BYTES))
    }
}

pub(crate) fn build_claude_tool_item(
    tool: &ClaudePendingTool,
    status: &str,
    output: Option<&str>,
) -> Value {
    let mut item = json!({
        "id": tool.id,
        "type": tool.item_type,
        "status": status,
    });
    match tool.item_type.as_str() {
        "commandExecution" => {
            if let Some(ref cmd) = tool.command {
                item["command"] = json!(cmd);
            }
            if !tool.name.is_empty() {
                item["toolName"] = json!(tool.name);
            }
            if let Some(out) = output {
                item["output"] = json!(out);
            }
        }
        "fileChange" => {
            if let Some(ref path) = tool.path {
                item["path"] = json!(path);
            }
            if !tool.name.is_empty() {
                item["name"] = json!(tool.name);
            }
            if let Some(out) = output {
                item["output"] = json!(out);
            }
        }
        _ => {
            if !tool.name.is_empty() {
                item["name"] = json!(tool.name);
                item["tool"] = json!(tool.name);
            }
            if let Some(ref inp) = tool.input {
                item["input"] = json!(inp);
            }
            if let Some(out) = output {
                item["output"] = json!(out);
            }
        }
    }
    item
}

pub(crate) fn flush_claude_pending_tools(
    pending_tools: &mut HashMap<String, Vec<ClaudePendingTool>>,
    session_id: &str,
    failed: bool,
    messages: &mut Vec<Value>,
) {
    let Some(tools) = pending_tools.remove(session_id) else {
        return;
    };
    let status = if failed { "failed" } else { "completed" };
    for tool in tools {
        let item = build_claude_tool_item(&tool, status, None);
        messages.push(json!({
            "method": "item/completed",
            "params": {
                "threadId": session_id,
                "turnId": tool.turn_id,
                "itemId": tool.id,
                "item": item
            }
        }));
    }
}

pub(crate) fn serialize_bounded_json_diff(
    mut obj: serde_json::Map<String, Value>,
    max_bytes: usize,
) -> String {
    for _ in 0..16 {
        let encoded = Value::Object(obj.clone()).to_string();
        if encoded.len() <= max_bytes {
            return encoded;
        }
        let excess = encoded.len() - max_bytes;
        let longest_key = obj
            .iter()
            .filter_map(|(k, v)| v.as_str().map(|s| (k.clone(), s.len())))
            .max_by_key(|(_, len)| *len)
            .map(|(k, _)| k);
        let Some(key) = longest_key else {
            break;
        };
        if let Some(Value::String(s)) = obj.get_mut(&key) {
            if s.is_empty() {
                break;
            }
            let shrink = (excess / 2).max(1).min(s.len());
            let target = s.len().saturating_sub(shrink);
            crate::collectors::truncate_utf8_bytes(s, target);
        }
    }
    for value in obj.values_mut() {
        if let Value::String(s) = value {
            s.clear();
        }
    }
    Value::Object(obj).to_string()
}
