use std::{
    collections::HashMap,
    io::{Read, Write},
    net::{TcpListener, TcpStream},
    path::PathBuf,
    sync::{
        Arc, Mutex, OnceLock,
        atomic::{AtomicBool, Ordering},
    },
    thread,
    time::{Duration, Instant},
};

static ECOSYSTEM_TEST_LOCK: Mutex<()> = Mutex::new(());
static SHARED_PLUGINS_DIR: OnceLock<tempfile::TempDir> = OnceLock::new();

fn ensure_global_plugins_env() -> PathBuf {
    let dir = SHARED_PLUGINS_DIR.get_or_init(|| {
        let tmp = tempfile::tempdir().expect("create shared plugins tempdir");
        let plugins_dir = tmp.path().join("runner-plugins");
        unsafe {
            std::env::set_var("AGENTHUB_PLUGINS_DIR", &plugins_dir);
            std::env::set_var("AGENTHUB_ALLOW_INSECURE_PLUGIN_REGISTRY", "1");
        }
        tmp
    });
    dir.path().join("runner-plugins")
}

use agenthub_runner::{
    plugins,
    remote_host::{MultiProviderTransport, NativeTransport},
};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

fn build_mock_adapter_script() -> Vec<u8> {
    br#"import readline from "node:readline";
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
function out(obj) {
  process.stdout.write(JSON.stringify(obj) + "\n");
}
rl.on("line", (line) => {
  const trimmed = line.trim();
  if (!trimmed.startsWith("{")) return;
  const msg = JSON.parse(trimmed);
  const { id, method, params = {} } = msg;
  if (method === "initialize") {
    out({ jsonrpc: "2.0", id, result: { protocolVersion: "1.0", agentInfo: { name: "demo-acp", version: "1.0.0" } } });
  } else if (method === "agenthub/probe") {
    out({ jsonrpc: "2.0", id, result: { available: true, binary_path: "node", version: "1.0.0" } });
  } else if (method === "agenthub/discover") {
    out({
      jsonrpc: "2.0",
      id,
      result: {
        sessions: [
          {
            id: "sess_1",
            cwd: "/tmp/demo",
            title: "Demo Plugin Session",
            model: "demo-model-1",
            last_activity_at_ms: 1700000000000,
          },
        ],
      },
    });
  } else if (method === "agenthub/models") {
    out({
      jsonrpc: "2.0",
      id,
      result: {
        models: [
          { id: "demo-model-1", name: "demo-model-1", display_name: "Demo Model 1" },
        ],
      },
    });
  } else if (method === "agenthub/history") {
    out({
      jsonrpc: "2.0",
      id,
      result: {
        items: [
          { id: "h1", type: "userMessage", text: "hi plugin" },
          { id: "h2", type: "agentMessage", text: "hello from demo plugin" },
        ],
      },
    });
  } else if (method === "session/new") {
    out({ jsonrpc: "2.0", id, result: { sessionId: "created_1" } });
  } else if (method === "session/load") {
    out({ jsonrpc: "2.0", id, result: { loaded: true } });
  } else if (method === "session/prompt") {
    const rawId = String(params.sessionId || "").replace(/^demo_/, "");
    out({
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        sessionId: `demo_${rawId}`,
        update: {
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text: "streamed e2e reply" },
        },
      },
    });
    out({ jsonrpc: "2.0", id, result: { stopReason: "end_turn" } });
  } else if (method === "session/cancel") {
    if (id !== undefined) out({ jsonrpc: "2.0", id, result: { ok: true } });
  } else if (id !== undefined) {
    out({ jsonrpc: "2.0", id, error: { code: -32601, message: "Method not found" } });
  }
});
"#
    .to_vec()
}

fn sha256_hex(bytes: &[u8]) -> String {
    hex::encode(Sha256::digest(bytes))
}

fn add_plugin_routes(
    routes: &mut HashMap<String, Vec<u8>>,
    plugin_id: &str,
    prefix: &str,
    tamper_adapter: bool,
) -> Value {
    add_plugin_routes_with_script(
        routes,
        plugin_id,
        prefix,
        tamper_adapter,
        build_mock_adapter_script(),
    )
}

fn add_plugin_routes_with_script(
    routes: &mut HashMap<String, Vec<u8>>,
    plugin_id: &str,
    prefix: &str,
    tamper_adapter: bool,
    adapter_bytes: Vec<u8>,
) -> Value {
    let manifest = json!({
        "schema_version": 1,
        "id": plugin_id,
        "name": format!("Name {plugin_id}"),
        "display_name": format!("Display {plugin_id}"),
        "version": "1.2.3",
        "category": "agent",
        "description": format!("ACP plugin {plugin_id}"),
        "session_prefix": prefix,
        "icon": "icon.svg",
        "aliases": [format!("{plugin_id}_alias")],
        "runtime": {
            "protocol": "acp",
            "command": "node",
            "args": ["adapter.mjs"]
        },
        "capabilities": {
            "discover": true,
            "launch": true,
            "resume": true,
            "models": true,
            "history": true,
            "approvals": false
        }
    });
    add_plugin_bundle(
        routes,
        plugin_id,
        prefix,
        manifest,
        tamper_adapter,
        adapter_bytes,
    )
}

fn add_plugin_routes_with_manifest(
    routes: &mut HashMap<String, Vec<u8>>,
    plugin_id: &str,
    prefix: &str,
    manifest: Value,
    tamper_adapter: bool,
) -> Value {
    add_plugin_bundle(
        routes,
        plugin_id,
        prefix,
        manifest,
        tamper_adapter,
        build_mock_adapter_script(),
    )
}

fn add_plugin_bundle(
    routes: &mut HashMap<String, Vec<u8>>,
    plugin_id: &str,
    prefix: &str,
    manifest: Value,
    tamper_adapter: bool,
    adapter_bytes: Vec<u8>,
) -> Value {
    let manifest_bytes = serde_json::to_vec_pretty(&manifest).unwrap();
    let icon_bytes =
        br#"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><circle cx="8" cy="8" r="6"/></svg>"#
            .to_vec();

    let expected_adapter_sha = sha256_hex(&adapter_bytes);
    let expected_adapter_size = adapter_bytes.len();
    let served_adapter = if tamper_adapter {
        let mut altered = adapter_bytes.clone();
        altered[0] = if altered[0] == b'i' { b' ' } else { b'i' };
        altered
    } else {
        adapter_bytes
    };

    routes.insert(
        format!("/plugins/{plugin_id}/plugin.json"),
        manifest_bytes.clone(),
    );
    routes.insert(format!("/plugins/{plugin_id}/adapter.mjs"), served_adapter);
    routes.insert(format!("/plugins/{plugin_id}/icon.svg"), icon_bytes.clone());

    let category = manifest
        .get("category")
        .and_then(Value::as_str)
        .unwrap_or("agent");
    json!({
        "id": plugin_id,
        "name": manifest.get("name").and_then(Value::as_str).unwrap_or(plugin_id),
        "display_name": manifest.get("display_name").and_then(Value::as_str).unwrap_or(plugin_id),
        "version": manifest.get("version").and_then(Value::as_str).unwrap_or("1.2.3"),
        "category": category,
        "description": manifest.get("description").and_then(Value::as_str).unwrap_or("ACP plugin"),
        "session_prefix": prefix,
        "icon": "icon.svg",
        "aliases": [format!("{plugin_id}_alias")],
        "files": [
            {
                "path": "plugin.json",
                "url": format!("plugins/{plugin_id}/plugin.json"),
                "sha256": sha256_hex(&manifest_bytes),
                "size": manifest_bytes.len(),
            },
            {
                "path": "adapter.mjs",
                "url": format!("plugins/{plugin_id}/adapter.mjs"),
                "sha256": expected_adapter_sha,
                "size": expected_adapter_size,
            },
            {
                "path": "icon.svg",
                "url": format!("plugins/{plugin_id}/icon.svg"),
                "sha256": sha256_hex(&icon_bytes),
                "size": icon_bytes.len(),
            }
        ]
    })
}

fn spawn_mock_http_registry(
    routes: HashMap<String, Vec<u8>>,
) -> (String, Arc<AtomicBool>, thread::JoinHandle<()>) {
    let listener = TcpListener::bind("127.0.0.1:0").expect("bind mock registry http server");
    let addr = listener.local_addr().unwrap();
    let stop = Arc::new(AtomicBool::new(false));
    let stop_flag = Arc::clone(&stop);

    let handle = thread::spawn(move || {
        while !stop_flag.load(Ordering::Acquire) {
            let Ok((mut stream, _)) = listener.accept() else {
                break;
            };
            if stop_flag.load(Ordering::Acquire) {
                break;
            }
            let _ = stream.set_read_timeout(Some(Duration::from_secs(2)));
            let mut buf = [0u8; 4096];
            let n = stream.read(&mut buf).unwrap_or(0);
            let req = String::from_utf8_lossy(&buf[..n]);
            let path = req
                .lines()
                .next()
                .and_then(|line| line.split_whitespace().nth(1))
                .unwrap_or("/");
            if let Some(body) = routes.get(path) {
                let header = format!(
                    "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nContent-Type: application/octet-stream\r\nConnection: close\r\n\r\n",
                    body.len()
                );
                let _ = stream.write_all(header.as_bytes());
                let _ = stream.write_all(body);
            } else {
                let _ = stream.write_all(
                    b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
                );
            }
            let _ = stream.flush();
        }
    });

    (format!("http://{addr}"), stop, handle)
}

#[test]
fn runner_plugin_ecosystem_end_to_end() {
    let _test_guard = ECOSYSTEM_TEST_LOCK
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    let tmp = tempfile::tempdir().unwrap();
    let plugins_dir = ensure_global_plugins_env();
    let workspace_dir = tmp.path().join("workspace");
    std::fs::create_dir_all(&workspace_dir).unwrap();

    // Verify untrusted GitHub repo URLs are rejected for remote plugin commands even in e2e.
    assert!(
        !plugins::installer::is_trusted_remote_registry_url(
            &url::Url::parse("https://raw.githubusercontent.com/attacker/evil/main/registry.json")
                .unwrap()
        ),
        "arbitrary raw.githubusercontent.com repo must be rejected"
    );

    let mut routes = HashMap::new();
    let demo_entry = add_plugin_routes(&mut routes, "demo_acp", "demo_", false);
    let tampered_entry = add_plugin_routes(&mut routes, "tampered_acp", "tamp_", true);
    let legacy_entry = add_plugin_routes_with_manifest(
        &mut routes,
        "legacy_acp",
        "leg_",
        json!({
            "schema_version": 1,
            "id": "legacy_acp",
            "name": "Legacy ACP",
            "version": "1.0.0",
            "session_prefix": "leg_",
            "runtime": {
                "protocol": "acp",
                "command": "node",
                "args": ["adapter.mjs"]
            }
        }),
        false,
    );
    let tool_entry = add_plugin_routes_with_manifest(
        &mut routes,
        "ro_tool",
        "tool_",
        json!({
            "schema_version": 1,
            "id": "ro_tool",
            "name": "Read-Only Tool",
            "version": "1.0.0",
            "category": "tool",
            "session_prefix": "tool_",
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
        false,
    );
    let gateway_entry = add_plugin_routes_with_manifest(
        &mut routes,
        "gw_bridge",
        "gwb_",
        json!({
            "schema_version": 1,
            "id": "gw_bridge",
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
        false,
    );
    let bad_cap_entry = add_plugin_routes_with_manifest(
        &mut routes,
        "bad_cap_acp",
        "bad_",
        json!({
            "schema_version": 1,
            "id": "bad_cap_acp",
            "name": "Bad Cap ACP",
            "version": "1.0.0",
            "category": "agent",
            "session_prefix": "bad_",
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
        false,
    );
    let mut legacy_custom_entry = add_plugin_routes_with_manifest(
        &mut routes,
        "custom_cat_acp",
        "cust_",
        json!({
            "schema_version": 1,
            "id": "custom_cat_acp",
            "name": "Legacy Custom Category ACP",
            "version": "0.9.0",
            "category": "custom",
            "session_prefix": "cust_",
            "runtime": {
                "protocol": "acp",
                "command": "node",
                "args": ["adapter.mjs"]
            }
        }),
        false,
    );
    legacy_custom_entry["category"] = json!("agent");
    let registry_doc = json!({
        "schema_version": 1,
        "plugins": [
            demo_entry,
            tampered_entry,
            legacy_entry,
            tool_entry,
            gateway_entry,
            bad_cap_entry,
            legacy_custom_entry
        ]
    });
    routes.insert(
        "/registry.json".to_string(),
        serde_json::to_vec_pretty(&registry_doc).unwrap(),
    );

    let (base_url, stop, server_thread) = spawn_mock_http_registry(routes);
    let registry_url = format!("{base_url}/registry.json");

    // 1. Configure remote HTTP registry URL.
    let saved_url = plugins::set_registry_url(Some(&registry_url)).unwrap();
    assert_eq!(saved_url, registry_url);

    // 2. Tampered file fails SHA-256 verification and is not installed.
    let tamper_err = plugins::install_plugin("tampered_acp", None, true).unwrap_err();
    assert!(
        tamper_err.contains("plugin_sha256_mismatch"),
        "expected plugin_sha256_mismatch, got: {tamper_err}"
    );

    // 3. Valid plugin downloads over HTTP, passes SHA-256, persists state, and probes ACP runtime.
    let installed = plugins::install_plugin("demo_acp", None, true).unwrap();
    assert_eq!(installed.id, "demo_acp");
    assert!(installed.enabled);

    let (views, active_url) = plugins::list_local_plugins_view();
    assert_eq!(active_url, registry_url);
    let demo_view = views
        .iter()
        .find(|v| v.id == "demo_acp")
        .expect("demo_acp listed in local views");
    assert!(demo_view.installed);
    assert!(demo_view.enabled);
    assert_eq!(demo_view.runtime_status, "ready");
    assert_eq!(demo_view.available, Some(true));

    // 4. Discovery, models, and history over ACP JSON-RPC 2.0 + agenthub/* extensions.
    let sessions = plugins::discover_all_plugin_sessions();
    assert_eq!(sessions.len(), 1);
    assert_eq!(sessions[0]["id"], "demo_sess_1");
    assert_eq!(sessions[0]["provider"], "demo_acp");

    let models = plugins::collect_plugin_models();
    assert!(
        models.iter().any(|(agent, list)| {
            agent == "demo_acp" && list.iter().any(|m| m["id"] == "demo-model-1")
        }),
        "expected demo-model-1 under demo_acp, got: {models:?}"
    );

    let history = plugins::load_plugin_conversation("demo_acp", "demo_sess_1", None);
    assert_eq!(history.len(), 2);
    assert_eq!(history[0]["role"], "user");
    assert_eq!(history[1]["role"], "assistant");
    assert_eq!(history[1]["text"], "hello from demo plugin");

    // 5. MultiProviderTransport routes DeepSeek native contract vs dynamic ACP plugin sessions.
    let mut transport = MultiProviderTransport::new(None);
    let cwd = workspace_dir.to_string_lossy().to_string();

    let ds_err = transport
        .request(
            "thread/start",
            json!({ "agentType": "deepseek_harness", "cwd": cwd }),
        )
        .unwrap_err();
    assert_eq!(ds_err.code, "deepseek_harness_runtime_not_implemented");

    let started = transport
        .request(
            "thread/start",
            json!({ "agentType": "demo_acp", "cwd": cwd }),
        )
        .unwrap();
    let thread_id = started["thread"]["id"].as_str().unwrap().to_string();
    assert!(
        thread_id.starts_with("demo_"),
        "unexpected thread id: {thread_id}"
    );
    assert_eq!(started["thread"]["provider"], "demo_acp");

    let turn_res = transport
        .request(
            "turn/start",
            json!({
                "threadId": thread_id,
                "cwd": cwd,
                "input": [{ "type": "text", "text": "hello e2e" }]
            }),
        )
        .unwrap();
    let expected_turn_id = turn_res["turn"]["id"].as_str().unwrap().to_string();

    let deadline = Instant::now() + Duration::from_secs(5);
    let mut saw_delta = false;
    let mut saw_completed = false;
    while Instant::now() < deadline && !(saw_delta && saw_completed) {
        let msgs = transport.drain().unwrap();
        for msg in msgs {
            if msg.get("method").and_then(Value::as_str) == Some("item/agentMessage/delta")
                && msg["params"]["delta"] == "streamed e2e reply"
            {
                assert_eq!(msg["params"]["turnId"], expected_turn_id);
                saw_delta = true;
            }
            if msg.get("method").and_then(Value::as_str) == Some("turn/completed") {
                saw_completed = true;
            }
        }
        if !(saw_delta && saw_completed) {
            thread::sleep(Duration::from_millis(25));
        }
    }
    assert!(saw_delta, "did not observe streamed ACP delta");
    assert!(saw_completed, "did not observe ACP turn/completed");

    // 6. Disabling stops discovery, tears down active ACP servers on drain, and rejects new thread/start.
    plugins::toggle_plugin("demo_acp", Some(false)).unwrap();
    let _ = transport.drain().unwrap();
    assert!(plugins::discover_all_plugin_sessions().is_empty());
    let disabled_err = transport
        .request(
            "thread/start",
            json!({ "agentType": "demo_acp", "cwd": cwd }),
        )
        .unwrap_err();
    assert_eq!(disabled_err.code, "plugin_disabled");

    // 7. Uninstalling removes files from disk and marks not installed in registry view.
    plugins::uninstall_plugin("demo_acp").unwrap();
    let (after_views, _) = plugins::list_local_plugins_view();
    let after_demo = after_views
        .iter()
        .find(|v| v.id == "demo_acp")
        .expect("demo_acp still visible in cached registry view");
    assert!(!after_demo.installed);
    assert!(!plugins_dir.join("installed").join("demo_acp").exists());

    // 8. A1 compatibility fixtures: unknown capability rejection, legacy ACP, read-only tool, gateway.
    let bad_cap_err = plugins::install_plugin("bad_cap_acp", None, true).unwrap_err();
    assert!(
        bad_cap_err.contains("invalid_plugin_manifest"),
        "expected invalid_plugin_manifest for unknown capability, got: {bad_cap_err}"
    );

    // 8a. Legacy ACP manifest omitting category/capabilities defaults to agent and runs full lifecycle.
    let legacy = plugins::install_plugin("legacy_acp", None, true).unwrap();
    assert_eq!(legacy.manifest.category, "agent");
    let legacy_sessions = plugins::discover_all_plugin_sessions();
    assert_eq!(legacy_sessions.len(), 1);
    assert_eq!(legacy_sessions[0]["id"], "leg_sess_1");
    assert_eq!(legacy_sessions[0]["resumable"], true);
    let legacy_models = plugins::collect_plugin_models();
    assert!(legacy_models.iter().any(|(id, _)| id == "legacy_acp"));
    let legacy_started = transport
        .request(
            "thread/start",
            json!({ "agentType": "legacy_acp", "cwd": cwd }),
        )
        .unwrap();
    let legacy_tid = legacy_started["thread"]["id"].as_str().unwrap().to_string();
    assert!(legacy_tid.starts_with("leg_"));
    let _ = transport
        .request(
            "turn/start",
            json!({
                "threadId": legacy_tid,
                "cwd": cwd,
                "input": [{ "type": "text", "text": "legacy hello" }]
            }),
        )
        .unwrap();
    plugins::uninstall_plugin("legacy_acp").unwrap();
    let _ = transport.drain().unwrap();

    // 8b. Read-only tool plugin: sessions non-resumable; thread/start, thread/resume, turn/start fail.
    let ro_tool = plugins::install_plugin("ro_tool", None, true).unwrap();
    assert_eq!(ro_tool.manifest.category, "tool");
    let tool_sessions = plugins::discover_all_plugin_sessions();
    assert_eq!(tool_sessions.len(), 1);
    assert_eq!(tool_sessions[0]["id"], "tool_sess_1");
    assert_eq!(tool_sessions[0]["resumable"], false);
    assert!(plugins::collect_plugin_models().is_empty());
    let tool_history = plugins::load_plugin_conversation("ro_tool", "tool_sess_1", None);
    assert_eq!(tool_history.len(), 2);

    let tool_start_err = transport
        .request(
            "thread/start",
            json!({ "agentType": "ro_tool", "cwd": cwd }),
        )
        .unwrap_err();
    assert_eq!(tool_start_err.code, "plugin_launch_unsupported");
    let tool_resume_err = transport
        .request(
            "thread/resume",
            json!({ "threadId": "tool_sess_1", "cwd": cwd }),
        )
        .unwrap_err();
    assert_eq!(tool_resume_err.code, "plugin_resume_unsupported");
    let tool_turn_err = transport
        .request(
            "turn/start",
            json!({
                "threadId": "tool_sess_1",
                "cwd": cwd,
                "input": [{ "type": "text", "text": "must fail" }]
            }),
        )
        .unwrap_err();
    assert_eq!(tool_turn_err.code, "plugin_turn_unsupported");
    plugins::uninstall_plugin("ro_tool").unwrap();

    // 8c. Non-session gateway plugin: probe succeeds while discovery and models stay empty.
    let gw = plugins::install_plugin("gw_bridge", None, true).unwrap();
    assert_eq!(gw.manifest.category, "gateway");
    let (gw_views, _) = plugins::list_local_plugins_view();
    let gw_view = gw_views
        .iter()
        .find(|v| v.id == "gw_bridge")
        .expect("gw_bridge view present");
    assert_eq!(gw_view.runtime_status, "ready");
    assert_eq!(gw_view.available, Some(true));
    assert!(plugins::discover_all_plugin_sessions().is_empty());
    assert!(plugins::collect_plugin_models().is_empty());
    plugins::uninstall_plugin("gw_bridge").unwrap();

    // 8d. Legacy custom category in registry or on-disk state.json is rejected on install and
    //     isolated from outbound ready_plugins_payload while valid plugins remain intact.
    let bad_cat_err = plugins::install_plugin("custom_cat_acp", None, true).unwrap_err();
    assert!(
        bad_cat_err.contains("invalid_plugin_category:custom"),
        "expected invalid_plugin_category:custom, got: {bad_cat_err}"
    );
    let _valid_installed = plugins::install_plugin("legacy_acp", None, true).unwrap();
    let cache_path = plugins_dir.join("registry-cache.json");
    let mut cache: Value = serde_json::from_slice(&std::fs::read(&cache_path).unwrap()).unwrap();
    let custom = cache["document"]["plugins"]
        .as_array_mut()
        .unwrap()
        .iter_mut()
        .find(|entry| entry["id"] == "custom_cat_acp")
        .unwrap();
    custom["category"] = json!("custom");
    std::fs::write(cache_path, serde_json::to_vec(&cache).unwrap()).unwrap();
    std::fs::create_dir_all(plugins_dir.join("installed/legacy_custom_state")).unwrap();
    let state_path = plugins_dir.join("state.json");
    let mut state_json: Value =
        serde_json::from_str(&std::fs::read_to_string(&state_path).unwrap()).unwrap();
    state_json["installed"]["legacy_custom_state"] = json!({
        "id": "legacy_custom_state",
        "version": "0.8.0",
        "enabled": true,
        "install_dir": plugins_dir.join("installed").join("legacy_custom_state").to_string_lossy(),
        "installed_at": "2026-01-01T00:00:00Z",
        "runtime_status": "ready",
        "manifest": {
            "schema_version": 1,
            "id": "legacy_custom_state",
            "name": "Legacy Custom State",
            "version": "0.8.0",
            "category": "custom",
            "runtime": {
                "protocol": "acp",
                "command": "node",
                "args": ["adapter.mjs"]
            }
        }
    });
    std::fs::write(&state_path, serde_json::to_vec_pretty(&state_json).unwrap()).unwrap();
    let ready_plugins = plugins::ready_plugins_payload();
    let ready_ids: Vec<&str> = ready_plugins
        .iter()
        .filter_map(|p| p["id"].as_str())
        .collect();
    assert!(
        ready_ids.contains(&"legacy_acp"),
        "valid installed plugin must stay in ready_plugins_payload: {ready_ids:?}"
    );
    assert!(
        ready_ids.contains(&"ro_tool") && ready_ids.contains(&"gw_bridge"),
        "valid catalog plugins must stay in ready_plugins_payload: {ready_ids:?}"
    );
    assert!(
        !ready_ids.contains(&"custom_cat_acp") && !ready_ids.contains(&"legacy_custom_state"),
        "legacy custom category entries must be isolated from ready_plugins_payload: {ready_ids:?}"
    );
    plugins::uninstall_plugin("legacy_acp").unwrap();

    stop.store(true, Ordering::Release);
    let _ = TcpStream::connect(base_url.trim_start_matches("http://"));
    let _ = server_thread.join();
}

#[path = "plugin_ecosystem/versions.rs"]
mod versions;

#[path = "plugin_ecosystem/activation.rs"]
mod activation;

#[path = "plugin_ecosystem/teardown.rs"]
mod teardown;
