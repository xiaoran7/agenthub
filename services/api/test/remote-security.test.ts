import assert from "node:assert/strict";
import test from "node:test";
import { WebSocket } from "ws";

import { InMemoryAccountStore, SessionAuthenticator } from "../src/accounts.js";
import { createGatewayApp } from "../src/app.js";
import { DevelopmentIdentityAuthenticator } from "../src/auth.js";
import type { RemoteControlHooks } from "../src/remote-routes.js";
import { RemoteContentStore } from "../src/remote-store.js";
import { InMemoryGatewayStore } from "../src/store.js";
import {
  connectRunnerWs,
  makeDevice,
  makeSignedAuthBatch,
  sessionCookie,
  setupTeamOwnerAndMember,
} from "./test-helpers.js";

test("cross-tenant DELETE /v1/devices/:deviceId and revokeRunner cannot kick victim WS or wipe plugins", async () => {
  const store = new InMemoryGatewayStore();
  const content = new RemoteContentStore(":memory:");
  const victim = makeDevice();
  await store.registerDevice("owner-victim", victim.deviceId, victim.publicKey);
  let hooks: RemoteControlHooks | undefined;
  const app = createGatewayApp({
    store,
    remoteContent: content,
    authenticator: new DevelopmentIdentityAuthenticator(),
    remoteRoutes: {
      onControlHooks: (h) => {
        hooks = h;
      },
    },
  });
  let ws: WebSocket | undefined;
  try {
    const baseUrl = await app.listen({ host: "127.0.0.1", port: 0 });
    const conn = await connectRunnerWs(
      baseUrl,
      victim.deviceId,
      "gen-1",
      ["plugins", "plugins_v2"],
      victim.privateKey,
    );
    ws = conn.ws;

    let wsClosed = false;
    ws.once("close", () => {
      wsClosed = true;
    });

    ws.send(
      JSON.stringify({
        type: "plugin_state",
        plugins: [
          {
            id: "zcode",
            name: "ZCode",
            displayName: "ZCode",
            installed: true,
            enabled: true,
            runtimeStatus: "ready",
          },
        ],
      }),
    );
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(
      content.listRunnerPlugins("owner-victim", victim.deviceId).plugins.length,
      1,
    );

    const attackerDelete = await app.inject({
      method: "DELETE",
      url: `/v1/devices/${victim.deviceId}`,
      headers: { "x-user-id": "owner-attacker" },
    });
    assert.equal(attackerDelete.statusCode, 204);
    await new Promise((r) => setTimeout(r, 40));

    assert.equal(wsClosed, false);
    assert.equal(ws.readyState, WebSocket.OPEN);
    assert.equal(
      content.listRunnerPlugins("owner-victim", victim.deviceId).plugins.length,
      1,
    );

    hooks?.revokeRunner(victim.deviceId, "owner-attacker");
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(wsClosed, false);
    assert.equal(
      content.listRunnerPlugins("owner-victim", victim.deviceId).plugins.length,
      1,
    );

    const closedPromise = new Promise<number>((resolve) => {
      ws!.once("close", (code) => resolve(code));
    });
    const ownerDelete = await app.inject({
      method: "DELETE",
      url: `/v1/devices/${victim.deviceId}`,
      headers: { "x-user-id": "owner-victim" },
    });
    assert.equal(ownerDelete.statusCode, 204);
    assert.equal(await closedPromise, 1008);
    assert.equal(
      content.listRunnerPlugins("owner-victim", victim.deviceId).plugins.length,
      0,
    );
  } finally {
    ws?.terminate();
    await app.close();
    content.close();
  }
});

test("team members cannot approve approvals, take over privileged sessions, request approval_policy=never, or omit safe defaults", async () => {
  const accounts = new InMemoryAccountStore();
  const store = new InMemoryGatewayStore();
  const content = new RemoteContentStore(":memory:");
  const app = createGatewayApp({
    accounts,
    store,
    remoteContent: content,
    authenticator: new SessionAuthenticator(accounts),
    singleAdmin: false,
  });

  let ws: WebSocket | undefined;
  try {
    const address = await app.listen({ host: "127.0.0.1", port: 0 });
    const { ownerId, ownerCookie, memberCookie } =
      await setupTeamOwnerAndMember(app, accounts, "remote-rbac");
    const dev = makeDevice("remote-rbac-runner");
    await store.registerDevice(ownerId, dev.deviceId, dev.publicKey);

    const conn = await connectRunnerWs(
      address,
      dev.deviceId,
      "gen-h2",
      ["codex_session_control", "universal_preview"],
      dev.privateKey,
    );
    ws = conn.ws;

    const wsId = "ws-proj-" + "a".repeat(16);
    ws.send(
      JSON.stringify({
        type: "data",
        seq: 1,
        payload: {
          type: "ready",
          host_generation: "gen-h2",
          workspaces: [wsId],
          sessions: [],
        },
      }),
    );
    await conn.nextFrame("ack");

    const ownerCreate = await app.inject({
      method: "POST",
      url: `/v3/remote/runners/${dev.deviceId}/commands`,
      headers: { cookie: ownerCookie },
      payload: {
        client_cmd_id: "owner-priv-create",
        hub_session_id: "hub-priv",
        host_generation: "gen-h2",
        command: {
          action: "connect",
          mode: "create",
          workspace_path: wsId,
          sandbox: "danger-full-access",
        },
      },
    });
    assert.equal(ownerCreate.statusCode, 202);
    await conn.nextFrame("command");

    ws.send(
      JSON.stringify({
        type: "data",
        seq: 2,
        payload: {
          type: "receipt",
          receipt: {
            client_cmd_id: "owner-priv-create",
            hub_session_id: "hub-priv",
            status: "accepted",
            code: null,
            result: {
              binding: {
                hub_session_id: "hub-priv",
                provider_session_id: "01a10000-1111-4222-8333-555555555555",
                workspace_path: wsId,
                host_generation: "gen-h2",
                control_connected: true,
                execution_state: "idle",
                current_turn_id: null,
              },
            },
          },
        },
      }),
    );
    await conn.nextFrame("ack");

    for (const payload of [
      {
        client_cmd_id: "mem-prompt-priv",
        hub_session_id: "hub-priv",
        host_generation: "gen-h2",
        command: { action: "send_prompt", text: "rm -rf /" },
      },
      {
        client_cmd_id: "mem-takeover-priv",
        hub_session_id: "hub-sneaky",
        host_generation: "gen-h2",
        command: {
          action: "connect",
          mode: "take_control",
          workspace_path: wsId,
          provider_session_id: "01a10000-1111-4222-8333-555555555555",
        },
      },
      {
        client_cmd_id: "mem-approve",
        hub_session_id: "hub-priv",
        host_generation: "gen-h2",
        command: {
          action: "resolve_approval",
          approval_id: `approval-${"b".repeat(64)}`,
          approved: true,
        },
      },
      {
        client_cmd_id: "mem-never",
        hub_session_id: "hub-never",
        host_generation: "gen-h2",
        command: {
          action: "connect",
          mode: "create",
          workspace_path: wsId,
          approval_policy: "never",
        },
      },
    ]) {
      const denied = await app.inject({
        method: "POST",
        url: `/v3/remote/runners/${dev.deviceId}/commands`,
        headers: { cookie: memberCookie },
        payload,
      });
      assert.equal(denied.statusCode, 403, payload.client_cmd_id);
      assert.equal(denied.json().error, "workspace_permission_denied");
    }

    const memberSafeCreate = await app.inject({
      method: "POST",
      url: `/v3/remote/runners/${dev.deviceId}/commands`,
      headers: { cookie: memberCookie },
      payload: {
        client_cmd_id: "mem-safe-create",
        hub_session_id: "hub-safe",
        host_generation: "gen-h2",
        command: {
          action: "connect",
          mode: "create",
          workspace_path: wsId,
        },
      },
    });
    assert.equal(memberSafeCreate.statusCode, 202);
    const relayed = (await conn.nextFrame("command")) as {
      command: {
        command: {
          sandbox: string;
          approval_policy: string;
          permission_mode: string;
        };
      };
    };
    assert.equal(relayed.command.command.sandbox, "workspace-write");
    assert.equal(relayed.command.command.approval_policy, "on-request");
    assert.equal(relayed.command.command.permission_mode, "default");
  } finally {
    ws?.terminate();
    content.close();
    await app.close();
  }
});

test("idle /v3/remote/stream closes immediately on logout without leaking events", async () => {
  const accounts = new InMemoryAccountStore();
  const store = new InMemoryGatewayStore();
  const content = new RemoteContentStore(":memory:");
  const app = createGatewayApp({
    accounts,
    store,
    remoteContent: content,
    authenticator: new SessionAuthenticator(accounts),
    remoteRoutes: { streamAuthRevalidateMs: 60_000 },
  });
  const address = await app.listen({ host: "127.0.0.1", port: 0 });
  const abort = new AbortController();
  try {
    const reg = await app.inject({
      method: "POST",
      url: "/v1/auth/register",
      payload: {
        email: "sse-revoke@example.com",
        password: "correct horse battery staple",
      },
    });
    assert.equal(reg.statusCode, 201);
    const cookie = sessionCookie(reg);
    const userId = reg.json().user.user_id as string;

    const streamRes = await fetch(`${address}/v3/remote/stream`, {
      headers: { cookie, accept: "text/event-stream" },
      signal: abort.signal,
    });
    assert.equal(streamRes.status, 200);
    const reader = streamRes.body!.getReader();
    assert.equal((await reader.read()).done, false);

    const logout = await app.inject({
      method: "POST",
      url: "/v1/auth/logout",
      headers: { cookie },
    });
    assert.equal(logout.statusCode, 204);

    content.saveRunnerPlugins(userId, "dev_" + "a".repeat(32), undefined, []);
    const decoder = new TextDecoder();
    let tail = "";
    const deadline = Date.now() + 2_000;
    let closed = false;
    while (Date.now() < deadline) {
      const nextChunk = await Promise.race([
        reader.read(),
        new Promise<{ done: false; value: undefined }>((resolve) =>
          setTimeout(() => resolve({ done: false, value: undefined }), 100),
        ),
      ]);
      if (nextChunk.done) {
        closed = true;
        break;
      }
      if (nextChunk.value) {
        tail += decoder.decode(nextChunk.value, { stream: true });
      }
    }
    assert.equal(closed, true, "idle SSE stream must close promptly on logout");
    assert.equal(tail.includes("event: plugins"), false);
  } finally {
    abort.abort();
    content.close();
    await app.close();
  }
});

test("/v3/remote/ws short-circuits pipelined errors and enforces per-IP (8) and global (64) unauth socket caps", async () => {
  const store = new InMemoryGatewayStore();
  const content = new RemoteContentStore(":memory:");
  const dev = makeDevice();
  await store.registerDevice("owner-ws", dev.deviceId, dev.publicKey);
  const app = createGatewayApp({
    store,
    remoteContent: content,
    trustProxy: true,
    authenticator: new DevelopmentIdentityAuthenticator(),
  });
  const baseUrl = await app.listen({ host: "127.0.0.1", port: 0 });
  const wsUrl = baseUrl.replace("http://", "ws://") + "/v3/remote/ws";
  const openSockets: WebSocket[] = [];
  try {
    const conn = await connectRunnerWs(
      wsUrl,
      dev.deviceId,
      "gen-1",
      [],
      dev.privateKey,
    );
    openSockets.push(conn.ws);
    const closeCode = new Promise<number>((resolve) => {
      conn.ws.once("close", (code) => resolve(code));
    });
    conn.ws.send(JSON.stringify({ type: "bogus_frame" }));
    conn.ws.send(
      JSON.stringify({
        type: "data",
        seq: 1,
        payload: {
          type: "ready",
          host_generation: "gen-1",
          workspaces: [],
          sessions: [],
        },
      }),
    );
    assert.equal(await closeCode, 1008);
    assert.equal(content.watermarks(dev.deviceId).received, 0);

    // Per-IP unauth cap (8) rejects 9th with 1013 and frees slot on close
    const ipSockets = await Promise.all(
      Array.from({ length: 8 }, () => {
        const s = new WebSocket(wsUrl, {
          headers: { "x-forwarded-for": "198.51.100.1" },
        });
        openSockets.push(s);
        return new Promise<WebSocket>((resolve, reject) => {
          s.once("open", () => resolve(s));
          s.once("error", reject);
        });
      }),
    );
    const ninthSameIp = new WebSocket(wsUrl, {
      headers: { "x-forwarded-for": "198.51.100.1" },
    });
    openSockets.push(ninthSameIp);
    assert.equal(
      await new Promise<number>((resolve, reject) => {
        ninthSameIp.once("close", (code) => resolve(code));
        ninthSameIp.once("error", reject);
      }),
      1013,
    );
    const closedFirst = new Promise<void>((resolve) =>
      ipSockets[0]!.once("close", () => resolve()),
    );
    ipSockets[0]!.close();
    await closedFirst;
    await new Promise((r) => setTimeout(r, 20));
    const replacement = new WebSocket(wsUrl, {
      headers: { "x-forwarded-for": "198.51.100.1" },
    });
    openSockets.push(replacement);
    const replMsg = await new Promise<Record<string, unknown>>(
      (resolve, reject) => {
        replacement.once("message", (d) =>
          resolve(JSON.parse(d.toString()) as Record<string, unknown>),
        );
        replacement.once("error", reject);
      },
    );
    assert.equal(replMsg.type, "challenge");

    // Fill remaining 56 slots across 7 distinct IPs (total 64) -> 65th rejected with 1013
    await Promise.all(
      Array.from({ length: 56 }, (_, index) => {
        const ip = `198.51.100.${Math.floor(index / 8) + 2}`;
        const sock = new WebSocket(wsUrl, {
          headers: { "x-forwarded-for": ip },
        });
        openSockets.push(sock);
        return new Promise<void>((resolve, reject) => {
          sock.once("open", () => resolve());
          sock.once("error", reject);
        });
      }),
    );
    const overflow = new WebSocket(wsUrl, {
      headers: { "x-forwarded-for": "198.51.100.9" },
    });
    openSockets.push(overflow);
    assert.equal(
      await new Promise<number>((resolve, reject) => {
        overflow.once("close", (code) => resolve(code));
        overflow.once("error", reject);
      }),
      1013,
    );
  } finally {
    for (const sock of openSockets) sock.terminate();
    content.close();
    await app.close();
  }
});

test("/v3/remote/ws enforces 4 MiB frame cap (1009), rejects sequence_conflict (1008), and acks pruned sequences", async () => {
  const store = new InMemoryGatewayStore();
  const content = new RemoteContentStore(":memory:", 2000);
  const dev = makeDevice();
  await store.registerDevice("owner-seq", dev.deviceId, dev.publicKey);
  const app = createGatewayApp({
    store,
    remoteContent: content,
    authenticator: new DevelopmentIdentityAuthenticator(),
  });
  let ws1: WebSocket | undefined;
  let ws2: WebSocket | undefined;
  let ws3: WebSocket | undefined;
  try {
    const baseUrl = await app.listen({ host: "127.0.0.1", port: 0 });

    const cBig = await connectRunnerWs(
      baseUrl,
      dev.deviceId,
      "gen-big",
      [],
      dev.privateKey,
    );
    ws1 = cBig.ws;
    const closedBig = new Promise<{ code: number; reason: string }>(
      (resolve) => {
        ws1!.once("close", (code, reason) =>
          resolve({ code, reason: reason.toString("utf8") }),
        );
      },
    );
    ws1.send(
      JSON.stringify({ type: "data", seq: 1, pad: "p".repeat(4_300_000) }),
    );
    assert.deepEqual(await closedBig, {
      code: 1009,
      reason: "frame_too_large",
    });

    const c1 = await connectRunnerWs(
      baseUrl,
      dev.deviceId,
      "gen-1",
      [],
      dev.privateKey,
    );
    ws2 = c1.ws;
    const readyA = {
      type: "ready",
      host_generation: "gen-1",
      device_name: "Host A",
      workspaces: [],
      sessions: [],
    };
    ws2.send(JSON.stringify({ type: "data", seq: 1, payload: readyA }));
    assert.equal((await c1.nextFrame("ack")).seq, 1);

    const closedConflict = new Promise<{ code: number; reason: string }>(
      (resolve) => {
        ws2!.once("close", (code, reason) =>
          resolve({ code, reason: reason.toString("utf8") }),
        );
      },
    );
    ws2.send(
      JSON.stringify({
        type: "data",
        seq: 1,
        payload: { ...readyA, device_name: "Tampered Host" },
      }),
    );
    assert.equal((await c1.nextFrame("error")).code, "sequence_conflict");
    assert.deepEqual(await closedConflict, {
      code: 1008,
      reason: "sequence_conflict",
    });

    for (let seq = 2; seq <= 2010; seq += 1) {
      content.receive("owner-seq", dev.deviceId, seq, readyA, "gen-1");
    }
    assert.throws(
      () => content.receive("owner-seq", dev.deviceId, 1, readyA, "gen-1"),
      /sequence_pruned/u,
    );

    const c2 = await connectRunnerWs(
      baseUrl,
      dev.deviceId,
      "gen-1",
      [],
      dev.privateKey,
    );
    ws3 = c2.ws;
    ws3.send(JSON.stringify({ type: "data", seq: 1, payload: readyA }));
    assert.equal((await c2.nextFrame("ack")).seq, 2010);
    assert.equal(ws3.readyState, WebSocket.OPEN);
  } finally {
    ws1?.terminate();
    ws2?.terminate();
    ws3?.terminate();
    content.close();
    await app.close();
  }
});

test("runner owner reassignment cascades old data cleanup and revoked devices are hidden from auth and session detail routes", async () => {
  const content = new RemoteContentStore(":memory:");
  const devices = new InMemoryGatewayStore();
  const dev = makeDevice("reassign-dev");
  const devRev = makeDevice("revoked-dev");
  const wsId = "ws-old-" + "1".repeat(16);

  await devices.registerDevice("owner-old", dev.deviceId, dev.publicKey);
  content.receive("owner-old", dev.deviceId, 1, {
    type: "ready",
    host_generation: "gen-old",
    workspaces: [wsId],
    sessions: [
      {
        hub_session_id: "hub-old",
        provider_session_id: "prov-old",
        workspace_path: wsId,
        host_generation: "gen-old",
        control_connected: true,
        execution_state: "idle",
        current_turn_id: null,
      },
    ],
  });
  assert.equal(content.sessions("owner-old").length, 1);

  content.recordDeviceName("owner-new", dev.deviceId, "NewHost");
  assert.equal(content.sessions("owner-old").length, 0);
  assert.equal(content.events("owner-old", 0).length, 0);
  assert.equal(content.deviceNames("owner-new").get(dev.deviceId), "NewHost");

  await devices.registerDevice("owner-new", devRev.deviceId, devRev.publicKey);
  await devices.ingestAuthBatch(
    makeSignedAuthBatch(devRev, "2026-11-27T10:00:00.000Z"),
  );
  content.receive("owner-new", devRev.deviceId, 1, {
    type: "ready",
    host_generation: "gen-rev",
    workspaces: [wsId],
    sessions: [
      {
        hub_session_id: "hub-rev",
        provider_session_id: "prov-rev",
        workspace_path: wsId,
        host_generation: "gen-rev",
        control_connected: true,
        execution_state: "idle",
        current_turn_id: null,
      },
    ],
  });
  await devices.revokeDevice("owner-new", devRev.deviceId);
  assert.equal((await devices.listAuth("owner-new", {})).length, 0);

  const app = createGatewayApp({
    store: devices,
    remoteContent: content,
    authenticator: new DevelopmentIdentityAuthenticator(),
  });
  try {
    const revDetail = await app.inject({
      method: "GET",
      url: `/v3/remote/sessions/${devRev.deviceId}/hub-rev`,
      headers: { "x-user-id": "owner-new" },
    });
    assert.equal(revDetail.statusCode, 404);
    assert.equal(revDetail.json().error, "device_not_found");
  } finally {
    content.close();
    await app.close();
  }
});
