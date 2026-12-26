use super::*;

fn format_antigravity_turn_error(err: &crate::collectors::CollectorError) -> String {
    match err {
        crate::collectors::CollectorError::Start { program, source }
            if source.kind() == std::io::ErrorKind::NotFound =>
        {
            format!(
                "未找到 Antigravity CLI 可执行文件 ({program})：当前仅发现桌面端历史会话，请安装官方 `agy` CLI 或设置环境变量 `ANTIGRAVITY_BINARY` 后重试。"
            )
        }
        other => other.to_string(),
    }
}

fn map_antigravity_prepare_error(err: crate::collectors::CollectorError) -> NativeError {
    match err {
        crate::collectors::CollectorError::Protocol { code, .. }
            if matches!(
                code.as_str(),
                "external_session_not_resumable" | "antigravity_session_not_found"
            ) =>
        {
            NativeError::rejected(code)
        }
        crate::collectors::CollectorError::Cancelled { .. } => {
            NativeError::rejected("turn_cancelled")
        }
        crate::collectors::CollectorError::Io { .. }
        | crate::collectors::CollectorError::Timeout { .. } => {
            NativeError::rejected("antigravity_daemon_unreachable")
        }
        _ => NativeError::rejected("antigravity_turn_start_failed"),
    }
}

impl MultiProviderTransport {
    fn ensure_antigravity_daemon(
        &mut self,
    ) -> Result<crate::collectors::AntigravityDaemonEndpoint, NativeError> {
        #[cfg(test)]
        if self.skip_antigravity_daemon {
            return Err(NativeError::rejected("antigravity_not_available"));
        }
        #[cfg(windows)]
        if let Some(server) = &mut self.antigravity_desktop {
            if server
                .is_running()
                .map_err(|_| NativeError::rejected("antigravity_daemon_unreachable"))?
            {
                return Ok(server.endpoint.clone());
            }
            self.antigravity_desktop = None;
        }
        if let Some(endpoint) = crate::collectors::discover_live_antigravity_daemon_fresh() {
            return Ok(endpoint);
        }
        #[cfg(windows)]
        if let Some(root) = crate::collectors::antigravity_desktop_dir() {
            let server = crate::collectors::antigravity::desktop::DesktopServer::start(&root)
                .map_err(|_| NativeError::rejected("antigravity_start_failed"))?;
            let endpoint = server.endpoint.clone();
            self.antigravity_desktop = Some(server);
            return Ok(endpoint);
        }
        Err(NativeError::rejected("antigravity_not_available"))
    }

    fn resolve_antigravity_cwd_with_detail(
        &mut self,
        session_id: &str,
        param_cwd: Option<&str>,
        detail: Option<&crate::collectors::AntigravitySessionLookup>,
    ) -> Option<(PathBuf, Option<String>, bool)> {
        let raw_id = session_id
            .strip_prefix("antigravity_")
            .unwrap_or(session_id);
        let cached = self
            .antigravity_cached_cwds
            .get(session_id)
            .or_else(|| self.antigravity_cached_cwds.get(raw_id))
            .filter(|p| !p.as_os_str().is_empty() && *p != Path::new("."))
            .cloned();
        let param_path = param_cwd
            .map(str::trim)
            .filter(|s| !s.is_empty() && *s != ".")
            .map(|s| {
                let p = PathBuf::from(s);
                dunce::canonicalize(&p).unwrap_or(p)
            });

        if let Some(det) = detail
            && let Some(ref model) = det.model
            && !self.antigravity_cached_models.contains_key(session_id)
        {
            self.antigravity_cached_models
                .insert(session_id.to_string(), model.clone());
            self.antigravity_cached_models
                .insert(raw_id.to_string(), model.clone());
        }

        let resolved = cached
            .or_else(|| {
                detail
                    .map(|d| d.cwd.clone())
                    .filter(|p| !p.as_os_str().is_empty() && *p != Path::new("."))
            })
            .or(param_path);
        if let Some(ref cwd) = resolved {
            self.antigravity_cached_cwds
                .insert(session_id.to_string(), cwd.clone());
            self.antigravity_cached_cwds
                .insert(raw_id.to_string(), cwd.clone());
        }
        let title = detail.and_then(|d| d.title.clone());
        let is_running = detail.is_some_and(|d| d.is_running)
            || self.antigravity_active_turns.contains_key(session_id);
        resolved.map(|cwd| (cwd, title, is_running))
    }

    fn resolve_antigravity_cwd(
        &mut self,
        session_id: &str,
        param_cwd: Option<&str>,
    ) -> Option<(PathBuf, Option<String>, bool)> {
        let raw_id = session_id
            .strip_prefix("antigravity_")
            .unwrap_or(session_id);
        let detail = crate::collectors::find_antigravity_session_detail(raw_id)
            .ok()
            .flatten();
        self.resolve_antigravity_cwd_with_detail(session_id, param_cwd, detail.as_ref())
    }

    fn resolve_existing_antigravity_session(
        &mut self,
        session_id: &str,
        param_cwd: Option<&str>,
    ) -> Result<(PathBuf, Option<String>, bool), NativeError> {
        let raw_id = session_id
            .strip_prefix("antigravity_")
            .unwrap_or(session_id);
        if !crate::collectors::antigravity::is_safe_antigravity_session_id(raw_id) {
            return Err(NativeError::rejected("native_session_not_found"));
        }
        let in_memory = self.antigravity_sessions.contains_key(session_id)
            || self.antigravity_active_turns.contains_key(session_id)
            || self.antigravity_known_real_ids.contains(session_id)
            || self.antigravity_known_real_ids.contains(raw_id)
            || self.antigravity_cached_cwds.contains_key(session_id)
            || self.antigravity_cached_cwds.contains_key(raw_id);
        let detail = crate::collectors::find_antigravity_session_detail(raw_id)
            .ok()
            .flatten();
        if !in_memory && detail.is_none() {
            return Err(NativeError::rejected("native_session_not_found"));
        }
        let live_busy = self.antigravity_daemon().and_then(|endpoint| {
            crate::collectors::antigravity::query_live_session_busy(&endpoint, raw_id)
                .ok()
                .flatten()
        });
        let (cwd, title, cached_busy) = self
            .resolve_antigravity_cwd_with_detail(session_id, param_cwd, detail.as_ref())
            .unwrap_or_else(|| {
                (
                    PathBuf::from("."),
                    detail.as_ref().and_then(|entry| entry.title.clone()),
                    detail.as_ref().is_some_and(|entry| entry.is_running),
                )
            });
        let busy = self.antigravity_active_turns.contains_key(session_id)
            || live_busy.unwrap_or(cached_busy);
        Ok((cwd, title, busy))
    }

    pub(crate) fn start_antigravity_thread(
        &mut self,
        params: &Value,
    ) -> Result<Value, NativeError> {
        let cwd = params["cwd"].as_str().unwrap_or(".");
        let model = params["model"]
            .as_str()
            .map(str::trim)
            .filter(|name| !name.is_empty());
        let session_id =
            if crate::collectors::is_antigravity_cli_available(&self.antigravity_binary) {
                format!("antigravity_{}", uuid::Uuid::new_v4())
            } else {
                let daemon = self.ensure_antigravity_daemon()?;
                let raw_id = crate::collectors::antigravity::start_daemon_cascade(
                    &daemon,
                    Some(Path::new(cwd)),
                    model,
                )
                .map_err(|_| NativeError::uncertain("provider_missing_native_id"))?;
                let native_id = format!("antigravity_{raw_id}");
                self.antigravity_known_real_ids.insert(native_id.clone());
                native_id
            };
        self.antigravity_cached_cwds
            .insert(session_id.clone(), PathBuf::from(cwd));
        if let Some(model) = model {
            self.antigravity_cached_models
                .insert(session_id.clone(), model.to_owned());
        }
        Ok(json!({
            "thread": {
                "id": session_id,
                "cwd": cwd,
                "status": { "type": "idle" }
            }
        }))
    }

    pub(crate) fn handle_antigravity_request(
        &mut self,
        method: &str,
        params: Value,
    ) -> Result<Value, NativeError> {
        match method {
            "thread/read" => {
                let session_id = params["threadId"].as_str().unwrap_or("");
                let raw_id = session_id
                    .strip_prefix("antigravity_")
                    .unwrap_or(session_id);
                let (cwd, title, is_running) =
                    self.resolve_existing_antigravity_session(session_id, params["cwd"].as_str())?;
                let status = if is_running {
                    json!({ "type": "running" })
                } else {
                    json!({ "type": "idle" })
                };
                Ok(json!({
                    "thread": {
                        "id": session_id,
                        "cwd": cwd.to_string_lossy(),
                        "status": status,
                        "name": title.unwrap_or_else(|| raw_id.to_string())
                    }
                }))
            }
            "thread/resume" => {
                if !crate::collectors::is_antigravity_cli_available(&self.antigravity_binary) {
                    self.ensure_antigravity_daemon()?;
                }
                let session_id = params["threadId"].as_str().unwrap_or("");
                let raw_id = session_id
                    .strip_prefix("antigravity_")
                    .unwrap_or(session_id);
                let (cwd, _, is_running) =
                    self.resolve_existing_antigravity_session(session_id, params["cwd"].as_str())?;
                if is_running {
                    return Err(NativeError::rejected("external_session_not_resumable"));
                }
                if let Some(m) = params["model"]
                    .as_str()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                {
                    self.antigravity_cached_models
                        .insert(session_id.to_string(), m.to_string());
                    self.antigravity_cached_models
                        .insert(raw_id.to_string(), m.to_string());
                }
                Ok(json!({
                    "thread": {
                        "id": session_id,
                        "cwd": cwd.to_string_lossy(),
                        "status": { "type": "idle" }
                    }
                }))
            }
            "turn/start" => {
                let cli_available =
                    crate::collectors::is_antigravity_cli_available(&self.antigravity_binary);
                let daemon = if cli_available {
                    None
                } else {
                    Some(self.ensure_antigravity_daemon()?)
                };
                let session_id = params["threadId"].as_str().unwrap_or("").to_string();
                let raw_id = session_id
                    .strip_prefix("antigravity_")
                    .unwrap_or(&session_id)
                    .to_string();
                let session_exists = if self.antigravity_known_real_ids.contains(&session_id) {
                    Some(true)
                } else {
                    params.get("sessionExists").and_then(Value::as_bool)
                };
                let text = params["input"]
                    .as_array()
                    .and_then(|arr| arr.iter().find_map(|item| item["text"].as_str()))
                    .unwrap_or("")
                    .to_string();
                let turn_id = format!("turn_{}", uuid::Uuid::new_v4());
                let events_tx = self.antigravity_buffered_events.clone();
                let cancel = Arc::new(AtomicBool::new(false));

                let cwd = self
                    .antigravity_cached_cwds
                    .get(&session_id)
                    .or_else(|| self.antigravity_cached_cwds.get(&raw_id))
                    .filter(|p| !p.as_os_str().is_empty() && *p != Path::new("."))
                    .cloned()
                    .or_else(|| {
                        params["cwd"]
                            .as_str()
                            .map(str::trim)
                            .filter(|s| !s.is_empty() && *s != ".")
                            .map(|s| {
                                let p = PathBuf::from(s);
                                let resolved = dunce::canonicalize(&p).unwrap_or(p);
                                self.antigravity_cached_cwds
                                    .insert(session_id.clone(), resolved.clone());
                                self.antigravity_cached_cwds
                                    .insert(raw_id.clone(), resolved.clone());
                                resolved
                            })
                    })
                    .or_else(|| {
                        self.resolve_antigravity_cwd(&session_id, params["cwd"].as_str())
                            .map(|(c, _, _)| c)
                    });
                let model = params["model"]
                    .as_str()
                    .map(str::trim)
                    .filter(|value| !value.is_empty())
                    .map(str::to_owned)
                    .or_else(|| self.antigravity_cached_models.get(&session_id).cloned())
                    .or_else(|| self.antigravity_cached_models.get(&raw_id).cloned());
                if let Some(ref m) = model {
                    self.antigravity_cached_models
                        .insert(session_id.clone(), m.clone());
                }
                let effort = params["effort"]
                    .as_str()
                    .map(str::trim)
                    .filter(|value| !value.is_empty())
                    .map(str::to_owned);
                let permission_mode = params["permissionMode"]
                    .as_str()
                    .map(str::trim)
                    .filter(|value| !value.is_empty())
                    .map(str::to_owned);
                let image_blocks: Vec<Value> = params
                    .get("imageBlocks")
                    .and_then(Value::as_array)
                    .cloned()
                    .unwrap_or_default();

                // Attempt persistent bidirectional `agy --input-format stream-json` session first.
                if let Some(ref cwd_path) = cwd
                    && cli_available
                {
                    match self.get_or_spawn_antigravity_session(
                        &session_id,
                        cwd_path,
                        model.as_deref(),
                        effort.as_deref(),
                        permission_mode.as_deref(),
                        session_exists,
                    ) {
                        Ok(session) => {
                            if session
                                .send_prompt_with_blocks(&turn_id, &text, &image_blocks)
                                .is_ok()
                            {
                                self.antigravity_turn_emitted_text.remove(&session_id);
                                self.antigravity_turn_streamed_deltas.remove(&session_id);
                                self.antigravity_active_turns
                                    .insert(session_id.clone(), turn_id.clone());
                                self.antigravity_cancels.insert(session_id.clone(), cancel);
                                if let Ok(mut q) = events_tx.lock() {
                                    q.push_back(json!({
                                        "method": "turn/started",
                                        "params": {
                                            "threadId": session_id,
                                            "turn": {
                                                "id": turn_id.clone(),
                                                "status": { "type": "inProgress" }
                                            }
                                        }
                                    }));
                                }
                                crate::remote_host::wake::notify();
                                return Ok(json!({
                                    "turn": {
                                        "id": turn_id,
                                        "status": { "type": "inProgress" }
                                    }
                                }));
                            }
                            self.antigravity_sessions.remove(&session_id);
                        }
                        Err(_) => {
                            self.antigravity_sessions.remove(&session_id);
                        }
                    }
                }

                // Native Antigravity 2.0 Desktop daemon (`language_server` ConnectRPC) path:
                // Synchronously validate and deliver the user prompt BEFORE returning `accepted`,
                // then spawn the unbounded liveness-driven observer thread.
                if let Some(daemon) = daemon.or_else(|| self.antigravity_daemon()) {
                    let prepared =
                        crate::collectors::antigravity::prepare_and_send_antigravity_daemon_turn(
                            &daemon,
                            &crate::collectors::antigravity::DaemonTurnSpec {
                                session_id: &session_id,
                                raw_id: &raw_id,
                                turn_id: &turn_id,
                                cwd: cwd.as_deref(),
                                text: &text,
                                image_blocks: &image_blocks,
                                model: model.as_deref(),
                                session_exists,
                                cancel: &cancel,
                                events_queue: &events_tx,
                            },
                        )
                        .map_err(map_antigravity_prepare_error)?;

                    let real_native = format!("antigravity_{}", prepared.real_raw_id);
                    self.antigravity_known_real_ids.insert(real_native);
                    self.antigravity_turn_emitted_text.remove(&session_id);
                    self.antigravity_turn_streamed_deltas.remove(&session_id);
                    self.antigravity_active_turns
                        .insert(session_id.clone(), turn_id.clone());
                    self.antigravity_cancels
                        .insert(session_id.clone(), cancel.clone());
                    if let Ok(mut q) = events_tx.lock() {
                        q.push_back(json!({
                            "method": "turn/started",
                            "params": {
                                "threadId": session_id,
                                "turn": {
                                    "id": turn_id.clone(),
                                    "status": { "type": "inProgress" }
                                }
                            }
                        }));
                    }
                    crate::remote_host::wake::notify();

                    let s_id = session_id.clone();
                    let r_id = prepared.real_raw_id.clone();
                    let t_id = turn_id.clone();
                    let cwd_clone = cwd.clone();
                    let model_clone = model.clone();
                    let img_clone = image_blocks.clone();
                    std::thread::spawn(move || {
                        let outcome =
                            std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                                crate::collectors::antigravity::observe_antigravity_daemon_turn(
                                    prepared,
                                    crate::collectors::antigravity::DaemonTurnSpec {
                                        session_id: &s_id,
                                        raw_id: &r_id,
                                        turn_id: &t_id,
                                        cwd: cwd_clone.as_deref(),
                                        text: &text,
                                        image_blocks: &img_clone,
                                        model: model_clone.as_deref(),
                                        session_exists: Some(true),
                                        cancel: &cancel,
                                        events_queue: &events_tx,
                                    },
                                )
                            }));
                        if let Ok(mut q) = events_tx.lock() {
                            let status_type = if matches!(outcome, Ok(Ok(_))) {
                                "completed"
                            } else if cancel.load(Ordering::SeqCst)
                                || matches!(
                                    outcome,
                                    Ok(Err(crate::collectors::CollectorError::Cancelled { .. }))
                                )
                            {
                                "interrupted"
                            } else {
                                "failed"
                            };
                            let mut completed_params = json!({
                                "threadId": s_id,
                                "turn": {
                                    "id": t_id,
                                    "status": status_type
                                }
                            });
                            if let Ok(Ok(ref real_raw)) = outcome {
                                completed_params["realSessionId"] =
                                    json!(format!("antigravity_{real_raw}"));
                            } else if status_type == "failed" {
                                let err_str = match outcome {
                                    Ok(Err(ref err)) => format_antigravity_turn_error(err),
                                    _ => "Antigravity 桌面语言服务执行异常中断".to_string(),
                                };
                                q.push_back(json!({
                                    "method": "error",
                                    "params": {
                                        "threadId": s_id,
                                        "turnId": t_id,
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
                        crate::remote_host::wake::notify();
                    });
                    return Ok(json!({
                        "turn": {
                            "id": turn_id,
                            "status": { "type": "inProgress" }
                        }
                    }));
                }

                // Record active state for the single-turn CLI fallback path below.
                self.antigravity_turn_emitted_text.remove(&session_id);
                self.antigravity_turn_streamed_deltas.remove(&session_id);
                self.antigravity_active_turns
                    .insert(session_id.clone(), turn_id.clone());
                self.antigravity_cancels
                    .insert(session_id.clone(), cancel.clone());
                if let Ok(mut q) = events_tx.lock() {
                    q.push_back(json!({
                        "method": "turn/started",
                        "params": {
                            "threadId": session_id,
                            "turn": {
                                "id": turn_id.clone(),
                                "status": { "type": "inProgress" }
                            }
                        }
                    }));
                }
                crate::remote_host::wake::notify();

                // Fallback: single-turn streaming child process.
                streaming_turn::spawn_fallback_streaming_turn(
                    streaming_turn::FallbackTurnConfig {
                        agent: AgentType::Antigravity,
                        message_item_prefix: "antigravity_msg",
                        tool_item_id: streaming_turn::ToolItemIdFormat::Static("antigravity_tool"),
                        real_session_id: streaming_turn::RealSessionIdFormat::PrefixIfMissing(
                            "antigravity_",
                        ),
                        token_usage_shape: streaming_turn::TokenUsageShape::Full,
                        context_window_resolver: Some(
                            crate::collectors::antigravity::resolve_antigravity_context_window,
                        ),
                        format_error: format_antigravity_turn_error,
                    },
                    streaming_turn::FallbackTurnRequest {
                        binary: self.antigravity_binary.clone(),
                        cwd,
                        session_id,
                        raw_id,
                        turn_id: turn_id.clone(),
                        text,
                        model,
                        permission_mode,
                        effort,
                        session_exists,
                        claude_desktop: false,
                        cancel,
                        events_queue: events_tx,
                    },
                );

                Ok(json!({
                    "turn": {
                        "id": turn_id,
                        "status": { "type": "inProgress" }
                    }
                }))
            }
            "turn/interrupt" => Ok(streaming_turn::handle_turn_interrupt(
                &params,
                &mut self.antigravity_active_turns,
                &mut self.antigravity_sessions,
                &self.antigravity_cancels,
                Some(crate::collectors::antigravity::cancel_daemon_cascade),
            )),
            "thread/unsubscribe" => {
                let session_id = params["threadId"].as_str().unwrap_or("");
                self.antigravity_sessions.remove(session_id);
                self.antigravity_active_turns.remove(session_id);
                self.antigravity_cancels.remove(session_id);
                self.antigravity_pending_requests
                    .retain_values(|owner| owner != session_id);
                Ok(json!({ "status": "notLoaded" }))
            }
            "thread/archive" | "thread/unarchive" => Ok(json!({"ok": true})),
            _ => Err(NativeError::rejected(format!(
                "unsupported_antigravity_method:{method}"
            ))),
        }
    }
}
