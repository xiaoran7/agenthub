import { useCallback, useEffect, useId, useRef, useState } from "react";
import { hasOpenModalDialogInDom } from "../../lib/transcript-find";

export function useFindInSessionBar(selectedSessionKey: string) {
  const [state, setState] = useState({ open: false, focusEpoch: 0 });
  useEffect(() => {
    setState((prev) => (prev.open ? { ...prev, open: false } : prev));
  }, [selectedSessionKey]);
  const openFind = useCallback(() => {
    if (!selectedSessionKey) return;
    setState((prev) => ({ open: true, focusEpoch: prev.focusEpoch + 1 }));
  }, [selectedSessionKey]);
  const closeFind = useCallback(() => {
    setState((prev) => (prev.open ? { ...prev, open: false } : prev));
  }, []);
  return {
    findOpen: state.open,
    findFocusEpoch: state.focusEpoch,
    openFind,
    closeFind,
  };
}

export interface RemoteFindInChatBarProps {
  query: string;
  onQueryChange: (next: string) => void;
  matchCount: number;
  currentMatch: number;
  focusEpoch?: number | undefined;
  onPrev: () => void;
  onNext: () => void;
  onClose: () => void;
}

export function RemoteFindInChatBar({
  query,
  onQueryChange,
  matchCount,
  currentMatch,
  focusEpoch = 0,
  onPrev,
  onNext,
  onClose,
}: RemoteFindInChatBarProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const inputId = useId();

  useEffect(() => {
    const rafId = requestAnimationFrame(() => {
      const input = inputRef.current;
      if (!input) return;
      input.focus({ preventScroll: true });
      input.select();
    });
    return () => cancelAnimationFrame(rafId);
  }, [focusEpoch]);

  useEffect(() => {
    const onWindowKeyDown = (event: KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        event.isComposing ||
        event.keyCode === 229
      ) {
        return;
      }
      if (event.key !== "Escape") return;
      if (hasOpenModalDialogInDom()) return;
      event.preventDefault();
      onClose();
    };
    window.addEventListener("keydown", onWindowKeyDown);
    return () => window.removeEventListener("keydown", onWindowKeyDown);
  }, [onClose]);

  const hasMatches = matchCount > 0;
  const counterLabel = hasMatches ? `${currentMatch + 1}/${matchCount}` : "0/0";

  return (
    <div
      className="remote-find-bar"
      role="search"
      aria-label="在当前会话中查找"
    >
      <div className="remote-find-input-wrap">
        <svg
          width="14"
          height="14"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          className="remote-find-icon"
          aria-hidden="true"
        >
          <circle cx="11" cy="11" r="8" />
          <line x1="21" y1="21" x2="16.65" y2="16.65" />
        </svg>
        <label htmlFor={inputId} className="sr-only">
          在当前会话中查找
        </label>
        <input
          ref={inputRef}
          id={inputId}
          type="search"
          className="remote-find-input"
          placeholder="在当前会话中查找…"
          value={query}
          onChange={(event) => onQueryChange(event.target.value)}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing || event.keyCode === 229) return;
            if (event.key === "Enter") {
              event.preventDefault();
              if (!hasMatches) return;
              if (event.shiftKey) {
                onPrev();
              } else {
                onNext();
              }
              return;
            }
            if (event.key === "Escape") {
              event.preventDefault();
              event.stopPropagation();
              onClose();
            }
          }}
        />
      </div>

      <span
        className={`remote-find-counter${query.trim() && !hasMatches ? " is-empty" : ""}`}
        role="status"
        aria-live="polite"
        aria-atomic="true"
      >
        {counterLabel}
      </span>

      <div className="remote-find-nav-group">
        <button
          type="button"
          className="remote-find-nav-btn"
          disabled={!hasMatches}
          aria-label="上一处匹配"
          title="上一处 (Shift+Enter)"
          onClick={onPrev}
        >
          ↑
        </button>
        <button
          type="button"
          className="remote-find-nav-btn"
          disabled={!hasMatches}
          aria-label="下一处匹配"
          title="下一处 (Enter)"
          onClick={onNext}
        >
          ↓
        </button>
      </div>

      <button
        type="button"
        className="remote-find-close-btn"
        aria-label="关闭会话内查找"
        title="关闭 (Esc)"
        onClick={onClose}
      >
        关闭
      </button>
    </div>
  );
}
