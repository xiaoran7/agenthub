import type { AgentPlugin } from "@agent-pulse/contracts";
import {
  OFFLINE_ACTION_TOOLTIP,
  classifyPluginSource,
  getPluginBadgeState,
  getPluginCapabilityChips,
  getPluginCategoryMeta,
} from "./plugin-catalog-model";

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
  const categoryMeta = getPluginCategoryMeta(plugin.category);
  const caps = getPluginCapabilityChips(plugin);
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
          <div className="settings-plugin-caps" aria-label="支持能力">
            {caps.map((cap) => (
              <span key={cap} className="settings-plugin-cap-chip">
                {cap}
              </span>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

export interface CatalogPluginCardProps {
  plugin: AgentPlugin;
  activeRegistryUrl?: string | undefined;
  busyKey: string | null;
  isSelectedRunnerOffline: boolean;
  onInstall: (plugin: AgentPlugin) => void;
}

export function CatalogPluginCard({
  plugin,
  activeRegistryUrl,
  busyKey,
  isSelectedRunnerOffline,
  onInstall,
}: CatalogPluginCardProps) {
  const isInstalling =
    busyKey === `install:${plugin.id}` ||
    plugin.runtimeStatus === "downloading";
  const categoryMeta = getPluginCategoryMeta(plugin.category);
  const caps = getPluginCapabilityChips(plugin);
  const sourceTrust = classifyPluginSource(plugin, activeRegistryUrl);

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
          disabled={busyKey !== null || isInstalling || isSelectedRunnerOffline}
          title={isSelectedRunnerOffline ? OFFLINE_ACTION_TOOLTIP : undefined}
          onClick={() => onInstall(plugin)}
        >
          {isInstalling ? "下载安装中…" : "安装并启用"}
        </button>
      </div>
      <p className="settings-plugin-desc">{plugin.description}</p>
      <div className="settings-plugin-footer">
        <span className={`settings-plugin-trust-badge ${sourceTrust.kind}`}>
          {sourceTrust.host
            ? `${sourceTrust.label} · ${sourceTrust.host}`
            : sourceTrust.label}
        </span>
        {caps.length > 0 && (
          <div className="settings-plugin-caps" aria-label="支持能力">
            {caps.map((cap) => (
              <span key={cap} className="settings-plugin-cap-chip">
                {cap}
              </span>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
