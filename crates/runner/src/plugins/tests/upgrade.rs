use super::*;

#[test]
fn remote_upgrade_preserves_disabled_state_for_disabled_plugin() {
    let _env_lock = PLUGIN_ENV_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let _registry = EnvVarGuard::set("AGENTHUB_ALLOW_INSECURE_PLUGIN_REGISTRY", Some("1"));
    use sha2::{Digest, Sha256};

    let sha = |bytes: &[u8]| -> String {
        let mut h = Sha256::new();
        h.update(bytes);
        hex::encode(h.finalize())
    };

    let dir = tempfile::tempdir().unwrap();
    let repo_dir = dir.path().join("repo");
    let plugin_dir = repo_dir.join("plugins").join("upgrade_disabled");
    fs::create_dir_all(&plugin_dir).unwrap();
    let reg_path = repo_dir.join("registry.json");

    let write_version = |version: &str| {
        let adapter_bytes = transaction::working_acp_adapter_script(version).into_bytes();
        let manifest_bytes = serde_json::to_vec_pretty(&serde_json::json!({
            "schema_version": 1,
            "id": "upgrade_disabled",
            "name": "Upgrade Disabled",
            "version": version,
            "category": "agent",
            "session_prefix": "upgd_",
            "runtime": { "protocol": "acp", "command": "node", "args": ["adapter.mjs"] }
        }))
        .unwrap();
        fs::write(plugin_dir.join("plugin.json"), &manifest_bytes).unwrap();
        fs::write(plugin_dir.join("adapter.mjs"), &adapter_bytes).unwrap();
        let registry_bytes = serde_json::to_vec_pretty(&serde_json::json!({
            "schema_version": 1,
            "plugins": [{
                "id": "upgrade_disabled",
                "name": "Upgrade Disabled",
                "version": version,
                "category": "agent",
                "session_prefix": "upgd_",
                "files": [
                    {
                        "path": "plugin.json",
                        "url": "plugins/upgrade_disabled/plugin.json",
                        "sha256": sha(&manifest_bytes),
                        "size": manifest_bytes.len()
                    },
                    {
                        "path": "adapter.mjs",
                        "url": "plugins/upgrade_disabled/adapter.mjs",
                        "sha256": sha(&adapter_bytes),
                        "size": adapter_bytes.len()
                    }
                ]
            }]
        }))
        .unwrap();
        fs::write(&reg_path, registry_bytes).unwrap();
    };

    write_version("1.0.0");
    let state_dir = dir.path().join("state");
    let manager = PluginManager::with_dir(state_dir.clone());
    manager
        .set_registry_url(Some(&reg_path.to_string_lossy()))
        .unwrap();

    // 1. Fresh install with enable_after = None defaults to enabled = true.
    let fresh = manager
        .install_plugin_with_option("upgrade_disabled", None, None)
        .unwrap();
    assert!(fresh.enabled);
    assert_eq!(fresh.version, "1.0.0");
    assert_eq!(fresh.runtime_status, "ready");

    // 2. User disables the plugin via remote toggle command.
    let disabled = manager.handle_remote_command(&RemotePluginCommand {
        request_id: Some("req-disable".into()),
        action: "toggle".into(),
        plugin_id: Some("upgrade_disabled".into()),
        enabled: Some(false),
        source_url: None,
        registry_url: None,
    });
    assert!(disabled.ok);
    assert!(!manager.is_plugin_enabled("upgrade_disabled"));

    // 3. Registry updates to 2.0.0; upgrade with enable_after = None must keep it disabled.
    write_version("2.0.0");
    let upgraded = manager
        .install_plugin_with_option("upgrade_disabled", None, None)
        .unwrap();
    assert_eq!(upgraded.version, "2.0.0");
    assert!(
        !upgraded.enabled,
        "upgrading a disabled plugin must not re-enable it"
    );
    assert_eq!(upgraded.runtime_status, "disabled");

    // Verify remote view & persisted state across reload both stay disabled at 2.0.0.
    let list_outcome = manager.handle_remote_command(&RemotePluginCommand {
        request_id: Some("req-list".into()),
        action: "list".into(),
        plugin_id: None,
        enabled: None,
        source_url: None,
        registry_url: None,
    });
    assert!(list_outcome.ok);
    let upgraded_view = list_outcome
        .plugins
        .iter()
        .find(|p| p.id == "upgrade_disabled")
        .unwrap();
    assert!(upgraded_view.installed);
    assert_eq!(upgraded_view.installed_version.as_deref(), Some("2.0.0"));
    assert_eq!(upgraded_view.version, "2.0.0");
    assert!(!upgraded_view.enabled);
    assert_eq!(upgraded_view.runtime_status, "disabled");

    let reloaded = PluginManager::with_dir(state_dir);
    let persisted = reloaded.get_installed("upgrade_disabled").unwrap();
    assert_eq!(persisted.version, "2.0.0");
    assert!(!persisted.enabled);
    assert_eq!(persisted.runtime_status, "disabled");

    // 4. Re-enabling and upgrading to 3.0.0 with enable_after = None preserves enabled = true.
    reloaded
        .toggle_plugin("upgrade_disabled", Some(true))
        .unwrap();
    write_version("3.0.0");
    let upgraded_enabled = reloaded
        .install_plugin_with_option("upgrade_disabled", None, None)
        .unwrap();
    assert_eq!(upgraded_enabled.version, "3.0.0");
    assert!(upgraded_enabled.enabled);

    // 5. Explicit enable_after = Some(false) is respected on upgrade.
    write_version("4.0.0");
    let upgraded_explicit_disabled = reloaded
        .install_plugin_with_option("upgrade_disabled", None, Some(false))
        .unwrap();
    assert_eq!(upgraded_explicit_disabled.version, "4.0.0");
    assert!(!upgraded_explicit_disabled.enabled);
    assert_eq!(upgraded_explicit_disabled.runtime_status, "disabled");
}
