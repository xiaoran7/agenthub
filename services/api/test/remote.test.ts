import assert from "node:assert/strict";
import { generateKeyPairSync, sign, type KeyObject } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { WebSocket } from "ws";
import { RemoteContentStore } from "../src/remote-store.js";
import { createGatewayApp } from "../src/app.js";
import {
  BearerTokenAuthenticator,
  DevelopmentIdentityAuthenticator,
} from "../src/auth.js";
import { InMemoryAccountStore, SessionAuthenticator } from "../src/accounts.js";
import { InMemoryGatewayStore } from "../src/store.js";
import type { RemoteCommand } from "@agent-pulse/contracts";

const runner = "dev_" + "a".repeat(32);

const binding = {
  hub_session_id: "hub-one",
  provider_session_id: "native-one",
  workspace_path: "ws-example-0123456789abcdef",
  host_generation: "host-one",
  control_connected: true,
  execution_state: "idle",
  current_turn_id: null,
};
const approval = {
  approval_id: `approval-${"a".repeat(64)}`,
  hub_session_id: "hub-one",
  host_generation: "host-one",
  turn_id: "turn-one",
  can_approve: true,
  can_decline: true,
};
const ready = (pending_approvals: unknown[]) => ({
  type: "ready",
  host_generation: "host-one",
  workspaces: [binding.workspace_path],
  sessions: [binding],
  pending_approvals,
});

const hostEvent = (kind: string, fields: Record<string, unknown> = {}) => ({
  event_id: `event-${kind.replaceAll("/", "-")}`,
  host_generation: "host-one",
  hub_session_id: "hub-one",
  provider_session_id: "native-one",
  kind,
  binding: null,
  approval_id: null,
  ...fields,
});

const command: RemoteCommand = {
  client_cmd_id: "cmd-one",
  hub_session_id: "hub-one",
  host_generation: "host-one",
  command: {
    action: "connect",
    mode: "create",
    workspace_path: "ws-example-0123456789abcdef",
  },
};
const receipt = {
  client_cmd_id: "cmd-one",
  hub_session_id: "hub-one",
  status: "accepted",
  code: null,
  result: { binding },
};

async function connectRunner(
  address: string,
  privateKey: KeyObject,
  hostGeneration: string,
  capabilities: string[] = [],
  receivedCommandSeq = 0,
): Promise<{
  ws: WebSocket;
  next: (type: string) => Promise<Record<string, unknown>>;
}> {
  const ws = new WebSocket(address.replace("http:", "ws:") + "/v3/remote/ws");
  const frames: Record<string, unknown>[] = [];
  ws.on("message", (data) =>
    frames.push(JSON.parse(data.toString()) as Record<string, unknown>),
  );
  const next = async (type: string): Promise<Record<string, unknown>> => {
    for (let attempt = 0; attempt < 500; attempt++) {
      const index = frames.findIndex((frame) => frame.type === type);
      if (index >= 0) return frames.splice(index, 1)[0]!;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.fail(`missing ${type}`);
  };
  const challenge = await next("challenge");
  const signed = Buffer.from(
    `agenthub.remote.v3\n${runner}\n${String(challenge.nonce)}\n${hostGeneration}\n${receivedCommandSeq}`,
  );
  ws.send(
    JSON.stringify({
      type: "hello",
      runner_id: runner,
      host_generation: hostGeneration,
      received_command_seq: receivedCommandSeq,
      signature: sign(null, signed, privateKey).toString("hex"),
      capabilities,
    }),
  );
  assert.equal((await next("hello_ack")).version, 3);
  return { ws, next };
}

test("remote content, exact duplicate detection, and commands persist across Gateway restart", () => {
  const dir = mkdtempSync(join(tmpdir(), "agenthub-remote-"));
  const path = join(dir, "remote.db");
  try {
    let store = new RemoteContentStore(path);
    store.register("owner", runner);
    assert.equal(store.submit("owner", runner, command).seq, 1);
    assert.equal(store.submit("owner", runner, command).seq, 1);
    assert.throws(
      () =>
        store.submit("owner", runner, {
          ...command,
          hub_session_id: "conflict",
        }),
      /command_id_conflict/u,
    );
    store.receive("owner", runner, 1, { type: "receipt", receipt });
    store.receive("owner", runner, 1, { type: "receipt", receipt });
    assert.throws(
      () => store.receive("owner", runner, 1, { type: "host_lost" }),
      /sequence_conflict/u,
    );
    assert.throws(
      () => store.receive("owner", runner, 3, { type: "host_lost" }),
      /sequence_gap/u,
    );
    assert.equal(store.events("owner", 0).length, 1);
    assert.equal(store.sessions("other").length, 0);
    store.close();
    store = new RemoteContentStore(path);
    assert.equal(
      store.sessions("owner")[0]?.binding.provider_session_id,
      "native-one",
    );
    assert.equal(store.watermarks(runner).received, 1);
    assert.deepEqual(
      store.commandHistory("owner", runner, "hub-one")[0]?.receipt,
      receipt,
    );
    store.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("unsafe provider receipt fields are rejected before persistence", () => {
  const store = new RemoteContentStore(":memory:");
  try {
    const unsafeCommand = { ...command, client_cmd_id: "cmd-unsafe" };
    const unsafeReceipt = {
      ...receipt,
      client_cmd_id: unsafeCommand.client_cmd_id,
      result: {
        ...receipt.result,
        provider_response: {
          thread: { id: "native-one", cwd: "C:/Users/alice/private" },
          access_token: "usable-secret",
        },
      },
    };
    store.submit("owner", runner, unsafeCommand);
    assert.throws(
      () =>
        store.receive("owner", runner, 1, {
          type: "receipt",
          receipt: unsafeReceipt,
        }),
      /invalid_receipt/u,
    );
    assert.equal(store.watermarks(runner).received, 0);
    assert.equal(
      store.commandHistory("owner", runner, "hub-one")[0]?.receipt,
      null,
    );
  } finally {
    store.close();
  }
});

test("approval snapshots replace state and unsafe approval events never persist", () => {
  const store = new RemoteContentStore(":memory:");
  try {
    store.register("owner", runner);
    assert.throws(
      () => store.receive("owner", runner, 1, { type: "receipt", receipt }),
      /unknown_command_receipt/u,
    );

    store.receive("owner", runner, 1, ready([approval]));
    assert.deepEqual(store.runners("owner")[0]?.hello?.pending_approvals, [
      approval,
    ]);
    assert.deepEqual(
      store
        .events("owner", 0, runner, "hub-one")
        .map((item) => item.payload.type),
      ["ready"],
    );

    store.receive("owner", runner, 2, {
      type: "event",
      event: hostEvent("approval_requested", {
        event_id: "event-one",
        approval_id: approval.approval_id,
        approval,
        binding,
      }),
    });
    assert.throws(
      () =>
        store.receive("owner", runner, 3, {
          type: "event",
          event: hostEvent("approval_requested", {
            approval_id: approval.approval_id,
            approval,
            raw: { id: 7, params: { command: "private" } },
          }),
        }),
      /unsafe_approval_event/u,
    );
    assert.throws(
      () =>
        store.receive("owner", runner, 3, {
          type: "event",
          event: hostEvent("provider_request", {
            raw: { id: "provider-secret", params: {} },
          }),
        }),
      /unsafe_provider_event/u,
    );
    assert.throws(
      () =>
        store.receive("owner", runner, 3, {
          type: "event",
          event: hostEvent("item/completed", {
            raw: {
              params: {
                item: {
                  id: "tool-one",
                  type: "commandExecution",
                  command: "cat C:/Users/alice/.env",
                  aggregatedOutput: "usable-secret",
                },
              },
            },
          }),
        }),
      /unsafe_provider_event/u,
    );
    // A started tool row may carry the command it is about to run, but only
    // the render fields the console understands.
    assert.throws(
      () =>
        store.receive("owner", runner, 3, {
          type: "event",
          event: hostEvent("item/started", {
            raw: {
              params: {
                item: {
                  id: "tool-two",
                  type: "commandExecution",
                  input: { secret: "usable-secret" },
                },
              },
            },
          }),
        }),
      /unsafe_provider_event/u,
    );
    // Context capacity is two integers; provider bookkeeping around them is
    // not something the console renders, so it never reaches storage.
    assert.throws(
      () =>
        store.receive("owner", runner, 3, {
          type: "event",
          event: hostEvent("thread/tokenUsage/updated", {
            raw: {
              params: {
                tokenUsage: {
                  used: 42000,
                  window: 200000,
                  internalBreakdown: "usable-secret",
                },
              },
            },
          }),
        }),
      /unsafe_provider_event/u,
    );
    for (const extra of [
      { command: "private command" },
      { diff: "private diff" },
      { request_id: 7 },
    ]) {
      assert.throws(
        () =>
          store.receive("owner", runner, 3, {
            type: "event",
            event: {
              event_id: "event-unsafe",
              host_generation: "host-one",
              hub_session_id: "hub-one",
              provider_session_id: "native-one",
              kind: "approval_requested",
              approval_id: approval.approval_id,
              approval,
              binding: null,
              ...extra,
            },
          }),
        /invalid_event/u,
      );
    }
    assert.throws(
      () =>
        store.receive("owner", runner, 3, {
          type: "event",
          event: {
            event_id: "event-mismatch",
            host_generation: "host-other",
            hub_session_id: "hub-one",
            provider_session_id: "native-one",
            kind: "approval_requested",
            approval_id: approval.approval_id,
            approval,
            binding: null,
          },
        }),
      /invalid_approval_event/u,
    );
    assert.throws(
      () =>
        store.receive("owner", runner, 3, {
          type: "event",
          event: {
            event_id: "event-envelope",
            host_generation: "host-one",
            hub_session_id: "hub-one",
            provider_session_id: "native-one",
            kind: "approval_requested",
            approval_id: approval.approval_id,
            approval,
            binding: null,
          },
          provider_response: { token: "secret" },
        }),
      /invalid_event/u,
    );
    assert.equal(store.watermarks(runner).received, 2);

    store.receive("owner", runner, 3, ready([]));
    assert.deepEqual(store.runners("owner")[0]?.hello?.pending_approvals, []);
    assert.deepEqual(
      store
        .events("owner", 0, runner, "hub-one")
        .map((item) => item.payload.type),
      ["ready", "event", "ready"],
    );
  } finally {
    store.close();
  }
});

test("ready rejects malformed or duplicate workspace identifiers atomically", () => {
  const store = new RemoteContentStore(":memory:");
  try {
    for (const workspaces of [
      [7],
      ["D:/private"],
      ["ws-example-short"],
      [binding.workspace_path, binding.workspace_path],
    ]) {
      assert.throws(
        () => store.receive("owner", runner, 1, { ...ready([]), workspaces }),
        /invalid_ready/u,
      );
      assert.equal(store.watermarks(runner).received, 0);
    }
    store.receive("owner", runner, 1, ready([]));
    assert.equal(store.watermarks(runner).received, 1);
  } finally {
    store.close();
  }
});

test("ready snapshots replace current bindings and stale generations cannot overwrite them", () => {
  const store = new RemoteContentStore(":memory:");
  const second = {
    ...binding,
    hub_session_id: "hub-two",
    provider_session_id: "native-two",
  };
  try {
    store.receive(
      "owner",
      runner,
      1,
      { ...ready([]), sessions: [binding, second] },
      "host-one",
    );
    store.receive(
      "owner",
      runner,
      2,
      { ...ready([]), sessions: [second] },
      "host-one",
    );
    assert.deepEqual(store.session("owner", runner, "hub-one"), {
      ...binding,
      control_connected: false,
      execution_state: "unknown",
      current_turn_id: null,
    });

    store.receive(
      "owner",
      runner,
      3,
      {
        type: "event",
        event: hostEvent("turn/started", {
          host_generation: "host-old",
          hub_session_id: "hub-two",
          provider_session_id: "native-two",
          binding: {
            ...second,
            host_generation: "host-old",
            execution_state: "running",
            current_turn_id: "turn-stale",
          },
        }),
      },
      "host-one",
    );
    assert.deepEqual(store.session("owner", runner, "hub-two"), second);
    assert.equal(store.watermarks(runner).received, 3);
    store.receive(
      "owner",
      runner,
      4,
      { ...ready([]), host_generation: "host-old", sessions: [] },
      "host-one",
    );
    assert.equal(store.watermarks(runner).received, 4);
    assert.equal(store.runners("owner")[0]?.hello?.host_generation, "host-one");
    assert.deepEqual(store.session("owner", runner, "hub-two"), second);
    store.receive("owner", runner, 5, ready([]), "host-one");
    assert.equal(store.watermarks(runner).received, 5);
  } finally {
    store.close();
  }
});

test("device challenge, owner scope, command receipts, and revocation over real WebSocket", async (t) => {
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
  const ws = new WebSocket(address.replace("http:", "ws:") + "/v3/remote/ws");
  t.after(async () => {
    ws.terminate();
    await app.close();
  });
  const frames: Record<string, unknown>[] = [];
  ws.on("message", (data) =>
    frames.push(JSON.parse(data.toString()) as Record<string, unknown>),
  );
  const next = async (type: string): Promise<Record<string, unknown>> => {
    for (let attempt = 0; attempt < 500; attempt++) {
      const index = frames.findIndex((frame) => frame.type === type);
      if (index >= 0) return frames.splice(index, 1)[0]!;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.fail(`missing ${type}`);
  };
  const challenge = await next("challenge");
  const signed = Buffer.from(
    `agenthub.remote.v3\n${runner}\n${String(challenge.nonce)}\nhost-one\n0`,
  );
  ws.send(
    JSON.stringify({
      type: "hello",
      runner_id: runner,
      host_generation: "host-one",
      received_command_seq: 0,
      signature: sign(null, signed, keys.privateKey).toString("hex"),
    }),
  );
  assert.equal((await next("hello_ack")).version, 3);
  ws.send(JSON.stringify({ type: "data", seq: 1, payload: ready([]) }));
  assert.equal((await next("ack")).seq, 1);
  const url = `/v3/remote/runners/${runner}/commands`;
  assert.equal(
    (
      await app.inject({
        method: "POST",
        url,
        headers: { "x-user-id": "other" },
        payload: command,
      })
    ).statusCode,
    404,
  );
  assert.equal(
    (
      await app.inject({
        method: "POST",
        url,
        headers: { "x-user-id": "owner" },
        payload: command,
      })
    ).statusCode,
    202,
  );
  assert.deepEqual((await next("command")).command, command);
  ws.send(
    JSON.stringify({
      type: "data",
      seq: 2,
      payload: { type: "receipt", receipt },
    }),
  );
  assert.equal((await next("ack")).seq, 2);
  ws.send(
    JSON.stringify({
      type: "data",
      seq: 3,
      payload: {
        type: "event",
        event: hostEvent("item/completed", {
          raw: {
            params: {
              item: {
                id: "large-tool",
                type: "commandExecution",
              },
            },
          },
        }),
      },
    }),
  );
  assert.equal((await next("ack")).seq, 3);
  const events = (
    await app.inject({
      url: "/v3/remote/events",
      headers: { "x-user-id": "owner" },
    })
  ).json().events;
  const completedEvent = events.find(
    (entry: { payload?: { event?: { kind?: string } } }) =>
      entry.payload?.event?.kind === "item/completed",
  );
  assert.deepEqual(completedEvent?.payload.event.raw.params.item, {
    id: "large-tool",
    type: "commandExecution",
  });
  const own = await app.inject({
    url: "/v3/remote/sessions",
    headers: { "x-user-id": "owner" },
  });
  assert.equal(
    own.json().sessions[0].binding.provider_session_id,
    "native-one",
  );
  const other = await app.inject({
    url: "/v3/remote/events",
    headers: { "x-user-id": "other" },
  });
  assert.equal(other.json().events.length, 0);
  assert.equal(
    (await app.inject({ url: "/v3/remote/sessions" })).statusCode,
    401,
  );
  await devices.revokeDevice("owner", runner);
  ws.send(JSON.stringify({ type: "heartbeat" }));
  assert.equal((await next("error")).code, "device_not_found");
});

test("native identity cannot silently change on the same Hub binding", () => {
  const store = new RemoteContentStore(":memory:");
  try {
    store.submit("owner", runner, command);
    store.receive("owner", runner, 1, { type: "receipt", receipt });
    assert.throws(
      () =>
        store.receive("owner", runner, 2, {
          type: "event",
          event: hostEvent("turn/started", {
            provider_session_id: "different",
            binding: { ...binding, provider_session_id: "different" },
          }),
        }),
      /native_identity_changed/u,
    );
    assert.equal(store.watermarks(runner).received, 1);
  } finally {
    store.close();
  }
});

test("a durably queued command stays 202 through immediate backpressure and idempotent retry", async () => {
  const keys = generateKeyPairSync("ed25519");
  const publicKey = keys.publicKey
    .export({ format: "der", type: "spki" })
    .subarray(-32)
    .toString("hex");
  const devices = new InMemoryGatewayStore();
  await devices.registerDevice("owner", runner, publicKey);
  const content = new RemoteContentStore(":memory:");
  let backpressured = false;
  const app = createGatewayApp({
    store: devices,
    authenticator: new DevelopmentIdentityAuthenticator(),
    remoteContent: content,
    remoteRoutes: { isBackpressured: () => backpressured },
  });
  const address = await app.listen({ port: 0, host: "127.0.0.1" });
  const { ws, next } = await connectRunner(
    address,
    keys.privateKey,
    "host-one",
  );
  try {
    ws.send(JSON.stringify({ type: "data", seq: 1, payload: ready([]) }));
    assert.equal((await next("ack")).seq, 1);
    backpressured = true;
    const first = await app.inject({
      method: "POST",
      url: `/v3/remote/runners/${runner}/commands`,
      headers: { "x-user-id": "owner" },
      payload: command,
    });
    assert.equal(first.statusCode, 202);
    assert.equal(first.json().seq, 1);
    assert.equal(content.watermarks(runner).command_seq, 1);

    const retry = await app.inject({
      method: "POST",
      url: `/v3/remote/runners/${runner}/commands`,
      headers: { "x-user-id": "owner" },
      payload: command,
    });
    assert.equal(retry.statusCode, 202);
    assert.equal(retry.json().seq, 1);
    assert.equal(content.watermarks(runner).command_seq, 1);

    backpressured = false;
    ws.send(JSON.stringify({ type: "heartbeat" }));
    assert.equal((await next("heartbeat_ack")).type, "heartbeat_ack");
    assert.deepEqual((await next("command")).command, command);
  } finally {
    ws.terminate();
    await app.close();
  }
});

test("a missing receipt is recovered without reapplying the command or old binding", async () => {
  const keys = generateKeyPairSync("ed25519");
  const publicKey = keys.publicKey
    .export({ format: "der", type: "spki" })
    .subarray(-32)
    .toString("hex");
  const devices = new InMemoryGatewayStore();
  await devices.registerDevice("owner", runner, publicKey);
  const content = new RemoteContentStore(":memory:");
  const current = { ...binding, control_connected: false };
  content.submit("owner", runner, command);
  const fresh = { ...command, client_cmd_id: "cmd-fresh" };
  content.submit("owner", runner, fresh);
  content.receive("owner", runner, 1, { ...ready([]), sessions: [current] });
  const app = createGatewayApp({
    store: devices,
    authenticator: new DevelopmentIdentityAuthenticator(),
    remoteContent: content,
  });
  const address = await app.listen({ port: 0, host: "127.0.0.1" });
  const legacy = await connectRunner(
    address,
    keys.privateKey,
    "host-one",
    [],
    1,
  );
  try {
    assert.deepEqual(await legacy.next("command"), {
      type: "command",
      seq: 2,
      command: fresh,
    });
    const { ws, next } = await connectRunner(
      address,
      keys.privateKey,
      "host-one",
      ["receipt_replay"],
      1,
    );
    try {
      assert.deepEqual(await next("command"), {
        type: "command",
        seq: 1,
        command,
        receipt_replay: true,
      });
      assert.deepEqual(await next("command"), {
        type: "command",
        seq: 2,
        command: fresh,
      });
      for (const [seq, replay] of [
        [2, true],
        [3, false],
      ] as const) {
        ws.send(
          JSON.stringify({
            type: "data",
            seq,
            payload: {
              type: "receipt",
              receipt,
              ...(replay ? { receipt_replay: true } : {}),
            },
          }),
        );
        assert.equal((await next("ack")).seq, seq);
        assert.deepEqual(
          content.commandHistory("owner", runner, "hub-one")[0]?.receipt,
          receipt,
        );
        assert.equal(
          content.session("owner", runner, "hub-one")?.control_connected,
          false,
        );
        assert.deepEqual(
          content.events("owner", seq - 1)[0]?.payload,
          replay
            ? {
                type: "receipt",
                receipt_replay: true,
                receipt: { ...receipt, result: {} },
              }
            : {
                type: "receipt",
                receipt,
              },
        );
      }
    } finally {
      ws.terminate();
    }
  } finally {
    legacy.ws.terminate();
    await app.close();
  }
});

test("a new Host generation replaces the old socket without stale close unregistering it", async () => {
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
  const oldConnection = await connectRunner(
    address,
    keys.privateKey,
    "host-one",
  );
  const oldClosed = new Promise<void>((resolve) =>
    oldConnection.ws.once("close", () => resolve()),
  );
  const currentConnection = await connectRunner(
    address,
    keys.privateKey,
    "host-two",
  );
  try {
    await oldClosed;
    currentConnection.ws.send(
      JSON.stringify({
        type: "data",
        seq: 1,
        payload: ready([]),
      }),
    );
    assert.equal((await currentConnection.next("ack")).seq, 1);
    assert.equal(content.runners("owner")[0]?.hello, null);
    const currentBinding = { ...binding, host_generation: "host-two" };
    currentConnection.ws.send(
      JSON.stringify({
        type: "data",
        seq: 2,
        payload: {
          ...ready([]),
          host_generation: "host-two",
          sessions: [currentBinding],
        },
      }),
    );
    assert.equal((await currentConnection.next("ack")).seq, 2);
    currentConnection.ws.send(JSON.stringify({ type: "heartbeat" }));
    assert.equal(
      (await currentConnection.next("heartbeat_ack")).type,
      "heartbeat_ack",
    );
    const sessions = await app.inject({
      url: "/v3/remote/sessions",
      headers: { "x-user-id": "owner" },
    });
    assert.equal(sessions.json().runners[0].online, true);
    assert.equal(sessions.json().sessions[0].binding.control_connected, true);
    assert.equal(
      sessions.json().sessions[0].binding.host_generation,
      "host-two",
    );
  } finally {
    oldConnection.ws.terminate();
    currentConnection.ws.terminate();
    await app.close();
  }
});

test("a connected Runner is online in the device list even without HTTP heartbeats", async () => {
  const keys = generateKeyPairSync("ed25519");
  const publicKey = keys.publicKey
    .export({ format: "der", type: "spki" })
    .subarray(-32)
    .toString("hex");
  // `web`/`daemon` only open the v3 stream and never call the HTTP heartbeat
  // endpoint, so `last_seen_at` stays at pairing time. Advancing the clock past
  // the staleness window reproduces that: the store alone says offline while
  // the Runner is connected.
  let now = new Date("2026-07-28T00:00:00Z");
  const devices = new InMemoryGatewayStore(() => now);
  await devices.registerDevice("owner", runner, publicKey);
  now = new Date("2026-07-28T00:05:00Z");
  const content = new RemoteContentStore(":memory:");
  const app = createGatewayApp({
    store: devices,
    authenticator: new DevelopmentIdentityAuthenticator(),
    remoteContent: content,
  });
  const address = await app.listen({ port: 0, host: "127.0.0.1" });
  const readOnline = async (): Promise<boolean> => {
    const listed = await app.inject({
      url: "/v1/devices",
      headers: { "x-user-id": "owner" },
    });
    return listed.json().devices[0].online as boolean;
  };
  assert.equal(await readOnline(), false, "a stale heartbeat alone is offline");
  const connection = await connectRunner(address, keys.privateKey, "host-one");
  try {
    assert.equal(await readOnline(), true, "the live stream is the presence");
    const closed = new Promise<void>((resolve) =>
      connection.ws.once("close", () => resolve()),
    );
    connection.ws.terminate();
    await closed;
    // The stream closing has to take presence with it, otherwise a dead
    // Runner would keep reading as online until the process restarts.
    for (let attempt = 0; attempt < 100; attempt++) {
      if (!(await readOnline())) return;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.fail("a closed stream must clear presence");
  } finally {
    connection.ws.terminate();
    await app.close();
  }
});

test("a restarted Host supersedes commands addressed to its previous generation", async () => {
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
  const first = await connectRunner(address, keys.privateKey, "host-one");
  try {
    first.ws.send(JSON.stringify({ type: "data", seq: 1, payload: ready([]) }));
    assert.equal((await first.next("ack")).seq, 1);
    // Two commands are queued for the Host that is about to restart.
    for (const id of ["cmd-stale-one", "cmd-stale-two"])
      content.submit("owner", runner, {
        ...command,
        client_cmd_id: id,
        host_generation: "host-one",
      });
    assert.equal(content.watermarks(runner).command_seq, 2);
    first.ws.terminate();

    // The restarted Host signs in with a new generation. The queued commands
    // name the old one, so they can never be applied and must not be replayed.
    const second = await connectRunner(address, keys.privateKey, "host-two");
    try {
      second.ws.send(
        JSON.stringify({ type: "data", seq: 1, payload: ready([]) }),
      );
      assert.equal((await second.next("ack")).seq, 1);
      second.ws.send(JSON.stringify({ type: "heartbeat" }));
      assert.equal((await second.next("heartbeat_ack")).type, "heartbeat_ack");
      assert.equal(
        content
          .commandHistory("owner", runner, "hub-one")
          .filter((row) => row.receipt === null).length,
        0,
        "a stale command must not be delivered to the new generation",
      );
      assert.equal(content.watermarks(runner).command_seq, 0);

      // A command written for the live generation is still delivered.
      const current = {
        ...command,
        client_cmd_id: "cmd-current",
        host_generation: "host-two",
      } satisfies RemoteCommand;
      content.submit("owner", runner, current);
      second.ws.send(JSON.stringify({ type: "heartbeat" }));
      assert.deepEqual((await second.next("command")).command, current);
    } finally {
      second.ws.terminate();
    }
  } finally {
    await app.close();
  }
});

test("a restarted Host keeps commands that already have a receipt", () => {
  const content = new RemoteContentStore(":memory:");
  try {
    content.submit("owner", runner, command);
    content.receive("owner", runner, 1, { type: "receipt", receipt });

    // `command_seq` never moves backwards past history the console already
    // showed as applied, so the receipt stays readable.
    assert.deepEqual(content.supersedeStaleCommands(runner, "host-two"), {
      commandSeq: 1,
      dropped: 0,
    });
    assert.equal(content.commandHistory("owner", runner, "hub-one").length, 1);
  } finally {
    content.close();
  }
});

test("connect commands require the current ready generation and workspace authorization", async () => {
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
  const { ws, next } = await connectRunner(
    address,
    keys.privateKey,
    "host-one",
  );
  try {
    const create = {
      ...command,
      client_cmd_id: "connect-guarded",
      host_generation: "host-one",
      command: {
        action: "connect",
        mode: "create",
        workspace_path: binding.workspace_path,
      },
    } satisfies RemoteCommand;
    const beforeReady = await app.inject({
      method: "POST",
      url: `/v3/remote/runners/${runner}/commands`,
      headers: { "x-user-id": "owner" },
      payload: create,
    });
    assert.equal(beforeReady.json().error, "runner_not_ready");
    ws.send(JSON.stringify({ type: "data", seq: 1, payload: ready([]) }));
    assert.equal((await next("ack")).seq, 1);
    const preview = {
      ...create,
      client_cmd_id: "preview-legacy",
      command: {
        action: "connect",
        mode: "preview",
        workspace_path: binding.workspace_path,
        provider_session_id: "01a10000-1111-4222-8333-555555555555",
      },
    } satisfies RemoteCommand;
    const legacy = await app.inject({
      method: "POST",
      url: `/v3/remote/runners/${runner}/commands`,
      headers: { "x-user-id": "owner" },
      payload: preview,
    });
    assert.equal(legacy.json().error, "runner_upgrade_required");
    assert.equal(content.watermarks(runner).command_seq, 0);
    const unauthorized = await app.inject({
      method: "POST",
      url: `/v3/remote/runners/${runner}/commands`,
      headers: { "x-user-id": "owner" },
      payload: {
        ...create,
        client_cmd_id: "connect-unauthorized",
        command: {
          ...create.command,
          workspace_path: "ws-other-0123456789abcdef",
        },
      },
    });
    assert.equal(unauthorized.json().error, "workspace_not_authorized");
    const accepted = await app.inject({
      method: "POST",
      url: `/v3/remote/runners/${runner}/commands`,
      headers: { "x-user-id": "owner" },
      payload: create,
    });
    assert.equal(accepted.statusCode, 202);
    const upgraded = await connectRunner(address, keys.privateKey, "host-one", [
      "codex_session_control",
    ]);
    try {
      const snapshot = await app.inject({
        method: "GET",
        url: "/v3/remote/sessions",
        headers: { "x-user-id": "owner" },
      });
      assert.equal(snapshot.json().runners[0].codex_session_control, true);
      const allowed = await app.inject({
        method: "POST",
        url: `/v3/remote/runners/${runner}/commands`,
        headers: { "x-user-id": "owner" },
        payload: preview,
      });
      assert.equal(allowed.statusCode, 202);
      assert.deepEqual((await upgraded.next("command")).command, create);
      assert.deepEqual((await upgraded.next("command")).command, preview);
    } finally {
      upgraded.ws.terminate();
    }
  } finally {
    ws.terminate();
    await app.close();
  }
});

test("an accepted command retry is acknowledged while Runner is offline, without adding work", async () => {
  const devices = new InMemoryGatewayStore();
  await devices.registerDevice("owner", runner, "a".repeat(64));
  const content = new RemoteContentStore(":memory:");
  content.register("owner", runner);
  content.submit("owner", runner, command);
  const app = createGatewayApp({
    store: devices,
    authenticator: new DevelopmentIdentityAuthenticator(),
    remoteContent: content,
  });
  try {
    const response = await app.inject({
      method: "POST",
      url: `/v3/remote/runners/${runner}/commands`,
      headers: { "x-user-id": "owner" },
      payload: command,
    });
    assert.equal(response.statusCode, 202);
    assert.equal(response.json().seq, 1);
    assert.equal(content.watermarks(runner).command_seq, 1);
    const next = await app.inject({
      method: "POST",
      url: `/v3/remote/runners/${runner}/commands`,
      headers: { "x-user-id": "owner" },
      payload: { ...command, client_cmd_id: "new" },
    });
    assert.equal(next.json().error, "runner_offline");
  } finally {
    await app.close();
  }
});

test("command history filters by the projected session id and upgrades old databases", () => {
  const dir = mkdtempSync(join(tmpdir(), "agenthub-hub-"));
  const path = join(dir, "remote.sqlite");
  const scoped = (hub: string, n: number): RemoteCommand => ({
    ...command,
    client_cmd_id: `cmd-${hub}-${n}`,
    hub_session_id: hub,
  });
  try {
    // A database with the pre-upgrade shape: no `hub` column, no index on it.
    const legacy = new DatabaseSync(path);
    legacy.exec(`CREATE TABLE remote_runners (runner TEXT PRIMARY KEY, owner TEXT NOT NULL, received INTEGER NOT NULL DEFAULT 0, command_seq INTEGER NOT NULL DEFAULT 0, command_ack INTEGER NOT NULL DEFAULT 0, hello TEXT);
      CREATE TABLE remote_commands (runner TEXT NOT NULL, cmd_id TEXT NOT NULL, seq INTEGER NOT NULL, body TEXT NOT NULL, receipt TEXT, PRIMARY KEY(runner,cmd_id), UNIQUE(runner,seq));`);
    const insert = legacy.prepare(
      "INSERT INTO remote_commands(runner,cmd_id,seq,body) VALUES (?,?,?,?)",
    );
    for (const [n, item] of [
      scoped("hub-one", 1),
      scoped("hub-two", 2),
      scoped("hub-one", 3),
    ].entries())
      insert.run(runner, item.client_cmd_id, n + 1, JSON.stringify(item));
    legacy
      .prepare(
        "INSERT INTO remote_runners(runner,owner,command_seq) VALUES (?,?,?)",
      )
      .run(runner, "owner", 3);
    legacy.close();

    // Opening it migrates the rows in place: history stays exact per session.
    const store = new RemoteContentStore(path);
    try {
      assert.deepEqual(
        store
          .commandHistory("owner", runner, "hub-one")
          .map((row) => row.command.client_cmd_id),
        ["cmd-hub-one-1", "cmd-hub-one-3"],
      );
      assert.deepEqual(
        store
          .commandHistory("owner", runner, "hub-two")
          .map((row) => row.command.client_cmd_id),
        ["cmd-hub-two-2"],
      );
      assert.equal(
        store.commandHistory("owner", runner, "hub-missing").length,
        0,
      );

      // Newly submitted commands project the same column and are filtered by it.
      store.submit("owner", runner, scoped("hub-two", 4));
      assert.equal(store.commandHistory("owner", runner, "hub-two").length, 2);
      assert.equal(store.commandHistory("owner", runner, "hub-one").length, 2);
    } finally {
      store.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the remote API resolves a session cookie to its owner and ignores the development header", async () => {
  const keys = generateKeyPairSync("ed25519");
  const publicKey = keys.publicKey
    .export({ format: "der", type: "spki" })
    .subarray(-32)
    .toString("hex");
  const accounts = new InMemoryAccountStore();
  const devices = new InMemoryGatewayStore();
  const content = new RemoteContentStore(":memory:");
  const app = createGatewayApp({
    store: devices,
    accounts,
    authenticator: new SessionAuthenticator(accounts),
    remoteContent: content,
  });
  try {
    const registered = await app.inject({
      method: "POST",
      url: "/v1/auth/register",
      payload: {
        email: "owner@example.com",
        password: "correct horse battery staple",
        display_name: "Owner",
      },
    });
    assert.equal(registered.statusCode, 201);
    const cookie = String(registered.headers["set-cookie"]).split(";", 1)[0]!;
    const userId = registered.json().user.user_id as string;

    // The device belongs to the signed-in account's workspace.
    await devices.registerDevice(userId, runner, publicKey);
    const address = await app.listen({ port: 0, host: "127.0.0.1" });
    const { ws, next } = await connectRunner(
      address,
      keys.privateKey,
      "host-one",
    );
    try {
      ws.send(JSON.stringify({ type: "data", seq: 1, payload: ready([]) }));
      assert.equal((await next("ack")).seq, 1);

      // The session cookie is the console's only identity, so the snapshot
      // must be scoped to the cookie's owner.
      const viaCookie = await app.inject({
        method: "GET",
        url: "/v3/remote/sessions",
        headers: { cookie },
      });
      assert.equal(viaCookie.statusCode, 200);
      const body = viaCookie.json();
      assert.equal(body.runners.length, 1);
      assert.equal(body.runners[0].runner_id, runner);
      assert.equal(body.sessions.length, 1);

      // A stale development header must not re-scope the request away from
      // the signed-in owner.
      const viaStaleHeader = await app.inject({
        method: "GET",
        url: "/v3/remote/sessions",
        headers: { cookie, "x-user-id": "someone-else" },
      });
      assert.equal(viaStaleHeader.statusCode, 200);
      assert.equal(viaStaleHeader.json().runners.length, 1);
      assert.equal(viaStaleHeader.json().sessions.length, 1);
    } finally {
      ws.terminate();
    }

    // A signed-out console must be asked to sign in again, not silently
    // answered from the deployment owner's scope.
    const loggedOut = await app.inject({
      method: "POST",
      url: "/v1/auth/logout",
      headers: { cookie },
    });
    assert.equal(loggedOut.statusCode, 204);
    const afterLogout = await app.inject({
      method: "GET",
      url: "/v3/remote/sessions",
      headers: { cookie },
    });
    assert.equal(afterLogout.statusCode, 401);
  } finally {
    await app.close();
  }
});

test("an expired session cookie is not answered from the deployment owner", async () => {
  const accounts = new InMemoryAccountStore();
  const devices = new InMemoryGatewayStore();
  const content = new RemoteContentStore(":memory:");
  // The legacy self-host profile: a deployment-wide bearer token plus
  // accounts. The web proxy forwards both the cookie and the token, so a
  // signed-out browser still authenticates at the Gateway — the cookie must
  // still decide the scope, or the console shows the wrong owner's devices.
  const accessToken = "t".repeat(48);
  const app = createGatewayApp({
    store: devices,
    accounts,
    authenticator: new BearerTokenAuthenticator(
      "deployment-owner",
      accessToken,
    ),
    remoteContent: content,
  });
  try {
    const registered = await app.inject({
      method: "POST",
      url: "/v1/auth/register",
      payload: {
        email: "owner@example.com",
        password: "correct horse battery staple",
        display_name: "Owner",
      },
    });
    assert.equal(registered.statusCode, 201);
    const cookie = String(registered.headers["set-cookie"]).split(";", 1)[0]!;
    const userId = registered.json().user.user_id as string;
    await devices.registerDevice(userId, runner, "a".repeat(64));

    const bearer = { authorization: `Bearer ${accessToken}` };
    // Without a cookie the deployment owner is the only identity there is.
    const withoutCookie = await app.inject({
      method: "GET",
      url: "/v3/remote/sessions",
      headers: bearer,
    });
    assert.equal(withoutCookie.statusCode, 200);
    assert.equal(withoutCookie.json().runners.length, 0);

    // A cookie that no longer resolves must not silently re-scope the request
    // to the deployment owner.
    const loggedOut = await app.inject({
      method: "POST",
      url: "/v1/auth/logout",
      headers: { cookie },
    });
    assert.equal(loggedOut.statusCode, 204);
    const withStaleCookie = await app.inject({
      method: "GET",
      url: "/v3/remote/sessions",
      headers: { cookie, ...bearer },
    });
    assert.equal(withStaleCookie.statusCode, 401);
  } finally {
    await app.close();
  }
});

test("the remote content stream delivers a Runner frame without waiting for its fallback timer", async () => {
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
  const { ws, next } = await connectRunner(
    address,
    keys.privateKey,
    "host-one",
  );
  const controller = new AbortController();
  try {
    const response = await fetch(`${address}/v3/remote/stream?after=0`, {
      headers: { "x-user-id": "owner", accept: "text/event-stream" },
      signal: controller.signal,
    });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("content-type"), "text/event-stream");
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    let buffered = "";
    const readFrame = async (needle: string): Promise<string> => {
      const deadline = Date.now() + 2_000;
      while (Date.now() < deadline) {
        const boundary = buffered.indexOf("\n\n");
        if (boundary >= 0) {
          const frame = buffered.slice(0, boundary);
          buffered = buffered.slice(boundary + 2);
          if (frame.includes(needle)) return frame;
          continue;
        }
        const chunk = await reader.read();
        if (chunk.done) assert.fail("the stream closed before the frame");
        buffered += decoder.decode(chunk.value, { stream: true });
      }
      assert.fail(`the stream never carried ${needle}`);
    };
    // A stored frame is pushed by the store's own notice. The route's
    // safety-net timer measures ten seconds, so a frame that arrives well
    // inside that window can only have come from the notice.
    ws.send(JSON.stringify({ type: "data", seq: 1, payload: ready([]) }));
    assert.equal((await next("ack")).seq, 1);
    const frame = await readFrame("event: remote");
    assert.match(frame, /^id: \d+/m);
  } finally {
    controller.abort();
    ws.terminate();
    await app.close();
  }
});

test("delegated command status is scoped and available before a session exists", async () => {
  const content = new RemoteContentStore(":memory:");
  const store = new InMemoryGatewayStore();
  const owner = "owner";
  await store.registerDevice(owner, runner, "a".repeat(64));
  const app = createGatewayApp({
    store,
    authenticator: new DevelopmentIdentityAuthenticator(),
    remoteContent: content,
  });
  const get = (id: string, hub = "hub-one", user = owner) =>
    app.inject({
      url: `/v3/remote/sessions/${runner}/${hub}/replies?after=3&commandId=${id}`,
      headers: { "x-user-id": user },
    });
  try {
    content.register(owner, runner);
    let seq = 0;
    for (const status of ["rejected", "failed", "indeterminate"]) {
      const id = "cmd-" + status;
      content.submit(owner, runner, { ...command, client_cmd_id: id });
      const waiting = (await get(id)).json();
      assert.equal(waiting.status, "queued");
      assert.equal(waiting.state, null);
      assert.equal(waiting.cursor, 3);
      assert.equal((await get(id, "other")).statusCode, 404);
      assert.equal((await get(id, "hub-one", "other")).statusCode, 404);
      content.receive(owner, runner, ++seq, {
        type: "receipt",
        receipt: {
          ...receipt,
          client_cmd_id: id,
          status,
          code: "runner_error",
          result: null,
        },
      });
      const result = (await get(id)).json();
      assert.equal(result.commandId, id);
      assert.equal(result.status, status);
      assert.equal(result.code, "runner_error");
      assert.deepEqual(result.replies, []);
    }
    content.submit(owner, runner, command);
    content.receive(owner, runner, ++seq, { type: "receipt", receipt });
    const confirmed = await get(command.client_cmd_id);
    assert.equal(confirmed.json().status, "accepted");
    assert.equal(confirmed.json().state, "idle");
    assert.equal(confirmed.body.includes("native-one"), false);
    assert.equal((await get("cmd-rejected")).json().status, "rejected");
    assert.equal((await get("missing")).statusCode, 404);
    assert.equal((await get("")).statusCode, 400);
  } finally {
    await app.close();
    content.close();
  }
});

test("delegated replies advance a session cursor without returning private tool data", async () => {
  const content = new RemoteContentStore(":memory:");
  const store = new InMemoryGatewayStore();
  const owner = "owner";
  await store.registerDevice(owner, runner, "a".repeat(64));
  const app = createGatewayApp({
    store,
    authenticator: new DevelopmentIdentityAuthenticator(),
    remoteContent: content,
  });
  const url = `/v3/remote/sessions/${runner}/hub-one/replies`;
  const get = (after: number, user = owner) =>
    app.inject({
      url: url + "?after=" + after,
      headers: { "x-user-id": user },
    });
  try {
    content.register(owner, runner);
    content.receive(owner, runner, 1, ready([]));
    for (const [idx, type] of ["commandExecution", "agentMessage"].entries()) {
      content.receive(owner, runner, idx + 2, {
        type: "event",
        event: hostEvent("item/completed", {
          event_id: "event-test-" + idx,
          raw: {
            params: {
              item: {
                id: "id-" + idx,
                type,
                ...(idx === 0 ? { output: "private" } : { text: "verified" }),
              },
            },
          },
        }),
      });
    }
    const page = await get(0);
    assert.equal(page.statusCode, 200);
    assert.equal(page.body.includes("private"), false);
    assert.equal(page.json().replies[0].text, "verified");
    assert.equal(page.json().state, "idle");
    assert.deepEqual((await get(page.json().cursor)).json().replies, []);
    const addChunk = (seq: number, delta: string) =>
      content.receive(owner, runner, seq, {
        type: "event",
        event: hostEvent("item/agentMessage/delta", {
          event_id: "event-acp-" + seq,
          raw: { params: { itemId: "acp_msg:turn-1", delta } },
        }),
      });
    addChunk(4, "first");
    addChunk(5, " ");
    addChunk(6, "part");
    const chunk = (await get(page.json().cursor)).json();
    assert.equal(chunk.replies.length, 1);
    assert.equal(chunk.replies[0].text, "first part");
    assert.equal(chunk.replies[0].segment, "acp_msg:turn-1");
    addChunk(7, " later");
    const next = (await get(chunk.cursor)).json();
    assert.equal(next.replies[0].text, " later");
    assert.deepEqual((await get(next.cursor)).json().replies, []);
    const snapshot = (seq: number, historical: boolean) =>
      content.receive(owner, runner, seq, {
        type: "event",
        event: hostEvent("history/snapshot", {
          event_id: "event-snapshot-" + seq,
          binding: historical ? binding : null,
          raw: {
            params: {
              items: [
                {
                  kind: "message",
                  role: "assistant",
                  text: "first part later",
                },
              ],
            },
          },
        }),
      });
    snapshot(8, true);
    const replay = (await get(next.cursor)).json();
    assert.deepEqual(replay.replies, []);
    assert.ok(replay.cursor > next.cursor);
    assert.equal((await get(page.json().cursor)).json().replies.length, 1);
    snapshot(9, false);
    const live = (await get(replay.cursor)).json();
    assert.equal(live.replies[0].text, "first part later");
    assert.equal((await get(-1)).statusCode, 400);
    assert.equal((await get(0, "other")).statusCode, 404);
  } finally {
    await app.close();
    content.close();
  }
});

test("delegated replies preserve an oversized ACP message and the next cursor", async () => {
  const content = new RemoteContentStore(":memory:");
  const store = new InMemoryGatewayStore();
  const owner = "owner";
  await store.registerDevice(owner, runner, "a".repeat(64));
  const app = createGatewayApp({
    store,
    authenticator: new DevelopmentIdentityAuthenticator(),
    remoteContent: content,
  });
  try {
    content.register(owner, runner);
    content.receive(owner, runner, 1, ready([]));
    for (const [seq, segment, delta] of [
      [2, "long", "x".repeat(9000)],
      [3, "full", "a".repeat(7990)],
      [4, "full", "b".repeat(20)],
      [5, "tail", "tail"],
    ] as const) {
      content.receive(owner, runner, seq, {
        type: "event",
        event: hostEvent("item/agentMessage/delta", {
          event_id: "event-long-" + seq,
          raw: { params: { itemId: "acp_msg:" + segment, delta } },
        }),
      });
    }
    const get = (after: number) =>
      app.inject({
        url: `/v3/remote/sessions/${runner}/hub-one/replies?after=${after}`,
        headers: { "x-user-id": owner },
      });
    const clipped = (await get(0)).json();
    assert.equal(clipped.replies[0].text.length, 8000);
    assert.equal(clipped.replies[0].clipped, true);
    assert.equal(clipped.hasMore, true);
    const following = (await get(clipped.cursor)).json();
    assert.equal(following.replies[0].text.length, 7990);
    assert.equal(following.hasMore, true);
    const tail = (await get(following.cursor)).json();
    assert.equal(tail.replies[0].text, "b".repeat(20));
    assert.equal(tail.replies[1].text, "tail");
    assert.equal(tail.hasMore, false);
  } finally {
    await app.close();
    content.close();
  }
});

test("archive patches reject another account's runner and forget a transferred device", async () => {
  const owner = "owner";
  const content = new RemoteContentStore(":memory:");
  const app = createGatewayApp({
    store: new InMemoryGatewayStore(),
    authenticator: new DevelopmentIdentityAuthenticator(),
    remoteContent: content,
  });
  try {
    const foreignRunner = "dev_" + "b".repeat(32);
    content.register("other", foreignRunner);
    const list = async (user = owner) =>
      (
        await app.inject({
          url: "/v3/remote/sessions",
          headers: { "x-user-id": user },
        })
      ).json().archives;
    content.register(owner, "r");
    const { scope } = await list();
    const patch = (user = owner) =>
      app.inject({
        method: "POST",
        url: "/v3/remote/archives",
        headers: { "x-user-id": user },
        payload: { scope, changes: { [`p:${foreignRunner}:native`]: true } },
      });
    assert.equal((await patch()).statusCode, 400);
    content.register(owner, foreignRunner);
    assert.equal((await patch()).statusCode, 200);
    assert.deepEqual((await list()).keys, [`p:${foreignRunner}:native`]);
    content.register("other", foreignRunner);
    assert.deepEqual((await list()).keys, []);
  } finally {
    await app.close();
    content.close();
  }
});

test("archive patches merge across clients and are scoped to the signed-in owner", async (context) => {
  const owner = "owner";
  const dir = mkdtempSync(join(tmpdir(), "archives-"));
  context.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "remote.db");
  const content = new RemoteContentStore(file);
  const app = createGatewayApp({
    store: new InMemoryGatewayStore(),
    authenticator: new DevelopmentIdentityAuthenticator(),
    remoteContent: content,
  });
  const list = async (user = "owner") =>
    (
      await app.inject({
        url: "/v3/remote/sessions",
        headers: { "x-user-id": user },
      })
    ).json().archives;
  try {
    content.register(owner, runner);
    content.register(owner, "r");
    const { scope } = await list();
    const patch = (changes: object, user = "owner") =>
      app.inject({
        method: "POST",
        url: "/v3/remote/archives",
        headers: { "x-user-id": user },
        payload: { scope, changes },
      });
    assert.equal(
      (await patch({ "p:r:one": true, "h:r:hub": true })).statusCode,
      200,
    );
    await patch({ "p:r:two": true });
    assert.deepEqual((await list()).keys, ["p:r:one", "h:r:hub", "p:r:two"]);
    assert.equal((await patch({ "p:r:one": false }, "other")).statusCode, 400);
    assert.deepEqual((await list("other")).keys, []);
    assert.equal((await patch({ "p:r:two": false, bad: 1 })).statusCode, 400);
    await patch({ "p:r:one": false, "h:r:hub": false });
    assert.deepEqual(await list(), { scope, revision: 3, keys: ["p:r:two"] });
  } finally {
    await app.close();
    content.close();
  }
  const reopened = new RemoteContentStore(file);
  try {
    assert.deepEqual(reopened.archives.read("owner").keys, ["p:r:two"]);
  } finally {
    reopened.close();
  }
});

test("session composer patches survive fresh bindings, cached lists and gateway restarts", async (context) => {
  const owner = "owner";
  const dir = mkdtempSync(join(tmpdir(), "composer-"));
  context.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "remote.db");
  const content = new RemoteContentStore(file);
  const store = new InMemoryGatewayStore();
  await store.registerDevice(owner, runner, "a".repeat(64));
  const app = createGatewayApp({
    store,
    authenticator: new DevelopmentIdentityAuthenticator(),
    remoteContent: content,
  });
  const url = "/v3/remote/sessions";
  const headers = { "x-user-id": owner };
  const patch = (payload: object, user = owner, hub = "hub-one") =>
    app.inject({
      method: "POST",
      url: `${url}/${runner}/${hub}/composer`,
      headers: { "x-user-id": user },
      payload,
    });
  const expected = {
    model: "base",
    effort: "high",
    permissionMode: "auto",
    revision: 2,
  };
  try {
    content.register(owner, runner);
    content.receive(owner, runner, 1, ready([]));
    const list = async () =>
      (await app.inject({ url, headers })).json().sessions[0].composer;
    assert.equal(await list(), null);
    assert.equal((await patch({ effort: "high" }, "other")).statusCode, 404);
    assert.equal((await patch({ model: "x" }, owner, "other")).statusCode, 404);
    for (const invalid of [
      {},
      { permissionMode: "yes" },
      { draft: "hello" },
      { revision: 12 },
      { custom: true },
    ]) {
      assert.equal((await patch(invalid)).statusCode, 400);
    }
    assert.equal(
      (await patch({ model: "base", permissionMode: "auto" })).statusCode,
      200,
    );
    assert.deepEqual(
      (await patch({ effort: "high" })).json().composer,
      expected,
    );
    assert.deepEqual(await list(), expected);
    content.receive(owner, runner, 2, ready([]));
    assert.deepEqual(await list(), expected);
  } finally {
    await app.close();
    content.close();
  }
  const reopened = new RemoteContentStore(file);
  try {
    assert.deepEqual(reopened.sessions(owner)[0]?.composer, expected);
  } finally {
    reopened.close();
  }
});

test("remote stream recovers after the Gateway restores a lower cursor", async () => {
  const owner = "owner-restored-cursor";
  const content = new RemoteContentStore(":memory:");
  const app = createGatewayApp({
    authenticator: new DevelopmentIdentityAuthenticator(),
    remoteContent: content,
  });
  const controller = new AbortController();
  try {
    content.register(owner, runner);
    content.receive(owner, runner, 1, ready([]));
    const restoredCursor = content.cursor(owner);
    const address = await app.listen({ port: 0, host: "127.0.0.1" });
    const response = await fetch(
      `${address}/v3/remote/stream?after=${restoredCursor + 100}`,
      {
        headers: { "x-user-id": owner, accept: "text/event-stream" },
        signal: AbortSignal.any([
          controller.signal,
          AbortSignal.timeout(2_000),
        ]),
      },
    );
    assert.equal(response.status, 200);
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    let received = "";
    while (!received.includes("\n\n")) {
      const chunk = await reader.read();
      assert.equal(chunk.done, false);
      received += decoder.decode(chunk.value, { stream: true });
    }
    assert.match(received, new RegExp(`^: cursor ${restoredCursor}$`, "m"));

    content.receive(owner, runner, 2, ready([]));
    while (!received.includes("event: remote")) {
      const chunk = await reader.read();
      assert.equal(chunk.done, false);
      received += decoder.decode(chunk.value, { stream: true });
    }
    assert.match(received, new RegExp(`^id: ${content.cursor(owner)}$`, "m"));
  } finally {
    controller.abort();
    await app.close();
  }
});

test("remote history reports a trimmed cursor when retained events still follow it", async () => {
  const owner = "owner-trimmed-cursor";
  const content = new RemoteContentStore(":memory:", { eventRetention: 2_000 });
  const app = createGatewayApp({
    authenticator: new DevelopmentIdentityAuthenticator(),
    remoteContent: content,
  });
  try {
    content.register(owner, runner);
    content.receive(owner, runner, 1, ready([]));
    const beforeTrim = content.cursor(owner);
    for (let seq = 2; seq <= 2_003; seq += 1) {
      content.receive(owner, runner, seq, {
        type: "event",
        event: hostEvent("item/agentMessage/delta", {
          event_id: `retained-delta-${seq}`,
          raw: { params: { itemId: "retained-message", delta: "a" } },
        }),
      });
    }
    const earliest = content.minCursor(owner, runner);
    assert.notEqual(earliest, null);
    const query = (after: number) =>
      app.inject({
        method: "GET",
        url: `/v3/remote/events?runner=${runner}&hub=hub-one&after=${after}&limit=3`,
        headers: { "x-user-id": owner },
      });
    const stale = await query(beforeTrim);
    assert.equal(stale.statusCode, 200);
    assert.equal(stale.json().events.length, 3);
    assert.equal(stale.json().truncated, true);
    const boundary = await query(earliest! - 1);
    assert.equal(boundary.json().events.length, 3);
    assert.equal(boundary.json().truncated, undefined);
    const rolledBack = await query(content.cursor(owner) + 1);
    assert.equal(rolledBack.json().truncated, true);
  } finally {
    await app.close();
  }
});

test("resume point locates the snapshot without dropping an outstanding approval", () => {
  const store = new RemoteContentStore(":memory:");
  const owner = "owner-snapshot-test";
  const runner = "runner-1";
  const hub = "hub-snap";
  const approval = {
    approval_id: `approval-${"a".repeat(64)}`,
    hub_session_id: hub,
    host_generation: "host-one",
    turn_id: "t1",
    can_approve: true,
    can_decline: true,
  };

  assert.deepEqual(store.resumePoint(owner, runner, hub), {
    transcript: null,
    approvals: null,
  });

  store.register(owner, runner);
  // The approval is published by the runner-level `ready` frame, before the
  // session's own snapshot.
  store.receive(owner, runner, 1, {
    ...ready([]),
    pending_approvals: [approval],
  });
  store.receive(owner, runner, 2, {
    type: "event",
    event: hostEvent("item/agentMessage/delta", {
      hub_session_id: hub,
      raw: { params: { itemId: "m1", delta: "stale" } },
    }),
  });
  store.receive(owner, runner, 3, {
    type: "event",
    event: hostEvent("history/snapshot", {
      hub_session_id: hub,
      raw: { params: { items: [{ role: "user", text: "hello" }] } },
    }),
  });

  const first = store.resumePoint(owner, runner, hub);
  assert.ok(first.approvals !== null && first.transcript !== null);
  // Starting after the snapshot would hide the approval raised before it.
  assert.ok(first.approvals < first.transcript);

  store.receive(owner, runner, 4, {
    type: "event",
    event: hostEvent("history/snapshot", {
      hub_session_id: hub,
      raw: {
        params: {
          items: [
            { role: "user", text: "hello" },
            { role: "assistant", text: "hi" },
          ],
        },
      },
    }),
  });
  const second = store.resumePoint(owner, runner, hub);
  assert.ok(
    second.transcript !== null &&
      first.transcript !== null &&
      second.transcript > first.transcript,
  );

  assert.equal(store.events(owner, 0, runner, hub).length, 4);
  assert.equal(store.events(owner, 0, runner, hub, 2).length, 2);
  assert.equal(store.events(owner, 0, runner, hub, 100_000).length, 4);

  // A session cursor only moves for this session, and this runner's
  // runner-level frames — not for another runner's traffic.
  const before = store.sessionCursor(owner, runner, hub);
  store.register(owner, "runner-2");
  store.receive(owner, "runner-2", 1, ready([]));
  assert.equal(store.sessionCursor(owner, runner, hub), before);
  const resumed = store.events(owner, second.approvals! - 1, runner, hub);
  assert.ok(resumed.length > 0);
  assert.ok(
    resumed.some((item) => item.payload.type === "ready"),
    "the approval-bearing ready frame is inside the resumed window",
  );

  store.receive(owner, runner, 5, {
    type: "event",
    event: hostEvent("history/snapshot", {
      hub_session_id: hub,
      raw: { params: { items: [] } },
    }),
  });
  assert.deepEqual(store.resumePoint(owner, runner, hub), second);
});

test("offlineGraceMs prevents transient reconnect drops from marking runner offline", async () => {
  const keys = generateKeyPairSync("ed25519");
  const publicKey = keys.publicKey
    .export({ format: "der", type: "spki" })
    .subarray(-32)
    .toString("hex");
  let now = new Date("2026-07-28T00:00:00Z");
  const devices = new InMemoryGatewayStore(() => now);
  await devices.registerDevice("owner", runner, publicKey);
  now = new Date("2026-07-28T00:05:00Z");
  const content = new RemoteContentStore(":memory:");
  const notifiedOwners: string[] = [];
  content.onChange((o) => notifiedOwners.push(o));
  const app = createGatewayApp({
    store: devices,
    authenticator: new DevelopmentIdentityAuthenticator(),
    now: () => now,
    remoteContent: content,
    remoteRoutes: { offlineGraceMs: 200 },
  });
  const address = await app.listen({ port: 0, host: "127.0.0.1" });
  const first = await connectRunner(address, keys.privateKey, "host-one");
  let second: { ws: WebSocket } | undefined;
  try {
    first.ws.terminate();
    await new Promise((resolve) => setTimeout(resolve, 60));
    const midRes = await app.inject({
      method: "GET",
      url: "/v1/devices",
      headers: { "x-user-id": "owner" },
    });
    assert.equal(midRes.json().devices[0].online, true);

    second = await connectRunner(address, keys.privateKey, "host-one");
    await new Promise((resolve) => setTimeout(resolve, 250));
    const reconnectedRes = await app.inject({
      method: "GET",
      url: "/v1/devices",
      headers: { "x-user-id": "owner" },
    });
    assert.equal(reconnectedRes.json().devices[0].online, true);

    notifiedOwners.length = 0;
    second.ws.terminate();
    const deadline = Date.now() + 1_000;
    while (Date.now() < deadline) {
      const poll = await app.inject({
        method: "GET",
        url: "/v1/devices",
        headers: { "x-user-id": "owner" },
      });
      if (!poll.json().devices[0].online) break;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    const finalRes = await app.inject({
      method: "GET",
      url: "/v1/devices",
      headers: { "x-user-id": "owner" },
    });
    assert.equal(finalRes.json().devices[0].online, false);
    assert.ok(
      notifiedOwners.includes("owner"),
      "offline grace expiry must notify owner listeners",
    );
  } finally {
    first.ws.terminate();
    second?.ws.terminate();
    await app.close();
  }
});

test("/v3/remote/stream omits historical replay when after is not specified", async () => {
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
  const { ws, next } = await connectRunner(
    address,
    keys.privateKey,
    "host-one",
  );
  const controller = new AbortController();
  try {
    ws.send(JSON.stringify({ type: "data", seq: 1, payload: ready([]) }));
    assert.equal((await next("ack")).seq, 1);

    const response = await fetch(`${address}/v3/remote/stream`, {
      headers: { "x-user-id": "owner", accept: "text/event-stream" },
      signal: controller.signal,
    });
    assert.equal(response.status, 200);
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    let buffered = "";

    ws.send(JSON.stringify({ type: "data", seq: 2, payload: ready([]) }));
    assert.equal((await next("ack")).seq, 2);

    const deadline = Date.now() + 2_000;
    let firstEventId: string | null = null;
    while (Date.now() < deadline && firstEventId === null) {
      const chunk = await reader.read();
      if (chunk.done) break;
      buffered += decoder.decode(chunk.value, { stream: true });
      const match = /^id:\s*(\d+)/m.exec(buffered);
      if (match) firstEventId = match[1]!;
    }
    assert.equal(firstEventId, "2");
  } finally {
    controller.abort();
    ws.terminate();
    await app.close();
  }
});

test("deviceRevalidateMs coalesces per-frame checks while DELETE /v1/devices evicts immediately", async () => {
  const keys = generateKeyPairSync("ed25519");
  const publicKey = keys.publicKey
    .export({ format: "der", type: "spki" })
    .subarray(-32)
    .toString("hex");
  let lookupCalls = 0;
  const baseStore = new InMemoryGatewayStore();
  await baseStore.registerDevice("owner", runner, publicKey);
  const countingStore = new Proxy(baseStore, {
    get(target, prop, receiver) {
      if (prop === "getRegisteredDevice") {
        return async (deviceId: string) => {
          lookupCalls += 1;
          return target.getRegisteredDevice(deviceId);
        };
      }
      const val = Reflect.get(target, prop, receiver);
      return typeof val === "function" ? val.bind(target) : val;
    },
  });
  const content = new RemoteContentStore(":memory:");
  const app = createGatewayApp({
    store: countingStore,
    authenticator: new DevelopmentIdentityAuthenticator(),
    remoteContent: content,
    remoteRoutes: {
      deviceRevalidateMs: 60_000,
      streamAuthRevalidateMs: 60_000,
    },
  });
  const address = await app.listen({ port: 0, host: "127.0.0.1" });
  const { ws, next } = await connectRunner(
    address,
    keys.privateKey,
    "host-one",
  );
  try {
    const healthz = await app.inject({ method: "GET", url: "/healthz" });
    assert.equal(healthz.statusCode, 200);
    assert.deepEqual(healthz.json(), { status: "ok" });

    const baselineLookups = lookupCalls;
    for (let seq = 1; seq <= 5; seq += 1) {
      ws.send(JSON.stringify({ type: "data", seq, payload: ready([]) }));
      assert.equal((await next("ack")).seq, seq);
    }
    assert.equal(
      lookupCalls,
      baselineLookups,
      "frames inside deviceRevalidateMs must not hit getRegisteredDevice on every token",
    );

    const closed = new Promise<number>((resolve) => {
      ws.once("close", (code) => resolve(code));
    });
    const del = await app.inject({
      method: "DELETE",
      url: `/v1/devices/${runner}`,
      headers: { "x-user-id": "owner" },
    });
    assert.equal(del.statusCode, 204);
    assert.equal(await closed, 1008);
  } finally {
    ws.terminate();
    content.close();
    await app.close();
  }
});
