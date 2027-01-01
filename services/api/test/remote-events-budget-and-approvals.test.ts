import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { DevelopmentIdentityAuthenticator } from "../src/auth.js";
import { createGatewayApp } from "../src/app.js";
import { RemoteContentStore } from "../src/remote-store.js";
import { MAX_EVENTS_PAGE_BYTES } from "../src/remote-store-events-page.js";
import { InMemoryGatewayStore } from "../src/store.js";

const owner = "owner-qa-fixes";
const runner = "dev_" + "e".repeat(32);

function makeReady(overrides: Record<string, unknown> = {}) {
  return {
    type: "ready",
    host_generation: "host-1",
    device_name: "xiaotang",
    provider: "codex-app-server",
    attach_running: false,
    workspaces: Array.from(
      { length: 40 },
      (_, i) => `ws-proj${i}-${String(i).padStart(16, "0")}`,
    ),
    workspace_labels: Object.fromEntries(
      Array.from({ length: 40 }, (_, i) => [
        `ws-proj${i}-${String(i).padStart(16, "0")}`,
        `D: Workspace/Project/LongFolderName-${i}`,
      ]),
    ),
    sessions: [],
    pending_approvals: [],
    ...overrides,
  };
}

function makeApproval(idSuffix: string, hub = "hub-1", gen = "host-1") {
  return {
    approval_id: `approval-${idSuffix.repeat(64).slice(0, 64)}`,
    hub_session_id: hub,
    host_generation: gen,
    turn_id: "turn-1",
    can_approve: true,
    can_decline: true,
    tool_name: "Write",
    path: "[local_path_redacted]",
  };
}

test("storable ready strips sessions, workspaces, and workspace_labels while hello keeps them", () => {
  const store = new RemoteContentStore(":memory:");
  try {
    store.register(owner, runner);
    const frame = makeReady();
    store.receive(owner, runner, 1, frame);

    const stored = store.events(owner, 0, runner)[0]?.payload as Record<
      string,
      unknown
    >;
    assert.equal(stored.type, "ready");
    assert.equal(stored.sessions, undefined);
    assert.equal(stored.workspaces, undefined);
    assert.equal(stored.workspace_labels, undefined);
    assert.deepEqual(stored.pending_approvals, []);

    const hello = store.runnerHello(owner, runner) as Record<string, unknown>;
    assert.deepEqual(hello.workspaces, frame.workspaces);
    assert.deepEqual(hello.workspace_labels, frame.workspace_labels);
  } finally {
    store.close();
  }
});

test("session-scoped events query skips hundreds of superseded ready frames and reaches new session immediately", async () => {
  const dir = mkdtempSync(join(tmpdir(), "agenthub-ready-skip-"));
  const dbPath = join(dir, "remote.db");
  const content = new RemoteContentStore(dbPath);
  const app = createGatewayApp({
    authenticator: new DevelopmentIdentityAuthenticator(),
    remoteContent: content,
  });
  try {
    content.register(owner, runner);
    for (let seq = 1; seq <= 350; seq += 1) {
      content.receive(owner, runner, seq, makeReady());
    }
    content.receive(owner, runner, 351, {
      type: "event",
      event: {
        event_id: "ev-user-1",
        host_generation: "host-1",
        hub_session_id: "hub-new",
        provider_session_id: "claude_real_1",
        kind: "item/completed",
        raw: {
          params: {
            item: { id: "u1", type: "userMessage", text: "draw a pelican" },
          },
        },
      },
    });
    content.receive(owner, runner, 352, {
      type: "event",
      event: {
        event_id: "ev-reply-1",
        host_generation: "host-1",
        hub_session_id: "hub-new",
        provider_session_id: "claude_real_1",
        kind: "item/agentMessage/delta",
        raw: { params: { itemId: "a1", delta: "Done!" } },
      },
    });

    await app.close();
    const reopened = new RemoteContentStore(dbPath);
    const app2 = createGatewayApp({
      authenticator: new DevelopmentIdentityAuthenticator(),
      remoteContent: reopened,
    });
    try {
      const res = await app2.inject({
        method: "GET",
        url: `/v3/remote/events?runner=${runner}&hub=hub-new&after=0&limit=1000`,
        headers: { "x-user-id": owner },
      });
      assert.equal(res.statusCode, 200);
      assert.ok(
        res.body.length < 32 * 1024,
        `expected compact page, got ${res.body.length}`,
      );
      const body = res.json() as {
        events: Array<{ cursor: number; payload: { type: string } }>;
      };
      assert.deepEqual(
        body.events.map((e) => e.payload.type),
        ["ready", "event", "event"],
      );
      assert.equal(body.events[0]?.cursor, 350);
    } finally {
      await app2.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("events pagination enforces byte budget and sets has_more without losing events", async () => {
  const dir = mkdtempSync(join(tmpdir(), "agenthub-byte-budget-"));
  const dbPath = join(dir, "remote.db");
  const content = new RemoteContentStore(dbPath, {
    eventRetentionBytes: 64 * 1024 * 1024,
  });
  try {
    content.register(owner, runner);
    content.receive(owner, runner, 1, makeReady());
    const bigChunk = "x".repeat(450 * 1024);
    for (let i = 1; i <= 12; i += 1) {
      content.receive(owner, runner, i + 1, {
        type: "event",
        event: {
          event_id: `big-${i}`,
          host_generation: "host-1",
          hub_session_id: "hub-big",
          provider_session_id: "native-big",
          kind: "item/agentMessage/delta",
          raw: { params: { itemId: `m-${i}`, delta: bigChunk } },
        },
      });
    }
    content.close();

    const reopened = new RemoteContentStore(dbPath, {
      eventRetentionBytes: 64 * 1024 * 1024,
    });
    const app = createGatewayApp({
      authenticator: new DevelopmentIdentityAuthenticator(),
      remoteContent: reopened,
    });
    try {
      const seenCursors: number[] = [];
      let after = 0;
      let sawHasMore = false;
      for (let pageIdx = 0; pageIdx < 10; pageIdx += 1) {
        const res = await app.inject({
          method: "GET",
          url: `/v3/remote/events?runner=${runner}&hub=hub-big&after=${after}&limit=1000`,
          headers: { "x-user-id": owner },
        });
        assert.equal(res.statusCode, 200);
        assert.ok(
          Buffer.byteLength(res.body, "utf8") <= MAX_EVENTS_PAGE_BYTES + 4096,
          `page ${pageIdx} exceeded byte budget: ${res.body.length}`,
        );
        const parsed = res.json() as {
          events: Array<{ cursor: number; payload: { type: string } }>;
          has_more?: boolean;
        };
        if (parsed.has_more) sawHasMore = true;
        if (parsed.events.length === 0) break;
        for (const ev of parsed.events) {
          seenCursors.push(ev.cursor);
          after = ev.cursor;
        }
      }
      assert.equal(
        sawHasMore,
        true,
        "expected byte-budget page to set has_more",
      );
      assert.equal(seenCursors.length, 13);
    } finally {
      await app.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("approval_requested, receipt, approval_resolved, turn/completed, and host_lost keep hello.pending_approvals synchronized", () => {
  const store = new RemoteContentStore(":memory:");
  try {
    store.register(owner, runner);
    store.receive(
      owner,
      runner,
      1,
      makeReady({ pending_approvals: [] }),
      "host-1",
    );

    const appr1 = makeApproval("a", "hub-claude", "host-1");
    store.receive(
      owner,
      runner,
      2,
      {
        type: "event",
        event: {
          event_id: "ev-appr-1",
          host_generation: "host-1",
          hub_session_id: "hub-claude",
          provider_session_id: "claude_1",
          kind: "approval_requested",
          approval_id: appr1.approval_id,
          approval: appr1,
        },
      },
      "host-1",
    );
    assert.deepEqual(store.runnerHello(owner, runner)?.pending_approvals, [
      appr1,
    ]);
    assert.deepEqual(store.thinRunners(owner)[0]?.hello?.pending_approvals, [
      appr1,
    ]);

    store.submit(owner, runner, {
      client_cmd_id: "cmd-resolve-1",
      hub_session_id: "hub-claude",
      host_generation: "host-1",
      command: {
        action: "resolve_approval",
        approval_id: appr1.approval_id,
        approved: true,
      },
    });
    store.receive(
      owner,
      runner,
      3,
      {
        type: "receipt",
        receipt: {
          client_cmd_id: "cmd-resolve-1",
          hub_session_id: "hub-claude",
          status: "accepted",
          code: null,
          result: { approval_id: appr1.approval_id, response_sent: true },
        },
      },
      "host-1",
    );
    assert.deepEqual(store.runnerHello(owner, runner)?.pending_approvals, []);

    const staleAppr = makeApproval("b", "hub-claude", "host-1");
    store.receive(
      owner,
      runner,
      4,
      makeReady({ pending_approvals: [staleAppr] }),
      "host-1",
    );
    assert.equal(
      (store.runnerHello(owner, runner)?.pending_approvals as unknown[]).length,
      1,
    );
    store.submit(owner, runner, {
      client_cmd_id: "cmd-resolve-stale",
      hub_session_id: "hub-claude",
      host_generation: "host-1",
      command: {
        action: "resolve_approval",
        approval_id: staleAppr.approval_id,
        approved: true,
      },
    });
    store.receive(
      owner,
      runner,
      5,
      {
        type: "receipt",
        receipt: {
          client_cmd_id: "cmd-resolve-stale",
          hub_session_id: "hub-claude",
          status: "rejected",
          code: "approval_not_pending",
          result: null,
        },
      },
      "host-1",
    );
    assert.deepEqual(store.runnerHello(owner, runner)?.pending_approvals, []);

    const appr2 = makeApproval("c", "hub-2", "host-1");
    const appr3 = makeApproval("d", "hub-3", "host-1");
    store.receive(
      owner,
      runner,
      6,
      makeReady({ pending_approvals: [appr2, appr3] }),
      "host-1",
    );
    store.receive(
      owner,
      runner,
      7,
      {
        type: "event",
        event: {
          event_id: "ev-turn-done",
          host_generation: "host-1",
          hub_session_id: "hub-2",
          provider_session_id: "claude_2",
          kind: "turn/completed",
          raw: { params: { turn: { id: "t1", status: "completed" } } },
        },
      },
      "host-1",
    );
    assert.deepEqual(store.runnerHello(owner, runner)?.pending_approvals, [
      appr3,
    ]);
    store.receive(
      owner,
      runner,
      8,
      { type: "host_lost", host_generation: "host-1", reason: "exit" },
      "host-1",
    );
    assert.deepEqual(store.runnerHello(owner, runner)?.pending_approvals, []);
  } finally {
    store.close();
  }
});

test("stale-generation ready and host_lost do not pollute gen-2 approvals, questions, or approvals_cursor", () => {
  const store = new RemoteContentStore(":memory:");
  try {
    store.register(owner, runner);
    const apprGen1 = makeApproval("1", "hub-1", "gen-1");
    const apprGen2 = makeApproval("2", "hub-1", "gen-2");
    const questionGen2 = {
      question_id: "q-gen2-1",
      hub_session_id: "hub-1",
      host_generation: "gen-2",
      turn_id: "turn-2",
      prompt: "Proceed with gen-2?",
    };

    store.receive(
      owner,
      runner,
      1,
      makeReady({
        host_generation: "gen-2",
        pending_approvals: [apprGen2],
        pending_questions: [questionGen2],
      }),
      "gen-2",
    );
    const eventsBefore = store.events(owner, 0, runner).length;
    const approvalsCursorBefore = store.resumePoint(
      owner,
      runner,
      "hub-1",
    ).approvals;
    let notifies = 0;
    const off = store.onChange(() => {
      notifies += 1;
    });
    try {
      assert.equal(
        store.receive(
          owner,
          runner,
          2,
          {
            type: "host_lost",
            code: "native_host_lost",
            host_generation: "gen-1",
          },
          "gen-2",
        ),
        2,
      );
      assert.equal(
        store.receive(
          owner,
          runner,
          3,
          makeReady({
            host_generation: "gen-1",
            pending_approvals: [apprGen1],
            pending_questions: [],
          }),
          "gen-2",
        ),
        3,
      );
    } finally {
      off();
    }

    assert.equal(store.events(owner, 0, runner).length, eventsBefore);
    assert.equal(
      store.resumePoint(owner, runner, "hub-1").approvals,
      approvalsCursorBefore,
    );
    assert.equal(notifies, 0);
    assert.deepEqual(store.runnerHello(owner, runner)?.pending_approvals, [
      apprGen2,
    ]);
    assert.deepEqual(store.runnerHello(owner, runner)?.pending_questions, [
      questionGen2,
    ]);

    // Legacy host_lost without host_generation still clears active gen-2 approvals and questions.
    assert.equal(
      store.receive(
        owner,
        runner,
        4,
        { type: "host_lost", code: "native_host_lost" },
        "gen-2",
      ),
      4,
    );
    assert.deepEqual(store.runnerHello(owner, runner)?.pending_approvals, []);
    assert.deepEqual(store.runnerHello(owner, runner)?.pending_questions, []);
  } finally {
    store.close();
  }
});

test("detach_session accepted receipt clears runner_hello pending approvals and questions for detached hub only and respects replay guard", () => {
  const store = new RemoteContentStore(":memory:");
  try {
    const gen = "host-1";
    const ws = "ws-proj0-0000000000000000";
    store.register(owner, runner);

    const detachBinding = {
      hub_session_id: "hub-detach",
      provider_session_id: "claude-detach-1",
      workspace_path: ws,
      host_generation: gen,
      control_connected: true,
      execution_state: "running",
      current_turn_id: "turn-1",
    };
    const keepBinding = {
      hub_session_id: "hub-keep",
      provider_session_id: "claude-keep-1",
      workspace_path: ws,
      host_generation: gen,
      control_connected: true,
      execution_state: "running",
      current_turn_id: "turn-2",
    };
    const detachAppr = makeApproval("e", "hub-detach", gen);
    const keepAppr = makeApproval("f", "hub-keep", gen);
    const detachQuestion = {
      question_id: "q-detach-1",
      hub_session_id: "hub-detach",
      host_generation: gen,
      turn_id: "turn-1",
      prompt: "Continue detached session?",
    };
    const keepQuestion = {
      question_id: "q-keep-1",
      hub_session_id: "hub-keep",
      host_generation: gen,
      turn_id: "turn-2",
      prompt: "Continue kept session?",
    };

    store.receive(
      owner,
      runner,
      1,
      makeReady({
        host_generation: gen,
        sessions: [detachBinding, keepBinding],
        pending_approvals: [detachAppr, keepAppr],
        pending_questions: [detachQuestion, keepQuestion],
      }),
      gen,
    );

    store.submit(owner, runner, {
      client_cmd_id: "cmd-detach-clear-hello",
      hub_session_id: "hub-detach",
      host_generation: gen,
      command: { action: "detach_session" },
    });
    store.receive(
      owner,
      runner,
      2,
      {
        type: "receipt",
        receipt: {
          client_cmd_id: "cmd-detach-clear-hello",
          hub_session_id: "hub-detach",
          status: "accepted",
          code: null,
          result: { detached: true },
        },
      },
      gen,
    );

    assert.equal(store.session(owner, runner, "hub-detach"), undefined);
    assert.ok(store.session(owner, runner, "hub-keep"));
    assert.deepEqual(store.runnerHello(owner, runner)?.pending_approvals, [
      keepAppr,
    ]);
    assert.deepEqual(store.runnerHello(owner, runner)?.pending_questions, [
      keepQuestion,
    ]);
    assert.deepEqual(store.thinRunners(owner)[0]?.hello?.pending_approvals, [
      keepAppr,
    ]);
    assert.deepEqual(store.thinRunners(owner)[0]?.hello?.pending_questions, [
      keepQuestion,
    ]);

    // When receipt_replay arrives after a newer command for the same hub, neither binding nor hello approvals/questions are cleared.
    store.submit(owner, runner, {
      client_cmd_id: "cmd-detach-stale-replay",
      hub_session_id: "hub-keep",
      host_generation: gen,
      command: { action: "detach_session" },
    });
    store.submit(owner, runner, {
      client_cmd_id: "cmd-newer-keep",
      hub_session_id: "hub-keep",
      host_generation: gen,
      command: { action: "interrupt" },
    });
    store.receive(
      owner,
      runner,
      3,
      {
        type: "receipt",
        receipt_replay: true,
        receipt: {
          client_cmd_id: "cmd-detach-stale-replay",
          hub_session_id: "hub-keep",
          status: "accepted",
          code: null,
          result: { detached: true },
        },
      },
      gen,
    );

    assert.ok(store.session(owner, runner, "hub-keep"));
    assert.deepEqual(store.runnerHello(owner, runner)?.pending_approvals, [
      keepAppr,
    ]);
    assert.deepEqual(store.runnerHello(owner, runner)?.pending_questions, [
      keepQuestion,
    ]);
  } finally {
    store.close();
  }
});

function makePluginStatus(pluginId: string, status = "idle") {
  return {
    type: "plugin_status",
    plugin_id: pluginId,
    runtime_status: status,
  };
}

test("SQLite cold-read preserves host_lost and ready before plugin_status across postNull, preNull, and empty-session paths (parity with hot ring)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "agenthub-cold-null-hub-"));
  const dbPath = join(dir, "remote.db");
  const gen = "host-1";
  const ws = "ws-proj0-0000000000000000";

  const collectEvents = async (
    app: ReturnType<typeof createGatewayApp>,
    url: string,
  ) => {
    const res = await app.inject({
      method: "GET",
      url,
      headers: { "x-user-id": owner },
    });
    assert.equal(res.statusCode, 200);
    return res.json() as {
      events: Array<{ cursor: number; payload: Record<string, unknown> }>;
      has_more?: boolean;
      events_has_more?: boolean;
    };
  };

  try {
    // Scenario 1A (postNull): session event -> host_lost -> plugin_status
    {
      const dbA = join(dir, "scenario-1a.db");
      const hotStore = new RemoteContentStore(dbA);
      const hotApp = createGatewayApp({
        authenticator: new DevelopmentIdentityAuthenticator(),
        remoteContent: hotStore,
      });
      let hotRes: Awaited<ReturnType<typeof collectEvents>>;
      try {
        hotStore.register(owner, runner);
        hotStore.receive(
          owner,
          runner,
          1,
          makeReady({ host_generation: gen }),
          gen,
        );
        hotStore.receive(
          owner,
          runner,
          2,
          {
            type: "event",
            event: {
              event_id: "ev-1a-1",
              host_generation: gen,
              hub_session_id: "hub-1a",
              provider_session_id: "native-1a",
              kind: "item/completed",
              raw: {
                params: {
                  item: { id: "u1", type: "userMessage", text: "run tool" },
                },
              },
            },
          },
          gen,
        );
        hotStore.receive(
          owner,
          runner,
          3,
          { type: "host_lost", host_generation: gen, reason: "exit" },
          gen,
        );
        hotStore.receive(owner, runner, 4, makePluginStatus("plugin-a"), gen);
        hotRes = await collectEvents(
          hotApp,
          `/v3/remote/events?runner=${runner}&hub=hub-1a&after=0&limit=100`,
        );
      } finally {
        await hotApp.close();
      }

      const coldStore = new RemoteContentStore(dbA);
      const coldApp = createGatewayApp({
        authenticator: new DevelopmentIdentityAuthenticator(),
        remoteContent: coldStore,
      });
      try {
        const coldRes = await collectEvents(
          coldApp,
          `/v3/remote/events?runner=${runner}&hub=hub-1a&after=0&limit=100`,
        );
        assert.deepEqual(
          coldRes.events.map((e) => e.payload.type),
          ["ready", "event", "host_lost", "plugin_status"],
        );
        assert.deepEqual(coldRes.events, hotRes.events);
      } finally {
        await coldApp.close();
      }
    }

    // Scenario 1B (preNull): ready(with pending_approvals) -> plugin_status -> history/snapshot
    {
      const dbB = join(dir, "scenario-1b.db");
      const gatewayStore = new InMemoryGatewayStore();
      await gatewayStore.registerDevice(owner, runner, "pk-test");
      const hotStore = new RemoteContentStore(dbB);
      const hotApp = createGatewayApp({
        store: gatewayStore,
        authenticator: new DevelopmentIdentityAuthenticator(),
        remoteContent: hotStore,
      });
      const appr = makeApproval("b", "hub-1b", gen);
      const binding = {
        hub_session_id: "hub-1b",
        provider_session_id: "native-1b",
        workspace_path: ws,
        host_generation: gen,
        control_connected: true,
        execution_state: "running",
        current_turn_id: "turn-1",
      };
      let hotEvents: Awaited<ReturnType<typeof collectEvents>>;
      let hotInclude: Awaited<ReturnType<typeof collectEvents>>;
      try {
        hotStore.register(owner, runner);
        hotStore.receive(
          owner,
          runner,
          1,
          makeReady({
            host_generation: gen,
            sessions: [binding],
            pending_approvals: [appr],
          }),
          gen,
        );
        hotStore.receive(owner, runner, 2, makePluginStatus("plugin-b"), gen);
        hotStore.receive(
          owner,
          runner,
          3,
          {
            type: "event",
            event: {
              event_id: "ev-1b-snap",
              host_generation: gen,
              hub_session_id: "hub-1b",
              provider_session_id: "native-1b",
              kind: "history/snapshot",
              raw: {
                params: {
                  items: [{ role: "user", text: "hello" }],
                },
              },
            },
          },
          gen,
        );
        hotEvents = await collectEvents(
          hotApp,
          `/v3/remote/events?runner=${runner}&hub=hub-1b&after=0&limit=100`,
        );
        hotInclude = await collectEvents(
          hotApp,
          `/v3/remote/sessions/${runner}/hub-1b?include_events=1`,
        );
      } finally {
        await hotApp.close();
      }

      const coldStore = new RemoteContentStore(dbB);
      const coldApp = createGatewayApp({
        store: gatewayStore,
        authenticator: new DevelopmentIdentityAuthenticator(),
        remoteContent: coldStore,
      });
      try {
        const coldEvents = await collectEvents(
          coldApp,
          `/v3/remote/events?runner=${runner}&hub=hub-1b&after=0&limit=100`,
        );
        const coldInclude = await collectEvents(
          coldApp,
          `/v3/remote/sessions/${runner}/hub-1b?include_events=1`,
        );
        assert.deepEqual(
          coldEvents.events.map((e) => e.payload.type),
          ["ready", "plugin_status", "event"],
        );
        assert.deepEqual(coldEvents.events[0]?.payload.pending_approvals, [
          appr,
        ]);
        assert.deepEqual(coldEvents.events, hotEvents.events);
        assert.deepEqual(coldInclude.events, hotInclude.events);
      } finally {
        await coldApp.close();
      }
    }

    // Scenario 1C (no session rows): host_lost -> plugin_status
    {
      const hotStore = new RemoteContentStore(dbPath);
      const hotApp = createGatewayApp({
        authenticator: new DevelopmentIdentityAuthenticator(),
        remoteContent: hotStore,
      });
      let hotRes: Awaited<ReturnType<typeof collectEvents>>;
      try {
        hotStore.register(owner, runner);
        hotStore.receive(
          owner,
          runner,
          1,
          { type: "host_lost", host_generation: gen, reason: "exit" },
          gen,
        );
        hotStore.receive(owner, runner, 2, makePluginStatus("plugin-c"), gen);
        hotRes = await collectEvents(
          hotApp,
          `/v3/remote/events?runner=${runner}&hub=hub-empty&after=0&limit=100`,
        );
      } finally {
        await hotApp.close();
      }

      const coldStore = new RemoteContentStore(dbPath);
      const coldApp = createGatewayApp({
        authenticator: new DevelopmentIdentityAuthenticator(),
        remoteContent: coldStore,
      });
      try {
        const coldRes = await collectEvents(
          coldApp,
          `/v3/remote/events?runner=${runner}&hub=hub-empty&after=0&limit=100`,
        );
        assert.deepEqual(
          coldRes.events.map((e) => e.payload.type),
          ["host_lost", "plugin_status"],
        );
        assert.deepEqual(coldRes.events, hotRes.events);
      } finally {
        await coldApp.close();
      }
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("SQLite cold-read paginates high-density plugin_status without dropping rows when preNull hits boundedLimit", async () => {
  const dir = mkdtempSync(join(tmpdir(), "agenthub-cold-dense-null-"));
  const dbPath = join(dir, "remote.db");
  const gen = "host-1";

  const drainPages = async (app: ReturnType<typeof createGatewayApp>) => {
    const all: Array<{ cursor: number; payload: Record<string, unknown> }> = [];
    const pageHasMore: boolean[] = [];
    let after = 0;
    for (let i = 0; i < 20; i += 1) {
      const res = await app.inject({
        method: "GET",
        url: `/v3/remote/events?runner=${runner}&hub=hub-dense&after=${after}&limit=3`,
        headers: { "x-user-id": owner },
      });
      assert.equal(res.statusCode, 200);
      const body = res.json() as {
        events: Array<{ cursor: number; payload: Record<string, unknown> }>;
        has_more?: boolean;
      };
      if (body.events.length === 0) break;
      pageHasMore.push(Boolean(body.has_more));
      for (const ev of body.events) {
        assert.ok(ev.cursor > after, "cursors must strictly increase");
        all.push(ev);
        after = ev.cursor;
      }
      if (!body.has_more && body.events.length < 3) break;
    }
    return { all, pageHasMore };
  };

  try {
    const hotStore = new RemoteContentStore(dbPath);
    const hotApp = createGatewayApp({
      authenticator: new DevelopmentIdentityAuthenticator(),
      remoteContent: hotStore,
    });
    let hotResult: Awaited<ReturnType<typeof drainPages>>;
    try {
      hotStore.register(owner, runner);
      let seq = 0;
      for (let i = 0; i < 3; i += 1) {
        hotStore.receive(
          owner,
          runner,
          ++seq,
          makeReady({ host_generation: gen }),
          gen,
        );
      }
      for (let i = 1; i <= 5; i += 1) {
        hotStore.receive(
          owner,
          runner,
          ++seq,
          makePluginStatus(`pre-${i}`),
          gen,
        );
      }
      for (let i = 1; i <= 2; i += 1) {
        hotStore.receive(
          owner,
          runner,
          ++seq,
          {
            type: "event",
            event: {
              event_id: `ev-dense-${i}`,
              host_generation: gen,
              hub_session_id: "hub-dense",
              provider_session_id: "native-dense",
              kind: "item/agentMessage/delta",
              raw: { params: { itemId: `m-${i}`, delta: `chunk-${i}` } },
            },
          },
          gen,
        );
      }
      for (let i = 1; i <= 4; i += 1) {
        hotStore.receive(
          owner,
          runner,
          ++seq,
          makePluginStatus(`post-${i}`),
          gen,
        );
      }
      hotResult = await drainPages(hotApp);
    } finally {
      await hotApp.close();
    }

    const coldStore = new RemoteContentStore(dbPath);
    const coldApp = createGatewayApp({
      authenticator: new DevelopmentIdentityAuthenticator(),
      remoteContent: coldStore,
    });
    try {
      const coldResult = await drainPages(coldApp);
      assert.equal(
        coldResult.pageHasMore[0],
        true,
        "first page should set has_more when preNull hits boundedLimit",
      );
      assert.deepEqual(coldResult.all, hotResult.all);
      // 1 collapsed ready + 5 pre plugin_status + 2 session events + 4 post plugin_status = 12
      assert.equal(coldResult.all.length, 12);
      assert.equal(coldResult.all[0]?.cursor, 3);
      assert.deepEqual(
        coldResult.all.map((e) =>
          e.payload.type === "plugin_status"
            ? `plugin:${String(e.payload.plugin_id)}`
            : String(e.payload.type),
        ),
        [
          "ready",
          "plugin:pre-1",
          "plugin:pre-2",
          "plugin:pre-3",
          "plugin:pre-4",
          "plugin:pre-5",
          "event",
          "event",
          "plugin:post-1",
          "plugin:post-2",
          "plugin:post-3",
          "plugin:post-4",
        ],
      );
    } finally {
      await coldApp.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
