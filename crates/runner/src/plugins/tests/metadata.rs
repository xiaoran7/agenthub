use super::*;

fn write_gated_probe_plugin(
    src_dir: &Path,
    plugin_id: &str,
    prefix: &str,
    started_file: &Path,
    release_file: &Path,
) {
    fs::create_dir_all(src_dir).unwrap();
    let started_json = serde_json::to_string(&started_file.to_string_lossy().to_string()).unwrap();
    let release_json = serde_json::to_string(&release_file.to_string_lossy().to_string()).unwrap();
    let adapter = format!(
        r#"
import fs from "node:fs";
import readline from "node:readline";
const startedFile = {started_json};
const releaseFile = {release_json};
const rl = readline.createInterface({{ input: process.stdin, crlfDelay: Infinity }});
function out(obj) {{ process.stdout.write(JSON.stringify(obj) + "\n"); }}
rl.on("line", (line) => {{
  const t = line.trim();
  if (!t.startsWith("{{")) return;
  const msg = JSON.parse(t);
  const {{ id, method }} = msg;
  if (method === "initialize") {{
    out({{ jsonrpc: "2.0", id, result: {{ protocolVersion: "1.0", agentInfo: {{ name: "gated-acp", version: "1.0.0" }} }} }});
  }} else if (method === "agenthub/probe") {{
    fs.writeFileSync(startedFile, "started");
    const deadline = Date.now() + 5000;
    const poll = () => {{
      if (fs.existsSync(releaseFile) || Date.now() >= deadline) {{
        out({{ jsonrpc: "2.0", id, result: {{ available: true, binary_path: "node", version: "1.0.0" }} }});
      }} else {{
        setTimeout(poll, 15);
      }}
    }};
    poll();
  }} else if (id !== undefined) {{
    out({{ jsonrpc: "2.0", id, error: {{ code: -32601, message: "Method not found" }} }});
  }}
}});
"#
    );
    fs::write(src_dir.join("adapter.mjs"), adapter).unwrap();
    fs::write(
        src_dir.join("plugin.json"),
        serde_json::to_vec_pretty(&serde_json::json!({
            "schema_version": 1,
            "id": plugin_id,
            "name": plugin_id,
            "version": "1.0.0",
            "session_prefix": prefix,
            "runtime": { "protocol": "acp", "command": "node", "args": ["adapter.mjs"] },
            "capabilities": { "discover": true, "launch": true }
        }))
        .unwrap(),
    )
    .unwrap();
}

#[test]
fn query_plugin_metadata_skips_cache_write_when_generation_changes_on_disable_or_uninstall() {
    let _env_lock = PLUGIN_ENV_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let _allow_insecure = EnvVarGuard::set("AGENTHUB_ALLOW_INSECURE_PLUGIN_REGISTRY", Some("1"));
    let dir = tempfile::tempdir().unwrap();
    let state_dir = dir.path().join("state");
    let manager = PluginManager::with_dir(state_dir);

    for (plugin_id, prefix, do_uninstall) in [
        ("race_disable", "rdis_", false),
        ("race_uninstall", "runi_", true),
    ] {
        let started = dir.path().join(format!("{plugin_id}.started"));
        let release = dir.path().join(format!("{plugin_id}.release"));
        let src = dir.path().join(format!("src_{plugin_id}"));
        write_gated_probe_plugin(&src, plugin_id, prefix, &started, &release);

        // Allow initial install probe to complete cleanly, then reset gates and cache.
        fs::write(&release, "go").unwrap();
        let rec = manager
            .install_plugin(plugin_id, Some(src.to_str().unwrap()), true)
            .unwrap();
        let _ = fs::remove_file(&started);
        let _ = fs::remove_file(&release);
        invalidate_runtime_cache(Some(plugin_id));

        let rec_for_probe = rec.clone();
        let probe_thread =
            std::thread::spawn(move || runtime::query_plugin_metadata(&rec_for_probe));

        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
        while !started.exists() && std::time::Instant::now() < deadline {
            std::thread::sleep(std::time::Duration::from_millis(15));
        }
        assert!(
            started.exists(),
            "in-flight probe for {plugin_id} did not start before timeout"
        );

        if do_uninstall {
            manager.uninstall_plugin(plugin_id).unwrap();
        } else {
            manager.toggle_plugin(plugin_id, Some(false)).unwrap();
        }

        fs::write(&release, "go").unwrap();
        let snap = probe_thread.join().unwrap();
        assert_eq!(
            snap.available,
            Some(true),
            "in-flight probe for {plugin_id} should still return its local snapshot"
        );
        assert!(
            runtime::cached_plugin_metadata(&rec).is_none(),
            "stale in-flight probe for {plugin_id} must not repopulate metadata_cache"
        );
    }
}

#[test]
fn uninstalled_plugin_does_not_resurrect_from_registry_cache_after_restart() {
    let _env_lock = PLUGIN_ENV_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let _registry = EnvVarGuard::set("AGENTHUB_ALLOW_INSECURE_PLUGIN_REGISTRY", Some("1"));
    let dir = tempfile::tempdir().unwrap();
    let reg_path = write_test_plugin_bundle(dir.path(), "no_resurrect", "nres_");
    let state_dir = dir.path().join("runner-plugins");

    let manager = PluginManager::with_dir(state_dir.clone());
    manager.set_registry_url(Some(&reg_path)).unwrap();
    manager.install_plugin("no_resurrect", None, true).unwrap();

    let cache_path = state_dir.join("registry-cache.json");
    assert!(cache_path.exists(), "expected registry-cache.json to exist");
    let cache_raw = fs::read_to_string(&cache_path).unwrap();
    assert!(cache_raw.contains("no_resurrect"));

    manager.uninstall_plugin("no_resurrect").unwrap();
    assert!(!state_dir.join("installed").join("no_resurrect").exists());

    // Simulate Runner restart with a fresh PluginManager instance.
    let restarted = PluginManager::with_dir(state_dir.clone());
    assert!(restarted.get_installed("no_resurrect").is_none());
    assert!(!restarted.is_plugin_enabled("no_resurrect"));
    assert!(restarted.list_installed_enabled().is_empty());
    assert!(restarted.discover_all_sessions().is_empty());
    let (views, _) = restarted.list_local_plugins_view();
    let view = views
        .iter()
        .find(|v| v.id == "no_resurrect")
        .expect("registry cache entry remains visible as catalog item");
    assert!(!view.installed);
    assert!(!view.enabled);
    assert_eq!(view.runtime_status, "not_installed");

    // Even if a leftover directory exists on disk without a state.json entry, restart does not resurrect it.
    let stray_dir = state_dir.join("installed").join("no_resurrect");
    fs::create_dir_all(&stray_dir).unwrap();
    let restarted_again = PluginManager::with_dir(state_dir);
    assert!(restarted_again.get_installed("no_resurrect").is_none());
    assert!(!restarted_again.is_plugin_enabled("no_resurrect"));
    assert!(restarted_again.list_installed_enabled().is_empty());
}

fn write_discover_sessions_plugin(
    src_dir: &Path,
    plugin_id: &str,
    prefix: &str,
    sessions: serde_json::Value,
) {
    fs::create_dir_all(src_dir).unwrap();
    let sessions_json = serde_json::to_string(&sessions).unwrap();
    let adapter = format!(
        r#"
import readline from "node:readline";
const sessions = {sessions_json};
const rl = readline.createInterface({{ input: process.stdin, crlfDelay: Infinity }});
function out(obj) {{ process.stdout.write(JSON.stringify(obj) + "\n"); }}
rl.on("line", (line) => {{
  const t = line.trim();
  if (!t.startsWith("{{")) return;
  const msg = JSON.parse(t);
  const {{ id, method }} = msg;
  if (method === "initialize") {{
    out({{ jsonrpc: "2.0", id, result: {{ protocolVersion: "1.0", agentInfo: {{ name: "disc-acp", version: "1.0.0" }} }} }});
  }} else if (method === "agenthub/probe") {{
    out({{ jsonrpc: "2.0", id, result: {{ available: true, binary_path: "node", version: "1.0.0" }} }});
  }} else if (method === "agenthub/discover") {{
    out({{ jsonrpc: "2.0", id, result: {{ sessions }} }});
  }} else if (id !== undefined) {{
    out({{ jsonrpc: "2.0", id, error: {{ code: -32601, message: "Method not found" }} }});
  }}
}});
"#
    );
    fs::write(src_dir.join("adapter.mjs"), adapter).unwrap();
    fs::write(
        src_dir.join("plugin.json"),
        serde_json::to_vec_pretty(&serde_json::json!({
            "schema_version": 1,
            "id": plugin_id,
            "name": plugin_id,
            "version": "1.0.0",
            "session_prefix": prefix,
            "runtime": { "protocol": "acp", "command": "node", "args": ["adapter.mjs"] },
            "capabilities": { "discover": true, "launch": true, "resume": true }
        }))
        .unwrap(),
    )
    .unwrap();
}

#[test]
fn set_allowed_workspaces_invalidates_runtime_metadata_cache() {
    let _env_lock = PLUGIN_ENV_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let _allow_insecure = EnvVarGuard::set("AGENTHUB_ALLOW_INSECURE_PLUGIN_REGISTRY", Some("1"));
    let dir = tempfile::tempdir().unwrap();
    let allowed_dir = dir.path().join("allowed_ws");
    fs::create_dir_all(&allowed_dir).unwrap();

    let src = dir.path().join("src_ws_cache");
    write_discover_sessions_plugin(
        &src,
        "ws_cache",
        "wsc_",
        serde_json::json!([
            { "id": "s1", "cwd": allowed_dir.to_string_lossy() }
        ]),
    );

    let manager = PluginManager::with_dir(dir.path().join("state"));
    let rec = manager
        .install_plugin("ws_cache", Some(src.to_str().unwrap()), true)
        .unwrap();
    let _ = runtime::query_plugin_metadata(&rec);
    assert!(
        runtime::cached_plugin_metadata(&rec).is_some(),
        "metadata snapshot should be cached before set_allowed_workspaces"
    );

    let gen_before = state_generation();
    let wake_before = crate::remote_host::wake::sequence();
    let updated = manager
        .set_allowed_workspaces("ws_cache", [allowed_dir.to_str().unwrap()])
        .unwrap();
    assert!(state_generation() > gen_before);
    assert!(crate::remote_host::wake::sequence() > wake_before);
    assert!(
        runtime::cached_plugin_metadata(&updated).is_none(),
        "set_allowed_workspaces must invalidate cached runtime metadata"
    );
}

#[test]
fn discover_filters_forbidden_out_of_scope_and_invalid_cwd_sessions() {
    let _env_lock = PLUGIN_ENV_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let _allow_insecure = EnvVarGuard::set("AGENTHUB_ALLOW_INSECURE_PLUGIN_REGISTRY", Some("1"));
    let dir = tempfile::tempdir().unwrap();
    let allowed_root = dir.path().join("allowed_root");
    let allowed_sub = allowed_root.join("project");
    let outside_dir = dir.path().join("outside");
    let forbidden_ssh = allowed_root.join(".ssh");
    fs::create_dir_all(&allowed_sub).unwrap();
    fs::create_dir_all(&outside_dir).unwrap();
    fs::create_dir_all(&forbidden_ssh).unwrap();

    let src = dir.path().join("src_disc_scope");
    write_discover_sessions_plugin(
        &src,
        "disc_scope",
        "dsc_",
        serde_json::json!([
            { "id": "in_scope", "cwd": allowed_sub.to_string_lossy() },
            { "id": "ws_path_in_scope", "workspace_path": allowed_root.to_string_lossy() },
            { "id": "outside", "cwd": outside_dir.to_string_lossy() },
            { "id": "forbidden_ssh", "cwd": forbidden_ssh.to_string_lossy() },
            { "id": "forbidden_root", "cwd": "/" },
            { "id": "missing_cwd" },
            { "id": "empty_cwd", "cwd": "" },
            { "id": "dot_cwd", "cwd": "." }
        ]),
    );

    let manager = PluginManager::with_dir(dir.path().join("state"));
    manager
        .install_plugin("disc_scope", Some(src.to_str().unwrap()), true)
        .unwrap();

    // Unscoped plugin drops globally forbidden directories while keeping backward-compatible sessions.
    let unscoped_ids: Vec<String> = manager
        .discover_all_sessions()
        .into_iter()
        .filter_map(|s| {
            s.get("id")
                .and_then(serde_json::Value::as_str)
                .map(str::to_string)
        })
        .collect();
    assert!(unscoped_ids.contains(&"dsc_in_scope".to_string()));
    assert!(unscoped_ids.contains(&"dsc_ws_path_in_scope".to_string()));
    assert!(unscoped_ids.contains(&"dsc_outside".to_string()));
    assert!(unscoped_ids.contains(&"dsc_missing_cwd".to_string()));
    assert!(unscoped_ids.contains(&"dsc_empty_cwd".to_string()));
    assert!(unscoped_ids.contains(&"dsc_dot_cwd".to_string()));
    assert!(!unscoped_ids.contains(&"dsc_forbidden_ssh".to_string()));
    assert!(!unscoped_ids.contains(&"dsc_forbidden_root".to_string()));

    // Narrowing allowed_workspaces invalidates cache and drops out-of-scope, forbidden, and missing/empty/'.' cwds.
    manager
        .set_allowed_workspaces("disc_scope", [allowed_root.to_str().unwrap()])
        .unwrap();
    let scoped_ids: Vec<String> = manager
        .discover_all_sessions()
        .into_iter()
        .filter_map(|s| {
            s.get("id")
                .and_then(serde_json::Value::as_str)
                .map(str::to_string)
        })
        .collect();
    assert_eq!(
        scoped_ids,
        vec![
            "dsc_in_scope".to_string(),
            "dsc_ws_path_in_scope".to_string()
        ]
    );
}
