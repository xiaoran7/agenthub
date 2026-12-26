import { memo, useEffect, useId, useMemo, useRef, useState } from "react";
import {
  latestContextUsage,
  type DiscoveryCandidate,
  type RemoteEvent,
} from "@xiaoran7/agenthub-remote-core/fold";
import { isImeComposingEvent, isKeyboardFocused } from "../lib/useMenuKeyboard";

export const RemoteContextCapacity = memo(function RemoteContextCapacity({
  events,
  candidate,
  readOnly = false,
}: {
  events: RemoteEvent[];
  candidate?: DiscoveryCandidate | undefined;
  readOnly?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const baseId = useId();
  const popoverId = `${baseId}-popover`;
  const headingId = `${baseId}-heading`;
  const container = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const usage = useMemo(
    () => latestContextUsage(events, candidate),
    [events, candidate],
  );
  const isHidden = readOnly && !usage;
  const percentage =
    usage && usage.window > 0
      ? Math.min(100, (usage.used / usage.window) * 100)
      : 0;
  const radius = 7.5;
  const circumference = 2 * Math.PI * radius;

  useEffect(() => {
    if (isHidden) {
      setOpen(false);
    }
  }, [isHidden]);

  useEffect(() => {
    if (!open || isHidden || typeof document === "undefined") return;
    if (isKeyboardFocused(triggerRef.current)) {
      popoverRef.current?.focus({ preventScroll: true });
    }
  }, [open, isHidden]);

  useEffect(() => {
    if (!open || isHidden || typeof document === "undefined") return;
    const closeOutside = (event: PointerEvent) => {
      if (!container.current?.contains(event.target as Node)) setOpen(false);
    };
    const closeEscape = (event: KeyboardEvent) => {
      if (event.defaultPrevented || isImeComposingEvent(event)) return;
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        setOpen(false);
        const trigger = triggerRef.current;
        if (trigger && trigger.isConnected) {
          trigger.focus({ preventScroll: true });
        }
      }
    };
    document.addEventListener("pointerdown", closeOutside);
    document.addEventListener("keydown", closeEscape);
    return () => {
      document.removeEventListener("pointerdown", closeOutside);
      document.removeEventListener("keydown", closeEscape);
    };
  }, [open, isHidden]);

  if (isHidden) {
    return null;
  }

  const labelText = readOnly ? "查看上下文容量（只读）" : "查看上下文容量";
  const titleText = usage?.window
    ? `上下文容量 ${percentage.toFixed(0)}%${readOnly ? "（只读）" : ""}`
    : `上下文容量${readOnly ? "（只读）" : ""}`;

  return (
    <div className="remote-context" ref={container}>
      <button
        ref={triggerRef}
        type="button"
        className="remote-context-button"
        aria-label={labelText}
        aria-expanded={open}
        aria-controls={open ? popoverId : undefined}
        title={titleText}
        onClick={() => setOpen((previous) => !previous)}
      >
        <svg width="20" height="20" viewBox="0 0 20 20" aria-hidden="true">
          <circle
            cx="10"
            cy="10"
            r={radius}
            fill="none"
            stroke="currentColor"
            strokeOpacity="0.22"
            strokeWidth="2.2"
          />
          <circle
            cx="10"
            cy="10"
            r={radius}
            fill="none"
            stroke={
              readOnly
                ? "var(--remote-muted)"
                : percentage >= 90
                  ? "var(--remote-red, #D9534F)"
                  : percentage >= 70
                    ? "var(--remote-amber, #BA7B37)"
                    : "var(--remote-terracotta, #267861)"
            }
            strokeWidth="2.2"
            strokeLinecap="round"
            strokeDasharray={circumference}
            strokeDashoffset={circumference * (1 - percentage / 100)}
            transform="rotate(-90 10 10)"
          />
        </svg>
      </button>
      {open && (
        <div
          ref={popoverRef}
          id={popoverId}
          className="remote-context-popover"
          role="dialog"
          aria-labelledby={headingId}
          tabIndex={-1}
        >
          <div className="remote-context-heading">
            <strong id={headingId}>上下文容量</strong>
            {usage?.window ? <span>{percentage.toFixed(1)}%</span> : null}
          </div>
          {usage ? (
            <>
              <div className="remote-context-count">
                {usage.used.toLocaleString("zh-CN")}
                <span>
                  {usage.window
                    ? ` / ${usage.window.toLocaleString("zh-CN")} tokens`
                    : " tokens（容量未上报）"}
                </span>
              </div>
              <div className="remote-context-track">
                <span style={{ width: `${percentage}%` }} />
              </div>
              <p>来自电脑端最近一次上报的上下文用量。</p>
            </>
          ) : (
            <p>电脑端尚未上报这段会话的上下文用量。</p>
          )}
        </div>
      )}
    </div>
  );
});
