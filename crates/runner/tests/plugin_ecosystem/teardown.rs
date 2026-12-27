use super::*;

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
    let _e2e_guard = ECOSYSTEM_TEST_LOCK
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    let tmp = tempfile::tempdir().unwrap();
    let plugins_dir = ensure_global_plugins_env();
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
