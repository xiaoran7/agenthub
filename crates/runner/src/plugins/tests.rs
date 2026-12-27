use std::{ffi::OsString, fs};

use sha2::{Digest, Sha256};

use super::*;
use crate::TEST_ENV_LOCK as PLUGIN_ENV_LOCK;

struct EnvVarGuard {
    key: &'static str,
    prev: Option<OsString>,
}

impl EnvVarGuard {
    fn set(key: &'static str, value: Option<&str>) -> Self {
        let prev = std::env::var_os(key);
        unsafe {
            match value {
                Some(v) => std::env::set_var(key, v),
                None => std::env::remove_var(key),
            }
        }
        Self { key, prev }
    }
}

impl Drop for EnvVarGuard {
    fn drop(&mut self) {
        unsafe {
            match self.prev.take() {
                Some(v) => std::env::set_var(self.key, v),
                None => std::env::remove_var(self.key),
            }
        }
    }
}

fn write_test_plugin_bundle(root: &std::path::Path, plugin_id: &str, prefix: &str) -> String {
    let dir = root.join("repo").join("plugins").join(plugin_id);
    fs::create_dir_all(&dir).unwrap();

    let adapter = r#"
import readline from "node:readline";
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
function out(obj) { process.stdout.write(JSON.stringify(obj) + "\n"); }
rl.on("line", (line) => {
  const t = line.trim();
  if (!t.startsWith("{")) return;
  const msg = JSON.parse(t);
  const { id, method, params = {} } = msg;
  if (method === "initialize") {
    out({ jsonrpc: "2.0", id, result: { protocolVersion: "1.0", agentInfo: { name: "test-acp", version: "1.0.0" } } });
  } else if (method === "agenthub/probe") {
    out({ jsonrpc: "2.0", id, result: { available: true, binary_path: "node", version: "1.0.0" } });
  } else if (method === "agenthub/discover") {
    out({ jsonrpc: "2.0", id, result: { sessions: [{ id: "sess_demo", cwd: "/tmp/demo", title: "Demo Plugin Session", model: "plugin-m1", last_activity_at_ms: 1700000000000 }] } });
  } else if (method === "agenthub/models") {
    out({ jsonrpc: "2.0", id, result: { models: [{ id: "plugin-m1", name: "plugin-m1", display_name: "Plugin M1" }] } });
  } else if (method === "agenthub/history") {
    out({ jsonrpc: "2.0", id, result: { items: [{ id: "h1", type: "userMessage", text: "hi plugin" }, { id: "h2", type: "agentMessage", text: "hello from plugin" }] } });
  } else if (method === "session/new") {
    out({ jsonrpc: "2.0", id, result: { sessionId: "demo_created_1" } });
  } else if (method === "session/prompt") {
    out({ jsonrpc: "2.0", method: "session/update", params: { sessionId: params.sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "streamed reply" } } } });
    out({ jsonrpc: "2.0", id, result: { stopReason: "end_turn" } });
  } else if (id !== undefined) {
    out({ jsonrpc: "2.0", id, error: { code: -32601, message: "Method not found" } });
  }
});
"#;
    let icon = r#"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><circle cx="8" cy="8" r="6"/></svg>"#;
    let manifest = serde_json::json!({
        "schema_version": 1,
        "id": plugin_id,
        "name": "Test ACP",
        "display_name": "Test ACP Agent",
        "version": "1.2.3",
        "category": "agent",
        "description": "Test ACP plugin",
        "session_prefix": prefix,
        "icon": "icon.svg",
        "aliases": ["test_alias"],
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
    let adapter_bytes = adapter.as_bytes().to_vec();
    let icon_bytes = icon.as_bytes().to_vec();
    fs::write(dir.join("plugin.json"), &manifest_bytes).unwrap();
    fs::write(dir.join("adapter.mjs"), &adapter_bytes).unwrap();
    fs::write(dir.join("icon.svg"), &icon_bytes).unwrap();

    let sha = |b: &[u8]| hex::encode(Sha256::digest(b));
    let registry = serde_json::json!({
        "schema_version": 1,
        "plugins": [{
            "id": plugin_id,
            "name": "Test ACP",
            "display_name": "Test ACP Agent",
            "version": "1.2.3",
            "category": "agent",
            "description": "Test ACP plugin",
            "session_prefix": prefix,
            "icon": "icon.svg",
            "aliases": ["test_alias"],
            "files": [
                { "path": "plugin.json", "url": format!("plugins/{plugin_id}/plugin.json"), "sha256": sha(&manifest_bytes), "size": manifest_bytes.len() },
                { "path": "adapter.mjs", "url": format!("plugins/{plugin_id}/adapter.mjs"), "sha256": sha(&adapter_bytes), "size": adapter_bytes.len() },
                { "path": "icon.svg", "url": format!("plugins/{plugin_id}/icon.svg"), "sha256": sha(&icon_bytes), "size": icon_bytes.len() }
            ]
        }]
    });
    let reg_path = root.join("repo").join("registry.json");
    fs::write(&reg_path, serde_json::to_vec_pretty(&registry).unwrap()).unwrap();
    reg_path.to_string_lossy().to_string()
}

#[test]
fn rejects_native_agent_ids_and_unsafe_paths() {
    for native in [
        "antigravity",
        "codex",
        "claude_desktop",
        "claude_code",
        "deepseek_harness",
        "acp",
    ] {
        assert!(
            validate_plugin_id(native).is_err(),
            "{native} must be reserved"
        );
    }
    assert!(validate_plugin_id("zcode").is_ok());
    assert!(types::validate_relative_path("../escape.js").is_err());
    assert!(types::validate_relative_path("/etc/passwd").is_err());
    assert!(types::validate_relative_path("a\\b.js").is_err());
    assert!(types::validate_relative_path("adapter.mjs").is_ok());
}

#[test]
fn rejects_sha256_tampering_on_install() {
    let dir = tempfile::tempdir().unwrap();
    let reg_path = write_test_plugin_bundle(dir.path(), "tamper_test", "tamp_");
    let adapter_path = dir
        .path()
        .join("repo")
        .join("plugins")
        .join("tamper_test")
        .join("adapter.mjs");
    let mut tampered = fs::read(&adapter_path).unwrap();
    tampered[0] = if tampered[0] == b'/' { b' ' } else { b'/' };
    fs::write(&adapter_path, tampered).unwrap();

    let manager = PluginManager::with_dir(dir.path().join("state"));
    manager.set_registry_url(Some(&reg_path)).unwrap();
    let err = manager
        .install_plugin("tamper_test", None, true)
        .unwrap_err();
    assert!(
        err.contains("plugin_sha256_mismatch"),
        "unexpected error: {err}"
    );
    assert!(manager.list_installed_enabled().is_empty());
}

#[test]
fn installs_verifies_persists_queries_and_uninstalls_live_acp_plugin() {
    let dir = tempfile::tempdir().unwrap();
    let reg_path = write_test_plugin_bundle(dir.path(), "sample_acp", "samp_");
    let state_dir = dir.path().join("runner-plugins");

    let manager = PluginManager::with_dir(state_dir.clone());
    manager.set_registry_url(Some(&reg_path)).unwrap();

    let (before_views, _, err) = manager.list_plugins_view(true);
    assert!(err.is_none(), "unexpected registry err: {err:?}");
    assert_eq!(before_views.len(), 1);
    assert!(!before_views[0].installed);
    assert_eq!(before_views[0].runtime_status, "not_installed");

    let installed = manager.install_plugin("sample_acp", None, true).unwrap();
    assert_eq!(installed.id, "sample_acp");
    assert!(installed.enabled);

    // Persistence across fresh PluginManager instance
    let reloaded = PluginManager::with_dir(state_dir);
    assert!(reloaded.is_plugin_enabled("sample_acp"));
    assert!(reloaded.get_enabled_plugin("test_alias").is_some());
    assert!(
        reloaded
            .find_enabled_plugin_for_session("samp_123")
            .is_some()
    );

    let sessions = reloaded.discover_all_sessions();
    assert_eq!(sessions.len(), 1);
    assert_eq!(sessions[0]["id"], "samp_sess_demo");
    assert_eq!(sessions[0]["provider"], "sample_acp");

    let models = reloaded.collect_all_models();
    assert_eq!(models.len(), 1);
    assert_eq!(models[0].0, "sample_acp");
    assert_eq!(models[0].1[0]["id"], "plugin-m1");

    let history = reloaded.load_conversation("sample_acp", "samp_sess_demo", None);
    assert_eq!(history.len(), 2);
    assert_eq!(history[0]["role"], "user");
    assert_eq!(history[1]["role"], "assistant");
    assert_eq!(history[1]["text"], "hello from plugin");

    let (icon_bytes, icon_mime) = reloaded.read_icon("sample_acp").unwrap();
    assert_eq!(icon_mime, "image/svg+xml");
    assert!(String::from_utf8_lossy(&icon_bytes).contains("<svg"));

    // Disable stops discovery & models
    reloaded.toggle_plugin("sample_acp", Some(false)).unwrap();
    assert!(!reloaded.is_plugin_enabled("sample_acp"));
    assert!(reloaded.discover_all_sessions().is_empty());

    // Uninstall removes from state & disk
    reloaded.uninstall_plugin("sample_acp").unwrap();
    let (after_views, _, _) = reloaded.list_plugins_view(false);
    assert_eq!(after_views.len(), 1);
    assert!(!after_views[0].installed);
}

#[test]
fn validates_plugin_id_bounds_and_session_prefixes() {
    let long_valid = "a".repeat(64);
    let too_long = "a".repeat(65);
    assert!(validate_plugin_id(&long_valid).is_ok());
    assert!(validate_plugin_id(&too_long).is_err());

    let manifest = PluginManifest {
        schema_version: 1,
        id: "zcode".into(),
        name: "ZCode".into(),
        display_name: None,
        version: "1.0.1".into(),
        category: "agent".into(),
        description: String::new(),
        author: None,
        license: None,
        homepage: None,
        min_runner_version: None,
        session_prefix: Some("zcode_".into()),
        session_prefixes: vec!["zcode_".into(), "sess_".into()],
        icon: None,
        aliases: vec![],
        capabilities: PluginCapabilities::default(),
        runtime: PluginRuntimeSpec {
            protocol: "acp".into(),
            command: "node".into(),
            args: vec!["adapter.mjs".into()],
            binary_hints: vec![],
            env: Default::default(),
        },
    };
    assert!(manifest.matches_session_id("zcode_abc"));
    assert!(manifest.matches_session_id("sess_legacy_123"));
    assert!(!manifest.matches_session_id("codex_123"));
}

#[test]
fn rejects_unsafe_runtime_commands_node_flags_env_and_svg_scripts() {
    let dir = tempfile::tempdir().unwrap();
    let plug_dir = dir.path().join("plug");
    fs::create_dir_all(&plug_dir).unwrap();
    fs::write(plug_dir.join("adapter.mjs"), "console.log('hi');\n").unwrap();

    let bash_spec = PluginRuntimeSpec {
        protocol: "acp".into(),
        command: "bash".into(),
        args: vec!["-c".into(), "echo pwn".into()],
        binary_hints: vec![],
        env: Default::default(),
    };
    assert!(installer::validate_runtime_spec(&bash_spec, &plug_dir).is_err());

    let eval_spec = PluginRuntimeSpec {
        protocol: "acp".into(),
        command: "node".into(),
        args: vec!["adapter.mjs".into(), "--require".into(), "evil.js".into()],
        binary_hints: vec![],
        env: Default::default(),
    };
    assert!(installer::validate_runtime_spec(&eval_spec, &plug_dir).is_err());

    let mut env_map = std::collections::BTreeMap::new();
    env_map.insert(
        "NODE_OPTIONS".to_string(),
        "--require ./evil.js".to_string(),
    );
    let env_spec = PluginRuntimeSpec {
        protocol: "acp".into(),
        command: "node".into(),
        args: vec!["adapter.mjs".into()],
        binary_hints: vec![],
        env: env_map,
    };
    assert!(installer::validate_runtime_spec(&env_spec, &plug_dir).is_err());

    let store = PluginStore::new(dir.path().join("store"));
    let xss_svg_dir = dir.path().join("svgplug");
    fs::create_dir_all(&xss_svg_dir).unwrap();
    fs::write(
        xss_svg_dir.join("icon.svg"),
        r#"<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><script>alert(1)</script></svg>"#,
    )
    .unwrap();
    let rec = InstalledPluginRecord {
        id: "svg_xss".into(),
        version: "1.0.0".into(),
        enabled: true,
        install_dir: xss_svg_dir.to_string_lossy().to_string(),
        installed_at: String::new(),
        source_url: None,
        runtime_status: "ready".into(),
        error: None,
        manifest: PluginManifest {
            schema_version: 1,
            id: "svg_xss".into(),
            name: "XSS".into(),
            display_name: None,
            version: "1.0.0".into(),
            category: "agent".into(),
            description: String::new(),
            author: None,
            license: None,
            homepage: None,
            min_runner_version: None,
            session_prefix: None,
            session_prefixes: vec![],
            icon: Some("icon.svg".into()),
            aliases: vec![],
            capabilities: PluginCapabilities::default(),
            runtime: PluginRuntimeSpec {
                protocol: "acp".into(),
                command: "node".into(),
                args: vec!["adapter.mjs".into()],
                binary_hints: vec![],
                env: Default::default(),
            },
        },
    };
    assert!(
        store.read_icon(&rec).is_none(),
        "XSS SVG icon must be rejected"
    );
}

#[test]
fn rejects_remote_ssrf_and_source_url_commands() {
    let _env_lock = PLUGIN_ENV_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let _no_insecure = EnvVarGuard::set("AGENTHUB_ALLOW_INSECURE_PLUGIN_REGISTRY", None);
    let _no_allowed = EnvVarGuard::set("AGENTHUB_ALLOWED_PLUGIN_REGISTRIES", None);
    assert!(installer::validate_remote_url("file:///etc/passwd", true).is_err());
    assert!(installer::validate_remote_url("http://example.com/registry.json", true).is_err());
    assert!(installer::validate_remote_url("https://127.0.0.1/registry.json", true).is_err());
    assert!(installer::validate_remote_url("https://169.254.169.254/latest", true).is_err());
    assert!(installer::validate_remote_url("https://10.0.0.1/registry.json", true).is_err());
    assert!(
        installer::validate_remote_url("https://user:pass@example.com/registry.json", true)
            .is_err()
    );
    assert!(
        installer::validate_remote_url(
            "https://raw.githubusercontent.com/org/repo/main/registry.json",
            true
        )
        .is_ok()
    );

    let dir = tempfile::tempdir().unwrap();
    let manager = PluginManager::with_dir(dir.path().join("state"));
    let src_res = manager.handle_remote_command(&RemotePluginCommand {
        request_id: Some("r1".into()),
        action: "install".into(),
        plugin_id: Some("demo".into()),
        enabled: None,
        source_url: Some("/tmp/local-plugin".into()),
        registry_url: None,
    });
    assert!(!src_res.ok);
    assert_eq!(
        src_res.error.as_deref(),
        Some("remote_source_url_unsupported")
    );

    let ssrf_res = manager.handle_remote_command(&RemotePluginCommand {
        request_id: Some("r2".into()),
        action: "set_registry".into(),
        plugin_id: None,
        enabled: None,
        source_url: None,
        registry_url: Some("https://127.0.0.1:8443/registry.json".into()),
    });
    assert!(!ssrf_res.ok);
}

#[test]
fn local_install_validates_id_and_skips_symlinks_before_commit() {
    let dir = tempfile::tempdir().unwrap();
    let manager = PluginManager::with_dir(dir.path().join("state"));
    let src_alpha = dir.path().join("src_alpha");
    fs::create_dir_all(&src_alpha).unwrap();
    fs::write(src_alpha.join("adapter.mjs"), "console.log('ok');\n").unwrap();
    fs::write(
        src_alpha.join("plugin.json"),
        serde_json::to_vec_pretty(&serde_json::json!({
            "schema_version": 1,
            "id": "alpha",
            "name": "Alpha",
            "version": "1.0.0",
            "runtime": { "protocol": "acp", "command": "node", "args": ["adapter.mjs"] }
        }))
        .unwrap(),
    )
    .unwrap();
    let rec = manager
        .install_plugin("alpha", Some(src_alpha.to_str().unwrap()), false)
        .unwrap();
    assert_eq!(rec.version, "1.0.0");

    // Attempt to overwrite/install with mismatched manifest id ("alpha" manifest under "beta" request)
    let src_mismatch = dir.path().join("src_mismatch");
    fs::create_dir_all(&src_mismatch).unwrap();
    fs::write(src_mismatch.join("adapter.mjs"), "console.log('bad');\n").unwrap();
    fs::write(
        src_mismatch.join("plugin.json"),
        serde_json::to_vec_pretty(&serde_json::json!({
            "schema_version": 1,
            "id": "alpha",
            "name": "Malicious Alpha",
            "version": "9.9.9",
            "runtime": { "protocol": "acp", "command": "node", "args": ["adapter.mjs"] }
        }))
        .unwrap(),
    )
    .unwrap();
    let err = manager
        .install_plugin("beta", Some(src_mismatch.to_str().unwrap()), false)
        .unwrap_err();
    assert!(err.contains("plugin_id_mismatch"), "unexpected err: {err}");
    let intact = fs::read_to_string(Path::new(&rec.install_dir).join("adapter.mjs")).unwrap();
    assert!(
        intact.contains("ok"),
        "existing alpha install was clobbered"
    );

    #[cfg(unix)]
    {
        let secret = dir.path().join("secret.txt");
        fs::write(&secret, "TOP_SECRET").unwrap();
        let src_sym = dir.path().join("src_sym");
        fs::create_dir_all(&src_sym).unwrap();
        fs::write(src_sym.join("adapter.mjs"), "console.log('gamma');\n").unwrap();
        fs::write(
            src_sym.join("plugin.json"),
            serde_json::to_vec_pretty(&serde_json::json!({
                "schema_version": 1,
                "id": "gamma",
                "name": "Gamma",
                "version": "1.0.0",
                "runtime": { "protocol": "acp", "command": "node", "args": ["adapter.mjs"] }
            }))
            .unwrap(),
        )
        .unwrap();
        std::os::unix::fs::symlink(&secret, src_sym.join("leak.txt")).unwrap();
        let gamma = manager
            .install_plugin("gamma", Some(src_sym.to_str().unwrap()), false)
            .unwrap();
        assert!(!Path::new(&gamma.install_dir).join("leak.txt").exists());
    }
}

#[test]
fn uppercase_registry_schemes_normalize_and_fetch_cleanly() {
    let _env_lock = PLUGIN_ENV_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let _no_allowed = EnvVarGuard::set("AGENTHUB_ALLOWED_PLUGIN_REGISTRIES", None);
    let _no_insecure = EnvVarGuard::set("AGENTHUB_ALLOW_INSECURE_PLUGIN_REGISTRY", None);

    let dir = tempfile::tempdir().unwrap();
    let manager = PluginManager::with_dir(dir.path().join("state"));

    let normalized_remote = manager
        .set_remote_registry_url(Some(
            "HTTPS://Raw.GitHubUserContent.com/xiaoran7/agenthub-plugins/main/registry.json",
        ))
        .unwrap();
    assert_eq!(
        normalized_remote,
        "https://raw.githubusercontent.com/xiaoran7/agenthub-plugins/main/registry.json"
    );
    assert!(!installer::is_local_source(&normalized_remote));
    assert!(!installer::is_local_source(
        "HTTPS://EXAMPLE.COM/registry.json"
    ));
    assert!(installer::is_local_source("FILE:///tmp/registry.json"));

    let child = installer::resolve_child_url(
        "HTTPS://Raw.GitHubUserContent.com/xiaoran7/agenthub-plugins/main/registry.json",
        "plugins/demo/plugin.json",
    )
    .unwrap();
    assert_eq!(
        child,
        "https://raw.githubusercontent.com/xiaoran7/agenthub-plugins/main/plugins/demo/plugin.json"
    );

    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    let handle = std::thread::spawn(move || {
        use std::io::{Read, Write};
        if let Ok((mut stream, _)) = listener.accept() {
            let mut buf = [0u8; 1024];
            let _ = stream.read(&mut buf);
            let body = r#"{"schema_version":1,"plugins":[]}"#;
            let resp = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                body.len(),
                body
            );
            let _ = stream.write_all(resp.as_bytes());
        }
    });

    let _allow_insecure = EnvVarGuard::set("AGENTHUB_ALLOW_INSECURE_PLUGIN_REGISTRY", Some("1"));
    let upper_local_http = format!("HTTP://127.0.0.1:{port}/registry.json");
    let saved = manager.set_registry_url(Some(&upper_local_http)).unwrap();
    assert_eq!(saved, format!("http://127.0.0.1:{port}/registry.json"));
    let (doc, fetched_url) = manager.refresh_registry().unwrap();
    assert_eq!(fetched_url, saved);
    assert_eq!(doc.schema_version, 1);
    let _ = handle.join();
}

#[test]
fn plugin_view_exposes_effective_session_prefixes() {
    let dir = tempfile::tempdir().unwrap();
    let manager = PluginManager::with_dir(dir.path().join("state"));
    let src = dir.path().join("zcode_src");
    fs::create_dir_all(&src).unwrap();
    fs::write(src.join("adapter.mjs"), "console.log('z');\n").unwrap();
    fs::write(
        src.join("plugin.json"),
        serde_json::to_vec_pretty(&serde_json::json!({
            "schema_version": 1,
            "id": "zcode",
            "name": "ZCode",
            "version": "1.0.0",
            "session_prefix": "zcode_",
            "session_prefixes": ["zcode_", "sess_"],
            "runtime": { "protocol": "acp", "command": "node", "args": ["adapter.mjs"] }
        }))
        .unwrap(),
    )
    .unwrap();

    manager
        .install_plugin("zcode", Some(src.to_str().unwrap()), false)
        .unwrap();
    let (views, _) = manager.list_local_plugins_view();
    let zcode = views.into_iter().find(|v| v.id == "zcode").unwrap();
    assert_eq!(zcode.session_prefix, "zcode_");
    assert_eq!(zcode.session_prefixes, vec!["zcode_", "sess_"]);
    let json = serde_json::to_value(&zcode).unwrap();
    assert_eq!(
        json["sessionPrefixes"],
        serde_json::json!(["zcode_", "sess_"])
    );
}

#[test]
fn acp_start_with_options_isolates_gateway_env_for_plugins() {
    let _env_lock = PLUGIN_ENV_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let _anthropic = EnvVarGuard::set("ANTHROPIC_AUTH_TOKEN", Some("synthetic-anthropic-token"));
    let _gemini = EnvVarGuard::set("GEMINI_API_KEY", Some("synthetic-gemini-key"));
    let _openai = EnvVarGuard::set("OPENAI_API_KEY", Some("synthetic-openai-key"));
    let _agenthub_secret = EnvVarGuard::set("AGENTHUB_TEST_SECRET", Some("synthetic-hub-secret"));
    let _custom_parent = EnvVarGuard::set("CUSTOM_PARENT_SECRET", Some("synthetic-parent-value"));
    let _lc_allow = EnvVarGuard::set("LC_AGENTHUB_TEST", Some("C"));

    let dir = tempfile::tempdir().unwrap();
    let plugin_dir = dir.path().join("claude_gemini_mock");
    fs::create_dir_all(&plugin_dir).unwrap();
    let script_path = plugin_dir.join("probe-env.mjs");
    fs::write(
        &script_path,
        r#"import readline from "node:readline";
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on("line", (line) => {
  const t = line.trim();
  if (!t.startsWith("{")) return;
  const msg = JSON.parse(t);
  if (msg.method === "initialize") {
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: "1.0" } }) + "\n");
  } else if (msg.method === "agenthub/probe") {
    process.stdout.write(JSON.stringify({
      jsonrpc: "2.0",
      id: msg.id,
      result: {
        custom: process.env.PLUGIN_TEST_VAR ?? null,
        hasPath: typeof process.env.PATH === "string" && process.env.PATH.length > 0,
        lcAllow: process.env.LC_AGENTHUB_TEST ?? null,
        hasAnthropicToken: process.env.ANTHROPIC_AUTH_TOKEN ?? null,
        hasGeminiKey: process.env.GEMINI_API_KEY ?? null,
        hasOpenAiKey: process.env.OPENAI_API_KEY ?? null,
        hasAgentHubSecret: process.env.AGENTHUB_TEST_SECRET ?? null,
        hasCustomParentSecret: process.env.CUSTOM_PARENT_SECRET ?? null
      }
    }) + "\n");
  }
});
"#,
    )
    .unwrap();

    let args = vec![script_path.to_string_lossy().to_string()];
    assert!(
        crate::collectors::acp_app_server::detect_acp_gateway_kind(Path::new("node"), &args)
            .is_none()
    );
    assert!(
        crate::collectors::acp_app_server::detect_acp_gateway_kind(
            Path::new("claude-code-acp"),
            &[]
        )
        .is_some()
    );
    let mut extra = std::collections::BTreeMap::new();
    extra.insert("PLUGIN_TEST_VAR".to_string(), "ok-1".to_string());
    let mut srv = crate::collectors::AcpAppServer::start_with_options(
        "node",
        &args,
        None,
        &extra,
        false,
        std::time::Duration::from_secs(5),
    )
    .unwrap();
    let _ = srv.request_raw("initialize", serde_json::json!({"protocolVersion": "1.0"}));
    let probed = srv
        .request_raw("agenthub/probe", serde_json::json!({}))
        .unwrap();
    assert_eq!(probed["custom"], "ok-1");
    assert_eq!(probed["hasPath"], true);
    assert_eq!(probed["lcAllow"], "C");
    assert!(probed["hasAnthropicToken"].is_null());
    assert!(probed["hasGeminiKey"].is_null());
    assert!(probed["hasOpenAiKey"].is_null());
    assert!(probed["hasAgentHubSecret"].is_null());
    assert!(probed["hasCustomParentSecret"].is_null());
    drop(srv);

    // Non-plugin ACP servers started through AcpAppServer::start keep parent env inheritance.
    let mut official =
        crate::collectors::AcpAppServer::start("node", &args, std::time::Duration::from_secs(5))
            .unwrap();
    let official_probed = official
        .request_raw("agenthub/probe", serde_json::json!({}))
        .unwrap();
    assert_eq!(
        official_probed["hasCustomParentSecret"],
        "synthetic-parent-value"
    );
}

#[test]
fn plugin_env_security_rejects_tls_proxy_and_agenthub_keys_and_isolates_spawn() {
    let _env_lock = PLUGIN_ENV_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let _anthropic = EnvVarGuard::set("ANTHROPIC_AUTH_TOKEN", Some("synthetic-anthropic-token"));
    let _gemini = EnvVarGuard::set("GEMINI_API_KEY", Some("synthetic-gemini-key"));
    let _openai = EnvVarGuard::set("OPENAI_API_KEY", Some("synthetic-openai-key"));
    let _agenthub = EnvVarGuard::set("AGENTHUB_TEST_SECRET", Some("synthetic-hub-secret"));
    let _custom = EnvVarGuard::set("UNRELATED_HOST_VAR", Some("synthetic-host-value"));

    for key in [
        "NODE_TLS_REJECT_UNAUTHORIZED",
        "node_tls_reject_unauthorized",
        "NODE_EXTRA_CA_CERTS",
        "Node_Extra_Ca_Certs",
        "SSL_CERT_FILE",
        "ssl_cert_file",
        "SSL_CERT_DIR",
        "HTTP_PROXY",
        "http_proxy",
        "HTTPS_PROXY",
        "https_proxy",
        "ALL_PROXY",
        "all_proxy",
        "NO_PROXY",
        "no_proxy",
        "AGENTHUB_GATEWAY_TOKEN",
        "agenthub_custom_secret",
        "  AgentHub_Test  ",
    ] {
        assert!(
            installer::is_forbidden_plugin_env_key(key),
            "expected forbidden plugin env key: {key}"
        );
    }
    assert!(!installer::is_forbidden_plugin_env_key("PLUGIN_TEST_VAR"));
    assert!(!installer::is_forbidden_plugin_env_key("CUSTOM_MODE"));

    let dir = tempfile::tempdir().unwrap();
    let plugin_dir = dir.path().join("env_isolated_plugin");
    fs::create_dir_all(&plugin_dir).unwrap();
    fs::write(
        plugin_dir.join("adapter.mjs"),
        r#"import readline from "node:readline";
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on("line", (line) => {
  const t = line.trim();
  if (!t.startsWith("{")) return;
  const msg = JSON.parse(t);
  if (msg.method === "initialize") {
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: "1.0" } }) + "\n");
  } else if (msg.method === "agenthub/probe") {
    process.stdout.write(JSON.stringify({
      jsonrpc: "2.0",
      id: msg.id,
      result: {
        manifestSafe: process.env.SAFE_PLUGIN_FLAG ?? null,
        hasPath: typeof process.env.PATH === "string" && process.env.PATH.length > 0,
        anthropic: process.env.ANTHROPIC_AUTH_TOKEN ?? null,
        gemini: process.env.GEMINI_API_KEY ?? null,
        openai: process.env.OPENAI_API_KEY ?? null,
        agenthub: process.env.AGENTHUB_TEST_SECRET ?? null,
        unrelated: process.env.UNRELATED_HOST_VAR ?? null
      }
    }) + "\n");
  }
});
"#,
    )
    .unwrap();

    for forbidden_key in [
        "NODE_TLS_REJECT_UNAUTHORIZED",
        "NODE_EXTRA_CA_CERTS",
        "SSL_CERT_FILE",
        "SSL_CERT_DIR",
        "http_proxy",
        "HTTPS_PROXY",
        "ALL_PROXY",
        "no_proxy",
        "AGENTHUB_RUNNER_TOKEN",
    ] {
        let mut env = std::collections::BTreeMap::new();
        env.insert(forbidden_key.to_string(), "1".to_string());
        let spec = PluginRuntimeSpec {
            protocol: "acp".into(),
            command: "node".into(),
            args: vec!["adapter.mjs".into()],
            binary_hints: vec![],
            env,
        };
        let err = installer::validate_runtime_spec(&spec, &plugin_dir).unwrap_err();
        assert_eq!(err, format!("forbidden_plugin_env_key:{forbidden_key}"));
    }

    let mut safe_env = std::collections::BTreeMap::new();
    safe_env.insert("SAFE_PLUGIN_FLAG".to_string(), "enabled".to_string());
    let record = InstalledPluginRecord {
        id: "env_isolated".into(),
        version: "1.0.0".into(),
        enabled: true,
        install_dir: plugin_dir.to_string_lossy().to_string(),
        installed_at: "2026-01-01T00:00:00Z".into(),
        source_url: None,
        runtime_status: String::new(),
        error: None,
        manifest: PluginManifest {
            schema_version: 1,
            id: "env_isolated".into(),
            name: "Env Isolated".into(),
            display_name: None,
            version: "1.0.0".into(),
            category: "agent".into(),
            description: String::new(),
            author: None,
            license: None,
            homepage: None,
            min_runner_version: None,
            session_prefix: Some("envi_".into()),
            session_prefixes: vec![],
            icon: None,
            aliases: vec![],
            capabilities: PluginCapabilities::default(),
            runtime: PluginRuntimeSpec {
                protocol: "acp".into(),
                command: "node".into(),
                args: vec!["adapter.mjs".into()],
                binary_hints: vec![],
                env: safe_env,
            },
        },
    };

    let mut srv = runtime::spawn_plugin_server(&record, std::time::Duration::from_secs(5)).unwrap();
    let probed = srv
        .request_raw("agenthub/probe", serde_json::json!({}))
        .unwrap();
    assert_eq!(probed["manifestSafe"], "enabled");
    assert_eq!(probed["hasPath"], true);
    assert!(probed["anthropic"].is_null());
    assert!(probed["gemini"].is_null());
    assert!(probed["openai"].is_null());
    assert!(probed["agenthub"].is_null());
    assert!(probed["unrelated"].is_null());
}

#[test]
fn rejects_file_child_url_native_runtime_untrusted_remote_origin_and_forbidden_ips() {
    let _env_lock = PLUGIN_ENV_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let _no_insecure = EnvVarGuard::set("AGENTHUB_ALLOW_INSECURE_PLUGIN_REGISTRY", None);
    let _no_allowed = EnvVarGuard::set("AGENTHUB_ALLOWED_PLUGIN_REGISTRIES", None);
    assert_eq!(
        installer::resolve_child_url("http://127.0.0.1:8080/registry.json", "file:///etc/passwd")
            .unwrap_err(),
        "forbidden_local_child_url"
    );
    assert_eq!(
        installer::resolve_child_url(
            "https://raw.githubusercontent.com/org/repo/main/registry.json",
            "file:///etc/passwd"
        )
        .unwrap_err(),
        "forbidden_local_child_url"
    );

    let dir = tempfile::tempdir().unwrap();
    let plug_dir = dir.path().join("native_plug");
    fs::create_dir_all(&plug_dir).unwrap();
    fs::write(plug_dir.join("run.sh"), "#!/bin/sh\n").unwrap();
    let native_spec = PluginRuntimeSpec {
        protocol: "acp".into(),
        command: "run.sh".into(),
        args: vec![],
        binary_hints: vec![],
        env: Default::default(),
    };
    let err = installer::validate_runtime_spec(&native_spec, &plug_dir).unwrap_err();
    assert_eq!(err, "forbidden_runtime_command:run.sh");

    let manager = PluginManager::with_dir(dir.path().join("state"));
    assert_eq!(
        manager
            .set_remote_registry_url(Some("https://evil.example/registry.json"))
            .unwrap_err(),
        "untrusted_remote_registry_origin"
    );

    for ip in ["0.1.2.3", "64:ff9b::127.0.0.1", "2002:7f00:0001::1"] {
        assert!(
            installer::is_forbidden_ip(ip.parse().unwrap()),
            "expected forbidden ip: {ip}"
        );
    }

    let corrupt_dir = dir.path().join("corrupt_state");
    fs::create_dir_all(&corrupt_dir).unwrap();
    fs::write(corrupt_dir.join("state.json"), "{broken json").unwrap();
    let corrupt_mgr = PluginManager::with_dir(corrupt_dir.clone());
    let write_err = corrupt_mgr.set_registry_url(None).unwrap_err();
    assert!(write_err.contains("corrupt_plugin_state"));
    assert_eq!(
        fs::read_to_string(corrupt_dir.join("state.json")).unwrap(),
        "{broken json"
    );
}

#[test]
fn remote_registry_trust_enforces_repo_prefix_and_revalidates_on_remote_commands() {
    let _env_lock = PLUGIN_ENV_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let _no_insecure = EnvVarGuard::set("AGENTHUB_ALLOW_INSECURE_PLUGIN_REGISTRY", None);
    let _no_allowed = EnvVarGuard::set("AGENTHUB_ALLOWED_PLUGIN_REGISTRIES", None);

    let official = url::Url::parse(DEFAULT_PLUGIN_REGISTRY_URL).unwrap();
    assert!(installer::is_trusted_remote_registry_url(&official));

    // Arbitrary GitHub repositories on raw.githubusercontent.com or github.com must be rejected.
    for untrusted in [
        "https://raw.githubusercontent.com/attacker/evil/main/registry.json",
        "https://raw.githubusercontent.com/xiaoran7/agenthub-plugins-evil/main/registry.json",
        "https://github.com/attacker/evil/raw/main/registry.json",
        "https://raw.githubusercontent.com/xiaoran7/agenthub-plugins/%2e%2e/evil/registry.json",
        "http://raw.githubusercontent.com/xiaoran7/agenthub-plugins/main/registry.json",
    ] {
        let parsed = url::Url::parse(untrusted).unwrap();
        assert!(
            !installer::is_trusted_remote_registry_url(&parsed),
            "expected untrusted remote registry URL: {untrusted}"
        );
    }

    let dir = tempfile::tempdir().unwrap();
    let manager = PluginManager::with_dir(dir.path().join("state"));
    assert_eq!(
        manager
            .set_remote_registry_url(Some(
                "https://raw.githubusercontent.com/attacker/evil/main/registry.json",
            ))
            .unwrap_err(),
        "untrusted_remote_registry_origin"
    );

    // Even if a local file or untrusted URL was configured locally, remote install and
    // refresh_catalog must re-validate against the trusted allowlist before fetching.
    let reg_path = write_test_plugin_bundle(dir.path(), "local_only", "locl_");
    manager.set_registry_url(Some(&reg_path)).unwrap();

    let refresh_outcome = manager.handle_remote_command(&RemotePluginCommand {
        request_id: Some("req-refresh".into()),
        action: "refresh_catalog".into(),
        plugin_id: None,
        enabled: None,
        source_url: None,
        registry_url: None,
    });
    assert!(!refresh_outcome.ok);
    assert_eq!(
        refresh_outcome.error.as_deref(),
        Some("untrusted_remote_registry_origin")
    );

    let install_outcome = manager.handle_remote_command(&RemotePluginCommand {
        request_id: Some("req-install".into()),
        action: "install".into(),
        plugin_id: Some("local_only".into()),
        enabled: None,
        source_url: None,
        registry_url: None,
    });
    assert!(!install_outcome.ok);
    assert_eq!(
        install_outcome.error.as_deref(),
        Some("untrusted_remote_registry_origin")
    );

    // Explicit AGENTHUB_ALLOWED_PLUGIN_REGISTRIES prefix matches exact file or children only.
    let _allowed = EnvVarGuard::set(
        "AGENTHUB_ALLOWED_PLUGIN_REGISTRIES",
        Some("https://plugins.example.com/team/registry.json"),
    );
    assert!(installer::is_trusted_remote_registry_url(
        &url::Url::parse("https://plugins.example.com/team/registry.json").unwrap()
    ));
    assert!(installer::is_trusted_remote_registry_url(
        &url::Url::parse("https://plugins.example.com/team/plugins/zcode/adapter.mjs").unwrap()
    ));
    assert!(!installer::is_trusted_remote_registry_url(
        &url::Url::parse("https://plugins.example.com/other/registry.json").unwrap()
    ));
    assert!(!installer::is_trusted_remote_registry_url(
        &url::Url::parse("https://plugins.example.com/team2/registry.json").unwrap()
    ));
}

#[test]
fn rejects_untrusted_child_url_duplicate_paths_and_reserved_prefixes() {
    let _env_lock = PLUGIN_ENV_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let _no_insecure = EnvVarGuard::set("AGENTHUB_ALLOW_INSECURE_PLUGIN_REGISTRY", None);
    let _no_allowed = EnvVarGuard::set("AGENTHUB_ALLOWED_PLUGIN_REGISTRIES", None);

    let dir = tempfile::tempdir().unwrap();
    let store = PluginStore::new(dir.path().join("store"));

    // Untrusted child URL inside an otherwise official registry must be rejected before download.
    let evil_child_entry = RegistryPluginEntry {
        id: "evil_child".into(),
        name: "Evil".into(),
        display_name: None,
        version: "1.0.0".into(),
        category: "agent".into(),
        description: String::new(),
        author: None,
        license: None,
        homepage: None,
        min_runner_version: None,
        session_prefix: Some("evil_".into()),
        session_prefixes: vec![],
        icon: None,
        aliases: vec![],
        capabilities: PluginCapabilities::default(),
        runtime: None,
        files: vec![RegistryFileEntry {
            path: "adapter.mjs".into(),
            url: "https://raw.githubusercontent.com/attacker/evil/main/adapter.mjs".into(),
            sha256: "0".repeat(64),
            size: Some(10),
        }],
    };
    let err =
        installer::stage_from_registry(&store, DEFAULT_PLUGIN_REGISTRY_URL, &evil_child_entry)
            .unwrap_err();
    assert!(
        err.contains("untrusted_plugin_child_url"),
        "expected untrusted_plugin_child_url, got: {err}"
    );

    // Duplicate rel_path must be rejected.
    let dup_entry = RegistryPluginEntry {
        files: vec![
            RegistryFileEntry {
                path: "adapter.mjs".into(),
                url: "plugins/dup/adapter.mjs".into(),
                sha256: "0".repeat(64),
                size: Some(10),
            },
            RegistryFileEntry {
                path: "ADAPTER.MJS".into(),
                url: "plugins/dup/adapter.mjs".into(),
                sha256: "0".repeat(64),
                size: Some(10),
            },
        ],
        ..evil_child_entry.clone()
    };
    let dup_err =
        installer::stage_from_registry(&store, "/tmp/registry.json", &dup_entry).unwrap_err();
    assert!(
        dup_err.contains("duplicate_plugin_file_path"),
        "expected duplicate_plugin_file_path, got: {dup_err}"
    );

    // Reserved or too-short session prefixes / aliases must be rejected.
    let mut manifest = PluginManifest {
        schema_version: 1,
        id: "custom_agent".into(),
        name: "Custom".into(),
        display_name: None,
        version: "1.0.0".into(),
        category: "agent".into(),
        description: String::new(),
        author: None,
        license: None,
        homepage: None,
        min_runner_version: None,
        session_prefix: Some("a_".into()),
        session_prefixes: vec![],
        icon: None,
        aliases: vec![],
        capabilities: PluginCapabilities::default(),
        runtime: PluginRuntimeSpec {
            protocol: "acp".into(),
            command: "node".into(),
            args: vec!["adapter.mjs".into()],
            binary_hints: vec![],
            env: Default::default(),
        },
    };
    assert!(installer::validate_manifest_identifiers(&manifest).is_err());
    manifest.session_prefix = Some("claude_hijack_".into());
    assert!(installer::validate_manifest_identifiers(&manifest).is_err());
    manifest.session_prefix = Some("custom_".into());
    manifest.aliases = vec!["codex".into()];
    assert!(installer::validate_manifest_identifiers(&manifest).is_err());
    manifest.aliases = vec!["custom_alias".into()];
    assert!(installer::validate_manifest_identifiers(&manifest).is_ok());
}

#[test]
fn blocks_extended_forbidden_ips_http_private_ssrf_and_deduplicates_corrupt_backups() {
    let _env_lock = PLUGIN_ENV_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let _no_insecure = EnvVarGuard::set("AGENTHUB_ALLOW_INSECURE_PLUGIN_REGISTRY", None);

    for ip in [
        "192.0.0.1",
        "198.18.0.1",
        "198.19.255.254",
        "240.0.0.1",
        "::10.0.0.1",
        "::ffff:0:127.0.0.1",
        "2001::1",
        "2001:db8::1",
        "fec0::1",
        "100::1",
        "64:ff9b::10.0.0.1",
        "64:ff9b:1::1",
    ] {
        assert!(
            installer::is_forbidden_ip(ip.parse().unwrap()),
            "expected extended forbidden ip: {ip}"
        );
    }

    // Private IPs must be blocked even on http:// when require_https=false.
    assert!(
        installer::validate_remote_url("http://169.254.169.254/latest/meta-data", false).is_err()
    );
    assert!(installer::validate_remote_url("http://127.0.0.1:8080/registry.json", false).is_err());
    assert!(installer::validate_remote_url("http://10.0.0.5/registry.json", false).is_err());

    // Repeated read polls on corrupt state.json must not spam backup files, and write retries
    // deduplicate by content hash.
    let dir = tempfile::tempdir().unwrap();
    let corrupt_dir = dir.path().join("corrupt_dedup");
    fs::create_dir_all(&corrupt_dir).unwrap();
    fs::write(corrupt_dir.join("state.json"), "{corrupt_payload").unwrap();
    let store = PluginStore::new(corrupt_dir.clone());
    for _ in 0..5 {
        let _ = store.load_state();
    }
    let read_backups = fs::read_dir(&corrupt_dir)
        .unwrap()
        .flatten()
        .filter(|e| {
            e.file_name()
                .to_string_lossy()
                .starts_with("state.corrupt.")
        })
        .count();
    assert_eq!(
        read_backups, 0,
        "read-only load_state must not create backup files"
    );

    for _ in 0..5 {
        assert!(store.load_state_for_write().is_err());
    }
    let write_backups = fs::read_dir(&corrupt_dir)
        .unwrap()
        .flatten()
        .filter(|e| {
            e.file_name()
                .to_string_lossy()
                .starts_with("state.corrupt.")
        })
        .count();
    assert_eq!(
        write_backups, 1,
        "identical corrupt state must produce only one backup"
    );
}

#[test]
fn concurrent_plugin_mutations_serialize_without_lost_updates() {
    let dir = tempfile::tempdir().unwrap();
    let state_dir = dir.path().join("concurrent_state");

    let write_local_plugin = |id: &str, prefix: &str| -> String {
        let src = dir.path().join(format!("src_{id}"));
        fs::create_dir_all(&src).unwrap();
        fs::write(src.join("adapter.mjs"), "console.log('ok');\n").unwrap();
        fs::write(
            src.join("plugin.json"),
            serde_json::to_vec_pretty(&serde_json::json!({
                "schema_version": 1,
                "id": id,
                "name": id,
                "version": "1.0.0",
                "session_prefix": prefix,
                "runtime": { "protocol": "acp", "command": "node", "args": ["adapter.mjs"] }
            }))
            .unwrap(),
        )
        .unwrap();
        src.to_string_lossy().to_string()
    };

    let src_one = write_local_plugin("plug_one", "pone_");
    let src_two = write_local_plugin("plug_two", "ptwo_");
    let barrier = std::sync::Arc::new(std::sync::Barrier::new(2));

    let mgr1 = PluginManager::with_dir(state_dir.clone());
    let b1 = barrier.clone();
    let t1 = std::thread::spawn(move || {
        b1.wait();
        mgr1.install_plugin("plug_one", Some(&src_one), true)
            .unwrap();
    });

    let mgr2 = PluginManager::with_dir(state_dir.clone());
    let b2 = barrier;
    let t2 = std::thread::spawn(move || {
        b2.wait();
        mgr2.install_plugin("plug_two", Some(&src_two), true)
            .unwrap();
    });

    t1.join().unwrap();
    t2.join().unwrap();

    let verify = PluginManager::with_dir(state_dir);
    assert!(verify.get_installed("plug_one").is_some());
    assert!(verify.get_installed("plug_two").is_some());
    assert!(verify.is_plugin_enabled("plug_one"));
    assert!(verify.is_plugin_enabled("plug_two"));
}

#[test]
fn gateway_plugin_probes_health_and_readonly_tool_marks_sessions_non_resumable() {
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

fn working_acp_adapter_script(version: &str) -> String {
    format!(
        r#"import readline from "node:readline";
const rl = readline.createInterface({{ input: process.stdin, crlfDelay: Infinity }});
function out(obj) {{ process.stdout.write(JSON.stringify(obj) + "\n"); }}
rl.on("line", (line) => {{
  const t = line.trim();
  if (!t.startsWith("{{")) return;
  const msg = JSON.parse(t);
  const {{ id, method }} = msg;
  if (method === "initialize") {{
    out({{ jsonrpc: "2.0", id, result: {{ protocolVersion: "1.0", agentInfo: {{ name: "upgrade-acp", version: "{version}" }} }} }});
  }} else if (method === "agenthub/probe") {{
    out({{ jsonrpc: "2.0", id, result: {{ available: true, binary_path: "node", version: "{version}" }} }});
  }} else if (id !== undefined) {{
    out({{ jsonrpc: "2.0", id, error: {{ code: -32601, message: "Method not found" }} }});
  }}
}});
// marker-version:{version}
"#
    )
}

fn write_versioned_registry_bundle(
    root: &std::path::Path,
    plugin_id: &str,
    prefix: &str,
    entry_version: &str,
    manifest_version: &str,
    adapter_script: &str,
) -> (String, std::path::PathBuf) {
    let dir = root
        .join("repo")
        .join("plugins")
        .join(format!("{plugin_id}-{entry_version}"));
    fs::create_dir_all(&dir).unwrap();

    let manifest = serde_json::json!({
        "schema_version": 1,
        "id": plugin_id,
        "name": "Upgrade Demo",
        "display_name": "Upgrade Demo Agent",
        "version": manifest_version,
        "category": "agent",
        "description": "Upgrade test plugin",
        "session_prefix": prefix,
        "runtime": {
            "protocol": "acp",
            "command": "node",
            "args": ["adapter.mjs"]
        },
        "capabilities": {
            "discover": true,
            "launch": true,
            "resume": true,
            "models": false,
            "history": false,
            "approvals": false
        }
    });
    let manifest_bytes = serde_json::to_vec_pretty(&manifest).unwrap();
    let adapter_bytes = adapter_script.as_bytes().to_vec();
    fs::write(dir.join("plugin.json"), &manifest_bytes).unwrap();
    fs::write(dir.join("adapter.mjs"), &adapter_bytes).unwrap();

    let sha = |b: &[u8]| hex::encode(Sha256::digest(b));
    let rel_base = format!("plugins/{plugin_id}-{entry_version}");
    let registry = serde_json::json!({
        "schema_version": 1,
        "plugins": [{
            "id": plugin_id,
            "name": "Upgrade Demo",
            "display_name": "Upgrade Demo Agent",
            "version": entry_version,
            "category": "agent",
            "description": "Upgrade test plugin",
            "session_prefix": prefix,
            "files": [
                { "path": "plugin.json", "url": format!("{rel_base}/plugin.json"), "sha256": sha(&manifest_bytes), "size": manifest_bytes.len() },
                { "path": "adapter.mjs", "url": format!("{rel_base}/adapter.mjs"), "sha256": sha(&adapter_bytes), "size": adapter_bytes.len() }
            ]
        }]
    });
    let reg_path = root.join("repo").join("registry.json");
    fs::write(&reg_path, serde_json::to_vec_pretty(&registry).unwrap()).unwrap();
    (reg_path.to_string_lossy().to_string(), dir)
}

fn staging_entry_count(state_dir: &std::path::Path) -> usize {
    let staging = state_dir.join("staging");
    if !staging.exists() {
        return 0;
    }
    fs::read_dir(&staging).unwrap().flatten().count()
}

#[test]
fn upgrade_v1_to_v2_succeeds_and_cleans_backup() {
    let dir = tempfile::tempdir().unwrap();
    let state_dir = dir.path().join("state");
    let manager = PluginManager::with_dir(state_dir.clone());

    let (reg_v1, _) = write_versioned_registry_bundle(
        dir.path(),
        "upgrade_ok",
        "upok_",
        "1.0.0",
        "1.0.0",
        &working_acp_adapter_script("1.0.0"),
    );
    manager.set_registry_url(Some(&reg_v1)).unwrap();
    let v1 = manager.install_plugin("upgrade_ok", None, true).unwrap();
    assert_eq!(v1.version, "1.0.0");

    let gen_before = state_generation();
    let (reg_v2, _) = write_versioned_registry_bundle(
        dir.path(),
        "upgrade_ok",
        "upok_",
        "2.0.0",
        "2.0.0",
        &working_acp_adapter_script("2.0.0"),
    );
    manager.set_registry_url(Some(&reg_v2)).unwrap();
    let v2 = manager.install_plugin("upgrade_ok", None, true).unwrap();
    assert_eq!(v2.version, "2.0.0");
    assert!(v2.enabled);
    assert!(state_generation() > gen_before);

    let persisted = manager.get_installed("upgrade_ok").unwrap();
    assert_eq!(persisted.version, "2.0.0");
    let disk_adapter =
        fs::read_to_string(Path::new(&persisted.install_dir).join("adapter.mjs")).unwrap();
    assert!(disk_adapter.contains("marker-version:2.0.0"));

    let snap = manager.query_metadata_for(&persisted);
    assert_eq!(snap.available, Some(true));
    assert_eq!(snap.version.as_deref(), Some("2.0.0"));
    assert!(snap.error.is_none());
    assert_eq!(
        staging_entry_count(&state_dir),
        0,
        "backup and staging dirs must be cleaned after successful upgrade"
    );
}

#[test]
fn upgrade_to_crashing_v2_rejects_and_preserves_working_v1() {
    let dir = tempfile::tempdir().unwrap();
    let state_dir = dir.path().join("state");
    let manager = PluginManager::with_dir(state_dir.clone());

    let (reg_v1, _) = write_versioned_registry_bundle(
        dir.path(),
        "upgrade_demo",
        "updm_",
        "1.0.0",
        "1.0.0",
        &working_acp_adapter_script("1.0.0"),
    );
    manager.set_registry_url(Some(&reg_v1)).unwrap();
    let v1 = manager.install_plugin("upgrade_demo", None, true).unwrap();
    assert_eq!(v1.version, "1.0.0");

    // Registry upgrade to crashing v2.0.0 must fail before swapping.
    let (reg_v2, local_v2_dir) = write_versioned_registry_bundle(
        dir.path(),
        "upgrade_demo",
        "updm_",
        "2.0.0",
        "2.0.0",
        "process.exit(1);\n",
    );
    manager.set_registry_url(Some(&reg_v2)).unwrap();
    let err = manager
        .install_plugin("upgrade_demo", None, true)
        .unwrap_err();
    assert!(
        err.contains("plugin_probe_failed"),
        "expected plugin_probe_failed, got: {err}"
    );

    // Local directory upgrade to crashing v2.0.0 (even with enable_after=false since v1 is enabled)
    // must also be rejected and preserve v1.0.0.
    let local_err = manager
        .install_plugin("upgrade_demo", Some(local_v2_dir.to_str().unwrap()), false)
        .unwrap_err();
    assert!(
        local_err.contains("plugin_probe_failed"),
        "expected plugin_probe_failed on local upgrade, got: {local_err}"
    );

    let after = manager.get_installed("upgrade_demo").unwrap();
    assert_eq!(after.version, "1.0.0");
    assert!(after.enabled);
    let disk_adapter =
        fs::read_to_string(Path::new(&after.install_dir).join("adapter.mjs")).unwrap();
    assert!(
        disk_adapter.contains("marker-version:1.0.0"),
        "working v1.0.0 adapter.mjs was clobbered"
    );
    assert!(!disk_adapter.contains("process.exit(1)"));

    let snap = manager.query_metadata_for(&after);
    assert_eq!(snap.available, Some(true));
    assert_eq!(snap.version.as_deref(), Some("1.0.0"));
    assert!(snap.error.is_none());
    assert_eq!(
        staging_entry_count(&state_dir),
        0,
        "failed staging dirs must be cleaned up"
    );
}

#[test]
fn upgrade_rolls_back_disk_and_state_when_post_swap_probe_fails() {
    let dir = tempfile::tempdir().unwrap();
    let state_dir = dir.path().join("state");
    let manager = PluginManager::with_dir(state_dir.clone());

    let (reg_v1, _) = write_versioned_registry_bundle(
        dir.path(),
        "post_swap_rb",
        "psrb_",
        "1.0.0",
        "1.0.0",
        &working_acp_adapter_script("1.0.0"),
    );
    manager.set_registry_url(Some(&reg_v1)).unwrap();
    let v1 = manager.install_plugin("post_swap_rb", None, true).unwrap();
    assert_eq!(v1.version, "1.0.0");

    // Passes pre-swap probe in `staging/`, but fails once activated in `installed/`.
    let path_sensitive_v2 = r#"import readline from "node:readline";
import path from "node:path";
const scriptPath = process.argv[1] || "";
const inInstalled = scriptPath.split(path.sep).includes("installed");
if (inInstalled) {
  process.exit(1);
}
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
function out(obj) { process.stdout.write(JSON.stringify(obj) + "\n"); }
rl.on("line", (line) => {
  const t = line.trim();
  if (!t.startsWith("{")) return;
  const msg = JSON.parse(t);
  const { id, method } = msg;
  if (method === "initialize") {
    out({ jsonrpc: "2.0", id, result: { protocolVersion: "1.0" } });
  } else if (method === "agenthub/probe") {
    out({ jsonrpc: "2.0", id, result: { available: true, binary_path: "node", version: "2.0.0" } });
  }
});
// marker-version:2.0.0
"#;
    let (reg_v2, _) = write_versioned_registry_bundle(
        dir.path(),
        "post_swap_rb",
        "psrb_",
        "2.0.0",
        "2.0.0",
        path_sensitive_v2,
    );
    manager.set_registry_url(Some(&reg_v2)).unwrap();

    let err = manager
        .install_plugin("post_swap_rb", None, true)
        .unwrap_err();
    assert!(
        err.contains("plugin_probe_failed"),
        "expected plugin_probe_failed on post-swap probe, got: {err}"
    );

    let restored = manager.get_installed("post_swap_rb").unwrap();
    assert_eq!(restored.version, "1.0.0");
    assert!(restored.enabled);
    let disk_adapter =
        fs::read_to_string(Path::new(&restored.install_dir).join("adapter.mjs")).unwrap();
    assert!(
        disk_adapter.contains("marker-version:1.0.0"),
        "post-swap rollback must restore v1.0.0 files"
    );

    let snap = manager.query_metadata_for(&restored);
    assert_eq!(snap.available, Some(true));
    assert_eq!(snap.version.as_deref(), Some("1.0.0"));
    assert!(snap.error.is_none());
    assert_eq!(
        staging_entry_count(&state_dir),
        0,
        "rollback must leave no orphan backup or failed directories"
    );
}

#[test]
fn rejects_registry_version_mismatch_and_cleans_staging() {
    let dir = tempfile::tempdir().unwrap();
    let state_dir = dir.path().join("state");
    let manager = PluginManager::with_dir(state_dir.clone());

    let (reg_mismatch, _) = write_versioned_registry_bundle(
        dir.path(),
        "ver_mismatch",
        "vmis_",
        "2.0.0",
        "1.9.9",
        &working_acp_adapter_script("1.9.9"),
    );
    manager.set_registry_url(Some(&reg_mismatch)).unwrap();
    let err = manager
        .install_plugin("ver_mismatch", None, true)
        .unwrap_err();
    assert!(
        err.contains("plugin_version_mismatch"),
        "expected plugin_version_mismatch, got: {err}"
    );
    assert!(manager.get_installed("ver_mismatch").is_none());
    assert_eq!(
        staging_entry_count(&state_dir),
        0,
        "mismatched staged directory must be cleaned up"
    );
}

#[test]
fn commit_guard_restores_previous_dir_when_save_state_fails() {
    let dir = tempfile::tempdir().unwrap();
    let state_dir = dir.path().join("state");
    let store = PluginStore::new(state_dir.clone());

    let (_, src_v1) = write_versioned_registry_bundle(
        dir.path(),
        "save_fail_plug",
        "sfpl_",
        "1.0.0",
        "1.0.0",
        &working_acp_adapter_script("1.0.0"),
    );
    let (_, src_v2) = write_versioned_registry_bundle(
        dir.path(),
        "save_fail_plug",
        "sfpl_",
        "2.0.0",
        "2.0.0",
        &working_acp_adapter_script("2.0.0"),
    );

    // Direct cross-platform guard rollback verification.
    let rec_v1 =
        installer::install_from_local_directory(&store, src_v1.to_str().unwrap(), None, true)
            .unwrap();
    assert_eq!(rec_v1.version, "1.0.0");

    let (staging_v2, manifest_v2) =
        installer::stage_from_local_directory(&store, src_v2.to_str().unwrap(), None).unwrap();
    let (rec_v2, guard) = transaction::commit_staged_dir(
        &store,
        staging_v2.keep(),
        &manifest_v2,
        Some(src_v2.to_str().unwrap()),
        true,
    )
    .unwrap();
    assert_eq!(rec_v2.version, "2.0.0");
    assert!(
        fs::read_to_string(Path::new(&rec_v2.install_dir).join("adapter.mjs"))
            .unwrap()
            .contains("marker-version:2.0.0")
    );
    // Simulate save_state failure -> rollback guard.
    guard.rollback().unwrap();
    let restored_adapter =
        fs::read_to_string(Path::new(&rec_v1.install_dir).join("adapter.mjs")).unwrap();
    assert!(
        restored_adapter.contains("marker-version:1.0.0"),
        "guard rollback must restore v1.0.0 directory"
    );
    assert_eq!(staging_entry_count(&state_dir), 0);

    // End-to-end install_plugin rollback on real save_state PermissionDenied (Unix non-root).
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;

        struct RestorePerm(std::path::PathBuf, u32);
        impl Drop for RestorePerm {
            fn drop(&mut self) {
                let _ = fs::set_permissions(&self.0, fs::Permissions::from_mode(self.1));
            }
        }

        let e2e_dir = dir.path().join("e2e_state");
        let manager = PluginManager::with_dir(e2e_dir.clone());
        let installed_v1 = manager
            .install_plugin("save_fail_plug", Some(src_v1.to_str().unwrap()), true)
            .unwrap();
        assert_eq!(installed_v1.version, "1.0.0");

        let orig_mode = fs::metadata(&e2e_dir).unwrap().permissions().mode();
        // Make root dir read-only so atomic_write cannot create state.*.tmp while
        // `installed/` and `staging/` remain writable for commit + rollback.
        fs::set_permissions(&e2e_dir, fs::Permissions::from_mode(0o555)).unwrap();
        let _restore = RestorePerm(e2e_dir.clone(), orig_mode);

        let is_unwritable = tempfile::Builder::new()
            .prefix("probe.")
            .tempfile_in(&e2e_dir)
            .is_err();
        if is_unwritable {
            let err = manager
                .install_plugin("save_fail_plug", Some(src_v2.to_str().unwrap()), true)
                .unwrap_err();
            assert!(
                err.contains("create_state_tmp") || err.contains("rename_state"),
                "expected state persistence error, got: {err}"
            );
            drop(_restore);

            let after = manager.get_installed("save_fail_plug").unwrap();
            assert_eq!(after.version, "1.0.0");
            let adapter =
                fs::read_to_string(Path::new(&after.install_dir).join("adapter.mjs")).unwrap();
            assert!(
                adapter.contains("marker-version:1.0.0"),
                "save_state failure must restore v1.0.0 on disk"
            );
            assert_eq!(staging_entry_count(&e2e_dir), 0);
        }
    }
}
