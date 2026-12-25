import { useEffect, useRef, useState } from "react";
import type {
  DiscoveryCandidate,
  RemoteRunner,
  RemoteSession,
} from "@xiaoran7/agenthub-remote-core/fold";
import {
  getDeviceLabel,
  isWaitingOnPerson,
  sanitizeSessionTitle,
  type AttentionEntry,
} from "../../lib/session-tree";
import { sessionKey } from "./remote-model-options";

interface ToastPayload {
  id: number;
  kind: "waiting" | "done" | "error";
  label: string;
  title: string;
  meta: string;
  sessionKey: string;
  runnerId: string;
}

export interface RemoteInAppToastProps {
  attention: ReadonlyArray<AttentionEntry>;
  sessions: ReadonlyArray<RemoteSession>;
  discovered: ReadonlyMap<string, DiscoveryCandidate>;
  runners: ReadonlyArray<RemoteRunner>;
  selected: string;
  onJumpSession: (targetSessionKey: string, runnerId: string) => void;
}

const AUTO_DISMISS_MS = 6_000;

export function formatToastAnnouncement(
  toast: Pick<ToastPayload, "label" | "meta" | "title"> | null,
): string {
  if (!toast) return "";
  return [toast.label, toast.meta, toast.title].filter(Boolean).join("，");
}

export function shouldPauseToastAutoDismiss(
  hovered: boolean,
  focused: boolean,
): boolean {
  return hovered || focused;
}

export function isToastBlurLeaving(
  currentTarget: { contains: (target: Node | null) => boolean },
  relatedTarget: EventTarget | null,
): boolean {
  return !(
    relatedTarget !== null && currentTarget.contains(relatedTarget as Node)
  );
}

/**
 * Lightweight foreground in-app toast for background session transitions
 * (approval/input requested, reply finished, or turn error), aligned with
 * Android `InAppAttentionToast`.
 */
export function RemoteInAppToast({
  attention,
  sessions,
  discovered,
  runners,
  selected,
  onJumpSession,
}: RemoteInAppToastProps) {
  const [toast, setToast] = useState<ToastPayload | null>(null);
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const seededRef = useRef(false);
  const prevStateRef = useRef<Map<string, string>>(new Map());
  const prevAttentionRef = useRef<Set<string>>(new Set());
  const nextIdRef = useRef(1);

  useEffect(() => {
    const currentStates = new Map<string, string>();
    for (const s of sessions) {
      currentStates.set(sessionKey(s), s.binding.execution_state);
    }
    const currentAttentionKeys = new Set(attention.map((a) => a.sessionKey));

    if (!seededRef.current) {
      if (sessions.length > 0 || runners.length > 0) {
        seededRef.current = true;
        prevStateRef.current = currentStates;
        prevAttentionRef.current = currentAttentionKeys;
      }
      return;
    }

    const runnerLabelById = new Map<string, string>();
    for (const r of runners) {
      runnerLabelById.set(r.runner_id, getDeviceLabel(r.runner_id, r.hello));
    }

    let nextToast: ToastPayload | null = null;

    // Priority 1: another session newly needs approval or user input
    for (const entry of attention) {
      if (entry.sessionKey === selected) continue;
      if (!prevAttentionRef.current.has(entry.sessionKey)) {
        nextToast = {
          id: nextIdRef.current++,
          kind: "waiting",
          label:
            entry.executionState === "awaiting_input" ? "等待回答" : "等待授权",
          title: entry.title,
          meta: `${entry.deviceLabel} · ${entry.agentLabel}`,
          sessionKey: entry.sessionKey,
          runnerId: entry.runnerId,
        };
        break;
      }
    }

    // Priority 2: another session transitioned from running -> completed/idle/error
    if (!nextToast) {
      for (const s of sessions) {
        if (!s.online) continue;
        const sKey = sessionKey(s);
        if (sKey === selected) continue;
        const prevState = prevStateRef.current.get(sKey);
        const curState = s.binding.execution_state;
        if (prevState !== "running" || curState === "running") continue;
        if (isWaitingOnPerson(curState)) continue;

        const disc = discovered.get(
          `${s.runner_id}/${s.binding.provider_session_id}`,
        );
        const bindingTitle = (s.binding as { title?: string }).title?.trim();
        const rawTitle = bindingTitle || disc?.title || "";
        const title = sanitizeSessionTitle(rawTitle) || "新会话";
        const devLabel =
          runnerLabelById.get(s.runner_id) ?? getDeviceLabel(s.runner_id);

        if (curState === "error") {
          nextToast = {
            id: nextIdRef.current++,
            kind: "error",
            label: "执行异常",
            title,
            meta: devLabel,
            sessionKey: sKey,
            runnerId: s.runner_id,
          };
          break;
        }
        if (curState === "completed" || curState === "idle") {
          nextToast = {
            id: nextIdRef.current++,
            kind: "done",
            label: "已完成回复",
            title,
            meta: devLabel,
            sessionKey: sKey,
            runnerId: s.runner_id,
          };
          break;
        }
      }
    }

    prevStateRef.current = currentStates;
    prevAttentionRef.current = currentAttentionKeys;

    if (nextToast) {
      setToast(nextToast);
    }
  }, [attention, sessions, discovered, runners, selected]);

  // Dismiss toast automatically if user navigates to that session
  useEffect(() => {
    if (toast && toast.sessionKey === selected) {
      setToast(null);
    }
  }, [toast, selected]);

  useEffect(() => {
    if (!toast) {
      setHovered(false);
      setFocused(false);
      return;
    }
    if (shouldPauseToastAutoDismiss(hovered, focused)) return;
    const timer = window.setTimeout(() => {
      setToast((cur) => (cur?.id === toast.id ? null : cur));
    }, AUTO_DISMISS_MS);
    return () => window.clearTimeout(timer);
  }, [toast, hovered, focused]);

  return (
    <>
      <div
        className="sr-only"
        role="status"
        aria-live="polite"
        aria-atomic="true"
      >
        {formatToastAnnouncement(toast)}
      </div>
      {toast && (
        <div
          className={`remote-inapp-toast is-${toast.kind}`}
          onMouseEnter={() => setHovered(true)}
          onMouseLeave={() => setHovered(false)}
          onFocus={() => setFocused(true)}
          onBlur={(event) => {
            if (isToastBlurLeaving(event.currentTarget, event.relatedTarget)) {
              setFocused(false);
            }
          }}
        >
          <span className="remote-inapp-toast-dot" aria-hidden="true" />
          <div className="remote-inapp-toast-body">
            <div className="remote-inapp-toast-head">
              <span className="remote-inapp-toast-label">{toast.label}</span>
              <span className="remote-inapp-toast-meta">{toast.meta}</span>
            </div>
            <div className="remote-inapp-toast-title">{toast.title}</div>
          </div>
          <button
            type="button"
            className="remote-inapp-toast-action"
            onClick={() => {
              onJumpSession(toast.sessionKey, toast.runnerId);
              setToast(null);
            }}
          >
            查看
          </button>
          <button
            type="button"
            className="remote-inapp-toast-close"
            aria-label="关闭提醒"
            title="关闭提醒"
            onClick={() => setToast(null)}
          >
            <svg
              width="13"
              height="13"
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
        </div>
      )}
    </>
  );
}
