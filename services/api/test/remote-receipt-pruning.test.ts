import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import type { RemoteCommand } from "@agent-pulse/contracts";
import { RemoteContentStore, RemoteStoreError } from "../src/remote-store.js";

function makeTempDb(prefix: string): { dir: string; dbPath: string } {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  return { dir, dbPath: join(dir, "remote.db") };
}

function sampleConnectCommand(id: string, hub: string): RemoteCommand {
  return {
    client_cmd_id: id,
    hub_session_id: hub,
    host_generation: "gen-1",
    command: {
      action: "connect",
      mode: "create",
      workspace_path: "ws-demo-0123456789abcdef",
      agent_type: "codex",
      permission_mode: "bypassPermissions",
    },
  } as unknown as RemoteCommand;
}

test("remote_commands_runner_receipt_seq partial index is used on fresh and migrated DBs", () => {
  const { dir, dbPath } = makeTempDb("agenthub-receipt-idx-");
  try {
    const store = new RemoteContentStore(dbPath);
    store.close();

    const checkPlans = () => {
      const db = new DatabaseSync(dbPath);
      try {
        const countPlan = db
          .prepare(
            "EXPLAIN QUERY PLAN SELECT COUNT(*) AS cnt FROM remote_commands WHERE runner=? AND receipt IS NOT NULL",
          )
          .all("runner-1") as Array<{ detail: string }>;
        assert.ok(
          countPlan.some((row) =>
            String(row.detail).includes("remote_commands_runner_receipt_seq"),
          ),
          `expected COUNT(*) to use partial index, got: ${JSON.stringify(countPlan)}`,
        );

        const deletePlan = db
          .prepare(
            `EXPLAIN QUERY PLAN
             DELETE FROM remote_commands
             WHERE runner=?
               AND receipt IS NOT NULL
               AND seq IN (
                 SELECT seq FROM remote_commands
                 WHERE runner=? AND receipt IS NOT NULL
                 ORDER BY seq ASC
                 LIMIT ?
               )`,
          )
          .all("runner-1", "runner-1", 1) as Array<{ detail: string }>;
        assert.ok(
          deletePlan.some((row) =>
            String(row.detail).includes("remote_commands_runner_receipt_seq"),
          ),
          `expected DELETE subquery to use partial index, got: ${JSON.stringify(deletePlan)}`,
        );
      } finally {
        db.close();
      }
    };

    checkPlans();

    // Simulate an existing DB created before the partial index existed.
    const raw = new DatabaseSync(dbPath);
    raw.exec("DROP INDEX remote_commands_runner_receipt_seq");
    raw.close();

    const migrated = new RemoteContentStore(dbPath);
    migrated.close();

    checkPlans();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("tracked receipted counts preserve exact maxReceipted, ignore duplicate receipts, and invalidate on owner reset and rollback", () => {
  const { dir, dbPath } = makeTempDb("agenthub-receipt-counts-");
  try {
    const store = new RemoteContentStore(dbPath, { maxReceiptedCommands: 3 });
    const receiptFrame = (cmdId: string, hub: string) => ({
      type: "receipt",
      receipt: {
        client_cmd_id: cmdId,
        hub_session_id: hub,
        status: "accepted",
        code: null,
        result: null,
      },
    });

    const rawDb = new DatabaseSync(dbPath);
    const listCmdIds = () =>
      (
        rawDb
          .prepare(
            "SELECT cmd_id FROM remote_commands WHERE runner=? ORDER BY seq ASC",
          )
          .all("runner-1") as Array<{ cmd_id: string }>
      ).map((r) => String(r.cmd_id));
    const countReceipted = () =>
      Number(
        (
          rawDb
            .prepare(
              "SELECT COUNT(*) AS cnt FROM remote_commands WHERE runner=? AND receipt IS NOT NULL",
            )
            .get("runner-1") as { cnt: number }
        ).cnt,
      );

    for (let i = 1; i <= 5; i += 1) {
      store.submit(
        "owner-a",
        "runner-1",
        sampleConnectCommand(`cmd-${i}`, "hub-1"),
      );
    }

    // Receipt first 3 commands (at exact maxReceipted cap of 3).
    store.receive("owner-a", "runner-1", 1, receiptFrame("cmd-1", "hub-1"));
    store.receive("owner-a", "runner-1", 2, receiptFrame("cmd-2", "hub-1"));
    store.receive("owner-a", "runner-1", 3, receiptFrame("cmd-3", "hub-1"));
    assert.equal(countReceipted(), 3);

    // Duplicate receipts for already-receipted commands must not inflate tracked count or prune.
    store.receive("owner-a", "runner-1", 4, receiptFrame("cmd-1", "hub-1"));
    store.receive("owner-a", "runner-1", 5, receiptFrame("cmd-2", "hub-1"));
    assert.equal(countReceipted(), 3);
    assert.deepEqual(listCmdIds(), [
      "cmd-1",
      "cmd-2",
      "cmd-3",
      "cmd-4",
      "cmd-5",
    ]);

    // 4th distinct receipt triggers pruning of oldest receipted command (cmd-1), keeping unreceipted cmd-5.
    store.receive("owner-a", "runner-1", 6, receiptFrame("cmd-4", "hub-1"));
    assert.equal(countReceipted(), 3);
    assert.deepEqual(listCmdIds(), ["cmd-2", "cmd-3", "cmd-4", "cmd-5"]);

    // Owner reset must invalidate runnerReceiptedCounts so new owner starts from 0.
    store.register("owner-b", "runner-1");
    assert.equal(countReceipted(), 0);
    for (let i = 1; i <= 4; i += 1) {
      store.submit(
        "owner-b",
        "runner-1",
        sampleConnectCommand(`new-${i}`, "hub-2"),
      );
    }
    store.receive("owner-b", "runner-1", 1, {
      type: "receipt",
      receipt: {
        client_cmd_id: "new-1",
        hub_session_id: "hub-2",
        status: "accepted",
        code: null,
        result: {
          binding: {
            hub_session_id: "hub-2",
            provider_session_id: "prov-initial",
            workspace_path: "ws-demo-0123456789abcdef",
            host_generation: "gen-1",
            control_connected: true,
            execution_state: "idle",
            current_turn_id: null,
          },
        },
      },
    });
    store.receive("owner-b", "runner-1", 2, receiptFrame("new-2", "hub-2"));
    store.receive("owner-b", "runner-1", 3, receiptFrame("new-3", "hub-2"));
    assert.equal(countReceipted(), 3);
    assert.deepEqual(listCmdIds(), ["new-1", "new-2", "new-3", "new-4"]);

    // A receipt whose transaction rolls back after UPDATE/prune (native_session_conflict)
    // must invalidate the cached count without leaving stale state.
    assert.throws(
      () =>
        store.receive("owner-b", "runner-1", 4, {
          type: "receipt",
          receipt: {
            client_cmd_id: "new-4",
            hub_session_id: "hub-2",
            status: "accepted",
            code: null,
            result: {
              binding: {
                hub_session_id: "hub-2",
                provider_session_id: "prov-conflict",
                workspace_path: "ws-demo-0123456789abcdef",
                host_generation: "gen-1",
                control_connected: true,
                execution_state: "idle",
                current_turn_id: null,
              },
            },
          },
        }),
      (err: unknown) =>
        err instanceof RemoteStoreError &&
        err.code === "native_identity_changed",
    );
    assert.equal(countReceipted(), 3);

    // Next valid receipt re-seeds cleanly and prunes only new-1.
    store.receive("owner-b", "runner-1", 4, receiptFrame("new-4", "hub-2"));
    assert.equal(countReceipted(), 3);
    assert.deepEqual(listCmdIds(), ["new-2", "new-3", "new-4"]);

    rawDb.close();
    store.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
