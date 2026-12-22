import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { SessionAuthenticator } from "../src/accounts.js";
import { createGatewayApp } from "../src/app.js";
import { DevelopmentIdentityAuthenticator } from "../src/auth.js";
import { InMemoryAccountStore } from "../src/memory-account-store.js";
import { RemoteContentStore } from "../src/remote-store.js";
import { InMemoryGatewayStore } from "../src/store.js";

test("mobile-nodes heartbeat/list/long-poll/invoke/result round-trip with strict owner isolation", async () => {
  const dir = mkdtempSync(join(tmpdir(), "agenthub-xdev-"));
  const remoteContent = new RemoteContentStore(join(dir, "remote.db"));
  const store = new InMemoryGatewayStore();
  let nowMs = 1_760_000_000_000;
  const app = createGatewayApp({
    store,
    authenticator: new DevelopmentIdentityAuthenticator(),
    remoteContent,
    now: () => new Date(nowMs),
  });
  try {
    const ownerA = { "x-user-id": "owner-a" };
    const ownerB = { "x-user-id": "owner-b" };

    const hb = await app.inject({
      method: "POST",
      url: "/v3/remote/mobile-nodes/heartbeat",
      headers: ownerA,
      payload: {
        node_id: "phone-vivo-x200",
        device_name: "vivo X200",
        platform: "android",
        capabilities: ["observe", "act", "launch", "termux_exec", "media"],
      },
    });
    assert.equal(hb.statusCode, 200);

    const listA = await app.inject({
      method: "GET",
      url: "/v3/remote/mobile-nodes",
      headers: ownerA,
    });
    assert.equal(listA.statusCode, 200);
    assert.equal(listA.json().nodes.length, 1);

    const listB = await app.inject({
      method: "GET",
      url: "/v3/remote/mobile-nodes",
      headers: ownerB,
    });
    assert.equal(listB.statusCode, 200);
    assert.equal(listB.json().nodes.length, 0);

    // Park a long-poll first, then invoke -> wakes instantly
    const longPollPromise = app.inject({
      method: "GET",
      url: "/v3/remote/mobile-nodes/phone-vivo-x200/poll?wait_ms=4000",
      headers: ownerA,
    });
    await new Promise((r) => setTimeout(r, 20));
    const invokePromise = app.inject({
      method: "POST",
      url: "/v3/remote/mobile-nodes/phone-vivo-x200/invoke",
      headers: ownerA,
      payload: {
        action: "observe",
        params: { includeScreenshot: false },
        timeout_ms: 5000,
      },
    });

    const poll = await longPollPromise;
    assert.equal(poll.statusCode, 200);
    const cmd = poll.json().command;
    assert.ok(cmd);
    assert.equal(cmd.action, "observe");

    const submit = await app.inject({
      method: "POST",
      url: "/v3/remote/mobile-nodes/phone-vivo-x200/result",
      headers: ownerA,
      payload: {
        command_id: cmd.command_id,
        result: { ok: true, activePackage: "dev.tanner.osmat" },
      },
    });
    assert.equal(submit.statusCode, 200);
    assert.equal(submit.json().delivered, true);

    const invokeRes = await invokePromise;
    assert.equal(invokeRes.statusCode, 200);
    assert.equal(invokeRes.json().activePackage, "dev.tanner.osmat");

    nowMs += 120_000;
    const afterTtl = await app.inject({
      method: "GET",
      url: "/v3/remote/mobile-nodes",
      headers: ownerA,
    });
    assert.equal(afterTtl.json().nodes.length, 0);
  } finally {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("runner remote-control announce/session blocks 1kb.ren/iroh.link, strips credentials, rejects spoofed tailnet hosts, and blocks team members", async () => {
  const dir = mkdtempSync(join(tmpdir(), "agenthub-rc-"));
  const remoteContent = new RemoteContentStore(join(dir, "remote.db"));
  const store = new InMemoryGatewayStore();
  const accounts = new InMemoryAccountStore();
  const { publicKey } = generateKeyPairSync("ed25519");
  const pubRaw = publicKey
    .export({ format: "der", type: "spki" })
    .toString("base64");
  const deviceId = "dev_xiaotang_rc";

  const app = createGatewayApp({
    store,
    accounts,
    authenticator: new SessionAuthenticator(accounts),
    remoteContent,
    singleAdmin: false,
  });
  try {
    const ownerSignup = await app.inject({
      method: "POST",
      url: "/v1/auth/register",
      payload: {
        email: "owner@example.test",
        password: "OwnerPassword123!",
        display_name: "Owner",
      },
    });
    assert.equal(ownerSignup.statusCode, 201);
    const ownerCookie = ownerSignup.cookies[0];
    assert.ok(ownerCookie);
    const ownerId = ownerSignup.json().user.user_id as string;
    accounts.setSubscription(ownerId, { plan: "team", status: "active" });
    await store.registerDevice(ownerId, deviceId, pubRaw);

    const ann = await app.inject({
      method: "POST",
      url: `/v3/remote/runners/${deviceId}/remote-control/announce`,
      headers: { cookie: `${ownerCookie.name}=${ownerCookie.value}` },
      payload: {
        device_code: "987-654-321",
        tailnet_coord_url: "http://10.attacker.com:8787",
        tailnet_relay_url: "http://100.64.0.10:3340/?token=secret",
        public_coord_url: "https://user:pass@coord.example.com",
        public_relay_url: "https://relay.1kb.ren",
        pin: "SECRET-NEVER-STORE",
        host_running: true,
      },
    });
    assert.equal(ann.statusCode, 200);

    const sess = await app.inject({
      method: "POST",
      url: `/v3/remote/runners/${deviceId}/remote-control/session`,
      headers: { cookie: `${ownerCookie.name}=${ownerCookie.value}` },
      payload: {},
    });
    assert.equal(sess.statusCode, 200);
    const body = sess.json();
    assert.equal(body.device_code, "987654321");
    assert.equal(body.tailnet_coord_url, "");
    assert.equal(body.tailnet_relay_url, "http://100.64.0.10:3340");
    assert.equal(body.public_coord_url, "");
    assert.equal(body.public_relay_url, "");
    assert.equal("pin" in body, false);

    // Register member first, then invite & accept -> member MUST be rejected with 403
    const memberSignup = await app.inject({
      method: "POST",
      url: "/v1/auth/register",
      payload: {
        email: "member@example.test",
        password: "MemberPassword123!",
        display_name: "Member",
      },
    });
    assert.equal(memberSignup.statusCode, 201);
    const memberCookie = memberSignup.cookies[0];
    assert.ok(memberCookie);

    const inv = await app.inject({
      method: "POST",
      url: "/v1/team/invitations",
      headers: { cookie: `${ownerCookie.name}=${ownerCookie.value}` },
      payload: { email: "member@example.test", role: "member" },
    });
    assert.equal(inv.statusCode, 201);
    const invUrl = String(inv.json().invitation_url ?? "");
    const invToken = new URLSearchParams(invUrl.slice(1)).get("token");
    assert.ok(invToken);

    const accept = await app.inject({
      method: "POST",
      url: "/v1/team/invitations/accept",
      headers: { cookie: `${memberCookie.name}=${memberCookie.value}` },
      payload: { token: invToken },
    });
    assert.equal(accept.statusCode, 200);

    const sw = await app.inject({
      method: "POST",
      url: "/v1/team/workspace",
      headers: { cookie: `${memberCookie.name}=${memberCookie.value}` },
      payload: { workspace_owner_id: ownerId },
    });
    assert.equal(sw.statusCode, 200);

    const memberSession = await app.inject({
      method: "POST",
      url: `/v3/remote/runners/${deviceId}/remote-control/session`,
      headers: { cookie: `${memberCookie.name}=${memberCookie.value}` },
      payload: {},
    });
    assert.equal(memberSession.statusCode, 403);

    const memberMobile = await app.inject({
      method: "GET",
      url: "/v3/remote/mobile-nodes",
      headers: { cookie: `${memberCookie.name}=${memberCookie.value}` },
    });
    assert.equal(memberMobile.statusCode, 403);
  } finally {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
