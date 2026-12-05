import type { DatabaseSync, StatementSync } from "node:sqlite";
import { isDeepStrictEqual } from "node:util";
import {
  isRemoteWorkspaceId,
  parseRemoteBinding,
  parseRemoteReady,
  type AgentPlugin,
  type RemoteBinding,
  type RemoteCommand,
  type RemoteReady,
} from "@agent-pulse/contracts";
import {
  normalizePluginList,
  updateSingleRunnerPluginStatus,
  upsertRunnerPluginsRow,
} from "./remote-plugins.js";
import {
  MAX_RECEIPTED_COMMANDS_PER_RUNNER,
  pruneReceiptedRunnerCommands,
  safeJsonParse,
} from "./remote-store-bounds.js";
import {
  clearPrunedResumePointersInSqlite,
  isResumeApprovalsPayload,
  isResumeTranscriptPayload,
  upsertApprovalsResumeInSqlite,
  upsertTranscriptResumeInSqlite,
  type FrameCommitNotification,
} from "./remote-store-cache.js";
import {
  RemoteStoreError,
  dehydrateRemoteCommandBody,
  parseRemoteReceipt,
  projectRunnerHello,
  requireOnlyKeys,
  storableFrame,
  validateRemoteApprovalEvent,
  validateRemoteEventFields,
  validateRemoteEventRaw,
  validateRemoteMetaFrame,
  validateRemoteQuestionEvent,
} from "./remote-store-validation.js";

export type CachedRunnerHello = {
  owner: string;
  full: Record<string, unknown> | null;
  thin: Record<string, unknown> | null;
  discoveryProviders?: Map<string, string>;
};

export type DynamicWorkspaceOverlay = {
  owner: string;
  generation: string;
  entries: Map<string, string | undefined>;
};

export type RunnerEventSize = { count: number; bytes: number };

export interface RemoteIngestContext {
  readonly retention: number;
  readonly retentionBytes: number;
  readonly maxReceiptedCommands?: number;
  readonly runnerEventSizes: Map<string, RunnerEventSize>;
  readonly runnerHelloCache: Map<string, CachedRunnerHello>;
  readonly dynamicWorkspaces?: Map<string, DynamicWorkspaceOverlay>;
  stmt(sql: string): StatementSync;
  register(owner: string, runner: string): void;
  watermarks(runner: string): {
    received: number;
    command_seq: number;
    command_ack: number;
  };
  transaction<T>(work: () => T): T;
  runnerBindings(owner: string, runner: string): Map<string, RemoteBinding>;
  assertNativeIdentity(
    existing: ReadonlyMap<string, RemoteBinding>,
    incoming: RemoteBinding,
  ): void;
  writeBindings(
    owner: string,
    runner: string,
    bindings: readonly RemoteBinding[],
  ): void;
  saveBinding(owner: string, runner: string, binding: RemoteBinding): void;
  deleteBinding(owner: string, runner: string, hub: string): void;
  cacheRunnerHello(runner: string, entry: CachedRunnerHello): void;
  onFrameCommitted?: (info: FrameCommitNotification) => void;
  notify(owner: string): void;
  notifyPlugins(owner: string, runner: string): void;
}

function trimRunnerEvents(
  ctx: RemoteIngestContext,
  runner: string,
  frameBytes: number,
): { size: RunnerEventSize; prunedThrough?: number } {
  const previous = ctx.runnerEventSizes.get(runner);
  const size = previous
    ? { count: previous.count + 1, bytes: previous.bytes + frameBytes }
    : (ctx
        .stmt(
          "SELECT COUNT(*) AS count, COALESCE(SUM(COALESCE(payload_bytes, octet_length(payload))),0) AS bytes FROM remote_events WHERE runner=?",
        )
        .get(runner) as RunnerEventSize);
  if (size.count <= ctx.retention && size.bytes <= ctx.retentionBytes) {
    return { size };
  }
  const oldest = ctx
    .stmt(
      "SELECT id, COALESCE(payload_bytes, octet_length(payload)) AS bytes FROM remote_events WHERE runner=? ORDER BY id",
    )
    .iterate(runner) as Iterable<{ id: number; bytes: number }>;
  let through: number | undefined;
  for (const row of oldest) {
    if (
      size.count <= 1 ||
      (size.count <= ctx.retention && size.bytes <= ctx.retentionBytes)
    ) {
      break;
    }
    through = row.id;
    size.count -= 1;
    size.bytes -= row.bytes;
  }
  if (through !== undefined) {
    ctx
      .stmt("DELETE FROM remote_events WHERE runner=? AND id<=?")
      .run(runner, through);
    clearPrunedResumePointersInSqlite((sql) => ctx.stmt(sql), runner, through);
  }
  return through !== undefined ? { size, prunedThrough: through } : { size };
}

export function receiveRemoteFrame(
  ctx: RemoteIngestContext,
  owner: string,
  runner: string,
  seq: number,
  payload: Record<string, unknown>,
  activeGeneration?: string,
): number {
  ctx.register(owner, runner);
  let committedSize: RunnerEventSize | undefined;
  let commitNotification: FrameCommitNotification | undefined;
  let helloMutated = false;
  let storedHello: Record<string, unknown> | null = null;
  let pluginsMutated = false;
  try {
    const receivedWatermark = ctx.transaction(() => {
      const watermarks = ctx.watermarks(runner);
      if (!Number.isSafeInteger(seq) || seq < 1)
        throw new RemoteStoreError("invalid_sequence");
      if (seq <= watermarks.received) {
        const old = ctx
          .stmt(
            "SELECT payload FROM remote_events WHERE runner=? AND runner_seq=?",
          )
          .get(runner, seq);
        if (!old) {
          throw new RemoteStoreError("sequence_pruned");
        }
        if (
          !isDeepStrictEqual(
            safeJsonParse(String(old.payload), null),
            storableFrame(payload),
          )
        ) {
          throw new RemoteStoreError("sequence_conflict");
        }
        return watermarks.received;
      }
      if (seq !== watermarks.received + 1)
        throw new RemoteStoreError("sequence_gap");
      let binding: RemoteBinding | undefined;
      let detachHub: string | null = null;
      let hub: string | null = null;
      if (payload.type === "event") {
        requireOnlyKeys(payload, ["type", "event"], "invalid_event");
        const event = payload.event as Record<string, unknown> | undefined;
        if (!event || typeof event !== "object" || Array.isArray(event))
          throw new RemoteStoreError("invalid_event");
        requireOnlyKeys(
          event,
          [
            "event_id",
            "host_generation",
            "binding",
            "hub_session_id",
            "provider_session_id",
            "kind",
            "raw",
            "approval_id",
            "approval",
            "question_id",
            "question",
          ],
          "invalid_event",
        );
        validateRemoteEventFields(event);
        const isApprovalEvent =
          event.kind === "approval_requested" ||
          event.kind === "approval_resolved" ||
          event.kind === "unsupported_provider_request";
        const isQuestionEvent =
          event.kind === "question_requested" ||
          event.kind === "question_resolved";
        if (isApprovalEvent) validateRemoteApprovalEvent(event);
        if (isQuestionEvent) validateRemoteQuestionEvent(event);
        validateRemoteEventRaw(event, isApprovalEvent || isQuestionEvent);
        if (event.binding) binding = parseRemoteBinding(event.binding);
        hub =
          typeof event.hub_session_id === "string"
            ? event.hub_session_id
            : null;
        if (binding && hub !== binding.hub_session_id)
          throw new RemoteStoreError("binding_conflict");
        if (
          binding &&
          activeGeneration !== undefined &&
          binding.host_generation !== activeGeneration
        )
          binding = undefined;
        if (
          event.kind === "session_detached" &&
          hub !== null &&
          (activeGeneration === undefined ||
            event.host_generation === activeGeneration)
        ) {
          detachHub = hub;
        }
      } else if (payload.type === "receipt") {
        requireOnlyKeys(
          payload,
          ["type", "receipt", "receipt_replay"],
          "invalid_receipt",
        );
        if (
          payload.receipt_replay !== undefined &&
          payload.receipt_replay !== true
        )
          throw new RemoteStoreError("invalid_receipt");
        const receipt = parseRemoteReceipt(payload.receipt);
        const queued = ctx
          .stmt(
            "SELECT body,receipt FROM remote_commands WHERE runner=? AND cmd_id=?",
          )
          .get(runner, receipt.client_cmd_id);
        if (!queued) throw new RemoteStoreError("unknown_command_receipt");
        const rawBody = String(queued.body);
        const command = safeJsonParse<RemoteCommand | null>(rawBody, null);
        if (!command) throw new RemoteStoreError("unknown_command_receipt");
        if (receipt.hub_session_id !== command.hub_session_id)
          throw new RemoteStoreError("receipt_session_conflict");
        hub = command.hub_session_id;
        const reportedBinding = receipt.result?.binding;
        if (reportedBinding && reportedBinding.hub_session_id !== hub)
          throw new RemoteStoreError("binding_conflict");
        if (payload.receipt_replay !== true && queued.receipt === null) {
          if (
            reportedBinding &&
            (activeGeneration === undefined ||
              reportedBinding.host_generation === activeGeneration)
          )
            binding = reportedBinding;
          if (
            receipt.status === "accepted" &&
            receipt.result?.detached === true
          )
            detachHub = hub;
        }
        const dehydrated = dehydrateRemoteCommandBody(rawBody);
        ctx
          .stmt(
            "UPDATE remote_commands SET receipt=?, body=? WHERE runner=? AND cmd_id=? AND receipt IS NULL",
          )
          .run(
            JSON.stringify(receipt),
            dehydrated,
            runner,
            receipt.client_cmd_id,
          );
        pruneReceiptedRunnerCommands(
          (sql) => ctx.stmt(sql),
          runner,
          ctx.maxReceiptedCommands ?? MAX_RECEIPTED_COMMANDS_PER_RUNNER,
        );
      } else if (payload.type === "ready") {
        let ready: RemoteReady;
        try {
          ready = parseRemoteReady(payload);
        } catch {
          throw new RemoteStoreError("invalid_ready");
        }
        const sessions = ready.sessions;
        if (
          activeGeneration === undefined ||
          ready.host_generation === activeGeneration
        ) {
          const existing = ctx.runnerBindings(owner, runner);
          const currentHubs = new Set(
            sessions.map((session) => session.hub_session_id),
          );
          const updates: RemoteBinding[] = [];
          for (const binding of existing.values()) {
            if (!currentHubs.has(binding.hub_session_id))
              updates.push({
                ...binding,
                control_connected: false,
                execution_state: "unknown",
                current_turn_id: null,
              });
          }
          for (const session of sessions) {
            ctx.assertNativeIdentity(existing, session);
            updates.push(session);
          }
          ctx.writeBindings(owner, runner, updates);
          const existingHello = loadExistingRunnerHello(ctx, owner, runner);
          const overlay = ctx.dynamicWorkspaces?.get(runner);
          if (
            overlay &&
            (overlay.owner !== owner ||
              overlay.generation !== ready.host_generation)
          ) {
            ctx.dynamicWorkspaces?.delete(runner);
          }
          const mergedHello = applyDynamicWorkspaceOverlay(
            mergeBootstrapReadyHello(payload, existingHello),
            overlay &&
              overlay.owner === owner &&
              overlay.generation === ready.host_generation
              ? overlay
              : undefined,
          );
          storedHello = mergedHello;
          ctx
            .stmt(
              "UPDATE remote_runners SET hello=?, device_name=COALESCE(?, device_name) WHERE runner=?",
            )
            .run(
              JSON.stringify(mergedHello),
              ready.device_name ?? null,
              runner,
            );
          if ("plugins" in payload) {
            upsertRunnerPluginsRow(
              (sql) => ctx.stmt(sql),
              owner,
              runner,
              undefined,
              normalizePluginList(payload.plugins, runner),
            );
            pluginsMutated = true;
          }
          helloMutated = true;
        }
      } else if (payload.type === "plugin_status") {
        validateRemoteMetaFrame(payload);
        const pluginId = String(payload.plugin_id);
        const runtimeStatus = String(
          payload.runtime_status ?? "idle",
        ) as AgentPlugin["runtimeStatus"];
        const err =
          typeof payload.error === "string" ? payload.error : undefined;
        if (
          updateSingleRunnerPluginStatus(
            (sql) => ctx.stmt(sql),
            owner,
            runner,
            pluginId,
            runtimeStatus,
            err,
          )
        ) {
          pluginsMutated = true;
        }
      } else {
        validateRemoteMetaFrame(payload);
      }
      if (detachHub) ctx.deleteBinding(owner, runner, detachHub);
      else if (binding) ctx.saveBinding(owner, runner, binding);
      if (
        payload.type === "host_lost" &&
        (activeGeneration === undefined ||
          payload.host_generation === activeGeneration)
      ) {
        const existing = ctx.runnerBindings(owner, runner);
        ctx.writeBindings(
          owner,
          runner,
          [...existing.values()].map((binding) => ({
            ...binding,
            control_connected: false,
            execution_state: "unknown",
          })),
        );
      }
      const storable = storableFrame(payload);
      const storedPayload = JSON.stringify(storable);
      const payloadBytes = Buffer.byteLength(storedPayload);
      const insertResult = ctx
        .stmt(
          "INSERT INTO remote_events(owner,runner,runner_seq,hub,payload,payload_bytes) VALUES (?,?,?,?,?,?)",
        )
        .run(owner, runner, seq, hub, storedPayload, payloadBytes);
      const eventId = Number(insertResult.lastInsertRowid);
      const isTranscriptResume =
        hub !== null && isResumeTranscriptPayload(storable);
      const isApprovalsResume =
        hub === null && isResumeApprovalsPayload(storable);
      if (isTranscriptResume && hub !== null) {
        upsertTranscriptResumeInSqlite(
          (sql) => ctx.stmt(sql),
          owner,
          runner,
          hub,
          eventId,
        );
      }
      if (isApprovalsResume) {
        upsertApprovalsResumeInSqlite(
          (sql) => ctx.stmt(sql),
          owner,
          runner,
          eventId,
        );
      }
      const trimmed = trimRunnerEvents(ctx, runner, payloadBytes);
      committedSize = trimmed.size;
      commitNotification = {
        owner,
        runner,
        hub,
        eventId,
        rawPayload: storedPayload,
        payloadBytes,
        isTranscriptResume,
        isApprovalsResume,
        prunedThrough: trimmed.prunedThrough,
      };
      ctx
        .stmt("UPDATE remote_runners SET received=? WHERE runner=?")
        .run(seq, runner);
      return seq;
    });
    if (committedSize !== undefined) {
      ctx.runnerEventSizes.set(runner, committedSize);
    }
    if (commitNotification !== undefined) {
      ctx.onFrameCommitted?.(commitNotification);
    }
    if (helloMutated) {
      const helloToCache = storedHello ?? payload;
      ctx.cacheRunnerHello(runner, {
        owner,
        full: helloToCache,
        thin: projectRunnerHello(helloToCache),
      });
    }
    if (pluginsMutated) {
      ctx.notifyPlugins(owner, runner);
    }
    ctx.notify(owner);
    return receivedWatermark;
  } catch (error) {
    ctx.runnerEventSizes.delete(runner);
    if (helloMutated) ctx.runnerHelloCache.delete(runner);
    throw error;
  }
}

export function migrateRemoteStoreSchema(db: DatabaseSync): void {
  const columns = db
    .prepare("PRAGMA table_info(remote_commands)")
    .all() as Array<{ name: string }>;
  if (!columns.some((column) => column.name === "hub")) {
    db.exec("ALTER TABLE remote_commands ADD COLUMN hub TEXT");
    const rows = db.prepare("SELECT body FROM remote_commands").all() as Array<{
      body: string;
    }>;
    const backfill = db.prepare(
      "UPDATE remote_commands SET hub=? WHERE body=?",
    );
    for (const row of rows) {
      let hub: string | null = null;
      try {
        hub = (JSON.parse(row.body) as RemoteCommand).hub_session_id ?? null;
      } catch {
        // leave null on unparseable rows
      }
      backfill.run(hub, row.body);
    }
  }
  if (!columns.some((column) => column.name === "cmd_digest")) {
    db.exec("ALTER TABLE remote_commands ADD COLUMN cmd_digest TEXT");
  }
  const runnerColumns = db
    .prepare("PRAGMA table_info(remote_runners)")
    .all() as Array<{ name: string }>;
  if (!runnerColumns.some((column) => column.name === "device_name")) {
    db.exec("ALTER TABLE remote_runners ADD COLUMN device_name TEXT");
  }
  const sessionColumns = db
    .prepare("PRAGMA table_info(remote_sessions)")
    .all() as Array<{ name: string }>;
  if (!sessionColumns.some((column) => column.name === "privileged")) {
    db.exec(
      "ALTER TABLE remote_sessions ADD COLUMN privileged INTEGER NOT NULL DEFAULT 0",
    );
  }
  db.exec(
    `CREATE TABLE IF NOT EXISTS remote_privileged_sessions (
       owner TEXT NOT NULL,
       runner TEXT NOT NULL,
       hub TEXT NOT NULL,
       native TEXT,
       PRIMARY KEY(runner,hub)
     );
     CREATE INDEX IF NOT EXISTS remote_priv_native ON remote_privileged_sessions(owner,runner,native);
     CREATE INDEX IF NOT EXISTS remote_command_session ON remote_commands(runner,hub,seq);
     CREATE INDEX IF NOT EXISTS remote_event_owner_runner_id ON remote_events(owner,runner,id);
     CREATE TABLE IF NOT EXISTS remote_resume_points (
       owner TEXT NOT NULL,
       runner TEXT NOT NULL,
       hub TEXT NOT NULL,
       transcript_cursor INTEGER,
       PRIMARY KEY(owner,runner,hub)
     );
     CREATE INDEX IF NOT EXISTS remote_resume_points_runner ON remote_resume_points(runner);
     CREATE TABLE IF NOT EXISTS remote_runner_resume (
       owner TEXT NOT NULL,
       runner TEXT NOT NULL,
       approvals_cursor INTEGER,
       PRIMARY KEY(owner,runner)
     );`,
  );
  const eventColumns = db
    .prepare("PRAGMA table_info(remote_events)")
    .all() as Array<{ name: string }>;
  if (!eventColumns.some((column) => column.name === "payload_bytes")) {
    db.exec("ALTER TABLE remote_events ADD COLUMN payload_bytes INTEGER");
  }
  db.exec(
    "CREATE INDEX IF NOT EXISTS remote_event_runner_bytes ON remote_events(runner,id,payload_bytes);",
  );
}

export function findRemoteResumePoint(
  stmt: (sql: string) => StatementSync,
  owner: string,
  runner: string,
  hub: string,
  lookback: number,
): { transcript: number | null; approvals: number | null } {
  let transcript: number | null = null;
  const hubIter = stmt(
    `SELECT id,payload FROM remote_events
       WHERE owner=? AND runner=? AND hub=?
       ORDER BY id DESC LIMIT ${lookback}`,
  ).iterate(owner, runner, hub) as Iterable<{ id: number; payload: string }>;
  for (const row of hubIter) {
    if (!row.payload.includes("history/snapshot")) continue;
    try {
      const parsed = JSON.parse(row.payload) as {
        type?: unknown;
        event?: { kind?: unknown; raw?: { params?: { items?: unknown } } };
      };
      const items = parsed?.event?.raw?.params?.items;
      if (
        parsed?.type === "event" &&
        parsed.event?.kind === "history/snapshot" &&
        Array.isArray(items) &&
        items.length > 0
      ) {
        transcript = Number(row.id);
        break;
      }
    } catch {
      // ignore unparseable row
    }
  }
  let approvals: number | null = null;
  const runnerIter = stmt(
    `SELECT id,payload FROM remote_events
       WHERE owner=? AND runner=? AND hub IS NULL
       ORDER BY id DESC LIMIT ${lookback}`,
  ).iterate(owner, runner) as Iterable<{ id: number; payload: string }>;
  for (const row of runnerIter) {
    if (!row.payload.includes("pending_approvals")) continue;
    try {
      const parsed = JSON.parse(row.payload) as {
        type?: unknown;
        pending_approvals?: unknown;
      };
      if (parsed?.type === "ready" && Array.isArray(parsed.pending_approvals)) {
        approvals = Number(row.id);
        break;
      }
    } catch {
      // ignore unparseable row
    }
  }
  return { transcript, approvals };
}

function loadExistingRunnerHello(
  ctx: RemoteIngestContext,
  owner: string,
  runner: string,
): Record<string, unknown> | null {
  const cached = ctx.runnerHelloCache.get(runner);
  if (cached && cached.owner === owner) return cached.full;
  const row = ctx
    .stmt("SELECT hello FROM remote_runners WHERE runner=? AND owner=?")
    .get(runner, owner) as { hello: string | null } | undefined;
  if (!row?.hello) return null;
  try {
    const parsed = JSON.parse(String(row.hello)) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

const MAX_WORKSPACES = 512;

export function recordDynamicWorkspaceOverlay(
  overlays: Map<string, DynamicWorkspaceOverlay>,
  owner: string,
  runner: string,
  generation: string,
  workspaceId: string,
  label?: string,
): { valid: boolean; cleanLabel?: string | undefined } {
  if (!isRemoteWorkspaceId(workspaceId)) return { valid: false };
  const cleanLabel =
    label && !label.includes("\0") && label.trim() !== ""
      ? label.trim().slice(0, 160)
      : undefined;
  let overlay = overlays.get(runner);
  if (
    !overlay ||
    overlay.owner !== owner ||
    overlay.generation !== generation
  ) {
    overlay = { owner, generation, entries: new Map() };
    overlays.set(runner, overlay);
  }
  if (
    !overlay.entries.has(workspaceId) &&
    overlay.entries.size >= MAX_WORKSPACES
  ) {
    const oldest = overlay.entries.keys().next().value;
    if (oldest !== undefined) overlay.entries.delete(oldest);
  }
  overlay.entries.set(workspaceId, cleanLabel);
  return { valid: true, cleanLabel };
}

export function applyAuthorizedWorkspaceToHello(
  existing: Record<string, unknown>,
  workspaceId: string,
  label?: string,
): Record<string, unknown> {
  if (!isRemoteWorkspaceId(workspaceId)) return existing;
  const nextHello: Record<string, unknown> = { ...existing };
  const workspaces = Array.isArray(existing.workspaces)
    ? existing.workspaces.filter((w): w is string => typeof w === "string")
    : [];
  if (!workspaces.includes(workspaceId)) {
    if (workspaces.length >= MAX_WORKSPACES) {
      workspaces.pop();
    }
    workspaces.unshift(workspaceId);
  }
  nextHello.workspaces = workspaces.slice(0, MAX_WORKSPACES);
  const cleanLabel = label?.trim();
  if (cleanLabel && !cleanLabel.includes("\0")) {
    const prevLabels =
      existing.workspace_labels &&
      typeof existing.workspace_labels === "object" &&
      !Array.isArray(existing.workspace_labels)
        ? (existing.workspace_labels as Record<string, unknown>)
        : {};
    const mergedLabels: Record<string, unknown> = {
      ...prevLabels,
      [workspaceId]: cleanLabel.slice(0, 160),
    };
    const keys = Object.keys(mergedLabels);
    if (keys.length > MAX_WORKSPACES) {
      const keep = new Set(nextHello.workspaces as string[]);
      const pruned: Record<string, unknown> = {};
      for (const k of keys) {
        if (keep.has(k) && Object.keys(pruned).length < MAX_WORKSPACES) {
          pruned[k] = mergedLabels[k];
        }
      }
      nextHello.workspace_labels = pruned;
    } else {
      nextHello.workspace_labels = mergedLabels;
    }
  }
  return nextHello;
}

function applyDynamicWorkspaceOverlay(
  hello: Record<string, unknown>,
  overlay: DynamicWorkspaceOverlay | undefined,
): Record<string, unknown> {
  if (!overlay || overlay.entries.size === 0) return hello;
  let current = hello;
  for (const [workspaceId, label] of overlay.entries) {
    current = applyAuthorizedWorkspaceToHello(current, workspaceId, label);
  }
  return current;
}

/**
 * When a freshly booted Runner publishes a fast bootstrap `ready` frame before
 * its background `CatalogWorker` finishes scanning models and local sessions,
 * `models` and/or `discovery` are `null`. Preserve the previous known snapshot
 * for those fields so mobile/web clients see the Runner online in <1s without
 * flickering out the session list or workspace labels until the full scan lands.
 */
function mergeBootstrapReadyHello(
  incoming: Record<string, unknown>,
  previous: Record<string, unknown> | null,
): Record<string, unknown> {
  if (!previous) return incoming;
  const merged: Record<string, unknown> = { ...incoming };
  if (merged.models == null && previous.models != null) {
    merged.models = previous.models;
  }
  if (merged.available_agents === null && previous.available_agents != null) {
    merged.available_agents = previous.available_agents;
  }
  if (merged.discovery == null && previous.discovery != null) {
    merged.discovery = previous.discovery;
    if (Array.isArray(previous.workspaces)) {
      const nextWs = Array.isArray(merged.workspaces)
        ? [...(merged.workspaces as unknown[])]
        : [];
      const seen = new Set(
        nextWs.filter((w): w is string => typeof w === "string"),
      );
      for (const ws of previous.workspaces) {
        if (nextWs.length >= MAX_WORKSPACES) break;
        if (typeof ws === "string" && !seen.has(ws)) {
          seen.add(ws);
          nextWs.push(ws);
        }
      }
      merged.workspaces = nextWs;
    }
    if (
      previous.workspace_labels &&
      typeof previous.workspace_labels === "object" &&
      !Array.isArray(previous.workspace_labels)
    ) {
      const nextLabels =
        merged.workspace_labels &&
        typeof merged.workspace_labels === "object" &&
        !Array.isArray(merged.workspace_labels)
          ? (merged.workspace_labels as Record<string, unknown>)
          : {};
      const combined: Record<string, unknown> = { ...nextLabels };
      for (const [k, v] of Object.entries(
        previous.workspace_labels as Record<string, unknown>,
      )) {
        if (Object.keys(combined).length >= MAX_WORKSPACES) break;
        if (!(k in combined)) combined[k] = v;
      }
      merged.workspace_labels = combined;
    }
  }
  return merged;
}
