import { randomUUID } from "node:crypto";
import { RemoteArchives } from "./remote-archives.js";
import { RemoteQueue } from "./remote-queue.js";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync, type StatementSync } from "node:sqlite";
import {
  type AgentPlugin,
  type RemoteBinding,
  type RemoteCommand,
  type RemotePluginsResponse,
} from "@agent-pulse/contracts";
import {
  queryRunnerPluginsResponse,
  upsertRunnerPluginsRow,
} from "./remote-plugins.js";
import {
  createRunnerInsightsCache,
  type RunnerInsightsCache,
} from "./remote-insights.js";
import { RemoteFcmTokenStore } from "./remote-fcm-store.js";
import { OwnerListenerRegistry } from "./owner-listeners.js";
import {
  BoundedHelloCache,
  MAX_HELLO_CACHE_BYTES,
  MAX_HELLO_CACHE_ENTRIES,
  MAX_RECEIPTED_COMMANDS_PER_RUNNER,
  assertNativeIdentityMatch,
  loadRunnerHelloFromSqlite,
  queryExistingCommandInSqlite,
  queryDeviceNamesInSqlite,
  queryPendingCommandsInSqlite,
  queryRemoteEventsInSqlite,
  queryRunnerBindingsInSqlite,
  resetRunnerOwnerInSqlite,
  runSqliteImmediateTransaction,
  submitRemoteCommandInSqlite,
  supersedeStaleCommandsInSqlite,
  updateRunnerDeviceNameInSqlite,
  writeBindingsInSqlite,
} from "./remote-store-bounds.js";
import {
  applyAuthorizedWorkspaceToHello,
  findRemoteResumePoint,
  migrateRemoteStoreSchema,
  receiveRemoteFrame,
  receiveRemoteFrameBatch,
  recordDynamicWorkspaceOverlay,
  type CachedRunnerHello,
  type DynamicWorkspaceOverlay,
  type RemoteIngestContext,
  type RemoteIngestFrame,
  type RemoteIngestFrameResult,
  type RunnerEventSize,
} from "./remote-store-ingest.js";
import {
  REMOTE_STORE_SCHEMA,
  RUNNER_HELLO_LIST_FIELDS,
  RemoteStoreError,
  extractDiscoveryProviders,
  isWorkspaceAuthorizedInHello,
  projectRunnerHello,
} from "./remote-store-validation.js";
import {
  RemoteStoreHotCache,
  readMinCursorCached,
  readOwnerCursorCached,
  readSessionCached,
  readSessionsCached,
  readStreamFramesCached,
  resolveResumePointCached,
  type StreamFrameEntry,
} from "./remote-store-cache.js";
import {
  RemoteStoreQueryCache,
  deleteBindingInSqlite,
  readEventsRawJsonPageWithCaches,
  type ContentEvent,
  type RemoteChangeListener,
  type RemoteContentStoreOptions,
  type RemotePluginChangeListener,
  type RemoteSession,
} from "./remote-store-query-cache.js";

export { RUNNER_HELLO_LIST_FIELDS, RemoteStoreError, projectRunnerHello };

export type {
  ContentEvent,
  RemoteChangeListener,
  RemoteContentStoreOptions,
  RemoteIngestFrame,
  RemoteIngestFrameResult,
  RemotePluginChangeListener,
  RemoteSession,
};

const SNAPSHOT_LOOKBACK = 2000;
const EVENT_RETENTION = 20_000;
const EVENT_RETENTION_BYTES = 256 * 1024 * 1024;

export class RemoteContentStore {
  readonly replayEpoch = randomUUID();
  private db: DatabaseSync;
  readonly archives: RemoteArchives;
  readonly queue: RemoteQueue;
  private closed = false;
  private readonly listeners =
    new OwnerListenerRegistry<RemoteChangeListener>();
  private readonly pluginListeners =
    new OwnerListenerRegistry<RemotePluginChangeListener>();
  private readonly retention: number;
  private readonly retentionBytes: number;
  private readonly maxReceiptedCommands: number;
  private readonly statements = new Map<string, StatementSync>();
  private readonly runnerEventSizes = new Map<string, RunnerEventSize>();
  private readonly runnerReceiptedCounts = new Map<string, number>();
  private readonly helloCache: BoundedHelloCache;
  private readonly hotCache = new RemoteStoreHotCache();
  private readonly queryCache = new RemoteStoreQueryCache();
  private readonly dynamicWorkspaces = new Map<
    string,
    DynamicWorkspaceOverlay
  >();
  private cachedInsights: RunnerInsightsCache | undefined;
  private cachedFcm: RemoteFcmTokenStore | undefined;

  constructor(
    path: string,
    options: number | RemoteContentStoreOptions = EVENT_RETENTION,
  ) {
    const resolved =
      typeof options === "number" ? { eventRetention: options } : options;
    this.retention = Math.max(
      SNAPSHOT_LOOKBACK,
      resolved.eventRetention ?? EVENT_RETENTION,
    );
    this.retentionBytes = Math.max(
      1,
      resolved.eventRetentionBytes ?? EVENT_RETENTION_BYTES,
    );
    this.maxReceiptedCommands = Math.max(
      1,
      resolved.maxReceiptedCommands ?? MAX_RECEIPTED_COMMANDS_PER_RUNNER,
    );
    this.helloCache = new BoundedHelloCache(
      resolved.maxHelloCacheEntries ?? MAX_HELLO_CACHE_ENTRIES,
      resolved.maxHelloCacheBytes ?? MAX_HELLO_CACHE_BYTES,
    );
    const dir = dirname(path);
    if (dir && dir !== "." && dir !== "") mkdirSync(dir, { recursive: true });
    this.db = new DatabaseSync(path);
    this.db.exec(REMOTE_STORE_SCHEMA);
    migrateRemoteStoreSchema(this.db);
    this.archives = new RemoteArchives(this.db);
    this.queue = new RemoteQueue(this.db);
  }

  private stmt(sql: string): StatementSync {
    let cached = this.statements.get(sql);
    if (cached === undefined) {
      cached = this.db.prepare(sql);
      this.statements.set(sql, cached);
    }
    return cached;
  }

  private readonly getStmt = (sql: string): StatementSync => this.stmt(sql);

  helloCacheStats(): { entries: number; bytes: number } {
    return { entries: this.helloCache.size, bytes: this.helloCache.byteLength };
  }

  saveRunnerPlugins(
    owner: string,
    runner: string,
    registryUrl: string | undefined,
    plugins: AgentPlugin[],
  ): void {
    upsertRunnerPluginsRow(this.getStmt, owner, runner, registryUrl, plugins);
    this.notifyPlugins(owner, runner);
    this.notify(owner);
  }

  deleteRunnerPlugins(runner: string, expectedOwner?: string): void {
    if (expectedOwner !== undefined) {
      this.stmt(
        "DELETE FROM remote_runner_plugins WHERE runner=? AND owner=?",
      ).run(runner, expectedOwner);
      return;
    }
    this.stmt("DELETE FROM remote_runner_plugins WHERE runner=?").run(runner);
  }

  insightsCache(): RunnerInsightsCache {
    return (this.cachedInsights ??= createRunnerInsightsCache(this.getStmt));
  }

  runnerDeviceName(owner: string, runner: string): string | undefined {
    return this.queryCache.getRunnerDeviceName(this.getStmt, owner, runner);
  }

  runnerOwner(runner: string): string | undefined {
    const cached = this.hotCache.runnerOwners.get(runner);
    if (cached !== undefined) return cached;
    const row = this.stmt(
      "SELECT owner FROM remote_runners WHERE runner=?",
    ).get(runner) as { owner: string } | undefined;
    if (!row) return undefined;
    const owner = String(row.owner);
    this.hotCache.runnerOwners.set(runner, owner);
    return owner;
  }

  onPluginChange(listener: RemotePluginChangeListener): () => void;
  onPluginChange(
    owner: string,
    listener: RemotePluginChangeListener,
  ): () => void;
  onPluginChange(
    ownerOrListener: string | RemotePluginChangeListener,
    listener?: RemotePluginChangeListener,
  ): () => void {
    return this.pluginListeners.subscribe(ownerOrListener, listener);
  }

  private notifyPlugins(owner: string, runner: string): void {
    this.pluginListeners.notify(owner, owner, runner);
  }

  listRunnerPlugins(
    owner: string,
    runnerFilter?: string,
  ): RemotePluginsResponse {
    return queryRunnerPluginsResponse(this.getStmt, owner, runnerFilter);
  }

  onChange(listener: RemoteChangeListener): () => void;
  onChange(owner: string, listener: RemoteChangeListener): () => void;
  onChange(
    ownerOrListener: string | RemoteChangeListener,
    listener?: RemoteChangeListener,
  ): () => void {
    return this.listeners.subscribe(ownerOrListener, listener);
  }

  notify(owner: string): void {
    this.listeners.notify(owner, owner);
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.listeners.clear();
    this.pluginListeners.clear();
    this.statements.clear();
    this.runnerEventSizes.clear();
    this.runnerReceiptedCounts.clear();
    this.helloCache.clear();
    this.hotCache.clear();
    this.queryCache.clear();
    this.dynamicWorkspaces.clear();
    this.cachedInsights = undefined;
    this.db.close();
  }

  register(owner: string, runner: string): void {
    if (this.hotCache.runnerOwners.get(runner) === owner) return;
    const prior = this.stmt(
      "SELECT owner FROM remote_runners WHERE runner=?",
    ).get(runner) as { owner: string } | undefined;
    if (prior && prior.owner !== owner) {
      const previousOwner = String(prior.owner);
      this.transaction(() => {
        resetRunnerOwnerInSqlite((sql) => this.stmt(sql), runner, owner);
        this.archives.forgetRunner(previousOwner, runner);
      });
      this.runnerEventSizes.delete(runner);
      this.runnerReceiptedCounts.delete(runner);
      this.helloCache.delete(runner);
      this.dynamicWorkspaces.delete(runner);
      this.cachedInsights?.deleteForRunner(runner);
      this.hotCache.invalidateRunnerOwnerChange(previousOwner, owner, runner);
      this.queryCache.invalidateRunnerOwnerChange(previousOwner, owner, runner);
      this.notify(previousOwner);
      this.notify(owner);
      return;
    }
    if (!prior) {
      this.stmt(
        "INSERT OR IGNORE INTO remote_runners(runner,owner) VALUES (?,?)",
      ).run(runner, owner);
      this.helloCache.delete(runner);
      this.hotCache.ownerRunnerIds.delete(owner);
      this.queryCache.invalidateWatermarks(runner);
    }
    this.hotCache.runnerOwners.set(runner, owner);
  }

  watermarks(runner: string): {
    received: number;
    command_seq: number;
    command_ack: number;
  } {
    const wm = this.queryCache.getWatermarks((sql) => this.stmt(sql), runner);
    if (!wm) throw new RemoteStoreError("runner_not_found");
    return wm;
  }

  private loadRunnerHelloEntry(runner: string): CachedRunnerHello | undefined {
    const cached = this.helloCache.get(runner);
    if (cached !== undefined) return cached;
    const entry = loadRunnerHelloFromSqlite((sql) => this.stmt(sql), runner);
    if (!entry) return undefined;
    this.helloCache.set(runner, entry);
    return entry;
  }

  runners(owner: string, thin = false) {
    return this.ownerRunnersList(owner).map((id) => {
      const entry = this.loadRunnerHelloEntry(id);
      const hello = thin ? entry?.thin : entry?.full;
      return {
        runner_id: id,
        hello: entry?.owner === owner && hello ? { ...hello } : null,
      };
    });
  }

  private ownerRunnersList(owner: string): string[] {
    let ids = this.hotCache.ownerRunnerIds.get(owner);
    if (ids === undefined) {
      const rows = this.stmt(
        "SELECT runner FROM remote_runners WHERE owner=? ORDER BY runner",
      ).all(owner) as Array<{ runner: string }>;
      ids = rows.map((row) => String(row.runner));
      this.hotCache.ownerRunnerIds.set(owner, ids);
    }
    return ids;
  }

  thinRunners(owner: string) {
    return this.runners(owner, true);
  }

  deviceNames(owner: string): Map<string, string> {
    return queryDeviceNamesInSqlite(
      (sql) => this.stmt(sql),
      (id) => this.loadRunnerHelloEntry(id),
      owner,
    );
  }

  runnerVersions(owner: string): Map<string, string> {
    const versions = new Map<string, string>();
    for (const r of this.thinRunners(owner)) {
      const v = r.hello?.runner_version;
      if (typeof v === "string" && v.trim() !== "")
        versions.set(r.runner_id, v.trim());
    }
    return versions;
  }

  recordDeviceName(owner: string, runner: string, deviceName: string): void {
    const trimmed = deviceName.trim();
    if (!trimmed) return;
    this.register(owner, runner);
    updateRunnerDeviceNameInSqlite(
      (sql) => this.stmt(sql),
      owner,
      runner,
      trimmed,
    );
    this.helloCache.delete(runner);
    this.queryCache.setRunnerDeviceName(owner, runner, trimmed);
  }

  sessions(owner: string): RemoteSession[] {
    return readSessionsCached(this.hotCache, this.getStmt, owner);
  }

  patchComposer(owner: string, runner: string, hub: string, patch: string) {
    const row = this.stmt(
      `UPDATE remote_sessions SET composer=json_set(json_patch(coalesce(composer,'{}'),?),
       '$.revision',coalesce(json_extract(composer,'$.revision'),0)+1)
       WHERE owner=? AND runner=? AND hub=? RETURNING composer`,
    ).get(patch, owner, runner, hub);
    if (!row) throw new RemoteStoreError("session_not_found");
    this.hotCache.ownerSessions.delete(owner);
    return JSON.parse(String(row.composer)) as Record<string, unknown>;
  }

  session(
    owner: string,
    runner: string,
    hub: string,
  ): RemoteBinding | undefined {
    return readSessionCached(this.hotCache, this.getStmt, owner, runner, hub);
  }

  isPrivilegedSession(
    owner: string,
    runner: string,
    hub: string,
    providerSessionId?: string,
  ): boolean {
    return this.queryCache.isPrivilegedSession(
      this.getStmt,
      owner,
      runner,
      hub,
      providerSessionId,
    );
  }

  workspaceStatus(
    owner: string,
    runner: string,
    generation: string,
    workspace: string,
  ):
    | "ready"
    | "runner_not_ready"
    | "host_generation_mismatch"
    | "workspace_not_authorized" {
    const hello = this.runnerHello(owner, runner);
    if (!hello) return "runner_not_ready";
    if (hello.host_generation !== generation) return "host_generation_mismatch";
    const overlay = this.dynamicWorkspaces.get(runner);
    if (
      overlay &&
      overlay.owner === owner &&
      overlay.generation === generation &&
      overlay.entries.has(workspace)
    ) {
      return "ready";
    }
    return isWorkspaceAuthorizedInHello(hello, workspace)
      ? "ready"
      : "workspace_not_authorized";
  }

  registerAuthorizedWorkspace(
    owner: string,
    runner: string,
    generation: string,
    workspaceId: string,
    label?: string,
  ): void {
    const recorded = recordDynamicWorkspaceOverlay(
      this.dynamicWorkspaces,
      owner,
      runner,
      generation,
      workspaceId,
      label,
    );
    if (!recorded.valid) return;
    const existing = this.runnerHello(owner, runner);
    if (!existing || existing.host_generation !== generation) return;
    const nextHello = applyAuthorizedWorkspaceToHello(
      existing,
      workspaceId,
      recorded.cleanLabel,
    );
    this.stmt(
      "UPDATE remote_runners SET hello=? WHERE runner=? AND owner=?",
    ).run(JSON.stringify(nextHello), runner, owner);
    this.helloCache.set(runner, {
      owner,
      full: nextHello,
      thin: projectRunnerHello(nextHello),
    });
    this.notify(owner);
  }

  supersedeStaleCommands(
    runner: string,
    generation: string,
  ): { commandSeq: number; dropped: number } {
    const res = this.transaction(() =>
      supersedeStaleCommandsInSqlite(
        this.db,
        (sql) => this.stmt(sql),
        runner,
        generation,
      ),
    );
    this.queryCache.invalidateWatermarks(runner);
    if (res.dropped > 0)
      this.queryCache.invalidateCommandHistoryForRunner(runner);
    return res;
  }

  submit(
    owner: string,
    runner: string,
    command: RemoteCommand,
    fromQueue = false,
  ): { seq: number; command: RemoteCommand } {
    this.register(owner, runner);
    const queued = this.transaction(() => {
      if (fromQueue) this.queue.markSending(owner, runner, command);
      return submitRemoteCommandInSqlite(
        (sql) => this.stmt(sql),
        () => this.watermarks(runner).command_seq + 1,
        owner,
        runner,
        command,
      );
    });
    this.queryCache.onCommandSubmitted(owner, runner, command, queued.seq);
    return queued;
  }

  commands(
    runner: string,
    after: number,
    through = Number.MAX_SAFE_INTEGER,
  ): Array<{ seq: number; command: RemoteCommand }> {
    return queryPendingCommandsInSqlite(
      (sql) => this.stmt(sql),
      runner,
      after,
      through,
      REMOTE_COMMAND_PAGE_SIZE,
    );
  }

  existingCommandInfo(
    owner: string,
    runner: string,
    command: RemoteCommand,
  ): { seq: number; receipted: boolean } | undefined {
    this.register(owner, runner);
    return queryExistingCommandInSqlite(
      (sql) => this.stmt(sql),
      runner,
      command,
    );
  }

  commandHistory(
    owner: string,
    runner: string,
    hub: string,
  ): Array<{ command: RemoteCommand; receipt: unknown }> {
    if (!this.ownerRunnersList(owner).includes(runner)) return [];
    return this.queryCache.getCommandHistory(
      (sql) => this.stmt(sql),
      runner,
      hub,
    );
  }

  acknowledgeCommands(runner: string, seq: number, force = false): void {
    const watermarks = this.watermarks(runner);
    if (
      !Number.isSafeInteger(seq) ||
      (!force && seq < watermarks.command_ack) ||
      seq > watermarks.command_seq
    )
      throw new RemoteStoreError("invalid_command_ack");
    this.stmt("UPDATE remote_runners SET command_ack=? WHERE runner=?").run(
      seq,
      runner,
    );
    this.queryCache.setWatermarkCommandAck(runner, seq);
  }

  private runIngest<T>(
    owner: string,
    runner: string,
    work: (ctx: RemoteIngestContext) => T,
  ): T {
    const ctx: RemoteIngestContext = {
      retention: this.retention,
      retentionBytes: this.retentionBytes,
      maxReceiptedCommands: this.maxReceiptedCommands,
      runnerEventSizes: this.runnerEventSizes,
      runnerReceiptedCounts: this.runnerReceiptedCounts,
      runnerHelloCache: this.helloCache.map,
      dynamicWorkspaces: this.dynamicWorkspaces,
      stmt: (sql) => this.stmt(sql),
      register: (o, r) => this.register(o, r),
      watermarks: (r) => this.watermarks(r),
      transaction: (fn) => this.transaction(fn),
      runnerBindings: (o, r) => this.runnerBindings(o, r),
      assertNativeIdentity: (existing, incoming) =>
        assertNativeIdentityMatch(existing, incoming),
      writeBindings: (o, r, bindings) => this.writeBindings(o, r, bindings),
      saveBinding: (o, r, binding) => this.saveBinding(o, r, binding),
      deleteBinding: (o, r, hub) => this.deleteBinding(o, r, hub),
      cacheRunnerHello: (r, entry) => this.helloCache.set(r, entry),
      onFrameCommitted: (info) => {
        this.hotCache.onFrameCommitted(info);
        this.queryCache.onFrameCommitted(info);
      },
      notify: (o) => this.notify(o),
      notifyPlugins: (o, r) => this.notifyPlugins(o, r),
    };
    try {
      return work(ctx);
    } catch (error) {
      this.queryCache.invalidateWatermarks(runner);
      this.queryCache.invalidatePrivileged(owner, runner);
      this.hotCache.invalidateSessionsForOwner(owner);
      if (!this.helloCache.map.has(runner)) this.helloCache.delete(runner);
      throw error;
    }
  }

  receive(
    owner: string,
    runner: string,
    seq: number,
    payload: Record<string, unknown>,
    activeGeneration?: string,
  ): number {
    return this.runIngest(owner, runner, (ctx) =>
      receiveRemoteFrame(ctx, owner, runner, seq, payload, activeGeneration),
    );
  }

  receiveBatch(
    owner: string,
    runner: string,
    frames: readonly RemoteIngestFrame[],
    activeGeneration?: string,
  ): RemoteIngestFrameResult[] {
    return this.runIngest(owner, runner, (ctx) =>
      receiveRemoteFrameBatch(ctx, owner, runner, frames, activeGeneration),
    );
  }

  events(
    owner: string,
    after: number,
    runner?: string,
    hub?: string,
    limit = 256,
  ): ContentEvent[] {
    return queryRemoteEventsInSqlite(
      (sql) => this.stmt(sql),
      owner,
      after,
      runner,
      hub,
      limit,
    );
  }

  streamFrames(owner: string, after: number, limit = 256): StreamFrameEntry[] {
    return readStreamFramesCached(
      this.hotCache,
      this.getStmt,
      owner,
      after,
      limit,
    );
  }

  eventsRawJsonPage(
    owner: string,
    after: number,
    runner?: string,
    hub?: string,
    limit = 256,
  ): { rawJson: string; hasMore: boolean } {
    return readEventsRawJsonPageWithCaches(
      this.hotCache,
      this.queryCache,
      this.getStmt,
      owner,
      after,
      runner,
      hub,
      limit,
    );
  }

  eventsRawJson(
    owner: string,
    after: number,
    runner?: string,
    hub?: string,
    limit = 256,
  ): string {
    return this.eventsRawJsonPage(owner, after, runner, hub, limit).rawJson;
  }

  minCursor(owner: string, runner?: string): number | null {
    return readMinCursorCached(this.hotCache, this.getStmt, owner, runner);
  }

  sessionCursor(owner: string, runner: string, hub: string): number {
    return this.queryCache.getSessionCursor(this.getStmt, owner, runner, hub);
  }

  resumePoint(
    owner: string,
    runner: string,
    hub: string,
  ): { transcript: number | null; approvals: number | null } {
    return resolveResumePointCached(
      this.hotCache,
      (sql) => this.stmt(sql),
      () =>
        findRemoteResumePoint(
          (sql) => this.stmt(sql),
          owner,
          runner,
          hub,
          SNAPSHOT_LOOKBACK,
        ),
      owner,
      runner,
      hub,
    );
  }

  cursor(owner: string): number {
    return readOwnerCursorCached(this.hotCache, (sql) => this.stmt(sql), owner);
  }

  runnerHello(owner: string, runner: string): Record<string, unknown> | null {
    const entry = this.loadRunnerHelloEntry(runner);
    if (!entry || entry.owner !== owner) return null;
    return entry.full;
  }

  runnerDiscoveryProviders(
    owner: string,
    runner: string,
  ): ReadonlyMap<string, string> {
    const entry = this.loadRunnerHelloEntry(runner);
    if (!entry || entry.owner !== owner || !entry.full) return new Map();
    if (entry.discoveryProviders === undefined) {
      entry.discoveryProviders = extractDiscoveryProviders(entry.full);
    }
    return entry.discoveryProviders;
  }

  private runnerBindings(
    owner: string,
    runner: string,
  ): Map<string, RemoteBinding> {
    return queryRunnerBindingsInSqlite((sql) => this.stmt(sql), owner, runner);
  }

  private writeBindings(
    owner: string,
    runner: string,
    bindings: readonly RemoteBinding[],
  ): void {
    writeBindingsInSqlite(
      this.db,
      (sql) => this.stmt(sql),
      owner,
      runner,
      bindings,
    );
    this.queryCache.onBindingsWritten(owner, runner, bindings);
    if (bindings.length > 0) {
      this.hotCache.invalidateSessionsForOwner(owner);
    }
  }

  private deleteBinding(owner: string, runner: string, hub: string): void {
    deleteBindingInSqlite(
      (sql) => this.stmt(sql),
      this.hotCache,
      this.queryCache,
      owner,
      runner,
      hub,
    );
  }

  private saveBinding(
    owner: string,
    runner: string,
    binding: RemoteBinding,
  ): void {
    const old = this.session(owner, runner, binding.hub_session_id);
    if (old) {
      assertNativeIdentityMatch(new Map([[old.hub_session_id, old]]), binding);
    }
    this.writeBindings(owner, runner, [binding]);
  }

  fcmTokens(): RemoteFcmTokenStore {
    return (this.cachedFcm ??= new RemoteFcmTokenStore(this.db));
  }

  private transaction<T>(work: () => T): T {
    return runSqliteImmediateTransaction(this.db, work);
  }
}

export const REMOTE_COMMAND_PAGE_SIZE = 128;
