use std::collections::BTreeMap;
use std::sync::atomic::{AtomicU64, Ordering};

use super::*;

struct TempFixtureDir {
    path: PathBuf,
}

impl TempFixtureDir {
    fn new(label: &str) -> Self {
        static SEQ: AtomicU64 = AtomicU64::new(0);
        let id = SEQ.fetch_add(1, Ordering::Relaxed);
        let path = std::env::temp_dir().join(format!(
            "agenthub-magpie-parity-{}-{}-{}",
            label,
            std::process::id(),
            id
        ));
        fs::create_dir_all(&path).expect("create isolated temp fixture dir");
        Self { path }
    }

    fn path(&self) -> &Path {
        &self.path
    }

    fn write_usage_jsonl(&self, content: &str) -> PathBuf {
        let dir = self.path.join(".config").join("magpie");
        fs::create_dir_all(&dir).expect("create temp .config/magpie dir");
        let file = dir.join("usage.jsonl");
        fs::write(&file, content).expect("write synthetic usage.jsonl");
        file
    }
}

impl Drop for TempFixtureDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.path);
    }
}

struct MagpieSourceGuard;

impl MagpieSourceGuard {
    fn set(source: MagpieUsageSource) -> Self {
        let _ = set_magpie_usage_source(source);
        Self
    }
}

impl Drop for MagpieSourceGuard {
    fn drop(&mut self) {
        let _ = set_magpie_usage_source(MagpieUsageSource::Builtin);
        forget_transcripts();
    }
}

/// Deterministic offline parity summary for comparing built-in `read_magpie_usage_log`
/// output against future P3 plugin output under the exact same methodology.
#[derive(Debug, Clone, PartialEq, Eq)]
struct MagpieParitySummary {
    total_requests: usize,
    failed_requests: usize,
    recovered_requests: usize,
    retried_requests: usize,
    input_tokens: u64,
    output_tokens: u64,
    cache_read_tokens: u64,
    cache_write_tokens: u64,
    total_cost_micros: i64,
    by_agent: BTreeMap<String, usize>,
    by_model: BTreeMap<String, usize>,
    by_error: BTreeMap<String, usize>,
}

fn summarize_magpie_records(records: &[LedgerRecord]) -> MagpieParitySummary {
    let mut summary = MagpieParitySummary {
        total_requests: records.len(),
        failed_requests: 0,
        recovered_requests: 0,
        retried_requests: 0,
        input_tokens: 0,
        output_tokens: 0,
        cache_read_tokens: 0,
        cache_write_tokens: 0,
        total_cost_micros: 0,
        by_agent: BTreeMap::new(),
        by_model: BTreeMap::new(),
        by_error: BTreeMap::new(),
    };
    let mut total_cost = 0.0_f64;

    for rec in records {
        if rec.error.is_some() && !rec.recovered {
            summary.failed_requests += 1;
        }
        if rec.recovered {
            summary.recovered_requests += 1;
        }
        if rec.retried {
            summary.retried_requests += 1;
        }
        summary.input_tokens = summary.input_tokens.saturating_add(rec.input);
        summary.output_tokens = summary.output_tokens.saturating_add(rec.output);
        summary.cache_read_tokens = summary.cache_read_tokens.saturating_add(rec.cache_read);
        summary.cache_write_tokens = summary.cache_write_tokens.saturating_add(rec.cache_write);
        total_cost += rec.cost;
        *summary.by_agent.entry(rec.agent.to_owned()).or_insert(0) += 1;
        if !rec.model.is_empty() {
            *summary
                .by_model
                .entry(rec.model.as_ref().to_owned())
                .or_insert(0) += 1;
        }
        if let Some(err) = rec.error.as_deref() {
            *summary.by_error.entry(err.to_owned()).or_insert(0) += 1;
        }
    }
    summary.total_cost_micros = (total_cost * 1_000_000.0).round() as i64;
    summary
}

/// Synthetic Magpie `usage.jsonl` corpus covering normal requests, agent/model
/// normalization, provider fallbacks, failed requests, retry recovery, rejected
/// lines, malformed lines, and exact duplicate records.
const SYNTHETIC_MAGPIE_USAGE_CORPUS: &str = r#"{"t":"2026-10-15T10:00:00.000Z","agent":"claude","status":200,"served":"cloud/claude-sonnet-5[1m]","model":"ignored-model","req":"ignored-req","in":1000,"out":200,"cache_read":500,"cache_write":100,"ms":1500,"ttft_ms":250,"session":"sess-claude-1","provider":"Anthropic"}
{"t":"2026-10-15T10:00:00.000Z","agent":"claude_code","status":200,"served":"cloud/claude-sonnet-5[1m]","in":1000,"out":200,"cache_read":500,"cache_write":100,"ms":1500,"ttft_ms":250,"session":"sess-claude-1","provider":"Anthropic"}
{"t":"2026-10-15T10:01:00.000Z","agent":"claude-desktop","status":200,"model":"models/claude-opus-4-6[1M]","in":400,"out":100,"cache_read":0,"cache_write":0,"ms":900,"native_session":"sess-desktop-1","provider":"session-unknown"}
{"t":"2026-10-15T10:02:00.000Z","agent":"codex","status":200,"req":"gpt-5","in":300,"out":50,"ms":400,"ttft_ms":80}
{"t":"2026-10-15T10:03:00.000Z","agent":"gemini-cli","status":200,"served":"gemini-3.5-flash","in":250,"out":75,"session":"sess-gemini-1"}
{"t":"2026-10-15T10:04:00.000Z","agent":"agy","status":200,"served":"gemini-3.5-pro","in":200,"out":60,"session":"sess-agy-1"}
{"t":"2026-10-15T10:05:00.000Z","agent":"grok","status":200,"served":"grok-4","in":150,"out":40,"session":"sess-grok-1"}
{"t":"2026-10-15T10:06:00.000Z","agent":"opencode","status":200,"served":"glm-5","in":120,"out":30,"session":"sess-zcode-1"}
{"t":"2026-10-15T10:07:00.000Z","agent":"unknown-client","status":200,"served":"claude-haiku-4-5","in":80,"out":20,"session":"sess-fallback-1"}
{"t":"2026-10-15T10:08:00.000Z","agent":"claude-code","status":429,"err_type":"rate_limit","err":"too many requests","served":"claude-sonnet-5","in":0,"out":0,"session":"sess-retry-1"}
{"t":"2026-10-15T10:08:05.000Z","agent":"claude-code","status":200,"served":"claude-sonnet-5","in":500,"out":125,"ms":1100,"ttft_ms":180,"session":"sess-retry-1"}
{"t":"2026-10-15T10:09:00.000Z","agent":"codex","status":503,"err":"upstream_unavailable","in":0,"out":0,"session":"sess-err-1"}
{"t":"2026-10-15T10:10:00.000Z","agent":"gemini","status":500,"session":"sess-err-2"}
{"t":"2026-10-15T10:11:00.000Z","agent":"claude","status":200,"served":"claude-sonnet-5","in":999,"out":999,"rejected":true,"session":"sess-rejected"}
{"t":"2026-10-15T10:12:00.000Z","agent":"claude","status":200,"served":"claude-sonnet-5","in":999,"out":999,"handed_on":true,"session":"sess-handed-on"}
{not-valid-json}

{"t":"not-a-timestamp","agent":"claude","status":200,"served":"claude-sonnet-5","in":100,"out":50}
{"t":"2026-10-15T10:13:00.000Z","agent":"claude","status":200,"in":100,"out":50}
{"t":"2026-10-15T10:14:00.000Z","agent":"claude","status":200,"served":"claude-sonnet-5","in":0,"out":0,"cache_read":0,"cache_write":0}
"#;

#[test]
fn offline_magpie_parity_corpus_exercises_normal_failed_rejected_and_dedupe() {
    let dir = TempFixtureDir::new("corpus");
    let usage_path = dir.write_usage_jsonl(SYNTHETIC_MAGPIE_USAGE_CORPUS);

    let mut routed = HashMap::new();
    routed.insert("codex".to_owned(), "CustomCodexGateway".to_owned());

    let mut records = read_magpie_usage_log(&usage_path, &routed);
    // 13 accepted lines before dedupe (12 unique + 1 exact duplicate of the first record).
    // The 7 rejected/handed_on/malformed/blank/invalid-t/no-model/zero-token lines are dropped.
    assert_eq!(records.len(), 13);

    // Verify field normalization and attribution on raw parsed records.
    let first = &records[0];
    assert_eq!(first.agent, "claude_code");
    assert_eq!(first.model.as_ref(), "claude-sonnet-5");
    assert_eq!(first.provider.as_ref(), "Anthropic");
    assert_eq!(first.session.as_ref(), "sess-claude-1");
    assert_eq!(first.duration_ms, Some(1500));
    assert_eq!(first.ttft_ms, Some(250));
    assert_eq!(first.asked, first.t - 1500);
    assert!(first.error.is_none());
    assert!(first.cost > 0.0);

    let desktop = records
        .iter()
        .find(|r| r.session.as_ref() == "sess-desktop-1")
        .expect("desktop record");
    assert_eq!(desktop.agent, "claude_desktop");
    assert_eq!(desktop.model.as_ref(), "claude-opus-4-6");
    assert_eq!(desktop.provider.as_ref(), "Anthropic");

    let codex_ok = records
        .iter()
        .find(|r| r.agent == "codex" && r.error.is_none())
        .expect("codex success record");
    assert_eq!(codex_ok.model.as_ref(), "gpt-5");
    assert_eq!(codex_ok.session.as_ref(), "gateway");
    assert_eq!(codex_ok.provider.as_ref(), "CustomCodexGateway");

    let http_err = records
        .iter()
        .find(|r| r.session.as_ref() == "sess-err-2")
        .expect("http 500 error record");
    assert_eq!(http_err.agent, "gemini_cli");
    assert_eq!(http_err.error.as_deref(), Some("http_error"));
    assert_eq!(http_err.model.as_ref(), "");
    assert_eq!(http_err.cost, 0.0);

    // Apply the exact ledger post-processing pipeline: sort desc, dedupe, mark_retries.
    records.sort_by_key(|r| std::cmp::Reverse(r.t));
    dedupe(&mut records);
    mark_retries(&mut records);

    assert_eq!(records.len(), 12, "exact duplicate line must collapse");

    let summary = summarize_magpie_records(&records);
    assert_eq!(summary.total_requests, 12);
    assert_eq!(summary.failed_requests, 2);
    assert_eq!(summary.recovered_requests, 1);
    assert_eq!(summary.retried_requests, 1);
    assert_eq!(summary.input_tokens, 3_000);
    assert_eq!(summary.output_tokens, 700);
    assert_eq!(summary.cache_read_tokens, 500);
    assert_eq!(summary.cache_write_tokens, 100);
    assert_eq!(
        summary.by_agent,
        BTreeMap::from([
            ("antigravity".to_owned(), 1),
            ("claude_code".to_owned(), 4),
            ("claude_desktop".to_owned(), 1),
            ("codex".to_owned(), 2),
            ("gemini_cli".to_owned(), 2),
            ("grok_build".to_owned(), 1),
            ("zcode".to_owned(), 1),
        ])
    );
    assert_eq!(
        summary.by_error,
        BTreeMap::from([
            ("http_error".to_owned(), 1),
            ("rate_limit".to_owned(), 1),
            ("upstream_unavailable".to_owned(), 1),
        ])
    );

    // Same-methodology parity check against `digest(..., Period::All, ...)`.
    let d = digest(&records, Period::All, 20);
    assert_eq!(d.calls as usize, summary.total_requests);
    assert_eq!(d.errors as usize, summary.failed_requests);
    assert_eq!(d.recovered as usize, summary.recovered_requests);
    assert_eq!(d.retried as usize, summary.retried_requests);
    assert_eq!(d.input, summary.input_tokens);
    assert_eq!(d.output, summary.output_tokens);
    assert_eq!(d.cache_read, summary.cache_read_tokens);
    assert_eq!(d.cache_write, summary.cache_write_tokens);
}

#[test]
fn gateway_vs_local_deduplication_matches_session_and_window_rules() {
    let _lock = super::tests::TEST_MUTEX
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    let _guard = MagpieSourceGuard::set(MagpieUsageSource::Builtin);
    forget_transcripts();

    let dir = TempFixtureDir::new("dedupe");
    let t_base = DateTime::parse_from_rfc3339("2026-10-15T12:00:00.000Z")
        .unwrap()
        .timestamp_millis();

    let local_record = LedgerRecord {
        t: t_base,
        asked: t_base - 1_000,
        agent: "claude_code",
        provider: intern("Anthropic"),
        model: intern("claude-sonnet-5"),
        session: intern("sess-local-1"),
        cwd: intern(""),
        input: 500,
        output: 120,
        cache_read: 50,
        cache_write: 0,
        duration_ms: Some(1_000),
        ttft_ms: None,
        error: None,
        cost: calc_cost_split("claude-sonnet-5", 500, 120, 50, 0),
        retried: false,
        recovered: false,
    };

    // 1. Same session + same tokens (even 60s later) -> deduplicated against local.
    // 2. Different session + same tokens within 15s -> deduplicated against local.
    // 3. Different session + same tokens 60s later -> kept as distinct gateway call.
    let gw_jsonl = concat!(
        r#"{"t":"2026-10-15T12:01:00.000Z","agent":"claude_code","status":200,"served":"claude-sonnet-5","in":500,"out":120,"cache_read":50,"session":"sess-local-1"}"#,
        "\n",
        r#"{"t":"2026-10-15T12:00:10.000Z","agent":"claude_code","status":200,"served":"claude-sonnet-5","in":500,"out":120,"cache_read":50,"session":"sess-other-1"}"#,
        "\n",
        r#"{"t":"2026-10-15T12:01:00.000Z","agent":"claude_code","status":200,"served":"claude-sonnet-5","in":500,"out":120,"cache_read":50,"session":"sess-distinct-gw"}"#,
        "\n"
    );
    let gw_path = dir.write_usage_jsonl(gw_jsonl);
    let gw_records = read_magpie_usage_log(&gw_path, &HashMap::new());
    assert_eq!(gw_records.len(), 3);

    {
        let mut cache = ledger_cache().write().unwrap();
        let mut ts = TranscriptState::default();
        ts.calls.push(local_record);
        cache.files.insert(dir.path().join("local.jsonl"), ts);
        cache.magpie_gateway.insert(
            gw_path,
            (
                FileMark {
                    len: gw_jsonl.len() as u64,
                    modified_ms: t_base,
                },
                gw_records,
            ),
        );
    }

    let (windowed, _) = collect_windowed_records(i64::MIN);
    assert_eq!(windowed.len(), 2);
    assert!(
        windowed
            .iter()
            .any(|r| r.session.as_ref() == "sess-local-1")
    );
    assert!(
        windowed
            .iter()
            .any(|r| r.session.as_ref() == "sess-distinct-gw")
    );

    let (hot_only, _, _, _) = collect_hot_only_records();
    assert_eq!(hot_only.len(), 2);
    assert!(
        hot_only
            .iter()
            .any(|r| r.session.as_ref() == "sess-local-1")
    );
    assert!(
        hot_only
            .iter()
            .any(|r| r.session.as_ref() == "sess-distinct-gw")
    );
}

#[test]
fn magpie_source_defaults_to_builtin() {
    let _lock = super::tests::TEST_MUTEX
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    assert_eq!(magpie_usage_source(), MagpieUsageSource::Builtin);
    assert!(is_builtin_magpie_enabled());
}

#[test]
fn enabling_plugin_source_disables_builtin_collection_and_clears_cache() {
    let _lock = super::tests::TEST_MUTEX
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    let _guard = MagpieSourceGuard::set(MagpieUsageSource::Builtin);
    forget_transcripts();

    let dir = TempFixtureDir::new("switch");
    let usage_path = dir.write_usage_jsonl(
        r#"{"t":"2026-10-15T10:00:00.000Z","agent":"claude","status":200,"served":"claude-sonnet-5","in":200,"out":50,"session":"sess-gw-only"}
"#,
    );

    // Built-in mode ingests the synthetic temp-dir log into `magpie_gateway`.
    let changed = update_magpie_gateway_calls(dir.path(), &HashMap::new());
    assert!(changed);
    {
        let mut cache = ledger_cache().write().unwrap();
        assert!(cache.magpie_gateway.contains_key(&usage_path));
        cache.digests.insert(
            ("all", 0, "2026-10-15".to_owned()),
            Arc::new(LedgerDigest::default()),
        );
        cache.heat_cache = Some(("2026-10-15".to_owned(), Vec::new()));
    }
    let gen_before = ledger_cache().read().unwrap().generation;

    // Switching to Plugin mode atomically clears `magpie_gateway` and invalidates derived caches.
    let prev = set_magpie_usage_source(MagpieUsageSource::Plugin);
    assert_eq!(prev, MagpieUsageSource::Builtin);
    assert_eq!(magpie_usage_source(), MagpieUsageSource::Plugin);
    assert!(!is_builtin_magpie_enabled());
    {
        let cache = ledger_cache().read().unwrap();
        assert!(cache.magpie_gateway.is_empty());
        assert!(cache.digests.is_empty());
        assert!(cache.heat_cache.is_none());
        assert!(cache.generation > gen_before);
    }

    // While Plugin mode is active, `update_magpie_gateway_calls` is disabled and never re-ingests.
    let changed_while_plugin = update_magpie_gateway_calls(dir.path(), &HashMap::new());
    assert!(!changed_while_plugin);
    assert!(ledger_cache().read().unwrap().magpie_gateway.is_empty());
}

#[test]
fn plugin_source_excludes_magpie_gateway_from_windowed_and_hot_only_collectors() {
    let _lock = super::tests::TEST_MUTEX
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    let _guard = MagpieSourceGuard::set(MagpieUsageSource::Plugin);
    forget_transcripts();

    let dir = TempFixtureDir::new("exclude");
    let gw_path = dir.write_usage_jsonl(
        r#"{"t":"2026-10-15T10:00:00.000Z","agent":"claude","status":200,"served":"claude-sonnet-5","in":300,"out":80,"session":"sess-stale-gw"}
"#,
    );
    let gw_records = read_magpie_usage_log(&gw_path, &HashMap::new());
    assert_eq!(gw_records.len(), 1);

    // Even if stale `magpie_gateway` state were present in cache under Plugin mode,
    // both windowed and hot-only collectors must exclude it and update must clear it.
    {
        let mut cache = ledger_cache().write().unwrap();
        cache.magpie_gateway.insert(
            gw_path,
            (
                FileMark {
                    len: 100,
                    modified_ms: 1,
                },
                gw_records,
            ),
        );
    }

    let (windowed, _) = collect_windowed_records(i64::MIN);
    assert!(
        windowed.is_empty(),
        "Plugin mode must not merge magpie_gateway in collect_windowed_records"
    );

    let (hot_only, _, _, _) = collect_hot_only_records();
    assert!(
        hot_only.is_empty(),
        "Plugin mode must not merge magpie_gateway in collect_hot_only_records"
    );

    // Calling `update_magpie_gateway_calls` under Plugin mode clears the stale entry.
    assert!(update_magpie_gateway_calls(dir.path(), &HashMap::new()));
    assert!(ledger_cache().read().unwrap().magpie_gateway.is_empty());

    // Switching back to Builtin re-enables built-in ingestion cleanly.
    let prev = set_magpie_usage_source(MagpieUsageSource::Builtin);
    assert_eq!(prev, MagpieUsageSource::Plugin);
    assert!(update_magpie_gateway_calls(dir.path(), &HashMap::new()));
    let (windowed_after, _) = collect_windowed_records(i64::MIN);
    assert_eq!(windowed_after.len(), 1);
    assert_eq!(windowed_after[0].session.as_ref(), "sess-stale-gw");
}
