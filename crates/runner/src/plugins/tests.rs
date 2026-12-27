use std::{ffi::OsString, fs};

use sha2::{Digest, Sha256};

use super::*;
use crate::TEST_ENV_LOCK as PLUGIN_ENV_LOCK;

pub(crate) struct EnvVarGuard {
    key: &'static str,
    prev: Option<OsString>,
}

impl EnvVarGuard {
    pub(crate) fn set(key: &'static str, value: Option<&str>) -> Self {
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
    write_test_plugin_bundle_with_manifest(root, plugin_id, prefix, manifest)
}

fn write_test_plugin_bundle_with_manifest(
    root: &std::path::Path,
    plugin_id: &str,
    prefix: &str,
    manifest: serde_json::Value,
) -> String {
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

    let manifest_bytes = serde_json::to_vec_pretty(&manifest).unwrap();
    let adapter_bytes = adapter.as_bytes().to_vec();
    let icon_bytes = icon.as_bytes().to_vec();
    fs::write(dir.join("plugin.json"), &manifest_bytes).unwrap();
    fs::write(dir.join("adapter.mjs"), &adapter_bytes).unwrap();
    fs::write(dir.join("icon.svg"), &icon_bytes).unwrap();

    let sha = |b: &[u8]| hex::encode(Sha256::digest(b));
    let category = manifest
        .get("category")
        .and_then(|v| v.as_str())
        .unwrap_or("agent");
    let registry = serde_json::json!({
        "schema_version": 1,
        "plugins": [{
            "id": plugin_id,
            "name": manifest.get("name").and_then(|v| v.as_str()).unwrap_or("Test ACP"),
            "display_name": manifest.get("display_name").and_then(|v| v.as_str()).unwrap_or("Test ACP Agent"),
            "version": manifest.get("version").and_then(|v| v.as_str()).unwrap_or("1.2.3"),
            "category": category,
            "description": manifest.get("description").and_then(|v| v.as_str()).unwrap_or("Test ACP plugin"),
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
    let _env_lock = PLUGIN_ENV_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let _allow_insecure = EnvVarGuard::set("AGENTHUB_ALLOW_INSECURE_PLUGIN_REGISTRY", Some("1"));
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
    let _env_lock = PLUGIN_ENV_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let _allow_insecure = EnvVarGuard::set("AGENTHUB_ALLOW_INSECURE_PLUGIN_REGISTRY", Some("1"));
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
        allowed_workspaces: Vec::new(),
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
    let _env_lock = PLUGIN_ENV_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let _allow_insecure = EnvVarGuard::set("AGENTHUB_ALLOW_INSECURE_PLUGIN_REGISTRY", Some("1"));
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
    let _env_lock = PLUGIN_ENV_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let _allow_insecure = EnvVarGuard::set("AGENTHUB_ALLOW_INSECURE_PLUGIN_REGISTRY", Some("1"));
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

mod security_cases;

#[test]
fn concurrent_plugin_mutations_serialize_without_lost_updates() {
    let _env_lock = PLUGIN_ENV_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let _allow_insecure = EnvVarGuard::set("AGENTHUB_ALLOW_INSECURE_PLUGIN_REGISTRY", Some("1"));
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

mod manifest_cases;

mod session_cases;
mod versions;

mod trust;

mod activation;

mod metadata;

mod transaction;

mod upgrade;

mod provenance;
