import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";

import { InMemoryAccountStore, SessionAuthenticator } from "../src/accounts.js";
import { createGatewayApp } from "../src/app.js";
import { DevelopmentIdentityAuthenticator } from "../src/auth.js";
import {
  FcmHttpV1Client,
  RemoteFcmDispatcher,
  createServiceAccountJwt,
  parseFcmServiceAccount,
  type FcmDeliveryResult,
  type FcmTransport,
} from "../src/remote-fcm.js";
import { RemoteFcmTokenStore } from "../src/remote-fcm-store.js";
import { RemoteContentStore } from "../src/remote-store.js";
import { InMemoryGatewayStore } from "../src/store.js";

function withTempStore<T>(
  fn: (store: RemoteContentStore) => Promise<T>,
): Promise<T> {
  const dir = mkdtempSync(join(tmpdir(), "agenthub-fcm-"));
  const store = new RemoteContentStore(join(dir, "remote.db"));
  return fn(store).finally(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
}

test("terminal frames suppress only the matching pending approval", async () => {
  await withTempStore(async (content) => {
    const alerts: string[] = [];
    const tokens = content.fcmTokens();
    tokens.upsert("owner", "live_token_12345678901234567890", "Pixel");
    const dispatcher = new RemoteFcmDispatcher(tokens, {
      enabled: true,
      async sendDataMessage(_token, data) {
        if (data.approval_id) alerts.push(data.approval_id);
        return "sent";
      },
    });
    const send = (hub: string, turn: string) =>
      dispatcher.onRunnerFrame("owner", "runner", {
        event: {
          kind: "approval_requested",
          hub_session_id: hub,
          approval: { approval_id: turn, turn_id: turn },
        },
      });
    const pending = [
      send("a", "finished"),
      send("a", "current"),
      send("b", "other"),
    ];
    await dispatcher.onRunnerFrame("owner", "runner", {
      event: {
        kind: "turn/completed",
        hub_session_id: "a",
        raw: { params: { turn: { id: "finished" } } },
      },
    });
    await Promise.all(pending);
    assert.deepEqual(alerts.sort(), ["current", "other"]);
  });
});

test("parseFcmServiceAccount accepts raw JSON and base64 and rejects invalid input", () => {
  const { privateKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
    publicKeyEncoding: { type: "spki", format: "pem" },
  });
  const raw = JSON.stringify({
    project_id: "demo-project",
    client_email: "fcm@demo-project.iam.gserviceaccount.com",
    private_key: privateKey,
  });
  const fromRaw = parseFcmServiceAccount(raw);
  assert.ok(fromRaw);
  assert.equal(fromRaw.project_id, "demo-project");
  const fromB64 = parseFcmServiceAccount(
    Buffer.from(raw, "utf8").toString("base64"),
  );
  assert.deepEqual(fromB64, fromRaw);
  assert.equal(parseFcmServiceAccount("not-json"), null);
  assert.equal(
    parseFcmServiceAccount(
      JSON.stringify({
        project_id: "x",
        client_email: "y",
        private_key: "bad",
      }),
    ),
    null,
  );

  const jwt = createServiceAccountJwt(fromRaw, 1_700_000_000);
  assert.equal(jwt.split(".").length, 3);
});

test("FcmHttpV1Client exchanges OAuth token once and prunes UNREGISTERED tokens", async () => {
  const { privateKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
    publicKeyEncoding: { type: "spki", format: "pem" },
  });
  let oauthCalls = 0;
  let fcmCalls = 0;
  const mockFetch: typeof fetch = async (input, init) => {
    const url = String(input);
    if (url.includes("oauth2.googleapis.com")) {
      oauthCalls += 1;
      return new Response(
        JSON.stringify({ access_token: "ya29.test", expires_in: 3600 }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    fcmCalls += 1;
    const body = JSON.parse(String(init?.body ?? "{}")) as {
      message?: { token?: string; android?: { priority?: string } };
    };
    assert.equal(body.message?.android?.priority, "HIGH");
    if (body.message?.token === "stale_token_12345678901234567890") {
      return new Response(
        JSON.stringify({
          error: { status: "NOT_FOUND", message: "UNREGISTERED" },
        }),
        { status: 404 },
      );
    }
    return new Response(JSON.stringify({ name: "projects/demo/messages/1" }), {
      status: 200,
    });
  };
  const client = new FcmHttpV1Client(
    {
      project_id: "demo-proj",
      client_email: "svc@demo-proj.iam.gserviceaccount.com",
      private_key: privateKey,
      token_uri: "https://oauth2.googleapis.com/token",
    },
    mockFetch,
  );
  assert.equal(
    await client.sendDataMessage("good_token_12345678901234567890", {
      type: "test",
    }),
    "sent",
  );
  assert.equal(
    await client.sendDataMessage("stale_token_12345678901234567890", {
      type: "test",
    }),
    "unregistered",
  );
  assert.equal(oauthCalls, 1);
  assert.equal(fcmCalls, 2);
});

test("RemoteFcmDispatcher classifies approval, reply with snippet, desktop idle, and prunes dead tokens", async () => {
  await withTempStore(async (content) => {
    const tokens = content.fcmTokens();
    const sentPayloads: Array<{ token: string; data: Record<string, string> }> =
      [];
    const transport: FcmTransport = {
      enabled: true,
      async sendDataMessage(token, data): Promise<FcmDeliveryResult> {
        sentPayloads.push({ token, data });
        return token.startsWith("dead_") ? "unregistered" : "sent";
      },
    };
    let clock = 1_000_000;
    const dispatcher = new RemoteFcmDispatcher(tokens, transport, () => clock);
    tokens.upsert("owner-1", "live_token_12345678901234567890", "Pixel");
    tokens.upsert("owner-1", "dead_token_12345678901234567890", "OldPhone");

    const transient = dispatcher.onRunnerFrame("owner-1", "dev-1", {
      event: {
        kind: "approval_requested",
        hub_session_id: "hub-1",
        approval: { approval_id: "auto" },
      },
    });
    await dispatcher.onRunnerFrame("owner-1", "dev-1", {
      event: { kind: "approval_resolved", approval_id: "auto" },
    });
    assert.equal(await transient, null);
    assert.equal(sentPayloads.length, 0);

    const apprRes = await dispatcher.onRunnerFrame("owner-1", "dev-1", {
      event: {
        kind: "approval_requested",
        hub_session_id: "hub-1",
        host_generation: "gen-1",
        approval: {
          approval_id: "appr-9",
          summary: "允许执行构建脚本",
          command: "npm test",
        },
      },
    });
    assert.deepEqual(apprRes, { enabled: true, sent: 1, failed: 0, pruned: 1 });
    assert.equal(tokens.countForOwner("owner-1"), 1);
    assert.equal(sentPayloads[0]?.data.type, "approval");
    assert.equal(sentPayloads[0]?.data.approval_id, "appr-9");

    await dispatcher.onRunnerFrame("owner-1", "dev-1", {
      event: { kind: "approval_resolved", approval_id: "appr-9" },
    });
    assert.equal(
      sentPayloads[sentPayloads.length - 1]?.data.type,
      "cancel_approval",
    );

    await dispatcher.onRunnerFrame("owner-1", "dev-1", {
      event: {
        kind: "item/completed",
        hub_session_id: "hub-1",
        raw: {
          params: {
            item: {
              type: "agentMessage",
              text: "<thinking>hid</thinking>**修复完成**",
            },
          },
        },
      },
    });
    clock += 20_000;
    await dispatcher.onRunnerFrame(
      "owner-1",
      "dev-1",
      {
        event: {
          kind: "turn/completed",
          hub_session_id: "hub-1",
          host_generation: "gen-1",
          binding: { control_connected: true, title: "AgentHub" },
          raw: { params: { turn: { id: "t-1", status: "completed" } } },
        },
      },
      () => "AgentHub",
    );
    const replyPush = sentPayloads[sentPayloads.length - 1]?.data;
    assert.equal(replyPush?.type, "reply");
    assert.equal(replyPush?.title, "AgentHub 已完成");
    assert.equal(replyPush?.body, "修复完成");
    assert.equal(replyPush?.allow_quick_reply, "true");

    clock += 20_000;
    await dispatcher.onRunnerFrame("owner-1", "dev-1", {
      event: {
        kind: "thread/status/changed",
        hub_session_id: "hub-desk",
        binding: {
          control_connected: false,
          execution_state: "running",
          title: "桌面任务",
        },
      },
    });
    await dispatcher.onRunnerFrame("owner-1", "dev-1", {
      event: {
        kind: "thread/status/changed",
        hub_session_id: "hub-desk",
        binding: {
          control_connected: false,
          execution_state: "idle",
          title: "桌面任务",
        },
      },
    });
    const deskPush = sentPayloads[sentPayloads.length - 1]?.data;
    assert.equal(deskPush?.type, "reply");
    assert.equal(deskPush?.title, "桌面任务 已完成");
    assert.equal(deskPush?.allow_quick_reply, "false");
  });
});

test("FCM HTTP routes register, test, and unregister tokens for authenticated owner", async () => {
  await withTempStore(async (content) => {
    let pushes = 0;
    const transport: FcmTransport = {
      enabled: true,
      async sendDataMessage() {
        pushes += 1;
        return "sent";
      },
    };
    const app = createGatewayApp({
      store: new InMemoryGatewayStore(),
      authenticator: new DevelopmentIdentityAuthenticator(),
      remoteContent: content,
      remoteRoutes: {
        fcmDispatcher: new RemoteFcmDispatcher(content.fcmTokens(), transport),
      },
    });
    const headers = { "x-user-id": "user-fcm" };
    const status0 = await app.inject({
      method: "GET",
      url: "/v3/remote/push/fcm/status",
      headers,
    });
    assert.equal(status0.statusCode, 200);
    assert.deepEqual(status0.json(), { enabled: true, registered_devices: 0 });

    const badReg = await app.inject({
      method: "POST",
      url: "/v3/remote/push/fcm/register",
      headers,
      payload: { token: "short" },
    });
    assert.equal(badReg.statusCode, 400);

    const token = "fcm_token_valid_example_1234567890abcdef";
    const reg = await app.inject({
      method: "POST",
      url: "/v3/remote/push/fcm/register",
      headers,
      payload: { token, device_label: "OnePlus", platform: "android" },
    });
    assert.equal(reg.statusCode, 200);
    assert.deepEqual(reg.json(), {
      ok: true,
      enabled: true,
      registered_devices: 1,
    });

    const testPush = await app.inject({
      method: "POST",
      url: "/v3/remote/push/fcm/test",
      headers,
      payload: {},
    });
    assert.equal(testPush.statusCode, 200);
    assert.equal(testPush.json().ok, true);
    assert.equal(pushes, 1);

    const unreg = await app.inject({
      method: "POST",
      url: "/v3/remote/push/fcm/unregister",
      headers,
      payload: { token },
    });
    assert.equal(unreg.statusCode, 200);
    assert.deepEqual(unreg.json(), {
      ok: true,
      removed: true,
      registered_devices: 0,
    });
    await app.close();
  });
});

test("FcmHttpV1Client sends pure data-only HIGH alerts on v3 channels without GMS proxy hijack, uses NORMAL priority for cancels, and tracks mid-turn deltas", async () => {
  const { privateKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
    publicKeyEncoding: { type: "spki", format: "pem" },
  });
  const captured: Array<Record<string, unknown>> = [];
  const mockFetch: typeof fetch = async (input, init) => {
    const url = String(input);
    if (url.includes("oauth2.googleapis.com")) {
      return new Response(
        JSON.stringify({ access_token: "ya29.hybrid", expires_in: 3600 }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    captured.push(
      JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>,
    );
    return new Response(JSON.stringify({ name: "projects/demo/messages/2" }), {
      status: 200,
    });
  };
  const client = new FcmHttpV1Client(
    {
      project_id: "demo-proj",
      client_email: "svc@demo-proj.iam.gserviceaccount.com",
      private_key: privateKey,
      token_uri: "https://oauth2.googleapis.com/token",
    },
    mockFetch,
  );
  assert.equal(
    await client.sendDataMessage(
      "good_token_12345678901234567890",
      { type: "approval", title: "需审批", body: "允许 npm test" },
      "Android Phone",
    ),
    "sent",
  );
  assert.equal(
    await client.sendDataMessage(
      "good_token_12345678901234567890",
      { type: "reply", title: "已完成", body: "全部测试通过" },
      "Osmat · Android Phone",
    ),
    "sent",
  );
  assert.equal(
    await client.sendDataMessage("good_token_12345678901234567890", {
      type: "cancel_approval",
      approval_id: "appr-1",
    }),
    "sent",
  );

  const m0 = captured[0]!.message as Record<string, any>;
  assert.equal(m0.notification, undefined);
  assert.equal(m0.android.notification, undefined);
  assert.equal(m0.android.priority, "HIGH");
  assert.equal(m0.android.ttl, "3600s");
  assert.equal(m0.data.title, "需审批");
  assert.equal(m0.data.channel_id, "agenthub_requests_v3");

  const m1 = captured[1]!.message as Record<string, any>;
  assert.equal(m1.notification, undefined);
  assert.equal(m1.android.notification, undefined);
  assert.equal(m1.data.channel_id, "osmat_alerts_v3");

  const m2 = captured[2]!.message as Record<string, any>;
  assert.equal(m2.notification, undefined);
  assert.equal(m2.data.channel_id, undefined);
  assert.equal(m2.android.priority, "NORMAL");
  assert.equal(m2.android.ttl, "300s");

  // Mid-turn delta marks session running so subsequent idle fires reply even without prior turn/started
  await withTempStore(async (content) => {
    const sent: Array<Record<string, string>> = [];
    const transport: FcmTransport = {
      enabled: true,
      async sendDataMessage(_tok, data) {
        sent.push(data);
        return "sent";
      },
    };
    const dispatcher = new RemoteFcmDispatcher(
      content.fcmTokens(),
      transport,
      () => 1_700_000_000_000,
    );
    content
      .fcmTokens()
      .upsert("owner-mid", "good_token_12345678901234567890", "vivo");
    await dispatcher.onRunnerFrame("owner-mid", "dev-1", {
      event: {
        kind: "item/agentMessage/delta",
        hub_session_id: "hub-mid",
        raw: { params: { delta: "刚跑完验证" } },
      },
    });
    await dispatcher.onRunnerFrame("owner-mid", "dev-1", {
      event: {
        kind: "thread/status/changed",
        hub_session_id: "hub-mid",
        binding: { execution_state: "idle", title: "热修任务" },
      },
    });
    assert.equal(sent.length, 1);
    assert.equal(sent[0]?.type, "reply");
    assert.equal(sent[0]?.body, "刚跑完验证");
  });
});

test("multi-tenant FCM scopes tokens by subscriber, blocks member tampering, and prunes on member removal", async () => {
  await withTempStore(async (content) => {
    const accounts = new InMemoryAccountStore();
    const store = new InMemoryGatewayStore();
    const delivered: Array<{ token: string; data: Record<string, string> }> =
      [];
    const transport: FcmTransport = {
      enabled: true,
      async sendDataMessage(token, data): Promise<FcmDeliveryResult> {
        delivered.push({ token, data });
        return "sent";
      },
    };
    const fcmDispatcher = new RemoteFcmDispatcher(
      content.fcmTokens(),
      transport,
    );
    const app = createGatewayApp({
      accounts,
      store,
      authenticator: new SessionAuthenticator(accounts, false),
      singleAdmin: false,
      remoteContent: content,
      remoteRoutes: { fcmDispatcher },
    });

    const registerAndJoin = async (
      email: string,
      ownerCookie: string,
      ownerId: string,
    ): Promise<{ cookie: string; userId: string }> => {
      const reg = await app.inject({
        method: "POST",
        url: "/v1/auth/register",
        payload: { email, password: "correct horse battery staple" },
      });
      assert.equal(reg.statusCode, 201);
      const cookie = String(reg.headers["set-cookie"]).split(";", 1)[0]!;
      const userId = reg.json().user.user_id as string;
      const inv = await app.inject({
        method: "POST",
        url: "/v1/team/invitations",
        headers: { cookie: ownerCookie },
        payload: { email, role: "member" },
      });
      assert.equal(inv.statusCode, 201);
      const tok = decodeURIComponent(
        String(inv.json().invitation_url).split("#token=")[1]!,
      );
      const acc = await app.inject({
        method: "POST",
        url: "/v1/team/invitations/accept",
        headers: { cookie },
        payload: { token: tok },
      });
      assert.equal(acc.statusCode, 200);
      const sw = await app.inject({
        method: "POST",
        url: "/v1/team/workspace",
        headers: { cookie },
        payload: { workspace_owner_id: ownerId },
      });
      assert.equal(sw.statusCode, 200);
      return { cookie, userId };
    };

    try {
      const ownerReg = await app.inject({
        method: "POST",
        url: "/v1/auth/register",
        payload: {
          email: "fcm-owner@example.com",
          password: "correct horse battery staple",
        },
      });
      assert.equal(ownerReg.statusCode, 201);
      const ownerCookie = String(ownerReg.headers["set-cookie"]).split(
        ";",
        1,
      )[0]!;
      const ownerId = ownerReg.json().user.user_id as string;
      accounts.setSubscription(ownerId, { plan: "team", status: "active" });

      const member1 = await registerAndJoin(
        "fcm-member1@example.com",
        ownerCookie,
        ownerId,
      );
      const member2 = await registerAndJoin(
        "fcm-member2@example.com",
        ownerCookie,
        ownerId,
      );
      const admin = await registerAndJoin(
        "fcm-admin@example.com",
        ownerCookie,
        ownerId,
      );
      const promoteRes = await app.inject({
        method: "PATCH",
        url: `/v1/team/members/${admin.userId}`,
        headers: { cookie: ownerCookie },
        payload: { role: "admin" },
      });
      assert.equal(promoteRes.statusCode, 200);

      const ownerToken = "canary-owner-fcm-token-1234567890abcdef";
      const member1Token = "canary-member1-fcm-token-1234567890abcd";

      // Register owner and member1 tokens.
      const ownerTokenRes = await app.inject({
        method: "POST",
        url: "/v3/remote/push/fcm/register",
        headers: { cookie: ownerCookie },
        payload: { token: ownerToken, device_label: "OwnerPhone" },
      });
      assert.equal(ownerTokenRes.statusCode, 200);
      assert.equal(ownerTokenRes.json().registered_devices, 1);

      const member1TokenRes = await app.inject({
        method: "POST",
        url: "/v3/remote/push/fcm/register",
        headers: { cookie: member1.cookie },
        payload: { token: member1Token, device_label: "Member1Phone" },
      });
      assert.equal(member1TokenRes.statusCode, 200);
      assert.equal(member1TokenRes.json().registered_devices, 1);

      // Member status only counts their own tokens, not owner's.
      const member1Status = await app.inject({
        method: "GET",
        url: "/v3/remote/push/fcm/status",
        headers: { cookie: member1.cookie },
      });
      assert.equal(member1Status.statusCode, 200);
      assert.deepEqual(member1Status.json(), {
        enabled: true,
        registered_devices: 1,
      });

      // Admin status returns personal registered_devices (matching POST /test)
      // plus workspace_registered_devices for the workspace total.
      const adminStatus = await app.inject({
        method: "GET",
        url: "/v3/remote/push/fcm/status",
        headers: { cookie: admin.cookie },
      });
      assert.equal(adminStatus.statusCode, 200);
      assert.deepEqual(adminStatus.json(), {
        enabled: true,
        registered_devices: 0,
        workspace_registered_devices: 2,
      });
      const adminTest = await app.inject({
        method: "POST",
        url: "/v3/remote/push/fcm/test",
        headers: { cookie: admin.cookie },
        payload: {},
      });
      assert.equal(adminTest.statusCode, 200);
      assert.equal(adminTest.json().sent, 0);
      assert.equal(adminTest.json().registered_devices, 0);

      // Remove member1 -> member1's FCM token is pruned and receives no push.
      const removeRes = await app.inject({
        method: "DELETE",
        url: `/v1/team/members/${member1.userId}`,
        headers: { cookie: ownerCookie },
      });
      assert.equal(removeRes.statusCode, 204);
      assert.equal(
        content.fcmTokens().listForOwner(ownerId, member1.userId).length,
        0,
      );

      delivered.length = 0;
      await fcmDispatcher.onRunnerFrame(ownerId, "runner-canary-1", {
        event: {
          kind: "approval_requested",
          hub_session_id: "hub-sec-1",
          host_generation: "gen-1",
          approval: {
            approval_id: "appr-sec-1",
            summary: "Approve command",
            command: "echo ok",
          },
        },
      });
      assert.equal(
        delivered.some((d) => d.token === member1Token),
        false,
      );
      assert.equal(
        delivered.some((d) => d.token === ownerToken),
        true,
      );

      // Member2 cannot overwrite or unregister owner's token.
      const overwriteRes = await app.inject({
        method: "POST",
        url: "/v3/remote/push/fcm/register",
        headers: { cookie: member2.cookie },
        payload: { token: ownerToken, device_label: "Hijacked" },
      });
      assert.equal(overwriteRes.statusCode, 403);
      assert.equal(overwriteRes.json().error, "workspace_permission_denied");

      const unregOwnerRes = await app.inject({
        method: "POST",
        url: "/v3/remote/push/fcm/unregister",
        headers: { cookie: member2.cookie },
        payload: { token: ownerToken },
      });
      assert.equal(unregOwnerRes.statusCode, 200);
      assert.equal(unregOwnerRes.json().removed, false);
      assert.equal(
        content.fcmTokens().findForOwner(ownerId, ownerToken)
          ?.subscriber_user_id,
        ownerId,
      );

      // Member2 registering 17 tokens caps member2 at 16 and preserves ownerToken.
      for (let i = 1; i <= 17; i += 1) {
        const res = await app.inject({
          method: "POST",
          url: "/v3/remote/push/fcm/register",
          headers: { cookie: member2.cookie },
          payload: { token: `canary-member2-fcm-token-${i}` },
        });
        assert.equal(res.statusCode, 200);
      }
      assert.equal(
        content
          .fcmTokens()
          .listForOwner(ownerId)
          .some((r) => r.token === ownerToken),
        true,
      );
      assert.equal(
        content.fcmTokens().countForOwner(ownerId, member2.userId),
        16,
      );

      // POST /v3/remote/push/fcm/test is scoped to the caller's own tokens.
      delivered.length = 0;
      const member2TestRes = await app.inject({
        method: "POST",
        url: "/v3/remote/push/fcm/test",
        headers: { cookie: member2.cookie },
        payload: {},
      });
      assert.equal(member2TestRes.statusCode, 200);
      assert.equal(member2TestRes.json().sent, 16);
      assert.equal(member2TestRes.json().registered_devices, 16);
      assert.equal(
        delivered.some((d) => d.token === ownerToken),
        false,
      );

      delivered.length = 0;
      const ownerTestRes = await app.inject({
        method: "POST",
        url: "/v3/remote/push/fcm/test",
        headers: { cookie: ownerCookie },
        payload: {},
      });
      assert.equal(ownerTestRes.statusCode, 200);
      assert.equal(ownerTestRes.json().sent, 1);
      assert.equal(ownerTestRes.json().registered_devices, 1);
      assert.deepEqual(
        delivered.map((d) => d.token),
        [ownerToken],
      );
    } finally {
      await app.close();
    }
  });
});

test("RemoteFcmTokenStore migrates legacy schema and preserves cross-owner token cleanup", () => {
  const dir = mkdtempSync(join(tmpdir(), "agenthub-fcm-migrate-"));
  const dbPath = join(dir, "remote.db");
  try {
    const legacyDb = new DatabaseSync(dbPath);
    legacyDb.exec(`
      CREATE TABLE remote_fcm_tokens (
        owner TEXT NOT NULL,
        token TEXT NOT NULL,
        device_label TEXT NOT NULL DEFAULT '',
        platform TEXT NOT NULL DEFAULT 'android',
        updated_at INTEGER NOT NULL,
        PRIMARY KEY(owner, token)
      );
    `);
    const legacyOwnerToken = "legacy_owner_fcm_token_1234567890abcdef";
    const legacyMemberToken = "legacy_member_fcm_token_1234567890abcde";
    const legacyUnregToken = "legacy_unreg_fcm_token_1234567890abcdef";
    const legacyStaleToken = "legacy_stale_fcm_token_1234567890abcdef";
    const insertLegacy = legacyDb.prepare(
      "INSERT INTO remote_fcm_tokens(owner, token, device_label, platform, updated_at) VALUES(?, ?, ?, ?, ?)",
    );
    insertLegacy.run(
      "owner-legacy",
      legacyOwnerToken,
      "LegacyOwnerPhone",
      "android",
      1000,
    );
    insertLegacy.run(
      "owner-legacy",
      legacyMemberToken,
      "LegacyMemberPhone",
      "android",
      1001,
    );
    insertLegacy.run(
      "owner-legacy",
      legacyUnregToken,
      "LegacyUnregPhone",
      "android",
      1002,
    );
    insertLegacy.run(
      "owner-legacy",
      legacyStaleToken,
      "LegacyStalePhone",
      "android",
      1003,
    );

    const store = new RemoteFcmTokenStore(legacyDb);
    // Re-instantiating is idempotent.
    new RemoteFcmTokenStore(legacyDb);

    // Legacy '' rows are visible to owner scope prior to attribution.
    assert.equal(store.countForOwner("owner-legacy", "owner-legacy"), 4);
    assert.equal(store.countForOwner("owner-legacy", "member-1"), 0);

    // Member re-registering their pre-upgrade '' token claims/migrates it so
    // they are not stuck on 403 and can be cleanly pruned on removal.
    assert.equal(
      store.upsert(
        "owner-legacy",
        legacyMemberToken,
        "MigratedMemberPhone",
        "android",
        2000,
        {
          subscriberUserId: "member-1",
          role: "member",
        },
      ),
      true,
    );
    assert.equal(
      store.findForOwner("owner-legacy", legacyMemberToken)?.subscriber_user_id,
      "member-1",
    );
    assert.equal(store.deleteForSubscriber("owner-legacy", "member-1"), 1);
    assert.equal(
      store.findForOwner("owner-legacy", legacyMemberToken),
      undefined,
    );

    // Member can unregister their own pre-upgrade '' token before re-registering.
    assert.equal(
      store.remove("owner-legacy", legacyUnregToken, "member-1"),
      true,
    );

    // Once owner re-registers their legacy token, it is attributed to owner-legacy
    // and members cannot overwrite or remove it.
    assert.equal(
      store.upsert(
        "owner-legacy",
        legacyOwnerToken,
        "OwnerPhone",
        "android",
        2500,
        {
          subscriberUserId: "owner-legacy",
          role: "owner",
        },
      ),
      true,
    );
    assert.equal(
      store.upsert(
        "owner-legacy",
        legacyOwnerToken,
        "Hijack",
        "android",
        2600,
        {
          subscriberUserId: "member-1",
          role: "member",
        },
      ),
      false,
    );
    assert.equal(
      store.remove("owner-legacy", legacyOwnerToken, "member-1"),
      false,
    );

    // deleteUnattributedForOwner prunes remaining '' rows without touching attributed ones.
    assert.equal(store.deleteUnattributedForOwner("owner-legacy"), 1);
    assert.equal(
      store.findForOwner("owner-legacy", legacyStaleToken),
      undefined,
    );
    assert.equal(store.countForOwner("owner-legacy", "owner-legacy"), 1);

    // Re-registering the same device token under a new owner cleans up the old owner's row.
    assert.equal(
      store.upsert(
        "owner-new",
        legacyOwnerToken,
        "NewOwnerPhone",
        "android",
        3000,
        {
          subscriberUserId: "owner-new",
          role: "owner",
        },
      ),
      true,
    );
    assert.equal(store.countForOwner("owner-legacy"), 0);
    assert.equal(store.countForOwner("owner-new", "owner-new"), 1);

    legacyDb.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
