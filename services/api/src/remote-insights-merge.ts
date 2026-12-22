import {
  emptyRemoteUsageDigest,
  isUsagePeriod,
  type InsightsResultPayload,
  type RemoteAgentStatusItem,
  type RemoteCapabilitiesSnapshot,
  type RemoteUsageDayPoint,
  type RemoteUsageDigest,
  type RemoteUsageRankRow,
  type RemoteUsageSeriesPoint,
  type RemoteUsageSessionRow,
  type UsagePeriod,
} from "@agent-pulse/contracts";
import {
  RemoteStoreError,
  requireOnlyKeys,
} from "./remote-store-validation.js";

const INSIGHTS_RESULT_KEYS = [
  "type",
  "request_id",
  "action",
  "period",
  "ok",
  "error",
  "usage",
  "capabilities",
  "agents",
];

const MAX_SERIES = 128;
const MAX_RANK = 32;
const MAX_HEAT = 400;
const MAX_SESSIONS = 50;
const MAX_SKILLS = 256;
const MAX_MCP = 128;
const MAX_HOOKS = 128;
const MAX_AGENTS = 64;

function asNonNegNum(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? value
    : 0;
}

function asStr(value: unknown, max: number): string {
  if (typeof value !== "string" || value.includes("\0")) return "";
  return value.length > max ? value.slice(0, max) : value;
}

function asStrArray(
  value: unknown,
  maxItems: number,
  maxLen: number,
): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const item of value) {
    if (out.length >= maxItems) break;
    if (typeof item === "string" && !item.includes("\0")) {
      out.push(item.length > maxLen ? item.slice(0, maxLen) : item);
    }
  }
  return out;
}

function sanitizeRankRows(value: unknown): RemoteUsageRankRow[] {
  if (!Array.isArray(value)) return [];
  const out: RemoteUsageRankRow[] = [];
  for (const raw of value) {
    if (out.length >= MAX_RANK) break;
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
    const obj = raw as Record<string, unknown>;
    const id = asStr(obj.id, 128);
    if (!id) continue;
    const agent = asStr(obj.agent, 64);
    out.push({
      id,
      name: asStr(obj.name, 128) || id,
      ...(agent ? { agent } : {}),
      calls: asNonNegNum(obj.calls),
      input: asNonNegNum(obj.input),
      output: asNonNegNum(obj.output),
      cache_read: asNonNegNum(obj.cache_read),
      cache_write: asNonNegNum(obj.cache_write),
      tokens: asNonNegNum(obj.tokens),
      cost: asNonNegNum(obj.cost),
      errors: asNonNegNum(obj.errors),
      decode_out: asNonNegNum(obj.decode_out),
      decode_ms: asNonNegNum(obj.decode_ms),
      decode_n: asNonNegNum(obj.decode_n),
      ttft_ms: asNonNegNum(obj.ttft_ms),
      ttft_n: asNonNegNum(obj.ttft_n),
      floor_out: asNonNegNum(obj.floor_out),
      floor_ms: asNonNegNum(obj.floor_ms),
      floor_n: asNonNegNum(obj.floor_n),
    });
  }
  return out;
}

export function sanitizeRemoteUsageDigest(
  raw: unknown,
  fallbackPeriod: UsagePeriod = "7d",
): RemoteUsageDigest {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new RemoteStoreError("invalid_insights_result");
  }
  const obj = raw as Record<string, unknown>;
  const period = isUsagePeriod(obj.period) ? obj.period : fallbackPeriod;
  const seriesRaw = Array.isArray(obj.series) ? obj.series : [];
  const series: RemoteUsageSeriesPoint[] = [];
  for (const item of seriesRaw) {
    if (series.length >= MAX_SERIES) break;
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const p = item as Record<string, unknown>;
    series.push({
      t: typeof p.t === "number" && Number.isFinite(p.t) ? p.t : 0,
      calls: asNonNegNum(p.calls),
      input: asNonNegNum(p.input),
      output: asNonNegNum(p.output),
      cache_read: asNonNegNum(p.cache_read),
      cache_write: asNonNegNum(p.cache_write),
      tokens: asNonNegNum(p.tokens),
      cost: asNonNegNum(p.cost),
      errors: asNonNegNum(p.errors),
      decode_out: asNonNegNum(p.decode_out),
      decode_ms: asNonNegNum(p.decode_ms),
      decode_n: asNonNegNum(p.decode_n),
      ttft_ms: asNonNegNum(p.ttft_ms),
      ttft_n: asNonNegNum(p.ttft_n),
      floor_out: asNonNegNum(p.floor_out),
      floor_ms: asNonNegNum(p.floor_ms),
      floor_n: asNonNegNum(p.floor_n),
    });
  }
  const byObj =
    obj.by && typeof obj.by === "object" && !Array.isArray(obj.by)
      ? (obj.by as Record<string, unknown>)
      : {};
  const heatRaw = Array.isArray(obj.heat) ? obj.heat : [];
  const heat: RemoteUsageDayPoint[] = [];
  for (const item of heatRaw) {
    if (heat.length >= MAX_HEAT) break;
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const d = item as Record<string, unknown>;
    const date = asStr(d.date, 16);
    if (!date) continue;
    heat.push({
      date,
      calls: asNonNegNum(d.calls),
      tokens: asNonNegNum(d.tokens),
      cost: asNonNegNum(d.cost),
      errors: asNonNegNum(d.errors),
    });
  }
  const sessionsRaw = Array.isArray(obj.session_rows) ? obj.session_rows : [];
  const session_rows: RemoteUsageSessionRow[] = [];
  for (const item of sessionsRaw) {
    if (session_rows.length >= MAX_SESSIONS) break;
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const s = item as Record<string, unknown>;
    const id = asStr(s.id, 128);
    if (!id) continue;
    const workspace = asStr(s.workspace, 96);
    session_rows.push({
      id,
      agent: asStr(s.agent, 64),
      agent_name: asStr(s.agent_name, 64),
      label: asStr(s.label, 96) || workspace || "Workspace",
      ...(workspace ? { workspace } : {}),
      calls: asNonNegNum(s.calls),
      tokens: asNonNegNum(s.tokens),
      cost: asNonNegNum(s.cost),
      errors: asNonNegNum(s.errors),
      first: asNonNegNum(s.first),
      last: asNonNegNum(s.last),
      model: asStr(s.model, 96),
      models: asStrArray(s.models, 6, 96),
      context: asNonNegNum(s.context),
    });
  }
  return {
    period,
    from: asStr(obj.from, 16),
    to: asStr(obj.to, 16),
    heat_from: asStr(obj.heat_from, 16),
    heat_to: asStr(obj.heat_to, 16),
    calls: asNonNegNum(obj.calls),
    sessions: asNonNegNum(obj.sessions),
    input: asNonNegNum(obj.input),
    output: asNonNegNum(obj.output),
    cache_read: asNonNegNum(obj.cache_read),
    cache_write: asNonNegNum(obj.cache_write),
    tokens: asNonNegNum(obj.tokens),
    cost: asNonNegNum(obj.cost),
    errors: asNonNegNum(obj.errors),
    recovered: asNonNegNum(obj.recovered),
    retried: asNonNegNum(obj.retried),
    decode_out: asNonNegNum(obj.decode_out),
    decode_ms: asNonNegNum(obj.decode_ms),
    decode_n: asNonNegNum(obj.decode_n),
    ttft_ms: asNonNegNum(obj.ttft_ms),
    ttft_n: asNonNegNum(obj.ttft_n),
    floor_out: asNonNegNum(obj.floor_out),
    floor_ms: asNonNegNum(obj.floor_ms),
    floor_n: asNonNegNum(obj.floor_n),
    series,
    by: {
      model: sanitizeRankRows(byObj.model),
      agent: sanitizeRankRows(byObj.agent),
      provider: sanitizeRankRows(byObj.provider),
    },
    heat,
    session_rows,
  };
}

export function sanitizeRemoteCapabilities(
  raw: unknown,
): RemoteCapabilitiesSnapshot {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new RemoteStoreError("invalid_insights_result");
  }
  const obj = raw as Record<string, unknown>;
  const skills = (Array.isArray(obj.skills) ? obj.skills : [])
    .slice(0, MAX_SKILLS)
    .flatMap((item) => {
      if (!item || typeof item !== "object" || Array.isArray(item)) return [];
      const s = item as Record<string, unknown>;
      const id = asStr(s.id, 128);
      const name = asStr(s.name, 128);
      if (!id && !name) return [];
      return [
        {
          id: id || name,
          name: name || id,
          description: asStr(s.description, 320),
          source: asStr(s.source, 64),
          agents: asStrArray(s.agents, 8, 64),
          enabled: s.enabled !== false,
          has_scripts: s.has_scripts === true,
        },
      ];
    });
  const mcp_servers = (Array.isArray(obj.mcp_servers) ? obj.mcp_servers : [])
    .slice(0, MAX_MCP)
    .flatMap((item) => {
      if (!item || typeof item !== "object" || Array.isArray(item)) return [];
      const m = item as Record<string, unknown>;
      const id = asStr(m.id, 128);
      const name = asStr(m.name, 128);
      if (!id && !name) return [];
      const command = asStr(m.command, 96);
      const url = asStr(m.url, 256);
      return [
        {
          id: id || name,
          name: name || id,
          transport: asStr(m.transport, 32) || "stdio",
          ...(command ? { command } : {}),
          args: asStrArray(m.args, 16, 96),
          env_keys: asStrArray(m.env_keys, 32, 64),
          ...(url ? { url } : {}),
          header_keys: asStrArray(m.header_keys, 32, 64),
          source: asStr(m.source, 64),
          agents: asStrArray(m.agents, 8, 64),
          status: asStr(m.status, 32) || "configured",
        },
      ];
    });
  const hooks = (Array.isArray(obj.hooks) ? obj.hooks : [])
    .slice(0, MAX_HOOKS)
    .flatMap((item) => {
      if (!item || typeof item !== "object" || Array.isArray(item)) return [];
      const h = item as Record<string, unknown>;
      const id = asStr(h.id, 128);
      const name = asStr(h.name, 128);
      if (!id && !name) return [];
      const matcher = asStr(h.matcher, 96);
      const commandPreview = asStr(h.command_preview, 120);
      return [
        {
          id: id || name,
          name: name || id,
          event: asStr(h.event, 64),
          event_display: asStr(h.event_display, 64) || asStr(h.event, 64),
          ...(matcher ? { matcher } : {}),
          ...(commandPreview ? { command_preview: commandPreview } : {}),
          timeout_sec: asNonNegNum(h.timeout_sec),
          source: asStr(h.source, 64),
          agents: asStrArray(h.agents, 8, 64),
          enabled: h.enabled !== false,
        },
      ];
    });
  return {
    skills,
    mcp_servers,
    hooks,
    total_skills: Math.max(skills.length, asNonNegNum(obj.total_skills)),
    total_mcp_servers: Math.max(
      mcp_servers.length,
      asNonNegNum(obj.total_mcp_servers),
    ),
    total_hooks: Math.max(hooks.length, asNonNegNum(obj.total_hooks)),
  };
}

export function sanitizeRemoteAgents(raw: unknown): RemoteAgentStatusItem[] {
  if (!Array.isArray(raw)) return [];
  const out: RemoteAgentStatusItem[] = [];
  for (const item of raw) {
    if (out.length >= MAX_AGENTS) break;
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const a = item as Record<string, unknown>;
    const id = asStr(a.id, 64);
    if (!id) continue;
    const kind = a.kind === "plugin" ? "plugin" : "native";
    const reason =
      typeof a.reason === "string" ? asStr(a.reason, 256) : undefined;
    out.push({
      id,
      label: asStr(a.label, 128) || id,
      kind,
      available: a.available === true,
      launchable: a.launchable === true,
      ...(reason ? { reason } : {}),
    });
  }
  return out;
}

export function parseInsightsResultFrame(
  frame: Record<string, unknown>,
): InsightsResultPayload {
  requireOnlyKeys(frame, INSIGHTS_RESULT_KEYS, "invalid_insights_result");
  const action =
    frame.action === "usage" || frame.action === "capabilities"
      ? frame.action
      : undefined;
  if (
    frame.type !== "insights_result" ||
    typeof frame.request_id !== "string" ||
    !frame.request_id.trim() ||
    frame.request_id.length > 128 ||
    frame.request_id.includes("\0") ||
    action === undefined ||
    typeof frame.ok !== "boolean"
  ) {
    throw new RemoteStoreError("invalid_insights_result");
  }
  const period =
    frame.period !== undefined
      ? isUsagePeriod(frame.period)
        ? frame.period
        : undefined
      : undefined;
  if (frame.period !== undefined && period === undefined) {
    throw new RemoteStoreError("invalid_insights_result");
  }
  const error =
    typeof frame.error === "string" ? asStr(frame.error, 200) : undefined;
  if (!frame.ok) {
    return {
      type: "insights_result",
      request_id: frame.request_id,
      action,
      ...(period ? { period } : {}),
      ok: false,
      ...(error ? { error } : {}),
    };
  }
  if (action === "usage") {
    return {
      type: "insights_result",
      request_id: frame.request_id,
      action,
      ...(period ? { period } : {}),
      ok: true,
      usage: sanitizeRemoteUsageDigest(frame.usage, period ?? "7d"),
    };
  }
  return {
    type: "insights_result",
    request_id: frame.request_id,
    action,
    ok: true,
    capabilities: sanitizeRemoteCapabilities(frame.capabilities),
    agents: sanitizeRemoteAgents(frame.agents),
  };
}

function mergeRankMaps(rowsList: RemoteUsageRankRow[][]): RemoteUsageRankRow[] {
  const map = new Map<string, RemoteUsageRankRow>();
  for (const rows of rowsList) {
    for (const row of rows) {
      const existing = map.get(row.id);
      if (!existing) {
        map.set(row.id, { ...row });
      } else {
        existing.calls += row.calls;
        existing.input += row.input;
        existing.output += row.output;
        existing.cache_read += row.cache_read;
        existing.cache_write += row.cache_write;
        existing.tokens += row.tokens;
        existing.cost += row.cost;
        existing.errors += row.errors;
        existing.decode_out =
          (existing.decode_out ?? 0) + (row.decode_out ?? 0);
        existing.decode_ms = (existing.decode_ms ?? 0) + (row.decode_ms ?? 0);
        existing.decode_n = (existing.decode_n ?? 0) + (row.decode_n ?? 0);
        existing.ttft_ms = (existing.ttft_ms ?? 0) + (row.ttft_ms ?? 0);
        existing.ttft_n = (existing.ttft_n ?? 0) + (row.ttft_n ?? 0);
        existing.floor_out += row.floor_out;
        existing.floor_ms += row.floor_ms;
        existing.floor_n += row.floor_n;
      }
    }
  }
  return [...map.values()]
    .sort((a, b) => b.cost - a.cost || b.tokens - a.tokens || b.calls - a.calls)
    .slice(0, 20);
}

export function mergeUsageDigests(
  period: UsagePeriod,
  digests: readonly RemoteUsageDigest[],
): RemoteUsageDigest {
  const merged = emptyRemoteUsageDigest(period);
  if (digests.length === 0) return merged;

  const seriesMap = new Map<number, RemoteUsageSeriesPoint>();
  const heatMap = new Map<string, RemoteUsageDayPoint>();
  const allSessions: RemoteUsageSessionRow[] = [];

  for (const d of digests) {
    if (d.from && (!merged.from || d.from < merged.from)) merged.from = d.from;
    if (d.to && (!merged.to || d.to > merged.to)) merged.to = d.to;
    if (d.heat_from && (!merged.heat_from || d.heat_from < merged.heat_from)) {
      merged.heat_from = d.heat_from;
    }
    if (d.heat_to && (!merged.heat_to || d.heat_to > merged.heat_to)) {
      merged.heat_to = d.heat_to;
    }
    merged.calls += d.calls;
    merged.sessions += d.sessions;
    merged.input += d.input;
    merged.output += d.output;
    merged.cache_read += d.cache_read;
    merged.cache_write += d.cache_write;
    merged.tokens += d.tokens;
    merged.cost += d.cost;
    merged.errors += d.errors;
    merged.recovered += d.recovered;
    merged.retried += d.retried;
    merged.decode_out = (merged.decode_out ?? 0) + (d.decode_out ?? 0);
    merged.decode_ms = (merged.decode_ms ?? 0) + (d.decode_ms ?? 0);
    merged.decode_n = (merged.decode_n ?? 0) + (d.decode_n ?? 0);
    merged.ttft_ms = (merged.ttft_ms ?? 0) + (d.ttft_ms ?? 0);
    merged.ttft_n = (merged.ttft_n ?? 0) + (d.ttft_n ?? 0);
    merged.floor_out += d.floor_out;
    merged.floor_ms += d.floor_ms;
    merged.floor_n += d.floor_n;

    for (const pt of d.series) {
      const existing = seriesMap.get(pt.t);
      if (!existing) {
        seriesMap.set(pt.t, { ...pt });
      } else {
        existing.calls += pt.calls;
        existing.input += pt.input;
        existing.output += pt.output;
        existing.cache_read += pt.cache_read;
        existing.cache_write += pt.cache_write;
        existing.tokens += pt.tokens;
        existing.cost += pt.cost;
        existing.errors += pt.errors;
        existing.decode_out = (existing.decode_out ?? 0) + (pt.decode_out ?? 0);
        existing.decode_ms = (existing.decode_ms ?? 0) + (pt.decode_ms ?? 0);
        existing.decode_n = (existing.decode_n ?? 0) + (pt.decode_n ?? 0);
        existing.ttft_ms = (existing.ttft_ms ?? 0) + (pt.ttft_ms ?? 0);
        existing.ttft_n = (existing.ttft_n ?? 0) + (pt.ttft_n ?? 0);
        existing.floor_out += pt.floor_out;
        existing.floor_ms += pt.floor_ms;
        existing.floor_n += pt.floor_n;
      }
    }

    for (const day of d.heat) {
      const existing = heatMap.get(day.date);
      if (!existing) {
        heatMap.set(day.date, { ...day });
      } else {
        existing.calls += day.calls;
        existing.tokens += day.tokens;
        existing.cost += day.cost;
        existing.errors += day.errors;
      }
    }

    for (const s of d.session_rows) {
      allSessions.push(s);
    }
  }

  merged.series = [...seriesMap.values()].sort((a, b) => a.t - b.t).slice(-64);
  merged.heat = [...heatMap.values()]
    .sort((a, b) => a.date.localeCompare(b.date))
    .slice(-375);
  merged.by = {
    model: mergeRankMaps(digests.map((d) => d.by.model)),
    agent: mergeRankMaps(digests.map((d) => d.by.agent)),
    provider: mergeRankMaps(digests.map((d) => d.by.provider)),
  };
  merged.session_rows = allSessions
    .sort((a, b) => b.cost - a.cost || b.tokens - a.tokens || b.last - a.last)
    .slice(0, 25);
  return merged;
}

const MAX_SUMMARY_HEAT_DAYS = 112;

/**
 * Strips heavy per-session process details and trims the calendar heatmap to
 * the 16-week display window for fast summary/overview responses.
 */
export function compactUsageDigestForSummary(
  digest: RemoteUsageDigest,
): RemoteUsageDigest {
  const heat =
    digest.heat.length > MAX_SUMMARY_HEAT_DAYS
      ? digest.heat.slice(-MAX_SUMMARY_HEAT_DAYS)
      : digest.heat;
  return {
    ...digest,
    heat_from: heat[0]?.date ?? digest.heat_from,
    heat_to: heat[heat.length - 1]?.date ?? digest.heat_to,
    heat,
    session_rows: [],
  };
}
