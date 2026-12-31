use super::*;

struct PluginCleanupGuard(&'static str);

impl Drop for PluginCleanupGuard {
    fn drop(&mut self) {
        let _ = agenthub_runner::plugins::uninstall_plugin(self.0);
    }
}

struct EnvGuard {
    key: &'static str,
    prev: Option<std::ffi::OsString>,
}

impl EnvGuard {
    fn set(key: &'static str, val: Option<&str>) -> Self {
        let prev = std::env::var_os(key);
        unsafe {
            match val {
                Some(v) => std::env::set_var(key, v),
                None => std::env::remove_var(key),
            }
        }
        Self { key, prev }
    }
}

impl Drop for EnvGuard {
    fn drop(&mut self) {
        unsafe {
            match &self.prev {
                Some(v) => std::env::set_var(self.key, v),
                None => std::env::remove_var(self.key),
            }
        }
    }
}

#[test]
fn plugin_workspaces_cli_inspects_sets_clears_and_rejects_invalid_paths() {
    let _allow_insecure = EnvGuard::set("AGENTHUB_ALLOW_INSECURE_PLUGIN_REGISTRY", Some("1"));
    let dir = tempfile::tempdir().expect("tempdir");

    // Unknown plugin ID fails cleanly.
    let err = resolve_plugin_workspaces_json("missing_cli_ws_plugin", &[], false)
        .expect_err("unknown plugin must fail");
    assert_eq!(
        err.to_string(),
        "plugin_not_installed:missing_cli_ws_plugin"
    );

    // Install a synthetic local plugin for CLI testing.
    let plugin_id = "cli_ws_test_plugin";
    let _cleanup = PluginCleanupGuard(plugin_id);
    let src_dir = dir.path().join("src");
    std::fs::create_dir_all(&src_dir).unwrap();
    std::fs::write(src_dir.join("adapter.mjs"), "export {};\n").unwrap();
    std::fs::write(
        src_dir.join("plugin.json"),
        serde_json::to_vec_pretty(&json!({
            "schema_version": 1,
            "id": plugin_id,
            "name": "CLI WS Test",
            "version": "1.0.0",
            "category": "agent",
            "session_prefix": "cliws_",
            "runtime": { "protocol": "acp", "command": "node", "args": ["adapter.mjs"] }
        }))
        .unwrap(),
    )
    .unwrap();

    agenthub_runner::plugins::install_plugin_with_option(
        plugin_id,
        Some(&src_dir.to_string_lossy()),
        Some(false),
    )
    .expect("install synthetic plugin");

    // Default inspect returns empty allowedWorkspaces.
    let inspected =
        resolve_plugin_workspaces_json(plugin_id, &[], false).expect("inspect default workspaces");
    assert_eq!(inspected["plugin_id"], plugin_id);
    assert_eq!(inspected["allowedWorkspaces"], json!([]));

    // Setting repeatable paths normalizes, deduplicates, persists, and bumps state_generation().
    let ws_a = dir.path().join("ws_alpha");
    let ws_b = dir.path().join("ws_beta");
    std::fs::create_dir_all(&ws_a).unwrap();
    std::fs::create_dir_all(&ws_b).unwrap();
    let ws_a_unclean = ws_a.join("..").join("ws_alpha");

    let gen_before = agenthub_runner::plugins::state_generation();
    let set_out = resolve_plugin_workspaces_json(
        plugin_id,
        &[
            ws_a_unclean.to_string_lossy().to_string(),
            ws_b.to_string_lossy().to_string(),
        ],
        false,
    )
    .expect("set workspaces");
    assert!(agenthub_runner::plugins::state_generation() > gen_before);

    let canon_a = dunce::canonicalize(&ws_a)
        .unwrap()
        .to_string_lossy()
        .to_string();
    let canon_b = dunce::canonicalize(&ws_b)
        .unwrap()
        .to_string_lossy()
        .to_string();
    assert_eq!(set_out["allowedWorkspaces"], json!([canon_a, canon_b]));

    // Re-inspecting reads persisted state.
    let inspected_after =
        resolve_plugin_workspaces_json(plugin_id, &[], false).expect("inspect persisted");
    assert_eq!(
        inspected_after["allowedWorkspaces"],
        json!([canon_a, canon_b])
    );

    // Invalid / relative / empty paths are rejected without mutating state.
    for bad in ["", "   ", ".", "./relative", "crates"] {
        let err = resolve_plugin_workspaces_json(plugin_id, &[bad.to_string()], false)
            .expect_err("invalid path must fail");
        assert_eq!(err.to_string(), "invalid_allowed_workspace", "bad={bad}");
    }
    let unchanged = resolve_plugin_workspaces_json(plugin_id, &[], false).expect("still persisted");
    assert_eq!(unchanged["allowedWorkspaces"], json!([canon_a, canon_b]));

    // --clear resets allowedWorkspaces to empty and bumps state_generation().
    let gen_before_clear = agenthub_runner::plugins::state_generation();
    let cleared = resolve_plugin_workspaces_json(plugin_id, &[], true).expect("clear workspaces");
    assert!(agenthub_runner::plugins::state_generation() > gen_before_clear);
    assert_eq!(cleared["allowedWorkspaces"], json!([]));
}
