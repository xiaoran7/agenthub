use super::*;

#[test]
fn local_set_registry_url_enforces_trusted_origins_by_default_and_allows_opt_in() {
    let _env_lock = PLUGIN_ENV_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let _no_insecure = EnvVarGuard::set("AGENTHUB_ALLOW_INSECURE_PLUGIN_REGISTRY", None);
    let _no_allowed = EnvVarGuard::set("AGENTHUB_ALLOWED_PLUGIN_REGISTRIES", None);

    let dir = tempfile::tempdir().unwrap();
    let local_reg = write_test_plugin_bundle(dir.path(), "local_trust", "ltrust_");
    let manager = PluginManager::with_dir(dir.path().join("state"));

    for untrusted in [
        "http://127.0.0.1:8080/registry.json",
        "https://evil.example/registry.json",
        "file:///tmp/registry.json",
        local_reg.as_str(),
    ] {
        assert_eq!(
            manager.set_registry_url(Some(untrusted)).unwrap_err(),
            "untrusted_remote_registry_origin",
            "expected local set_registry_url to reject untrusted source: {untrusted}"
        );
    }

    // Resetting to the default official registry remains allowed without env opt-in.
    assert_eq!(
        manager.set_registry_url(None).unwrap(),
        DEFAULT_PLUGIN_REGISTRY_URL
    );

    // Explicit opt-in enables local paths, file://, and http:// registries for development.
    let _allow_insecure = EnvVarGuard::set("AGENTHUB_ALLOW_INSECURE_PLUGIN_REGISTRY", Some("1"));
    assert_eq!(
        manager.set_registry_url(Some(&local_reg)).unwrap(),
        local_reg
    );
    assert_eq!(
        manager
            .set_registry_url(Some("http://127.0.0.1:8080/registry.json"))
            .unwrap(),
        "http://127.0.0.1:8080/registry.json"
    );
    assert_eq!(
        manager
            .set_registry_url(Some("file:///tmp/registry.json"))
            .unwrap(),
        "file:///tmp/registry.json"
    );
}

#[test]
fn read_icon_rejects_symlinks_outside_install_dir_and_disabled_plugins() {
    let dir = tempfile::tempdir().unwrap();
    let manager = PluginManager::with_dir(dir.path().join("state"));
    let src = dir.path().join("icon_src");
    fs::create_dir_all(&src).unwrap();
    fs::write(src.join("adapter.mjs"), "console.log('icon');\n").unwrap();
    fs::write(
        src.join("icon.svg"),
        r#"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><rect width="16" height="16"/></svg>"#,
    )
    .unwrap();
    fs::write(
        src.join("plugin.json"),
        serde_json::to_vec_pretty(&serde_json::json!({
            "schema_version": 1,
            "id": "icon_sec",
            "name": "Icon Sec",
            "version": "1.0.0",
            "icon": "icon.svg",
            "runtime": { "protocol": "acp", "command": "node", "args": ["adapter.mjs"] }
        }))
        .unwrap(),
    )
    .unwrap();

    // Installed disabled: read_icon must deny until explicitly enabled.
    let rec = manager
        .install_plugin("icon_sec", Some(src.to_str().unwrap()), false)
        .unwrap();
    assert!(!rec.enabled);
    assert!(manager.read_icon("icon_sec").is_none());
    assert!(manager.read_icon("../icon_sec").is_none());
    assert!(manager.read_icon("codex").is_none());

    // Once enabled, valid in-tree icon is served.
    manager.toggle_plugin("icon_sec", Some(true)).unwrap();
    let (bytes, mime) = manager.read_icon("icon_sec").expect("enabled icon");
    assert_eq!(mime, "image/svg+xml");
    assert!(String::from_utf8_lossy(&bytes).contains("<svg"));

    // Disabling again stops serving the icon.
    manager.toggle_plugin("icon_sec", Some(false)).unwrap();
    assert!(manager.read_icon("icon_sec").is_none());

    #[cfg(unix)]
    {
        manager.toggle_plugin("icon_sec", Some(true)).unwrap();
        let outside_dir = dir.path().join("outside");
        fs::create_dir_all(&outside_dir).unwrap();
        let secret_icon = outside_dir.join("secret.svg");
        fs::write(
            &secret_icon,
            r#"<svg xmlns="http://www.w3.org/2000/svg"><text>SECRET</text></svg>"#,
        )
        .unwrap();

        // Direct file symlink inside install_dir must be rejected.
        let installed_icon = Path::new(&rec.install_dir).join("icon.svg");
        fs::remove_file(&installed_icon).unwrap();
        std::os::unix::fs::symlink(&secret_icon, &installed_icon).unwrap();
        assert!(
            manager.read_icon("icon_sec").is_none(),
            "direct symlink icon must be rejected"
        );

        // Symlinked subdirectory escaping install_dir must also be rejected via canonicalize.
        let store = PluginStore::new(dir.path().join("state"));
        let symlinked_subdir = Path::new(&rec.install_dir).join("assets");
        std::os::unix::fs::symlink(&outside_dir, &symlinked_subdir).unwrap();
        let mut subdir_rec = rec.clone();
        subdir_rec.enabled = true;
        subdir_rec.manifest.icon = Some("assets/secret.svg".into());
        assert!(
            store.read_icon(&subdir_rec).is_none(),
            "symlinked parent directory escaping install_dir must be rejected"
        );
    }
}

#[test]
fn runtime_entrypoint_rejects_symlinks_and_escaping_subdirs() {
    let _env_lock = PLUGIN_ENV_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let _allow_native = EnvVarGuard::set("AGENTHUB_ALLOW_NATIVE_PLUGINS", Some("1"));

    let dir = tempfile::tempdir().unwrap();
    let install_dir = dir.path().join("plugin_install");
    let nested_dir = install_dir.join("nested");
    fs::create_dir_all(&nested_dir).unwrap();
    fs::write(install_dir.join("adapter.mjs"), "export {};\n").unwrap();
    fs::write(nested_dir.join("adapter.mjs"), "export {};\n").unwrap();
    fs::write(nested_dir.join("run.sh"), "#!/bin/sh\n").unwrap();
    fs::create_dir_all(install_dir.join("dir_entry.mjs")).unwrap();

    let make_manifest = |command: &str, args: Vec<&str>| PluginManifest {
        schema_version: 1,
        id: "contain_test".into(),
        name: "Contain Test".into(),
        display_name: None,
        version: "1.0.0".into(),
        category: "agent".into(),
        description: String::new(),
        author: None,
        license: None,
        homepage: None,
        min_runner_version: None,
        session_prefix: Some("ctst_".into()),
        session_prefixes: vec![],
        icon: None,
        aliases: vec![],
        capabilities: PluginCapabilities::default(),
        runtime: PluginRuntimeSpec {
            protocol: "acp".into(),
            command: command.into(),
            args: args.into_iter().map(str::to_string).collect(),
            binary_hints: vec![],
            env: Default::default(),
        },
    };

    let canon_root = dunce::canonicalize(&install_dir).unwrap();

    // Regular Node and native entrypoints inside install_dir succeed and resolve canonically.
    let node_manifest = make_manifest("node", vec!["nested/adapter.mjs", "--verbose"]);
    assert!(installer::validate_runtime_spec(&node_manifest.runtime, &install_dir).is_ok());
    let (_, resolved_args) =
        runtime::resolve_runtime_command(&node_manifest, &install_dir).unwrap();
    assert_eq!(
        PathBuf::from(&resolved_args[0]),
        canon_root.join("nested").join("adapter.mjs")
    );
    assert_eq!(resolved_args[1], "--verbose");

    let native_manifest = make_manifest("nested/run.sh", vec!["--flag"]);
    assert!(installer::validate_runtime_spec(&native_manifest.runtime, &install_dir).is_ok());
    let (resolved_bin, native_args) =
        runtime::resolve_runtime_command(&native_manifest, &install_dir).unwrap();
    assert_eq!(resolved_bin, canon_root.join("nested").join("run.sh"));
    assert_eq!(native_args, vec!["--flag"]);

    // Non-file directory entrypoint must be rejected.
    let dir_manifest = make_manifest("node", vec!["dir_entry.mjs"]);
    assert_eq!(
        installer::validate_runtime_spec(&dir_manifest.runtime, &install_dir).unwrap_err(),
        "missing_plugin_entrypoint:dir_entry.mjs"
    );
    assert_eq!(
        runtime::resolve_runtime_command(&dir_manifest, &install_dir).unwrap_err(),
        "missing_plugin_entrypoint:dir_entry.mjs"
    );

    #[cfg(unix)]
    {
        let outside_dir = dir.path().join("outside");
        fs::create_dir_all(&outside_dir).unwrap();
        let outside_js = outside_dir.join("escape.mjs");
        let outside_sh = outside_dir.join("escape.sh");
        fs::write(&outside_js, "export {};\n").unwrap();
        fs::write(&outside_sh, "#!/bin/sh\n").unwrap();

        // Direct symlinked Node and native entrypoints must be rejected.
        std::os::unix::fs::symlink(&outside_js, install_dir.join("link.mjs")).unwrap();
        std::os::unix::fs::symlink(&outside_sh, install_dir.join("link.sh")).unwrap();

        let sym_node = make_manifest("node", vec!["link.mjs"]);
        assert_eq!(
            installer::validate_runtime_spec(&sym_node.runtime, &install_dir).unwrap_err(),
            "missing_plugin_entrypoint:link.mjs"
        );
        assert_eq!(
            runtime::resolve_runtime_command(&sym_node, &install_dir).unwrap_err(),
            "missing_plugin_entrypoint:link.mjs"
        );

        let sym_native = make_manifest("link.sh", vec![]);
        assert_eq!(
            installer::validate_runtime_spec(&sym_native.runtime, &install_dir).unwrap_err(),
            "forbidden_runtime_command:link.sh"
        );
        assert_eq!(
            runtime::resolve_runtime_command(&sym_native, &install_dir).unwrap_err(),
            "forbidden_runtime_command:link.sh"
        );

        // Symlinked subdirectory escaping install_dir must be rejected for both Node and native.
        std::os::unix::fs::symlink(&outside_dir, install_dir.join("escape_sub")).unwrap();

        let subdir_node = make_manifest("node", vec!["escape_sub/escape.mjs"]);
        assert_eq!(
            installer::validate_runtime_spec(&subdir_node.runtime, &install_dir).unwrap_err(),
            "missing_plugin_entrypoint:escape_sub/escape.mjs"
        );
        assert_eq!(
            runtime::resolve_runtime_command(&subdir_node, &install_dir).unwrap_err(),
            "missing_plugin_entrypoint:escape_sub/escape.mjs"
        );

        let subdir_native = make_manifest("escape_sub/escape.sh", vec![]);
        assert_eq!(
            installer::validate_runtime_spec(&subdir_native.runtime, &install_dir).unwrap_err(),
            "forbidden_runtime_command:escape_sub/escape.sh"
        );
        assert_eq!(
            runtime::resolve_runtime_command(&subdir_native, &install_dir).unwrap_err(),
            "forbidden_runtime_command:escape_sub/escape.sh"
        );
    }
}
