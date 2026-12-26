use super::multi_request_acp_shared::AcpTurnDispatchOptions;
use super::*;

impl MultiProviderTransport {
    pub(crate) fn handle_acp_request(
        &mut self,
        method: &str,
        params: Value,
    ) -> Result<Value, NativeError> {
        match method {
            "thread/read" => {
                let session_id = params["threadId"].as_str().unwrap_or("");
                let raw_session_id = session_id.strip_prefix("acp_").unwrap_or(session_id);
                let exists = !raw_session_id.is_empty()
                    && (self.acp_servers.contains_key(session_id)
                        || self.acp_active_turns.contains_key(session_id)
                        || self.acp_cached_cwds.contains_key(session_id));
                if !exists {
                    return Err(NativeError::rejected("native_session_not_found"));
                }
                let cwd = self
                    .acp_cached_cwds
                    .get(session_id)
                    .cloned()
                    .unwrap_or_else(|| PathBuf::from("."));
                Ok(self.build_acp_thread_payload(session_id, "acp", &cwd, Some(session_id)))
            }
            "thread/resume" => {
                let session_id = params["threadId"].as_str().unwrap_or("");
                let raw_session_id = session_id.strip_prefix("acp_").unwrap_or(session_id);
                let exists = !raw_session_id.is_empty()
                    && (self.acp_servers.contains_key(session_id)
                        || self.acp_active_turns.contains_key(session_id)
                        || self.acp_cached_cwds.contains_key(session_id));
                if !exists {
                    return Err(NativeError::rejected("native_session_not_found"));
                }
                let cwd = self
                    .acp_cached_cwds
                    .get(session_id)
                    .cloned()
                    .unwrap_or_else(|| PathBuf::from("."));
                // Keep `thread/resume` side-effect free: do not eagerly spawn an ACP server or
                // invoke `session/load` just from inspecting a session. `turn/start` lazily loads
                // the ACP runtime only when the user actually sends a prompt.
                Ok(self.build_acp_thread_payload(session_id, "acp", &cwd, None))
            }
            "turn/start" => {
                let session_id = params["threadId"].as_str().unwrap_or("");
                let raw_session_id = session_id.strip_prefix("acp_").unwrap_or(session_id);
                if !self.acp_servers.contains_key(session_id)
                    && let Some(cwd) = self.acp_cached_cwds.get(session_id).cloned()
                {
                    let binary_path = crate::collectors::discover_acp_binary()
                        .ok_or_else(|| NativeError::rejected("acp_binary_not_found"))?;
                    let mut server =
                        AcpAppServer::start(&binary_path, &[], Duration::from_secs(20))
                            .map_err(|e| NativeError::rejected(format!("acp_start_failed: {e}")))?;
                    let cwd_opt = (!cwd.as_os_str().is_empty() && cwd != Path::new("."))
                        .then_some(cwd.as_path());
                    server
                        .session_load_with_cwd(raw_session_id, cwd_opt)
                        .map_err(|e| NativeError::rejected(format!("acp_resume_failed: {e}")))?;
                    self.acp_servers.insert(session_id.to_string(), server);
                }
                self.dispatch_acp_turn_start(
                    session_id,
                    raw_session_id,
                    &params,
                    AcpTurnDispatchOptions {
                        apply_session_setters: true,
                        session_not_found_error: "acp_session_not_found",
                        send_failed_prefix: "acp_send_failed: ",
                    },
                )
            }
            "turn/interrupt" => {
                let session_id = params["threadId"].as_str().unwrap_or("");
                let raw_session_id = session_id.strip_prefix("acp_").unwrap_or(session_id);
                Ok(self.handle_acp_turn_interrupt(session_id, raw_session_id, &params, false))
            }
            "thread/unsubscribe" => {
                let session_id = params["threadId"].as_str().unwrap_or("");
                Ok(self.unsubscribe_acp_session(session_id))
            }
            "thread/archive" | "thread/unarchive" => Ok(json!({"ok": true})),
            _ => Err(NativeError::rejected(format!(
                "unsupported_acp_method:{method}"
            ))),
        }
    }
}
