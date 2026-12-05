import assert from "node:assert/strict";
import { generateKeyPairSync, sign, type KeyObject } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { WebSocket } from "ws";
import { parseRemoteReady } from "@agent-pulse/contracts";
import {
  InMemoryAccountStore,
  tokenDigest,
  type SessionIdentity,
} from "../src/accounts.js";
import { createGatewayApp } from "../src/app.js";
import { BearerTokenAuthenticator } from "../src/auth.js";
import { InMemoryGatewayStore } from "../src/store.js";
import { RemoteContentStore } from "../src/remote-store.js";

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

test("parseRemoteReady strictly validates available_agents contract invariants", () => {
  const valid = parseRemoteReady({
    type: "ready",
    host_generation: "gen-1",
    workspaces: ["ws-demo-" + "a".repeat(16)],
    sessions: [],
    available_agents: [
      {
        id: "codex",
        label: "Codex",
        kind: "native",
        available: true,
        launchable: true,
      },
      {
        id: "gemini_cli",
        label: "Gemini CLI",
        kind: "plugin",
        available: false,
        launchable: false,
        reason: "binary_not_found",
      },
    ],
  });
  assert.equal(valid.available_agents?.length, 2);

  const invalidSamples: unknown[] = [
    [
      {
        id: "codex",
        label: "Codex",
        kind: "unknown_kind",
        available: true,
        launchable: true,
      },
    ],
    [
      {
        id: "codex",
        label: "Codex",
        kind: "native",
        available: true,
        launchable: true,
        reason: null,
      },
    ],
    [
      {
        id: "codex",
        label: "Codex",
        kind: "native",
        available: false,
        launchable: true,
      },
    ],
    [
      {
        id: "../evil",
        label: "Evil",
        kind: "plugin",
        available: true,
        launchable: true,
      },
    ],
    [
      {
        id: "codex",
        label: "Codex",
        kind: "native",
        available: true,
        launchable: true,
      },
      {
        id: "codex",
        label: "Codex Dup",
        kind: "native",
        available: true,
        launchable: true,
      },
    ],
  ];
  for (const sample of invalidSamples) {
    assert.throws(() =>
      parseRemoteReady({
        type: "ready",
        host_generation: "gen-1",
        workspaces: [],
        sessions: [],
        available_agents: sample,
      }),
    );
  }
});

test("RemoteContentStore preserves dynamic workspaces within generation and avoids stale available_agents on undefined", () => {
  const dir = mkdtempSync(join(tmpdir(), "agenthub-overlay-"));
  const store = new RemoteContentStore(join(dir, "remote.db"));
  try {
    const owner = "owner-overlay";
    const runner = "dev_runner_overlay";
    const baseWs = "ws-base-" + "1".repeat(16);
    const dynamicWs = "ws-picked-" + "2".repeat(16);

    store.receive(
      owner,
      runner,
      1,
      {
        type: "ready",
        host_generation: "gen-1",
        workspaces: [baseWs],
        workspace_labels: { [baseWs]: "base" },
        sessions: [],
        available_agents: [
          {
            id: "codex",
            label: "Codex",
            kind: "native",
            available: true,
            launchable: true,
          },
        ],
      },
      "gen-1",
    );

    store.registerAuthorizedWorkspace(
      owner,
      runner,
      "gen-1",
      dynamicWs,
      "Projects/picked",
    );
    assert.equal(
      store.workspaceStatus(owner, runner, "gen-1", dynamicWs),
      "ready",
    );

    // Out-of-order queued ready frame for same generation must not erase dynamic workspace.
    store.receive(
      owner,
      runner,
      2,
      {
        type: "ready",
        host_generation: "gen-1",
        workspaces: [baseWs],
        workspace_labels: { [baseWs]: "base" },
        sessions: [],
        available_agents: null,
      },
      "gen-1",
    );
    assert.equal(
      store.workspaceStatus(owner, runner, "gen-1", dynamicWs),
      "ready",
    );
    const afterBootstrap = store.runnerHello(owner, runner);
    assert.equal(
      (afterBootstrap?.available_agents as Array<{ id: string }> | undefined)
        ?.length,
      1,
    );

    // New generation clears stale dynamic overlay; omitted (undefined) available_agents must NOT carry over.
    store.receive(
      owner,
      runner,
      3,
      {
        type: "ready",
        host_generation: "gen-2",
        workspaces: [baseWs],
        workspace_labels: { [baseWs]: "base" },
        sessions: [],
      },
      "gen-2",
    );
    assert.equal(
      store.workspaceStatus(owner, runner, "gen-2", dynamicWs),
      "workspace_not_authorized",
    );
    const downgraded = store.runnerHello(owner, runner);
    assert.equal(downgraded?.available_agents, undefined);
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("remote FS RBAC, path hardening, mkdir, broker resilience, and universal_preview gating", async () => {
  const dir = mkdtempSync(join(tmpdir(), "agenthub-fs-"));
  const database = join(dir, "gateway.db");
  const devices = new InMemoryGatewayStore();
  const remoteContent = new RemoteContentStore(database);
  const owner = "test-owner-fs";
  const otherOwner = "test-owner-other";
  const runnerId = "dev_" + "d".repeat(32);
  const legacyRunnerId = "dev_" + "e".repeat(32);
  const { keys, publicKey } = makeRunnerKeys();
  const { keys: legacyKeys, publicKey: legacyPublicKey } = makeRunnerKeys();
  await devices.registerDevice(owner, runnerId, publicKey);
  await devices.registerDevice(owner, legacyRunnerId, legacyPublicKey);

  const ownerToken = "o".repeat(32);
  const adminCookieToken = "a".repeat(43);
  const memberCookieToken = "m".repeat(43);
  const otherCookieToken = "x".repeat(43);
  const sessions = new Map<string, SessionIdentity>([
    [
      tokenDigest(adminCookieToken),
      { actor_user_id: "usr-admin", workspace_owner_id: owner, role: "admin" },
    ],
    [
      tokenDigest(memberCookieToken),
      {
        actor_user_id: "usr-member",
        workspace_owner_id: owner,
        role: "member",
      },
    ],
    [
      tokenDigest(otherCookieToken),
      {
        actor_user_id: "usr-other",
        workspace_owner_id: otherOwner,
        role: "owner",
      },
    ],
  ]);
  const accounts = Object.assign(new InMemoryAccountStore(), {
    findWebSession: async (digest: string) => sessions.get(digest),
  });

  const app = createGatewayApp({
    store: devices,
    accounts,
    authenticator: new BearerTokenAuthenticator(owner, ownerToken),
    remoteContent,
  });

  const ownerHeaders = { authorization: `Bearer ${ownerToken}` };
  const adminHeaders = { cookie: `agent_pulse_session=${adminCookieToken}` };
  const memberHeaders = { cookie: `agent_pulse_session=${memberCookieToken}` };
  const otherHeaders = { cookie: `agent_pulse_session=${otherCookieToken}` };

  let ws: WebSocket | undefined;
  let wsReplacement: WebSocket | undefined;
  let legacyWs: WebSocket | undefined;
  try {
    const address = await app.listen({ port: 0, host: "127.0.0.1" });

    const modern = await connectRunnerWs(
      address,
      runnerId,
      "gen-fs-1",
      [
        "plugins",
        "plugins_v2",
        "codex_session_control",
        "universal_preview",
        "remote_fs",
      ],
      keys.privateKey,
    );
    ws = modern.ws;
    const baseWs = "ws-home-" + "1".repeat(16);
    ws.send(
      JSON.stringify({
        type: "data",
        seq: 1,
        payload: {
          type: "ready",
          host_generation: "gen-fs-1",
          workspaces: [baseWs],
          workspace_labels: { [baseWs]: "home" },
          sessions: [],
          available_agents: [
            {
              id: "codex",
              label: "Codex",
              kind: "native",
              available: true,
              launchable: true,
            },
            {
              id: "claude_code",
              label: "Claude Code",
              kind: "native",
              available: true,
              launchable: true,
            },
          ],
          discovery: {
            candidates: [
              {
                provider_session_id: "claude_abc123",
                provider: "claude_desktop",
                workspace_path: baseWs,
                title: "External session",
                resumable: false,
              },
            ],
          },
        },
      }),
    );
    await modern.nextFrame("ack");

    // 1. RBAC: team member is denied on all /fs/* endpoints; cross-tenant is 404.
    for (const req of [
      { method: "GET" as const, url: `/v3/remote/runners/${runnerId}/fs/dirs` },
      {
        method: "POST" as const,
        url: `/v3/remote/runners/${runnerId}/fs/mkdir`,
        payload: { path: "D:/Projects", name: "sub" },
      },
      {
        method: "POST" as const,
        url: `/v3/remote/runners/${runnerId}/fs/select`,
        payload: { path: "D:/Projects" },
      },
    ]) {
      const denied = await app.inject({ ...req, headers: memberHeaders });
      assert.equal(denied.statusCode, 403);
      const foreign = await app.inject({ ...req, headers: otherHeaders });
      assert.equal(foreign.statusCode, 404);
    }

    // 2. Path & name validation rejects traversal, UNC/device, tilde escapes, reserved names, unknown keys.
    for (const badPath of [
      "../secret",
      "\\\\attacker\\share",
      "//attacker/share",
      "\\\\.\\pipe\\x",
      "~/C:/Windows",
      "~//attacker/share",
      "D:/Projects\x07",
    ]) {
      const res = await app.inject({
        method: "GET",
        url: `/v3/remote/runners/${runnerId}/fs/dirs?path=${encodeURIComponent(badPath)}`,
        headers: ownerHeaders,
      });
      assert.equal(res.statusCode, 400, `expected 400 for path ${badPath}`);
    }
    const extraQuery = await app.inject({
      method: "GET",
      url: `/v3/remote/runners/${runnerId}/fs/dirs?extra=1`,
      headers: ownerHeaders,
    });
    assert.equal(extraQuery.statusCode, 400);

    for (const badName of [
      "..",
      "CON",
      "nul",
      "com1.txt",
      "trail.",
      "a/b",
      "x\x01y",
    ]) {
      const res = await app.inject({
        method: "POST",
        url: `/v3/remote/runners/${runnerId}/fs/mkdir`,
        headers: ownerHeaders,
        payload: { path: "D:/Projects", name: badName },
      });
      assert.equal(res.statusCode, 400, `expected 400 for name ${badName}`);
    }
    const extraBody = await app.inject({
      method: "POST",
      url: `/v3/remote/runners/${runnerId}/fs/select`,
      headers: ownerHeaders,
      payload: { path: "D:/Projects", unexpected: true },
    });
    assert.equal(extraBody.statusCode, 400);

    // 3. Admin can list directories and mkdir.
    const dirsPromise = app.inject({
      method: "GET",
      url: `/v3/remote/runners/${runnerId}/fs/dirs?path=D%3A%2FProjects`,
      headers: adminHeaders,
    });
    const listCmd = await modern.nextFrame("fs_command");
    assert.equal(listCmd.action, "list");
    ws.send(
      JSON.stringify({
        type: "fs_result",
        request_id: listCmd.request_id,
        ok: true,
        current_path: "D:/Projects",
        display_path: "D:/Projects",
        parent_path: "D:/",
        home_path: "C:/Users/demo",
        roots: ["C:/", "D:/"],
        entries: [{ name: "agenthub", path: "D:/Projects/agenthub" }],
        has_more: false,
      }),
    );
    const dirsRes = await dirsPromise;
    assert.equal(dirsRes.statusCode, 200);

    const mkdirPromise = app.inject({
      method: "POST",
      url: `/v3/remote/runners/${runnerId}/fs/mkdir`,
      headers: adminHeaders,
      payload: { path: "D:/Projects", name: "new-app" },
    });
    const mkdirCmd = await modern.nextFrame("fs_command");
    assert.equal(mkdirCmd.action, "mkdir");
    ws.send(
      JSON.stringify({
        type: "fs_result",
        request_id: mkdirCmd.request_id,
        ok: true,
        created_path: "D:/Projects/new-app",
      }),
    );
    const mkdirRes = await mkdirPromise;
    assert.equal(mkdirRes.statusCode, 200);

    // 4. Malformed fs_result returns 502 without dropping the Runner WebSocket.
    const badResultPromise = app.inject({
      method: "GET",
      url: `/v3/remote/runners/${runnerId}/fs/dirs?path=D%3A%2FProjects`,
      headers: ownerHeaders,
    });
    const badResultCmd = await modern.nextFrame("fs_command");
    ws.send(
      JSON.stringify({
        type: "fs_result",
        request_id: badResultCmd.request_id,
        ok: true,
        unexpected_field: "boom",
      }),
    );
    const badResultRes = await badResultPromise;
    assert.equal(badResultRes.statusCode, 502);
    assert.equal(ws.readyState, WebSocket.OPEN);

    // 5. Select missing workspace_id returns 502; valid select authorizes connect immediately.
    const badSelectPromise = app.inject({
      method: "POST",
      url: `/v3/remote/runners/${runnerId}/fs/select`,
      headers: ownerHeaders,
      payload: { path: "D:/Projects/agenthub" },
    });
    const badSelectCmd = await modern.nextFrame("fs_command");
    ws.send(
      JSON.stringify({
        type: "fs_result",
        request_id: badSelectCmd.request_id,
        ok: true,
      }),
    );
    assert.equal((await badSelectPromise).statusCode, 502);

    const selectedWs = "ws-agenthub-" + "2".repeat(16);
    const selectPromise = app.inject({
      method: "POST",
      url: `/v3/remote/runners/${runnerId}/fs/select`,
      headers: ownerHeaders,
      payload: { path: "D:/Projects/agenthub" },
    });
    const selectCmd = await modern.nextFrame("fs_command");
    ws.send(
      JSON.stringify({
        type: "fs_result",
        request_id: selectCmd.request_id,
        ok: true,
        workspace_id: selectedWs,
        label: "Projects/agenthub",
        display_path: "D:/Projects/agenthub",
      }),
    );
    assert.equal((await selectPromise).statusCode, 200);

    const connectRes = await app.inject({
      method: "POST",
      url: `/v3/remote/runners/${runnerId}/commands`,
      headers: ownerHeaders,
      payload: {
        client_cmd_id: "cmd-create-selected-1",
        hub_session_id: "hub-selected-1",
        host_generation: "gen-fs-1",
        command: {
          action: "connect",
          mode: "create",
          workspace_path: selectedWs,
          agent_type: "claude_code",
        },
      },
    });
    assert.equal(connectRes.statusCode, 202);

    // 6. Universal preview succeeds on modern runner.
    const previewRes = await app.inject({
      method: "POST",
      url: `/v3/remote/runners/${runnerId}/commands`,
      headers: ownerHeaders,
      payload: {
        client_cmd_id: "cmd-preview-claude-1",
        hub_session_id: "hub-preview-1",
        host_generation: "gen-fs-1",
        command: {
          action: "connect",
          mode: "preview",
          workspace_path: baseWs,
          provider_session_id: "claude_abc123",
        },
      },
    });
    assert.equal(previewRes.statusCode, 202);

    // 7. Broker concurrency cap (8 per runner -> 9th returns 429 fs_busy) & connection_replaced rejects pending (503).
    const inFlight: Array<Promise<{ statusCode: number }>> = [];
    for (let i = 0; i < 8; i++) {
      inFlight.push(
        Promise.resolve(
          app.inject({
            method: "GET",
            url: `/v3/remote/runners/${runnerId}/fs/dirs?path=D%3A%2FProjects`,
            headers: ownerHeaders,
          }),
        ),
      );
      await modern.nextFrame("fs_command");
    }
    const ninth = await app.inject({
      method: "GET",
      url: `/v3/remote/runners/${runnerId}/fs/dirs?path=D%3A%2FProjects`,
      headers: ownerHeaders,
    });
    assert.equal(ninth.statusCode, 429);

    const replaced = await connectRunnerWs(
      address,
      runnerId,
      "gen-fs-2",
      ["remote_fs"],
      keys.privateKey,
    );
    wsReplacement = replaced.ws;
    const rejectedResponses = await Promise.all(inFlight);
    for (const r of rejectedResponses) {
      assert.equal(r.statusCode, 503);
    }

    // 8. Legacy runner (codex_session_control ONLY): Codex UUID preview allowed, non-Codex preview & remote_fs blocked.
    const legacy = await connectRunnerWs(
      address,
      legacyRunnerId,
      "gen-legacy-1",
      ["codex_session_control"],
      legacyKeys.privateKey,
    );
    legacyWs = legacy.ws;
    legacyWs.send(
      JSON.stringify({
        type: "data",
        seq: 1,
        payload: {
          type: "ready",
          host_generation: "gen-legacy-1",
          workspaces: [baseWs],
          sessions: [],
        },
      }),
    );
    await legacy.nextFrame("ack");

    const legacyFs = await app.inject({
      method: "GET",
      url: `/v3/remote/runners/${legacyRunnerId}/fs/dirs`,
      headers: ownerHeaders,
    });
    assert.equal(legacyFs.statusCode, 400);

    const legacyCodexPreview = await app.inject({
      method: "POST",
      url: `/v3/remote/runners/${legacyRunnerId}/commands`,
      headers: ownerHeaders,
      payload: {
        client_cmd_id: "cmd-legacy-codex",
        hub_session_id: "hub-legacy-codex",
        host_generation: "gen-legacy-1",
        command: {
          action: "connect",
          mode: "preview",
          workspace_path: baseWs,
          provider_session_id: "11111111-2222-3333-4444-555555555555",
        },
      },
    });
    assert.equal(legacyCodexPreview.statusCode, 202);

    const legacyClaudePreview = await app.inject({
      method: "POST",
      url: `/v3/remote/runners/${legacyRunnerId}/commands`,
      headers: ownerHeaders,
      payload: {
        client_cmd_id: "cmd-legacy-claude",
        hub_session_id: "hub-legacy-claude",
        host_generation: "gen-legacy-1",
        command: {
          action: "connect",
          mode: "preview",
          workspace_path: baseWs,
          provider_session_id: "claude_abc123",
        },
      },
    });
    assert.equal(legacyClaudePreview.statusCode, 400);
  } finally {
    ws?.close();
    wsReplacement?.close();
    legacyWs?.close();
    await app.close();
    remoteContent.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
