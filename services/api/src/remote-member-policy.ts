import type { RemoteCommand } from "@agent-pulse/contracts";
import { RemoteStoreError } from "./remote-store-validation.js";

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
