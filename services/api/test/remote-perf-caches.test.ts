import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync, type StatementSync } from "node:sqlite";
import test from "node:test";
import type { FastifyRequest } from "fastify";
import { WebSocket } from "ws";
import type {
  RemoteBinding,
  RemoteCommand,
  RemoteUsageDigest,
} from "@agent-pulse/contracts";
import {
  InMemoryAccountStore,
  SessionAuthenticator,
  type SessionIdentity,
} from "../src/accounts.js";
import { createGatewayApp } from "../src/app.js";
import { BearerTokenAuthenticator } from "../src/auth.js";
import { RemoteAuthCache } from "../src/remote-auth-cache.js";
import { SingleFlightCoalescer } from "../src/remote-insights-cache.js";
import { RemoteContentStore, RemoteStoreError } from "../src/remote-store.js";
import {
  syncPrivilegedBindingsInSqlite,
  writeBindingsInSqlite,
} from "../src/remote-store-bounds.js";
import {
  InMemoryGatewayStore,
  type DeviceView,
  type RegisteredDevice,
} from "../src/store.js";

function makeTempDb(prefix: string): { dir: string; dbPath: string } {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  return { dir, dbPath: join(dir, "remote.db") };
}

function snapshotEvent(hub: string, id: string, text: string) {
  return {
    type: "event",
    event: {
      event_id: id,
      host_generation: "gen-1",
      hub_session_id: hub,
      provider_session_id: "prov-1",
      kind: "history/snapshot",
      binding: null,
      approval_id: null,
      raw: { params: { items: [{ role: "user", text }] } },
    },
  };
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

function sampleUsageDigest(calls: number): RemoteUsageDigest {
  return {
    period: "7d",
    from: "2026-11-30",
    to: "2026-12-06",
    heat_from: "2025-12-01",
    heat_to: "2026-12-06",
    calls,
    sessions: 1,
    input: calls * 100,
    output: calls * 25,
    cache_read: 0,
    cache_write: 0,
    tokens: calls * 125,
    cost: calls * 0.01,
    errors: 0,
    recovered: 0,
    retried: 0,
    floor_out: 0,
    floor_ms: 0,
    floor_n: 0,
    series: [],
    by: { model: [], agent: [], provider: [] },
    heat: [],
    session_rows: [],
  };
}

test("OwnerEventRing prunes only expired events without wiping hot tail on retention trim", () => {
  const { dir, dbPath } = makeTempDb("agenthub-ring-prune-");
  try {
    const store = new RemoteContentStore(dbPath, {
      eventRetention: 2000,
      eventRetentionBytes: 4096,
    });
    const big = "x".repeat(600);
    let lastCursor = 0;
    for (let seq = 1; seq <= 20; seq += 1) {
      lastCursor = store.receive(
        "owner-a",
        "runner-1",
        seq,
        snapshotEvent("hub-1", `ev-${seq}`, big),
      );
    }
    const min = store.minCursor("owner-a", "runner-1");
    assert.ok(
      min !== null && min > 1,
      `expected retention pruning, min=${min}`,
    );
    const raw = store.eventsRawJson(
      "owner-a",
      lastCursor - 2,
      "runner-1",
      "hub-1",
      10,
    );
    const parsed = JSON.parse(`[${raw}]`) as Array<{ cursor: number }>;
    const sqlRows = store.events(
      "owner-a",
      lastCursor - 2,
      "runner-1",
      "hub-1",
      10,
    );
    assert.equal(parsed.length, sqlRows.length);
    assert.deepEqual(
      parsed.map((e) => e.cursor),
      sqlRows.map((e) => e.cursor),
    );
    store.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

function readyFrame(gen = "gen-1") {
  return {
    type: "ready",
    host_generation: gen,
    workspaces: [],
    sessions: [],
    pending_approvals: [],
  };
}

function parseRawPage(page: { rawJson: string; hasMore: boolean }) {
  const items = JSON.parse(`[${page.rawJson}]`) as Array<{
    cursor: number;
    payload: { type: string; event?: { event_id?: string } };
  }>;
  return { items, hasMore: page.hasMore };
}

test("OwnerEventRing.readRawEventJsonsPage reports accurate hasMore across limit, pendingReady, scope, and snapshot folding boundaries", () => {
  // Case 2A: [E1, ready, E2] with limit=2 -> hasMore: true, next page returns E2 with hasMore: false
  {
    const { dir, dbPath } = makeTempDb("agenthub-ring-2a-");
    try {
      const store = new RemoteContentStore(dbPath);
      const c1 = store.receive(
        "owner-a",
        "runner-1",
        1,
        snapshotEvent("hub-1", "ev-1", "first"),
      );
      const c2 = store.receive("owner-a", "runner-1", 2, readyFrame());
      const c3 = store.receive(
        "owner-a",
        "runner-1",
        3,
        snapshotEvent("hub-1", "ev-2", "second"),
      );

      const page1 = parseRawPage(
        store.eventsRawJsonPage("owner-a", 0, "runner-1", "hub-1", 2),
      );
      assert.deepEqual(
        page1.items.map((e) => e.cursor),
        [c1, c2],
      );
      assert.equal(page1.hasMore, true);

      const page2 = parseRawPage(
        store.eventsRawJsonPage("owner-a", c2, "runner-1", "hub-1", 2),
      );
      assert.deepEqual(
        page2.items.map((e) => e.cursor),
        [c3],
      );
      assert.equal(page2.hasMore, false);
      store.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  // Case 2B: [2:ready, 3:E2, 4:ready] with after=1, limit=2 -> hasMore: true, next page returns trailing ready
  {
    const { dir, dbPath } = makeTempDb("agenthub-ring-2b-");
    try {
      const store = new RemoteContentStore(dbPath);
      const c1 = store.receive(
        "owner-a",
        "runner-1",
        1,
        snapshotEvent("hub-1", "ev-1", "first"),
      );
      const c2 = store.receive("owner-a", "runner-1", 2, readyFrame("gen-1"));
      const c3 = store.receive(
        "owner-a",
        "runner-1",
        3,
        snapshotEvent("hub-1", "ev-2", "second"),
      );
      const c4 = store.receive("owner-a", "runner-1", 4, readyFrame("gen-2"));

      const page1 = parseRawPage(
        store.eventsRawJsonPage("owner-a", c1, "runner-1", "hub-1", 2),
      );
      assert.deepEqual(
        page1.items.map((e) => e.cursor),
        [c2, c3],
      );
      assert.equal(page1.hasMore, true);

      const page2 = parseRawPage(
        store.eventsRawJsonPage("owner-a", c3, "runner-1", "hub-1", 2),
      );
      assert.deepEqual(
        page2.items.map((e) => e.cursor),
        [c4],
      );
      assert.equal(page2.hasMore, false);
      store.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  // Control case: full page followed only by entries from other hub/runner -> hasMore: false
  {
    const { dir, dbPath } = makeTempDb("agenthub-ring-control-");
    try {
      const store = new RemoteContentStore(dbPath);
      const c1 = store.receive(
        "owner-a",
        "runner-1",
        1,
        snapshotEvent("hub-1", "ev-1", "one"),
      );
      const c2 = store.receive(
        "owner-a",
        "runner-1",
        2,
        snapshotEvent("hub-1", "ev-2", "two"),
      );
      store.receive(
        "owner-a",
        "runner-1",
        3,
        snapshotEvent("hub-other", "ev-other-hub", "other hub"),
      );
      store.receive(
        "owner-a",
        "runner-2",
        1,
        snapshotEvent("hub-1", "ev-other-runner", "other runner"),
      );

      const page = parseRawPage(
        store.eventsRawJsonPage("owner-a", 0, "runner-1", "hub-1", 2),
      );
      assert.deepEqual(
        page.items.map((e) => e.cursor),
        [c1, c2],
      );
      assert.equal(page.hasMore, false);
      store.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  // Snapshot folding: out.length < limit with remaining matching entry -> hasMore: true;
  // and matched > limit via pendingReady collapsed to <= limit with no remaining match -> hasMore: false
  {
    const { dir, dbPath } = makeTempDb("agenthub-ring-snap-fold-");
    try {
      const store = new RemoteContentStore(dbPath);
      const large = "x".repeat(4500);
      const c1 = store.receive(
        "owner-a",
        "runner-1",
        1,
        snapshotEvent("hub-1", "snap-1", large),
      );
      const c2 = store.receive(
        "owner-a",
        "runner-1",
        2,
        snapshotEvent("hub-1", "snap-2", large),
      );
      const c3 = store.receive(
        "owner-a",
        "runner-1",
        3,
        snapshotEvent("hub-1", "ev-3", "after-collapse"),
      );

      const page1 = parseRawPage(
        store.eventsRawJsonPage("owner-a", 0, "runner-1", "hub-1", 2),
      );
      assert.deepEqual(
        page1.items.map((e) => e.cursor),
        [c2],
      );
      assert.ok(c1 < c2);
      assert.equal(page1.hasMore, true);

      const page2 = parseRawPage(
        store.eventsRawJsonPage("owner-a", c2, "runner-1", "hub-1", 2),
      );
      assert.deepEqual(
        page2.items.map((e) => e.cursor),
        [c3],
      );
      assert.equal(page2.hasMore, false);
      store.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  {
    const { dir, dbPath } = makeTempDb("agenthub-ring-snap-ready-collapse-");
    try {
      const store = new RemoteContentStore(dbPath);
      const large = "y".repeat(4500);
      store.receive(
        "owner-a",
        "runner-1",
        1,
        snapshotEvent("hub-1", "snap-1", large),
      );
      const c2 = store.receive("owner-a", "runner-1", 2, readyFrame());
      const c3 = store.receive(
        "owner-a",
        "runner-1",
        3,
        snapshotEvent("hub-1", "snap-2", large),
      );

      const page = parseRawPage(
        store.eventsRawJsonPage("owner-a", 0, "runner-1", "hub-1", 2),
      );
      assert.deepEqual(
        page.items.map((e) => e.cursor),
        [c2, c3],
      );
      assert.equal(page.hasMore, false);
      store.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  // limit=1 starting with ready followed by a session event
  {
    const { dir, dbPath } = makeTempDb("agenthub-ring-limit1-ready-");
    try {
      const store = new RemoteContentStore(dbPath);
      const c1 = store.receive("owner-a", "runner-1", 1, readyFrame());
      const c2 = store.receive(
        "owner-a",
        "runner-1",
        2,
        snapshotEvent("hub-1", "ev-1", "session-event"),
      );

      const page1 = parseRawPage(
        store.eventsRawJsonPage("owner-a", 0, "runner-1", "hub-1", 1),
      );
      assert.deepEqual(
        page1.items.map((e) => e.cursor),
        [c1],
      );
      assert.equal(page1.hasMore, true);

      const page2 = parseRawPage(
        store.eventsRawJsonPage("owner-a", c1, "runner-1", "hub-1", 1),
      );
      assert.deepEqual(
        page2.items.map((e) => e.cursor),
        [c2],
      );
      assert.equal(page2.hasMore, false);
      store.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

test("RemoteStoreQueryCache keeps watermarks, sessionCursor, commandHistory, privileged, and eventPages consistent", () => {
  const { dir, dbPath } = makeTempDb("agenthub-qcache-");
  try {
    const store = new RemoteContentStore(dbPath);
    store.register("owner-a", "runner-1");
    store.recordDeviceName("owner-a", "runner-1", "Mac-Studio");
    assert.equal(store.runnerDeviceName("owner-a", "runner-1"), "Mac-Studio");

    const cmd1 = sampleConnectCommand("cmd-1", "hub-1");
    const submitted = store.submit("owner-a", "runner-1", cmd1);
    assert.equal(submitted.seq, 1);
    assert.equal(store.watermarks("runner-1").command_seq, 1);
    assert.equal(
      store.commandHistory("owner-a", "runner-1", "hub-1").length,
      1,
    );
    assert.equal(
      store.commandHistory("owner-a", "runner-1", "hub-1")[0]?.receipt,
      null,
    );

    const c1 = store.receive("owner-a", "runner-1", 1, {
      type: "receipt",
      receipt: {
        client_cmd_id: "cmd-1",
        hub_session_id: "hub-1",
        status: "accepted",
        code: null,
        result: {
          binding: {
            hub_session_id: "hub-1",
            provider_session_id: "prov-1",
            workspace_path: "ws-demo-0123456789abcdef",
            host_generation: "gen-1",
            control_connected: true,
            execution_state: "idle",
            current_turn_id: null,
          },
        },
      },
    });
    assert.equal(store.watermarks("runner-1").received, 1);
    assert.equal(store.sessionCursor("owner-a", "runner-1", "hub-1"), c1);
    assert.equal(
      store.isPrivilegedSession("owner-a", "runner-1", "hub-1"),
      true,
    );
    assert.equal(
      store.isPrivilegedSession("owner-a", "runner-1", "hub-1", "prov-1"),
      true,
    );
    assert.equal(
      store.isPrivilegedSession("owner-a", "runner-1", "hub-other"),
      false,
    );

    const hist = store.commandHistory("owner-a", "runner-1", "hub-1");
    assert.equal(hist.length, 1);
    assert.equal((hist[0]?.receipt as { status?: string })?.status, "accepted");

    const page1 = store.eventsRawJson("owner-a", 0, "runner-1", "hub-1", 50);
    assert.equal(
      store.eventsRawJson("owner-a", 0, "runner-1", "hub-1", 50),
      page1,
    );
    const c2 = store.receive(
      "owner-a",
      "runner-1",
      2,
      snapshotEvent("hub-1", "ev-2", "second"),
    );
    assert.equal(store.sessionCursor("owner-a", "runner-1", "hub-1"), c2);
    const page2 = store.eventsRawJson("owner-a", 0, "runner-1", "hub-1", 50);
    assert.notEqual(page2, page1);
    assert.equal(JSON.parse(`[${page2}]`).length, 2);

    store.acknowledgeCommands("runner-1", 1);
    assert.equal(store.watermarks("runner-1").command_ack, 1);
    store.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("RemoteAuthCache caches device lookups within TTL, bypasses when TTL=0, and invalidates immediately", async () => {
  let nowMs = 10_000;
  let devCalls = 0;
  let listCalls = 0;
  const fakeDevice: RegisteredDevice = {
    device_id: "runner-1",
    owner_id: "owner-a",
    public_key: "00".repeat(32),
    created_at: "2026-01-01T00:00:00.000Z",
    last_seen_at: "2026-01-01T00:00:00.000Z",
  };
  const fakeView: DeviceView = {
    device_id: "runner-1",
    created_at: "2026-01-01T00:00:00.000Z",
    last_seen_at: "2026-01-01T00:00:00.000Z",
    online: true,
    revoked: false,
  };
  const baseStore = new InMemoryGatewayStore();
  const wrappedStore = Object.assign(Object.create(baseStore), {
    async getRegisteredDevice(id: string) {
      devCalls += 1;
      return id === "runner-1" ? fakeDevice : undefined;
    },
    async listDevices() {
      listCalls += 1;
      return [fakeView];
    },
  }) as InMemoryGatewayStore;

  const auth = new BearerTokenAuthenticator(
    "owner-a",
    "0123456789abcdef0123456789abcdef",
  );
  const accounts = new InMemoryAccountStore();
  let webCalls = 0;
  const wrappedAccounts = Object.assign(Object.create(accounts), {
    async findWebSession(): Promise<SessionIdentity | undefined> {
      webCalls += 1;
      return {
        actor_user_id: "owner-a",
        workspace_owner_id: "owner-a",
        role: "owner",
      };
    },
  }) as InMemoryAccountStore;

  const cache = new RemoteAuthCache(
    wrappedAccounts,
    wrappedStore,
    auth,
    () => new Date(nowMs),
    false,
    5000,
    5000,
  );
  const req = {
    headers: {
      cookie: "agent_pulse_session=ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmno01",
    },
  } as unknown as FastifyRequest;

  await cache.resolveActor(req);
  await cache.resolveActor(req);
  assert.equal(webCalls, 1);

  await cache.getRegisteredDevice("runner-1");
  await cache.getRegisteredDevice("runner-1");
  assert.equal(devCalls, 1);

  await cache.listDevices("owner-a");
  await cache.listDevices("owner-a");
  assert.equal(listCalls, 1);

  cache.invalidateSessions();
  cache.invalidateDevice("runner-1", "owner-a");
  await cache.resolveActor(req);
  await cache.getRegisteredDevice("runner-1");
  await cache.listDevices("owner-a");
  assert.equal(webCalls, 2);
  assert.equal(devCalls, 2);
  assert.equal(listCalls, 2);

  nowMs += 6000;
  await cache.resolveActor(req);
  assert.equal(webCalls, 3);

  const uncached = new RemoteAuthCache(
    wrappedAccounts,
    wrappedStore,
    auth,
    () => new Date(nowMs),
    false,
    0,
    0,
  );
  await uncached.resolveActor(req);
  await uncached.resolveActor(req);
  assert.equal(webCalls, 5);
});

test("RemoteAuthCache.resolveActor drops stale in-flight query results when invalidated concurrently", async () => {
  const nowMs = 10_000;
  const auth = new BearerTokenAuthenticator(
    "owner-a",
    "0123456789abcdef0123456789abcdef",
  );
  const store = new InMemoryGatewayStore();
  const accounts = new InMemoryAccountStore();
  let calls = 0;
  let releaseFirst!: () => void;
  const firstGate = new Promise<void>((resolve) => {
    releaseFirst = resolve;
  });
  let currentRole: "admin" | "member" = "admin";
  const wrappedAccounts = Object.assign(Object.create(accounts), {
    async findWebSession(): Promise<SessionIdentity | undefined> {
      calls += 1;
      const roleSnapshot = currentRole;
      if (calls === 1) {
        await firstGate;
      }
      return {
        actor_user_id: "user-b",
        workspace_owner_id: "owner-a",
        role: roleSnapshot,
      };
    },
  }) as InMemoryAccountStore;

  const cache = new RemoteAuthCache(
    wrappedAccounts,
    store,
    auth,
    () => new Date(nowMs),
    false,
    5_000,
    5_000,
  );
  const req = {
    headers: {
      cookie: "agent_pulse_session=ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmno01",
    },
  } as unknown as FastifyRequest;

  // Start an in-flight resolveActor while role is still "admin".
  const inFlight = cache.resolveActor(req);
  // Role is demoted and cache is invalidated before the in-flight DB query settles.
  currentRole = "member";
  cache.invalidateSessions();
  releaseFirst();
  await inFlight;

  // The stale in-flight result must not have been written back into the cache.
  const next = await cache.resolveActor(req);
  assert.equal(next.role, "member");
  assert.equal(calls, 2);

  // Subsequent lookup within TTL serves the fresh "member" role from cache.
  const cached = await cache.resolveActor(req);
  assert.equal(cached.role, "member");
  assert.equal(calls, 2);
});

test("RunnerInsightsCache serves RAM hits, invalidates summary memo on save, and SingleFlightCoalescer dedupes RPCs", async () => {
  const { dir, dbPath } = makeTempDb("agenthub-insights-ram-");
  try {
    const store = new RemoteContentStore(dbPath);
    const cache = store.insightsCache();

    const d1 = sampleUsageDigest(12);
    cache.save(
      "owner-a",
      "runner-1",
      "usage",
      "7d",
      d1,
      "2026-12-06T00:00:00.000Z",
    );
    const hit1 = cache.get("owner-a", "runner-1", "usage", "7d");
    assert.ok(hit1);
    assert.equal(hit1.sanitized_usage?.calls, 12);
    assert.equal(hit1.summary_usage?.calls, 12);
    const hit2 = cache.get("owner-a", "runner-1", "usage", "7d");
    assert.equal(hit2, hit1);

    const summaryResp = {
      ok: true as const,
      period: "7d" as const,
      runners: [],
      aggregate: d1,
    };
    cache.putSummaryMemo("owner-a", "7d", "runner-1:1", summaryResp, 100_000);
    assert.equal(
      cache.getSummaryMemo("owner-a", "7d", "runner-1:1", 50_000),
      summaryResp,
    );
    assert.equal(
      cache.getSummaryMemo("owner-a", "7d", "runner-1:1", 100_001),
      undefined,
    );
    cache.putSummaryMemo("owner-a", "7d", "runner-1:1", summaryResp, 200_000);
    cache.save(
      "owner-a",
      "runner-1",
      "usage",
      "7d",
      sampleUsageDigest(15),
      "2026-12-06T00:01:00.000Z",
    );
    assert.equal(
      cache.getSummaryMemo("owner-a", "7d", "runner-1:1", 150_000),
      undefined,
    );

    const sf = new SingleFlightCoalescer<number>();
    let runs = 0;
    const results = await Promise.all(
      Array.from({ length: 8 }, () =>
        sf.run("owner-a:runner-1:7d", async () => {
          runs += 1;
          await new Promise((r) => setTimeout(r, 15));
          return 42;
        }),
      ),
    );
    assert.equal(runs, 1);
    assert.deepEqual(results, Array(8).fill(42));
    store.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("superseded large history/snapshot rows collapse in ring + sqlite and compact on SSE", () => {
  const { dir, dbPath } = makeTempDb("agenthub-snapshot-collapse-");
  try {
    const store = new RemoteContentStore(dbPath);
    store.register("owner-a", "runner-1");
    const bigA = "A".repeat(40 * 1024);
    const bigB = "B".repeat(40 * 1024);
    const bigC = "C".repeat(40 * 1024);

    store.receive(
      "owner-a",
      "runner-1",
      1,
      snapshotEvent("hub-big", "e1", bigA),
    );
    store.receive(
      "owner-a",
      "runner-1",
      2,
      snapshotEvent("hub-big", "e2", bigB),
    );
    store.receive(
      "owner-a",
      "runner-1",
      3,
      snapshotEvent("hub-big", "e3", bigC),
    );

    // Hot ring page returns only the newest large snapshot.
    const ringPage = store.eventsRawJsonPage(
      "owner-a",
      0,
      "runner-1",
      "hub-big",
      100,
    );
    const ringParsed = JSON.parse(`[${ringPage.rawJson}]`) as Array<{
      cursor: number;
      payload: {
        event?: {
          event_id?: string;
          raw?: { params?: { items?: Array<{ text: string }> } };
        };
      };
    }>;
    assert.equal(ringParsed.length, 1);
    assert.equal(ringParsed[0]?.payload.event?.event_id, "e3");
    assert.equal(
      ringParsed[0]?.payload.event?.raw?.params?.items?.[0]?.text,
      bigC,
    );

    // Oversized snapshots on /v3/remote/stream SSE are compacted into lightweight notices.
    const sseFrames = store.streamFrames("owner-a", 0, 10);
    assert.equal(sseFrames.length, 3);
    for (const frame of sseFrames) {
      assert.ok(
        frame.sseFrame.length < 1024,
        `expected compact SSE frame, got ${frame.sseFrame.length}`,
      );
      assert.ok(frame.sseFrame.includes('"history/snapshot_updated"'));
      assert.ok(frame.sseFrame.includes('"hub-big"'));
    }

    store.close();

    // Cold reopen (SQLite query path) also collapses superseded large snapshots.
    const reopened = new RemoteContentStore(dbPath);
    const sqlPage = reopened.eventsRawJsonPage(
      "owner-a",
      0,
      "runner-1",
      "hub-big",
      100,
    );
    const sqlParsed = JSON.parse(`[${sqlPage.rawJson}]`) as Array<{
      payload: { event?: { event_id?: string } };
    }>;
    assert.equal(sqlParsed.length, 1);
    assert.equal(sqlParsed[0]?.payload.event?.event_id, "e3");
    reopened.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("SingleFlightCoalescer survives partial caller abort and only cancels upstream when all waiters abort", async () => {
  const coalescer = new SingleFlightCoalescer<string>();
  let upstreamAborted = false;
  let resolveWork!: (val: string) => void;

  const c1 = new AbortController();
  const c2 = new AbortController();

  const p1 = coalescer.run(
    "k1",
    (sharedSignal) =>
      new Promise<string>((resolve) => {
        sharedSignal.addEventListener("abort", () => {
          upstreamAborted = true;
        });
        resolveWork = resolve;
      }),
    c1.signal,
  );
  const p2 = coalescer.run(
    "k1",
    () => {
      assert.fail("should coalesce into existing flight");
    },
    c2.signal,
  );

  c1.abort();
  await assert.rejects(
    p1,
    (err: unknown) =>
      err instanceof RemoteStoreError && err.code === "client_disconnected",
  );
  assert.equal(upstreamAborted, false);

  resolveWork("ok-shared");
  assert.equal(await p2, "ok-shared");

  let secondUpstreamAborted = false;
  const c3 = new AbortController();
  const p3 = coalescer.run(
    "k2",
    (sharedSignal) =>
      new Promise<string>(() => {
        sharedSignal.addEventListener("abort", () => {
          secondUpstreamAborted = true;
        });
      }),
    c3.signal,
  );
  c3.abort();
  await assert.rejects(p3);
  assert.equal(secondUpstreamAborted, true);
});

test("RemoteContentStore dehydrates commandHistory cache on receipt, purges insightsCache on owner change, and evicts BoundedHelloCache by bytes", () => {
  const { dir, dbPath } = makeTempDb("agenthub-cache-evict-");
  try {
    const store = new RemoteContentStore(dbPath, { maxHelloCacheBytes: 2_048 });
    store.register("owner-a", "runner-1");

    const cmdWithAttachment: RemoteCommand = {
      client_cmd_id: "cmd-att-1",
      hub_session_id: "hub-1",
      host_generation: "gen-1",
      command: {
        action: "send_prompt",
        text: "Check image",
        attachments: [
          {
            name: "shot.png",
            media_type: "image/png",
            data: "QUJDREVGR0hJSktMTU5PUFFSU1RVVldYWVo=",
          },
        ],
      },
    };
    store.submit("owner-a", "runner-1", cmdWithAttachment);
    assert.equal(
      store.commandHistory("owner-a", "runner-1", "hub-1").length,
      1,
    );

    store.receive("owner-a", "runner-1", 1, {
      type: "receipt",
      receipt: {
        client_cmd_id: "cmd-att-1",
        hub_session_id: "hub-1",
        status: "accepted",
        code: null,
        result: { turn: { id: "t-1" } },
      },
    });
    const cachedAction = store.commandHistory("owner-a", "runner-1", "hub-1")[0]
      ?.command.command;
    assert.equal(cachedAction?.action, "send_prompt");
    if (cachedAction?.action === "send_prompt") {
      assert.equal(cachedAction.attachments?.[0]?.data, "");
    }

    const insights = store.insightsCache();
    insights.save(
      "owner-a",
      "runner-1",
      "usage",
      "7d",
      { period: "7d", calls: 3, tokens: 100, cost: 0.5 },
      "2026-12-08T00:00:00.000Z",
    );
    assert.ok(insights.get("owner-a", "runner-1", "usage", "7d"));

    store.register("owner-b", "runner-1");
    assert.equal(insights.get("owner-a", "runner-1", "usage", "7d"), undefined);
    assert.equal(
      store.insightsCache().get("owner-a", "runner-1", "usage", "7d"),
      undefined,
    );

    for (let i = 0; i < 6; i += 1) {
      const r = `dev_cache_${i}`;
      store.receive("owner-b", r, 1, {
        type: "ready",
        host_generation: "gen-cache",
        device_name: `host-${i}`,
        workspaces: [`ws-pad${i}-` + "0".repeat(16)],
        workspace_labels: {
          [`ws-pad${i}-` + "0".repeat(16)]: "L".repeat(150),
        },
        sessions: [],
      });
    }
    assert.ok(store.helloCacheStats().bytes <= 2_048);
    assert.ok(store.helloCacheStats().entries < 6);

    store.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("PATCH /v1/team/members/:userId immediately invalidates cached RemoteAuthCache roles", async () => {
  const { dir, dbPath } = makeTempDb("agenthub-role-cache-invalidation-");
  const now = new Date("2026-12-06T00:00:00.000Z");
  const accounts = new InMemoryAccountStore();
  const store = new InMemoryGatewayStore();
  const remoteContent = new RemoteContentStore(dbPath);
  const app = createGatewayApp({
    accounts,
    store,
    authenticator: new SessionAuthenticator(accounts),
    now: () => now,
    singleAdmin: false,
    remoteContent,
    remoteRoutes: {
      streamAuthRevalidateMs: 5_000,
    },
  });

  const cookieOf = (response: { headers: Record<string, unknown> }): string => {
    const value = response.headers["set-cookie"];
    if (typeof value !== "string") {
      assert.fail("response did not set a session cookie");
    }
    return value.split(";", 1)[0] ?? "";
  };

  try {
    const register = (email: string, displayName: string) =>
      app.inject({
        method: "POST",
        url: "/v1/auth/register",
        payload: {
          email,
          display_name: displayName,
          password: "correct horse battery staple",
        },
      });

    const ownerRes = await register("owner@example.com", "Owner");
    const adminRes = await register("admin@example.com", "Admin");
    assert.equal(ownerRes.statusCode, 201);
    assert.equal(adminRes.statusCode, 201);
    const ownerCookie = cookieOf(ownerRes);
    const adminCookie = cookieOf(adminRes);
    const ownerId = ownerRes.json().user.user_id as string;
    const adminId = adminRes.json().user.user_id as string;
    accounts.setSubscription(ownerId, { plan: "team", status: "active" });

    const inviteRes = await app.inject({
      method: "POST",
      url: "/v1/team/invitations",
      headers: { cookie: ownerCookie },
      payload: { email: "admin@example.com", role: "admin" },
    });
    assert.equal(inviteRes.statusCode, 201);
    const token = new URLSearchParams(
      (inviteRes.json().invitation_url as string).slice(1),
    ).get("token");
    assert.ok(token);

    const acceptRes = await app.inject({
      method: "POST",
      url: "/v1/team/invitations/accept",
      headers: { cookie: adminCookie },
      payload: { token },
    });
    assert.equal(acceptRes.statusCode, 200);

    const switchRes = await app.inject({
      method: "POST",
      url: "/v1/team/workspace",
      headers: { cookie: adminCookie },
      payload: { workspace_owner_id: ownerId },
    });
    assert.equal(switchRes.statusCode, 200);

    // 1. Admin populates RemoteAuthCache within the 5000ms TTL.
    const beforeDemotion = await app.inject({
      method: "GET",
      url: "/v3/remote/usage/summary",
      headers: { cookie: adminCookie },
    });
    assert.equal(beforeDemotion.statusCode, 200);

    // 2. Owner demotes admin to member.
    const demoteRes = await app.inject({
      method: "PATCH",
      url: `/v1/team/members/${adminId}`,
      headers: { cookie: ownerCookie },
      payload: { role: "member" },
    });
    assert.equal(demoteRes.statusCode, 200);

    // 3. Immediate request within TTL must be rejected with HTTP 403.
    const afterDemotion = await app.inject({
      method: "GET",
      url: "/v3/remote/usage/summary",
      headers: { cookie: adminCookie },
    });
    assert.equal(afterDemotion.statusCode, 403);

    // 4. Promoting back to admin also takes effect immediately without waiting for TTL.
    const promoteRes = await app.inject({
      method: "PATCH",
      url: `/v1/team/members/${adminId}`,
      headers: { cookie: ownerCookie },
      payload: { role: "admin" },
    });
    assert.equal(promoteRes.statusCode, 200);

    const afterPromotion = await app.inject({
      method: "GET",
      url: "/v3/remote/usage/summary",
      headers: { cookie: adminCookie },
    });
    assert.equal(afterPromotion.statusCode, 200);
  } finally {
    await app.close();
    remoteContent.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("syncPrivilegedBindingsInSqlite preloads privileged sets once and matches hub, native, chained, and non-privileged bindings", () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(`
      CREATE TABLE remote_sessions (
        owner TEXT NOT NULL,
        runner TEXT NOT NULL,
        hub TEXT NOT NULL,
        native TEXT NOT NULL,
        binding TEXT NOT NULL,
        composer TEXT,
        privileged INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY(runner, hub)
      );
      CREATE TABLE remote_privileged_sessions (
        owner TEXT NOT NULL,
        runner TEXT NOT NULL,
        hub TEXT NOT NULL,
        native TEXT,
        PRIMARY KEY(runner, hub)
      );
      CREATE INDEX remote_priv_native ON remote_privileged_sessions(owner, runner, native);
    `);

    const stmts = new Map<string, StatementSync>();
    let privSelectCount = 0;
    const stmt = (sql: string) => {
      if (
        sql.includes("SELECT") &&
        sql.includes("remote_privileged_sessions")
      ) {
        privSelectCount += 1;
      }
      let s = stmts.get(sql);
      if (!s) {
        s = db.prepare(sql);
        stmts.set(sql, s);
      }
      return s;
    };

    const makeBinding = (hub: string, native: string): RemoteBinding =>
      ({
        hub_session_id: hub,
        provider_session_id: native,
        workspace_path: "ws-demo-0123456789abcdef",
        host_generation: "gen-1",
        control_connected: true,
        execution_state: "idle",
        current_turn_id: null,
      }) as unknown as RemoteBinding;

    // Empty bindings array returns early without querying SQLite.
    syncPrivilegedBindingsInSqlite(stmt, "owner-a", "runner-1", []);
    assert.equal(privSelectCount, 0);

    // Runner with no privileged sessions exits after a single preload SELECT.
    writeBindingsInSqlite(db, stmt, "owner-a", "runner-1", [
      makeBinding("hub-unpriv-0", "prov-unpriv-0"),
    ]);
    assert.equal(privSelectCount, 1);

    // Seed privileged rows:
    // - hub-by-hub has NULL native (will match by hub_session_id and introduce prov-chain)
    // - hub-seed-native has prov-by-native (will match a new hub via provider_session_id)
    // - hub-empty-native has empty string native (must NOT match unrelated empty provider_session_id)
    // - hub-other-owner belongs to another owner (must NOT match owner-a)
    db.prepare(
      "INSERT INTO remote_privileged_sessions(owner, runner, hub, native) VALUES (?, ?, ?, ?)",
    ).run("owner-a", "runner-1", "hub-by-hub", null);
    db.prepare(
      "INSERT INTO remote_privileged_sessions(owner, runner, hub, native) VALUES (?, ?, ?, ?)",
    ).run("owner-a", "runner-1", "hub-seed-native", "prov-by-native");
    db.prepare(
      "INSERT INTO remote_privileged_sessions(owner, runner, hub, native) VALUES (?, ?, ?, ?)",
    ).run("owner-a", "runner-1", "hub-empty-native", "");
    db.prepare(
      "INSERT INTO remote_privileged_sessions(owner, runner, hub, native) VALUES (?, ?, ?, ?)",
    ).run("owner-b", "runner-1", "hub-other-owner", "prov-other-owner");

    privSelectCount = 0;
    const batch: RemoteBinding[] = [
      makeBinding("hub-by-hub", "prov-chain"),
      makeBinding("hub-chained-via-native", "prov-chain"),
      makeBinding("hub-via-native", "prov-by-native"),
      makeBinding("hub-nonpriv-1", "prov-nonpriv-1"),
      makeBinding("hub-nonpriv-empty-native", ""),
      makeBinding("hub-other-owner", "prov-other-owner"),
    ];
    writeBindingsInSqlite(db, stmt, "owner-a", "runner-1", batch);
    // Only one preload SELECT regardless of batch size.
    assert.equal(privSelectCount, 1);

    const sessionFlags = new Map<string, number>();
    for (const row of db
      .prepare(
        "SELECT hub, privileged FROM remote_sessions WHERE owner=? AND runner=?",
      )
      .all("owner-a", "runner-1") as Array<{
      hub: string;
      privileged: number;
    }>) {
      sessionFlags.set(row.hub, row.privileged);
    }

    assert.equal(sessionFlags.get("hub-by-hub"), 1);
    assert.equal(sessionFlags.get("hub-chained-via-native"), 1);
    assert.equal(sessionFlags.get("hub-via-native"), 1);
    assert.equal(sessionFlags.get("hub-nonpriv-1"), 0);
    assert.equal(sessionFlags.get("hub-nonpriv-empty-native"), 0);
    assert.equal(sessionFlags.get("hub-other-owner"), 0);

    const privMap = new Map<string, string | null>();
    for (const row of db
      .prepare(
        "SELECT hub, native FROM remote_privileged_sessions WHERE owner=? AND runner=?",
      )
      .all("owner-a", "runner-1") as Array<{
      hub: string;
      native: string | null;
    }>) {
      privMap.set(row.hub, row.native);
    }
    assert.equal(privMap.get("hub-by-hub"), "prov-chain");
    assert.equal(privMap.get("hub-chained-via-native"), "prov-chain");
    assert.equal(privMap.get("hub-via-native"), "prov-by-native");
    assert.equal(privMap.has("hub-nonpriv-1"), false);
    assert.equal(privMap.has("hub-nonpriv-empty-native"), false);
  } finally {
    db.close();
  }
});

test("syncPrivilegedBindingsInSqlite evicts replaced native identities on rebind and preserves shared native refcounts", () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(`
      CREATE TABLE remote_sessions (
        owner TEXT NOT NULL,
        runner TEXT NOT NULL,
        hub TEXT NOT NULL,
        native TEXT NOT NULL,
        binding TEXT NOT NULL,
        composer TEXT,
        privileged INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY(runner, hub)
      );
      CREATE TABLE remote_privileged_sessions (
        owner TEXT NOT NULL,
        runner TEXT NOT NULL,
        hub TEXT NOT NULL,
        native TEXT,
        PRIMARY KEY(runner, hub)
      );
      CREATE INDEX remote_priv_native ON remote_privileged_sessions(owner, runner, native);
    `);

    const stmts = new Map<string, StatementSync>();
    let privSelectCount = 0;
    const stmt = (sql: string) => {
      if (
        sql.includes("SELECT") &&
        sql.includes("remote_privileged_sessions")
      ) {
        privSelectCount += 1;
      }
      let s = stmts.get(sql);
      if (!s) {
        s = db.prepare(sql);
        stmts.set(sql, s);
      }
      return s;
    };

    const makeBinding = (hub: string, native: string): RemoteBinding =>
      ({
        hub_session_id: hub,
        provider_session_id: native,
        workspace_path: "ws-demo-0123456789abcdef",
        host_generation: "gen-1",
        control_connected: true,
        execution_state: "idle",
        current_turn_id: null,
      }) as unknown as RemoteBinding;

    // Seed privileged sessions:
    // - hub-solo holds unique native "claude_old"
    // - hub-shared-a and hub-shared-b share native "codex_shared" (refcount = 2)
    const insertPriv = db.prepare(
      "INSERT INTO remote_privileged_sessions(owner, runner, hub, native) VALUES (?, ?, ?, ?)",
    );
    insertPriv.run("owner-a", "runner-1", "hub-solo", "claude_old");
    insertPriv.run("owner-a", "runner-1", "hub-shared-a", "codex_shared");
    insertPriv.run("owner-a", "runner-1", "hub-shared-b", "codex_shared");

    const batch: RemoteBinding[] = [
      // 1. hub-solo rebinds claude_old -> claude_new (claude_old refcount drops 1 -> 0)
      makeBinding("hub-solo", "claude_new"),
      // 2. Later binding with replaced claude_old must NOT become privileged
      makeBinding("hub-after-solo-rebind", "claude_old"),
      // 3. Later binding with newly assigned claude_new MUST become privileged
      makeBinding("hub-follows-solo-new", "claude_new"),
      // 4. hub-shared-a rebinds codex_shared -> codex_a_new (codex_shared refcount drops 2 -> 1)
      makeBinding("hub-shared-a", "codex_a_new"),
      // 5. codex_shared is still held by hub-shared-b, so this binding MUST become privileged (refcount 1 -> 2)
      makeBinding("hub-joins-shared", "codex_shared"),
      // 6. Both remaining holders rebind away (codex_shared refcount drops 2 -> 1 -> 0)
      makeBinding("hub-shared-b", "codex_b_new"),
      makeBinding("hub-joins-shared", "codex_c_new"),
      // 7. Now codex_shared has 0 references; a subsequent binding must NOT become privileged
      makeBinding("hub-after-shared-drained", "codex_shared"),
    ];

    // Write distinct sessions first, then invoke syncPrivilegedBindingsInSqlite directly
    // so we also verify multi-step rebinds for the same hub within one batch.
    writeBindingsInSqlite(db, stmt, "owner-a", "runner-1", [
      makeBinding("hub-solo", "claude_new"),
      makeBinding("hub-after-solo-rebind", "claude_old"),
      makeBinding("hub-follows-solo-new", "claude_new"),
      makeBinding("hub-shared-a", "codex_a_new"),
      makeBinding("hub-shared-b", "codex_b_new"),
      makeBinding("hub-joins-shared", "codex_c_new"),
      makeBinding("hub-after-shared-drained", "codex_shared"),
    ]);

    // Reset session flags and privileged rows to run the exact ordered sequence via syncPrivilegedBindingsInSqlite.
    db.exec(
      "UPDATE remote_sessions SET privileged=0; DELETE FROM remote_privileged_sessions;",
    );
    insertPriv.run("owner-a", "runner-1", "hub-solo", "claude_old");
    insertPriv.run("owner-a", "runner-1", "hub-shared-a", "codex_shared");
    insertPriv.run("owner-a", "runner-1", "hub-shared-b", "codex_shared");

    privSelectCount = 0;
    syncPrivilegedBindingsInSqlite(stmt, "owner-a", "runner-1", batch);
    assert.equal(privSelectCount, 1);

    const flags = new Map<string, number>();
    for (const row of db
      .prepare(
        "SELECT hub, privileged FROM remote_sessions WHERE owner=? AND runner=?",
      )
      .all("owner-a", "runner-1") as Array<{
      hub: string;
      privileged: number;
    }>) {
      flags.set(row.hub, row.privileged);
    }

    assert.equal(flags.get("hub-solo"), 1);
    assert.equal(flags.get("hub-after-solo-rebind"), 0);
    assert.equal(flags.get("hub-follows-solo-new"), 1);
    assert.equal(flags.get("hub-shared-a"), 1);
    assert.equal(flags.get("hub-shared-b"), 1);
    assert.equal(flags.get("hub-joins-shared"), 1);
    assert.equal(flags.get("hub-after-shared-drained"), 0);
  } finally {
    db.close();
  }
});

test("RemoteContentStore ready batch same-provider rebind does not misclassify later binding using replaced native ID", () => {
  const { dir, dbPath } = makeTempDb("agenthub-rebind-priv-");
  try {
    const store = new RemoteContentStore(dbPath);
    store.register("owner-a", "runner-1");

    const makeBinding = (hub: string, native: string) => ({
      hub_session_id: hub,
      provider_session_id: native,
      workspace_path: "ws-demo-0123456789abcdef",
      host_generation: "gen-1",
      control_connected: true,
      execution_state: "idle",
      current_turn_id: null,
    });

    // Submit a privileged command for hub-priv, then bind it to claude_old.
    store.submit(
      "owner-a",
      "runner-1",
      sampleConnectCommand("cmd-1", "hub-priv"),
    );
    store.receive("owner-a", "runner-1", 1, {
      type: "ready",
      host_generation: "gen-1",
      workspaces: ["ws-demo-0123456789abcdef"],
      sessions: [makeBinding("hub-priv", "claude_old")],
    });

    // Next ready batch performs an allowed same-provider rebind (claude_old -> claude_new)
    // and introduces a separate non-privileged session bound to the replaced claude_old.
    store.receive("owner-a", "runner-1", 2, {
      type: "ready",
      host_generation: "gen-1",
      workspaces: ["ws-demo-0123456789abcdef"],
      sessions: [
        makeBinding("hub-priv", "claude_new"),
        makeBinding("hub-other", "claude_old"),
      ],
    });

    assert.equal(
      store.isPrivilegedSession(
        "owner-a",
        "runner-1",
        "hub-priv",
        "claude_new",
      ),
      true,
    );
    assert.equal(
      store.isPrivilegedSession(
        "owner-a",
        "runner-1",
        "hub-other",
        "claude_old",
      ),
      false,
    );
    store.close();

    // Verify exact persisted remote_sessions.privileged flags in SQLite.
    const db = new DatabaseSync(dbPath);
    try {
      const flags = new Map<string, number>();
      for (const row of db
        .prepare(
          "SELECT hub, privileged FROM remote_sessions WHERE owner=? AND runner=?",
        )
        .all("owner-a", "runner-1") as Array<{
        hub: string;
        privileged: number;
      }>) {
        flags.set(row.hub, row.privileged);
      }
      assert.equal(flags.get("hub-priv"), 1);
      assert.equal(flags.get("hub-other"), 0);
    } finally {
      db.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("RemoteContentStore omits redundant remote_events indexes on fresh DB and drops them on migrated DB", () => {
  const { dir, dbPath } = makeTempDb("agenthub-drop-indexes-");
  try {
    const freshStore = new RemoteContentStore(dbPath);
    freshStore.close();

    const listEventIndexes = (path: string): Set<string> => {
      const db = new DatabaseSync(path);
      try {
        const rows = db
          .prepare("PRAGMA index_list(remote_events)")
          .all() as Array<{ name: string }>;
        return new Set(rows.map((row) => String(row.name)));
      } finally {
        db.close();
      }
    };

    const freshIndexes = listEventIndexes(dbPath);
    assert.equal(freshIndexes.has("remote_event_session"), false);
    assert.equal(freshIndexes.has("remote_event_runner_id"), false);
    assert.equal(freshIndexes.has("remote_event_owner"), true);
    assert.equal(freshIndexes.has("remote_event_owner_runner_id"), true);
    assert.equal(freshIndexes.has("remote_event_owner_runner_hub_id"), true);
    assert.equal(freshIndexes.has("remote_event_runner_bytes"), true);

    // Simulate a legacy DB that still carries the 2 redundant indexes.
    const legacyDb = new DatabaseSync(dbPath);
    try {
      legacyDb.exec(`
        CREATE INDEX IF NOT EXISTS remote_event_session ON remote_events(owner,runner,hub,id);
        CREATE INDEX IF NOT EXISTS remote_event_runner_id ON remote_events(runner,id);
      `);
    } finally {
      legacyDb.close();
    }
    const beforeMigration = listEventIndexes(dbPath);
    assert.equal(beforeMigration.has("remote_event_session"), true);
    assert.equal(beforeMigration.has("remote_event_runner_id"), true);

    const migratedStore = new RemoteContentStore(dbPath);
    migratedStore.close();

    const afterMigration = listEventIndexes(dbPath);
    assert.equal(afterMigration.has("remote_event_session"), false);
    assert.equal(afterMigration.has("remote_event_runner_id"), false);
    assert.equal(afterMigration.has("remote_event_runner_bytes"), true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("RemoteContentStore.receiveBatch commits burst in one transaction, tracks hello mutations, handles sequence_pruned, and rolls back mid-batch errors", () => {
  const { dir, dbPath } = makeTempDb("agenthub-receive-batch-");
  try {
    const store = new RemoteContentStore(dbPath, {
      eventRetention: 2000,
      eventRetentionBytes: 4096,
    });
    const owner = "owner-a";
    const runner = "dev_" + "b".repeat(32);
    store.register(owner, runner);

    let notifyCount = 0;
    store.onChange(() => {
      notifyCount += 1;
    });
    let txCount = 0;
    const storeInternals = store as unknown as {
      transaction: <T>(work: () => T) => T;
    };
    const origTransaction = storeInternals.transaction.bind(store);
    storeInternals.transaction = <T>(work: () => T): T => {
      txCount += 1;
      return origTransaction(work);
    };

    const approvalId = `approval-${"a".repeat(64)}`;
    const batchResults = store.receiveBatch(
      owner,
      runner,
      [
        {
          seq: 1,
          payload: {
            type: "ready",
            host_generation: "gen-1",
            device_name: "Batch-Host",
            workspaces: ["ws-demo-0123456789abcdef"],
            sessions: [],
            pending_approvals: [],
          },
        },
        {
          seq: 2,
          payload: {
            type: "event",
            event: {
              event_id: "ev-approval-req",
              host_generation: "gen-1",
              hub_session_id: "hub-1",
              provider_session_id: "prov-1",
              kind: "approval_requested",
              binding: null,
              approval_id: approvalId,
              approval: {
                approval_id: approvalId,
                hub_session_id: "hub-1",
                host_generation: "gen-1",
                turn_id: "turn-1",
                can_approve: true,
                can_decline: true,
              },
            },
          },
        },
        {
          seq: 3,
          payload: {
            type: "event",
            event: {
              event_id: "ev-approval-res",
              host_generation: "gen-1",
              hub_session_id: "hub-1",
              provider_session_id: "prov-1",
              kind: "approval_resolved",
              binding: null,
              approval_id: approvalId,
            },
          },
        },
        {
          seq: 4,
          payload: snapshotEvent("hub-1", "ev-snap-4", "hello batch"),
        },
      ],
      "gen-1",
    );

    assert.deepEqual(batchResults, [
      { ackSeq: 1, committed: true },
      { ackSeq: 2, committed: true },
      { ackSeq: 3, committed: true },
      { ackSeq: 4, committed: true },
    ]);
    // Single SQLite transaction and single onChange notification for the entire batch.
    assert.equal(txCount, 1);
    assert.equal(notifyCount, 1);
    assert.equal(store.watermarks(runner).received, 4);
    assert.equal(store.runnerDeviceName(owner, runner), "Batch-Host");
    // Chained ready -> approval_requested -> approval_resolved within one batch
    // must leave pending_approvals empty in cached runnerHello.
    const hello = store.runnerHello(owner, runner);
    assert.deepEqual(hello?.pending_approvals, []);
    assert.equal(store.events(owner, 0, runner).length, 4);

    const workspace = "ws-extra-0123456789abcdef";
    store.registerAuthorizedWorkspace(owner, runner, "gen-3", workspace);
    const ready = (generation: string) => ({
      type: "ready",
      host_generation: generation,
      workspaces: [],
      sessions: [],
      pending_approvals: [],
    });
    assert.throws(
      () =>
        store.receiveBatch(owner, runner, [
          { seq: 5, payload: ready("gen-2") },
          { seq: 6, payload: { type: "event", event: { bad: true } } },
        ]),
      /invalid_event/u,
    );

    // Mid-batch validation error must roll back all earlier frames in the batch.
    assert.throws(
      () =>
        store.receiveBatch(
          owner,
          runner,
          [
            { seq: 5, payload: snapshotEvent("hub-1", "ev-snap-5", "ok") },
            { seq: 6, payload: { type: "event", event: { bad: true } } },
          ],
          "gen-1",
        ),
      /invalid_event/u,
    );
    assert.equal(store.watermarks(runner).received, 4);
    assert.equal(store.events(owner, 0, runner).length, 4);

    // Mid-batch sequence_gap and sequence_conflict also roll back the entire batch.
    assert.throws(
      () =>
        store.receiveBatch(
          owner,
          runner,
          [
            { seq: 5, payload: snapshotEvent("hub-1", "ev-snap-5", "ok") },
            { seq: 7, payload: snapshotEvent("hub-1", "ev-snap-7", "gap") },
          ],
          "gen-1",
        ),
      /sequence_gap/u,
    );
    assert.equal(store.watermarks(runner).received, 4);

    assert.throws(
      () =>
        store.receiveBatch(
          owner,
          runner,
          [
            { seq: 5, payload: snapshotEvent("hub-1", "ev-snap-5", "ok") },
            { seq: 4, payload: snapshotEvent("hub-1", "ev-conflict", "diff") },
          ],
          "gen-1",
        ),
      /sequence_conflict/u,
    );
    assert.equal(store.watermarks(runner).received, 4);

    // Push enough large snapshots in one batch to trigger byte-retention pruning of seq 1.
    const bigText = "z".repeat(700);
    const pruneFrames = Array.from({ length: 12 }, (_, idx) => ({
      seq: 5 + idx,
      payload: snapshotEvent("hub-1", `ev-big-${5 + idx}`, bigText),
    }));
    const pruneResults = store.receiveBatch(
      owner,
      runner,
      pruneFrames,
      "gen-1",
    );
    assert.equal(pruneResults.length, 12);
    assert.equal(store.watermarks(runner).received, 16);

    // seq 1 is now pruned; receiving [seq 17 (valid), seq 1 (pruned), seq 18 (valid)]
    // must NOT roll back seq 17 and must return current received watermark with committed=false for seq 1.
    const mixedPruned = store.receiveBatch(
      owner,
      runner,
      [
        { seq: 17, payload: snapshotEvent("hub-1", "ev-17", "after-prune") },
        { seq: 1, payload: { type: "host_lost", host_generation: "gen-1" } },
        { seq: 18, payload: snapshotEvent("hub-1", "ev-18", "still-valid") },
      ],
      "gen-1",
    );
    assert.deepEqual(mixedPruned, [
      { ackSeq: 17, committed: true },
      { ackSeq: 17, committed: false },
      { ackSeq: 18, committed: true },
    ]);
    assert.equal(store.watermarks(runner).received, 18);
    store.receive(owner, runner, 19, ready("gen-3"));
    assert.equal(
      store.workspaceStatus(owner, runner, "gen-3", workspace),
      "ready",
    );

    store.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("/v3/remote/ws coalesces queued data frames when deviceRevalidateMs > 0, preserves order, and enforces single-frame revalidation when deviceRevalidateMs <= 0", async () => {
  const runWsScenario = async (deviceRevalidateMs: number) => {
    const { dir, dbPath } = makeTempDb("agenthub-ws-batch-");
    const runnerId = "dev_" + "c".repeat(32);
    const { publicKey, privateKey } = generateKeyPairSync("ed25519");
    const pubHex = publicKey
      .export({ format: "der", type: "spki" })
      .subarray(-32)
      .toString("hex");
    const baseStore = new InMemoryGatewayStore();
    await baseStore.registerDevice("owner-a", runnerId, pubHex);
    let deviceLookups = 0;
    const store = Object.assign(Object.create(baseStore), {
      async getRegisteredDevice(id: string) {
        deviceLookups += 1;
        return baseStore.getRegisteredDevice(id);
      },
    }) as InMemoryGatewayStore;

    const content = new RemoteContentStore(dbPath);
    const batchSizes: number[] = [];
    const origReceiveBatch = content.receiveBatch.bind(content);
    content.receiveBatch = (owner, runner, frames, activeGeneration) => {
      batchSizes.push(frames.length);
      return origReceiveBatch(owner, runner, frames, activeGeneration);
    };

    const app = createGatewayApp({
      store,
      authenticator: new BearerTokenAuthenticator(
        "owner-a",
        "0123456789abcdef0123456789abcdef",
      ),
      remoteContent: content,
      remoteRoutes: { deviceRevalidateMs },
    });

    try {
      const address = await app.listen({ port: 0, host: "127.0.0.1" });
      const ws = new WebSocket(
        address.replace("http:", "ws:") + "/v3/remote/ws",
      );
      const received: Record<string, unknown>[] = [];
      ws.on("message", (data) => {
        received.push(JSON.parse(data.toString()) as Record<string, unknown>);
      });
      const waitFor = async (
        predicate: (items: Record<string, unknown>[]) => boolean,
      ) => {
        for (let i = 0; i < 400; i += 1) {
          if (predicate(received)) return;
          await new Promise((r) => setTimeout(r, 10));
        }
        assert.fail("timed out waiting for WebSocket frames");
      };

      await waitFor((items) => items.some((f) => f.type === "challenge"));
      const challenge = received.find((f) => f.type === "challenge")!;
      const signed = Buffer.from(
        `agenthub.remote.v3\n${runnerId}\n${String(challenge.nonce)}\ngen-1\n0`,
      );
      ws.send(
        JSON.stringify({
          type: "hello",
          runner_id: runnerId,
          host_generation: "gen-1",
          received_command_seq: 0,
          signature: sign(null, signed, privateKey).toString("hex"),
          capabilities: [],
        }),
      );
      await waitFor((items) => items.some((f) => f.type === "hello_ack"));
      received.length = 0;
      deviceLookups = 0;

      // Send a burst of 12 data frames followed by a heartbeat and 4 more data frames.
      for (let seq = 1; seq <= 12; seq += 1) {
        ws.send(
          JSON.stringify({
            type: "data",
            seq,
            payload: snapshotEvent("hub-ws", `ev-${seq}`, `msg-${seq}`),
          }),
        );
      }
      ws.send(JSON.stringify({ type: "heartbeat" }));
      for (let seq = 13; seq <= 16; seq += 1) {
        ws.send(
          JSON.stringify({
            type: "data",
            seq,
            payload: snapshotEvent("hub-ws", `ev-${seq}`, `msg-${seq}`),
          }),
        );
      }

      await waitFor(
        (items) =>
          items.filter((f) => f.type === "ack").length === 16 &&
          items.some((f) => f.type === "heartbeat_ack"),
      );

      // Verify strict ordering: acks 1..12 precede heartbeat_ack, which precedes acks 13..16.
      const typesAndSeqs = received.map((f) =>
        f.type === "ack" ? `ack:${String(f.seq)}` : String(f.type),
      );
      assert.deepEqual(typesAndSeqs, [
        ...Array.from({ length: 12 }, (_, i) => `ack:${i + 1}`),
        "heartbeat_ack",
        ...Array.from({ length: 4 }, (_, i) => `ack:${i + 13}`),
      ]);
      assert.equal(content.watermarks(runnerId).received, 16);
      assert.equal(content.events("owner-a", 0, runnerId).length, 16);

      // Send a mid-batch invalid_event error and verify error frame + socket close.
      const closedPromise = new Promise<void>((resolve) =>
        ws.once("close", () => resolve()),
      );
      ws.send(
        JSON.stringify({
          type: "data",
          seq: 17,
          payload: snapshotEvent("hub-ws", "ev-17", "ok"),
        }),
      );
      ws.send(
        JSON.stringify({
          type: "data",
          seq: 18,
          payload: { type: "event", event: { invalid: true } },
        }),
      );
      await closedPromise;
      const errFrame = received.find((f) => f.type === "error");
      assert.equal(errFrame?.code, "invalid_event");

      return { batchSizes, deviceLookups };
    } finally {
      await app.close();
      content.close();
      rmSync(dir, { recursive: true, force: true });
    }
  };

  // With deviceRevalidateMs > 0, queued frames coalesce into batches (at least one batch > 1).
  const batched = await runWsScenario(5_000);
  assert.ok(
    batched.batchSizes.some((size) => size > 1),
    `expected coalesced batch size > 1, got ${JSON.stringify(batched.batchSizes)}`,
  );

  // With deviceRevalidateMs <= 0, every frame is processed with batch size 1 and revalidates device.
  const unbatched = await runWsScenario(0);
  assert.ok(
    unbatched.batchSizes.every((size) => size === 1),
    `expected all batch sizes === 1 when deviceRevalidateMs=0, got ${JSON.stringify(unbatched.batchSizes)}`,
  );
  assert.ok(
    unbatched.deviceLookups >= 17,
    `expected per-frame device revalidation, got ${unbatched.deviceLookups}`,
  );
});
