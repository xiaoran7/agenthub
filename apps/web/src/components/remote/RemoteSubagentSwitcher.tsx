import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  buildSubagentIndex,
  resolveSessionFamily,
  type SessionSubagentFamily,
  type SubagentLink,
} from "@xiaoran7/agenthub-remote-core/subagents";
import type {
  DiscoveryCandidate,
  RemoteRunner,
  RemoteSession,
} from "@xiaoran7/agenthub-remote-core/fold";
import {
  getCurrentItemAriaProps,
  getDisclosureAriaProps,
} from "../../lib/aria-state";
import { sanitizeSessionTitle } from "../../lib/session-tree";
import { useMenuKeyboard } from "../../lib/useMenuKeyboard";
import { sessionKey } from "./remote-model-options";

export type { SessionSubagentFamily, SubagentLink };

export interface ConsoleSubagentNav {
  readonly family: SessionSubagentFamily | null;
  readonly openSubagent: (link: SubagentLink) => void;
  readonly openParent: () => void;
  readonly viewingSubagent: boolean;
}

export function useSubagentNav(
  sync: {
    runners: ReadonlyArray<RemoteRunner>;
    discovered: Map<string, DiscoveryCandidate>;
    snapshot: { sessions: ReadonlyArray<RemoteSession> };
  },
  session: RemoteSession | undefined,
  onSelectSession: (key: string) => void,
  launch: {
    resumeCandidate: (
      runnerId: string,
      workspaceId: string,
      providerSessionId: string,
    ) => void;
  },
): ConsoleSubagentNav {
  const { runners, discovered } = sync;
  const sessions = sync.snapshot.sessions;
  const onResumeCandidate = launch.resumeCandidate;
  const index = useMemo(() => buildSubagentIndex(runners), [runners]);
  const family = useMemo<SessionSubagentFamily | null>(() => {
    if (!session) return null;
    const disc = discovered.get(
      `${session.runner_id}/${session.binding.provider_session_id}`,
    );
    return resolveSessionFamily(
      index,
      session.runner_id,
      session.binding.provider_session_id,
      disc?.title ?? null,
      session.binding.workspace_path,
      disc?.provider ?? session.provider,
    );
  }, [index, session, discovered]);

  const openByProviderId = (
    runnerId: string,
    workspacePath: string,
    providerSessionId: string,
  ) => {
    const existing = sessions.find(
      (s) =>
        s.runner_id === runnerId &&
        s.binding.provider_session_id === providerSessionId,
    );
    if (existing) {
      onSelectSession(sessionKey(existing));
    } else {
      onResumeCandidate(runnerId, workspacePath, providerSessionId);
    }
  };

  const openSubagent = (link: SubagentLink) => {
    openByProviderId(
      link.runnerId,
      link.parentWorkspacePath,
      link.previewSessionId,
    );
  };

  const openParent = () => {
    if (!family) return;
    openByProviderId(
      family.runnerId,
      family.parentWorkspacePath,
      family.parentProviderSessionId,
    );
  };

  return {
    family,
    openSubagent,
    openParent,
    viewingSubagent: Boolean(family?.isViewingSubagent),
  };
}

function SubagentGraphIcon({ size = 14 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <circle cx="12" cy="5.5" r="2.8" />
      <circle cx="6" cy="18" r="2.8" />
      <circle cx="18" cy="18" r="2.8" />
      <line x1="10.6" y1="8.1" x2="7.4" y2="15.4" />
      <line x1="13.4" y1="8.1" x2="16.6" y2="15.4" />
    </svg>
  );
}

export interface RemoteHeaderSubagentSwitcherProps {
  family: SessionSubagentFamily;
  busy?: boolean | undefined;
  onOpenSubagent: (link: SubagentLink) => void;
  onOpenParent: () => void;
}

export function RemoteHeaderSubagentSwitcher({
  family,
  busy = false,
  onOpenSubagent,
  onOpenParent,
}: RemoteHeaderSubagentSwitcherProps) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  const closeMenu = useCallback(() => setOpen(false), []);
  const { onMenuKeyDown } = useMenuKeyboard({
    open,
    menuRef,
    triggerRef,
    onClose: closeMenu,
  });

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
    };
  }, [open]);

  const parentTitle = sanitizeSessionTitle(family.parentTitle) || "主会话";

  return (
    <div className="remote-subagent-switcher" ref={rootRef}>
      <button
        ref={triggerRef}
        type="button"
        className={`remote-subagent-trigger${family.runningCount > 0 ? " has-running" : ""}${family.isViewingSubagent ? " is-child" : ""}`}
        aria-expanded={open}
        aria-haspopup="menu"
        title="查看或切换当前会话的子代理"
        onClick={() => setOpen((v) => !v)}
      >
        <SubagentGraphIcon size={14} />
        <span className="remote-subagent-trigger-label">
          子代理 {family.subagents.length}
        </span>
        {family.runningCount > 0 && (
          <>
            <span className="remote-subagent-live-dot" aria-hidden="true" />
            <span className="sr-only">
              {family.runningCount} 个子代理运行中
            </span>
          </>
        )}
      </button>

      {open && (
        <div
          ref={menuRef}
          className="remote-subagent-popover"
          role="menu"
          aria-label="当前会话子代理"
          onKeyDown={onMenuKeyDown}
        >
          <div className="remote-subagent-popover-head" role="presentation">
            <span>本会话 · 子代理 ({family.subagents.length})</span>
            {family.runningCount > 0 && (
              <span className="remote-subagent-popover-running">
                {family.runningCount} 运行中
              </span>
            )}
          </div>
          <button
            type="button"
            role="menuitemradio"
            aria-checked={!family.isViewingSubagent}
            className={`remote-subagent-item is-parent${!family.isViewingSubagent ? " is-active" : ""}`}
            disabled={busy}
            onClick={() => {
              setOpen(false);
              if (family.isViewingSubagent) onOpenParent();
            }}
          >
            <span className="remote-subagent-item-badge">主</span>
            <span className="remote-subagent-item-body">
              <span className="remote-subagent-item-title">{parentTitle}</span>
              <span className="remote-subagent-item-meta">主会话</span>
            </span>
            {!family.isViewingSubagent && (
              <span className="remote-subagent-item-current">当前</span>
            )}
          </button>

          <div
            className="remote-subagent-list"
            role="group"
            aria-label="子代理列表"
          >
            {family.subagents.map((link) => {
              const isCurrent =
                family.isViewingSubagent &&
                family.activeSubagent?.previewSessionId ===
                  link.previewSessionId;
              const meta = [
                link.isRunning ? "正在工作" : "已完成",
                link.kind !== "subagent" ? link.kind : null,
                link.subagent.model
                  ? link.subagent.model.replace(/^models\//u, "")
                  : null,
              ]
                .filter(Boolean)
                .join(" · ");
              return (
                <button
                  type="button"
                  role="menuitemradio"
                  aria-checked={isCurrent}
                  key={link.previewSessionId}
                  className={`remote-subagent-item${isCurrent ? " is-active" : ""}`}
                  style={{
                    paddingLeft: `${10 + Math.min(link.depth - 1, 3) * 12}px`,
                  }}
                  disabled={busy}
                  onClick={() => {
                    setOpen(false);
                    if (!isCurrent) onOpenSubagent(link);
                  }}
                >
                  <span
                    className={`remote-subagent-status-dot${link.isRunning ? " running" : ""}`}
                    aria-hidden="true"
                  />
                  <span className="remote-subagent-item-body">
                    <span className="remote-subagent-item-title">
                      {link.title}
                    </span>
                    <span className="remote-subagent-item-meta">{meta}</span>
                  </span>
                  {isCurrent && (
                    <span className="remote-subagent-item-current">当前</span>
                  )}
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}

export function RemoteSubagentContextBanner({
  family,
  onOpenParent,
}: {
  family: SessionSubagentFamily;
  onOpenParent: () => void;
}) {
  const active = family.activeSubagent;
  if (!family.isViewingSubagent || !active) return null;
  const parentTitle = sanitizeSessionTitle(family.parentTitle) || "主会话";
  return (
    <div className="remote-subagent-banner" role="status">
      <span
        className={`remote-subagent-status-dot${active.isRunning ? " running" : ""}`}
        aria-hidden="true"
      />
      <span className="remote-subagent-banner-text">
        <strong>子代理 · {active.kind}</strong>
        <span>{active.isRunning ? "正在工作" : "只读预览"}</span>
        <span className="remote-subagent-banner-parent">
          来自：{parentTitle}
        </span>
      </span>
      <button
        type="button"
        className="remote-subagent-banner-back"
        onClick={onOpenParent}
      >
        返回主会话
      </button>
    </div>
  );
}

export function SidebarSubagentBranch({
  subagents,
  sessions,
  selected,
  busy,
  onSelectActiveSession,
  onResumeCandidate,
}: {
  subagents: ReadonlyArray<SubagentLink>;
  sessions: ReadonlyArray<RemoteSession>;
  selected: string;
  busy: boolean;
  onSelectActiveSession: (sessionKey: string) => void;
  onResumeCandidate: (
    runnerId: string,
    workspaceId: string,
    providerSessionId: string,
  ) => void;
}) {
  const runningCount = subagents.filter((s) => s.isRunning).length;
  const hasSelectedChild = subagents.some((s) =>
    sessions.some(
      (sess) =>
        sess.runner_id === s.runnerId &&
        sess.binding.provider_session_id === s.previewSessionId &&
        sessionKey(sess) === selected,
    ),
  );
  const [expanded, setExpanded] = useState(
    runningCount > 0 || hasSelectedChild,
  );

  const subagentsListId = useId();

  useEffect(() => {
    if (runningCount > 0 || hasSelectedChild) setExpanded(true);
  }, [runningCount, hasSelectedChild]);

  return (
    <div className="remote-sidebar-subagents">
      <button
        type="button"
        className="remote-sidebar-subagents-toggle"
        {...getDisclosureAriaProps(expanded, subagentsListId)}
        onClick={() => setExpanded((v) => !v)}
      >
        <SubagentGraphIcon size={12} />
        <span>
          子代理 {subagents.length}
          {runningCount > 0 ? ` · ${runningCount} 运行中` : ""}
        </span>
        <span className="remote-sidebar-subagents-caret">
          {expanded ? "▾" : "▸"}
        </span>
      </button>
      {expanded && (
        <div id={subagentsListId} className="remote-sidebar-subagents-list">
          {subagents.map((link) => {
            const existing = sessions.find(
              (s) =>
                s.runner_id === link.runnerId &&
                s.binding.provider_session_id === link.previewSessionId,
            );
            const activeKey = existing ? sessionKey(existing) : null;
            const isActive = activeKey !== null && activeKey === selected;
            return (
              <button
                type="button"
                key={link.previewSessionId}
                className={`remote-sidebar-subagent-row${isActive ? " active" : ""}`}
                {...getCurrentItemAriaProps(isActive)}
                style={{
                  paddingLeft: `${12 + Math.min(link.depth - 1, 3) * 10}px`,
                }}
                disabled={busy}
                title={`${link.kind} · ${link.title}`}
                onClick={() => {
                  if (activeKey) {
                    onSelectActiveSession(activeKey);
                  } else {
                    onResumeCandidate(
                      link.runnerId,
                      link.parentWorkspacePath,
                      link.previewSessionId,
                    );
                  }
                }}
              >
                <span
                  className={`remote-subagent-status-dot${link.isRunning ? " running" : ""}`}
                  aria-hidden="true"
                />
                <span className="remote-sidebar-subagent-title">
                  {link.title}
                </span>
                {link.kind !== "subagent" && (
                  <span className="remote-sidebar-subagent-kind">
                    {link.kind}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
