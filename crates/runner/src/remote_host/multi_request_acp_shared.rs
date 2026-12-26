use super::*;

pub(crate) struct AcpPromptParams<'a> {
    pub(crate) text: &'a str,
    pub(crate) model: Option<&'a str>,
    pub(crate) permission_mode: Option<&'a str>,
    pub(crate) effort: Option<&'a str>,
    pub(crate) image_blocks: Vec<Value>,
}

#[derive(Clone, Copy)]
pub(crate) struct AcpTurnDispatchOptions {
    pub(crate) apply_session_setters: bool,
    pub(crate) session_not_found_error: &'static str,
    pub(crate) send_failed_prefix: &'static str,
}

pub(crate) fn parse_acp_turn_prompt_params(params: &Value) -> AcpPromptParams<'_> {
    let text = params["input"]
        .as_array()
        .and_then(|arr| arr.iter().find_map(|item| item["text"].as_str()))
        .unwrap_or("");
    let model = params
        .get("model")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let permission_mode = params
        .get("permissionMode")
        .or_else(|| params.get("approvalPolicy"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let effort = params
        .get("effort")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let image_blocks: Vec<Value> = params
        .get("imageBlocks")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    AcpPromptParams {
        text,
        model,
        permission_mode,
        effort,
        image_blocks,
    }
}

pub(crate) fn should_skip_stale_acp_interrupt(
    requested_turn: Option<&str>,
    active_turn: Option<&str>,
    include_interrupted: bool,
) -> Option<Value> {
    let req_id = requested_turn.filter(|s| !s.is_empty())?;
    if active_turn == Some(req_id) {
        return None;
    }
    if include_interrupted {
        Some(json!({
            "ok": true,
            "interrupted": false,
            "already_completed": active_turn.is_none(),
            "stale_turn": active_turn.is_some(),
        }))
    } else if active_turn.is_none() {
        Some(json!({ "ok": true, "already_completed": true }))
    } else {
        Some(json!({ "ok": true, "stale_turn": true }))
    }
}

impl MultiProviderTransport {
    pub(crate) fn build_acp_thread_payload(
        &self,
        session_id: &str,
        provider: &str,
        cwd: &Path,
        name: Option<&str>,
    ) -> Value {
        let status = if self.acp_active_turns.contains_key(session_id) {
            json!({ "type": "running" })
        } else {
            json!({ "type": "idle" })
        };
        let mut thread = json!({
            "id": session_id,
            "cwd": cwd.to_string_lossy(),
            "provider": provider,
            "agent_name": provider,
            "status": status,
        });
        if let Some(name) = name {
            thread["name"] = json!(name);
        }
        json!({ "thread": thread })
    }

    pub(crate) fn dispatch_acp_turn_start(
        &mut self,
        session_id: &str,
        raw_session_id: &str,
        params: &Value,
        options: AcpTurnDispatchOptions,
    ) -> Result<Value, NativeError> {
        let prompt = parse_acp_turn_prompt_params(params);
        let turn_id = format!("turn_{}", uuid::Uuid::new_v4());

        let send_res = {
            let server = self
                .acp_servers
                .get_mut(session_id)
                .ok_or_else(|| NativeError::rejected(options.session_not_found_error))?;
            if options.apply_session_setters {
                if let Some(m) = prompt.model {
                    let _ = server.set_session_model(raw_session_id, m);
                }
                if let Some(pm) = prompt.permission_mode {
                    let _ = server.set_session_mode(raw_session_id, pm);
                }
            }
            server.send_tracked_prompt_full(
                raw_session_id,
                prompt.text,
                &turn_id,
                prompt.model,
                prompt.permission_mode,
                prompt.effort,
                &prompt.image_blocks,
            )
        };
        if let Err(err) = send_res {
            self.acp_servers.remove(session_id);
            self.acp_session_plugins.remove(session_id);
            self.acp_active_turns.remove(session_id);
            return Err(NativeError::rejected(format!(
                "{}{err}",
                options.send_failed_prefix
            )));
        }

        self.acp_active_turns
            .insert(session_id.to_string(), turn_id.clone());
        self.acp_buffered_events.push_back(json!({
            "method": "turn/started",
            "params": {
                "threadId": session_id,
                "turn": {
                    "id": turn_id.clone(),
                    "status": { "type": "inProgress" }
                }
            }
        }));

        Ok(json!({
            "turn": {
                "id": turn_id,
                "status": { "type": "inProgress" }
            }
        }))
    }

    pub(crate) fn handle_acp_turn_interrupt(
        &mut self,
        session_id: &str,
        raw_session_id: &str,
        params: &Value,
        include_interrupted: bool,
    ) -> Value {
        let requested_turn = params.get("turnId").and_then(Value::as_str);
        let active_turn = self.acp_active_turns.get(session_id).map(String::as_str);
        if let Some(skip) =
            should_skip_stale_acp_interrupt(requested_turn, active_turn, include_interrupted)
        {
            return skip;
        }
        let has_server = if let Some(server) = self.acp_servers.get_mut(session_id) {
            let _ = server.session_cancel(raw_session_id);
            true
        } else {
            false
        };
        // Keep active turn_id until `turn/completed` drains so NativeSessionHost matches turn.id.
        if !has_server {
            self.acp_active_turns.remove(session_id);
        }
        if include_interrupted {
            json!({ "ok": true, "interrupted": has_server })
        } else {
            json!({ "ok": true })
        }
    }

    pub(crate) fn unsubscribe_acp_session(&mut self, session_id: &str) -> Value {
        self.acp_servers.remove(session_id);
        self.acp_session_plugins.remove(session_id);
        self.acp_active_turns.remove(session_id);
        self.acp_pending_requests
            .retain_values(|owner| owner != session_id);
        json!({ "status": "notLoaded" })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_acp_turn_prompt_params_extracts_and_normalizes_fields() {
        let params = json!({
            "input": [
                { "type": "image", "url": "https://example.com/a.png" },
                { "type": "text", "text": "hello world" },
                { "type": "text", "text": "second" }
            ],
            "model": "  claude-sonnet  ",
            "permissionMode": "  auto  ",
            "approvalPolicy": "never",
            "effort": " high ",
            "imageBlocks": [{ "type": "image", "data": "abc" }]
        });
        let parsed = parse_acp_turn_prompt_params(&params);
        assert_eq!(parsed.text, "hello world");
        assert_eq!(parsed.model, Some("claude-sonnet"));
        assert_eq!(parsed.permission_mode, Some("auto"));
        assert_eq!(parsed.effort, Some("high"));
        assert_eq!(
            parsed.image_blocks,
            vec![json!({ "type": "image", "data": "abc" })]
        );

        let fallback_params = json!({
            "model": "   ",
            "approvalPolicy": " on-request ",
            "effort": ""
        });
        let fallback = parse_acp_turn_prompt_params(&fallback_params);
        assert_eq!(fallback.text, "");
        assert_eq!(fallback.model, None);
        assert_eq!(fallback.permission_mode, Some("on-request"));
        assert_eq!(fallback.effort, None);
        assert!(fallback.image_blocks.is_empty());
    }

    #[test]
    fn build_acp_thread_payload_reflects_running_state_and_optional_name() {
        let mut transport = MultiProviderTransport::new(None);
        let cwd = Path::new("/tmp/project");

        let idle_resume = transport.build_acp_thread_payload("acp_s1", "acp", cwd, None);
        assert_eq!(
            idle_resume,
            json!({
                "thread": {
                    "id": "acp_s1",
                    "cwd": "/tmp/project",
                    "provider": "acp",
                    "agent_name": "acp",
                    "status": { "type": "idle" }
                }
            })
        );
        assert!(idle_resume["thread"].get("name").is_none());

        transport
            .acp_active_turns
            .insert("plug_s2".into(), "turn_1".into());
        let running_read =
            transport.build_acp_thread_payload("plug_s2", "my_plugin", cwd, Some("plug_s2"));
        assert_eq!(
            running_read,
            json!({
                "thread": {
                    "id": "plug_s2",
                    "cwd": "/tmp/project",
                    "provider": "my_plugin",
                    "agent_name": "my_plugin",
                    "status": { "type": "running" },
                    "name": "plug_s2"
                }
            })
        );
    }

    #[test]
    fn stale_plugin_interrupt_guard_protects_newer_or_completed_turns() {
        assert!(should_skip_stale_acp_interrupt(None, Some("turn-2"), true).is_none());
        assert!(should_skip_stale_acp_interrupt(Some(""), Some("turn-2"), true).is_none());
        assert!(should_skip_stale_acp_interrupt(Some("turn-2"), Some("turn-2"), true).is_none());

        let stale = should_skip_stale_acp_interrupt(Some("turn-1"), Some("turn-2"), true)
            .expect("stale turn must skip cancel");
        assert_eq!(stale["ok"], true);
        assert_eq!(stale["interrupted"], false);
        assert_eq!(stale["already_completed"], false);
        assert_eq!(stale["stale_turn"], true);

        let completed = should_skip_stale_acp_interrupt(Some("turn-1"), None, true)
            .expect("completed turn must skip cancel");
        assert_eq!(completed["ok"], true);
        assert_eq!(completed["interrupted"], false);
        assert_eq!(completed["already_completed"], true);
        assert_eq!(completed["stale_turn"], false);

        // Native ACP omits `interrupted` and only emits the matching flag.
        assert!(should_skip_stale_acp_interrupt(None, Some("turn-2"), false).is_none());
        assert!(should_skip_stale_acp_interrupt(Some(""), Some("turn-2"), false).is_none());
        assert!(should_skip_stale_acp_interrupt(Some("turn-2"), Some("turn-2"), false).is_none());

        let native_stale = should_skip_stale_acp_interrupt(Some("turn-1"), Some("turn-2"), false)
            .expect("stale native turn must skip cancel");
        assert_eq!(native_stale, json!({ "ok": true, "stale_turn": true }));

        let native_completed = should_skip_stale_acp_interrupt(Some("turn-1"), None, false)
            .expect("completed native turn must skip cancel");
        assert_eq!(
            native_completed,
            json!({ "ok": true, "already_completed": true })
        );
    }

    #[test]
    fn handle_acp_turn_interrupt_clears_active_turn_without_server_and_preserves_shapes() {
        let mut transport = MultiProviderTransport::new(None);
        transport
            .acp_active_turns
            .insert("acp_s1".into(), "turn-1".into());
        let native_res = transport.handle_acp_turn_interrupt(
            "acp_s1",
            "s1",
            &json!({ "threadId": "acp_s1", "turnId": "turn-1" }),
            false,
        );
        assert_eq!(native_res, json!({ "ok": true }));
        assert!(!transport.acp_active_turns.contains_key("acp_s1"));

        transport
            .acp_active_turns
            .insert("plug_s1".into(), "turn-2".into());
        let plugin_res = transport.handle_acp_turn_interrupt(
            "plug_s1",
            "s1",
            &json!({ "threadId": "plug_s1", "turnId": "turn-2" }),
            true,
        );
        assert_eq!(plugin_res, json!({ "ok": true, "interrupted": false }));
        assert!(!transport.acp_active_turns.contains_key("plug_s1"));
    }

    #[test]
    fn unsubscribe_acp_session_clears_all_session_maps_and_preserves_other_sessions() {
        let mut transport = MultiProviderTransport::new(None);
        transport
            .acp_session_plugins
            .insert("plug_s1".into(), "my_plugin".into());
        transport
            .acp_session_plugins
            .insert("plug_other".into(), "my_plugin".into());
        transport
            .acp_active_turns
            .insert("plug_s1".into(), "turn-1".into());
        transport
            .acp_active_turns
            .insert("plug_other".into(), "turn-2".into());
        transport
            .acp_pending_requests
            .insert("req-1".into(), "plug_s1".into());
        transport
            .acp_pending_requests
            .insert("req-2".into(), "plug_other".into());

        let resp = transport.unsubscribe_acp_session("plug_s1");
        assert_eq!(resp, json!({ "status": "notLoaded" }));
        assert!(!transport.acp_servers.contains_key("plug_s1"));
        assert!(!transport.acp_session_plugins.contains_key("plug_s1"));
        assert!(!transport.acp_active_turns.contains_key("plug_s1"));
        assert!(!transport.acp_pending_requests.contains_key("req-1"));

        assert_eq!(
            transport
                .acp_session_plugins
                .get("plug_other")
                .map(String::as_str),
            Some("my_plugin")
        );
        assert_eq!(
            transport
                .acp_active_turns
                .get("plug_other")
                .map(String::as_str),
            Some("turn-2")
        );
        assert_eq!(
            transport
                .acp_pending_requests
                .get("req-2")
                .map(String::as_str),
            Some("plug_other")
        );
    }

    #[test]
    fn dispatch_acp_turn_start_reports_provider_specific_missing_session_errors() {
        let mut transport = MultiProviderTransport::new(None);
        let native_err = transport
            .dispatch_acp_turn_start(
                "acp_missing",
                "missing",
                &json!({ "input": [{ "text": "hi" }] }),
                AcpTurnDispatchOptions {
                    apply_session_setters: true,
                    session_not_found_error: "acp_session_not_found",
                    send_failed_prefix: "acp_send_failed: ",
                },
            )
            .expect_err("missing native ACP server must fail");
        assert_eq!(native_err.code, "acp_session_not_found");

        let plugin_err = transport
            .dispatch_acp_turn_start(
                "plug_missing",
                "missing",
                &json!({ "input": [{ "text": "hi" }] }),
                AcpTurnDispatchOptions {
                    apply_session_setters: false,
                    session_not_found_error: "plugin_session_not_found",
                    send_failed_prefix: "plugin_send_failed:",
                },
            )
            .expect_err("missing plugin server must fail");
        assert_eq!(plugin_err.code, "plugin_session_not_found");
    }
}
