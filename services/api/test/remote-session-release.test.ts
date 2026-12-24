import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import Fastify from "fastify";
import { RunnerPresence } from "../src/presence.js";
import { PendingFsCommandBroker } from "../src/remote-fs.js";
import { PendingInsightsCommandBroker } from "../src/remote-insights.js";
import { PendingPluginCommandBroker } from "../src/remote-plugins.js";
import { registerRemoteQueryRoutes } from "../src/remote-query-routes.js";
import { RemoteContentStore } from "../src/remote-store.js";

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
