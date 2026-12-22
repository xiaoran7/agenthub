import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { RemoteStoreError } from "./remote-store-validation.js";

const scopeFor = (owner: string) =>
  createHash("sha256").update(owner).digest("hex");

export class RemoteArchives {
  constructor(private readonly db: DatabaseSync) {
    db.exec(`CREATE TABLE IF NOT EXISTS remote_archives (
      owner TEXT PRIMARY KEY, revision INTEGER NOT NULL, keys TEXT NOT NULL
    )`);
  }

  read(owner: string) {
    const row = this.db
      .prepare("SELECT revision, keys FROM remote_archives WHERE owner=?")
      .get(owner);
    return {
      scope: scopeFor(owner),
      revision: Number(row?.revision ?? 0),
      keys: row ? (JSON.parse(String(row.keys)) as string[]) : [],
    };
  }

  forgetRunner(owner: string, runner: string) {
    const { revision, keys } = this.read(owner);
    const kept = keys.filter((key) => key.split(":", 2)[1] !== runner);
    if (kept.length === keys.length) return;
    this.db
      .prepare("UPDATE remote_archives SET revision=?, keys=? WHERE owner=?")
      .run(revision + 1, JSON.stringify(kept), owner);
  }

  patch(owner: string, body: unknown) {
    const { scope, changes } = (body ?? {}) as {
      scope?: string;
      changes?: Record<string, boolean>;
    };
    if (
      scope !== scopeFor(owner) ||
      !changes ||
      typeof changes !== "object" ||
      Array.isArray(changes) ||
      !Object.keys(changes).length
    )
      throw new RemoteStoreError("invalid_archive_patch");
    const current = this.read(owner);
    const keys = new Set(current.keys);
    for (const [key, archived] of Object.entries(changes)) {
      const runner = key.split(":", 2)[1];
      if (
        !/^[ph]:[^:\s]+:.+$/.test(key) ||
        key.length > 1024 ||
        /[\x00-\x1f\x7f]/.test(key) ||
        typeof archived !== "boolean" ||
        !runner ||
        this.db
          .prepare("SELECT 1 FROM remote_runners WHERE owner=? AND runner=?")
          .get(owner, runner) === undefined
      )
        throw new RemoteStoreError("invalid_archive_patch");
      if (archived) keys.add(key);
      else keys.delete(key);
    }
    const serialized = JSON.stringify([...keys]);
    if (keys.size > 4000 || Buffer.byteLength(serialized) > 768 * 1024)
      throw new RemoteStoreError("archive_limit_exceeded");
    this.db
      .prepare(
        `INSERT INTO remote_archives(owner,revision,keys) VALUES(?,1,?)
      ON CONFLICT(owner) DO UPDATE SET revision=revision+1, keys=excluded.keys`,
      )
      .run(owner, serialized);
    return { scope, revision: current.revision + 1, keys: [...keys] };
  }
}
