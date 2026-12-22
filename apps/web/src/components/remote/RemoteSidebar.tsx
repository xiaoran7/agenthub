import type { RefObject } from "react";
import type { RemotePendingApproval } from "@agent-pulse/contracts/remote";
import type { AccountView } from "../../lib/account";
import type { RemoteRunner, RemoteSession } from "../../lib/remote-types";
import type {
  AttentionEntry,
  ProviderKind,
  TreeSessionItem,
  WorkingSessionEntry,
} from "../../lib/session-tree";
import {
  SIDEBAR_WIDTH_MAX,
  SIDEBAR_WIDTH_MIN,
  getSidebarWidthPresetLabel,
} from "../../lib/sidebar-resizer";
import { AttentionQueue } from "../AttentionQueue";
import { SettingsIcon } from "../remote-console-constants";
import { RemoteSessionTree } from "./RemoteSessionTree";
import {
  RemoteSidebarSelectors,
  type AgentOptionItem,
  type DeviceOptionItem,
} from "./RemoteSidebarSelectors";

export interface RemoteSidebarProps {
  isMobile: boolean;
  mobileDrawerOpen: boolean;
  drawerAnimated: boolean;
  sidebarCollapsed: boolean;
  sidebarWidth: number;
  mobileDrawerRef: RefObject<HTMLElement | null>;
  searchInputRef: RefObject<HTMLInputElement | null>;
  deviceMenuRef: RefObject<HTMLDivElement | null>;
  deviceMenuButtonRef: RefObject<HTMLButtonElement | null>;
  agentMenuRef: RefObject<HTMLDivElement | null>;
  agentMenuButtonRef: RefObject<HTMLButtonElement | null>;
  onSidebarTouchStart: React.TouchEventHandler<HTMLElement>;
  onSidebarTouchMove: React.TouchEventHandler<HTMLElement>;
  onSidebarTouchEnd: React.TouchEventHandler<HTMLElement>;
  onCloseMobileDrawer: (restoreFocus?: boolean) => void;
  onToggleSidebar: () => void;
  onResizerMouseDown: (e: React.MouseEvent) => void;
  onResizerKeyDown: (e: React.KeyboardEvent) => void;
  onResizerClick: () => void;
  onCycleSidebarWidth: () => void;
  searchOpen: boolean;
  setSearchOpen: React.Dispatch<React.SetStateAction<boolean>>;
  sessionSearchQuery: string;
  setSessionSearchQuery: (q: string) => void;
  attention: AttentionEntry[];
  workingSessions: WorkingSessionEntry[];
  pendingApprovalsBySessionKey: Map<string, RemotePendingApproval[]>;
  submittingApproval: { id: string; action: "approve" | "decline" } | null;
  onOpenAttention: (entry: AttentionEntry) => void;
  onOpenWorking: (entry: WorkingSessionEntry) => void;
  onResolveAttentionApproval: (
    entry: AttentionEntry,
    approval: RemotePendingApproval,
    approved: boolean,
  ) => void;
  deviceList: DeviceOptionItem[];
  activeRunnerId: string;
  activeDevice?: DeviceOptionItem | undefined;
  deviceMenuOpen: boolean;
  setDeviceMenuOpen: React.Dispatch<React.SetStateAction<boolean>>;
  agentMenuOpen: boolean;
  setAgentMenuOpen: React.Dispatch<React.SetStateAction<boolean>>;
  isActiveRunnerHelloPending: boolean;
  availableAgentsForCurrentDevice: AgentOptionItem[];
  totalSessionsForCurrentDevice: number;
  currentAgentInfo: AgentOptionItem;
  providerFilter: ProviderKind | "all";
  onSelectDevice: (runnerId: string) => void;
  onSelectAgent: (agentType: ProviderKind | "all") => void;
  flatSessionsForDevice: TreeSessionItem[];
  visibleSessionCount: number;
  sessions: RemoteSession[];
  runners: RemoteRunner[];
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
  account?: AccountView | null | undefined;
  onOpenInsights: (runnerId?: string) => void;
  onOpenSettings: () => void;
  onLogout?: (() => void) | undefined;
}

export function RemoteSidebar({
  isMobile,
  mobileDrawerOpen,
  drawerAnimated,
  sidebarCollapsed,
  sidebarWidth,
  mobileDrawerRef,
  searchInputRef,
  deviceMenuRef,
  deviceMenuButtonRef,
  agentMenuRef,
  agentMenuButtonRef,
  onSidebarTouchStart,
  onSidebarTouchMove,
  onSidebarTouchEnd,
  onCloseMobileDrawer,
  onToggleSidebar,
  onResizerMouseDown,
  onResizerKeyDown,
  onResizerClick,
  onCycleSidebarWidth,
  searchOpen,
  setSearchOpen,
  sessionSearchQuery,
  setSessionSearchQuery,
  attention,
  workingSessions,
  pendingApprovalsBySessionKey,
  submittingApproval,
  onOpenAttention,
  onOpenWorking,
  onResolveAttentionApproval,
  deviceList,
  activeRunnerId,
  activeDevice,
  deviceMenuOpen,
  setDeviceMenuOpen,
  agentMenuOpen,
  setAgentMenuOpen,
  isActiveRunnerHelloPending,
  availableAgentsForCurrentDevice,
  totalSessionsForCurrentDevice,
  currentAgentInfo,
  providerFilter,
  onSelectDevice,
  onSelectAgent,
  flatSessionsForDevice,
  visibleSessionCount,
  sessions,
  runners,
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
  account,
  onOpenInsights,
  onOpenSettings,
  onLogout,
}: RemoteSidebarProps) {
  return (
    <>
      {isMobile && (
        <div
          className={`remote-drawer-backdrop ${mobileDrawerOpen ? "open" : ""}`}
          onClick={() => onCloseMobileDrawer(true)}
          aria-hidden="true"
        />
      )}
      <aside
        className={`remote-sidebar ${
          isMobile
            ? mobileDrawerOpen
              ? "drawer-open"
              : ""
            : sidebarCollapsed
              ? "collapsed"
              : ""
        }`}
        data-drawer-animated={drawerAnimated ? "true" : undefined}
        ref={mobileDrawerRef}
        role={isMobile ? "dialog" : undefined}
        aria-modal={isMobile && mobileDrawerOpen ? "true" : undefined}
        aria-label={isMobile ? "会话导航抽屉" : "会话侧边栏"}
        aria-hidden={isMobile && !mobileDrawerOpen ? true : undefined}
        inert={isMobile && !mobileDrawerOpen ? true : undefined}
        onTouchStart={onSidebarTouchStart}
        onTouchMove={onSidebarTouchMove}
        onTouchEnd={onSidebarTouchEnd}
        style={
          isMobile
            ? undefined
            : {
                width: sidebarCollapsed ? "0px" : `${sidebarWidth}px`,
                minWidth: sidebarCollapsed ? "0px" : `${sidebarWidth}px`,
                maxWidth: sidebarCollapsed ? "0px" : `${sidebarWidth}px`,
              }
        }
      >
        <div className="remote-sidebar-header">
          <div className="remote-brand">
            AgentHub <span>Remote</span>
          </div>
          <div className="remote-header-actions">
            <button
              type="button"
              className={`remote-header-icon-btn ${
                searchOpen || sessionSearchQuery ? "active" : ""
              }`}
              title={searchOpen ? "收起搜索 (Ctrl+K)" : "搜索会话 (Ctrl+K)"}
              aria-label="搜索会话"
              onClick={() => setSearchOpen((prev) => !prev)}
            >
              <svg
                width="15"
                height="15"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                data-icon="search"
                aria-hidden="true"
              >
                <g className="ah-p ah-search-lens">
                  <circle cx="11" cy="11" r="8" />
                  <line x1="21" y1="21" x2="16.65" y2="16.65" />
                </g>
              </svg>
            </button>

            <button
              type="button"
              className="remote-header-icon-btn"
              title="新建会话"
              aria-label="新建会话"
              onClick={() => onOpenLaunchModal()}
            >
              <svg
                width="15"
                height="15"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.2"
                strokeLinecap="round"
                strokeLinejoin="round"
                data-icon="plus"
                aria-hidden="true"
              >
                <g className="ah-p ah-plus-mark">
                  <line x1="12" y1="5" x2="12" y2="19" />
                  <line x1="5" y1="12" x2="19" y2="12" />
                </g>
              </svg>
            </button>

            {isMobile ? (
              <button
                type="button"
                className="remote-header-icon-btn"
                title="关闭菜单"
                aria-label="关闭菜单"
                onClick={() => onCloseMobileDrawer(true)}
              >
                <svg
                  width="16"
                  height="16"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2.2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <line x1="18" y1="6" x2="6" y2="18" />
                  <line x1="6" y1="6" x2="18" y2="18" />
                </svg>
              </button>
            ) : (
              <>
                <button
                  type="button"
                  className="remote-header-icon-btn"
                  title={`切换侧边栏宽度（当前 ${getSidebarWidthPresetLabel(sidebarWidth)} · ${sidebarWidth}px）`}
                  aria-label="切换侧边栏宽度"
                  onClick={onCycleSidebarWidth}
                >
                  <svg
                    width="15"
                    height="15"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    <path d="M8 7l-5 5 5 5" />
                    <path d="M16 7l5 5-5 5" />
                    <line x1="3" y1="12" x2="21" y2="12" />
                  </svg>
                </button>
                <button
                  type="button"
                  className="remote-header-icon-btn"
                  title="收起侧边栏 (Ctrl+B)"
                  aria-label="收起侧边栏"
                  onClick={onToggleSidebar}
                >
                  <svg
                    width="15"
                    height="15"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    data-icon="sidebar-collapse"
                    aria-hidden="true"
                  >
                    <rect x="3" y="3" width="18" height="18" rx="2" ry="2" />
                    <line
                      className="ah-p ah-sb-rail"
                      x1="9"
                      y1="3"
                      x2="9"
                      y2="21"
                    />
                    <path className="ah-p ah-sb-chev" d="M15 9l-3 3 3 3" />
                  </svg>
                </button>
              </>
            )}
          </div>
        </div>

        {(searchOpen || sessionSearchQuery) && (
          <div className="remote-sidebar-search-compact">
            <svg
              className="remote-search-icon"
              width="12"
              height="12"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              aria-hidden="true"
            >
              <circle cx="11" cy="11" r="8" />
              <line x1="21" y1="21" x2="16.65" y2="16.65" />
            </svg>
            <input
              ref={searchInputRef}
              type="text"
              className="remote-sidebar-search-input"
              placeholder="搜索会话、Agent、模型或目录…"
              aria-label="搜索会话、Agent、模型或目录"
              value={sessionSearchQuery}
              autoFocus
              onChange={(e) => setSessionSearchQuery(e.target.value)}
            />
            {sessionSearchQuery && (
              <button
                type="button"
                className="remote-search-clear"
                title="清空搜索"
                aria-label="清空搜索"
                onClick={() => setSessionSearchQuery("")}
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
                >
                  <line x1="18" y1="6" x2="6" y2="18" />
                  <line x1="6" y1="6" x2="18" y2="18" />
                </svg>
              </button>
            )}
          </div>
        )}

        <AttentionQueue
          entries={attention}
          workingSessions={workingSessions}
          approvalsBySession={pendingApprovalsBySessionKey}
          submitting={submittingApproval}
          onOpen={onOpenAttention}
          onOpenWorking={onOpenWorking}
          onResolve={onResolveAttentionApproval}
        />

        <RemoteSidebarSelectors
          deviceMenuRef={deviceMenuRef}
          deviceMenuButtonRef={deviceMenuButtonRef}
          agentMenuRef={agentMenuRef}
          agentMenuButtonRef={agentMenuButtonRef}
          deviceList={deviceList}
          activeRunnerId={activeRunnerId}
          activeDevice={activeDevice}
          deviceMenuOpen={deviceMenuOpen}
          setDeviceMenuOpen={setDeviceMenuOpen}
          agentMenuOpen={agentMenuOpen}
          setAgentMenuOpen={setAgentMenuOpen}
          isActiveRunnerHelloPending={isActiveRunnerHelloPending}
          availableAgentsForCurrentDevice={availableAgentsForCurrentDevice}
          totalSessionsForCurrentDevice={totalSessionsForCurrentDevice}
          currentAgentInfo={currentAgentInfo}
          providerFilter={providerFilter}
          onSelectDevice={onSelectDevice}
          onSelectAgent={onSelectAgent}
        />

        <RemoteSessionTree
          activeRunnerId={activeRunnerId}
          isActiveRunnerHelloPending={isActiveRunnerHelloPending}
          hasAvailableAgents={availableAgentsForCurrentDevice.length > 0}
          activeDeviceOnline={Boolean(activeDevice?.online)}
          currentAgentName={currentAgentInfo.name}
          providerFilter={providerFilter}
          sessionSearchQuery={sessionSearchQuery}
          flatSessionsForDevice={flatSessionsForDevice}
          visibleSessionCount={visibleSessionCount}
          sessions={sessions}
          selected={selected}
          busy={busy}
          resumingCandidateKey={resumingCandidateKey}
          copiedSessionId={copiedSessionId}
          pendingApprovalCounts={pendingApprovalCounts}
          supportsCodexControl={supportsCodexControl}
          supportsUniversalPreview={supportsUniversalPreview}
          onShowMore={onShowMore}
          onOpenLaunchModal={onOpenLaunchModal}
          onSelectActiveSession={onSelectActiveSession}
          onResumeCandidate={onResumeCandidate}
          onCopySessionId={onCopySessionId}
        />

        <div className="remote-sidebar-footer">
          <div className="remote-runner-status">
            <span
              className={`remote-status-dot ${runners.some((item) => !item.revoked && item.online) ? "online" : "offline"}`}
            />
            <span>
              {runners.filter((item) => !item.revoked && item.online).length}{" "}
              台电脑在线
            </span>
            <button
              type="button"
              className="remote-insights-entry-btn"
              style={{ marginLeft: "auto" }}
              onClick={() => onOpenInsights(activeRunnerId || undefined)}
              title="查看用量统计、MCP 与插件"
            >
              用量与能力
            </button>
          </div>
          {account?.user ? (
            <div className="remote-account-card">
              <div className="remote-account-avatar" aria-hidden="true">
                {account.user.avatar_data_url &&
                account.user.avatar_data_url.trim().length > 0 ? (
                  <img
                    src={account.user.avatar_data_url}
                    alt=""
                    referrerPolicy="no-referrer"
                    onError={(e) => {
                      e.currentTarget.style.display = "none";
                    }}
                  />
                ) : (
                  (
                    account.user.display_name?.[0] ||
                    account.user.email?.[0] ||
                    "U"
                  ).toUpperCase()
                )}
              </div>
              <span className="remote-account-name" title={account.user.email}>
                {account.user.display_name || account.user.email}
              </span>
              <div className="remote-account-actions">
                <button
                  className="remote-account-btn"
                  onClick={onOpenSettings}
                  type="button"
                  title="设置"
                >
                  <SettingsIcon size={14} />
                  <span>设置</span>
                </button>
                {onLogout && (
                  <button
                    className="remote-account-btn logout"
                    onClick={onLogout}
                    type="button"
                    title="退出登录"
                  >
                    退出
                  </button>
                )}
              </div>
            </div>
          ) : (
            <div
              className="remote-account-actions"
              style={{ marginTop: "4px" }}
            >
              <button
                className="remote-account-btn"
                onClick={onOpenSettings}
                type="button"
                style={{ width: "100%", justifyContent: "center" }}
                title="设置"
              >
                <SettingsIcon size={14} />
                <span>设置</span>
              </button>
            </div>
          )}
        </div>
      </aside>
      {!sidebarCollapsed && !isMobile && (
        <div
          className="remote-sidebar-resizer"
          role="separator"
          tabIndex={0}
          aria-orientation="vertical"
          aria-label="调整侧边栏宽度"
          aria-valuemin={SIDEBAR_WIDTH_MIN}
          aria-valuemax={SIDEBAR_WIDTH_MAX}
          aria-valuenow={sidebarWidth}
          aria-valuetext={`${sidebarWidth}px`}
          onMouseDown={onResizerMouseDown}
          onKeyDown={onResizerKeyDown}
          onClick={onResizerClick}
          title="拖拽、按左右方向键或点击切换侧边栏宽度"
        />
      )}
    </>
  );
}
