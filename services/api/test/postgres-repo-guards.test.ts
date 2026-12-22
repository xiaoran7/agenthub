import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { PostgresAccountAuthRepo } from "../src/postgres/pg-account-auth.js";
import { PostgresBillingAuditPushRepo } from "../src/postgres/pg-billing-audit-push.js";
import { PostgresSyncReadRepo } from "../src/postgres/pg-sync-read.js";
import { PostgresWorkspacesRepo } from "../src/postgres/pg-workspaces.js";

type RecordedQuery = { text: string; values: unknown[] };

function makeMockSql(
  handler: (text: string, values: unknown[]) => unknown[] | Promise<unknown[]>,
) {
  const queries: RecordedQuery[] = [];
  const fn = ((strings: TemplateStringsArray, ...values: unknown[]) => {
    const text = strings.join("?").replace(/\s+/g, " ").trim();
    queries.push({ text, values });
    return Promise.resolve(handler(text, values));
  }) as unknown as {
    (strings: TemplateStringsArray, ...values: unknown[]): Promise<unknown[]>;
    begin<T>(cb: (sql: unknown) => Promise<T>): Promise<T>;
    json(v: unknown): unknown;
  };
  fn.json = (v: unknown) => v;
  fn.begin = async <T>(cb: (sql: unknown) => Promise<T>): Promise<T> => cb(fn);
  return { sql: fn as never, queries };
}

test("Postgres repo guards validate UUIDs/actors, prune login limits at 24h, sanitize OAuth names & retry 23505, and cascade push on member removal", async () => {
  const validOwner = randomUUID();
  const missingActor = randomUUID();
  const auditMock = makeMockSql((text, values) => {
    if (text.includes("SELECT 1 FROM agent_pulse_users")) {
      return values[0] === validOwner ? [{ "?column?": 1 }] : [];
    }
    return [];
  });
  const auditRepo = new PostgresBillingAuditPushRepo(auditMock.sql);
  assert.equal(
    await auditRepo.recordAuditEvent({
      scope: "workspace",
      workspaceOwnerId: "not-a-uuid",
      action: "device.revoked",
      metadata: {},
    }),
    false,
  );
  assert.equal(auditMock.queries.length, 0);
  assert.equal(
    await auditRepo.recordAuditEvent({
      scope: "workspace",
      workspaceOwnerId: validOwner,
      actorUserId: "bad-actor",
      action: "device.revoked",
      metadata: {},
    }),
    false,
  );
  assert.equal(
    await auditRepo.recordAuditEvent({
      scope: "workspace",
      workspaceOwnerId: validOwner,
      actorUserId: missingActor,
      action: "device.revoked",
      metadata: {},
    }),
    false,
  );

  const pruneMock = makeMockSql(() => []);
  const syncRead = new PostgresSyncReadRepo(pruneMock.sql);
  await syncRead.pruneExpiredData("2026-11-25T12:00:00.000Z", 90);
  const loginPrune = pruneMock.queries.find((q) =>
    q.text.includes("DELETE FROM agent_pulse_login_limits"),
  );
  assert.ok(loginPrune);
  assert.equal(loginPrune.values[1], "2026-11-24T12:00:00.000Z");

  let attemptCount = 0;
  const existingUserId = randomUUID();
  const oauthMock = makeMockSql((text, values) => {
    if (text.includes("WHERE oauth_provider = ? AND oauth_sub = ?")) {
      attemptCount += 1;
      if (attemptCount === 1) return [];
      return [
        {
          user_id: existingUserId,
          email: "oauth@example.com",
          display_name: "A".repeat(80),
          password_hash: "x",
          status: "active",
          email_verified_at: "2026-11-25T12:00:00.000Z",
          oauth_provider: "github",
          oauth_sub: "sub-1",
          created_at: "2026-11-25T12:00:00.000Z",
        },
      ];
    }
    if (text.includes("INSERT INTO agent_pulse_users")) {
      const insertedName = String(values[3]);
      assert.ok(
        insertedName.length <= 80 &&
          !/[\u0000-\u001f\u007f]/.test(insertedName),
      );
      throw { code: "23505", constraint_name: "agent_pulse_users_oauth_idx" };
    }
    if (text.includes("INNER JOIN agent_pulse_subscriptions")) {
      return [
        {
          user_id: existingUserId,
          email: "oauth@example.com",
          display_name: "A".repeat(80),
          password_hash: "x",
          status: "active",
          email_verified_at: "2026-11-25T12:00:00.000Z",
          created_at: "2026-11-25T12:00:00.000Z",
          plan: "free",
          subscription_status: "active",
        },
      ];
    }
    return [];
  });
  const authRepo = new PostgresAccountAuthRepo(oauthMock.sql);
  const oauthView = await authRepo.upsertOAuthAccount({
    provider: "github",
    sub: "sub-1",
    email: "oauth@example.com",
    displayName: "\x00" + "A".repeat(120) + "\n",
    emailVerified: true,
    now: "2026-11-25T12:00:00.000Z",
  });
  assert.equal(oauthView.user.user_id, existingUserId);
  assert.equal(attemptCount, 2);

  const wsOwner = randomUUID();
  const wsMember = randomUUID();
  const wsMock = makeMockSql((text) => {
    if (
      text.startsWith("SELECT") &&
      text.includes("agent_pulse_workspace_members")
    ) {
      return [{ actor_role: "owner", target_role: "member" }];
    }
    return [];
  });
  const wsRepo = new PostgresWorkspacesRepo(wsMock.sql);
  assert.equal(
    await wsRepo.updateWorkspaceMember({
      actorUserId: wsOwner,
      workspaceOwnerId: wsOwner,
      memberUserId: wsMember,
      remove: true,
      updatedAt: "2026-11-25T12:00:00.000Z",
    }),
    true,
  );
  const pushDelete = wsMock.queries.find((q) =>
    q.text.includes("DELETE FROM agent_platform_push_subscriptions"),
  );
  assert.ok(pushDelete);
  assert.deepEqual(pushDelete.values, [wsOwner, wsMember]);
});
