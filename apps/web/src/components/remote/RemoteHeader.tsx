import type { RefObject } from "react";
import { getCurrentItemAriaProps } from "../../lib/aria-state";
import {
  GLOBAL_SHORTCUTS,
  formatShortcutTooltip,
} from "../../lib/console-shortcuts";
import type {
  DiscoveryCandidate,
  RemoteSession,
} from "@xiaoran7/agenthub-remote-core/fold";
import {
  getProviderInfo,
  workspaceLabel,
  type AttentionEntry,
  type PluginTreeHint,
  type ProviderKind,
} from "../../lib/session-tree";
import { MobileAttentionBanner } from "../MobileHeaderAccessories";
import { RemoteHeaderMenu } from "./RemoteHeaderMenu";
import {
  RemoteHeaderSubagentSwitcher,
  RemoteSubagentContextBanner,
  type ConsoleSubagentNav,
} from "./RemoteSubagentSwitcher";
import { REMOTE_SIDEBAR_ID } from "./RemoteSidebar";
import type { SessionBreadcrumb } from "./useRemoteSidebarState";

export interface RemoteHeaderProps {
  isMobile: boolean;
  mobileDrawerOpen: boolean;
  sidebarCollapsed: boolean;
  mobileMenuBtnRef: RefObject<HTMLButtonElement | null>;
  expandSidebarBtnRef?: RefObject<HTMLButtonElement | null> | undefined;
  attention: AttentionEntry[];
  workingCount?: number | undefined;
  isTurnExecuting?: boolean | undefined;
  selected: string;
  selectedSessionPath?: SessionBreadcrumb[] | undefined;
  session?: RemoteSession | undefined;
  discovered: Map<string, DiscoveryCandidate>;
  allKnownPlugins?: ReadonlyArray<PluginTreeHint> | undefined;
  releasingControl: boolean;
  sessionLoading: boolean;
  itemsCount: number;
  connected: boolean;
  codexSession: boolean;
  canTakeControl: boolean;
  isReadOnlyExternal: boolean;
  canReleaseControl: boolean;
  canDetachSession: boolean;
  busy: boolean;
  copiedSessionId: string | null;
  onOpenMobileDrawer: () => void;
  onToggleSidebar: () => void;
  onSelectSession: (sessionKey: string) => void;
  onSelectRunnerAndProvider: (
    runnerId?: string,
    provider?: ProviderKind,
  ) => void;
  onCloseMobileDrawer: () => void;
  onCopySessionId: (id: string, e: React.MouseEvent) => void;
  onNewSession: (workspacePath?: string) => void;
  onOpenAttentionSingle: (entry: AttentionEntry) => void;
  onOpenCommandPalette: () => void;
  onFindInSession?: (() => void) | undefined;
  onReconnect: (session: RemoteSession) => void;
  onReleaseControl: () => void;
  onDetachSession: () => void;
  subagentNav?: ConsoleSubagentNav | undefined;
}

export function RemoteHeader({
  isMobile,
  mobileDrawerOpen,
  sidebarCollapsed,
  mobileMenuBtnRef,
  expandSidebarBtnRef,
  attention,
  workingCount = 0,
  isTurnExecuting = false,
  selected,
  selectedSessionPath,
  session,
  discovered,
  allKnownPlugins,
  releasingControl,
  sessionLoading,
  itemsCount,
  connected,
  codexSession,
  canTakeControl,
  isReadOnlyExternal,
  canReleaseControl,
  canDetachSession,
  busy,
  copiedSessionId,
  onOpenMobileDrawer,
  onToggleSidebar,
  onSelectSession,
  onSelectRunnerAndProvider,
  onCloseMobileDrawer,
  onCopySessionId,
  onNewSession,
  onOpenAttentionSingle,
  onOpenCommandPalette,
  onFindInSession,
  onReconnect,
  onReleaseControl,
  onDetachSession,
  subagentNav,
}: RemoteHeaderProps) {
  const headerMeta = (() => {
    if (!session) {
      return {
        base: "电脑执行，随处继续。",
        liveStatus: null as null | {
          kind: "shimmer" | "waiting";
          label: string;
        },
      };
    }
    const providerName = getProviderInfo(
      session.binding.provider_session_id,
      discovered.get(
        `${session.runner_id}/${session.binding.provider_session_id}`,
      )?.provider ?? session.provider,
      allKnownPlugins,
    ).name;
    if (!session.online) {
      return { base: `${providerName} · 电脑离线`, liveStatus: null };
    }
    if (releasingControl) {
      return { base: `${providerName} · 正在归还控制`, liveStatus: null };
    }
    if (sessionLoading && itemsCount === 0) {
      return { base: `${providerName} · 正在同步历史`, liveStatus: null };
    }
    const execState = session.binding.execution_state;
    if (execState === "awaiting_permission") {
      return {
        base: providerName,
        liveStatus: { kind: "waiting" as const, label: "等待授权" },
      };
    }
    if (execState === "awaiting_input") {
      return {
        base: providerName,
        liveStatus: { kind: "waiting" as const, label: "等待输入" },
      };
    }
    if (!connected && isReadOnlyExternal) {
      return {
        base: providerName,
        liveStatus: { kind: "shimmer" as const, label: "电脑端运行中" },
      };
    }
    if (execState === "running" || isTurnExecuting) {
      return {
        base: providerName,
        liveStatus: { kind: "shimmer" as const, label: "正在工作" },
      };
    }
    if (!connected && canTakeControl) {
      return { base: `${providerName} · 发消息自动接管`, liveStatus: null };
    }
    if (!connected) {
      return { base: `${providerName} · 只读`, liveStatus: null };
    }
    return { base: providerName, liveStatus: null };
  })();
  const liveBadgeTotal = attention.length + workingCount;

  return (
    <>
      <header>
        <div className="remote-header-left">
          {isMobile ? (
            <button
              type="button"
              ref={mobileMenuBtnRef}
              className="remote-icon-btn mobile-menu-btn"
              title={
                attention.length > 0
                  ? `打开菜单（${attention.length} 项待处理）`
                  : workingCount > 0
                    ? `打开菜单（${workingCount} 个会话正在工作）`
                    : "打开菜单"
              }
              aria-label={
                attention.length > 0
                  ? `打开菜单，有 ${attention.length} 项待处理`
                  : workingCount > 0
                    ? `打开菜单，有 ${workingCount} 个会话正在工作`
                    : "打开菜单"
              }
              aria-controls={REMOTE_SIDEBAR_ID}
              aria-expanded={mobileDrawerOpen}
              onClick={onOpenMobileDrawer}
            >
              <svg
                width="20"
                height="20"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
              >
                <line x1="3" y1="12" x2="21" y2="12" />
                <line x1="3" y1="6" x2="21" y2="6" />
                <line x1="3" y1="18" x2="21" y2="18" />
              </svg>
              {liveBadgeTotal > 0 && (
                <span className="remote-mobile-menu-badge" aria-hidden="true">
                  {liveBadgeTotal > 9 ? "9+" : liveBadgeTotal}
                </span>
              )}
            </button>
          ) : (
            sidebarCollapsed && (
              <button
                ref={expandSidebarBtnRef}
                type="button"
                className="remote-icon-btn expand-btn"
                title={formatShortcutTooltip("展开侧边栏", "toggleSidebar")}
                aria-label="展开侧边栏"
                aria-controls={REMOTE_SIDEBAR_ID}
                aria-expanded={!sidebarCollapsed}
                onClick={onToggleSidebar}
              >
                <svg
                  width="18"
                  height="18"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  data-icon="sidebar-expand"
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
                  <path className="ah-p ah-sb-chev" d="M13 15l3-3-3-3" />
                </svg>
              </button>
            )
          )}
          <div className="remote-header-title-block">
            {selectedSessionPath && selectedSessionPath.length > 0 && (
              <nav className="remote-main-breadcrumb" aria-label="会话层级位置">
                <button
                  type="button"
                  className="remote-main-breadcrumb-root"
                  onClick={() => {
                    onSelectSession("");
                    if (isMobile) onCloseMobileDrawer();
                  }}
                >
                  全部会话
                </button>
                {selectedSessionPath.map((crumb, index) => {
                  const isLast = index === selectedSessionPath.length - 1;
                  return (
                    <span
                      className="remote-main-breadcrumb-item"
                      key={crumb.key}
                    >
                      <span
                        className="remote-main-breadcrumb-sep"
                        aria-hidden="true"
                      >
                        /
                      </span>
                      <button
                        type="button"
                        className="remote-main-breadcrumb-crumb"
                        data-current={isLast}
                        {...getCurrentItemAriaProps(isLast, "page")}
                        onClick={() => {
                          if (isLast) return;
                          if (isMobile) onCloseMobileDrawer();
                          if (crumb.sessionKey !== undefined) {
                            onSelectSession(crumb.sessionKey);
                          } else {
                            onSelectRunnerAndProvider(
                              crumb.runnerId,
                              crumb.provider,
                            );
                            onSelectSession("");
                          }
                        }}
                      >
                        {crumb.label}
                      </button>
                    </span>
                  );
                })}
              </nav>
            )}
            <h1>
              {session
                ? workspaceLabel(session.binding.workspace_path)
                : "新建任务"}
            </h1>
            <p className="remote-header-subtitle-row">
              <span>{headerMeta.base}</span>
              {headerMeta.liveStatus && (
                <>
                  <span aria-hidden="true">·</span>
                  {headerMeta.liveStatus.kind === "shimmer" ? (
                    <span className="remote-session-shimmer-label is-header">
                      {headerMeta.liveStatus.label}
                    </span>
                  ) : (
                    <span className="remote-header-status-waiting">
                      {headerMeta.liveStatus.label}
                    </span>
                  )}
                </>
              )}
            </p>
          </div>
        </div>

        <div className="remote-main-header-actions">
          {subagentNav?.family && (
            <RemoteHeaderSubagentSwitcher
              family={subagentNav.family}
              busy={busy}
              onOpenSubagent={subagentNav.openSubagent}
              onOpenParent={subagentNav.openParent}
            />
          )}
          <button
            type="button"
            className="remote-palette-trigger"
            title={formatShortcutTooltip(
              "快速切换会话或操作",
              "commandPalette",
            )}
            aria-label="快速切换会话或操作"
            onClick={onOpenCommandPalette}
          >
            <svg
              width="14"
              height="14"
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
            {!isMobile && (
              <>
                <span className="remote-palette-trigger-label">快速切换</span>
                <kbd className="remote-palette-kbd">
                  {GLOBAL_SHORTCUTS.commandPalette.label}
                </kbd>
              </>
            )}
          </button>

          {isMobile && Boolean(selected) && (
            <button
              type="button"
              className="remote-icon-btn mobile-new-btn"
              title="新建任务"
              aria-label="新建任务"
              onClick={() => onNewSession(session?.binding.workspace_path)}
            >
              <svg
                width="18"
                height="18"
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
          )}

          <RemoteHeaderMenu
            selectedSessionKey={selected}
            session={session}
            connected={connected}
            codexSession={codexSession}
            canTakeControl={canTakeControl}
            canReleaseControl={canReleaseControl}
            canDetachSession={canDetachSession}
            releasingControl={releasingControl}
            busy={busy}
            copiedSessionId={copiedSessionId}
            onCopySessionId={onCopySessionId}
            onFindInSession={onFindInSession}
            onReconnect={onReconnect}
            onReleaseControl={onReleaseControl}
            onDetachSession={onDetachSession}
          />
        </div>
      </header>
      {subagentNav?.family?.isViewingSubagent && (
        <RemoteSubagentContextBanner
          family={subagentNav.family}
          onOpenParent={subagentNav.openParent}
        />
      )}
      {isMobile && !mobileDrawerOpen && (
        <MobileAttentionBanner
          entries={attention}
          selectedSessionKey={selected}
          onOpenSingle={onOpenAttentionSingle}
          onOpenDrawer={onOpenMobileDrawer}
        />
      )}
    </>
  );
}
