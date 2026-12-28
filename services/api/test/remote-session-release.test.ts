import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import Fastify from "fastify";
import websocket from "@fastify/websocket";
import WebSocket from "ws";
import { DevelopmentIdentityAuthenticator } from "../src/auth.js";
import { RunnerPresence } from "../src/presence.js";
import { RemoteFcmDispatcher } from "../src/remote-fcm.js";
import { PendingFsCommandBroker } from "../src/remote-fs.js";
import { PendingInsightsCommandBroker } from "../src/remote-insights.js";
import { PendingPluginCommandBroker } from "../src/remote-plugins.js";
import { registerRemoteQueryRoutes } from "../src/remote-query-routes.js";
import { registerRemoteRoutes } from "../src/remote-routes.js";
import { RemoteContentStore } from "../src/remote-store.js";
import { InMemoryGatewayStore } from "../src/store.js";

test("detach_session receipt and session_detached event unbind active remote_sessions row", () => {
  const dir = mkdtempSync(join(tmpdir(), "agenthub-release-"));
  const store = new RemoteContentStore(join(dir, "remote.db"));
  try {
    const owner = "owner-1";
    const runner = "runner-1";
    const gen = "gen-1";
    const ws = "ws-demo-0123456789abcdef";
    store.register(owner, runner);

    const binding = {
      hub_session_id: "hub-claude-1",
      provider_session_id: "claude_abc123",
      workspace_path: ws,
      host_generation: gen,
      control_connected: true,
      execution_state: "idle",
      current_turn_id: null,
    };

    // 1. Runner publishes ready with an active managed session.
    store.receive(
      owner,
      runner,
      1,
      {
        type: "ready",
        provider: "codex_app_server",
        host_generation: gen,
        workspaces: [ws],
        sessions: [binding],
      },
      gen,
    );
    assert.equal(store.sessions(owner).length, 1);
    assert.equal(
      store.session(owner, runner, "hub-claude-1")?.control_connected,
      true,
    );

    // 2. Submit detach_session command and ingest accepted receipt with detached: true.
    const cmd = {
      client_cmd_id: "cmd-detach-1",
      hub_session_id: "hub-claude-1",
      host_generation: gen,
      command: { action: "detach_session" as const },
    };
    store.submit(owner, runner, cmd);
    store.receive(
      owner,
      runner,
      2,
      {
        type: "receipt",
        receipt: {
          client_cmd_id: "cmd-detach-1",
          hub_session_id: "hub-claude-1",
          status: "accepted",
          code: null,
          result: { detached: true },
        },
      },
      gen,
    );
    assert.equal(store.sessions(owner).length, 0);
    assert.equal(store.session(owner, runner, "hub-claude-1"), undefined);

    // 3. Re-add another binding and verify session_detached event also deletes it.
    const binding2 = {
      ...binding,
      hub_session_id: "hub-ag-2",
      provider_session_id: "antigravity_xyz",
    };
    store.receive(
      owner,
      runner,
      3,
      {
        type: "ready",
        provider: "codex_app_server",
        host_generation: gen,
        workspaces: [ws],
        sessions: [binding2],
      },
      gen,
    );
    assert.equal(store.sessions(owner).length, 1);

    store.receive(
      owner,
      runner,
      4,
      {
        type: "event",
        event: {
          event_id: "evt-detach-2",
          host_generation: gen,
          binding: null,
          hub_session_id: "hub-ag-2",
          provider_session_id: "antigravity_xyz",
          kind: "session_detached",
          approval_id: null,
          approval: null,
          question_id: null,
          question: null,
        },
      },
      gen,
    );
    assert.equal(store.sessions(owner).length, 0);
    assert.equal(store.session(owner, runner, "hub-ag-2"), undefined);
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("terminal state cleanup handles turn/completed binding:null, host_lost, offline projection, and detach receipt_replay", async () => {
  const dir = mkdtempSync(join(tmpdir(), "agenthub-terminal-state-"));
  const store = new RemoteContentStore(join(dir, "remote.db"));
  const app = Fastify();
  try {
    const owner = "owner-term";
    const runner = "runner-term";
    const gen = "gen-term-1";
    const ws = "ws-term-0123456789abcdef";
    store.register(owner, runner);

    const runningBinding = {
      hub_session_id: "hub-term-1",
      provider_session_id: "codex-term-1",
      workspace_path: ws,
      host_generation: gen,
      control_connected: true,
      execution_state: "running",
      current_turn_id: "turn-99",
    };

    // 1. turn/completed with binding: null transitions stored row to idle + null turn id.
    store.receive(
      owner,
      runner,
      1,
      {
        type: "ready",
        provider: "codex_app_server",
        host_generation: gen,
        workspaces: [ws],
        sessions: [runningBinding],
      },
      gen,
    );
    store.receive(
      owner,
      runner,
      2,
      {
        type: "event",
        event: {
          event_id: "evt-tc-null-binding",
          host_generation: gen,
          binding: null,
          hub_session_id: "hub-term-1",
          provider_session_id: "codex-term-1",
          kind: "turn/completed",
          raw: { params: { turn: { id: "turn-99", status: "completed" } } },
          approval_id: null,
          approval: null,
          question_id: null,
          question: null,
        },
      },
      gen,
    );
    assert.equal(
      store.session(owner, runner, "hub-term-1")?.execution_state,
      "idle",
    );
    assert.equal(
      store.session(owner, runner, "hub-term-1")?.current_turn_id,
      null,
    );

    // 2. host_lost clears current_turn_id as well as control_connected/execution_state.
    store.receive(
      owner,
      runner,
      3,
      {
        type: "ready",
        provider: "codex_app_server",
        host_generation: gen,
        workspaces: [ws],
        sessions: [runningBinding],
      },
      gen,
    );
    store.receive(
      owner,
      runner,
      4,
      { type: "host_lost", host_generation: gen, reason: "ws_closed" },
      gen,
    );
    const afterHostLost = store.session(owner, runner, "hub-term-1");
    assert.equal(afterHostLost?.control_connected, false);
    assert.equal(afterHostLost?.execution_state, "unknown");
    assert.equal(afterHostLost?.current_turn_id, null);

    // 3. GET /v3/remote/sessions projects offline runners as non-running while preserving online control_connected.
    store.receive(
      owner,
      runner,
      5,
      {
        type: "ready",
        provider: "codex_app_server",
        host_generation: gen,
        workspaces: [ws],
        sessions: [runningBinding],
      },
      gen,
    );
    let online = false;
    const connections = new Map<
      string,
      { socket: never; owner: string; runner: string; generation: string }
    >();
    registerRemoteQueryRoutes({
      app,
      devices: {
        listDevices: async () => [
          {
            device_id: runner,
            owner_id: owner,
            device_name: "term-dev",
            revoked: false,
          },
        ],
        getRegisteredDevices: async () => new Map(),
      } as never,
      content: store,
      connections,
      presence: new RunnerPresence(),
      pluginBroker: new PendingPluginCommandBroker(),
      fsBroker: new PendingFsCommandBroker(),
      insightsBroker: new PendingInsightsCommandBroker(),
      isOnline: () => online,
      resolveActor: async () => ({ owner, role: "owner" }),
      requireDevice: async () => ({
        device_id: runner,
        owner_id: owner,
        public_key: "pk",
        created_at: "2026-01-01T00:00:00Z",
        last_seen_at: "2026-01-01T00:00:00Z",
      }),
    });

    const offlineRes = await app.inject({
      method: "GET",
      url: "/v3/remote/sessions",
    });
    const offlineBody = offlineRes.json() as {
      sessions: Array<{
        online: boolean;
        binding: {
          control_connected: boolean;
          execution_state: string;
          current_turn_id: string | null;
        };
      }>;
    };
    assert.equal(offlineBody.sessions[0]?.online, false);
    assert.equal(offlineBody.sessions[0]?.binding.control_connected, false);
    assert.equal(offlineBody.sessions[0]?.binding.execution_state, "unknown");
    assert.equal(offlineBody.sessions[0]?.binding.current_turn_id, null);

    online = true;
    connections.set(runner, {
      socket: {} as never,
      owner,
      runner,
      generation: gen,
    });
    const onlineRes = await app.inject({
      method: "GET",
      url: "/v3/remote/sessions",
    });
    const onlineBody = onlineRes.json() as typeof offlineBody;
    assert.equal(onlineBody.sessions[0]?.online, true);
    assert.equal(onlineBody.sessions[0]?.binding.control_connected, true);
    assert.equal(onlineBody.sessions[0]?.binding.execution_state, "running");
    assert.equal(onlineBody.sessions[0]?.binding.current_turn_id, "turn-99");

    // 4. detach_session receipt with receipt_replay: true still unbinds the hub.
    store.submit(owner, runner, {
      client_cmd_id: "cmd-detach-replay-1",
      hub_session_id: "hub-term-1",
      host_generation: gen,
      command: { action: "detach_session" },
    });
    store.receive(
      owner,
      runner,
      6,
      {
        type: "receipt",
        receipt_replay: true,
        receipt: {
          client_cmd_id: "cmd-detach-replay-1",
          hub_session_id: "hub-term-1",
          status: "accepted",
          code: null,
          result: { detached: true },
        },
      },
      gen,
    );
    assert.equal(store.session(owner, runner, "hub-term-1"), undefined);
  } finally {
    await app.close();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("replayed stale detach_session receipt after reconnect does not unbind the new binding", () => {
  const dir = mkdtempSync(join(tmpdir(), "agenthub-detach-replay-reconnect-"));
  const store = new RemoteContentStore(join(dir, "remote.db"));
  try {
    const owner = "owner-reconn";
    const runner = "runner-reconn";
    const gen1 = "gen-reconn-1";
    const gen2 = "gen-reconn-2";
    const ws = "ws-reconn-0123456789abcdef";
    const hub = "hub-reconn-1";
    store.register(owner, runner);

    const bindingGen1 = {
      hub_session_id: hub,
      provider_session_id: "codex-reconn-1",
      workspace_path: ws,
      host_generation: gen1,
      control_connected: true,
      execution_state: "running",
      current_turn_id: "turn-new",
    };

    // 1. Bind, detach, reconnect in the same generation, then replay the already-receipted detach.
    store.receive(
      owner,
      runner,
      1,
      {
        type: "ready",
        provider: "codex_app_server",
        host_generation: gen1,
        workspaces: [ws],
        sessions: [bindingGen1],
      },
      gen1,
    );
    store.submit(owner, runner, {
      client_cmd_id: "cmd-detach-old",
      hub_session_id: hub,
      host_generation: gen1,
      command: { action: "detach_session" },
    });
    store.receive(
      owner,
      runner,
      2,
      {
        type: "receipt",
        receipt: {
          client_cmd_id: "cmd-detach-old",
          hub_session_id: hub,
          status: "accepted",
          code: null,
          result: { detached: true },
        },
      },
      gen1,
    );
    assert.equal(store.session(owner, runner, hub), undefined);

    store.receive(
      owner,
      runner,
      3,
      {
        type: "ready",
        provider: "codex_app_server",
        host_generation: gen1,
        workspaces: [ws],
        sessions: [bindingGen1],
      },
      gen1,
    );
    store.receive(
      owner,
      runner,
      4,
      {
        type: "receipt",
        receipt_replay: true,
        receipt: {
          client_cmd_id: "cmd-detach-old",
          hub_session_id: hub,
          status: "accepted",
          code: null,
          result: { detached: true },
        },
      },
      gen1,
    );
    assert.equal(store.session(owner, runner, hub)?.control_connected, true);
    assert.equal(
      store.session(owner, runner, hub)?.current_turn_id,
      "turn-new",
    );

    // 2. Same-generation reconnect via a newer connect command before an unreceipted detach replay arrives.
    store.submit(owner, runner, {
      client_cmd_id: "cmd-detach-unreceipted",
      hub_session_id: hub,
      host_generation: gen1,
      command: { action: "detach_session" },
    });
    store.submit(owner, runner, {
      client_cmd_id: "cmd-reconnect-newer",
      hub_session_id: hub,
      host_generation: gen1,
      command: {
        action: "connect",
        mode: "resume",
        workspace_path: ws,
        provider_session_id: "codex-reconn-1",
      },
    });
    store.receive(
      owner,
      runner,
      5,
      {
        type: "receipt",
        receipt: {
          client_cmd_id: "cmd-reconnect-newer",
          hub_session_id: hub,
          status: "accepted",
          code: null,
          result: { binding: bindingGen1 },
        },
      },
      gen1,
    );
    store.receive(
      owner,
      runner,
      6,
      {
        type: "receipt",
        receipt_replay: true,
        receipt: {
          client_cmd_id: "cmd-detach-unreceipted",
          hub_session_id: hub,
          status: "accepted",
          code: null,
          result: { detached: true },
        },
      },
      gen1,
    );
    assert.equal(store.session(owner, runner, hub)?.control_connected, true);

    // 3. Cross-generation reconnect (gen-1 -> gen-2): both superseded and un-superseded gen-1 detach replays keep gen-2 binding intact.
    store.submit(owner, runner, {
      client_cmd_id: "cmd-detach-gen1-superseded",
      hub_session_id: hub,
      host_generation: gen1,
      command: { action: "detach_session" },
    });
    assert.equal(store.supersedeStaleCommands(runner, gen2).dropped, 1);

    const bindingGen2 = {
      ...bindingGen1,
      host_generation: gen2,
      execution_state: "idle",
      current_turn_id: null,
    };
    store.receive(
      owner,
      runner,
      7,
      {
        type: "ready",
        provider: "codex_app_server",
        host_generation: gen2,
        workspaces: [ws],
        sessions: [bindingGen2],
      },
      gen2,
    );
    assert.equal(
      store.receive(
        owner,
        runner,
        8,
        {
          type: "receipt",
          receipt_replay: true,
          receipt: {
            client_cmd_id: "cmd-detach-gen1-superseded",
            hub_session_id: hub,
            status: "accepted",
            code: null,
            result: { detached: true },
          },
        },
        gen2,
      ),
      8,
    );
    assert.equal(store.session(owner, runner, hub)?.host_generation, gen2);
    assert.equal(store.session(owner, runner, hub)?.control_connected, true);

    // Even if an un-superseded gen-1 detach receipt arrives under active gen-2, it must not unbind gen-2.
    store.submit(owner, runner, {
      client_cmd_id: "cmd-detach-gen1-cross",
      hub_session_id: hub,
      host_generation: gen1,
      command: { action: "detach_session" },
    });
    store.receive(
      owner,
      runner,
      9,
      {
        type: "receipt",
        receipt_replay: true,
        receipt: {
          client_cmd_id: "cmd-detach-gen1-cross",
          hub_session_id: hub,
          status: "accepted",
          code: null,
          result: { detached: true },
        },
      },
      gen2,
    );
    assert.equal(store.session(owner, runner, hub)?.host_generation, gen2);
    assert.equal(store.session(owner, runner, hub)?.control_connected, true);
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("legacy host_lost without host_generation clears runtime state and stale ready/host_lost are dropped", () => {
  const dir = mkdtempSync(join(tmpdir(), "agenthub-host-lost-gen-"));
  const store = new RemoteContentStore(join(dir, "remote.db"));
  try {
    const owner = "owner-hl";
    const runner = "runner-hl";
    const ws = "ws-hl-0123456789abcdef";
    const gen1 = "gen-1";
    const gen2 = "gen-2";
    const hub = "hub-hl-1";
    store.register(owner, runner);

    const approvalGen1 = {
      approval_id: `approval-${"1".repeat(64)}`,
      hub_session_id: hub,
      host_generation: gen1,
      turn_id: "turn-1",
      can_approve: true,
      can_decline: true,
      tool_name: "Bash",
    };
    const questionGen1 = {
      question_id: "question-gen1-1",
      hub_session_id: hub,
      host_generation: gen1,
      turn_id: "turn-1",
      prompt: "Continue gen-1?",
    };
    const bindingGen1 = {
      hub_session_id: hub,
      provider_session_id: "codex-hl-1",
      workspace_path: ws,
      host_generation: gen1,
      control_connected: true,
      execution_state: "running",
      current_turn_id: "turn-1",
    };

    store.receive(
      owner,
      runner,
      1,
      {
        type: "ready",
        provider: "codex_app_server",
        host_generation: gen1,
        workspaces: [ws],
        sessions: [bindingGen1],
        pending_approvals: [approvalGen1],
        pending_questions: [questionGen1],
      },
      gen1,
    );
    assert.equal(store.session(owner, runner, hub)?.execution_state, "running");
    assert.equal(store.session(owner, runner, hub)?.current_turn_id, "turn-1");
    assert.equal(
      (store.runnerHello(owner, runner)?.pending_approvals as unknown[]).length,
      1,
    );

    // 1. Legacy Runner emits host_lost without host_generation while gateway passes activeGeneration=gen1.
    assert.equal(
      store.receive(
        owner,
        runner,
        2,
        { type: "host_lost", code: "native_host_lost" },
        gen1,
      ),
      2,
    );
    const afterLegacyLost = store.session(owner, runner, hub);
    assert.equal(afterLegacyLost?.control_connected, false);
    assert.equal(afterLegacyLost?.execution_state, "unknown");
    assert.equal(afterLegacyLost?.current_turn_id, null);
    assert.deepEqual(store.runnerHello(owner, runner)?.pending_approvals, []);
    assert.deepEqual(store.runnerHello(owner, runner)?.pending_questions, []);

    // 2. Runner reconnects as gen-2 with active running turn, pending approval, and pending question.
    const approvalGen2 = {
      approval_id: `approval-${"2".repeat(64)}`,
      hub_session_id: hub,
      host_generation: gen2,
      turn_id: "turn-2",
      can_approve: true,
      can_decline: true,
      tool_name: "Write",
    };
    const questionGen2 = {
      question_id: "question-gen2-1",
      hub_session_id: hub,
      host_generation: gen2,
      turn_id: "turn-2",
      prompt: "Continue gen-2?",
    };
    const bindingGen2 = {
      ...bindingGen1,
      host_generation: gen2,
      execution_state: "running",
      current_turn_id: "turn-2",
    };
    store.receive(
      owner,
      runner,
      3,
      {
        type: "ready",
        provider: "codex_app_server",
        host_generation: gen2,
        workspaces: [ws],
        sessions: [bindingGen2],
        pending_approvals: [approvalGen2],
        pending_questions: [questionGen2],
      },
      gen2,
    );

    const eventsBefore = store.events(owner, 0, runner).length;
    const cursorBefore = store.cursor(owner);
    const approvalsResumeBefore = store.resumePoint(
      owner,
      runner,
      hub,
    ).approvals;
    let notifyCount = 0;
    const unsubscribe = store.onChange(() => {
      notifyCount += 1;
    });
    try {
      // Late gen-1 host_lost under active gen-2 must be dropped (ack advances, no event/SSE/state loss).
      assert.equal(
        store.receive(
          owner,
          runner,
          4,
          {
            type: "host_lost",
            code: "native_host_lost",
            host_generation: gen1,
          },
          gen2,
        ),
        4,
      );
      // Late gen-1 ready under active gen-2 must also be dropped.
      assert.equal(
        store.receive(
          owner,
          runner,
          5,
          {
            type: "ready",
            provider: "codex_app_server",
            host_generation: gen1,
            workspaces: [ws],
            sessions: [bindingGen1],
            pending_approvals: [approvalGen1],
            pending_questions: [questionGen1],
          },
          gen2,
        ),
        5,
      );
    } finally {
      unsubscribe();
    }

    assert.equal(store.watermarks(runner).received, 5);
    assert.equal(store.events(owner, 0, runner).length, eventsBefore);
    assert.equal(store.cursor(owner), cursorBefore);
    assert.equal(
      store.resumePoint(owner, runner, hub).approvals,
      approvalsResumeBefore,
    );
    assert.equal(notifyCount, 0);
    assert.equal(store.session(owner, runner, hub)?.host_generation, gen2);
    assert.equal(store.session(owner, runner, hub)?.execution_state, "running");
    assert.equal(store.session(owner, runner, hub)?.current_turn_id, "turn-2");
    assert.deepEqual(store.runnerHello(owner, runner)?.pending_approvals, [
      approvalGen2,
    ]);
    assert.deepEqual(store.runnerHello(owner, runner)?.pending_questions, [
      questionGen2,
    ]);
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("dropped stale host_lost over WebSocket acks sequence without triggering FCM push", async () => {
  const dir = mkdtempSync(join(tmpdir(), "agenthub-stale-fcm-"));
  const content = new RemoteContentStore(join(dir, "remote.db"));
  const devices = new InMemoryGatewayStore();
  const app = Fastify();
  const fcmCalls: Array<Record<string, unknown>> = [];
  const fcm = new RemoteFcmDispatcher(content.fcmTokens(), null);
  fcm.onRunnerFrame = async (_owner, _runner, payload) => {
    fcmCalls.push(payload);
    return null;
  };
  await app.register(websocket);
  registerRemoteRoutes(
    app,
    devices,
    new DevelopmentIdentityAuthenticator(),
    content,
    { fcmDispatcher: fcm },
  );
  let ws: WebSocket | undefined;
  try {
    const owner = "owner-fcm-stale";
    const runner = `dev_${"c".repeat(32)}`;
    const { publicKey, privateKey } = generateKeyPairSync("ed25519");
    const pubDer = publicKey.export({ format: "der", type: "spki" });
    const rawPub = pubDer.subarray(pubDer.length - 32).toString("hex");
    await devices.registerDevice(owner, runner, rawPub);
    const baseUrl = await app.listen({ host: "127.0.0.1", port: 0 });
    ws = new WebSocket(`${baseUrl.replace(/^http/u, "ws")}/v3/remote/ws`);
    const frames: Array<Record<string, unknown>> = [];
    ws.on("message", (raw) => {
      frames.push(JSON.parse(raw.toString("utf8")) as Record<string, unknown>);
    });
    const next = async (type: string): Promise<Record<string, unknown>> => {
      for (let i = 0; i < 300; i++) {
        const idx = frames.findIndex((f) => f.type === type);
        if (idx >= 0) return frames.splice(idx, 1)[0]!;
        await new Promise((r) => setTimeout(r, 10));
      }
      assert.fail(`missing ${type}`);
    };
    const challenge = await next("challenge");
    const gen2 = "gen-2";
    const signed = Buffer.from(
      `agenthub.remote.v3\n${runner}\n${String(challenge.nonce)}\n${gen2}\n0`,
    );
    ws.send(
      JSON.stringify({
        type: "hello",
        runner_id: runner,
        host_generation: gen2,
        received_command_seq: 0,
        signature: sign(null, signed, privateKey).toString("hex"),
        capabilities: [],
      }),
    );
    assert.equal((await next("hello_ack")).version, 3);

    // seq=1: valid gen-2 ready -> committed -> FCM hook runs.
    ws.send(
      JSON.stringify({
        type: "data",
        seq: 1,
        payload: {
          type: "ready",
          host_generation: gen2,
          workspaces: ["ws-fcm-0123456789abcdef"],
          sessions: [],
          pending_approvals: [],
        },
      }),
    );
    assert.equal((await next("ack")).seq, 1);
    assert.equal(fcmCalls.length, 1);

    // seq=2: stale gen-1 host_lost -> acked but dropped -> FCM hook must NOT run.
    ws.send(
      JSON.stringify({
        type: "data",
        seq: 2,
        payload: {
          type: "host_lost",
          code: "native_host_lost",
          host_generation: "gen-1",
        },
      }),
    );
    assert.equal((await next("ack")).seq, 2);
    assert.equal(fcmCalls.length, 1);

    // seq=3: current gen-2 host_lost -> committed -> FCM hook runs.
    ws.send(
      JSON.stringify({
        type: "data",
        seq: 3,
        payload: {
          type: "host_lost",
          code: "native_host_lost",
          host_generation: gen2,
        },
      }),
    );
    assert.equal((await next("ack")).seq, 3);
    assert.equal(fcmCalls.length, 2);
    assert.equal(fcmCalls[1]?.type, "host_lost");
  } finally {
    ws?.close();
    await app.close();
    content.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("same-generation receipt_replay preserves receipt_replay and omits stale binding in remote_events and SSE", () => {
  const dir = mkdtempSync(join(tmpdir(), "agenthub-receipt-replay-binding-"));
  const store = new RemoteContentStore(join(dir, "remote.db"));
  const notifiedOwners: string[] = [];
  const unsubscribe = store.onChange((ownerId) => {
    notifiedOwners.push(ownerId);
  });
  try {
    const owner = "owner-rr";
    const runner = "runner-rr";
    const hub = "hub-rr-1";
    const gen1 = "gen-rr-1";
    const ws = "ws-rr-0123456789abcdef";
    const staleRunningBinding = {
      hub_session_id: hub,
      provider_session_id: "codex-rr-1",
      workspace_path: ws,
      host_generation: gen1,
      control_connected: true,
      execution_state: "running" as const,
      current_turn_id: "turn-1",
    };
    const newerIdleBinding = {
      ...staleRunningBinding,
      control_connected: false,
      execution_state: "idle" as const,
      current_turn_id: null,
    };

    store.submit(owner, runner, {
      client_cmd_id: "cmd-replay-1",
      hub_session_id: hub,
      host_generation: gen1,
      command: {
        action: "send_prompt",
        text: "hello",
      },
    });
    store.submit(owner, runner, {
      client_cmd_id: "cmd-live-2",
      hub_session_id: hub,
      host_generation: gen1,
      command: {
        action: "send_prompt",
        text: "follow-up",
      },
    });

    // Latest authoritative ready frame reports idle / control_connected: false.
    store.receive(
      owner,
      runner,
      1,
      {
        type: "ready",
        provider: "codex_app_server",
        host_generation: gen1,
        workspaces: [ws],
        sessions: [newerIdleBinding],
      },
      gen1,
    );

    // Replayed receipt from before reconnect carries stale running binding + turn id.
    store.receive(
      owner,
      runner,
      2,
      {
        type: "receipt",
        receipt_replay: true,
        receipt: {
          client_cmd_id: "cmd-replay-1",
          hub_session_id: hub,
          status: "accepted",
          code: null,
          result: {
            binding: staleRunningBinding,
            turn: { id: "turn-1" },
          },
        },
      },
      gen1,
    );

    // SQLite remote_sessions stays idle / control_connected: false.
    const afterReplay = store.session(owner, runner, hub);
    assert.equal(afterReplay?.execution_state, "idle");
    assert.equal(afterReplay?.control_connected, false);
    assert.equal(afterReplay?.current_turn_id, null);

    // Stored remote_events and raw JSON stream payload preserve receipt_replay: true, keep turn/client_cmd_id/status, and omit stale binding.
    const replayEvents = store.events(owner, 1, runner, hub, 10);
    assert.equal(replayEvents.length, 1);
    assert.deepEqual(replayEvents[0]?.payload, {
      type: "receipt",
      receipt_replay: true,
      receipt: {
        client_cmd_id: "cmd-replay-1",
        hub_session_id: hub,
        status: "accepted",
        code: null,
        result: {
          turn: { id: "turn-1" },
        },
      },
    });
    assert.ok(notifiedOwners.includes(owner));
    const rawPage = JSON.parse(
      `[${store.eventsRawJson(owner, 1, runner, hub)}]`,
    ) as Array<{ payload: Record<string, unknown> }>;
    assert.deepEqual(rawPage[0]?.payload, replayEvents[0]?.payload);

    // Idempotent re-delivery of the same seq with receipt_replay: true succeeds without sequence_conflict.
    assert.equal(
      store.receive(
        owner,
        runner,
        2,
        {
          type: "receipt",
          receipt_replay: true,
          receipt: {
            client_cmd_id: "cmd-replay-1",
            hub_session_id: hub,
            status: "accepted",
            code: null,
            result: {
              binding: staleRunningBinding,
              turn: { id: "turn-1" },
            },
          },
        },
        gen1,
      ),
      2,
    );

    // Normal live receipt (receipt_replay unset) still updates binding in SQLite and remote_events.
    const liveRunningBinding = {
      ...staleRunningBinding,
      current_turn_id: "turn-2",
    };
    store.receive(
      owner,
      runner,
      3,
      {
        type: "receipt",
        receipt: {
          client_cmd_id: "cmd-live-2",
          hub_session_id: hub,
          status: "accepted",
          code: null,
          result: {
            binding: liveRunningBinding,
            turn: { id: "turn-2" },
          },
        },
      },
      gen1,
    );
    const afterLive = store.session(owner, runner, hub);
    assert.equal(afterLive?.execution_state, "running");
    assert.equal(afterLive?.control_connected, true);
    assert.equal(afterLive?.current_turn_id, "turn-2");
    const liveEvents = store.events(
      owner,
      replayEvents[0]!.cursor,
      runner,
      hub,
      10,
    );
    assert.equal(liveEvents.length, 1);
    assert.deepEqual(liveEvents[0]?.payload, {
      type: "receipt",
      receipt: {
        client_cmd_id: "cmd-live-2",
        hub_session_id: hub,
        status: "accepted",
        code: null,
        result: {
          binding: liveRunningBinding,
          turn: { id: "turn-2" },
        },
      },
    });
  } finally {
    unsubscribe();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
