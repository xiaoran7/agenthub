use super::digest_agg::{
    FastMap, FxBuildHasher, HeatCalendarBuilder, LocalTzCache, SeriesPointAgg, SessionAgg,
    accumulate_agg, finalize_series_and_breakdown, finalize_session_rows,
};
use super::*;

/// What the page's overview needs from the calls of one period: the totals,
/// the series the trend is drawn from, the ranking dimensions, the heatmap's
/// days, the sessions' rows and the request list.
#[derive(Debug, Default, Serialize)]
pub struct LedgerDigest {
    pub period: &'static str,
    /// The first and last days the period covers, as `YYYY-MM-DD` in local
    /// time.
    pub from: String,
    pub to: String,
    /// The heatmap's window: 53 weeks ending today, whatever the period is —
    /// the calendar is about the year, the totals are about the period.
    pub heat_from: String,
    pub heat_to: String,
    pub calls: u64,
    pub sessions: u64,
    pub input: u64,
    pub output: u64,
    pub cache_read: u64,
    pub cache_write: u64,
    pub tokens: u64,
    pub cost: f64,
    /// Calls that failed and nothing answered.
    pub errors: u64,
    /// Failed calls a later try answered.
    pub recovered: u64,
    /// Calls that answered an earlier failure.
    pub retried: u64,
    /// The period's measured speed and whole-turn floor, summed over every
    /// reply the same way the rankings are (see [`Timing`]).
    #[serde(flatten)]
    pub timing: Timing,
    /// Calls grouped into the period's buckets: hours for a day, days for a
    /// week, weeks for longer spans.
    pub series: Vec<SeriesPoint>,
    /// One entry per ranking dimension: model, model at its agent, agent.
    pub by: Breakdown,
    /// One row per local day with activity, for the heatmap.
    pub heat: Vec<DayPoint>,
    /// One row per session, newest first.
    pub session_rows: Vec<SessionRow>,
    /// The most recent calls, newest first, for the request table.
    pub recent: Vec<LedgerRecord>,
}

#[derive(Debug, Default, Serialize)]
pub struct SeriesPoint {
    /// The bucket's start, in milliseconds since the epoch.
    pub t: i64,
    pub calls: u64,
    pub input: u64,
    pub output: u64,
    pub cache_read: u64,
    pub cache_write: u64,
    pub tokens: u64,
    pub cost: f64,
    pub errors: u64,
    /// The bucket's own floor, over every reply in it (see [`Timing`]). A
    /// speed is not a share of anything, so the chart draws it as a track
    /// with each model's mark on it.
    #[serde(flatten)]
    pub timing: Timing,
    /// The bucket's calls by each ranking dimension, so the chart can stack
    /// them in the ranking's colours. Only the ids that were active in the
    /// bucket are here; the chart fills the rest with zero.
    pub by: SeriesBy,
}

#[derive(Debug, Default, Serialize)]
pub struct SeriesBy {
    pub model: HashMap<String, Part>,
    pub model_at: HashMap<String, Part>,
    pub agent: HashMap<String, Part>,
    pub provider: HashMap<String, Part>,
}

#[derive(Debug, Default, Clone, Serialize)]
pub struct Part {
    pub calls: u64,
    pub tokens: u64,
    pub output: u64,
    pub cost: f64,
    /// The floor of the replies of this part: their output over the whole
    /// turn each was asked in (see [`Timing`]).
    #[serde(flatten)]
    pub timing: Timing,
}

/// The speed a group of replies reads at, as magpie tells it for a file
/// source: one figure, a floor.
///
/// A transcript file never says when an answer began — its first line is the
/// first content block, not the first token — so a reply's speed after its
/// first token cannot be measured from it. What the file does say is when the
/// reply was asked for and when it ended, and the tokens over that whole turn
/// are the least the reply wrote at. A speed is summed, not averaged: the
/// group's output over the group's time. An average of per-reply rates lets
/// one short, fast reply stand for a long, slow one.
#[derive(Debug, Default, Clone, Serialize)]
pub struct Timing {
    pub decode_out: u64,
    pub decode_ms: u64,
    pub decode_n: u64,
    pub ttft_ms: u64,
    pub ttft_n: u64,
    pub floor_out: u64,
    pub floor_ms: u64,
    pub floor_n: u64,
}

impl Timing {
    pub(crate) fn observe(&mut self, record: &LedgerRecord) {
        if let Some(ttft) = record.measured_ttft_ms() {
            self.ttft_ms = self.ttft_ms.saturating_add(ttft);
            self.ttft_n = self.ttft_n.saturating_add(1);
        }
        if let Some(w) = record.decode_window_ms() {
            self.decode_out = self.decode_out.saturating_add(record.output);
            self.decode_ms = self.decode_ms.saturating_add(w);
            self.decode_n = self.decode_n.saturating_add(1);
        } else if let Some(ms) = record.floor_ms() {
            self.floor_out = self.floor_out.saturating_add(record.output);
            self.floor_ms = self.floor_ms.saturating_add(ms);
            self.floor_n = self.floor_n.saturating_add(1);
        }
    }

    #[inline]
    pub(crate) fn merge(&mut self, other: &Timing) {
        self.decode_out = self.decode_out.saturating_add(other.decode_out);
        self.decode_ms = self.decode_ms.saturating_add(other.decode_ms);
        self.decode_n = self.decode_n.saturating_add(other.decode_n);
        self.ttft_ms = self.ttft_ms.saturating_add(other.ttft_ms);
        self.ttft_n = self.ttft_n.saturating_add(other.ttft_n);
        self.floor_out = self.floor_out.saturating_add(other.floor_out);
        self.floor_ms = self.floor_ms.saturating_add(other.floor_ms);
        self.floor_n = self.floor_n.saturating_add(other.floor_n);
    }

    /// Measured decode speed in tokens per second; 0 when none measured.
    pub fn decode_speed(&self) -> f64 {
        if self.decode_ms == 0 {
            0.0
        } else {
            self.decode_out as f64 / (self.decode_ms as f64 / 1000.0)
        }
    }

    /// The least the replies wrote at, in tokens a second; 0 for none timed.
    pub fn floor(&self) -> f64 {
        if self.floor_ms == 0 {
            0.0
        } else {
            self.floor_out as f64 / (self.floor_ms as f64 / 1000.0)
        }
    }
}

#[derive(Debug, Default, Serialize)]
pub struct Breakdown {
    pub model: Vec<RankRow>,
    pub model_at: Vec<RankRow>,
    pub agent: Vec<RankRow>,
    pub provider: Vec<RankRow>,
}

#[derive(Debug, Clone, Default, Serialize)]
pub struct RankRow {
    pub id: String,
    pub name: String,
    /// The agent of a `model_at` row (`claude_code` and so on).
    #[serde(skip_serializing_if = "String::is_empty")]
    pub agent: String,
    pub calls: u64,
    pub input: u64,
    pub output: u64,
    pub cache_read: u64,
    pub cache_write: u64,
    pub tokens: u64,
    pub cost: f64,
    pub errors: u64,
    /// The row's speed and floor (see [`Timing`]).
    #[serde(flatten)]
    pub timing: Timing,
}

#[derive(Debug, Clone, Default, Serialize)]
pub struct DayPoint {
    /// `YYYY-MM-DD`, local.
    pub date: String,
    pub calls: u64,
    pub tokens: u64,
    pub cost: f64,
    pub errors: u64,
}

/// One session of the period, as the 会话 and 上下文 tabs read it.
#[derive(Debug, Default, Serialize)]
pub struct SessionRow {
    pub id: String,
    /// The agent the session's calls belong to; a session that changed agent
    /// (a transcript resumed in another entrypoint) says so by its latest.
    pub agent: &'static str,
    pub agent_name: &'static str,
    pub cwd: String,
    pub calls: u64,
    pub tokens: u64,
    pub cost: f64,
    pub errors: u64,
    /// The first and last call of the session within the period.
    pub first: i64,
    pub last: i64,
    /// The models the session used, most tokens first.
    pub models: Vec<String>,
    /// The model of the session's latest call.
    pub model: String,
    /// The prompt size of the session's latest successful call: what the
    /// model was handed at the end, i.e. how full the context had grown.
    pub context: u64,
}

/// Aggregates the records of a period.
///
/// `recent_limit` bounds the request table's rows; the series, rankings and
/// heatmap are always computed from every call in the period.
pub fn digest(records: &[LedgerRecord], period: Period, recent_limit: usize) -> LedgerDigest {
    digest_with_heat(records, period, recent_limit, None)
}

pub(crate) fn digest_with_heat(
    records: &[LedgerRecord],
    period: Period,
    recent_limit: usize,
    precomputed_heat: Option<Vec<DayPoint>>,
) -> LedgerDigest {
    let now = chrono::Local::now().timestamp_millis();
    let since = period.since_ms(now);
    let mut tz = LocalTzCache::new(now);

    let mut digest = LedgerDigest {
        period: period.key(),
        ..LedgerDigest::default()
    };
    digest.heat_from = local_day(heat_window_start(now));
    digest.heat_to = local_day(now);

    let bucket = bucket_of(period);
    let mut points: FastMap<i64, SeriesPointAgg<'_>> = FastMap::with_hasher(FxBuildHasher);
    let mut sessions: FastMap<&str, SessionAgg<'_>> = FastMap::with_hasher(FxBuildHasher);
    let empty_routed: HashMap<String, String> = HashMap::new();
    let mut latest_selected_t = now;
    let mut recent: Vec<LedgerRecord> = Vec::with_capacity(recent_limit.min(records.len()));

    for record in records {
        if record.t < since {
            continue;
        }
        if record.t > latest_selected_t {
            latest_selected_t = record.t;
        }
        if recent.len() < recent_limit {
            recent.push(record.clone());
        }
        let failed = record.error.is_some() && !record.recovered;
        digest.calls = digest.calls.saturating_add(1);
        digest.input = digest.input.saturating_add(record.input);
        digest.output = digest.output.saturating_add(record.output);
        digest.cache_read = digest.cache_read.saturating_add(record.cache_read);
        digest.cache_write = digest.cache_write.saturating_add(record.cache_write);
        digest.cost += record.cost;
        if failed {
            digest.errors = digest.errors.saturating_add(1);
        }
        if record.recovered {
            digest.recovered = digest.recovered.saturating_add(1);
        }
        if record.retried {
            digest.retried = digest.retried.saturating_add(1);
        }
        digest.timing.observe(record);

        let prov_fallback = if record.error.is_none() && record.provider.is_empty() {
            Some(resolve_provider_label(
                record.agent,
                &record.model,
                &empty_routed,
            ))
        } else {
            None
        };
        let prov_str: &str = match &prov_fallback {
            Some(arc) => arc.as_ref(),
            None => record.provider.as_ref(),
        };

        let at = bucket_start_with_offset(record.t, bucket, tz.offset_ms(record.t));
        let point = points.entry(at).or_insert_with(|| SeriesPointAgg {
            t: at,
            ..SeriesPointAgg::default()
        });
        accumulate_agg(point, record, prov_str);

        sessions
            .entry(record.session.as_ref())
            .or_insert_with(|| SessionAgg {
                id: record.session.as_ref(),
                first: record.t,
                ..SessionAgg::default()
            })
            .observe(record, failed);
    }

    digest.from = local_day(since.max(0));
    digest.to = local_day(latest_selected_t);
    digest.sessions = sessions.len() as u64;
    digest.tokens = digest
        .input
        .saturating_add(digest.output)
        .saturating_add(digest.cache_read)
        .saturating_add(digest.cache_write);
    digest.cost = round_money(digest.cost);

    // Roll up global rankings from the ~10-60 series buckets instead of hashing
    // every single record a second time inside the hot loop.
    let (series, by) = finalize_series_and_breakdown(points);
    digest.series = series;
    digest.by = by;
    digest.heat =
        precomputed_heat.unwrap_or_else(|| build_heat_days_with_tz(records, now, &mut tz));
    digest.session_rows = finalize_session_rows(sessions);

    digest.recent = recent;
    digest
}

fn build_heat_days_with_tz(
    records: &[LedgerRecord],
    now: i64,
    tz: &mut LocalTzCache,
) -> Vec<DayPoint> {
    let mut heat = HeatCalendarBuilder::new(now, tz);
    for record in records {
        heat.observe_hot(record, tz);
    }
    heat.finish()
}

/// The heatmap's first day: 53 weeks back, Monday-first, so the grid is whole.
pub(crate) fn heat_window_start(now: i64) -> i64 {
    let day = 86_400_000i64;
    let offset = local_offset_ms(now);
    let local = now + offset;
    let day_index = local.div_euclid(day);
    let monday_index = day_index - (day_index + 3).rem_euclid(7);
    (monday_index - 52 * 7) * day - offset
}

pub(crate) fn round_money(v: f64) -> f64 {
    (v * 100.0).round() / 100.0
}

/// The agent ids the console shows, with the names it shows them under.
pub fn agent_label(agent: &str) -> &'static str {
    match agent {
        "claude_code" => "Coding Assistant",
        "claude_desktop" => "Claude Desktop",
        "codex" => "Codex",
        "antigravity" => "Antigravity",
        "deepseek_harness" => "DeepSeek Harness",
        "zcode" => "ZCode",
        "grok_build" => "Grok",
        "gemini_cli" => "Gemini CLI",
        _ => "Plugin Agent",
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Bucket {
    Hour,
    Day,
    Week,
}

pub(crate) fn bucket_of(period: Period) -> Bucket {
    match period {
        Period::Today => Bucket::Hour,
        Period::Days(days) if days <= 31 => Bucket::Day,
        _ => Bucket::Week,
    }
}

#[cfg(test)]
pub(crate) fn bucket_start(t: i64, bucket: Bucket) -> i64 {
    bucket_start_with_offset(t, bucket, local_offset_ms(t))
}

#[inline]
pub(crate) fn bucket_start_with_offset(t: i64, bucket: Bucket, offset: i64) -> i64 {
    let day = 86_400_000i64;
    let local = t + offset;
    match bucket {
        Bucket::Hour => (local / 3_600_000) * 3_600_000 - offset,
        Bucket::Day => (local / day) * day - offset,
        Bucket::Week => {
            // Monday first, as magpie's heatmap and every weekly chart read
            let day_index = local.div_euclid(day);
            let monday_index = day_index - (day_index + 3).rem_euclid(7);
            monday_index * day - offset
        }
    }
}

pub(crate) fn local_day(t: i64) -> String {
    let offset = local_offset_ms(t);
    chrono::DateTime::from_timestamp_millis(t + offset)
        .map(|d| d.format("%Y-%m-%d").to_string())
        .unwrap_or_default()
}
