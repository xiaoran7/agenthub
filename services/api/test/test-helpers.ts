import assert from "node:assert/strict";
import {
  createECDH,
  createHash,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  sign,
  type KeyObject,
} from "node:crypto";
import type { FastifyInstance } from "fastify";
import { WebSocket } from "ws";

import {
  deviceIdForPublicKey,
  unsignedAuthSyncBatchJson,
  unsignedBatchJson,
  unsignedDeviceHeartbeatJson,
  type AuthSyncBatch,
  type DeviceHeartbeat,
  type SyncBatch,
} from "@agent-pulse/contracts";

import type { InMemoryAccountStore } from "../src/accounts.js";
import type { PushSubscription } from "../src/push.js";

export interface TestDevice {
  deviceId: string;
  publicKey: string;
  privateKey: KeyObject;
}

export function makeDevice(seedText?: string): TestDevice {
  let privateKey: KeyObject;
  let publicKey: string;
  if (seedText !== undefined) {
    const seed = createHash("sha256").update(seedText).digest();
    privateKey = createPrivateKey({
      key: Buffer.concat([
        Buffer.from("302e020100300506032b657004220420", "hex"),
        seed,
      ]),
      format: "der",
      type: "pkcs8",
    });
    publicKey = createPublicKey(
      privateKey.export({ format: "pem", type: "pkcs8" }),
    )
      .export({ format: "der", type: "spki" })
      .subarray(-32)
      .toString("hex");
  } else {
    const pair = generateKeyPairSync("ed25519");
    privateKey = pair.privateKey;
    publicKey = Buffer.from(
      pair.publicKey.export({ format: "der", type: "spki" }).subarray(-32),
    ).toString("hex");
  }
  return {
    deviceId: deviceIdForPublicKey(publicKey),
    publicKey,
    privateKey,
  };
}

export function makeRunnerKeys(): {
  keys: { publicKey: KeyObject; privateKey: KeyObject };
  publicKey: string;
} {
  const keys = generateKeyPairSync("ed25519");
  const publicKey = keys.publicKey
    .export({ format: "der", type: "spki" })
    .subarray(-32)
    .toString("hex");
  return { keys, publicKey };
}

export function signHello(
  privateKey: KeyObject,
  runnerId: string,
  nonce: string,
  generation: string,
  receivedCommandSeq = 0,
): string {
  const payload = Buffer.from(
    `agenthub.remote.v3\n${runnerId}\n${nonce}\n${generation}\n${String(receivedCommandSeq)}`,
  );
  return sign(null, payload, privateKey).toString("hex");
}

export async function connectRunnerWs(
  addressOrWsUrl: string,
  runnerId: string,
  generation: string,
  capabilities: string[],
  privateKey: KeyObject,
  receivedCommandSeq = 0,
): Promise<{
  ws: WebSocket;
  frames: Record<string, unknown>[];
  nextFrame: (type: string) => Promise<Record<string, unknown>>;
}> {
  const wsUrl = addressOrWsUrl.startsWith("ws")
    ? addressOrWsUrl
    : addressOrWsUrl.replace(/^http/, "ws") + "/v3/remote/ws";
  const ws = new WebSocket(wsUrl);
  const frames: Record<string, unknown>[] = [];
  ws.on("message", (data) => {
    frames.push(JSON.parse(data.toString()) as Record<string, unknown>);
  });
  const nextFrame = async (type: string): Promise<Record<string, unknown>> => {
    for (let i = 0; i < 400; i += 1) {
      const idx = frames.findIndex((f) => f.type === type);
      if (idx >= 0) return frames.splice(idx, 1)[0]!;
      await new Promise((r) => setTimeout(r, 10));
    }
    assert.fail(`missing frame ${type}`);
  };
  const challenge = await nextFrame("challenge");
  ws.send(
    JSON.stringify({
      type: "hello",
      runner_id: runnerId,
      host_generation: generation,
      received_command_seq: receivedCommandSeq,
      capabilities,
      signature: signHello(
        privateKey,
        runnerId,
        String(challenge.nonce),
        generation,
        receivedCommandSeq,
      ),
    }),
  );
  assert.equal((await nextFrame("hello_ack")).version, 3);
  return { ws, frames, nextFrame };
}

export function sessionCookie(response: {
  headers: Record<string, unknown>;
}): string {
  const value = response.headers["set-cookie"];
  if (typeof value !== "string") {
    assert.fail("response did not set a session cookie");
  }
  return value.split(";", 1)[0] ?? "";
}

export async function setupTeamOwnerAndMember(
  app: FastifyInstance,
  accounts: InMemoryAccountStore,
  prefix: string,
): Promise<{
  ownerId: string;
  ownerCookie: string;
  memberId: string;
  memberCookie: string;
}> {
  const password = "correct horse battery staple";
  const ownerEmail = `${prefix}-owner@example.com`;
  const memberEmail = `${prefix}-member@example.com`;

  const ownerRes = await app.inject({
    method: "POST",
    url: "/v1/auth/register",
    payload: { email: ownerEmail, password },
  });
  assert.equal(ownerRes.statusCode, 201);
  const ownerCookie = sessionCookie(ownerRes);
  const ownerId = ownerRes.json().user.user_id as string;
  accounts.setSubscription(ownerId, { plan: "team", status: "active" });

  const memberRes = await app.inject({
    method: "POST",
    url: "/v1/auth/register",
    payload: { email: memberEmail, password },
  });
  assert.equal(memberRes.statusCode, 201);
  const memberCookie = sessionCookie(memberRes);
  const memberId = memberRes.json().user.user_id as string;

  const inv = await app.inject({
    method: "POST",
    url: "/v1/team/invitations",
    headers: { cookie: ownerCookie },
    payload: { email: memberEmail, role: "member" },
  });
  assert.equal(inv.statusCode, 201);
  const token = decodeURIComponent(
    String(inv.json().invitation_url).split("#token=")[1]!,
  );
  const accept = await app.inject({
    method: "POST",
    url: "/v1/team/invitations/accept",
    headers: { cookie: memberCookie },
    payload: { token },
  });
  assert.equal(accept.statusCode, 200);
  const switched = await app.inject({
    method: "POST",
    url: "/v1/team/workspace",
    headers: { cookie: memberCookie },
    payload: { workspace_owner_id: ownerId },
  });
  assert.equal(switched.statusCode, 200);
  return { ownerId, ownerCookie, memberId, memberCookie };
}

export function makePushSubscription(suffix: string): PushSubscription {
  const receiver = createECDH("prime256v1");
  receiver.generateKeys();
  return {
    endpoint: `https://fcm.googleapis.com/fcm/send/sub-${suffix}`,
    p256dh: receiver.getPublicKey().toString("base64url"),
    auth: Buffer.alloc(16, 5).toString("base64url"),
  };
}

export function makeVapidKeys(): {
  publicKey: string;
  privateKey: string;
  subject: string;
} {
  const key = createECDH("prime256v1");
  let priv: Buffer;
  do {
    key.generateKeys();
    priv = key.getPrivateKey();
  } while (priv.length !== 32);
  return {
    publicKey: key.getPublicKey().toString("base64url"),
    privateKey: priv.toString("base64url"),
    subject: "mailto:ops@example.com",
  };
}

export function makeSignedSyncBatch(
  dev: TestDevice,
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
          project: { display_name: "demo", fingerprint: "a".repeat(64) },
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

export function makeSignedAuthBatch(
  dev: TestDevice,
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

export function signedHeartbeat(
  dev: TestDevice,
  sentAt: string,
  deviceName?: string,
): DeviceHeartbeat {
  const hb: DeviceHeartbeat = {
    protocol_version: 1,
    device_id: dev.deviceId,
    public_key: dev.publicKey,
    sent_at: sentAt,
    signature: "",
  };
  hb.signature = sign(
    null,
    Buffer.from(unsignedDeviceHeartbeatJson(hb), "utf8"),
    dev.privateKey,
  ).toString("hex");
  return deviceName === undefined ? hb : { ...hb, device_name: deviceName };
}
