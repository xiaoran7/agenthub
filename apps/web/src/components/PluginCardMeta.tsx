import type { AgentPlugin } from "@agent-pulse/contracts";
import {
  buildPluginProvenanceItems,
  evaluatePluginCompatibility,
  type PluginCompatibilityInfo,
} from "../lib/plugin-compatibility";

export function PluginCompatibilityBadge({
  compatibility,
}: {
  compatibility: PluginCompatibilityInfo;
}) {
  return (
    <span className={`settings-plugin-badge ${compatibility.badgeTone}`}>
      {compatibility.badgeLabel}
    </span>
  );
}

export function PluginProvenanceRow({
  plugin,
}: {
  plugin: Pick<AgentPlugin, "author" | "license" | "homepage" | "sourceUrl">;
}) {
  const items = buildPluginProvenanceItems(plugin);
  if (items.length === 0) return null;
  return (
    <div className="settings-plugin-meta" aria-label="插件来源与元信息">
      {items.map((item) => (
        <span className="settings-plugin-meta-item" key={item.key}>
          <span className="settings-plugin-meta-label">{item.label}：</span>
          {item.href ? (
            <a
              className="settings-plugin-meta-link"
              href={item.href}
              target="_blank"
              rel="noopener noreferrer"
              title={item.href}
            >
              {item.value}
            </a>
          ) : (
            <span title={item.value}>{item.value}</span>
          )}
        </span>
      ))}
    </div>
  );
}

export interface CatalogPluginCardProps {
  plugin: AgentPlugin;
  busyKey: string | null;
  isSelectedRunnerOffline: boolean;
  offlineTooltip: string;
  runnerVersion?: string | undefined;
  onInstall: (plugin: AgentPlugin) => void;
}

export function CatalogPluginCard({
  plugin,
  busyKey,
  isSelectedRunnerOffline,
  offlineTooltip,
  runnerVersion,
  onInstall,
}: CatalogPluginCardProps) {
  const isInstalling =
    busyKey === `install:${plugin.id}` ||
    plugin.runtimeStatus === "downloading";
  const compatibility = evaluatePluginCompatibility(
    runnerVersion,
    plugin.minRunnerVersion,
  );
  const isIncompatible = compatibility.status === "incompatible";
  const installTitle = isSelectedRunnerOffline
    ? offlineTooltip
    : isIncompatible
      ? compatibility.upgradeHint
      : undefined;

  return (
    <div className="settings-plugin-card">
      <div className="settings-plugin-header">
        <div className="settings-plugin-info">
          <h4 className="settings-plugin-title">
            {plugin.displayName || plugin.name}
          </h4>
          <span className="settings-plugin-version">v{plugin.version}</span>
        </div>
        <button
          type="button"
          className="primary"
          disabled={
            busyKey !== null ||
            isInstalling ||
            isSelectedRunnerOffline ||
            isIncompatible
          }
          title={installTitle}
          onClick={() => onInstall(plugin)}
        >
          {isInstalling
            ? "下载安装中…"
            : isIncompatible
              ? "版本不兼容"
              : "安装并启用"}
        </button>
      </div>
      <p className="settings-plugin-desc">{plugin.description}</p>
      <PluginProvenanceRow plugin={plugin} />
      {isIncompatible && compatibility.upgradeHint && (
        <p className="settings-plugin-compat-hint" role="status">
          {compatibility.upgradeHint}
        </p>
      )}
      <div className="settings-plugin-footer">
        <PluginCompatibilityBadge compatibility={compatibility} />
      </div>
    </div>
  );
}
