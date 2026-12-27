use super::*;

#[test]
fn read_magpie_usage_log_parses_served_model_precedence_errors_and_filters() {
    let _lock = TEST_MUTEX.lock().unwrap();
    let dir = tempdir();
    let log_path = dir.join("usage.jsonl");
    let lines = [
        // served takes precedence over model and req; session takes precedence over native_session
        r#"{"t":"2026-12-01T10:00:00.000Z","agent":"claude","served":"claude-opus-4-6","model":"claude-sonnet-4-6","req":"claude-haiku-4-5","in":1000,"out":200,"cache_read":500,"cache_write":100,"ms":1500,"ttft_ms":250,"session":"sess-served","native_session":"sess-native","provider":"anthropic-gw"}"#,
        // model takes precedence over req when served is absent; native_session fallback; session-unknown provider falls back
        r#"{"t":"2026-12-01T10:01:00.000Z","agent":"codex","model":"gpt-6.2-sol","req":"gpt-4o-mini","in":400,"out":100,"cache_read":0,"cache_write":0,"native_session":"sess-codex","provider":"session-unknown"}"#,
        // req fallback when served and model are absent; default "gateway" session; agy -> antigravity
        r#"{"t":"2026-12-01T10:02:00.000Z","agent":"agy","req":"gemini-4-neon","in":300,"out":50}"#,
        // rejected and handed_on entries must be skipped
        r#"{"t":"2026-12-01T10:03:00.000Z","agent":"claude","served":"claude-opus-4-6","in":10,"out":5,"rejected":true}"#,
        r#"{"t":"2026-12-01T10:03:01.000Z","agent":"claude","served":"claude-opus-4-6","in":10,"out":5,"handed_on":true}"#,
        // zero-token non-error entry must be skipped
        r#"{"t":"2026-12-01T10:03:02.000Z","agent":"claude","served":"claude-opus-4-6","in":0,"out":0,"cache_read":0,"cache_write":0}"#,
        // failed request keeps zero tokens, empty model, zero cost, and error label
        r#"{"t":"2026-12-01T10:04:00.000Z","agent":"gemini-cli","status":429,"err_type":"rate_limit","session":"sess-err"}"#,
    ];
    fs::write(&log_path, lines.join("\n")).unwrap();

    let records = read_magpie_usage_log(&log_path, &HashMap::new());
    assert_eq!(records.len(), 4);

    assert_eq!(records[0].agent, "claude_code");
    assert_eq!(records[0].model.as_ref(), "claude-opus-4-6");
    assert_eq!(records[0].session.as_ref(), "sess-served");
    assert_eq!(records[0].provider.as_ref(), "anthropic-gw");
    assert_eq!(records[0].input, 1000);
    assert_eq!(records[0].output, 200);
    assert_eq!(records[0].cache_read, 500);
    assert_eq!(records[0].cache_write, 100);
    assert_eq!(records[0].duration_ms, Some(1500));
    assert_eq!(records[0].ttft_ms, Some(250));
    assert_eq!(records[0].asked, records[0].t - 1500);
    assert!(records[0].error.is_none());

    assert_eq!(records[1].agent, "codex");
    assert_eq!(records[1].model.as_ref(), "gpt-6.2-sol");
    assert_eq!(records[1].session.as_ref(), "sess-codex");
    assert_ne!(records[1].provider.as_ref(), "session-unknown");

    assert_eq!(records[2].agent, "antigravity");
    assert_eq!(records[2].model.as_ref(), "gemini-4-neon");
    assert_eq!(records[2].session.as_ref(), "gateway");

    assert_eq!(records[3].agent, "gemini_cli");
    assert_eq!(records[3].model.as_ref(), "");
    assert_eq!(records[3].error.as_deref(), Some("rate_limit"));
    assert_eq!(records[3].cost, 0.0);
    assert_eq!(records[3].session.as_ref(), "sess-err");

    fs::remove_dir_all(&dir).ok();
}

#[test]
fn update_magpie_gateway_calls_tracks_file_changes_and_removals() {
    let _lock = TEST_MUTEX.lock().unwrap();
    forget_transcripts();
    let home = tempdir();
    let magpie_dir = home.join(".config").join("magpie");
    fs::create_dir_all(&magpie_dir).unwrap();
    let log_path = magpie_dir.join("usage.jsonl");

    let line1 = r#"{"t":"2026-12-01T11:00:00.000Z","agent":"claude","served":"claude-opus-4-6","in":500,"out":120,"session":"sess-gw-1"}"#;
    fs::write(&log_path, format!("{line1}\n")).unwrap();

    assert!(update_magpie_gateway_calls(&home, &HashMap::new()));
    {
        let mut guard = ledger_cache().write().unwrap();
        guard.walked_at = Some(Instant::now());
        let (_, recs) = guard
            .magpie_gateway
            .get(&log_path)
            .expect("magpie log cached");
        assert_eq!(recs.len(), 1);
        assert_eq!(recs[0].model.as_ref(), "claude-opus-4-6");
    }

    // Unchanged file mark must return false without re-parsing.
    assert!(!update_magpie_gateway_calls(&home, &HashMap::new()));

    // Appending a second line must trigger re-read and update cached records.
    let line2 = r#"{"t":"2026-12-01T11:01:00.000Z","agent":"codex","served":"gpt-6.2-astra","in":900,"out":300,"session":"sess-gw-2"}"#;
    fs::write(&log_path, format!("{line1}\n{line2}\n")).unwrap();
    assert!(update_magpie_gateway_calls(&home, &HashMap::new()));
    {
        let guard = ledger_cache().read().unwrap();
        let (_, recs) = guard
            .magpie_gateway
            .get(&log_path)
            .expect("magpie log updated");
        assert_eq!(recs.len(), 2);
    }

    // Removing the file must evict its entry from cache.
    fs::remove_file(&log_path).unwrap();
    assert!(update_magpie_gateway_calls(&home, &HashMap::new()));
    {
        let guard = ledger_cache().read().unwrap();
        assert!(!guard.magpie_gateway.contains_key(&log_path));
    }

    forget_transcripts();
    fs::remove_dir_all(&home).ok();
}

#[test]
fn cold_rollup_deduplicates_magpie_gateway_against_cold_sqlite_and_respects_exclusions() {
    let _lock = TEST_MUTEX.lock().unwrap();
    forget_transcripts();
    let dir = tempdir();
    let db_path = dir.join("usage_magpie_cold_dedup.db");
    let _db_guard = set_test_index_db(Some(db_path.clone()));

    let now = chrono::Local::now().timestamp_millis();
    let day = 86_400_000i64;
    let cold_file = dir.join("cold-claude.jsonl");
    let dirty_file = dir.join("dirty-claude.jsonl");
    let hot_file = dir.join("hot-claude.jsonl");
    let gw_file = dir.join("magpie-usage.jsonl");

    // Cold archived records in SQLite:
    // - cold_a: matched by gateway via same session (outside 15s window)
    // - cold_b: matched by gateway via <= 15s window (different session)
    let mut cold_a = record(now - 5 * day, "claude_code", "claude-opus-4-6", 1200, 300);
    cold_a.session = intern("sess-cold-a");
    cold_a.provider = intern("anthropic");
    cold_a.cache_read = 4000;
    cold_a.cost = 0.04;

    let mut cold_b = record(now - 4 * day, "claude_code", "claude-sonnet-4-6", 800, 250);
    cold_b.session = intern("sess-cold-b-local");
    cold_b.provider = intern("anthropic");
    cold_b.cache_read = 1500;
    cold_b.cost = 0.02;

    // Dirty removal record still present in SQLite, pending deletion:
    // its matching gateway record must NOT be suppressed.
    let mut dirty_c = record(now - 3 * day, "claude_code", "claude-opus-4-6", 600, 180);
    dirty_c.session = intern("sess-dirty-c");
    dirty_c.provider = intern("anthropic");
    dirty_c.cache_read = 900;
    dirty_c.cost = 0.015;

    // Hot RAM record:
    let mut hot_d = record(now - 60_000, "claude_code", "claude-opus-4-6", 500, 140);
    hot_d.session = intern("sess-hot-d");
    hot_d.provider = intern("anthropic");
    hot_d.cache_read = 700;
    hot_d.cost = 0.012;

    let mut db = UsageIndexDb::open(&db_path).unwrap();
    // Verify composite dedup index was created by UsageIndexDb::open().
    let idx_exists: i64 = rusqlite::Connection::open(&db_path)
        .unwrap()
        .query_row(
            "SELECT COUNT(*) FROM sqlite_master WHERE type = 'index' AND name = 'idx_usage_records_dedup'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(idx_exists, 1, "idx_usage_records_dedup must exist");

    db.upsert_files(&[
        ColdSpillItem {
            path: cold_file.clone(),
            source: "claude",
            file_len: 1000,
            modified_ms: now - 4 * day,
            records: vec![cold_a.clone(), cold_b.clone()],
        },
        ColdSpillItem {
            path: dirty_file.clone(),
            source: "claude",
            file_len: 500,
            modified_ms: now - 3 * day,
            records: vec![dirty_c.clone()],
        },
    ])
    .unwrap();
    drop(db);

    // Gateway candidates:
    // 1. Duplicate of cold_a (same session, 60s later) -> suppressed by cold SQLite
    let mut gw_dup_cold_a = cold_a.clone();
    gw_dup_cold_a.t += 60_000;
    // 2. Duplicate of cold_b (different session, 5s later) -> suppressed by cold SQLite
    let mut gw_dup_cold_b = cold_b.clone();
    gw_dup_cold_b.t += 5_000;
    gw_dup_cold_b.session = intern("gateway");
    // 3. Matches dirty_c, which is in dirty_db_removals -> MUST be kept
    let gw_dirty_c = dirty_c.clone();
    // 4. Duplicate of hot_d -> suppressed by hot RAM
    let mut gw_dup_hot_d = hot_d.clone();
    gw_dup_hot_d.t += 2_000;
    // 5. Genuinely gateway-only call -> MUST be kept
    let mut gw_only_e = record(now - 2 * day, "codex", "gpt-6.2-astra", 2100, 420);
    gw_only_e.session = intern("sess-gw-only");
    gw_only_e.provider = intern("magpie");
    gw_only_e.cache_read = 300;
    gw_only_e.cost = 0.035;

    {
        let mut guard = ledger_cache().write().unwrap();
        guard.walked_at = Some(Instant::now());
        guard.cold_loaded = true;
        guard.generation = 1;
        guard.cold_manifest.insert(
            cold_file.clone(),
            IndexedFileMeta {
                source: "claude".to_owned(),
                file_len: 1000,
                modified_ms: now - 4 * day,
                min_t: Some(cold_a.t),
                max_t: Some(cold_b.t),
            },
        );
        guard.dirty_db_removals.insert(dirty_file.clone());
        guard.files.insert(
            cold_file.clone(),
            TranscriptState {
                offset: 1000,
                seen_len: 1000,
                modified_ms: now - 4 * day,
                cold_archived: true,
                index_pruned: true,
                ..TranscriptState::default()
            },
        );
        guard.files.insert(
            hot_file.clone(),
            TranscriptState {
                offset: 400,
                seen_len: 400,
                modified_ms: now - 60_000,
                calls: vec![hot_d.clone()],
                ..TranscriptState::default()
            },
        );
        guard.magpie_gateway.insert(
            gw_file.clone(),
            (
                FileMark {
                    len: 2048,
                    modified_ms: now - 30_000,
                },
                vec![
                    gw_dup_cold_a,
                    gw_dup_cold_b,
                    gw_dirty_c,
                    gw_dup_hot_d,
                    gw_only_e.clone(),
                ],
            ),
        );
        guard.recompute_cold_max_t();
    }

    let (hot_records, _exclude_hot, dirty_empty, gateway_cold_ok) = collect_hot_only_records();
    assert!(!dirty_empty);
    assert!(gateway_cold_ok);
    // Hot records should contain hot_d + gw_dirty_c + gw_only_e (3 records),
    // with gw_dup_cold_a, gw_dup_cold_b, and gw_dup_hot_d all deduplicated.
    assert_eq!(hot_records.len(), 3);

    // Cold rollup digest path must match collect_windowed_records() + digest() exactly.
    let (windowed, cold_ok) = collect_windowed_records(i64::MIN);
    assert!(cold_ok);
    assert_eq!(windowed.len(), 5); // cold_a, cold_b, hot_d, gw_dirty_c, gw_only_e
    let raw = digest(&windowed, Period::All, 20);
    let (_, fast) = digest_cached_inner(Period::All, 20, false);

    assert_eq!(fast.calls, raw.calls);
    assert_eq!(fast.input, raw.input);
    assert_eq!(fast.output, raw.output);
    assert_eq!(fast.cache_read, raw.cache_read);
    assert_eq!(fast.tokens, raw.tokens);
    assert!((fast.cost - raw.cost).abs() < 1e-6);

    // When usage_index.db cannot be opened read-only while unmatched gateway candidates
    // exist, gateway_cold_ok must be false and digest_cached_inner must not cache partial digests.
    {
        let mut guard = ledger_cache().write().unwrap();
        guard.digests.clear();
        guard.heat_cache = None;
    }
    let missing_db_guard = set_test_index_db(Some(dir.join("missing.db")));
    let (_, _, _, missing_gw_ok) = collect_hot_only_records();
    assert!(!missing_gw_ok);
    let _ = digest_cached_inner(Period::All, 20, false);
    assert!(
        ledger_cache().read().unwrap().digests.is_empty(),
        "partial digest must not be cached when gateway cold DB check fails"
    );
    drop(missing_db_guard);

    forget_transcripts();
    fs::remove_dir_all(&dir).ok();
}
