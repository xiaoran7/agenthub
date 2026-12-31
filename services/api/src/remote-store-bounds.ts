import type { DatabaseSync, StatementSync } from "node:sqlite";
import { isDeepStrictEqual } from "node:util";
import { queryRemoteEventsRawPageInSqlite } from "./remote-store-events-page.js";
import type { RemoteBinding, RemoteCommand } from "@agent-pulse/contracts";
import {
  isExplicitlyPrivilegedCommand,
  isPluginBackedSessionInSqlite,
} from "./remote-member-policy.js";
import type { CachedRunnerHello } from "./remote-store-ingest.js";
import {
  RemoteStoreError,
  commandDigest,
  isSameProviderRebind,
  projectRunnerHello,
} from "./remote-store-validation.js";

export const MAX_HELLO_CACHE_ENTRIES = 256;
export const MAX_HELLO_CACHE_BYTES = 64 * 1024 * 1024;
export const MAX_RECEIPTED_COMMANDS_PER_RUNNER = 2_000;
export const MAX_SUPERSEDED_COMMANDS_PER_RUNNER = 2_000;
const BINDING_INSERT_COLUMNS = 5;
const BINDING_INSERT_PARAMETER_LIMIT = 32_000;

export function safeJsonParse<T>(raw: unknown, fallback: T): T {
  if (typeof raw !== "string" || raw.length === 0) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function estimateCachedHelloBytes(entry: CachedRunnerHello): number {
  let bytes = Buffer.byteLength(entry.owner, "utf8") + 64;
  if (entry.full) {
    try {
      bytes += Buffer.byteLength(JSON.stringify(entry.full), "utf8");
    } catch {
      bytes += 1024;
    }
  }
  if (entry.thin) {
    try {
      bytes += Buffer.byteLength(JSON.stringify(entry.thin), "utf8");
    } catch {
      bytes += 256;
    }
  }
  return bytes;
}

export class BoundedHelloCache {
  readonly map = new Map<string, CachedRunnerHello>();
  private readonly sizes = new Map<string, number>();
  private totalBytes = 0;
  private lastKey: string | undefined = undefined;

  constructor(
    private readonly maxEntries: number = MAX_HELLO_CACHE_ENTRIES,
    private readonly maxBytes: number = MAX_HELLO_CACHE_BYTES,
  ) {}

  get(runner: string): CachedRunnerHello | undefined {
    const entry = this.map.get(runner);
    if (entry === undefined) return undefined;
    if (this.lastKey === runner) return entry;
    const size = this.sizes.get(runner) ?? 0;
    this.map.delete(runner);
    this.map.set(runner, entry);
    this.sizes.delete(runner);
    this.sizes.set(runner, size);
    this.lastKey = runner;
    return entry;
  }

  set(runner: string, entry: CachedRunnerHello): void {
    this.delete(runner);
    const bytes = estimateCachedHelloBytes(entry);
    while (
      this.map.size > 0 &&
      (this.map.size >= this.maxEntries ||
        this.totalBytes + bytes > this.maxBytes)
    ) {
      const oldest = this.map.keys().next().value;
      if (oldest === undefined) break;
      this.delete(oldest);
    }
    if (bytes <= this.maxBytes || this.maxBytes <= 0) {
      this.map.set(runner, entry);
      this.sizes.set(runner, bytes);
      this.totalBytes += bytes;
      this.lastKey = runner;
    }
  }

  delete(runner: string): boolean {
    if (this.lastKey === runner) this.lastKey = undefined;
    const prev = this.sizes.get(runner);
    if (prev !== undefined) {
      this.totalBytes = Math.max(0, this.totalBytes - prev);
      this.sizes.delete(runner);
    }
    return this.map.delete(runner);
  }

  clear(): void {
    this.map.clear();
    this.sizes.clear();
    this.totalBytes = 0;
    this.lastKey = undefined;
  }

  get byteLength(): number {
    return this.totalBytes;
  }

  get size(): number {
    return this.map.size;
  }
}

export function resetRunnerOwnerInSqlite(
  stmt: (sql: string) => StatementSync,
  runner: string,
  newOwner: string,
): void {
  stmt("DELETE FROM remote_events WHERE runner=?").run(runner);
  stmt("DELETE FROM remote_sessions WHERE runner=?").run(runner);
  stmt("DELETE FROM remote_privileged_sessions WHERE runner=?").run(runner);
  stmt("DELETE FROM remote_commands WHERE runner=?").run(runner);
  stmt("DELETE FROM remote_superseded_commands WHERE runner=?").run(runner);
  stmt("DELETE FROM remote_runner_plugins WHERE runner=?").run(runner);
  stmt("DELETE FROM remote_runner_insights WHERE runner=?").run(runner);
  stmt("DELETE FROM remote_resume_points WHERE runner=?").run(runner);
  stmt("DELETE FROM remote_runner_resume WHERE runner=?").run(runner);
  stmt(
    "UPDATE remote_runners SET owner=?, received=0, command_seq=0, command_ack=0, hello=NULL, device_name=NULL WHERE runner=?",
  ).run(newOwner, runner);
}

export function pruneReceiptedRunnerCommands(
  stmt: (sql: string) => StatementSync,
  runner: string,
  maxReceipted: number = MAX_RECEIPTED_COMMANDS_PER_RUNNER,
  trackedCount?: number,
): number {
  let count = trackedCount;
  if (count === undefined) {
    const row = stmt(
      "SELECT COUNT(*) AS cnt FROM remote_commands WHERE runner=? AND receipt IS NOT NULL",
    ).get(runner) as { cnt: number } | undefined;
    count = Number(row?.cnt ?? 0);
  }
  if (count <= maxReceipted) return count;
  const excess = count - maxReceipted;
  const deleted = stmt(
    `DELETE FROM remote_commands
     WHERE runner=?
       AND receipt IS NOT NULL
       AND seq IN (
         SELECT seq FROM remote_commands
         WHERE runner=? AND receipt IS NOT NULL
         ORDER BY seq ASC
         LIMIT ?
       )`,
  ).run(runner, runner, excess);
  return Math.max(0, count - Number(deleted.changes));
}

export function recordPrivilegedCommandInSqlite(
  stmt: (sql: string) => StatementSync,
  owner: string,
  runner: string,
  command: RemoteCommand,
): void {
  if (!isExplicitlyPrivilegedCommand(command)) return;
  const hub = command.hub_session_id;
  let nativeId: string | null =
    command.command.action === "connect" &&
    typeof command.command.provider_session_id === "string"
      ? command.command.provider_session_id
      : null;
  if (!nativeId) {
    const existing = stmt(
      "SELECT native FROM remote_sessions WHERE owner=? AND runner=? AND hub=?",
    ).get(owner, runner, hub) as { native: string } | undefined;
    if (existing?.native) nativeId = String(existing.native);
  }
  stmt(
    `INSERT INTO remote_privileged_sessions(owner, runner, hub, native)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(runner, hub) DO UPDATE SET
       owner = excluded.owner,
       native = COALESCE(excluded.native, remote_privileged_sessions.native)`,
  ).run(owner, runner, hub, nativeId);
  stmt(
    "UPDATE remote_sessions SET privileged=1 WHERE owner=? AND runner=? AND hub=?",
  ).run(owner, runner, hub);
}

export function syncPrivilegedBindingsInSqlite(
  stmt: (sql: string) => StatementSync,
  owner: string,
  runner: string,
  bindings: readonly RemoteBinding[],
): void {
  if (bindings.length === 0) return;
  const rows = stmt(
    "SELECT hub, native FROM remote_privileged_sessions WHERE owner=? AND runner=?",
  ).all(owner, runner) as Array<{ hub: string; native: string | null }>;
  if (rows.length === 0) return;
  const hubToNative = new Map<string, string | null>();
  const nativeCounts = new Map<string, number>();
  for (const row of rows) {
    const hub = String(row.hub);
    const native = row.native ? String(row.native) : null;
    hubToNative.set(hub, native);
    if (native) {
      nativeCounts.set(native, (nativeCounts.get(native) ?? 0) + 1);
    }
  }
  for (const b of bindings) {
    const nextNative = b.provider_session_id ? b.provider_session_id : null;
    if (
      hubToNative.has(b.hub_session_id) ||
      (nextNative !== null && nativeCounts.has(nextNative))
    ) {
      stmt(
        `INSERT INTO remote_privileged_sessions(owner, runner, hub, native)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(runner, hub) DO UPDATE SET
           owner = excluded.owner,
           native = excluded.native`,
      ).run(owner, runner, b.hub_session_id, b.provider_session_id);
      stmt(
        "UPDATE remote_sessions SET privileged=1 WHERE owner=? AND runner=? AND hub=?",
      ).run(owner, runner, b.hub_session_id);
      const prevNative = hubToNative.get(b.hub_session_id) ?? null;
      if (prevNative !== nextNative) {
        if (prevNative) {
          const remaining = (nativeCounts.get(prevNative) ?? 0) - 1;
          if (remaining > 0) {
            nativeCounts.set(prevNative, remaining);
          } else {
            nativeCounts.delete(prevNative);
          }
        }
        if (nextNative) {
          nativeCounts.set(nextNative, (nativeCounts.get(nextNative) ?? 0) + 1);
        }
      }
      hubToNative.set(b.hub_session_id, nextNative);
    }
  }
}

export function isPrivilegedSessionInSqlite(
  stmt: (sql: string) => StatementSync,
  owner: string,
  runner: string,
  hub: string,
  providerSessionId?: string,
): boolean {
  const bySession = stmt(
    "SELECT 1 FROM remote_sessions WHERE owner=? AND runner=? AND privileged=1 AND (hub=? OR (? IS NOT NULL AND native=?)) LIMIT 1",
  ).get(
    owner,
    runner,
    hub,
    providerSessionId ?? null,
    providerSessionId ?? null,
  );
  if (bySession) return true;
  const byPending = stmt(
    "SELECT 1 FROM remote_privileged_sessions WHERE owner=? AND runner=? AND (hub=? OR (? IS NOT NULL AND native=?)) LIMIT 1",
  ).get(
    owner,
    runner,
    hub,
    providerSessionId ?? null,
    providerSessionId ?? null,
  );
  if (byPending) return true;
  return isPluginBackedSessionInSqlite(
    stmt,
    owner,
    runner,
    hub,
    providerSessionId,
  );
}

export function findSupersededCommandInSqlite(
  stmt: (sql: string) => StatementSync,
  runner: string,
  cmdId: string,
): { hub: string } | undefined {
  const row = stmt(
    "SELECT hub FROM remote_superseded_commands WHERE runner=? AND cmd_id=?",
  ).get(runner, cmdId) as { hub: string } | undefined;
  return row ? { hub: String(row.hub) } : undefined;
}

function pruneSupersededRunnerCommands(
  stmt: (sql: string) => StatementSync,
  runner: string,
  maxSuperseded: number = MAX_SUPERSEDED_COMMANDS_PER_RUNNER,
): void {
  const row = stmt(
    "SELECT COUNT(*) AS cnt FROM remote_superseded_commands WHERE runner=?",
  ).get(runner) as { cnt: number } | undefined;
  const count = Number(row?.cnt ?? 0);
  if (count <= maxSuperseded) return;
  const excess = count - maxSuperseded;
  stmt(
    `DELETE FROM remote_superseded_commands
     WHERE runner=?
       AND cmd_id IN (
         SELECT cmd_id FROM remote_superseded_commands
         WHERE runner=?
         ORDER BY superseded_at ASC, rowid ASC
         LIMIT ?
       )`,
  ).run(runner, runner, excess);
}

export function supersedeStaleCommandsInSqlite(
  db: DatabaseSync,
  stmt: (sql: string) => StatementSync,
  runner: string,
  generation: string,
  maxSuperseded: number = MAX_SUPERSEDED_COMMANDS_PER_RUNNER,
): { commandSeq: number; dropped: number } {
  const pending = stmt(
    "SELECT seq,cmd_id,hub,body FROM remote_commands WHERE runner=? AND receipt IS NULL ORDER BY seq",
  ).all(runner) as Array<{
    seq: number;
    cmd_id: string;
    hub: string | null;
    body: string;
  }>;
  const staleSeqs: number[] = [];
  const supersededAt = Date.now();
  const upsertTombstone = stmt(
    `INSERT INTO remote_superseded_commands(runner,cmd_id,hub,host_generation,superseded_at)
     VALUES (?,?,?,?,?)
     ON CONFLICT(runner,cmd_id) DO UPDATE SET
       hub=excluded.hub,
       host_generation=excluded.host_generation,
       superseded_at=excluded.superseded_at`,
  );
  for (const row of pending) {
    const parsed = safeJsonParse<RemoteCommand | null>(row.body, null);
    if (parsed?.host_generation !== generation) {
      staleSeqs.push(Number(row.seq));
      const hub = String(row.hub ?? parsed?.hub_session_id ?? "");
      if (hub.length > 0) {
        upsertTombstone.run(
          runner,
          String(row.cmd_id),
          hub,
          typeof parsed?.host_generation === "string"
            ? parsed.host_generation
            : null,
          supersededAt,
        );
      }
    }
  }
  for (let offset = 0; offset < staleSeqs.length; offset += 500) {
    const batch = staleSeqs.slice(offset, offset + 500);
    const placeholders = batch.map(() => "?").join(",");
    db.prepare(
      `DELETE FROM remote_commands WHERE runner=? AND seq IN (${placeholders})`,
    ).run(runner, ...batch);
  }
  if (staleSeqs.length > 0) {
    pruneSupersededRunnerCommands(stmt, runner, maxSuperseded);
  }
  const maxRow = stmt(
    "SELECT COALESCE(MAX(seq),0) AS seq FROM remote_commands WHERE runner=?",
  ).get(runner) as { seq: number };
  const commandSeq = Number(maxRow.seq);
  if (staleSeqs.length > 0) {
    stmt(
      "UPDATE remote_runners SET command_seq=?, command_ack=MIN(command_ack,?) WHERE runner=?",
    ).run(commandSeq, commandSeq, runner);
  }
  return { commandSeq, dropped: staleSeqs.length };
}

export function submitRemoteCommandInSqlite(
  stmt: (sql: string) => StatementSync,
  nextSeq: () => number,
  owner: string,
  runner: string,
  command: RemoteCommand,
): { seq: number; command: RemoteCommand } {
  const digest = commandDigest(command);
  const old = stmt(
    "SELECT seq,cmd_digest,body FROM remote_commands WHERE runner=? AND cmd_id=?",
  ).get(runner, command.client_cmd_id) as
    { seq: number; cmd_digest: string | null; body: string } | undefined;
  if (old) {
    const same =
      old.cmd_digest !== null
        ? old.cmd_digest === digest
        : isDeepStrictEqual(safeJsonParse(String(old.body), null), command);
    if (!same) throw new RemoteStoreError("command_id_conflict");
    return { seq: Number(old.seq), command };
  }
  const seq = nextSeq();
  stmt(
    "INSERT INTO remote_commands(runner,cmd_id,seq,hub,cmd_digest,body) VALUES (?,?,?,?,?,?)",
  ).run(
    runner,
    command.client_cmd_id,
    seq,
    command.hub_session_id,
    digest,
    JSON.stringify(command),
  );
  stmt("UPDATE remote_runners SET command_seq=? WHERE runner=?").run(
    seq,
    runner,
  );
  recordPrivilegedCommandInSqlite(stmt, owner, runner, command);
  return { seq, command };
}

export function queryExistingCommandInSqlite(
  stmt: (sql: string) => StatementSync,
  runner: string,
  command: RemoteCommand,
): { seq: number; receipted: boolean } | undefined {
  const old = stmt(
    "SELECT seq,cmd_digest,body,receipt FROM remote_commands WHERE runner=? AND cmd_id=?",
  ).get(runner, command.client_cmd_id) as
    | {
        seq: number;
        cmd_digest: string | null;
        body: string;
        receipt: string | null;
      }
    | undefined;
  if (!old) return undefined;
  const same =
    old.cmd_digest !== null
      ? old.cmd_digest === commandDigest(command)
      : isDeepStrictEqual(safeJsonParse(String(old.body), null), command);
  if (!same) throw new RemoteStoreError("command_id_conflict");
  return { seq: Number(old.seq), receipted: old.receipt !== null };
}

export function queryRemoteEventsInSqlite(
  stmt: (sql: string) => StatementSync,
  owner: string,
  after: number,
  runner?: string,
  hub?: string,
  limit = 256,
): Array<{
  cursor: number;
  runner_id: string;
  payload: Record<string, unknown>;
}> {
  const rows = queryRemoteEventsRawPageInSqlite(
    stmt,
    owner,
    after,
    runner,
    hub,
    limit,
  ).rows;
  const out: Array<{
    cursor: number;
    runner_id: string;
    payload: Record<string, unknown>;
  }> = [];
  for (const row of rows) {
    const payload = safeJsonParse<Record<string, unknown> | null>(
      String(row.payload),
      null,
    );
    if (payload && typeof payload === "object" && !Array.isArray(payload)) {
      out.push({
        cursor: Number(row.id),
        runner_id: String(row.runner),
        payload,
      });
    }
  }
  return out;
}

export function writeBindingsInSqlite(
  db: DatabaseSync,
  stmt: (sql: string) => StatementSync,
  owner: string,
  runner: string,
  bindings: readonly RemoteBinding[],
): void {
  if (bindings.length === 0) return;
  const merged = new Map<string, RemoteBinding>();
  for (const binding of bindings) {
    merged.set(binding.hub_session_id, binding);
  }
  const rows = [...merged.values()];
  const perStatement = Math.max(
    1,
    Math.floor(BINDING_INSERT_PARAMETER_LIMIT / BINDING_INSERT_COLUMNS),
  );
  for (let offset = 0; offset < rows.length; offset += perStatement) {
    const chunk = rows.slice(offset, offset + perStatement);
    const placeholders = chunk.map(() => "(?,?,?,?,?)").join(",");
    const values: (string | number | null)[] = [];
    for (const binding of chunk) {
      values.push(
        owner,
        runner,
        binding.hub_session_id,
        binding.provider_session_id,
        JSON.stringify(binding),
      );
    }
    const sql = `INSERT INTO remote_sessions(owner,runner,hub,native,binding) VALUES ${placeholders} ON CONFLICT(runner,hub) DO UPDATE SET
      composer=CASE WHEN owner=excluded.owner THEN composer END,
      owner=excluded.owner, native=excluded.native, binding=excluded.binding`;
    (chunk.length === 1 ? stmt(sql) : db.prepare(sql)).run(...values);
  }
  syncPrivilegedBindingsInSqlite(stmt, owner, runner, rows);
}

export function updateRunnerDeviceNameInSqlite(
  stmt: (sql: string) => StatementSync,
  owner: string,
  runner: string,
  trimmed: string,
): void {
  stmt(
    "UPDATE remote_runners SET device_name=? WHERE runner=? AND owner=?",
  ).run(trimmed, runner, owner);
  const row = stmt(
    "SELECT hello FROM remote_runners WHERE runner=? AND owner=?",
  ).get(runner, owner) as { hello: string | null } | undefined;
  if (row?.hello) {
    const helloObj = safeJsonParse<Record<string, unknown> | null>(
      String(row.hello),
      null,
    );
    if (
      helloObj &&
      typeof helloObj === "object" &&
      !Array.isArray(helloObj) &&
      typeof helloObj.host_generation === "string" &&
      helloObj.host_generation.trim() !== ""
    ) {
      helloObj.device_name = trimmed;
      stmt("UPDATE remote_runners SET hello=? WHERE runner=? AND owner=?").run(
        JSON.stringify(helloObj),
        runner,
        owner,
      );
    }
  }
}

export function queryPendingCommandsInSqlite(
  stmt: (sql: string) => StatementSync,
  runner: string,
  after: number,
  through: number,
  pageSize: number,
): Array<{ seq: number; command: RemoteCommand }> {
  const out: Array<{ seq: number; command: RemoteCommand }> = [];
  for (const row of stmt(
    "SELECT seq,body FROM remote_commands WHERE runner=? AND seq>? AND seq<=? AND receipt IS NULL ORDER BY seq LIMIT ?",
  ).all(runner, after, through, pageSize)) {
    const command = safeJsonParse<RemoteCommand | null>(String(row.body), null);
    if (command) out.push({ seq: Number(row.seq), command });
  }
  return out;
}

export function queryCommandHistoryInSqlite(
  stmt: (sql: string) => StatementSync,
  runner: string,
  hub: string,
): Array<{ command: RemoteCommand; receipt: unknown }> {
  const rows = stmt(
    "SELECT body,receipt FROM remote_commands WHERE runner=? AND hub=? ORDER BY seq DESC LIMIT 200",
  ).all(runner, hub) as Array<{ body: unknown; receipt: unknown }>;
  const out: Array<{ command: RemoteCommand; receipt: unknown }> = [];
  for (const row of rows.reverse()) {
    const command = safeJsonParse<RemoteCommand | null>(String(row.body), null);
    if (!command) continue;
    out.push({
      command,
      receipt: row.receipt
        ? safeJsonParse<unknown>(String(row.receipt), null)
        : null,
    });
  }
  return out;
}

export function querySessionCursorInSqlite(
  stmt: (sql: string) => StatementSync,
  owner: string,
  runner: string,
  hub: string,
): number {
  return Number(
    stmt(
      `SELECT COALESCE(MAX(id),0) AS cursor FROM (
         SELECT MAX(id) AS id FROM remote_events
           WHERE owner=? AND runner=? AND hub=?
         UNION ALL
         SELECT MAX(id) FROM remote_events
           WHERE owner=? AND runner=? AND hub IS NULL
       )`,
    ).get(owner, runner, hub, owner, runner)?.cursor ?? 0,
  );
}

export function queryRunnerBindingsInSqlite(
  stmt: (sql: string) => StatementSync,
  owner: string,
  runner: string,
): Map<string, RemoteBinding> {
  const rows = stmt(
    "SELECT hub,binding FROM remote_sessions WHERE owner=? AND runner=?",
  ).all(owner, runner);
  const found = new Map<string, RemoteBinding>();
  for (const row of rows) {
    const binding = safeJsonParse<RemoteBinding | null>(
      String(row.binding),
      null,
    );
    if (binding) found.set(String(row.hub), binding);
  }
  return found;
}

export function queryDeviceNamesInSqlite(
  stmt: (sql: string) => StatementSync,
  loadHello: (runner: string) => CachedRunnerHello | undefined,
  owner: string,
): Map<string, string> {
  const names = new Map<string, string>();
  const rows = stmt(
    "SELECT runner, device_name FROM remote_runners WHERE owner=? ORDER BY runner",
  ).all(owner) as Array<{ runner: string; device_name: string | null }>;
  for (const row of rows) {
    const id = String(row.runner);
    const entry = loadHello(id);
    const helloName =
      entry && entry.owner === owner ? entry.thin?.device_name : undefined;
    if (typeof helloName === "string" && helloName.trim() !== "") {
      names.set(id, helloName.trim());
    } else if (
      typeof row.device_name === "string" &&
      row.device_name.trim() !== ""
    ) {
      names.set(id, row.device_name.trim());
    }
  }
  return names;
}

export function assertNativeIdentityMatch(
  existing: ReadonlyMap<string, RemoteBinding>,
  incoming: RemoteBinding,
): void {
  const previous = existing.get(incoming.hub_session_id);
  if (
    previous &&
    previous.provider_session_id !== incoming.provider_session_id &&
    !isSameProviderRebind(
      previous.provider_session_id,
      incoming.provider_session_id,
    )
  ) {
    throw new RemoteStoreError("native_identity_changed");
  }
}

export function loadRunnerHelloFromSqlite(
  stmt: (sql: string) => StatementSync,
  runner: string,
): CachedRunnerHello | undefined {
  const row = stmt("SELECT owner,hello FROM remote_runners WHERE runner=?").get(
    runner,
  ) as { owner: string; hello: string | null } | undefined;
  if (!row) return undefined;
  const parsed = row.hello
    ? safeJsonParse<unknown>(String(row.hello), null)
    : null;
  const full =
    parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  return {
    owner: String(row.owner),
    full,
    thin: projectRunnerHello(full),
  };
}

export function findRemoteResumePoint(
  stmt: (sql: string) => StatementSync,
  owner: string,
  runner: string,
  hub: string,
  lookback: number,
): { transcript: number | null; approvals: number | null } {
  let transcript: number | null = null;
  const hubIter = stmt(
    `SELECT id,payload FROM remote_events
       WHERE owner=? AND runner=? AND hub=?
       ORDER BY id DESC LIMIT ${lookback}`,
  ).iterate(owner, runner, hub) as Iterable<{ id: number; payload: string }>;
  for (const row of hubIter) {
    if (!row.payload.includes("history/snapshot")) continue;
    try {
      const parsed = JSON.parse(row.payload) as {
        type?: unknown;
        event?: { kind?: unknown; raw?: { params?: { items?: unknown } } };
      };
      const items = parsed?.event?.raw?.params?.items;
      if (
        parsed?.type === "event" &&
        parsed.event?.kind === "history/snapshot" &&
        Array.isArray(items) &&
        items.length > 0
      ) {
        transcript = Number(row.id);
        break;
      }
    } catch {
      // ignore unparseable row
    }
  }
  let approvals: number | null = null;
  const runnerIter = stmt(
    `SELECT id,payload FROM remote_events
       WHERE owner=? AND runner=? AND hub IS NULL
       ORDER BY id DESC LIMIT ${lookback}`,
  ).iterate(owner, runner) as Iterable<{ id: number; payload: string }>;
  for (const row of runnerIter) {
    if (!row.payload.includes("pending_approvals")) continue;
    try {
      const parsed = JSON.parse(row.payload) as {
        type?: unknown;
        pending_approvals?: unknown;
      };
      if (parsed?.type === "ready" && Array.isArray(parsed.pending_approvals)) {
        approvals = Number(row.id);
        break;
      }
    } catch {
      // ignore unparseable row
    }
  }
  return { transcript, approvals };
}

export function runSqliteImmediateTransaction<T>(
  db: DatabaseSync,
  work: () => T,
): T {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = work();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    try {
      db.exec("ROLLBACK");
    } catch {
      // Ignore rollback errors if SQLite already rolled back the transaction.
    }
    throw error;
  }
}
