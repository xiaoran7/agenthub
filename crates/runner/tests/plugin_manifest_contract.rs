use std::{
    ffi::OsString,
    fs,
    sync::{Mutex, OnceLock},
};

use agenthub_runner::plugins::{
    PLUGIN_CATEGORIES, PluginCapabilities, PluginManager, PluginManifest, RegistryPluginEntry,
    is_valid_plugin_category, validate_plugin_category,
};
use serde_json::json;

fn env_lock() -> &'static Mutex<()> {
    static LOCK: OnceLock<Mutex<()>> = OnceLock::new();
    LOCK.get_or_init(|| Mutex::new(()))
}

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

fn write_local_plugin(
    root: &std::path::Path,
    dir_name: &str,
    manifest: serde_json::Value,
) -> String {
    let dir = root.join(dir_name);
    fs::create_dir_all(&dir).unwrap();
    fs::write(
        dir.join("plugin.json"),
        serde_json::to_vec_pretty(&manifest).unwrap(),
    )
    .unwrap();
    fs::write(dir.join("adapter.mjs"), b"// minimal test entrypoint\n").unwrap();
    dir.to_string_lossy().to_string()
}

#[test]
fn plugin_category_helpers_enforce_closed_v1_set() {
    assert_eq!(PLUGIN_CATEGORIES, ["agent", "gateway", "tool"]);
    for category in PLUGIN_CATEGORIES {
        assert!(is_valid_plugin_category(category));
        assert!(validate_plugin_category(category).is_ok());
    }
    for invalid in ["acp", "", "AGENT", "plugin"] {
        assert!(!is_valid_plugin_category(invalid));
        let err = validate_plugin_category(invalid).unwrap_err();
        assert!(
            err.contains("invalid_plugin_category"),
            "unexpected error for {invalid:?}: {err}"
        );
    }
}

#[test]
fn deserializes_legacy_acp_tool_and_gateway_manifests_with_expected_defaults() {
    // Legacy ACP plugin omitting category and capabilities
    let legacy: PluginManifest = serde_json::from_value(json!({
        "schema_version": 1,
        "id": "legacy_acp",
        "name": "Legacy ACP",
        "version": "1.0.0",
        "runtime": {
            "protocol": "acp",
            "command": "node",
            "args": ["adapter.mjs"]
        }
    }))
    .unwrap();
    assert_eq!(legacy.category, "agent");
    assert_eq!(legacy.capabilities, PluginCapabilities::default());
    assert!(legacy.capabilities.discover);
    assert!(legacy.capabilities.launch);
    assert!(!legacy.capabilities.approvals);

    // Read-only tool plugin
    let tool: PluginManifest = serde_json::from_value(json!({
        "schema_version": 1,
        "id": "ccusage",
        "name": "ccusage",
        "display_name": "CCUsage",
        "version": "1.0.0",
        "category": "tool",
        "min_runner_version": "2.8.80",
        "capabilities": {
            "discover": false,
            "launch": false,
            "resume": false,
            "models": false,
            "history": false,
            "approvals": false
        },
        "runtime": {
            "protocol": "acp",
            "command": "node",
            "args": ["adapter.mjs"]
        }
    }))
    .unwrap();
    assert_eq!(tool.category, "tool");
    assert!(!tool.capabilities.launch);
    assert!(!tool.capabilities.discover);

    // Non-session gateway plugin
    let gateway: PluginManifest = serde_json::from_value(json!({
        "schema_version": 1,
        "id": "model_gw",
        "name": "Model Gateway",
        "version": "1.0.0",
        "category": "gateway",
        "capabilities": {
            "discover": false,
            "launch": false,
            "resume": false,
            "models": true,
            "history": false,
            "approvals": false
        },
        "runtime": {
            "protocol": "acp",
            "command": "node",
            "args": ["adapter.mjs"]
        }
    }))
    .unwrap();
    assert_eq!(gateway.category, "gateway");
    assert!(gateway.capabilities.models);
    assert!(!gateway.capabilities.launch);
}

#[test]
fn rejects_unknown_capability_keys_and_invalid_categories_on_deserialization() {
    let err = serde_json::from_value::<PluginCapabilities>(json!({
        "launch": false,
        "streaming": true
    }))
    .unwrap_err()
    .to_string();
    assert!(
        err.contains("unknown field `streaming`"),
        "expected unknown field error, got: {err}"
    );

    let typo_err = serde_json::from_value::<PluginCapabilities>(json!({
        "launc": false
    }))
    .unwrap_err()
    .to_string();
    assert!(
        typo_err.contains("unknown field `launc`"),
        "expected unknown field error, got: {typo_err}"
    );

    let bad_manifest_cat = serde_json::from_value::<PluginManifest>(json!({
        "schema_version": 1,
        "id": "bad_cat",
        "name": "Bad Cat",
        "version": "1.0.0",
        "category": "acp",
        "runtime": {
            "protocol": "acp",
            "command": "node",
            "args": ["adapter.mjs"]
        }
    }))
    .unwrap_err()
    .to_string();
    assert!(
        bad_manifest_cat.contains("invalid_plugin_category"),
        "expected invalid_plugin_category, got: {bad_manifest_cat}"
    );

    let bad_registry_cat = serde_json::from_value::<RegistryPluginEntry>(json!({
        "id": "bad_reg",
        "name": "Bad Reg",
        "version": "1.0.0",
        "category": "acp"
    }))
    .unwrap_err()
    .to_string();
    assert!(
        bad_registry_cat.contains("invalid_plugin_category"),
        "expected invalid_plugin_category, got: {bad_registry_cat}"
    );
}

#[test]
fn staged_manifest_install_accepts_valid_v1_fixtures_and_rejects_invalid_category_or_capabilities()
{
    let _env_lock = env_lock().lock().unwrap_or_else(|e| e.into_inner());
    let _allow_insecure = EnvVarGuard::set("AGENTHUB_ALLOW_INSECURE_PLUGIN_REGISTRY", Some("1"));
    let tmp = tempfile::tempdir().unwrap();
    let manager = PluginManager::with_dir(tmp.path().join("state"));

    // 1. Legacy ACP omitting category & capabilities succeeds
    let legacy_dir = write_local_plugin(
        tmp.path(),
        "legacy_acp",
        json!({
            "schema_version": 1,
            "id": "legacy_acp",
            "name": "Legacy ACP",
            "version": "1.0.0",
            "runtime": { "protocol": "acp", "command": "node", "args": ["adapter.mjs"] }
        }),
    );
    let legacy_rec = manager
        .install_plugin("legacy_acp", Some(&legacy_dir), false)
        .unwrap();
    assert_eq!(legacy_rec.manifest.category, "agent");
    assert_eq!(
        legacy_rec.manifest.capabilities,
        PluginCapabilities::default()
    );

    // 2. Read-only tool succeeds
    let tool_dir = write_local_plugin(
        tmp.path(),
        "ccusage",
        json!({
            "schema_version": 1,
            "id": "ccusage",
            "name": "CCUsage",
            "version": "1.0.0",
            "category": "tool",
            "capabilities": {
                "discover": false,
                "launch": false,
                "resume": false,
                "models": false,
                "history": false,
                "approvals": false
            },
            "runtime": { "protocol": "acp", "command": "node", "args": ["adapter.mjs"] }
        }),
    );
    let tool_rec = manager
        .install_plugin("ccusage", Some(&tool_dir), false)
        .unwrap();
    assert_eq!(tool_rec.manifest.category, "tool");
    assert!(!tool_rec.manifest.capabilities.launch);

    // 3. Non-session gateway succeeds
    let gw_dir = write_local_plugin(
        tmp.path(),
        "model_gw",
        json!({
            "schema_version": 1,
            "id": "model_gw",
            "name": "Model Gateway",
            "version": "1.0.0",
            "category": "gateway",
            "capabilities": {
                "discover": false,
                "launch": false,
                "resume": false,
                "models": true,
                "history": false,
                "approvals": false
            },
            "runtime": { "protocol": "acp", "command": "node", "args": ["adapter.mjs"] }
        }),
    );
    let gw_rec = manager
        .install_plugin("model_gw", Some(&gw_dir), false)
        .unwrap();
    assert_eq!(gw_rec.manifest.category, "gateway");
    assert!(gw_rec.manifest.capabilities.models);

    // 4. Invalid category rejected
    let bad_cat_dir = write_local_plugin(
        tmp.path(),
        "bad_cat",
        json!({
            "schema_version": 1,
            "id": "bad_cat",
            "name": "Bad Cat",
            "version": "1.0.0",
            "category": "acp",
            "runtime": { "protocol": "acp", "command": "node", "args": ["adapter.mjs"] }
        }),
    );
    let cat_err = manager
        .install_plugin("bad_cat", Some(&bad_cat_dir), false)
        .unwrap_err();
    assert!(
        cat_err.contains("invalid_plugin_category"),
        "expected invalid_plugin_category, got: {cat_err}"
    );

    // 5. Unknown capability key rejected
    let bad_cap_dir = write_local_plugin(
        tmp.path(),
        "bad_cap",
        json!({
            "schema_version": 1,
            "id": "bad_cap",
            "name": "Bad Cap",
            "version": "1.0.0",
            "category": "tool",
            "capabilities": { "launch": false, "streaming": true },
            "runtime": { "protocol": "acp", "command": "node", "args": ["adapter.mjs"] }
        }),
    );
    let cap_err = manager
        .install_plugin("bad_cap", Some(&bad_cap_dir), false)
        .unwrap_err();
    assert!(
        cap_err.contains("unknown field `streaming`"),
        "expected unknown field error, got: {cap_err}"
    );
}

#[test]
fn persisted_state_upgrade_tolerates_legacy_category_and_unknown_capabilities_alongside_valid_plugins()
 {
    let _env_lock = env_lock().lock().unwrap_or_else(|e| e.into_inner());
    let _allow_insecure = EnvVarGuard::set("AGENTHUB_ALLOW_INSECURE_PLUGIN_REGISTRY", Some("1"));
    let tmp = tempfile::tempdir().unwrap();
    let state_root = tmp.path().join("state");
    let valid_dir = state_root.join("installed").join("valid_tool");
    let legacy_dir = state_root.join("installed").join("legacy_acp");
    fs::create_dir_all(&valid_dir).unwrap();
    fs::create_dir_all(&legacy_dir).unwrap();

    let persisted_state = json!({
        "schema_version": 1,
        "installed": {
            "valid_tool": {
                "id": "valid_tool",
                "version": "1.0.0",
                "enabled": true,
                "install_dir": valid_dir.to_string_lossy(),
                "installed_at": "2026-12-01T00:00:00Z",
                "runtime_status": "ready",
                "manifest": {
                    "schema_version": 1,
                    "id": "valid_tool",
                    "name": "Valid Tool",
                    "version": "1.0.0",
                    "category": "tool",
                    "capabilities": {
                        "discover": false,
                        "launch": false,
                        "resume": false,
                        "models": false,
                        "history": false,
                        "approvals": false
                    },
                    "runtime": {
                        "protocol": "acp",
                        "command": "node",
                        "args": ["adapter.mjs"]
                    }
                }
            },
            "legacy_acp": {
                "id": "legacy_acp",
                "version": "0.9.0",
                "enabled": true,
                "install_dir": legacy_dir.to_string_lossy(),
                "installed_at": "2026-11-01T00:00:00Z",
                "runtime_status": "ready",
                "manifest": {
                    "schema_version": 1,
                    "id": "legacy_acp",
                    "name": "Legacy ACP",
                    "version": "0.9.0",
                    "category": "acp",
                    "capabilities": {
                        "discover": true,
                        "launch": true,
                        "resume": false,
                        "models": true,
                        "history": true,
                        "approvals": true,
                        "streaming": true
                    },
                    "runtime": {
                        "protocol": "acp",
                        "command": "node",
                        "args": ["adapter.mjs"]
                    }
                }
            }
        }
    });
    fs::write(
        state_root.join("state.json"),
        serde_json::to_vec_pretty(&persisted_state).unwrap(),
    )
    .unwrap();

    let store = agenthub_runner::plugins::store::PluginStore::new(state_root.clone());
    let loaded = store.load_state();
    assert_eq!(loaded.installed.len(), 2);
    let valid_rec = loaded.installed.get("valid_tool").unwrap();
    assert_eq!(valid_rec.manifest.category, "tool");
    assert!(!valid_rec.manifest.capabilities.launch);
    let legacy_rec = loaded.installed.get("legacy_acp").unwrap();
    assert_eq!(legacy_rec.manifest.category, "agent");
    assert!(legacy_rec.manifest.capabilities.launch);
    assert!(!legacy_rec.manifest.capabilities.resume);
    assert!(legacy_rec.manifest.capabilities.approvals);

    // Write path must not fail with corrupt_plugin_state or emit corrupt backup files.
    let writable = store.load_state_for_write().unwrap();
    assert_eq!(writable.installed.len(), 2);
    let corrupt_backups = fs::read_dir(&state_root)
        .unwrap()
        .flatten()
        .filter(|e| {
            e.file_name()
                .to_string_lossy()
                .starts_with("state.corrupt.")
        })
        .count();
    assert_eq!(corrupt_backups, 0);

    // PluginManager read + write flows keep both plugins available and normalize categories.
    let manager = PluginManager::with_dir(state_root);
    let (views, _) = manager.list_local_plugins_view();
    assert_eq!(views.len(), 2);
    assert!(
        views
            .iter()
            .any(|v| v.id == "valid_tool" && v.category == "tool")
    );
    assert!(
        views
            .iter()
            .any(|v| v.id == "legacy_acp" && v.category == "agent")
    );

    let toggled = manager.toggle_plugin("valid_tool", Some(false)).unwrap();
    assert!(!toggled.enabled);

    let new_gw_dir = write_local_plugin(
        tmp.path(),
        "new_gw",
        json!({
            "schema_version": 1,
            "id": "new_gw",
            "name": "New Gateway",
            "version": "1.0.0",
            "category": "gateway",
            "capabilities": {
                "discover": false,
                "launch": false,
                "resume": false,
                "models": true,
                "history": false,
                "approvals": false
            },
            "runtime": { "protocol": "acp", "command": "node", "args": ["adapter.mjs"] }
        }),
    );
    let installed_gw = manager
        .install_plugin("new_gw", Some(&new_gw_dir), false)
        .unwrap();
    assert_eq!(installed_gw.manifest.category, "gateway");
    assert_eq!(store.load_state().installed.len(), 3);
}
