import assert from "node:assert/strict";
import test from "node:test";
import { DatabaseSync, type StatementSync } from "node:sqlite";
import type {
  ActivityStatus,
  Confidence,
  SyncBatch,
  SyncEvent,
} from "@agent-pulse/contracts";

import { SqliteGatewayStore } from "../src/sqlite-store.js";
import { GatewayStoreError } from "../src/store.js";

function makeEvent(
  overrides: Partial<SyncEvent> & {
    sequence: number;
    event_id: string;
    device_id?: string;
    activity_status?: ActivityStatus;
    waiting_reason?: SyncEvent["payload"]["state"]["waiting_reason"];
  },
): SyncEvent {
  const {
    activity_status = "WORKING",
    waiting_reason,
    device_id = "dev-test",
    ...rest
  } = overrides;
  return {
    schema_version: 1,
    device_id,
    agent_type: "codex",
    agent_session_id: "sess-1",
    event_type: "session_observed",
    observed_at: "2026-12-01T00:00:00.000Z",
    source: "codex_app_server",
    confidence: "observed",
    adapter_version: "0.1.0",
    payload: {
      project: { display_name: "proj-1", fingerprint: "a".repeat(64) },
      state: {
        presence: "LIVE",
        activity_status,
        raw_status: "active",
        ...(waiting_reason !== undefined ? { waiting_reason } : {}),
      },
    },
    ...rest,
  };
}

function makeBatch(
  events: SyncEvent[],
  overrides: Partial<SyncBatch> = {},
): SyncBatch {
  const firstSeq = events[0]?.sequence ?? 0;
  const lastSeq = events.at(-1)?.sequence ?? 0;
  return {
    protocol_version: 1,
    batch_id: `batch-${firstSeq}-${lastSeq}`,
    device_id: events[0]?.device_id ?? "dev-test",
    public_key: "pk-test",
    created_at: "2026-12-01T00:00:10.000Z",
    first_sequence: firstSeq,
    last_sequence: lastSeq,
    events,
    signature: "0".repeat(128),
    ...overrides,
  };
}

test("SqliteGatewayStore.ingestBatch uses 0 uncached prepares, constant reads, folded upserts, and 0 JSON.parse on sync_sessions", async () => {
  const db = new DatabaseSync(":memory:");
  let prepareCalls = 0;
  const executedSql: string[] = [];

  const origPrepare = db.prepare.bind(db);
  db.prepare = ((sql: string) => {
    prepareCalls += 1;
    const stmt = origPrepare(sql);
    const wrap = <K extends "get" | "all" | "run">(method: K) => {
      const orig = stmt[method].bind(stmt) as (...args: unknown[]) => unknown;
      stmt[method] = ((...args: unknown[]) => {
        executedSql.push(sql);
        return orig(...args);
      }) as StatementSync[K];
    };
    wrap("get");
    wrap("all");
    wrap("run");
    return stmt;
  }) as typeof db.prepare;

  const store = new SqliteGatewayStore(db, {
    now: () => new Date("2026-12-01T00:05:00.000Z"),
  });
  try {
    await store.registerDevice("owner-1", "dev-test", "pk-test");

    // Warmup batch populates STMT_CACHE for all fixed ingestBatch statements.
    const warmup = makeBatch([
      makeEvent({
        sequence: 1,
        event_id: "evt-warm-1",
        agent_session_id: "sess-0",
        observed_at: "2026-12-01T00:00:01.000Z",
      }),
    ]);
    assert.equal((await store.ingestBatch(warmup)).accepted, 1);

    // Reset counters before the measured N=60, S=5 batch.
    prepareCalls = 0;
    executedSql.length = 0;

    let jsonParseCalls = 0;
    const origJsonParse = JSON.parse;
    JSON.parse = ((...args: Parameters<typeof JSON.parse>) => {
      jsonParseCalls += 1;
      return origJsonParse(...args);
    }) as typeof JSON.parse;

    const N = 60;
    const S = 5;
    const events: SyncEvent[] = [];
    for (let i = 0; i < N; i++) {
      events.push(
        makeEvent({
          sequence: 2 + i,
          event_id: `evt-main-${i}`,
          agent_session_id: `sess-${i % S}`,
          observed_at: new Date(
            Date.parse("2026-12-01T00:01:00.000Z") + i * 1_000,
          ).toISOString(),
          activity_status: i % 2 === 0 ? "WORKING" : "WAITING_INPUT",
        }),
      );
    }

    let result;
    try {
      result = await store.ingestBatch(makeBatch(events));
    } finally {
      JSON.parse = origJsonParse;
    }

    assert.equal(result.accepted, N);
    assert.equal(
      prepareCalls,
      0,
      "expected 0 uncached db.prepare() calls after warmup",
    );
    assert.equal(
      jsonParseCalls,
      0,
      "expected 0 JSON.parse() calls on a fresh non-replay batch",
    );

    const countMatching = (pattern: RegExp) =>
      executedSql.filter((sql) => pattern.test(sql)).length;

    assert.equal(
      countMatching(/^SELECT .* FROM registered_devices WHERE device_id = \?$/),
      1,
      "expected 1 registered_devices read",
    );
    assert.equal(
      countMatching(/FROM sync_events[\s\S]*json_each/),
      1,
      "expected 1 batched sync_events read",
    );
    assert.equal(
      countMatching(
        /FROM sync_sessions[\s\S]*WHERE device_id = \? AND agent_type = \? AND agent_session_id = \?/,
      ),
      S,
      `expected ${S} primary-key sync_sessions point lookups`,
    );
    const sessionSelectSql = executedSql.find((sql) =>
      /FROM sync_sessions/.test(sql),
    );
    assert.ok(sessionSelectSql !== undefined);
    assert.equal(
      /event_data/.test(sessionSelectSql),
      false,
      "sync_sessions read must not select event_data",
    );
    const sessionPlan = origPrepare(`EXPLAIN QUERY PLAN ${sessionSelectSql}`)
      .all("dev-test", "codex", "sess-0")
      .map((row) => String((row as { detail?: unknown }).detail ?? ""))
      .join("\n");
    assert.match(
      sessionPlan,
      /device_id=\? AND agent_type=\? AND agent_session_id=\?/,
      `expected primary-key point lookup plan for sync_sessions, got:\n${sessionPlan}`,
    );
    assert.equal(
      countMatching(/^INSERT INTO sync_events /),
      N,
      `expected ${N} cached sync_events inserts`,
    );
    assert.equal(
      countMatching(/^INSERT INTO sync_sessions /),
      S,
      `expected at most ${S} cached sync_sessions upserts`,
    );
    assert.equal(
      countMatching(/^UPDATE registered_devices SET /),
      1,
      "expected 1 registered_devices update",
    );
  } finally {
    store.close();
  }
});

test("SqliteGatewayStore.ingestBatch preserves duplicate replay, event_conflict, sequence_conflict, sequence_gap, and check order", async () => {
  const store = new SqliteGatewayStore(":memory:", {
    now: () => new Date("2026-12-01T00:00:10.000Z"),
  });
  try {
    await store.registerDevice("owner-1", "dev-test", "pk-test");

    const e1 = makeEvent({
      sequence: 1,
      event_id: "evt-1",
      observed_at: "2026-12-01T00:00:01.000Z",
      activity_status: "WORKING",
    });
    const e2 = makeEvent({
      sequence: 2,
      event_id: "evt-2",
      observed_at: "2026-12-01T00:00:02.000Z",
      activity_status: "WAITING_INPUT",
    });
    const first = await store.ingestBatch(makeBatch([e1, e2]));
    assert.equal(first.accepted, 2);
    assert.equal(first.changes.length, 1);
    assert.equal(first.changes[0]?.previous_activity_status, undefined);
    assert.equal(first.changes[0]?.activity_status, "WAITING_INPUT");

    // Full duplicate replay is an idempotent no-op.
    const replay = await store.ingestBatch(makeBatch([e1, e2]));
    assert.equal(replay.accepted, 0);
    assert.deepEqual(replay.changes, []);

    // Partial overlapping replay accepts only the new event.
    const e3 = makeEvent({
      sequence: 3,
      event_id: "evt-3",
      observed_at: "2026-12-01T00:00:03.000Z",
      activity_status: "COMPLETED",
    });
    const partial = await store.ingestBatch(makeBatch([e2, e3]));
    assert.equal(partial.accepted, 1);
    assert.equal(partial.changes.length, 1);
    assert.equal(partial.changes[0]?.previous_activity_status, "WAITING_INPUT");
    assert.equal(partial.changes[0]?.activity_status, "COMPLETED");

    // event_conflict when event_id is reused with modified payload.
    await assert.rejects(
      () =>
        store.ingestBatch(
          makeBatch([
            makeEvent({
              sequence: 1,
              event_id: "evt-1",
              observed_at: "2026-12-01T00:00:01.000Z",
              activity_status: "FAILED",
            }),
          ]),
        ),
      (err: unknown) =>
        err instanceof GatewayStoreError && err.code === "event_conflict",
    );

    // sequence_conflict when sequence is reused by a different event_id.
    await assert.rejects(
      () =>
        store.ingestBatch(
          makeBatch([
            makeEvent({
              sequence: 2,
              event_id: "evt-different",
              observed_at: "2026-12-01T00:00:04.000Z",
            }),
          ]),
        ),
      (err: unknown) =>
        err instanceof GatewayStoreError && err.code === "sequence_conflict",
    );

    // sequence_conflict still detected even if caller passes inaccurate first_sequence/last_sequence.
    await assert.rejects(
      () =>
        store.ingestBatch(
          makeBatch(
            [
              makeEvent({
                sequence: 2,
                event_id: "evt-different-bounds",
                observed_at: "2026-12-01T00:00:04.000Z",
              }),
            ],
            { first_sequence: 99, last_sequence: 99 },
          ),
        ),
      (err: unknown) =>
        err instanceof GatewayStoreError && err.code === "sequence_conflict",
    );

    // sequence_gap when first new event does not continue last_sequence + 1.
    await assert.rejects(
      () =>
        store.ingestBatch(
          makeBatch([
            makeEvent({
              sequence: 5,
              event_id: "evt-5",
              observed_at: "2026-12-01T00:00:05.000Z",
            }),
          ]),
        ),
      (err: unknown) =>
        err instanceof GatewayStoreError && err.code === "sequence_gap",
    );

    // Evaluation order: event_conflict beats sequence_conflict and sequence_gap.
    await assert.rejects(
      () =>
        store.ingestBatch(
          makeBatch([
            makeEvent({
              sequence: 1,
              event_id: "evt-1",
              observed_at: "2026-12-01T00:00:01.000Z",
              activity_status: "STOPPED",
            }),
            makeEvent({
              sequence: 2,
              event_id: "evt-collision",
              observed_at: "2026-12-01T00:00:06.000Z",
            }),
          ]),
        ),
      (err: unknown) =>
        err instanceof GatewayStoreError && err.code === "event_conflict",
    );
  } finally {
    store.close();
  }
});

test("SqliteGatewayStore.ingestBatch handles timezone offsets, confidence/sequence tie-breaking, and SessionStatusChange rules", async () => {
  const store = new SqliteGatewayStore(":memory:", {
    now: () => new Date("2026-12-01T12:00:00.000Z"),
  });
  try {
    await store.registerDevice("owner-1", "dev-test", "pk-test");

    // Batch 1: out-of-order timestamps with timezone offsets + confidence tie-breaking.
    // 10:00:00+08:00 == 02:00:00Z (earlier than 02:30:00Z).
    const b1 = makeBatch([
      makeEvent({
        sequence: 1,
        event_id: "tz-1",
        agent_session_id: "sess-tz",
        observed_at: "2026-12-01T02:30:00Z",
        confidence: "inferred",
        activity_status: "WORKING",
      }),
      makeEvent({
        sequence: 2,
        event_id: "tz-2",
        agent_session_id: "sess-tz",
        observed_at: "2026-12-01T10:00:00+08:00",
        confidence: "authoritative",
        activity_status: "IDLE",
      }),
      // Same instant as tz-1 (10:30:00+08:00 == 02:30:00Z), higher confidence wins.
      makeEvent({
        sequence: 3,
        event_id: "tz-3",
        agent_session_id: "sess-tz",
        observed_at: "2026-12-01T10:30:00+08:00",
        confidence: "observed",
        activity_status: "WAITING_INPUT",
      }),
      // Different agent_type with same agent_session_id must stay isolated.
      makeEvent({
        sequence: 4,
        event_id: "multi-agent-1",
        agent_type: "claude_code",
        agent_session_id: "sess-tz",
        observed_at: "2026-12-01T02:00:00Z",
        confidence: "observed",
        activity_status: "WORKING",
      }),
    ]);

    const res1 = await store.ingestBatch(b1);
    assert.equal(res1.accepted, 4);
    assert.equal(res1.changes.length, 2);

    const sessions1 = await store.listSessions("owner-1", {});
    const codexSess = sessions1.find(
      (s) => s.agent_type === "codex" && s.agent_session_id === "sess-tz",
    );
    const claudeSess = sessions1.find(
      (s) => s.agent_type === "claude_code" && s.agent_session_id === "sess-tz",
    );
    assert.equal(codexSess?.event_id, "tz-3");
    assert.equal(codexSess?.observed_at, "2026-12-01T10:30:00+08:00");
    assert.equal(codexSess?.payload.state.activity_status, "WAITING_INPUT");
    assert.equal(claudeSess?.event_id, "multi-agent-1");

    // Batch 2: stale event (older timestamp) must NOT replace stored snapshot or emit change;
    // equal timestamp & confidence with higher sequence MUST replace;
    // round-trip status change (WAITING_INPUT -> WORKING -> WAITING_INPUT) emits NO change.
    const b2 = makeBatch([
      makeEvent({
        sequence: 5,
        event_id: "stale-1",
        agent_type: "claude_code",
        agent_session_id: "sess-tz",
        observed_at: "2026-12-01T01:59:59Z",
        confidence: "authoritative",
        activity_status: "FAILED",
      }),
      makeEvent({
        sequence: 6,
        event_id: "tie-lower-conf",
        agent_type: "codex",
        agent_session_id: "sess-tz",
        observed_at: "2026-12-01T02:30:00Z",
        confidence: "inferred" as Confidence,
        activity_status: "FAILED",
      }),
      makeEvent({
        sequence: 7,
        event_id: "tie-same-conf-higher-seq",
        agent_type: "codex",
        agent_session_id: "sess-tz",
        observed_at: "2026-12-01T02:30:00Z",
        confidence: "observed",
        activity_status: "WAITING_INPUT",
      }),
    ]);

    const res2 = await store.ingestBatch(b2);
    assert.equal(res2.accepted, 3);
    assert.deepEqual(
      res2.changes,
      [],
      "stale event and same-status sequence tie-break must emit 0 changes",
    );

    const sessions2 = await store.listSessions("owner-1", {});
    const codex2 = sessions2.find(
      (s) => s.agent_type === "codex" && s.agent_session_id === "sess-tz",
    );
    const claude2 = sessions2.find(
      (s) => s.agent_type === "claude_code" && s.agent_session_id === "sess-tz",
    );
    assert.equal(codex2?.event_id, "tie-same-conf-higher-seq");
    assert.equal(claude2?.event_id, "multi-agent-1");

    // Batch 3: empty batch returns accepted=0 and changes=[].
    const emptyRes = await store.ingestBatch(
      makeBatch([], {
        batch_id: "batch-empty",
        device_id: "dev-test",
        created_at: "2026-12-01T12:00:00.000Z",
      }),
    );
    assert.equal(emptyRes.accepted, 0);
    assert.deepEqual(emptyRes.changes, []);
  } finally {
    store.close();
  }
});

test("SqliteGatewayStore sync_events maintains 4 indexes and uses optimal EXPLAIN QUERY PLAN for session reads, conflict checks, and pruning", async () => {
  const store = new SqliteGatewayStore(":memory:", {
    now: () => new Date("2026-12-01T12:00:00.000Z"),
  });
  try {
    await store.registerDevice("owner-1", "dev-test", "pk-test");
    await store.ingestBatch(
      makeBatch([
        makeEvent({
          sequence: 1,
          event_id: "evt-qp-1",
          agent_type: "codex",
          agent_session_id: "sess-qp",
          observed_at: "2026-12-01T00:00:01.000Z",
        }),
        makeEvent({
          sequence: 2,
          event_id: "evt-qp-2",
          agent_type: "codex",
          agent_session_id: "sess-qp",
          observed_at: "2026-12-01T00:00:02.000Z",
        }),
      ]),
    );

    const db = store.database();
    const indexNames = (
      db.prepare("PRAGMA index_list(sync_events)").all() as Array<{
        name: string;
      }>
    )
      .map((row) => row.name)
      .sort();
    assert.deepEqual(indexNames, [
      "idx_sync_events_observed_at",
      "idx_sync_events_session",
      "sqlite_autoindex_sync_events_1",
      "sqlite_autoindex_sync_events_2",
    ]);

    const explain = (sql: string, ...params: Array<string | number>) =>
      (
        db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...params) as Array<{
          detail?: string;
        }>
      )
        .map((row) => String(row.detail ?? ""))
        .join("\n");

    // 1. listSqliteSessionEvents uses idx_sync_events_session without temp B-tree sort.
    const sessionPlan = explain(
      `SELECT received_at, event_data FROM sync_events
       WHERE device_id = ?
         AND agent_type = ?
         AND agent_session_id = ?
       ORDER BY sequence DESC LIMIT ?`,
      "dev-test",
      "codex",
      "sess-qp",
      10,
    );
    assert.match(
      sessionPlan,
      /USING INDEX idx_sync_events_session/,
      `expected idx_sync_events_session, got:\n${sessionPlan}`,
    );
    assert.doesNotMatch(
      sessionPlan,
      /USE TEMP B-TREE FOR ORDER BY/,
      `expected no temp B-tree sort, got:\n${sessionPlan}`,
    );

    // 2. ingestSqliteBatch conflict check uses both autoindexes.
    const conflictPlan = explain(
      `SELECT event_id, device_id, sequence, event_data
       FROM sync_events
       WHERE event_id IN (SELECT value FROM json_each(?))
          OR (device_id = ? AND sequence BETWEEN ? AND ?)`,
      JSON.stringify(["evt-qp-1", "evt-qp-2"]),
      "dev-test",
      1,
      2,
    );
    assert.match(
      conflictPlan,
      /USING INDEX sqlite_autoindex_sync_events_1/,
      `expected sqlite_autoindex_sync_events_1, got:\n${conflictPlan}`,
    );
    assert.match(
      conflictPlan,
      /USING INDEX sqlite_autoindex_sync_events_2/,
      `expected sqlite_autoindex_sync_events_2, got:\n${conflictPlan}`,
    );

    // 3. pruneSqliteExpiredData keeps covering index idx_sync_events_observed_at.
    const prunePlan = explain(
      `DELETE FROM sync_events WHERE rowid IN (
         SELECT e.rowid FROM sync_events e
         JOIN registered_devices d ON d.device_id = e.device_id
         WHERE e.sequence < d.last_sequence AND e.observed_at < ?
       )`,
      "2026-09-02T00:00:00.000Z",
    );
    assert.match(
      prunePlan,
      /USING COVERING INDEX idx_sync_events_observed_at/,
      `expected covering index idx_sync_events_observed_at, got:\n${prunePlan}`,
    );

    // Confirm listSessionEvents returns ingested rows in descending sequence order.
    const listed = await store.listSessionEvents("owner-1", {
      device_id: "dev-test",
      agent_type: "codex",
      agent_session_id: "sess-qp",
      limit: 10,
    });
    assert.deepEqual(
      listed.map((e) => e.sequence),
      [2, 1],
    );
  } finally {
    store.close();
  }
});
