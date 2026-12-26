import type { AgentPlugin } from "@agent-pulse/contracts";
import { getDeviceLabel } from "../../lib/session-tree";
import type { DeviceRecord } from "../../lib/types";

export const OFFLINE_ACTION_TOOLTIP = "目标电脑当前离线，请上线后再操作";
export const OFFLINE_RUNNER_NOTICE =
  "目标电脑当前离线，刷新目录、保存仓库、安装、启用/停用与卸载等插件管理操作均需电脑上线后执行。";

export function resolveInitialPluginRunner(
  devices: readonly DeviceRecord[] | undefined,
  preferredRunnerId?: string,
): string {
  const initialActive = (devices ?? []).filter((d) => !d.revoked);
  if (
    preferredRunnerId &&
    initialActive.some((d) => d.device_id === preferredRunnerId)
  ) {
    return preferredRunnerId;
  }
  if (initialActive.length > 0) {
    return (
      initialActive.find((d) => d.online)?.device_id ??
      initialActive[0]!.device_id
    );
  }
  return "";
}

export function resolvePreferredPluginRunnerSync(params: {
  preferredRunnerId?: string | undefined;
  lastAppliedPreferredId?: string | undefined;
  runnerIds: readonly string[];
}): {
  nextRunnerId?: string;
  nextLastAppliedPreferredId?: string | undefined;
} {
  const { preferredRunnerId, lastAppliedPreferredId, runnerIds } = params;
  if (!preferredRunnerId) {
    return { nextLastAppliedPreferredId: undefined };
  }
  if (
    preferredRunnerId !== lastAppliedPreferredId &&
    runnerIds.includes(preferredRunnerId)
  ) {
    return {
      nextRunnerId: preferredRunnerId,
      nextLastAppliedPreferredId: preferredRunnerId,
    };
  }
  return { nextLastAppliedPreferredId: lastAppliedPreferredId };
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
