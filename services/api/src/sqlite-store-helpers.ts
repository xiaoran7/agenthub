import type { DatabaseSync, StatementSync } from "node:sqlite";
import { isDeepStrictEqual } from "node:util";
import type {
  ActivityStatus,
  DeviceHeartbeat,
  SyncBatch,
  SyncEvent,
} from "@agent-pulse/contracts";
import type { PushSubscription } from "./push.js";
import {
  bestSessionEvents,
  isBatchTimestampFresh,
  sessionStatusChange,
  shouldReplaceSnapshot,
  SQLITE_GATEWAY_SCHEMA,
} from "./store-schemas.js";
import {
  GatewayStoreError,
  type AuthFilters,
  type DeviceView,
  type HeartbeatResult,
  type IngestResult,
  type RegisteredDevice,
  type SessionEventFilters,
  type SessionFilters,
  type SessionStatusChange,
  type StoredAuthSnapshot,
  type StoredPushSubscription,
  type StoredSession,
} from "./store-types.js";

const STMT_CACHE = new WeakMap<DatabaseSync, Map<string, StatementSync>>();

export function cachedSqliteStmt(db: DatabaseSync, sql: string): StatementSync {
  let map = STMT_CACHE.get(db);
  if (map === undefined) {
    map = new Map();
    STMT_CACHE.set(db, map);
  }
  let stmt = map.get(sql);
  if (stmt === undefined) {
    stmt = db.prepare(sql);
    map.set(sql, stmt);
  }
  return stmt;
}

export function runSqliteGatewayTransaction<T>(
  db: DatabaseSync,
  work: () => T,
): T {
  db.exec("BEGIN IMMEDIATE");
  try {
    const res = work();
    db.exec("COMMIT");
    return res;
  } catch (error) {
    try {
      db.exec("ROLLBACK");
    } catch {
      // Ignore rollback errors if SQLite already rolled back the transaction.
    }
    throw error;
  }
}

export function initSqliteGatewayTables(db: DatabaseSync): void {
  db.exec(SQLITE_GATEWAY_SCHEMA);
  const deviceCols = db
    .prepare("PRAGMA table_info(registered_devices)")
    .all() as Array<{ name: string }>;
  if (!deviceCols.some((c) => c.name === "last_sequence")) {
    db.exec(
      "ALTER TABLE registered_devices ADD COLUMN last_sequence INTEGER NOT NULL DEFAULT 0",
    );
  }
  if (!deviceCols.some((c) => c.name === "last_heartbeat_at")) {
    db.exec("ALTER TABLE registered_devices ADD COLUMN last_heartbeat_at TEXT");
  }
  const pushCols = db
    .prepare("PRAGMA table_info(push_subscriptions)")
    .all() as Array<{ name: string }>;
  if (!pushCols.some((c) => c.name === "subscriber_user_id")) {
    db.exec(
      "ALTER TABLE push_subscriptions ADD COLUMN subscriber_user_id TEXT",
    );
  }
  db.exec(
    "CREATE INDEX IF NOT EXISTS idx_push_owner_subscriber ON push_subscriptions(owner_id, subscriber_user_id);",
  );
  const syncEventCols = db
    .prepare("PRAGMA table_info(sync_events)")
    .all() as Array<{ name: string }>;
  let addedSessionCols = false;
  if (!syncEventCols.some((c) => c.name === "agent_type")) {
    db.exec("ALTER TABLE sync_events ADD COLUMN agent_type TEXT");
    addedSessionCols = true;
  }
  if (!syncEventCols.some((c) => c.name === "agent_session_id")) {
    db.exec("ALTER TABLE sync_events ADD COLUMN agent_session_id TEXT");
    addedSessionCols = true;
  }
  const syncEventIndexes = db
    .prepare(
      "SELECT name, sql FROM sqlite_master WHERE type = 'index' AND name IN ('idx_sync_events_session', 'idx_sync_events_device_seq')",
    )
    .all() as Array<{ name: string; sql: string | null }>;
  const sessionIndex = syncEventIndexes.find(
    (idx) => idx.name === "idx_sync_events_session",
  );
  const hasLegacyDeviceSeqIndex = syncEventIndexes.some(
    (idx) => idx.name === "idx_sync_events_device_seq",
  );
  const hasLegacySessionIndex =
    sessionIndex?.sql != null && /json_extract/i.test(sessionIndex.sql);
  const hasMaterializedSessionIndex =
    sessionIndex?.sql != null && !hasLegacySessionIndex;
  if (
    addedSessionCols ||
    !hasMaterializedSessionIndex ||
    hasLegacyDeviceSeqIndex
  ) {
    if (hasLegacySessionIndex) {
      db.exec("DROP INDEX idx_sync_events_session");
    }
    db.exec(
      `UPDATE sync_events
       SET agent_type = COALESCE(agent_type, json_extract(event_data, '$.agent_type')),
           agent_session_id = COALESCE(agent_session_id, json_extract(event_data, '$.agent_session_id'))
       WHERE agent_type IS NULL OR agent_session_id IS NULL`,
    );
    if (!hasMaterializedSessionIndex) {
      db.exec(
        "CREATE INDEX IF NOT EXISTS idx_sync_events_session ON sync_events(device_id, agent_type, agent_session_id, sequence DESC);",
      );
    }
    if (hasLegacyDeviceSeqIndex) {
      db.exec("DROP INDEX IF EXISTS idx_sync_events_device_seq;");
    }
  }
}

export function saveSqlitePushSubscription(
  db: DatabaseSync,
  ownerId: string,
  subscription: PushSubscription,
  subscriberUserId?: string,
): void {
  db.prepare(
    `INSERT INTO push_subscriptions (endpoint, owner_id, subscriber_user_id, payload)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(endpoint) DO UPDATE SET
       owner_id = excluded.owner_id,
       subscriber_user_id = excluded.subscriber_user_id,
       payload = excluded.payload`,
  ).run(
    subscription.endpoint,
    ownerId,
    subscriberUserId ?? null,
    JSON.stringify(subscription),
  );
}

export function deleteSqlitePushSubscription(
  db: DatabaseSync,
  ownerId: string,
  endpoint: string,
  subscriberUserId?: string,
): void {
  if (subscriberUserId !== undefined) {
    db.prepare(
      "DELETE FROM push_subscriptions WHERE endpoint = ? AND owner_id = ? AND subscriber_user_id = ?",
    ).run(endpoint, ownerId, subscriberUserId);
    return;
  }
  db.prepare(
    "DELETE FROM push_subscriptions WHERE endpoint = ? AND owner_id = ?",
  ).run(endpoint, ownerId);
}

export function deleteSqlitePushSubscriptionsForSubscriber(
  db: DatabaseSync,
  ownerId: string,
  subscriberUserId: string,
): void {
  db.prepare(
    "DELETE FROM push_subscriptions WHERE owner_id = ? AND subscriber_user_id = ?",
  ).run(ownerId, subscriberUserId);
}

export function listSqlitePushSubscriptions(
  db: DatabaseSync,
  ownerId: string,
  subscriberUserId?: string,
): StoredPushSubscription[] {
  const rows = (
    subscriberUserId !== undefined
      ? db
          .prepare(
            "SELECT payload, subscriber_user_id FROM push_subscriptions WHERE owner_id = ? AND subscriber_user_id = ?",
          )
          .all(ownerId, subscriberUserId)
      : db
          .prepare(
            "SELECT payload, subscriber_user_id FROM push_subscriptions WHERE owner_id = ?",
          )
          .all(ownerId)
  ) as Array<{ payload: string; subscriber_user_id: string | null }>;
  return rows.map((r) => ({
    ...(JSON.parse(r.payload) as PushSubscription),
    ...(r.subscriber_user_id !== null
      ? { subscriber_user_id: r.subscriber_user_id }
      : {}),
  }));
}

export function pruneSqliteExpiredData(
  db: DatabaseSync,
  nowIso: string,
  historyDays = 90,
): void {
  const cutoff = new Date(
    Date.parse(nowIso) - historyDays * 86_400_000,
  ).toISOString();
  db.prepare(
    "DELETE FROM binding_codes WHERE expires_at <= ? AND claimed_device_id IS NULL",
  ).run(nowIso);
  db.prepare(
    `DELETE FROM sync_events WHERE rowid IN (
      SELECT e.rowid FROM sync_events e
      JOIN registered_devices d ON d.device_id = e.device_id
      WHERE e.sequence < d.last_sequence AND e.observed_at < ?
    )`,
  ).run(cutoff);
}

export function listSqliteDevices(
  db: DatabaseSync,
  ownerId: string,
  nowMs: number,
): DeviceView[] {
  const rows = cachedSqliteStmt(
    db,
    "SELECT device_id, created_at, last_seen_at, revoked_at FROM registered_devices WHERE owner_id = ? ORDER BY device_id ASC",
  ).all(ownerId) as Array<{
    device_id: string;
    created_at: string;
    last_seen_at: string;
    revoked_at: string | null;
  }>;
  const offlineBefore = nowMs - 45_000;
  return rows.map((r) => ({
    device_id: r.device_id,
    created_at: r.created_at,
    last_seen_at: r.last_seen_at,
    online:
      r.revoked_at === null && Date.parse(r.last_seen_at) >= offlineBefore,
    revoked: r.revoked_at !== null,
  }));
}

export function listSqliteAuth(
  db: DatabaseSync,
  ownerId: string,
  filters: AuthFilters,
): StoredAuthSnapshot[] {
  const rows = db
    .prepare(
      `SELECT a.device_id, a.received_at, a.snapshot_data
       FROM auth_snapshots a
       JOIN registered_devices d ON d.device_id = a.device_id
       WHERE d.owner_id = ?
         AND d.revoked_at IS NULL
         AND (? IS NULL OR a.device_id = ?)
       ORDER BY a.checked_at DESC, a.provider ASC`,
    )
    .all(
      ownerId,
      filters.device_id ?? null,
      filters.device_id ?? null,
    ) as Array<{
    device_id: string;
    received_at: string;
    snapshot_data: string;
  }>;
  return rows.map((r) => ({
    ...JSON.parse(r.snapshot_data),
    device_id: r.device_id,
    received_at: r.received_at,
  }));
}

export function recordSqliteHeartbeat(
  db: DatabaseSync,
  heartbeat: DeviceHeartbeat,
  receivedAt: string,
): HeartbeatResult {
  const device = db
    .prepare(
      "SELECT owner_id, public_key, revoked_at, last_seen_at, last_heartbeat_at FROM registered_devices WHERE device_id = ?",
    )
    .get(heartbeat.device_id) as
    | {
        owner_id: string;
        public_key: string;
        revoked_at: string | null;
        last_seen_at: string;
        last_heartbeat_at: string | null;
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
  if (device.public_key !== heartbeat.public_key) {
    throw new GatewayStoreError(
      "device_key_mismatch",
      "heartbeat public key does not match registered device",
    );
  }
  const sentAtMs = Date.parse(heartbeat.sent_at);
  const normalizedSentAt = new Date(sentAtMs).toISOString();
  const accepted =
    device.last_heartbeat_at === null ||
    sentAtMs > Date.parse(device.last_heartbeat_at);
  const seenAt = accepted ? receivedAt : device.last_seen_at;
  if (accepted) {
    db.prepare(
      "UPDATE registered_devices SET last_seen_at = ?, last_heartbeat_at = ? WHERE device_id = ?",
    ).run(receivedAt, normalizedSentAt, heartbeat.device_id);
  }
  return { accepted, owner_id: device.owner_id, last_seen_at: seenAt };
}

export function listSqliteSessions(
  db: DatabaseSync,
  ownerId: string,
  filters: SessionFilters,
): StoredSession[] {
  const rows = db
    .prepare(
      `SELECT s.received_at, s.event_data
       FROM sync_sessions s
       JOIN registered_devices d ON d.device_id = s.device_id
       WHERE d.owner_id = ?
         AND d.revoked_at IS NULL
         AND (? IS NULL OR s.device_id = ?)
         AND (? IS NULL OR s.agent_type = ?)
         AND (? IS NULL OR s.activity_status = ?)
         AND (? IS NULL OR s.presence = ?)
       ORDER BY s.observed_at DESC, s.sequence DESC`,
    )
    .all(
      ownerId,
      filters.device_id ?? null,
      filters.device_id ?? null,
      filters.agent_type ?? null,
      filters.agent_type ?? null,
      filters.activity_status ?? null,
      filters.activity_status ?? null,
      filters.presence ?? null,
      filters.presence ?? null,
    ) as Array<{ received_at: string; event_data: string }>;
  return rows.map((r) => ({
    ...(JSON.parse(r.event_data) as SyncEvent),
    received_at: r.received_at,
  }));
}

export function listSqliteSessionEvents(
  db: DatabaseSync,
  ownerId: string,
  device: RegisteredDevice | undefined,
  filters: SessionEventFilters,
): StoredSession[] {
  if (!device || device.owner_id !== ownerId) return [];
  const rows = cachedSqliteStmt(
    db,
    `SELECT received_at, event_data FROM sync_events
       WHERE device_id = ?
         AND agent_type = ?
         AND agent_session_id = ?
       ORDER BY sequence DESC LIMIT ?`,
  ).all(
    filters.device_id,
    filters.agent_type,
    filters.agent_session_id,
    filters.limit,
  ) as Array<{
    received_at: string;
    event_data: string;
  }>;
  return rows.map((r) => ({
    ...(JSON.parse(r.event_data) as SyncEvent),
    received_at: r.received_at,
  }));
}

export function ingestSqliteBatch(
  db: DatabaseSync,
  batch: SyncBatch,
  now: () => Date,
): IngestResult {
  const device = cachedSqliteStmt(
    db,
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
    let minSeq = batch.events[0]!.sequence;
    let maxSeq = minSeq;
    for (const event of batch.events) {
      eventIds.push(event.event_id);
      if (event.sequence < minSeq) minSeq = event.sequence;
      if (event.sequence > maxSeq) maxSeq = event.sequence;
    }
    const existingRows = cachedSqliteStmt(
      db,
      `SELECT event_id, device_id, sequence, event_data
       FROM sync_events
       WHERE event_id IN (SELECT value FROM json_each(?))
          OR (device_id = ? AND sequence BETWEEN ? AND ?)`,
    ).all(JSON.stringify(eventIds), batch.device_id, minSeq, maxSeq) as Array<{
      event_id: string;
      device_id: string;
      sequence: number;
      event_data: string;
    }>;
    const byId = new Map<string, { event_id: string; event_data: string }>();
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
        if (!isDeepStrictEqual(JSON.parse(existingById.event_data), event)) {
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

  const receivedAtDate = now();
  const receivedAt = receivedAtDate.toISOString();
  let nextSeq = device.last_sequence;
  const changes: SessionStatusChange[] = [];

  if (newEvents.length > 0) {
    const snapshotEvents = bestSessionEvents(newEvents);
    const insertEvent = cachedSqliteStmt(
      db,
      "INSERT INTO sync_events (event_id, device_id, agent_type, agent_session_id, sequence, observed_at, received_at, event_data) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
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
        event.agent_type,
        event.agent_session_id,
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

    const getSession = cachedSqliteStmt(
      db,
      `SELECT observed_at, confidence, sequence, activity_status
       FROM sync_sessions
       WHERE device_id = ? AND agent_type = ? AND agent_session_id = ?`,
    );
    const upsertSession = cachedSqliteStmt(
      db,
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
      const existing = getSession.get(
        event.device_id,
        event.agent_type,
        event.agent_session_id,
      ) as
        | {
            observed_at: string;
            confidence: SyncEvent["confidence"];
            sequence: number;
            activity_status: ActivityStatus;
          }
        | undefined;
      if (existing === undefined || shouldReplaceSnapshot(existing, event)) {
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
      db,
      "UPDATE registered_devices SET last_seen_at = ?, last_sequence = ? WHERE device_id = ?",
    ).run(receivedAt, nextSeq, batch.device_id);
  }

  return { accepted: newEvents.length, owner_id: device.owner_id, changes };
}
