import type { DatabaseSync } from "node:sqlite";
import { parseRemoteCommand, type RemoteCommand } from "@agent-pulse/contracts";
import type { RemoteContentStore } from "./remote-store.js";
import { requireCommandCapabilities } from "./remote-member-policy.js";
import {
  RemoteStoreError,
  type RemoteReceipt,
} from "./remote-store-validation.js";
import type {
  QueryRouteConn,
  RemoteQueryRoutesDeps,
} from "./remote-query-routes.js";

type Scope = { owner: string; runner: string; hub: string };
type Entry = { id: string; body: string; state: string; error: string | null };
const keys = ({ owner, runner, hub }: Scope) => [owner, runner, hub] as const;
const idle = new Set(["idle", "completed"]);

export class RemoteQueue {
  constructor(private readonly db: DatabaseSync) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS remote_queue (
        seq INTEGER PRIMARY KEY, owner TEXT NOT NULL, runner TEXT NOT NULL, hub TEXT NOT NULL,
        id TEXT NOT NULL, body TEXT NOT NULL, state TEXT NOT NULL DEFAULT 'waiting', error TEXT,
        UNIQUE(runner,id)
      );
      CREATE INDEX IF NOT EXISTS queue_scope ON remote_queue(owner,runner,hub,seq);
      CREATE TABLE IF NOT EXISTS remote_drafts (
        owner TEXT NOT NULL, runner TEXT NOT NULL, hub TEXT NOT NULL, text TEXT NOT NULL,
        revision INTEGER NOT NULL, PRIMARY KEY(owner,runner,hub)
      );
      CREATE TRIGGER IF NOT EXISTS remote_clear_session_work AFTER DELETE ON remote_sessions BEGIN
        DELETE FROM remote_queue WHERE owner=OLD.owner AND runner=OLD.runner AND hub=OLD.hub;
        DELETE FROM remote_drafts WHERE owner=OLD.owner AND runner=OLD.runner AND hub=OLD.hub;
      END;
    `);
  }

  snapshot(scope: Scope, previous?: unknown) {
    const revision = this.db
      .prepare(
        "SELECT id,state FROM remote_queue WHERE owner=? AND runner=? AND hub=? ORDER BY seq",
      )
      .all(...keys(scope))
      .map((row) => `${row.id}:${row.state}`)
      .join(",");
    if (revision === previous) return { revision };
    const rows = this.db
      .prepare(
        "SELECT id,body,state,error FROM remote_queue WHERE owner=? AND runner=? AND hub=? ORDER BY seq",
      )
      .all(...keys(scope)) as unknown as Entry[];
    return {
      revision,
      items: rows.map(({ body, ...item }) => ({
        ...item,
        command: JSON.parse(body) as RemoteCommand["command"],
      })),
    };
  }

  commandReceipt(scope: Scope, id: string): RemoteReceipt | null | undefined {
    const row = this.db
      .prepare(
        "SELECT receipt FROM remote_commands JOIN remote_runners USING(runner) WHERE owner=? AND runner=? AND hub=? AND cmd_id=?",
      )
      .get(...keys(scope), id);
    if (!row) return undefined;
    return row.receipt === null ? null : JSON.parse(String(row.receipt));
  }

  markSending(owner: string, runner: string, command: RemoteCommand) {
    const result = this.db
      .prepare(
        "UPDATE remote_queue SET state='sending' WHERE owner=? AND runner=? AND hub=? AND id=? AND state='waiting'",
      )
      .run(owner, runner, command.hub_session_id, command.client_cmd_id);
    if (!result.changes) throw new RemoteStoreError("queue_conflict");
  }

  enqueue(scope: Scope, id: string, command: RemoteCommand["command"]) {
    if (
      command.action !== "send_prompt" ||
      command.expected_turn_id ||
      !command.acquire_control
    ) {
      throw new RemoteStoreError("invalid_queue_command");
    }
    const body = JSON.stringify(command);
    const existing = this.db
      .prepare(
        "SELECT owner,hub,body FROM remote_queue WHERE runner=? AND id=?",
      )
      .get(scope.runner, id);
    if (existing) {
      if (
        existing.owner !== scope.owner ||
        existing.hub !== scope.hub ||
        existing.body !== body
      ) {
        throw new RemoteStoreError("queue_conflict");
      }
      return;
    }
    const usage = this.db
      .prepare(
        "SELECT count(*) AS count, sum(length(CAST(body AS BLOB))) AS bytes FROM remote_queue WHERE owner=? AND runner=? AND hub=?",
      )
      .get(...keys(scope))!;
    if (
      Number(usage.count) >= 24 ||
      Number(usage.bytes) + Buffer.byteLength(body) > 16 * 1024 * 1024
    ) {
      throw new RemoteStoreError("queue_full");
    }
    this.db
      .prepare(
        "INSERT INTO remote_queue(owner,runner,hub,id,body) VALUES(?,?,?,?,?)",
      )
      .run(...keys(scope), id, body);
  }

  remove(scope: Scope, id: string) {
    const result = this.db
      .prepare(
        "DELETE FROM remote_queue WHERE owner=? AND runner=? AND hub=? AND id=? AND state IN ('waiting','failed')",
      )
      .run(...keys(scope), id);
    if (!result.changes) throw new RemoteStoreError("queue_conflict");
  }

  draft(scope: Scope) {
    const row = this.db
      .prepare(
        "SELECT revision,text FROM remote_drafts WHERE owner=? AND runner=? AND hub=?",
      )
      .get(...keys(scope));
    return {
      revision: Number(row?.revision ?? 0),
      text: String(row?.text ?? ""),
    };
  }

  saveDraft(scope: Scope, text: unknown, revision: unknown) {
    if (typeof text !== "string" || text.length > 65536)
      throw new RemoteStoreError("invalid_draft");
    const current = this.draft(scope);
    if (current.text === text) return current;
    if (revision !== current.revision)
      throw new RemoteStoreError("draft_conflict");
    this.db
      .prepare(
        `INSERT INTO remote_drafts(owner,runner,hub,text,revision) VALUES(?,?,?,?,1)
       ON CONFLICT(owner,runner,hub) DO UPDATE SET text=excluded.text,revision=revision+1`,
      )
      .run(...keys(scope), text);
    return { text, revision: current.revision + 1 };
  }

  advance(
    content: RemoteContentStore,
    connection: QueryRouteConn,
    frame?: Record<string, unknown>,
  ) {
    const { owner, runner, generation } = connection;
    const event = frame?.event as
      { kind?: string; hub_session_id?: string; binding?: unknown } | undefined;
    if (
      frame &&
      frame.type !== "receipt" &&
      frame.type !== "ready" &&
      !event?.binding &&
      event?.kind !== "turn/completed"
    )
      return false;
    const heads = this.db
      .prepare(
        `SELECT hub,id,state FROM remote_queue WHERE seq IN
       (SELECT min(seq) FROM remote_queue WHERE owner=? AND runner=? GROUP BY hub)`,
      )
      .all(owner, runner);
    let submitted = false;
    for (const head of heads) {
      const hub = String(head.hub);
      const headId = String(head.id);
      const binding = content.session(owner, runner, hub);
      if (
        !binding ||
        binding.host_generation !== generation ||
        head.state === "failed"
      )
        continue;
      const hello = content.runnerHello(owner, runner);
      const pending = [hello?.pending_approvals, hello?.pending_questions].some(
        (list) =>
          Array.isArray(list) &&
          list.some((item) => item.hub_session_id === hub),
      );
      const busy =
        binding.current_turn_id ||
        !idle.has(binding.execution_state) ||
        pending;
      if (head.state === "sending") {
        const receipt = this.commandReceipt({ owner, runner, hub }, headId);
        if (receipt === null) continue;
        if (receipt?.status !== "accepted") {
          this.db
            .prepare(
              "UPDATE remote_queue SET state='failed',error=? WHERE runner=? AND id=?",
            )
            .run(
              receipt?.code ?? receipt?.status ?? "indeterminate",
              runner,
              headId,
            );
          continue;
        }
        if (
          !busy &&
          frame?.type !== "ready" &&
          !(event?.hub_session_id === hub && event.kind === "turn/completed")
        )
          continue;
        this.db
          .prepare("DELETE FROM remote_queue WHERE runner=? AND id=?")
          .run(runner, headId);
      }
      if (busy) continue;
      const discovery = hello?.discovery as
        | {
            candidates?: {
              provider_session_id: string;
              desktop_active?: boolean;
            }[];
          }
        | undefined;
      if (
        !binding.control_connected &&
        discovery?.candidates?.some(
          (candidate) =>
            candidate.provider_session_id === binding.provider_session_id &&
            candidate.desktop_active,
        )
      )
        continue;
      const row = this.db
        .prepare(
          "SELECT id,body,state FROM remote_queue WHERE owner=? AND runner=? AND hub=? ORDER BY seq LIMIT 1",
        )
        .get(owner, runner, hub);
      if (!row || row.state !== "waiting") continue;
      if (
        this.db
          .prepare(
            "SELECT 1 FROM remote_commands WHERE runner=? AND hub=? AND receipt IS NULL LIMIT 1",
          )
          .get(runner, hub)
      )
        continue;
      const id = String(row.id);
      if (!connection.supportsCodexSessionControl) continue;
      content.submit(
        owner,
        runner,
        {
          hub_session_id: hub,
          host_generation: generation,
          client_cmd_id: id,
          command: JSON.parse(String(row.body)),
        },
        true,
      );
      submitted = true;
    }
    return submitted;
  }
}

export function registerRemoteQueue<C extends QueryRouteConn>(
  {
    app,
    content,
    connections,
    resolveActor,
    requireDevice,
  }: Pick<
    RemoteQueryRoutesDeps<C>,
    "app" | "content" | "connections" | "resolveActor" | "requireDevice"
  >,
  pump: (connection: C) => void,
) {
  const ready = new WeakSet<C>();
  const advance = (connection: C, frame?: Record<string, unknown>) => {
    if (
      frame?.type === "ready" &&
      frame.host_generation === connection.generation
    )
      ready.add(connection);
    if (connection.socket.readyState !== 1 || !ready.has(connection)) return;
    try {
      if (content.queue.advance(content, connection, frame)) pump(connection);
    } catch (error) {
      app.log.warn(
        {
          code:
            error instanceof RemoteStoreError ? error.code : "storage_error",
        },
        "remote_queue_deferred",
      );
    }
  };
  app.post<{
    Params: { runner: string; hub: string };
    Body: Record<string, unknown>;
  }>(
    "/v3/remote/sessions/:runner/:hub/queue",
    { bodyLimit: 10 * 1024 * 1024 },
    async (request) => {
      const { owner, role } = await resolveActor(request);
      if (role !== "owner" && role !== "admin")
        throw new RemoteStoreError("workspace_permission_denied");
      const { runner, hub } = request.params;
      await requireDevice(owner, runner);
      const binding = content.session(owner, runner, hub);
      if (!binding) throw new RemoteStoreError("session_not_found");
      const scope = { owner, runner, hub };
      const body = request.body;
      const connection = connections.get(runner);
      if (body?.action === "draft") return content.queue.draft(scope);
      if (body?.action === "save_draft")
        return content.queue.saveDraft(scope, body.text, body.revision);
      if (body?.action === "enqueue") {
        const command = parseRemoteCommand({
          client_cmd_id: body.id,
          hub_session_id: hub,
          host_generation: binding.host_generation,
          command: body.command,
        });
        if (connection?.owner === owner)
          requireCommandCapabilities(command.command, connection);
        if (!content.existingCommandInfo(owner, runner, command)) {
          content.queue.enqueue(scope, command.client_cmd_id, command.command);
        }
      } else if (body?.action === "steer" && typeof body.id === "string") {
        if (
          !connection ||
          connection.owner !== owner ||
          !ready.has(connection) ||
          connection.socket.readyState !== 1 ||
          !binding.control_connected ||
          binding.host_generation !== connection.generation ||
          !binding.current_turn_id ||
          body.turn !== binding.current_turn_id ||
          binding.execution_state !== "running"
        ) {
          throw new RemoteStoreError("queue_conflict");
        }
        const item = content.queue
          .snapshot(scope)
          .items?.find((entry) => entry.id === body.id);
        if (
          item?.state !== "waiting" ||
          item.command.action !== "send_prompt" ||
          item.command.text.startsWith("/")
        ) {
          throw new RemoteStoreError("queue_conflict");
        }
        const command = parseRemoteCommand({
          client_cmd_id: item.id,
          hub_session_id: hub,
          host_generation: connection.generation,
          command: {
            action: "send_prompt",
            text: item.command.text,
            acquire_control: false,
            expected_turn_id: body.turn,
            ...(item.command.attachments
              ? { attachments: item.command.attachments }
              : {}),
          },
        });
        requireCommandCapabilities(command.command, connection);
        content.submit(owner, runner, command, true);
        pump(connection);
      } else if (body?.action === "remove" && typeof body.id === "string") {
        content.queue.remove(scope, body.id);
      } else if (body?.action !== "list")
        throw new RemoteStoreError("invalid_queue_command");
      if (connection?.owner === owner && body.action !== "list")
        advance(connection);
      return content.queue.snapshot(scope, body.revision);
    },
  );
  return advance;
}
