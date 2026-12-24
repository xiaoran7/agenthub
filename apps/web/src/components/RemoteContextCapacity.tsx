import { memo, useEffect, useMemo, useRef, useState } from "react";
import {
  latestContextUsage,
  type DiscoveryCandidate,
  type RemoteEvent,
} from "@xiaoran7/agenthub-remote-core/fold";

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
  const container = useRef<HTMLDivElement>(null);
  const usage = useMemo(
    () => latestContextUsage(events, candidate),
    [events, candidate],
  );
  const percentage =
    usage && usage.window > 0
      ? Math.min(100, (usage.used / usage.window) * 100)
      : 0;
  const radius = 7.5;
  const circumference = 2 * Math.PI * radius;

  useEffect(() => {
    if (!open) return;
    const closeOutside = (event: PointerEvent) => {
      if (!container.current?.contains(event.target as Node)) setOpen(false);
    };
    const closeEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("pointerdown", closeOutside);
    document.addEventListener("keydown", closeEscape);
    return () => {
      document.removeEventListener("pointerdown", closeOutside);
      document.removeEventListener("keydown", closeEscape);
    };
  }, [open]);

  if (readOnly && !usage) {
    return null;
  }

  return (
    <div className="remote-context" ref={container}>
      <button
        type="button"
        className="remote-context-button"
        aria-label="查看上下文容量"
        aria-expanded={open}
        title={
          usage?.window ? `上下文容量 ${percentage.toFixed(0)}%` : "上下文容量"
        }
        style={readOnly ? { opacity: 0.6 } : undefined}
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
          className="remote-context-popover"
          role="dialog"
          aria-label="上下文容量"
        >
          <div className="remote-context-heading">
            <strong>上下文容量</strong>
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
