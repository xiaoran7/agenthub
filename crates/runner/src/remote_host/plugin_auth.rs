//! Host-side plugin authorization and immediate revocation helpers.
//!
//! Centralizes plugin enablement, `PluginCapabilities`, and workspace boundary
//! enforcement behind [`PluginAuthPolicy`] so future capability contracts can
//! plug into the same host decision path.

use super::*;
use crate::plugins::InstalledPluginRecord;

pub(crate) const PLUGIN_REVOKED_MESSAGE: &str = "插件已禁用，会话已终止";
pub(crate) const PLUGIN_APPROVALS_UNSUPPORTED_MESSAGE: &str = "插件未声明审批权限，会话已终止";

/// Policy boundary for host-side plugin authorization decisions.
///
/// Default production calls use [`HostPluginAuthPolicy`], while tests or future
/// capability contracts can supply alternative implementations without coupling
/// transport routing to storage details.
pub(crate) trait PluginAuthPolicy {
    fn resolve_enabled_plugin(&self, plugin_id: &str) -> Option<InstalledPluginRecord>;

    fn is_plugin_enabled(&self, plugin_id: &str) -> bool {
        self.resolve_enabled_plugin(plugin_id).is_some()
    }

    fn is_workspace_forbidden(&self, path: &Path) -> bool {
        crate::remote_network::is_forbidden_workspace_dir(path)
    }

    fn allows_launch(&self, rec: &InstalledPluginRecord) -> bool {
        rec.manifest.capabilities.launch
    }

    fn allows_resume(&self, rec: &InstalledPluginRecord) -> bool {
        rec.manifest.capabilities.resume
    }

    fn allows_approvals(&self, rec: &InstalledPluginRecord) -> bool {
        rec.manifest.capabilities.approvals
    }

    fn validate_workspace_cwd(
        &self,
        cwd: &Path,
        raw_param_cwd: Option<&Path>,
    ) -> Result<(), NativeError> {
        let check_path = |path: &Path| -> Result<(), NativeError> {
            let canonical = dunce::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
            if self.is_workspace_forbidden(&canonical) || self.is_workspace_forbidden(path) {
                return Err(NativeError::rejected("workspace_path_forbidden"));
            }
            Ok(())
        };
        if let Some(raw) = raw_param_cwd
            && !raw.as_os_str().is_empty()
        {
            check_path(raw)?;
        }
        check_path(cwd)
    }

    fn authorize_launch(&self, rec: &InstalledPluginRecord, cwd: &Path) -> Result<(), NativeError> {
        if !self.allows_launch(rec) {
            return Err(NativeError::rejected("plugin_launch_unsupported"));
        }
        self.validate_workspace_cwd(cwd, None)
    }

    fn authorize_resume(
        &self,
        rec: &InstalledPluginRecord,
        cwd: &Path,
        raw_param_cwd: Option<&Path>,
    ) -> Result<(), NativeError> {
        if !self.allows_resume(rec) {
            return Err(NativeError::rejected("plugin_resume_unsupported"));
        }
        self.validate_workspace_cwd(cwd, raw_param_cwd)
    }

    fn authorize_turn_start(
        &self,
        rec: &InstalledPluginRecord,
        cwd: &Path,
        raw_param_cwd: Option<&Path>,
        needs_lazy_spawn: bool,
    ) -> Result<(), NativeError> {
        if needs_lazy_spawn && !self.allows_resume(rec) {
            return Err(NativeError::rejected("plugin_resume_unsupported"));
        }
        self.validate_workspace_cwd(cwd, raw_param_cwd)
    }

    fn authorize_approval_response(
        &self,
        plugin_id: &str,
    ) -> Result<InstalledPluginRecord, NativeError> {
        let Some(rec) = self.resolve_enabled_plugin(plugin_id) else {
            return Err(NativeError::rejected("plugin_disabled"));
        };
        if !self.allows_approvals(&rec) {
            return Err(NativeError::rejected("plugin_approvals_unsupported"));
        }
        Ok(rec)
    }
}

/// Default host authorization policy backed by the runner's plugin registry and
/// workspace guard primitives.
#[derive(Debug, Default, Clone, Copy)]
pub(crate) struct HostPluginAuthPolicy;

impl PluginAuthPolicy for HostPluginAuthPolicy {
    fn resolve_enabled_plugin(&self, plugin_id: &str) -> Option<InstalledPluginRecord> {
        crate::plugins::get_enabled_plugin(plugin_id)
    }

    fn is_plugin_enabled(&self, plugin_id: &str) -> bool {
        crate::plugins::is_plugin_enabled(plugin_id)
    }
}

/// Returns `true` for normalized approval request methods emitted from ACP
/// `session/request_permission`.
pub(crate) fn is_acp_approval_request(msg: &Value) -> bool {
    matches!(
        msg.get("method").and_then(Value::as_str),
        Some("item/fileChange/requestApproval" | "item/commandExecution/requestApproval")
    )
}

impl MultiProviderTransport {
    /// Terminates and cleans up a single ACP session, emitting terminal tool,
    /// pending-request, and turn/status cleanup events into `out`.
    pub(crate) fn reap_acp_session(&mut self, sid: &str, err_msg: &str, out: &mut Vec<Value>) {
        let mut had_acp_bg = false;
        if let Some(mut dead_server) = self.acp_servers.remove(sid) {
            had_acp_bg = dead_server.active_tools.values().any(|t| t.background);
            let tool_session_ids: std::collections::BTreeSet<String> = dead_server
                .active_tools
                .values()
                .map(|t| t.session_id.clone())
                .collect();
            for tool_sid in tool_session_ids {
                for mut evt in crate::collectors::acp_app_server::flush_acp_session_tools(
                    &mut dead_server.active_tools,
                    &tool_sid,
                    true,
                ) {
                    if let Some(params) = evt.get_mut("params") {
                        params["threadId"] = json!(sid);
                    }
                    out.push(evt);
                }
            }
        }
        self.acp_session_plugins.remove(sid);
        let orphaned_reqs: Vec<String> = self
            .acp_pending_requests
            .iter()
            .filter(|(_, owner)| owner.as_str() == sid)
            .map(|(req_id, _)| req_id.clone())
            .collect();
        for req_id in orphaned_reqs {
            self.acp_pending_requests.remove(&req_id);
            out.push(json!({
                "method": "serverRequest/resolved",
                "params": {
                    "threadId": sid,
                    "requestId": format!("acp_req_{req_id}")
                }
            }));
        }
        if let Some(turn_id) = self.acp_active_turns.remove(sid) {
            out.push(json!({
                "method": "error",
                "params": {
                    "threadId": sid,
                    "turnId": turn_id,
                    "willRetry": false,
                    "error": { "message": err_msg }
                }
            }));
            out.push(json!({
                "method": "turn/completed",
                "params": {
                    "threadId": sid,
                    "turn": {
                        "id": turn_id,
                        "status": "failed",
                        "error": err_msg
                    }
                }
            }));
        } else if had_acp_bg {
            out.push(json!({
                "method": "thread/status/changed",
                "params": { "threadId": sid, "status": { "type": "idle" } }
            }));
        }
    }

    /// Sweeps all ACP sessions whose owning plugin is disabled or uninstalled
    /// under `policy`, terminating their subprocesses immediately.
    pub(crate) fn sweep_revoked_plugin_sessions_with_policy(
        &mut self,
        policy: &dyn PluginAuthPolicy,
        out: &mut Vec<Value>,
    ) -> usize {
        let revoked_sessions: Vec<String> = self
            .acp_session_plugins
            .iter()
            .filter(|(_, plugin_id)| !policy.is_plugin_enabled(plugin_id))
            .map(|(sid, _)| sid.clone())
            .collect();
        let count = revoked_sessions.len();
        for sid in revoked_sessions {
            self.reap_acp_session(&sid, PLUGIN_REVOKED_MESSAGE, out);
        }
        count
    }

    /// Runs an immediate revocation sweep whenever the global plugin state
    /// generation advances beyond the last observed generation.
    pub(crate) fn sweep_revoked_plugin_sessions_if_stale(&mut self, out: &mut Vec<Value>) -> usize {
        let current_gen = crate::plugins::state_generation();
        if current_gen == self.last_plugin_state_gen {
            return 0;
        }
        self.last_plugin_state_gen = current_gen;
        self.sweep_revoked_plugin_sessions_with_policy(&HostPluginAuthPolicy, out)
    }

    pub(crate) fn handle_acp_respond(
        &mut self,
        id: Value,
        actual_id: String,
        result: Value,
    ) -> Result<(), NativeError> {
        self.handle_acp_respond_with_policy(id, actual_id, result, &HostPluginAuthPolicy)
    }

    pub(crate) fn handle_acp_respond_with_policy(
        &mut self,
        id: Value,
        actual_id: String,
        result: Value,
        policy: &dyn PluginAuthPolicy,
    ) -> Result<(), NativeError> {
        let Some(owner_sid) = self.acp_pending_requests.get(&actual_id).cloned() else {
            return Err(NativeError::rejected("pending_request_not_found"));
        };
        if let Some(plugin_id) = self.acp_session_plugins.get(&owner_sid).cloned()
            && let Err(err) = policy.authorize_approval_response(&plugin_id)
        {
            let reap_msg = if err.code == "plugin_approvals_unsupported" {
                PLUGIN_APPROVALS_UNSUPPORTED_MESSAGE
            } else {
                PLUGIN_REVOKED_MESSAGE
            };
            let mut cleanup_events = Vec::new();
            self.reap_acp_session(&owner_sid, reap_msg, &mut cleanup_events);
            self.acp_pending_requests.remove(&actual_id);
            self.acp_buffered_events.extend(cleanup_events);
            return Err(err);
        }
        let Some(server) = self.acp_servers.get_mut(&owner_sid) else {
            self.acp_pending_requests.remove(&actual_id);
            return Err(NativeError::rejected("pending_request_not_found"));
        };
        let res = if result.get("decision").is_none()
            && (result.get("answers").is_some() || result.get("response").is_some())
        {
            server.respond_by_key(&actual_id, result)
        } else {
            let d = result["decision"].as_str().unwrap_or("decline");
            server.respond_permission(id, d)
        };
        res.map_err(|err| {
            eprintln!("[MultiProviderTransport] acp respond failed: {err}");
            NativeError::rejected("control_response_failed")
        })?;
        self.acp_pending_requests.remove(&actual_id);
        Ok(())
    }
}
