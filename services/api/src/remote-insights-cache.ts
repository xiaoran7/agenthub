import type { StatementSync } from "node:sqlite";
import {
  isUsagePeriod,
  type InsightsCommandAction,
  type InsightsResultPayload,
  type RemoteAgentStatusItem,
  type RemoteCapabilitiesSnapshot,
  type RemoteUsageDigest,
  type RemoteUsageSummaryResponse,
  type UsagePeriod,
} from "@agent-pulse/contracts";
import {
  compactUsageDigestForSummary,
  sanitizeRemoteAgents,
  sanitizeRemoteCapabilities,
  sanitizeRemoteUsageDigest,
} from "./remote-insights-merge.js";
import { RemoteStoreError } from "./remote-store-validation.js";

/** Fresh window where Gateway serves cached usage directly without live RPC. */
export const USAGE_CACHE_FRESH_TTL_MS = 60_000;

/** Stale-while-revalidate window: serve cached snapshot immediately and refresh in background. */
export const USAGE_CACHE_SWR_TTL_MS = 10 * 60_000;

const MAX_RAM_INSIGHT_ENTRIES = 256;
const MAX_SUMMARY_MEMO_ENTRIES = 64;

export interface StoredRunnerInsightRow {
  payload: unknown;
  updated_at: string;
  updated_at_ms?: number | undefined;
  sanitized_usage?: RemoteUsageDigest | undefined;
  summary_usage?: RemoteUsageDigest | undefined;
  sanitized_capabilities?:
    | {
        capabilities: RemoteCapabilitiesSnapshot;
        agents: RemoteAgentStatusItem[];
      }
    | undefined;
}

export interface RunnerInsightsCache {
  save(
    owner: string,
    runner: string,
    kind: string,
    cacheKey: string,
    payload: unknown,
    updatedAt: string,
  ): void;
  get(
    owner: string,
    runner: string,
    kind: string,
    cacheKey: string,
  ): StoredRunnerInsightRow | undefined;
  deleteForRunner(runner: string, expectedOwner?: string): void;
  getSummaryMemo(
    owner: string,
    period: UsagePeriod,
    runnerKey: string,
    nowMs: number,
  ): RemoteUsageSummaryResponse | undefined;
  putSummaryMemo(
    owner: string,
    period: UsagePeriod,
    runnerKey: string,
    response: RemoteUsageSummaryResponse,
    expiresAtMs: number,
  ): void;
}

/**
 * Deduplicates concurrent in-flight RPCs for the same key so parallel views
 * (e.g. Overview + Usage tab) share one Runner WebSocket roundtrip.
 */
export class SingleFlightCoalescer<T> {
  private readonly inflight = new Map<
    string,
    { promise: Promise<T>; controller: AbortController; waiters: number }
  >();

  run(
    key: string,
    work: (sharedSignal: AbortSignal) => Promise<T>,
    callerSignal?: AbortSignal,
    createAbortError: () => Error = () =>
      new RemoteStoreError("client_disconnected"),
  ): Promise<T> {
    if (callerSignal?.aborted) {
      return Promise.reject(createAbortError());
    }
    let entry = this.inflight.get(key);
    if (entry === undefined) {
      const controller = new AbortController();
      const created = {
        promise: undefined as unknown as Promise<T>,
        controller,
        waiters: 0,
      };
      created.promise = work(controller.signal).finally(() => {
        if (this.inflight.get(key) === created) {
          this.inflight.delete(key);
        }
      });
      created.promise.catch(() => {});
      this.inflight.set(key, created);
      entry = created;
    }
    if (!callerSignal) return entry.promise;
    const active = entry;
    active.waiters += 1;
    return new Promise<T>((resolve, reject) => {
      let released = false;
      const release = (aborted: boolean) => {
        if (released) return;
        released = true;
        callerSignal.removeEventListener("abort", onCallerAbort);
        active.waiters = Math.max(0, active.waiters - 1);
        if (
          aborted &&
          active.waiters === 0 &&
          !active.controller.signal.aborted
        ) {
          active.controller.abort();
        }
      };
      const onCallerAbort = () => {
        release(true);
        reject(createAbortError());
      };
      callerSignal.addEventListener("abort", onCallerAbort, { once: true });
      active.promise.then(
        (val) => {
          if (!released) {
            release(false);
            resolve(val);
          }
        },
        (err) => {
          if (!released) {
            release(false);
            reject(err);
          }
        },
      );
    });
  }
}

export function usageInsightCacheKey(
  period: UsagePeriod,
  summaryOnly = false,
): string {
  return summaryOnly ? `${period}:summary` : period;
}

export function upsertRunnerInsightsRow(
  stmt: (sql: string) => StatementSync,
  owner: string,
  runner: string,
  kind: string,
  cacheKey: string,
  payload: unknown,
  updatedAt: string,
): void {
  stmt(
    "INSERT INTO remote_runner_insights (owner, runner, kind, cache_key, payload_json, updated_at) VALUES (?, ?, ?, ?, ?, ?) " +
      "ON CONFLICT(runner, kind, cache_key) DO UPDATE SET owner=excluded.owner, payload_json=excluded.payload_json, updated_at=excluded.updated_at",
  ).run(owner, runner, kind, cacheKey, JSON.stringify(payload), updatedAt);
}

export function queryRunnerInsightsRow(
  stmt: (sql: string) => StatementSync,
  owner: string,
  runner: string,
  kind: string,
  cacheKey: string,
): StoredRunnerInsightRow | undefined {
  const row = stmt(
    "SELECT payload_json, updated_at FROM remote_runner_insights WHERE owner=? AND runner=? AND kind=? AND cache_key=?",
  ).get(owner, runner, kind, cacheKey) as
    { payload_json: string; updated_at: string } | undefined;
  if (!row) return undefined;
  try {
    return {
      payload: JSON.parse(row.payload_json) as unknown,
      updated_at: row.updated_at,
    };
  } catch {
    return undefined;
  }
}

function hydrateInsightRow(
  kind: string,
  cacheKey: string,
  payload: unknown,
  updatedAt: string,
): StoredRunnerInsightRow {
  const parsedMs = Date.parse(updatedAt);
  const entry: StoredRunnerInsightRow = {
    payload,
    updated_at: updatedAt,
    ...(Number.isFinite(parsedMs) ? { updated_at_ms: parsedMs } : {}),
  };
  const summaryPrefix =
    kind === "usage" && cacheKey.endsWith(":summary")
      ? cacheKey.slice(0, -":summary".length)
      : undefined;
  const usagePeriod =
    kind === "usage" && isUsagePeriod(cacheKey)
      ? cacheKey
      : summaryPrefix !== undefined && isUsagePeriod(summaryPrefix)
        ? summaryPrefix
        : undefined;
  if (usagePeriod !== undefined) {
    try {
      const sanitized = sanitizeRemoteUsageDigest(payload, usagePeriod);
      if (cacheKey === usagePeriod) {
        entry.sanitized_usage = sanitized;
      }
      entry.summary_usage = compactUsageDigestForSummary(sanitized);
    } catch {
      // Leave unhydrated so caller treats row as invalid.
    }
  } else if (
    kind === "capabilities" &&
    payload &&
    typeof payload === "object"
  ) {
    try {
      const obj = payload as Record<string, unknown>;
      entry.sanitized_capabilities = {
        capabilities: sanitizeRemoteCapabilities(obj.capabilities),
        agents: sanitizeRemoteAgents(obj.agents),
      };
    } catch {
      // Leave unhydrated.
    }
  }
  return entry;
}

export function createRunnerInsightsCache(
  stmt: (sql: string) => StatementSync,
): RunnerInsightsCache {
  const ram = new Map<string, StoredRunnerInsightRow>();
  const summaryMemo = new Map<
    string,
    { response: RemoteUsageSummaryResponse; expiresAtMs: number }
  >();
  const rkey = (o: string, r: string, k: string, ck: string): string =>
    `${o}\u0000${r}\u0000${k}\u0000${ck}`;
  const setRam = (key: string, val: StoredRunnerInsightRow): void => {
    if (ram.has(key)) ram.delete(key);
    else if (ram.size >= MAX_RAM_INSIGHT_ENTRIES) {
      const oldest = ram.keys().next().value;
      if (oldest !== undefined) ram.delete(oldest);
    }
    ram.set(key, val);
  };
  const clearSummaryForOwner = (owner?: string): void => {
    if (owner === undefined) {
      summaryMemo.clear();
      return;
    }
    const prefix = `${owner}\u0000`;
    for (const k of summaryMemo.keys()) {
      if (k.startsWith(prefix)) summaryMemo.delete(k);
    }
  };
  return {
    save: (owner, runner, kind, cacheKey, payload, updatedAt) => {
      upsertRunnerInsightsRow(
        stmt,
        owner,
        runner,
        kind,
        cacheKey,
        payload,
        updatedAt,
      );
      setRam(
        rkey(owner, runner, kind, cacheKey),
        hydrateInsightRow(kind, cacheKey, payload, updatedAt),
      );
      clearSummaryForOwner(owner);
    },
    get: (owner, runner, kind, cacheKey) => {
      const key = rkey(owner, runner, kind, cacheKey);
      const hit = ram.get(key);
      if (hit !== undefined) {
        ram.delete(key);
        ram.set(key, hit);
        return hit;
      }
      const row = queryRunnerInsightsRow(stmt, owner, runner, kind, cacheKey);
      if (!row) return undefined;
      const hydrated = hydrateInsightRow(
        kind,
        cacheKey,
        row.payload,
        row.updated_at,
      );
      setRam(key, hydrated);
      return hydrated;
    },
    deleteForRunner: (runner, expectedOwner) => {
      if (expectedOwner !== undefined) {
        stmt(
          "DELETE FROM remote_runner_insights WHERE runner=? AND owner=?",
        ).run(runner, expectedOwner);
        const needle = `${expectedOwner}\u0000${runner}\u0000`;
        for (const k of ram.keys()) {
          if (k.startsWith(needle)) ram.delete(k);
        }
        clearSummaryForOwner(expectedOwner);
        return;
      }
      stmt("DELETE FROM remote_runner_insights WHERE runner=?").run(runner);
      const mid = `\u0000${runner}\u0000`;
      for (const k of ram.keys()) {
        if (k.includes(mid)) ram.delete(k);
      }
      summaryMemo.clear();
    },
    getSummaryMemo: (owner, period, runnerKey, nowMs) => {
      const k = `${owner}\u0000${period}\u0000${runnerKey}`;
      const hit = summaryMemo.get(k);
      if (hit !== undefined && nowMs < hit.expiresAtMs) {
        return hit.response;
      }
      if (hit !== undefined) summaryMemo.delete(k);
      return undefined;
    },
    putSummaryMemo: (owner, period, runnerKey, response, expiresAtMs) => {
      const k = `${owner}\u0000${period}\u0000${runnerKey}`;
      if (summaryMemo.has(k)) summaryMemo.delete(k);
      else if (summaryMemo.size >= MAX_SUMMARY_MEMO_ENTRIES) {
        const oldest = summaryMemo.keys().next().value;
        if (oldest !== undefined) summaryMemo.delete(oldest);
      }
      summaryMemo.set(k, { response, expiresAtMs });
    },
  };
}

export function parseUsagePeriodParam(raw: unknown): UsagePeriod {
  if (raw === undefined || raw === null || raw === "") return "7d";
  if (isUsagePeriod(raw)) return raw;
  throw new RemoteStoreError("invalid_usage_period");
}

export function parseForceParam(raw: unknown): boolean {
  return raw === "1" || raw === "true" || raw === true;
}

export function cacheAgeMs(
  updatedAt: string,
  nowMs: number,
  updatedAtMs?: number,
): number | undefined {
  const parsed =
    updatedAtMs !== undefined && Number.isFinite(updatedAtMs)
      ? updatedAtMs
      : Date.parse(updatedAt);
  if (!Number.isFinite(parsed)) return undefined;
  return Math.max(0, nowMs - parsed);
}

const INSIGHTS_ACTION_TIMEOUT_MS = 15_000;
const MAX_PENDING_INSIGHTS_PER_RUNNER = 8;

interface PendingInsightsRequest {
  owner: string;
  runner: string;
  generation: string;
  action: InsightsCommandAction;
  resolve: (result: InsightsResultPayload) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

export class PendingInsightsCommandBroker {
  private readonly pending = new Map<string, PendingInsightsRequest>();

  register(
    requestId: string,
    owner: string,
    runner: string,
    generation: string,
    action: InsightsCommandAction,
    timeoutMs = INSIGHTS_ACTION_TIMEOUT_MS,
  ): Promise<InsightsResultPayload> {
    if (this.pending.has(requestId)) {
      return Promise.reject(new RemoteStoreError("insights_request_conflict"));
    }
    let countForRunner = 0;
    for (const item of this.pending.values()) {
      if (item.runner === runner) countForRunner += 1;
    }
    if (countForRunner >= MAX_PENDING_INSIGHTS_PER_RUNNER) {
      return Promise.reject(new RemoteStoreError("insights_busy"));
    }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(requestId);
        reject(new RemoteStoreError("insights_action_timeout"));
      }, timeoutMs);
      timer.unref?.();
      this.pending.set(requestId, {
        owner,
        runner,
        generation,
        action,
        resolve,
        reject,
        timer,
      });
    });
  }

  resolve(
    owner: string,
    runner: string,
    generation: string,
    result: InsightsResultPayload,
  ): boolean {
    const entry = this.pending.get(result.request_id);
    if (
      !entry ||
      entry.owner !== owner ||
      entry.runner !== runner ||
      entry.generation !== generation
    ) {
      return false;
    }
    this.pending.delete(result.request_id);
    clearTimeout(entry.timer);
    if (entry.action !== result.action) {
      entry.reject(new RemoteStoreError("invalid_insights_result"));
      return true;
    }
    entry.resolve(result);
    return true;
  }

  reject(requestId: string, code: string): void {
    const entry = this.pending.get(requestId);
    if (!entry) return;
    this.pending.delete(requestId);
    clearTimeout(entry.timer);
    entry.reject(new RemoteStoreError(code));
  }

  rejectForConnection(
    owner: string,
    runner: string,
    generation: string,
    requestId: string,
    code: string,
  ): boolean {
    const entry = this.pending.get(requestId);
    if (
      !entry ||
      entry.owner !== owner ||
      entry.runner !== runner ||
      entry.generation !== generation
    ) {
      return false;
    }
    this.pending.delete(requestId);
    clearTimeout(entry.timer);
    entry.reject(new RemoteStoreError(code));
    return true;
  }

  rejectForRunner(runner: string, code: string): void {
    for (const [id, entry] of this.pending) {
      if (entry.runner !== runner) continue;
      this.pending.delete(id);
      clearTimeout(entry.timer);
      entry.reject(new RemoteStoreError(code));
    }
  }

  rejectAll(code: string): void {
    for (const [id, entry] of this.pending) {
      this.pending.delete(id);
      clearTimeout(entry.timer);
      entry.reject(new RemoteStoreError(code));
    }
  }
}
