use super::*;

pub(super) fn working_acp_adapter_script(version: &str) -> String {
    format!(
        r#"import readline from "node:readline";
const rl = readline.createInterface({{ input: process.stdin, crlfDelay: Infinity }});
function out(obj) {{ process.stdout.write(JSON.stringify(obj) + "\n"); }}
rl.on("line", (line) => {{
  const t = line.trim();
  if (!t.startsWith("{{")) return;
  const msg = JSON.parse(t);
  const {{ id, method }} = msg;
  if (method === "initialize") {{
    out({{ jsonrpc: "2.0", id, result: {{ protocolVersion: "1.0", agentInfo: {{ name: "upgrade-acp", version: "{version}" }} }} }});
  }} else if (method === "agenthub/probe") {{
    out({{ jsonrpc: "2.0", id, result: {{ available: true, binary_path: "node", version: "{version}" }} }});
  }} else if (id !== undefined) {{
    out({{ jsonrpc: "2.0", id, error: {{ code: -32601, message: "Method not found" }} }});
  }}
}});
// marker-version:{version}
"#
    )
}

fn write_versioned_registry_bundle(
    root: &std::path::Path,
    plugin_id: &str,
    prefix: &str,
    entry_version: &str,
    manifest_version: &str,
    adapter_script: &str,
) -> (String, std::path::PathBuf) {
    let dir = root
        .join("repo")
        .join("plugins")
        .join(format!("{plugin_id}-{entry_version}"));
    fs::create_dir_all(&dir).unwrap();

    let manifest = serde_json::json!({
        "schema_version": 1,
        "id": plugin_id,
        "name": "Upgrade Demo",
        "display_name": "Upgrade Demo Agent",
        "version": manifest_version,
        "category": "agent",
        "description": "Upgrade test plugin",
        "session_prefix": prefix,
        "runtime": {
            "protocol": "acp",
            "command": "node",
            "args": ["adapter.mjs"]
        },
        "capabilities": {
            "discover": true,
            "launch": true,
            "resume": true,
            "models": false,
            "history": false,
            "approvals": false
        }
    });
    let manifest_bytes = serde_json::to_vec_pretty(&manifest).unwrap();
    let adapter_bytes = adapter_script.as_bytes().to_vec();
    fs::write(dir.join("plugin.json"), &manifest_bytes).unwrap();
    fs::write(dir.join("adapter.mjs"), &adapter_bytes).unwrap();

    let sha = |b: &[u8]| hex::encode(Sha256::digest(b));
    let rel_base = format!("plugins/{plugin_id}-{entry_version}");
    let registry = serde_json::json!({
        "schema_version": 1,
        "plugins": [{
            "id": plugin_id,
            "name": "Upgrade Demo",
            "display_name": "Upgrade Demo Agent",
            "version": entry_version,
            "category": "agent",
            "description": "Upgrade test plugin",
            "session_prefix": prefix,
            "files": [
                { "path": "plugin.json", "url": format!("{rel_base}/plugin.json"), "sha256": sha(&manifest_bytes), "size": manifest_bytes.len() },
                { "path": "adapter.mjs", "url": format!("{rel_base}/adapter.mjs"), "sha256": sha(&adapter_bytes), "size": adapter_bytes.len() }
            ]
        }]
    });
    let reg_path = root.join("repo").join("registry.json");
    fs::write(&reg_path, serde_json::to_vec_pretty(&registry).unwrap()).unwrap();
    (reg_path.to_string_lossy().to_string(), dir)
}

fn staging_entry_count(state_dir: &std::path::Path) -> usize {
    let staging = state_dir.join("staging");
    if !staging.exists() {
        return 0;
    }
    fs::read_dir(&staging).unwrap().flatten().count()
}

#[test]
fn upgrade_v1_to_v2_succeeds_and_cleans_backup() {
    let _env_lock = PLUGIN_ENV_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let _registry = EnvVarGuard::set("AGENTHUB_ALLOW_INSECURE_PLUGIN_REGISTRY", Some("1"));
    let dir = tempfile::tempdir().unwrap();
    let state_dir = dir.path().join("state");
    let manager = PluginManager::with_dir(state_dir.clone());

    let (reg_v1, _) = write_versioned_registry_bundle(
        dir.path(),
        "upgrade_ok",
        "upok_",
        "1.0.0",
        "1.0.0",
        &working_acp_adapter_script("1.0.0"),
    );
    manager.set_registry_url(Some(&reg_v1)).unwrap();
    let v1 = manager.install_plugin("upgrade_ok", None, true).unwrap();
    assert_eq!(v1.version, "1.0.0");

    let gen_before = state_generation();
    let (reg_v2, _) = write_versioned_registry_bundle(
        dir.path(),
        "upgrade_ok",
        "upok_",
        "2.0.0",
        "2.0.0",
        &working_acp_adapter_script("2.0.0"),
    );
    manager.set_registry_url(Some(&reg_v2)).unwrap();
    let v2 = manager.install_plugin("upgrade_ok", None, true).unwrap();
    assert_eq!(v2.version, "2.0.0");
    assert!(v2.enabled);
    assert!(state_generation() > gen_before);

    let persisted = manager.get_installed("upgrade_ok").unwrap();
    assert_eq!(persisted.version, "2.0.0");
    let disk_adapter =
        fs::read_to_string(Path::new(&persisted.install_dir).join("adapter.mjs")).unwrap();
    assert!(disk_adapter.contains("marker-version:2.0.0"));

    let snap = manager.query_metadata_for(&persisted);
    assert_eq!(snap.available, Some(true));
    assert_eq!(snap.version.as_deref(), Some("2.0.0"));
    assert!(snap.error.is_none());
    assert_eq!(
        staging_entry_count(&state_dir),
        0,
        "backup and staging dirs must be cleaned after successful upgrade"
    );
}

#[test]
fn upgrade_to_crashing_v2_rejects_and_preserves_working_v1() {
    let _env_lock = PLUGIN_ENV_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let _registry = EnvVarGuard::set("AGENTHUB_ALLOW_INSECURE_PLUGIN_REGISTRY", Some("1"));
    let dir = tempfile::tempdir().unwrap();
    let state_dir = dir.path().join("state");
    let manager = PluginManager::with_dir(state_dir.clone());

    let (reg_v1, _) = write_versioned_registry_bundle(
        dir.path(),
        "upgrade_demo",
        "updm_",
        "1.0.0",
        "1.0.0",
        &working_acp_adapter_script("1.0.0"),
    );
    manager.set_registry_url(Some(&reg_v1)).unwrap();
    let v1 = manager.install_plugin("upgrade_demo", None, true).unwrap();
    assert_eq!(v1.version, "1.0.0");

    // Registry upgrade to crashing v2.0.0 must fail before swapping.
    let (reg_v2, local_v2_dir) = write_versioned_registry_bundle(
        dir.path(),
        "upgrade_demo",
        "updm_",
        "2.0.0",
        "2.0.0",
        "process.exit(1);\n",
    );
    manager.set_registry_url(Some(&reg_v2)).unwrap();
    let err = manager
        .install_plugin("upgrade_demo", None, true)
        .unwrap_err();
    assert!(
        err.contains("plugin_probe_failed"),
        "expected plugin_probe_failed, got: {err}"
    );

    // Local directory upgrade to crashing v2.0.0 (even with enable_after=false since v1 is enabled)
    // must also be rejected and preserve v1.0.0.
    let local_err = manager
        .install_plugin("upgrade_demo", Some(local_v2_dir.to_str().unwrap()), false)
        .unwrap_err();
    assert!(
        local_err.contains("plugin_probe_failed"),
        "expected plugin_probe_failed on local upgrade, got: {local_err}"
    );

    let after = manager.get_installed("upgrade_demo").unwrap();
    assert_eq!(after.version, "1.0.0");
    assert!(after.enabled);
    let disk_adapter =
        fs::read_to_string(Path::new(&after.install_dir).join("adapter.mjs")).unwrap();
    assert!(
        disk_adapter.contains("marker-version:1.0.0"),
        "working v1.0.0 adapter.mjs was clobbered"
    );
    assert!(!disk_adapter.contains("process.exit(1)"));

    let snap = manager.query_metadata_for(&after);
    assert_eq!(snap.available, Some(true));
    assert_eq!(snap.version.as_deref(), Some("1.0.0"));
    assert!(snap.error.is_none());
    assert_eq!(
        staging_entry_count(&state_dir),
        0,
        "failed staging dirs must be cleaned up"
    );
}

#[test]
fn upgrade_rolls_back_disk_and_state_when_post_swap_probe_fails() {
    let _env_lock = PLUGIN_ENV_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let _registry = EnvVarGuard::set("AGENTHUB_ALLOW_INSECURE_PLUGIN_REGISTRY", Some("1"));
    let dir = tempfile::tempdir().unwrap();
    let state_dir = dir.path().join("state");
    let manager = PluginManager::with_dir(state_dir.clone());

    let (reg_v1, _) = write_versioned_registry_bundle(
        dir.path(),
        "post_swap_rb",
        "psrb_",
        "1.0.0",
        "1.0.0",
        &working_acp_adapter_script("1.0.0"),
    );
    manager.set_registry_url(Some(&reg_v1)).unwrap();
    let v1 = manager.install_plugin("post_swap_rb", None, true).unwrap();
    assert_eq!(v1.version, "1.0.0");

    // Passes pre-swap probe in `staging/`, but fails once activated in `installed/`.
    let path_sensitive_v2 = r#"import readline from "node:readline";
import path from "node:path";
const scriptPath = process.argv[1] || "";
const inInstalled = scriptPath.split(path.sep).includes("installed");
if (inInstalled) {
  process.exit(1);
}
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
function out(obj) { process.stdout.write(JSON.stringify(obj) + "\n"); }
rl.on("line", (line) => {
  const t = line.trim();
  if (!t.startsWith("{")) return;
  const msg = JSON.parse(t);
  const { id, method } = msg;
  if (method === "initialize") {
    out({ jsonrpc: "2.0", id, result: { protocolVersion: "1.0" } });
  } else if (method === "agenthub/probe") {
    out({ jsonrpc: "2.0", id, result: { available: true, binary_path: "node", version: "2.0.0" } });
  }
});
// marker-version:2.0.0
"#;
    let (reg_v2, _) = write_versioned_registry_bundle(
        dir.path(),
        "post_swap_rb",
        "psrb_",
        "2.0.0",
        "2.0.0",
        path_sensitive_v2,
    );
    manager.set_registry_url(Some(&reg_v2)).unwrap();

    let err = manager
        .install_plugin("post_swap_rb", None, true)
        .unwrap_err();
    assert!(
        err.contains("plugin_probe_failed"),
        "expected plugin_probe_failed on post-swap probe, got: {err}"
    );

    let restored = manager.get_installed("post_swap_rb").unwrap();
    assert_eq!(restored.version, "1.0.0");
    assert!(restored.enabled);
    let disk_adapter =
        fs::read_to_string(Path::new(&restored.install_dir).join("adapter.mjs")).unwrap();
    assert!(
        disk_adapter.contains("marker-version:1.0.0"),
        "post-swap rollback must restore v1.0.0 files"
    );

    let snap = manager.query_metadata_for(&restored);
    assert_eq!(snap.available, Some(true));
    assert_eq!(snap.version.as_deref(), Some("1.0.0"));
    assert!(snap.error.is_none());
    assert_eq!(
        staging_entry_count(&state_dir),
        0,
        "rollback must leave no orphan backup or failed directories"
    );
}

#[test]
fn rejects_registry_version_mismatch_and_cleans_staging() {
    let _env_lock = PLUGIN_ENV_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let _registry = EnvVarGuard::set("AGENTHUB_ALLOW_INSECURE_PLUGIN_REGISTRY", Some("1"));
    let dir = tempfile::tempdir().unwrap();
    let state_dir = dir.path().join("state");
    let manager = PluginManager::with_dir(state_dir.clone());

    let (reg_mismatch, _) = write_versioned_registry_bundle(
        dir.path(),
        "ver_mismatch",
        "vmis_",
        "2.0.0",
        "1.9.9",
        &working_acp_adapter_script("1.9.9"),
    );
    manager.set_registry_url(Some(&reg_mismatch)).unwrap();
    let err = manager
        .install_plugin("ver_mismatch", None, true)
        .unwrap_err();
    assert!(
        err.contains("plugin_version_mismatch"),
        "expected plugin_version_mismatch, got: {err}"
    );
    assert!(manager.get_installed("ver_mismatch").is_none());
    assert_eq!(
        staging_entry_count(&state_dir),
        0,
        "mismatched staged directory must be cleaned up"
    );
}

#[test]
fn commit_guard_restores_previous_dir_when_save_state_fails() {
    let dir = tempfile::tempdir().unwrap();
    let state_dir = dir.path().join("state");
    let store = PluginStore::new(state_dir.clone());

    let (_, src_v1) = write_versioned_registry_bundle(
        dir.path(),
        "save_fail_plug",
        "sfpl_",
        "1.0.0",
        "1.0.0",
        &working_acp_adapter_script("1.0.0"),
    );
    let (_, src_v2) = write_versioned_registry_bundle(
        dir.path(),
        "save_fail_plug",
        "sfpl_",
        "2.0.0",
        "2.0.0",
        &working_acp_adapter_script("2.0.0"),
    );

    // Direct cross-platform guard rollback verification.
    let rec_v1 =
        installer::install_from_local_directory(&store, src_v1.to_str().unwrap(), None, true)
            .unwrap();
    assert_eq!(rec_v1.version, "1.0.0");

    let (staging_v2, manifest_v2) =
        installer::stage_from_local_directory(&store, src_v2.to_str().unwrap(), None).unwrap();
    let (rec_v2, guard) = crate::plugins::transaction::commit_staged_dir(
        &store,
        staging_v2.keep(),
        &manifest_v2,
        Some(src_v2.to_str().unwrap()),
        true,
    )
    .unwrap();
    assert_eq!(rec_v2.version, "2.0.0");
    assert!(
        fs::read_to_string(Path::new(&rec_v2.install_dir).join("adapter.mjs"))
            .unwrap()
            .contains("marker-version:2.0.0")
    );
    // Simulate save_state failure -> rollback guard.
    guard.rollback().unwrap();
    let restored_adapter =
        fs::read_to_string(Path::new(&rec_v1.install_dir).join("adapter.mjs")).unwrap();
    assert!(
        restored_adapter.contains("marker-version:1.0.0"),
        "guard rollback must restore v1.0.0 directory"
    );
    assert_eq!(staging_entry_count(&state_dir), 0);

    // End-to-end install_plugin rollback on real save_state PermissionDenied (Unix non-root).
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;

        struct RestorePerm(std::path::PathBuf, u32);
        impl Drop for RestorePerm {
            fn drop(&mut self) {
                let _ = fs::set_permissions(&self.0, fs::Permissions::from_mode(self.1));
            }
        }

        let _env_lock = PLUGIN_ENV_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let _allow_insecure =
            EnvVarGuard::set("AGENTHUB_ALLOW_INSECURE_PLUGIN_REGISTRY", Some("1"));
        let e2e_dir = dir.path().join("e2e_state");
        let manager = PluginManager::with_dir(e2e_dir.clone());
        let installed_v1 = manager
            .install_plugin("save_fail_plug", Some(src_v1.to_str().unwrap()), true)
            .unwrap();
        assert_eq!(installed_v1.version, "1.0.0");

        let orig_mode = fs::metadata(&e2e_dir).unwrap().permissions().mode();
        // Make root dir read-only so atomic_write cannot create state.*.tmp while
        // `installed/` and `staging/` remain writable for commit + rollback.
        fs::set_permissions(&e2e_dir, fs::Permissions::from_mode(0o555)).unwrap();
        let _restore = RestorePerm(e2e_dir.clone(), orig_mode);

        let is_unwritable = tempfile::Builder::new()
            .prefix("probe.")
            .tempfile_in(&e2e_dir)
            .is_err();
        if is_unwritable {
            let err = manager
                .install_plugin("save_fail_plug", Some(src_v2.to_str().unwrap()), true)
                .unwrap_err();
            assert!(
                err.contains("create_state_tmp") || err.contains("rename_state"),
                "expected state persistence error, got: {err}"
            );
            drop(_restore);

            let after = manager.get_installed("save_fail_plug").unwrap();
            assert_eq!(after.version, "1.0.0");
            let adapter =
                fs::read_to_string(Path::new(&after.install_dir).join("adapter.mjs")).unwrap();
            assert!(
                adapter.contains("marker-version:1.0.0"),
                "save_state failure must restore v1.0.0 on disk"
            );
            assert_eq!(staging_entry_count(&e2e_dir), 0);
        }
    }
}
