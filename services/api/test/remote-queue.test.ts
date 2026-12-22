import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createGatewayApp } from "../src/app.js";
import { DevelopmentIdentityAuthenticator } from "../src/auth.js";
import { RemoteContentStore } from "../src/remote-store.js";
import { InMemoryGatewayStore } from "../src/store.js";
import { connectRunnerWs, makeRunnerKeys } from "./test-helpers.js";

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
const busy = {
  ...binding,
  execution_state: "running",
  current_turn_id: "turn-one",
};
const ready = (sessions: object[], pending_approvals: object[] = []) => ({
  type: "ready",
  host_generation: binding.host_generation,
  workspaces: [binding.workspace_path],
  sessions,
  pending_approvals,
});
const enqueue = (id: string) => ({
  action: "enqueue",
  id,
  command: {
    action: "send_prompt",
    text: id,
    acquire_control: true,
    permission_mode: "acceptEdits",
  },
});

test("offline queue resumes after restart, waits for live state and drains without a client", async (context) => {
  const directory = mkdtempSync(join(tmpdir(), "remote-queue-"));
  const path = join(directory, "remote.db");
  const { keys, publicKey } = makeRunnerKeys();
  const devices = new InMemoryGatewayStore();
  await devices.registerDevice("owner", runner, publicKey);
  const boot = () => {
    const content = new RemoteContentStore(path);
    const app = createGatewayApp({
      store: devices,
      authenticator: new DevelopmentIdentityAuthenticator(),
      remoteContent: content,
    });
    return { app, content };
  };
  let server = boot();
  const post = (payload: object, owner = "owner", hub = "hub-one") =>
    server.app.inject({
      method: "POST",
      url: `/v3/remote/sessions/${runner}/${hub}/queue`,
      headers: { "x-user-id": owner },
      payload,
    });
  context.after(async () => {
    await server.app.close();
    server.content.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const second = {
    ...binding,
    hub_session_id: "hub-two",
    provider_session_id: "native-two",
  };
  server.content.register("owner", runner);
  server.content.receive("owner", runner, 1, ready([binding, second]));
  assert.equal((await post(enqueue("cmd-one"), "other")).statusCode, 404);
  assert.equal((await post(enqueue("cmd-one"))).statusCode, 200);
  assert.equal((await post(enqueue("cmd-one"))).json().items.length, 1);
  assert.equal(
    (await post({ ...enqueue("cmd-two"), id: "cmd-one" })).json().error,
    "queue_conflict",
  );
  assert.equal((await post(enqueue("cmd-two"))).json().items.length, 2);
  assert.equal(
    (await post(enqueue("cmd-three"), "owner", "hub-two")).statusCode,
    200,
  );
  assert.equal(
    (await post({ action: "save_draft", text: "draft", revision: 0 })).json()
      .revision,
    1,
  );
  assert.equal(
    (await post({ action: "save_draft", text: "other", revision: 0 })).json()
      .error,
    "draft_conflict",
  );
  await server.app.close();
  server.content.close();
  server = boot();
  assert.deepEqual((await post({ action: "draft" })).json(), {
    revision: 1,
    text: "draft",
  });
  const address = await server.app.listen({ host: "127.0.0.1", port: 0 });
  const { ws, nextFrame } = await connectRunnerWs(
    address,
    runner,
    "host-one",
    ["codex_session_control", "codex_turn_steer"],
    keys.privateKey,
  );
  let seq = 1;
  const publish = async (payload: object) => {
    ws.send(JSON.stringify({ type: "data", seq: ++seq, payload }));
    assert.equal((await nextFrame("ack")).seq, seq);
  };
  const next = async () =>
    (await nextFrame("command")).command as { client_cmd_id: string };
  ws.send(JSON.stringify({ type: "heartbeat" }));
  await nextFrame("heartbeat_ack");
  assert.equal(server.content.commands(runner, 0).length, 0);
  await publish(
    ready(
      [binding, second],
      [
        {
          approval_id: `approval-${"a".repeat(64)}`,
          hub_session_id: "hub-one",
          host_generation: "host-one",
          turn_id: "turn-one",
          can_approve: true,
          can_decline: true,
        },
      ],
    ),
  );
  assert.equal((await next()).client_cmd_id, "cmd-three");
  await publish(ready([busy, second]));
  assert.equal(server.content.commands(runner, 0).length, 1);
  await publish(ready([binding, second]));
  assert.equal((await next()).client_cmd_id, "cmd-one");
  assert.equal(
    (await post({ action: "remove", id: "cmd-one" })).json().error,
    "queue_conflict",
  );
  await publish({
    type: "receipt",
    receipt: {
      client_cmd_id: "cmd-one",
      hub_session_id: "hub-one",
      status: "accepted",
      code: null,
      result: { binding: busy },
    },
  });
  await publish({
    type: "event",
    event: {
      event_id: "event-complete",
      host_generation: "host-one",
      hub_session_id: "hub-one",
      provider_session_id: "native-one",
      kind: "turn/completed",
      binding,
      approval_id: null,
    },
  });
  assert.equal((await next()).client_cmd_id, "cmd-two");
  await publish({
    type: "receipt",
    receipt: {
      client_cmd_id: "cmd-two",
      hub_session_id: "hub-one",
      status: "rejected",
      code: "session_busy",
      result: null,
    },
  });
  const list = (await post({ action: "list" })).json();
  assert.equal(list.items[0].state, "failed");
  assert.equal(list.items[0].command.text, "cmd-two");
  assert.equal(
    (await post({ action: "list", revision: list.revision })).json().items,
    undefined,
  );
  assert.equal(
    (await post({ action: "remove", id: "cmd-two" })).json().items.length,
    0,
  );
  assert.equal((await post(enqueue("cmd-one"))).json().items.length, 0);
  await publish(ready([busy, second]));
  await post(enqueue("cmd-four"));
  assert.equal(
    (await post({ action: "steer", id: "cmd-four", turn: "stale" })).json()
      .error,
    "queue_conflict",
  );
  assert.equal(
    (await post({ action: "steer", id: "cmd-four", turn: "turn-one" })).json()
      .items[0].state,
    "sending",
  );
  assert.equal((await next()).client_cmd_id, "cmd-four");
  ws.terminate();
});
