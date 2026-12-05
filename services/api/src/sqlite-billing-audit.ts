import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { isDeepStrictEqual } from "node:util";
import {
  AccountError,
  auditMetadata,
  entitlementsFor,
  isNewerSubscriptionEvent,
  subscriptionFromEvent,
  type AccountView,
  type AuditEvent,
  type AuditQuery,
  type AuditRecordInput,
  type BillingReference,
  type SubscriptionEvent,
  type SubscriptionEventResult,
  type SubscriptionPlan,
  type SubscriptionRecord,
  type SubscriptionStatus,
} from "./accounts.js";
import { runSqliteTransaction } from "./sqlite-account-helpers.js";
import {
  GatewayStoreError,
  type DeviceRegistrationResult,
  type RegisteredDevice,
} from "./store-types.js";

interface SqliteSubscriptionRow {
  user_id: string;
  plan: SubscriptionPlan;
  status: SubscriptionStatus;
  provider: string | null;
  provider_customer_id: string | null;
  provider_subscription_id: string | null;
  current_period_end: string | null;
  last_event_at: string | null;
  last_event_id: string | null;
}

export function readSqliteSubscription(
  db: DatabaseSync,
  userId: string,
): SubscriptionRecord {
  const row = db
    .prepare("SELECT * FROM agent_pulse_subscriptions WHERE user_id = ?")
    .get(userId) as SqliteSubscriptionRow | undefined;
  if (!row) {
    return { plan: "free", status: "active" };
  }
  return {
    plan: row.plan,
    status: row.status,
    ...(row.provider !== null ? { provider: row.provider } : {}),
    ...(row.provider_customer_id !== null
      ? { provider_customer_id: row.provider_customer_id }
      : {}),
    ...(row.provider_subscription_id !== null
      ? { provider_subscription_id: row.provider_subscription_id }
      : {}),
    ...(row.current_period_end !== null
      ? { current_period_end: row.current_period_end }
      : {}),
    ...(row.last_event_at !== null ? { last_event_at: row.last_event_at } : {}),
    ...(row.last_event_id !== null ? { last_event_id: row.last_event_id } : {}),
  };
}

export function upsertSqliteSubscription(
  db: DatabaseSync,
  userId: string,
  sub: Partial<SubscriptionRecord>,
  updatedAt: string,
): void {
  const current = readSqliteSubscription(db, userId);
  const merged: SubscriptionRecord = {
    ...current,
    ...sub,
  };
  db.prepare(
    `INSERT INTO agent_pulse_subscriptions (
       user_id, plan, status, provider, provider_customer_id,
       provider_subscription_id, current_period_end, last_event_at, last_event_id, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(user_id) DO UPDATE SET
       plan = excluded.plan,
       status = excluded.status,
       provider = excluded.provider,
       provider_customer_id = excluded.provider_customer_id,
       provider_subscription_id = excluded.provider_subscription_id,
       current_period_end = excluded.current_period_end,
       last_event_at = excluded.last_event_at,
       last_event_id = excluded.last_event_id,
       updated_at = excluded.updated_at`,
  ).run(
    userId,
    merged.plan,
    merged.status,
    merged.provider ?? null,
    merged.provider_customer_id ?? null,
    merged.provider_subscription_id ?? null,
    merged.current_period_end ?? null,
    merged.last_event_at ?? null,
    merged.last_event_id ?? null,
    updatedAt,
  );
}

export function readSqliteMaxDevicesIfUserExists(
  db: DatabaseSync,
  ownerId: string,
  now: Date,
): number | undefined {
  const table = db
    .prepare(
      "SELECT name FROM sqlite_master WHERE type='table' AND name='agent_pulse_users'",
    )
    .get() as { name: string } | undefined;
  if (!table) return undefined;
  const user = db
    .prepare("SELECT status FROM agent_pulse_users WHERE user_id = ?")
    .get(ownerId) as { status: string } | undefined;
  if (!user || user.status !== "active") return undefined;
  const subTable = db
    .prepare(
      "SELECT name FROM sqlite_master WHERE type='table' AND name='agent_pulse_subscriptions'",
    )
    .get() as { name: string } | undefined;
  const sub = subTable
    ? readSqliteSubscription(db, ownerId)
    : ({ plan: "free", status: "active" } as const);
  return entitlementsFor(sub, now).max_devices;
}

export function applySqliteSubscriptionEvent(
  db: DatabaseSync,
  event: SubscriptionEvent,
  nowIso: string,
  loadAccountView: (userId: string) => AccountView | undefined,
): SubscriptionEventResult {
  return runSqliteTransaction(db, () => {
    const existing = db
      .prepare(
        `SELECT event_id, user_id, provider, provider_customer_id,
                provider_subscription_id, plan, status, current_period_end,
                occurred_at, applied
         FROM agent_pulse_subscription_events
         WHERE event_id = ?`,
      )
      .get(event.event_id) as
      | {
          event_id: string;
          user_id: string;
          provider: string;
          provider_customer_id: string;
          provider_subscription_id: string;
          plan: SubscriptionPlan;
          status: SubscriptionStatus;
          current_period_end: string | null;
          occurred_at: string;
          applied: number;
        }
      | undefined;
    if (existing) {
      const storedEvent: SubscriptionEvent = {
        event_id: existing.event_id,
        user_id: existing.user_id,
        provider: existing.provider,
        provider_customer_id: existing.provider_customer_id,
        provider_subscription_id: existing.provider_subscription_id,
        plan: existing.plan,
        status: existing.status,
        ...(existing.current_period_end !== null
          ? { current_period_end: existing.current_period_end }
          : {}),
        occurred_at: existing.occurred_at,
      };
      if (!isDeepStrictEqual(storedEvent, event)) {
        throw new AccountError(
          "subscription_event_conflict",
          "event ID was reused with different data",
          409,
        );
      }
      const account = loadAccountView(event.user_id);
      if (!account) {
        throw new AccountError(
          "account_unavailable",
          "account unavailable",
          404,
        );
      }
      return { applied: Boolean(existing.applied), duplicate: true, account };
    }

    const user = db
      .prepare("SELECT status FROM agent_pulse_users WHERE user_id = ?")
      .get(event.user_id) as { status: string } | undefined;
    if (!user || user.status !== "active") {
      throw new AccountError("account_unavailable", "account unavailable", 404);
    }

    const current = readSqliteSubscription(db, event.user_id);
    const applied = isNewerSubscriptionEvent(current, event);
    if (applied) {
      const conflict = db
        .prepare(
          `SELECT user_id FROM agent_pulse_subscriptions
           WHERE provider = ? AND provider_subscription_id = ? AND user_id != ?
           LIMIT 1`,
        )
        .get(event.provider, event.provider_subscription_id, event.user_id) as
        { user_id: string } | undefined;
      if (conflict) {
        throw new AccountError(
          "subscription_event_conflict",
          "provider subscription is already linked to another account",
          409,
        );
      }
    }

    db.prepare(
      `INSERT INTO agent_pulse_subscription_events (
         event_id, user_id, provider, provider_customer_id,
         provider_subscription_id, plan, status, current_period_end,
         occurred_at, received_at, applied
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      event.event_id,
      event.user_id,
      event.provider,
      event.provider_customer_id,
      event.provider_subscription_id,
      event.plan,
      event.status,
      event.current_period_end ?? null,
      event.occurred_at,
      nowIso,
      applied ? 1 : 0,
    );

    if (applied) {
      upsertSqliteSubscription(
        db,
        event.user_id,
        subscriptionFromEvent(event),
        nowIso,
      );
      recordSqliteAuditEvent(
        db,
        {
          scope: "account",
          accountUserId: event.user_id,
          actorUserId: event.user_id,
          action: "subscription.updated",
          targetType: "subscription",
          targetId: event.event_id,
          metadata: {
            plan: event.plan,
            status: event.status,
            provider: event.provider,
          },
          createdAt: event.occurred_at,
        },
        nowIso,
      );
    }

    const account = loadAccountView(event.user_id);
    if (!account) {
      throw new AccountError("account_unavailable", "account unavailable", 404);
    }
    return { applied, duplicate: false, account };
  });
}

export function readSqliteBillingReference(
  db: DatabaseSync,
  userId: string,
): BillingReference | undefined {
  const sub = readSqliteSubscription(db, userId);
  if (!sub.provider || !sub.provider_customer_id) return undefined;
  return {
    provider: sub.provider,
    customer_id: sub.provider_customer_id,
    ...(sub.provider_subscription_id !== undefined
      ? { subscription_id: sub.provider_subscription_id }
      : {}),
  };
}

export function recordSqliteAuditEvent(
  db: DatabaseSync,
  input: AuditRecordInput,
  nowIso: string,
): boolean {
  if (
    (input.scope === "account" &&
      (input.accountUserId === undefined ||
        input.workspaceOwnerId !== undefined)) ||
    (input.scope === "workspace" &&
      (input.workspaceOwnerId === undefined ||
        input.accountUserId !== undefined)) ||
    (input.targetType === undefined) !== (input.targetId === undefined)
  ) {
    return false;
  }
  const hasUsersTable = db
    .prepare(
      "SELECT name FROM sqlite_master WHERE type='table' AND name='agent_pulse_users'",
    )
    .get();
  if (!hasUsersTable) return false;

  const ownerCheckId =
    input.scope === "account" ? input.accountUserId! : input.workspaceOwnerId!;
  const ownerRow = db
    .prepare("SELECT 1 FROM agent_pulse_users WHERE user_id = ? LIMIT 1")
    .get(ownerCheckId);
  if (!ownerRow) return false;

  if (input.actorUserId !== undefined) {
    const actorRow = db
      .prepare("SELECT 1 FROM agent_pulse_users WHERE user_id = ? LIMIT 1")
      .get(input.actorUserId);
    if (!actorRow) return false;
  }

  const createdAt = input.createdAt ?? nowIso;
  const cleanMeta = auditMetadata(input.metadata);
  db.prepare(
    `INSERT INTO agent_pulse_audit_events (
       event_id, scope, account_user_id, workspace_owner_id,
       actor_user_id, action, target_type, target_id, metadata, created_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    randomUUID(),
    input.scope,
    input.accountUserId ?? null,
    input.workspaceOwnerId ?? null,
    input.actorUserId ?? null,
    input.action,
    input.targetType ?? null,
    input.targetId ?? null,
    JSON.stringify(cleanMeta),
    createdAt,
  );
  return true;
}

export function listSqliteAuditEvents(
  db: DatabaseSync,
  input: AuditQuery,
): AuditEvent[] {
  if (
    input.scope === "workspace" &&
    input.actorUserId !== input.workspaceOwnerId
  ) {
    return [];
  }
  const rows = (
    input.scope === "account"
      ? db
          .prepare(
            `SELECT * FROM agent_pulse_audit_events
             WHERE scope = 'account' AND account_user_id = ?`,
          )
          .all(input.actorUserId)
      : db
          .prepare(
            `SELECT * FROM agent_pulse_audit_events
             WHERE scope = 'workspace' AND workspace_owner_id = ?`,
          )
          .all(input.workspaceOwnerId)
  ) as Array<{
    event_id: string;
    scope: "account" | "workspace";
    account_user_id: string | null;
    workspace_owner_id: string | null;
    actor_user_id: string | null;
    action: AuditEvent["action"];
    target_type: NonNullable<AuditEvent["target_type"]> | null;
    target_id: string | null;
    metadata: string;
    created_at: string;
  }>;

  const events: AuditEvent[] = rows
    .map((r) => {
      let parsedMeta: Record<string, string | number | boolean> = {};
      try {
        parsedMeta = auditMetadata(JSON.parse(r.metadata));
      } catch {
        parsedMeta = {};
      }
      return {
        event_id: r.event_id,
        scope: r.scope,
        ...(r.actor_user_id !== null ? { actor_user_id: r.actor_user_id } : {}),
        ...(r.workspace_owner_id !== null
          ? { workspace_owner_id: r.workspace_owner_id }
          : {}),
        action: r.action,
        ...(r.target_type !== null ? { target_type: r.target_type } : {}),
        ...(r.target_id !== null ? { target_id: r.target_id } : {}),
        metadata: parsedMeta,
        created_at: r.created_at,
      };
    })
    .sort(
      (a, b) =>
        b.created_at.localeCompare(a.created_at) ||
        b.event_id.localeCompare(a.event_id),
    );

  const cursorIndex =
    input.beforeEventId === undefined
      ? -1
      : events.findIndex((e) => e.event_id === input.beforeEventId);
  if (input.beforeEventId !== undefined && cursorIndex < 0) return [];
  const start = cursorIndex < 0 ? 0 : cursorIndex + 1;
  return events
    .slice(start, start + input.limit)
    .map((e) => ({ ...e, metadata: { ...e.metadata } }));
}

export function claimSqliteBindingCode(
  db: DatabaseSync,
  codeDigest: string,
  deviceId: string,
  publicKey: string,
  currentNow: Date,
  externalMaxDevices: number | undefined,
  getDevice: (id: string) => RegisteredDevice | undefined,
  registerSync: (
    ownerId: string,
    deviceId: string,
    publicKey: string,
    allowReactivate: boolean,
  ) => DeviceRegistrationResult,
): {
  result: DeviceRegistrationResult;
  audit?: {
    ownerId: string;
    issuedBy?: string | undefined;
    action: "device.registered" | "device.reactivated";
    createdAt: string;
  };
} {
  const binding = db
    .prepare("SELECT * FROM binding_codes WHERE code_digest = ?")
    .get(codeDigest) as
    | {
        code_digest: string;
        owner_id: string;
        expires_at: string;
        claimed_device_id: string | null;
        issued_by: string | null;
      }
    | undefined;

  if (!binding) {
    throw new GatewayStoreError(
      "invalid_binding_code",
      "binding code is invalid or expired",
    );
  }
  if (binding.claimed_device_id !== null) {
    if (binding.claimed_device_id !== deviceId) {
      throw new GatewayStoreError(
        "binding_code_used",
        "binding code has already been used",
      );
    }
    return {
      result: registerSync(binding.owner_id, deviceId, publicKey, false),
    };
  }
  if (Date.parse(binding.expires_at) <= currentNow.getTime()) {
    throw new GatewayStoreError(
      "invalid_binding_code",
      "binding code is invalid or expired",
    );
  }

  const existing = getDevice(deviceId);
  const needsSlot = existing === undefined || existing.revoked_at !== undefined;
  if (needsSlot) {
    const maxDevices =
      readSqliteMaxDevicesIfUserExists(db, binding.owner_id, currentNow) ??
      externalMaxDevices;
    if (maxDevices !== undefined) {
      const activeRow = db
        .prepare(
          "SELECT COUNT(*) as count FROM registered_devices WHERE owner_id = ? AND revoked_at IS NULL",
        )
        .get(binding.owner_id) as { count: number };
      if (Number(activeRow.count ?? 0) >= maxDevices) {
        throw new AccountError(
          "device_limit_reached",
          "subscription device limit reached",
          403,
        );
      }
    }
  }

  db.prepare(
    "UPDATE binding_codes SET claimed_device_id = ? WHERE code_digest = ?",
  ).run(deviceId, codeDigest);

  const wasRevoked = existing?.revoked_at !== undefined;
  const result = registerSync(binding.owner_id, deviceId, publicKey, true);
  return {
    result,
    ...(result.created || wasRevoked
      ? {
          audit: {
            ownerId: binding.owner_id,
            issuedBy: binding.issued_by ?? undefined,
            action: result.created
              ? ("device.registered" as const)
              : ("device.reactivated" as const),
            createdAt: currentNow.toISOString(),
          },
        }
      : {}),
  };
}
