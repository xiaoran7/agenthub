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
    let _env_lock = PLUGIN_ENV_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let _allow_insecure = EnvVarGuard::set("AGENTHUB_ALLOW_INSECURE_PLUGIN_REGISTRY", Some("1"));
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
fn runtime_entrypoint_rejects_symlinks_and_escaping_subdirs_for_node_and_native() {
    let _env_lock = PLUGIN_ENV_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let _allow_native = EnvVarGuard::set("AGENTHUB_ALLOW_NATIVE_PLUGINS", Some("1"));

    let dir = tempfile::tempdir().unwrap();
    let install_dir = dir.path().join("install_root");
    let nested_dir = install_dir.join("nested");
    let bin_dir = install_dir.join("bin");
    fs::create_dir_all(&nested_dir).unwrap();
    fs::create_dir_all(&bin_dir).unwrap();

    let node_entry = install_dir.join("adapter.mjs");
    let nested_node_entry = nested_dir.join("adapter.mjs");
    let native_entry = bin_dir.join("native_runner");
    fs::write(&node_entry, "console.log('node');\n").unwrap();
    fs::write(&nested_node_entry, "console.log('nested');\n").unwrap();
    fs::write(&native_entry, "#!/bin/sh\n").unwrap();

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

    // Regular files inside install_dir validate and resolve to canonical paths.
    let valid_node = make_manifest("node", vec!["nested/adapter.mjs", "--stdio"]);
    installer::validate_runtime_spec(&valid_node.runtime, &install_dir).unwrap();
    let (_, resolved_args) = runtime::resolve_runtime_command(&valid_node, &install_dir).unwrap();
    let expected_node = dunce::simplified(&fs::canonicalize(&nested_node_entry).unwrap())
        .to_string_lossy()
        .to_string();
    assert_eq!(resolved_args[0], expected_node);
    assert_eq!(resolved_args[1], "--stdio");

    let valid_native = make_manifest("bin/native_runner", vec!["--flag"]);
    installer::validate_runtime_spec(&valid_native.runtime, &install_dir).unwrap();
    let (resolved_program, resolved_native_args) =
        runtime::resolve_runtime_command(&valid_native, &install_dir).unwrap();
    assert_eq!(
        resolved_program,
        dunce::simplified(&fs::canonicalize(&native_entry).unwrap()).to_path_buf()
    );
    assert_eq!(resolved_native_args, vec!["--flag"]);

    // Directory masquerading as a .mjs entrypoint must be rejected.
    fs::create_dir_all(install_dir.join("dir_entry.mjs")).unwrap();
    let dir_node = make_manifest("node", vec!["dir_entry.mjs"]);
    assert_eq!(
        installer::validate_runtime_spec(&dir_node.runtime, &install_dir).unwrap_err(),
        "missing_plugin_entrypoint:dir_entry.mjs"
    );
    assert_eq!(
        runtime::resolve_runtime_command(&dir_node, &install_dir).unwrap_err(),
        "missing_plugin_entrypoint:dir_entry.mjs"
    );

    #[cfg(unix)]
    {
        let outside_dir = dir.path().join("outside");
        fs::create_dir_all(&outside_dir).unwrap();
        let outside_node = outside_dir.join("escape.mjs");
        let outside_native = outside_dir.join("escape_bin");
        fs::write(&outside_node, "console.log('escape');\n").unwrap();
        fs::write(&outside_native, "#!/bin/sh\n").unwrap();

        // Direct symlinked Node entrypoint (pointing outside or inside) must be rejected.
        std::os::unix::fs::symlink(&outside_node, install_dir.join("sym_outside.mjs")).unwrap();
        std::os::unix::fs::symlink(&node_entry, install_dir.join("sym_inside.mjs")).unwrap();
        for rel in ["sym_outside.mjs", "sym_inside.mjs"] {
            let manifest = make_manifest("node", vec![rel]);
            let expected = format!("unsafe_plugin_entrypoint_symlink:{rel}");
            assert_eq!(
                installer::validate_runtime_spec(&manifest.runtime, &install_dir).unwrap_err(),
                expected
            );
            assert_eq!(
                runtime::resolve_runtime_command(&manifest, &install_dir).unwrap_err(),
                expected
            );
        }

        // Direct symlinked native entrypoint must be rejected.
        std::os::unix::fs::symlink(&outside_native, install_dir.join("sym_native")).unwrap();
        let sym_native_manifest = make_manifest("sym_native", vec![]);
        assert_eq!(
            installer::validate_runtime_spec(&sym_native_manifest.runtime, &install_dir)
                .unwrap_err(),
            "unsafe_plugin_entrypoint_symlink:sym_native"
        );
        assert_eq!(
            runtime::resolve_runtime_command(&sym_native_manifest, &install_dir).unwrap_err(),
            "unsafe_plugin_entrypoint_symlink:sym_native"
        );

        // Symlinked subdirectory escaping install_dir must be rejected for both Node and native.
        std::os::unix::fs::symlink(&outside_dir, install_dir.join("linked_sub")).unwrap();
        let escape_node_manifest = make_manifest("node", vec!["linked_sub/escape.mjs"]);
        assert_eq!(
            installer::validate_runtime_spec(&escape_node_manifest.runtime, &install_dir)
                .unwrap_err(),
            "unsafe_plugin_entrypoint_escape:linked_sub/escape.mjs"
        );
        assert_eq!(
            runtime::resolve_runtime_command(&escape_node_manifest, &install_dir).unwrap_err(),
            "unsafe_plugin_entrypoint_escape:linked_sub/escape.mjs"
        );

        let escape_native_manifest = make_manifest("linked_sub/escape_bin", vec![]);
        assert_eq!(
            installer::validate_runtime_spec(&escape_native_manifest.runtime, &install_dir)
                .unwrap_err(),
            "unsafe_plugin_entrypoint_escape:linked_sub/escape_bin"
        );
        assert_eq!(
            runtime::resolve_runtime_command(&escape_native_manifest, &install_dir).unwrap_err(),
            "unsafe_plugin_entrypoint_escape:linked_sub/escape_bin"
        );
    }
}

#[test]
fn local_refresh_view_and_install_reject_untrusted_env_and_saved_registries_and_stale_cache() {
    let _env_lock = PLUGIN_ENV_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let _no_allowed = EnvVarGuard::set("AGENTHUB_ALLOWED_PLUGIN_REGISTRIES", None);
    let _no_reg_env = EnvVarGuard::set("AGENTHUB_PLUGIN_REGISTRY_URL", None);

    let dir = tempfile::tempdir().unwrap();
    let local_reg = write_test_plugin_bundle(dir.path(), "env_untrusted", "envu_");
    let manager = PluginManager::with_dir(dir.path().join("state"));

    // Populate saved state.registry_url and registry-cache.json while insecure mode is enabled.
    {
        let _allow_insecure =
            EnvVarGuard::set("AGENTHUB_ALLOW_INSECURE_PLUGIN_REGISTRY", Some("1"));
        assert_eq!(
            manager.set_registry_url(Some(&local_reg)).unwrap(),
            local_reg
        );
        let (views, _, err) = manager.list_plugins_view(true);
        assert!(err.is_none(), "expected opt-in refresh to succeed: {err:?}");
        assert_eq!(views.len(), 1);
    }

    // With insecure opt-in disabled, saved untrusted registry URL must be rejected without serving cached entries.
    let _no_insecure = EnvVarGuard::set("AGENTHUB_ALLOW_INSECURE_PLUGIN_REGISTRY", None);
    assert_eq!(
        manager.refresh_registry().unwrap_err(),
        "untrusted_remote_registry_origin"
    );
    for force_refresh in [false, true] {
        let (views, reg_url, err) = manager.list_plugins_view(force_refresh);
        assert_eq!(reg_url, local_reg);
        assert_eq!(err.as_deref(), Some("untrusted_remote_registry_origin"));
        assert!(
            views.is_empty(),
            "untrusted cached catalog entries must not be served (force_refresh={force_refresh})"
        );
    }
    assert_eq!(
        manager
            .install_plugin("env_untrusted", None, false)
            .unwrap_err(),
        "untrusted_remote_registry_origin"
    );

    // Reset saved URL to official default, then override with untrusted env registry URLs.
    assert_eq!(
        manager.set_registry_url(None).unwrap(),
        DEFAULT_PLUGIN_REGISTRY_URL
    );
    for untrusted_env in ["https://evil.example/registry.json", local_reg.as_str()] {
        let _env_reg = EnvVarGuard::set("AGENTHUB_PLUGIN_REGISTRY_URL", Some(untrusted_env));
        assert_eq!(
            manager.refresh_registry().unwrap_err(),
            "untrusted_remote_registry_origin"
        );
        let (views, reg_url, err) = manager.list_plugins_view(false);
        assert_eq!(reg_url, untrusted_env);
        assert_eq!(err.as_deref(), Some("untrusted_remote_registry_origin"));
        assert!(views.is_empty());
        assert_eq!(
            manager
                .install_plugin("env_untrusted", None, false)
                .unwrap_err(),
            "untrusted_remote_registry_origin"
        );
    }

    // Explicit opt-in re-enables local registry refresh, view, and install.
    let _allow_insecure = EnvVarGuard::set("AGENTHUB_ALLOW_INSECURE_PLUGIN_REGISTRY", Some("1"));
    let _env_reg = EnvVarGuard::set("AGENTHUB_PLUGIN_REGISTRY_URL", Some(&local_reg));
    let (doc, fetched_url) = manager.refresh_registry().unwrap();
    assert_eq!(fetched_url, local_reg);
    assert_eq!(doc.plugins.len(), 1);
    let (views, _, err) = manager.list_plugins_view(true);
    assert!(err.is_none());
    assert_eq!(views.len(), 1);
    let rec = manager
        .install_plugin("env_untrusted", None, false)
        .unwrap();
    assert_eq!(rec.id, "env_untrusted");
}

#[test]
fn stage_from_registry_with_policy_enforces_origin_and_child_trust_by_default() {
    let _env_lock = PLUGIN_ENV_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let _no_insecure = EnvVarGuard::set("AGENTHUB_ALLOW_INSECURE_PLUGIN_REGISTRY", None);
    let _no_allowed = EnvVarGuard::set("AGENTHUB_ALLOWED_PLUGIN_REGISTRIES", None);

    let dir = tempfile::tempdir().unwrap();
    let local_reg = write_test_plugin_bundle(dir.path(), "stage_trust", "stgt_");
    let local_doc: RegistryDocument =
        serde_json::from_slice(&fs::read(&local_reg).unwrap()).unwrap();
    let local_entry = &local_doc.plugins[0];
    let store = PluginStore::new(dir.path().join("store"));

    assert_eq!(
        installer::stage_from_registry_with_policy(
            &store,
            "https://evil.example/registry.json",
            local_entry,
            false,
        )
        .unwrap_err(),
        "untrusted_remote_registry_origin"
    );
    assert_eq!(
        installer::stage_from_registry_with_policy(&store, &local_reg, local_entry, false)
            .unwrap_err(),
        "untrusted_remote_registry_origin"
    );

    let mut evil_child_entry = local_entry.clone();
    evil_child_entry.files[1].url =
        "https://raw.githubusercontent.com/attacker/evil/main/adapter.mjs".into();
    let child_err = installer::stage_from_registry_with_policy(
        &store,
        DEFAULT_PLUGIN_REGISTRY_URL,
        &evil_child_entry,
        false,
    )
    .unwrap_err();
    assert_eq!(child_err, "untrusted_plugin_child_url:adapter.mjs");

    // Opt-in enables local registry staging for local policy, while remote policy still rejects it.
    let _allow_insecure = EnvVarGuard::set("AGENTHUB_ALLOW_INSECURE_PLUGIN_REGISTRY", Some("1"));
    let (_staging, manifest) =
        installer::stage_from_registry_with_policy(&store, &local_reg, local_entry, false).unwrap();
    assert_eq!(manifest.id, "stage_trust");
    assert_eq!(
        installer::stage_from_registry_with_policy(&store, &local_reg, local_entry, true)
            .unwrap_err(),
        "untrusted_remote_registry_origin"
    );
}

#[test]
fn local_source_url_install_requires_insecure_opt_in() {
    let _env_lock = PLUGIN_ENV_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let _no_insecure = EnvVarGuard::set("AGENTHUB_ALLOW_INSECURE_PLUGIN_REGISTRY", None);
    let _no_allowed = EnvVarGuard::set("AGENTHUB_ALLOWED_PLUGIN_REGISTRIES", None);

    let dir = tempfile::tempdir().unwrap();
    let src = dir.path().join("local_dir_src");
    fs::create_dir_all(&src).unwrap();
    fs::write(src.join("adapter.mjs"), "console.log('local');\n").unwrap();
    fs::write(
        src.join("plugin.json"),
        serde_json::to_vec_pretty(&serde_json::json!({
            "schema_version": 1,
            "id": "local_dir_plug",
            "name": "Local Dir Plug",
            "version": "1.0.0",
            "runtime": { "protocol": "acp", "command": "node", "args": ["adapter.mjs"] }
        }))
        .unwrap(),
    )
    .unwrap();

    let manager = PluginManager::with_dir(dir.path().join("state"));
    assert_eq!(
        manager
            .install_plugin("local_dir_plug", Some(src.to_str().unwrap()), false)
            .unwrap_err(),
        "untrusted_local_source_url"
    );
    assert_eq!(
        manager
            .install_plugin_with_option("local_dir_plug", Some(src.to_str().unwrap()), None)
            .unwrap_err(),
        "untrusted_local_source_url"
    );
    assert!(manager.get_installed("local_dir_plug").is_none());

    let _allow_insecure = EnvVarGuard::set("AGENTHUB_ALLOW_INSECURE_PLUGIN_REGISTRY", Some("1"));
    let rec = manager
        .install_plugin("local_dir_plug", Some(src.to_str().unwrap()), false)
        .unwrap();
    assert_eq!(rec.id, "local_dir_plug");
    assert!(!rec.enabled);
}
