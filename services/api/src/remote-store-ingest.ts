import type { DatabaseSync, StatementSync } from "node:sqlite";
import { isDeepStrictEqual } from "node:util";
import {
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
  applyAuthorizedWorkspaceToHello,
  applyDynamicWorkspaceOverlay,
  mergeBootstrapReadyHello,
  recordDynamicWorkspaceOverlay,
  syncRunnerHelloApprovals,
  type DynamicWorkspaceOverlay,
  type RunnerHelloApprovalUpdate,
} from "./remote-store-hello-sync.js";
export {
  applyAuthorizedWorkspaceToHello,
  recordDynamicWorkspaceOverlay,
  type DynamicWorkspaceOverlay,
};
import {
  MAX_RECEIPTED_COMMANDS_PER_RUNNER,
  findRemoteResumePoint,
  findSupersededCommandInSqlite,
  pruneReceiptedRunnerCommands,
  safeJsonParse,
} from "./remote-store-bounds.js";
export { findRemoteResumePoint };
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

export type RunnerEventSize = { count: number; bytes: number };

export interface RemoteIngestContext {
  readonly retention: number;
  readonly retentionBytes: number;
  readonly maxReceiptedCommands?: number;
  readonly runnerEventSizes: Map<string, RunnerEventSize>;
  readonly runnerReceiptedCounts?: Map<string, number>;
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
  // For production-scale byte caps (>= 16 MiB), trim down to 92% in one batch
  // so subsequent frames do not trigger a prune scan on every single event.
  const targetBytes =
    ctx.retentionBytes >= 16 * 1024 * 1024 && size.bytes > ctx.retentionBytes
      ? Math.floor(ctx.retentionBytes * 0.92)
      : ctx.retentionBytes;
  const oldest = ctx
    .stmt(
      "SELECT id, COALESCE(payload_bytes, octet_length(payload)) AS bytes FROM remote_events WHERE runner=? ORDER BY id",
    )
    .iterate(runner) as Iterable<{ id: number; bytes: number }>;
  let through: number | undefined;
  for (const row of oldest) {
    if (
      size.count <= 1 ||
      (size.count <= ctx.retention && size.bytes <= targetBytes)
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
  let committedReceiptedCount: number | undefined;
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
        const storedOld = safeJsonParse<Record<string, unknown> | null>(
          String(old.payload),
          null,
        );
        const normalizedOld =
          storedOld &&
          typeof storedOld === "object" &&
          !Array.isArray(storedOld)
            ? storableFrame(storedOld)
            : storedOld;
        if (!isDeepStrictEqual(normalizedOld, storableFrame(payload))) {
          throw new RemoteStoreError("sequence_conflict");
        }
        return watermarks.received;
      }
      if (seq !== watermarks.received + 1)
        throw new RemoteStoreError("sequence_gap");
      let binding: RemoteBinding | undefined;
      let detachHub: string | null = null;
      let hub: string | null = null;
      let receiptCommandId: string | undefined;
      let receiptValue: unknown;
      let readyDeviceName: string | undefined;
      let helloApprovalUpdate: RunnerHelloApprovalUpdate | undefined;
      let dropFrame = false;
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
        const eventGen =
          typeof event.host_generation === "string"
            ? event.host_generation
            : undefined;
        if (activeGeneration !== undefined && eventGen !== activeGeneration) {
          binding = undefined;
          dropFrame = true;
        } else {
          if (
            binding &&
            activeGeneration !== undefined &&
            binding.host_generation !== activeGeneration
          )
            binding = undefined;
          if (
            event.kind === "approval_requested" &&
            event.approval &&
            typeof event.approval === "object" &&
            !Array.isArray(event.approval)
          ) {
            helloApprovalUpdate = {
              kind: "upsert_approval",
              hostGeneration: eventGen,
              approval: event.approval as Record<string, unknown>,
            };
          } else if (
            event.kind === "approval_resolved" &&
            typeof event.approval_id === "string"
          ) {
            helloApprovalUpdate = {
              kind: "remove_approval",
              hostGeneration: eventGen,
              approvalId: event.approval_id,
            };
          } else if (
            event.kind === "question_requested" &&
            event.question &&
            typeof event.question === "object" &&
            !Array.isArray(event.question)
          ) {
            helloApprovalUpdate = {
              kind: "upsert_question",
              hostGeneration: eventGen,
              question: event.question as Record<string, unknown>,
            };
          } else if (
            event.kind === "question_resolved" &&
            typeof event.question_id === "string"
          ) {
            helloApprovalUpdate = {
              kind: "remove_question",
              hostGeneration: eventGen,
              questionId: event.question_id,
            };
          } else if (
            event.kind === "turn/completed" &&
            hub !== null &&
            (binding === undefined || binding.current_turn_id === null)
          ) {
            if (binding === undefined) {
              const existing = ctx.runnerBindings(owner, runner).get(hub);
              if (
                existing &&
                (existing.execution_state !== "idle" ||
                  existing.current_turn_id !== null)
              ) {
                binding = {
                  ...existing,
                  execution_state: "idle",
                  current_turn_id: null,
                };
              }
            }
            helloApprovalUpdate = {
              kind: "clear_hub",
              hostGeneration: eventGen,
              hubSessionId: hub,
            };
          } else if (event.kind === "session_detached" && hub !== null) {
            detachHub = hub;
            helloApprovalUpdate = {
              kind: "clear_hub",
              hostGeneration: eventGen,
              hubSessionId: hub,
            };
          }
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
            "SELECT seq,body,receipt FROM remote_commands WHERE runner=? AND cmd_id=?",
          )
          .get(runner, receipt.client_cmd_id);
        if (!queued) {
          const superseded = findSupersededCommandInSqlite(
            (sql) => ctx.stmt(sql),
            runner,
            receipt.client_cmd_id,
          );
          if (!superseded)
            throw new RemoteStoreError("unknown_command_receipt");
          if (receipt.hub_session_id !== superseded.hub)
            throw new RemoteStoreError("receipt_session_conflict");
          dropFrame = true;
        } else {
          const rawBody = String(queued.body);
          const command = safeJsonParse<RemoteCommand | null>(rawBody, null);
          if (!command) throw new RemoteStoreError("unknown_command_receipt");
          if (receipt.hub_session_id !== command.hub_session_id)
            throw new RemoteStoreError("receipt_session_conflict");
          hub = command.hub_session_id;
          const reportedBinding = receipt.result?.binding;
          if (reportedBinding && reportedBinding.hub_session_id !== hub)
            throw new RemoteStoreError("binding_conflict");
          const cmdGen =
            typeof command.host_generation === "string"
              ? command.host_generation
              : undefined;
          const receiptGenOk =
            activeGeneration === undefined ||
            cmdGen === undefined ||
            cmdGen === activeGeneration;
          if (queued.receipt === null) {
            if (
              payload.receipt_replay !== true &&
              reportedBinding &&
              (activeGeneration === undefined ||
                reportedBinding.host_generation === activeGeneration)
            )
              binding = reportedBinding;
            if (receiptGenOk) {
              if (
                receipt.status === "accepted" &&
                receipt.result?.detached === true
              ) {
                const existing = ctx.runnerBindings(owner, runner).get(hub);
                const sameGen =
                  !existing ||
                  cmdGen === undefined ||
                  existing.host_generation === cmdGen;
                const newerHubCmd =
                  payload.receipt_replay === true &&
                  ctx
                    .stmt(
                      "SELECT 1 FROM remote_commands WHERE runner=? AND hub=? AND seq>? LIMIT 1",
                    )
                    .get(runner, hub, Number(queued.seq)) !== undefined;
                if (sameGen && !newerHubCmd) detachHub = hub;
              }
              if (payload.receipt_replay !== true) {
                if (
                  receipt.status === "accepted" &&
                  receipt.result?.response_sent === true &&
                  typeof receipt.result?.approval_id === "string"
                ) {
                  helloApprovalUpdate = {
                    kind: "remove_approval",
                    hostGeneration: cmdGen,
                    approvalId: receipt.result.approval_id,
                  };
                } else if (
                  receipt.status === "rejected" &&
                  receipt.code === "approval_not_pending" &&
                  command.command.action === "resolve_approval"
                ) {
                  helloApprovalUpdate = {
                    kind: "remove_approval",
                    hostGeneration: cmdGen,
                    approvalId: command.command.approval_id,
                  };
                } else if (
                  command.command.action === "answer_question" &&
                  ((receipt.status === "accepted" &&
                    receipt.result?.response_sent === true) ||
                    (receipt.status === "rejected" &&
                      receipt.code === "question_not_pending"))
                ) {
                  helloApprovalUpdate = {
                    kind: "remove_question",
                    hostGeneration: cmdGen,
                    questionId: command.command.question_id,
                  };
                }
              }
            }
          }
          const dehydrated = dehydrateRemoteCommandBody(rawBody);
          const updateResult = ctx
            .stmt(
              "UPDATE remote_commands SET receipt=?, body=? WHERE runner=? AND cmd_id=? AND receipt IS NULL",
            )
            .run(
              JSON.stringify(receipt),
              dehydrated,
              runner,
              receipt.client_cmd_id,
            );
          receiptCommandId = receipt.client_cmd_id;
          receiptValue = receipt;
          if (Number(updateResult.changes) > 0) {
            const prev = ctx.runnerReceiptedCounts?.get(runner);
            committedReceiptedCount = pruneReceiptedRunnerCommands(
              (sql) => ctx.stmt(sql),
              runner,
              ctx.maxReceiptedCommands ?? MAX_RECEIPTED_COMMANDS_PER_RUNNER,
              prev !== undefined ? prev + 1 : undefined,
            );
          }
        }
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
          if (ready.device_name) readyDeviceName = ready.device_name;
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
      if (dropFrame) {
        ctx
          .stmt("UPDATE remote_runners SET received=? WHERE runner=?")
          .run(seq, runner);
        commitNotification = {
          owner,
          runner,
          hub: null,
          eventId: 0,
          rawPayload: "",
          payloadBytes: 0,
          isTranscriptResume: false,
          isApprovalsResume: false,
          runnerSeq: seq,
          dropped: true,
        };
        return seq;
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
            current_turn_id: null,
          })),
        );
        helloApprovalUpdate = {
          kind: "clear_all",
          hostGeneration:
            typeof payload.host_generation === "string"
              ? payload.host_generation
              : undefined,
        };
      }
      if (helloApprovalUpdate !== undefined && !helloMutated) {
        const existingHello = loadExistingRunnerHello(ctx, owner, runner);
        const syncedHello = syncRunnerHelloApprovals(
          existingHello,
          helloApprovalUpdate,
        );
        if (syncedHello !== null) {
          storedHello = syncedHello;
          ctx
            .stmt("UPDATE remote_runners SET hello=? WHERE runner=?")
            .run(JSON.stringify(syncedHello), runner);
          helloMutated = true;
        }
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
      const isNonEmptyHistorySnapshot = isResumeTranscriptPayload(storable);
      const isTranscriptResume = hub !== null && isNonEmptyHistorySnapshot;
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
        isNonEmptyHistorySnapshot,
        parsedPayload: storable,
        prunedThrough: trimmed.prunedThrough,
        runnerSeq: seq,
        ...(readyDeviceName ? { deviceName: readyDeviceName } : {}),
        ...(receiptCommandId !== undefined
          ? { receiptCommandId, receiptValue }
          : {}),
      };
      ctx
        .stmt("UPDATE remote_runners SET received=? WHERE runner=?")
        .run(seq, runner);
      return seq;
    });
    if (committedSize !== undefined) {
      ctx.runnerEventSizes.set(runner, committedSize);
    }
    if (committedReceiptedCount !== undefined) {
      ctx.runnerReceiptedCounts?.set(runner, committedReceiptedCount);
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
    if (!commitNotification?.dropped) ctx.notify(owner);
    return receivedWatermark;
  } catch (error) {
    ctx.runnerEventSizes.delete(runner);
    ctx.runnerReceiptedCounts?.delete(runner);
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
  if (!sessionColumns.some((column) => column.name === "composer")) {
    db.exec("ALTER TABLE remote_sessions ADD COLUMN composer TEXT");
  }
  if (!sessionColumns.some((column) => column.name === "privileged")) {
    db.exec(
      "ALTER TABLE remote_sessions ADD COLUMN privileged INTEGER NOT NULL DEFAULT 0",
    );
  }
  db.exec(
    `CREATE TABLE IF NOT EXISTS remote_privileged_sessions (owner TEXT NOT NULL, runner TEXT NOT NULL, hub TEXT NOT NULL, native TEXT, PRIMARY KEY(runner,hub));
     CREATE INDEX IF NOT EXISTS remote_priv_native ON remote_privileged_sessions(owner,runner,native);
     CREATE INDEX IF NOT EXISTS remote_command_session ON remote_commands(runner,hub,seq);
     CREATE INDEX IF NOT EXISTS remote_commands_runner_receipt_seq ON remote_commands(runner, seq) WHERE receipt IS NOT NULL;
     CREATE INDEX IF NOT EXISTS remote_event_owner_runner_id ON remote_events(owner,runner,id);
     CREATE INDEX IF NOT EXISTS remote_event_owner_runner_hub_id ON remote_events(owner,runner,hub,id);
     CREATE TABLE IF NOT EXISTS remote_resume_points (owner TEXT NOT NULL, runner TEXT NOT NULL, hub TEXT NOT NULL, transcript_cursor INTEGER, PRIMARY KEY(owner,runner,hub));
     CREATE INDEX IF NOT EXISTS remote_resume_points_runner ON remote_resume_points(runner);
     CREATE TABLE IF NOT EXISTS remote_runner_resume (owner TEXT NOT NULL, runner TEXT NOT NULL, approvals_cursor INTEGER, PRIMARY KEY(owner,runner));
     CREATE TABLE IF NOT EXISTS remote_superseded_commands (runner TEXT NOT NULL, cmd_id TEXT NOT NULL, hub TEXT NOT NULL, host_generation TEXT, superseded_at INTEGER NOT NULL, PRIMARY KEY(runner,cmd_id));
     CREATE INDEX IF NOT EXISTS remote_superseded_runner_at ON remote_superseded_commands(runner,superseded_at);`,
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
