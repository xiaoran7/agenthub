import { useEffect, useId, useMemo, useRef, useState } from "react";
import type { AttentionEntry, DeviceGroup } from "../../lib/session-tree";
import {
  buildCommandPaletteItems,
  type CommandPaletteItem,
  type CommandPaletteSection,
} from "../../lib/remote-ux-helpers";

const SECTION_LABELS: Record<CommandPaletteSection, string> = {
  attention: "待你处理",
  running: "正在运行",
  recent: "最近会话",
  action: "快捷操作",
};

export interface RemoteCommandPaletteProps {
  open: boolean;
  allDeviceGroups: readonly DeviceGroup[];
  attention: readonly AttentionEntry[];
  selectedSessionKey: string;
  isMobile: boolean;
  sidebarCollapsed: boolean;
  showDeviceLabel: boolean;
  onClose: () => void;
  onSelectActiveSession: (sessionKey: string, runnerId?: string) => void;
  onResumeCandidate: (
    runnerId: string,
    workspaceId: string,
    providerSessionId: string,
  ) => void;
  onAction: (
    actionId:
      | "find_in_session"
      | "new_session"
      | "open_insights"
      | "open_settings"
      | "toggle_sidebar",
  ) => void;
}

export function RemoteCommandPalette({
  open,
  allDeviceGroups,
  attention,
  selectedSessionKey,
  isMobile,
  sidebarCollapsed,
  showDeviceLabel,
  onClose,
  onSelectActiveSession,
  onResumeCandidate,
  onAction,
}: RemoteCommandPaletteProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const pressedOutsideRef = useRef(false);
  const inputId = useId();
  const listboxId = useId();
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);

  const items = useMemo(
    () =>
      buildCommandPaletteItems({
        allDeviceGroups,
        attention,
        selectedSessionKey,
        query,
        isMobile,
        sidebarCollapsed,
        showDeviceLabel,
      }),
    [
      allDeviceGroups,
      attention,
      selectedSessionKey,
      query,
      isMobile,
      sidebarCollapsed,
      showDeviceLabel,
    ],
  );

  const clampedActiveIndex =
    items.length > 0 ? Math.min(activeIndex, items.length - 1) : -1;
  const activeDescendantId =
    clampedActiveIndex >= 0
      ? `${listboxId}-opt-${clampedActiveIndex}`
      : undefined;

  useEffect(() => {
    setActiveIndex(0);
  }, [query, open]);

  useEffect(() => {
    if (!open || !activeDescendantId || typeof document === "undefined") return;
    document
      .getElementById(activeDescendantId)
      ?.scrollIntoView?.({ block: "nearest" });
  }, [open, activeDescendantId]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open) {
      setQuery("");
      setActiveIndex(0);
      if (!dialog.open) {
        dialog.showModal();
      }
      requestAnimationFrame(() => inputRef.current?.focus());
    } else if (dialog.open) {
      dialog.close();
    }
  }, [open]);

  // Safari fallback for closedby="any": click-outside test using pointer rect
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog || "closedBy" in HTMLDialogElement.prototype) return;
    const isOutside = (e: PointerEvent) => {
      const r = dialog.getBoundingClientRect();
      return (
        e.clientX < r.left ||
        e.clientX > r.right ||
        e.clientY < r.top ||
        e.clientY > r.bottom
      );
    };
    const onDown = (e: PointerEvent) => {
      pressedOutsideRef.current = isOutside(e);
    };
    const onUp = (e: PointerEvent) => {
      if (pressedOutsideRef.current && isOutside(e)) {
        dialog.close();
      }
      pressedOutsideRef.current = false;
    };
    dialog.addEventListener("pointerdown", onDown);
    dialog.addEventListener("pointerup", onUp);
    return () => {
      dialog.removeEventListener("pointerdown", onDown);
      dialog.removeEventListener("pointerup", onUp);
    };
  }, []);

  const executeItem = (item: CommandPaletteItem) => {
    onClose();
    if (item.kind === "active" && item.sessionKey) {
      onSelectActiveSession(item.sessionKey, item.runnerId);
    } else if (
      item.kind === "candidate" &&
      item.runnerId &&
      item.workspaceId &&
      item.providerSessionId
    ) {
      onResumeCandidate(
        item.runnerId,
        item.workspaceId,
        item.providerSessionId,
      );
    } else if (item.kind === "action" && item.actionId) {
      onAction(item.actionId);
    }
  };

  const grouped = useMemo(() => {
    const order: CommandPaletteSection[] = [
      "attention",
      "running",
      "recent",
      "action",
    ];
    return order
      .map((sec) => ({
        section: sec,
        label: SECTION_LABELS[sec],
        entries: items
          .map((item, flatIndex) => ({ item, flatIndex }))
          .filter(({ item }) => item.section === sec),
      }))
      .filter((g) => g.entries.length > 0);
  }, [items]);

  return (
    <dialog
      ref={dialogRef}
      className="remote-palette-dialog"
      aria-label="快速切换会话与操作"
      {...({ closedby: "any" } as Record<string, string>)}
      onClose={() => {
        if (dialogRef.current) dialogRef.current.returnValue = "";
        onClose();
      }}
    >
      <div className="remote-palette-shell">
        <div className="remote-palette-search-bar">
          <svg
            width="16"
            height="16"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <circle cx="11" cy="11" r="8" />
            <line x1="21" y1="21" x2="16.65" y2="16.65" />
          </svg>
          <label htmlFor={inputId} className="sr-only">
            搜索会话或快捷操作
          </label>
          <input
            ref={inputRef}
            id={inputId}
            type="search"
            role="combobox"
            aria-expanded={open && grouped.length > 0}
            aria-controls={open && grouped.length > 0 ? listboxId : undefined}
            aria-autocomplete="list"
            aria-activedescendant={activeDescendantId}
            className="remote-palette-input"
            placeholder="切换会话、搜索目录或执行操作…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || e.keyCode === 229) return;
              if (e.key === "ArrowDown") {
                e.preventDefault();
                setActiveIndex((prev) =>
                  items.length === 0 ? 0 : (prev + 1) % items.length,
                );
              } else if (e.key === "ArrowUp") {
                e.preventDefault();
                setActiveIndex((prev) =>
                  items.length === 0
                    ? 0
                    : (prev - 1 + items.length) % items.length,
                );
              } else if (e.key === "Enter") {
                e.preventDefault();
                const chosen =
                  clampedActiveIndex >= 0
                    ? items[clampedActiveIndex]
                    : undefined;
                if (chosen) executeItem(chosen);
              }
            }}
          />
          <button
            type="button"
            className="remote-palette-close-btn"
            aria-label="Esc 关闭快速切换"
            onClick={onClose}
          >
            Esc
          </button>
        </div>

        {grouped.length === 0 ? (
          <div
            className="remote-palette-empty"
            role="status"
            aria-live="polite"
            aria-atomic="true"
          >
            未找到匹配的会话或操作
          </div>
        ) : (
          <div
            id={listboxId}
            className="remote-palette-results"
            role="listbox"
            aria-label="会话与快捷操作结果"
          >
            {grouped.map((group) => {
              const sectionTitleId = `${listboxId}-section-${group.section}`;
              return (
                <div
                  className="remote-palette-section"
                  role="group"
                  aria-labelledby={sectionTitleId}
                  key={group.section}
                >
                  <div
                    id={sectionTitleId}
                    className="remote-palette-section-title"
                  >
                    {group.label}
                  </div>
                  {group.entries.map(({ item, flatIndex }) => {
                    const selected = flatIndex === clampedActiveIndex;
                    return (
                      <button
                        key={item.id}
                        id={`${listboxId}-opt-${flatIndex}`}
                        type="button"
                        role="option"
                        tabIndex={-1}
                        aria-selected={selected}
                        className={`remote-palette-row ${selected ? "selected" : ""}`}
                        onMouseEnter={() => setActiveIndex(flatIndex)}
                        onClick={() => executeItem(item)}
                      >
                        <span className="remote-palette-row-main">
                          <span className="remote-palette-row-title">
                            {item.title}
                          </span>
                          <span className="remote-palette-row-sub">
                            {item.subtitle}
                          </span>
                        </span>
                        <span className="remote-palette-row-right">
                          {item.isCurrent && (
                            <span className="remote-palette-tag current">
                              当前
                            </span>
                          )}
                          {item.badge && (
                            <span
                              className={`remote-palette-tag ${item.badgeTone ?? "neutral"}`}
                            >
                              {item.badge}
                            </span>
                          )}
                        </span>
                      </button>
                    );
                  })}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </dialog>
  );
}
