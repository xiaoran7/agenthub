import { createHash } from "node:crypto";
import type { RemoteCommand } from "@agent-pulse/contracts";
import {
  MAX_REMOTE_EVENT_TEXT_BYTES,
  MAX_REMOTE_HISTORY_SNAPSHOT_BYTES,
  RemoteStoreError,
  isSameProviderRebind,
  parseRemoteReceipt,
  requireOnlyKeys,
  validateRemoteApprovalEvent,
  validateRemoteEventFields,
  validateRemoteEventRaw,
  validateRemoteMetaFrame,
  validateRemoteQuestionEvent,
  type RemoteReceipt,
} from "./remote-event-validation.js";

export {
  MAX_REMOTE_EVENT_TEXT_BYTES,
  MAX_REMOTE_HISTORY_SNAPSHOT_BYTES,
  RemoteStoreError,
  isSameProviderRebind,
  parseRemoteReceipt,
  requireOnlyKeys,
  validateRemoteApprovalEvent,
  validateRemoteEventFields,
  validateRemoteEventRaw,
  validateRemoteMetaFrame,
  validateRemoteQuestionEvent,
  type RemoteReceipt,
};

export const REMOTE_STORE_SCHEMA = `PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA temp_store=MEMORY; PRAGMA cache_size=-65536; PRAGMA mmap_size=536870912; PRAGMA foreign_keys=ON;
  CREATE TABLE IF NOT EXISTS remote_runners (runner TEXT PRIMARY KEY, owner TEXT NOT NULL, received INTEGER NOT NULL DEFAULT 0, command_seq INTEGER NOT NULL DEFAULT 0, command_ack INTEGER NOT NULL DEFAULT 0, hello TEXT, device_name TEXT);
  CREATE INDEX IF NOT EXISTS remote_runner_owner ON remote_runners(owner,runner);
  CREATE TABLE IF NOT EXISTS remote_commands (runner TEXT NOT NULL, cmd_id TEXT NOT NULL, seq INTEGER NOT NULL, hub TEXT, cmd_digest TEXT, body TEXT NOT NULL, receipt TEXT, PRIMARY KEY(runner,cmd_id), UNIQUE(runner,seq));
  CREATE TABLE IF NOT EXISTS remote_sessions (owner TEXT NOT NULL, runner TEXT NOT NULL, hub TEXT NOT NULL, native TEXT NOT NULL, binding TEXT NOT NULL, privileged INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(runner,hub), UNIQUE(runner,native));
  CREATE INDEX IF NOT EXISTS remote_session_owner ON remote_sessions(owner,runner,hub);
  CREATE TABLE IF NOT EXISTS remote_privileged_sessions (owner TEXT NOT NULL, runner TEXT NOT NULL, hub TEXT NOT NULL, native TEXT, PRIMARY KEY(runner,hub));
  CREATE INDEX IF NOT EXISTS remote_priv_native ON remote_privileged_sessions(owner,runner,native);
  CREATE TABLE IF NOT EXISTS remote_events (id INTEGER PRIMARY KEY AUTOINCREMENT, owner TEXT NOT NULL, runner TEXT NOT NULL, runner_seq INTEGER NOT NULL, hub TEXT, payload TEXT NOT NULL, payload_bytes INTEGER, UNIQUE(runner,runner_seq));
  CREATE INDEX IF NOT EXISTS remote_event_owner ON remote_events(owner,id);
  CREATE INDEX IF NOT EXISTS remote_event_owner_runner_id ON remote_events(owner,runner,id);
  CREATE INDEX IF NOT EXISTS remote_event_owner_runner_hub_id ON remote_events(owner,runner,hub,id);
  CREATE INDEX IF NOT EXISTS remote_event_session ON remote_events(owner,runner,hub,id);
  CREATE INDEX IF NOT EXISTS remote_event_runner_id ON remote_events(runner,id);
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
  if (payload.type === "receipt" && "receipt_replay" in payload) {
    const { receipt_replay: _replay, ...rest } = payload;
    return rest;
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
