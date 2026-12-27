import type { AgentPlugin } from "@agent-pulse/contracts";
import { getDeviceLabel } from "../../lib/session-tree";
import type { DeviceRecord } from "../../lib/types";

export const OFFICIAL_PLUGIN_REGISTRY_URL =
  "https://raw.githubusercontent.com/xiaoran7/agenthub-plugins/main/registry.json";

export const OFFLINE_ACTION_TOOLTIP = "目标电脑当前离线，请上线后再操作";
export const OFFLINE_RUNNER_NOTICE =
  "目标电脑当前离线，刷新目录、保存仓库、安装、启用/停用与卸载等插件管理操作均需电脑上线后执行。";

export type PluginCategoryKey = "agent" | "gateway" | "tool";
export type PluginCategoryFilter = "all" | PluginCategoryKey;

export interface PluginCategoryMeta {
  key: PluginCategoryKey;
  label: string;
}

export interface PluginRegistryTrust {
  kind: "official" | "custom" | "unknown";
  label: string;
  detail: string;
  host?: string;
  url?: string;
}

export interface PluginSourceTrust {
  kind: "official" | "custom" | "unknown";
  label: string;
  host?: string;
}

export interface PendingPluginUninstall {
  runnerId: string;
  runnerLabel: string;
  pluginId: string;
  pluginName: string;
  category?: string;
}

const CAP_LABELS: ReadonlyArray<
  readonly [keyof NonNullable<AgentPlugin["capabilities"]>, string]
> = [
  ["discover", "发现会话"],
  ["launch", "远程启动"],
  ["resume", "恢复会话"],
  ["models", "模型列表"],
  ["history", "历史消息"],
  ["approvals", "审批交互"],
];

const CATEGORY_META: Record<PluginCategoryKey, PluginCategoryMeta> = {
  agent: { key: "agent", label: "智能体" },
  gateway: { key: "gateway", label: "网关" },
  tool: { key: "tool", label: "工具" },
};

const OFFICIAL_REPO_PREFIX = "/xiaoran7/agenthub-plugins/";

function parseHost(rawUrl: string): string | undefined {
  try {
    const parsed = new URL(rawUrl);
    return parsed.host || undefined;
  } catch {
    return undefined;
  }
}

function isOfficialPluginUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== "https:") return false;
    return (
      (parsed.hostname === "raw.githubusercontent.com" ||
        parsed.hostname === "github.com") &&
      parsed.pathname.startsWith(OFFICIAL_REPO_PREFIX)
    );
  } catch {
    return false;
  }
}

export function normalizePluginCategory(
  category: string | undefined,
): PluginCategoryKey {
  const normalized = (category ?? "").trim().toLowerCase();
  if (normalized === "gateway") return "gateway";
  if (normalized === "tool") return "tool";
  return "agent";
}

export function getPluginCategoryMeta(
  category: string | undefined,
): PluginCategoryMeta {
  return CATEGORY_META[normalizePluginCategory(category)];
}

export function getPluginCapabilityChips(
  plugin: Pick<AgentPlugin, "capabilities">,
): string[] {
  return CAP_LABELS.filter(([k]) => plugin.capabilities?.[k] === true).map(
    ([, label]) => label,
  );
}

export function classifyPluginRegistryUrl(
  registryUrl: string | undefined,
): PluginRegistryTrust {
  const trimmed = (registryUrl ?? "").trim();
  if (!trimmed) {
    return {
      kind: "unknown",
      label: "来源待确认",
      detail: "尚未获取当前电脑的插件仓库配置，同步快照后再确认来源。",
    };
  }
  if (trimmed === OFFICIAL_PLUGIN_REGISTRY_URL) {
    return {
      kind: "official",
      label: "官方插件源",
      detail: "当前使用 AgentHub 官方插件仓库，安装前已做来源校验。",
      url: OFFICIAL_PLUGIN_REGISTRY_URL,
    };
  }
  const host = parseHost(trimmed);
  return {
    kind: "custom",
    label: "自定义第三方源",
    detail: "当前使用第三方插件仓库，安装前请确认来源与代码可信。",
    ...(host ? { host } : {}),
    url: trimmed,
  };
}

export function classifyPluginSource(
  plugin: Pick<AgentPlugin, "sourceUrl">,
  activeRegistryUrl: string | undefined,
): PluginSourceTrust {
  const registryTrust = classifyPluginRegistryUrl(activeRegistryUrl);
  const sourceUrl = (plugin.sourceUrl ?? "").trim();
  if (registryTrust.kind === "custom") {
    const host =
      (sourceUrl ? parseHost(sourceUrl) : undefined) ?? registryTrust.host;
    return {
      kind: "custom",
      label: "第三方源",
      ...(host ? { host } : {}),
    };
  }
  if (sourceUrl && !isOfficialPluginUrl(sourceUrl)) {
    const host = parseHost(sourceUrl);
    return {
      kind: "custom",
      label: "外部来源",
      ...(host ? { host } : {}),
    };
  }
  if (registryTrust.kind === "unknown") {
    return {
      kind: "unknown",
      label: "来源未知",
    };
  }
  return {
    kind: "official",
    label: "官方源",
  };
}

export function countPluginsByCategory(
  plugins: readonly Pick<AgentPlugin, "category">[],
): Record<PluginCategoryFilter, number> {
  const counts: Record<PluginCategoryFilter, number> = {
    all: plugins.length,
    agent: 0,
    gateway: 0,
    tool: 0,
  };
  for (const plugin of plugins) {
    counts[normalizePluginCategory(plugin.category)] += 1;
  }
  return counts;
}

export function filterPlugins(
  plugins: readonly AgentPlugin[],
  query: string,
  categoryFilter: PluginCategoryFilter,
): AgentPlugin[] {
  const needle = query.trim().toLowerCase();
  return plugins.filter((plugin) => {
    const categoryKey = normalizePluginCategory(plugin.category);
    if (categoryFilter !== "all" && categoryKey !== categoryFilter) {
      return false;
    }
    if (!needle) return true;
    const categoryLabel = CATEGORY_META[categoryKey].label;
    const haystack = [
      plugin.displayName ?? "",
      plugin.name,
      plugin.id,
      plugin.description,
      plugin.category,
      categoryKey,
      categoryLabel,
      ...(plugin.aliases ?? []),
    ]
      .join(" ")
      .toLowerCase();
    return haystack.includes(needle);
  });
}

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

export function getPluginBadgeState(
  plugin: Pick<
    AgentPlugin,
    "enabled" | "runtimeStatus" | "available" | "error"
  >,
): {
  tone: "disabled" | "downloading" | "error" | "ready";
  label: string;
} {
  if (!plugin.enabled) {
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
  if (plugin.runtimeStatus === "ready") {
    return { tone: "ready", label: "就绪 · 已启用" };
  }
  return { tone: "ready", label: "已启用" };
}

export function createPendingPluginUninstall(
  runnerId: string,
  plugin: Pick<AgentPlugin, "id" | "displayName" | "name"> & {
    category?: string | undefined;
  },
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
    ...(plugin.category !== undefined ? { category: plugin.category } : {}),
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
  target: Pick<PendingPluginUninstall, "pluginName" | "runnerLabel"> & {
    category?: string | undefined;
  },
  busy: boolean,
): {
  title: string;
  description: string;
  confirmLabel: string;
  cancelLabel: string;
} {
  const runner = target.runnerLabel || "当前电脑";
  const category = normalizePluginCategory(target.category);
  const description =
    category === "gateway"
      ? `将从 ${runner} 卸载网关插件 "${target.pluginName}"，卸载后该插件提供的网关转发与接入能力将停止；如需继续使用可从可用目录重新安装。`
      : category === "tool"
        ? `将从 ${runner} 卸载工具插件 "${target.pluginName}"，卸载后该插件提供的扩展工具能力将不可用；如需继续使用可从可用目录重新安装。`
        : `将从 ${runner} 卸载智能体插件 "${target.pluginName}"，之后无法通过该插件发起或恢复会话；如需继续使用可从可用目录重新安装。`;
  return {
    title: `卸载插件 "${target.pluginName}"？`,
    description,
    confirmLabel: busy ? "卸载中…" : "确认卸载",
    cancelLabel: "取消",
  };
}
