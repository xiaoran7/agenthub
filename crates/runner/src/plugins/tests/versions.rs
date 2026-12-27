use super::*;

#[test]
fn validates_min_runner_version_semver_rules() {
    // None or whitespace-only is allowed.
    assert!(validate_min_runner_version(None, "2.8.81").is_ok());
    assert!(validate_min_runner_version(Some(""), "2.8.81").is_ok());
    assert!(validate_min_runner_version(Some("   \t\n "), "2.8.81").is_ok());

    // Equal and lower versions pass (including optional leading v/V prefix).
    for min in [
        "0.0.0",
        "1.99.99",
        "2.8.80",
        "2.8.81",
        " 2.8.81 ",
        "v2.8.80",
        "v2.8.81",
        "V2.8.81",
        " v2.8.81 ",
    ] {
        assert!(
            validate_min_runner_version(Some(min), "2.8.81").is_ok(),
            "expected {min} to pass against 2.8.81"
        );
        assert!(
            validate_min_runner_version(Some(min), "v2.8.81").is_ok(),
            "expected {min} to pass against v2.8.81"
        );
        assert!(
            validate_min_runner_version(Some(min), "V2.8.81").is_ok(),
            "expected {min} to pass against V2.8.81"
        );
    }

    // Higher versions fail with runner_version_too_old (v/V stripped in diagnostic).
    for min in ["2.8.82", "2.9.0", "3.0.0", "99.0.0"] {
        let err = validate_min_runner_version(Some(min), "2.8.81").unwrap_err();
        assert_eq!(
            err,
            format!("runner_version_too_old: requires >= {min}, current 2.8.81")
        );
    }
    assert_eq!(
        validate_min_runner_version(Some("v2.8.82"), "v2.8.81").unwrap_err(),
        "runner_version_too_old: requires >= 2.8.82, current 2.8.81"
    );
    assert_eq!(
        validate_min_runner_version(Some("V2.9.0"), "2.8.81").unwrap_err(),
        "runner_version_too_old: requires >= 2.9.0, current 2.8.81"
    );

    // SemVer 2.0.0 prerelease precedence.
    assert!(validate_min_runner_version(Some("2.8.81-rc.1"), "2.8.81").is_ok());
    assert_eq!(
        validate_min_runner_version(Some("2.8.81"), "2.8.81-rc.1").unwrap_err(),
        "runner_version_too_old: requires >= 2.8.81, current 2.8.81-rc.1"
    );
    assert!(validate_min_runner_version(Some("2.8.81-rc.2"), "2.8.81-rc.10").is_ok());
    assert!(validate_min_runner_version(Some("2.8.81-rc.10"), "2.8.81-rc.2").is_err());
    assert!(validate_min_runner_version(Some("2.8.81-1"), "2.8.81-alpha").is_ok());
    assert!(validate_min_runner_version(Some("2.8.81-alpha"), "2.8.81-1").is_err());
    assert!(validate_min_runner_version(Some("2.8.81-alpha"), "2.8.81-alpha.1").is_ok());
    assert!(validate_min_runner_version(Some("2.8.81-alpha.1"), "2.8.81-alpha").is_err());
    assert!(validate_min_runner_version(Some("2.8.81-0a"), "2.8.81").is_ok());

    // Build metadata is ignored for precedence but validated syntactically.
    assert!(validate_min_runner_version(Some("2.8.81+build.99"), "2.8.81+build.1").is_ok());
    assert!(validate_min_runner_version(Some("2.8.81+001-sha.abc"), "2.8.81").is_ok());
    assert!(
        validate_min_runner_version(Some("2.8.81-rc.1+build-1"), "2.8.81-rc.1+build-2").is_ok()
    );

    // Invalid min_runner_version values are rejected.
    for raw in [
        "not-a-semver",
        "1.2",
        "1.2.3.4",
        "v",
        "V",
        "vv2.8.81",
        "v 2.8.81",
        "01.2.3",
        "1.02.3",
        "1.2.03",
        "1.2.3-01",
        "1.2.3-rc.01",
        "1.2.3-",
        "1.2.3-a..b",
        "1.2.3-+build",
        "1.2.3-rc_1",
        "1.2.3+",
        "1.2.3+a..b",
        "1.2.3+a_b",
        "1.2.3+a+b",
    ] {
        let err = validate_min_runner_version(Some(raw), "2.8.81").unwrap_err();
        assert_eq!(err, format!("invalid_min_runner_version:{raw}"));
    }

    // Invalid current_version fails closed.
    assert_eq!(
        validate_min_runner_version(Some("1.0.0"), "not-a-semver").unwrap_err(),
        "invalid_runner_version:not-a-semver"
    );
    assert_eq!(
        validate_min_runner_version(Some("1.0.0"), "vv2.8.81").unwrap_err(),
        "invalid_runner_version:vv2.8.81"
    );
}

#[test]
fn enforces_min_runner_version_on_registry_fail_fast_and_manifest_mismatch() {
    let _env_lock = PLUGIN_ENV_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let _registry = EnvVarGuard::set("AGENTHUB_ALLOW_INSECURE_PLUGIN_REGISTRY", Some("1"));
    let dir = tempfile::tempdir().unwrap();
    let store = PluginStore::new(dir.path().join("failfast_store"));

    // 1. Registry fail-fast rejects incompatible/invalid min_runner_version before staging or I/O.
    let base_entry = RegistryPluginEntry {
        id: "future_plug".into(),
        name: "Future".into(),
        display_name: None,
        version: "1.0.0".into(),
        category: "agent".into(),
        description: String::new(),
        author: None,
        license: None,
        homepage: None,
        min_runner_version: Some("99.0.0".into()),
        session_prefix: Some("fut_".into()),
        session_prefixes: vec![],
        icon: None,
        aliases: vec![],
        capabilities: PluginCapabilities::default(),
        runtime: None,
        files: vec![RegistryFileEntry {
            path: "plugin.json".into(),
            url: "plugins/future_plug/does_not_exist.json".into(),
            sha256: "0".repeat(64),
            size: Some(10),
        }],
    };
    let too_old = installer::stage_from_registry(&store, "/nonexistent/registry.json", &base_entry)
        .unwrap_err();
    assert_eq!(
        too_old,
        format!(
            "runner_version_too_old: requires >= 99.0.0, current {}",
            env!("CARGO_PKG_VERSION")
        )
    );
    assert!(
        !store.staging_dir().exists(),
        "fail-fast rejection must not create staging directory"
    );

    let invalid_entry = RegistryPluginEntry {
        min_runner_version: Some("not-a-semver".into()),
        ..base_entry
    };
    let invalid_err =
        installer::stage_from_registry(&store, "/nonexistent/registry.json", &invalid_entry)
            .unwrap_err();
    assert_eq!(invalid_err, "invalid_min_runner_version:not-a-semver");
    assert!(!store.staging_dir().exists());

    // 2. Registry entry omits min_runner_version, but bundled plugin.json requires 99.0.0 or invalid.
    let write_mismatch_registry = |sub: &str, id: &str, manifest_min: &str| -> String {
        let repo_root = dir.path().join(sub);
        let plug_dir = repo_root.join("plugins").join(id);
        fs::create_dir_all(&plug_dir).unwrap();
        let adapter_bytes = b"console.log('ok');\n".to_vec();
        let manifest_bytes = serde_json::to_vec_pretty(&serde_json::json!({
            "schema_version": 1,
            "id": id,
            "name": id,
            "version": "1.0.0",
            "min_runner_version": manifest_min,
            "runtime": { "protocol": "acp", "command": "node", "args": ["adapter.mjs"] }
        }))
        .unwrap();
        fs::write(plug_dir.join("plugin.json"), &manifest_bytes).unwrap();
        fs::write(plug_dir.join("adapter.mjs"), &adapter_bytes).unwrap();
        let sha = |b: &[u8]| hex::encode(Sha256::digest(b));
        let reg_path = repo_root.join("registry.json");
        fs::write(
            &reg_path,
            serde_json::to_vec_pretty(&serde_json::json!({
                "schema_version": 1,
                "plugins": [{
                    "id": id,
                    "name": id,
                    "version": "1.0.0",
                    "files": [
                        { "path": "plugin.json", "url": format!("plugins/{id}/plugin.json"), "sha256": sha(&manifest_bytes), "size": manifest_bytes.len() },
                        { "path": "adapter.mjs", "url": format!("plugins/{id}/adapter.mjs"), "sha256": sha(&adapter_bytes), "size": adapter_bytes.len() }
                    ]
                }]
            }))
            .unwrap(),
        )
        .unwrap();
        reg_path.to_string_lossy().to_string()
    };

    let state_dir = dir.path().join("mismatch_state");
    let manager = PluginManager::with_dir(state_dir.clone());

    let reg_too_new = write_mismatch_registry("repo_too_new", "mismatch_new", "99.0.0");
    manager.set_registry_url(Some(&reg_too_new)).unwrap();
    let err = manager
        .install_plugin("mismatch_new", None, false)
        .unwrap_err();
    assert!(err.starts_with("runner_version_too_old:"), "got: {err}");
    assert!(manager.get_installed("mismatch_new").is_none());
    assert!(!state_dir.join("installed").join("mismatch_new").exists());

    let reg_invalid = write_mismatch_registry("repo_invalid", "mismatch_bad", "vv2.8.81");
    manager.set_registry_url(Some(&reg_invalid)).unwrap();
    let err = manager
        .install_plugin("mismatch_bad", None, false)
        .unwrap_err();
    assert_eq!(err, "invalid_min_runner_version:vv2.8.81");
    assert!(manager.get_installed("mismatch_bad").is_none());
    assert!(!state_dir.join("installed").join("mismatch_bad").exists());

    // 3. Local directory install rejects high/invalid min_runner_version and accepts compatible ones.
    let write_local = |id: &str, min_ver: &str| -> String {
        let src = dir.path().join(format!("local_{id}"));
        fs::create_dir_all(&src).unwrap();
        fs::write(src.join("adapter.mjs"), "console.log('ok');\n").unwrap();
        fs::write(
            src.join("plugin.json"),
            serde_json::to_vec_pretty(&serde_json::json!({
                "schema_version": 1,
                "id": id,
                "name": id,
                "version": "1.0.0",
                "min_runner_version": min_ver,
                "runtime": { "protocol": "acp", "command": "node", "args": ["adapter.mjs"] }
            }))
            .unwrap(),
        )
        .unwrap();
        src.to_string_lossy().to_string()
    };

    let local_too_new = write_local("local_new", "99.0.0");
    let err = manager
        .install_plugin("local_new", Some(&local_too_new), false)
        .unwrap_err();
    assert!(err.starts_with("runner_version_too_old:"), "got: {err}");
    assert!(manager.get_installed("local_new").is_none());

    let local_invalid = write_local("local_bad", "1.2");
    let err = manager
        .install_plugin("local_bad", Some(&local_invalid), false)
        .unwrap_err();
    assert_eq!(err, "invalid_min_runner_version:1.2");
    assert!(manager.get_installed("local_bad").is_none());

    let local_ok = write_local("local_ok", env!("CARGO_PKG_VERSION"));
    let rec = manager
        .install_plugin("local_ok", Some(&local_ok), false)
        .unwrap();
    assert_eq!(rec.id, "local_ok");
    assert!(manager.get_installed("local_ok").is_some());

    let local_v_ok = write_local("local_v_ok", &format!("v{}", env!("CARGO_PKG_VERSION")));
    let rec = manager
        .install_plugin("local_v_ok", Some(&local_v_ok), false)
        .unwrap();
    assert_eq!(rec.id, "local_v_ok");
    assert!(manager.get_installed("local_v_ok").is_some());
}
