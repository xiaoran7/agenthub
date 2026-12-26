use std::{
    fs,
    path::{Path, PathBuf},
    sync::{
        Mutex,
        atomic::{AtomicU64, Ordering},
    },
    thread,
    time::Duration,
};

use chrono::Utc;

use super::{
    runtime::{
        invalidate_runtime_cache, probe_installed_plugin, probe_staged_plugin,
        query_plugin_metadata,
    },
    store::{PluginStore, bump_state_generation},
    types::{InstalledPluginRecord, PluginManifest},
};

static BACKUP_NONCE: AtomicU64 = AtomicU64::new(1);

pub(crate) fn is_retryable_remove_err(err: &std::io::Error) -> bool {
    err.kind() == std::io::ErrorKind::PermissionDenied
        || matches!(err.raw_os_error(), Some(32) | Some(145))
}

pub(crate) fn remove_dir_with_retry(path: &Path) -> Result<(), std::io::Error> {
    if !path.exists() {
        return Ok(());
    }
    for attempt in 0..8 {
        match fs::remove_dir_all(path) {
            Ok(()) => return Ok(()),
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(()),
            Err(err) if attempt < 7 && is_retryable_remove_err(&err) => {
                thread::sleep(Duration::from_millis(50));
            }
            Err(err) => return Err(err),
        }
    }
    Ok(())
}

pub(crate) fn rename_with_retry(from: &Path, to: &Path) -> Result<(), std::io::Error> {
    for attempt in 0..8 {
        match fs::rename(from, to) {
            Ok(()) => return Ok(()),
            Err(err) if attempt < 7 && is_retryable_remove_err(&err) => {
                thread::sleep(Duration::from_millis(50));
            }
            Err(err) => return Err(err),
        }
    }
    Ok(())
}

fn unique_staging_path(staging_dir: &Path, prefix: &str, plugin_id: &str) -> PathBuf {
    let nonce = BACKUP_NONCE.fetch_add(1, Ordering::Relaxed);
    staging_dir.join(format!(
        "{prefix}-{}-{}-{}-{}",
        plugin_id,
        Utc::now().timestamp_millis(),
        std::process::id(),
        nonce
    ))
}

pub(crate) struct StagedCommitGuard {
    target: PathBuf,
    backup: Option<PathBuf>,
    staging_dir: PathBuf,
    plugin_id: String,
    settled: bool,
}

impl StagedCommitGuard {
    pub(crate) fn commit(mut self) {
        self.settled = true;
        if let Some(backup) = self.backup.take() {
            let _ = remove_dir_with_retry(&backup);
        }
    }

    pub(crate) fn rollback(mut self) -> Result<(), String> {
        self.settled = true;
        self.rollback_inner()
    }

    fn rollback_inner(&mut self) -> Result<(), String> {
        let failed_aside = if self.target.exists() {
            let aside = unique_staging_path(&self.staging_dir, "rollback-failed", &self.plugin_id);
            rename_with_retry(&self.target, &aside)
                .map_err(|err| format!("rollback_move_failed_dir:{err}"))?;
            Some(aside)
        } else {
            None
        };

        if let Some(backup) = self.backup.take()
            && backup.exists()
            && let Err(err) = rename_with_retry(&backup, &self.target)
        {
            if let Some(ref aside) = failed_aside {
                let _ = remove_dir_with_retry(aside);
            }
            return Err(format!("rollback_restore_backup:{err}"));
        }

        if let Some(aside) = failed_aside {
            let _ = remove_dir_with_retry(&aside);
        }
        Ok(())
    }
}

impl Drop for StagedCommitGuard {
    fn drop(&mut self) {
        if !self.settled {
            self.settled = true;
            let _ = self.rollback_inner();
        }
    }
}

pub(crate) fn commit_staged_dir(
    store: &PluginStore,
    staged_path: PathBuf,
    manifest: &PluginManifest,
    source_url: Option<&str>,
    enable_after: bool,
) -> Result<(InstalledPluginRecord, StagedCommitGuard), String> {
    store.ensure_dirs()?;
    let target = store.installed_dir().join(&manifest.id);
    let staging_dir = store.staging_dir();
    let backup = if target.exists() {
        let backup_path = unique_staging_path(&staging_dir, "backup", &manifest.id);
        if let Err(err) = rename_with_retry(&target, &backup_path) {
            let _ = remove_dir_with_retry(&staged_path);
            return Err(format!("backup_existing_plugin:{err}"));
        }
        Some(backup_path)
    } else {
        None
    };

    if let Err(err) = rename_with_retry(&staged_path, &target) {
        if let Some(ref backup_path) = backup
            && backup_path.exists()
        {
            let _ = rename_with_retry(backup_path, &target);
        }
        let _ = remove_dir_with_retry(&staged_path);
        return Err(format!("activate_plugin_dir:{err}"));
    }

    let final_dir = dunce::canonicalize(&target).unwrap_or_else(|_| target.clone());
    let record = InstalledPluginRecord {
        id: manifest.id.clone(),
        version: manifest.version.clone(),
        enabled: enable_after,
        install_dir: final_dir.to_string_lossy().to_string(),
        installed_at: Utc::now().to_rfc3339(),
        source_url: source_url.map(str::to_string),
        runtime_status: if enable_after {
            "ready".to_string()
        } else {
            "disabled".to_string()
        },
        error: None,
        manifest: manifest.clone(),
    };
    let guard = StagedCommitGuard {
        target,
        backup,
        staging_dir,
        plugin_id: manifest.id.clone(),
        settled: false,
    };
    Ok((record, guard))
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn commit_staged_plugin_transaction(
    store: &PluginStore,
    manager_lock: &Mutex<()>,
    mutation_lock: &Mutex<()>,
    staging: tempfile::TempDir,
    manifest: PluginManifest,
    source_url: Option<&str>,
    enable_after: bool,
) -> Result<InstalledPluginRecord, String> {
    let existing = {
        let _guard = manager_lock.lock().unwrap_or_else(|e| e.into_inner());
        store.load_state().installed.get(&manifest.id).cloned()
    };
    let mut probed_staged = false;
    if existing
        .as_ref()
        .is_some_and(|prev| enable_after || prev.enabled)
    {
        probe_staged_plugin(&manifest, staging.path())?;
        probed_staged = true;
    }

    let mutation_guard = mutation_lock.lock().unwrap_or_else(|e| e.into_inner());
    let mut state = {
        let _guard = manager_lock.lock().unwrap_or_else(|e| e.into_inner());
        store.load_state_for_write()?
    };
    let prev_record = state.installed.get(&manifest.id).cloned();
    let must_probe = prev_record
        .as_ref()
        .is_some_and(|prev| enable_after || prev.enabled);
    if must_probe && !probed_staged {
        probe_staged_plugin(&manifest, staging.path())?;
    }

    let prior_state = state.clone();
    let (record, commit_guard) = {
        let _guard = manager_lock.lock().unwrap_or_else(|e| e.into_inner());
        let (record, commit_guard) =
            commit_staged_dir(store, staging.keep(), &manifest, source_url, enable_after)?;
        state.installed.insert(record.id.clone(), record.clone());
        if let Err(save_err) = store.save_state(&state) {
            return match commit_guard.rollback() {
                Ok(()) => Err(save_err),
                Err(rb_err) => Err(format!("{save_err}; {rb_err}")),
            };
        }
        invalidate_runtime_cache(Some(&record.id));
        (record, commit_guard)
    };

    if must_probe {
        if let Err(probe_err) = probe_installed_plugin(&record) {
            let _guard = manager_lock.lock().unwrap_or_else(|e| e.into_inner());
            let dir_rb = commit_guard.rollback();
            let state_rb = store.save_state(&prior_state);
            invalidate_runtime_cache(Some(&record.id));
            let mut details = vec![probe_err];
            if let Err(err) = dir_rb {
                details.push(err);
            }
            if let Err(err) = state_rb {
                details.push(format!("rollback_restore_state:{err}"));
            }
            return Err(details.join("; "));
        }
        commit_guard.commit();
        drop(mutation_guard);
        bump_state_generation();
        return Ok(record);
    }

    commit_guard.commit();
    drop(mutation_guard);
    if enable_after {
        let _ = query_plugin_metadata(&record);
    }
    bump_state_generation();
    Ok(record)
}
