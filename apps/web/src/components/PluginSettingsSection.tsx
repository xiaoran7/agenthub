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
import { getDeviceLabel } from "../lib/session-tree";
import type { DeviceRecord } from "../lib/types";
import { followContentStream } from "@xiaoran7/agenthub-remote-core/transport";
import { PluginsIcon } from "./settings-constants";
import { Confirm } from "./Confirm";
import { SectionErrorBanner } from "./settings/SectionErrorBanner";
import {
  CatalogPluginCard,
  InstalledPluginCard,
  type InstalledPluginCardProps,
} from "./settings/PluginCardViews";
import { PluginCatalogToolbar } from "./settings/PluginCatalogToolbar";
import {
  OFFICIAL_PLUGIN_REGISTRY_URL,
  OFFLINE_ACTION_TOOLTIP,
  OFFLINE_RUNNER_NOTICE,
  classifyPluginRegistryUrl,
  countPluginsByCategory,
  createPendingPluginUninstall,
  filterPlugins,
  getPluginActionBlockReason,
  getPluginBadgeState,
  getPluginUninstallConfirmCopy,
  isPendingPluginUninstallValid,
  type PendingPluginUninstall,
  type PluginCategoryFilter,
} from "./settings/plugin-catalog-model";

export {
  InstalledPluginCard,
  OFFLINE_ACTION_TOOLTIP,
  OFFLINE_RUNNER_NOTICE,
  createPendingPluginUninstall,
  getPluginActionBlockReason,
  getPluginBadgeState,
  getPluginUninstallConfirmCopy,
  isPendingPluginUninstallValid,
  type InstalledPluginCardProps,
  type PendingPluginUninstall,
};

export interface PluginSettingsSectionProps {
  config: PanelConfig;
  identity: GatewayIdentity;
  devices: DeviceRecord[] | undefined;
  devicesError?: string | undefined;
  devicesLoading?: boolean | undefined;
  onEnsureDevices: () => void;
  preferredRunnerId?: string | undefined;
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
  const [searchQuery, setSearchQuery] = useState<string>("");
  const [categoryFilter, setCategoryFilter] =
    useState<PluginCategoryFilter>("all");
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
  const categoryCounts = countPluginsByCategory(currentPlugins);
  const filteredInstalled = filterPlugins(
    installedPlugins,
    searchQuery,
    categoryFilter,
  );
  const filteredCatalog = filterPlugins(
    catalogPlugins,
    searchQuery,
    categoryFilter,
  );
  const hasActiveFilter = searchQuery.trim() !== "" || categoryFilter !== "all";
  const activeRegistryUrl = currentRunnerSnap?.registry_url;
  const registryTrust = classifyPluginRegistryUrl(activeRegistryUrl);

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
        `目标电脑（${pendingUninstall.runnerLabel}）状态已变化，已取消卸载确认，请重新确认。`,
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
          ? "目标电脑当前离线，请上线后再卸载。"
          : "请先选择一台在线电脑。",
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
        `目标电脑（${target.runnerLabel}）状态已变化，已取消卸载确认，请重新确认。`,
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
          <h3 id="plugins-settings">插件扩展</h3>
          <p>
            内置支持 Antigravity、Codex、Claude Desktop、Claude Code 与 DeepSeek
            Harness；可按电脑安装并管理智能体、网关与工具扩展插件。
          </p>
        </div>
      </div>

      <div className="settings-toggle" style={{ gap: 10, flexWrap: "wrap" }}>
        <span>目标电脑</span>
        {runnerIds.length === 0 ? (
          devices === undefined &&
          devicesError !== undefined ? null : devices === undefined &&
            devicesLoading ? (
            <span className="settings-hint" style={{ margin: 0 }}>
              正在读取已配对电脑…
            </span>
          ) : (
            <span className="settings-hint" style={{ margin: 0 }}>
              暂无已配对电脑，请先在"设备"页完成配对
            </span>
          )
        ) : (
          <select
            value={selectedRunner}
            onChange={(e) => setSelectedRunner(e.target.value)}
            aria-label="选择目标电脑"
          >
            {runnerIds.map((id) => {
              const dev = activeDevices.find((d) => d.device_id === id);
              const label = getDeviceLabel(
                id,
                dev ? { device_name: dev.display_name } : null,
              );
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
              "已同步最新插件目录。",
            )
          }
        >
          {busyKey === "refresh_catalog" ? "正在同步…" : "刷新目录"}
        </button>
      </div>

      {selectedRunner && (
        <>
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
                  ? "已更新插件仓库地址。"
                  : "已恢复默认官方插件仓库地址。",
              );
            }}
          >
            <input
              value={registryInput}
              onChange={(e) => setRegistryInput(e.target.value)}
              placeholder={OFFICIAL_PLUGIN_REGISTRY_URL}
              aria-label="插件仓库地址"
              disabled={isSelectedRunnerOffline}
              title={
                isSelectedRunnerOffline ? OFFLINE_ACTION_TOOLTIP : undefined
              }
              style={{ flex: 1, minWidth: 220 }}
            />
            <button
              type="submit"
              className="secondary"
              disabled={busyKey !== null || isSelectedRunnerOffline}
              title={
                isSelectedRunnerOffline ? OFFLINE_ACTION_TOOLTIP : undefined
              }
            >
              {busyKey === "set_registry" ? "保存中…" : "保存仓库"}
            </button>
          </form>
          <div
            className={`settings-plugin-registry-trust ${registryTrust.kind}`}
            role={registryTrust.kind === "custom" ? "status" : undefined}
          >
            <span
              className={`settings-plugin-trust-badge ${registryTrust.kind}`}
            >
              {registryTrust.host
                ? `${registryTrust.label} · ${registryTrust.host}`
                : registryTrust.label}
            </span>
            <span className="settings-plugin-registry-detail">
              {registryTrust.detail}
            </span>
          </div>
        </>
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
        <p className="settings-hint">正在读取电脑上的插件状态…</p>
      )}

      {!(
        devices === undefined &&
        devicesError !== undefined &&
        runnerIds.length === 0
      ) && (
        <>
          <PluginCatalogToolbar
            query={searchQuery}
            onQueryChange={setSearchQuery}
            categoryFilter={categoryFilter}
            onCategoryFilterChange={setCategoryFilter}
            counts={categoryCounts}
          />

          <span className="settings-subheading">
            {hasActiveFilter
              ? `已安装插件 (${filteredInstalled.length}/${installedPlugins.length})`
              : `已安装插件 (${installedPlugins.length})`}
          </span>
          {!selectedRunner ? (
            <p className="settings-hint">
              连接在线电脑后，即可在此查看并管理扩展插件。
            </p>
          ) : loading &&
            response === undefined ? null : installedPlugins.length === 0 ? (
            <p className="settings-hint">
              当前电脑尚未安装扩展插件；可点击"刷新目录"从下方列表安装。
            </p>
          ) : filteredInstalled.length === 0 ? (
            <p className="settings-hint">没有匹配当前筛选条件的已安装插件。</p>
          ) : (
            filteredInstalled.map((plugin) => (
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
            {hasActiveFilter
              ? `可用插件目录 (${filteredCatalog.length}/${catalogPlugins.length})`
              : `可用插件目录 (${catalogPlugins.length})`}
          </span>
          {catalogPlugins.length === 0 ? (
            <p className="settings-hint">
              {currentPlugins.length > 0
                ? "目录中的可用插件均已安装。"
                : '点击上方"刷新目录"获取最新可用插件列表。'}
            </p>
          ) : filteredCatalog.length === 0 ? (
            <p className="settings-hint">没有匹配当前筛选条件的可用插件。</p>
          ) : (
            filteredCatalog.map((plugin) => (
              <CatalogPluginCard
                key={plugin.id}
                plugin={plugin}
                activeRegistryUrl={activeRegistryUrl}
                busyKey={busyKey}
                isSelectedRunnerOffline={isSelectedRunnerOffline}
                onInstall={(target) =>
                  void runAction(
                    `install:${target.id}`,
                    {
                      action: "install",
                      plugin_id: target.id,
                    },
                    `已在电脑上安装并启用插件 ${target.displayName || target.name}。`,
                  )
                }
              />
            ))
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
