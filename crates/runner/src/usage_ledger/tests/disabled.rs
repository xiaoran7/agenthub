use super::*;

struct LedgerEnvVarGuard {
    key: &'static str,
    prev: Option<std::ffi::OsString>,
}

impl LedgerEnvVarGuard {
    fn set(key: &'static str, val: Option<&std::ffi::OsStr>) -> Self {
        let prev = std::env::var_os(key);
        unsafe {
            match val {
                Some(v) => std::env::set_var(key, v),
                None => std::env::remove_var(key),
            }
        }
        Self { key, prev }
    }
}

impl Drop for LedgerEnvVarGuard {
    fn drop(&mut self) {
        unsafe {
            match self.prev.take() {
                Some(v) => std::env::set_var(self.key, v),
                None => std::env::remove_var(self.key),
            }
        }
    }
}

struct MagpieGateGuard;

impl MagpieGateGuard {
    fn new() -> Self {
        set_magpie_ledger_disabled(false);
        Self
    }
}

impl Drop for MagpieGateGuard {
    fn drop(&mut self) {
        set_magpie_ledger_disabled(false);
    }
}

#[test]
fn magpie_gate_disables_usage_jsonl_reads_via_atomic_and_env() {
    let _lock = TEST_MUTEX.lock().unwrap();
    let _gate = MagpieGateGuard::new();
    let _env_disable = LedgerEnvVarGuard::set(MAGPIE_LEDGER_DISABLE_ENV, None);
    forget_transcripts();

    let root = tempdir();
    let home = root.join("home");
    let xdg = root.join("xdg");
    let home_magpie = home.join(".config").join("magpie");
    let xdg_magpie = xdg.join("magpie");
    fs::create_dir_all(&home_magpie).unwrap();
    fs::create_dir_all(&xdg_magpie).unwrap();
    let _env_xdg = LedgerEnvVarGuard::set("XDG_CONFIG_HOME", Some(xdg.as_os_str()));

    let now_rfc = chrono::Utc::now().to_rfc3339();
    let line_home = format!(
        r#"{{"t":"{now_rfc}","agent":"claude","status":200,"served":"claude-sonnet-5","in":120,"out":40,"session":"gw-home"}}"#
    );
    let line_xdg = format!(
        r#"{{"t":"{now_rfc}","agent":"codex","status":200,"served":"gpt-5.6-sol","in":200,"out":50,"session":"gw-xdg"}}"#
    );
    fs::write(home_magpie.join("usage.jsonl"), format!("{line_home}\n")).unwrap();
    fs::write(xdg_magpie.join("usage.jsonl"), format!("{line_xdg}\n")).unwrap();

    // 1. Atomic toggle disables reads before any filesystem probe.
    set_magpie_ledger_disabled(true);
    assert!(is_magpie_ledger_disabled());
    assert!(!update_magpie_gateway_calls(&home, &HashMap::new()));
    assert!(ledger_cache().read().unwrap().magpie_gateway.is_empty());

    // 2. Env override disables reads when atomic toggle is false.
    set_magpie_ledger_disabled(false);
    {
        let _env_on = LedgerEnvVarGuard::set(
            MAGPIE_LEDGER_DISABLE_ENV,
            Some(std::ffi::OsStr::new("true")),
        );
        assert!(is_magpie_ledger_disabled());
        assert!(!update_magpie_gateway_calls(&home, &HashMap::new()));
        assert!(ledger_cache().read().unwrap().magpie_gateway.is_empty());
    }

    // 3. Default-enabled when unset: reads both ~/.config/magpie and $XDG_CONFIG_HOME/magpie.
    assert!(!is_magpie_ledger_disabled());
    assert!(update_magpie_gateway_calls(&home, &HashMap::new()));
    assert_eq!(ledger_cache().read().unwrap().magpie_gateway.len(), 2);

    forget_transcripts();
    fs::remove_dir_all(&root).ok();
}

#[test]
fn magpie_gate_disable_evicts_cache_and_invalidates_digests_and_re_enables() {
    let _lock = TEST_MUTEX.lock().unwrap();
    let _gate = MagpieGateGuard::new();
    let _env_disable = LedgerEnvVarGuard::set(MAGPIE_LEDGER_DISABLE_ENV, None);
    forget_transcripts();

    let root = tempdir();
    let home = root.join("home");
    let xdg = root.join("xdg");
    let db_path = root.join("usage_index.db");
    let home_magpie = home.join(".config").join("magpie");
    fs::create_dir_all(&home_magpie).unwrap();
    fs::create_dir_all(&xdg).unwrap();

    let _env_home = LedgerEnvVarGuard::set("HOME", Some(home.as_os_str()));
    let _env_userprofile = LedgerEnvVarGuard::set("USERPROFILE", Some(home.as_os_str()));
    let _env_xdg = LedgerEnvVarGuard::set("XDG_CONFIG_HOME", Some(xdg.as_os_str()));
    let _env_db = LedgerEnvVarGuard::set("AGENTHUB_USAGE_INDEX_DB", Some(db_path.as_os_str()));

    let now_rfc = chrono::Utc::now().to_rfc3339();
    let line = format!(
        r#"{{"t":"{now_rfc}","agent":"claude","status":200,"served":"gemini-4-neon","in":500,"out":120,"session":"magpie-evict-sess"}}"#
    );
    fs::write(home_magpie.join("usage.jsonl"), format!("{line}\n")).unwrap();

    // Ordinary cached query (no forced refresh) populates magpie_gateway, heat_cache, and digests.
    let (gen_before, digest_before) = digest_cached(Period::Today, 10);
    assert_eq!(digest_before.calls, 1);
    assert!(
        digest_before
            .recent
            .iter()
            .any(|r| r.session.as_ref() == "magpie-evict-sess")
    );
    {
        let guard = ledger_cache().read().unwrap();
        assert_eq!(guard.magpie_gateway.len(), 1);
        assert!(guard.heat_cache.is_some());
        assert!(!guard.digests.is_empty());
    }

    // Disabling synchronously evicts magpie_gateway and invalidates generation, heat_cache,
    // and digests so an ordinary digest_cached within LEDGER_TTL (no forced refresh) drops
    // the stale gateway record immediately.
    set_magpie_ledger_disabled(true);
    {
        let guard = ledger_cache().read().unwrap();
        assert!(guard.magpie_gateway.is_empty());
        assert!(guard.heat_cache.is_none());
        assert!(guard.digests.is_empty());
        assert!(guard.generation > gen_before);
    }
    let (gen_disabled, digest_disabled) = digest_cached(Period::Today, 10);
    assert!(gen_disabled > gen_before);
    assert_eq!(digest_disabled.calls, 0);
    assert!(
        !digest_disabled
            .recent
            .iter()
            .any(|r| r.session.as_ref() == "magpie-evict-sess")
    );
    let (recs_disabled, _) = collect_windowed_records(i64::MIN);
    assert!(
        !recs_disabled
            .iter()
            .any(|r| r.session.as_ref() == "magpie-evict-sess")
    );

    // Subsequent disabled call is a no-op returning false.
    assert!(!update_magpie_gateway_calls(&home, &HashMap::new()));

    // Re-enabling invalidates the walk TTL so an ordinary digest_cached within LEDGER_TTL
    // (without walk_stores_if_needed(true)) re-scans Magpie and repopulates gateway records.
    set_magpie_ledger_disabled(false);
    let (gen_reenabled, digest_reenabled) = digest_cached(Period::Today, 10);
    assert!(gen_reenabled > gen_disabled);
    assert_eq!(digest_reenabled.calls, 1);
    assert!(
        digest_reenabled
            .recent
            .iter()
            .any(|r| r.session.as_ref() == "magpie-evict-sess")
    );
    assert_eq!(ledger_cache().read().unwrap().magpie_gateway.len(), 1);
    let (recs_reenabled, _) = collect_windowed_records(i64::MIN);
    assert!(
        recs_reenabled
            .iter()
            .any(|r| r.session.as_ref() == "magpie-evict-sess")
    );

    // Env-only disable within LEDGER_TTL (without set_magpie_ledger_disabled) also bypasses
    // the TTL short-circuit on ordinary digest_cached and evicts cached gateway records.
    {
        let _env_on =
            LedgerEnvVarGuard::set(MAGPIE_LEDGER_DISABLE_ENV, Some(std::ffi::OsStr::new("1")));
        let (gen_env_disabled, digest_env_disabled) = digest_cached(Period::Today, 10);
        assert!(gen_env_disabled > gen_reenabled);
        assert_eq!(digest_env_disabled.calls, 0);
        assert!(ledger_cache().read().unwrap().magpie_gateway.is_empty());
    }

    forget_transcripts();
    fs::remove_dir_all(&root).ok();
}

#[test]
fn magpie_gate_disables_settings_json_price_overrides_and_clears_cache() {
    let _lock = TEST_MUTEX.lock().unwrap();
    let _gate = MagpieGateGuard::new();
    let _env_disable = LedgerEnvVarGuard::set(MAGPIE_LEDGER_DISABLE_ENV, None);

    let root = tempdir();
    let home = root.join("home");
    let magpie_dir = home.join(".config").join("magpie");
    fs::create_dir_all(&magpie_dir).unwrap();
    fs::write(
        magpie_dir.join("settings.json"),
        r#"{
            "modelPrices": {
                "claude-sonnet-5": { "input": 99.0, "output": 199.0, "cache_read": 9.9, "cache_write": 19.9 },
                "*/custom-magpie-model": { "input": 7.5, "output": 15.0, "cache_read": 0.75, "cache_write": 0.0 }
            }
        }"#,
    )
    .unwrap();

    let cache = LocalMagpiePriceCache::default();

    // Enabled: reads local settings.json overrides and matches both exact and */bare keys.
    let overridden = price_for_with_local_magpie("claude-sonnet-5", &home, &cache);
    assert_eq!((overridden.input, overridden.output), (99.0, 199.0));
    let bare = price_for_with_local_magpie("relay/custom-magpie-model", &home, &cache);
    assert_eq!((bare.input, bare.output), (7.5, 15.0));

    // Disabled via atomic toggle: clears cached overrides, performs zero candidate probes,
    // and falls back to built-in catalog rates.
    set_magpie_ledger_disabled(true);
    let fallback = price_for_with_local_magpie("claude-sonnet-5", &home, &cache);
    let builtin = price_for("claude-sonnet-5");
    assert_eq!(
        (fallback.input, fallback.output),
        (builtin.input, builtin.output)
    );
    assert_eq!((fallback.input, fallback.output), (2.0, 10.0));
    assert!(lookup_local_magpie_price("claude-sonnet-5").is_none());
    assert!(
        cache
            .lookup_with_candidates("claude-sonnet-5", || {
                panic!("disabled gate must not probe settings.json candidates")
            })
            .is_none()
    );

    // Re-enabled: cache was cleared on disable, so it reloads settings.json cleanly.
    set_magpie_ledger_disabled(false);
    let reloaded = price_for_with_local_magpie("claude-sonnet-5", &home, &cache);
    assert_eq!((reloaded.input, reloaded.output), (99.0, 199.0));

    // Disabled via env override on a fresh cache: zero settings.json reads, built-in fallback.
    let fresh_cache = LocalMagpiePriceCache::default();
    {
        let _env_on =
            LedgerEnvVarGuard::set(MAGPIE_LEDGER_DISABLE_ENV, Some(std::ffi::OsStr::new("1")));
        let env_fallback = price_for_with_local_magpie("claude-sonnet-5", &home, &fresh_cache);
        assert_eq!((env_fallback.input, env_fallback.output), (2.0, 10.0));
        assert!(
            fresh_cache
                .lookup_with_candidates("claude-sonnet-5", || {
                    panic!("env-disabled gate must not probe settings.json candidates")
                })
                .is_none()
        );
    }

    fs::remove_dir_all(&root).ok();
}

#[test]
fn claude_and_codex_collect_normally_while_magpie_disabled() {
    let _lock = TEST_MUTEX.lock().unwrap();
    let _gate = MagpieGateGuard::new();
    let _env_disable = LedgerEnvVarGuard::set(MAGPIE_LEDGER_DISABLE_ENV, None);
    forget_transcripts();

    let root = tempdir();
    let home = root.join("home");
    let xdg = root.join("xdg");
    let db_path = root.join("usage_index.db");
    let claude_dir = home.join(".claude").join("projects").join("demo");
    let codex_dir = home
        .join(".codex")
        .join("sessions")
        .join("2026")
        .join("12")
        .join("26");
    let magpie_dir = home.join(".config").join("magpie");
    fs::create_dir_all(&claude_dir).unwrap();
    fs::create_dir_all(&codex_dir).unwrap();
    fs::create_dir_all(&magpie_dir).unwrap();
    fs::create_dir_all(&xdg).unwrap();

    let _env_home = LedgerEnvVarGuard::set("HOME", Some(home.as_os_str()));
    let _env_userprofile = LedgerEnvVarGuard::set("USERPROFILE", Some(home.as_os_str()));
    let _env_xdg = LedgerEnvVarGuard::set("XDG_CONFIG_HOME", Some(xdg.as_os_str()));
    let _env_db = LedgerEnvVarGuard::set("AGENTHUB_USAGE_INDEX_DB", Some(db_path.as_os_str()));

    let now_rfc = chrono::Utc::now().to_rfc3339();
    fs::write(
        claude_dir.join("s-claude.jsonl"),
        format!(
            r#"{{"type":"assistant","uuid":"u1","timestamp":"{now_rfc}","sessionId":"sess-claude","requestId":"req-1","cwd":"/repo","entrypoint":"sdk-cli","message":{{"id":"msg-1","model":"claude-sonnet-5","usage":{{"input_tokens":100,"output_tokens":50,"cache_read_input_tokens":20}}}}}}"#
        ),
    )
    .unwrap();
    fs::write(
        codex_dir.join("rollout-2026-12-26T10-00-00-01a15424.jsonl"),
        [
            format!(
                r#"{{"timestamp":"{now_rfc}","type":"session_meta","payload":{{"id":"01a15424","cwd":"/repo"}}}}"#
            ),
            format!(
                r#"{{"timestamp":"{now_rfc}","type":"turn_context","payload":{{"model":"gpt-5.6-sol"}}}}"#
            ),
            format!(
                r#"{{"timestamp":"{now_rfc}","type":"event_msg","payload":{{"type":"token_count","info":{{"total_token_usage":{{"input_tokens":400,"cached_input_tokens":100,"output_tokens":30,"total_tokens":430}}}}}}}}"#
            ),
        ]
        .join("\n"),
    )
    .unwrap();
    fs::write(
        magpie_dir.join("usage.jsonl"),
        format!(
            r#"{{"t":"{now_rfc}","agent":"claude","status":200,"served":"gemini-4-neon","in":999,"out":888,"session":"magpie-only-sess"}}"#
        ),
    )
    .unwrap();

    set_magpie_ledger_disabled(true);
    assert!(walk_stores_if_needed(true));
    assert!(ledger_cache().read().unwrap().magpie_gateway.is_empty());

    let (records, _) = collect_windowed_records(i64::MIN);
    assert!(
        records
            .iter()
            .any(|r| r.agent == "claude_code" && r.session.as_ref() == "sess-claude")
    );
    assert!(
        records
            .iter()
            .any(|r| r.agent == "codex" && r.session.as_ref() == "01a15424")
    );
    assert!(
        !records.iter().any(
            |r| r.session.as_ref() == "magpie-only-sess" || r.model.as_ref() == "gemini-4-neon"
        )
    );

    let d = digest(&records, Period::All, 10);
    assert_eq!(d.calls, 2);
    assert!(d.by.model.iter().any(|m| m.name == "claude-sonnet-5"));
    assert!(d.by.model.iter().any(|m| m.name == "gpt-5.6-sol"));
    assert!(!d.by.model.iter().any(|m| m.name == "gemini-4-neon"));

    forget_transcripts();
    fs::remove_dir_all(&root).ok();
}
