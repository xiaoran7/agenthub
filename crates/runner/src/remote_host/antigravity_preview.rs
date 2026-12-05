use super::*;
use crate::collectors::antigravity::{
    discover_antigravity_homes, discover_live_antigravity_daemon, fetch_steps_from,
    is_terminal_cascade_status, query_trajectory_status, resolve_brain_session_transcript,
};
use crate::conversation::antigravity::{
    antigravity_planner_text, clean_antigravity_user_text, last_antigravity_disk_step,
};
use std::{
    sync::mpsc::{self, Receiver, TryRecvError},
    thread,
};

const ACTIVE_INTERVAL: Duration = Duration::from_millis(550);
const IDLE_INTERVAL: Duration = Duration::from_secs(2);
const UNAVAILABLE_INTERVAL: Duration = Duration::from_secs(5);
const STEP_WINDOW: u64 = 48;
const TEXT_LIMIT: usize = 32 * 1024;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct TextDigest {
    len: usize,
    hash: [u8; 32],
}

impl TextDigest {
    fn of(text: &str) -> Self {
        Self {
            len: text.len(),
            hash: Sha256::digest(text).into(),
        }
    }
}

#[derive(Debug)]
struct PreviewItem {
    id: String,
    kind: &'static str,
    text: String,
}

#[derive(Debug)]
struct Sample {
    active: bool,
    items: Vec<PreviewItem>,
}

#[derive(Debug)]
struct InFlight {
    hub_id: String,
    native_id: String,
    stale: bool,
    result: Receiver<Option<Sample>>,
}

#[derive(Debug)]
struct Preview {
    next_check: Instant,
    active: bool,
    sent: HashMap<String, TextDigest>,
}

#[derive(Debug, Default)]
pub(super) struct AntigravityPreview {
    previews: HashMap<String, Preview>,
    inflight: Option<InFlight>,
}

impl AntigravityPreview {
    pub(super) fn forget(&mut self, hub_id: &str) {
        self.previews.remove(hub_id);
        if let Some(job) = &mut self.inflight
            && job.hub_id == hub_id
        {
            job.stale = true;
        }
    }

    pub(super) fn poll(
        &mut self,
        generation: &str,
        sessions: &HashMap<String, SessionBinding>,
        now: Instant,
    ) -> Vec<HostEvent> {
        let mut events = Vec::new();
        self.previews
            .retain(|hub_id, _| sessions.get(hub_id).is_some_and(can_preview));
        if let Some(job) = self.inflight.as_mut() {
            let sample = match job.result.try_recv() {
                Ok(sample) => sample,
                Err(TryRecvError::Empty) => return events,
                Err(TryRecvError::Disconnected) => None,
            };
            if !job.stale
                && let Some(binding) = sessions.get(&job.hub_id)
                && can_preview(binding)
                && binding.provider_session_id == job.native_id
                && let Some(preview) = self.previews.get_mut(&job.hub_id)
            {
                let interval = match sample {
                    Some(sample) => {
                        preview.active = sample.active;
                        if let Some(event) = status_update(binding, sample.active, generation) {
                            events.push(event);
                        }
                        let mut sent = HashMap::new();
                        for item in sample.items {
                            sent.insert(item.id.clone(), TextDigest::of(&item.text));
                            if let Some((kind, params)) =
                                item_update(&item, preview.sent.get(&item.id))
                            {
                                events.push(HostEvent {
                                    event_id: uuid::Uuid::new_v4().to_string(),
                                    host_generation: generation.to_owned(),
                                    binding: None,
                                    hub_session_id: Some(job.hub_id.clone()),
                                    provider_session_id: Some(job.native_id.clone()),
                                    kind: kind.to_owned(),
                                    raw: json!({"method": kind, "params": params}),
                                    approval_id: None,
                                    approval: None,
                                    question_id: None,
                                    question: None,
                                });
                            }
                        }
                        if !sent.is_empty() {
                            preview.sent = sent;
                        }
                        if sample.active {
                            ACTIVE_INTERVAL
                        } else {
                            IDLE_INTERVAL
                        }
                    }
                    None => UNAVAILABLE_INTERVAL,
                };
                preview.next_check = now + interval;
            }
            self.inflight = None;
        }

        let mut next = None;
        for (hub_id, binding) in sessions.iter().filter(|(_, binding)| can_preview(binding)) {
            let preview = self
                .previews
                .entry(hub_id.clone())
                .or_insert_with(|| Preview {
                    next_check: now,
                    active: false,
                    sent: HashMap::new(),
                });
            if preview.next_check <= now
                && next
                    .as_ref()
                    .is_none_or(|(_, _, check, _)| preview.next_check < *check)
            {
                next = Some((hub_id, binding, preview.next_check, preview.active));
            }
        }
        if let Some((hub_id, binding, _, was_active)) = next {
            let native_id = binding.provider_session_id.clone();
            let (sender, result) = mpsc::sync_channel(1);
            let worker_id = native_id.clone();
            if thread::Builder::new()
                .name("antigravity-preview".into())
                .spawn(move || {
                    let _ = sender.send(query(&worker_id, was_active));
                })
                .is_ok()
            {
                self.inflight = Some(InFlight {
                    hub_id: hub_id.clone(),
                    native_id,
                    stale: false,
                    result,
                });
            } else if let Some(preview) = self.previews.get_mut(hub_id) {
                preview.next_check = now + UNAVAILABLE_INTERVAL;
            }
        }
        events
    }
}

fn can_preview(binding: &SessionBinding) -> bool {
    binding.provider_session_id.starts_with("antigravity_")
        && !binding.control_connected
        && binding.current_turn_id.is_none()
        && binding.execution_state != ExecutionState::ReleasingControl
}

fn status_update(binding: &SessionBinding, active: bool, generation: &str) -> Option<HostEvent> {
    let state = if active {
        ExecutionState::Running
    } else {
        ExecutionState::Idle
    };
    if binding.execution_state == state {
        return None;
    }
    let mut refreshed = binding.clone();
    refreshed.execution_state = state;
    Some(HostEvent {
        event_id: uuid::Uuid::new_v4().to_string(),
        host_generation: generation.to_owned(),
        binding: Some(refreshed),
        hub_session_id: Some(binding.hub_session_id.clone()),
        provider_session_id: Some(binding.provider_session_id.clone()),
        kind: "thread/status/changed".into(),
        raw: json!({"method": "thread/status/changed", "params": {
            "status": {"type": if active { "running" } else { "idle" }}
        }}),
        approval_id: None,
        approval: None,
        question_id: None,
        question: None,
    })
}

fn query(native_id: &str, was_active: bool) -> Option<Sample> {
    let raw_id = native_id.strip_prefix("antigravity_")?;
    let endpoint = discover_live_antigravity_daemon()?;
    let (step_count, status) = query_trajectory_status(&endpoint, raw_id, true).ok()??;
    let status = status.to_ascii_uppercase();
    let active = status.contains("RUNNING") || status.contains("WAITING");
    if !active && !is_terminal_cascade_status(&status) {
        return None;
    }
    if !active && !was_active {
        return Some(Sample {
            active: false,
            items: Vec::new(),
        });
    }
    let disk_offset = discover_antigravity_homes()
        .iter()
        .filter_map(|home| resolve_brain_session_transcript(home, raw_id))
        .filter_map(|path| last_antigravity_disk_step(&path))
        .max()
        .map_or(0, |step| step.saturating_add(1));
    let start = step_count.saturating_sub(STEP_WINDOW).max(disk_offset);
    let steps = fetch_steps_from(&endpoint, raw_id, start).unwrap_or_default();
    let items = steps
        .iter()
        .enumerate()
        .rev()
        .take(STEP_WINDOW as usize)
        .collect::<Vec<_>>()
        .into_iter()
        .rev()
        .flat_map(|(index, step)| preview_items(start + index as u64, step))
        .collect();
    Some(Sample { active, items })
}

fn preview_items(index: u64, step: &Value) -> Vec<PreviewItem> {
    let mut items = Vec::new();
    let mut add = |kind: &'static str, mut text: String| {
        crate::collectors::truncate_utf8_bytes(&mut text, TEXT_LIMIT);
        if !text.trim().is_empty() {
            items.push(PreviewItem {
                id: format!("agy_preview_{index}_{kind}"),
                kind,
                text,
            });
        }
    };
    let step_type = step["type"].as_str().unwrap_or_default();
    if step_type.ends_with("USER_INPUT") {
        if let Some(text) = step
            .pointer("/userInput/userResponse")
            .or_else(|| step.pointer("/userInput/text"))
            .or_else(|| step.get("content"))
            .and_then(Value::as_str)
        {
            add("userMessage", clean_antigravity_user_text(text));
        }
    } else if step_type.ends_with("PLANNER_RESPONSE") {
        let (thinking, reply) = antigravity_planner_text(step);
        if let Some(text) = thinking {
            add("reasoning", text.to_owned());
        }
        if let Some(text) = reply {
            add("agentMessage", text.to_owned());
        }
    }
    items
}

fn item_update(item: &PreviewItem, previous: Option<&TextDigest>) -> Option<(&'static str, Value)> {
    let digest = TextDigest::of(&item.text);
    if previous == Some(&digest) {
        return None;
    }
    if let Some(previous) = previous
        && let Some(prefix) = item.text.get(..previous.len)
        && TextDigest::of(prefix) == *previous
    {
        let method = match item.kind {
            "agentMessage" => Some("item/agentMessage/delta"),
            "reasoning" => Some("item/reasoning/delta"),
            _ => None,
        };
        if let Some(method) = method {
            return Some((
                method,
                json!({"itemId": item.id, "delta": &item.text[previous.len..]}),
            ));
        }
    }
    Some((
        "item/completed",
        json!({"item":{"id":item.id,"type":item.kind,"text":item.text}}),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn desktop_idle_update_preserves_read_only_binding() {
        let binding = SessionBinding {
            hub_session_id: "hub".into(),
            provider_session_id: "antigravity_original".into(),
            workspace_path: PathBuf::from("."),
            host_generation: "generation".into(),
            control_connected: false,
            execution_state: ExecutionState::Running,
            current_turn_id: None,
        };
        assert!(status_update(&binding, true, "generation").is_none());
        let update = status_update(&binding, false, "generation").unwrap();
        let refreshed = update.binding.unwrap();
        assert_eq!(refreshed.execution_state, ExecutionState::Idle);
        assert!(!refreshed.control_connected);
        assert_eq!(refreshed.provider_session_id, binding.provider_session_id);
        assert!(status_update(&refreshed, false, "generation").is_none());
    }

    #[test]
    fn desktop_preview_deduplicates_and_replaces_non_append_updates() {
        let mut item = preview_items(
            42,
            &json!({
                "type": "CORTEX_STEP_TYPE_PLANNER_RESPONSE",
                "plannerResponse": {"response": "甲"},
            }),
        )
        .pop()
        .unwrap();
        let original = TextDigest::of(&item.text);
        assert_eq!(item_update(&item, None).unwrap().0, "item/completed");
        assert!(item_update(&item, Some(&original)).is_none());
        item.text.push('乙');
        let (kind, params) = item_update(&item, Some(&original)).unwrap();
        assert_eq!(kind, "item/agentMessage/delta");
        assert_eq!(params["delta"], "乙");
        item.text = "丙丁".into();
        let (kind, params) = item_update(&item, Some(&original)).unwrap();
        assert_eq!(kind, "item/completed");
        assert_eq!(params["item"]["id"], item.id);
        assert_eq!(params["item"]["text"], "丙丁");
    }
}
