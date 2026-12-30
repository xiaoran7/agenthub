import type {
  RemoteAttachment,
  RemoteCommand,
  RemoteInitialPrompt,
  RemotePermissionMode,
} from "@agent-pulse/contracts/remote";
import type { ConversationItem } from "@xiaoran7/agenthub-remote-core/fold";
import type {
  AttentionEntry,
  DeviceGroup,
  TreeSessionItem,
} from "./session-tree";
import { GLOBAL_SHORTCUTS } from "./console-shortcuts";
import { workspaceLabel } from "./session-tree";
import { parseDiffStats } from "../components/RemoteToolCard";
import { toolKind } from "../components/remote-console-constants";

export const DEFAULT_CONTINUE_PROMPT = "继续刚才中断的步骤，接着完成当前任务。";

export function formatDeclineFeedbackPrompt(
  toolName: string | undefined,
  feedback: string,
): string {
  const cleanFeedback = feedback.trim();
  const label = (toolName ?? "工具").trim() || "工具";
  if (!cleanFeedback) {
    return `我拒绝了刚才的 ${label} 操作，请调整方案后再继续。`;
  }
  return `我拒绝了刚才的 ${label} 操作，请按以下要求调整：${cleanFeedback}`;
}

export function shouldShowContinueChip(params: {
  connected: boolean;
  canTakeControl: boolean;
  isTurnExecuting: boolean;
  executionState?: string | null | undefined;
  hasTerminalFailure: boolean;
  recentlyInterrupted: boolean;
  draftEmpty: boolean;
  hasQueuedPrompt: boolean;
}): boolean {
  if (!params.draftEmpty || params.hasQueuedPrompt || params.isTurnExecuting) {
    return false;
  }
  if (!params.connected && !params.canTakeControl) {
    return false;
  }
  const state = (params.executionState ?? "").toLowerCase();
  return (
    params.recentlyInterrupted ||
    params.hasTerminalFailure ||
    state === "interrupted" ||
    state === "error" ||
    state === "failed"
  );
}

export interface BuildLaunchConnectOptions {
  clientCmdId: string;
  hubSessionId: string;
  hostGeneration: string;
  workspacePath: string;
  agentType: string;
  nativeId: string;
  isCodexThread: boolean;
  supportsCodexControl: boolean;
  supportsConnectInitialPrompt: boolean;
  sandbox: "read-only" | "workspace-write";
  launchPermissionMode: RemotePermissionMode;
  model: string;
  effort?: string | undefined;
  initialPrompt?: string | undefined;
  attachments?: readonly RemoteAttachment[] | undefined;
}

export function buildLaunchConnectCommand(opts: BuildLaunchConnectOptions): {
  command: RemoteCommand;
  fallbackDraftText: string | null;
  fallbackDraftAttachments: RemoteAttachment[];
} {
  const trimmedNativeId = opts.nativeId.trim();
  const trimmedPrompt = (opts.initialPrompt ?? "").trim();
  const cleanEffort = (opts.effort ?? "").trim();
  const cleanAttachments = opts.attachments ?? [];
  const hasSeedContent =
    trimmedPrompt.length > 0 || cleanAttachments.length > 0;
  const effectiveSandbox: "read-only" | "workspace-write" =
    !trimmedNativeId && opts.agentType !== "codex"
      ? opts.launchPermissionMode === "plan"
        ? "read-only"
        : "workspace-write"
      : opts.sandbox;

  const mode = trimmedNativeId
    ? opts.supportsCodexControl && opts.isCodexThread
      ? "take_control"
      : "resume"
    : "create";

  const canAttachInitialPrompt =
    hasSeedContent && opts.supportsConnectInitialPrompt;

  const initialPromptPayload: RemoteInitialPrompt | undefined =
    canAttachInitialPrompt
      ? {
          text: trimmedPrompt,
          ...(cleanEffort && cleanEffort !== "default"
            ? { effort: cleanEffort }
            : {}),
          ...(opts.model ? { model: opts.model } : {}),
          ...(opts.launchPermissionMode !== "default"
            ? { permission_mode: opts.launchPermissionMode }
            : {}),
          ...(cleanAttachments.length > 0
            ? { attachments: [...cleanAttachments] }
            : {}),
        }
      : undefined;

  const command: RemoteCommand = {
    client_cmd_id: opts.clientCmdId,
    hub_session_id: opts.hubSessionId,
    host_generation: opts.hostGeneration,
    command: {
      action: "connect",
      mode,
      workspace_path: opts.workspacePath,
      sandbox: effectiveSandbox,
      approval_policy:
        opts.launchPermissionMode === "bypassPermissions"
          ? "never"
          : opts.launchPermissionMode === "acceptEdits"
            ? "on-request"
            : "untrusted",
      ...(opts.launchPermissionMode !== "default"
        ? { permission_mode: opts.launchPermissionMode }
        : {}),
      ...(opts.model ? { model: opts.model } : {}),
      ...(trimmedNativeId
        ? { provider_session_id: trimmedNativeId }
        : { agent_type: opts.agentType }),
      ...(initialPromptPayload !== undefined
        ? { initial_prompt: initialPromptPayload }
        : {}),
    },
  };

  return {
    command,
    fallbackDraftText:
      trimmedPrompt.length > 0 && !canAttachInitialPrompt
        ? trimmedPrompt
        : null,
    fallbackDraftAttachments:
      cleanAttachments.length > 0 && !canAttachInitialPrompt
        ? [...cleanAttachments]
        : [],
  };
}

export interface WebTurnDiffFile {
  path: string;
  fileName: string;
  additions: number;
  deletions: number;
  editCount: number;
  chunks: Array<{
    oldText?: string | undefined;
    newText?: string | undefined;
    rawDiff: string;
  }>;
}

export interface WebTurnDiffRollup {
  files: WebTurnDiffFile[];
  totalAdditions: number;
  totalDeletions: number;
}

const PATCH_FILE_RE = /^\*\*\*\s+(?:Update|Add|Delete)\s+File:\s+(.+?)\s*$/mu;
const UNIFIED_PLUS_PATH_RE = /^\+\+\+\s+(?:b\/)?([^\t\r\n]+)/mu;
const UNIFIED_MINUS_PATH_RE = /^---\s+(?:a\/)?([^\t\r\n]+)/mu;

function cleanCandidatePath(raw: string): string | null {
  let cleaned = raw.trim().replace(/^["'`]|["'`]$/gu, "");
  if (!cleaned || cleaned === "/dev/null") return null;
  if (cleaned.startsWith("--- ") || cleaned.startsWith("+++ ")) return null;
  if (cleaned.includes("[local_path_redacted]")) return null;
  cleaned = cleaned.replace(/^(?:a|b)\//u, "");
  return cleaned.trim() || null;
}

function baseFileName(pathValue: string): string {
  const normalized = pathValue.replace(/\\/gu, "/").replace(/\/+$/u, "");
  const idx = normalized.lastIndexOf("/");
  return idx >= 0 ? normalized.slice(idx + 1) : normalized;
}

export function extractWebDiffTargetPath(
  item: ConversationItem,
): string | null {
  const rawCommand = item.command?.trim() ?? "";

  // 1. Structured JSON fields (Claude / Codex edit tools)
  if (rawCommand.startsWith("{") && rawCommand.endsWith("}")) {
    try {
      const parsed = JSON.parse(rawCommand) as Record<string, unknown>;
      for (const key of [
        "file_path",
        "path",
        "target_file",
        "file",
        "filename",
      ]) {
        const val = parsed[key];
        if (typeof val === "string") {
          const hit = cleanCandidatePath(val);
          if (hit) return hit;
        }
      }
    } catch {
      // ignore non-JSON
    }
  }

  // 2. Patch / unified diff headers before generic subtitle/description
  if (rawCommand) {
    const patchMatch = PATCH_FILE_RE.exec(rawCommand);
    if (patchMatch?.[1]) {
      const hit = cleanCandidatePath(patchMatch[1]);
      if (hit) return hit;
    }
    const plusMatch = UNIFIED_PLUS_PATH_RE.exec(rawCommand);
    if (plusMatch?.[1]) {
      const hit = cleanCandidatePath(plusMatch[1]);
      if (hit) return hit;
    }
    const minusMatch = UNIFIED_MINUS_PATH_RE.exec(rawCommand);
    if (minusMatch?.[1]) {
      const hit = cleanCandidatePath(minusMatch[1]);
      if (hit) return hit;
    }
  }

  // 3. Description / title fallback if it resembles a file path
  for (const candidate of [item.description, item.title]) {
    if (!candidate) continue;
    const firstLine = candidate
      .split("\n")
      .map((line) => line.trim())
      .find((line) => line.length > 0);
    if (!firstLine) continue;
    if (
      firstLine.startsWith("---") ||
      firstLine.startsWith("+++") ||
      firstLine.startsWith("@@")
    ) {
      continue;
    }
    const afterDot = firstLine.includes("·")
      ? (firstLine.split("·").pop() ?? firstLine).trim()
      : firstLine;
    if (/[./\\]/u.test(afterDot) && !/\s{2,}/u.test(afterDot)) {
      const hit = cleanCandidatePath(afterDot);
      if (hit && hit.length <= 220) return hit;
    }
  }

  return null;
}

export function buildWebTurnDiffRollup(
  tools: readonly ConversationItem[],
): WebTurnDiffRollup | null {
  const byPath = new Map<string, WebTurnDiffFile>();

  for (const tool of tools) {
    const raw = tool.command ?? "";
    if (!raw.trim()) continue;
    const stats = parseDiffStats(raw);
    const hasDiff = stats.additions > 0 || stats.deletions > 0;
    if (!hasDiff) continue;
    const targetPath =
      extractWebDiffTargetPath(tool) ?? tool.title?.trim() ?? "变更文件";
    const key = targetPath.replace(/\\/gu, "/");
    const existing = byPath.get(key);
    if (existing) {
      existing.additions += stats.additions;
      existing.deletions += stats.deletions;
      existing.editCount += 1;
      existing.chunks.push({
        oldText: stats.oldText,
        newText: stats.newText,
        rawDiff: raw,
      });
    } else {
      byPath.set(key, {
        path: targetPath,
        fileName: baseFileName(targetPath),
        additions: stats.additions,
        deletions: stats.deletions,
        editCount: 1,
        chunks: [
          {
            oldText: stats.oldText,
            newText: stats.newText,
            rawDiff: raw,
          },
        ],
      });
    }
  }

  if (byPath.size === 0) return null;
  const files = Array.from(byPath.values());
  const totalAdditions = files.reduce((sum, f) => sum + f.additions, 0);
  const totalDeletions = files.reduce((sum, f) => sum + f.deletions, 0);
  return { files, totalAdditions, totalDeletions };
}

export function summarizeWebActivitySentence(
  tools: readonly ConversationItem[],
  hasThinking: boolean,
): string {
  if (tools.length === 0) {
    return hasThinking ? "已思考" : "处理中";
  }

  let readCount = 0;
  let searchCount = 0;
  let editCount = 0;
  let cmdCount = 0;
  let webCount = 0;
  let otherCount = 0;

  for (const item of tools) {
    switch (toolKind(item)) {
      case "read":
        readCount += 1;
        break;
      case "search":
        searchCount += 1;
        break;
      case "edit":
        editCount += 1;
        break;
      case "command":
        cmdCount += 1;
        break;
      case "web":
        webCount += 1;
        break;
      default:
        otherCount += 1;
        break;
    }
  }

  const parts: string[] = [];
  if (readCount > 0) parts.push(`读取 ${readCount} 个文件`);
  if (searchCount > 0) parts.push(`检索 ${searchCount} 次`);
  if (editCount > 0) parts.push(`修改 ${editCount} 处文件`);
  if (cmdCount > 0) parts.push(`运行 ${cmdCount} 条命令`);
  if (webCount > 0) parts.push(`查阅 ${webCount} 个网页`);
  if (otherCount > 0) parts.push(`调用 ${otherCount} 项工具`);

  const sentence = parts.join(" · ");
  return hasThinking ? `思考并${sentence}` : sentence;
}

export type CommandPaletteSection =
  "attention" | "running" | "recent" | "action";

export interface CommandPaletteItem {
  id: string;
  section: CommandPaletteSection;
  title: string;
  subtitle: string;
  badge?: string | undefined;
  badgeTone?: "warn" | "live" | "neutral" | undefined;
  isCurrent?: boolean | undefined;
  searchText: string;
  kind: "active" | "candidate" | "action";
  sessionKey?: string | undefined;
  runnerId?: string | undefined;
  workspaceId?: string | undefined;
  providerSessionId?: string | undefined;
  actionId?:
    | "find_in_session"
    | "new_session"
    | "open_insights"
    | "open_settings"
    | "toggle_sidebar"
    | undefined;
}

export function buildCommandPaletteItems(params: {
  allDeviceGroups: readonly DeviceGroup[];
  attention: readonly AttentionEntry[];
  selectedSessionKey: string;
  query: string;
  isMobile: boolean;
  sidebarCollapsed: boolean;
  showDeviceLabel: boolean;
}): CommandPaletteItem[] {
  const results: CommandPaletteItem[] = [];
  const seenKeys = new Set<string>();
  const q = params.query.trim().toLowerCase();

  const matches = (searchText: string) =>
    !q || searchText.toLowerCase().includes(q);

  // 1. Attention queue (highest urgency)
  for (const entry of params.attention) {
    seenKeys.add(entry.sessionKey);
    const subtitleParts = [
      params.showDeviceLabel ? entry.deviceLabel : "",
      entry.agentLabel,
    ].filter(Boolean);
    const item: CommandPaletteItem = {
      id: `att-${entry.sessionKey}`,
      section: "attention",
      title: entry.title,
      subtitle: subtitleParts.join(" · "),
      badge:
        entry.pendingApprovals > 0
          ? `${entry.pendingApprovals} 待审批`
          : "待处理",
      badgeTone: "warn",
      isCurrent: entry.sessionKey === params.selectedSessionKey,
      searchText: `${entry.title} ${entry.deviceLabel} ${entry.agentLabel}`,
      kind: "active",
      sessionKey: entry.sessionKey,
      runnerId: entry.runnerId,
    };
    if (matches(item.searchText)) results.push(item);
  }

  // 2. Flatten sessions across all devices
  const runningItems: Array<{
    deviceLabel: string;
    wsLabel: string;
    item: TreeSessionItem;
  }> = [];
  const recentItems: Array<{
    deviceLabel: string;
    wsLabel: string;
    item: TreeSessionItem;
  }> = [];

  for (const device of params.allDeviceGroups) {
    for (const agent of device.workspaces) {
      for (const ws of agent.workspaces) {
        for (const entry of ws.items) {
          const dedupeKey =
            entry.kind === "active"
              ? entry.sessionKey
              : `${entry.runnerId}/${entry.providerSessionId}`;
          if (seenKeys.has(dedupeKey)) continue;
          if (
            entry.kind === "active" &&
            entry.session.online &&
            entry.session.execution_state === "running"
          ) {
            seenKeys.add(dedupeKey);
            runningItems.push({
              deviceLabel: device.label,
              wsLabel: ws.label || workspaceLabel(entry.workspaceId),
              item: entry,
            });
          } else {
            seenKeys.add(dedupeKey);
            recentItems.push({
              deviceLabel: device.label,
              wsLabel: ws.label || workspaceLabel(entry.workspaceId),
              item: entry,
            });
          }
        }
      }
    }
  }

  for (const row of runningItems) {
    const entry = row.item;
    if (entry.kind !== "active") continue;
    const subtitleParts = [
      params.showDeviceLabel ? row.deviceLabel : "",
      entry.provider.name,
      row.wsLabel,
    ].filter(Boolean);
    const paletteItem: CommandPaletteItem = {
      id: `run-${entry.sessionKey}`,
      section: "running",
      title: entry.title,
      subtitle: subtitleParts.join(" · "),
      badge: "运行中",
      badgeTone: "live",
      isCurrent: entry.sessionKey === params.selectedSessionKey,
      searchText: `${entry.title} ${row.deviceLabel} ${entry.provider.name} ${row.wsLabel}`,
      kind: "active",
      sessionKey: entry.sessionKey,
      runnerId: entry.runnerId,
    };
    if (matches(paletteItem.searchText)) results.push(paletteItem);
  }

  recentItems.sort(
    (a, b) => (b.item.lastActivityAtMs ?? 0) - (a.item.lastActivityAtMs ?? 0),
  );

  for (const row of recentItems.slice(0, 24)) {
    const entry = row.item;
    const subtitleParts = [
      params.showDeviceLabel ? row.deviceLabel : "",
      entry.provider.name,
      row.wsLabel,
    ].filter(Boolean);
    const paletteItem: CommandPaletteItem =
      entry.kind === "active"
        ? {
            id: `act-${entry.sessionKey}`,
            section: "recent",
            title: entry.title,
            subtitle: subtitleParts.join(" · "),
            badge: entry.session.control_connected ? "已接管" : undefined,
            badgeTone: "neutral",
            isCurrent: entry.sessionKey === params.selectedSessionKey,
            searchText: `${entry.title} ${row.deviceLabel} ${entry.provider.name} ${row.wsLabel}`,
            kind: "active",
            sessionKey: entry.sessionKey,
            runnerId: entry.runnerId,
          }
        : {
            id: `cand-${entry.runnerId}-${entry.providerSessionId}`,
            section: "recent",
            title: entry.title,
            subtitle: subtitleParts.join(" · "),
            badge: "历史",
            badgeTone: "neutral",
            isCurrent: false,
            searchText: `${entry.title} ${row.deviceLabel} ${entry.provider.name} ${row.wsLabel}`,
            kind: "candidate",
            runnerId: entry.runnerId,
            workspaceId: entry.workspaceId,
            providerSessionId: entry.providerSessionId,
          };
    if (matches(paletteItem.searchText)) results.push(paletteItem);
  }

  // 3. Quick actions
  const actions: CommandPaletteItem[] = [];
  if (params.selectedSessionKey) {
    actions.push({
      id: "action-find-in-session",
      section: "action",
      title: "在当前会话中查找",
      subtitle: `快捷键 ${GLOBAL_SHORTCUTS.findInSession.label}`,
      searchText: "查找 搜索 当前会话 会话内查找 find search in session",
      kind: "action",
      actionId: "find_in_session",
    });
  }
  actions.push(
    {
      id: "action-new-session",
      section: "action",
      title: "新建任务",
      subtitle: "选择工作区并立即输入首条指令启动",
      searchText: "新建任务 新建会话 new session launch",
      kind: "action",
      actionId: "new_session",
    },
    {
      id: "action-insights",
      section: "action",
      title: "用量与能力",
      subtitle: "查看 Token 消耗统计、已接入 MCP 与插件",
      searchText: "用量 统计 能力 usage insights mcp",
      kind: "action",
      actionId: "open_insights",
    },
    {
      id: "action-settings",
      section: "action",
      title: "打开设置",
      subtitle: "外观主题、账户管理、通知与主机配置",
      searchText: "设置 偏好 主题 settings preferences",
      kind: "action",
      actionId: "open_settings",
    },
  );
  if (!params.isMobile) {
    actions.push({
      id: "action-toggle-sidebar",
      section: "action",
      title: params.sidebarCollapsed ? "展开左侧栏" : "收起左侧栏",
      subtitle: `快捷键 ${GLOBAL_SHORTCUTS.toggleSidebar.label}`,
      searchText: "侧边栏 sidebar toggle collapse expand",
      kind: "action",
      actionId: "toggle_sidebar",
    });
  }
  for (const act of actions) {
    if (matches(act.searchText)) results.push(act);
  }

  return results;
}
