import { useState } from "react";
import { AgentHubLogoMark } from "../AgentHubLogoMark";
import {
  PERMISSION_MODE_OPTIONS,
  QUICK_PROMPT_SNIPPETS,
  SANDBOX_OPTIONS,
  type LaunchAgentType,
} from "../remote-console-constants";
import { Select } from "../Select";
import { AgentBrandIcon } from "./AgentBrandIcon";
import { RemoteLaunchComposer } from "./RemoteLaunchComposer";
import type { useRemoteLaunch } from "./useRemoteLaunch";

export interface RemoteWelcomeProps {
  loading: boolean;
  isMobile: boolean;
  runner: string;
  launchState: ReturnType<typeof useRemoteLaunch>;
  canBrowseRemoteFs: boolean;
  onRunnerChange: (runnerId: string) => void;
  onOpenFolderBrowser: () => void;
  onOpenSettings: () => void;
  onError: (msg: string) => void;
}

export function RemoteWelcome({
  loading,
  isMobile,
  runner,
  launchState,
  canBrowseRemoteFs,
  onRunnerChange,
  onOpenFolderBrowser,
  onOpenSettings,
  onError,
}: RemoteWelcomeProps) {
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [starterFocusTick, setStarterFocusTick] = useState(0);

  const {
    launchBusy: busy,
    workspace,
    nativeId,
    agentType,
    model,
    effort,
    sandbox,
    launchPermissionMode,
    initialPrompt,
    attachments,
    focusEpoch,
    onlineDeviceOptions,
    launchWorkspaceOptions,
    launchSessionOptions,
    launchAgentOptions,
    launchModelOptions,
  } = launchState;

  const hasOnlineHost = onlineDeviceOptions.length > 0;
  const activeHostOption =
    onlineDeviceOptions.find((item) => item.value === runner) ??
    onlineDeviceOptions[0];
  const selectedAgent =
    launchAgentOptions.find((opt) => opt.value === agentType) ??
    launchAgentOptions[0];
  const agentLabel = selectedAgent?.label ?? "Agent";
  const showCodexSandbox = !nativeId && agentType === "codex";
  const showAdvancedPanel = advancedOpen || Boolean(nativeId);
  const canSubmit =
    !busy && hasOnlineHost && Boolean(runner) && Boolean(workspace);

  const selectedResumeSession = nativeId
    ? launchSessionOptions.find((opt) => opt.value === nativeId)
    : undefined;

  return (
    <div
      key="welcome"
      className="remote-welcome remote-launch-stage remote-view-enter"
    >
      <div className="remote-launch-stage-inner">
        <div className="remote-launch-hero">
          <div className="remote-launch-brand-tile" aria-hidden="true">
            <AgentHubLogoMark size={30} />
          </div>
          <h2>
            {loading
              ? "正在连接设备…"
              : nativeId
                ? "接管电脑上的历史会话"
                : "今天想交给哪位 Agent？"}
          </h2>
          <div className="remote-launch-host-bar">
            {onlineDeviceOptions.length === 1 && activeHostOption ? (
              <span className="remote-launch-stage-host-pill">
                <span className="remote-status-dot online" aria-hidden="true" />
                <span>{activeHostOption.label}</span>
              </span>
            ) : onlineDeviceOptions.length > 1 ? (
              <div className="remote-launch-stage-host-select">
                <span className="remote-status-dot online" aria-hidden="true" />
                <Select
                  variant="compact"
                  placement="bottom"
                  label="执行电脑"
                  value={runner}
                  placeholder="选择在线电脑"
                  options={onlineDeviceOptions}
                  onChange={onRunnerChange}
                />
              </div>
            ) : !loading ? (
              <span className="remote-launch-stage-host-pill offline">
                <span className="remote-status-dot" aria-hidden="true" />
                <span>暂无在线电脑</span>
              </span>
            ) : null}
            <p className="remote-launch-hero-sub">
              {hasOnlineHost
                ? "选好引擎与目录直接发问，电脑原生执行并实时同步。"
                : loading
                  ? "正在同步在线设备与可用引擎…"
                  : "请在电脑端启动 AgentHub Runner，或在设置中检查连接。"}
            </p>
          </div>
        </div>

        {!nativeId && launchAgentOptions.length > 0 && (
          <div
            className="remote-launch-engine-strip"
            role="radiogroup"
            aria-label="选择执行 Agent"
          >
            {launchAgentOptions.map((opt) => {
              const active = opt.value === agentType;
              return (
                <button
                  key={opt.value}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  disabled={busy}
                  className={`remote-launch-engine-pill${active ? " active" : ""}`}
                  onClick={() => {
                    launchState.setAgentType(opt.value as LaunchAgentType);
                    launchState.setModel("");
                  }}
                >
                  <AgentBrandIcon agent={opt.value} size={18} eager />
                  <span className="remote-launch-engine-pill-label">
                    {opt.label}
                  </span>
                </button>
              );
            })}
          </div>
        )}

        {nativeId && (
          <div className="remote-launch-inline-banner info">
            <span>
              已选中历史会话：
              <strong>{selectedResumeSession?.label ?? nativeId}</strong>
            </span>
            <button
              type="button"
              className="remote-launch-inline-banner-btn"
              disabled={busy}
              onClick={() => launchState.setNativeId("")}
            >
              改为新建会话
            </button>
          </div>
        )}

        {hasOnlineHost && runner && launchWorkspaceOptions.length === 0 && (
          <div className="remote-launch-inline-banner warn">
            <span>
              {canBrowseRemoteFs
                ? "当前电脑尚未添加工作区目录，可直接浏览并授权文件夹。"
                : "请在所选电脑的 AgentHub 面板中添加授权工作区目录。"}
            </span>
            {canBrowseRemoteFs && (
              <button
                type="button"
                className="remote-launch-inline-banner-btn"
                disabled={busy}
                onClick={onOpenFolderBrowser}
              >
                浏览主机目录…
              </button>
            )}
          </div>
        )}

        <RemoteLaunchComposer
          busy={busy}
          isMobile={isMobile}
          canSubmit={canSubmit}
          hasOnlineHost={hasOnlineHost}
          runner={runner}
          workspace={workspace}
          nativeId={nativeId}
          agentLabel={agentLabel}
          model={model}
          effort={effort}
          launchPermissionMode={launchPermissionMode}
          sandbox={sandbox}
          initialPrompt={initialPrompt}
          attachments={attachments}
          focusEpoch={focusEpoch + starterFocusTick}
          advancedOpen={showAdvancedPanel}
          launchWorkspaceOptions={launchWorkspaceOptions}
          launchModelOptions={launchModelOptions}
          permissionModeOptions={PERMISSION_MODE_OPTIONS}
          canBrowseRemoteFs={canBrowseRemoteFs}
          onInitialPromptChange={launchState.setInitialPrompt}
          onFilesSelected={(files) =>
            void launchState.handleFilesSelected(files)
          }
          onRemoveAttachment={launchState.removeAttachment}
          onWorkspaceChange={(next) => {
            launchState.setWorkspace(next);
            launchState.setNativeId("");
          }}
          onModelChange={launchState.setModel}
          onEffortChange={launchState.setEffort}
          onPermissionModeChange={(mode) => {
            launchState.setLaunchPermissionMode(mode);
            if (mode === "acceptEdits" || mode === "bypassPermissions") {
              launchState.setSandbox("workspace-write");
            } else if (mode === "plan") {
              launchState.setSandbox("read-only");
            }
          }}
          onToggleAdvanced={() => setAdvancedOpen((prev) => !prev)}
          onOpenFolderBrowser={onOpenFolderBrowser}
          onSubmit={() => void launchState.launch()}
          onError={onError}
        />

        {showAdvancedPanel && (
          <div
            className="remote-launch-stage-advanced"
            aria-label="高级启动选项"
          >
            <div className="remote-launch-stage-advanced-field">
              <span className="remote-launch-stage-advanced-label">
                恢复电脑端已有会话
              </span>
              <Select
                label="会话"
                value={nativeId}
                disabled={busy || !hasOnlineHost}
                options={launchSessionOptions}
                onChange={launchState.setNativeId}
              />
            </div>
            {showCodexSandbox && (
              <div className="remote-launch-stage-advanced-field">
                <span className="remote-launch-stage-advanced-label">
                  文件沙箱范围（Codex）
                </span>
                <Select
                  label="文件沙箱（Codex）"
                  value={sandbox}
                  disabled={busy || !hasOnlineHost}
                  options={SANDBOX_OPTIONS}
                  onChange={(next) =>
                    launchState.setSandbox(
                      next as "read-only" | "workspace-write",
                    )
                  }
                />
              </div>
            )}
          </div>
        )}

        <div className="remote-launch-stage-footer">
          {!nativeId && !initialPrompt.trim() && hasOnlineHost && (
            <div className="remote-launch-starter-chips">
              {QUICK_PROMPT_SNIPPETS.map((snippet) => (
                <button
                  key={snippet.label}
                  type="button"
                  className="remote-launch-starter-chip"
                  disabled={busy}
                  onClick={() => {
                    launchState.setInitialPrompt(snippet.text);
                    setStarterFocusTick((n) => n + 1);
                  }}
                >
                  {snippet.label}
                </button>
              ))}
            </div>
          )}
          <button
            type="button"
            className="remote-launch-settings-link"
            onClick={onOpenSettings}
          >
            外观与连接设置
          </button>
        </div>
      </div>
    </div>
  );
}
