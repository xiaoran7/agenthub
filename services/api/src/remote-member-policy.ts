import type { RemoteCommand } from "@agent-pulse/contracts";
import type { QueryRouteConn } from "./remote-query-routes.js";
import { RemoteStoreError } from "./remote-store-validation.js";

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
