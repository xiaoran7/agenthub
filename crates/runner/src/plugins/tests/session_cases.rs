use super::*;

#[test]
fn gateway_plugin_probes_health_and_readonly_tool_marks_sessions_non_resumable() {
    let _env_lock = PLUGIN_ENV_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let _allow_insecure = EnvVarGuard::set("AGENTHUB_ALLOW_INSECURE_PLUGIN_REGISTRY", Some("1"));
    let dir = tempfile::tempdir().unwrap();
    let state_dir = dir.path().join("state");

    let write_fixture = |id: &str,
                         category: &str,
                         capabilities: serde_json::Value,
                         probe_available: bool,
                         probe_error: Option<&str>|
     -> String {
        let src = dir.path().join("fixtures").join(id);
        fs::create_dir_all(&src).unwrap();
        let probe_result = match probe_error {
            Some(err) => serde_json::json!({
                "available": probe_available,
                "error": err,
                "version": "1.0.0"
            }),
            None => serde_json::json!({
                "available": probe_available,
                "binary_path": "node",
                "version": "1.0.0"
            }),
        };
        let adapter = format!(
            r#"
import readline from "node:readline";
const rl = readline.createInterface({{ input: process.stdin, crlfDelay: Infinity }});
function out(obj) {{ process.stdout.write(JSON.stringify(obj) + "\n"); }}
rl.on("line", (line) => {{
  const t = line.trim();
  if (!t.startsWith("{{")) return;
  const msg = JSON.parse(t);
  const {{ id, method }} = msg;
  if (method === "initialize") {{
    out({{ jsonrpc: "2.0", id, result: {{ protocolVersion: "1.0", agentInfo: {{ name: "{id}", version: "1.0.0" }} }} }});
  }} else if (method === "agenthub/probe") {{
    out({{ jsonrpc: "2.0", id, result: {probe_result} }});
  }} else if (method === "agenthub/discover") {{
    out({{ jsonrpc: "2.0", id, result: {{ sessions: [{{ id: "sess_1", cwd: "/tmp/work", title: "Session 1" }}] }} }});
  }} else if (id !== undefined) {{
    out({{ jsonrpc: "2.0", id, error: {{ code: -32601, message: "Method not found" }} }});
  }}
}});
"#
        );
        fs::write(src.join("adapter.mjs"), adapter).unwrap();
        let mut manifest = serde_json::json!({
            "schema_version": 1,
            "id": id,
            "name": id,
            "version": "1.0.0",
            "category": category,
            "session_prefix": format!("{id}_"),
            "runtime": { "protocol": "acp", "command": "node", "args": ["adapter.mjs"] }
        });
        if !capabilities.is_null() {
            manifest["capabilities"] = capabilities;
        }
        fs::write(
            src.join("plugin.json"),
            serde_json::to_vec_pretty(&manifest).unwrap(),
        )
        .unwrap();
        src.to_string_lossy().to_string()
    };

    let legacy_src = write_fixture(
        "legacy_acp_fix",
        "agent",
        serde_json::Value::Null,
        true,
        None,
    );
    let tool_src = write_fixture(
        "readonly_tool_fix",
        "tool",
        serde_json::json!({
            "discover": true,
            "launch": false,
            "resume": false,
            "models": false,
            "history": true,
            "approvals": false
        }),
        true,
        None,
    );
    let gateway_ok_src = write_fixture(
        "gateway_ok_fix",
        "gateway",
        serde_json::json!({
            "discover": false,
            "launch": false,
            "resume": false,
            "models": false,
            "history": false,
            "approvals": false
        }),
        true,
        None,
    );
    let gateway_down_src = write_fixture(
        "gateway_down_fix",
        "gateway",
        serde_json::json!({
            "discover": false,
            "launch": false,
            "resume": false,
            "models": false,
            "history": false,
            "approvals": false
        }),
        false,
        Some("gateway_offline"),
    );

    let manager = PluginManager::with_dir(state_dir);
    let legacy_rec = manager
        .install_plugin("legacy_acp_fix", Some(&legacy_src), true)
        .unwrap();
    let tool_rec = manager
        .install_plugin("readonly_tool_fix", Some(&tool_src), true)
        .unwrap();
    let gw_ok_rec = manager
        .install_plugin("gateway_ok_fix", Some(&gateway_ok_src), true)
        .unwrap();
    let gw_down_rec = manager
        .install_plugin("gateway_down_fix", Some(&gateway_down_src), true)
        .unwrap();

    // 1. Legacy agent keeps default capabilities and marks discovered sessions resumable=true
    assert_eq!(
        legacy_rec.manifest.capabilities,
        PluginCapabilities::default()
    );
    let legacy_meta = runtime::query_plugin_metadata(&legacy_rec);
    assert_eq!(legacy_meta.available, Some(true));
    assert_eq!(legacy_meta.sessions.len(), 1);
    assert_eq!(legacy_meta.sessions[0]["resumable"], true);

    // 2. Read-only tool discovers sessions and marks resumable=false
    let tool_meta = runtime::query_plugin_metadata(&tool_rec);
    assert_eq!(tool_meta.available, Some(true));
    assert_eq!(tool_meta.sessions.len(), 1);
    assert_eq!(tool_meta.sessions[0]["resumable"], false);

    // 3. Gateway plugins with discover=false and launch=false still run agenthub/probe
    let gw_ok_meta = runtime::query_plugin_metadata(&gw_ok_rec);
    assert_eq!(gw_ok_meta.available, Some(true));
    assert!(gw_ok_meta.sessions.is_empty());

    let gw_down_meta = runtime::query_plugin_metadata(&gw_down_rec);
    assert_eq!(gw_down_meta.available, Some(false));
    assert_eq!(gw_down_meta.error.as_deref(), Some("gateway_offline"));

    let (views, _) = manager.list_local_plugins_view();
    let by_id: HashMap<&str, &PluginView> = views.iter().map(|v| (v.id.as_str(), v)).collect();
    assert_eq!(by_id["gateway_ok_fix"].available, Some(true));
    assert_eq!(by_id["gateway_ok_fix"].runtime_status, "ready");
    assert_eq!(by_id["gateway_down_fix"].available, Some(false));
    assert_eq!(
        by_id["gateway_down_fix"].error.as_deref(),
        Some("gateway_offline")
    );
}

#[test]
fn resumable_upper_bound_clamps_explicit_true_on_readonly_tool_and_unavailable_plugin() {
    let _env_lock = PLUGIN_ENV_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let _allow_insecure = EnvVarGuard::set("AGENTHUB_ALLOW_INSECURE_PLUGIN_REGISTRY", Some("1"));
    let dir = tempfile::tempdir().unwrap();
    let state_dir = dir.path().join("state");

    let write_fixture = |id: &str,
                         category: &str,
                         capabilities: serde_json::Value,
                         probe_available: bool,
                         sessions_json: serde_json::Value|
     -> String {
        let src = dir.path().join("fixtures").join(id);
        fs::create_dir_all(&src).unwrap();
        let probe_result = serde_json::json!({
            "available": probe_available,
            "binary_path": "node",
            "version": "1.0.0"
        });
        let adapter = format!(
            r#"
import readline from "node:readline";
const rl = readline.createInterface({{ input: process.stdin, crlfDelay: Infinity }});
function out(obj) {{ process.stdout.write(JSON.stringify(obj) + "\n"); }}
rl.on("line", (line) => {{
  const t = line.trim();
  if (!t.startsWith("{{")) return;
  const msg = JSON.parse(t);
  const {{ id, method }} = msg;
  if (method === "initialize") {{
    out({{ jsonrpc: "2.0", id, result: {{ protocolVersion: "1.0", agentInfo: {{ name: "{id}", version: "1.0.0" }} }} }});
  }} else if (method === "agenthub/probe") {{
    out({{ jsonrpc: "2.0", id, result: {probe_result} }});
  }} else if (method === "agenthub/discover") {{
    out({{ jsonrpc: "2.0", id, result: {{ sessions: {sessions_json} }} }});
  }} else if (id !== undefined) {{
    out({{ jsonrpc: "2.0", id, error: {{ code: -32601, message: "Method not found" }} }});
  }}
}});
"#
        );
        fs::write(src.join("adapter.mjs"), adapter).unwrap();
        let mut manifest = serde_json::json!({
            "schema_version": 1,
            "id": id,
            "name": id,
            "version": "1.0.0",
            "category": category,
            "session_prefix": format!("{id}_"),
            "runtime": { "protocol": "acp", "command": "node", "args": ["adapter.mjs"] }
        });
        if !capabilities.is_null() {
            manifest["capabilities"] = capabilities;
        }
        fs::write(
            src.join("plugin.json"),
            serde_json::to_vec_pretty(&manifest).unwrap(),
        )
        .unwrap();
        src.to_string_lossy().to_string()
    };

    // Contradictory input 1: read-only tool with capabilities.resume=false explicitly returns resumable:true
    let readonly_src = write_fixture(
        "readonly_explicit_true",
        "tool",
        serde_json::json!({
            "discover": true,
            "launch": false,
            "resume": false,
            "models": false,
            "history": true,
            "approvals": false
        }),
        true,
        serde_json::json!([
            { "id": "s1", "cwd": "/tmp/work", "title": "Claimed resumable", "resumable": true }
        ]),
    );
    // Contradictory input 2: unavailable agent explicitly returns resumable:true
    let unavailable_src = write_fixture(
        "unavail_explicit_true",
        "agent",
        serde_json::Value::Null,
        false,
        serde_json::json!([
            { "id": "s2", "cwd": "/tmp/work", "title": "Unavailable claimed resumable", "resumable": true }
        ]),
    );
    // Upper bound (not unconditional override): available agent returning explicit resumable:false stays false
    let available_src = write_fixture(
        "avail_mixed_resumable",
        "agent",
        serde_json::Value::Null,
        true,
        serde_json::json!([
            { "id": "s3_no", "cwd": "/tmp/work", "title": "Explicit false", "resumable": false },
            { "id": "s3_yes", "cwd": "/tmp/work", "title": "Explicit true", "resumable": true }
        ]),
    );

    let manager = PluginManager::with_dir(state_dir);
    let readonly_rec = manager
        .install_plugin("readonly_explicit_true", Some(&readonly_src), true)
        .unwrap();
    let unavailable_rec = manager
        .install_plugin("unavail_explicit_true", Some(&unavailable_src), true)
        .unwrap();
    let available_rec = manager
        .install_plugin("avail_mixed_resumable", Some(&available_src), true)
        .unwrap();

    let readonly_meta = runtime::query_plugin_metadata(&readonly_rec);
    assert_eq!(readonly_meta.sessions.len(), 1);
    assert_eq!(readonly_meta.sessions[0]["resumable"], false);

    let unavailable_meta = runtime::query_plugin_metadata(&unavailable_rec);
    assert_eq!(unavailable_meta.available, Some(false));
    assert_eq!(unavailable_meta.sessions.len(), 1);
    assert_eq!(unavailable_meta.sessions[0]["resumable"], false);

    let available_meta = runtime::query_plugin_metadata(&available_rec);
    assert_eq!(available_meta.sessions.len(), 2);
    assert_eq!(available_meta.sessions[0]["resumable"], false);
    assert_eq!(available_meta.sessions[1]["resumable"], true);
}

#[test]
fn gateway_with_legacy_default_capabilities_is_excluded_from_session_discovery() {
    let _env_lock = PLUGIN_ENV_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let _allow_insecure = EnvVarGuard::set("AGENTHUB_ALLOW_INSECURE_PLUGIN_REGISTRY", Some("1"));
    let dir = tempfile::tempdir().unwrap();
    let state_dir = dir.path().join("state");

    let write_fixture = |id: &str, category: &str| -> String {
        let src = dir.path().join("fixtures").join(id);
        fs::create_dir_all(&src).unwrap();
        let adapter = format!(
            r#"
import readline from "node:readline";
const rl = readline.createInterface({{ input: process.stdin, crlfDelay: Infinity }});
function out(obj) {{ process.stdout.write(JSON.stringify(obj) + "\n"); }}
rl.on("line", (line) => {{
  const t = line.trim();
  if (!t.startsWith("{{")) return;
  const msg = JSON.parse(t);
  const {{ id, method }} = msg;
  if (method === "initialize") {{
    out({{ jsonrpc: "2.0", id, result: {{ protocolVersion: "1.0", agentInfo: {{ name: "{id}", version: "1.0.0" }} }} }});
  }} else if (method === "agenthub/probe") {{
    out({{ jsonrpc: "2.0", id, result: {{ available: true, binary_path: "node", version: "1.0.0" }} }});
  }} else if (method === "agenthub/discover") {{
    out({{ jsonrpc: "2.0", id, result: {{ sessions: [{{ id: "leaked_1", cwd: "/tmp/work", title: "Should not leak" }}] }} }});
  }} else if (id !== undefined) {{
    out({{ jsonrpc: "2.0", id, error: {{ code: -32601, message: "Method not found" }} }});
  }}
}});
"#
        );
        fs::write(src.join("adapter.mjs"), adapter).unwrap();
        // Deliberately omit `capabilities` so it inherits PluginCapabilities::default() (discover=true).
        let manifest = serde_json::json!({
            "schema_version": 1,
            "id": id,
            "name": id,
            "version": "1.0.0",
            "category": category,
            "session_prefix": format!("{id}_"),
            "runtime": { "protocol": "acp", "command": "node", "args": ["adapter.mjs"] }
        });
        fs::write(
            src.join("plugin.json"),
            serde_json::to_vec_pretty(&manifest).unwrap(),
        )
        .unwrap();
        src.to_string_lossy().to_string()
    };

    let gw_src = write_fixture("gateway_legacy_caps", "gateway");
    let agent_src = write_fixture("agent_legacy_caps", "agent");

    let manager = PluginManager::with_dir(state_dir);
    let gw_rec = manager
        .install_plugin("gateway_legacy_caps", Some(&gw_src), true)
        .unwrap();
    let _agent_rec = manager
        .install_plugin("agent_legacy_caps", Some(&agent_src), true)
        .unwrap();

    // Confirm the contradictory manifest indeed has default discover=true.
    assert!(gw_rec.manifest.capabilities.discover);

    // Health probe still works for gateway, but session discovery is suppressed.
    let gw_meta = runtime::query_plugin_metadata(&gw_rec);
    assert_eq!(gw_meta.available, Some(true));
    assert!(gw_meta.sessions.is_empty());

    // discover_all_sessions returns only the agent session, never the gateway session.
    let discovered = manager.discover_all_sessions();
    assert_eq!(discovered.len(), 1);
    assert_eq!(discovered[0]["provider"], "agent_legacy_caps");
}
