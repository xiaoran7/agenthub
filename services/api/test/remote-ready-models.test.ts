import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import test from "node:test";
import WebSocket from "ws";
import { createGatewayApp } from "../src/app.js";
import { DevelopmentIdentityAuthenticator } from "../src/auth.js";
import { RemoteContentStore } from "../src/remote-store.js";
import { InMemoryGatewayStore } from "../src/store.js";

test("v3 remote websocket accepts ready frames containing nested Codex model metadata", async () => {
  const runner = "dev_codex_nested_models_00000001";
  const keys = generateKeyPairSync("ed25519");
  const publicKey = keys.publicKey
    .export({ format: "der", type: "spki" })
    .subarray(-32)
    .toString("hex");
  const devices = new InMemoryGatewayStore();
  await devices.registerDevice("owner", runner, publicKey);
  const content = new RemoteContentStore(":memory:");
  const app = createGatewayApp({
    store: devices,
    authenticator: new DevelopmentIdentityAuthenticator(),
    remoteContent: content,
  });
  const address = await app.listen({ port: 0, host: "127.0.0.1" });
  const ws = new WebSocket(`${address.replace(/^http/, "ws")}/v3/remote/ws`);
  const frames: Array<Record<string, unknown>> = [];
  const waiters: Array<() => void> = [];
  ws.on("message", (data) => {
    frames.push(JSON.parse(data.toString("utf8")) as Record<string, unknown>);
    waiters.splice(0).forEach((resolve) => resolve());
  });
  const next = async (type: string): Promise<Record<string, unknown>> => {
    while (true) {
      const idx = frames.findIndex((f) => f.type === type);
      if (idx >= 0) return frames.splice(idx, 1)[0]!;
      await new Promise<void>((resolve) => waiters.push(resolve));
    }
  };
  try {
    const challenge = await next("challenge");
    const generation = "gen-codex-models";
    const signed = `agenthub.remote.v3\n${runner}\n${String(challenge.nonce)}\n${generation}\n0`;
    ws.send(
      JSON.stringify({
        type: "hello",
        runner_id: runner,
        host_generation: generation,
        received_command_seq: 0,
        signature: sign(null, Buffer.from(signed), keys.privateKey).toString(
          "hex",
        ),
      }),
    );
    await next("hello_ack");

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

    const ack = await next("ack");
    assert.equal(ack.seq, 1);
    assert.equal(content.watermarks(runner).received, 1);
    assert.ok(content.runnerHello("owner", runner)?.models);
  } finally {
    ws.terminate();
    await app.close();
  }
});

test("validateRemoteEventRaw accepts nested Codex error info with null httpStatusCode", async () => {
  const { validateRemoteEventRaw } =
    await import("../src/remote-event-validation.js");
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

test("validateRemoteEventRaw accepts turn/plan/updated and tool description/background fields", async () => {
  const { validateRemoteEventRaw } =
    await import("../src/remote-event-validation.js");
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
