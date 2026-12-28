import type {
  AgentPlugin,
  PluginActionRequest,
  PluginCapabilities,
  RemotePluginsResponse,
} from "@agent-pulse/contracts";
import { ApiError } from "../../lib/api";
import { getDeviceLabel } from "../../lib/session-tree";
import type { DeviceRecord } from "../../lib/types";
import { getPluginCapabilityChips } from "./plugin-catalog-model";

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

export {
  PLUGIN_CAPABILITY_LABELS,
  createPendingPluginUninstall,
  getPluginUninstallConfirmCopy,
  isPendingPluginUninstallValid,
  type PendingPluginUninstall,
} from "./plugin-catalog-model";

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
  capabilities: Partial<PluginCapabilities> | undefined,
): string[] {
  return getPluginCapabilityChips({ capabilities });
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
    capabilities: getPluginCapabilityLabels(plugin.capabilities),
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
  const securityWarning =
    "安全提示：插件会在本机以无沙箱宿主子进程方式运行，请仅从受信任来源安装或升级。";
  return {
    title:
      target.mode === "upgrade"
        ? `升级插件 "${target.pluginName}"？`
        : `安装插件 "${target.pluginName}"？`,
    description: `将在 ${runner} 上${actionVerb} "${target.pluginName}"。类型：${category}；版本：${versionText}；来源：${origin}；声明能力：${capsText}。${disabledNote}${securityWarning}`,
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

function formatRunnerVersionTooOldError(trimmed: string): string {
  const requiredMatch =
    /requires\s*>=\s*v?([0-9]+(?:\.[0-9]+)*(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?)/i.exec(
      trimmed,
    );
  const currentMatch =
    /current\s+v?([0-9]+(?:\.[0-9]+)*(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?)/i.exec(
      trimmed,
    );
  const required = requiredMatch?.[1] ? `v${requiredMatch[1]}` : "";
  const current = currentMatch?.[1] ? `v${currentMatch[1]}` : "";
  if (required && current) {
    return `目标电脑客户端版本过低（当前 ${current}，插件要求 ${required} 及以上），请升级客户端后重试。`;
  }
  if (required) {
    return `目标电脑客户端版本过低（插件要求 ${required} 及以上），请升级客户端后重试。`;
  }
  return "目标电脑客户端版本过低，请升级客户端后重试。";
}

const PLUGIN_ACTION_ERROR_PREFIX_RULES: ReadonlyArray<
  readonly [readonly string[], string]
> = [
  [
    ["invalid_min_runner_version"],
    "插件清单中声明的最低客户端版本格式无效，请联系插件作者或更换版本后重试。",
  ],
  [
    ["invalid_runner_version"],
    "无法识别目标电脑的客户端版本号，请升级或重新安装客户端后重试。",
  ],
  [
    ["plugin_probe_failed"],
    "插件启动后的健康检查未通过，已中止操作；请确认目标电脑已安装所需运行环境后重试。",
  ],
  [
    ["plugin_start_failed"],
    "插件进程启动失败，请确认目标电脑已安装所需运行环境并检查插件配置后重试。",
  ],
  [["plugin_too_many_files"], "插件包含的文件数量超出安全限制，无法安装。"],
  [["plugin_not_installed"], "该插件尚未在目标电脑上安装，请刷新列表后重试。"],
  [
    ["forbidden_private_plugin_host", "forbidden_private_plugin_ip"],
    "安全策略禁止从本机或内网地址下载插件，请改用受信任的公网 HTTPS 地址。",
  ],
  [
    ["remote_url_credentials_forbidden"],
    "插件地址不允许包含用户名或密码凭据，请移除地址中的凭据信息后重试。",
  ],
  [
    ["insecure_plugin_url_scheme"],
    "插件地址必须使用 HTTPS 安全协议，请更换为 HTTPS 地址后重试。",
  ],
  [
    ["unsupported_plugin_url_scheme"],
    "插件地址使用了不支持的协议，请使用有效的 HTTPS 地址后重试。",
  ],
  [
    ["remote_url_missing_host"],
    "插件地址缺少有效的主机名，请检查仓库或下载地址后重试。",
  ],
  [
    ["unresolvable_plugin_host"],
    "无法解析插件仓库或下载地址的域名，请检查网络连接和地址拼写后重试。",
  ],
  [
    ["forbidden_runtime_command"],
    "插件声明的运行命令被安全策略禁止，无法安装或启动。",
  ],
  [
    ["forbidden_node_runtime_arg"],
    "插件声明了受限的 Node 运行参数，已被安全策略拦截。",
  ],
  [
    ["forbidden_plugin_env_key"],
    "插件声明了受限的环境变量配置，已被安全策略拦截。",
  ],
  [
    ["missing_runtime_command"],
    "插件清单缺少有效的启动命令配置，无法安装或运行。",
  ],
  [
    ["missing_node_entrypoint", "missing_plugin_entrypoint"],
    "插件缺少启动入口文件，请检查插件包和启动命令后重试。",
  ],
  [
    ["invalid_node_entrypoint"],
    "插件的 Node 入口文件配置无效（仅支持 .js 或 .mjs 文件），无法安装或运行。",
  ],
  [
    ["unsafe_plugin_entrypoint_symlink", "unsafe_plugin_entrypoint_escape"],
    "插件入口文件路径不安全（包含符号链接或越界路径），已被安全策略拦截。",
  ],
  [
    ["unsafe_plugin_file_path", "unsafe_plugin_file_segment"],
    "插件包内包含不安全的文件路径，已中止安装。",
  ],
];

function matchKnownPluginActionError(trimmed: string): string | undefined {
  const lower = trimmed.toLowerCase();
  if (
    lower.includes("rollback_move_failed_dir") ||
    lower.includes("rollback_restore_backup")
  ) {
    return "插件安装或升级失败，且自动回滚未能完整恢复旧版本；请检查目标电脑上的插件目录文件是否被占用后重试。";
  }
  if (lower.startsWith("runner_version_too_old")) {
    return formatRunnerVersionTooOldError(trimmed);
  }
  for (const [prefixes, message] of PLUGIN_ACTION_ERROR_PREFIX_RULES) {
    if (prefixes.some((prefix) => lower.startsWith(prefix))) {
      return message;
    }
  }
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
  if (lower.startsWith("untrusted_local_source_url")) {
    return "当前安全策略默认禁止从本机目录直接安装插件；如需本地开发调试，请先设置 AGENTHUB_ALLOW_INSECURE_PLUGIN_REGISTRY=1。";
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
  if (lower === "invalid_response") {
    return "网关返回了无法解析的插件操作结果，请刷新后重试。";
  }
  return undefined;
}

export function translatePluginActionError(rawError?: string): string {
  const trimmed = rawError?.trim() ?? "";
  if (!trimmed) {
    return "插件操作失败，请稍后重试。";
  }
  return matchKnownPluginActionError(trimmed) ?? `操作失败：${trimmed}`;
}

export interface PluginFailureTarget {
  runner: string;
  pluginId: string;
}

export function resolveSectionPluginActionError(params: {
  actionError: string | undefined;
  selectedRunner: string;
  latestPluginFailure: PluginFailureTarget | undefined;
  pluginFailures: Record<string, PluginActionFailure>;
  visiblePluginIds: ReadonlySet<string>;
}): string | undefined {
  if (params.actionError !== undefined) {
    return params.actionError;
  }
  const latest = params.latestPluginFailure;
  if (!latest || latest.runner !== params.selectedRunner) {
    return undefined;
  }
  const failure = params.pluginFailures[`${latest.runner}:${latest.pluginId}`];
  if (!failure) {
    return undefined;
  }
  return params.visiblePluginIds.has(latest.pluginId)
    ? undefined
    : failure.message;
}

export function resolvePluginActionErrorMessage(
  err: unknown,
  fallbackDescribe: (error: unknown) => string,
): string {
  if (err instanceof ApiError) {
    const code = err.code.trim();
    if (code) {
      const translated = matchKnownPluginActionError(code);
      if (translated !== undefined) {
        return translated;
      }
    }
  }
  return fallbackDescribe(err);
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
