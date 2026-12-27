use super::*;

#[test]
fn legacy_acp_manifest_defaults_to_agent_and_runs_discovery_and_models() {
    let _env_lock = PLUGIN_ENV_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let _registry = EnvVarGuard::set("AGENTHUB_ALLOW_INSECURE_PLUGIN_REGISTRY", Some("1"));
    let dir = tempfile::tempdir().unwrap();
    let reg_path = write_test_plugin_bundle_with_manifest(
        dir.path(),
        "legacy_acp_unit",
        "leg_",
        serde_json::json!({
            "schema_version": 1,
            "id": "legacy_acp_unit",
            "name": "Legacy ACP",
            "version": "1.0.0",
            "session_prefix": "leg_",
            "runtime": {
                "protocol": "acp",
                "command": "node",
                "args": ["adapter.mjs"]
            }
        }),
    );

    let manager = PluginManager::with_dir(dir.path().join("state"));
    manager.set_registry_url(Some(&reg_path)).unwrap();
    let installed = manager
        .install_plugin("legacy_acp_unit", None, true)
        .unwrap();
    assert_eq!(installed.manifest.category, "agent");
    assert_eq!(
        installed.manifest.capabilities,
        PluginCapabilities::default()
    );

    let sessions = manager.discover_all_sessions();
    assert_eq!(sessions.len(), 1);
    assert_eq!(sessions[0]["id"], "leg_sess_demo");
    assert_eq!(sessions[0]["resumable"], true);

    let models = manager.collect_all_models();
    assert_eq!(models.len(), 1);
    assert_eq!(models[0].0, "legacy_acp_unit");
}

#[test]
fn read_only_tool_plugin_marks_sessions_non_resumable_and_skips_models() {
    let _env_lock = PLUGIN_ENV_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let _registry = EnvVarGuard::set("AGENTHUB_ALLOW_INSECURE_PLUGIN_REGISTRY", Some("1"));
    let dir = tempfile::tempdir().unwrap();
    let reg_path = write_test_plugin_bundle_with_manifest(
        dir.path(),
        "ro_tool_unit",
        "rot_",
        serde_json::json!({
            "schema_version": 1,
            "id": "ro_tool_unit",
            "name": "Read-Only Tool",
            "version": "1.0.0",
            "category": "tool",
            "session_prefix": "rot_",
            "capabilities": {
                "discover": true,
                "history": true,
                "launch": false,
                "resume": false,
                "models": false,
                "approvals": false
            },
            "runtime": {
                "protocol": "acp",
                "command": "node",
                "args": ["adapter.mjs"]
            }
        }),
    );

    let manager = PluginManager::with_dir(dir.path().join("state"));
    manager.set_registry_url(Some(&reg_path)).unwrap();
    let installed = manager.install_plugin("ro_tool_unit", None, true).unwrap();
    assert_eq!(installed.manifest.category, "tool");
    assert!(!installed.manifest.capabilities.launch);
    assert!(!installed.manifest.capabilities.resume);

    let sessions = manager.discover_all_sessions();
    assert_eq!(sessions.len(), 1);
    assert_eq!(sessions[0]["id"], "rot_sess_demo");
    assert_eq!(sessions[0]["resumable"], false);

    assert!(manager.collect_all_models().is_empty());
    let history = manager.load_conversation("ro_tool_unit", "rot_sess_demo", None);
    assert_eq!(history.len(), 2);

    let (views, _) = manager.list_local_plugins_view();
    let probed = crate::remote_network::agent_probe::probe_available_agents(None, &views);
    let tool_entry = probed
        .iter()
        .find(|entry| entry["id"] == "ro_tool_unit")
        .expect("read-only tool reported with launchable=false");
    assert_eq!(tool_entry["launchable"], false);
}

#[test]
fn non_session_gateway_plugin_probes_successfully_and_is_excluded_from_available_agents() {
    let _env_lock = PLUGIN_ENV_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let _registry = EnvVarGuard::set("AGENTHUB_ALLOW_INSECURE_PLUGIN_REGISTRY", Some("1"));
    let dir = tempfile::tempdir().unwrap();
    let reg_path = write_test_plugin_bundle_with_manifest(
        dir.path(),
        "gw_bridge_unit",
        "gwb_",
        serde_json::json!({
            "schema_version": 1,
            "id": "gw_bridge_unit",
            "name": "Gateway Bridge",
            "version": "1.0.0",
            "category": "gateway",
            "session_prefix": "gwb_",
            "capabilities": {
                "discover": false,
                "history": false,
                "launch": false,
                "resume": false,
                "models": false,
                "approvals": false
            },
            "runtime": {
                "protocol": "acp",
                "command": "node",
                "args": ["adapter.mjs"]
            }
        }),
    );

    let manager = PluginManager::with_dir(dir.path().join("state"));
    manager.set_registry_url(Some(&reg_path)).unwrap();
    let installed = manager
        .install_plugin("gw_bridge_unit", None, true)
        .unwrap();
    assert_eq!(installed.manifest.category, "gateway");

    let (views, _) = manager.list_local_plugins_view();
    let gw_view = views
        .iter()
        .find(|v| v.id == "gw_bridge_unit")
        .expect("gateway view present");
    assert_eq!(gw_view.runtime_status, "ready");
    assert_eq!(gw_view.available, Some(true));
    assert!(manager.discover_all_sessions().is_empty());
    assert!(manager.collect_all_models().is_empty());

    let probed = crate::remote_network::agent_probe::probe_available_agents(None, &views);
    assert!(
        probed.iter().all(|entry| entry["id"] != "gw_bridge_unit"),
        "gateway plugin must be excluded from probe_available_agents: {probed:?}"
    );
}

#[test]
fn rejects_unknown_capability_key_with_invalid_plugin_manifest() {
    let _env_lock = PLUGIN_ENV_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let _registry = EnvVarGuard::set("AGENTHUB_ALLOW_INSECURE_PLUGIN_REGISTRY", Some("1"));
    let dir = tempfile::tempdir().unwrap();
    let reg_path = write_test_plugin_bundle_with_manifest(
        dir.path(),
        "unknown_cap_unit",
        "ucap_",
        serde_json::json!({
            "schema_version": 1,
            "id": "unknown_cap_unit",
            "name": "Unknown Cap",
            "version": "1.0.0",
            "category": "agent",
            "session_prefix": "ucap_",
            "capabilities": {
                "discover": true,
                "unknown_cap": true
            },
            "runtime": {
                "protocol": "acp",
                "command": "node",
                "args": ["adapter.mjs"]
            }
        }),
    );

    let manager = PluginManager::with_dir(dir.path().join("state"));
    manager.set_registry_url(Some(&reg_path)).unwrap();
    let err = manager
        .install_plugin("unknown_cap_unit", None, true)
        .unwrap_err();
    assert!(
        err.contains("invalid_plugin_manifest"),
        "expected invalid_plugin_manifest, got: {err}"
    );
    assert!(manager.get_installed("unknown_cap_unit").is_none());
}

#[test]
fn read_only_tool_caps_explicit_resumable_true_from_discover() {
    let _env_lock = PLUGIN_ENV_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let _allow_insecure = EnvVarGuard::set("AGENTHUB_ALLOW_INSECURE_PLUGIN_REGISTRY", Some("1"));
    let dir = tempfile::tempdir().unwrap();
    let src = dir.path().join("ro_explicit_resumable");
    fs::create_dir_all(&src).unwrap();
    let adapter = r#"
import readline from "node:readline";
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
function out(obj) { process.stdout.write(JSON.stringify(obj) + "\n"); }
rl.on("line", (line) => {
  const t = line.trim();
  if (!t.startsWith("{")) return;
  const msg = JSON.parse(t);
  const { id, method } = msg;
  if (method === "initialize") {
    out({ jsonrpc: "2.0", id, result: { protocolVersion: "1.0", agentInfo: { name: "ro-explicit", version: "1.0.0" } } });
  } else if (method === "agenthub/probe") {
    out({ jsonrpc: "2.0", id, result: { available: true, binary_path: "node", version: "1.0.0" } });
  } else if (method === "agenthub/discover") {
    out({ jsonrpc: "2.0", id, result: { sessions: [{ id: "sess_contradict", cwd: "/tmp/demo", title: "Contradictory Resumable", resumable: true }] } });
  } else if (id !== undefined) {
    out({ jsonrpc: "2.0", id, error: { code: -32601, message: "Method not found" } });
  }
});
"#;
    fs::write(src.join("adapter.mjs"), adapter).unwrap();
    fs::write(
        src.join("plugin.json"),
        serde_json::to_vec_pretty(&serde_json::json!({
            "schema_version": 1,
            "id": "ro_explicit_tool",
            "name": "Read-Only Explicit Tool",
            "version": "1.0.0",
            "category": "tool",
            "session_prefix": "roe_",
            "capabilities": {
                "discover": true,
                "history": true,
                "launch": false,
                "resume": false,
                "models": false,
                "approvals": false
            },
            "runtime": {
                "protocol": "acp",
                "command": "node",
                "args": ["adapter.mjs"]
            }
        }))
        .unwrap(),
    )
    .unwrap();

    let manager = PluginManager::with_dir(dir.path().join("state"));
    manager
        .install_plugin("ro_explicit_tool", Some(src.to_str().unwrap()), true)
        .unwrap();

    let sessions = manager.discover_all_sessions();
    assert_eq!(sessions.len(), 1);
    assert_eq!(sessions[0]["id"], "roe_sess_contradict");
    assert_eq!(
        sessions[0]["resumable"], false,
        "manifest capabilities.resume=false must cap explicit resumable=true from discover"
    );

    // Direct check: session-level opt-out (resumable=false) is still preserved when resume is allowed.
    let opted_out = runtime::normalize_plugin_session(
        &serde_json::json!({ "id": "sess_opt_out", "resumable": false }),
        "agent_ok",
        "ag_",
        true,
    )
    .unwrap();
    assert_eq!(opted_out["resumable"], false);
}

#[test]
fn legacy_custom_category_is_rejected_on_install_and_isolated_in_plugin_views() {
    let _env_lock = PLUGIN_ENV_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let _allow_insecure = EnvVarGuard::set("AGENTHUB_ALLOW_INSECURE_PLUGIN_REGISTRY", Some("1"));
    let dir = tempfile::tempdir().unwrap();
    let bad_src = dir.path().join("bad-cat-plugin");
    fs::create_dir_all(&bad_src).unwrap();
    fs::write(bad_src.join("adapter.mjs"), "console.log('ok');\n").unwrap();
    fs::write(
        bad_src.join("plugin.json"),
        serde_json::to_vec_pretty(&serde_json::json!({
            "schema_version": 1,
            "id": "custom_cat",
            "name": "Custom Cat",
            "version": "1.0.0",
            "category": "custom",
            "runtime": {
                "protocol": "acp",
                "command": "node",
                "args": ["adapter.mjs"]
            }
        }))
        .unwrap(),
    )
    .unwrap();

    let state_root = dir.path().join("state");
    let manager = PluginManager::with_dir(state_root.clone());
    let err = manager
        .install_plugin("custom_cat", Some(bad_src.to_str().unwrap()), true)
        .unwrap_err();
    assert!(
        err.contains("invalid_plugin_category:custom"),
        "expected invalid_plugin_category:custom, got: {err}"
    );

    // Install a valid agent plugin, then inject legacy `category: "custom"` entries into
    // both state.json and registry-cache.json alongside valid plugins.
    let good_src = dir.path().join("good-agent");
    fs::create_dir_all(&good_src).unwrap();
    fs::write(good_src.join("adapter.mjs"), "console.log('ok');\n").unwrap();
    fs::write(
        good_src.join("plugin.json"),
        serde_json::to_vec_pretty(&serde_json::json!({
            "schema_version": 1,
            "id": "valid_agent",
            "name": "Valid Agent",
            "version": "1.0.0",
            "category": "agent",
            "runtime": {
                "protocol": "acp",
                "command": "node",
                "args": ["adapter.mjs"]
            }
        }))
        .unwrap(),
    )
    .unwrap();
    manager
        .install_plugin("valid_agent", Some(good_src.to_str().unwrap()), true)
        .unwrap();

    let state_path = state_root.join("state.json");
    let mut state: PluginStateFile =
        serde_json::from_str(&fs::read_to_string(&state_path).unwrap()).unwrap();
    let mut legacy_manifest: PluginManifest = serde_json::from_value(serde_json::json!({
        "schema_version": 1,
        "id": "legacy_custom_installed",
        "name": "Legacy Custom Installed",
        "version": "0.9.0",
        "runtime": {
            "protocol": "acp",
            "command": "node",
            "args": ["adapter.mjs"]
        }
    }))
    .unwrap();
    legacy_manifest.category = "custom".into();
    state.installed.insert(
        "legacy_custom_installed".to_string(),
        InstalledPluginRecord {
            id: "legacy_custom_installed".to_string(),
            version: "0.9.0".to_string(),
            enabled: true,
            install_dir: bad_src.to_string_lossy().to_string(),
            installed_at: "2026-01-01T00:00:00Z".to_string(),
            source_url: None,
            runtime_status: "ready".to_string(),
            error: None,
            allowed_workspaces: Vec::new(),
            manifest: legacy_manifest,
        },
    );
    fs::write(&state_path, serde_json::to_vec_pretty(&state).unwrap()).unwrap();

    let reg_url = manager.registry_url();
    let cache = serde_json::json!({
        "fetched_at_ms": chrono::Utc::now().timestamp_millis(),
        "registry_url": reg_url,
        "document": {
            "schema_version": 1,
            "plugins": [
                {
                    "id": "valid_catalog_tool",
                    "name": "Valid Catalog Tool",
                    "version": "1.0.0",
                    "category": "tool"
                },
                {
                    "id": "legacy_custom_catalog",
                    "name": "Legacy Custom Catalog",
                    "version": "0.8.0",
                    "category": "custom"
                },
                {
                    "id": "legacy_custom_installed",
                    "name": "Shadowed Catalog Entry",
                    "version": "1.0.0",
                    "category": "agent"
                }
            ]
        }
    });
    fs::write(
        state_root.join("registry-cache.json"),
        serde_json::to_vec_pretty(&cache).unwrap(),
    )
    .unwrap();

    let (views, _) = manager.list_local_plugins_view();
    let ids: Vec<&str> = views.iter().map(|v| v.id.as_str()).collect();
    assert!(ids.contains(&"valid_agent"), "valid installed plugin kept");
    assert!(
        ids.contains(&"valid_catalog_tool"),
        "valid catalog plugin kept"
    );
    assert!(
        !ids.contains(&"legacy_custom_installed"),
        "legacy custom installed plugin (and shadowed catalog entry) must be isolated"
    );
    assert!(
        !ids.contains(&"legacy_custom_catalog"),
        "legacy custom catalog plugin must be isolated"
    );
    assert!(
        views
            .iter()
            .all(|v| crate::plugins::is_valid_plugin_category(&v.category)),
        "every projected PluginView must satisfy the A1 category contract"
    );
}
