import { useCallback, useEffect, useRef, useState } from "react";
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
import { FormFieldError, useFormFieldError } from "./FormFieldError";
import { evaluatePluginCompatibility } from "../lib/plugin-compatibility";
import {
  formatPluginFilterAnnouncement,
  useDebouncedFilterAnnouncement,
} from "../lib/useDebouncedFilterAnnouncement";
import { SectionErrorBanner } from "./settings/SectionErrorBanner";
import {
  OFFLINE_ACTION_TOOLTIP,
  OFFLINE_RUNNER_NOTICE,
  buildPluginInstallActionRequest,
  createPendingPluginInstall,
  createPendingPluginUninstall,
  getPluginActionBlockReason,
  getPluginBadgeState,
  getPluginInstallConfirmCopy,
  getPluginInstallSuccessMessage,
  getPluginUninstallConfirmCopy,
  isPendingPluginInstallValid,
  isPendingPluginUninstallValid,
  omitPluginFailure,
  reconcileRemotePluginsResponse,
  resolvePluginActionErrorMessage,
  resolvePluginFailureRetry,
  resolveSectionPluginActionError,
  translatePluginActionError,
  type PendingPluginInstall,
  type PendingPluginUninstall,
  type PluginActionFailure,
  type PluginFailureTarget,
} from "./settings/plugin-lifecycle-helpers";
import {
  resolveInitialPluginRunner,
  resolvePreferredPluginRunnerSync,
} from "./settings/plugin-settings-helpers";
import {
  CatalogPluginCard,
  InstalledPluginCard,
} from "./settings/PluginCardViews";
export {
  InstalledPluginCard,
  type InstalledPluginCardProps,
} from "./settings/PluginCardViews";
import { PluginCatalogToolbar } from "./settings/PluginCatalogToolbar";
import { PluginRegistryForm } from "./settings/PluginRegistryForm";
import {
  classifyPluginRegistryUrl,
  countPluginsByCategory,
  filterPlugins,
  type PluginCategoryFilter,
} from "./settings/plugin-catalog-model";

export {
  OFFLINE_ACTION_TOOLTIP,
  OFFLINE_RUNNER_NOTICE,
  createPendingPluginUninstall,
  getPluginActionBlockReason,
  getPluginBadgeState,
  getPluginUninstallConfirmCopy,
  isPendingPluginUninstallValid,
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
  controlledRunnerId?: string | undefined;
  hideRunnerPicker?: boolean | undefined;
}

export function PluginSettingsSection({
  config,
  identity,
  devices,
  devicesError,
  devicesLoading,
  onEnsureDevices,
  preferredRunnerId,
  controlledRunnerId,
  hideRunnerPicker = false,
}: PluginSettingsSectionProps) {
  const isControlled = controlledRunnerId !== undefined;
  const [response, setResponse] = useState<RemotePluginsResponse | undefined>(
    undefined,
  );
  const [uncontrolledRunner, setUncontrolledRunner] = useState<string>(() =>
    resolveInitialPluginRunner(devices, preferredRunnerId),
  );
  const selectedRunner = isControlled ? controlledRunnerId : uncontrolledRunner;
  const lastAppliedPreferredRef = useRef<string | undefined>(
    preferredRunnerId &&
      (devices ?? []).some(
        (d) => !d.revoked && d.device_id === preferredRunnerId,
      )
      ? preferredRunnerId
      : undefined,
  );
  const [registryInput, setRegistryInput] = useState<string>("");
  const [searchQuery, setSearchQuery] = useState<string>("");
  const [categoryFilter, setCategoryFilter] =
    useState<PluginCategoryFilter>("all");
  const [loading, setLoading] = useState(false);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [pendingUninstall, setPendingUninstall] = useState<
    PendingPluginUninstall | undefined
  >(undefined);
  const [pendingInstall, setPendingInstall] = useState<
    PendingPluginInstall | undefined
  >(undefined);
  const [pluginFailures, setPluginFailures] = useState<
    Record<string, PluginActionFailure>
  >({});
  const [latestPluginFailure, setLatestPluginFailure] = useState<
    PluginFailureTarget | undefined
  >(undefined);
  const [pluginsLoadError, setPluginsLoadError] = useState<string | undefined>(
    undefined,
  );
  const [actionErrorState, setActionErrorState] = useState<
    { message: string; isRegistry: boolean; runner: string } | undefined
  >(undefined);
  const actionError =
    actionErrorState?.runner === selectedRunner
      ? actionErrorState.message
      : undefined;
  const isRegistryError =
    actionError !== undefined && actionErrorState?.isRegistry === true;
  const setActionError = (message: string | undefined, isRegistry = false) =>
    setActionErrorState(
      message ? { message, isRegistry, runner: selectedRunner } : undefined,
    );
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
    if (isControlled) return;
    const sync = resolvePreferredPluginRunnerSync({
      preferredRunnerId,
      lastAppliedPreferredId: lastAppliedPreferredRef.current,
      runnerIds,
    });
    lastAppliedPreferredRef.current = sync.nextLastAppliedPreferredId;
    if (sync.nextRunnerId !== undefined) {
      setUncontrolledRunner(sync.nextRunnerId);
    }
  }, [isControlled, preferredRunnerId, runnerIds]);

  useEffect(() => {
    if (isControlled || uncontrolledRunner || runnerIds.length === 0) return;
    const online = activeDevices.find((d) => d.online);
    setUncontrolledRunner(online?.device_id ?? runnerIds[0]!);
  }, [isControlled, uncontrolledRunner, runnerIds, activeDevices]);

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
  const showCatalog = !(
    devices === undefined &&
    devicesError !== undefined &&
    runnerIds.length === 0
  );
  const visiblePluginIds = new Set<string>(
    showCatalog
      ? [
          ...(selectedRunner && !(loading && response === undefined)
            ? filteredInstalled.map((p) => p.id)
            : []),
          ...filteredCatalog.map((p) => p.id),
        ]
      : [],
  );
  const sectionActionError = resolveSectionPluginActionError({
    actionError,
    selectedRunner,
    latestPluginFailure,
    pluginFailures,
    visiblePluginIds,
  });
  const registryFieldError = useFormFieldError(sectionActionError);
  useDebouncedFilterAnnouncement(
    `${searchQuery.trim()}\0${categoryFilter}`,
    formatPluginFilterAnnouncement({
      installedCount: filteredInstalled.length,
      catalogCount: filteredCatalog.length,
    }),
    { enabled: showCatalog && !(loading && response === undefined) },
  );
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
      setActionError(blockReason, action.action === "set_registry");
      onSettled?.();
      return;
    }
    setBusyKey(key);
    setActionError(undefined);
    setLatestPluginFailure(undefined);
    setReceipt(undefined);
    const recordFailure = (message: string) => {
      if (action.plugin_id) {
        const failureKey = `${targetRunner}:${action.plugin_id}`;
        setPluginFailures((prev) => ({
          ...prev,
          [failureKey]: {
            pluginId: action.plugin_id!,
            message,
            request: action,
            okMessage,
            busyKey: key,
          },
        }));
        setLatestPluginFailure({
          runner: targetRunner,
          pluginId: action.plugin_id,
        });
      } else {
        setActionError(message, action.action === "set_registry");
      }
    };
    try {
      const res = await sendPluginAction(
        config,
        identity,
        targetRunner,
        action,
      );
      if (Array.isArray(res.plugins)) {
        setResponse((prev) =>
          reconcileRemotePluginsResponse(prev, targetRunner, res),
        );
      }
      if (res.ok !== true) {
        recordFailure(translatePluginActionError(res.error));
        return;
      }
      if (action.plugin_id) {
        const failureKey = `${targetRunner}:${action.plugin_id}`;
        setPluginFailures((prev) => omitPluginFailure(prev, failureKey));
      }
      setReceipt(okMessage);
    } catch (err) {
      recordFailure(resolvePluginActionErrorMessage(err, describeApiError));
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
      { action: "uninstall", plugin_id: target.pluginId },
      `已从 ${target.runnerLabel} 卸载插件 ${target.pluginName}。`,
      target.runnerId,
      () => setPendingUninstall(undefined),
    );
  };

  const currentRegistryUrl = currentRunnerSnap?.registry_url ?? registryInput;
  const pendingInstallValidationState = {
    selectedRunner,
    runnerIds,
    activeDevices,
    plugins: currentPlugins,
    registryUrl: currentRegistryUrl,
  };
  const isInstallBusy =
    pendingInstall !== undefined &&
    busyKey ===
      `${pendingInstall.mode}:${pendingInstall.runnerId}:${pendingInstall.pluginId}`;

  const isPendingInstallTargetValid =
    pendingInstall !== undefined &&
    isPendingPluginInstallValid(pendingInstall, pendingInstallValidationState);

  useEffect(() => {
    if (pendingInstall === undefined || isInstallBusy) return;
    if (!isPendingInstallTargetValid) {
      setPendingInstall(undefined);
      setActionError(
        `目标电脑（${pendingInstall.runnerLabel}）状态、版本或来源已变化，已取消${pendingInstall.mode === "upgrade" ? "升级" : "安装"}确认，请重新确认。`,
      );
    }
  }, [pendingInstall, isInstallBusy, isPendingInstallTargetValid]);

  const requestInstall = (plugin: AgentPlugin, mode: "install" | "upgrade") => {
    const compatibility = evaluatePluginCompatibility(
      selectedDevice?.runner_version,
      plugin.minRunnerVersion,
    );
    if (compatibility.status === "incompatible") {
      setActionError(compatibility.upgradeHint);
      return;
    }
    const target = createPendingPluginInstall(
      selectedRunner,
      plugin,
      mode,
      currentRegistryUrl,
      activeDevices,
    );
    if (!target) {
      setActionError(
        isSelectedRunnerOffline
          ? OFFLINE_RUNNER_NOTICE
          : "请先选择一台在线电脑。",
      );
      return;
    }
    setActionError(undefined);
    setPendingUninstall(undefined);
    setPendingInstall(target);
  };

  const confirmInstall = async () => {
    if (pendingInstall === undefined || isInstallBusy) return;
    const target = pendingInstall;
    if (!isPendingPluginInstallValid(target, pendingInstallValidationState)) {
      setPendingInstall(undefined);
      setActionError(
        `目标电脑（${target.runnerLabel}）状态、版本或来源已变化，已取消${target.mode === "upgrade" ? "升级" : "安装"}确认，请重新确认。`,
      );
      return;
    }
    await runAction(
      `${target.mode}:${target.runnerId}:${target.pluginId}`,
      buildPluginInstallActionRequest(target),
      getPluginInstallSuccessMessage(target),
      target.runnerId,
      () => setPendingInstall(undefined),
    );
  };

  const retryPluginFailure = (failure: PluginActionFailure) => {
    const plan = resolvePluginFailureRetry(
      failure,
      currentPlugins.find((p) => p.id === failure.pluginId),
    );
    if (plan.kind === "confirm-install") {
      requestInstall(plan.plugin, plan.mode);
    } else if (plan.kind === "confirm-uninstall") {
      requestUninstall(plan.plugin);
    } else if (plan.kind === "stale") {
      const failureKey = `${selectedRunner}:${failure.pluginId}`;
      setPluginFailures((prev) => omitPluginFailure(prev, failureKey));
      setActionError(plan.message);
    } else {
      void runAction(
        plan.failure.busyKey,
        plan.failure.request,
        plan.failure.okMessage,
        selectedRunner,
      );
    }
  };

  const uninstallConfirmCopy =
    pendingUninstall !== undefined
      ? getPluginUninstallConfirmCopy(pendingUninstall, isUninstallBusy)
      : undefined;
  const installConfirmCopy =
    pendingInstall !== undefined
      ? getPluginInstallConfirmCopy(pendingInstall, isInstallBusy)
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
        {!hideRunnerPicker && (
          <>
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
                onChange={(e) => setUncontrolledRunner(e.target.value)}
                aria-label="选择目标电脑"
              >
                {runnerIds.map((id) => {
                  const dev = activeDevices.find((d) => d.device_id === id);
                  const label = getDeviceLabel(
                    id,
                    dev ? { device_name: dev.display_name } : null,
                  );
                  const status = dev
                    ? dev.online
                      ? "在线"
                      : "离线"
                    : "已同步";
                  return (
                    <option key={id} value={id}>
                      {label} · {status}
                    </option>
                  );
                })}
              </select>
            )}
          </>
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
        <PluginRegistryForm
          registryInput={registryInput}
          onRegistryInputChange={(next) => {
            setRegistryInput(next);
            if (isRegistryError) setActionError(undefined);
          }}
          onSubmit={() => {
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
          busy={busyKey !== null}
          isSaving={busyKey === "set_registry"}
          isOffline={isSelectedRunnerOffline}
          registryTrust={registryTrust}
          inputAriaProps={registryFieldError.inputProps(isRegistryError)}
        />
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
      <FormFieldError
        id={registryFieldError.id}
        message={sectionActionError}
        className="error-text"
      />
      {receipt && (
        <p className="settings-receipt" role="status">
          {receipt}
        </p>
      )}

      {selectedRunner && loading && response === undefined && (
        <p className="settings-hint">正在读取电脑上的插件状态…</p>
      )}

      {showCatalog && (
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
                runnerVersion={selectedDevice?.runner_version}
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
                onRequestUpgrade={(target) => requestInstall(target, "upgrade")}
                actionFailure={pluginFailures[`${selectedRunner}:${plugin.id}`]}
                onRetryFailure={retryPluginFailure}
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
                activeRegistryUrl={activeRegistryUrl}
                runnerVersion={selectedDevice?.runner_version}
                key={plugin.id}
                plugin={plugin}
                busyKey={busyKey}
                selectedRunner={selectedRunner}
                isSelectedRunnerOffline={isSelectedRunnerOffline}
                actionFailure={pluginFailures[`${selectedRunner}:${plugin.id}`]}
                onRequestInstall={(target) => requestInstall(target, "install")}
                onRetryFailure={retryPluginFailure}
              />
            ))
          )}
        </>
      )}
      <Confirm
        open={pendingInstall !== undefined}
        title={installConfirmCopy?.title ?? "安装插件？"}
        {...(installConfirmCopy !== undefined
          ? { description: installConfirmCopy.description }
          : {})}
        confirmLabel={installConfirmCopy?.confirmLabel ?? "确认安装"}
        cancelLabel={installConfirmCopy?.cancelLabel ?? "取消"}
        danger={false}
        busy={isInstallBusy}
        onConfirm={() => void confirmInstall()}
        onCancel={() => {
          if (!isInstallBusy) setPendingInstall(undefined);
        }}
      />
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
