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
