import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  AccountError,
  InMemoryAccountStore,
  SessionAuthenticator,
  hashPassword,
} from "../src/accounts.js";
import { createGatewayApp } from "../src/app.js";
import { BearerTokenAuthenticator } from "../src/auth.js";
import { HttpEmailVerificationSender } from "../src/email.js";
import { UUID_RE } from "../src/postgres/pg-shared.js";
import { SqliteAccountStore } from "../src/sqlite-account-store.js";
import { InMemoryGatewayStore } from "../src/store.js";
import { sessionCookie } from "./test-helpers.js";

const ACCESS_TOKEN = "test-access-token-32-bytes-long!!";

test("gateway factory denies protected routes when authentication is omitted", async () => {
  const app = createGatewayApp();
  const response = await app.inject({
    method: "GET",
    url: "/v1/devices",
    headers: { "x-user-id": "spoofed-owner" },
  });

  assert.equal(response.statusCode, 401);
  assert.equal(response.json().error, "authentication_required");
  await app.close();
});

test("bearer authentication rejects spoofed development identities", async () => {
  const app = createGatewayApp({
    authenticator: new BearerTokenAuthenticator("owner-1", ACCESS_TOKEN),
  });

  for (const headers of [
    undefined,
    { "x-user-id": "owner-1" },
    { authorization: "Bearer wrong-access-token-32-bytes!!" },
    { authorization: `bearer ${ACCESS_TOKEN}` },
    { authorization: `Bearer ${ACCESS_TOKEN} trailing` },
  ]) {
    const response = await app.inject({
      method: "GET",
      url: "/v1/devices",
      ...(headers === undefined ? {} : { headers }),
    });
    assert.equal(response.statusCode, 401);
    assert.equal(response.json().error, "authentication_required");
    assert.equal(
      response.headers["www-authenticate"],
      'Bearer realm="agent-pulse"',
    );
  }

  const accepted = await app.inject({
    method: "GET",
    url: "/v1/devices",
    headers: {
      authorization: `Bearer ${ACCESS_TOKEN}`,
      "x-user-id": "spoofed-owner",
    },
  });
  assert.equal(accepted.statusCode, 200);
  assert.deepEqual(accepted.json(), { devices: [] });
  await app.close();
});

test("bearer authentication validates deployment configuration", () => {
  assert.throws(
    () => new BearerTokenAuthenticator("", ACCESS_TOKEN),
    /AGENT_PLATFORM_OWNER_ID/,
  );
  assert.throws(
    () => new BearerTokenAuthenticator("owner-1", "short"),
    /AGENT_PLATFORM_ACCESS_TOKEN/,
  );
  assert.throws(
    () =>
      new BearerTokenAuthenticator(
        "owner-1",
        "test access token with whitespace and enough bytes",
      ),
    /AGENT_PLATFORM_ACCESS_TOKEN/,
  );
});

test("single-owner Bearer mode works with accounts store and UUID_RE guards non-UUIDs", async () => {
  assert.equal(UUID_RE.test("default-owner"), false);
  assert.equal(UUID_RE.test(randomUUID()), true);

  const dir = mkdtempSync(join(tmpdir(), "agenthub-bearer-"));
  const accounts = new SqliteAccountStore(join(dir, "accounts.db"));
  const token = "b".repeat(40);
  const app = createGatewayApp({
    accounts,
    store: new InMemoryGatewayStore(),
    authenticator: new BearerTokenAuthenticator("default-owner", token),
  });
  try {
    const authHeaders = { authorization: `Bearer ${token}` };
    const me = await app.inject({
      method: "GET",
      url: "/v1/auth/me",
      headers: authHeaders,
    });
    assert.equal(me.statusCode, 200);
    assert.equal(me.json().workspace.workspace_owner_id, "default-owner");
    assert.equal(me.json().workspaces[0].workspace_owner_id, "default-owner");

    const bind = await app.inject({
      method: "POST",
      url: "/v1/device-bindings",
      headers: authHeaders,
      payload: {},
    });
    assert.equal(bind.statusCode, 201);
    assert.ok(bind.json().binding_code);
  } finally {
    accounts.close();
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("active login lockout survives window rollover and resets cleanly after expiry across Memory & SQLite", async () => {
  const dir = mkdtempSync(join(tmpdir(), "agenthub-lockout-"));
  const sqlite = new SqliteAccountStore(join(dir, "accounts.db"));
  const memory = new InMemoryAccountStore();
  try {
    for (const store of [memory, sqlite]) {
      const scope = createHash("sha256").update("scope-1").digest("hex");
      const baseMs = Date.parse("2026-11-25T10:00:00.000Z");
      const at = (offsetSec: number) =>
        new Date(baseMs + offsetSec * 1_000).toISOString();
      const opts = (now: string) => ({
        scopeDigest: scope,
        now,
        windowSeconds: 900,
        maximumAttempts: 5,
        blockSeconds: 900,
      });

      assert.equal(
        (await store.consumeLoginAttempt(opts(at(0)))).allowed,
        true,
      );
      for (let i = 0; i < 4; i += 1) {
        assert.equal(
          (await store.consumeLoginAttempt(opts(at(850)))).allowed,
          true,
        );
      }
      assert.deepEqual(await store.consumeLoginAttempt(opts(at(850))), {
        allowed: false,
        retry_after_seconds: 900,
      });

      const stillBlocked = await store.consumeLoginAttempt(opts(at(901)));
      assert.equal(stillBlocked.allowed, false);
      assert.equal(stillBlocked.retry_after_seconds, 849);

      assert.deepEqual(await store.consumeLoginAttempt(opts(at(1751))), {
        allowed: true,
        retry_after_seconds: 0,
      });
      assert.deepEqual(await store.consumeLoginAttempt(opts(at(1752))), {
        allowed: true,
        retry_after_seconds: 0,
      });
    }
  } finally {
    sqlite.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("login IP scope caps cross-email spraying and password change is rate limited", async () => {
  const accounts = new InMemoryAccountStore();
  const app = createGatewayApp({
    accounts,
    store: new InMemoryGatewayStore(),
    authenticator: new SessionAuthenticator(accounts),
    singleAdmin: false,
  });
  try {
    const reg = await app.inject({
      method: "POST",
      url: "/v1/auth/register",
      payload: {
        email: "victim-rate@example.com",
        password: "correct horse battery staple",
      },
    });
    assert.equal(reg.statusCode, 201);
    const cookie = sessionCookie(reg);

    for (let i = 0; i < 10; i += 1) {
      const res = await app.inject({
        method: "POST",
        url: "/v1/auth/password",
        headers: { cookie },
        payload: {
          current_password: "wrong password value",
          new_password: "another strong password",
        },
      });
      assert.equal(res.statusCode, 401);
    }
    const pwdLimited = await app.inject({
      method: "POST",
      url: "/v1/auth/password",
      headers: { cookie },
      payload: {
        current_password: "wrong password value",
        new_password: "another strong password",
      },
    });
    assert.equal(pwdLimited.statusCode, 429);
    assert.equal(pwdLimited.json().error, "login_rate_limited");

    for (let i = 0; i < 60; i += 1) {
      const res = await app.inject({
        method: "POST",
        url: "/v1/auth/login",
        payload: {
          email: `spray-${i}@example.com`,
          password: "wrong password value",
        },
      });
      assert.equal(res.statusCode, 401);
    }
    const ipLimited = await app.inject({
      method: "POST",
      url: "/v1/auth/login",
      payload: {
        email: "spray-61@example.com",
        password: "wrong password value",
      },
    });
    assert.equal(ipLimited.statusCode, 429);
    assert.equal(ipLimited.json().error, "login_rate_limited");
  } finally {
    await app.close();
  }
});

test("password reset keeps prior tokens until consume, caps at 5/hr, honors injected clock, and catches rollback errors", async () => {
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
    const cookie = sessionCookie(reg);
    capturedBodies.length = 0;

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
      tokens.push(
        new URLSearchParams(new URL(vars.reset_url).hash.slice(1)).get(
          "token",
        )!,
      );
    }

    currentNow = new Date("2026-11-27T10:20:00.000Z");
    const sixth = await app.inject({
      method: "POST",
      url: "/v1/auth/password-resets",
      payload: { email: "c2-reset@example.com" },
    });
    assert.equal(sixth.statusCode, 202);
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(capturedBodies.length, 5);

    const savedNow = currentNow;
    currentNow = new Date("2027-01-15T00:00:00.000Z");
    const expiredDevices = await app.inject({
      method: "GET",
      url: "/v1/devices",
      headers: { cookie },
    });
    assert.equal(expiredDevices.statusCode, 401);
    currentNow = savedNow;

    const confirmFirst = await app.inject({
      method: "POST",
      url: "/v1/auth/password-resets/confirm",
      payload: {
        token: tokens[0],
        password: "brand new password after reset!",
      },
    });
    assert.equal(confirmFirst.statusCode, 200);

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

  // Rollback failure during failed reset email delivery must not trigger unhandledRejection
  const rbAccounts = new InMemoryAccountStore();
  rbAccounts.deletePendingPasswordReset = async () => {
    throw new Error("db unavailable during rollback");
  };
  const rbApp = createGatewayApp({
    accounts: rbAccounts,
    store: new InMemoryGatewayStore(),
    authenticator: new SessionAuthenticator(rbAccounts, false),
    singleAdmin: false,
    emailVerification: {
      baseUrl: "https://platform.example.com",
      sender: {
        sendVerification: async () => {},
        sendPasswordReset: async () => {
          throw new Error("smtp timeout");
        },
      },
    },
  });
  let unhandled: unknown = undefined;
  const onUnhandled = (reason: unknown) => {
    unhandled = reason;
  };
  process.on("unhandledRejection", onUnhandled);
  try {
    await rbApp.inject({
      method: "POST",
      url: "/v1/auth/register",
      payload: {
        email: "reset-rollback@example.com",
        password: "correct horse battery staple",
      },
    });
    const res = await rbApp.inject({
      method: "POST",
      url: "/v1/auth/password-resets",
      payload: { email: "reset-rollback@example.com" },
    });
    assert.equal(res.statusCode, 202);
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(unhandled, undefined);
  } finally {
    process.off("unhandledRejection", onUnhandled);
    await rbApp.close();
  }
});

test("OAuth rejects unverified email linking and blocks cross-provider hijack with 409", async () => {
  const memAccounts = new InMemoryAccountStore();
  await memAccounts.createAccount({
    userId: "u-oauth",
    email: "admin@example.com",
    displayName: "Admin",
    passwordHash: await hashPassword("correct horse battery staple"),
  });
  await assert.rejects(() =>
    memAccounts.upsertOAuthAccount({
      provider: "github",
      sub: "sub-unverified",
      email: "admin@example.com",
      displayName: "Attacker",
      emailVerified: false,
    }),
  );

  await memAccounts.upsertOAuthAccount({
    provider: "github",
    sub: "gh-1",
    email: "OAuth.User@Example.COM",
    displayName: "OAuth User",
    emailVerified: true,
  });
  await assert.rejects(
    () =>
      memAccounts.upsertOAuthAccount({
        provider: "google",
        sub: "g-2",
        email: "oauth.user@example.com",
        displayName: "Hijacker",
        emailVerified: true,
      }),
    (err: unknown) =>
      err instanceof AccountError &&
      err.code === "oauth_account_conflict" &&
      err.statusCode === 409,
  );
});
