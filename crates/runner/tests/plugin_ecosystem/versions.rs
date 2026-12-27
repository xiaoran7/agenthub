use super::*;

#[test]
fn enforces_min_runner_version_across_registry_and_local_installs() {
    let _guard = ECOSYSTEM_TEST_LOCK
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    ensure_global_plugins_env();
    let tmp = tempfile::tempdir().unwrap();
    let state_dir = tmp.path().join("isolated-plugins");
    let repo_dir = tmp.path().join("registry-repo");
    std::fs::create_dir_all(&repo_dir).unwrap();

    let write_bundle = |plugin_id: &str, manifest_min: Option<&str>| -> (Vec<u8>, Vec<u8>) {
        let plug_dir = repo_dir.join("plugins").join(plugin_id);
        std::fs::create_dir_all(&plug_dir).unwrap();
        let mut manifest = json!({
            "schema_version": 1,
            "id": plugin_id,
            "name": format!("Plugin {plugin_id}"),
            "version": "1.0.0",
            "runtime": {
                "protocol": "acp",
                "command": "node",
                "args": ["adapter.mjs"]
            }
        });
        if let Some(min_v) = manifest_min {
            manifest["min_runner_version"] = json!(min_v);
        }
        let manifest_bytes = serde_json::to_vec_pretty(&manifest).unwrap();
        let adapter_bytes = b"console.log('ok');\n".to_vec();
        std::fs::write(plug_dir.join("plugin.json"), &manifest_bytes).unwrap();
        std::fs::write(plug_dir.join("adapter.mjs"), &adapter_bytes).unwrap();
        (manifest_bytes, adapter_bytes)
    };

    let (mismatch_manifest, mismatch_adapter) = write_bundle("mismatch_future", Some("v99.0.0"));
    let (compat_manifest, compat_adapter) = write_bundle(
        "compat_plug",
        Some(&format!("v{}-rc.1", env!("CARGO_PKG_VERSION"))),
    );

    let registry_doc = json!({
        "schema_version": 1,
        "plugins": [
            {
                "id": "registry_future",
                "name": "Registry Future",
                "version": "1.0.0",
                "min_runner_version": "99.0.0",
                "files": [
                    {
                        "path": "plugin.json",
                        "url": "plugins/registry_future/missing_file.json",
                        "sha256": "0".repeat(64),
                        "size": 10
                    }
                ]
            },
            {
                "id": "registry_invalid",
                "name": "Registry Invalid",
                "version": "1.0.0",
                "min_runner_version": "not-a-semver",
                "files": [
                    {
                        "path": "plugin.json",
                        "url": "plugins/registry_invalid/missing_file.json",
                        "sha256": "0".repeat(64),
                        "size": 10
                    }
                ]
            },
            {
                "id": "mismatch_future",
                "name": "Mismatch Future",
                "version": "1.0.0",
                "files": [
                    {
                        "path": "plugin.json",
                        "url": "plugins/mismatch_future/plugin.json",
                        "sha256": sha256_hex(&mismatch_manifest),
                        "size": mismatch_manifest.len()
                    },
                    {
                        "path": "adapter.mjs",
                        "url": "plugins/mismatch_future/adapter.mjs",
                        "sha256": sha256_hex(&mismatch_adapter),
                        "size": mismatch_adapter.len()
                    }
                ]
            },
            {
                "id": "compat_plug",
                "name": "Compatible Plugin",
                "version": "1.0.0",
                "min_runner_version": format!("{}-rc.1", env!("CARGO_PKG_VERSION")),
                "files": [
                    {
                        "path": "plugin.json",
                        "url": "plugins/compat_plug/plugin.json",
                        "sha256": sha256_hex(&compat_manifest),
                        "size": compat_manifest.len()
                    },
                    {
                        "path": "adapter.mjs",
                        "url": "plugins/compat_plug/adapter.mjs",
                        "sha256": sha256_hex(&compat_adapter),
                        "size": compat_adapter.len()
                    }
                ]
            }
        ]
    });
    let reg_path = repo_dir.join("registry.json");
    std::fs::write(&reg_path, serde_json::to_vec_pretty(&registry_doc).unwrap()).unwrap();

    let manager = plugins::PluginManager::with_dir(state_dir.clone());
    manager
        .set_registry_url(Some(reg_path.to_str().unwrap()))
        .unwrap();

    // 1. Registry fail-fast rejects before attempting to read missing files.
    let err = manager
        .install_plugin("registry_future", None, false)
        .unwrap_err();
    assert_eq!(
        err,
        format!(
            "runner_version_too_old: requires >= 99.0.0, current {}",
            env!("CARGO_PKG_VERSION")
        )
    );
    let err = manager
        .install_plugin("registry_invalid", None, false)
        .unwrap_err();
    assert_eq!(err, "invalid_min_runner_version:not-a-semver");

    // 2. Registry entry omits min_runner_version while plugin.json requires 99.0.0.
    let err = manager
        .install_plugin("mismatch_future", None, false)
        .unwrap_err();
    assert_eq!(
        err,
        format!(
            "runner_version_too_old: requires >= 99.0.0, current {}",
            env!("CARGO_PKG_VERSION")
        )
    );

    // 3. Local directory install rejects high min_runner_version.
    let mismatch_dir = repo_dir.join("plugins").join("mismatch_future");
    let err = manager
        .install_plugin(
            "mismatch_future",
            Some(mismatch_dir.to_str().unwrap()),
            false,
        )
        .unwrap_err();
    assert!(err.starts_with("runner_version_too_old:"), "got: {err}");

    // None of the rejected plugins polluted installed state or disk.
    for id in ["registry_future", "registry_invalid", "mismatch_future"] {
        assert!(manager.get_installed(id).is_none());
        assert!(!state_dir.join("installed").join(id).exists());
    }

    // 4. Compatible prerelease requirement (< current release) installs cleanly.
    let installed = manager.install_plugin("compat_plug", None, false).unwrap();
    assert_eq!(installed.id, "compat_plug");
    assert!(manager.get_installed("compat_plug").is_some());
}
