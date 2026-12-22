import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { parseRemoteCommand } from "@agent-pulse/contracts";
import { createGatewayApp } from "../src/app.js";
import { DevelopmentIdentityAuthenticator } from "../src/auth.js";
import { validateRemoteEventRaw } from "../src/remote-event-validation.js";
import { RemoteContentStore, RemoteStoreError } from "../src/remote-store.js";
import {
  commandDigest,
  parseRemoteReceipt,
  isWorkspaceAuthorizedInHello,
} from "../src/remote-store-validation.js";
import { InMemoryGatewayStore } from "../src/store.js";
import { connectRunnerWs, makeDevice, makeRunnerKeys } from "./test-helpers.js";

test("v3 remote websocket accepts ready frames containing nested Codex model metadata", async () => {
  const runner = "dev_codex_nested_models_00000001";
  const { keys, publicKey } = makeRunnerKeys();
  const devices = new InMemoryGatewayStore();
  await devices.registerDevice("owner", runner, publicKey);
  const content = new RemoteContentStore(":memory:");
  const app = createGatewayApp({
    store: devices,
    authenticator: new DevelopmentIdentityAuthenticator(),
    remoteContent: content,
  });
  const address = await app.listen({ port: 0, host: "127.0.0.1" });
  const generation = "gen-codex-models";
  const { ws, nextFrame } = await connectRunnerWs(
    address,
    runner,
    generation,
    [],
    keys.privateKey,
  );
  try {
    ws.send(
      JSON.stringify({
        type: "data",
        seq: 1,
        payload: {
          type: "ready",
          host_generation: generation,
          device_name: "demo-pc",
          workspaces: ["ws-alpha-0123456789abcdef"],
          sessions: [],
          models: {
            data: [
              {
                id: "gpt-5.4-codex",
                displayName: "GPT-5.4 Codex",
                supportedReasoningEfforts: [
                  { reasoningEffort: "low", description: "Fast responses" },
                  { reasoningEffort: "high", description: "Deep reasoning" },
                ],
                serviceTiers: [
                  { id: "priority", name: "Fast", description: "2x speed" },
                ],
                availableAccessPrograms: { cyber: ["standard"] },
              },
            ],
            agents: {
              codex: [
                {
                  id: "gpt-5.4-codex",
                  supportedReasoningEfforts: [
                    { reasoningEffort: "medium", description: "" },
                  ],
                },
              ],
            },
          },
        },
      }),
    );

    const ack = await nextFrame("ack");
    assert.equal(ack.seq, 1);
    assert.equal(content.watermarks(runner).received, 1);
    assert.ok(content.runnerHello("owner", runner)?.models);
  } finally {
    ws.terminate();
    await app.close();
  }
});

test("v3 publishes an ACP command catalog and its empty replacement within the session", async () => {
  const runner = "dev_acp_commands_00000001";
  const generation = "gen-acp-commands";
  const hub = "hub-acp-commands";
  const { keys, publicKey } = makeRunnerKeys();
  const devices = new InMemoryGatewayStore();
  await devices.registerDevice("owner", runner, publicKey);
  const content = new RemoteContentStore(":memory:");
  const app = createGatewayApp({
    store: devices,
    authenticator: new DevelopmentIdentityAuthenticator(),
    remoteContent: content,
  });
  const address = await app.listen({ port: 0, host: "127.0.0.1" });
  const { ws, nextFrame } = await connectRunnerWs(
    address,
    runner,
    generation,
    [],
    keys.privateKey,
  );
  const catalogs = [
    [{ name: "explain", description: "Explain the selected text" }],
    [],
  ];
  try {
    for (const [index, commands] of catalogs.entries()) {
      const seq = index + 1;
      ws.send(
        JSON.stringify({
          type: "data",
          seq,
          payload: {
            type: "event",
            event: {
              event_id: `catalog-${seq}`,
              host_generation: generation,
              hub_session_id: hub,
              kind: "thread/availableCommands/updated",
              raw: { params: { commands } },
            },
          },
        }),
      );
      assert.equal((await nextFrame("ack")).seq, seq);
    }
    const page = content.eventsRawJsonPage("owner", 0, runner, hub);
    const events = JSON.parse(`[${page.rawJson}]`);
    assert.deepEqual(
      events.map(
        (item: {
          payload: { event: { raw: { params: { commands: unknown } } } };
        }) => item.payload.event.raw.params.commands,
      ),
      catalogs,
    );
  } finally {
    ws.terminate();
    await app.close();
  }
});

test("Codex message phase and turn survive replay with a closed field set", () => {
  const live = (phase: unknown) =>
    validateRemoteEventRaw(
      {
        kind: "item/completed",
        raw: {
          params: {
            item: { id: "reply", type: "agentMessage", text: "ok", phase },
          },
        },
      },
      false,
    );
  const history = (turn_id: string, phase: string) =>
    validateRemoteEventRaw(
      {
        kind: "history/snapshot",
        raw: {
          params: {
            items: [
              {
                role: "assistant",
                kind: "message",
                text: "ok",
                turn_id,
                phase,
              },
            ],
          },
        },
      },
      false,
    );
  const turn = "430db83a-d5dd-4846-9c76-a366806c12ea";
  live("commentary");
  history(turn, "final_answer");
  assert.throws(() => live({ unexpected: true }), /unsafe_provider_event/);
  assert.throws(() => history(turn, "unknown"), /unsafe_provider_event/);
  assert.throws(
    () => history("../private", "commentary"),
    /unsafe_provider_event/,
  );
});

test("validateRemoteEventRaw accepts nested Codex error info with null httpStatusCode", () => {
  assert.doesNotThrow(() => {
    validateRemoteEventRaw(
      {
        kind: "error",
        raw: {
          params: {
            turnId: "turn-1",
            willRetry: true,
            error: {
              message: "Reconnecting... 2/5",
              codexErrorInfo: {
                responseStreamDisconnected: {
                  httpStatusCode: null,
                },
              },
            },
          },
        },
      },
      false,
    );
  });

  assert.doesNotThrow(() => {
    validateRemoteEventRaw(
      {
        kind: "item/reasoning/delta",
        raw: {
          params: {
            itemId: "antigravity_reason:turn-1",
            delta: "Analyzing index.html...",
          },
        },
      },
      false,
    );
    validateRemoteEventRaw(
      {
        kind: "item/commandExecution/outputDelta",
        raw: {
          params: {
            itemId: "cmd-1",
            delta: "ok\n",
          },
        },
      },
      false,
    );
    validateRemoteEventRaw(
      {
        kind: "item/completed",
        raw: {
          params: {
            item: {
              id: "fc-1",
              type: "fileChange",
              path: "src/index.html",
              diff: "@@ -1 +1 @@\n-old\n+new",
              status: "completed",
            },
          },
        },
      },
      false,
    );
    validateRemoteEventRaw(
      {
        kind: "item/started",
        raw: {
          params: {
            item: {
              id: "agy_tool_1_0",
              type: "toolCall",
              name: "view_file",
              tool: "view_file",
              input: "index.html",
              status: "running",
            },
          },
        },
      },
      false,
    );
    validateRemoteEventRaw(
      {
        kind: "item/completed",
        raw: {
          params: {
            item: {
              id: "agy_tool_1_0",
              type: "toolCall",
              name: "view_file",
              tool: "view_file",
              input: "index.html",
              output: "<!doctype html>",
              status: "completed",
            },
          },
        },
      },
      false,
    );
    validateRemoteEventRaw(
      {
        kind: "turn/completed",
        raw: {
          params: {
            turn: {
              id: "turn-1",
              status: "completed",
              error: null,
            },
          },
        },
      },
      false,
    );
  });
});

test("validateRemoteEventRaw accepts turn/plan/updated and tool description/background fields", () => {
  assert.doesNotThrow(() =>
    validateRemoteEventRaw(
      {
        kind: "turn/plan/updated",
        raw: {
          params: {
            plan: [
              { step: "Run unit tests", status: "completed" },
              { step: "Build release APK", status: "in_progress" },
            ],
          },
        },
      },
      false,
    ),
  );
  assert.doesNotThrow(() =>
    validateRemoteEventRaw(
      {
        kind: "item/started",
        raw: {
          params: {
            item: {
              id: "t1",
              type: "commandExecution",
              name: "run_command",
              description: "Locate agenthub remote.db path",
              background: true,
              output: "Tool is running as a background task",
              status: "running",
            },
          },
        },
      },
      false,
    ),
  );
  assert.doesNotThrow(() =>
    validateRemoteEventRaw(
      {
        kind: "item/completed",
        raw: {
          params: {
            item: {
              id: "t1",
              type: "commandExecution",
              description: "Locate agenthub remote.db path",
              background: false,
              status: "completed",
            },
          },
        },
      },
      false,
    ),
  );
});

test("parseRemoteReceipt accepts question_id and interrupt outcome fields while rejecting malformed question_id", () => {
  const parsedQuestion = parseRemoteReceipt({
    client_cmd_id: "cmd_q1",
    hub_session_id: "hub_1",
    status: "accepted",
    code: null,
    result: { question_id: "q:turn-1:0", response_sent: true },
  });
  assert.equal(parsedQuestion.result?.question_id, "q:turn-1:0");
  assert.equal(parsedQuestion.result?.response_sent, true);

  const parsedInterrupt = parseRemoteReceipt({
    client_cmd_id: "cmd_int1",
    hub_session_id: "hub_1",
    status: "accepted",
    code: null,
    result: {
      ok: true,
      interrupted: false,
      already_completed: false,
      stale_turn: true,
    },
  });
  assert.equal(parsedInterrupt.result?.ok, true);
  assert.equal(parsedInterrupt.result?.interrupted, false);
  assert.equal(parsedInterrupt.result?.stale_turn, true);

  assert.throws(
    () =>
      parseRemoteReceipt({
        client_cmd_id: "cmd_bad_q",
        hub_session_id: "hub_1",
        status: "accepted",
        code: null,
        result: { question_id: "bad/question/id", response_sent: true },
      }),
    (err: unknown) =>
      err instanceof RemoteStoreError && err.code === "invalid_receipt",
  );
});

test("RemoteContentStore enforces item/started field bounds, 512 KiB/4 MiB raw caps, and >512 models cap", () => {
  const store = new RemoteContentStore(":memory:");
  const runner = "dev_" + "e".repeat(32);
  try {
    store.register("owner-val", runner);
    const makeStarted = (item: Record<string, unknown>) => ({
      type: "event",
      event: {
        event_id: `evt-${randomUUID()}`,
        host_generation: "gen-1",
        hub_session_id: "hub-1",
        provider_session_id: "native-1",
        kind: "item/started",
        raw: { params: { item } },
      },
    });
    for (const badItem of [
      { id: "", type: "commandExecution" },
      { id: "x".repeat(257), type: "commandExecution" },
      { id: "it-1", type: "commandExecution", command: { nested: true } },
      { id: "it-2", type: "commandExecution", command: "a".repeat(4097) },
      { id: "it-3", type: "fileChange", path: "p".repeat(1025) },
      { id: "it-4", type: "thinking", text: 12345 },
      { id: "it-5", type: "thinking", text: "t".repeat(65537) },
    ]) {
      assert.throws(
        () => store.receive("owner-val", runner, 1, makeStarted(badItem)),
        /unsafe_provider_event/u,
      );
    }

    assert.throws(
      () =>
        store.receive("owner-val", runner, 1, {
          type: "event",
          event: {
            event_id: "ev-big-delta",
            host_generation: "gen-1",
            binding: null,
            hub_session_id: "hub-1",
            provider_session_id: "prov-1",
            kind: "item/agentMessage/delta",
            raw: {
              params: { itemId: "i1", delta: "x".repeat(512 * 1024 + 1) },
            },
            approval_id: null,
            question_id: null,
          },
        }),
      (err: unknown) =>
        err instanceof RemoteStoreError && err.code === "unsafe_provider_event",
    );

    const chunk200k = "a".repeat(200 * 1024);
    assert.throws(
      () =>
        store.receive("owner-val", runner, 1, {
          type: "event",
          event: {
            event_id: "ev-big-snap",
            host_generation: "gen-1",
            binding: null,
            hub_session_id: "hub-1",
            provider_session_id: "prov-1",
            kind: "history/snapshot",
            raw: {
              params: {
                items: Array.from({ length: 22 }, () => ({
                  role: "assistant",
                  text: chunk200k,
                })),
              },
            },
            approval_id: null,
            question_id: null,
          },
        }),
      (err: unknown) =>
        err instanceof RemoteStoreError && err.code === "unsafe_provider_event",
    );

    assert.throws(
      () =>
        store.receive("owner-val", runner, 1, {
          type: "models",
          host_generation: "gen-1",
          models: Array.from({ length: 513 }, (_, i) => ({ id: `m-${i}` })),
        }),
      (err: unknown) =>
        err instanceof RemoteStoreError && err.code === "invalid_models",
    );

    assert.equal(
      store.receive(
        "owner-val",
        runner,
        1,
        makeStarted({
          id: "it-ok",
          type: "commandExecution",
          command: "echo hi",
          status: "running",
        }),
      ),
      1,
    );
  } finally {
    store.close();
  }
});

test("question events, attachment dehydration retry, commandDigest canonicalization, workspace hello auth, receipt extra keys, and resumePoint JSON parsing", () => {
  const content = new RemoteContentStore(":memory:");
  try {
    const dev = makeDevice();
    content.recordDeviceName("owner-1", dev.deviceId, "Workstation");
    assert.equal(
      content.deviceNames("owner-1").get(dev.deviceId),
      "Workstation",
    );
    assert.equal(content.runnerHello("owner-1", dev.deviceId), null);
    assert.equal(
      content.workspaceStatus(
        "owner-1",
        dev.deviceId,
        "gen-1",
        "ws-demo-" + "a".repeat(16),
      ),
      "runner_not_ready",
    );

    const cmdA = parseRemoteCommand({
      client_cmd_id: "cmd-canon",
      hub_session_id: "hub-1",
      host_generation: "gen-1",
      command: { action: "send_prompt", text: "hi", effort: "high" },
    });
    const cmdB = parseRemoteCommand({
      host_generation: "gen-1",
      hub_session_id: "hub-1",
      client_cmd_id: "cmd-canon",
      command: { effort: "high", text: "hi", action: "send_prompt" },
    });
    assert.equal(commandDigest(cmdA), commandDigest(cmdB));

    assert.equal(
      isWorkspaceAuthorizedInHello(
        {
          discovery: {
            candidates: [null, { workspace_path: "ws-demo-0123456789abcdef" }],
          },
        },
        "ws-demo-0123456789abcdef",
      ),
      true,
    );

    content.submit("owner-1", dev.deviceId, cmdA);
    assert.throws(
      () =>
        content.receive("owner-1", dev.deviceId, 1, {
          type: "receipt",
          extra: "smuggled",
          receipt: {
            client_cmd_id: "cmd-canon",
            hub_session_id: "hub-1",
            status: "accepted",
            code: null,
            result: null,
          },
        }),
      /invalid_receipt/u,
    );
    content.receive("owner-1", dev.deviceId, 1, {
      type: "receipt",
      receipt: {
        client_cmd_id: "cmd-canon",
        hub_session_id: "hub-1",
        status: "accepted",
        code: null,
        result: null,
      },
    });
    assert.equal(content.commands(dev.deviceId, 0).length, 0);

    // Chat text containing literal substring must NOT fool resumePoint
    content.receive("owner-1", dev.deviceId, 2, {
      type: "event",
      event: {
        event_id: "ev-chat",
        host_generation: "gen-1",
        hub_session_id: "hub-1",
        provider_session_id: "native-1",
        kind: "item/agentMessage/delta",
        raw: {
          params: {
            itemId: "m1",
            delta: 'fake {"kind":"history/snapshot"} text',
          },
        },
      },
    });
    assert.equal(
      content.resumePoint("owner-1", dev.deviceId, "hub-1").transcript,
      null,
    );

    // question_requested / question_resolved validate without approval_id
    content.receive("owner-1", dev.deviceId, 3, {
      type: "event",
      event: {
        event_id: "q-evt-1",
        host_generation: "gen-1",
        hub_session_id: "hub-1",
        provider_session_id: "native-1",
        kind: "question_requested",
        question_id: "approval-" + "a".repeat(64),
        question: {
          question_id: "approval-" + "a".repeat(64),
          hub_session_id: "hub-1",
          host_generation: "gen-1",
          turn_id: "turn-1",
          prompt: "Choose target",
          multi_select: true,
          options: [{ label: "A" }],
        },
      },
    });
    content.receive("owner-1", dev.deviceId, 4, {
      type: "event",
      event: {
        event_id: "q-evt-2",
        host_generation: "gen-1",
        hub_session_id: "hub-1",
        provider_session_id: "native-1",
        kind: "question_resolved",
        question_id: "approval-" + "a".repeat(64),
      },
    });

    // Idempotent duplicate send_prompt succeeds after attachment dehydration
    const cmdAtt = parseRemoteCommand({
      client_cmd_id: "cmd-att-retry",
      hub_session_id: "hub-1",
      host_generation: "gen-1",
      command: {
        action: "send_prompt",
        text: "hello",
        attachments: [
          {
            name: "a.png",
            media_type: "image/png",
            encoding: "base64",
            data: "QUJDRA==",
          },
        ],
      },
    });
    const seq = content.submit("owner-1", dev.deviceId, cmdAtt).seq;
    content.receive("owner-1", dev.deviceId, 5, {
      type: "receipt",
      receipt: {
        client_cmd_id: "cmd-att-retry",
        hub_session_id: "hub-1",
        status: "accepted",
        code: null,
        result: null,
      },
    });
    assert.equal(content.submit("owner-1", dev.deviceId, cmdAtt).seq, seq);
    const hist = content.commandHistory("owner-1", dev.deviceId, "hub-1");
    const lastCmd = hist.find(
      (h) => h.command.client_cmd_id === "cmd-att-retry",
    )?.command.command;
    assert.equal(lastCmd?.action, "send_prompt");
    if (lastCmd?.action === "send_prompt") {
      assert.equal(lastCmd.attachments?.[0]?.data, "");
    }
  } finally {
    content.close();
  }
});
