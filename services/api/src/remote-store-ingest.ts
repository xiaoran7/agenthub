import type { DatabaseSync, StatementSync } from "node:sqlite";
import type { RemoteBinding, RemoteCommand } from "@agent-pulse/contracts";
import {
  applyAuthorizedWorkspaceToHello,
  recordDynamicWorkspaceOverlay,
  type DynamicWorkspaceOverlay,
} from "./remote-store-hello-sync.js";
export {
  applyAuthorizedWorkspaceToHello,
  recordDynamicWorkspaceOverlay,
  type DynamicWorkspaceOverlay,
};
import { findRemoteResumePoint } from "./remote-store-bounds.js";
export { findRemoteResumePoint };
import type { FrameCommitNotification } from "./remote-store-cache.js";
import { projectRunnerHello } from "./remote-store-validation.js";
import {
  ingestSingleFrameInTx,
  type BatchIngestState,
  type RemoteIngestFrame,
  type RemoteIngestFrameResult,
} from "./remote-store-ingest-frame.js";
export type { RemoteIngestFrame, RemoteIngestFrameResult };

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

function runRemoteFrameBatch(
  ctx: RemoteIngestContext,
  owner: string,
  runner: string,
  frames: readonly RemoteIngestFrame[],
  activeGeneration: string | undefined,
  allowPruned: boolean,
): RemoteIngestFrameResult[] {
  if (frames.length === 0) return [];
  ctx.register(owner, runner);
  const state: BatchIngestState = {
    received: 0,
    eventSize: undefined,
    eventSizeMutated: false,
    receiptedCount: undefined,
    receiptedCountMutated: false,
    helloMutated: false,
    storedHello: null,
    pluginsMutated: false,
    discardOverlay: false,
    notifications: [],
  };
  try {
    const results = ctx.transaction(() => {
      const initialReceived = ctx.watermarks(runner).received;
      state.received = initialReceived;
      state.eventSize = ctx.runnerEventSizes.get(runner);
      state.receiptedCount = ctx.runnerReceiptedCounts?.get(runner);
      const out: RemoteIngestFrameResult[] = [];
      for (const frame of frames) {
        out.push(
          ingestSingleFrameInTx(
            ctx,
            state,
            owner,
            runner,
            frame.seq,
            frame.payload,
            activeGeneration,
            allowPruned,
          ),
        );
      }
      if (state.received !== initialReceived) {
        ctx
          .stmt("UPDATE remote_runners SET received=? WHERE runner=?")
          .run(state.received, runner);
      }
      return out;
    });
    if (state.discardOverlay) ctx.dynamicWorkspaces?.delete(runner);
    if (state.eventSizeMutated && state.eventSize !== undefined) {
      ctx.runnerEventSizes.set(runner, state.eventSize);
    }
    if (state.receiptedCountMutated && state.receiptedCount !== undefined) {
      ctx.runnerReceiptedCounts?.set(runner, state.receiptedCount);
    }
    for (const notification of state.notifications) {
      ctx.onFrameCommitted?.(notification);
    }
    if (state.helloMutated && state.storedHello !== null) {
      ctx.cacheRunnerHello(runner, {
        owner,
        full: state.storedHello,
        thin: projectRunnerHello(state.storedHello),
      });
    }
    if (state.pluginsMutated) {
      ctx.notifyPlugins(owner, runner);
    }
    if (state.notifications.some((n) => !n.dropped)) {
      ctx.notify(owner);
    }
    return results;
  } catch (error) {
    ctx.runnerEventSizes.delete(runner);
    ctx.runnerReceiptedCounts?.delete(runner);
    if (state.helloMutated) ctx.runnerHelloCache.delete(runner);
    throw error;
  }
}

export function receiveRemoteFrameBatch(
  ctx: RemoteIngestContext,
  owner: string,
  runner: string,
  frames: readonly RemoteIngestFrame[],
  activeGeneration?: string,
): RemoteIngestFrameResult[] {
  return runRemoteFrameBatch(
    ctx,
    owner,
    runner,
    frames,
    activeGeneration,
    true,
  );
}

export function receiveRemoteFrame(
  ctx: RemoteIngestContext,
  owner: string,
  runner: string,
  seq: number,
  payload: Record<string, unknown>,
  activeGeneration?: string,
): number {
  const [result] = runRemoteFrameBatch(
    ctx,
    owner,
    runner,
    [{ seq, payload }],
    activeGeneration,
    false,
  );
  return result!.ackSeq;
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
    `CREATE INDEX IF NOT EXISTS remote_event_runner_bytes ON remote_events(runner,id,payload_bytes);
     DROP INDEX IF EXISTS remote_event_session;
     DROP INDEX IF EXISTS remote_event_runner_id;`,
  );
}
