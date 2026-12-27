use super::multi_request_acp_shared::AcpTurnDispatchOptions;
use super::plugin_auth::{HostPluginAuthPolicy, PluginAuthPolicy};
use super::*;

impl MultiProviderTransport {
    pub(crate) fn handle_plugin_request(
        &mut self,
        plugin_id_hint: &str,
        method: &str,
        params: Value,
    ) -> Result<Value, NativeError> {
        let session_id_param = params
            .get("threadId")
            .or_else(|| params.get("sessionId"))
            .and_then(Value::as_str)
            .unwrap_or("");

        let rec = if !plugin_id_hint.trim().is_empty() {
            crate::plugins::get_enabled_plugin(plugin_id_hint)
        } else if !session_id_param.is_empty() {
            crate::plugins::find_enabled_plugin_for_session(session_id_param)
        } else {
            None
        }
        .ok_or_else(|| NativeError::rejected("plugin_disabled"))?;

        self.handle_plugin_request_for_record(rec, method, params, &HostPluginAuthPolicy)
    }

    pub(crate) fn handle_plugin_request_for_record(
        &mut self,
        rec: crate::plugins::InstalledPluginRecord,
        method: &str,
        params: Value,
        policy: &dyn PluginAuthPolicy,
    ) -> Result<Value, NativeError> {
        let session_id_param = params
            .get("threadId")
            .or_else(|| params.get("sessionId"))
            .and_then(Value::as_str)
            .unwrap_or("");

        let prefix = rec.manifest.effective_session_prefix();

        match method {
            "thread/start" => {
                validate_plugin_session_method(&rec, method, false)?;
                let cwd_str = params
                    .get("cwd")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty() && *s != ".")
                    .ok_or_else(|| NativeError::rejected("workspace_cwd_required"))?;
                let cwd_path = PathBuf::from(cwd_str);
                policy.authorize_launch(&rec, &cwd_path)?;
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

                let (_, mut server) = crate::plugins::global_manager()
                    .spawn_acp_server(&rec.id, Duration::from_secs(20))
                    .map_err(|err| NativeError::rejected(format!("plugin_start_failed:{err}")))?;

                let raw_id = server
                    .session_new_with_options(&cwd_path, model, permission_mode)
                    .map_err(|err| {
                        NativeError::rejected(format!("plugin_session_new_failed:{err}"))
                    })?;

                let session_id = if raw_id.starts_with(&prefix) {
                    raw_id
                } else {
                    format!("{prefix}{raw_id}")
                };
                self.acp_cached_cwds.insert(session_id.clone(), cwd_path);
                self.acp_session_plugins
                    .insert(session_id.clone(), rec.id.clone());
                self.acp_servers.insert(session_id.clone(), server);

                Ok(json!({
                    "thread": {
                        "id": session_id,
                        "cwd": cwd_str,
                        "provider": rec.id,
                        "agent_name": rec.id,
                        "status": { "type": "idle" }
                    }
                }))
            }
            "thread/read" => {
                validate_plugin_session_method(&rec, method, false)?;
                let raw_id = session_id_param
                    .strip_prefix(&prefix)
                    .unwrap_or(session_id_param);
                if raw_id.is_empty() {
                    return Err(NativeError::rejected("native_session_not_found"));
                }
                let in_memory = self.acp_servers.contains_key(session_id_param)
                    || self.acp_active_turns.contains_key(session_id_param)
                    || self.acp_cached_cwds.contains_key(session_id_param);
                let discovered_cwd_opt = if !in_memory {
                    let discovered_cwd =
                        self.find_discovered_plugin_session_cwd(&rec, session_id_param, raw_id);
                    let Some(cwd_opt) = discovered_cwd else {
                        return Err(NativeError::rejected("native_session_not_found"));
                    };
                    cwd_opt
                } else {
                    None
                };
                let cwd = discovered_cwd_opt
                    .filter(|p| !p.as_os_str().is_empty() && *p != Path::new("."))
                    .unwrap_or_else(|| self.resolve_plugin_cwd(session_id_param, &params));
                let raw_param_cwd = params
                    .get("cwd")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(Path::new);
                policy.validate_workspace_cwd(&rec, &cwd, raw_param_cwd)?;
                self.acp_cached_cwds
                    .insert(session_id_param.to_string(), cwd.clone());
                Ok(self.build_acp_thread_payload(
                    session_id_param,
                    &rec.id,
                    &cwd,
                    Some(session_id_param),
                ))
            }
            "thread/resume" => {
                validate_plugin_session_method(&rec, method, false)?;
                let raw_id = session_id_param
                    .strip_prefix(&prefix)
                    .unwrap_or(session_id_param);
                let cwd = self.resolve_plugin_cwd(session_id_param, &params);
                let raw_param_cwd = params
                    .get("cwd")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(Path::new);
                policy.authorize_resume(&rec, &cwd, raw_param_cwd)?;
                if raw_id.is_empty() {
                    return Err(NativeError::rejected("native_session_not_found"));
                }
                // Keep `thread/resume` non-invasive: never spawn a plugin ACP subprocess or call
                // `session/load` before the user sends a prompt (`turn/start` spawns lazily).
                self.acp_session_plugins
                    .insert(session_id_param.to_string(), rec.id.clone());
                self.acp_cached_cwds
                    .insert(session_id_param.to_string(), cwd.clone());
                Ok(self.build_acp_thread_payload(session_id_param, &rec.id, &cwd, None))
            }
            "turn/start" => {
                let has_active_server = self.acp_servers.contains_key(session_id_param);
                validate_plugin_session_method(&rec, method, has_active_server)?;
                let cwd = self.resolve_plugin_cwd(session_id_param, &params);
                let raw_param_cwd = params
                    .get("cwd")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(Path::new);
                let needs_lazy_spawn = !has_active_server;
                policy.authorize_turn_start(&rec, &cwd, raw_param_cwd, needs_lazy_spawn)?;
                let raw_id = session_id_param
                    .strip_prefix(&prefix)
                    .unwrap_or(session_id_param);
                if needs_lazy_spawn {
                    let (_, mut server) = crate::plugins::global_manager()
                        .spawn_acp_server(&rec.id, Duration::from_secs(20))
                        .map_err(|err| {
                            NativeError::rejected(format!("plugin_start_failed:{err}"))
                        })?;
                    let cwd_opt = (!cwd.as_os_str().is_empty() && cwd != Path::new("."))
                        .then_some(cwd.as_path());
                    server
                        .session_load_with_cwd(raw_id, cwd_opt)
                        .map_err(|err| {
                            NativeError::rejected(format!("plugin_resume_failed:{err}"))
                        })?;
                    self.acp_session_plugins
                        .insert(session_id_param.to_string(), rec.id.clone());
                    self.acp_servers
                        .insert(session_id_param.to_string(), server);
                }
                self.dispatch_acp_turn_start(
                    session_id_param,
                    raw_id,
                    &params,
                    AcpTurnDispatchOptions {
                        apply_session_setters: false,
                        session_not_found_error: "plugin_session_not_found",
                        send_failed_prefix: "plugin_send_failed:",
                    },
                )
            }
            "turn/interrupt" => {
                let raw_id = session_id_param
                    .strip_prefix(&prefix)
                    .unwrap_or(session_id_param);
                Ok(self.handle_acp_turn_interrupt(session_id_param, raw_id, &params, true))
            }
            "thread/unsubscribe" => Ok(self.unsubscribe_acp_session(session_id_param)),
            "thread/archive" | "thread/unarchive" => Ok(json!({ "ok": true })),
            _ => Err(NativeError::rejected(format!(
                "unsupported_plugin_method:{method}"
            ))),
        }
    }

    fn find_discovered_plugin_session_cwd(
        &self,
        rec: &crate::plugins::InstalledPluginRecord,
        session_id: &str,
        raw_id: &str,
    ) -> Option<Option<PathBuf>> {
        let match_item = |item: &Value| -> Option<Option<PathBuf>> {
            let id = item.get("id").and_then(Value::as_str)?;
            if id != session_id && id != raw_id {
                return None;
            }
            let cwd = item
                .get("cwd")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty() && *s != ".")
                .map(|s| {
                    let p = PathBuf::from(s);
                    dunce::canonicalize(&p).unwrap_or(p)
                });
            Some(cwd)
        };
        for item in cached_local_store_sessions().iter() {
            if let Some(found) = match_item(item) {
                return Some(found);
            }
        }
        if rec.manifest.capabilities.discover {
            let meta = crate::plugins::global_manager().query_metadata_for(rec);
            for item in &meta.sessions {
                if let Some(found) = match_item(item) {
                    return Some(found);
                }
            }
        }
        None
    }

    fn resolve_plugin_cwd(&self, session_id: &str, params: &Value) -> PathBuf {
        if let Some(cached) = self
            .acp_cached_cwds
            .get(session_id)
            .filter(|p| !p.as_os_str().is_empty() && *p != Path::new("."))
        {
            return cached.clone();
        }
        if let Some(param_cwd) = params
            .get("cwd")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty() && *s != ".")
        {
            let p = PathBuf::from(param_cwd);
            return dunce::canonicalize(&p).unwrap_or(p);
        }
        PathBuf::from(".")
    }
}

fn validate_plugin_session_method(
    rec: &crate::plugins::InstalledPluginRecord,
    method: &str,
    has_active_server: bool,
) -> Result<(), NativeError> {
    if crate::plugins::is_gateway_category(&rec.manifest.category) {
        return Err(NativeError::rejected("plugin_gateway_session_unsupported"));
    }
    let caps = &rec.manifest.capabilities;
    match method {
        "thread/start" => {
            if !caps.launch {
                return Err(NativeError::rejected("plugin_launch_unsupported"));
            }
        }
        "thread/resume" => {
            if !caps.resume {
                return Err(NativeError::rejected("plugin_resume_unsupported"));
            }
        }
        "turn/start" => {
            if !caps.launch && !caps.resume {
                return Err(NativeError::rejected("plugin_turn_unsupported"));
            }
            if !has_active_server && !caps.resume {
                return Err(NativeError::rejected("plugin_resume_unsupported"));
            }
        }
        _ => {}
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fixture_record(
        id: &str,
        category: &str,
        capabilities: crate::plugins::PluginCapabilities,
    ) -> crate::plugins::InstalledPluginRecord {
        crate::plugins::InstalledPluginRecord {
            id: id.to_string(),
            version: "1.0.0".to_string(),
            enabled: true,
            install_dir: "/tmp/plugin".to_string(),
            installed_at: "2026-01-01T00:00:00Z".to_string(),
            source_url: None,
            runtime_status: "ready".to_string(),
            error: None,
            allowed_workspaces: Vec::new(),
            manifest: crate::plugins::PluginManifest {
                schema_version: 1,
                id: id.to_string(),
                name: id.to_string(),
                display_name: None,
                version: "1.0.0".to_string(),
                category: category.to_string(),
                description: String::new(),
                author: None,
                license: None,
                homepage: None,
                min_runner_version: None,
                session_prefix: None,
                session_prefixes: Vec::new(),
                icon: None,
                aliases: Vec::new(),
                capabilities,
                runtime: crate::plugins::PluginRuntimeSpec {
                    protocol: "acp".to_string(),
                    command: "node".to_string(),
                    args: vec!["adapter.mjs".to_string()],
                    binary_hints: Vec::new(),
                    env: Default::default(),
                },
            },
        }
    }

    #[test]
    fn session_method_gates_reject_gateway_and_readonly_tool_while_allowing_legacy_agent() {
        let legacy_agent = fixture_record(
            "legacy_acp",
            "agent",
            crate::plugins::PluginCapabilities::default(),
        );
        let readonly_tool = fixture_record(
            "readonly_tool",
            "tool",
            crate::plugins::PluginCapabilities {
                discover: true,
                launch: false,
                resume: false,
                models: false,
                history: true,
                approvals: false,
            },
        );
        let launch_only = fixture_record(
            "launch_only",
            "agent",
            crate::plugins::PluginCapabilities {
                discover: false,
                launch: true,
                resume: false,
                models: false,
                history: false,
                approvals: false,
            },
        );
        let gateway = fixture_record(
            "feishu_gateway",
            "gateway",
            crate::plugins::PluginCapabilities {
                discover: false,
                launch: false,
                resume: false,
                models: false,
                history: false,
                approvals: false,
            },
        );

        // Legacy agent passes all session methods
        assert!(validate_plugin_session_method(&legacy_agent, "thread/start", false).is_ok());
        assert!(validate_plugin_session_method(&legacy_agent, "thread/read", false).is_ok());
        assert!(validate_plugin_session_method(&legacy_agent, "thread/resume", false).is_ok());
        assert!(validate_plugin_session_method(&legacy_agent, "turn/start", false).is_ok());
        assert!(validate_plugin_session_method(&legacy_agent, "turn/start", true).is_ok());

        // Read-only tool is still allowed on thread/read
        assert!(validate_plugin_session_method(&readonly_tool, "thread/read", false).is_ok());

        // Non-session gateway is rejected on thread/start, thread/read, thread/resume, and turn/start
        for (method, active) in [
            ("thread/start", false),
            ("thread/read", false),
            ("thread/resume", false),
            ("turn/start", false),
            ("turn/start", true),
        ] {
            let err = validate_plugin_session_method(&gateway, method, active).unwrap_err();
            assert_eq!(
                err.code, "plugin_gateway_session_unsupported",
                "expected gateway rejection for {method} (active={active})"
            );
        }

        // Read-only tool is rejected on thread/start, thread/resume, and turn/start
        assert_eq!(
            validate_plugin_session_method(&readonly_tool, "thread/start", false)
                .unwrap_err()
                .code,
            "plugin_launch_unsupported"
        );
        assert_eq!(
            validate_plugin_session_method(&readonly_tool, "thread/resume", false)
                .unwrap_err()
                .code,
            "plugin_resume_unsupported"
        );
        assert_eq!(
            validate_plugin_session_method(&readonly_tool, "turn/start", false)
                .unwrap_err()
                .code,
            "plugin_turn_unsupported"
        );
        assert_eq!(
            validate_plugin_session_method(&readonly_tool, "turn/start", true)
                .unwrap_err()
                .code,
            "plugin_turn_unsupported"
        );

        // Launch-only plugin can turn/start only on active session, not inactive session
        assert!(validate_plugin_session_method(&launch_only, "thread/start", false).is_ok());
        assert!(validate_plugin_session_method(&launch_only, "turn/start", true).is_ok());
        assert_eq!(
            validate_plugin_session_method(&launch_only, "turn/start", false)
                .unwrap_err()
                .code,
            "plugin_resume_unsupported"
        );
    }
}
