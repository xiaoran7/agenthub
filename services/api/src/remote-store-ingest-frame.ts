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
  applyDynamicWorkspaceOverlay,
  loadExistingRunnerHello,
  mergeBootstrapReadyHello,
  syncRunnerHelloApprovals,
  type RunnerHelloApprovalUpdate,
} from "./remote-store-hello-sync.js";
import {
  MAX_RECEIPTED_COMMANDS_PER_RUNNER,
  findSupersededCommandInSqlite,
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
  requireOnlyKeys,
  storableFrame,
  validateRemoteApprovalEvent,
  validateRemoteEventFields,
  validateRemoteEventRaw,
  validateRemoteMetaFrame,
  validateRemoteQuestionEvent,
} from "./remote-store-validation.js";
import type {
  RemoteIngestContext,
  RunnerEventSize,
} from "./remote-store-ingest.js";

export interface RemoteIngestFrame {
  seq: number;
  payload: Record<string, unknown>;
}

export interface RemoteIngestFrameResult {
  ackSeq: number;
  committed: boolean;
}

export interface BatchIngestState {
  received: number;
  eventSize: RunnerEventSize | undefined;
  eventSizeMutated: boolean;
  receiptedCount: number | undefined;
  receiptedCountMutated: boolean;
  helloMutated: boolean;
  storedHello: Record<string, unknown> | null;
  pluginsMutated: boolean;
  discardOverlay: boolean;
  notifications: FrameCommitNotification[];
}

function trimRunnerEventsInTx(
  ctx: RemoteIngestContext,
  runner: string,
  frameBytes: number,
  previousSize: RunnerEventSize | undefined,
): { size: RunnerEventSize; prunedThrough?: number } {
  const size = previousSize
    ? { count: previousSize.count + 1, bytes: previousSize.bytes + frameBytes }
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

function currentRunnerHelloInTx(
  ctx: RemoteIngestContext,
  state: BatchIngestState,
  owner: string,
  runner: string,
): Record<string, unknown> | null {
  return state.helloMutated
    ? state.storedHello
    : loadExistingRunnerHello(ctx, owner, runner);
}

export function ingestSingleFrameInTx(
  ctx: RemoteIngestContext,
  state: BatchIngestState,
  owner: string,
  runner: string,
  seq: number,
  payload: Record<string, unknown>,
  activeGeneration: string | undefined,
  allowPruned: boolean,
): RemoteIngestFrameResult {
  if (!Number.isSafeInteger(seq) || seq < 1)
    throw new RemoteStoreError("invalid_sequence");
  if (seq <= state.received) {
    const old = ctx
      .stmt("SELECT payload FROM remote_events WHERE runner=? AND runner_seq=?")
      .get(runner, seq);
    if (!old) {
      if (allowPruned) {
        return { ackSeq: state.received, committed: false };
      }
      throw new RemoteStoreError("sequence_pruned");
    }
    const storedOld = safeJsonParse<Record<string, unknown> | null>(
      String(old.payload),
      null,
    );
    const normalizedOld =
      storedOld && typeof storedOld === "object" && !Array.isArray(storedOld)
        ? storableFrame(storedOld)
        : storedOld;
    if (!isDeepStrictEqual(normalizedOld, storableFrame(payload))) {
      throw new RemoteStoreError("sequence_conflict");
    }
    return { ackSeq: state.received, committed: false };
  }
  if (seq !== state.received + 1) throw new RemoteStoreError("sequence_gap");
  let binding: RemoteBinding | undefined;
  let detachHub: string | null = null;
  let hub: string | null = null;
  let receiptCommandId: string | undefined;
  let receiptValue: unknown;
  let readyDeviceName: string | undefined;
  let helloApprovalUpdate: RunnerHelloApprovalUpdate | undefined;
  let frameHelloMutated = false;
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
      event.kind === "question_requested" || event.kind === "question_resolved";
    if (isApprovalEvent) validateRemoteApprovalEvent(event);
    if (isQuestionEvent) validateRemoteQuestionEvent(event);
    validateRemoteEventRaw(event, isApprovalEvent || isQuestionEvent);
    if (event.binding) binding = parseRemoteBinding(event.binding);
    hub =
      typeof event.hub_session_id === "string" ? event.hub_session_id : null;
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
    if (payload.receipt_replay !== undefined && payload.receipt_replay !== true)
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
      if (!superseded) throw new RemoteStoreError("unknown_command_receipt");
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
      if (!receiptGenOk) {
        dropFrame = true;
      } else {
        if (queued.receipt === null) {
          if (
            payload.receipt_replay !== true &&
            reportedBinding &&
            (activeGeneration === undefined ||
              reportedBinding.host_generation === activeGeneration)
          )
            binding = reportedBinding;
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
            if (sameGen && !newerHubCmd) {
              detachHub = hub;
              helloApprovalUpdate = {
                kind: "clear_hub",
                hostGeneration: cmdGen,
                hubSessionId: hub,
              };
            }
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
          const prev = state.receiptedCount;
          state.receiptedCount = pruneReceiptedRunnerCommands(
            (sql) => ctx.stmt(sql),
            runner,
            ctx.maxReceiptedCommands ?? MAX_RECEIPTED_COMMANDS_PER_RUNNER,
            prev !== undefined ? prev + 1 : undefined,
          );
          state.receiptedCountMutated = true;
        }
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
      for (const b of existing.values()) {
        if (!currentHubs.has(b.hub_session_id))
          updates.push({
            ...b,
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
      const existingHello = currentRunnerHelloInTx(ctx, state, owner, runner);
      const overlay = state.discardOverlay
        ? undefined
        : ctx.dynamicWorkspaces?.get(runner);
      if (
        overlay &&
        (overlay.owner !== owner ||
          overlay.generation !== ready.host_generation)
      ) {
        state.discardOverlay = true;
      }
      const mergedHello = applyDynamicWorkspaceOverlay(
        mergeBootstrapReadyHello(payload, existingHello),
        state.discardOverlay ? undefined : overlay,
      );
      state.storedHello = mergedHello;
      state.helloMutated = true;
      frameHelloMutated = true;
      ctx
        .stmt(
          "UPDATE remote_runners SET hello=?, device_name=COALESCE(?, device_name) WHERE runner=?",
        )
        .run(JSON.stringify(mergedHello), ready.device_name ?? null, runner);
      if (ready.device_name) readyDeviceName = ready.device_name;
      if ("plugins" in payload) {
        upsertRunnerPluginsRow(
          (sql) => ctx.stmt(sql),
          owner,
          runner,
          undefined,
          normalizePluginList(payload.plugins, runner),
        );
        state.pluginsMutated = true;
      }
    } else {
      dropFrame = true;
    }
  } else if (payload.type === "plugin_status") {
    validateRemoteMetaFrame(payload);
    const pluginId = String(payload.plugin_id);
    const runtimeStatus = String(
      payload.runtime_status ?? "idle",
    ) as AgentPlugin["runtimeStatus"];
    const err = typeof payload.error === "string" ? payload.error : undefined;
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
      state.pluginsMutated = true;
    }
  } else {
    validateRemoteMetaFrame(payload);
    if (payload.type === "host_lost") {
      const lostGen =
        typeof payload.host_generation === "string"
          ? payload.host_generation
          : undefined;
      if (
        activeGeneration !== undefined &&
        lostGen !== undefined &&
        lostGen !== activeGeneration
      )
        dropFrame = true;
      else
        helloApprovalUpdate = {
          kind: "clear_all",
          hostGeneration: lostGen,
        };
    }
  }
  if (dropFrame) {
    state.received = seq;
    state.notifications.push({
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
    });
    return { ackSeq: seq, committed: false };
  }
  if (detachHub) ctx.deleteBinding(owner, runner, detachHub);
  else if (binding) ctx.saveBinding(owner, runner, binding);
  if (payload.type === "host_lost") {
    ctx.writeBindings(
      owner,
      runner,
      [...ctx.runnerBindings(owner, runner).values()].map((b) => ({
        ...b,
        control_connected: false,
        execution_state: "unknown",
        current_turn_id: null,
      })),
    );
  }
  if (helloApprovalUpdate !== undefined && !frameHelloMutated) {
    const existingHello = currentRunnerHelloInTx(ctx, state, owner, runner);
    const syncedHello = syncRunnerHelloApprovals(
      existingHello,
      helloApprovalUpdate,
    );
    if (syncedHello !== null) {
      state.storedHello = syncedHello;
      state.helloMutated = true;
      ctx
        .stmt("UPDATE remote_runners SET hello=? WHERE runner=?")
        .run(JSON.stringify(syncedHello), runner);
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
  const isApprovalsResume = hub === null && isResumeApprovalsPayload(storable);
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
  const trimmed = trimRunnerEventsInTx(
    ctx,
    runner,
    payloadBytes,
    state.eventSize,
  );
  state.eventSize = trimmed.size;
  state.eventSizeMutated = true;
  state.received = seq;
  state.notifications.push({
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
  });
  return { ackSeq: seq, committed: true };
}
