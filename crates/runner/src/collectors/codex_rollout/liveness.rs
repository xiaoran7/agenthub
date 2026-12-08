use std::{
    collections::{HashMap, HashSet},
    fs,
    io::{Read, Seek, SeekFrom},
    path::Path,
    time::{SystemTime, UNIX_EPOCH},
};

const CODEX_RUNNING_MAX_STALE_MS: i64 = 30 * 60 * 1_000;

/// Non-invasive tail check for whether an on-disk Codex `.jsonl` rollout currently
/// has an unfinished turn (`task_started` without `task_complete`/`turn_aborted`)
/// or an unexited background `exec_command` session (`Process running with session ID`).
pub(crate) fn is_codex_rollout_running(path: &Path) -> bool {
    codex_rollout_running_state(path) == Some(true)
}

/// Returns `Some(true)` when explicit rollout lifecycle records show active work,
/// `Some(false)` when explicit terminal records (`task_complete`/`turn_aborted`) or
/// archive/stale thresholds confirm idle, and `None` when the tail has no lifecycle
/// markers (so callers avoid overriding an authoritative live state).
pub(crate) fn codex_rollout_running_state(path: &Path) -> Option<bool> {
    if path
        .file_name()
        .and_then(|v| v.to_str())
        .is_some_and(|n| n.ends_with(".zst"))
    {
        return Some(false);
    }
    let mut file = fs::File::open(path).ok()?;
    let meta = file.metadata().ok()?;
    let length = meta.len();
    if length == 0 {
        return None;
    }
    let modified_ms = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0);
    let now_ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0);
    if modified_ms > 0 && now_ms.saturating_sub(modified_ms) > CODEX_RUNNING_MAX_STALE_MS {
        return Some(false);
    }

    let mut tail = Vec::new();
    for limit in [64 * 1024u64, 256 * 1024u64] {
        let start = length.saturating_sub(limit);
        file.seek(SeekFrom::Start(start)).ok()?;
        tail.clear();
        (&mut file)
            .take(length - start)
            .read_to_end(&mut tail)
            .ok()?;
        let state = codex_rollout_tail_state(&tail, start == 0);
        if state == Some(true) || start == 0 || limit == 256 * 1024 {
            return state;
        }
    }
    None
}

fn codex_rollout_tail_state(tail: &[u8], starts_at_beginning: bool) -> Option<bool> {
    let mut lines = tail.split(|b| *b == b'\n');
    if !starts_at_beginning {
        let _ = lines.next();
    }
    let mut turn_active: Option<bool> = None;
    let mut open_bg_sessions: HashSet<String> = HashSet::new();
    let mut open_calls: HashSet<String> = HashSet::new();
    let mut call_args_by_id: HashMap<String, String> = HashMap::new();

    for line in lines {
        if line.iter().all(u8::is_ascii_whitespace) {
            continue;
        }
        let Ok(val) = serde_json::from_slice::<serde_json::Value>(line) else {
            continue;
        };
        let payload = val.get("payload").unwrap_or(&val);
        let ptype = payload
            .get("type")
            .and_then(serde_json::Value::as_str)
            .unwrap_or("");
        match ptype {
            "task_started" => {
                turn_active = Some(true);
            }
            "task_complete" | "turn_aborted" => {
                turn_active = Some(false);
                open_calls.clear();
                if ptype == "turn_aborted" {
                    open_bg_sessions.clear();
                }
            }
            "function_call" | "custom_tool_call" => {
                if let Some(cid) = payload
                    .get("call_id")
                    .or_else(|| payload.get("callId"))
                    .and_then(serde_json::Value::as_str)
                    .filter(|s| !s.is_empty())
                {
                    open_calls.insert(cid.to_owned());
                    if let Some(args) = payload
                        .get("arguments")
                        .or_else(|| payload.get("input"))
                        .and_then(serde_json::Value::as_str)
                    {
                        call_args_by_id.insert(cid.to_owned(), args.to_owned());
                    }
                }
            }
            "function_call_output" | "custom_tool_call_output" => {
                let cid = payload
                    .get("call_id")
                    .or_else(|| payload.get("callId"))
                    .and_then(serde_json::Value::as_str)
                    .unwrap_or("");
                open_calls.remove(cid);
                let out = payload
                    .get("output")
                    .or_else(|| payload.get("content"))
                    .and_then(serde_json::Value::as_str)
                    .unwrap_or("");
                if out.contains("Process running with session ID ")
                    && !out.contains("Process exited with code ")
                    && let Some(sid) = crate::conversation::codex::extract_codex_bg_session_id(out)
                {
                    open_bg_sessions.insert(sid);
                } else if out.contains("Process exited with code ") {
                    let args = call_args_by_id.get(cid).map(String::as_str).unwrap_or("");
                    if let Some(sid) = crate::conversation::codex::extract_codex_bg_session_id(args)
                        .or_else(|| crate::conversation::codex::extract_codex_bg_session_id(out))
                    {
                        open_bg_sessions.remove(&sid);
                    }
                }
            }
            _ => {}
        }
    }

    if turn_active == Some(true) || !open_calls.is_empty() || !open_bg_sessions.is_empty() {
        Some(true)
    } else if turn_active == Some(false) {
        Some(false)
    } else {
        None
    }
}
