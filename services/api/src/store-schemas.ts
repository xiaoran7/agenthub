import { createHash } from "node:crypto";
import type { ActivityStatus, SyncEvent } from "@agent-pulse/contracts";
import type { SessionStatusChange } from "./store-types.js";

const CONFIDENCE_RANK: Record<SyncEvent["confidence"], number> = {
  unknown: 0,
  inferred: 1,
  observed: 2,
  authoritative: 3,
};

export const MAX_BATCH_ONLINE_FRESHNESS_MS = 5 * 60_000;

export function isBatchTimestampFresh(
  timestampIso: string,
  receivedAtMs: number,
): boolean {
  const parsed = Date.parse(timestampIso);
  return (
    Number.isFinite(parsed) &&
    Math.abs(parsed - receivedAtMs) <= MAX_BATCH_ONLINE_FRESHNESS_MS
  );
}

export function bindingCodeDigest(code: string): string {
  return createHash("sha256").update(code, "utf8").digest("hex");
}

export function sessionKey(event: SyncEvent): string {
  return `${event.device_id}:${event.agent_type}:${event.agent_session_id}`;
}

export function sessionStatusChange(
  event: SyncEvent,
  previousActivityStatus: ActivityStatus | undefined,
): SessionStatusChange {
  const change: SessionStatusChange = {
    device_id: event.device_id,
    agent_type: event.agent_type,
    agent_session_id: event.agent_session_id,
    project_display_name: event.payload.project.display_name,
    presence: event.payload.state.presence,
    activity_status: event.payload.state.activity_status,
    observed_at: event.observed_at,
  };
  if (event.payload.state.waiting_reason !== undefined) {
    change.waiting_reason = event.payload.state.waiting_reason;
  }
  if (previousActivityStatus !== undefined) {
    change.previous_activity_status = previousActivityStatus;
  }
  return change;
}

export interface SnapshotOrderFields {
  observed_at: string;
  confidence: SyncEvent["confidence"];
  sequence: number;
}

export function shouldReplaceSnapshot(
  current: SnapshotOrderFields,
  incoming: SnapshotOrderFields,
): boolean {
  const currentTime = Date.parse(current.observed_at);
  const incomingTime = Date.parse(incoming.observed_at);
  if (incomingTime !== currentTime) return incomingTime > currentTime;
  return CONFIDENCE_RANK[incoming.confidence] !==
    CONFIDENCE_RANK[current.confidence]
    ? CONFIDENCE_RANK[incoming.confidence] > CONFIDENCE_RANK[current.confidence]
    : incoming.sequence > current.sequence;
}

export function bestSessionEvents(events: SyncEvent[]): SyncEvent[] {
  const sessions = new Map<string, SyncEvent>();
  for (const event of events) {
    const key = sessionKey(event);
    const current = sessions.get(key);
    if (current === undefined || shouldReplaceSnapshot(current, event)) {
      sessions.set(key, event);
    }
  }
  return [...sessions.values()];
}

export const SQLITE_GATEWAY_SCHEMA = `
  PRAGMA busy_timeout=5000;
  PRAGMA journal_mode=WAL;
  PRAGMA synchronous=NORMAL;
  PRAGMA temp_store=MEMORY;
  PRAGMA cache_size=-16384;
  CREATE TABLE IF NOT EXISTS registered_devices (
    device_id TEXT PRIMARY KEY,
    public_key TEXT NOT NULL,
    owner_id TEXT NOT NULL,
    created_at TEXT NOT NULL,
    last_seen_at TEXT NOT NULL,
    revoked_at TEXT,
    last_sequence INTEGER NOT NULL DEFAULT 0,
    last_heartbeat_at TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_devices_owner ON registered_devices(owner_id);
  CREATE TABLE IF NOT EXISTS binding_codes (
    code_digest TEXT PRIMARY KEY,
    owner_id TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    claimed_device_id TEXT,
    issued_by TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_binding_owner ON binding_codes(owner_id, expires_at);
  CREATE TABLE IF NOT EXISTS push_subscriptions (
    endpoint TEXT PRIMARY KEY,
    owner_id TEXT NOT NULL,
    subscriber_user_id TEXT,
    payload TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_push_owner ON push_subscriptions(owner_id);
  CREATE TABLE IF NOT EXISTS sync_events (
    event_id TEXT PRIMARY KEY,
    device_id TEXT NOT NULL,
    sequence INTEGER NOT NULL,
    observed_at TEXT NOT NULL,
    received_at TEXT NOT NULL,
    event_data TEXT NOT NULL,
    UNIQUE(device_id, sequence)
  );
  CREATE INDEX IF NOT EXISTS idx_sync_events_device_seq ON sync_events(device_id, sequence DESC);
  CREATE INDEX IF NOT EXISTS idx_sync_events_session ON sync_events(device_id, json_extract(event_data, '$.agent_type'), json_extract(event_data, '$.agent_session_id'), sequence DESC);
  CREATE INDEX IF NOT EXISTS idx_sync_events_observed_at ON sync_events(observed_at, device_id, sequence);
  CREATE TABLE IF NOT EXISTS sync_sessions (
    device_id TEXT NOT NULL,
    agent_type TEXT NOT NULL,
    agent_session_id TEXT NOT NULL,
    observed_at TEXT NOT NULL,
    received_at TEXT NOT NULL,
    sequence INTEGER NOT NULL,
    confidence TEXT NOT NULL,
    presence TEXT NOT NULL,
    activity_status TEXT NOT NULL,
    event_data TEXT NOT NULL,
    PRIMARY KEY(device_id, agent_type, agent_session_id)
  );
  CREATE INDEX IF NOT EXISTS idx_sync_sessions_filter ON sync_sessions(device_id, presence, activity_status, observed_at DESC);
  CREATE TABLE IF NOT EXISTS auth_snapshots (
    device_id TEXT NOT NULL,
    provider TEXT NOT NULL,
    checked_at TEXT NOT NULL,
    received_at TEXT NOT NULL,
    snapshot_data TEXT NOT NULL,
    PRIMARY KEY(device_id, provider)
  );
`;

export const SQLITE_ACCOUNT_SCHEMA = `
  PRAGMA busy_timeout=5000;
  PRAGMA journal_mode=WAL;
  PRAGMA synchronous=NORMAL;
  PRAGMA temp_store=MEMORY;
  PRAGMA cache_size=-16384;
  CREATE TABLE IF NOT EXISTS agent_pulse_users (
    user_id TEXT PRIMARY KEY,
    email TEXT NOT NULL UNIQUE COLLATE NOCASE,
    display_name TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'active',
    email_verified_at TEXT,
    avatar_data_url TEXT,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_users_email ON agent_pulse_users(email COLLATE NOCASE);
  CREATE TABLE IF NOT EXISTS agent_pulse_web_sessions (
    digest TEXT PRIMARY KEY,
    session_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    workspace_owner_id TEXT NOT NULL,
    created_at TEXT NOT NULL,
    last_seen_at TEXT NOT NULL,
    expires_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_sessions_user ON agent_pulse_web_sessions(user_id);
  CREATE TABLE IF NOT EXISTS agent_pulse_login_attempts (
    scope_digest TEXT PRIMARY KEY,
    attempt_count INTEGER NOT NULL,
    window_started_at TEXT NOT NULL,
    blocked_until TEXT
  );
  CREATE TABLE IF NOT EXISTS agent_pulse_email_verifications (
    digest TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    consumed_at TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_email_verifications_user ON agent_pulse_email_verifications(user_id, created_at DESC);
  CREATE TABLE IF NOT EXISTS agent_pulse_password_resets (
    digest TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    consumed_at TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_password_resets_user ON agent_pulse_password_resets(user_id, created_at DESC);
  CREATE TABLE IF NOT EXISTS agent_pulse_subscriptions (
    user_id TEXT PRIMARY KEY,
    plan TEXT NOT NULL DEFAULT 'free',
    status TEXT NOT NULL DEFAULT 'active',
    provider TEXT,
    provider_customer_id TEXT,
    provider_subscription_id TEXT,
    current_period_end TEXT,
    last_event_at TEXT,
    last_event_id TEXT,
    updated_at TEXT NOT NULL
  );
  CREATE UNIQUE INDEX IF NOT EXISTS idx_sqlite_sub_provider_sub
    ON agent_pulse_subscriptions(provider, provider_subscription_id)
    WHERE provider IS NOT NULL AND provider_subscription_id IS NOT NULL;
  CREATE TABLE IF NOT EXISTS agent_pulse_subscription_events (
    event_id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    provider TEXT NOT NULL,
    provider_customer_id TEXT NOT NULL,
    provider_subscription_id TEXT NOT NULL,
    plan TEXT NOT NULL,
    status TEXT NOT NULL,
    current_period_end TEXT,
    occurred_at TEXT NOT NULL,
    received_at TEXT NOT NULL,
    applied INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_sqlite_sub_events_user
    ON agent_pulse_subscription_events(user_id, occurred_at DESC);
  CREATE TABLE IF NOT EXISTS agent_pulse_audit_events (
    event_id TEXT PRIMARY KEY,
    scope TEXT NOT NULL,
    account_user_id TEXT,
    workspace_owner_id TEXT,
    actor_user_id TEXT,
    action TEXT NOT NULL,
    target_type TEXT,
    target_id TEXT,
    metadata TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_sqlite_audit_account
    ON agent_pulse_audit_events(account_user_id, created_at DESC, event_id DESC);
  CREATE INDEX IF NOT EXISTS idx_sqlite_audit_workspace
    ON agent_pulse_audit_events(workspace_owner_id, created_at DESC, event_id DESC);
`;
