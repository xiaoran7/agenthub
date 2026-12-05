use super::*;
use std::sync::atomic::{AtomicBool, Ordering};

static INITIAL_WALK_QUEUED: AtomicBool = AtomicBool::new(false);
static REMOTE_REFRESH_QUEUED: AtomicBool = AtomicBool::new(false);

const REMOTE_LEDGER_TTL: Duration = Duration::from_secs(60);
const REMOTE_BG_REFRESH_AFTER: Duration = Duration::from_secs(15);

/// Warms the usage ledger and common summary periods (`7d`, `today`) on a
/// background thread so remote clients get an immediate cache hit instead of
/// waiting for a cold directory walk.
pub(crate) fn prepare_remote_usage() -> bool {
    if ledger_cache()
        .try_read()
        .is_ok_and(|cache| cache.walked_at.is_some())
    {
        return true;
    }
    if INITIAL_WALK_QUEUED.swap(true, Ordering::AcqRel) {
        return false;
    }
    let started = std::thread::Builder::new()
        .name("usage-index-warmup".into())
        .spawn(|| {
            struct ResetQueued;
            impl Drop for ResetQueued {
                fn drop(&mut self) {
                    INITIAL_WALK_QUEUED.store(false, Ordering::Release);
                }
            }

            let _reset = ResetQueued;
            let changed = walk_stores_if_needed(false);
            let _ = digest_cached_inner(Period::Days(7), 0, false);
            let _ = digest_cached_inner(Period::Today, 0, false);
            if changed {
                crate::live::publish();
            }
        });
    if started.is_err() {
        INITIAL_WALK_QUEUED.store(false, Ordering::Release);
    }
    false
}

fn spawn_remote_background_refresh() {
    if REMOTE_REFRESH_QUEUED.swap(true, Ordering::AcqRel) {
        return;
    }
    let started = std::thread::Builder::new()
        .name("usage-remote-refresh".into())
        .spawn(|| {
            struct ResetRefresh;
            impl Drop for ResetRefresh {
                fn drop(&mut self) {
                    REMOTE_REFRESH_QUEUED.store(false, Ordering::Release);
                }
            }

            let _reset = ResetRefresh;
            if walk_stores_if_needed(true) {
                let _ = digest_cached_inner(Period::Days(7), 0, false);
                let _ = digest_cached_inner(Period::Today, 0, false);
                crate::live::publish();
            }
        });
    if started.is_err() {
        REMOTE_REFRESH_QUEUED.store(false, Ordering::Release);
    }
}

/// Fast remote-insights query path: serves warm digests without blocking on
/// disk re-walks while refreshing in the background once past
/// [`REMOTE_BG_REFRESH_AFTER`].
pub(crate) fn digest_cached_remote(
    period: Period,
    recent_limit: usize,
    force: bool,
) -> (u64, Arc<LedgerDigest>) {
    if force {
        return digest_cached_with_force(period, recent_limit, true);
    }
    let age = ledger_cache()
        .read()
        .ok()
        .and_then(|guard| guard.walked_at.map(|t| t.elapsed()));
    if let Some(elapsed) = age
        && elapsed < REMOTE_LEDGER_TTL
    {
        if elapsed >= REMOTE_BG_REFRESH_AFTER {
            spawn_remote_background_refresh();
        }
        return digest_cached_inner(period, recent_limit, false);
    }
    digest_cached_with_force(period, recent_limit, false)
}
