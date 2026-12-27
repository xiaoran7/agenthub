import type {
  AgentPlugin,
  PluginActionRequest,
  RemotePluginsResponse,
} from "@agent-pulse/contracts";
import { getDeviceLabel } from "../../lib/session-tree";
import type { DeviceRecord } from "../../lib/types";

export const DEFAULT_PLUGIN_REGISTRY_URL =
  "https://raw.githubusercontent.com/xiaoran7/agenthub-plugins/main/registry.json";

export const OFFLINE_ACTION_TOOLTIP = "目标电脑当前离线，请上线后再操作";
export const OFFLINE_RUNNER_NOTICE =
  "目标电脑当前离线，刷新目录、保存仓库、安装、启用/停用与卸载等插件管理操作均需电脑上线后执行。";

export function getPluginActionBlockReason(
  targetRunner: string,
  activeDevices: readonly Pick<DeviceRecord, "device_id" | "online">[],
): string | undefined {
  if (!targetRunner) {
    return "请先选择一台在线电脑。";
  }
  const dev = activeDevices.find((d) => d.device_id === targetRunner);
  if (dev !== undefined && !dev.online) {
    return OFFLINE_RUNNER_NOTICE;
  }
  return undefined;
}

export interface PendingPluginUninstall {
  runnerId: string;
  runnerLabel: string;
  pluginId: string;
  pluginName: string;
}

export function createPendingPluginUninstall(
  runnerId: string,
  plugin: Pick<AgentPlugin, "id" | "displayName" | "name">,
  activeDevices: readonly Pick<
    DeviceRecord,
    "device_id" | "display_name" | "online"
  >[],
): PendingPluginUninstall | undefined {
  if (!runnerId) return undefined;
  const dev = activeDevices.find((d) => d.device_id === runnerId);
  if (dev && !dev.online) return undefined;
  return {
    runnerId,
    runnerLabel: getDeviceLabel(
      runnerId,
      dev ? { device_name: dev.display_name } : null,
    ),
    pluginId: plugin.id,
    pluginName: plugin.displayName || plugin.name,
  };
}

export function isPendingPluginUninstallValid(
  pending: PendingPluginUninstall,
  state: {
    selectedRunner: string;
    runnerIds: readonly string[];
    activeDevices: readonly Pick<DeviceRecord, "device_id" | "online">[];
    installedPluginIds: readonly string[];
  },
): boolean {
  if (!pending.runnerId || state.selectedRunner !== pending.runnerId) {
    return false;
  }
  if (!state.runnerIds.includes(pending.runnerId)) {
    return false;
  }
  const dev = state.activeDevices.find((d) => d.device_id === pending.runnerId);
  if (dev && !dev.online) {
    return false;
  }
  return state.installedPluginIds.includes(pending.pluginId);
}

export function getPluginUninstallConfirmCopy(
  target: Pick<PendingPluginUninstall, "pluginName" | "runnerLabel">,
  busy: boolean,
): {
  title: string;
  description: string;
  confirmLabel: string;
  cancelLabel: string;
} {
  const runner = target.runnerLabel || "当前电脑";
  return {
    title: `卸载插件 "${target.pluginName}"？`,
    description: `将从 ${runner} 卸载 "${target.pluginName}"，之后无法通过该插件发起或恢复会话；如需继续使用可从可用目录重新安装。`,
    confirmLabel: busy ? "卸载中…" : "确认卸载",
    cancelLabel: "取消",
  };
}

export const PLUGIN_CAPABILITY_LABELS: ReadonlyArray<
  readonly [keyof NonNullable<AgentPlugin["capabilities"]>, string]
> = [
  ["discover", "发现会话"],
  ["launch", "远程启动"],
  ["resume", "恢复会话"],
  ["models", "模型列表"],
  ["history", "历史消息"],
  ["approvals", "审批交互"],
];

export type PluginBadgeTone =
  "running" | "idle" | "ready" | "downloading" | "disabled" | "error";

export interface PluginBadgeState {
  tone: PluginBadgeTone;
  label: string;
}

export interface PendingPluginInstall {
  mode: "install" | "upgrade";
  runnerId: string;
  runnerLabel: string;
  pluginId: string;
  pluginName: string;
  category: string;
  targetVersion: string;
  installedVersion?: string;
  enabled?: boolean;
  registryUrl?: string;
  sourceUrl?: string;
  capabilities: string[];
}

export interface PluginActionFailure {
  pluginId: string;
  message: string;
  request: PluginActionRequest;
  okMessage: string;
  busyKey: string;
}

export type PluginFailureRetryPlan =
  | {
      kind: "confirm-install";
      plugin: AgentPlugin;
      mode: "install" | "upgrade";
    }
  | {
      kind: "confirm-uninstall";
      plugin: AgentPlugin;
    }
  | {
      kind: "run-action";
      failure: PluginActionFailure;
    }
  | {
      kind: "stale";
      message: string;
    };

export function resolvePluginFailureRetry(
  failure: PluginActionFailure,
  currentPlugin: AgentPlugin | undefined,
): PluginFailureRetryPlan {
  if (failure.request.action === "install") {
    if (!currentPlugin) {
      return {
        kind: "stale",
        message: "当前目录中未找到该插件，请刷新目录后重试。",
      };
    }
    if (currentPlugin.installed === false) {
      return {
        kind: "confirm-install",
        plugin: currentPlugin,
        mode: "install",
      };
    }
    if (hasPluginUpgradeAvailable(currentPlugin)) {
      return {
        kind: "confirm-install",
        plugin: currentPlugin,
        mode: "upgrade",
      };
    }
    return {
      kind: "stale",
      message: "插件状态或目录版本已变化，无需继续安装或升级。",
    };
  }
  if (failure.request.action === "uninstall") {
    if (!currentPlugin || currentPlugin.installed === false) {
      return {
        kind: "stale",
        message: "该插件当前未安装，无需继续卸载。",
      };
    }
    return {
      kind: "confirm-uninstall",
      plugin: currentPlugin,
    };
  }
  return {
    kind: "run-action",
    failure,
  };
}

export function omitPluginFailure(
  prev: Record<string, PluginActionFailure>,
  key: string,
): Record<string, PluginActionFailure> {
  if (!(key in prev)) return prev;
  const next = { ...prev };
  delete next[key];
  return next;
}

export function getPluginBadgeState(
  plugin: Pick<
    AgentPlugin,
    "enabled" | "runtimeStatus" | "available" | "error"
  >,
): PluginBadgeState {
  if (!plugin.enabled || plugin.runtimeStatus === "disabled") {
    return { tone: "disabled", label: "已停用" };
  }
  if (plugin.runtimeStatus === "downloading") {
    return { tone: "downloading", label: "下载校验中…" };
  }
  if (plugin.available === false) {
    return { tone: "error", label: "已启用 · 缺少本机运行程序" };
  }
  if (plugin.runtimeStatus === "error" || Boolean(plugin.error)) {
    return { tone: "error", label: "已启用 · 异常" };
  }
  if (plugin.runtimeStatus === "running") {
    return { tone: "running", label: "运行中" };
  }
  if (plugin.runtimeStatus === "idle") {
    return { tone: "idle", label: "空闲 · 已启用" };
  }
  if (plugin.runtimeStatus === "ready") {
    return { tone: "ready", label: "就绪 · 已启用" };
  }
  return { tone: "ready", label: "已启用" };
}

interface ParsedPluginVersion {
  core: number[];
  prerelease: string[];
}

function parsePluginVersion(raw: string): ParsedPluginVersion | undefined {
  const trimmed = raw.trim().replace(/^[vV]/, "");
  if (!trimmed) return undefined;
  const withoutBuild = trimmed.split("+", 1)[0] ?? "";
  if (!withoutBuild) return undefined;
  const dashIdx = withoutBuild.indexOf("-");
  const corePart = dashIdx >= 0 ? withoutBuild.slice(0, dashIdx) : withoutBuild;
  const prereleasePart = dashIdx >= 0 ? withoutBuild.slice(dashIdx + 1) : "";
  if (!/^\d+(?:\.\d+)*$/.test(corePart)) return undefined;
  const core = corePart.split(".").map((part) => Number.parseInt(part, 10));
  if (core.some((part) => !Number.isSafeInteger(part))) return undefined;
  if (dashIdx >= 0 && !prereleasePart) return undefined;
  const prerelease = prereleasePart ? prereleasePart.split(".") : [];
  if (prerelease.some((id) => id.length === 0)) return undefined;
  return { core, prerelease };
}

export function comparePluginVersions(
  left: string,
  right: string,
): number | undefined {
  const a = parsePluginVersion(left);
  const b = parsePluginVersion(right);
  if (!a || !b) return undefined;
  const maxLen = Math.max(a.core.length, b.core.length);
  for (let i = 0; i < maxLen; i += 1) {
    const av = a.core[i] ?? 0;
    const bv = b.core[i] ?? 0;
    if (av !== bv) return av > bv ? 1 : -1;
  }
  const aPre = a.prerelease;
  const bPre = b.prerelease;
  if (aPre.length === 0 && bPre.length === 0) return 0;
  if (aPre.length === 0) return 1;
  if (bPre.length === 0) return -1;
  const preLen = Math.max(aPre.length, bPre.length);
  for (let i = 0; i < preLen; i += 1) {
    const ai = aPre[i];
    const bi = bPre[i];
    if (ai === undefined) return -1;
    if (bi === undefined) return 1;
    if (ai === bi) continue;
    const aNum = /^\d+$/.test(ai);
    const bNum = /^\d+$/.test(bi);
    if (aNum && bNum) {
      const an = Number.parseInt(ai, 10);
      const bn = Number.parseInt(bi, 10);
      if (an !== bn) return an > bn ? 1 : -1;
      continue;
    }
    if (aNum !== bNum) return aNum ? -1 : 1;
    return ai > bi ? 1 : -1;
  }
  return 0;
}

export function hasPluginUpgradeAvailable(
  plugin: Pick<AgentPlugin, "installed" | "installedVersion" | "version">,
): boolean {
  if (plugin.installed === false) return false;
  const installed = plugin.installedVersion?.trim() ?? "";
  const latest = plugin.version?.trim() ?? "";
  if (!installed || !latest) return false;
  const cmp = comparePluginVersions(latest, installed);
  return cmp !== undefined && cmp > 0;
}

export function getPluginCapabilityLabels(
  capabilities: AgentPlugin["capabilities"],
  includeDefaultWhenMissing = true,
): string[] {
  if (!capabilities) {
    return includeDefaultWhenMissing
      ? PLUGIN_CAPABILITY_LABELS.map(([, label]) => label)
      : [];
  }
  return PLUGIN_CAPABILITY_LABELS.filter(
    ([k]) => capabilities[k] !== false,
  ).map(([, label]) => label);
}

export function formatPluginCategory(category?: string): string {
  const normalized = category?.trim().toLowerCase() ?? "";
  switch (normalized) {
    case "agent":
      return "智能体插件 (agent)";
    case "gateway":
      return "网关插件 (gateway)";
    case "tool":
      return "工具插件 (tool)";
    default:
      return normalized ? `扩展插件 (${normalized})` : "扩展插件";
  }
}

function normalizePluginRegistryOrigin(registryUrl?: string): string {
  const trimmed = registryUrl?.trim() ?? "";
  if (!trimmed || trimmed === DEFAULT_PLUGIN_REGISTRY_URL) {
    return DEFAULT_PLUGIN_REGISTRY_URL;
  }
  return trimmed;
}

export function formatPluginRegistryOrigin(registryUrl?: string): string {
  const normalized = normalizePluginRegistryOrigin(registryUrl);
  if (normalized === DEFAULT_PLUGIN_REGISTRY_URL) {
    return "官方默认插件仓库";
  }
  return `自定义仓库（${normalized}）`;
}

export function createPendingPluginInstall(
  runnerId: string,
  plugin: Pick<
    AgentPlugin,
    | "id"
    | "name"
    | "displayName"
    | "category"
    | "version"
    | "installedVersion"
    | "enabled"
    | "sourceUrl"
    | "capabilities"
  >,
  mode: "install" | "upgrade",
  registryUrl: string | undefined,
  activeDevices: readonly Pick<
    DeviceRecord,
    "device_id" | "display_name" | "online"
  >[],
): PendingPluginInstall | undefined {
  if (!runnerId) return undefined;
  const dev = activeDevices.find((d) => d.device_id === runnerId);
  if (dev && !dev.online) return undefined;
  const trimmedRegistry = registryUrl?.trim();
  const trimmedInstalled = plugin.installedVersion?.trim();
  const trimmedSourceUrl = plugin.sourceUrl?.trim();
  return {
    mode,
    runnerId,
    runnerLabel: getDeviceLabel(
      runnerId,
      dev ? { device_name: dev.display_name } : null,
    ),
    pluginId: plugin.id,
    pluginName: plugin.displayName || plugin.name,
    category: plugin.category,
    targetVersion: plugin.version.trim(),
    ...(trimmedInstalled ? { installedVersion: trimmedInstalled } : {}),
    ...(mode === "upgrade" ? { enabled: Boolean(plugin.enabled) } : {}),
    ...(trimmedRegistry ? { registryUrl: trimmedRegistry } : {}),
    ...(trimmedSourceUrl ? { sourceUrl: trimmedSourceUrl } : {}),
    capabilities: getPluginCapabilityLabels(plugin.capabilities, false),
  };
}

export function isPendingPluginInstallValid(
  pending: PendingPluginInstall,
  state: {
    selectedRunner: string;
    runnerIds: readonly string[];
    activeDevices: readonly Pick<DeviceRecord, "device_id" | "online">[];
    plugins: readonly Pick<
      AgentPlugin,
      | "id"
      | "installed"
      | "installedVersion"
      | "version"
      | "sourceUrl"
      | "enabled"
    >[];
    registryUrl?: string | undefined;
  },
): boolean {
  if (!pending.runnerId || state.selectedRunner !== pending.runnerId) {
    return false;
  }
  if (!state.runnerIds.includes(pending.runnerId)) {
    return false;
  }
  const dev = state.activeDevices.find((d) => d.device_id === pending.runnerId);
  if (dev && !dev.online) {
    return false;
  }
  if (
    normalizePluginRegistryOrigin(state.registryUrl) !==
    normalizePluginRegistryOrigin(pending.registryUrl)
  ) {
    return false;
  }
  const current = state.plugins.find((p) => p.id === pending.pluginId);
  if (!current) return false;
  if (current.version.trim() !== pending.targetVersion.trim()) {
    return false;
  }
  if ((current.sourceUrl?.trim() ?? "") !== (pending.sourceUrl?.trim() ?? "")) {
    return false;
  }
  if (pending.mode === "install") {
    return current.installed === false;
  }
  if (
    pending.enabled !== undefined &&
    Boolean(current.enabled) !== pending.enabled
  ) {
    return false;
  }
  return (
    hasPluginUpgradeAvailable(current) &&
    (current.installedVersion?.trim() ?? "") ===
      (pending.installedVersion?.trim() ?? "")
  );
}

export function buildPluginInstallActionRequest(
  target: Pick<PendingPluginInstall, "mode" | "pluginId" | "enabled">,
): PluginActionRequest {
  if (target.mode === "install") {
    return { action: "install", plugin_id: target.pluginId, enabled: true };
  }
  if (target.enabled === false) {
    return { action: "install", plugin_id: target.pluginId, enabled: false };
  }
  return { action: "install", plugin_id: target.pluginId };
}

export function getPluginInstallSuccessMessage(
  target: Pick<
    PendingPluginInstall,
    "mode" | "runnerLabel" | "pluginName" | "targetVersion" | "enabled"
  >,
): string {
  if (target.mode === "upgrade") {
    const suffix = target.enabled === false ? "（仍保持停用）" : "";
    return `已在 ${target.runnerLabel} 上将插件 ${target.pluginName} 升级至 v${target.targetVersion}${suffix}。`;
  }
  return `已在 ${target.runnerLabel} 上安装并启用插件 ${target.pluginName}。`;
}

export function getPluginInstallConfirmCopy(
  target: PendingPluginInstall,
  busy: boolean,
): {
  title: string;
  description: string;
  confirmLabel: string;
  cancelLabel: string;
} {
  const runner = target.runnerLabel || "当前电脑";
  const category = formatPluginCategory(target.category);
  const versionText =
    target.mode === "upgrade" && target.installedVersion
      ? `v${target.installedVersion} -> v${target.targetVersion}`
      : `v${target.targetVersion}`;
  const origin = formatPluginRegistryOrigin(target.registryUrl);
  const capsText =
    target.capabilities.length > 0
      ? target.capabilities.join("、")
      : "未声明额外能力";
  const actionVerb = target.mode === "upgrade" ? "升级" : "安装并启用";
  const disabledNote =
    target.mode === "upgrade" && target.enabled === false
      ? "升级后将保持停用状态。"
      : "";
  return {
    title:
      target.mode === "upgrade"
        ? `升级插件 "${target.pluginName}"？`
        : `安装插件 "${target.pluginName}"？`,
    description: `将在 ${runner} 上${actionVerb} "${target.pluginName}"。类型：${category}；版本：${versionText}；来源：${origin}；声明能力：${capsText}。${disabledNote}`,
    confirmLabel:
      target.mode === "upgrade"
        ? busy
          ? "升级中…"
          : "确认升级"
        : busy
          ? "安装中…"
          : "确认安装",
    cancelLabel: "取消",
  };
}

export function translatePluginActionError(rawError?: string): string {
  const trimmed = rawError?.trim() ?? "";
  if (!trimmed) {
    return "插件操作失败，请稍后重试。";
  }
  const lower = trimmed.toLowerCase();
  if (
    lower.startsWith("untrusted_remote_registry_origin") ||
    lower.startsWith("untrusted_plugin_child_url") ||
    lower.startsWith("forbidden_local_child_url")
  ) {
    return "插件来源地址不受信任，已阻止下载。";
  }
  if (lower.startsWith("local_source_forbidden_for_remote_policy")) {
    return "当前安全策略不允许通过远程安装本地路径插件。";
  }
  if (
    lower.includes("sha256") ||
    lower.includes("checksum") ||
    lower.includes("digest")
  ) {
    return "插件文件校验失败（摘要不匹配），已中止安装。";
  }
  if (
    lower.startsWith("download_exceeded_limit") ||
    lower.startsWith("plugin_total_size_exceeded") ||
    lower.startsWith("local_file_too_large")
  ) {
    return "插件体积超出安全限制，无法安装。";
  }
  if (
    lower.startsWith("download_http_status") ||
    lower.startsWith("download_failed") ||
    lower.startsWith("download_read_failed") ||
    lower.startsWith("download_too_many_redirects") ||
    lower.startsWith("download_redirect_missing_location")
  ) {
    return "下载插件文件失败，请检查网络连接或仓库地址后重试。";
  }
  if (
    lower.startsWith("invalid_registry_json") ||
    lower.startsWith("invalid_registry_url") ||
    lower.startsWith("invalid_source_url") ||
    lower.startsWith("invalid_child_url") ||
    lower.startsWith("invalid_remote_url")
  ) {
    return "插件仓库地址或目录清单格式无效，请检查仓库配置后重试。";
  }
  if (
    lower.startsWith("missing_plugin_manifest") ||
    lower.startsWith("invalid_plugin_manifest") ||
    lower.startsWith("plugin_registry_missing_files")
  ) {
    return "插件包缺少有效清单或必需文件，无法安装。";
  }
  if (
    lower.startsWith("plugin_not_found") ||
    lower.startsWith("unknown_plugin")
  ) {
    return "未在目标电脑或目录中找到该插件，请刷新目录后重试。";
  }
  if (
    lower.startsWith("backup_existing_plugin") ||
    lower.startsWith("activate_plugin_dir") ||
    lower.startsWith("remove_plugin_dir")
  ) {
    return "更新或移除目标电脑上的插件目录失败，请确认文件未被占用后重试。";
  }
  if (lower === "runner_offline") {
    return "目标电脑当前离线，请上线后重试。";
  }
  if (lower === "plugin_permission_denied") {
    return "当前账号没有管理插件的权限。";
  }
  if (lower.startsWith("unsupported_plugin_action")) {
    return "目标电脑暂不支持此插件操作，请升级客户端后重试。";
  }
  return `操作失败：${trimmed}`;
}

export function reconcileRemotePluginsResponse(
  prev: RemotePluginsResponse | undefined,
  targetRunner: string,
  res: { registry_url?: string; plugins: AgentPlugin[] },
): RemotePluginsResponse {
  const nextRunners = [...(prev?.runners ?? [])];
  const idx = nextRunners.findIndex((r) => r.runner === targetRunner);
  const snap = {
    runner: targetRunner,
    ...(res.registry_url ? { registry_url: res.registry_url } : {}),
    updated_at: new Date().toISOString(),
    plugins: res.plugins,
  };
  if (idx >= 0) nextRunners[idx] = snap;
  else nextRunners.push(snap);

  const byId = new Map<string, AgentPlugin>();
  for (const r of nextRunners) {
    for (const p of r.plugins) {
      const cur = byId.get(p.id);
      if (
        !cur ||
        (!cur.installed && p.installed) ||
        (!cur.enabled && p.enabled)
      ) {
        byId.set(p.id, p);
      }
    }
  }
  return {
    plugins: [...byId.values()],
    runners: nextRunners,
  };
}
