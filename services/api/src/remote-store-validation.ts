import { createHash } from "node:crypto";
import {
  parseRemoteBinding,
  type RemoteBinding,
  type RemoteCommand,
} from "@agent-pulse/contracts";
import {
  MAX_REMOTE_EVENT_TEXT_BYTES,
  MAX_REMOTE_HISTORY_SNAPSHOT_BYTES,
  RemoteStoreError,
  isSameProviderRebind,
  requireOnlyKeys,
  validateRemoteApprovalEvent,
  validateRemoteEventFields,
  validateRemoteEventRaw,
  validateRemoteMetaFrame,
  validateRemoteQuestionEvent,
} from "./remote-event-validation.js";

export {
  MAX_REMOTE_EVENT_TEXT_BYTES,
  MAX_REMOTE_HISTORY_SNAPSHOT_BYTES,
  RemoteStoreError,
  isSameProviderRebind,
  requireOnlyKeys,
  validateRemoteApprovalEvent,
  validateRemoteEventFields,
  validateRemoteEventRaw,
  validateRemoteMetaFrame,
  validateRemoteQuestionEvent,
};

export const REMOTE_STORE_SCHEMA = `PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA temp_store=MEMORY; PRAGMA cache_size=-65536; PRAGMA mmap_size=536870912; PRAGMA foreign_keys=ON;
  CREATE TABLE IF NOT EXISTS remote_runners (runner TEXT PRIMARY KEY, owner TEXT NOT NULL, received INTEGER NOT NULL DEFAULT 0, command_seq INTEGER NOT NULL DEFAULT 0, command_ack INTEGER NOT NULL DEFAULT 0, hello TEXT, device_name TEXT);
  CREATE INDEX IF NOT EXISTS remote_runner_owner ON remote_runners(owner,runner);
  CREATE TABLE IF NOT EXISTS remote_commands (runner TEXT NOT NULL, cmd_id TEXT NOT NULL, seq INTEGER NOT NULL, hub TEXT, cmd_digest TEXT, body TEXT NOT NULL, receipt TEXT, PRIMARY KEY(runner,cmd_id), UNIQUE(runner,seq));
  CREATE INDEX IF NOT EXISTS remote_commands_runner_receipt_seq ON remote_commands(runner, seq) WHERE receipt IS NOT NULL;
  CREATE TABLE IF NOT EXISTS remote_superseded_commands (runner TEXT NOT NULL, cmd_id TEXT NOT NULL, hub TEXT NOT NULL, host_generation TEXT, superseded_at INTEGER NOT NULL, PRIMARY KEY(runner,cmd_id));
  CREATE INDEX IF NOT EXISTS remote_superseded_runner_at ON remote_superseded_commands(runner,superseded_at);
  CREATE TABLE IF NOT EXISTS remote_sessions (owner TEXT NOT NULL, runner TEXT NOT NULL, hub TEXT NOT NULL, native TEXT NOT NULL, binding TEXT NOT NULL, privileged INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(runner,hub), UNIQUE(runner,native));
  CREATE INDEX IF NOT EXISTS remote_session_owner ON remote_sessions(owner,runner,hub);
  CREATE TABLE IF NOT EXISTS remote_privileged_sessions (owner TEXT NOT NULL, runner TEXT NOT NULL, hub TEXT NOT NULL, native TEXT, PRIMARY KEY(runner,hub));
  CREATE INDEX IF NOT EXISTS remote_priv_native ON remote_privileged_sessions(owner,runner,native);
  CREATE TABLE IF NOT EXISTS remote_events (id INTEGER PRIMARY KEY AUTOINCREMENT, owner TEXT NOT NULL, runner TEXT NOT NULL, runner_seq INTEGER NOT NULL, hub TEXT, payload TEXT NOT NULL, payload_bytes INTEGER, UNIQUE(runner,runner_seq));
  CREATE INDEX IF NOT EXISTS remote_event_owner ON remote_events(owner,id);
  CREATE INDEX IF NOT EXISTS remote_event_owner_runner_id ON remote_events(owner,runner,id);
  CREATE INDEX IF NOT EXISTS remote_event_owner_runner_hub_id ON remote_events(owner,runner,hub,id);
  CREATE TABLE IF NOT EXISTS remote_resume_points (owner TEXT NOT NULL, runner TEXT NOT NULL, hub TEXT NOT NULL, transcript_cursor INTEGER, PRIMARY KEY(owner,runner,hub));
  CREATE INDEX IF NOT EXISTS remote_resume_points_runner ON remote_resume_points(runner);
  CREATE TABLE IF NOT EXISTS remote_runner_resume (owner TEXT NOT NULL, runner TEXT NOT NULL, approvals_cursor INTEGER, PRIMARY KEY(owner,runner));
  CREATE TABLE IF NOT EXISTS remote_runner_plugins (owner TEXT NOT NULL, runner TEXT NOT NULL, registry_url TEXT, plugins_json TEXT NOT NULL, updated_at TEXT NOT NULL, PRIMARY KEY(runner));
  CREATE INDEX IF NOT EXISTS remote_runner_plugins_owner ON remote_runner_plugins(owner,runner);
  CREATE TABLE IF NOT EXISTS remote_runner_insights (owner TEXT NOT NULL, runner TEXT NOT NULL, kind TEXT NOT NULL, cache_key TEXT NOT NULL, payload_json TEXT NOT NULL, updated_at TEXT NOT NULL, PRIMARY KEY(runner,kind,cache_key));
  CREATE INDEX IF NOT EXISTS remote_runner_insights_owner ON remote_runner_insights(owner,runner,kind);`;

export function isWorkspaceAuthorizedInHello(
  hello: Record<string, unknown>,
  workspace: string,
): boolean {
  const discoveryCandidates = (
    hello.discovery as { candidates?: Array<{ workspace_path?: string }> }
  )?.candidates;
  const norm = (p: string): string =>
    p
      .replace(/^\\\\\?\\/u, "")
      .replace(/[\\/]+/gu, "/")
      .replace(/\/+$/u, "")
      .toLowerCase();
  const target = norm(workspace);
  const isDiscovered =
    Array.isArray(discoveryCandidates) &&
    discoveryCandidates.some(
      (c) =>
        typeof c === "object" &&
        c !== null &&
        typeof c.workspace_path === "string" &&
        norm(c.workspace_path) === target,
    );
  if (isDiscovered) return true;
  return (
    Array.isArray(hello.workspaces) &&
    hello.workspaces.some((w) => typeof w === "string" && norm(w) === target)
  );
}

export const RUNNER_HELLO_LIST_FIELDS = [
  "host_generation",
  "device_name",
  "runner_version",
  "workspaces",
  "workspace_labels",
  "pending_approvals",
  "pending_questions",
  "provider",
  "plugins",
  "available_agents",
] as const;

export function projectRunnerHello(
  hello: Record<string, unknown> | null,
): Record<string, unknown> | null {
  if (!hello) return null;
  const thin: Record<string, unknown> = {};
  for (const key of RUNNER_HELLO_LIST_FIELDS) {
    if (key in hello) thin[key] = hello[key];
  }
  return thin;
}

export function extractDiscoveryProviders(
  hello: Record<string, unknown> | null,
): Map<string, string> {
  const providers = new Map<string, string>();
  const candidates = (
    hello?.discovery as
      | {
          candidates?: Array<{
            provider_session_id?: unknown;
            provider?: unknown;
          }>;
        }
      | undefined
  )?.candidates;
  if (!Array.isArray(candidates)) return providers;
  for (const candidate of candidates) {
    if (
      typeof candidate?.provider_session_id === "string" &&
      typeof candidate?.provider === "string"
    ) {
      const trimmed = candidate.provider.trim();
      if (
        trimmed !== "" &&
        trimmed.length <= 64 &&
        !/[\u0000-\u001f\u007f]/u.test(trimmed)
      ) {
        providers.set(candidate.provider_session_id, trimmed);
      }
    }
  }
  return providers;
}

export function storableFrame(
  payload: Record<string, unknown>,
): Record<string, unknown> {
  if (payload.type === "receipt") {
    if (payload.receipt_replay === true) {
      const receipt = payload.receipt;
      if (receipt && typeof receipt === "object" && !Array.isArray(receipt)) {
        const result = (receipt as Record<string, unknown>).result;
        if (
          result &&
          typeof result === "object" &&
          !Array.isArray(result) &&
          "binding" in result
        ) {
          const { binding: _binding, ...restResult } = result as Record<
            string,
            unknown
          >;
          return {
            ...payload,
            receipt: {
              ...(receipt as Record<string, unknown>),
              result: restResult,
            },
          };
        }
      }
      return payload;
    }
    if ("receipt_replay" in payload) {
      const { receipt_replay: _replay, ...rest } = payload;
      return rest;
    }
    return payload;
  }
  if (payload.type !== "ready") return payload;
  const {
    discovery: _discovery,
    models: _models,
    plugins: _plugins,
    available_agents: _availableAgents,
    sessions: _sessions,
    workspaces: _workspaces,
    workspace_labels: _workspaceLabels,
    ...rest
  } = payload;
  return rest;
}

function canonicalizeJson(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) =>
      item === undefined ? null : canonicalizeJson(item),
    );
  }
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      const entry = (value as Record<string, unknown>)[key];
      if (entry !== undefined) {
        out[key] = canonicalizeJson(entry);
      }
    }
    return out;
  }
  return value;
}

export function commandDigest(command: RemoteCommand): string {
  return createHash("sha256")
    .update(JSON.stringify(canonicalizeJson(command)), "utf8")
    .digest("hex");
}

export function dehydrateRemoteCommand(parsed: RemoteCommand): RemoteCommand {
  if (
    parsed.command.action === "send_prompt" &&
    Array.isArray(parsed.command.attachments) &&
    parsed.command.attachments.some((att) => att.data.length > 0)
  ) {
    return {
      ...parsed,
      command: {
        ...parsed.command,
        attachments: parsed.command.attachments.map((att) => ({
          ...att,
          data: "",
        })),
      },
    };
  }
  if (
    parsed.command.action === "connect" &&
    parsed.command.initial_prompt &&
    Array.isArray(parsed.command.initial_prompt.attachments) &&
    parsed.command.initial_prompt.attachments.some((att) => att.data.length > 0)
  ) {
    return {
      ...parsed,
      command: {
        ...parsed.command,
        initial_prompt: {
          ...parsed.command.initial_prompt,
          attachments: parsed.command.initial_prompt.attachments.map((att) => ({
            ...att,
            data: "",
          })),
        },
      },
    };
  }
  return parsed;
}

export function dehydrateRemoteCommandBody(rawBody: string): string {
  try {
    const parsed = JSON.parse(rawBody) as RemoteCommand;
    const dehydrated = dehydrateRemoteCommand(parsed);
    if (dehydrated !== parsed) {
      return JSON.stringify(dehydrated);
    }
  } catch {
    // Keep original body if unparseable.
  }
  return rawBody;
}

export interface RemoteReceipt {
  client_cmd_id: string;
  hub_session_id: string;
  status: "accepted" | "rejected" | "failed" | "indeterminate";
  code: string | null;
  result: {
    binding?: RemoteBinding;
    turn?: { id: string };
    approval_id?: string;
    question_id?: string;
    response_sent?: boolean;
    detached?: boolean;
    ok?: boolean;
    interrupted?: boolean;
    already_completed?: boolean;
    stale_turn?: boolean;
  } | null;
}

export function parseRemoteReceipt(value: unknown): RemoteReceipt {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new RemoteStoreError("invalid_receipt");
  const receipt = value as Record<string, unknown>;
  if (
    Object.keys(receipt).some(
      (key) =>
        ![
          "client_cmd_id",
          "hub_session_id",
          "status",
          "code",
          "result",
        ].includes(key),
    ) ||
    typeof receipt.client_cmd_id !== "string" ||
    !receipt.client_cmd_id.trim() ||
    receipt.client_cmd_id.length > 128 ||
    typeof receipt.hub_session_id !== "string" ||
    !receipt.hub_session_id.trim() ||
    receipt.hub_session_id.length > 128 ||
    !["accepted", "rejected", "failed", "indeterminate"].includes(
      receipt.status as string,
    ) ||
    (receipt.code !== null &&
      (typeof receipt.code !== "string" || receipt.code.length > 128))
  )
    throw new RemoteStoreError("invalid_receipt");
  let result: RemoteReceipt["result"] = null;
  if (receipt.result !== null) {
    if (
      !receipt.result ||
      typeof receipt.result !== "object" ||
      Array.isArray(receipt.result)
    )
      throw new RemoteStoreError("invalid_receipt");
    const rawResult = receipt.result as Record<string, unknown>;
    if (
      Object.keys(rawResult).some(
        (key) =>
          ![
            "binding",
            "turn",
            "approval_id",
            "question_id",
            "response_sent",
            "detached",
            "ok",
            "interrupted",
            "already_completed",
            "stale_turn",
          ].includes(key),
      )
    )
      throw new RemoteStoreError("invalid_receipt");
    result = {};
    if (rawResult.binding !== undefined) {
      try {
        result.binding = parseRemoteBinding(rawResult.binding);
      } catch {
        throw new RemoteStoreError("invalid_receipt");
      }
    }
    if (rawResult.turn !== undefined) {
      const turn = rawResult.turn as Record<string, unknown>;
      if (
        !rawResult.turn ||
        typeof rawResult.turn !== "object" ||
        Array.isArray(rawResult.turn) ||
        Object.keys(turn).some((key) => key !== "id") ||
        typeof turn.id !== "string" ||
        !turn.id ||
        turn.id.length > 256
      )
        throw new RemoteStoreError("invalid_receipt");
      result.turn = { id: turn.id };
    }
    if (rawResult.approval_id !== undefined) {
      if (
        typeof rawResult.approval_id !== "string" ||
        !/^approval-[0-9a-f]{64}$/u.test(rawResult.approval_id)
      )
        throw new RemoteStoreError("invalid_receipt");
      result.approval_id = rawResult.approval_id;
    }
    if (rawResult.response_sent !== undefined) {
      if (typeof rawResult.response_sent !== "boolean")
        throw new RemoteStoreError("invalid_receipt");
      result.response_sent = rawResult.response_sent;
    }
    if (rawResult.question_id !== undefined) {
      if (
        typeof rawResult.question_id !== "string" ||
        !/^[A-Za-z0-9._:-]{1,128}$/u.test(rawResult.question_id)
      )
        throw new RemoteStoreError("invalid_receipt");
      result.question_id = rawResult.question_id;
    }
    for (const boolKey of [
      "detached",
      "ok",
      "interrupted",
      "already_completed",
      "stale_turn",
    ] as const) {
      if (rawResult[boolKey] !== undefined) {
        if (typeof rawResult[boolKey] !== "boolean")
          throw new RemoteStoreError("invalid_receipt");
        result[boolKey] = rawResult[boolKey];
      }
    }
  }
  return {
    client_cmd_id: receipt.client_cmd_id,
    hub_session_id: receipt.hub_session_id,
    status: receipt.status as RemoteReceipt["status"],
    code: receipt.code as string | null,
    result,
  };
}
