import assert from "node:assert/strict";
import { generateKeyPairSync, sign, type KeyObject } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { WebSocket } from "ws";
import { InMemoryAccountStore } from "../src/accounts.js";
import { createGatewayApp } from "../src/app.js";
import { BearerTokenAuthenticator } from "../src/auth.js";
import { InMemoryGatewayStore } from "../src/store.js";
import { RemoteContentStore } from "../src/remote-store.js";
import { dehydrateRemoteCommandBody } from "../src/remote-store-validation.js";

function makeRunnerKeys() {
  const keys = generateKeyPairSync("ed25519");
  const publicKey = keys.publicKey
    .export({ format: "der", type: "spki" })
    .subarray(-32)
    .toString("hex");
  return { keys, publicKey };
}

async function connectRunnerWs(
  address: string,
  runnerId: string,
  generation: string,
  capabilities: string[],
  privateKey: KeyObject,
) {
  const ws = new WebSocket(address.replace("http:", "ws:") + "/v3/remote/ws");
  const frames: Record<string, unknown>[] = [];
  ws.on("message", (data) => {
    frames.push(JSON.parse(data.toString()) as Record<string, unknown>);
  });
  const nextFrame = async (type: string): Promise<Record<string, unknown>> => {
    for (let i = 0; i < 400; i++) {
      const idx = frames.findIndex((f) => f.type === type);
      if (idx >= 0) return frames.splice(idx, 1)[0]!;
      await new Promise((r) => setTimeout(r, 10));
    }
    assert.fail(`missing frame ${type}`);
  };
  const challenge = await nextFrame("challenge");
  const signed = Buffer.from(
    `agenthub.remote.v3\n${runnerId}\n${String(challenge.nonce)}\n${generation}\n0`,
  );
  ws.send(
    JSON.stringify({
      type: "hello",
      runner_id: runnerId,
      host_generation: generation,
      received_command_seq: 0,
      capabilities,
      signature: sign(null, signed, privateKey).toString("hex"),
    }),
  );
  assert.equal((await nextFrame("hello_ack")).version, 3);
  return { ws, frames, nextFrame };
}

test("dehydrateRemoteCommandBody strips attachment data inside connect.initial_prompt", () => {
  const raw = JSON.stringify({
    client_cmd_id: "cmd-att-1",
    hub_session_id: "hub-att-1",
    host_generation: "gen-1",
    command: {
      action: "connect",
      mode: "create",
      workspace_path: "ws-demo-" + "a".repeat(16),
      agent_type: "antigravity",
      initial_prompt: {
        text: "inspect image",
        attachments: [
          {
            name: "screen.png",
            media_type: "image/png",
            data: "AAAAABBBBBCCCCC",
            encoding: "base64",
          },
        ],
      },
    },
  });
  const dehydrated = JSON.parse(dehydrateRemoteCommandBody(raw)) as {
    command: {
      initial_prompt: {
        text: string;
        attachments: Array<{ name: string; data: string }>;
      };
    };
  };
  assert.equal(dehydrated.command.initial_prompt.text, "inspect image");
  assert.equal(
    dehydrated.command.initial_prompt.attachments[0]?.name,
    "screen.png",
  );
  assert.equal(dehydrated.command.initial_prompt.attachments[0]?.data, "");
});

test("connect.initial_prompt is gated on connect_initial_prompt capability and advertised in /v3/remote/sessions", async () => {
  const dir = mkdtempSync(join(tmpdir(), "agenthub-atomic-"));
  const devices = new InMemoryGatewayStore();
  const remoteContent = new RemoteContentStore(join(dir, "remote.db"));
  const owner = "owner-atomic";
  const modernId = "dev_" + "a".repeat(32);
  const legacyId = "dev_" + "b".repeat(32);
  const modernKeys = makeRunnerKeys();
  const legacyKeys = makeRunnerKeys();
  await devices.registerDevice(owner, modernId, modernKeys.publicKey);
  await devices.registerDevice(owner, legacyId, legacyKeys.publicKey);

  const ownerToken = "t".repeat(32);
  const app = createGatewayApp({
    store: devices,
    accounts: new InMemoryAccountStore(),
    authenticator: new BearerTokenAuthenticator(owner, ownerToken),
    remoteContent,
  });
  const headers = {
    authorization: `Bearer ${ownerToken}`,
    "content-type": "application/json",
  };
  const wsId = "ws-demo-" + "1".repeat(16);
  let modernWs: WebSocket | undefined;
  let legacyWs: WebSocket | undefined;

  try {
    const address = await app.listen({ port: 0, host: "127.0.0.1" });
    const modern = await connectRunnerWs(
      address,
      modernId,
      "gen-modern",
      ["connect_initial_prompt", "universal_preview"],
      modernKeys.keys.privateKey,
    );
    modernWs = modern.ws;
    const legacy = await connectRunnerWs(
      address,
      legacyId,
      "gen-legacy",
      ["universal_preview"],
      legacyKeys.keys.privateKey,
    );
    legacyWs = legacy.ws;

    for (const [wsConn, gen] of [
      [modern.ws, "gen-modern"],
      [legacy.ws, "gen-legacy"],
    ] as const) {
      wsConn.send(
        JSON.stringify({
          type: "data",
          seq: 1,
          payload: {
            type: "ready",
            host_generation: gen,
            workspaces: [wsId],
            sessions: [],
          },
        }),
      );
    }
    await modern.nextFrame("ack");
    await legacy.nextFrame("ack");

    // 1. /v3/remote/sessions exposes connect_initial_prompt only on modern runner
    const sessionsRes = await fetch(`${address}/v3/remote/sessions`, {
      headers,
    });
    assert.equal(sessionsRes.status, 200);
    const snapshot = (await sessionsRes.json()) as {
      runners: Array<{ runner_id: string; connect_initial_prompt?: boolean }>;
    };
    assert.equal(
      snapshot.runners.find((r) => r.runner_id === modernId)
        ?.connect_initial_prompt,
      true,
    );
    assert.equal(
      snapshot.runners.find((r) => r.runner_id === legacyId)
        ?.connect_initial_prompt,
      undefined,
    );

    // 2. Legacy runner rejects connect + initial_prompt with 409 runner_upgrade_required
    const legacyCmdRes = await fetch(
      `${address}/v3/remote/runners/${legacyId}/commands`,
      {
        method: "POST",
        headers,
        body: JSON.stringify({
          client_cmd_id: "cmd-legacy-atomic",
          hub_session_id: "hub-legacy-atomic",
          host_generation: "gen-legacy",
          command: {
            action: "connect",
            mode: "create",
            workspace_path: wsId,
            agent_type: "antigravity",
            initial_prompt: { text: "hello" },
          },
        }),
      },
    );
    assert.equal(legacyCmdRes.status, 400);
    const legacyErr = (await legacyCmdRes.json()) as { error?: string };
    assert.equal(legacyErr.error, "runner_upgrade_required");

    // 3. Modern runner accepts connect + initial_prompt and forwards command over WS
    const modernCmdRes = await fetch(
      `${address}/v3/remote/runners/${modernId}/commands`,
      {
        method: "POST",
        headers,
        body: JSON.stringify({
          client_cmd_id: "cmd-modern-atomic",
          hub_session_id: "hub-modern-atomic",
          host_generation: "gen-modern",
          command: {
            action: "connect",
            mode: "create",
            workspace_path: wsId,
            agent_type: "antigravity",
            initial_prompt: { text: "hello atomic" },
          },
        }),
      },
    );
    assert.equal(modernCmdRes.status, 202);
    const delivered = await modern.nextFrame("command");
    assert.equal(
      (
        delivered.command as {
          command?: { initial_prompt?: { text?: string } };
        }
      )?.command?.initial_prompt?.text,
      "hello atomic",
    );
  } finally {
    modernWs?.close();
    legacyWs?.close();
    await app.close();
    remoteContent.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
