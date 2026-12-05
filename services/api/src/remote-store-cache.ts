import type { StatementSync } from "node:sqlite";
import type { RemoteBinding } from "@agent-pulse/contracts";
import { safeJsonParse } from "./remote-store-bounds.js";

export interface CachedRemoteSession {
  runner_id: string;
  binding: RemoteBinding;
}

export interface StreamFrameEntry {
  cursor: number;
  sseFrame: string;
}

interface RingEventEntry {
  cursor: number;
  runner_id: string;
  hub: string | null;
  rawPayload: string;
  rawEventJson: string;
  sseFrame: string;
  bytes: number;
}

const MAX_RING_EVENTS_PER_OWNER = 512;
const MAX_RING_BYTES_PER_OWNER = 16 * 1024 * 1024;
const MAX_RING_OWNERS = 64;
const MAX_RESUME_CACHE_ENTRIES = 4096;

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

export function isResumeTranscriptPayload(
  payload: Record<string, unknown>,
): boolean {
  if (payload.type !== "event") return false;
  const event = payload.event as
    { kind?: unknown; raw?: { params?: { items?: unknown } } } | undefined;
  const items = event?.raw?.params?.items;
  return (
    event?.kind === "history/snapshot" &&
    Array.isArray(items) &&
    items.length > 0
  );
}

export function isResumeApprovalsPayload(
  payload: Record<string, unknown>,
): boolean {
  return payload.type === "ready" && Array.isArray(payload.pending_approvals);
}

class OwnerEventRing {
  private readonly entries: RingEventEntry[] = [];
  private totalBytes = 0;
  private head = 0;
  private oldestContinuousCursor: number | null = null;

  push(entry: RingEventEntry): void {
    if (entry.bytes > MAX_RING_BYTES_PER_OWNER) {
      this.clear();
      return;
    }
    const len = this.entries.length - this.head;
    if (len === 0) {
      this.oldestContinuousCursor = entry.cursor;
    }
    this.entries.push(entry);
    this.totalBytes += entry.bytes;
    while (
      this.entries.length - this.head > MAX_RING_EVENTS_PER_OWNER ||
      this.totalBytes > MAX_RING_BYTES_PER_OWNER
    ) {
      const removed = this.entries[this.head]!;
      this.head += 1;
      this.totalBytes -= removed.bytes;
      const next = this.entries[this.head];
      this.oldestContinuousCursor = next ? next.cursor : null;
    }
    if (this.head >= 256 && this.head * 2 >= this.entries.length) {
      this.entries.splice(0, this.head);
      this.head = 0;
    }
  }

  clear(): void {
    this.entries.length = 0;
    this.head = 0;
    this.totalBytes = 0;
    this.oldestContinuousCursor = null;
  }

  private lowerBound(after: number): number | null {
    const start = this.head;
    const end = this.entries.length;
    if (start >= end || this.oldestContinuousCursor === null) return null;
    if (after < this.oldestContinuousCursor - 1) return null;
    let lo = start;
    let hi = end;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (this.entries[mid]!.cursor <= after) {
        lo = mid + 1;
      } else {
        hi = mid;
      }
    }
    return lo;
  }

  readStreamFrames(after: number, limit: number): StreamFrameEntry[] | null {
    const idx = this.lowerBound(after);
    if (idx === null) return null;
    const end = Math.min(this.entries.length, idx + limit);
    return this.entries.slice(idx, end);
  }

  readRawEventJsons(
    after: number,
    runner: string | undefined,
    hub: string | undefined,
    limit: number,
  ): string[] | null {
    const idx = this.lowerBound(after);
    if (idx === null) return null;
    const out: string[] = [];
    for (let i = idx; i < this.entries.length && out.length < limit; i++) {
      const entry = this.entries[i]!;
      if (runner !== undefined && entry.runner_id !== runner) continue;
      if (hub !== undefined && entry.hub !== null && entry.hub !== hub) {
        continue;
      }
      out.push(entry.rawEventJson);
    }
    return out;
  }
}

export interface FrameCommitNotification {
  owner: string;
  runner: string;
  hub: string | null;
  eventId: number;
  rawPayload: string;
  payloadBytes: number;
  isTranscriptResume: boolean;
  isApprovalsResume: boolean;
  prunedThrough?: number | undefined;
}

export class RemoteStoreHotCache {
  readonly runnerOwners = new Map<string, string>();
  readonly ownerCursors = new Map<string, number>();
  readonly minCursors = new Map<string, number | null>();
  readonly ownerSessions = new Map<string, CachedRemoteSession[]>();
  readonly sessionByKey = new Map<string, RemoteBinding | undefined>();
  readonly ownerRunnerIds = new Map<string, string[]>();
  readonly transcriptResume = new Map<string, number | null>();
  readonly approvalsResume = new Map<string, number | null>();
  private readonly ownerRings = new Map<string, OwnerEventRing>();

  static sessionKey(owner: string, runner: string, hub: string): string {
    return `${owner}\0${runner}\0${hub}`;
  }

  static runnerKey(owner: string, runner?: string): string {
    return runner === undefined ? `${owner}\0` : `${owner}\0${runner}`;
  }

  private getOrCreateRing(owner: string): OwnerEventRing {
    let ring = this.ownerRings.get(owner);
    if (ring === undefined) {
      if (this.ownerRings.size >= MAX_RING_OWNERS) {
        const oldest = this.ownerRings.keys().next().value;
        if (oldest !== undefined) this.ownerRings.delete(oldest);
      }
      ring = new OwnerEventRing();
      this.ownerRings.set(owner, ring);
    }
    return ring;
  }

  onFrameCommitted(info: FrameCommitNotification): void {
    const {
      owner,
      runner,
      hub,
      eventId,
      rawPayload,
      payloadBytes,
      isTranscriptResume,
      isApprovalsResume,
      prunedThrough,
    } = info;
    const prevMax = this.ownerCursors.get(owner);
    if (prevMax === undefined || eventId > prevMax) {
      this.ownerCursors.set(owner, eventId);
    }
    const ownerMinKey = RemoteStoreHotCache.runnerKey(owner);
    const runnerMinKey = RemoteStoreHotCache.runnerKey(owner, runner);
    if (prunedThrough !== undefined) {
      this.minCursors.delete(ownerMinKey);
      this.minCursors.delete(runnerMinKey);
      const prefix = `${owner}\0${runner}\0`;
      for (const [k, cur] of this.transcriptResume) {
        if (k.startsWith(prefix) && cur !== null && cur <= prunedThrough) {
          this.transcriptResume.set(k, null);
        }
      }
      const appCur = this.approvalsResume.get(runnerMinKey);
      if (appCur !== undefined && appCur !== null && appCur <= prunedThrough) {
        this.approvalsResume.set(runnerMinKey, null);
      }
      this.ownerRings.get(owner)?.clear();
    } else {
      const prevOwnerMin = this.minCursors.get(ownerMinKey);
      if (prevOwnerMin === null) {
        this.minCursors.set(ownerMinKey, eventId);
      }
      const prevRunnerMin = this.minCursors.get(runnerMinKey);
      if (prevRunnerMin === null) {
        this.minCursors.set(runnerMinKey, eventId);
      }
    }
    if (isTranscriptResume && hub !== null) {
      this.setBounded(
        this.transcriptResume,
        RemoteStoreHotCache.sessionKey(owner, runner, hub),
        eventId,
      );
    }
    if (isApprovalsResume) {
      this.setBounded(this.approvalsResume, runnerMinKey, eventId);
    }
    const rawEventJson = formatRawEventJson(eventId, runner, rawPayload);
    const sseFrame = formatSseRemoteFrame(eventId, rawEventJson);
    const entryBytes =
      payloadBytes + sseFrame.length + rawEventJson.length + 128;
    this.getOrCreateRing(owner).push({
      cursor: eventId,
      runner_id: runner,
      hub,
      rawPayload,
      rawEventJson,
      sseFrame,
      bytes: entryBytes,
    });
  }

  readStreamFramesFromRing(
    owner: string,
    after: number,
    limit: number,
  ): StreamFrameEntry[] | null {
    const ring = this.ownerRings.get(owner);
    if (!ring) return null;
    return ring.readStreamFrames(after, limit);
  }

  readRawEventJsonsFromRing(
    owner: string,
    after: number,
    runner: string | undefined,
    hub: string | undefined,
    limit: number,
  ): string[] | null {
    const ring = this.ownerRings.get(owner);
    if (!ring) return null;
    return ring.readRawEventJsons(after, runner, hub, limit);
  }

  invalidateSessionsForOwner(owner: string): void {
    this.ownerSessions.delete(owner);
    const prefix = `${owner}\0`;
    for (const key of this.sessionByKey.keys()) {
      if (key.startsWith(prefix)) this.sessionByKey.delete(key);
    }
  }

  invalidateSession(owner: string, runner: string, hub: string): void {
    this.ownerSessions.delete(owner);
    this.sessionByKey.delete(
      RemoteStoreHotCache.sessionKey(owner, runner, hub),
    );
  }

  invalidateRunnerOwnerChange(
    previousOwner: string,
    newOwner: string,
    runner: string,
  ): void {
    this.runnerOwners.set(runner, newOwner);
    for (const owner of [previousOwner, newOwner]) {
      this.ownerCursors.delete(owner);
      this.ownerRunnerIds.delete(owner);
      this.ownerRings.delete(owner);
      this.invalidateSessionsForOwner(owner);
      this.minCursors.delete(RemoteStoreHotCache.runnerKey(owner));
      this.minCursors.delete(RemoteStoreHotCache.runnerKey(owner, runner));
      this.approvalsResume.delete(RemoteStoreHotCache.runnerKey(owner, runner));
      const prefix = `${owner}\0${runner}\0`;
      for (const k of this.transcriptResume.keys()) {
        if (k.startsWith(prefix)) this.transcriptResume.delete(k);
      }
    }
  }

  deleteResumeForSession(owner: string, runner: string, hub: string): void {
    this.transcriptResume.delete(
      RemoteStoreHotCache.sessionKey(owner, runner, hub),
    );
  }

  setBounded<V>(map: Map<string, V>, key: string, value: V): void {
    if (!map.has(key) && map.size >= MAX_RESUME_CACHE_ENTRIES) {
      const oldest = map.keys().next().value;
      if (oldest !== undefined) map.delete(oldest);
    }
    map.set(key, value);
  }

  clear(): void {
    this.runnerOwners.clear();
    this.ownerCursors.clear();
    this.minCursors.clear();
    this.ownerSessions.clear();
    this.sessionByKey.clear();
    this.ownerRunnerIds.clear();
    this.transcriptResume.clear();
    this.approvalsResume.clear();
    this.ownerRings.clear();
  }
}

export function queryRemoteEventsRawInSqlite(
  stmt: (sql: string) => StatementSync,
  owner: string,
  after: number,
  runner?: string,
  hub?: string,
  limit = 256,
): Array<{ id: number; runner: string; payload: string }> {
  const boundedLimit = Math.min(Math.max(1, Number(limit) || 256), 1000);
  if (runner !== undefined && hub !== undefined) {
    return stmt(
      `SELECT id,runner,payload FROM (
         SELECT id,runner,payload FROM remote_events
           WHERE owner=? AND runner=? AND hub=? AND id>?
         UNION ALL
         SELECT id,runner,payload FROM remote_events
           WHERE owner=? AND runner=? AND hub IS NULL AND id>?
       ) ORDER BY id LIMIT ?`,
    ).all(
      owner,
      runner,
      hub,
      after,
      owner,
      runner,
      after,
      boundedLimit,
    ) as Array<{
      id: number;
      runner: string;
      payload: string;
    }>;
  }
  if (runner !== undefined) {
    return stmt(
      "SELECT id,runner,payload FROM remote_events WHERE owner=? AND runner=? AND id>? ORDER BY id LIMIT ?",
    ).all(owner, runner, after, boundedLimit) as Array<{
      id: number;
      runner: string;
      payload: string;
    }>;
  }
  return stmt(
    "SELECT id,runner,payload FROM remote_events WHERE owner=? AND id>? ORDER BY id LIMIT ?",
  ).all(owner, after, boundedLimit) as Array<{
    id: number;
    runner: string;
    payload: string;
  }>;
}

export function upsertTranscriptResumeInSqlite(
  stmt: (sql: string) => StatementSync,
  owner: string,
  runner: string,
  hub: string,
  cursor: number,
): void {
  stmt(
    `INSERT INTO remote_resume_points(owner,runner,hub,transcript_cursor)
     VALUES (?,?,?,?)
     ON CONFLICT(owner,runner,hub) DO UPDATE SET transcript_cursor=excluded.transcript_cursor`,
  ).run(owner, runner, hub, cursor);
}

export function upsertApprovalsResumeInSqlite(
  stmt: (sql: string) => StatementSync,
  owner: string,
  runner: string,
  cursor: number,
): void {
  stmt(
    `INSERT INTO remote_runner_resume(owner,runner,approvals_cursor)
     VALUES (?,?,?)
     ON CONFLICT(owner,runner) DO UPDATE SET approvals_cursor=excluded.approvals_cursor`,
  ).run(owner, runner, cursor);
}

export function clearPrunedResumePointersInSqlite(
  stmt: (sql: string) => StatementSync,
  runner: string,
  prunedThrough: number,
): void {
  stmt(
    "UPDATE remote_resume_points SET transcript_cursor=NULL WHERE runner=? AND transcript_cursor IS NOT NULL AND transcript_cursor<=?",
  ).run(runner, prunedThrough);
  stmt(
    "UPDATE remote_runner_resume SET approvals_cursor=NULL WHERE runner=? AND approvals_cursor IS NOT NULL AND approvals_cursor<=?",
  ).run(runner, prunedThrough);
}

export function resolveResumePointCached(
  cache: RemoteStoreHotCache,
  stmt: (sql: string) => StatementSync,
  fallbackScan: () => { transcript: number | null; approvals: number | null },
  owner: string,
  runner: string,
  hub: string,
): { transcript: number | null; approvals: number | null } {
  const sKey = RemoteStoreHotCache.sessionKey(owner, runner, hub);
  const rKey = RemoteStoreHotCache.runnerKey(owner, runner);
  let transcript = cache.transcriptResume.get(sKey);
  let approvals = cache.approvalsResume.get(rKey);
  if (transcript !== undefined && approvals !== undefined) {
    return { transcript, approvals };
  }
  let needsFallback = false;
  if (transcript === undefined) {
    const row = stmt(
      "SELECT transcript_cursor FROM remote_resume_points WHERE owner=? AND runner=? AND hub=?",
    ).get(owner, runner, hub) as
      { transcript_cursor: number | null } | undefined;
    if (row !== undefined) {
      transcript =
        row.transcript_cursor == null ? null : Number(row.transcript_cursor);
      cache.setBounded(cache.transcriptResume, sKey, transcript);
    } else {
      needsFallback = true;
    }
  }
  if (approvals === undefined) {
    const row = stmt(
      "SELECT approvals_cursor FROM remote_runner_resume WHERE owner=? AND runner=?",
    ).get(owner, runner) as { approvals_cursor: number | null } | undefined;
    if (row !== undefined) {
      approvals =
        row.approvals_cursor == null ? null : Number(row.approvals_cursor);
      cache.setBounded(cache.approvalsResume, rKey, approvals);
    } else {
      needsFallback = true;
    }
  }
  if (needsFallback) {
    const scanned = fallbackScan();
    if (transcript === undefined) {
      transcript = scanned.transcript;
      cache.setBounded(cache.transcriptResume, sKey, transcript);
      if (transcript !== null) {
        upsertTranscriptResumeInSqlite(stmt, owner, runner, hub, transcript);
      }
    }
    if (approvals === undefined) {
      approvals = scanned.approvals;
      cache.setBounded(cache.approvalsResume, rKey, approvals);
      if (approvals !== null) {
        upsertApprovalsResumeInSqlite(stmt, owner, runner, approvals);
      }
    }
  }
  return {
    transcript: transcript ?? null,
    approvals: approvals ?? null,
  };
}

export function readStreamFramesCached(
  cache: RemoteStoreHotCache,
  stmt: (sql: string) => StatementSync,
  owner: string,
  after: number,
  limit = 256,
): StreamFrameEntry[] {
  const boundedLimit = Math.min(Math.max(1, Number(limit) || 256), 1000);
  const fromRing = cache.readStreamFramesFromRing(owner, after, boundedLimit);
  if (fromRing !== null) return fromRing;
  const rows = queryRemoteEventsRawInSqlite(
    stmt,
    owner,
    after,
    undefined,
    undefined,
    boundedLimit,
  );
  const out: StreamFrameEntry[] = new Array(rows.length);
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]!;
    const cursor = Number(row.id);
    const rawEventJson = formatRawEventJson(
      cursor,
      String(row.runner),
      String(row.payload),
    );
    out[i] = {
      cursor,
      sseFrame: formatSseRemoteFrame(cursor, rawEventJson),
    };
  }
  return out;
}

export function readEventsRawJsonCached(
  cache: RemoteStoreHotCache,
  stmt: (sql: string) => StatementSync,
  owner: string,
  after: number,
  runner?: string,
  hub?: string,
  limit = 256,
): string {
  const boundedLimit = Math.min(Math.max(1, Number(limit) || 256), 1000);
  const fromRing = cache.readRawEventJsonsFromRing(
    owner,
    after,
    runner,
    hub,
    boundedLimit,
  );
  if (fromRing !== null) return fromRing.join(",");
  const rows = queryRemoteEventsRawInSqlite(
    stmt,
    owner,
    after,
    runner,
    hub,
    boundedLimit,
  );
  if (rows.length === 0) return "";
  const parts: string[] = new Array(rows.length);
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]!;
    parts[i] = formatRawEventJson(
      Number(row.id),
      String(row.runner),
      String(row.payload),
    );
  }
  return parts.join(",");
}

export function readSessionsCached(
  cache: RemoteStoreHotCache,
  stmt: (sql: string) => StatementSync,
  owner: string,
): CachedRemoteSession[] {
  const cached = cache.ownerSessions.get(owner);
  if (cached !== undefined) return cached.slice();
  const out: CachedRemoteSession[] = [];
  for (const row of stmt(
    "SELECT runner,binding FROM remote_sessions WHERE owner=? ORDER BY runner,hub",
  ).all(owner)) {
    const binding = safeJsonParse<RemoteBinding | null>(
      String(row.binding),
      null,
    );
    if (binding) {
      const runnerId = String(row.runner);
      out.push({ runner_id: runnerId, binding });
      cache.sessionByKey.set(
        RemoteStoreHotCache.sessionKey(owner, runnerId, binding.hub_session_id),
        binding,
      );
    }
  }
  cache.ownerSessions.set(owner, out);
  return out.slice();
}

export function readSessionCached(
  cache: RemoteStoreHotCache,
  stmt: (sql: string) => StatementSync,
  owner: string,
  runner: string,
  hub: string,
): RemoteBinding | undefined {
  const key = RemoteStoreHotCache.sessionKey(owner, runner, hub);
  if (cache.sessionByKey.has(key)) return cache.sessionByKey.get(key);
  const row = stmt(
    "SELECT binding FROM remote_sessions WHERE owner=? AND runner=? AND hub=?",
  ).get(owner, runner, hub);
  const binding = row
    ? (safeJsonParse<RemoteBinding | null>(String(row.binding), null) ??
      undefined)
    : undefined;
  cache.sessionByKey.set(key, binding);
  return binding;
}

export function readMinCursorCached(
  cache: RemoteStoreHotCache,
  stmt: (sql: string) => StatementSync,
  owner: string,
  runner?: string,
): number | null {
  const key = RemoteStoreHotCache.runnerKey(owner, runner);
  if (cache.minCursors.has(key)) return cache.minCursors.get(key) ?? null;
  const row = (
    runner !== undefined
      ? stmt(
          "SELECT MIN(id) AS min_id FROM remote_events WHERE owner=? AND runner=?",
        ).get(owner, runner)
      : stmt("SELECT MIN(id) AS min_id FROM remote_events WHERE owner=?").get(
          owner,
        )
  ) as { min_id: number | null } | undefined;
  const minId = row?.min_id == null ? null : Number(row.min_id);
  cache.minCursors.set(key, minId);
  return minId;
}

export function readOwnerCursorCached(
  cache: RemoteStoreHotCache,
  stmt: (sql: string) => StatementSync,
  owner: string,
): number {
  const cached = cache.ownerCursors.get(owner);
  if (cached !== undefined) return cached;
  const val = Number(
    stmt(
      "SELECT COALESCE(MAX(id),0) AS cursor FROM remote_events WHERE owner=?",
    ).get(owner)?.cursor ?? 0,
  );
  cache.ownerCursors.set(owner, val);
  return val;
}
