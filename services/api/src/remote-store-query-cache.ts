import { dehydrateRemoteCommand } from "./remote-store-validation.js";
import type { StatementSync } from "node:sqlite";
import type { RemoteBinding, RemoteCommand } from "@agent-pulse/contracts";
import {
  isPrivilegedSessionInSqlite,
  queryCommandHistoryInSqlite,
  querySessionCursorInSqlite,
} from "./remote-store-bounds.js";
import {
  isExplicitlyPrivilegedCommand,
  isPluginBackedSessionInSqlite,
} from "./remote-member-policy.js";
import {
  readEventsRawJsonPageCached,
  type CachedRemoteSession,
  type FrameCommitNotification,
  type RemoteStoreHotCache,
} from "./remote-store-cache.js";

const MAX_COMMAND_HISTORY_SESSIONS = 256;
const MAX_SESSION_CURSOR_ENTRIES = 4096;
const MAX_EVENT_PAGE_ENTRIES = 128;
const MAX_EVENT_PAGE_BYTES = 32 * 1024 * 1024;
const MAX_HISTORY_ITEMS = 200;

export interface RunnerWatermarks {
  received: number;
  command_seq: number;
  command_ack: number;
}

export interface CommandHistoryEntry {
  command: RemoteCommand;
  receipt: unknown;
}

interface CachedEventPage {
  rawJson: string;
  hasMore: boolean;
  bytes: number;
  owner: string;
  runner: string | undefined;
  hub: string | undefined;
}

interface PrivilegedRunnerSet {
  hubs: Set<string>;
  natives: Set<string>;
}

/**
 * Write-through RAM query cache for `RemoteContentStore`.
 *
 * Eliminates repeated SQLite reads and JSON parses across hot Runner/client
 * operations: `watermarks`, `sessionCursor`, `commandHistory`,
 * `isPrivilegedSession`, `runnerDeviceName`, and cold `eventsRawJson` pages.
 */
export class RemoteStoreQueryCache {
  private readonly watermarks = new Map<string, RunnerWatermarks>();
  private readonly sessionCursors = new Map<string, number>();
  private readonly runnerNullCursors = new Map<string, number>();
  private readonly commandHistories = new Map<string, CommandHistoryEntry[]>();
  private readonly privilegedByRunner = new Map<string, PrivilegedRunnerSet>();
  private readonly deviceNames = new Map<string, string | null>();
  private readonly eventPages = new Map<string, CachedEventPage>();
  private eventPageBytes = 0;

  private static skey(owner: string, runner: string, hub: string): string {
    return `${owner}\u0000${runner}\u0000${hub}`;
  }

  private static rkey(owner: string, runner: string): string {
    return `${owner}\u0000${runner}`;
  }

  private static hkey(runner: string, hub: string): string {
    return `${runner}\u0000${hub}`;
  }

  private static pkey(
    owner: string,
    after: number,
    runner: string | undefined,
    hub: string | undefined,
    limit: number,
  ): string {
    return `${owner}\u0000${runner ?? ""}\u0000${hub ?? ""}\u0000${after}\u0000${limit}`;
  }

  getWatermarks(
    stmt: (sql: string) => StatementSync,
    runner: string,
  ): RunnerWatermarks | undefined {
    const cached = this.watermarks.get(runner);
    if (cached !== undefined) return { ...cached };
    const row = stmt(
      "SELECT received,command_seq,command_ack FROM remote_runners WHERE runner=?",
    ).get(runner);
    if (!row) return undefined;
    const loaded: RunnerWatermarks = {
      received: Number(row.received),
      command_seq: Number(row.command_seq),
      command_ack: Number(row.command_ack),
    };
    this.watermarks.set(runner, loaded);
    return { ...loaded };
  }

  setWatermarkReceived(runner: string, received: number): void {
    const cur = this.watermarks.get(runner);
    if (cur) cur.received = received;
  }

  setWatermarkCommandSeq(runner: string, commandSeq: number): void {
    const cur = this.watermarks.get(runner);
    if (cur) cur.command_seq = commandSeq;
  }

  setWatermarkCommandAck(runner: string, commandAck: number): void {
    const cur = this.watermarks.get(runner);
    if (cur) cur.command_ack = commandAck;
  }

  invalidateWatermarks(runner: string): void {
    this.watermarks.delete(runner);
  }

  invalidatePrivileged(owner: string, runner: string): void {
    this.privilegedByRunner.delete(RemoteStoreQueryCache.rkey(owner, runner));
  }

  getSessionCursor(
    stmt: (sql: string) => StatementSync,
    owner: string,
    runner: string,
    hub: string,
  ): number {
    const key = RemoteStoreQueryCache.skey(owner, runner, hub);
    const sCur = this.sessionCursors.get(key);
    const rKey = RemoteStoreQueryCache.rkey(owner, runner);
    const nCur = this.runnerNullCursors.get(rKey);
    if (sCur !== undefined && nCur !== undefined) {
      return sCur > nCur ? sCur : nCur;
    }
    const val = querySessionCursorInSqlite(stmt, owner, runner, hub);
    this.setBounded(this.sessionCursors, key, val, MAX_SESSION_CURSOR_ENTRIES);
    if (nCur === undefined) {
      const nullRow = stmt(
        "SELECT COALESCE(MAX(id),0) AS cursor FROM remote_events WHERE owner=? AND runner=? AND hub IS NULL",
      ).get(owner, runner) as { cursor?: number } | undefined;
      this.runnerNullCursors.set(rKey, Number(nullRow?.cursor ?? 0));
    }
    return val;
  }

  getCommandHistory(
    stmt: (sql: string) => StatementSync,
    runner: string,
    hub: string,
  ): CommandHistoryEntry[] {
    const key = RemoteStoreQueryCache.hkey(runner, hub);
    const cached = this.commandHistories.get(key);
    if (cached !== undefined) {
      this.commandHistories.delete(key);
      this.commandHistories.set(key, cached);
      return cached.slice();
    }
    const loaded = queryCommandHistoryInSqlite(stmt, runner, hub);
    this.setBounded(
      this.commandHistories,
      key,
      loaded,
      MAX_COMMAND_HISTORY_SESSIONS,
    );
    return loaded.slice();
  }

  onCommandSubmitted(
    owner: string,
    runner: string,
    command: RemoteCommand,
    seq: number,
  ): void {
    this.setWatermarkCommandSeq(runner, seq);
    const key = RemoteStoreQueryCache.hkey(runner, command.hub_session_id);
    const existing = this.commandHistories.get(key);
    if (existing !== undefined) {
      const duplicate = existing.some(
        (item) => item.command.client_cmd_id === command.client_cmd_id,
      );
      if (!duplicate) {
        existing.push({ command, receipt: null });
        if (existing.length > MAX_HISTORY_ITEMS) {
          existing.splice(0, existing.length - MAX_HISTORY_ITEMS);
        }
      }
    }
    if (isExplicitlyPrivilegedCommand(command)) {
      const rKey = RemoteStoreQueryCache.rkey(owner, runner);
      const priv = this.privilegedByRunner.get(rKey);
      if (priv) {
        priv.hubs.add(command.hub_session_id);
        if (
          command.command.action === "connect" &&
          typeof command.command.provider_session_id === "string"
        ) {
          priv.natives.add(command.command.provider_session_id);
        }
      }
    }
  }

  onReceiptPersisted(
    runner: string,
    hub: string | null,
    clientCmdId: string,
    receipt: unknown,
  ): void {
    if (hub === null) return;
    const key = RemoteStoreQueryCache.hkey(runner, hub);
    const existing = this.commandHistories.get(key);
    if (existing !== undefined) {
      let updated = false;
      for (let i = existing.length - 1; i >= 0; i--) {
        const entry = existing[i]!;
        if (entry.command.client_cmd_id === clientCmdId) {
          if (entry.receipt === null) {
            existing[i] = {
              command: dehydrateRemoteCommand(entry.command),
              receipt,
            };
          }
          updated = true;
          break;
        }
      }
      if (!updated) {
        this.commandHistories.delete(key);
      }
    }
  }

  invalidateCommandHistoryForRunner(runner: string): void {
    const prefix = `${runner}\u0000`;
    for (const key of this.commandHistories.keys()) {
      if (key.startsWith(prefix)) this.commandHistories.delete(key);
    }
  }

  isPrivilegedSession(
    stmt: (sql: string) => StatementSync,
    owner: string,
    runner: string,
    hub: string,
    providerSessionId?: string,
  ): boolean {
    const rKey = RemoteStoreQueryCache.rkey(owner, runner);
    let set = this.privilegedByRunner.get(rKey);
    if (set === undefined) {
      const hubs = new Set<string>();
      const natives = new Set<string>();
      for (const row of stmt(
        "SELECT hub, native FROM remote_sessions WHERE owner=? AND runner=? AND privileged=1",
      ).all(owner, runner) as Array<{ hub: string; native: string | null }>) {
        hubs.add(String(row.hub));
        if (row.native) natives.add(String(row.native));
      }
      for (const row of stmt(
        "SELECT hub, native FROM remote_privileged_sessions WHERE owner=? AND runner=?",
      ).all(owner, runner) as Array<{ hub: string; native: string | null }>) {
        hubs.add(String(row.hub));
        if (row.native) natives.add(String(row.native));
      }
      set = { hubs, natives };
      this.privilegedByRunner.set(rKey, set);
    }
    if (set.hubs.has(hub)) return true;
    if (providerSessionId !== undefined && set.natives.has(providerSessionId)) {
      return true;
    }
    return isPluginBackedSessionInSqlite(
      stmt,
      owner,
      runner,
      hub,
      providerSessionId,
    );
  }

  onBindingsWritten(
    owner: string,
    runner: string,
    bindings: readonly RemoteBinding[],
  ): void {
    const rKey = RemoteStoreQueryCache.rkey(owner, runner);
    const set = this.privilegedByRunner.get(rKey);
    if (!set) return;
    for (const b of bindings) {
      if (
        set.hubs.has(b.hub_session_id) ||
        set.natives.has(b.provider_session_id)
      ) {
        set.hubs.add(b.hub_session_id);
        set.natives.add(b.provider_session_id);
      }
    }
  }

  getRunnerDeviceName(
    stmt: (sql: string) => StatementSync,
    owner: string,
    runner: string,
  ): string | undefined {
    const rKey = RemoteStoreQueryCache.rkey(owner, runner);
    if (this.deviceNames.has(rKey)) {
      return this.deviceNames.get(rKey) ?? undefined;
    }
    const row = stmt(
      "SELECT device_name FROM remote_runners WHERE owner=? AND runner=?",
    ).get(owner, runner) as { device_name?: string | null } | undefined;
    const name = row?.device_name ?? null;
    this.deviceNames.set(rKey, name);
    return name ?? undefined;
  }

  setRunnerDeviceName(owner: string, runner: string, deviceName: string): void {
    this.deviceNames.set(RemoteStoreQueryCache.rkey(owner, runner), deviceName);
  }

  getEventPage(
    owner: string,
    after: number,
    runner: string | undefined,
    hub: string | undefined,
    limit: number,
  ): { rawJson: string; hasMore: boolean } | undefined {
    const key = RemoteStoreQueryCache.pkey(owner, after, runner, hub, limit);
    const hit = this.eventPages.get(key);
    if (hit === undefined) return undefined;
    this.eventPages.delete(key);
    this.eventPages.set(key, hit);
    return { rawJson: hit.rawJson, hasMore: hit.hasMore };
  }

  putEventPage(
    owner: string,
    after: number,
    runner: string | undefined,
    hub: string | undefined,
    limit: number,
    rawJson: string,
    hasMore = false,
  ): void {
    const bytes = rawJson.length + 128;
    if (bytes > MAX_EVENT_PAGE_BYTES) return;
    const key = RemoteStoreQueryCache.pkey(owner, after, runner, hub, limit);
    const prev = this.eventPages.get(key);
    if (prev !== undefined) {
      this.eventPageBytes = Math.max(0, this.eventPageBytes - prev.bytes);
      this.eventPages.delete(key);
    }
    while (
      this.eventPages.size > 0 &&
      (this.eventPages.size >= MAX_EVENT_PAGE_ENTRIES ||
        this.eventPageBytes + bytes > MAX_EVENT_PAGE_BYTES)
    ) {
      const oldestKey = this.eventPages.keys().next().value;
      if (oldestKey === undefined) break;
      const oldest = this.eventPages.get(oldestKey);
      this.eventPages.delete(oldestKey);
      if (oldest) {
        this.eventPageBytes = Math.max(0, this.eventPageBytes - oldest.bytes);
      }
    }
    this.eventPages.set(key, { rawJson, hasMore, bytes, owner, runner, hub });
    this.eventPageBytes += bytes;
  }

  onFrameCommitted(info: FrameCommitNotification): void {
    const { owner, runner, hub, eventId, prunedThrough } = info;
    if (info.runnerSeq !== undefined) {
      this.setWatermarkReceived(runner, info.runnerSeq);
    }
    if (info.dropped) return;
    if (info.deviceName) {
      this.setRunnerDeviceName(owner, runner, info.deviceName);
    }
    if (info.receiptCommandId !== undefined) {
      this.onReceiptPersisted(
        runner,
        hub,
        info.receiptCommandId,
        info.receiptValue,
      );
    }
    const rKey = RemoteStoreQueryCache.rkey(owner, runner);
    if (hub === null) {
      const prev = this.runnerNullCursors.get(rKey);
      if (prev === undefined || eventId > prev) {
        this.runnerNullCursors.set(rKey, eventId);
      }
    } else {
      const sKey = RemoteStoreQueryCache.skey(owner, runner, hub);
      const prev = this.sessionCursors.get(sKey);
      if (prev === undefined || eventId > prev) {
        this.setBounded(
          this.sessionCursors,
          sKey,
          eventId,
          MAX_SESSION_CURSOR_ENTRIES,
        );
      }
    }
    if (prunedThrough !== undefined) {
      const nullCur = this.runnerNullCursors.get(rKey);
      if (nullCur !== undefined && nullCur <= prunedThrough) {
        this.runnerNullCursors.delete(rKey);
      }
      const sPrefix = `${owner}\u0000${runner}\u0000`;
      for (const [k, cur] of this.sessionCursors) {
        if (k.startsWith(sPrefix) && cur <= prunedThrough) {
          this.sessionCursors.delete(k);
        }
      }
    }
    // Selectively evict only affected cached event pages.
    for (const [k, page] of this.eventPages) {
      if (page.owner !== owner) continue;
      const matchesRunner = page.runner === undefined || page.runner === runner;
      if (!matchesRunner) continue;
      if (
        prunedThrough !== undefined ||
        hub === null ||
        page.hub === undefined ||
        page.hub === hub
      ) {
        this.eventPages.delete(k);
        this.eventPageBytes = Math.max(0, this.eventPageBytes - page.bytes);
      }
    }
  }

  invalidateRunnerOwnerChange(
    previousOwner: string,
    newOwner: string,
    runner: string,
  ): void {
    this.watermarks.delete(runner);
    this.invalidateCommandHistoryForRunner(runner);
    for (const owner of [previousOwner, newOwner]) {
      const rKey = RemoteStoreQueryCache.rkey(owner, runner);
      this.runnerNullCursors.delete(rKey);
      this.privilegedByRunner.delete(rKey);
      this.deviceNames.delete(rKey);
      const sPrefix = `${owner}\u0000${runner}\u0000`;
      for (const k of this.sessionCursors.keys()) {
        if (k.startsWith(sPrefix)) this.sessionCursors.delete(k);
      }
      for (const [k, page] of this.eventPages) {
        if (page.owner === owner) {
          this.eventPages.delete(k);
          this.eventPageBytes = Math.max(0, this.eventPageBytes - page.bytes);
        }
      }
    }
  }

  onBindingDeleted(owner: string, runner: string): void {
    this.privilegedByRunner.delete(RemoteStoreQueryCache.rkey(owner, runner));
  }

  clear(): void {
    this.watermarks.clear();
    this.sessionCursors.clear();
    this.runnerNullCursors.clear();
    this.commandHistories.clear();
    this.privilegedByRunner.clear();
    this.deviceNames.clear();
    this.eventPages.clear();
    this.eventPageBytes = 0;
  }

  private setBounded<K, V>(
    map: Map<K, V>,
    key: K,
    value: V,
    maxEntries: number,
  ): void {
    if (map.has(key)) {
      map.delete(key);
    } else if (map.size >= maxEntries) {
      const oldest = map.keys().next().value;
      if (oldest !== undefined) map.delete(oldest);
    }
    map.set(key, value);
  }
}

export { isPrivilegedSessionInSqlite };
export type RemoteSession = CachedRemoteSession;
export interface ContentEvent {
  cursor: number;
  runner_id: string;
  payload: Record<string, unknown>;
}
export interface RemoteContentStoreOptions {
  eventRetention?: number;
  eventRetentionBytes?: number;
  maxHelloCacheEntries?: number;
  maxHelloCacheBytes?: number;
  maxReceiptedCommands?: number;
}
export type RemoteChangeListener = (owner: string) => void;
export type RemotePluginChangeListener = (
  owner: string,
  runner: string,
) => void;

export function readEventsRawJsonPageWithCaches(
  hotCache: RemoteStoreHotCache,
  queryCache: RemoteStoreQueryCache,
  stmt: (sql: string) => StatementSync,
  owner: string,
  after: number,
  runner?: string,
  hub?: string,
  limit = 256,
): { rawJson: string; hasMore: boolean } {
  const bounded = Math.min(Math.max(1, Number(limit) || 256), 1000);
  const fromRing = hotCache.readRawEventJsonsPageFromRing(
    owner,
    after,
    runner,
    hub,
    bounded,
  );
  if (fromRing !== null) {
    return { rawJson: fromRing.items.join(","), hasMore: fromRing.hasMore };
  }
  const cachedPage = queryCache.getEventPage(
    owner,
    after,
    runner,
    hub,
    bounded,
  );
  if (cachedPage !== undefined) return cachedPage;
  const page = readEventsRawJsonPageCached(
    hotCache,
    stmt,
    owner,
    after,
    runner,
    hub,
    bounded,
  );
  queryCache.putEventPage(
    owner,
    after,
    runner,
    hub,
    bounded,
    page.rawJson,
    page.hasMore,
  );
  return page;
}

export function deleteBindingInSqlite(
  stmt: (sql: string) => StatementSync,
  hotCache: RemoteStoreHotCache,
  queryCache: RemoteStoreQueryCache,
  owner: string,
  runner: string,
  hub: string,
): void {
  stmt("DELETE FROM remote_sessions WHERE owner=? AND runner=? AND hub=?").run(
    owner,
    runner,
    hub,
  );
  stmt(
    "DELETE FROM remote_privileged_sessions WHERE owner=? AND runner=? AND hub=?",
  ).run(owner, runner, hub);
  stmt(
    "DELETE FROM remote_resume_points WHERE owner=? AND runner=? AND hub=?",
  ).run(owner, runner, hub);
  hotCache.invalidateSession(owner, runner, hub);
  hotCache.deleteResumeForSession(owner, runner, hub);
  queryCache.onBindingDeleted(owner, runner);
}
