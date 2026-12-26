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

    json!({
        "id": plugin_id,
        "name": format!("Name {plugin_id}"),
        "display_name": format!("Display {plugin_id}"),
        "version": "1.2.3",
        "category": "agent",
        "description": format!("ACP plugin {plugin_id}"),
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

static E2E_LOCK: Mutex<()> = Mutex::new(());
static E2E_PLUGINS_DIR: OnceLock<PathBuf> = OnceLock::new();

fn init_e2e_plugins_dir() -> PathBuf {
    E2E_PLUGINS_DIR
        .get_or_init(|| {
            let dir =
                std::env::temp_dir().join(format!("agenthub-e2e-plugins-{}", std::process::id()));
            let _ = std::fs::remove_dir_all(&dir);
            std::fs::create_dir_all(&dir).unwrap();
            // Must be set before first access to plugins::global_manager().
            unsafe {
                std::env::set_var("AGENTHUB_PLUGINS_DIR", &dir);
                std::env::set_var("AGENTHUB_ALLOW_INSECURE_PLUGIN_REGISTRY", "1");
            }
            dir
        })
        .clone()
}

#[test]
fn runner_plugin_ecosystem_end_to_end() {
    let _e2e_guard = E2E_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let tmp = tempfile::tempdir().unwrap();
    let plugins_dir = init_e2e_plugins_dir();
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
    let registry_doc = json!({
        "schema_version": 1,
        "plugins": [demo_entry, tampered_entry]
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

    stop.store(true, Ordering::Release);
    let _ = TcpStream::connect(base_url.trim_start_matches("http://"));
    let _ = server_thread.join();
}

fn build_alpha_tool_adapter_script() -> Vec<u8> {
    br#"import readline from "node:readline";
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
function out(obj) {
  process.stdout.write(JSON.stringify(obj) + "\n");
}
let sessionSeq = 0;
rl.on("line", (line) => {
  const trimmed = line.trim();
  if (!trimmed.startsWith("{")) return;
  const msg = JSON.parse(trimmed);
  const { id, method, params = {} } = msg;
  if (method === "initialize") {
    out({ jsonrpc: "2.0", id, result: { protocolVersion: "1.0", agentInfo: { name: "alpha-acp", version: "1.0.0" } } });
  } else if (method === "agenthub/probe") {
    out({ jsonrpc: "2.0", id, result: { available: true, binary_path: "node", version: "1.0.0" } });
  } else if (method === "agenthub/discover") {
    out({ jsonrpc: "2.0", id, result: { sessions: [] } });
  } else if (method === "agenthub/models") {
    out({ jsonrpc: "2.0", id, result: { models: [] } });
  } else if (method === "session/new") {
    sessionSeq += 1;
    out({ jsonrpc: "2.0", id, result: { sessionId: `raw_alpha_${sessionSeq}` } });
  } else if (method === "session/prompt") {
    const rawId = String(params.sessionId || "").replace(/^alpha_/, "");
    const text = (params.prompt && params.prompt[0] && params.prompt[0].text) || "";
    if (text.includes("bg_only")) {
      out({
        jsonrpc: "2.0",
        method: "session/update",
        params: {
          sessionId: rawId,
          update: {
            sessionUpdate: "tool_call",
            toolCallId: "tc_alpha_bg_only",
            title: "background watcher",
            kind: "execute",
            status: "in_progress",
            rawInput: { command: "watch", background: true },
          },
        },
      });
      out({ jsonrpc: "2.0", id, result: { stopReason: "end_turn" } });
    } else {
      out({
        jsonrpc: "2.0",
        method: "session/update",
        params: {
          sessionId: rawId,
          update: {
            sessionUpdate: "tool_call",
            toolCallId: "tc_alpha_fg",
            title: "foreground build",
            kind: "execute",
            status: "in_progress",
            rawInput: { command: "cargo check" },
          },
        },
      });
      out({
        jsonrpc: "2.0",
        method: "session/update",
        params: {
          sessionId: rawId,
          update: {
            sessionUpdate: "tool_call",
            toolCallId: "tc_alpha_bg",
            title: "background log tail",
            kind: "execute",
            status: "in_progress",
            rawInput: { command: "tail -f app.log", background: true },
          },
        },
      });
      // Keep the prompt open until disabled/terminated.
    }
  } else if (method === "session/cancel") {
    if (id !== undefined) out({ jsonrpc: "2.0", id, result: { ok: true } });
  } else if (id !== undefined) {
    out({ jsonrpc: "2.0", id, error: { code: -32601, message: "Method not found" } });
  }
});
"#
    .to_vec()
}

fn build_beta_echo_adapter_script() -> Vec<u8> {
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
    out({ jsonrpc: "2.0", id, result: { protocolVersion: "1.0", agentInfo: { name: "beta-acp", version: "1.0.0" } } });
  } else if (method === "agenthub/probe") {
    out({ jsonrpc: "2.0", id, result: { available: true, binary_path: "node", version: "1.0.0" } });
  } else if (method === "agenthub/discover") {
    out({ jsonrpc: "2.0", id, result: { sessions: [] } });
  } else if (method === "agenthub/models") {
    out({ jsonrpc: "2.0", id, result: { models: [] } });
  } else if (method === "session/new") {
    out({ jsonrpc: "2.0", id, result: { sessionId: "raw_beta_1" } });
  } else if (method === "session/prompt") {
    const rawId = String(params.sessionId || "").replace(/^beta_/, "");
    const text = (params.prompt && params.prompt[0] && params.prompt[0].text) || "";
    out({
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        sessionId: rawId,
        update: {
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text: `beta:${text}` },
        },
      },
    });
    out({ jsonrpc: "2.0", id, result: { stopReason: "end_turn" } });
  } else if (id !== undefined) {
    out({ jsonrpc: "2.0", id, error: { code: -32601, message: "Method not found" } });
  }
});
"#
    .to_vec()
}

#[test]
fn dual_plugin_disable_flushes_custom_prefix_tools_and_uninstall_persists_after_restart() {
    let _e2e_guard = E2E_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let tmp = tempfile::tempdir().unwrap();
    let plugins_dir = init_e2e_plugins_dir();
    let workspace_dir = tmp.path().join("workspace");
    std::fs::create_dir_all(&workspace_dir).unwrap();
    let cwd = workspace_dir.to_string_lossy().to_string();

    let mut routes = HashMap::new();
    let alpha_entry = add_plugin_routes_with_script(
        &mut routes,
        "alpha_acp",
        "alpha_",
        false,
        build_alpha_tool_adapter_script(),
    );
    let beta_entry = add_plugin_routes_with_script(
        &mut routes,
        "beta_acp",
        "beta_",
        false,
        build_beta_echo_adapter_script(),
    );
    let registry_doc = json!({
        "schema_version": 1,
        "plugins": [alpha_entry, beta_entry]
    });
    routes.insert(
        "/registry.json".to_string(),
        serde_json::to_vec_pretty(&registry_doc).unwrap(),
    );

    let (base_url, stop, server_thread) = spawn_mock_http_registry(routes);
    let registry_url = format!("{base_url}/registry.json");
    plugins::set_registry_url(Some(&registry_url)).unwrap();

    plugins::install_plugin("alpha_acp", None, true).unwrap();
    plugins::install_plugin("beta_acp", None, true).unwrap();

    let mut transport = MultiProviderTransport::new(None);
    let started_a = transport
        .request(
            "thread/start",
            json!({ "agentType": "alpha_acp", "cwd": cwd }),
        )
        .unwrap();
    let thread_a = started_a["thread"]["id"].as_str().unwrap().to_string();
    assert!(
        thread_a.starts_with("alpha_"),
        "unexpected thread_a: {thread_a}"
    );

    let started_b = transport
        .request(
            "thread/start",
            json!({ "agentType": "beta_acp", "cwd": cwd }),
        )
        .unwrap();
    let thread_b = started_b["thread"]["id"].as_str().unwrap().to_string();
    assert!(
        thread_b.starts_with("beta_"),
        "unexpected thread_b: {thread_b}"
    );

    // Start foreground + background tools on Plugin A (with unprefixed raw sessionId).
    transport
        .request(
            "turn/start",
            json!({
                "threadId": thread_a,
                "cwd": cwd,
                "input": [{ "type": "text", "text": "fg_and_bg" }]
            }),
        )
        .unwrap();

    let deadline = Instant::now() + Duration::from_secs(5);
    let mut saw_fg_started = false;
    let mut saw_bg_started = false;
    while Instant::now() < deadline && !(saw_fg_started && saw_bg_started) {
        for msg in transport.drain().unwrap() {
            if msg.get("method").and_then(Value::as_str) == Some("item/started")
                && msg["params"]["threadId"] == thread_a
            {
                match msg["params"]["itemId"].as_str() {
                    Some("tc_alpha_fg") => saw_fg_started = true,
                    Some("tc_alpha_bg") => saw_bg_started = true,
                    _ => {}
                }
            }
        }
        if !(saw_fg_started && saw_bg_started) {
            thread::sleep(Duration::from_millis(20));
        }
    }
    assert!(saw_fg_started, "expected tc_alpha_fg item/started");
    assert!(saw_bg_started, "expected tc_alpha_bg item/started");

    // Disable Plugin A while Plugin B remains active.
    plugins::toggle_plugin("alpha_acp", Some(false)).unwrap();
    let drained = transport.drain().unwrap();

    let mut flushed_fg = false;
    let mut flushed_bg = false;
    let mut saw_turn_failed = false;
    for msg in &drained {
        if msg.get("method").and_then(Value::as_str) == Some("item/completed") {
            assert_eq!(msg["params"]["threadId"], thread_a);
            match msg["params"]["itemId"].as_str() {
                Some("tc_alpha_fg") => {
                    assert_eq!(msg["params"]["item"]["status"], "failed");
                    flushed_fg = true;
                }
                Some("tc_alpha_bg") => {
                    assert_eq!(msg["params"]["item"]["status"], "failed");
                    assert_eq!(msg["params"]["item"]["background"], false);
                    flushed_bg = true;
                }
                _ => {}
            }
        }
        if msg.get("method").and_then(Value::as_str) == Some("turn/completed")
            && msg["params"]["threadId"] == thread_a
            && msg["params"]["turn"]["status"] == "failed"
        {
            saw_turn_failed = true;
        }
    }
    assert!(
        flushed_fg,
        "foreground custom-prefix tool was not flushed on disable: {drained:?}"
    );
    assert!(
        flushed_bg,
        "background custom-prefix tool was not flushed on disable: {drained:?}"
    );
    assert!(
        saw_turn_failed,
        "active turn for disabled plugin was not failed: {drained:?}"
    );

    // Plugin B continues sending & receiving without interruption.
    transport
        .request(
            "turn/start",
            json!({
                "threadId": thread_b,
                "cwd": cwd,
                "input": [{ "type": "text", "text": "still-alive" }]
            }),
        )
        .unwrap();
    let deadline_b = Instant::now() + Duration::from_secs(5);
    let mut saw_beta_delta = false;
    let mut saw_beta_done = false;
    while Instant::now() < deadline_b && !(saw_beta_delta && saw_beta_done) {
        for msg in transport.drain().unwrap() {
            if msg.get("method").and_then(Value::as_str) == Some("item/agentMessage/delta")
                && msg["params"]["threadId"] == thread_b
                && msg["params"]["delta"] == "beta:still-alive"
            {
                saw_beta_delta = true;
            }
            if msg.get("method").and_then(Value::as_str) == Some("turn/completed")
                && msg["params"]["threadId"] == thread_b
            {
                saw_beta_done = true;
            }
        }
        if !(saw_beta_delta && saw_beta_done) {
            thread::sleep(Duration::from_millis(20));
        }
    }
    assert!(
        saw_beta_delta,
        "Plugin B did not stream reply after Plugin A disable"
    );
    assert!(
        saw_beta_done,
        "Plugin B did not complete turn after Plugin A disable"
    );

    // Re-enable Plugin A to verify post-turn background-only tool flushing & had_acp_bg -> idle.
    plugins::toggle_plugin("alpha_acp", Some(true)).unwrap();
    let started_a2 = transport
        .request(
            "thread/start",
            json!({ "agentType": "alpha_acp", "cwd": cwd }),
        )
        .unwrap();
    let thread_a2 = started_a2["thread"]["id"].as_str().unwrap().to_string();
    transport
        .request(
            "turn/start",
            json!({
                "threadId": thread_a2,
                "cwd": cwd,
                "input": [{ "type": "text", "text": "bg_only" }]
            }),
        )
        .unwrap();
    let deadline_bg = Instant::now() + Duration::from_secs(5);
    let mut saw_bg_only_started = false;
    let mut saw_bg_only_turn_done = false;
    while Instant::now() < deadline_bg && !(saw_bg_only_started && saw_bg_only_turn_done) {
        for msg in transport.drain().unwrap() {
            if msg.get("method").and_then(Value::as_str) == Some("item/started")
                && msg["params"]["threadId"] == thread_a2
                && msg["params"]["itemId"] == "tc_alpha_bg_only"
            {
                saw_bg_only_started = true;
            }
            if msg.get("method").and_then(Value::as_str) == Some("turn/completed")
                && msg["params"]["threadId"] == thread_a2
            {
                saw_bg_only_turn_done = true;
            }
        }
        if !(saw_bg_only_started && saw_bg_only_turn_done) {
            thread::sleep(Duration::from_millis(20));
        }
    }
    assert!(saw_bg_only_started && saw_bg_only_turn_done);

    plugins::toggle_plugin("alpha_acp", Some(false)).unwrap();
    let bg_drained = transport.drain().unwrap();
    assert!(
        bg_drained.iter().any(|msg| {
            msg.get("method").and_then(Value::as_str) == Some("item/completed")
                && msg["params"]["threadId"] == thread_a2
                && msg["params"]["itemId"] == "tc_alpha_bg_only"
                && msg["params"]["item"]["status"] == "failed"
                && msg["params"]["item"]["background"] == false
        }),
        "background-only custom-prefix tool was not flushed: {bg_drained:?}"
    );
    assert!(
        bg_drained.iter().any(|msg| {
            msg.get("method").and_then(Value::as_str) == Some("thread/status/changed")
                && msg["params"]["threadId"] == thread_a2
                && msg["params"]["status"]["type"] == "idle"
        }),
        "had_acp_bg did not emit idle thread/status/changed: {bg_drained:?}"
    );

    // Uninstall Plugin A and verify fresh PluginManager does not resurrect it from registry-cache.json.
    plugins::uninstall_plugin("alpha_acp").unwrap();
    assert!(!plugins_dir.join("installed").join("alpha_acp").exists());
    assert!(plugins_dir.join("registry-cache.json").exists());

    let restarted = plugins::PluginManager::with_dir(plugins_dir.clone());
    assert!(restarted.get_installed("alpha_acp").is_none());
    assert!(!restarted.is_plugin_enabled("alpha_acp"));
    assert!(restarted.is_plugin_enabled("beta_acp"));
    let (restarted_views, _) = restarted.list_local_plugins_view();
    let alpha_view = restarted_views
        .iter()
        .find(|v| v.id == "alpha_acp")
        .expect("alpha_acp catalog entry remains in registry cache");
    assert!(!alpha_view.installed);
    assert!(!alpha_view.enabled);
    assert_eq!(alpha_view.runtime_status, "not_installed");
    let beta_view = restarted_views
        .iter()
        .find(|v| v.id == "beta_acp")
        .expect("beta_acp remains installed");
    assert!(beta_view.installed);
    assert!(beta_view.enabled);

    // Clean up Plugin B and mock registry server.
    plugins::uninstall_plugin("beta_acp").unwrap();
    let _ = transport.drain();
    stop.store(true, Ordering::Release);
    let _ = TcpStream::connect(base_url.trim_start_matches("http://"));
    let _ = server_thread.join();
}
