import type { StatementSync } from "node:sqlite";
import type { RemoteCommand } from "@agent-pulse/contracts";
import type { QueryRouteConn } from "./remote-query-routes.js";
import {
  RemoteStoreError,
  extractDiscoveryProviders,
} from "./remote-store-validation.js";

export const NATIVE_SANDBOXED_AGENT_TYPES: ReadonlySet<string> = new Set([
  "codex",
  "claude_code",
  "claude_desktop",
  "antigravity",
]);

export function isNonNativeAgentType(agentType: unknown): boolean {
  if (typeof agentType !== "string") return false;
  const trimmed = agentType.trim();
  return trimmed.length > 0 && !NATIVE_SANDBOXED_AGENT_TYPES.has(trimmed);
}

export function extractPluginSessionPrefixes(plugins: unknown): string[] {
  if (!Array.isArray(plugins)) return [];
  const prefixes = new Set<string>();
  for (const item of plugins) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const obj = item as Record<string, unknown>;
    const id = typeof obj.id === "string" ? obj.id.trim() : "";
    if (!id || NATIVE_SANDBOXED_AGENT_TYPES.has(id)) continue;
    const rawPrimary = obj.sessionPrefix ?? obj.session_prefix;
    const primary =
      typeof rawPrimary === "string" && rawPrimary.trim() !== ""
        ? rawPrimary.trim()
        : `${id}_`;
    prefixes.add(primary);
    const rawExtra = obj.sessionPrefixes ?? obj.session_prefixes;
    if (Array.isArray(rawExtra)) {
      for (const prefix of rawExtra) {
        if (typeof prefix === "string" && prefix.trim() !== "") {
          prefixes.add(prefix.trim());
        }
      }
    }
  }
  return [...prefixes];
}

export function isPluginSessionId(
  providerSessionId: string | undefined,
  pluginPrefixes?: Iterable<string>,
  discoveryProviders?: ReadonlyMap<string, string>,
): boolean {
  if (!providerSessionId) return false;
  if (providerSessionId.startsWith("acp_")) return true;
  if (isNonNativeAgentType(discoveryProviders?.get(providerSessionId))) {
    return true;
  }
  if (pluginPrefixes) {
    for (const prefix of pluginPrefixes) {
      if (prefix.length > 0 && providerSessionId.startsWith(prefix)) {
        return true;
      }
    }
  }
  return false;
}

export function isPluginBackedSessionInSqlite(
  stmt: (sql: string) => StatementSync,
  owner: string,
  runner: string,
  hub: string,
  providerSessionId?: string,
): boolean {
  const candidates: string[] = [];
  if (providerSessionId) candidates.push(providerSessionId);
  const sessionRow = stmt(
    "SELECT native FROM remote_sessions WHERE owner=? AND runner=? AND hub=?",
  ).get(owner, runner, hub) as { native?: string | null } | undefined;
  if (
    typeof sessionRow?.native === "string" &&
    sessionRow.native.length > 0 &&
    sessionRow.native !== providerSessionId
  ) {
    candidates.push(sessionRow.native);
  }
  if (candidates.length === 0) return false;
  for (const id of candidates) {
    if (id.startsWith("acp_")) return true;
  }
  let prefixes: string[] = [];
  const pluginRow = stmt(
    "SELECT plugins_json FROM remote_runner_plugins WHERE owner=? AND runner=?",
  ).get(owner, runner) as { plugins_json?: string | null } | undefined;
  if (typeof pluginRow?.plugins_json === "string") {
    try {
      prefixes = extractPluginSessionPrefixes(
        JSON.parse(pluginRow.plugins_json),
      );
    } catch {
      prefixes = [];
    }
  }
  let discoveryProviders: Map<string, string> | undefined;
  const helloRow = stmt(
    "SELECT hello FROM remote_runners WHERE owner=? AND runner=?",
  ).get(owner, runner) as { hello?: string | null } | undefined;
  if (typeof helloRow?.hello === "string") {
    try {
      const parsed = JSON.parse(helloRow.hello) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        discoveryProviders = extractDiscoveryProviders(
          parsed as Record<string, unknown>,
        );
      }
    } catch {
      discoveryProviders = undefined;
    }
  }
  return candidates.some((id) =>
    isPluginSessionId(id, prefixes, discoveryProviders),
  );
}

export function requireCommandCapabilities(
  action: RemoteCommand["command"],
  runner: QueryRouteConn,
): void {
  const control = runner.supportsCodexSessionControl;
  const requireSupport = (supported: boolean | undefined) => {
    if (!supported) throw new RemoteStoreError("runner_upgrade_required");
  };
  switch (action.action) {
    case "send_prompt":
      if (action.acquire_control !== undefined) requireSupport(control);
      if (action.expected_turn_id !== undefined)
        requireSupport(runner.supportsCodexTurnSteer);
      break;
    case "release_control":
      requireSupport(runner.supportsSessionRelease || control);
      break;
    case "detach_session":
      requireSupport(runner.supportsSessionRelease);
      break;
    case "connect":
      if (action.mode === "take_control") requireSupport(control);
      if (action.initial_prompt)
        requireSupport(runner.supportsConnectInitialPrompt);
      if (action.mode === "preview" && !runner.supportsUniversalPreview) {
        const codex =
          /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
        requireSupport(control && codex.test(action.provider_session_id ?? ""));
      }
  }
}

export function isExplicitlyPrivilegedCommand(command: RemoteCommand): boolean {
  const action = command.command;
  if (action.action === "connect") {
    return (
      isNonNativeAgentType(action.agent_type) ||
      action.sandbox === "danger-full-access" ||
      action.approval_policy === "never" ||
      action.permission_mode === "bypassPermissions" ||
      action.initial_prompt?.permission_mode === "bypassPermissions"
    );
  }
  if (action.action === "send_prompt") {
    return action.permission_mode === "bypassPermissions";
  }
  return false;
}

export function enforceMemberCommandPolicy(
  role: "owner" | "admin" | "member",
  owner: string,
  runner: string,
  command: RemoteCommand,
  isPrivilegedSession: (
    owner: string,
    runner: string,
    hub: string,
    providerSessionId?: string,
  ) => boolean,
): RemoteCommand {
  if (role !== "member") return command;

  const action = command.command;
  if (action.action === "resolve_approval" && action.approved === true) {
    throw new RemoteStoreError("workspace_permission_denied");
  }
  if (isExplicitlyPrivilegedCommand(command)) {
    throw new RemoteStoreError("workspace_permission_denied");
  }

  if (action.action === "connect") {
    if (
      action.mode !== "preview" &&
      isPrivilegedSession(
        owner,
        runner,
        command.hub_session_id,
        action.provider_session_id,
      )
    ) {
      throw new RemoteStoreError("workspace_permission_denied");
    }
    return {
      ...command,
      command: {
        ...action,
        sandbox: action.sandbox ?? "workspace-write",
        approval_policy: action.approval_policy ?? "on-request",
        permission_mode: action.permission_mode ?? "default",
        ...(action.initial_prompt
          ? {
              initial_prompt: {
                ...action.initial_prompt,
                permission_mode:
                  action.initial_prompt.permission_mode ?? "default",
              },
            }
          : {}),
      },
    };
  }

  if (action.action === "send_prompt") {
    if (isPrivilegedSession(owner, runner, command.hub_session_id)) {
      throw new RemoteStoreError("workspace_permission_denied");
    }
    if (action.expected_turn_id) return command;
    return {
      ...command,
      command: {
        ...action,
        permission_mode: action.permission_mode ?? "default",
      },
    };
  }

  if (
    (action.action === "answer_question" ||
      action.action === "interrupt" ||
      action.action === "release_control" ||
      action.action === "detach_session") &&
    isPrivilegedSession(owner, runner, command.hub_session_id)
  ) {
    throw new RemoteStoreError("workspace_permission_denied");
  }

  return command;
}
