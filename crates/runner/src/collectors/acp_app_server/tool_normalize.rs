use super::*;

pub(crate) const MAX_PENDING_PERMISSIONS: usize = 256;
pub(crate) const MAX_ACTIVE_TOOLS: usize = 256;
const MAX_TOOL_TEXT_BYTES: usize = 65_536;
const MAX_TOOL_INPUT_CHARS: usize = 4_096;

pub(crate) fn extract_acp_content_text(value: Option<&Value>) -> String {
    let Some(val) = value else {
        return String::new();
    };
    match val {
        Value::String(s) => s.clone(),
        Value::Object(map) => {
            if let Some(text) = map.get("text").and_then(Value::as_str) {
                return text.to_string();
            }
            if let Some(inner) = map.get("content") {
                return extract_acp_content_text(Some(inner));
            }
            if let Some(output) = map.get("output").and_then(Value::as_str) {
                return output.to_string();
            }
            String::new()
        }
        Value::Array(items) => {
            let mut parts = Vec::new();
            for item in items {
                let piece = extract_acp_content_text(Some(item));
                if !piece.is_empty() {
                    parts.push(piece);
                }
            }
            parts.join("\n")
        }
        _ => String::new(),
    }
}

pub(crate) fn classify_acp_tool_type(kind: &str) -> &'static str {
    match kind.trim().to_ascii_lowercase().as_str() {
        "edit" | "write" | "delete" | "move" | "filechange" | "file_change" => "fileChange",
        "execute" | "shell" | "bash" | "command" | "commandexecution" | "command_execution" => {
            "commandExecution"
        }
        _ => "toolCall",
    }
}

pub(crate) fn redact_bounded(text: &str, max_bytes: usize) -> String {
    let mut cleaned = crate::privacy::redact_paths_inside_text(text);
    crate::collectors::truncate_utf8_bytes(&mut cleaned, max_bytes);
    cleaned
}

pub(crate) fn summarize_acp_raw_input(raw_input: Option<&Value>) -> Option<String> {
    let val = raw_input?;
    if val.is_null() {
        return None;
    }
    let raw = match val {
        Value::String(s) => s.trim().to_string(),
        other => serde_json::to_string(other).unwrap_or_default(),
    };
    if raw.is_empty() || raw == "{}" || raw == "[]" {
        return None;
    }
    let mut cleaned = crate::privacy::redact_paths_inside_text(&raw);
    if cleaned.chars().count() > MAX_TOOL_INPUT_CHARS {
        cleaned = cleaned.chars().take(MAX_TOOL_INPUT_CHARS).collect();
    }
    Some(cleaned)
}

pub(crate) fn extract_acp_tool_path(update: &Value, raw_input: Option<&Value>) -> Option<String> {
    raw_input
        .and_then(|inp| {
            inp.get("file_path")
                .or_else(|| inp.get("filePath"))
                .or_else(|| inp.get("path"))
                .and_then(Value::as_str)
        })
        .or_else(|| {
            update
                .get("locations")
                .and_then(Value::as_array)
                .and_then(|arr| arr.first())
                .and_then(|loc| {
                    loc.get("path")
                        .or_else(|| loc.get("uri"))
                        .and_then(Value::as_str)
                })
        })
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| redact_bounded(s, 1024))
}

pub(crate) fn extract_acp_tool_command(
    raw_input: Option<&Value>,
    title: Option<&str>,
) -> Option<String> {
    raw_input
        .and_then(|inp| {
            inp.get("command")
                .or_else(|| inp.get("cmd"))
                .and_then(Value::as_str)
        })
        .or(title)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| redact_bounded(s, 4096))
}

pub(crate) fn extract_acp_tool_output(update: &Value) -> Option<String> {
    if let Some(raw_out) = update.get("rawOutput").filter(|v| !v.is_null()) {
        let text = match raw_out {
            Value::String(s) => s.clone(),
            Value::Object(_) | Value::Array(_) => {
                let extracted = extract_acp_content_text(Some(raw_out));
                if !extracted.trim().is_empty() {
                    extracted
                } else {
                    serde_json::to_string(raw_out).unwrap_or_default()
                }
            }
            other => other.to_string(),
        };
        if !text.trim().is_empty() {
            return Some(redact_bounded(&text, MAX_TOOL_TEXT_BYTES));
        }
    }
    let content_text = extract_acp_content_text(update.get("content"));
    if !content_text.trim().is_empty() {
        return Some(redact_bounded(&content_text, MAX_TOOL_TEXT_BYTES));
    }
    None
}

pub(crate) fn build_acp_started_item(tool: &AcpPendingTool) -> Value {
    let mut item = json!({
        "id": tool.id,
        "type": tool.item_type,
        "status": "running",
    });
    match tool.item_type.as_str() {
        "commandExecution" => {
            if let Some(ref cmd) = tool.command {
                item["command"] = json!(cmd);
            }
            if !tool.name.is_empty() {
                item["toolName"] = json!(tool.name);
            }
        }
        "fileChange" => {
            if let Some(ref path) = tool.path {
                item["path"] = json!(path);
            }
            if !tool.name.is_empty() {
                item["name"] = json!(tool.name);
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
        }
    }
    item
}

pub(crate) fn build_acp_completed_item(
    tool: &AcpPendingTool,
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

pub fn flush_acp_session_tools(
    active_tools: &mut HashMap<String, AcpPendingTool>,
    session_id: &str,
    failed: bool,
) -> Vec<Value> {
    let status = if failed { "failed" } else { "completed" };
    let keys: Vec<String> = active_tools
        .iter()
        .filter(|(_, tool)| tool.session_id == session_id)
        .map(|(k, _)| k.clone())
        .collect();
    let mut events = Vec::with_capacity(keys.len());
    for key in keys {
        if let Some(tool) = active_tools.remove(&key) {
            let item = build_acp_completed_item(&tool, status, None);
            events.push(json!({
                "method": "item/completed",
                "params": {
                    "threadId": tool.session_id,
                    "turnId": tool.turn_id,
                    "itemId": tool.id,
                    "item": item
                }
            }));
        }
    }
    events
}
