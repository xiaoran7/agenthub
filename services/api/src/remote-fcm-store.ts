import type { DatabaseSync, StatementSync } from "node:sqlite";

const MAX_FCM_TOKENS_PER_OWNER = 16;
const MAX_DEVICE_LABEL_CHARS = 80;
const MIN_TOKEN_LENGTH = 20;
const MAX_TOKEN_LENGTH = 512;

export interface StoredFcmToken {
  readonly owner: string;
  readonly token: string;
  readonly subscriber_user_id: string;
  readonly device_label: string;
  readonly platform: string;
  readonly updated_at: number;
}

export interface UpsertFcmTokenOptions {
  readonly subscriberUserId?: string | undefined;
  readonly role?: "owner" | "admin" | "member" | undefined;
}

export function validateFcmToken(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (trimmed.length < MIN_TOKEN_LENGTH || trimmed.length > MAX_TOKEN_LENGTH) {
    return null;
  }
  if (/[\s\u0000-\u001f\u007f]/u.test(trimmed)) return null;
  return trimmed;
}

function sanitizeLabel(raw: unknown): string {
  if (typeof raw !== "string") return "";
  return raw
    .replace(/[\u0000-\u001f\u007f]/gu, " ")
    .trim()
    .slice(0, MAX_DEVICE_LABEL_CHARS);
}

function sanitizePlatform(raw: unknown): string {
  if (typeof raw !== "string") return "android";
  const lower = raw.trim().toLowerCase();
  if (lower === "android" || lower === "ios" || lower === "web") return lower;
  return "android";
}

export class RemoteFcmTokenStore {
  private readonly stmts = new Map<string, StatementSync>();

  constructor(private readonly db: DatabaseSync) {
    this.db.exec(
      `CREATE TABLE IF NOT EXISTS remote_fcm_tokens (
        owner TEXT NOT NULL,
        token TEXT NOT NULL,
        subscriber_user_id TEXT NOT NULL DEFAULT '',
        device_label TEXT NOT NULL DEFAULT '',
        platform TEXT NOT NULL DEFAULT 'android',
        updated_at INTEGER NOT NULL,
        PRIMARY KEY(owner, token)
      );
      CREATE INDEX IF NOT EXISTS remote_fcm_tokens_owner ON remote_fcm_tokens(owner, updated_at);`,
    );
    const cols = this.db
      .prepare("PRAGMA table_info(remote_fcm_tokens)")
      .all() as Array<{ name: string }>;
    if (!cols.some((col) => col.name === "subscriber_user_id")) {
      this.db.exec(
        "ALTER TABLE remote_fcm_tokens ADD COLUMN subscriber_user_id TEXT NOT NULL DEFAULT ''",
      );
    }
    this.db.exec(
      "CREATE INDEX IF NOT EXISTS remote_fcm_tokens_owner_subscriber ON remote_fcm_tokens(owner, subscriber_user_id, updated_at);",
    );
  }

  private stmt(sql: string): StatementSync {
    let prepared = this.stmts.get(sql);
    if (!prepared) {
      prepared = this.db.prepare(sql);
      this.stmts.set(sql, prepared);
    }
    return prepared;
  }

  private mapRow(row: Record<string, unknown>): StoredFcmToken {
    return {
      owner: String(row.owner),
      token: String(row.token),
      subscriber_user_id: String(row.subscriber_user_id ?? ""),
      device_label: String(row.device_label ?? ""),
      platform: String(row.platform ?? "android"),
      updated_at: Number(row.updated_at ?? 0),
    };
  }

  findForOwner(owner: string, rawToken: string): StoredFcmToken | undefined {
    const token = validateFcmToken(rawToken);
    if (!token) return undefined;
    const row = this.stmt(
      "SELECT owner, token, subscriber_user_id, device_label, platform, updated_at FROM remote_fcm_tokens WHERE owner=? AND token=?",
    ).get(owner, token) as Record<string, unknown> | undefined;
    return row ? this.mapRow(row) : undefined;
  }

  upsert(
    owner: string,
    rawToken: string,
    deviceLabel?: unknown,
    platform?: unknown,
    nowMs = Date.now(),
    options?: UpsertFcmTokenOptions,
  ): boolean {
    const token = validateFcmToken(rawToken);
    if (!token) return false;
    const subscriber = options?.subscriberUserId?.trim() ?? "";
    if (options?.role === "member") {
      const existing = this.findForOwner(owner, token);
      // Block overwriting tokens already attributed to another subscriber.
      // Legacy pre-migration rows have subscriber_user_id = ''; since FCM
      // registration tokens are unguessable per-device secrets never listed
      // by the API, allow a member presenting that token to claim/migrate it
      // so upgraded members aren't stuck on 403 and can be pruned on removal.
      if (
        existing &&
        existing.subscriber_user_id !== "" &&
        existing.subscriber_user_id !== subscriber
      ) {
        return false;
      }
    }
    const label = sanitizeLabel(deviceLabel);
    const plat = sanitizePlatform(platform);
    // Keep one owner per device token so re-login on the same phone never
    // leaves the previous account receiving pushes on this device.
    this.stmt("DELETE FROM remote_fcm_tokens WHERE token=? AND owner<>?").run(
      token,
      owner,
    );
    this.stmt(
      `INSERT INTO remote_fcm_tokens(owner, token, subscriber_user_id, device_label, platform, updated_at)
       VALUES(?, ?, ?, ?, ?, ?)
       ON CONFLICT(owner, token) DO UPDATE SET
         subscriber_user_id=excluded.subscriber_user_id,
         device_label=excluded.device_label,
         platform=excluded.platform,
         updated_at=excluded.updated_at`,
    ).run(owner, token, subscriber, label, plat, Math.floor(nowMs));
    if (subscriber !== "" && subscriber !== owner) {
      this.stmt(
        `DELETE FROM remote_fcm_tokens
         WHERE owner=? AND subscriber_user_id=? AND token NOT IN (
           SELECT token FROM remote_fcm_tokens
           WHERE owner=? AND subscriber_user_id=?
           ORDER BY updated_at DESC
           LIMIT ?
         )`,
      ).run(owner, subscriber, owner, subscriber, MAX_FCM_TOKENS_PER_OWNER);
    } else {
      this.stmt(
        `DELETE FROM remote_fcm_tokens
         WHERE owner=? AND (subscriber_user_id=? OR subscriber_user_id='') AND token NOT IN (
           SELECT token FROM remote_fcm_tokens
           WHERE owner=? AND (subscriber_user_id=? OR subscriber_user_id='')
           ORDER BY updated_at DESC
           LIMIT ?
         )`,
      ).run(owner, owner, owner, owner, MAX_FCM_TOKENS_PER_OWNER);
    }
    return true;
  }

  remove(owner: string, rawToken: string, subscriberUserId?: string): boolean {
    const token = validateFcmToken(rawToken);
    if (!token) return false;
    if (subscriberUserId !== undefined) {
      // Allow removing rows attributed to this subscriber OR legacy
      // unattributed ('') pre-migration rows while blocking removal of rows
      // attributed to another subscriber.
      const res = this.stmt(
        "DELETE FROM remote_fcm_tokens WHERE owner=? AND token=? AND (subscriber_user_id=? OR subscriber_user_id='')",
      ).run(owner, token, subscriberUserId);
      return Number(res.changes ?? 0) > 0;
    }
    const res = this.stmt(
      "DELETE FROM remote_fcm_tokens WHERE owner=? AND token=?",
    ).run(owner, token);
    return Number(res.changes ?? 0) > 0;
  }

  deleteForSubscriber(owner: string, subscriberUserId: string): number {
    const res = this.stmt(
      "DELETE FROM remote_fcm_tokens WHERE owner=? AND subscriber_user_id=?",
    ).run(owner, subscriberUserId);
    return Number(res.changes ?? 0);
  }

  /**
   * Deletes legacy pre-migration rows whose `subscriber_user_id` is still `''`
   * (unattributed). Useful if a team workspace wants to force re-registration
   * after upgrading so inactive pre-upgrade members cannot retain legacy rows.
   */
  deleteUnattributedForOwner(owner: string): number {
    const res = this.stmt(
      "DELETE FROM remote_fcm_tokens WHERE owner=? AND subscriber_user_id=''",
    ).run(owner);
    return Number(res.changes ?? 0);
  }

  deleteTokenGlobally(token: string): void {
    this.stmt("DELETE FROM remote_fcm_tokens WHERE token=?").run(token);
  }

  listForOwner(owner: string, subscriberUserId?: string): StoredFcmToken[] {
    let rows: Array<Record<string, unknown>>;
    if (subscriberUserId === undefined) {
      rows = this.stmt(
        "SELECT owner, token, subscriber_user_id, device_label, platform, updated_at FROM remote_fcm_tokens WHERE owner=? ORDER BY updated_at DESC",
      ).all(owner) as Array<Record<string, unknown>>;
    } else if (subscriberUserId === owner) {
      rows = this.stmt(
        "SELECT owner, token, subscriber_user_id, device_label, platform, updated_at FROM remote_fcm_tokens WHERE owner=? AND (subscriber_user_id=? OR subscriber_user_id='') ORDER BY updated_at DESC",
      ).all(owner, subscriberUserId) as Array<Record<string, unknown>>;
    } else {
      rows = this.stmt(
        "SELECT owner, token, subscriber_user_id, device_label, platform, updated_at FROM remote_fcm_tokens WHERE owner=? AND subscriber_user_id=? ORDER BY updated_at DESC",
      ).all(owner, subscriberUserId) as Array<Record<string, unknown>>;
    }
    return rows.map((row) => this.mapRow(row));
  }

  countForOwner(owner: string, subscriberUserId?: string): number {
    let row: { cnt?: number } | undefined;
    if (subscriberUserId === undefined) {
      row = this.stmt(
        "SELECT COUNT(*) AS cnt FROM remote_fcm_tokens WHERE owner=?",
      ).get(owner) as { cnt?: number } | undefined;
    } else if (subscriberUserId === owner) {
      row = this.stmt(
        "SELECT COUNT(*) AS cnt FROM remote_fcm_tokens WHERE owner=? AND (subscriber_user_id=? OR subscriber_user_id='')",
      ).get(owner, subscriberUserId) as { cnt?: number } | undefined;
    } else {
      row = this.stmt(
        "SELECT COUNT(*) AS cnt FROM remote_fcm_tokens WHERE owner=? AND subscriber_user_id=?",
      ).get(owner, subscriberUserId) as { cnt?: number } | undefined;
    }
    return Number(row?.cnt ?? 0);
  }
}
