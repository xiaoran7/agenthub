use super::*;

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
        allowed_workspaces: Vec::new(),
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
    {
        let _allow_insecure =
            EnvVarGuard::set("AGENTHUB_ALLOW_INSECURE_PLUGIN_REGISTRY", Some("1"));
        manager.set_registry_url(Some(&reg_path)).unwrap();
    }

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
    let dup_err = installer::stage_from_registry(&store, DEFAULT_PLUGIN_REGISTRY_URL, &dup_entry)
        .unwrap_err();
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
fn allowed_workspaces_state_compat_canonicalization_and_upgrade_preservation() {
    let _env_lock = PLUGIN_ENV_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let _allow_insecure = EnvVarGuard::set("AGENTHUB_ALLOW_INSECURE_PLUGIN_REGISTRY", Some("1"));

    let dir = tempfile::tempdir().unwrap();
    let store_root = dir.path().join("plugins_store");
    let src_v1 = dir.path().join("src_v1");
    let src_v2 = dir.path().join("src_v2");
    fs::create_dir_all(&src_v1).unwrap();
    fs::create_dir_all(&src_v2).unwrap();

    let adapter_js = r#"
import readline from "node:readline";
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on("line", (line) => {
  const t = line.trim();
  if (!t.startsWith("{")) return;
  const msg = JSON.parse(t);
  if (msg.method === "initialize") {
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1 } }) + "\n");
  } else if (msg.method === "agenthub/probe") {
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { available: true, version: "1.0.0" } }) + "\n");
  }
});
"#;
    for (src, ver) in [(&src_v1, "1.0.0"), (&src_v2, "1.1.0")] {
        fs::write(
            src.join("plugin.json"),
            serde_json::to_vec_pretty(&serde_json::json!({
                "schema_version": 1,
                "id": "scoped_agent",
                "name": "Scoped Agent",
                "version": ver,
                "category": "agent",
                "session_prefix": "scoped_",
                "runtime": { "protocol": "acp", "command": "node", "args": ["adapter.mjs"] }
            }))
            .unwrap(),
        )
        .unwrap();
        fs::write(src.join("adapter.mjs"), adapter_js).unwrap();
    }

    let manager = PluginManager::with_dir(store_root.clone());
    let installed = manager
        .install_plugin("scoped_agent", Some(&src_v1.to_string_lossy()), true)
        .expect("install v1");
    assert!(installed.allowed_workspaces.is_empty());

    // Legacy state.json without allowed_workspaces must deserialize cleanly.
    let state_path = store_root.join("state.json");
    let mut state_json: serde_json::Value =
        serde_json::from_str(&fs::read_to_string(&state_path).unwrap()).unwrap();
    state_json["installed"]["scoped_agent"]
        .as_object_mut()
        .unwrap()
        .remove("allowed_workspaces");
    fs::write(&state_path, serde_json::to_vec_pretty(&state_json).unwrap()).unwrap();
    let legacy_loaded = manager
        .get_installed("scoped_agent")
        .expect("legacy state loads");
    assert!(legacy_loaded.allowed_workspaces.is_empty());

    // Forbidden or invalid workspace entries must be rejected without mutating state.
    let forbidden_ssh = dir.path().join(".ssh");
    let forbidden_agenthub = dir.path().join(".agenthub");
    fs::create_dir_all(&forbidden_ssh).unwrap();
    fs::create_dir_all(&forbidden_agenthub).unwrap();
    for bad in [
        "/".to_string(),
        forbidden_ssh.to_string_lossy().to_string(),
        forbidden_agenthub.to_string_lossy().to_string(),
    ] {
        let err = manager
            .set_allowed_workspaces("scoped_agent", [bad.as_str()])
            .expect_err("forbidden directory must be rejected");
        assert_eq!(err, "workspace_path_forbidden", "bad={bad}");
    }
    for invalid in ["", "   ", "."] {
        let err = manager
            .set_allowed_workspaces("scoped_agent", [invalid])
            .expect_err("empty or dot workspace must be rejected");
        assert_eq!(err, "invalid_allowed_workspace", "invalid={invalid}");
    }

    // Valid workspace directories are canonicalized, deduplicated, persisted, and bump state generation.
    let ws_a = dir.path().join("workspaces").join("alpha");
    let ws_b = dir.path().join("workspaces").join("beta");
    fs::create_dir_all(&ws_a).unwrap();
    fs::create_dir_all(&ws_b).unwrap();
    let ws_a_unclean = ws_a.join("..").join("alpha");
    let gen_before = state_generation();
    let updated = manager
        .set_allowed_workspaces(
            "scoped_agent",
            [
                ws_a_unclean.to_string_lossy().to_string(),
                ws_a.to_string_lossy().to_string(),
                ws_b.to_string_lossy().to_string(),
            ],
        )
        .expect("set valid allowed_workspaces");
    assert!(state_generation() > gen_before);
    let canon_a = dunce::canonicalize(&ws_a)
        .unwrap()
        .to_string_lossy()
        .to_string();
    let canon_b = dunce::canonicalize(&ws_b)
        .unwrap()
        .to_string_lossy()
        .to_string();
    assert_eq!(
        updated.allowed_workspaces,
        vec![canon_a.clone(), canon_b.clone()]
    );

    // Upgrading the plugin preserves configured allowed_workspaces.
    let upgraded = manager
        .install_plugin("scoped_agent", Some(&src_v2.to_string_lossy()), true)
        .expect("upgrade to v2");
    assert_eq!(upgraded.version, "1.1.0");
    assert_eq!(upgraded.allowed_workspaces, vec![canon_a, canon_b]);
}

#[test]
fn load_conversation_and_query_history_reject_gateway_forbidden_and_out_of_scope_without_spawning()
{
    let _env_lock = PLUGIN_ENV_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let _allow_insecure = EnvVarGuard::set("AGENTHUB_ALLOW_INSECURE_PLUGIN_REGISTRY", Some("1"));

    let dir = tempfile::tempdir().unwrap();
    let store_root = dir.path().join("plugins_store");
    let allowed_root = dir.path().join("allowed_ws");
    let allowed_sub = allowed_root.join("nested");
    let outside_ws = dir.path().join("outside_ws");
    let forbidden_ws = dir.path().join(".ssh");
    fs::create_dir_all(&allowed_sub).unwrap();
    fs::create_dir_all(&outside_ws).unwrap();
    fs::create_dir_all(&forbidden_ws).unwrap();

    let spawn_marker = dir.path().join("spawned.marker");
    let make_plugin = |plugin_id: &str, category: &str| {
        let src = dir.path().join(format!("src_{plugin_id}"));
        fs::create_dir_all(&src).unwrap();
        let script = format!(
            r#"
import fs from "node:fs";
import readline from "node:readline";
fs.appendFileSync({marker}, {pid} + "\n");
const rl = readline.createInterface({{ input: process.stdin, crlfDelay: Infinity }});
rl.on("line", (line) => {{
  const t = line.trim();
  if (!t.startsWith("{{")) return;
  const msg = JSON.parse(t);
  if (msg.method === "initialize") {{
    process.stdout.write(JSON.stringify({{ jsonrpc: "2.0", id: msg.id, result: {{ protocolVersion: 1 }} }}) + "\n");
  }} else if (msg.method === "agenthub/probe") {{
    process.stdout.write(JSON.stringify({{ jsonrpc: "2.0", id: msg.id, result: {{ available: true }} }}) + "\n");
  }} else if (msg.method === "agenthub/history") {{
    process.stdout.write(JSON.stringify({{
      jsonrpc: "2.0",
      id: msg.id,
      result: {{ items: [{{ type: "userMessage", text: "hello from history" }}] }}
    }}) + "\n");
  }}
}});
"#,
            marker = serde_json::to_string(&spawn_marker.to_string_lossy().to_string()).unwrap(),
            pid = serde_json::to_string(plugin_id).unwrap(),
        );
        fs::write(
            src.join("plugin.json"),
            serde_json::to_vec_pretty(&serde_json::json!({
                "schema_version": 1,
                "id": plugin_id,
                "name": plugin_id,
                "version": "1.0.0",
                "category": category,
                "session_prefix": format!("{plugin_id}_"),
                "capabilities": {
                    "discover": false,
                    "launch": category != "gateway",
                    "resume": category != "gateway",
                    "models": false,
                    "history": true,
                    "approvals": false
                },
                "runtime": { "protocol": "acp", "command": "node", "args": ["adapter.mjs"] }
            }))
            .unwrap(),
        )
        .unwrap();
        fs::write(src.join("adapter.mjs"), script).unwrap();
        src
    };

    let gw_src = make_plugin("gw_hist", "gateway");
    let agent_src = make_plugin("ag_hist", "agent");

    let manager = PluginManager::with_dir(store_root);
    manager
        .install_plugin("gw_hist", Some(&gw_src.to_string_lossy()), true)
        .expect("install gateway");
    manager
        .install_plugin("ag_hist", Some(&agent_src.to_string_lossy()), true)
        .expect("install agent");
    // Clear marker from install-time probe so we only observe history spawns.
    let _ = fs::remove_file(&spawn_marker);

    // 1. Gateway plugin must return empty without spawning.
    assert!(
        manager
            .load_conversation("gw_hist", "gw_hist_s1", Some(&allowed_root))
            .is_empty()
    );
    let gw_rec = manager.get_enabled_plugin("gw_hist").unwrap();
    assert!(runtime::query_plugin_history(&gw_rec, "gw_hist_s1", Some(&allowed_root)).is_empty());
    assert!(
        !spawn_marker.exists(),
        "gateway history query must never spawn a plugin subprocess"
    );

    // 2. Unscoped agent rejects forbidden workspace without spawning.
    assert!(
        manager
            .load_conversation("ag_hist", "ag_hist_s1", Some(&forbidden_ws))
            .is_empty()
    );
    assert!(
        manager
            .load_conversation("ag_hist", "ag_hist_s1", Some(Path::new("/")))
            .is_empty()
    );
    assert!(
        !spawn_marker.exists(),
        "forbidden workspace history query must never spawn a plugin subprocess"
    );

    // 3. Configure allowed_workspaces on agent: outside & None must be rejected without spawning.
    let scoped_rec = manager
        .set_allowed_workspaces("ag_hist", [allowed_root.to_string_lossy().to_string()])
        .expect("scope ag_hist");
    assert!(
        manager
            .load_conversation("ag_hist", "ag_hist_s1", Some(&outside_ws))
            .is_empty()
    );
    assert!(
        manager
            .load_conversation("ag_hist", "ag_hist_s1", None)
            .is_empty()
    );
    assert!(runtime::query_plugin_history(&scoped_rec, "ag_hist_s1", Some(&outside_ws)).is_empty());
    assert!(
        !spawn_marker.exists(),
        "out-of-scope history query must never spawn a plugin subprocess"
    );

    // 4. Valid in-scope subdirectory succeeds and spawns once.
    let items = manager.load_conversation("ag_hist", "ag_hist_s1", Some(&allowed_sub));
    assert_eq!(items.len(), 1);
    assert!(spawn_marker.exists());
}

#[test]
fn runtime_security_rejects_forbidden_node_flags_and_env_keys() {
    let dir = tempfile::tempdir().unwrap();
    let plugin_dir = dir.path().join("node_flags_plugin");
    fs::create_dir_all(&plugin_dir).unwrap();
    fs::write(plugin_dir.join("adapter.mjs"), "export {};\n").unwrap();

    for key in [
        "NODE_PATH",
        "node_path",
        "  Node_Path  ",
        "SSL_KEYLOG_FILE",
        "ssl_keylog_file",
        "  Ssl_Keylog_File  ",
    ] {
        assert!(installer::is_forbidden_plugin_env_key(key));
        let mut env = std::collections::BTreeMap::new();
        env.insert(key.to_string(), "/tmp/synthetic".to_string());
        let spec = PluginRuntimeSpec {
            protocol: "acp".into(),
            command: "node".into(),
            args: vec!["adapter.mjs".into()],
            binary_hints: vec![],
            env,
        };
        assert_eq!(
            installer::validate_runtime_spec(&spec, &plugin_dir).unwrap_err(),
            format!("forbidden_plugin_env_key:{key}")
        );
    }

    for forbidden_arg in [
        "-e=script",
        "-p=script",
        "-r=module",
        "--experimental-vm-modules=true",
        "--env-file",
        "--env-file=.env",
        "  --env-file=.env  ",
        "--env-file-if-exists",
        "--env-file-if-exists=.env",
        "  --env-file-if-exists  ",
        "--inspect",
        " --inspect ",
        "  --inspect=0.0.0.0:9229  ",
        "--inspect=0.0.0.0:9229",
        "--inspect-brk",
        "--inspect-brk=9229",
        "--inspect-port",
        "--inspect-port=9229",
        "--inspect-wait",
        "--inspect-wait=9229",
        "-C",
        " -C ",
        "-C=development",
        "--conditions",
        "--conditions=development",
        "  --conditions=node  ",
    ] {
        let spec = PluginRuntimeSpec {
            protocol: "acp".into(),
            command: "node".into(),
            args: vec!["adapter.mjs".into(), forbidden_arg.into()],
            binary_hints: vec![],
            env: Default::default(),
        };
        assert_eq!(
            installer::validate_runtime_spec(&spec, &plugin_dir).unwrap_err(),
            format!("forbidden_node_runtime_arg:{forbidden_arg}"),
            "expected forbidden node runtime arg: {forbidden_arg}"
        );
    }

    let valid_spec = PluginRuntimeSpec {
        protocol: "acp".into(),
        command: "node".into(),
        args: vec![
            "adapter.mjs".into(),
            "--verbose".into(),
            "--port=3000".into(),
            "--stdio".into(),
            "--mode=fast".into(),
            "--config".into(),
            "cfg.json".into(),
            "-c".into(),
            "--color".into(),
        ],
        binary_hints: vec![],
        env: Default::default(),
    };
    assert!(installer::validate_runtime_spec(&valid_spec, &plugin_dir).is_ok());
}

#[test]
fn plugin_view_serializes_allowed_workspaces_and_rejects_relative_paths() {
    let _env_lock = PLUGIN_ENV_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let _allow_insecure = EnvVarGuard::set("AGENTHUB_ALLOW_INSECURE_PLUGIN_REGISTRY", Some("1"));

    let dir = tempfile::tempdir().unwrap();
    let store_root = dir.path().join("plugins_store");
    let src_dir = dir.path().join("src_view_ws");
    fs::create_dir_all(&src_dir).unwrap();
    fs::write(src_dir.join("adapter.mjs"), "export {};\n").unwrap();
    fs::write(
        src_dir.join("plugin.json"),
        serde_json::to_vec_pretty(&serde_json::json!({
            "schema_version": 1,
            "id": "view_ws_agent",
            "name": "View WS Agent",
            "version": "1.0.0",
            "category": "agent",
            "session_prefix": "viewws_",
            "runtime": { "protocol": "acp", "command": "node", "args": ["adapter.mjs"] }
        }))
        .unwrap(),
    )
    .unwrap();

    let manager = PluginManager::with_dir(store_root);
    manager
        .install_plugin("view_ws_agent", Some(&src_dir.to_string_lossy()), false)
        .expect("install plugin");

    // 1. Default PluginView includes camelCase allowedWorkspaces: [].
    let (views, _) = manager.list_local_plugins_view();
    let view = views
        .iter()
        .find(|v| v.id == "view_ws_agent")
        .expect("installed plugin view");
    assert!(view.allowed_workspaces.is_empty());
    let mut view_json = serde_json::to_value(view).expect("serialize PluginView");
    assert_eq!(view_json["allowedWorkspaces"], serde_json::json!([]));

    // Legacy PluginView JSON without allowedWorkspaces deserializes cleanly.
    view_json
        .as_object_mut()
        .unwrap()
        .remove("allowedWorkspaces");
    let decoded: PluginView =
        serde_json::from_value(view_json).expect("deserialize legacy PluginView");
    assert!(decoded.allowed_workspaces.is_empty());

    // 2. Relative paths (even existing ones), empty paths, files, and missing paths are rejected.
    let file_path = dir.path().join("not_a_dir.txt");
    fs::write(&file_path, "hello").unwrap();
    let missing_path = dir.path().join("does_not_exist");
    for bad in [
        "".to_string(),
        "   ".to_string(),
        ".".to_string(),
        "..".to_string(),
        "./relative_dir".to_string(),
        "crates".to_string(),
        file_path.to_string_lossy().to_string(),
        missing_path.to_string_lossy().to_string(),
    ] {
        let err = manager
            .set_allowed_workspaces("view_ws_agent", [bad.as_str()])
            .expect_err("invalid or relative path must be rejected");
        assert_eq!(err, "invalid_allowed_workspace", "bad={bad}");
    }

    // 3. Setting valid absolute directories persists, bumps state generation, updates PluginView,
    // and enforces immediate scope boundaries.
    let ws_allowed = dir.path().join("ws_allowed");
    let ws_child = ws_allowed.join("subproject");
    let ws_outside = dir.path().join("ws_outside");
    fs::create_dir_all(&ws_child).unwrap();
    fs::create_dir_all(&ws_outside).unwrap();

    let gen_before = state_generation();
    let updated = manager
        .set_allowed_workspaces("view_ws_agent", [ws_allowed.to_string_lossy().to_string()])
        .expect("set allowed workspaces");
    assert!(state_generation() > gen_before);
    let canon_allowed = dunce::canonicalize(&ws_allowed)
        .unwrap()
        .to_string_lossy()
        .to_string();
    assert_eq!(updated.allowed_workspaces, vec![canon_allowed.clone()]);

    let (views_after, _) = manager.list_local_plugins_view();
    let view_after = views_after
        .iter()
        .find(|v| v.id == "view_ws_agent")
        .expect("updated plugin view");
    let view_after_json = serde_json::to_value(view_after).expect("serialize updated PluginView");
    assert_eq!(
        view_after_json["allowedWorkspaces"],
        serde_json::json!([canon_allowed])
    );

    assert!(
        security::validate_plugin_workspace_path(
            &updated,
            &ws_child,
            &crate::remote_network::is_forbidden_workspace_dir,
        )
        .is_ok()
    );
    assert_eq!(
        security::validate_plugin_workspace_path(
            &updated,
            &ws_outside,
            &crate::remote_network::is_forbidden_workspace_dir,
        ),
        Err("workspace_path_not_allowed")
    );

    // 4. Clearing resets allowed_workspaces to empty and restores access.
    let gen_before_clear = state_generation();
    let cleared = manager
        .set_allowed_workspaces("view_ws_agent", std::iter::empty::<&str>())
        .expect("clear allowed workspaces");
    assert!(state_generation() > gen_before_clear);
    assert!(cleared.allowed_workspaces.is_empty());
    assert!(
        security::validate_plugin_workspace_path(
            &cleared,
            &ws_outside,
            &crate::remote_network::is_forbidden_workspace_dir,
        )
        .is_ok()
    );
}

#[test]
fn empty_allowed_workspaces_still_enforces_canonical_forbidden_and_traversal_guards() {
    let dir = tempfile::tempdir().unwrap();
    let plugin_dir = dir.path().join("unscoped_guard_plugin");
    fs::create_dir_all(&plugin_dir).unwrap();

    let record = InstalledPluginRecord {
        id: "unscoped_guard".into(),
        version: "1.0.0".into(),
        enabled: true,
        install_dir: plugin_dir.to_string_lossy().to_string(),
        installed_at: "2026-01-01T00:00:00Z".into(),
        source_url: None,
        runtime_status: String::new(),
        error: None,
        allowed_workspaces: Vec::new(),
        manifest: PluginManifest {
            schema_version: 1,
            id: "unscoped_guard".into(),
            name: "Unscoped Guard".into(),
            display_name: None,
            version: "1.0.0".into(),
            category: "agent".into(),
            description: String::new(),
            author: None,
            license: None,
            homepage: None,
            min_runner_version: None,
            session_prefix: Some("unscoped_".into()),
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
        },
    };

    #[cfg(unix)]
    {
        let forbidden_ssh = dir.path().join(".ssh");
        fs::create_dir_all(&forbidden_ssh).unwrap();
        let symlink_to_ssh = dir.path().join("link_to_ssh");
        std::os::unix::fs::symlink(&forbidden_ssh, &symlink_to_ssh).unwrap();
        let missing_child_under_symlink = symlink_to_ssh.join("nonexistent_child");
        assert_eq!(
            security::validate_plugin_workspace_path(
                &record,
                &missing_child_under_symlink,
                &crate::remote_network::is_forbidden_workspace_dir,
            ),
            Err("workspace_path_forbidden")
        );
    }

    let traversal_to_etc = Path::new("/tmp/agenthub_nonexistent_parent/../../etc/nonexistent_ws");
    assert_eq!(
        security::validate_plugin_workspace_path(
            &record,
            traversal_to_etc,
            &crate::remote_network::is_forbidden_workspace_dir,
        ),
        Err("workspace_path_not_allowed")
    );

    let valid_nonexistent_child = dir.path().join("nonexistent_valid_child");
    assert!(
        security::validate_plugin_workspace_path(
            &record,
            &valid_nonexistent_child,
            &crate::remote_network::is_forbidden_workspace_dir,
        )
        .is_ok()
    );
    #[cfg(unix)]
    assert!(
        security::validate_plugin_workspace_path(
            &record,
            Path::new("/tmp/agenthub_nonexistent_valid_child_ws"),
            &crate::remote_network::is_forbidden_workspace_dir,
        )
        .is_ok()
    );
}
