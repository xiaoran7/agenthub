use super::*;
use crate::collectors::{AgentStreamOutcome, AgentTurnUpdate, CollectorError, TurnOptions};

#[derive(Clone, Copy)]
pub(crate) enum ToolItemIdFormat {
    Static(&'static str),
    WithTurnId(&'static str),
}

impl ToolItemIdFormat {
    fn format(self, turn_id: &str) -> String {
        match self {
            Self::Static(id) => id.to_owned(),
            Self::WithTurnId(prefix) => format!("{prefix}:{turn_id}"),
        }
    }
}

#[derive(Clone, Copy)]
pub(crate) enum RealSessionIdFormat {
    PrefixIfMissing(&'static str),
    AlwaysPrefix(&'static str),
}

impl RealSessionIdFormat {
    fn format(self, real_id: &str) -> String {
        match self {
            Self::PrefixIfMissing(prefix) => {
                if real_id.starts_with(prefix) {
                    real_id.to_owned()
                } else {
                    format!("{prefix}{real_id}")
                }
            }
            Self::AlwaysPrefix(prefix) => format!("{prefix}{real_id}"),
        }
    }
}

#[derive(Clone, Copy)]
pub(crate) enum TokenUsageShape {
    Full,
    Compact,
}

#[derive(Clone)]
pub(crate) struct FallbackTurnConfig {
    pub(crate) agent: AgentType,
    pub(crate) message_item_prefix: &'static str,
    pub(crate) tool_item_id: ToolItemIdFormat,
    pub(crate) real_session_id: RealSessionIdFormat,
    pub(crate) token_usage_shape: TokenUsageShape,
    pub(crate) context_window_resolver: Option<fn(&str) -> u64>,
    pub(crate) format_error: fn(&CollectorError) -> String,
}

pub(crate) fn default_turn_error(err: &CollectorError) -> String {
    err.to_string()
}

pub(crate) struct FallbackTurnRequest {
    pub(crate) binary: PathBuf,
    pub(crate) cwd: Option<PathBuf>,
    pub(crate) session_id: String,
    pub(crate) raw_id: String,
    pub(crate) turn_id: String,
    pub(crate) text: String,
    pub(crate) model: Option<String>,
    pub(crate) permission_mode: Option<String>,
    pub(crate) effort: Option<String>,
    pub(crate) session_exists: Option<bool>,
    pub(crate) claude_desktop: bool,
    pub(crate) cancel: Arc<AtomicBool>,
    pub(crate) events_queue: Arc<Mutex<VecDeque<Value>>>,
}

pub(crate) fn spawn_fallback_streaming_turn(config: FallbackTurnConfig, req: FallbackTurnRequest) {
    std::thread::spawn(move || {
        let FallbackTurnRequest {
            binary,
            cwd,
            session_id,
            raw_id,
            turn_id,
            text,
            model,
            permission_mode,
            effort,
            session_exists,
            claude_desktop,
            cancel,
            events_queue,
        } = req;
        let agent = config.agent.clone();
        execute_fallback_turn(
            &config,
            &session_id,
            &turn_id,
            model.as_deref(),
            &cancel,
            &events_queue,
            |mut on_update| {
                crate::collectors::run_agent_session_turn_streaming(
                    agent,
                    binary,
                    cwd.as_deref(),
                    &raw_id,
                    &text,
                    TurnOptions {
                        model: model.as_deref(),
                        permission_mode: permission_mode.as_deref(),
                        reasoning_effort: effort.as_deref(),
                        session_exists,
                        claude_desktop,
                    },
                    crate::collectors::NO_TURN_TIMEOUT,
                    &cancel,
                    move |update| on_update.handle(update),
                )
            },
        );
    });
}

fn execute_fallback_turn<F>(
    config: &FallbackTurnConfig,
    session_id: &str,
    turn_id: &str,
    model: Option<&str>,
    cancel: &AtomicBool,
    events_queue: &Arc<Mutex<VecDeque<Value>>>,
    runner: F,
) where
    F: FnOnce(FallbackUpdateHandler) -> Result<AgentStreamOutcome, CollectorError>,
{
    let emitted_text = Arc::new(AtomicBool::new(false));
    let on_update = FallbackUpdateHandler {
        events_queue: events_queue.clone(),
        session_id: session_id.to_owned(),
        turn_id: turn_id.to_owned(),
        message_item_prefix: config.message_item_prefix,
        tool_item_id: config.tool_item_id,
        emitted_text: emitted_text.clone(),
    };

    let outcome = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| runner(on_update)));

    if let Ok(mut q) = events_queue.lock() {
        let status_type = if matches!(outcome, Ok(Ok(_))) {
            "completed"
        } else if cancel.load(Ordering::SeqCst)
            || matches!(outcome, Ok(Err(CollectorError::Cancelled { .. })))
        {
            "interrupted"
        } else {
            "failed"
        };
        let mut completed_params = json!({
            "threadId": session_id,
            "turn": {
                "id": turn_id,
                "status": status_type
            }
        });
        if let Ok(Ok(ref res)) = outcome {
            if !emitted_text.load(Ordering::Relaxed) && !res.response.is_empty() {
                q.push_back(json!({
                    "method": "item/agentMessage/delta",
                    "params": {
                        "threadId": session_id,
                        "turnId": turn_id,
                        "itemId": format!("{}:{turn_id}", config.message_item_prefix),
                        "delta": &res.response
                    }
                }));
            }
            completed_params["turn"]["output"] = json!(&res.response);
            if let Some(ref real_id) = res.session_id {
                completed_params["realSessionId"] = json!(config.real_session_id.format(real_id));
            }
            if let Some(usage) = res.usage {
                let token_usage = match config.token_usage_shape {
                    TokenUsageShape::Full => {
                        let window = usage.window.or_else(|| {
                            model.and_then(|m| config.context_window_resolver.map(|f| f(m)))
                        });
                        json!({
                            "used": usage.used,
                            "last": {"inputTokens": usage.used},
                            "window": window,
                            "modelContextWindow": window
                        })
                    }
                    TokenUsageShape::Compact => json!({
                        "last": {"inputTokens": usage.used},
                        "modelContextWindow": usage.window
                    }),
                };
                q.push_back(json!({
                    "method": "thread/tokenUsage/updated",
                    "params": {
                        "threadId": session_id,
                        "turnId": turn_id,
                        "tokenUsage": token_usage
                    }
                }));
            }
        } else if !cancel.load(Ordering::Relaxed) {
            let err_str = match outcome {
                Ok(Err(ref err)) => (config.format_error)(err),
                _ => "进程执行异常中断".to_string(),
            };
            q.push_back(json!({
                "method": "error",
                "params": {
                    "threadId": session_id,
                    "turnId": turn_id,
                    "willRetry": false,
                    "error": { "message": &err_str }
                }
            }));
            completed_params["turn"]["error"] = json!(err_str);
        }
        q.push_back(json!({
            "method": "turn/completed",
            "params": completed_params
        }));
    }
}

#[derive(Clone)]
struct FallbackUpdateHandler {
    events_queue: Arc<Mutex<VecDeque<Value>>>,
    session_id: String,
    turn_id: String,
    message_item_prefix: &'static str,
    tool_item_id: ToolItemIdFormat,
    emitted_text: Arc<AtomicBool>,
}

impl FallbackUpdateHandler {
    fn handle(&mut self, update: AgentTurnUpdate) {
        match update {
            AgentTurnUpdate::AssistantDelta(delta) => {
                if !delta.is_empty() {
                    self.emitted_text.store(true, Ordering::Relaxed);
                }
                if let Ok(mut q) = self.events_queue.lock() {
                    q.push_back(json!({
                        "method": "item/agentMessage/delta",
                        "params": {
                            "threadId": self.session_id,
                            "turnId": self.turn_id,
                            "itemId": format!("{}:{}", self.message_item_prefix, self.turn_id),
                            "delta": delta
                        }
                    }));
                }
            }
            AgentTurnUpdate::AssistantMessage(msg) => {
                if !msg.is_empty() {
                    self.emitted_text.store(true, Ordering::Relaxed);
                }
                if let Ok(mut q) = self.events_queue.lock() {
                    q.push_back(json!({
                        "method": "item/agentMessage/delta",
                        "params": {
                            "threadId": self.session_id,
                            "turnId": self.turn_id,
                            "itemId": format!("{}:{}", self.message_item_prefix, self.turn_id),
                            "delta": msg
                        }
                    }));
                }
            }
            AgentTurnUpdate::Activity(activity) => {
                if let Ok(mut q) = self.events_queue.lock() {
                    q.push_back(json!({
                        "method": "item/started",
                        "params": {
                            "threadId": self.session_id,
                            "turnId": self.turn_id,
                            "item": {
                                "id": self.tool_item_id.format(&self.turn_id),
                                "type": "commandExecution",
                                "toolName": activity
                            }
                        }
                    }));
                }
            }
        }
    }
}

pub(crate) trait InterruptibleSession {
    fn interrupt_session(&mut self);
}

impl InterruptibleSession for AntigravityProcessSession {
    fn interrupt_session(&mut self) {
        let _ = self.interrupt();
    }
}

impl InterruptibleSession for ClaudeProcessSession {
    fn interrupt_session(&mut self) {
        let _ = self.interrupt();
    }
}

pub(crate) fn handle_turn_interrupt<S: InterruptibleSession>(
    params: &Value,
    active_turns: &mut HashMap<String, String>,
    sessions: &mut HashMap<String, S>,
    cancels: &HashMap<String, Arc<AtomicBool>>,
    extra_cancel: Option<fn(&str) -> bool>,
) -> Value {
    let session_id = params["threadId"].as_str().unwrap_or("");
    if let Some(req_turn_id) = params
        .get("turnId")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
    {
        match active_turns.get(session_id).map(String::as_str) {
            None => return json!({"ok": true, "already_completed": true}),
            Some(active) if active != req_turn_id => {
                return json!({"ok": true, "stale_turn": true});
            }
            Some(_) => {}
        }
    }
    let has_session = if let Some(session) = sessions.get_mut(session_id) {
        session.interrupt_session();
        true
    } else {
        false
    };
    let has_cancel = if let Some(cancel) = cancels.get(session_id) {
        cancel.store(true, Ordering::SeqCst);
        true
    } else {
        false
    };
    let extra_cancelled = extra_cancel.is_some_and(|cancel_fn| cancel_fn(session_id));
    // Keep active turn_id until `turn/completed` drains so NativeSessionHost matches turn.id.
    if !has_session && !has_cancel && !extra_cancelled {
        active_turns.remove(session_id);
    }
    json!({"ok": true})
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::collectors::ContextUsage;

    fn antigravity_config() -> FallbackTurnConfig {
        FallbackTurnConfig {
            agent: AgentType::Antigravity,
            message_item_prefix: "antigravity_msg",
            tool_item_id: ToolItemIdFormat::Static("antigravity_tool"),
            real_session_id: RealSessionIdFormat::PrefixIfMissing("antigravity_"),
            token_usage_shape: TokenUsageShape::Full,
            context_window_resolver: Some(|model| {
                if model == "gemini-test" {
                    128_000
                } else {
                    64_000
                }
            }),
            format_error: |err| format!("custom:{err}"),
        }
    }

    fn claude_config() -> FallbackTurnConfig {
        FallbackTurnConfig {
            agent: AgentType::ClaudeCode,
            message_item_prefix: "claude_msg",
            tool_item_id: ToolItemIdFormat::WithTurnId("claude_tool"),
            real_session_id: RealSessionIdFormat::AlwaysPrefix("claude_"),
            token_usage_shape: TokenUsageShape::Compact,
            context_window_resolver: None,
            format_error: default_turn_error,
        }
    }

    #[test]
    fn translates_updates_and_preserves_provider_payload_differences() {
        let ag_events = Arc::new(Mutex::new(VecDeque::new()));
        let cancel = AtomicBool::new(false);
        execute_fallback_turn(
            &antigravity_config(),
            "antigravity_s1",
            "turn_1",
            Some("gemini-test"),
            &cancel,
            &ag_events,
            |mut on_update| {
                on_update.handle(AgentTurnUpdate::Activity("bash"));
                on_update.handle(AgentTurnUpdate::AssistantDelta("hello ".into()));
                on_update.handle(AgentTurnUpdate::AssistantMessage("world".into()));
                Ok(AgentStreamOutcome {
                    response: "hello world".into(),
                    session_id: Some("antigravity_real".into()),
                    usage: Some(ContextUsage {
                        used: 512,
                        window: None,
                    }),
                })
            },
        );
        let ag_list: Vec<Value> = ag_events.lock().unwrap().drain(..).collect();
        assert_eq!(ag_list.len(), 5);
        assert_eq!(ag_list[0]["method"], "item/started");
        assert_eq!(ag_list[0]["params"]["item"]["id"], "antigravity_tool");
        assert_eq!(ag_list[0]["params"]["item"]["toolName"], "bash");
        assert_eq!(ag_list[1]["method"], "item/agentMessage/delta");
        assert_eq!(ag_list[1]["params"]["itemId"], "antigravity_msg:turn_1");
        assert_eq!(ag_list[1]["params"]["delta"], "hello ");
        assert_eq!(ag_list[2]["method"], "item/agentMessage/delta");
        assert_eq!(ag_list[2]["params"]["delta"], "world");
        assert_eq!(ag_list[3]["method"], "thread/tokenUsage/updated");
        assert_eq!(
            ag_list[3]["params"]["tokenUsage"],
            json!({
                "used": 512,
                "last": {"inputTokens": 512},
                "window": 128_000,
                "modelContextWindow": 128_000
            })
        );
        assert_eq!(ag_list[4]["method"], "turn/completed");
        assert_eq!(ag_list[4]["params"]["realSessionId"], "antigravity_real");
        assert_eq!(ag_list[4]["params"]["turn"]["status"], "completed");
        assert_eq!(ag_list[4]["params"]["turn"]["output"], "hello world");

        let claude_events = Arc::new(Mutex::new(VecDeque::new()));
        execute_fallback_turn(
            &claude_config(),
            "claude_s1",
            "turn_2",
            None,
            &cancel,
            &claude_events,
            |mut on_update| {
                on_update.handle(AgentTurnUpdate::Activity("Read"));
                on_update.handle(AgentTurnUpdate::AssistantDelta("ok".into()));
                Ok(AgentStreamOutcome {
                    response: "ok".into(),
                    session_id: Some("claude_raw".into()),
                    usage: Some(ContextUsage {
                        used: 200,
                        window: Some(200_000),
                    }),
                })
            },
        );
        let claude_list: Vec<Value> = claude_events.lock().unwrap().drain(..).collect();
        assert_eq!(claude_list.len(), 4);
        assert_eq!(claude_list[0]["params"]["item"]["id"], "claude_tool:turn_2");
        assert_eq!(claude_list[1]["params"]["itemId"], "claude_msg:turn_2");
        assert_eq!(
            claude_list[2]["params"]["tokenUsage"],
            json!({
                "last": {"inputTokens": 200},
                "modelContextWindow": 200_000
            })
        );
        assert_eq!(
            claude_list[3]["params"]["realSessionId"],
            "claude_claude_raw"
        );
    }

    #[test]
    fn backfills_response_only_when_no_non_empty_delta_streamed() {
        let events = Arc::new(Mutex::new(VecDeque::new()));
        let cancel = AtomicBool::new(false);
        execute_fallback_turn(
            &claude_config(),
            "claude_s1",
            "turn_empty",
            None,
            &cancel,
            &events,
            |mut on_update| {
                on_update.handle(AgentTurnUpdate::AssistantDelta(String::new()));
                Ok(AgentStreamOutcome {
                    response: "final answer".into(),
                    session_id: None,
                    usage: None,
                })
            },
        );
        let list: Vec<Value> = events.lock().unwrap().drain(..).collect();
        assert_eq!(list.len(), 3);
        assert_eq!(list[0]["params"]["delta"], "");
        assert_eq!(list[1]["method"], "item/agentMessage/delta");
        assert_eq!(list[1]["params"]["itemId"], "claude_msg:turn_empty");
        assert_eq!(list[1]["params"]["delta"], "final answer");
        assert_eq!(list[2]["method"], "turn/completed");
        assert_eq!(list[2]["params"]["turn"]["output"], "final answer");
    }

    #[test]
    fn recovers_from_panic_and_emits_failed_error_events() {
        let events = Arc::new(Mutex::new(VecDeque::new()));
        let cancel = AtomicBool::new(false);
        execute_fallback_turn(
            &antigravity_config(),
            "antigravity_s1",
            "turn_panic",
            None,
            &cancel,
            &events,
            |_on_update| -> Result<AgentStreamOutcome, CollectorError> {
                panic!("simulated worker panic");
            },
        );
        let list: Vec<Value> = events.lock().unwrap().drain(..).collect();
        assert_eq!(list.len(), 2);
        assert_eq!(list[0]["method"], "error");
        assert_eq!(list[0]["params"]["error"]["message"], "进程执行异常中断");
        assert_eq!(list[0]["params"]["willRetry"], false);
        assert_eq!(list[1]["method"], "turn/completed");
        assert_eq!(list[1]["params"]["turn"]["status"], "failed");
        assert_eq!(list[1]["params"]["turn"]["error"], "进程执行异常中断");
    }

    #[test]
    fn formats_errors_and_respects_cancel_flag() {
        let err_events = Arc::new(Mutex::new(VecDeque::new()));
        let cancel = AtomicBool::new(false);
        execute_fallback_turn(
            &antigravity_config(),
            "antigravity_s1",
            "turn_err",
            None,
            &cancel,
            &err_events,
            |_on_update| {
                Err(CollectorError::Protocol {
                    program: "agy".into(),
                    code: "boom".into(),
                    message: "bad wire".into(),
                })
            },
        );
        let err_list: Vec<Value> = err_events.lock().unwrap().drain(..).collect();
        assert_eq!(err_list.len(), 2);
        assert!(
            err_list[0]["params"]["error"]["message"]
                .as_str()
                .unwrap()
                .starts_with("custom:")
        );
        assert_eq!(err_list[1]["params"]["turn"]["status"], "failed");

        let cancelled_events = Arc::new(Mutex::new(VecDeque::new()));
        let cancel = AtomicBool::new(true);
        execute_fallback_turn(
            &claude_config(),
            "claude_s1",
            "turn_cancel",
            None,
            &cancel,
            &cancelled_events,
            |_on_update| {
                Err(CollectorError::Cancelled {
                    program: "claude".into(),
                })
            },
        );
        let cancelled_list: Vec<Value> = cancelled_events.lock().unwrap().drain(..).collect();
        assert_eq!(cancelled_list.len(), 1);
        assert_eq!(cancelled_list[0]["method"], "turn/completed");
        assert_eq!(cancelled_list[0]["params"]["turn"]["status"], "interrupted");
    }

    struct StubSession {
        interrupted: bool,
    }

    impl InterruptibleSession for StubSession {
        fn interrupt_session(&mut self) {
            self.interrupted = true;
        }
    }

    #[test]
    fn interrupt_helper_handles_staleness_cancellation_and_cleanup() {
        let mut active_turns = HashMap::new();
        let mut sessions: HashMap<String, StubSession> = HashMap::new();
        let mut cancels: HashMap<String, Arc<AtomicBool>> = HashMap::new();

        // Missing active turn -> already_completed
        let res = handle_turn_interrupt(
            &json!({"threadId": "s1", "turnId": "t1"}),
            &mut active_turns,
            &mut sessions,
            &cancels,
            None,
        );
        assert_eq!(res, json!({"ok": true, "already_completed": true}));

        // Mismatched turnId -> stale_turn
        active_turns.insert("s1".into(), "t2".into());
        let res = handle_turn_interrupt(
            &json!({"threadId": "s1", "turnId": "t1"}),
            &mut active_turns,
            &mut sessions,
            &cancels,
            None,
        );
        assert_eq!(res, json!({"ok": true, "stale_turn": true}));
        assert_eq!(active_turns.get("s1").map(String::as_str), Some("t2"));

        // Matching turnId with session + cancel -> interrupts both and keeps active_turn
        sessions.insert("s1".into(), StubSession { interrupted: false });
        let cancel_flag = Arc::new(AtomicBool::new(false));
        cancels.insert("s1".into(), cancel_flag.clone());
        let res = handle_turn_interrupt(
            &json!({"threadId": "s1", "turnId": "t2"}),
            &mut active_turns,
            &mut sessions,
            &cancels,
            None,
        );
        assert_eq!(res, json!({"ok": true}));
        assert!(sessions["s1"].interrupted);
        assert!(cancel_flag.load(Ordering::SeqCst));
        assert_eq!(active_turns.get("s1").map(String::as_str), Some("t2"));

        // Extra cancel callback returning true keeps active_turn even without session/cancel
        sessions.remove("s1");
        cancels.remove("s1");
        let res = handle_turn_interrupt(
            &json!({"threadId": "s1", "turnId": "t2"}),
            &mut active_turns,
            &mut sessions,
            &cancels,
            Some(|sid| sid == "s1"),
        );
        assert_eq!(res, json!({"ok": true}));
        assert_eq!(active_turns.get("s1").map(String::as_str), Some("t2"));

        // No session, no cancel, and extra_cancel returning false -> removes active_turn
        let res = handle_turn_interrupt(
            &json!({"threadId": "s1", "turnId": "t2"}),
            &mut active_turns,
            &mut sessions,
            &cancels,
            Some(|_| false),
        );
        assert_eq!(res, json!({"ok": true}));
        assert!(!active_turns.contains_key("s1"));
    }
}
