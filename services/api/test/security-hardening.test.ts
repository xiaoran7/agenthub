import assert from "node:assert/strict";
import { sign } from "node:crypto";
import test from "node:test";

import { InMemoryAccountStore, SessionAuthenticator } from "../src/accounts.js";
import { createGatewayApp } from "../src/app.js";
import { DevelopmentIdentityAuthenticator } from "../src/auth.js";
import { RemoteContentStore } from "../src/remote-store.js";
import { resolveTrustProxyConfig } from "../src/security-guards.js";
import { InMemoryGatewayStore, OneTimeBindingCodes } from "../src/store.js";
import {
  makeDevice,
  sessionCookie,
  setupTeamOwnerAndMember,
} from "./test-helpers.js";

test("secureCookies ignores unprefixed agent_pulse_session Cookie Tossing", async () => {
  const accounts = new InMemoryAccountStore();
  const app = createGatewayApp({
    accounts,
    store: new InMemoryGatewayStore(),
    authenticator: new SessionAuthenticator(accounts, true),
    secureCookies: true,
    singleAdmin: false,
  });

  const reg = await app.inject({
    method: "POST",
    url: "/v1/auth/register",
    payload: {
      email: "victim@example.com",
      password: "correct horse battery staple",
    },
  });
  assert.equal(reg.statusCode, 201);
  const setCookie = String(reg.headers["set-cookie"]);
  const match = /__Host-agent_pulse_session=([^;]+)/.exec(setCookie);
  assert.ok(match);
  const realToken = match[1]!;

  const tossedOnly = await app.inject({
    method: "GET",
    url: "/v1/auth/me",
    headers: { cookie: `agent_pulse_session=${realToken}` },
  });
  assert.equal(tossedOnly.statusCode, 401);

  const both = await app.inject({
    method: "GET",
    url: "/v1/auth/me",
    headers: {
      cookie: `agent_pulse_session=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa; __Host-agent_pulse_session=${realToken}`,
    },
  });
  assert.equal(both.statusCode, 200);
  await app.close();
});

test("CSRF hook blocks cross-site/simple cookie mutations (including remoteApp) while allowing same-origin", async () => {
  const accounts = new InMemoryAccountStore();
  const content = new RemoteContentStore(":memory:");
  const app = createGatewayApp({
    accounts,
    store: new InMemoryGatewayStore(),
    remoteContent: content,
    authenticator: new SessionAuthenticator(accounts, false),
  });
  try {
    const reg = await app.inject({
      method: "POST",
      url: "/v1/auth/setup",
      payload: {
        email: "owner@example.com",
        password: "correct horse battery staple",
      },
    });
    const cookie = sessionCookie(reg);

    const crossSite = await app.inject({
      method: "POST",
      url: "/v1/auth/logout",
      headers: {
        cookie,
        host: "platform.example.com",
        "sec-fetch-site": "cross-site",
      },
    });
    assert.equal(crossSite.statusCode, 403);
    assert.equal(crossSite.json().error, "csrf_rejected");

    const remoteCsrf = await app.inject({
      method: "POST",
      url: `/v3/remote/runners/${"dev_" + "a".repeat(32)}/commands`,
      headers: {
        cookie,
        host: "platform.example.com",
        "sec-fetch-site": "cross-site",
      },
      payload: {},
    });
    assert.equal(remoteCsrf.statusCode, 403);
    assert.equal(remoteCsrf.json().error, "csrf_rejected");

    const badOrigin = await app.inject({
      method: "POST",
      url: "/v1/auth/logout",
      headers: {
        cookie,
        host: "platform.example.com",
        origin: "https://evil.example.com",
      },
    });
    assert.equal(badOrigin.statusCode, 403);

    const simpleForm = await app.inject({
      method: "POST",
      url: "/v1/auth/logout",
      headers: {
        cookie,
        host: "platform.example.com",
        "content-type": "text/plain",
      },
      payload: "ignored",
    });
    assert.equal(simpleForm.statusCode, 403);

    const sameOrigin = await app.inject({
      method: "POST",
      url: "/v1/auth/logout",
      headers: {
        cookie,
        host: "platform.example.com",
        origin: "https://platform.example.com",
        "sec-fetch-site": "same-origin",
      },
    });
    assert.equal(sameOrigin.statusCode, 204);
  } finally {
    content.close();
    await app.close();
  }
});

test("single-admin setup serializes concurrent races without TOCTOU", async () => {
  const accounts = new InMemoryAccountStore();
  const app = createGatewayApp({
    accounts,
    store: new InMemoryGatewayStore(),
    authenticator: new SessionAuthenticator(accounts, false),
    singleAdmin: true,
  });
  const attempts = await Promise.all(
    Array.from({ length: 5 }, (_, i) =>
      app.inject({
        method: "POST",
        url: "/v1/auth/setup",
        payload: {
          email: `admin-${i}@example.com`,
          password: "correct horse battery staple",
        },
      }),
    ),
  );
  const statuses = attempts.map((r) => r.statusCode).sort();
  assert.deepEqual(statuses, [201, 409, 409, 409, 409]);
  await app.close();
});

test("OneTimeBindingCodes does not release already-claimed code on failed replay", async () => {
  const store = new InMemoryGatewayStore();
  const bindingCodes = new OneTimeBindingCodes(
    new Map([["code-one-time-12345678", "owner-1"]]),
  );
  const app = createGatewayApp({
    store,
    bindingCodes,
    authenticator: new DevelopmentIdentityAuthenticator(),
  });
  try {
    const devA = makeDevice();
    const devB = makeDevice();
    const makeReg = (device: ReturnType<typeof makeDevice>, code: string) => {
      const payload = {
        binding_code: code,
        device_id: device.deviceId,
        public_key: device.publicKey,
      };
      const signature = sign(
        null,
        Buffer.from(JSON.stringify(payload), "utf8"),
        device.privateKey,
      ).toString("hex");
      return { ...payload, signature };
    };

    const first = await app.inject({
      method: "POST",
      url: "/v1/devices/register",
      payload: makeReg(devA, "code-one-time-12345678"),
    });
    assert.equal(first.statusCode, 201);

    await store.revokeDevice("owner-1", devA.deviceId);

    const replay = await app.inject({
      method: "POST",
      url: "/v1/devices/register",
      payload: makeReg(devA, "code-one-time-12345678"),
    });
    assert.equal(replay.statusCode, 403);
    assert.equal(replay.json().error, "device_revoked");

    const hijack = await app.inject({
      method: "POST",
      url: "/v1/devices/register",
      payload: makeReg(devB, "code-one-time-12345678"),
    });
    assert.equal(hijack.statusCode, 409);
    assert.equal(hijack.json().error, "binding_code_used");
  } finally {
    await app.close();
  }
});

test("team members cannot bind/revoke devices, toggle plugins, or escalate permissions", async () => {
  const accounts = new InMemoryAccountStore();
  const store = new InMemoryGatewayStore();
  const content = new RemoteContentStore(":memory:");
  const app = createGatewayApp({
    accounts,
    store,
    remoteContent: content,
    authenticator: new SessionAuthenticator(accounts, false),
    singleAdmin: false,
  });
  try {
    const { ownerId, memberCookie } = await setupTeamOwnerAndMember(
      app,
      accounts,
      "rbac",
    );
    const dev = makeDevice();
    await store.registerDevice(ownerId, dev.deviceId, dev.publicKey);
    content.register(ownerId, dev.deviceId);

    for (const req of [
      { method: "POST" as const, url: "/v1/device-bindings" },
      { method: "DELETE" as const, url: `/v1/devices/${dev.deviceId}` },
      {
        method: "POST" as const,
        url: "/v3/remote/plugins/grok_build/toggle",
        payload: { enabled: true },
      },
      {
        method: "POST" as const,
        url: `/v3/remote/runners/${dev.deviceId}/plugins/action`,
        payload: { action: "install", plugin_id: "zcode" },
      },
      {
        method: "POST" as const,
        url: `/v3/remote/runners/${dev.deviceId}/commands`,
        payload: {
          client_cmd_id: "cmd-danger",
          hub_session_id: "hub-1",
          host_generation: "gen-1",
          command: {
            action: "connect",
            mode: "create",
            workspace_path: "ws-demo-" + "a".repeat(16),
            permission_mode: "bypassPermissions",
          },
        },
      },
      {
        method: "POST" as const,
        url: `/v3/remote/runners/${dev.deviceId}/commands`,
        payload: {
          client_cmd_id: "cmd-danger-prompt",
          hub_session_id: "hub-1",
          host_generation: "gen-1",
          command: {
            action: "send_prompt",
            text: "hello",
            permission_mode: "bypassPermissions",
          },
        },
      },
    ]) {
      const res = await app.inject({
        ...req,
        headers: { cookie: memberCookie },
      });
      assert.equal(res.statusCode, 403, `${req.method} ${req.url}`);
    }
  } finally {
    content.close();
    await app.close();
  }
});

test("team invitations block member email enumeration and rate limit invite/accept/verify-confirm endpoints", async () => {
  const accounts = new InMemoryAccountStore();
  const app = createGatewayApp({
    accounts,
    store: new InMemoryGatewayStore(),
    authenticator: new SessionAuthenticator(accounts, false),
    singleAdmin: false,
  });
  try {
    const { memberCookie } = await setupTeamOwnerAndMember(
      app,
      accounts,
      "enum",
    );

    const probeUnknown = await app.inject({
      method: "POST",
      url: "/v1/team/invitations",
      headers: { cookie: memberCookie },
      payload: { email: "nobody-here@example.com", role: "member" },
    });
    assert.equal(probeUnknown.statusCode, 403);
    assert.equal(probeUnknown.json().error, "team_permission_denied");

    for (let i = 0; i < 20; i += 1) {
      const r = await app.inject({
        method: "POST",
        url: "/v1/auth/email-verifications/confirm",
        payload: { token: "a".repeat(43) },
      });
      assert.equal(r.statusCode, 400);
    }
    const verifyLimited = await app.inject({
      method: "POST",
      url: "/v1/auth/email-verifications/confirm",
      payload: { token: "a".repeat(43) },
    });
    assert.equal(verifyLimited.statusCode, 429);
    assert.equal(verifyLimited.json().error, "login_rate_limited");

    // 1 accept already consumed in setupTeamOwnerAndMember
    for (let i = 0; i < 19; i += 1) {
      const r = await app.inject({
        method: "POST",
        url: "/v1/team/invitations/accept",
        headers: { cookie: memberCookie },
        payload: { token: "b".repeat(43) },
      });
      assert.equal(r.statusCode, 400);
    }
    const acceptLimited = await app.inject({
      method: "POST",
      url: "/v1/team/invitations/accept",
      headers: { cookie: memberCookie },
      payload: { token: "b".repeat(43) },
    });
    assert.equal(acceptLimited.statusCode, 429);

    // 2 invite attempts already consumed (owner invite + probeUnknown)
    for (let i = 0; i < 18; i += 1) {
      const r = await app.inject({
        method: "POST",
        url: "/v1/team/invitations",
        headers: { cookie: memberCookie },
        payload: { email: `probe-${i}@example.com`, role: "member" },
      });
      assert.equal(r.statusCode, 403);
    }
    const inviteLimited = await app.inject({
      method: "POST",
      url: "/v1/team/invitations",
      headers: { cookie: memberCookie },
      payload: { email: "probe-over@example.com", role: "member" },
    });
    assert.equal(inviteLimited.statusCode, 429);
  } finally {
    await app.close();
  }
});

test("trustProxy defaults to loopback, honors hop counts/allowlist, and blocks public direct XFF spoofing", async () => {
  assert.deepEqual(resolveTrustProxyConfig("127.0.0.1", undefined), [
    "127.0.0.1/8",
    "::1/128",
  ]);
  assert.equal(resolveTrustProxyConfig("0.0.0.0", undefined), false);
  assert.equal(resolveTrustProxyConfig("0.0.0.0", "1"), 1);
  assert.equal(resolveTrustProxyConfig("127.0.0.1", "2"), 2);
  assert.deepEqual(
    resolveTrustProxyConfig("0.0.0.0", "2", " 192.0.2.5 , 2001:db8::/64 "),
    ["192.0.2.5", "2001:db8::/64"],
  );
  assert.equal(resolveTrustProxyConfig("127.0.0.1", "0", "192.0.2.5"), false);
  assert.throws(() => resolveTrustProxyConfig("0.0.0.0", "9"));
  assert.throws(() => resolveTrustProxyConfig("0.0.0.0", "-1"));

  const app = createGatewayApp({ trustProxy: 2 });
  app.get("/_test/ip", async (request) => ({ ip: request.ip }));
  try {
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
});

test("enforceCookieCsrf respects Fastify trustProxy X-Forwarded-Host without accepting untrusted spoofing", async () => {
  const accounts = new InMemoryAccountStore();
  const proxiedApp = createGatewayApp({
    store: new InMemoryGatewayStore(),
    accounts,
    trustProxy: resolveTrustProxyConfig("127.0.0.1", undefined),
    authenticator: new SessionAuthenticator(accounts, true),
    secureCookies: true,
    singleAdmin: false,
  });
  const reg = await proxiedApp.inject({
    method: "POST",
    url: "/v1/auth/register",
    payload: {
      email: "csrf-proxy@example.com",
      password: "correct-horse-battery",
    },
  });
  assert.equal(reg.statusCode, 201);
  const cookiePair = sessionCookie(reg);

  const allowed = await proxiedApp.inject({
    method: "POST",
    url: "/v1/device-bindings",
    payload: {},
    headers: {
      host: "127.0.0.1:3101",
      "x-forwarded-host": "platform.example.com",
      origin: "https://platform.example.com",
      "sec-fetch-site": "same-origin",
      "content-type": "application/json",
      cookie: cookiePair,
    },
  });
  assert.equal(allowed.statusCode, 201);

  const crossOrigin = await proxiedApp.inject({
    method: "POST",
    url: "/v1/device-bindings",
    payload: {},
    headers: {
      host: "127.0.0.1:3101",
      "x-forwarded-host": "platform.example.com",
      origin: "https://evil.example.com",
      "sec-fetch-site": "same-origin",
      "content-type": "application/json",
      cookie: cookiePair,
    },
  });
  assert.equal(crossOrigin.statusCode, 403);
  await proxiedApp.close();

  const untrustedAccounts = new InMemoryAccountStore();
  const untrustedApp = createGatewayApp({
    store: new InMemoryGatewayStore(),
    accounts: untrustedAccounts,
    trustProxy: false,
    authenticator: new SessionAuthenticator(untrustedAccounts, true),
    secureCookies: true,
    singleAdmin: false,
  });
  const reg2 = await untrustedApp.inject({
    method: "POST",
    url: "/v1/auth/register",
    payload: {
      email: "csrf-untrusted@example.com",
      password: "correct-horse-battery",
    },
  });
  assert.equal(reg2.statusCode, 201);
  const cookie2 = sessionCookie(reg2);
  const spoofed = await untrustedApp.inject({
    method: "POST",
    url: "/v1/device-bindings",
    payload: {},
    headers: {
      host: "127.0.0.1:3101",
      "x-forwarded-host": "attacker.example.com",
      origin: "https://attacker.example.com",
      "sec-fetch-site": "same-origin",
      "content-type": "application/json",
      cookie: cookie2,
    },
  });
  assert.equal(spoofed.statusCode, 403);
  await untrustedApp.close();
});
