import { useCallback, useEffect, useId, useRef, useState } from "react";
import {
  clampMatchIndex,
  hasOpenModalDialogInDom,
  stepMatchIndex,
} from "../../lib/transcript-find";
import { useStatusAnnouncer } from "../StatusAnnouncer";
import {
  formatFindInChatAnnouncement,
  useDebouncedFilterAnnouncement,
} from "../../lib/useDebouncedFilterAnnouncement";

const SESSION_VIEW_FALLBACK_SELECTORS = [
  ".remote-session-view .remote-composer-input-wrapper textarea:not(:disabled)",
  ".remote-session-view .remote-timeline[tabindex]",
  '.remote-session-view textarea:not(:disabled), .remote-session-view input:not(:disabled), .remote-session-view button:not(:disabled), .remote-session-view a[href], .remote-session-view [tabindex]:not([tabindex="-1"])',
  ".remote-header button:not(:disabled)",
] as const;

function isUsableFocusTarget(el: unknown): el is HTMLElement {
  if (!el || typeof el !== "object") return false;
  const candidate = el as Partial<HTMLElement> & { disabled?: boolean };
  if (typeof candidate.focus !== "function") return false;
  if (candidate.isConnected === false) return false;
  if (candidate.disabled === true) return false;
  if (
    typeof candidate.getAttribute === "function" &&
    candidate.getAttribute("aria-disabled") === "true"
  ) {
    return false;
  }
  return true;
}

function isInsideFindBar(
  el: HTMLElement | null,
  doc: Document | null,
): boolean {
  if (!el) return false;
  if (typeof el.closest === "function" && el.closest(".remote-find-bar")) {
    return true;
  }
  const bar = doc?.querySelector?.(".remote-find-bar") ?? null;
  if (bar && typeof bar.contains === "function" && bar.contains(el)) {
    return true;
  }
  return false;
}

function findFallbackSessionTarget(doc: Document | null): HTMLElement | null {
  if (!doc || typeof doc.querySelectorAll !== "function") return null;
  for (const selector of SESSION_VIEW_FALLBACK_SELECTORS) {
    const candidates = doc.querySelectorAll(selector);
    for (const node of candidates) {
      if (
        isUsableFocusTarget(node) &&
        !isInsideFindBar(node, doc) &&
        node !== doc.body &&
        node !== doc.documentElement
      ) {
        return node;
      }
    }
  }
  return null;
}

function restoreFindBarFocus(
  saved: HTMLElement | null,
  doc: Document | null = typeof document !== "undefined" ? document : null,
): boolean {
  if (!doc) return false;
  const active = doc.activeElement as HTMLElement | null;
  if (!isInsideFindBar(active, doc)) {
    return false;
  }
  const target =
    isUsableFocusTarget(saved) && !isInsideFindBar(saved, doc)
      ? saved
      : findFallbackSessionTarget(doc);
  if (!target) return false;
  target.focus({ preventScroll: true });
  return true;
}

export function useFindInSessionBar(selectedSessionKey: string) {
  const [state, setState] = useState({ open: false, focusEpoch: 0 });
  const openRef = useRef(false);
  const previousFocusRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    openRef.current = false;
    previousFocusRef.current = null;
    setState((prev) => (prev.open ? { ...prev, open: false } : prev));
  }, [selectedSessionKey]);

  const openFind = useCallback(() => {
    if (!selectedSessionKey) return;
    if (!openRef.current) {
      const doc = typeof document !== "undefined" ? document : null;
      const active = (doc?.activeElement ?? null) as HTMLElement | null;
      previousFocusRef.current =
        active &&
        active !== doc?.body &&
        active !== doc?.documentElement &&
        typeof active.focus === "function"
          ? active
          : null;
      openRef.current = true;
    }
    setState((prev) => ({ open: true, focusEpoch: prev.focusEpoch + 1 }));
  }, [selectedSessionKey]);

  const closeFind = useCallback(() => {
    const wasOpen = openRef.current;
    openRef.current = false;
    const saved = previousFocusRef.current;
    previousFocusRef.current = null;
    if (wasOpen) {
      restoreFindBarFocus(saved);
    }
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

function buildFindResultKey(
  cleanQuery: string,
  matchCount: number,
  currentMatch: number,
): string {
  if (!cleanQuery) return "";
  const safeCount = Math.max(0, matchCount);
  const safeIndex =
    safeCount > 0 ? clampMatchIndex(currentMatch, safeCount) : -1;
  return `${cleanQuery}\0${safeCount}\0${safeIndex}`;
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
  const { announce } = useStatusAnnouncer();
  const [navigatedResultKey, setNavigatedResultKey] = useState<string | null>(
    null,
  );

  const cleanQuery = query.trim();
  const hasMatches = matchCount > 0;
  const resultKey = buildFindResultKey(cleanQuery, matchCount, currentMatch);
  const announcement = formatFindInChatAnnouncement({
    query,
    matchCount,
    currentMatch,
  });

  useDebouncedFilterAnnouncement(resultKey, announcement, {
    enabled: Boolean(cleanQuery) && navigatedResultKey !== resultKey,
  });

  useEffect(() => {
    if (navigatedResultKey !== null && navigatedResultKey !== resultKey) {
      setNavigatedResultKey(null);
    }
  }, [navigatedResultKey, resultKey]);

  const handleQueryChange = useCallback(
    (next: string) => {
      setNavigatedResultKey(null);
      onQueryChange(next);
    },
    [onQueryChange],
  );

  const handleStep = useCallback(
    (delta: 1 | -1) => {
      if (!hasMatches) return;
      const nextIndex = stepMatchIndex(
        clampMatchIndex(currentMatch, matchCount),
        matchCount,
        delta,
      );
      setNavigatedResultKey(
        buildFindResultKey(cleanQuery, matchCount, nextIndex),
      );
      if (delta === -1) {
        onPrev();
      } else {
        onNext();
      }
      announce(
        formatFindInChatAnnouncement({
          query,
          matchCount,
          currentMatch: nextIndex,
        }),
      );
    },
    [
      announce,
      cleanQuery,
      currentMatch,
      hasMatches,
      matchCount,
      onNext,
      onPrev,
      query,
    ],
  );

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
          onChange={(event) => handleQueryChange(event.target.value)}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing || event.keyCode === 229) return;
            if (event.key === "Enter") {
              event.preventDefault();
              if (!hasMatches) return;
              handleStep(event.shiftKey ? -1 : 1);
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
        className={`remote-find-counter${cleanQuery && !hasMatches ? " is-empty" : ""}`}
        aria-hidden="true"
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
          onClick={() => handleStep(-1)}
        >
          ↑
        </button>
        <button
          type="button"
          className="remote-find-nav-btn"
          disabled={!hasMatches}
          aria-label="下一处匹配"
          title="下一处 (Enter)"
          onClick={() => handleStep(1)}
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
