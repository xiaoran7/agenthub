import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
} from "react";
import type {
  AgentPlugin,
  RemotePluginsResponse,
} from "@agent-pulse/contracts";
import {
  describeApiError,
  fetchRemotePlugins,
  sendPluginAction,
  type GatewayIdentity,
} from "../lib/api";
import type { PanelConfig } from "../lib/config";
import type { DeviceRecord } from "../lib/types";
import { followContentStream } from "@xiaoran7/agenthub-remote-core/transport";
import { PluginsIcon } from "./settings-constants";
import { Confirm } from "./Confirm";
import { SectionErrorBanner } from "./settings/SectionErrorBanner";

export const OFFLINE_ACTION_TOOLTIP = "目标 Runner 当前离线，请上线后再操作";
export const OFFLINE_RUNNER_NOTICE =
  "目标 Runner 当前离线，刷新目录、保存仓库、安装、启用/停用与卸载等插件管理操作均需 Runner 上线后执行。";

export function getPluginActionBlockReason(
  targetRunner: string,
  activeDevices: readonly Pick<DeviceRecord, "device_id" | "online">[],
): string | undefined {
  if (!targetRunner) {
    return "请先选择一台在线的 Runner 设备。";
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
    return { tone: "error", label: "已启用 · 缺少底层 CLI" };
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
    runnerLabel: dev ? deviceLabel(dev) : `Runner · ${runnerId.slice(-6)}`,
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
  const runner = target.runnerLabel || "当前 Runner";
  return {
    title: `卸载插件 "${target.pluginName}"？`,
    description: `将从 ${runner} 卸载 "${target.pluginName}"，之后无法通过该插件发起或恢复会话；如需继续使用可从可用目录重新安装。`,
    confirmLabel: busy ? "卸载中…" : "确认卸载",
    cancelLabel: "取消",
  };
}

export interface PluginSettingsSectionProps {
  config: PanelConfig;
  identity: GatewayIdentity;
  devices: DeviceRecord[] | undefined;
  devicesError?: string | undefined;
  devicesLoading?: boolean | undefined;
  onEnsureDevices: () => void;
  preferredRunnerId?: string | undefined;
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

function deviceLabel(
  d: Pick<DeviceRecord, "device_id" | "display_name">,
): string {
  const name = d.display_name?.trim();
  const tail = d.device_id.slice(-6);
  return name ? `${name} (${tail})` : `Runner · ${tail}`;
}

export interface InstalledPluginCardProps {
  plugin: AgentPlugin;
  busyKey: string | null;
  selectedRunner: string;
  isSelectedRunnerOffline: boolean;
  onToggle: (plugin: AgentPlugin) => void;
  onRequestUninstall: (plugin: AgentPlugin) => void;
}

export function InstalledPluginCard({
  plugin,
  busyKey,
  selectedRunner,
  isSelectedRunnerOffline,
  onToggle,
  onRequestUninstall,
}: InstalledPluginCardProps) {
  const isToggling = busyKey === `toggle:${plugin.id}`;
  const isUninstalling = busyKey === `uninstall:${selectedRunner}:${plugin.id}`;
  const caps = CAP_LABELS.filter(
    ([k]) => plugin.capabilities?.[k] !== false,
  ).map(([, label]) => label);
  const badge = getPluginBadgeState(plugin);
  return (
    <div className="settings-plugin-card">
      <div className="settings-plugin-header">
        <div className="settings-plugin-info">
          <h4 className="settings-plugin-title">
            {plugin.displayName || plugin.name}
          </h4>
          <span className="settings-plugin-version">
            v{plugin.installedVersion || plugin.version}
          </span>
        </div>
        <div className="settings-plugin-actions">
          <button
            type="button"
            className={plugin.enabled ? "secondary" : "primary"}
            disabled={busyKey !== null || isSelectedRunnerOffline}
            title={isSelectedRunnerOffline ? OFFLINE_ACTION_TOOLTIP : undefined}
            onClick={() => onToggle(plugin)}
          >
            {isToggling ? "切换中…" : plugin.enabled ? "停用" : "启用"}
          </button>
          <div className="settings-plugin-danger-zone">
            <button
              type="button"
              className="secondary danger-button"
              disabled={busyKey !== null || isSelectedRunnerOffline}
              title={
                isSelectedRunnerOffline
                  ? "目标 Runner 当前离线，请上线后再卸载"
                  : undefined
              }
              onClick={() => onRequestUninstall(plugin)}
            >
              {isUninstalling ? "卸载中…" : "卸载"}
            </button>
          </div>
        </div>
      </div>
      <p className="settings-plugin-desc">{plugin.description}</p>
      {plugin.error && (
        <p className="error-text" style={{ margin: "4px 0" }}>
          {plugin.error}
        </p>
      )}
      <div className="settings-plugin-footer">
        <span className={`settings-plugin-badge ${badge.tone}`}>
          {badge.label}
        </span>
        {caps.length > 0 && (
          <span className="settings-hint" style={{ margin: 0 }}>
            {caps.join(" · ")}
          </span>
        )}
      </div>
    </div>
  );
}

export function PluginSettingsSection({
  config,
  identity,
  devices,
  devicesError,
  devicesLoading,
  onEnsureDevices,
  preferredRunnerId,
}: PluginSettingsSectionProps) {
  const [response, setResponse] = useState<RemotePluginsResponse | undefined>(
    undefined,
  );
  const [selectedRunner, setSelectedRunner] = useState<string>(() => {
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
  });
  const [registryInput, setRegistryInput] = useState<string>("");
  const [loading, setLoading] = useState(false);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [pendingUninstall, setPendingUninstall] = useState<
    PendingPluginUninstall | undefined
  >(undefined);
  const [pluginsLoadError, setPluginsLoadError] = useState<string | undefined>(
    undefined,
  );
  const [actionError, setActionError] = useState<string | undefined>(undefined);
  const [receipt, setReceipt] = useState<string | undefined>(undefined);

  const ensuredDevicesRef = useRef(false);

  useEffect(() => {
    if (devices !== undefined) {
      ensuredDevicesRef.current = false;
      return;
    }
    if (ensuredDevicesRef.current) return;
    ensuredDevicesRef.current = true;
    onEnsureDevices();
  }, [devices, onEnsureDevices]);

  const loadPlugins = useCallback(
    async (silent = false) => {
      if (!silent) {
        setLoading(true);
      }
      try {
        const data = await fetchRemotePlugins(config, identity);
        setResponse(data);
        setPluginsLoadError(undefined);
      } catch (err) {
        if (!silent) setPluginsLoadError(describeApiError(err));
      } finally {
        if (!silent) setLoading(false);
      }
    },
    [config, identity],
  );

  useEffect(() => {
    void loadPlugins(false);
    return followContentStream({
      gatewayBase: config.gatewayBase,
      event: "plugins",
      onChange: () => {
        void loadPlugins(true);
      },
    });
  }, [loadPlugins, config.gatewayBase]);

  const activeDevices = (devices ?? []).filter((d) => !d.revoked);
  const runnerIds = Array.from(
    new Set([
      ...activeDevices.map((d) => d.device_id),
      ...(response?.runners.map((r) => r.runner) ?? []),
    ]),
  );

  useEffect(() => {
    if (preferredRunnerId && runnerIds.includes(preferredRunnerId)) {
      setSelectedRunner(preferredRunnerId);
      return;
    }
    if (!selectedRunner && runnerIds.length > 0) {
      const online = activeDevices.find((d) => d.online);
      setSelectedRunner(online?.device_id ?? runnerIds[0]!);
    }
  }, [preferredRunnerId, selectedRunner, runnerIds, activeDevices]);

  const currentRunnerSnap = response?.runners.find(
    (r) => r.runner === selectedRunner,
  );

  useEffect(() => {
    setRegistryInput(currentRunnerSnap?.registry_url ?? "");
  }, [selectedRunner, currentRunnerSnap?.registry_url]);

  const currentPlugins: AgentPlugin[] =
    currentRunnerSnap?.plugins ??
    (selectedRunner
      ? (response?.plugins.filter(
          (p) => !p.runner || p.runner === selectedRunner,
        ) ?? [])
      : (response?.plugins ?? []));

  const installedPlugins = currentPlugins.filter((p) => p.installed !== false);
  const catalogPlugins = currentPlugins.filter((p) => p.installed === false);

  const selectedDevice = activeDevices.find(
    (d) => d.device_id === selectedRunner,
  );
  const isSelectedRunnerOffline =
    selectedDevice !== undefined && !selectedDevice.online;

  const runAction = async (
    key: string,
    action: Parameters<typeof sendPluginAction>[3],
    okMessage: string,
    targetRunner = selectedRunner,
    onSettled?: () => void,
  ) => {
    const blockReason =
      targetRunner === selectedRunner && isSelectedRunnerOffline
        ? OFFLINE_RUNNER_NOTICE
        : getPluginActionBlockReason(targetRunner, activeDevices);
    if (blockReason !== undefined) {
      setReceipt(undefined);
      setActionError(blockReason);
      onSettled?.();
      return;
    }
    setBusyKey(key);
    setActionError(undefined);
    setReceipt(undefined);
    try {
      const res = await sendPluginAction(
        config,
        identity,
        targetRunner,
        action,
      );
      setResponse((prev) => {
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
      });
      setReceipt(okMessage);
    } catch (err) {
      setActionError(describeApiError(err));
    } finally {
      setBusyKey(null);
      onSettled?.();
    }
  };

  const isUninstallBusy =
    pendingUninstall !== undefined &&
    busyKey ===
      `uninstall:${pendingUninstall.runnerId}:${pendingUninstall.pluginId}`;

  const installedPluginIds = installedPlugins.map((p) => p.id);
  const isPendingTargetValid =
    pendingUninstall !== undefined &&
    isPendingPluginUninstallValid(pendingUninstall, {
      selectedRunner,
      runnerIds,
      activeDevices,
      installedPluginIds,
    });

  useEffect(() => {
    if (pendingUninstall === undefined || isUninstallBusy) return;
    if (!isPendingTargetValid) {
      setPendingUninstall(undefined);
      setActionError(
        `目标 Runner (${pendingUninstall.runnerLabel}) 状态已变化，已取消卸载确认，请重新确认。`,
      );
    }
  }, [pendingUninstall, isUninstallBusy, isPendingTargetValid]);

  const requestUninstall = (plugin: AgentPlugin) => {
    const target = createPendingPluginUninstall(
      selectedRunner,
      plugin,
      activeDevices,
    );
    if (!target) {
      setActionError(
        isSelectedRunnerOffline
          ? "目标 Runner 当前离线，请上线后再卸载。"
          : "请先选择一台在线的 Runner 设备。",
      );
      return;
    }
    setActionError(undefined);
    setPendingUninstall(target);
  };

  const confirmUninstall = async () => {
    if (pendingUninstall === undefined || isUninstallBusy) return;
    const target = pendingUninstall;
    if (
      !isPendingPluginUninstallValid(target, {
        selectedRunner,
        runnerIds,
        activeDevices,
        installedPluginIds,
      })
    ) {
      setPendingUninstall(undefined);
      setActionError(
        `目标 Runner (${target.runnerLabel}) 状态已变化，已取消卸载确认，请重新确认。`,
      );
      return;
    }
    await runAction(
      `uninstall:${target.runnerId}:${target.pluginId}`,
      {
        action: "uninstall",
        plugin_id: target.pluginId,
      },
      `已从 ${target.runnerLabel} 卸载插件 ${target.pluginName}。`,
      target.runnerId,
      () => setPendingUninstall(undefined),
    );
  };

  const uninstallConfirmCopy =
    pendingUninstall !== undefined
      ? getPluginUninstallConfirmCopy(pendingUninstall, isUninstallBusy)
      : undefined;

  return (
    <section className="settings-section" aria-labelledby="plugins-settings">
      <div className="settings-section-heading">
        <span className="settings-section-icon" aria-hidden="true">
          <PluginsIcon size={18} />
        </span>
        <div>
          <h3 id="plugins-settings">插件扩展 (Runner 权威源)</h3>
          <p>
            原生内置 Antigravity、Codex、Claude Desktop、Claude Code 与 DeepSeek
            Harness；其余外部 ACP 智能体由目标 Runner 在本机校验安装并统一纳管。
          </p>
        </div>
      </div>

      <div className="settings-toggle" style={{ gap: 10, flexWrap: "wrap" }}>
        <span>目标 Runner 设备</span>
        {runnerIds.length === 0 ? (
          devices === undefined &&
          devicesError !== undefined ? null : devices === undefined &&
            devicesLoading ? (
            <span className="settings-hint" style={{ margin: 0 }}>
              正在读取已绑定 Runner…
            </span>
          ) : (
            <span className="settings-hint" style={{ margin: 0 }}>
              暂无已绑定 Runner，请先在"设备"页完成配对
            </span>
          )
        ) : (
          <select
            value={selectedRunner}
            onChange={(e) => setSelectedRunner(e.target.value)}
            aria-label="选择目标 Runner 设备"
          >
            {runnerIds.map((id) => {
              const dev = activeDevices.find((d) => d.device_id === id);
              const label = dev ? deviceLabel(dev) : `Runner · ${id.slice(-6)}`;
              const status = dev ? (dev.online ? "在线" : "离线") : "已同步";
              return (
                <option key={id} value={id}>
                  {label} · {status}
                </option>
              );
            })}
          </select>
        )}
        <button
          type="button"
          className="secondary"
          disabled={
            !selectedRunner || busyKey !== null || isSelectedRunnerOffline
          }
          title={isSelectedRunnerOffline ? OFFLINE_ACTION_TOOLTIP : undefined}
          onClick={() =>
            void runAction(
              "refresh_catalog",
              { action: "refresh_catalog" },
              "已由 Runner 同步最新插件仓库目录。",
            )
          }
        >
          {busyKey === "refresh_catalog" ? "正在同步…" : "刷新目录"}
        </button>
      </div>

      {selectedRunner && (
        <form
          className="settings-toggle"
          style={{ gap: 8, flexWrap: "wrap", alignItems: "center" }}
          onSubmit={(event: FormEvent<HTMLFormElement>) => {
            event.preventDefault();
            if (busyKey !== null) return;
            void runAction(
              "set_registry",
              {
                action: "set_registry",
                registry_url: registryInput.trim(),
              },
              registryInput.trim()
                ? "已更新 Runner 插件仓库地址。"
                : "已恢复默认官方插件仓库地址。",
            );
          }}
        >
          <input
            value={registryInput}
            onChange={(e) => setRegistryInput(e.target.value)}
            placeholder="https://raw.githubusercontent.com/xiaoran7/agenthub-plugins/main/registry.json"
            aria-label="插件仓库地址"
            disabled={isSelectedRunnerOffline}
            title={isSelectedRunnerOffline ? OFFLINE_ACTION_TOOLTIP : undefined}
            style={{ flex: 1, minWidth: 220 }}
          />
          <button
            type="submit"
            className="secondary"
            disabled={busyKey !== null || isSelectedRunnerOffline}
            title={isSelectedRunnerOffline ? OFFLINE_ACTION_TOOLTIP : undefined}
          >
            {busyKey === "set_registry" ? "保存中…" : "保存仓库"}
          </button>
        </form>
      )}

      {isSelectedRunnerOffline && (
        <p className="settings-hint" role="status">
          {OFFLINE_RUNNER_NOTICE}
        </p>
      )}
      {devices === undefined && devicesError !== undefined && (
        <SectionErrorBanner
          message={devicesError}
          onRetry={onEnsureDevices}
          retrying={Boolean(devicesLoading)}
        />
      )}
      {pluginsLoadError !== undefined && (
        <SectionErrorBanner
          message={pluginsLoadError}
          onRetry={() => void loadPlugins(false)}
          retrying={loading}
        />
      )}
      {actionError && (
        <p className="error-text" role="alert">
          {actionError}
        </p>
      )}
      {receipt && (
        <p className="settings-receipt" role="status">
          {receipt}
        </p>
      )}

      {selectedRunner && loading && response === undefined && (
        <p className="settings-hint">正在读取 Runner 插件状态…</p>
      )}

      {!(
        devices === undefined &&
        devicesError !== undefined &&
        runnerIds.length === 0
      ) && (
        <>
          <span className="settings-subheading">
            已安装插件 ({installedPlugins.length})
          </span>
          {!selectedRunner ? (
            <p className="settings-hint">
              绑定在线 Runner 后，即可在此查看并管理外部 ACP 插件。
            </p>
          ) : loading &&
            response === undefined ? null : installedPlugins.length === 0 ? (
            <p className="settings-hint">
              当前 Runner 尚未安装外部 ACP
              插件；可点击"刷新目录"从下方列表安装。
            </p>
          ) : (
            installedPlugins.map((plugin) => (
              <InstalledPluginCard
                key={plugin.id}
                plugin={plugin}
                busyKey={busyKey}
                selectedRunner={selectedRunner}
                isSelectedRunnerOffline={isSelectedRunnerOffline}
                onToggle={(target) =>
                  void runAction(
                    `toggle:${target.id}`,
                    {
                      action: "toggle",
                      plugin_id: target.id,
                      enabled: !target.enabled,
                    },
                    target.enabled
                      ? `已停用插件 ${target.displayName || target.name}。`
                      : `已启用插件 ${target.displayName || target.name}。`,
                  )
                }
                onRequestUninstall={requestUninstall}
              />
            ))
          )}

          <span className="settings-subheading">
            可用插件目录 ({catalogPlugins.length})
          </span>
          {catalogPlugins.length === 0 ? (
            <p className="settings-hint">
              {currentPlugins.length > 0
                ? "目录中的可用插件均已安装。"
                : '点击上方"刷新目录"让在线 Runner 拉取最新插件仓库清单。'}
            </p>
          ) : (
            catalogPlugins.map((plugin) => {
              const isInstalling =
                busyKey === `install:${plugin.id}` ||
                plugin.runtimeStatus === "downloading";
              return (
                <div className="settings-plugin-card" key={plugin.id}>
                  <div className="settings-plugin-header">
                    <div className="settings-plugin-info">
                      <h4 className="settings-plugin-title">
                        {plugin.displayName || plugin.name}
                      </h4>
                      <span className="settings-plugin-version">
                        v{plugin.version}
                      </span>
                    </div>
                    <button
                      type="button"
                      className="primary"
                      disabled={
                        busyKey !== null ||
                        isInstalling ||
                        isSelectedRunnerOffline
                      }
                      title={
                        isSelectedRunnerOffline
                          ? OFFLINE_ACTION_TOOLTIP
                          : undefined
                      }
                      onClick={() =>
                        void runAction(
                          `install:${plugin.id}`,
                          {
                            action: "install",
                            plugin_id: plugin.id,
                          },
                          `已在 Runner 上安装并启用插件 ${plugin.displayName || plugin.name}。`,
                        )
                      }
                    >
                      {isInstalling ? "下载安装中…" : "安装并启用"}
                    </button>
                  </div>
                  <p className="settings-plugin-desc">{plugin.description}</p>
                </div>
              );
            })
          )}
        </>
      )}
      <Confirm
        open={pendingUninstall !== undefined}
        title={uninstallConfirmCopy?.title ?? "卸载插件？"}
        {...(uninstallConfirmCopy !== undefined
          ? { description: uninstallConfirmCopy.description }
          : {})}
        confirmLabel={uninstallConfirmCopy?.confirmLabel ?? "确认卸载"}
        cancelLabel={uninstallConfirmCopy?.cancelLabel ?? "取消"}
        danger
        busy={isUninstallBusy}
        onConfirm={() => void confirmUninstall()}
        onCancel={() => {
          if (!isUninstallBusy) setPendingUninstall(undefined);
        }}
      />
    </section>
  );
}
