import assert from "node:assert/strict";
import test from "node:test";
import type { RemoteBinding } from "@agent-pulse/contracts";
import Fastify from "fastify";
import { RunnerPresence } from "../src/presence.js";
import { PendingFsCommandBroker } from "../src/remote-fs.js";
import { PendingInsightsCommandBroker } from "../src/remote-insights.js";
import { PendingPluginCommandBroker } from "../src/remote-plugins.js";
import { registerRemoteQueryRoutes } from "../src/remote-query-routes.js";
import { RemoteContentStore } from "../src/remote-store.js";

const owner = "owner-offline-projection";
const runner = `dev_${"e".repeat(32)}`;
const ws = "ws-offline-0123456789abcdef";

function makeBinding(
  hub: string,
  providerSessionId: string,
  hostGeneration: string,
  executionState: RemoteBinding["execution_state"],
  currentTurnId: string | null,
  controlConnected = true,
): RemoteBinding {
  return {
    hub_session_id: hub,
    provider_session_id: providerSessionId,
    workspace_path: ws,
    host_generation: hostGeneration,
    control_connected: controlConnected,
    execution_state: executionState,
    current_turn_id: currentTurnId,
  };
}

interface ProjectedBinding {
  hub_session_id: string;
  control_connected: boolean;
  execution_state: string;
  current_turn_id: string | null;
}

interface ListResponse {
  sessions: Array<{
    online: boolean;
    binding: ProjectedBinding;
  }>;
}

interface DetailResponse {
  binding: ProjectedBinding | null;
}

test("GET /v3/remote/sessions and GET /v3/remote/sessions/:runner/:hub project offline, generation mismatch, revoked, terminal, and live states consistently", async () => {
  const store = new RemoteContentStore(":memory:");
  const app = Fastify();
  let online = true;
  let revokedAt: string | undefined;
  const connections = new Map<
    string,
    { socket: never; owner: string; runner: string; generation: string }
  >();

  try {
    const gen1 = "gen-1";
    store.register(owner, runner);
    store.receive(
      owner,
      runner,
      1,
      {
        type: "ready",
        provider: "codex_app_server",
        host_generation: gen1,
        workspaces: [ws],
        sessions: [
          makeBinding("hub-run", "prov-run", gen1, "running", "turn-1", true),
          makeBinding("hub-idle", "prov-idle", gen1, "idle", null, true),
          makeBinding("hub-err", "prov-err", gen1, "error", null, true),
          ...["awaiting_permission", "awaiting_input", "releasing_control"].map(
            (state) => makeBinding(state, state, gen1, state, "turn-2"),
          ),
          makeBinding(
            "hub-preview",
            "prov-preview",
            gen1,
            "running",
            null,
            false,
          ),
        ],
      },
      gen1,
    );

    registerRemoteQueryRoutes({
      app,
      devices: {
        listDevices: async () => [
          {
            device_id: runner,
            owner_id: owner,
            device_name: "proj-dev",
            revoked: Boolean(revokedAt),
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
        ...(revokedAt ? { revoked_at: revokedAt } : {}),
      }),
    });

    const queryPair = async (hub: string) => {
      const listRes = await app.inject({
        method: "GET",
        url: "/v3/remote/sessions",
      });
      assert.equal(listRes.statusCode, 200);
      const listBody = listRes.json() as ListResponse;
      const listItem = listBody.sessions.find(
        (s) => s.binding.hub_session_id === hub,
      );

      const detailRes = await app.inject({
        method: "GET",
        url: `/v3/remote/sessions/${runner}/${hub}`,
      });
      assert.equal(detailRes.statusCode, 200);
      const detailBody = detailRes.json() as DetailResponse;
      return { listItem, detailBinding: detailBody.binding };
    };

    // 1. Online with matching host_generation: running, idle, error, and detached preview remain unchanged.
    online = true;
    connections.set(runner, {
      socket: {} as never,
      owner,
      runner,
      generation: gen1,
    });
    const liveRun = await queryPair("hub-run");
    assert.equal(liveRun.listItem?.online, true);
    assert.equal(liveRun.listItem?.binding.control_connected, true);
    assert.equal(liveRun.listItem?.binding.execution_state, "running");
    assert.equal(liveRun.listItem?.binding.current_turn_id, "turn-1");
    assert.deepEqual(liveRun.detailBinding, liveRun.listItem?.binding);

    const livePreview = await queryPair("hub-preview");
    assert.equal(livePreview.listItem?.binding.control_connected, false);
    assert.equal(livePreview.listItem?.binding.execution_state, "running");
    assert.deepEqual(livePreview.detailBinding, livePreview.listItem?.binding);

    // 2. Abnormal runner disconnect (no host_lost): running downgrades to unknown/null on both routes,
    // while terminal idle/error states remain preserved.
    online = false;
    connections.delete(runner);

    const offlineRun = await queryPair("hub-run");
    assert.equal(offlineRun.listItem?.online, false);
    assert.equal(offlineRun.listItem?.binding.control_connected, false);
    assert.equal(offlineRun.listItem?.binding.execution_state, "unknown");
    assert.equal(offlineRun.listItem?.binding.current_turn_id, null);
    assert.deepEqual(offlineRun.detailBinding, offlineRun.listItem?.binding);

    for (const state of [
      "awaiting_permission",
      "awaiting_input",
      "releasing_control",
    ]) {
      const stale = await queryPair(state);
      assert.equal(stale.listItem?.binding.execution_state, "unknown");
      assert.equal(stale.listItem?.binding.current_turn_id, null);
      assert.deepEqual(stale.detailBinding, stale.listItem?.binding);
    }

    const offlineIdle = await queryPair("hub-idle");
    assert.equal(offlineIdle.listItem?.binding.control_connected, false);
    assert.equal(offlineIdle.listItem?.binding.execution_state, "idle");
    assert.equal(offlineIdle.listItem?.binding.current_turn_id, null);
    assert.deepEqual(offlineIdle.detailBinding, offlineIdle.listItem?.binding);

    const offlineErr = await queryPair("hub-err");
    assert.equal(offlineErr.listItem?.binding.control_connected, false);
    assert.equal(offlineErr.listItem?.binding.execution_state, "error");
    assert.equal(offlineErr.listItem?.binding.current_turn_id, null);
    assert.deepEqual(offlineErr.detailBinding, offlineErr.listItem?.binding);

    // 3. New host_generation comes online before ready converges old gen-1 bindings:
    // both routes converge stale gen-1 running to unknown/null while preserving idle/error.
    online = true;
    connections.set(runner, {
      socket: {} as never,
      owner,
      runner,
      generation: "gen-2",
    });

    const mismatchRun = await queryPair("hub-run");
    assert.equal(mismatchRun.listItem?.online, true);
    assert.equal(mismatchRun.listItem?.binding.control_connected, false);
    assert.equal(mismatchRun.listItem?.binding.execution_state, "unknown");
    assert.equal(mismatchRun.listItem?.binding.current_turn_id, null);
    assert.deepEqual(mismatchRun.detailBinding, mismatchRun.listItem?.binding);

    const mismatchIdle = await queryPair("hub-idle");
    assert.equal(mismatchIdle.listItem?.binding.control_connected, false);
    assert.equal(mismatchIdle.listItem?.binding.execution_state, "idle");
    assert.deepEqual(
      mismatchIdle.detailBinding,
      mismatchIdle.listItem?.binding,
    );

    const mismatchErr = await queryPair("hub-err");
    assert.equal(mismatchErr.listItem?.binding.control_connected, false);
    assert.equal(mismatchErr.listItem?.binding.execution_state, "error");
    assert.deepEqual(mismatchErr.detailBinding, mismatchErr.listItem?.binding);

    // 4. Device revoked while same-generation connection is still present:
    // single-session route projects control_connected=false and downgrades running to unknown/null.
    connections.set(runner, {
      socket: {} as never,
      owner,
      runner,
      generation: gen1,
    });
    revokedAt = "2026-01-02T00:00:00Z";
    const revokedDetailRes = await app.inject({
      method: "GET",
      url: `/v3/remote/sessions/${runner}/hub-run`,
    });
    assert.equal(revokedDetailRes.statusCode, 200);
    const revokedDetail = revokedDetailRes.json() as DetailResponse;
    assert.equal(revokedDetail.binding?.control_connected, false);
    assert.equal(revokedDetail.binding?.execution_state, "unknown");
    assert.equal(revokedDetail.binding?.current_turn_id, null);
  } finally {
    await app.close();
    store.close();
  }
});
