import type { RemoteCommand } from "@agent-pulse/contracts/remote";
import {
  pruneOptimisticPrompts,
  type ConversationItem,
  type OptimisticPrompt,
  type RemoteAttachment,
  type RemoteCommandRecord,
  type RemotePermissionMode,
  type RemoteRequest,
  type RemoteRunner,
  type RemoteSession,
  type RemoteSessionDetail,
  type RemoteSnapshot,
} from "@xiaoran7/agenthub-remote-core/fold";

export type PromptEffortLevel = "default" | "low" | "medium" | "high" | "max";

export interface BuildSendPromptOptions {
  rawText: string;
  rawAttachments: readonly RemoteAttachment[];
  acquireControl?: boolean | undefined;
  effort?: PromptEffortLevel | undefined;
  sessionModel?: string | undefined;
  permissionMode?: RemotePermissionMode | undefined;
  permissionModeTouched?: boolean | undefined;
}

/**
 * Builds a contract-compliant `send_prompt` command without engine-catalog
 * capability guessing: binary/base64 and UTF-8 attachments are always preserved
 * whenever `rawAttachments` is non-empty.
 */
export function buildSendPromptPayload({
  rawText,
  rawAttachments,
  acquireControl = false,
  effort = "default",
  sessionModel = "",
  permissionMode = "default",
  permissionModeTouched = false,
}: BuildSendPromptOptions): {
  promptText: string;
  sentAttachments: RemoteAttachment[];
  command: Extract<RemoteCommand["command"], { action: "send_prompt" }>;
} {
  const sentAttachments = [...rawAttachments];
  const promptText =
    rawText.trim() ||
    `请查看附件：${sentAttachments.map((a) => a.name).join("、")}`;
  const shouldSendPermissionMode =
    permissionMode !== "default" || permissionModeTouched;
  const command: Extract<RemoteCommand["command"], { action: "send_prompt" }> =
    {
      action: "send_prompt",
      text: promptText,
      ...(acquireControl ? { acquire_control: true } : {}),
      ...(effort !== "default" ? { effort } : {}),
      ...(sessionModel ? { model: sessionModel } : {}),
      ...(shouldSendPermissionMode ? { permission_mode: permissionMode } : {}),
      ...(sentAttachments.length > 0 ? { attachments: sentAttachments } : {}),
    };
  return { promptText, sentAttachments, command };
}

export interface NavigationIntentSnapshot {
  readonly selectedAtStart: string;
  readonly epochAtStart: number;
}

export function captureNavigationIntent(
  selected: string,
  epoch: number,
): NavigationIntentSnapshot {
  return { selectedAtStart: selected, epochAtStart: epoch };
}

export function shouldApplyAsyncSessionSwitch(
  intent: NavigationIntentSnapshot,
  currentSelected: string,
  currentEpoch: number,
): boolean {
  return (
    intent.epochAtStart === currentEpoch &&
    intent.selectedAtStart === currentSelected
  );
}

export interface CompleteDetachSessionOptions {
  targetKey: string;
  navigationEpochAtStart?: number | undefined;
  submitDetach: () => Promise<boolean>;
  getCurrentSelected: () => string;
  getCurrentNavigationEpoch?: (() => number) | undefined;
  clearSelection: () => void;
  refresh: () => void;
}

export async function completeDetachSession({
  targetKey,
  navigationEpochAtStart = 0,
  submitDetach,
  getCurrentSelected,
  getCurrentNavigationEpoch,
  clearSelection,
  refresh,
}: CompleteDetachSessionOptions): Promise<boolean> {
  const intent = captureNavigationIntent(targetKey, navigationEpochAtStart);
  const ok = await submitDetach();
  if (!ok) return false;
  const currentEpoch = getCurrentNavigationEpoch
    ? getCurrentNavigationEpoch()
    : navigationEpochAtStart;
  if (
    shouldApplyAsyncSessionSwitch(intent, getCurrentSelected(), currentEpoch)
  ) {
    clearSelection();
  }
  refresh();
  return true;
}

export function isIndeterminateCommandError(error: unknown): boolean {
  if (!(error instanceof Error)) return true;
  if (error.name === "RemoteRequestRejected") return false;
  if (error.message === "request_aborted") return false;
  return true;
}

export type PromptReconcileOutcome =
  | { status: "accepted"; detail: RemoteSessionDetail }
  | { status: "rejected"; code: string; detail: RemoteSessionDetail }
  | { status: "not_found" };

/**
 * Reconciles an indeterminate (`request_timeout` / `gateway_unreachable` / 5xx)
 * `send_prompt` submission by reading session `detail` to check whether the
 * Gateway actually stored `clientCmdId`.
 */
export async function reconcileTimedOutPromptCommand(
  requestWithIdentity: RemoteRequest,
  runnerId: string,
  hubSessionId: string,
  clientCmdId: string,
): Promise<PromptReconcileOutcome> {
  try {
    const detail = await requestWithIdentity<RemoteSessionDetail>(
      `/sessions/${encodeURIComponent(runnerId)}/${encodeURIComponent(hubSessionId)}`,
      undefined,
      10_000,
    );
    const matched = detail.commands.find(
      (item) => item.command.client_cmd_id === clientCmdId,
    );
    if (!matched) {
      return { status: "not_found" };
    }
    if (matched.receipt !== null && matched.receipt.status !== "accepted") {
      return {
        status: "rejected",
        code: matched.receipt.code ?? "remote_unavailable",
        detail,
      };
    }
    return { status: "accepted", detail };
  } catch {
    return { status: "not_found" };
  }
}

const DIRECT_SESSION_KEY_RE =
  /^([^/\s\u0000-\u001f\u007f]{1,128})\/([^/\s\u0000-\u001f\u007f]{1,256})$/u;

export interface ParsedDirectSessionKey {
  readonly runnerId: string;
  readonly sessionId: string;
}

export function parseDirectSessionKey(
  raw: unknown,
): ParsedDirectSessionKey | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  const match = DIRECT_SESSION_KEY_RE.exec(trimmed);
  if (!match) return null;
  const runnerId = match[1]!;
  const sessionId = match[2]!;
  if (
    runnerId === "." ||
    runnerId === ".." ||
    sessionId === "." ||
    sessionId === ".."
  ) {
    return null;
  }
  return { runnerId, sessionId };
}

export function resolveDirectSessionSelection(
  parsed: ParsedDirectSessionKey,
  sessions: readonly RemoteSession[],
): string | null {
  const found = sessions.find(
    (s) =>
      s.runner_id === parsed.runnerId &&
      (s.binding.hub_session_id === parsed.sessionId ||
        s.binding.provider_session_id === parsed.sessionId),
  );
  return found ? `${found.runner_id}/${found.binding.hub_session_id}` : null;
}

export function mergeAuthorizedWorkspaceIntoSnapshot(
  snapshot: RemoteSnapshot,
  runnerId: string,
  workspaceId: string,
  label?: string,
): RemoteSnapshot {
  if (!runnerId || !workspaceId) return snapshot;
  const trimmedLabel = label?.trim() ?? "";
  let changed = false;
  const nextRunners = snapshot.runners.map((runner) => {
    if (runner.runner_id !== runnerId || runner.hello === null) return runner;
    const hasWs = runner.hello.workspaces.includes(workspaceId);
    const prevLabel = runner.hello.workspace_labels?.[workspaceId];
    if (hasWs && (trimmedLabel === "" || prevLabel === trimmedLabel)) {
      return runner;
    }
    changed = true;
    const nextWorkspaces = hasWs
      ? runner.hello.workspaces
      : [...runner.hello.workspaces, workspaceId];
    const nextLabels =
      trimmedLabel !== ""
        ? {
            ...(runner.hello.workspace_labels ?? {}),
            [workspaceId]: trimmedLabel,
          }
        : runner.hello.workspace_labels;
    return {
      ...runner,
      hello: {
        ...runner.hello,
        workspaces: nextWorkspaces,
        ...(nextLabels !== undefined ? { workspace_labels: nextLabels } : {}),
      },
    };
  });
  return changed ? { ...snapshot, runners: nextRunners } : snapshot;
}

const WINDOWS_RESERVED_FOLDER_NAMES = new Set([
  "CON",
  "PRN",
  "AUX",
  "NUL",
  "COM1",
  "COM2",
  "COM3",
  "COM4",
  "COM5",
  "COM6",
  "COM7",
  "COM8",
  "COM9",
  "LPT1",
  "LPT2",
  "LPT3",
  "LPT4",
  "LPT5",
  "LPT6",
  "LPT7",
  "LPT8",
  "LPT9",
]);

export function validateNewFolderName(rawName: string): string | null {
  const trimmed = rawName.trim();
  if (!trimmed) return "请输入文件夹名称";
  if (trimmed.length > 120) return "文件夹名称过长";
  if (trimmed === "." || trimmed === "..") return "不能使用 . 或 .. 作为名称";
  if (trimmed.endsWith(".")) return "文件夹名称不能以句点结尾";
  if (/[/\\\u0000-\u001f\u007f<>:"|?*]/u.test(trimmed)) {
    return '名称不能包含控制字符或 / \\ : * ? " < > |';
  }
  const stem = trimmed.split(".")[0]?.toUpperCase() ?? "";
  if (WINDOWS_RESERVED_FOLDER_NAMES.has(stem)) {
    return `名称不能使用系统保留设备名（${stem}）`;
  }
  return null;
}

export function computeEffectiveConversationItems(
  items: ConversationItem[],
  settledItems: ConversationItem[],
  commands: RemoteCommandRecord[],
  optimisticPrompts: OptimisticPrompt[],
  seeded: boolean,
  now = Date.now(),
  sessionIdle?: boolean,
): ConversationItem[] {
  if (optimisticPrompts.length === 0) return items;
  const renderedIds = new Set(items.map((item) => item.id));
  const { visible } = pruneOptimisticPrompts(
    optimisticPrompts,
    settledItems,
    now,
    {
      seeded,
      commands,
      renderedItemIds: renderedIds,
      sessionIdle,
    },
  );
  const rejectedIds = new Set(
    commands
      .filter((c) => c.receipt && c.receipt.status !== "accepted")
      .map((c) => c.command.client_cmd_id),
  );
  const pendingVisible = visible.filter(
    (opt) => !renderedIds.has(opt.id) && !rejectedIds.has(opt.id),
  );
  if (pendingVisible.length === 0) return items;
  const optItems: ConversationItem[] = pendingVisible.map((opt) => ({
    id: opt.id,
    kind: "user",
    text: opt.text,
    ...(opt.images ? { images: opt.images } : {}),
    status: "running",
  }));
  return [...items, ...optItems];
}

export function findLatestCommandFailure(
  commands: RemoteCommandRecord[],
): RemoteCommandRecord | undefined {
  const lastCompletedCommand = [...commands]
    .reverse()
    .find((item) => item.receipt !== null);
  return lastCompletedCommand &&
    ["rejected", "indeterminate"].includes(
      lastCompletedCommand.receipt?.status ?? "",
    ) &&
    !["session_already_bound", "native_session_already_bound"].includes(
      lastCompletedCommand.receipt?.code ?? "",
    )
    ? lastCompletedCommand
    : undefined;
}

export function deriveConsoleSessionFlags(
  selected: string,
  sessions: readonly RemoteSession[],
  runners: readonly RemoteRunner[],
  commands: readonly RemoteCommandRecord[],
  launchRunnerId: string,
) {
  const session = sessions.find(
    (item) => `${item.runner_id}/${item.binding.hub_session_id}` === selected,
  );
  const connected = !!session?.online && !!session.binding.control_connected;
  const supportsCodexControl = (runnerId: string) =>
    runners.find((item) => item.runner_id === runnerId)
      ?.codex_session_control === true;
  const supportsUniversalPreview = (runnerId: string) =>
    runners.find((item) => item.runner_id === runnerId)?.universal_preview ===
    true;
  const supportsSessionRelease = (runnerId: string) =>
    runners.find((item) => item.runner_id === runnerId)?.session_release ===
    true;
  const isUuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/iu;
  const codexSession = Boolean(
    session &&
    isUuid.test(session.binding.provider_session_id) &&
    supportsCodexControl(session.runner_id),
  );
  const canReleaseSession = Boolean(
    session?.online &&
    connected &&
    (codexSession || supportsSessionRelease(session.runner_id)),
  );
  const canDetachSession = Boolean(
    session?.online && supportsSessionRelease(session.runner_id),
  );
  const releasingControl = Boolean(
    session?.online && session.binding.execution_state === "releasing_control",
  );
  const activeCandidate = session
    ? runners
        .find((item) => item.runner_id === session.runner_id)
        ?.hello?.discovery?.candidates?.find(
          (c) => c.provider_session_id === session.binding.provider_session_id,
        )
    : undefined;
  const bindingState = session?.binding.execution_state;
  const bindingSettled =
    bindingState === "idle" ||
    bindingState === "completed" ||
    bindingState === "error" ||
    bindingState === "terminated";
  const isReadOnlyExternal = Boolean(
    session &&
    !connected &&
    (bindingState === "running" ||
      (!bindingSettled &&
        (activeCandidate?.resumable === false ||
          activeCandidate?.execution_state === "running"))),
  );
  const canTakeControl = Boolean(
    session?.online &&
    !connected &&
    !releasingControl &&
    !isReadOnlyExternal &&
    (codexSession || supportsUniversalPreview(session.runner_id)),
  );
  const hasInFlightPrompt = commands.some(
    (c) =>
      c.receipt === null &&
      (c.command.command.action === "send_prompt" ||
        (c.command.command.action === "connect" &&
          c.command.command.initial_prompt !== undefined)),
  );
  const baseTurnExecuting = Boolean(
    session &&
    connected &&
    (session.binding.execution_state === "running" ||
      Boolean(session.binding.current_turn_id) ||
      hasInFlightPrompt),
  );
  const selectedLaunchRunner = runners.find(
    (item) => item.runner_id === launchRunnerId,
  );
  const canBrowseRemoteFs = Boolean(
    selectedLaunchRunner &&
    !selectedLaunchRunner.revoked &&
    (selectedLaunchRunner.remote_fs === true ||
      (selectedLaunchRunner.hello as { remote_fs?: boolean } | null)
        ?.remote_fs === true ||
      selectedLaunchRunner.online),
  );
  return {
    session,
    connected,
    supportsCodexControl,
    supportsUniversalPreview,
    codexSession,
    canReleaseSession,
    canDetachSession,
    releasingControl,
    isReadOnlyExternal,
    canTakeControl,
    hasInFlightPrompt,
    baseTurnExecuting,
    selectedLaunchRunner,
    canBrowseRemoteFs,
  };
}
