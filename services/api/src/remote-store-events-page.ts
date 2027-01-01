import type { StatementSync } from "node:sqlite";
import { safeJsonParse } from "./remote-store-bounds.js";
import { storableFrame } from "./remote-store-validation.js";

/**
 * Maximum serialized JSON byte budget for a single `/v3/remote/events` page.
 * Kept well below Android's 16 MiB response cap so opening or syncing a session
 * never fails with HTTP 413 even when historical frames are large. Always emits
 * at least one event so pagination cursor progress is guaranteed.
 */
export const MAX_EVENTS_PAGE_BYTES = 4 * 1024 * 1024;
/**
 * Only collapse superseded `history/snapshot` rows above this size so compact
 * test fixtures keep exact row counts while multi-kilobyte mirrored snapshots
 * never stack into multi-megabyte pagination loops.
 */
export const LARGE_SNAPSHOT_COLLAPSE_MIN_BYTES = 4 * 1024;
/**
 * Large `history/snapshot` payloads (> 32 KiB) are broadcast on `/v3/remote/stream`
 * as compact `history/snapshot_updated` notices so idle viewers and mobile links
 * never pay uncompressed 256 KiB SSE floods; active viewers fetch the gzipped snapshot
 * over `/v3/remote/events`.
 */
export const SSE_COMPACT_SNAPSHOT_THRESHOLD_BYTES = 32 * 1024;

export function formatRawEventJson(
  cursor: number,
  runner: string,
  rawPayload: string,
): string {
  return `{"cursor":${cursor},"runner_id":${JSON.stringify(runner)},"payload":${rawPayload}}`;
}

export function formatSseRemoteFrame(
  cursor: number,
  rawEventJson: string,
): string {
  return `id: ${cursor}\nevent: remote\ndata: ${rawEventJson}\n\n`;
}

export function formatSseRemoteFrameForPayload(
  cursor: number,
  runner: string,
  rawPayload: string,
  rawEventJson: string,
  parsedPayload?: Record<string, unknown>,
): string {
  if (rawPayload.length <= SSE_COMPACT_SNAPSHOT_THRESHOLD_BYTES) {
    return formatSseRemoteFrame(cursor, rawEventJson);
  }
  let parsed: unknown;
  if (parsedPayload !== undefined) {
    parsed = parsedPayload;
  } else {
    if (!rawPayload.includes('"history/snapshot"')) {
      return formatSseRemoteFrame(cursor, rawEventJson);
    }
    parsed = safeJsonParse<Record<string, unknown> | null>(rawPayload, null);
  }
  if (!isNonEmptyHistorySnapshotPayload(parsed)) {
    return formatSseRemoteFrame(cursor, rawEventJson);
  }
  const ev = parsed.event;
  const compactEvent: Record<string, unknown> = {
    kind: "history/snapshot_updated",
    ...(typeof ev.event_id === "string" ? { event_id: ev.event_id } : {}),
    ...(typeof ev.host_generation === "string"
      ? { host_generation: ev.host_generation }
      : {}),
    ...(typeof ev.hub_session_id === "string"
      ? { hub_session_id: ev.hub_session_id }
      : {}),
    ...(typeof ev.provider_session_id === "string"
      ? { provider_session_id: ev.provider_session_id }
      : {}),
    ...(ev.binding !== undefined ? { binding: ev.binding } : {}),
  };
  const compactRaw = formatRawEventJson(
    cursor,
    runner,
    JSON.stringify({ type: "event", event: compactEvent }),
  );
  return formatSseRemoteFrame(cursor, compactRaw);
}

export interface RawEventRow {
  id: number;
  runner: string;
  payload: string;
}

export interface RawEventPageResult {
  rows: RawEventRow[];
  hasMore: boolean;
}

export function isReadyPayloadJson(rawPayload: string): boolean {
  return (
    rawPayload.startsWith('{"type":"ready"') ||
    rawPayload.includes('"type":"ready"')
  );
}

export function isNonEmptyHistorySnapshotPayload(
  parsed: unknown,
): parsed is Record<string, unknown> & { event: Record<string, unknown> } {
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return false;
  }
  const obj = parsed as Record<string, unknown>;
  if (obj.type !== "event") return false;
  const event = obj.event as
    { kind?: unknown; raw?: { params?: { items?: unknown } } } | undefined;
  if (!event || typeof event !== "object" || Array.isArray(event)) {
    return false;
  }
  const items = event.raw?.params?.items;
  return (
    event.kind === "history/snapshot" &&
    Array.isArray(items) &&
    items.length > 0
  );
}

/**
 * Verifies whether a serialized event payload is a genuine non-empty
 * `history/snapshot` frame (immune to delta text mentioning `"history/snapshot"`).
 */
export function isNonEmptyHistorySnapshotPayloadJson(
  rawPayload: string,
): boolean {
  if (!rawPayload.includes('"history/snapshot"')) return false;
  const parsed = safeJsonParse<Record<string, unknown> | null>(
    rawPayload,
    null,
  );
  return isNonEmptyHistorySnapshotPayload(parsed);
}

/**
 * Drops superseded large `history/snapshot` frames within a single-session page
 * when a newer non-empty `history/snapshot` appears later in the same page.
 * Preserves all non-snapshot frames (approvals, ready, receipts, tokenUsage).
 */
export function collapseSupersededSnapshotRows<
  T extends { id: number; payload: string },
>(rows: readonly T[]): T[] {
  if (rows.length <= 1) return rows.slice();
  let lastSnapshotIdx = -1;
  let supersededIndices: Set<number> | null = null;
  for (let i = rows.length - 1; i >= 0; i--) {
    const payload = rows[i]!.payload;
    if (
      lastSnapshotIdx >= 0 &&
      payload.length < LARGE_SNAPSHOT_COLLAPSE_MIN_BYTES
    ) {
      continue;
    }
    if (isNonEmptyHistorySnapshotPayloadJson(payload)) {
      if (lastSnapshotIdx < 0) {
        lastSnapshotIdx = i;
      } else {
        supersededIndices ??= new Set<number>();
        supersededIndices.add(i);
      }
    }
  }
  if (supersededIndices === null) return rows.slice();
  const out: T[] = [];
  for (let i = 0; i < rows.length; i++) {
    if (supersededIndices.has(i)) continue;
    out.push(rows[i]!);
  }
  return out;
}

/**
 * Strips heavy catalog/workspace/sessions blobs from legacy `ready` rows that
 * were persisted before `storableFrame` dropped those fields. Fast-path O(1)
 * for non-`ready` or already-compact payloads.
 */
export function compactReadyPayloadJson(rawPayload: string): string {
  if (rawPayload.length <= 2048 || !isReadyPayloadJson(rawPayload)) {
    return rawPayload;
  }
  const parsed = safeJsonParse<Record<string, unknown> | null>(
    rawPayload,
    null,
  );
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return rawPayload;
  }
  if (parsed.type !== "ready") return rawPayload;
  return JSON.stringify(storableFrame(parsed));
}

/**
 * Collapses consecutive `ready` frames (keeping only the latest `ready` in each
 * contiguous run with no intervening non-`ready` frame). Each `ready` frame is
 * a full approval/generation snapshot that completely supersedes earlier
 * consecutive `ready` frames.
 */
export function collapseConsecutiveReadyRows<
  T extends { id: number; payload: string },
>(rows: readonly T[]): T[] {
  if (rows.length <= 1) return rows.slice();
  const out: T[] = [];
  let pendingReady: T | null = null;
  for (const row of rows) {
    if (isReadyPayloadJson(row.payload)) {
      pendingReady = row;
    } else {
      if (pendingReady !== null) {
        out.push(pendingReady);
        pendingReady = null;
      }
      out.push(row);
    }
  }
  if (pendingReady !== null) {
    out.push(pendingReady);
  }
  return out;
}

function applyRowByteBudget(
  rows: readonly RawEventRow[],
  limit: number,
  maxBytes: number,
): RawEventPageResult {
  const out: RawEventRow[] = [];
  let totalBytes = 0;
  let hasMore = false;
  for (let i = 0; i < rows.length; i++) {
    if (out.length >= limit) break;
    const row = rows[i]!;
    const compacted = compactReadyPayloadJson(row.payload);
    // Approximate envelope overhead: {"cursor":...,"runner_id":"...","payload":...},
    const approxBytes = Buffer.byteLength(compacted, "utf8") + 96;
    if (out.length > 0 && totalBytes + approxBytes > maxBytes) {
      hasMore = true;
      break;
    }
    totalBytes += approxBytes;
    out.push(
      compacted === row.payload
        ? row
        : { id: row.id, runner: row.runner, payload: compacted },
    );
  }
  return { rows: out, hasMore };
}

interface CollapsedNullHubRangeResult {
  rows: RawEventRow[];
  capped: boolean;
}

function queryCollapsedNullHubRangeInSqlite(
  stmt: (sql: string) => StatementSync,
  owner: string,
  runner: string,
  afterId: number,
  beforeId: number | undefined,
  limit: number,
): CollapsedNullHubRangeResult {
  if (beforeId !== undefined && beforeId <= afterId + 1) {
    return { rows: [], capped: false };
  }
  const statement =
    beforeId !== undefined
      ? stmt(
          `SELECT id,runner,payload FROM remote_events
             WHERE owner=? AND runner=? AND hub IS NULL AND id>? AND id<?
             ORDER BY id ASC`,
        )
      : stmt(
          `SELECT id,runner,payload FROM remote_events
             WHERE owner=? AND runner=? AND hub IS NULL AND id>?
             ORDER BY id ASC`,
        );
  const iter = (
    beforeId !== undefined
      ? statement.iterate(owner, runner, afterId, beforeId)
      : statement.iterate(owner, runner, afterId)
  ) as IterableIterator<RawEventRow>;

  const rows: RawEventRow[] = [];
  let pendingReady: RawEventRow | null = null;
  let capped = false;

  for (const row of iter) {
    if (rows.length >= limit) {
      capped = true;
      break;
    }
    if (isReadyPayloadJson(row.payload)) {
      pendingReady = row;
      continue;
    }
    if (pendingReady !== null) {
      rows.push(pendingReady);
      pendingReady = null;
      if (rows.length >= limit) {
        capped = true;
        break;
      }
    }
    rows.push(row);
  }

  if (pendingReady !== null) {
    if (rows.length < limit) {
      rows.push(pendingReady);
    } else {
      capped = true;
    }
  }

  return { rows, capped };
}

export function queryRemoteEventsRawPageInSqlite(
  stmt: (sql: string) => StatementSync,
  owner: string,
  after: number,
  runner?: string,
  hub?: string,
  limit = 256,
  maxBytes = MAX_EVENTS_PAGE_BYTES,
): RawEventPageResult {
  const boundedLimit = Math.min(Math.max(1, Number(limit) || 256), 1000);
  if (runner !== undefined && hub !== undefined) {
    const sessionRows = stmt(
      `SELECT id,runner,payload FROM remote_events
         WHERE owner=? AND runner=? AND hub=? AND id>?
         ORDER BY id LIMIT ?`,
    ).all(owner, runner, hub, after, boundedLimit) as unknown as RawEventRow[];

    if (sessionRows.length === 0) {
      const { rows: nullRows, capped } = queryCollapsedNullHubRangeInSqlite(
        stmt,
        owner,
        runner,
        after,
        undefined,
        boundedLimit,
      );
      if (nullRows.length === 0) return { rows: [], hasMore: false };
      const result = applyRowByteBudget(nullRows, boundedLimit, maxBytes);
      return { rows: result.rows, hasMore: result.hasMore || capped };
    }

    const firstId = Number(sessionRows[0]!.id);
    const lastId = Number(sessionRows[sessionRows.length - 1]!.id);
    const { rows: preNull, capped: preCapped } =
      queryCollapsedNullHubRangeInSqlite(
        stmt,
        owner,
        runner,
        after,
        firstId,
        boundedLimit,
      );
    if (preCapped) {
      const result = applyRowByteBudget(preNull, boundedLimit, maxBytes);
      return { rows: result.rows, hasMore: true };
    }

    const { rows: midNull, capped: midCapped } =
      queryCollapsedNullHubRangeInSqlite(
        stmt,
        owner,
        runner,
        firstId,
        lastId,
        boundedLimit,
      );

    const cutoffId = midCapped
      ? Number(midNull[midNull.length - 1]!.id)
      : Number.MAX_SAFE_INTEGER;

    const { rows: postNull, capped: postCapped } =
      !midCapped && sessionRows.length < boundedLimit
        ? queryCollapsedNullHubRangeInSqlite(
            stmt,
            owner,
            runner,
            lastId,
            undefined,
            boundedLimit,
          )
        : { rows: [] as RawEventRow[], capped: false };

    const merged: RawEventRow[] = [];
    for (const row of preNull) merged.push(row);
    for (const row of sessionRows) {
      if (Number(row.id) <= cutoffId) merged.push(row);
    }
    for (const row of midNull) merged.push(row);
    for (const row of postNull) merged.push(row);
    merged.sort((a, b) => Number(a.id) - Number(b.id));

    const sessionHitLimit = sessionRows.length >= boundedLimit;
    const collapsed = collapseSupersededSnapshotRows(
      collapseConsecutiveReadyRows(merged),
    );
    const result = applyRowByteBudget(collapsed, boundedLimit, maxBytes);
    const hasMore =
      result.hasMore ||
      midCapped ||
      postCapped ||
      sessionHitLimit ||
      collapsed.length > result.rows.length;
    return { rows: result.rows, hasMore };
  }

  const rows = (runner !== undefined
    ? stmt(
        "SELECT id,runner,payload FROM remote_events WHERE owner=? AND runner=? AND id>? ORDER BY id LIMIT ?",
      ).all(owner, runner, after, boundedLimit)
    : stmt(
        "SELECT id,runner,payload FROM remote_events WHERE owner=? AND id>? ORDER BY id LIMIT ?",
      ).all(owner, after, boundedLimit)) as unknown as RawEventRow[];

  return applyRowByteBudget(rows, boundedLimit, maxBytes);
}
