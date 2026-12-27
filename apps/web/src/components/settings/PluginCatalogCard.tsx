import type { AgentPlugin } from "@agent-pulse/contracts";
import {
  OFFLINE_ACTION_TOOLTIP,
  type PluginActionFailure,
} from "./plugin-lifecycle-helpers";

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
  plugin,
  busyKey,
  selectedRunner,
  isSelectedRunnerOffline,
  actionFailure,
  onRequestInstall,
  onRetryFailure,
}: {
  plugin: AgentPlugin;
  busyKey: string | null;
  selectedRunner: string;
  isSelectedRunnerOffline: boolean;
  actionFailure?: PluginActionFailure | undefined;
  onRequestInstall: (plugin: AgentPlugin) => void;
  onRetryFailure: (failure: PluginActionFailure) => void;
}) {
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
          <span className="settings-plugin-version">v{plugin.version}</span>
        </div>
        <button
          type="button"
          className="primary"
          disabled={busyKey !== null || isInstalling || isSelectedRunnerOffline}
          title={isSelectedRunnerOffline ? OFFLINE_ACTION_TOOLTIP : undefined}
          onClick={() => onRequestInstall(plugin)}
        >
          {isInstalling ? "下载安装中…" : "安装并启用"}
        </button>
      </div>
      <p className="settings-plugin-desc">{plugin.description}</p>
      {actionFailure && (
        <PluginInlineFailureNotice
          failure={actionFailure}
          busyKey={busyKey}
          isSelectedRunnerOffline={isSelectedRunnerOffline}
          onRetryFailure={onRetryFailure}
        />
      )}
    </div>
  );
}
