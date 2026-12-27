use super::*;

#[test]
fn remote_install_forwards_enabled_and_preserves_disabled_state_on_reinstall() {
    let _env_lock = PLUGIN_ENV_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let _registry = EnvVarGuard::set("AGENTHUB_ALLOW_INSECURE_PLUGIN_REGISTRY", Some("1"));
    let dir = tempfile::tempdir().unwrap();
    let reg_path = write_test_plugin_bundle(dir.path(), "remote_acp", "remt_");
    let manager = PluginManager::with_dir(dir.path().join("state"));
    manager.set_registry_url(Some(&reg_path)).unwrap();

    // 1. Explicit enabled: Some(false) installs disabled without live probing or exposing the plugin.
    let disabled_outcome = manager.handle_remote_command_with_policy(
        &RemotePluginCommand {
            request_id: Some("req-install-disabled".into()),
            action: "install".into(),
            plugin_id: Some("remote_acp".into()),
            enabled: Some(false),
            source_url: None,
            registry_url: None,
        },
        false,
    );
    assert!(
        disabled_outcome.ok,
        "unexpected error: {:?}",
        disabled_outcome.error
    );
    let rec = manager.get_installed("remote_acp").expect("installed");
    assert!(!rec.enabled);
    assert_eq!(rec.runtime_status, "disabled");
    assert!(manager.list_installed_enabled().is_empty());
    let view = disabled_outcome
        .plugins
        .iter()
        .find(|p| p.id == "remote_acp")
        .expect("plugin view");
    assert!(view.installed);
    assert!(!view.enabled);
    assert_eq!(view.runtime_status, "disabled");
    assert_eq!(view.available, None);

    // 2. Reinstalling a disabled plugin with enabled: None preserves disabled state and skips live probe.
    let reinstall_disabled = manager.handle_remote_command_with_policy(
        &RemotePluginCommand {
            request_id: Some("req-reinstall-disabled".into()),
            action: "install".into(),
            plugin_id: Some("remote_acp".into()),
            enabled: None,
            source_url: None,
            registry_url: None,
        },
        false,
    );
    assert!(reinstall_disabled.ok);
    let rec = manager.get_installed("remote_acp").expect("installed");
    assert!(!rec.enabled);
    assert_eq!(rec.runtime_status, "disabled");
    assert!(manager.list_installed_enabled().is_empty());
    let view = reinstall_disabled
        .plugins
        .iter()
        .find(|p| p.id == "remote_acp")
        .expect("plugin view");
    assert!(!view.enabled);
    assert_eq!(view.runtime_status, "disabled");
    assert_eq!(view.available, None);

    // 3. Explicit enabled: Some(true) enables immediately and probes live.
    let enabled_outcome = manager.handle_remote_command_with_policy(
        &RemotePluginCommand {
            request_id: Some("req-install-enabled".into()),
            action: "install".into(),
            plugin_id: Some("remote_acp".into()),
            enabled: Some(true),
            source_url: None,
            registry_url: None,
        },
        false,
    );
    assert!(enabled_outcome.ok);
    let rec = manager.get_installed("remote_acp").expect("installed");
    assert!(rec.enabled);
    assert_eq!(rec.runtime_status, "ready");
    assert_eq!(manager.list_installed_enabled().len(), 1);
    let view = enabled_outcome
        .plugins
        .iter()
        .find(|p| p.id == "remote_acp")
        .expect("plugin view");
    assert!(view.enabled);
    assert_eq!(view.runtime_status, "ready");
    assert_eq!(view.available, Some(true));

    // 4. Reinstalling an enabled plugin with enabled: None preserves enabled state and probes live.
    let reinstall_enabled = manager.handle_remote_command_with_policy(
        &RemotePluginCommand {
            request_id: Some("req-reinstall-enabled".into()),
            action: "install".into(),
            plugin_id: Some("remote_acp".into()),
            enabled: None,
            source_url: None,
            registry_url: None,
        },
        false,
    );
    assert!(reinstall_enabled.ok);
    assert!(manager.is_plugin_enabled("remote_acp"));
    let view = reinstall_enabled
        .plugins
        .iter()
        .find(|p| p.id == "remote_acp")
        .expect("plugin view");
    assert!(view.enabled);
    assert_eq!(view.available, Some(true));

    // 5. First-time remote install with enabled: None defaults to disabled.
    manager.uninstall_plugin("remote_acp").unwrap();
    let first_none_outcome = manager.handle_remote_command_with_policy(
        &RemotePluginCommand {
            request_id: Some("req-first-none".into()),
            action: "install".into(),
            plugin_id: Some("remote_acp".into()),
            enabled: None,
            source_url: None,
            registry_url: None,
        },
        false,
    );
    assert!(first_none_outcome.ok);
    let rec = manager.get_installed("remote_acp").expect("installed");
    assert!(!rec.enabled);
    assert_eq!(rec.runtime_status, "disabled");
    assert!(manager.list_installed_enabled().is_empty());
}

#[test]
fn local_install_with_option_defaults_enabled_on_first_install_and_preserves_state_on_reinstall() {
    let _env_lock = PLUGIN_ENV_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let _registry = EnvVarGuard::set("AGENTHUB_ALLOW_INSECURE_PLUGIN_REGISTRY", Some("1"));
    let dir = tempfile::tempdir().unwrap();
    let reg_path = write_test_plugin_bundle(dir.path(), "local_opt", "lopt_");
    let manager = PluginManager::with_dir(dir.path().join("state"));
    manager.set_registry_url(Some(&reg_path)).unwrap();

    // First install with None defaults to enabled (local HTTP route compatibility).
    let first = manager
        .install_plugin_with_option("local_opt", None, None)
        .unwrap();
    assert!(first.enabled);
    assert_eq!(first.runtime_status, "ready");

    // Disable, then reinstall with None -> preserves disabled state.
    manager.toggle_plugin("local_opt", Some(false)).unwrap();
    let reinstalled = manager
        .install_plugin_with_option("local_opt", None, None)
        .unwrap();
    assert!(!reinstalled.enabled);
    assert_eq!(reinstalled.runtime_status, "disabled");
    assert!(manager.list_installed_enabled().is_empty());

    // Tampered reinstall fails without altering existing disabled state or metadata cache.
    let adapter_path = dir
        .path()
        .join("repo")
        .join("plugins")
        .join("local_opt")
        .join("adapter.mjs");
    let mut tampered = fs::read(&adapter_path).unwrap();
    tampered[0] = if tampered[0] == b' ' { b'\n' } else { b' ' };
    fs::write(&adapter_path, tampered).unwrap();
    let err = manager
        .install_plugin_with_option("local_opt", None, Some(true))
        .unwrap_err();
    assert!(err.contains("plugin_sha256_mismatch"), "got: {err}");
    let unchanged = manager.get_installed("local_opt").expect("still installed");
    assert_eq!(unchanged.installed_at, reinstalled.installed_at);
    assert!(!unchanged.enabled);
    assert_eq!(unchanged.runtime_status, "disabled");
    assert!(cached_plugin_metadata(&unchanged).is_none());
}
