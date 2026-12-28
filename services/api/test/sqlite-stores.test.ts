import assert from "node:assert/strict";
import { createHash, randomUUID, sign } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";

import {
  unsignedAuthSyncBatchJson,
  unsignedBatchJson,
  type AuthSyncBatch,
  type SyncBatch,
} from "@agent-pulse/contracts";

import {
  AccountError,
  InMemoryAccountStore,
  SessionAuthenticator,
  hashPassword,
  tokenDigest,
} from "../src/accounts.js";
import { createGatewayApp } from "../src/app.js";
import { DevelopmentIdentityAuthenticator } from "../src/auth.js";
import { SqliteAccountStore } from "../src/sqlite-account-store.js";
import { SqliteGatewayStore } from "../src/sqlite-store.js";
import { InMemoryGatewayStore, bindingCodeDigest } from "../src/store.js";
import {
  makeDevice,
  makePushSubscription,
  makeSignedAuthBatch,
  makeSignedSyncBatch,
  sessionCookie,
  signedHeartbeat,
} from "./test-helpers.js";

test("SqliteGatewayStore persists batches, auth snapshots, and SqliteAccountStore persists resets & workspace isolation", async () => {
  const dir = mkdtempSync(join(tmpdir(), "agenthub-sqlite-full-"));
  const dbPath = join(dir, "gateway.db");
  const now = new Date("2026-11-18T12:00:00.000Z");
  const gStore = new SqliteGatewayStore(dbPath, { now: () => now });
  const aStore = new SqliteAccountStore(dbPath, { now: () => now });
  try {
    const dev = makeDevice();
    await gStore.createBindingCode(
      "u-1",
      bindingCodeDigest("code-123"),
      "2026-11-18T13:00:00.000Z",
      "u-1",
    );
    await gStore.registerDeviceWithBindingCode(
      bindingCodeDigest("code-123"),
      dev.deviceId,
      dev.publicKey,
    );
    const batch = makeSignedSyncBatch(
      dev,
      "2026-11-18T12:00:00.000Z",
      "2026-11-18T12:00:00.000Z",
      1,
    );
    batch.events[0]!.agent_type = "antigravity";
    batch.events[0]!.agent_session_id = "agy-1";
    batch.events[0]!.source = "antigravity_brain";
    batch.signature = sign(
      null,
      Buffer.from(unsignedBatchJson(batch)),
      dev.privateKey,
    ).toString("hex");
    assert.equal((await gStore.ingestBatch(batch)).accepted, 1);
    assert.equal((await gStore.listSessions("u-1", {})).length, 1);

    const auth = makeSignedAuthBatch(dev, "2026-11-18T12:00:00.000Z");
    auth.snapshots[0]!.provider = "antigravity";
    auth.snapshots[0]!.source = "official_cli";
    auth.snapshots[0]!.refresh_token_present = false;
    await gStore.ingestAuthBatch(auth);
    assert.equal((await gStore.listAuth("u-1", {})).length, 1);

    await assert.rejects(
      () =>
        gStore.recordHeartbeat(
          {
            protocol_version: 1,
            device_id: dev.deviceId,
            public_key: "f".repeat(64),
            sent_at: "2026-11-18T12:00:00.000Z",
            signature: "0".repeat(128),
          },
          "2026-11-18T12:00:00.000Z",
        ),
      { code: "device_key_mismatch" },
    );

    const acc = await aStore.createAccount({
      userId: "u-1",
      email: "admin@example.com",
      displayName: "Admin",
      passwordHash: await hashPassword("correct horse battery staple"),
      singleAdmin: true,
    });
    assert.equal(acc.user.email, "admin@example.com");
    const tokDigest = createHash("sha256").update("tok").digest("hex");
    await aStore.createWebSession({
      sessionId: "33333333-3333-4333-8333-333333333333",
      digest: tokDigest,
      userId: "u-1",
      createdAt: "2026-11-18T12:00:00.000Z",
      expiresAt: "2026-11-19T12:00:00.000Z",
    });
    assert.equal(
      await aStore.switchWebSessionWorkspace({
        digest: tokDigest,
        actorUserId: "u-1",
        workspaceOwnerId: "other-user",
      }),
      undefined,
    );
    const resetDigest = createHash("sha256").update("reset-1").digest("hex");
    await aStore.issuePasswordReset({
      digest: resetDigest,
      userId: "u-1",
      createdAt: "2026-11-18T12:00:00.000Z",
      expiresAt: "2026-11-18T13:00:00.000Z",
      minimumIntervalSeconds: 60,
    });
    const resetResult = await aStore.consumePasswordReset({
      digest: resetDigest,
      passwordHash: "new-hash",
      now: "2026-11-18T12:05:00.000Z",
    });
    assert.equal(resetResult.updated, true);
    assert.equal(resetResult.revoked_sessions, 1);
  } finally {
    aStore.close();
    gStore.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("SQLite shared connection persists subscriptions & audit events and enforces atomic max_devices across SQLite & Memory", async () => {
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
    const cookie = sessionCookie(setup);
    assert.equal(setup.json().entitlements.max_devices, 1);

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

    const reg2 = await sqliteStore.registerDeviceWithBindingCode(
      code2,
      dev2.deviceId,
      dev2.publicKey,
    );
    assert.equal(reg2.created, true);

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
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("/v1/sync/batches & /v1/device-auth reject >5m future timestamps and stale replays do not refresh last_seen_at", async () => {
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
    const futureRes = await app.inject({
      method: "POST",
      url: "/v1/sync/batches",
      payload: makeSignedSyncBatch(
        dev,
        "2026-11-27T12:06:00.000Z",
        "2026-11-27T12:00:00.000Z",
        1,
      ),
    });
    assert.equal(futureRes.statusCode, 400);
    assert.equal(futureRes.json().error, "stale_device_request");

    const futureAuthRes = await app.inject({
      method: "POST",
      url: "/v1/device-auth",
      payload: makeSignedAuthBatch(
        dev,
        "2026-11-27T12:00:00.000Z",
        "2026-11-27T12:06:01.000Z",
      ),
    });
    assert.equal(futureAuthRes.statusCode, 400);
    assert.equal(futureAuthRes.json().error, "stale_device_request");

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

    currentNow = new Date("2026-11-27T12:10:00.000Z");
    assert.equal((await sqliteStore.listDevices("owner-h8"))[0]!.online, false);

    assert.equal((await sqliteStore.ingestBatch(oldValidBatch)).accepted, 0);
    assert.equal((await sqliteStore.ingestAuthBatch(oldValidAuth)).accepted, 0);
    assert.equal((await memStore.ingestBatch(oldValidBatch)).accepted, 0);
    assert.equal((await memStore.ingestAuthBatch(oldValidAuth)).accepted, 0);

    for (const store of [sqliteStore, memStore]) {
      const [device] = await store.listDevices("owner-h8");
      assert.equal(device!.last_seen_at, "2026-11-27T12:00:00.000Z");
      assert.equal(device!.online, false);
    }
  } finally {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("SqliteAccountStore invalidates superseded resets, prunes unblocked attempts, enforces active status, NOCASE email, workspaceView, 60s throttle, and email audit", async () => {
  const dir = mkdtempSync(join(tmpdir(), "agenthub-sqlite-acc-"));
  const dbPath = join(dir, "accounts.db");
  const store = new SqliteAccountStore(dbPath);
  try {
    const hash1 = await hashPassword("first strong password");
    const hash2 = await hashPassword("second strong password");
    const userId = randomUUID();
    const otherId = randomUUID();
    await store.createAccount({
      userId,
      email: "Admin@Example.com",
      displayName: "Admin",
      passwordHash: hash1,
      singleAdmin: false,
    });

    await assert.rejects(
      store.createAccount({
        userId: otherId,
        email: "admin@example.com",
        displayName: "Admin 2",
        passwordHash: hash2,
        singleAdmin: false,
      }),
      (err: unknown) =>
        err instanceof AccountError && err.code === "email_already_registered",
    );

    assert.equal(
      await store.workspaceView(otherId, userId, 5, "2026-11-25T12:00:00Z"),
      undefined,
    );
    const view = await store.workspaceView(
      userId,
      userId,
      5,
      "2026-11-25T12:00:00Z",
    );
    assert.equal(view?.member_limit, 5);

    const emailDigest = tokenDigest("e".repeat(43));
    assert.equal(
      (
        await store.issueEmailVerification({
          digest: emailDigest,
          userId,
          createdAt: "2026-11-25T09:00:00.000Z",
          expiresAt: "2026-11-25T10:00:00.000Z",
          minimumIntervalSeconds: 60,
        })
      ).allowed,
      true,
    );
    assert.equal(
      (
        await store.consumeEmailVerification(
          emailDigest,
          "2026-11-25T09:05:00.000Z",
        )
      )?.user.user_id,
      userId,
    );
    const auditActions = (
      await store.listAuditEvents({
        scope: "account",
        actorUserId: userId,
        workspaceOwnerId: userId,
        limit: 10,
      })
    ).map((e) => e.action);
    assert.ok(auditActions.includes("auth.email_verification_requested"));
    assert.ok(auditActions.includes("auth.email_verified"));

    const sessDigest = tokenDigest("s".repeat(43));
    const t0 = "2026-11-25T12:00:00.000Z";
    const t30s = "2026-11-25T12:00:30.000Z";
    const t61s = "2026-11-25T12:01:01.000Z";
    await store.createWebSession({
      sessionId: randomUUID(),
      digest: sessDigest,
      userId,
      createdAt: t0,
      expiresAt: "2026-11-26T12:00:00.000Z",
    });
    assert.ok(await store.findWebSession(sessDigest, t30s));
    assert.equal(
      (await store.listWebSessions(userId, sessDigest, t30s))[0]?.last_seen_at,
      t0,
    );
    assert.ok(await store.findWebSession(sessDigest, t61s));
    assert.equal(
      (await store.listWebSessions(userId, sessDigest, t61s))[0]?.last_seen_at,
      t61s,
    );

    const reset1 = createHash("sha256").update("r1").digest("hex");
    const reset2 = createHash("sha256").update("r2").digest("hex");
    for (const [digest, createdAt, expiresAt] of [
      [reset1, "2026-11-25T10:00:00.000Z", "2026-11-25T11:00:00.000Z"],
      [reset2, "2026-11-25T10:02:00.000Z", "2026-11-25T11:02:00.000Z"],
    ] as const) {
      assert.equal(
        (
          await store.issuePasswordReset({
            digest,
            userId,
            createdAt,
            expiresAt,
            minimumIntervalSeconds: 60,
          })
        ).allowed,
        true,
      );
    }
    assert.equal(
      (
        await store.changePassword({
          userId,
          expectedPasswordHash: hash1,
          passwordHash: hash2,
          currentSessionDigest: sessDigest,
          changedAt: "2026-11-25T10:04:00.000Z",
        })
      ).updated,
      true,
    );
    for (const [digest, now] of [
      [reset1, "2026-11-25T10:04:30.000Z"],
      [reset2, "2026-11-25T10:05:00.000Z"],
    ] as const) {
      assert.equal(
        (
          await store.consumePasswordReset({
            digest,
            passwordHash: hash1,
            now,
          })
        ).updated,
        false,
      );
    }

    await store.consumeLoginAttempt({
      scopeDigest: createHash("sha256").update("old-scope").digest("hex"),
      now: "2026-11-20T00:00:00.000Z",
      windowSeconds: 900,
      maximumAttempts: 5,
      blockSeconds: 900,
    });
    await store.pruneExpiredData("2026-11-25T00:00:00.000Z");
    const checkDb = new DatabaseSync(dbPath);
    try {
      const remaining = checkDb
        .prepare("SELECT COUNT(*) AS cnt FROM agent_pulse_login_attempts")
        .get() as { cnt: number };
      assert.equal(Number(remaining.cnt), 0);
    } finally {
      checkDb.close();
    }

    const reset3 = createHash("sha256").update("r3").digest("hex");
    await store.issuePasswordReset({
      digest: reset3,
      userId,
      createdAt: "2026-11-25T10:10:00.000Z",
      expiresAt: "2026-11-25T11:10:00.000Z",
      minimumIntervalSeconds: 60,
    });
    await store.deleteAccount(userId);
    assert.equal(await store.accountView(userId), undefined);
    assert.equal(
      (
        await store.consumePasswordReset({
          digest: reset3,
          passwordHash: hash1,
          now: "2026-11-25T10:11:00.000Z",
        })
      ).updated,
      false,
    );
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("SqliteGatewayStore enforces timezone-aware heartbeats, UTC ordering with raw replay, event_conflict, binding rollback, and legacy push migration", async () => {
  const dir = mkdtempSync(join(tmpdir(), "agenthub-sqlite-gw-"));
  const gwPath = join(dir, "gw.db");
  const gStore = new SqliteGatewayStore(gwPath, {
    now: () => new Date("2026-11-25T10:00:00.000Z"),
  });
  const memStore = new InMemoryGatewayStore(
    () => new Date("2026-11-25T10:00:00.000Z"),
  );
  try {
    const dev = makeDevice();
    for (const s of [memStore, gStore]) {
      await s.registerDevice("owner-tz", dev.deviceId, dev.publicKey);
      assert.equal(
        (
          await s.recordHeartbeat(
            signedHeartbeat(dev, "2026-11-25T02:00:05.000Z"),
            "2026-11-25T02:00:05.000Z",
          )
        ).accepted,
        true,
      );
      assert.equal(
        (
          await s.recordHeartbeat(
            signedHeartbeat(dev, "2026-11-25T10:00:01+08:00"),
            "2026-11-25T02:00:06.000Z",
          )
        ).accepted,
        false,
      );
    }

    const evBase = makeSignedSyncBatch(
      dev,
      "2026-11-25T03:00:01Z",
      "2026-11-25T10:00:00+08:00",
      1,
    ).events[0]!;
    const unsigned: SyncBatch = {
      protocol_version: 1,
      batch_id: randomUUID(),
      device_id: dev.deviceId,
      public_key: dev.publicKey,
      created_at: "2026-11-25T03:00:01Z",
      first_sequence: 1,
      last_sequence: 2,
      events: [
        { ...evBase, agent_session_id: "sess-earlier" },
        {
          ...evBase,
          event_id: randomUUID(),
          sequence: 2,
          agent_type: "claude_code",
          agent_session_id: "sess-later",
          observed_at: "2026-11-25T03:00:00Z",
          source: "claude_hook",
        },
      ],
      signature: "",
    };
    const batch: SyncBatch = {
      ...unsigned,
      signature: sign(
        null,
        Buffer.from(unsignedBatchJson(unsigned), "utf8"),
        dev.privateKey,
      ).toString("hex"),
    };
    assert.equal((await gStore.ingestBatch(batch)).accepted, 2);

    const sessions = await gStore.listSessions("owner-tz", {});
    assert.equal(sessions[0]?.agent_session_id, "sess-later");
    assert.equal(sessions[1]?.agent_session_id, "sess-earlier");
    assert.equal(sessions[1]?.observed_at, "2026-11-25T10:00:00+08:00");
    assert.equal((await gStore.ingestBatch(batch)).accepted, 0);

    const conflictBatch = structuredClone(batch);
    conflictBatch.events[0]!.payload.state.raw_status = "different";
    await assert.rejects(() => gStore.ingestBatch(conflictBatch), {
      code: "event_conflict",
    });

    const snapBase = makeSignedAuthBatch(
      dev,
      "2026-11-25T03:00:01Z",
      "2026-11-25T10:00:00+08:00",
    ).snapshots[0]!;
    const unsignedAuth: AuthSyncBatch = {
      protocol_version: 1,
      device_id: dev.deviceId,
      public_key: dev.publicKey,
      checked_at: "2026-11-25T03:00:01Z",
      snapshots: [
        snapBase,
        {
          ...snapBase,
          provider: "claude_code",
          checked_at: "2026-11-25T03:00:00Z",
        },
      ],
      signature: "",
    };
    const authBatch: AuthSyncBatch = {
      ...unsignedAuth,
      signature: sign(
        null,
        Buffer.from(unsignedAuthSyncBatchJson(unsignedAuth), "utf8"),
        dev.privateKey,
      ).toString("hex"),
    };
    assert.equal((await gStore.ingestAuthBatch(authBatch)).accepted, 2);
    const snaps = await gStore.listAuth("owner-tz", {});
    assert.equal(snaps[0]?.provider, "claude_code");
    assert.equal(snaps[1]?.provider, "codex");
    assert.equal(snaps[1]?.checked_at, "2026-11-25T10:00:00+08:00");
    assert.equal((await gStore.ingestAuthBatch(authBatch)).accepted, 0);

    const codeHash = bindingCodeDigest("bind-rollback");
    await gStore.createBindingCode(
      "other-owner",
      codeHash,
      "2026-11-25T11:00:00.000Z",
    );
    await assert.rejects(
      () =>
        gStore.registerDeviceWithBindingCode(
          codeHash,
          dev.deviceId,
          dev.publicKey,
        ),
      { code: "device_conflict" },
    );
    const freshDev = makeDevice();
    assert.equal(
      (
        await gStore.registerDeviceWithBindingCode(
          codeHash,
          freshDev.deviceId,
          freshDev.publicKey,
        )
      ).created,
      true,
    );

    const pushDbPath = join(dir, "legacy-push.db");
    const legacy = new DatabaseSync(pushDbPath);
    legacy.exec(`
      CREATE TABLE push_subscriptions (
        endpoint TEXT PRIMARY KEY,
        owner_id TEXT NOT NULL,
        payload TEXT NOT NULL
      );
    `);
    legacy.close();
    const pushStore = new SqliteGatewayStore(pushDbPath);
    try {
      const subA = makePushSubscription("sql-a");
      const subB = makePushSubscription("sql-b");
      await pushStore.savePushSubscription("ws-1", subA, "user-a");
      await pushStore.savePushSubscription("ws-1", subB, "user-b");
      await pushStore.deletePushSubscription("ws-1", subA.endpoint, "user-b");
      assert.equal((await pushStore.listPushSubscriptions("ws-1")).length, 2);
      await pushStore.deletePushSubscriptionsForSubscriber("ws-1", "user-b");
      const remaining = await pushStore.listPushSubscriptions("ws-1");
      assert.equal(remaining.length, 1);
      assert.equal(remaining[0]?.endpoint, subA.endpoint);
      assert.equal(remaining[0]?.subscriber_user_id, "user-a");
    } finally {
      pushStore.close();
    }
  } finally {
    gStore.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("SqliteGatewayStore.pruneExpiredData uses covering index idx_sync_events_observed_at and preserves newer and latest device events", async () => {
  const dir = mkdtempSync(join(tmpdir(), "agenthub-sqlite-prune-"));
  const dbPath = join(dir, "gateway.db");
  const now = new Date("2026-12-01T00:00:00.000Z");
  const store = new SqliteGatewayStore(dbPath, { now: () => now });
  try {
    const devA = makeDevice("prune-dev-a");
    const devB = makeDevice("prune-dev-b");
    await store.registerDevice("owner-prune", devA.deviceId, devA.publicKey);
    await store.registerDevice("owner-prune", devB.deviceId, devB.publicKey);

    const makeMultiEventBatch = (
      dev: ReturnType<typeof makeDevice>,
      eventsSpec: Array<{ sequence: number; observedAt: string }>,
    ): SyncBatch => {
      const base = makeSignedSyncBatch(
        dev,
        "2026-12-01T00:00:00.000Z",
        eventsSpec[0]!.observedAt,
        eventsSpec[0]!.sequence,
      ).events[0]!;
      const unsigned: SyncBatch = {
        protocol_version: 1,
        batch_id: randomUUID(),
        device_id: dev.deviceId,
        public_key: dev.publicKey,
        created_at: "2026-12-01T00:00:00.000Z",
        first_sequence: eventsSpec[0]!.sequence,
        last_sequence: eventsSpec.at(-1)!.sequence,
        events: eventsSpec.map((spec) => ({
          ...base,
          event_id: randomUUID(),
          sequence: spec.sequence,
          observed_at: spec.observedAt,
        })),
        signature: "",
      };
      return {
        ...unsigned,
        signature: sign(
          null,
          Buffer.from(unsignedBatchJson(unsigned), "utf8"),
          dev.privateKey,
        ).toString("hex"),
      };
    };

    // devA: seq 1 expired (< cutoff & < last_sequence), seq 2 & 3 newer than cutoff.
    await store.ingestBatch(
      makeMultiEventBatch(devA, [
        { sequence: 1, observedAt: "2026-06-01T00:00:00.000Z" },
        { sequence: 2, observedAt: "2026-10-01T00:00:00.000Z" },
        { sequence: 3, observedAt: "2026-11-15T00:00:00.000Z" },
      ]),
    );
    // devB: both events older than cutoff; seq 1 should be pruned, seq 2 (last_sequence) kept.
    await store.ingestBatch(
      makeMultiEventBatch(devB, [
        { sequence: 1, observedAt: "2026-05-01T00:00:00.000Z" },
        { sequence: 2, observedAt: "2026-06-15T00:00:00.000Z" },
      ]),
    );

    const planRows = store
      .database()
      .prepare(
        `EXPLAIN QUERY PLAN
         DELETE FROM sync_events WHERE rowid IN (
           SELECT e.rowid FROM sync_events e
           JOIN registered_devices d ON d.device_id = e.device_id
           WHERE e.sequence < d.last_sequence AND e.observed_at < ?
         )`,
      )
      .all("2026-09-02T00:00:00.000Z") as Array<{ detail?: string }>;
    const planText = planRows.map((row) => String(row.detail ?? "")).join("\n");
    assert.match(
      planText,
      /USING COVERING INDEX idx_sync_events_observed_at/,
      `expected covering index plan, got:\n${planText}`,
    );
    assert.doesNotMatch(
      planText,
      /\bSCAN e\b/,
      `expected no full table scan on sync_events, got:\n${planText}`,
    );

    await store.pruneExpiredData("2026-12-01T00:00:00.000Z", 90);

    const remaining = (
      store
        .database()
        .prepare(
          "SELECT device_id, sequence FROM sync_events ORDER BY device_id ASC, sequence ASC",
        )
        .all() as Array<{ device_id: string; sequence: number }>
    ).map((row) => ({
      device_id: row.device_id,
      sequence: Number(row.sequence),
    }));
    const expected = [
      { device_id: devA.deviceId, sequence: 2 },
      { device_id: devA.deviceId, sequence: 3 },
      { device_id: devB.deviceId, sequence: 2 },
    ].sort(
      (a, b) =>
        a.device_id.localeCompare(b.device_id) || a.sequence - b.sequence,
    );
    assert.deepEqual(remaining, expected);
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("SqliteGatewayStore migrates legacy sync_events schema, backfills session columns, replaces indexes, and reopens idempotently", async () => {
  const dir = mkdtempSync(join(tmpdir(), "agenthub-sqlite-upgrade-"));
  const dbPath = join(dir, "legacy-gateway.db");
  const dev = makeDevice("legacy-upgrade-dev");
  const legacyBatch1 = makeSignedSyncBatch(
    dev,
    "2026-11-18T12:00:00.000Z",
    "2026-11-18T12:00:00.000Z",
    1,
  );
  const legacyEvent1 = {
    ...legacyBatch1.events[0]!,
    agent_type: "codex" as const,
    agent_session_id: "sess-legacy-1",
  };
  const legacyEvent2 = {
    ...legacyBatch1.events[0]!,
    event_id: randomUUID(),
    sequence: 2,
    agent_type: "claude_code" as const,
    agent_session_id: "sess-legacy-2",
    observed_at: "2026-11-18T12:01:00.000Z",
  };
  const legacyEvent3 = {
    ...legacyBatch1.events[0]!,
    event_id: randomUUID(),
    sequence: 3,
    agent_type: "codex" as const,
    agent_session_id: "sess-legacy-1",
    observed_at: "2026-11-18T12:02:00.000Z",
  };

  const legacyDb = new DatabaseSync(dbPath);
  try {
    legacyDb.exec(`
      CREATE TABLE registered_devices (
        device_id TEXT PRIMARY KEY,
        public_key TEXT NOT NULL,
        owner_id TEXT NOT NULL,
        created_at TEXT NOT NULL,
        last_seen_at TEXT NOT NULL,
        revoked_at TEXT,
        last_sequence INTEGER NOT NULL DEFAULT 0,
        last_heartbeat_at TEXT
      );
      CREATE TABLE sync_events (
        event_id TEXT PRIMARY KEY,
        device_id TEXT NOT NULL,
        sequence INTEGER NOT NULL,
        observed_at TEXT NOT NULL,
        received_at TEXT NOT NULL,
        event_data TEXT NOT NULL,
        UNIQUE(device_id, sequence)
      );
      CREATE INDEX idx_sync_events_device_seq ON sync_events(device_id, sequence DESC);
      CREATE INDEX idx_sync_events_session ON sync_events(device_id, json_extract(event_data, '$.agent_type'), json_extract(event_data, '$.agent_session_id'), sequence DESC);
    `);
    legacyDb
      .prepare(
        `INSERT INTO registered_devices (device_id, public_key, owner_id, created_at, last_seen_at, revoked_at, last_sequence, last_heartbeat_at)
         VALUES (?, ?, ?, ?, ?, NULL, ?, NULL)`,
      )
      .run(
        dev.deviceId,
        dev.publicKey,
        "owner-legacy",
        "2026-11-18T11:00:00.000Z",
        "2026-11-18T12:02:00.000Z",
        3,
      );
    const insertLegacyEvent = legacyDb.prepare(
      `INSERT INTO sync_events (event_id, device_id, sequence, observed_at, received_at, event_data)
       VALUES (?, ?, ?, ?, ?, ?)`,
    );
    for (const evt of [legacyEvent1, legacyEvent2, legacyEvent3]) {
      insertLegacyEvent.run(
        evt.event_id,
        evt.device_id,
        evt.sequence,
        evt.observed_at,
        "2026-11-18T12:03:00.000Z",
        JSON.stringify(evt),
      );
    }

    const beforeIndexes = legacyDb
      .prepare("PRAGMA index_list(sync_events)")
      .all() as Array<{ name: string }>;
    assert.equal(
      beforeIndexes.some((idx) => idx.name === "idx_sync_events_observed_at"),
      false,
    );
    assert.equal(
      beforeIndexes.some((idx) => idx.name === "idx_sync_events_device_seq"),
      true,
    );
  } finally {
    legacyDb.close();
  }

  const upgraded = new SqliteGatewayStore(dbPath, {
    now: () => new Date("2026-11-18T12:05:00.000Z"),
  });
  try {
    const cols = upgraded
      .database()
      .prepare("PRAGMA table_info(sync_events)")
      .all() as Array<{ name: string }>;
    assert.equal(
      cols.some((c) => c.name === "agent_type"),
      true,
    );
    assert.equal(
      cols.some((c) => c.name === "agent_session_id"),
      true,
    );

    const afterIndexes = upgraded
      .database()
      .prepare("PRAGMA index_list(sync_events)")
      .all() as Array<{ name: string }>;
    assert.equal(
      afterIndexes.some((idx) => idx.name === "idx_sync_events_device_seq"),
      false,
    );
    assert.equal(
      afterIndexes.some((idx) => idx.name === "idx_sync_events_observed_at"),
      true,
    );
    assert.equal(
      afterIndexes.some((idx) => idx.name === "idx_sync_events_session"),
      true,
    );

    const observedIndexCols = upgraded
      .database()
      .prepare("PRAGMA index_info(idx_sync_events_observed_at)")
      .all() as Array<{ name: string }>;
    assert.deepEqual(
      observedIndexCols.map((col) => col.name),
      ["observed_at", "device_id", "sequence"],
    );

    const sessionIndexCols = upgraded
      .database()
      .prepare("PRAGMA index_info(idx_sync_events_session)")
      .all() as Array<{ name: string }>;
    assert.deepEqual(
      sessionIndexCols.map((col) => col.name),
      ["device_id", "agent_type", "agent_session_id", "sequence"],
    );
    const sessionIndexSql = upgraded
      .database()
      .prepare(
        "SELECT sql FROM sqlite_master WHERE type = 'index' AND name = 'idx_sync_events_session'",
      )
      .get() as { sql: string } | undefined;
    assert.ok(sessionIndexSql?.sql);
    assert.doesNotMatch(sessionIndexSql.sql, /json_extract/i);

    const backfilled = upgraded
      .database()
      .prepare(
        "SELECT sequence, agent_type, agent_session_id FROM sync_events ORDER BY sequence ASC",
      )
      .all() as Array<{
      sequence: number;
      agent_type: string | null;
      agent_session_id: string | null;
    }>;
    assert.deepEqual(
      backfilled.map((r) => ({
        sequence: Number(r.sequence),
        agent_type: r.agent_type,
        agent_session_id: r.agent_session_id,
      })),
      [
        {
          sequence: 1,
          agent_type: "codex",
          agent_session_id: "sess-legacy-1",
        },
        {
          sequence: 2,
          agent_type: "claude_code",
          agent_session_id: "sess-legacy-2",
        },
        {
          sequence: 3,
          agent_type: "codex",
          agent_session_id: "sess-legacy-1",
        },
      ],
    );

    const codexEvents = await upgraded.listSessionEvents("owner-legacy", {
      device_id: dev.deviceId,
      agent_type: "codex",
      agent_session_id: "sess-legacy-1",
      limit: 10,
    });
    assert.deepEqual(
      codexEvents.map((e) => e.sequence),
      [3, 1],
    );
    const claudeEvents = await upgraded.listSessionEvents("owner-legacy", {
      device_id: dev.deviceId,
      agent_type: "claude_code",
      agent_session_id: "sess-legacy-2",
      limit: 10,
    });
    assert.deepEqual(
      claudeEvents.map((e) => e.sequence),
      [2],
    );
  } finally {
    upgraded.close();
  }

  // Reopening an already-migrated DB must be idempotent: no index drop/rebuild, no column ALTER, no UPDATE sync_events scan, and 0 row rewrites.
  const reopenedDb = new DatabaseSync(dbPath);
  const executedSql: string[] = [];
  const origExec = reopenedDb.exec.bind(reopenedDb);
  reopenedDb.exec = ((sql: string) => {
    executedSql.push(sql);
    return origExec(sql);
  }) as typeof reopenedDb.exec;

  const reopened = new SqliteGatewayStore(reopenedDb, {
    now: () => new Date("2026-11-18T12:06:00.000Z"),
  });
  try {
    assert.equal(
      executedSql.some((sql) =>
        /DROP INDEX.*idx_sync_events_session/i.test(sql),
      ),
      false,
      "reopen must not drop and rebuild idx_sync_events_session",
    );
    assert.equal(
      executedSql.some((sql) =>
        /DROP INDEX.*idx_sync_events_device_seq/i.test(sql),
      ),
      false,
      "reopen must not re-run DROP INDEX idx_sync_events_device_seq",
    );
    assert.equal(
      executedSql.some((sql) => /ALTER TABLE sync_events/i.test(sql)),
      false,
      "reopen must not alter sync_events columns again",
    );
    assert.equal(
      executedSql.some((sql) => /\bUPDATE\s+sync_events\b/i.test(sql)),
      false,
      "reopen must not execute UPDATE sync_events backfill scan",
    );
    const totalChangesRow = reopenedDb
      .prepare("SELECT total_changes() AS changes")
      .get() as { changes: number };
    assert.equal(
      Number(totalChangesRow.changes),
      0,
      "reopen must not rewrite already-backfilled sync_events rows",
    );

    const codexAfterReopen = await reopened.listSessionEvents("owner-legacy", {
      device_id: dev.deviceId,
      agent_type: "codex",
      agent_session_id: "sess-legacy-1",
      limit: 10,
    });
    assert.deepEqual(
      codexAfterReopen.map((e) => e.sequence),
      [3, 1],
    );

    // Simulate an interrupted migration where columns exist and legacy idx_sync_events_device_seq
    // still exists with unbackfilled rows: reopening must still finish backfill and drop the legacy index.
    reopenedDb.exec(
      "CREATE INDEX idx_sync_events_device_seq ON sync_events(device_id, sequence DESC);",
    );
    reopenedDb.exec(
      "UPDATE sync_events SET agent_type = NULL, agent_session_id = NULL WHERE sequence = 2;",
    );
  } finally {
    reopened.close();
  }

  const resumed = new SqliteGatewayStore(dbPath, {
    now: () => new Date("2026-11-18T12:07:00.000Z"),
  });
  try {
    const indexesAfterResume = resumed
      .database()
      .prepare("PRAGMA index_list(sync_events)")
      .all() as Array<{ name: string }>;
    assert.equal(
      indexesAfterResume.some(
        (idx) => idx.name === "idx_sync_events_device_seq",
      ),
      false,
      "resumed migration must drop remaining idx_sync_events_device_seq",
    );
    const resumedRow = resumed
      .database()
      .prepare(
        "SELECT agent_type, agent_session_id FROM sync_events WHERE sequence = 2",
      )
      .get() as { agent_type: string | null; agent_session_id: string | null };
    assert.deepEqual(
      {
        agent_type: resumedRow.agent_type,
        agent_session_id: resumedRow.agent_session_id,
      },
      {
        agent_type: "claude_code",
        agent_session_id: "sess-legacy-2",
      },
    );
  } finally {
    resumed.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
