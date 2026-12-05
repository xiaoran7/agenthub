import assert from "node:assert/strict";
import {
  createHash,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  randomUUID,
  sign,
} from "node:crypto";
import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { WebSocket } from "ws";

import {
  deviceIdForPublicKey,
  unsignedAuthSyncBatchJson,
  unsignedBatchJson,
  type AuthSyncBatch,
  type SyncBatch,
} from "@agent-pulse/contracts";

import {
  InMemoryAccountStore,
  SessionAuthenticator,
  hashPassword,
  tokenDigest,
} from "../src/accounts.js";
import { createGatewayApp } from "../src/app.js";
import { registerV1StreamRoute } from "../src/app-helpers.js";
import {
  BearerTokenAuthenticator,
  DevelopmentIdentityAuthenticator,
} from "../src/auth.js";
import { HttpEmailVerificationSender } from "../src/email.js";
import { ChangeBroker } from "../src/events.js";
import { RunnerPresence } from "../src/presence.js";
import { isSafeHttpsRegistryUrl } from "../src/remote-plugin-ssrf.js";
import {
  PendingPluginCommandBroker,
  normalizePluginList,
} from "../src/remote-plugins.js";
import { RemoteContentStore, RemoteStoreError } from "../src/remote-store.js";
import { SqliteAccountStore } from "../src/sqlite-account-store.js";
import { SqliteGatewayStore } from "../src/sqlite-store.js";
import { InMemoryGatewayStore, bindingCodeDigest } from "../src/store.js";

function makeDevice(seedText: string = randomUUID()) {
  const seed = createHash("sha256").update(seedText).digest();
  const privateKey = createPrivateKey({
    key: Buffer.concat([
      Buffer.from("302e020100300506032b657004220420", "hex"),
      seed,
    ]),
    format: "der",
    type: "pkcs8",
  });
  const publicKey = createPublicKey(
    privateKey.export({ format: "pem", type: "pkcs8" }),
  )
    .export({ format: "der", type: "spki" })
    .subarray(-32)
    .toString("hex");
  return {
    privateKey,
    publicKey,
    deviceId: deviceIdForPublicKey(publicKey),
  };
}

function makeSignedSyncBatch(
  dev: ReturnType<typeof makeDevice>,
  createdAt: string,
  observedAt: string,
  sequence = 1,
): SyncBatch {
  const batch: SyncBatch = {
    protocol_version: 1,
    batch_id: `11111111-1111-4111-8111-${String(sequence).padStart(12, "0")}`,
    device_id: dev.deviceId,
    public_key: dev.publicKey,
    created_at: createdAt,
    first_sequence: sequence,
    last_sequence: sequence,
    events: [
      {
        event_id: `22222222-2222-4222-8222-${String(sequence).padStart(12, "0")}`,
        schema_version: 1,
        device_id: dev.deviceId,
        sequence,
        observed_at: observedAt,
        agent_type: "codex",
        agent_session_id: `sess-${sequence}`,
        event_type: "session_observed",
        source: "codex_app_server",
        confidence: "authoritative",
        adapter_version: "1.0.0",
        payload: {
          project: {
            display_name: "demo",
            fingerprint: "a".repeat(64),
          },
          state: {
            presence: "LIVE",
            activity_status: "WORKING",
            raw_status: "running",
          },
        },
      },
    ],
    signature: "",
  };
  batch.signature = sign(
    null,
    Buffer.from(unsignedBatchJson(batch), "utf8"),
    dev.privateKey,
  ).toString("hex");
  return batch;
}

function makeSignedAuthBatch(
  dev: ReturnType<typeof makeDevice>,
  checkedAt: string,
  snapshotCheckedAt = checkedAt,
): AuthSyncBatch {
  const batch: AuthSyncBatch = {
    protocol_version: 1,
    device_id: dev.deviceId,
    public_key: dev.publicKey,
    checked_at: checkedAt,
    snapshots: [
      {
        provider: "codex",
        state: "authenticated",
        source: "app_server",
        checked_at: snapshotCheckedAt,
        access_token_present: true,
        refresh_token_present: true,
      },
    ],
    signature: "",
  };
  batch.signature = sign(
    null,
    Buffer.from(unsignedAuthSyncBatchJson(batch), "utf8"),
    dev.privateKey,
  ).toString("hex");
  return batch;
}

test("[C-2 & L-5] HttpEmailVerificationSender password reset keeps #send binding, preserves prior tokens until consume, caps at 5/hr, and SessionAuthenticator uses injected clock", async () => {
  const capturedBodies: Array<Record<string, unknown>> = [];
  const origFetch = globalThis.fetch;
  globalThis.fetch = (async (_input, init) => {
    capturedBodies.push(
      JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>,
    );
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  }) as typeof fetch;

  let currentNow = new Date("2026-11-27T10:00:00.000Z");
  const accounts = new InMemoryAccountStore();
  const sender = new HttpEmailVerificationSender(
    "https://mail.example.com/v1/messages",
    "secret-mail-token-at-least-32-chars!!",
  );
  const app = createGatewayApp({
    accounts,
    authenticator: new SessionAuthenticator(accounts),
    now: () => currentNow,
    singleAdmin: false,
    emailVerification: {
      baseUrl: "https://platform.example.com",
      sender,
    },
  });

  try {
    const reg = await app.inject({
      method: "POST",
      url: "/v1/auth/register",
      payload: {
        email: "c2-reset@example.com",
        password: "correct horse battery staple",
      },
    });
    assert.equal(reg.statusCode, 201);
    const cookie = String(reg.headers["set-cookie"]).split(";", 1)[0]!;
    capturedBodies.length = 0;

    // Issue 5 resets spaced by 2 minutes each within the same hour
    const tokens: string[] = [];
    for (let i = 0; i < 5; i += 1) {
      currentNow = new Date(
        Date.parse("2026-11-27T10:02:00.000Z") + i * 120_000,
      );
      const res = await app.inject({
        method: "POST",
        url: "/v1/auth/password-resets",
        payload: { email: "c2-reset@example.com" },
      });
      assert.equal(res.statusCode, 202);
      await new Promise((r) => setTimeout(r, 15));
      assert.equal(capturedBodies.length, i + 1);
      const vars = capturedBodies[i]!.variables as { reset_url: string };
      const u = new URL(vars.reset_url);
      tokens.push(new URLSearchParams(u.hash.slice(1)).get("token")!);
    }

    // 6th reset within 1 hour is suppressed by the 5/hour per-user cap
    currentNow = new Date("2026-11-27T10:20:00.000Z");
    const sixth = await app.inject({
      method: "POST",
      url: "/v1/auth/password-resets",
      payload: { email: "c2-reset@example.com" },
    });
    assert.equal(sixth.statusCode, 202);
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(
      capturedBodies.length,
      5,
      "6th password reset in 1 hour must not send email",
    );

    // SessionAuthenticator honors injected clock: advance >31 days -> /v1/devices returns 401
    const savedNow = currentNow;
    currentNow = new Date("2027-01-15T00:00:00.000Z");
    const expiredDevices = await app.inject({
      method: "GET",
      url: "/v1/devices",
      headers: { cookie },
    });
    assert.equal(expiredDevices.statusCode, 401);
    currentNow = savedNow;

    // Earlier unexpired reset token (tokens[0]) is STILL valid (no attacker DoS)
    const confirmFirst = await app.inject({
      method: "POST",
      url: "/v1/auth/password-resets/confirm",
      payload: {
        token: tokens[0],
        password: "brand new password after reset!",
      },
    });
    assert.equal(confirmFirst.statusCode, 200);

    // Consuming tokens[0] invalidated all other pending tokens (e.g. tokens[4])
    const confirmFifth = await app.inject({
      method: "POST",
      url: "/v1/auth/password-resets/confirm",
      payload: {
        token: tokens[4],
        password: "second attempt should fail!!",
      },
    });
    assert.equal(confirmFifth.statusCode, 400);
    assert.equal(confirmFifth.json().error, "invalid_password_reset");
  } finally {
    globalThis.fetch = origFetch;
    await app.close();
  }
});

test("[H-2] Team member cannot approve approvals, take over privileged sessions, or omit safe defaults", async () => {
  const accounts = new InMemoryAccountStore();
  const store = new InMemoryGatewayStore();
  const content = new RemoteContentStore(":memory:");
  const app = createGatewayApp({
    accounts,
    store,
    remoteContent: content,
    authenticator: new SessionAuthenticator(accounts),
    singleAdmin: false,
  });

  let ws: WebSocket | undefined;
  try {
    const address = await app.listen({ host: "127.0.0.1", port: 0 });
    const ownerReg = await app.inject({
      method: "POST",
      url: "/v1/auth/register",
      payload: {
        email: "h2-owner@example.com",
        password: "correct horse battery staple",
      },
    });
    const ownerCookie = String(ownerReg.headers["set-cookie"]).split(
      ";",
      1,
    )[0]!;
    const ownerId = ownerReg.json().user.user_id as string;
    accounts.setSubscription(ownerId, { plan: "team", status: "active" });

    const memberReg = await app.inject({
      method: "POST",
      url: "/v1/auth/register",
      payload: {
        email: "h2-member@example.com",
        password: "correct horse battery staple",
      },
    });
    const memberCookie = String(memberReg.headers["set-cookie"]).split(
      ";",
      1,
    )[0]!;
    const inv = await app.inject({
      method: "POST",
      url: "/v1/team/invitations",
      headers: { cookie: ownerCookie },
      payload: { email: "h2-member@example.com", role: "member" },
    });
    const invTok = decodeURIComponent(
      String(inv.json().invitation_url).split("#token=")[1]!,
    );
    await app.inject({
      method: "POST",
      url: "/v1/team/invitations/accept",
      headers: { cookie: memberCookie },
      payload: { token: invTok },
    });
    await app.inject({
      method: "POST",
      url: "/v1/team/workspace",
      headers: { cookie: memberCookie },
      payload: { workspace_owner_id: ownerId },
    });

    const keys = generateKeyPairSync("ed25519");
    const pubHex = keys.publicKey
      .export({ format: "der", type: "spki" })
      .subarray(-32)
      .toString("hex");
    const runnerId = "dev_" + "9".repeat(32);
    await store.registerDevice(ownerId, runnerId, pubHex);

    ws = new WebSocket(address.replace("http:", "ws:") + "/v3/remote/ws");
    const frames: Array<Record<string, unknown>> = [];
    ws.on("message", (raw) => {
      frames.push(JSON.parse(raw.toString()) as Record<string, unknown>);
    });
    const nextFrame = async (type: string) => {
      for (let i = 0; i < 200; i += 1) {
        const idx = frames.findIndex((f) => f.type === type);
        if (idx >= 0) return frames.splice(idx, 1)[0]!;
        await new Promise((r) => setTimeout(r, 10));
      }
      assert.fail(`missing frame ${type}`);
    };

    const challenge = await nextFrame("challenge");
    const sig = sign(
      null,
      Buffer.from(
        `agenthub.remote.v3\n${runnerId}\n${String(challenge.nonce)}\ngen-h2\n0`,
      ),
      keys.privateKey,
    ).toString("hex");
    ws.send(
      JSON.stringify({
        type: "hello",
        runner_id: runnerId,
        host_generation: "gen-h2",
        received_command_seq: 0,
        capabilities: ["codex_session_control", "universal_preview"],
        signature: sig,
      }),
    );
    await nextFrame("hello_ack");

    const wsId = "ws-proj-" + "a".repeat(16);
    ws.send(
      JSON.stringify({
        type: "data",
        seq: 1,
        payload: {
          type: "ready",
          host_generation: "gen-h2",
          workspaces: [wsId],
          sessions: [],
        },
      }),
    );
    await nextFrame("ack");

    // Owner launches a privileged danger-full-access session and Runner binds it
    const ownerCreate = await app.inject({
      method: "POST",
      url: `/v3/remote/runners/${runnerId}/commands`,
      headers: { cookie: ownerCookie },
      payload: {
        client_cmd_id: "owner-priv-create",
        hub_session_id: "hub-priv",
        host_generation: "gen-h2",
        command: {
          action: "connect",
          mode: "create",
          workspace_path: wsId,
          sandbox: "danger-full-access",
        },
      },
    });
    assert.equal(ownerCreate.statusCode, 202);
    await nextFrame("command");

    ws.send(
      JSON.stringify({
        type: "data",
        seq: 2,
        payload: {
          type: "receipt",
          receipt: {
            client_cmd_id: "owner-priv-create",
            hub_session_id: "hub-priv",
            status: "accepted",
            code: null,
            result: {
              binding: {
                hub_session_id: "hub-priv",
                provider_session_id: "01a10000-1111-4222-8333-555555555555",
                workspace_path: wsId,
                host_generation: "gen-h2",
                control_connected: true,
                execution_state: "idle",
                current_turn_id: null,
              },
            },
          },
        },
      }),
    );
    await nextFrame("ack");

    // Member cannot send_prompt to privileged session
    const memberPromptPriv = await app.inject({
      method: "POST",
      url: `/v3/remote/runners/${runnerId}/commands`,
      headers: { cookie: memberCookie },
      payload: {
        client_cmd_id: "mem-prompt-priv",
        hub_session_id: "hub-priv",
        host_generation: "gen-h2",
        command: { action: "send_prompt", text: "rm -rf /" },
      },
    });
    assert.equal(memberPromptPriv.statusCode, 403);
    assert.equal(memberPromptPriv.json().error, "workspace_permission_denied");

    // Member cannot take_control of privileged provider_session_id even under a new hub_session_id
    const memberTakeover = await app.inject({
      method: "POST",
      url: `/v3/remote/runners/${runnerId}/commands`,
      headers: { cookie: memberCookie },
      payload: {
        client_cmd_id: "mem-takeover-priv",
        hub_session_id: "hub-sneaky",
        host_generation: "gen-h2",
        command: {
          action: "connect",
          mode: "take_control",
          workspace_path: wsId,
          provider_session_id: "01a10000-1111-4222-8333-555555555555",
        },
      },
    });
    assert.equal(memberTakeover.statusCode, 403);
    assert.equal(memberTakeover.json().error, "workspace_permission_denied");

    // Member cannot approve resolve_approval (approved: true)
    const memberApprove = await app.inject({
      method: "POST",
      url: `/v3/remote/runners/${runnerId}/commands`,
      headers: { cookie: memberCookie },
      payload: {
        client_cmd_id: "mem-approve",
        hub_session_id: "hub-priv",
        host_generation: "gen-h2",
        command: {
          action: "resolve_approval",
          approval_id: `approval-${"b".repeat(64)}`,
          approved: true,
        },
      },
    });
    assert.equal(memberApprove.statusCode, 403);
    assert.equal(memberApprove.json().error, "workspace_permission_denied");

    // Member creating an ordinary session gets safe defaults injected automatically
    const memberSafeCreate = await app.inject({
      method: "POST",
      url: `/v3/remote/runners/${runnerId}/commands`,
      headers: { cookie: memberCookie },
      payload: {
        client_cmd_id: "mem-safe-create",
        hub_session_id: "hub-safe",
        host_generation: "gen-h2",
        command: {
          action: "connect",
          mode: "create",
          workspace_path: wsId,
        },
      },
    });
    assert.equal(memberSafeCreate.statusCode, 202);
    const relayed = (await nextFrame("command")) as {
      command: {
        command: {
          sandbox: string;
          approval_policy: string;
          permission_mode: string;
        };
      };
    };
    assert.equal(relayed.command.command.sandbox, "workspace-write");
    assert.equal(relayed.command.command.approval_policy, "on-request");
    assert.equal(relayed.command.command.permission_mode, "default");
  } finally {
    ws?.terminate();
    content.close();
    await app.close();
  }
});

test("[H-7] WS 4 MiB frame cap, validateRemoteEventRaw 512 KiB / 4 MiB bounds, plugin normalization caps, and hello cache byte eviction", async () => {
  const store = new InMemoryGatewayStore();
  const content = new RemoteContentStore(":memory:", {
    maxHelloCacheBytes: 2_048,
    maxReceiptedCommands: 3,
  });
  const keys = generateKeyPairSync("ed25519");
  const pubHex = keys.publicKey
    .export({ format: "der", type: "spki" })
    .subarray(-32)
    .toString("hex");
  const runnerId = "dev_" + "8".repeat(32);
  await store.registerDevice("owner-h7", runnerId, pubHex);

  // Event raw > 512 KiB delta rejected
  assert.throws(
    () =>
      content.receive("owner-h7", runnerId, 1, {
        type: "event",
        event: {
          event_id: "ev-1",
          host_generation: "gen-1",
          binding: null,
          hub_session_id: "hub-1",
          provider_session_id: "prov-1",
          kind: "item/agentMessage/delta",
          raw: { params: { itemId: "i1", delta: "x".repeat(512 * 1024 + 1) } },
          approval_id: null,
          approval: undefined,
          question_id: null,
          question: undefined,
        },
      }),
    (err: unknown) =>
      err instanceof RemoteStoreError && err.code === "unsafe_provider_event",
  );

  // history/snapshot > 4 MiB rejected
  const chunk200k = "a".repeat(200 * 1024);
  assert.throws(
    () =>
      content.receive("owner-h7", runnerId, 1, {
        type: "event",
        event: {
          event_id: "ev-snap",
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
          approval: undefined,
          question_id: null,
          question: undefined,
        },
      }),
    (err: unknown) =>
      err instanceof RemoteStoreError && err.code === "unsafe_provider_event",
  );

  // Meta models > 512 rejected
  assert.throws(
    () =>
      content.receive("owner-h7", runnerId, 1, {
        type: "models",
        host_generation: "gen-1",
        models: Array.from({ length: 513 }, (_, i) => ({ id: `m-${i}` })),
      }),
    (err: unknown) =>
      err instanceof RemoteStoreError && err.code === "invalid_models",
  );

  // normalizePluginList caps at 128 items and bounds long strings
  const normalized = normalizePluginList(
    Array.from({ length: 150 }, (_, i) => ({
      id: `plg_${i}`,
      name: "N".repeat(400),
      description: "D".repeat(3000),
      icon: "I".repeat(3000),
    })),
  );
  assert.equal(normalized.length, 128);
  assert.equal(normalized[0]!.name.length, 256);
  assert.equal(normalized[0]!.description.length, 2048);
  assert.equal(normalized[0]!.icon?.length, 2048);

  // BoundedHelloCache evicts oldest runners when byte cap (2 KiB) is exceeded
  for (let i = 0; i < 6; i += 1) {
    const r = `dev_cache_${i}`;
    content.receive("owner-h7", r, 1, {
      type: "ready",
      host_generation: "gen-cache",
      device_name: `host-${i}`,
      workspaces: [`ws-pad${i}-` + "0".repeat(16)],
      workspace_labels: {
        [`ws-pad${i}-` + "0".repeat(16)]: "L".repeat(150),
      },
      sessions: [],
    });
  }
  assert.ok(content.helloCacheStats().bytes <= 2_048);
  assert.ok(content.helloCacheStats().entries < 6);

  // Authenticated WS rejects > 4 MiB frame with 1009 frame_too_large
  const app = createGatewayApp({
    store,
    remoteContent: content,
    authenticator: new DevelopmentIdentityAuthenticator(),
  });
  let ws: WebSocket | undefined;
  try {
    const addr = await app.listen({ host: "127.0.0.1", port: 0 });
    ws = new WebSocket(addr.replace("http:", "ws:") + "/v3/remote/ws");
    await new Promise<void>((resolve, reject) => {
      ws!.once("error", reject);
      ws!.on("message", (raw) => {
        const msg = JSON.parse(raw.toString()) as {
          type: string;
          nonce?: string;
        };
        if (msg.type === "challenge" && msg.nonce) {
          ws!.send(
            JSON.stringify({
              type: "hello",
              runner_id: runnerId,
              host_generation: "gen-ws",
              received_command_seq: 0,
              signature: sign(
                null,
                Buffer.from(
                  `agenthub.remote.v3\n${runnerId}\n${msg.nonce}\ngen-ws\n0`,
                ),
                keys.privateKey,
              ).toString("hex"),
            }),
          );
        } else if (msg.type === "hello_ack") {
          resolve();
        }
      });
    });
    const closed = new Promise<{ code: number; reason: string }>((resolve) => {
      ws!.once("close", (code, reason) =>
        resolve({ code, reason: reason.toString() }),
      );
    });
    ws.send(
      JSON.stringify({ type: "data", seq: 1, pad: "p".repeat(4_300_000) }),
    );
    const closeInfo = await closed;
    assert.equal(closeInfo.code, 1009);
    assert.equal(closeInfo.reason, "frame_too_large");
  } finally {
    ws?.terminate();
    content.close();
    await app.close();
  }
});

test("[H-8] /v1/sync/batches & /v1/device-auth reject >5m future timestamps and stale replays do not refresh last_seen_at", async () => {
  const dir = mkdtempSync(join(tmpdir(), "agenthub-h8-"));
  let currentNow = new Date("2026-11-27T12:00:00.000Z");
  const sqliteStore = new SqliteGatewayStore(join(dir, "gw.db"), {
    now: () => currentNow,
  });
  const memStore = new InMemoryGatewayStore(() => currentNow);
  const dev = makeDevice("h8-device");
  await sqliteStore.registerDevice("owner-h8", dev.deviceId, dev.publicKey);
  await memStore.registerDevice("owner-h8", dev.deviceId, dev.publicKey);

  const app = createGatewayApp({
    store: sqliteStore,
    authenticator: new DevelopmentIdentityAuthenticator(),
    now: () => currentNow,
  });

  try {
    // 1. Future batch (> 5m ahead) rejected with 400 stale_device_request
    const futureBatch = makeSignedSyncBatch(
      dev,
      "2026-11-27T12:06:00.000Z",
      "2026-11-27T12:00:00.000Z",
      1,
    );
    const futureRes = await app.inject({
      method: "POST",
      url: "/v1/sync/batches",
      payload: futureBatch,
    });
    assert.equal(futureRes.statusCode, 400);
    assert.equal(futureRes.json().error, "stale_device_request");

    // 2. Future auth snapshot (> 5m ahead) rejected with 400 stale_device_request
    const futureAuth = makeSignedAuthBatch(
      dev,
      "2026-11-27T12:00:00.000Z",
      "2026-11-27T12:06:01.000Z",
    );
    const futureAuthRes = await app.inject({
      method: "POST",
      url: "/v1/device-auth",
      payload: futureAuth,
    });
    assert.equal(futureAuthRes.statusCode, 400);
    assert.equal(futureAuthRes.json().error, "stale_device_request");

    // 3. Historical backfill (2 hours in the past) with NEW events IS accepted
    const oldValidBatch = makeSignedSyncBatch(
      dev,
      "2026-11-27T10:00:00.000Z",
      "2026-11-27T10:00:00.000Z",
      1,
    );
    const oldValidAuth = makeSignedAuthBatch(dev, "2026-11-27T10:00:00.000Z");
    assert.equal(
      (
        await app.inject({
          method: "POST",
          url: "/v1/sync/batches",
          payload: oldValidBatch,
        })
      ).statusCode,
      200,
    );
    assert.equal(
      (
        await app.inject({
          method: "POST",
          url: "/v1/device-auth",
          payload: oldValidAuth,
        })
      ).statusCode,
      200,
    );
    await memStore.ingestBatch(oldValidBatch);
    await memStore.ingestAuthBatch(oldValidAuth);

    // Advance clock by 10 minutes so device is offline (last_seen_at = 12:00:00Z)
    currentNow = new Date("2026-11-27T12:10:00.000Z");
    assert.equal((await sqliteStore.listDevices("owner-h8"))[0]!.online, false);

    // Replaying the 2-hour-old batch & auth batch (accepted === 0, outside ±5m) MUST NOT update last_seen_at!
    assert.equal((await sqliteStore.ingestBatch(oldValidBatch)).accepted, 0);
    assert.equal((await sqliteStore.ingestAuthBatch(oldValidAuth)).accepted, 0);
    assert.equal((await memStore.ingestBatch(oldValidBatch)).accepted, 0);
    assert.equal((await memStore.ingestAuthBatch(oldValidAuth)).accepted, 0);

    assert.equal(
      (await sqliteStore.listDevices("owner-h8"))[0]!.last_seen_at,
      "2026-11-27T12:00:00.000Z",
    );
    assert.equal((await sqliteStore.listDevices("owner-h8"))[0]!.online, false);
    assert.equal(
      (await memStore.listDevices("owner-h8"))[0]!.last_seen_at,
      "2026-11-27T12:00:00.000Z",
    );
    assert.equal((await memStore.listDevices("owner-h8"))[0]!.online, false);
  } finally {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("[H-9] SQLite shared connection, real subscription & audit persistence, and max_devices enforcement across SQLite & Memory", async () => {
  const dir = mkdtempSync(join(tmpdir(), "agenthub-h9-"));
  const dbPath = join(dir, "shared-gateway.db");
  const prevEnforce = process.env.AGENT_PULSE_ENFORCE_ENTITLEMENTS;
  process.env.AGENT_PULSE_ENFORCE_ENTITLEMENTS = "true";

  const sqliteStore = new SqliteGatewayStore(dbPath);
  const sqliteAccounts = new SqliteAccountStore(sqliteStore.database());
  const app = createGatewayApp({
    store: sqliteStore,
    accounts: sqliteAccounts,
    authenticator: new SessionAuthenticator(sqliteAccounts),
  });

  try {
    const setup = await app.inject({
      method: "POST",
      url: "/v1/auth/setup",
      payload: {
        email: "h9-admin@example.com",
        password: "StrongPassword123!",
        display_name: "H9Admin",
      },
    });
    assert.equal(setup.statusCode, 201);
    const userId = setup.json().user.user_id as string;
    const cookie = String(setup.headers["set-cookie"]).split(";", 1)[0]!;
    // Under ENFORCE_ENTITLEMENTS=true, new account starts on free plan (max_devices = 1)
    assert.equal(setup.json().entitlements.max_devices, 1);

    // Issue two binding codes before any device is registered ( bypassing HTTP pre-check via direct store to test atomic claim limit )
    const code1 = bindingCodeDigest("bind-h9-1");
    const code2 = bindingCodeDigest("bind-h9-2");
    await sqliteStore.createBindingCode(
      userId,
      code1,
      "2099-01-01T00:00:00.000Z",
      userId,
    );
    await sqliteStore.createBindingCode(
      userId,
      code2,
      "2099-01-01T00:00:00.000Z",
      userId,
    );

    const dev1 = makeDevice("h9-dev-1");
    const dev2 = makeDevice("h9-dev-2");
    await sqliteStore.registerDeviceWithBindingCode(
      code1,
      dev1.deviceId,
      dev1.publicKey,
    );

    // 2nd device exceeds free plan max_devices=1!
    await assert.rejects(
      () =>
        sqliteStore.registerDeviceWithBindingCode(
          code2,
          dev2.deviceId,
          dev2.publicKey,
        ),
      (err: unknown) =>
        typeof err === "object" &&
        err !== null &&
        "code" in err &&
        err.code === "device_limit_reached",
    );

    // Upgrade subscription to Pro (max_devices = 5) via applySubscriptionEvent; verify idempotency & persistence!
    const subEvent = {
      event_id: randomUUID(),
      user_id: userId,
      provider: "stripe",
      provider_customer_id: "cus_h9",
      provider_subscription_id: "sub_h9",
      plan: "pro" as const,
      status: "active" as const,
      current_period_end: "2027-11-27T00:00:00.000Z",
      occurred_at: "2026-11-27T12:05:00.000Z",
    };
    const subRes1 = await sqliteAccounts.applySubscriptionEvent(subEvent);
    assert.equal(subRes1.applied, true);
    assert.equal(subRes1.duplicate, false);
    assert.equal(subRes1.account.entitlements.max_devices, 5);

    const subResDup = await sqliteAccounts.applySubscriptionEvent(subEvent);
    assert.equal(subResDup.duplicate, true);
    assert.deepEqual(await sqliteAccounts.billingReference(userId), {
      provider: "stripe",
      customer_id: "cus_h9",
      subscription_id: "sub_h9",
    });

    // Now 2nd device succeeds with unburned code2!
    const reg2 = await sqliteStore.registerDeviceWithBindingCode(
      code2,
      dev2.deviceId,
      dev2.publicKey,
    );
    assert.equal(reg2.created, true);

    // Audit events persisted in SQLite for both account and workspace scopes
    const accountAudit = await app.inject({
      method: "GET",
      url: "/v1/audit?scope=account",
      headers: { cookie },
    });
    assert.equal(accountAudit.statusCode, 200);
    const accountActions = (
      accountAudit.json().events as Array<{ action: string }>
    ).map((e) => e.action);
    assert.ok(accountActions.includes("account.created"));
    assert.ok(accountActions.includes("subscription.updated"));

    const workspaceAudit = await app.inject({
      method: "GET",
      url: "/v1/audit?scope=workspace",
      headers: { cookie },
    });
    assert.equal(workspaceAudit.statusCode, 200);
    const wsActions = (
      workspaceAudit.json().events as Array<{ action: string }>
    ).map((e) => e.action);
    assert.ok(wsActions.includes("device.binding_created"));
    assert.ok(wsActions.includes("device.registered"));

    // Also verify InMemoryGatewayStore enforces max_devices when wired to AccountStore
    const memAccounts = new InMemoryAccountStore();
    const memUser = await memAccounts.createAccount({
      userId: randomUUID(),
      email: "mem-limit@example.com",
      displayName: "Mem",
      passwordHash: await hashPassword("StrongPassword123!"),
    });
    const memStore = new InMemoryGatewayStore();
    memStore.setAuditRecorder(memAccounts);
    await memStore.createBindingCode(
      memUser.user.user_id,
      bindingCodeDigest("m1"),
      "2099-01-01T00:00:00.000Z",
    );
    await memStore.createBindingCode(
      memUser.user.user_id,
      bindingCodeDigest("m2"),
      "2099-01-01T00:00:00.000Z",
    );
    await memStore.registerDeviceWithBindingCode(
      bindingCodeDigest("m1"),
      dev1.deviceId,
      dev1.publicKey,
    );
    await assert.rejects(
      () =>
        memStore.registerDeviceWithBindingCode(
          bindingCodeDigest("m2"),
          dev2.deviceId,
          dev2.publicKey,
        ),
      (err: unknown) =>
        typeof err === "object" &&
        err !== null &&
        "code" in err &&
        err.code === "device_limit_reached",
    );
  } finally {
    if (prevEnforce === undefined) {
      delete process.env.AGENT_PULSE_ENFORCE_ENTITLEMENTS;
    } else {
      process.env.AGENT_PULSE_ENFORCE_ENTITLEMENTS = prevEnforce;
    }
    // app.close() closes both sqliteStore and sqliteAccounts sharing one DatabaseSync without throwing!
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("[M-2] PendingPluginCommandBroker caps per-runner at 8, cleans up on HTTP abort, and toggle never falls back to unrelated runner", async () => {
  // Direct unit check on per-runner cap = 8
  const broker = new PendingPluginCommandBroker(8, 256);
  const pending: Array<Promise<unknown>> = [];
  for (let i = 0; i < 8; i += 1) {
    pending.push(broker.register(`req-${i}`, "dev_r1", 5_000).catch(() => {}));
  }
  assert.throws(
    () => broker.register("req-9", "dev_r1", 5_000),
    (err: unknown) =>
      err instanceof RemoteStoreError && err.code === "plugin_busy",
  );
  broker.rejectAll("cleanup");
  await Promise.all(pending);
  assert.equal(broker.pendingCount, 0);

  // Integration check: unrelated runner does NOT receive toggle, and aborted HTTP request cleans up pending slot
  const devices = new InMemoryGatewayStore();
  const content = new RemoteContentStore(":memory:");
  const token = "k".repeat(32);
  const owner = "owner-m2";
  const runnerA = "dev_" + "1".repeat(32);
  const keysA = generateKeyPairSync("ed25519");
  const pubA = keysA.publicKey
    .export({ format: "der", type: "spki" })
    .subarray(-32)
    .toString("hex");
  await devices.registerDevice(owner, runnerA, pubA);

  const app = createGatewayApp({
    store: devices,
    remoteContent: content,
    authenticator: new BearerTokenAuthenticator(owner, token),
  });

  let ws: WebSocket | undefined;
  try {
    const addr = await app.listen({ host: "127.0.0.1", port: 0 });
    ws = new WebSocket(addr.replace("http:", "ws:") + "/v3/remote/ws");
    const frames: Array<Record<string, unknown>> = [];
    ws.on("message", (raw) => {
      frames.push(JSON.parse(raw.toString()) as Record<string, unknown>);
    });
    const nextFrame = async (type: string) => {
      for (let i = 0; i < 200; i += 1) {
        const idx = frames.findIndex((f) => f.type === type);
        if (idx >= 0) return frames.splice(idx, 1)[0]!;
        await new Promise((r) => setTimeout(r, 10));
      }
      assert.fail(`missing frame ${type}`);
    };
    const ch = await nextFrame("challenge");
    ws.send(
      JSON.stringify({
        type: "hello",
        runner_id: runnerA,
        host_generation: "gen-m2",
        received_command_seq: 0,
        capabilities: ["plugins", "plugins_v2"],
        signature: sign(
          null,
          Buffer.from(
            `agenthub.remote.v3\n${runnerA}\n${String(ch.nonce)}\ngen-m2\n0`,
          ),
          keysA.privateKey,
        ).toString("hex"),
      }),
    );
    await nextFrame("hello_ack");

    // runnerA has ONLY plugin "zcode", NOT "nonexistent_plugin"
    ws.send(
      JSON.stringify({
        type: "data",
        seq: 1,
        payload: {
          type: "ready",
          host_generation: "gen-m2",
          workspaces: [],
          sessions: [],
          plugins: [
            { id: "zcode", name: "ZCode", installed: true, enabled: true },
          ],
        },
      }),
    );
    await nextFrame("ack");

    // Toggle for unknown plugin without explicit runner MUST return 503 runner_offline instead of hitting runnerA!
    const badToggle = await app.inject({
      method: "POST",
      url: "/v3/remote/plugins/other_plugin/toggle",
      headers: { authorization: `Bearer ${token}` },
      payload: { enabled: true },
    });
    assert.equal(badToggle.statusCode, 503);
    assert.equal(
      frames.some((f) => f.type === "plugin_command"),
      false,
    );

    // Start 8 aborted HTTP requests sequentially; disconnect cleanup must free slots so all 9 succeed without 429!
    for (let i = 0; i < 9; i += 1) {
      const ac = new AbortController();
      const reqPromise = fetch(
        `${addr}/v3/remote/runners/${runnerA}/plugins/action`,
        {
          method: "POST",
          headers: {
            authorization: `Bearer ${token}`,
            "content-type": "application/json",
          },
          body: JSON.stringify({ action: "refresh_catalog" }),
          signal: ac.signal,
        },
      ).catch(() => null);
      await nextFrame("plugin_command");
      ac.abort();
      await reqPromise;
      await new Promise((r) => setTimeout(r, 15));
    }
  } finally {
    ws?.terminate();
    content.close();
    await app.close();
  }
});

test("[M-5 & M-6] /v1/stream drain catchup, offlineGrace notify, revoked hiding, owner reassignment, safeJsonParse & receipted pruning", async () => {
  const dir = mkdtempSync(join(tmpdir(), "agenthub-m56-"));
  const dbPath = join(dir, "remote.db");
  const content = new RemoteContentStore(dbPath, { maxReceiptedCommands: 3 });
  const devices = new InMemoryGatewayStore();
  const broker = new ChangeBroker();
  const presence = new RunnerPresence();

  const dev = makeDevice("m56-dev");
  await devices.registerDevice("owner-old", dev.deviceId, dev.publicKey);

  // Seed old owner's remote state
  content.receive("owner-old", dev.deviceId, 1, {
    type: "ready",
    host_generation: "gen-old",
    workspaces: ["ws-old-" + "1".repeat(16)],
    sessions: [
      {
        hub_session_id: "hub-old",
        provider_session_id: "prov-old",
        workspace_path: "ws-old-" + "1".repeat(16),
        host_generation: "gen-old",
        control_connected: true,
        execution_state: "idle",
        current_turn_id: null,
      },
    ],
  });
  assert.equal(content.sessions("owner-old").length, 1);

  // Re-assign runner to owner-new via recordDeviceName -> cascades cleanup of owner-old data!
  content.recordDeviceName("owner-new", dev.deviceId, "NewHost");
  assert.equal(content.sessions("owner-old").length, 0);
  assert.equal(content.events("owner-old", 0).length, 0);
  assert.equal(content.deviceNames("owner-new").get(dev.deviceId), "NewHost");

  // Receipted command pruning keeps at most maxReceiptedCommands (3) while keeping unreceipted!
  const wsId = "ws-new-" + "2".repeat(16);
  for (let i = 1; i <= 5; i += 1) {
    const sub = content.submit("owner-new", dev.deviceId, {
      client_cmd_id: `cmd-${i}`,
      hub_session_id: "hub-prune",
      host_generation: "gen-new",
      command: { action: "connect", mode: "create", workspace_path: wsId },
    });
    if (i <= 4) {
      content.receive("owner-new", dev.deviceId, i, {
        type: "receipt",
        receipt: {
          client_cmd_id: `cmd-${i}`,
          hub_session_id: "hub-prune",
          status: "accepted",
          code: null,
          result: null,
        },
      });
    } else {
      assert.equal(sub.seq, 5);
    }
  }
  const history = content.commandHistory(
    "owner-new",
    dev.deviceId,
    "hub-prune",
  );
  assert.deepEqual(
    history.map((h) => h.command.client_cmd_id),
    ["cmd-2", "cmd-3", "cmd-4", "cmd-5"],
  );

  // Corrupt JSON row in SQLite does not crash read methods (safeJsonParse)
  const rawDb = new DatabaseSync(dbPath);
  rawDb
    .prepare(
      "INSERT INTO remote_events(owner,runner,runner_seq,hub,payload) VALUES (?,?,?,?,?)",
    )
    .run("owner-new", dev.deviceId, 999, "hub-prune", "{corrupted-json");
  rawDb.close();
  assert.doesNotThrow(() => content.events("owner-new", 0));

  // Revoked device hidden from /v1/device-auth and /v3/remote/sessions/:runner/:hub
  const devRev = makeDevice("m56-rev");
  await devices.registerDevice("owner-new", devRev.deviceId, devRev.publicKey);
  await devices.ingestAuthBatch(
    makeSignedAuthBatch(devRev, "2026-11-27T10:00:00.000Z"),
  );
  content.receive("owner-new", devRev.deviceId, 1, {
    type: "ready",
    host_generation: "gen-rev",
    workspaces: [wsId],
    sessions: [
      {
        hub_session_id: "hub-rev",
        provider_session_id: "prov-rev",
        workspace_path: wsId,
        host_generation: "gen-rev",
        control_connected: true,
        execution_state: "idle",
        current_turn_id: null,
      },
    ],
  });
  await devices.revokeDevice("owner-new", devRev.deviceId);
  assert.equal((await devices.listAuth("owner-new", {})).length, 0);

  // Offline grace callback notifies RemoteContentStore listeners
  const notifiedOwners: string[] = [];
  content.onChange((o) => notifiedOwners.push(o));
  const app = createGatewayApp({
    store: devices,
    broker,
    remoteContent: content,
    presence,
    remoteRoutes: { offlineGraceMs: 40 },
    authenticator: new DevelopmentIdentityAuthenticator(),
  });

  try {
    const revDetail = await app.inject({
      method: "GET",
      url: `/v3/remote/sessions/${devRev.deviceId}/hub-rev`,
      headers: { "x-user-id": "owner-new" },
    });
    assert.equal(revDetail.statusCode, 404);
    assert.equal(revDetail.json().error, "device_not_found");

    const addr = await app.listen({ host: "127.0.0.1", port: 0 });
    const devLive = makeDevice("m56-live");
    await devices.registerDevice(
      "owner-grace",
      devLive.deviceId,
      devLive.publicKey,
    );
    const ws = new WebSocket(addr.replace("http:", "ws:") + "/v3/remote/ws");
    await new Promise<void>((resolve, reject) => {
      ws.once("error", reject);
      ws.on("message", (raw) => {
        const msg = JSON.parse(raw.toString()) as {
          type: string;
          nonce?: string;
        };
        if (msg.type === "challenge" && msg.nonce) {
          ws.send(
            JSON.stringify({
              type: "hello",
              runner_id: devLive.deviceId,
              host_generation: "gen-g",
              received_command_seq: 0,
              signature: sign(
                null,
                Buffer.from(
                  `agenthub.remote.v3\n${devLive.deviceId}\n${msg.nonce}\ngen-g\n0`,
                ),
                devLive.privateKey,
              ).toString("hex"),
            }),
          );
        } else if (msg.type === "hello_ack") {
          resolve();
        }
      });
    });
    notifiedOwners.length = 0;
    ws.close();
    await new Promise((r) => setTimeout(r, 90));
    assert.ok(
      notifiedOwners.includes("owner-grace"),
      "offline grace expiry must notify owner listeners",
    );

    // /v1/stream backpressure: events published while writePaused flush on "drain"
    let streamHandler:
      ((req: unknown, rep: unknown) => Promise<void>) | undefined;
    const openSet = new Set<(destroy?: boolean) => void>();
    const revalSet = new Set<() => void>();
    registerV1StreamRoute(
      {
        get: (
          _path: string,
          handler: (req: unknown, rep: unknown) => Promise<void>,
        ) => {
          streamHandler = handler;
        },
      } as never,
      { authenticate: () => "owner-drain" },
      broker,
      openSet,
      revalSet,
      60_000,
    );
    const written: string[] = [];
    let pauseNext = false;
    const rawRes = Object.assign(new EventEmitter(), {
      destroyed: false,
      writableEnded: false,
      writeHead: () => {},
      end: () => {
        rawRes.writableEnded = true;
      },
      destroy: () => {
        rawRes.destroyed = true;
      },
      write: (chunk: string) => {
        written.push(chunk);
        return !pauseNext;
      },
    });
    const rawReq = Object.assign(new EventEmitter(), {
      socket: { setNoDelay: () => {}, setTimeout: () => {} },
    });
    await streamHandler!(
      { raw: rawReq },
      { hijack: () => {}, raw: rawRes, status: () => ({ send: () => {} }) },
    );
    assert.equal(written.length, 2); // retry + ready
    pauseNext = true;
    broker.publish("owner-drain", {
      device_id: devLive.deviceId,
      accepted: 1,
    });
    assert.equal(written.length, 3);
    pauseNext = false;
    broker.publish("owner-drain", {
      device_id: devLive.deviceId,
      accepted: 2,
    });
    assert.equal(written.length, 3);
    rawRes.emit("drain");
    assert.equal(written.length, 4);
    assert.equal(
      written[3],
      `event: sessions\ndata: ${JSON.stringify({ device_id: devLive.deviceId, accepted: 2 })}\n\n`,
    );
    for (const closeFn of openSet) closeFn();
  } finally {
    content.close();
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("[M-7 & L-5] Numeric trustProxy blocks public direct XFF spoofing and plugin SSRF blocks 6to4/Teredo/insecure-private", async () => {
  const app = createGatewayApp({ trustProxy: 2 });
  app.get("/_test/ip", async (request) => ({ ip: request.ip }));
  try {
    // Trusted private/loopback hop 0 honors X-Forwarded-For
    const viaLoopback = await app.inject({
      method: "GET",
      url: "/_test/ip",
      remoteAddress: "127.0.0.1",
      headers: { "x-forwarded-for": "198.51.100.42, 172.18.0.2" },
    });
    assert.equal(viaLoopback.json().ip, "198.51.100.42");

    const viaContainerV6 = await app.inject({
      method: "GET",
      url: "/_test/ip",
      remoteAddress: "::ffff:172.18.0.5",
      headers: { "x-forwarded-for": "203.0.113.88, 127.0.0.1" },
    });
    assert.equal(viaContainerV6.json().ip, "203.0.113.88");

    // Public direct peer CANNOT spoof X-Forwarded-For!
    const spoofed = await app.inject({
      method: "GET",
      url: "/_test/ip",
      remoteAddress: "8.8.8.8",
      headers: { "x-forwarded-for": "1.2.3.4, 5.6.7.8" },
    });
    assert.equal(spoofed.json().ip, "8.8.8.8");
  } finally {
    await app.close();
  }

  // SSRF 6to4 (2002::/16), Teredo (2001:0000::/32), and AGENTHUB_ALLOW_INSECURE_PLUGIN_REGISTRY=1 checks
  assert.equal(
    isSafeHttpsRegistryUrl("https://[2002:7f00:0001::1]/registry.json"),
    false,
  );
  assert.equal(
    isSafeHttpsRegistryUrl(
      "https://[2001:0000:4136:e378:8000:63bf:3fff:fdd2]/registry.json",
    ),
    false,
  );

  const prevInsecure = process.env.AGENTHUB_ALLOW_INSECURE_PLUGIN_REGISTRY;
  process.env.AGENTHUB_ALLOW_INSECURE_PLUGIN_REGISTRY = "1";
  try {
    assert.equal(
      isSafeHttpsRegistryUrl("http://plugins.example.com/registry.json"),
      true,
    );
    assert.equal(
      isSafeHttpsRegistryUrl("http://169.254.169.254/latest/meta-data/"),
      false,
    );
    assert.equal(
      isSafeHttpsRegistryUrl("http://127.0.0.1:8080/registry.json"),
      false,
    );
  } finally {
    if (prevInsecure === undefined) {
      delete process.env.AGENTHUB_ALLOW_INSECURE_PLUGIN_REGISTRY;
    } else {
      process.env.AGENTHUB_ALLOW_INSECURE_PLUGIN_REGISTRY = prevInsecure;
    }
  }
});
