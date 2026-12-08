import type { DatabaseSync, StatementSync } from "node:sqlite";

const MAX_FCM_TOKENS_PER_OWNER = 16;
const MAX_DEVICE_LABEL_CHARS = 80;
const MIN_TOKEN_LENGTH = 20;
const MAX_TOKEN_LENGTH = 512;

export interface StoredFcmToken {
  readonly owner: string;
  readonly token: string;
  readonly device_label: string;
  readonly platform: string;
  readonly updated_at: number;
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
        device_label TEXT NOT NULL DEFAULT '',
        platform TEXT NOT NULL DEFAULT 'android',
        updated_at INTEGER NOT NULL,
        PRIMARY KEY(owner, token)
      );
      CREATE INDEX IF NOT EXISTS remote_fcm_tokens_owner ON remote_fcm_tokens(owner, updated_at);`,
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

  upsert(
    owner: string,
    rawToken: string,
    deviceLabel?: unknown,
    platform?: unknown,
    nowMs = Date.now(),
  ): boolean {
    const token = validateFcmToken(rawToken);
    if (!token) return false;
    const label = sanitizeLabel(deviceLabel);
    const plat = sanitizePlatform(platform);
    // Keep one owner per device token so re-login on the same phone never
    // leaves the previous account receiving pushes on this device.
    this.stmt("DELETE FROM remote_fcm_tokens WHERE token=? AND owner<>?").run(
      token,
      owner,
    );
    this.stmt(
      `INSERT INTO remote_fcm_tokens(owner, token, device_label, platform, updated_at)
       VALUES(?, ?, ?, ?, ?)
       ON CONFLICT(owner, token) DO UPDATE SET
         device_label=excluded.device_label,
         platform=excluded.platform,
         updated_at=excluded.updated_at`,
    ).run(owner, token, label, plat, Math.floor(nowMs));
    this.stmt(
      `DELETE FROM remote_fcm_tokens
       WHERE owner=? AND token NOT IN (
         SELECT token FROM remote_fcm_tokens
         WHERE owner=?
         ORDER BY updated_at DESC
         LIMIT ?
       )`,
    ).run(owner, owner, MAX_FCM_TOKENS_PER_OWNER);
    return true;
  }

  remove(owner: string, rawToken: string): boolean {
    const token = validateFcmToken(rawToken);
    if (!token) return false;
    const res = this.stmt(
      "DELETE FROM remote_fcm_tokens WHERE owner=? AND token=?",
    ).run(owner, token);
    return Number(res.changes ?? 0) > 0;
  }

  deleteTokenGlobally(token: string): void {
    this.stmt("DELETE FROM remote_fcm_tokens WHERE token=?").run(token);
  }

  listForOwner(owner: string): StoredFcmToken[] {
    const rows = this.stmt(
      "SELECT owner, token, device_label, platform, updated_at FROM remote_fcm_tokens WHERE owner=? ORDER BY updated_at DESC",
    ).all(owner) as Array<Record<string, unknown>>;
    return rows.map((row) => ({
      owner: String(row.owner),
      token: String(row.token),
      device_label: String(row.device_label ?? ""),
      platform: String(row.platform ?? "android"),
      updated_at: Number(row.updated_at ?? 0),
    }));
  }

  countForOwner(owner: string): number {
    const row = this.stmt(
      "SELECT COUNT(*) AS cnt FROM remote_fcm_tokens WHERE owner=?",
    ).get(owner) as { cnt?: number } | undefined;
    return Number(row?.cnt ?? 0);
  }
}
