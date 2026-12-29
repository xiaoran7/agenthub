import { useMemo } from "react";
import type { RemoteSession } from "@xiaoran7/agenthub-remote-core/fold";
import { getCurrentItemAriaProps } from "../../lib/aria-state";
import {
  workspaceLabel,
  workspaceTooltip,
  type ProviderKind,
  type TreeSessionItem,
} from "../../lib/session-tree";
import {
  ChevronDownIcon,
  formatSessionTokenDetail,
  formatSessionTokens,
} from "../remote-console-constants";
import { CheckIcon, CopyIcon } from "../RemoteMessageCard";
import { AgentBrandIcon } from "./AgentBrandIcon";
import { SidebarSubagentBranch } from "./RemoteSubagentSwitcher";
import { isCodexThreadId, sessionKey } from "./remote-model-options";

const DEFER_RENDER_AFTER_INDEX = 16;
const SHOW_MORE_STEP = 40;

export interface RemoteSessionTreeProps {
  activeRunnerId: string;
  hasPairedDevices?: boolean;
  onOpenDevicePairing?: (() => void) | undefined;
  isActiveRunnerHelloPending: boolean;
  hasAvailableAgents: boolean;
  activeDeviceOnline: boolean;
  currentAgentName: string;
  providerFilter: ProviderKind | "all";
  sessionSearchQuery: string;
  flatSessionsForDevice: TreeSessionItem[];
  visibleSessionCount: number;
  sessions: RemoteSession[];
  selected: string;
  busy: boolean;
  resumingCandidateKey: string | null;
  copiedSessionId: string | null;
  pendingApprovalCounts: Map<string, number>;
  supportsCodexControl: (runnerId: string) => boolean;
  supportsUniversalPreview?: ((runnerId: string) => boolean) | undefined;
  onShowMore: (stepCount?: number) => void;
  onOpenLaunchModal: (preferredWorkspace?: string) => void;
  onSelectActiveSession: (sessionKey: string) => void;
  onResumeCandidate: (
    runnerId: string,
    workspaceId: string,
    providerSessionId: string,
  ) => void;
  onCopySessionId: (id: string, e: React.MouseEvent) => void;
}

export function RemoteSessionTree({
  activeRunnerId,
  hasPairedDevices = Boolean(activeRunnerId),
  onOpenDevicePairing,
  isActiveRunnerHelloPending,
  hasAvailableAgents,
  activeDeviceOnline,
  currentAgentName,
  providerFilter,
  sessionSearchQuery,
  flatSessionsForDevice,
  visibleSessionCount,
  sessions,
  selected,
  busy,
  resumingCandidateKey,
  copiedSessionId,
  pendingApprovalCounts,
  supportsCodexControl,
  supportsUniversalPreview,
  onShowMore,
  onOpenLaunchModal,
  onSelectActiveSession,
  onResumeCandidate,
  onCopySessionId,
}: RemoteSessionTreeProps) {
  const sessionsByKey = useMemo(() => {
    const map = new Map<string, RemoteSession>();
    for (const entry of sessions) {
      const key = sessionKey(entry);
      if (!map.has(key)) {
        map.set(key, entry);
      }
    }
    return map;
  }, [sessions]);

  const visibleLimit = sessionSearchQuery
    ? Math.max(visibleSessionCount, 120)
    : visibleSessionCount;
  const visibleItems = flatSessionsForDevice.slice(0, visibleLimit);
  const remainingCount = Math.max(
    0,
    flatSessionsForDevice.length - visibleItems.length,
  );

  return (
    <div className="remote-session-tree">
      {!activeRunnerId ? (
        <div className="remote-tree-empty-card">
          <p className="remote-tree-empty-text">
            {hasPairedDevices
              ? "请先在上方选择电脑"
              : "尚未配对电脑，配对后即可查看与恢复会话"}
          </p>
          {!hasPairedDevices && onOpenDevicePairing && (
            <button
              type="button"
              className="remote-empty-new-btn"
              onClick={onOpenDevicePairing}
            >
              <svg
                width="12"
                height="12"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.5"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
                style={{ marginRight: 6 }}
              >
                <line x1="12" y1="5" x2="12" y2="19" />
                <line x1="5" y1="12" x2="19" y2="12" />
              </svg>
              配对电脑
            </button>
          )}
        </div>
      ) : isActiveRunnerHelloPending ? (
        <div className="remote-tree-empty-card">
          <p className="remote-tree-empty-text">正在同步会话列表…</p>
        </div>
      ) : !hasAvailableAgents ? (
        <div className="remote-tree-empty-card">
          <p className="remote-tree-empty-text">
            当前电脑未检测到 Agent 运行环境
          </p>
        </div>
      ) : flatSessionsForDevice.length === 0 ? (
        <div className="remote-tree-empty-card">
          <p className="remote-tree-empty-text">
            {sessionSearchQuery
              ? `未找到与 "${sessionSearchQuery}" 匹配的会话`
              : activeDeviceOnline
                ? providerFilter === "all"
                  ? "当前电脑暂无会话"
                  : `暂无 ${currentAgentName} 的会话`
                : "电脑已离线"}
          </p>
          {activeDeviceOnline && !sessionSearchQuery && (
            <button
              type="button"
              className="remote-empty-new-btn"
              onClick={() => onOpenLaunchModal()}
            >
              <svg
                width="12"
                height="12"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.5"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
                style={{ marginRight: 6 }}
              >
                <line x1="12" y1="5" x2="12" y2="19" />
                <line x1="5" y1="12" x2="19" y2="12" />
              </svg>
              新建会话
            </button>
          )}
        </div>
      ) : (
        <div className="remote-node-sessions flat">
          {visibleItems.map((item, index) => {
            const deferredClass =
              index >= DEFER_RENDER_AFTER_INDEX
                ? " remote-session-deferred"
                : "";
            const wsName = workspaceLabel(item.workspaceId);
            const wsTip = workspaceTooltip(item.workspaceId);
            const tokenText = formatSessionTokens(item.totalTokens);
            const tokenDetail = formatSessionTokenDetail(item);

            if (item.kind === "active") {
              const activeSession = sessionsByKey.get(item.sessionKey);
              const isSelected = item.sessionKey === selected;
              const pendingCount =
                pendingApprovalCounts.get(item.sessionKey) ?? 0;
              const isRunning =
                Boolean(activeSession?.online) &&
                item.session.execution_state === "running";
              const isWaiting =
                Boolean(activeSession?.online) &&
                (item.session.execution_state === "awaiting_permission" ||
                  item.session.execution_state === "awaiting_input");
              const liveStateClass = isRunning
                ? "running"
                : isWaiting
                  ? "waiting"
                  : !item.session.control_connected && activeSession?.online
                    ? "reconnecting"
                    : "idle";

              return (
                <div className="remote-session-with-subagents" key={item.key}>
                  <div
                    className={`remote-session${isSelected ? " selected" : ""}${deferredClass}`}
                  >
                    <button
                      type="button"
                      className="remote-session-main"
                      {...getCurrentItemAriaProps(isSelected)}
                      onClick={() => {
                        if (activeSession === undefined) return;
                        onSelectActiveSession(item.sessionKey);
                      }}
                    >
                      <span className="remote-session-top-line">
                        <span
                          className="remote-session-icon-wrap"
                          title={item.provider.name}
                        >
                          <AgentBrandIcon
                            agent={item.provider.type}
                            size={16}
                          />
                          <span
                            className={`remote-session-state-dot ${liveStateClass}`}
                            aria-hidden="true"
                          />
                        </span>
                        <span className="remote-session-title">
                          {item.title}
                        </span>
                      </span>
                      <span className="remote-session-meta">
                        {isRunning ? (
                          <span className="remote-session-shimmer-label">
                            {item.session.control_connected
                              ? "正在工作"
                              : "桌面端运行中"}
                          </span>
                        ) : item.session.execution_state ===
                          "awaiting_permission" ? (
                          <span className="remote-session-badge waiting">
                            待审批
                          </span>
                        ) : item.session.execution_state ===
                          "awaiting_input" ? (
                          <span className="remote-session-badge waiting">
                            待输入
                          </span>
                        ) : !item.session.control_connected &&
                          activeSession?.online ? (
                          <span className="remote-session-badge reconnecting">
                            {item.session.execution_state ===
                            "releasing_control"
                              ? "正在归还"
                              : busy && isSelected
                                ? "处理中"
                                : "只读"}
                          </span>
                        ) : null}
                        {wsName && (
                          <span
                            className="remote-session-ws-tag"
                            title={wsTip || wsName}
                          >
                            {wsName}
                          </span>
                        )}
                        {item.model && (
                          <span
                            className="remote-session-pill-tag"
                            title={`模型: ${item.model}`}
                          >
                            {item.model.replace(/^models\//u, "")}
                          </span>
                        )}
                        {tokenText && (
                          <span
                            className="remote-session-tokens"
                            title={
                              tokenDetail ||
                              `Token 用量: ${item.totalTokens?.toLocaleString()}`
                            }
                          >
                            {tokenText}
                          </span>
                        )}
                      </span>
                    </button>
                    <div className="remote-session-actions-hover">
                      {pendingCount > 0 && (
                        <span
                          className="remote-tree-badge-pending"
                          title={`有 ${pendingCount} 项待确认审批`}
                        >
                          <span aria-hidden="true">
                            !{pendingCount > 1 ? ` ${pendingCount}` : ""}
                          </span>
                          <span className="sr-only">
                            有 {pendingCount} 项待确认审批
                          </span>
                        </span>
                      )}
                      <button
                        type="button"
                        className={`remote-session-action-btn ${
                          copiedSessionId === item.sessionKey ? "copied" : ""
                        }`}
                        title={
                          copiedSessionId === item.sessionKey
                            ? "已复制会话ID"
                            : "复制会话ID"
                        }
                        aria-label="复制会话ID"
                        onClick={(e) => onCopySessionId(item.sessionKey, e)}
                      >
                        {copiedSessionId === item.sessionKey ? (
                          <>
                            <CheckIcon size={12} />
                            <span className="remote-copy-inline-label">
                              已复制
                            </span>
                          </>
                        ) : (
                          <CopyIcon size={12} />
                        )}
                      </button>
                    </div>
                  </div>
                  {item.subagents && item.subagents.length > 0 && (
                    <SidebarSubagentBranch
                      subagents={item.subagents}
                      sessions={sessions}
                      selected={selected}
                      busy={busy}
                      onSelectActiveSession={onSelectActiveSession}
                      onResumeCandidate={onResumeCandidate}
                    />
                  )}
                </div>
              );
            }

            const isResumingThis = resumingCandidateKey === item.key;
            const isDesktopRunning =
              activeDeviceOnline && item.candidate.executionState === "running";
            const canPreview =
              supportsUniversalPreview?.(item.runnerId) === true ||
              (supportsCodexControl(item.runnerId) &&
                isCodexThreadId(item.providerSessionId));

            return (
              <div className="remote-session-with-subagents" key={item.key}>
                <div
                  className={`remote-session candidate${isResumingThis ? " resuming" : ""}${isDesktopRunning ? " is-desktop-running" : ""}${deferredClass}`}
                >
                  <button
                    type="button"
                    className="remote-session-main"
                    title={
                      canPreview
                        ? `${item.provider.name} · 查看历史会话`
                        : item.candidate.resumable === false
                          ? "电脑端目前仅发现会话元数据，尚不能远程恢复"
                          : `${item.provider.name} · 点击恢复：${item.title}`
                    }
                    disabled={
                      busy ||
                      (!canPreview && item.candidate.resumable === false)
                    }
                    onClick={() =>
                      onResumeCandidate(
                        item.runnerId,
                        item.workspaceId,
                        item.providerSessionId,
                      )
                    }
                  >
                    <span className="remote-session-top-line">
                      <span
                        className="remote-session-icon-wrap"
                        title={item.provider.name}
                      >
                        <AgentBrandIcon agent={item.provider.type} size={16} />
                        {isResumingThis ? (
                          <span
                            className="remote-session-state-dot reconnecting"
                            aria-hidden="true"
                          />
                        ) : isDesktopRunning ? (
                          <span
                            className="remote-session-state-dot running"
                            aria-hidden="true"
                          />
                        ) : null}
                      </span>
                      <span className="remote-session-title">{item.title}</span>
                    </span>
                    <span className="remote-session-meta">
                      {isResumingThis ? (
                        <span className="remote-session-badge reconnecting">
                          打开中…
                        </span>
                      ) : isDesktopRunning ? (
                        <span className="remote-session-shimmer-label">
                          桌面端运行中
                        </span>
                      ) : null}
                      {wsName && (
                        <span
                          className="remote-session-ws-tag"
                          title={wsTip || wsName}
                        >
                          {wsName}
                        </span>
                      )}
                      {item.model && (
                        <span
                          className="remote-session-pill-tag"
                          title={`模型: ${item.model}`}
                        >
                          {item.model.replace(/^models\//u, "")}
                        </span>
                      )}
                      {tokenText && (
                        <span
                          className="remote-session-tokens"
                          title={
                            tokenDetail ||
                            `Token 用量: ${item.totalTokens?.toLocaleString()}`
                          }
                        >
                          {tokenText}
                        </span>
                      )}
                    </span>
                  </button>
                  <div className="remote-session-actions-hover">
                    <button
                      type="button"
                      className={`remote-session-action-btn ${
                        copiedSessionId === item.providerSessionId
                          ? "copied"
                          : ""
                      }`}
                      title={
                        copiedSessionId === item.providerSessionId
                          ? "已复制会话ID"
                          : "复制会话ID"
                      }
                      aria-label="复制会话ID"
                      onClick={(e) =>
                        onCopySessionId(item.providerSessionId, e)
                      }
                    >
                      {copiedSessionId === item.providerSessionId ? (
                        <>
                          <CheckIcon size={12} />
                          <span className="remote-copy-inline-label">
                            已复制
                          </span>
                        </>
                      ) : (
                        <CopyIcon size={12} />
                      )}
                    </button>
                  </div>
                </div>
                {item.subagents && item.subagents.length > 0 && (
                  <SidebarSubagentBranch
                    subagents={item.subagents}
                    sessions={sessions}
                    selected={selected}
                    busy={busy}
                    onSelectActiveSession={onSelectActiveSession}
                    onResumeCandidate={onResumeCandidate}
                  />
                )}
              </div>
            );
          })}
          {remainingCount > 0 && (
            <div className="remote-workspace-more-row">
              <button
                type="button"
                className="remote-workspace-more-btn"
                onClick={() => onShowMore(SHOW_MORE_STEP)}
              >
                <ChevronDownIcon size={12} />
                <span>展开更多（还有 {remainingCount} 条）</span>
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
