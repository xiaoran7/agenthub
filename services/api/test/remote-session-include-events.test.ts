import assert from "node:assert/strict";
import test from "node:test";
import { DevelopmentIdentityAuthenticator } from "../src/auth.js";
import { createGatewayApp } from "../src/app.js";
import { RemoteContentStore } from "../src/remote-store.js";
import { InMemoryGatewayStore } from "../src/store.js";

const owner = "owner-include-events";
const runner = "dev_" + "a".repeat(32);

async function createTestApp(hub: string) {
  const store = new InMemoryGatewayStore();
  await store.registerDevice(owner, runner, "pk-test");
  const content = new RemoteContentStore(":memory:");
  seedSession(content, hub);
  const app = createGatewayApp({
    store,
    authenticator: new DevelopmentIdentityAuthenticator(),
    remoteContent: content,
  });
  return { app, content };
}

function seedSession(content: RemoteContentStore, hub: string) {
  content.register(owner, runner);
  content.receive(owner, runner, 1, {
    type: "ready",
    host_generation: "host-1",
    device_name: "workstation",
    provider: "codex-app-server",
    attach_running: false,
    workspaces: ["ws-demo-0000000000000000"],
    sessions: [
      {
        hub_session_id: hub,
        provider_session_id: "prov-1",
        workspace_path: "ws-demo-0000000000000000",
        host_generation: "host-1",
        control_connected: true,
        execution_state: "idle",
        current_turn_id: null,
      },
    ],
    pending_approvals: [],
  });
  for (let i = 2; i <= 5; i += 1) {
    content.receive(owner, runner, i, {
      type: "event",
      event: {
        event_id: `ev-${i}`,
        host_generation: "host-1",
        hub_session_id: hub,
        provider_session_id: "prov-1",
        kind: "item/completed",
        raw: {
          params: {
            item: { id: `m-${i}`, type: "agentMessage", text: `msg-${i}` },
          },
        },
      },
    });
  }
}

test("GET /v3/remote/sessions/:runner/:hub preserves exact legacy payload when include_events is absent or not 1", async () => {
  const { app } = await createTestApp("hub-legacy");
  try {
    for (const qs of ["", "?include_events=0", "?include_events=false"]) {
      const res = await app.inject({
        method: "GET",
        url: `/v3/remote/sessions/${runner}/hub-legacy${qs}`,
        headers: { "x-user-id": owner },
      });
      assert.equal(res.statusCode, 200);
      const body = res.json() as Record<string, unknown>;
      assert.equal("events" in body, false);
      assert.equal("events_start_cursor" in body, false);
      assert.equal("events_has_more" in body, false);
      assert.equal("events_truncated" in body, false);
      assert.equal(body.cursor, 5);
      assert.ok(body.binding);
      assert.ok(Array.isArray(body.commands));
    }
  } finally {
    await app.close();
  }
});

test("GET /v3/remote/sessions/:runner/:hub?include_events=1 handles cold open, incremental after, epoch mismatch, and multi-page has_more", async () => {
  const { app, content } = await createTestApp("hub-1");
  try {
    const epoch = content.replayEpoch;

    // 1. Cold open returns all events in 1 request
    const cold = await app.inject({
      method: "GET",
      url: `/v3/remote/sessions/${runner}/hub-1?include_events=1`,
      headers: { "x-user-id": owner },
    });
    assert.equal(cold.statusCode, 200);
    const coldBody = cold.json() as {
      cursor: number;
      replay_epoch: string;
      events: Array<{ cursor: number }>;
      events_start_cursor: number;
      events_has_more: boolean;
      events_truncated: boolean;
    };
    assert.equal(coldBody.cursor, 5);
    assert.equal(coldBody.replay_epoch, epoch);
    assert.equal(coldBody.events_start_cursor, 0);
    assert.equal(coldBody.events_has_more, false);
    assert.equal(coldBody.events_truncated, false);
    assert.deepEqual(
      coldBody.events.map((e) => e.cursor),
      [1, 2, 3, 4, 5],
    );

    // 2. Incremental reconcile with matching epoch returns only delta events
    const inc = await app.inject({
      method: "GET",
      url: `/v3/remote/sessions/${runner}/hub-1?include_events=1&after=3&epoch=${encodeURIComponent(epoch)}`,
      headers: { "x-user-id": owner },
    });
    assert.equal(inc.statusCode, 200);
    const incBody = inc.json() as typeof coldBody;
    assert.equal(incBody.events_start_cursor, 3);
    assert.equal(incBody.events_has_more, false);
    assert.equal(incBody.events_truncated, false);
    assert.deepEqual(
      incBody.events.map((e) => e.cursor),
      [4, 5],
    );

    // 3. Epoch mismatch resets to resumeStart (0) and returns full events
    const mismatch = await app.inject({
      method: "GET",
      url: `/v3/remote/sessions/${runner}/hub-1?include_events=1&after=3&epoch=stale-epoch`,
      headers: { "x-user-id": owner },
    });
    assert.equal(mismatch.statusCode, 200);
    const mismatchBody = mismatch.json() as typeof coldBody;
    assert.equal(mismatchBody.events_start_cursor, 0);
    assert.equal(mismatchBody.events_has_more, false);
    assert.equal(mismatchBody.events_truncated, false);
    assert.deepEqual(
      mismatchBody.events.map((e) => e.cursor),
      [1, 2, 3, 4, 5],
    );

    // 4. Multi-page limit sets events_has_more=true and pairs cleanly with /v3/remote/events
    const paged = await app.inject({
      method: "GET",
      url: `/v3/remote/sessions/${runner}/hub-1?include_events=1&limit=2`,
      headers: { "x-user-id": owner },
    });
    assert.equal(paged.statusCode, 200);
    const pagedBody = paged.json() as typeof coldBody;
    assert.equal(pagedBody.events_has_more, true);
    assert.deepEqual(
      pagedBody.events.map((e) => e.cursor),
      [1, 2],
    );

    const rest = await app.inject({
      method: "GET",
      url: `/v3/remote/events?runner=${runner}&hub=hub-1&after=2&epoch=${encodeURIComponent(epoch)}`,
      headers: { "x-user-id": owner },
    });
    assert.equal(rest.statusCode, 200);
    const restBody = rest.json() as { events: Array<{ cursor: number }> };
    assert.deepEqual(
      restBody.events.map((e) => e.cursor),
      [3, 4, 5],
    );
  } finally {
    await app.close();
  }
});

test("GET /v3/remote/sessions/:runner/:hub?include_events=1 uses resumeStart for behind-resume and truncated cursors", async () => {
  const { app, content } = await createTestApp("hub-resume");
  try {
    // Emit a non-empty history snapshot + ready approval frame to advance resumePoint
    content.receive(owner, runner, 6, {
      type: "event",
      event: {
        event_id: "ev-snap",
        host_generation: "host-1",
        hub_session_id: "hub-resume",
        provider_session_id: "prov-1",
        kind: "history/snapshot",
        raw: {
          params: {
            items: [{ role: "assistant", kind: "message", text: "snapshot" }],
          },
        },
      },
    });
    content.receive(owner, runner, 7, {
      type: "ready",
      host_generation: "host-1",
      device_name: "workstation",
      provider: "codex-app-server",
      attach_running: false,
      workspaces: ["ws-demo-0000000000000000"],
      sessions: [
        {
          hub_session_id: "hub-resume",
          provider_session_id: "prov-1",
          workspace_path: "ws-demo-0000000000000000",
          host_generation: "host-1",
          control_connected: true,
          execution_state: "idle",
          current_turn_id: null,
        },
      ],
      pending_approvals: [],
    });
    const epoch = content.replayEpoch;
    // resumePoint is { transcript: 6, approvals: 7 } => resumeStart = min(6, 7) - 1 = 5

    // Behind-resume cursor (after=2 < resumeStart=5) jumps to resumeStart=5
    const behind = await app.inject({
      method: "GET",
      url: `/v3/remote/sessions/${runner}/hub-resume?include_events=1&after=2&epoch=${encodeURIComponent(epoch)}`,
      headers: { "x-user-id": owner },
    });
    assert.equal(behind.statusCode, 200);
    const behindBody = behind.json() as {
      events: Array<{ cursor: number }>;
      events_start_cursor: number;
      events_has_more: boolean;
      events_truncated: boolean;
    };
    assert.equal(behindBody.events_start_cursor, 5);
    assert.equal(behindBody.events_truncated, false);
    assert.deepEqual(
      behindBody.events.map((e) => e.cursor),
      [6, 7],
    );

    // Truncated cursor ahead of owner cursor (after=999 > 7) resets to resumeStart=5 with events_truncated=true
    const ahead = await app.inject({
      method: "GET",
      url: `/v3/remote/sessions/${runner}/hub-resume?include_events=1&after=999&epoch=${encodeURIComponent(epoch)}`,
      headers: { "x-user-id": owner },
    });
    assert.equal(ahead.statusCode, 200);
    const aheadBody = ahead.json() as typeof behindBody;
    assert.equal(aheadBody.events_start_cursor, 5);
    assert.equal(aheadBody.events_truncated, true);
    assert.deepEqual(
      aheadBody.events.map((e) => e.cursor),
      [6, 7],
    );
  } finally {
    await app.close();
  }
});

test("GET /v3/remote/sessions/:runner/:hub validates after and limit with safe-integer rules", async () => {
  const { app } = await createTestApp("hub-val");
  try {
    for (const qs of [
      "?include_events=1&after=-1",
      "?include_events=1&after=abc",
      "?include_events=1&after=1.5",
      "?include_events=1&limit=0",
      "?include_events=1&limit=-5",
      "?include_events=1&limit=abc",
      "?include_events=1&limit=2.5",
    ]) {
      const res = await app.inject({
        method: "GET",
        url: `/v3/remote/sessions/${runner}/hub-val${qs}`,
        headers: { "x-user-id": owner },
      });
      assert.equal(res.statusCode, 400, `expected 400 for ${qs}`);
      assert.equal((res.json() as { error: string }).error, "invalid_cursor");
    }
  } finally {
    await app.close();
  }
});

test("GET /v3/remote/sessions/:runner/:hub?include_events=1 evicts pruned sessionCursors so pruned session returns cursor 0 and events_has_more=false", async () => {
  const store = new InMemoryGatewayStore();
  const otherRunner = "dev_" + "b".repeat(32);
  await store.registerDevice(owner, runner, "pk-test");
  await store.registerDevice(owner, otherRunner, "pk-other");
  const content = new RemoteContentStore(":memory:", {
    eventRetention: 2000,
    eventRetentionBytes: 2048,
  });
  content.register(owner, runner);
  content.register(owner, otherRunner);
  content.receive(owner, otherRunner, 1, {
    type: "ready",
    host_generation: "host-other",
    device_name: "other-workstation",
    provider: "codex-app-server",
    attach_running: false,
    workspaces: ["ws-demo-0000000000000000"],
    sessions: [
      {
        hub_session_id: "hub-other",
        provider_session_id: "prov-other",
        workspace_path: "ws-demo-0000000000000000",
        host_generation: "host-other",
        control_connected: true,
        execution_state: "idle",
        current_turn_id: null,
      },
    ],
    pending_approvals: [],
  });
  content.receive(owner, runner, 1, {
    type: "ready",
    host_generation: "host-1",
    device_name: "workstation",
    provider: "codex-app-server",
    attach_running: false,
    workspaces: ["ws-demo-0000000000000000"],
    sessions: [
      {
        hub_session_id: "hub-a",
        provider_session_id: "prov-a",
        workspace_path: "ws-demo-0000000000000000",
        host_generation: "host-1",
        control_connected: true,
        execution_state: "idle",
        current_turn_id: null,
      },
      {
        hub_session_id: "hub-b",
        provider_session_id: "prov-b",
        workspace_path: "ws-demo-0000000000000000",
        host_generation: "host-1",
        control_connected: true,
        execution_state: "idle",
        current_turn_id: null,
      },
    ],
    pending_approvals: [],
  });
  for (let seq = 2; seq <= 4; seq += 1) {
    content.receive(owner, runner, seq, {
      type: "event",
      event: {
        event_id: `ev-a-${seq}`,
        host_generation: "host-1",
        hub_session_id: "hub-a",
        provider_session_id: "prov-a",
        kind: "item/completed",
        raw: {
          params: {
            item: { id: `ma-${seq}`, type: "agentMessage", text: `a-${seq}` },
          },
        },
      },
    });
  }
  // Warm sessionCursors and runnerNullCursors before pruning
  const cursorABefore = content.sessionCursor(owner, runner, "hub-a");
  assert.ok(cursorABefore > 0);
  const otherCursorBefore = content.sessionCursor(
    owner,
    otherRunner,
    "hub-other",
  );
  assert.equal(otherCursorBefore, 1);

  // Session B emits enough bytes to prune Session A and initial ready out of the retention window
  const filler = "x".repeat(400);
  for (let seq = 5; seq <= 14; seq += 1) {
    content.receive(owner, runner, seq, {
      type: "event",
      event: {
        event_id: `ev-b-${seq}`,
        host_generation: "host-1",
        hub_session_id: "hub-b",
        provider_session_id: "prov-b",
        kind: "item/completed",
        raw: {
          params: {
            item: {
              id: `mb-${seq}`,
              type: "agentMessage",
              text: `b-${seq}-${filler}`,
            },
          },
        },
      },
    });
  }

  const minCursor = content.minCursor(owner, runner);
  assert.ok(minCursor !== null && minCursor > cursorABefore);
  assert.equal(content.sessionCursor(owner, runner, "hub-a"), 0);
  assert.ok(content.sessionCursor(owner, runner, "hub-b") >= minCursor);
  assert.equal(
    content.sessionCursor(owner, otherRunner, "hub-other"),
    otherCursorBefore,
  );

  const app = createGatewayApp({
    store,
    authenticator: new DevelopmentIdentityAuthenticator(),
    remoteContent: content,
  });
  try {
    const res = await app.inject({
      method: "GET",
      url: `/v3/remote/sessions/${runner}/hub-a?include_events=1`,
      headers: { "x-user-id": owner },
    });
    assert.equal(res.statusCode, 200);
    const body = res.json() as {
      cursor: number;
      events: unknown[];
      events_start_cursor: number;
      events_has_more: boolean;
      events_truncated: boolean;
    };
    assert.equal(body.cursor, 0);
    assert.deepEqual(body.events, []);
    assert.equal(body.events_start_cursor, 0);
    assert.equal(body.events_has_more, false);
    assert.equal(body.events_truncated, false);
  } finally {
    await app.close();
  }
});

test("RemoteContentStore evicts pruned runnerNullCursors when hub IS NULL frame is trimmed", async () => {
  const store = new InMemoryGatewayStore();
  await store.registerDevice(owner, runner, "pk-test");
  const content = new RemoteContentStore(":memory:", {
    eventRetention: 2000,
    eventRetentionBytes: 2048,
  });
  content.register(owner, runner);
  // Emit a runner-level ready frame (hub IS NULL) with no hub-specific events for hub-idle
  content.receive(owner, runner, 1, {
    type: "ready",
    host_generation: "host-1",
    device_name: "workstation",
    provider: "codex-app-server",
    attach_running: false,
    workspaces: ["ws-demo-0000000000000000"],
    sessions: [
      {
        hub_session_id: "hub-idle",
        provider_session_id: "prov-idle",
        workspace_path: "ws-demo-0000000000000000",
        host_generation: "host-1",
        control_connected: true,
        execution_state: "idle",
        current_turn_id: null,
      },
      {
        hub_session_id: "hub-active",
        provider_session_id: "prov-active",
        workspace_path: "ws-demo-0000000000000000",
        host_generation: "host-1",
        control_connected: true,
        execution_state: "idle",
        current_turn_id: null,
      },
    ],
    pending_approvals: [],
  });
  // Warm both sessionCursors and runnerNullCursors with the ready frame's cursor (1)
  assert.equal(content.sessionCursor(owner, runner, "hub-idle"), 1);

  // Active session writes enough bytes to prune the runner-level ready frame (cursor 1)
  const filler = "y".repeat(400);
  for (let seq = 2; seq <= 8; seq += 1) {
    content.receive(owner, runner, seq, {
      type: "event",
      event: {
        event_id: `ev-active-${seq}`,
        host_generation: "host-1",
        hub_session_id: "hub-active",
        provider_session_id: "prov-active",
        kind: "item/completed",
        raw: {
          params: {
            item: {
              id: `m-active-${seq}`,
              type: "agentMessage",
              text: `active-${seq}-${filler}`,
            },
          },
        },
      },
    });
  }

  const minCursor = content.minCursor(owner, runner);
  assert.ok(minCursor !== null && minCursor > 1);
  // Call twice: second call hits cache directly and would return stale runnerNullCursors if not evicted
  assert.equal(content.sessionCursor(owner, runner, "hub-idle"), 0);
  assert.equal(content.sessionCursor(owner, runner, "hub-idle"), 0);

  const app = createGatewayApp({
    store,
    authenticator: new DevelopmentIdentityAuthenticator(),
    remoteContent: content,
  });
  try {
    const res = await app.inject({
      method: "GET",
      url: `/v3/remote/sessions/${runner}/hub-idle?include_events=1`,
      headers: { "x-user-id": owner },
    });
    assert.equal(res.statusCode, 200);
    const body = res.json() as {
      cursor: number;
      events: unknown[];
      events_start_cursor: number;
      events_has_more: boolean;
    };
    assert.equal(body.cursor, 0);
    assert.deepEqual(body.events, []);
    assert.equal(body.events_start_cursor, 0);
    assert.equal(body.events_has_more, false);
  } finally {
    await app.close();
  }
});
