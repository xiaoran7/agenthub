import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import type { FastifyRequest } from "fastify";
import type { RemoteCommand, RemoteUsageDigest } from "@agent-pulse/contracts";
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
