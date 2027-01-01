import assert from "node:assert/strict";
import { generateKeyPairSync, sign, type KeyObject } from "node:crypto";
import test from "node:test";
import type { RemoteBinding, RemoteCommand } from "@agent-pulse/contracts";
import {
  pendingApprovals,
  type RemoteEvent,
} from "@xiaoran7/agenthub-remote-core";
import WebSocket from "ws";
import { createGatewayApp } from "../src/app.js";
import { DevelopmentIdentityAuthenticator } from "../src/auth.js";
import { RemoteContentStore } from "../src/remote-store.js";
import { InMemoryGatewayStore } from "../src/store.js";

const runner = `dev_${"b".repeat(32)}`;
const owner = "owner";
const workspaceId = "ws-example-0123456789abcdef";

function makeBinding(
  hub: string,
  providerSessionId: string,
  hostGeneration: string,
  state: RemoteBinding["execution_state"],
  turnId: string | null,
): RemoteBinding {
  return {
    hub_session_id: hub,
    provider_session_id: providerSessionId,
    workspace_path: workspaceId,
    host_generation: hostGeneration,
    control_connected: true,
    execution_state: state,
    current_turn_id: turnId,
  };
}

function makeReady(
  hostGeneration: string,
  sessions: RemoteBinding[],
  pendingApprovalsList: unknown[] = [],
) {
  return {
    type: "ready",
    host_generation: hostGeneration,
    workspaces: [workspaceId],
    sessions,
    pending_approvals: pendingApprovalsList,
  };
}

async function connectRunner(
  baseUrl: string,
  privateKey: KeyObject,
  hostGeneration: string,
) {
  const ws = new WebSocket(`${baseUrl.replace(/^http/u, "ws")}/v3/remote/ws`);
  const frames: Array<Record<string, unknown>> = [];
  let closedCode: number | null = null;
  ws.on("close", (code) => {
    closedCode = code;
  });
  ws.on("message", (raw) => {
    frames.push(JSON.parse(raw.toString("utf8")) as Record<string, unknown>);
  });
  const next = async (type: string): Promise<Record<string, unknown>> => {
    for (let attempt = 0; attempt < 500; attempt++) {
      const idx = frames.findIndex((frame) => frame.type === type);
      if (idx >= 0) return frames.splice(idx, 1)[0]!;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.fail(`missing ${type}`);
  };
  const challenge = await next("challenge");
  const signed = Buffer.from(
    `agenthub.remote.v3\n${runner}\n${String(challenge.nonce)}\n${hostGeneration}\n0`,
  );
  ws.send(
    JSON.stringify({
      type: "hello",
      runner_id: runner,
      host_generation: hostGeneration,
      received_command_seq: 0,
      signature: sign(null, signed, privateKey).toString("hex"),
      capabilities: [],
    }),
  );
  assert.equal((await next("hello_ack")).version, 3);
  return { ws, next, getClosedCode: () => closedCode };
}

test("drops stale gen-1 events and absorbs late superseded receipts across gen-1 -> gen-2", () => {
  const store = new RemoteContentStore(":memory:");
  try {
    const bindingAGen1 = makeBinding(
      "hub-A",
      "native-A",
      "gen-1",
      "running",
      "turn-A1-stale",
    );
    const bindingBGen1 = makeBinding(
      "hub-B",
      "native-B",
      "gen-1",
      "idle",
      null,
    );
    const bindingAGen2 = makeBinding(
      "hub-A",
      "native-A",
      "gen-2",
      "idle",
      null,
    );
    const bindingBGen2 = makeBinding(
      "hub-B",
      "native-B",
      "gen-2",
      "idle",
      null,
    );

    // seq=1..4 under gen-1
    store.receive(
      owner,
      runner,
      1,
      makeReady("gen-1", [bindingAGen1, bindingBGen1]),
      "gen-1",
    );
    const bufferedCmd: RemoteCommand = {
      hub_session_id: "hub-A",
      host_generation: "gen-1",
      client_cmd_id: "cmd-A-gen1-buffered",
      command: { action: "send_prompt", text: "stale buffered prompt" },
    };
    store.submit(owner, runner, bufferedCmd);
    store.receive(
      owner,
      runner,
      2,
      {
        type: "event",
        event: {
          event_id: "evt-gen1-2",
          host_generation: "gen-1",
          hub_session_id: "hub-A",
          provider_session_id: "native-A",
          kind: "turn/started",
          binding: bindingAGen1,
          raw: { params: { turn: { id: "turn-A1-stale" } } },
        },
      },
      "gen-1",
    );
    store.receive(
      owner,
      runner,
      3,
      {
        type: "event",
        event: {
          event_id: "evt-gen1-3",
          host_generation: "gen-1",
          hub_session_id: "hub-B",
          provider_session_id: "native-B",
          kind: "thread/status/changed",
          binding: bindingBGen1,
        },
      },
      "gen-1",
    );
    store.receive(
      owner,
      runner,
      4,
      makeReady("gen-1", [bindingAGen1, bindingBGen1]),
      "gen-1",
    );

    // Runner reconnects with gen-2: supersede stale gen-1 commands and ingest gen-2 ready (seq=5)
    assert.deepEqual(store.supersedeStaleCommands(runner, "gen-2"), {
      commandSeq: 0,
      dropped: 1,
    });
    assert.equal(
      store.receive(
        owner,
        runner,
        5,
        makeReady("gen-2", [bindingAGen2, bindingBGen2]),
        "gen-2",
      ),
      5,
    );

    const eventsBefore = store.events(owner, 0, runner).length;
    let notifyCount = 0;
    const unsubscribe = store.onChange(() => {
      notifyCount += 1;
    });
    try {
      // seq=6: late gen-1 event arrives under activeGeneration="gen-2"
      const ack6 = store.receive(
        owner,
        runner,
        6,
        {
          type: "event",
          event: {
            event_id: "evt-stale-6",
            host_generation: "gen-1",
            hub_session_id: "hub-A",
            provider_session_id: "native-A",
            kind: "turn/started",
            binding: bindingAGen1,
            raw: { params: { turn: { id: "turn-A1-stale" } } },
          },
        },
        "gen-2",
      );
      assert.equal(ack6, 6);
      assert.equal(
        store.events(owner, 0, runner).length - eventsBefore,
        0,
        "stale gen-1 event must not insert into remote_events",
      );
      assert.equal(
        notifyCount,
        0,
        "stale gen-1 event must not emit SSE notify",
      );
      assert.equal(
        store.session(owner, runner, "hub-A")?.host_generation,
        "gen-2",
      );
      assert.equal(
        store.session(owner, runner, "hub-A")?.execution_state,
        "idle",
      );
      assert.equal(store.watermarks(runner).received, 6);

      // seq=7: late receipt for superseded cmd-A-gen1-buffered arrives under gen-2
      const ack7 = store.receive(
        owner,
        runner,
        7,
        {
          type: "receipt",
          receipt: {
            client_cmd_id: "cmd-A-gen1-buffered",
            hub_session_id: "hub-A",
            status: "accepted",
            code: null,
            result: { binding: bindingAGen1 },
          },
        },
        "gen-2",
      );
      assert.equal(ack7, 7);
      assert.equal(
        store.events(owner, 0, runner).length - eventsBefore,
        0,
        "late superseded receipt must not insert into remote_events",
      );
      assert.equal(
        notifyCount,
        0,
        "late superseded receipt must not emit SSE notify",
      );
      assert.equal(
        store.session(owner, runner, "hub-A")?.host_generation,
        "gen-2",
      );
      assert.equal(
        store.session(owner, runner, "hub-A")?.execution_state,
        "idle",
      );
      assert.equal(store.watermarks(runner).received, 7);

      // Genuinely unknown command receipts still throw unknown_command_receipt
      assert.throws(
        () =>
          store.receive(
            owner,
            runner,
            8,
            {
              type: "receipt",
              receipt: {
                client_cmd_id: "cmd-never-existed",
                hub_session_id: "hub-A",
                status: "accepted",
                code: null,
                result: null,
              },
            },
            "gen-2",
          ),
        /unknown_command_receipt/u,
      );
    } finally {
      unsubscribe();
    }
  } finally {
    store.close();
  }
});

test("WS transport stays open without 1008 loop when late superseded receipt arrives on gen-2", async () => {
  const keys = generateKeyPairSync("ed25519");
  const publicKey = keys.publicKey
    .export({ format: "der", type: "spki" })
    .subarray(-32)
    .toString("hex");
  const devices = new InMemoryGatewayStore();
  await devices.registerDevice(owner, runner, publicKey);
  const content = new RemoteContentStore(":memory:");
  const app = createGatewayApp({
    store: devices,
    authenticator: new DevelopmentIdentityAuthenticator(),
    remoteContent: content,
  });
  const address = await app.listen({ port: 0, host: "127.0.0.1" });
  try {
    const first = await connectRunner(address, keys.privateKey, "gen-1");
    first.ws.send(
      JSON.stringify({ type: "data", seq: 1, payload: makeReady("gen-1", []) }),
    );
    assert.equal((await first.next("ack")).seq, 1);
    content.submit(owner, runner, {
      hub_session_id: "hub-A",
      host_generation: "gen-1",
      client_cmd_id: "cmd-A-gen1-buffered",
      command: { action: "send_prompt", text: "buffered" },
    });
    first.ws.terminate();

    const second = await connectRunner(address, keys.privateKey, "gen-2");
    try {
      const bindingAGen2 = makeBinding(
        "hub-A",
        "native-A",
        "gen-2",
        "idle",
        null,
      );
      second.ws.send(
        JSON.stringify({
          type: "data",
          seq: 2,
          payload: makeReady("gen-2", [bindingAGen2]),
        }),
      );
      assert.equal((await second.next("ack")).seq, 2);

      // Late gen-1 event and late superseded receipt both ack cleanly over WS
      second.ws.send(
        JSON.stringify({
          type: "data",
          seq: 3,
          payload: {
            type: "event",
            event: {
              event_id: "evt-stale-ws",
              host_generation: "gen-1",
              hub_session_id: "hub-A",
              provider_session_id: "native-A",
              kind: "turn/started",
              raw: { params: { turn: { id: "turn-A1-stale" } } },
            },
          },
        }),
      );
      assert.equal((await second.next("ack")).seq, 3);

      second.ws.send(
        JSON.stringify({
          type: "data",
          seq: 4,
          payload: {
            type: "receipt",
            receipt: {
              client_cmd_id: "cmd-A-gen1-buffered",
              hub_session_id: "hub-A",
              status: "accepted",
              code: null,
              result: null,
            },
          },
        }),
      );
      assert.equal((await second.next("ack")).seq, 4);
      second.ws.send(JSON.stringify({ type: "heartbeat" }));
      assert.equal((await second.next("heartbeat_ack")).type, "heartbeat_ack");
      assert.equal(second.getClosedCode(), null);
    } finally {
      second.ws.terminate();
    }
  } finally {
    await app.close();
  }
});

test("drops stale gen-1 receipts (receipted and unreceipted) under gen-2 without polluting remote_events or clearing pending approvals", () => {
  const store = new RemoteContentStore(":memory:");
  try {
    const bindingAGen1 = makeBinding(
      "hub-A",
      "native-A",
      "gen-1",
      "running",
      "turn-1",
    );
    const bindingAGen2 = makeBinding(
      "hub-A",
      "native-A",
      "gen-2",
      "running",
      "turn-2",
    );
    const approvalGen2 = {
      approval_id: `approval-${"2".repeat(64)}`,
      hub_session_id: "hub-A",
      host_generation: "gen-2",
      turn_id: "turn-2",
      can_approve: true,
      can_decline: true,
      tool_name: "Write",
    };

    // seq=1: gen-1 ready
    store.receive(
      owner,
      runner,
      1,
      makeReady("gen-1", [bindingAGen1]),
      "gen-1",
    );

    // Two gen-1 commands: one already receipted under gen-1, one still unreceipted
    const receiptedGen1Cmd: RemoteCommand = {
      hub_session_id: "hub-A",
      host_generation: "gen-1",
      client_cmd_id: "cmd-detach-gen1-receipted",
      command: { action: "detach_session" },
    };
    const unreceiptedGen1Cmd: RemoteCommand = {
      hub_session_id: "hub-A",
      host_generation: "gen-1",
      client_cmd_id: "cmd-detach-gen1-unreceipted",
      command: { action: "detach_session" },
    };
    store.submit(owner, runner, receiptedGen1Cmd);
    store.submit(owner, runner, unreceiptedGen1Cmd);

    // seq=2: initial gen-1 receipt for cmd-detach-gen1-receipted
    store.receive(
      owner,
      runner,
      2,
      {
        type: "receipt",
        receipt: {
          client_cmd_id: receiptedGen1Cmd.client_cmd_id,
          hub_session_id: "hub-A",
          status: "accepted",
          code: null,
          result: { detached: true },
        },
      },
      "gen-1",
    );

    // seq=3: runner reconnects as gen-2 with 1 pending approval on hub-A
    store.receive(
      owner,
      runner,
      3,
      makeReady("gen-2", [bindingAGen2], [approvalGen2]),
      "gen-2",
    );

    const eventsBefore = store.events(owner, 0, runner).length;
    assert.equal(
      (store.runnerHello(owner, runner)?.pending_approvals as unknown[]).length,
      1,
    );
    assert.equal(
      pendingApprovals(
        store.events(owner, 0, runner) as unknown as RemoteEvent[],
        "hub-A",
      ).length,
      1,
    );

    let notifyCount = 0;
    const unsubscribe = store.onChange(() => {
      notifyCount += 1;
    });
    try {
      // seq=4: late gen-1 receipt for already-receipted detach_session command
      const res4 = store.receiveBatch(
        owner,
        runner,
        [
          {
            seq: 4,
            payload: {
              type: "receipt",
              receipt: {
                client_cmd_id: receiptedGen1Cmd.client_cmd_id,
                hub_session_id: "hub-A",
                status: "accepted",
                code: null,
                result: { detached: true },
              },
            },
          },
        ],
        "gen-2",
      );
      assert.deepEqual(res4, [{ ackSeq: 4, committed: false }]);
      assert.equal(store.events(owner, 0, runner).length, eventsBefore);
      assert.equal(notifyCount, 0);
      assert.equal(store.watermarks(runner).received, 4);
      assert.equal(
        (store.runnerHello(owner, runner)?.pending_approvals as unknown[])
          .length,
        1,
      );
      assert.equal(
        pendingApprovals(
          store.events(owner, 0, runner) as unknown as RemoteEvent[],
          "hub-A",
        ).length,
        1,
      );

      // seq=5: late gen-1 receipt for unreceipted detach_session command
      const res5 = store.receiveBatch(
        owner,
        runner,
        [
          {
            seq: 5,
            payload: {
              type: "receipt",
              receipt: {
                client_cmd_id: unreceiptedGen1Cmd.client_cmd_id,
                hub_session_id: "hub-A",
                status: "accepted",
                code: null,
                result: { detached: true },
              },
            },
          },
        ],
        "gen-2",
      );
      assert.deepEqual(res5, [{ ackSeq: 5, committed: false }]);
      assert.equal(store.events(owner, 0, runner).length, eventsBefore);
      assert.equal(notifyCount, 0);
      assert.equal(store.watermarks(runner).received, 5);
      assert.equal(
        store.existingCommandInfo(owner, runner, unreceiptedGen1Cmd)?.receipted,
        false,
        "stale gen-1 receipt must not update remote_commands",
      );
      assert.equal(
        store.session(owner, runner, "hub-A")?.host_generation,
        "gen-2",
      );
      assert.equal(
        (store.runnerHello(owner, runner)?.pending_approvals as unknown[])
          .length,
        1,
      );
      assert.equal(
        pendingApprovals(
          store.events(owner, 0, runner) as unknown as RemoteEvent[],
          "hub-A",
        ).length,
        1,
      );

      // Malformed/conflicting receipts on stale commands still throw before drop
      assert.throws(
        () =>
          store.receiveBatch(
            owner,
            runner,
            [
              {
                seq: 6,
                payload: {
                  type: "receipt",
                  receipt: {
                    client_cmd_id: unreceiptedGen1Cmd.client_cmd_id,
                    hub_session_id: "hub-WRONG",
                    status: "accepted",
                    code: null,
                    result: null,
                  },
                },
              },
            ],
            "gen-2",
          ),
        /receipt_session_conflict/u,
      );
      assert.throws(
        () =>
          store.receiveBatch(
            owner,
            runner,
            [
              {
                seq: 6,
                payload: {
                  type: "receipt",
                  receipt: {
                    client_cmd_id: unreceiptedGen1Cmd.client_cmd_id,
                    hub_session_id: "hub-A",
                    status: "accepted",
                    code: null,
                    result: {
                      binding: makeBinding(
                        "hub-OTHER",
                        "native-OTHER",
                        "gen-1",
                        "idle",
                        null,
                      ),
                    },
                  },
                },
              },
            ],
            "gen-2",
          ),
        /binding_conflict/u,
      );
    } finally {
      unsubscribe();
    }
  } finally {
    store.close();
  }
});

test("persists receipts for legacy commands without host_generation when activeGeneration is set", () => {
  const store = new RemoteContentStore(":memory:");
  try {
    const bindingAGen2 = makeBinding(
      "hub-A",
      "native-A",
      "gen-2",
      "idle",
      null,
    );
    store.receive(
      owner,
      runner,
      1,
      makeReady("gen-2", [bindingAGen2]),
      "gen-2",
    );

    const legacyCmd = {
      hub_session_id: "hub-A",
      client_cmd_id: "cmd-legacy-no-gen",
      command: { action: "send_prompt", text: "hello" },
    } as unknown as RemoteCommand;
    store.submit(owner, runner, legacyCmd);

    const eventsBefore = store.events(owner, 0, runner).length;
    let notifyCount = 0;
    const unsubscribe = store.onChange(() => {
      notifyCount += 1;
    });
    try {
      const res = store.receiveBatch(
        owner,
        runner,
        [
          {
            seq: 2,
            payload: {
              type: "receipt",
              receipt: {
                client_cmd_id: legacyCmd.client_cmd_id,
                hub_session_id: "hub-A",
                status: "accepted",
                code: null,
                result: null,
              },
            },
          },
        ],
        "gen-2",
      );
      assert.deepEqual(res, [{ ackSeq: 2, committed: true }]);
      assert.equal(store.events(owner, 0, runner).length, eventsBefore + 1);
      assert.equal(notifyCount, 1);
      assert.equal(
        store.existingCommandInfo(owner, runner, legacyCmd)?.receipted,
        true,
      );
    } finally {
      unsubscribe();
    }
  } finally {
    store.close();
  }
});
