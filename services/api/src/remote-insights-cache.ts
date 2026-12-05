import type { StatementSync } from "node:sqlite";
import { isUsagePeriod, type UsagePeriod } from "@agent-pulse/contracts";
import { RemoteStoreError } from "./remote-store-validation.js";

/** Fresh window where Gateway serves cached usage directly without live RPC. */
export const USAGE_CACHE_FRESH_TTL_MS = 60_000;

/** Stale-while-revalidate window: serve cached snapshot immediately and refresh in background. */
export const USAGE_CACHE_SWR_TTL_MS = 10 * 60_000;

export interface StoredRunnerInsightRow {
  payload: unknown;
  updated_at: string;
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

export function createRunnerInsightsCache(
  stmt: (sql: string) => StatementSync,
): RunnerInsightsCache {
  return {
    save: (owner, runner, kind, cacheKey, payload, updatedAt) =>
      upsertRunnerInsightsRow(
        stmt,
        owner,
        runner,
        kind,
        cacheKey,
        payload,
        updatedAt,
      ),
    get: (owner, runner, kind, cacheKey) =>
      queryRunnerInsightsRow(stmt, owner, runner, kind, cacheKey),
    deleteForRunner: (runner, expectedOwner) => {
      if (expectedOwner !== undefined) {
        stmt(
          "DELETE FROM remote_runner_insights WHERE runner=? AND owner=?",
        ).run(runner, expectedOwner);
        return;
      }
      stmt("DELETE FROM remote_runner_insights WHERE runner=?").run(runner);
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
): number | undefined {
  const parsed = Date.parse(updatedAt);
  if (!Number.isFinite(parsed)) return undefined;
  return Math.max(0, nowMs - parsed);
}
