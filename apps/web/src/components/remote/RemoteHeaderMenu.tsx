import { useCallback, useEffect, useRef, useState } from "react";
import type { RemoteSession } from "@xiaoran7/agenthub-remote-core/fold";
import { useMenuKeyboard } from "../../lib/useMenuKeyboard";
import { Confirm } from "../Confirm";
import { CheckIcon, CopyIcon } from "../RemoteMessageCard";

export interface RemoteHeaderMenuProps {
  selectedSessionKey: string;
  session?: RemoteSession | undefined;
  connected: boolean;
  codexSession: boolean;
  canTakeControl: boolean;
  canReleaseControl: boolean;
  canDetachSession: boolean;
  releasingControl: boolean;
  busy: boolean;
  copiedSessionId: string | null;
  onCopySessionId: (id: string, e: React.MouseEvent) => void;
  onFindInSession?: (() => void) | undefined;
  onReconnect: (session: RemoteSession) => void;
  onReleaseControl: () => void;
  onDetachSession: () => void;
}

export function RemoteHeaderMenu({
  selectedSessionKey,
  session,
  connected,
  codexSession,
  canTakeControl,
  canReleaseControl,
  canDetachSession,
  releasingControl,
  busy,
  copiedSessionId,
  onCopySessionId,
  onFindInSession,
  onReconnect,
  onReleaseControl,
  onDetachSession,
}: RemoteHeaderMenuProps) {
  const [open, setOpen] = useState(false);
  const [confirmDetachOpen, setConfirmDetachOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);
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
    setOpen(false);
    setConfirmDetachOpen(false);
  }, [selectedSessionKey]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
    };
  }, [open]);

  if (!selectedSessionKey || !session) return null;

  const isCopied = copiedSessionId === selectedSessionKey;
  const showTakeover = Boolean(
    session.online && !connected && !releasingControl && canTakeControl,
  );
  const showRelease = Boolean(
    session.online && connected && (codexSession || canReleaseControl),
  );

  return (
    <>
      <div className="remote-header-overflow-wrap" ref={wrapRef}>
        <button
          ref={triggerRef}
          type="button"
          className={`remote-header-overflow-btn ${open ? "open" : ""}`}
          title="会话操作"
          aria-label="更多会话操作"
          aria-haspopup="menu"
          aria-expanded={open}
          onClick={() => setOpen((prev) => !prev)}
        >
          <svg
            width="16"
            height="16"
            viewBox="0 0 24 24"
            fill="currentColor"
            aria-hidden="true"
          >
            <circle cx="5" cy="12" r="1.8" />
            <circle cx="12" cy="12" r="1.8" />
            <circle cx="19" cy="12" r="1.8" />
          </svg>
        </button>

        {open && (
          <div
            ref={menuRef}
            className="remote-header-overflow-menu"
            role="menu"
            aria-label="会话控制操作"
            onKeyDown={onMenuKeyDown}
          >
            {onFindInSession && (
              <button
                type="button"
                role="menuitem"
                className="remote-header-overflow-item"
                onClick={() => {
                  setOpen(false);
                  onFindInSession();
                }}
              >
                <span
                  className="remote-header-overflow-icon"
                  aria-hidden="true"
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
                  >
                    <circle cx="11" cy="11" r="8" />
                    <line x1="21" y1="21" x2="16.65" y2="16.65" />
                  </svg>
                </span>
                <span>在会话中查找</span>
              </button>
            )}

            <button
              type="button"
              role="menuitem"
              className="remote-header-overflow-item"
              onClick={(e) => {
                onCopySessionId(selectedSessionKey, e);
                setOpen(false);
              }}
            >
              <span className="remote-header-overflow-icon" aria-hidden="true">
                {isCopied ? <CheckIcon size={14} /> : <CopyIcon size={14} />}
              </span>
              <span>{isCopied ? "已复制会话 ID" : "复制会话 ID"}</span>
            </button>

            {showTakeover && (
              <button
                type="button"
                role="menuitem"
                className="remote-header-overflow-item"
                disabled={busy}
                onClick={() => {
                  setOpen(false);
                  onReconnect(session);
                }}
              >
                <span
                  className="remote-header-overflow-icon"
                  aria-hidden="true"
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
                    data-icon="arrow-right"
                  >
                    <g className="ah-p ah-arrow-right">
                      <path d="M5 12h14" />
                      <path d="m12 5 7 7-7 7" />
                    </g>
                  </svg>
                </span>
                <span>{codexSession ? "立即接管会话" : "续接此会话"}</span>
              </button>
            )}

            {showRelease && (
              <button
                type="button"
                role="menuitem"
                className="remote-header-overflow-item"
                disabled={busy}
                onClick={() => {
                  setOpen(false);
                  onReleaseControl();
                }}
              >
                <span
                  className="remote-header-overflow-icon"
                  aria-hidden="true"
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
                    data-icon="return-left"
                  >
                    <path className="ah-p ah-return-head" d="M9 14 4 9l5-5" />
                    <path d="M20 20v-7a4 4 0 0 0-4-4H4" />
                  </svg>
                </span>
                <span>{codexSession ? "归还控制给电脑" : "释放远程控制"}</span>
              </button>
            )}

            {canDetachSession && (
              <>
                <div className="remote-header-overflow-divider" />
                <button
                  type="button"
                  role="menuitem"
                  className="remote-header-overflow-item danger"
                  disabled={busy}
                  onClick={() => {
                    setOpen(false);
                    setConfirmDetachOpen(true);
                  }}
                >
                  <span
                    className="remote-header-overflow-icon"
                    aria-hidden="true"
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
                      data-icon="logout"
                    >
                      <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
                      <g className="ah-p ah-logout-arrow">
                        <polyline points="16 17 21 12 16 7" />
                        <line x1="21" y1="12" x2="9" y2="12" />
                      </g>
                    </svg>
                  </span>
                  <span>退出远程托管</span>
                </button>
              </>
            )}
          </div>
        )}
      </div>

      <Confirm
        open={confirmDetachOpen && canDetachSession}
        title="退出远程托管？"
        description="退出远程托管后，电脑上的会话记录仍会保留，可随时从会话列表重新接入。"
        confirmLabel="退出托管"
        cancelLabel="取消"
        danger
        busy={busy}
        onCancel={() => setConfirmDetachOpen(false)}
        onConfirm={() => {
          setConfirmDetachOpen(false);
          onDetachSession();
        }}
      />
    </>
  );
}
