import type { AgentPlugin } from "@agent-pulse/contracts";
import {
  buildPluginProvenanceItems,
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
    <div
      className="settings-plugin-meta"
      role="group"
      aria-label="插件来源与元信息"
    >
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
