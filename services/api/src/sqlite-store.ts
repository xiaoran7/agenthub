import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync, type StatementSync } from "node:sqlite";
import { isDeepStrictEqual } from "node:util";
import type {
  ActivityStatus,
  AuthSyncBatch,
  DeviceHeartbeat,
  SyncBatch,
  SyncEvent,
} from "@agent-pulse/contracts";
import type { PushSubscription } from "./push.js";
import {
  cachedSqliteStmt,
  deleteSqlitePushSubscription,
  deleteSqlitePushSubscriptionsForSubscriber,
  initSqliteGatewayTables,
  listSqliteAuth,
  listSqliteDevices,
  listSqlitePushSubscriptions,
  listSqliteSessionEvents,
  listSqliteSessions,
  pruneSqliteExpiredData,
  recordSqliteHeartbeat,
  runSqliteGatewayTransaction,
  saveSqlitePushSubscription,
} from "./sqlite-store-helpers.js";
import type { AuditRecordInput } from "./accounts.js";
import { claimSqliteBindingCode } from "./sqlite-billing-audit.js";
import {
  bestSessionEvents,
  isBatchTimestampFresh,
  sessionKey,
  sessionStatusChange,
  shouldReplaceSnapshot,
} from "./store-schemas.js";
import {
  GatewayStoreError,
  type AuthFilters,
  type AuthIngestResult,
  type DeviceRegistrationResult,
  type DeviceView,
  type GatewayStore,
  type HeartbeatResult,
  type IngestResult,
  type RegisteredDevice,
  type SessionEventFilters,
  type SessionFilters,
  type SessionStatusChange,
  type StoredAuthSnapshot,
  type StoredPushSubscription,
  type StoredSession,
} from "./store.js";
import type { AccountStore } from "./accounts.js";

export class SqliteGatewayStore implements GatewayStore {
  private db: DatabaseSync;
  private now: () => Date;
  private closed = false;
  private getDeviceStmt: StatementSync | undefined;
  private auditRecorder:
    | (Pick<AccountStore, "recordAuditEvent"> &
        Partial<Pick<AccountStore, "accountView">>)
    | undefined;

  constructor(
    pathOrDb: string | DatabaseSync,
    options: { now?: () => Date } = {},
  ) {
    if (typeof pathOrDb === "string") {
      const dir = dirname(pathOrDb);
      if (dir && dir !== "." && dir !== "") {
        mkdirSync(dir, { recursive: true });
      }
      this.db = new DatabaseSync(pathOrDb);
    } else {
      this.db = pathOrDb;
    }
    this.now = options.now ?? (() => new Date());
    this.initTables();
  }

  database(): DatabaseSync {
    return this.db;
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    try {
      this.db.close();
    } catch {
      // Shared DatabaseSync may already have been closed.
    }
  }

  private transaction<T>(work: () => T): T {
    return runSqliteGatewayTransaction(this.db, work);
  }

  private initTables(): void {
    initSqliteGatewayTables(this.db);
  }

  setAuditRecorder(
    recorder: Pick<AccountStore, "recordAuditEvent"> &
      Partial<Pick<AccountStore, "accountView">>,
  ): void {
    this.auditRecorder = recorder;
  }

  private async recordWorkspaceAudit(
    input: Omit<AuditRecordInput, "scope">,
  ): Promise<void> {
    await this.auditRecorder?.recordAuditEvent({
      ...input,
      scope: "workspace",
    });
  }

  private getRegisteredDeviceSync(
    deviceId: string,
  ): RegisteredDevice | undefined {
    this.getDeviceStmt ??= this.db.prepare(
      "SELECT * FROM registered_devices WHERE device_id = ?",
    );
    const row = this.getDeviceStmt.get(deviceId) as
      | {
          device_id: string;
          public_key: string;
          owner_id: string;
          created_at: string;
          last_seen_at: string;
          revoked_at: string | null;
        }
      | undefined;
    if (!row) return undefined;
    return {
      device_id: row.device_id,
      public_key: row.public_key,
      owner_id: row.owner_id,
      created_at: row.created_at,
      last_seen_at: row.last_seen_at,
      ...(row.revoked_at ? { revoked_at: row.revoked_at } : {}),
    };
  }

  async getRegisteredDevice(
    deviceId: string,
  ): Promise<RegisteredDevice | undefined> {
    return this.getRegisteredDeviceSync(deviceId);
  }

  async getRegisteredDevices(
    deviceIds: readonly string[],
  ): Promise<Map<string, RegisteredDevice>> {
    const map = new Map<string, RegisteredDevice>();
    if (deviceIds.length === 0) return map;
    const placeholders = deviceIds.map(() => "?").join(",");
    const rows = this.db
      .prepare(
        `SELECT * FROM registered_devices WHERE device_id IN (${placeholders})`,
      )
      .all(...deviceIds) as Array<{
      device_id: string;
      public_key: string;
      owner_id: string;
      created_at: string;
      last_seen_at: string;
      revoked_at: string | null;
    }>;
    for (const row of rows) {
      map.set(row.device_id, {
        device_id: row.device_id,
        public_key: row.public_key,
        owner_id: row.owner_id,
        created_at: row.created_at,
        last_seen_at: row.last_seen_at,
        ...(row.revoked_at ? { revoked_at: row.revoked_at } : {}),
      });
    }
    return map;
  }

  async createBindingCode(
    ownerId: string,
    codeDigest: string,
    expiresAt: string,
    actorUserId?: string,
  ): Promise<void> {
    const nowIso = this.now().toISOString();
    this.db
      .prepare(
        "DELETE FROM binding_codes WHERE expires_at <= ? AND claimed_device_id IS NULL",
      )
      .run(nowIso);

    const existing = this.db
      .prepare("SELECT 1 FROM binding_codes WHERE code_digest = ?")
      .get(codeDigest);
    if (existing) {
      throw new GatewayStoreError(
        "binding_code_conflict",
        "binding code already exists",
      );
    }

    this.db
      .prepare(
        "INSERT INTO binding_codes (code_digest, owner_id, expires_at, issued_by) VALUES (?, ?, ?, ?)",
      )
      .run(codeDigest, ownerId, expiresAt, actorUserId ?? null);
    await this.recordWorkspaceAudit({
      workspaceOwnerId: ownerId,
      actorUserId,
      action: "device.binding_created",
      metadata: {},
      createdAt: nowIso,
    });
  }

  async registerDeviceWithBindingCode(
    codeDigest: string,
    deviceId: string,
    publicKey: string,
  ): Promise<DeviceRegistrationResult> {
    const preBinding = this.db
      .prepare(
        "SELECT owner_id, claimed_device_id FROM binding_codes WHERE code_digest = ?",
      )
      .get(codeDigest) as
      { owner_id: string; claimed_device_id: string | null } | undefined;
    let externalMaxDevices: number | undefined;
    if (
      preBinding &&
      preBinding.claimed_device_id === null &&
      this.auditRecorder?.accountView !== undefined
    ) {
      const account = await this.auditRecorder.accountView(preBinding.owner_id);
      if (account !== undefined) {
        externalMaxDevices = account.entitlements.max_devices;
      }
    }

    const { result, audit } = this.transaction(() =>
      claimSqliteBindingCode(
        this.db,
        codeDigest,
        deviceId,
        publicKey,
        this.now(),
        externalMaxDevices,
        (id) => this.getRegisteredDeviceSync(id),
        (owner, devId, pub, reactivate) =>
          this.registerDeviceSync(owner, devId, pub, reactivate),
      ),
    );

    if (audit !== undefined) {
      await this.recordWorkspaceAudit({
        workspaceOwnerId: audit.ownerId,
        actorUserId: audit.issuedBy,
        action: audit.action,
        targetType: "device",
        targetId: deviceId,
        metadata: {},
        createdAt: audit.createdAt,
      });
    }
    return result;
  }

  async revokeDevice(
    ownerId: string,
    deviceId: string,
    actorUserId?: string,
  ): Promise<boolean> {
    const device = await this.getRegisteredDevice(deviceId);
    if (
      !device ||
      device.owner_id !== ownerId ||
      device.revoked_at !== undefined
    ) {
      return false;
    }
    const nowIso = this.now().toISOString();
    this.db
      .prepare(
        "UPDATE registered_devices SET revoked_at = ? WHERE device_id = ?",
      )
      .run(nowIso, deviceId);
    await this.recordWorkspaceAudit({
      workspaceOwnerId: ownerId,
      actorUserId,
      action: "device.revoked",
      targetType: "device",
      targetId: deviceId,
      metadata: {},
      createdAt: nowIso,
    });
    return true;
  }

  async savePushSubscription(
    ownerId: string,
    subscription: PushSubscription,
    subscriberUserId?: string,
  ): Promise<void> {
    saveSqlitePushSubscription(
      this.db,
      ownerId,
      subscription,
      subscriberUserId,
    );
  }

  async deletePushSubscription(
    ownerId: string,
    endpoint: string,
    subscriberUserId?: string,
  ): Promise<void> {
    deleteSqlitePushSubscription(this.db, ownerId, endpoint, subscriberUserId);
  }

  async deletePushSubscriptionsForSubscriber(
    ownerId: string,
    subscriberUserId: string,
  ): Promise<void> {
    deleteSqlitePushSubscriptionsForSubscriber(
      this.db,
      ownerId,
      subscriberUserId,
    );
  }

  async listPushSubscriptions(
    ownerId: string,
    subscriberUserId?: string,
  ): Promise<StoredPushSubscription[]> {
    return listSqlitePushSubscriptions(this.db, ownerId, subscriberUserId);
  }

  async countActiveDevices(ownerId: string): Promise<number> {
    const row = this.db
      .prepare(
        "SELECT COUNT(*) as count FROM registered_devices WHERE owner_id = ? AND revoked_at IS NULL",
      )
      .get(ownerId) as { count: number };
    return row.count;
  }

  async countPendingBindingCodes(
    ownerId: string,
    nowIso: string,
  ): Promise<number> {
    const row = this.db
      .prepare(
        "SELECT COUNT(*) as count FROM binding_codes WHERE owner_id = ? AND claimed_device_id IS NULL AND expires_at > ?",
      )
      .get(ownerId, nowIso) as { count: number };
    return Number(row.count ?? 0);
  }

  async pruneExpiredData(nowIso: string, historyDays = 90): Promise<void> {
    pruneSqliteExpiredData(this.db, nowIso, historyDays);
  }

  private registerDeviceSync(
    ownerId: string,
    deviceId: string,
    publicKey: string,
    allowReactivate = false,
  ): DeviceRegistrationResult {
    const existing = this.getRegisteredDeviceSync(deviceId);
    if (existing !== undefined) {
      if (existing.public_key !== publicKey || existing.owner_id !== ownerId) {
        throw new GatewayStoreError(
          "device_conflict",
          "device is already registered with different credentials",
        );
      }
      if (existing.revoked_at !== undefined) {
        if (!allowReactivate) {
          throw new GatewayStoreError("device_revoked", "device is revoked");
        }
        this.db
          .prepare(
            "UPDATE registered_devices SET revoked_at = NULL, last_seen_at = ? WHERE device_id = ?",
          )
          .run(this.now().toISOString(), deviceId);
        delete existing.revoked_at;
      }
      return { device: existing, created: false };
    }
    const nowIso = this.now().toISOString();
    const device: RegisteredDevice = {
      device_id: deviceId,
      public_key: publicKey,
      owner_id: ownerId,
      created_at: nowIso,
      last_seen_at: nowIso,
    };
    this.db
      .prepare(
        "INSERT INTO registered_devices (device_id, public_key, owner_id, created_at, last_seen_at) VALUES (?, ?, ?, ?, ?)",
      )
      .run(deviceId, publicKey, ownerId, nowIso, nowIso);
    return { device, created: true };
  }

  async registerDevice(
    ownerId: string,
    deviceId: string,
    publicKey: string,
    actorUserId?: string,
    allowReactivate = false,
  ): Promise<DeviceRegistrationResult> {
    const existing = this.getRegisteredDeviceSync(deviceId);
    const wasRevoked = existing?.revoked_at !== undefined;
    const res = this.transaction(() =>
      this.registerDeviceSync(ownerId, deviceId, publicKey, allowReactivate),
    );
    if (res.created || (allowReactivate && wasRevoked)) {
      await this.recordWorkspaceAudit({
        workspaceOwnerId: ownerId,
        actorUserId,
        action: res.created ? "device.registered" : "device.reactivated",
        targetType: "device",
        targetId: deviceId,
        metadata: {},
        createdAt: this.now().toISOString(),
      });
    }
    return res;
  }

  async ingestBatch(batch: SyncBatch): Promise<IngestResult> {
    return this.transaction(() => {
      const device = cachedSqliteStmt(
        this.db,
        "SELECT device_id, public_key, owner_id, revoked_at, last_sequence FROM registered_devices WHERE device_id = ?",
      ).get(batch.device_id) as
        | {
            device_id: string;
            public_key: string;
            owner_id: string;
            revoked_at: string | null;
            last_sequence: number;
          }
        | undefined;
      if (!device) {
        throw new GatewayStoreError(
          "device_not_registered",
          "device is not registered",
        );
      }
      if (device.revoked_at !== null) {
        throw new GatewayStoreError("device_revoked", "device is revoked");
      }
      if (device.public_key !== batch.public_key) {
        throw new GatewayStoreError(
          "device_key_mismatch",
          "sync batch public key does not match registered device",
        );
      }

      const newEvents: SyncEvent[] = [];
      if (batch.events.length > 0) {
        const eventIds: string[] = [];
        let minSeq = batch.first_sequence;
        let maxSeq = batch.last_sequence;
        for (const event of batch.events) {
          eventIds.push(event.event_id);
          if (event.sequence < minSeq) minSeq = event.sequence;
          if (event.sequence > maxSeq) maxSeq = event.sequence;
        }
        const existingRows = cachedSqliteStmt(
          this.db,
          `SELECT event_id, device_id, sequence, event_data
           FROM sync_events
           WHERE event_id IN (SELECT value FROM json_each(?))
              OR (device_id = ? AND sequence BETWEEN ? AND ?)`,
        ).all(
          JSON.stringify(eventIds),
          batch.device_id,
          minSeq,
          maxSeq,
        ) as Array<{
          event_id: string;
          device_id: string;
          sequence: number;
          event_data: string;
        }>;
        const byId = new Map<
          string,
          { event_id: string; event_data: string }
        >();
        const bySeq = new Map<number, { event_id: string }>();
        for (const row of existingRows) {
          byId.set(row.event_id, row);
          if (row.device_id === batch.device_id) {
            bySeq.set(row.sequence, row);
          }
        }
        for (const event of batch.events) {
          const existingById = byId.get(event.event_id);
          if (existingById !== undefined) {
            if (
              !isDeepStrictEqual(JSON.parse(existingById.event_data), event)
            ) {
              throw new GatewayStoreError(
                "event_conflict",
                "event_id was reused for different content",
              );
            }
            continue;
          }
          const existingBySeq = bySeq.get(event.sequence);
          if (
            existingBySeq !== undefined &&
            existingBySeq.event_id !== event.event_id
          ) {
            throw new GatewayStoreError(
              "sequence_conflict",
              "device sequence was reused by another event",
            );
          }
          newEvents.push(event);
        }
      }
      if (
        newEvents.length > 0 &&
        newEvents[0]!.sequence !== device.last_sequence + 1
      ) {
        throw new GatewayStoreError(
          "sequence_gap",
          "new events do not continue the stored device sequence",
        );
      }

      const receivedAtDate = this.now();
      const receivedAt = receivedAtDate.toISOString();
      let nextSeq = device.last_sequence;
      const changes: SessionStatusChange[] = [];

      if (newEvents.length > 0) {
        const snapshotEvents = bestSessionEvents(newEvents);
        const sessionIds = [
          ...new Set(snapshotEvents.map((event) => event.agent_session_id)),
        ];
        const existingSessionRows = cachedSqliteStmt(
          this.db,
          `SELECT agent_type, agent_session_id, observed_at, confidence, sequence, activity_status
           FROM sync_sessions
           WHERE device_id = ?
             AND agent_session_id IN (SELECT value FROM json_each(?))`,
        ).all(batch.device_id, JSON.stringify(sessionIds)) as Array<{
          agent_type: string;
          agent_session_id: string;
          observed_at: string;
          confidence: SyncEvent["confidence"];
          sequence: number;
          activity_status: ActivityStatus;
        }>;
        const existingSessions = new Map<
          string,
          {
            observed_at: string;
            confidence: SyncEvent["confidence"];
            sequence: number;
            activity_status: ActivityStatus;
          }
        >();
        for (const row of existingSessionRows) {
          existingSessions.set(
            `${batch.device_id}:${row.agent_type}:${row.agent_session_id}`,
            row,
          );
        }

        const insertEvent = cachedSqliteStmt(
          this.db,
          "INSERT INTO sync_events (event_id, device_id, sequence, observed_at, received_at, event_data) VALUES (?, ?, ?, ?, ?, ?)",
        );
        const serializedWinners = new Map<
          SyncEvent,
          { rawEvent: string; observedAtUtc: string }
        >();
        const winnerSet = new Set<SyncEvent>(snapshotEvents);
        for (const event of newEvents) {
          const rawEvent = JSON.stringify(event);
          const observedAtUtc = new Date(
            Date.parse(event.observed_at),
          ).toISOString();
          insertEvent.run(
            event.event_id,
            event.device_id,
            event.sequence,
            observedAtUtc,
            receivedAt,
            rawEvent,
          );
          if (event.sequence > nextSeq) nextSeq = event.sequence;
          if (winnerSet.has(event)) {
            serializedWinners.set(event, { rawEvent, observedAtUtc });
          }
        }

        const upsertSession = cachedSqliteStmt(
          this.db,
          `INSERT INTO sync_sessions (device_id, agent_type, agent_session_id, observed_at, received_at, sequence, confidence, presence, activity_status, event_data)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(device_id, agent_type, agent_session_id) DO UPDATE SET
             observed_at = excluded.observed_at,
             received_at = excluded.received_at,
             sequence = excluded.sequence,
             confidence = excluded.confidence,
             presence = excluded.presence,
             activity_status = excluded.activity_status,
             event_data = excluded.event_data`,
        );
        for (const event of snapshotEvents) {
          const key = sessionKey(event);
          const existing = existingSessions.get(key);
          if (
            existing === undefined ||
            shouldReplaceSnapshot(existing, event)
          ) {
            const serialized = serializedWinners.get(event)!;
            upsertSession.run(
              event.device_id,
              event.agent_type,
              event.agent_session_id,
              serialized.observedAtUtc,
              receivedAt,
              event.sequence,
              event.confidence,
              event.payload.state.presence,
              event.payload.state.activity_status,
              serialized.rawEvent,
            );
            const previous = existing?.activity_status;
            if (previous !== event.payload.state.activity_status) {
              changes.push(sessionStatusChange(event, previous));
            }
          }
        }
      }

      if (
        newEvents.length > 0 ||
        isBatchTimestampFresh(batch.created_at, receivedAtDate.getTime())
      ) {
        cachedSqliteStmt(
          this.db,
          "UPDATE registered_devices SET last_seen_at = ?, last_sequence = ? WHERE device_id = ?",
        ).run(receivedAt, nextSeq, batch.device_id);
      }

      return { accepted: newEvents.length, owner_id: device.owner_id, changes };
    });
  }

  async ingestAuthBatch(batch: AuthSyncBatch): Promise<AuthIngestResult> {
    return this.transaction(() => {
      const device = this.db
        .prepare(
          "SELECT owner_id, public_key, revoked_at FROM registered_devices WHERE device_id = ?",
        )
        .get(batch.device_id) as
        | { owner_id: string; public_key: string; revoked_at: string | null }
        | undefined;
      if (!device) {
        throw new GatewayStoreError(
          "device_not_registered",
          "device is not registered",
        );
      }
      if (device.revoked_at !== null) {
        throw new GatewayStoreError("device_revoked", "device is revoked");
      }
      if (device.public_key !== batch.public_key) {
        throw new GatewayStoreError(
          "device_key_mismatch",
          "auth batch public key does not match registered device",
        );
      }
      const receivedAtDate = this.now();
      const receivedAt = receivedAtDate.toISOString();
      const accepted: StoredAuthSnapshot[] = [];
      let acceptedCount = 0;
      const getSnap = this.db.prepare(
        "SELECT checked_at, received_at, snapshot_data FROM auth_snapshots WHERE device_id = ? AND provider = ?",
      );
      const upsertSnap = this.db.prepare(
        `INSERT INTO auth_snapshots (device_id, provider, checked_at, received_at, snapshot_data)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(device_id, provider) DO UPDATE SET
           checked_at = excluded.checked_at,
           received_at = excluded.received_at,
           snapshot_data = excluded.snapshot_data`,
      );
      for (const snapshot of batch.snapshots) {
        const existingRow = getSnap.get(batch.device_id, snapshot.provider) as
          | { checked_at: string; received_at: string; snapshot_data: string }
          | undefined;
        if (existingRow) {
          const parsedExisting = JSON.parse(existingRow.snapshot_data);
          const existingChecked = Date.parse(existingRow.checked_at);
          const incomingChecked = Date.parse(snapshot.checked_at);
          if (
            existingChecked > incomingChecked ||
            (existingChecked === incomingChecked &&
              isDeepStrictEqual(parsedExisting, snapshot))
          ) {
            accepted.push({
              ...parsedExisting,
              device_id: batch.device_id,
              received_at: existingRow.received_at,
            });
            continue;
          }
        }
        const checkedAtUtc = new Date(
          Date.parse(snapshot.checked_at),
        ).toISOString();
        upsertSnap.run(
          batch.device_id,
          snapshot.provider,
          checkedAtUtc,
          receivedAt,
          JSON.stringify(snapshot),
        );
        accepted.push({
          ...snapshot,
          device_id: batch.device_id,
          received_at: receivedAt,
        });
        acceptedCount += 1;
      }
      if (
        acceptedCount > 0 ||
        isBatchTimestampFresh(batch.checked_at, receivedAtDate.getTime())
      ) {
        this.db
          .prepare(
            "UPDATE registered_devices SET last_seen_at = ? WHERE device_id = ?",
          )
          .run(receivedAt, batch.device_id);
      }
      return {
        accepted: acceptedCount,
        owner_id: device.owner_id,
        snapshots: accepted,
      };
    });
  }

  async recordHeartbeat(
    heartbeat: DeviceHeartbeat,
    receivedAt: string,
  ): Promise<HeartbeatResult> {
    return recordSqliteHeartbeat(this.db, heartbeat, receivedAt);
  }

  async listDevices(ownerId: string): Promise<DeviceView[]> {
    return listSqliteDevices(this.db, ownerId, this.now().getTime());
  }

  async listSessions(
    ownerId: string,
    filters: SessionFilters,
  ): Promise<StoredSession[]> {
    return listSqliteSessions(this.db, ownerId, filters);
  }

  async listSessionEvents(
    ownerId: string,
    filters: SessionEventFilters,
  ): Promise<StoredSession[]> {
    const device = await this.getRegisteredDevice(filters.device_id);
    return listSqliteSessionEvents(this.db, ownerId, device, filters);
  }

  async listAuth(
    ownerId: string,
    filters: AuthFilters,
  ): Promise<StoredAuthSnapshot[]> {
    return listSqliteAuth(this.db, ownerId, filters);
  }
}
