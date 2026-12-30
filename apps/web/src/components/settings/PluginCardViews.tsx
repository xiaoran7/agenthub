import type { AgentPlugin } from "@agent-pulse/contracts";
import { evaluatePluginCompatibility } from "../../lib/plugin-compatibility";
import {
  PluginCompatibilityBadge,
  PluginProvenanceRow,
} from "../PluginCardMeta";
import {
  OFFLINE_ACTION_TOOLTIP,
  getPluginBadgeState,
  hasPluginUpgradeAvailable,
  type PluginActionFailure,
} from "./plugin-lifecycle-helpers";

import {
  getPluginCapabilityChips,
  getPluginCategoryMeta,
  classifyPluginSource,
} from "./plugin-catalog-model";

export interface InstalledPluginCardProps {
  runnerVersion?: string | undefined;
  plugin: AgentPlugin;
  busyKey: string | null;
  selectedRunner: string;
  isSelectedRunnerOffline: boolean;
  onToggle: (plugin: AgentPlugin) => void;
  onRequestUninstall: (plugin: AgentPlugin) => void;
  onRequestUpgrade?: (plugin: AgentPlugin) => void;
  actionFailure?: PluginActionFailure | undefined;
  onRetryFailure?: (failure: PluginActionFailure) => void;
}

export function InstalledPluginCard({
  runnerVersion,
  plugin,
  busyKey,
  selectedRunner,
  isSelectedRunnerOffline,
  onToggle,
  onRequestUninstall,
  onRequestUpgrade,
  actionFailure,
  onRetryFailure,
}: InstalledPluginCardProps) {
  const isToggling = busyKey === `toggle:${plugin.id}`;
  const isUpgrading = busyKey === `upgrade:${selectedRunner}:${plugin.id}`;
  const isUninstalling = busyKey === `uninstall:${selectedRunner}:${plugin.id}`;
  const upgradeAvailable = hasPluginUpgradeAvailable(plugin);
  const compatibility = evaluatePluginCompatibility(
    runnerVersion,
    plugin.minRunnerVersion,
  );
  const caps = getPluginCapabilityChips(plugin);
  const categoryMeta = getPluginCategoryMeta(plugin.category);
  const badge = getPluginBadgeState(plugin);
  return (
    <div className="settings-plugin-card">
      <div className="settings-plugin-header">
        <div className="settings-plugin-info">
          <h4 className="settings-plugin-title">
            {plugin.displayName || plugin.name}
          </h4>
          <span className={`settings-plugin-category ${categoryMeta.key}`}>
            {categoryMeta.label}
          </span>
          <span className="settings-plugin-version">
            v{plugin.installedVersion || plugin.version}
          </span>
          {upgradeAvailable && (
            <span className="settings-plugin-upgrade-version">
              可升级至 v{plugin.version}
            </span>
          )}
        </div>
        <div className="settings-plugin-actions">
          {upgradeAvailable && (
            <button
              type="button"
              className="primary"
              disabled={
                busyKey !== null ||
                isSelectedRunnerOffline ||
                compatibility.status === "incompatible"
              }
              title={
                isSelectedRunnerOffline ? OFFLINE_ACTION_TOOLTIP : undefined
              }
              onClick={() => onRequestUpgrade?.(plugin)}
            >
              {isUpgrading ? "升级中…" : "升级"}
            </button>
          )}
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
                  ? "目标电脑当前离线，请上线后再卸载"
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
      <PluginProvenanceRow plugin={plugin} />
      {compatibility.status === "incompatible" && (
        <p className="settings-plugin-compat-hint">
          {compatibility.upgradeHint}
        </p>
      )}
      {plugin.error && (
        <p className="error-text" style={{ margin: "4px 0" }}>
          {plugin.error}
        </p>
      )}
      {actionFailure && (
        <PluginInlineFailureNotice
          failure={actionFailure}
          busyKey={busyKey}
          isSelectedRunnerOffline={isSelectedRunnerOffline}
          onRetryFailure={onRetryFailure}
        />
      )}
      <div className="settings-plugin-footer">
        <span className={`settings-plugin-badge ${badge.tone}`}>
          {badge.label}
        </span>
        {plugin.minRunnerVersion && (
          <PluginCompatibilityBadge compatibility={compatibility} />
        )}
        {caps.length > 0 && (
          <div
            className="settings-plugin-caps"
            role="list"
            aria-label="支持能力"
          >
            {caps.map((cap) => (
              <span
                key={cap}
                className="settings-plugin-cap-chip"
                role="listitem"
              >
                {cap}
              </span>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

export function PluginInlineFailureNotice({
  failure,
  busyKey,
  isSelectedRunnerOffline,
  onRetryFailure,
}: {
  failure: PluginActionFailure;
  busyKey: string | null;
  isSelectedRunnerOffline: boolean;
  onRetryFailure?: ((failure: PluginActionFailure) => void) | undefined;
}) {
  const isRetrying = busyKey === failure.busyKey;
  return (
    <div className="settings-plugin-inline-error" role="alert">
      <span className="error-text">{failure.message}</span>
      <button
        type="button"
        className="secondary"
        disabled={busyKey !== null || isSelectedRunnerOffline}
        title={isSelectedRunnerOffline ? OFFLINE_ACTION_TOOLTIP : undefined}
        onClick={() => onRetryFailure?.(failure)}
      >
        {isRetrying ? "重试中…" : "重试"}
      </button>
    </div>
  );
}

export function CatalogPluginCard({
  runnerVersion,
  activeRegistryUrl,
  plugin,
  busyKey,
  selectedRunner,
  isSelectedRunnerOffline,
  actionFailure,
  onRequestInstall,
  onRetryFailure,
}: {
  activeRegistryUrl?: string | undefined;
  runnerVersion?: string | undefined;
  plugin: AgentPlugin;
  busyKey: string | null;
  selectedRunner: string;
  isSelectedRunnerOffline: boolean;
  actionFailure?: PluginActionFailure | undefined;
  onRequestInstall: (plugin: AgentPlugin) => void;
  onRetryFailure: (failure: PluginActionFailure) => void;
}) {
  const sourceTrust = classifyPluginSource(plugin, activeRegistryUrl);
  const compatibility = evaluatePluginCompatibility(
    runnerVersion,
    plugin.minRunnerVersion,
  );
  const incompatible = compatibility.status === "incompatible";
  const caps = getPluginCapabilityChips(plugin);
  const categoryMeta = getPluginCategoryMeta(plugin.category);
  const isInstalling =
    busyKey === `install:${selectedRunner}:${plugin.id}` ||
    plugin.runtimeStatus === "downloading";
  return (
    <div className="settings-plugin-card">
      <div className="settings-plugin-header">
        <div className="settings-plugin-info">
          <h4 className="settings-plugin-title">
            {plugin.displayName || plugin.name}
          </h4>
          <span className={`settings-plugin-category ${categoryMeta.key}`}>
            {categoryMeta.label}
          </span>
          <span className="settings-plugin-version">v{plugin.version}</span>
        </div>
        <button
          type="button"
          className="primary"
          disabled={
            busyKey !== null ||
            isInstalling ||
            isSelectedRunnerOffline ||
            incompatible
          }
          title={
            isSelectedRunnerOffline
              ? OFFLINE_ACTION_TOOLTIP
              : compatibility.upgradeHint
          }
          onClick={() => onRequestInstall(plugin)}
        >
          {incompatible
            ? "版本不兼容"
            : isInstalling
              ? "下载安装中…"
              : "安装并启用"}
        </button>
      </div>
      <p className="settings-plugin-desc">{plugin.description}</p>
      <PluginProvenanceRow plugin={plugin} />
      {incompatible && (
        <p className="settings-plugin-compat-hint">
          {compatibility.upgradeHint}
        </p>
      )}
      {actionFailure && (
        <PluginInlineFailureNotice
          failure={actionFailure}
          busyKey={busyKey}
          isSelectedRunnerOffline={isSelectedRunnerOffline}
          onRetryFailure={onRetryFailure}
        />
      )}
      <div className="settings-plugin-footer">
        <span className={`settings-plugin-trust-badge ${sourceTrust.kind}`}>
          {sourceTrust.host
            ? `${sourceTrust.label} · ${sourceTrust.host}`
            : sourceTrust.label}
        </span>
        <PluginCompatibilityBadge compatibility={compatibility} />
        {caps.length > 0 && (
          <div
            className="settings-plugin-caps"
            role="list"
            aria-label="支持能力"
          >
            {caps.map((cap) => (
              <span
                key={cap}
                className="settings-plugin-cap-chip"
                role="listitem"
              >
                {cap}
              </span>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
