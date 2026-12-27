import { useEffect, useMemo, useRef, useState } from "react";
import type { AccountView } from "../../lib/account";
import type { PanelConfig } from "../../lib/config";
import {
  isTransientRemoteError,
  isTransientRemoteMessage,
  remoteError,
  type RemoteCommandRecord,
  type RemoteEvent,
  type RemoteRequest,
  type RemoteSession,
  type RemoteSessionDetail,
  type RemoteSnapshot,
} from "@xiaoran7/agenthub-remote-core/fold";
import {
  mergeMonotonicEvents,
  updateBoundedSessionState,
  computeResumeStartCursor,
  createRafBatcher,
  extractReadyRunnerIds,
  extractSnapshotBindingUpdates,
  fetchSessionEventsSince,
  parseDirectSseBatch,
  upsertSnapshotSessions,
  followContentStream,
  reviveContentStreams,
  streamBatchAffectsSnapshot,
  type BoundedSessionState,
  type RemoteEventsBatchResponse,
} from "@xiaoran7/agenthub-remote-core/transport";
import {
  SESSION_PRELOAD_DEBOUNCE_MS,
  SESSION_PRELOAD_LIMIT,
  buildSessionPreloadFingerprint,
  runRecentSessionPreloadBatch,
  selectRecentPreloadSessions,
  type PreloadFreshnessEntry,
  type SessionCursorMeta,
} from "@xiaoran7/agenthub-remote-core/cache";
import { useRemoteAuxiliarySync } from "./useRemoteAuxiliarySync";

const EMPTY_SNAPSHOT: RemoteSnapshot = { cursor: 0, runners: [], sessions: [] };
const EMPTY_EVENTS: RemoteEvent[] = [];
const EMPTY_COMMANDS: RemoteCommandRecord[] = [];
const SNAPSHOT_FALLBACK_MS = 30_000;
const DETAIL_FALLBACK_MS = 30_000;
const WAKE_RECONCILE_DEDUP_MS = 5_000;

function isNonEmptyHistorySnapshot(ev: RemoteEvent): boolean {
  const native = ev.payload.event;
  return (
    native?.kind === "history/snapshot" &&
    Array.isArray(native.raw?.params?.items) &&
    (native.raw.params.items as unknown[]).length > 0
  );
}

function latestNonEmptySnapshotCursor(events: readonly RemoteEvent[]): number {
  for (let i = events.length - 1; i >= 0; i -= 1) {
    if (isNonEmptyHistorySnapshot(events[i]!)) return events[i]!.cursor;
  }
  return -1;
}

interface WakeReviveState {
  id: number;
  at: number;
}

function createWakeReconnectGuard(wakeReviveRef: { current: WakeReviveState }) {
  let activeWakeId = 0;
  let lastSucceededWakeId = 0;
  let consumedWakeId = 0;
  let retryOnError = false;
  return {
    beginPoll() {
      retryOnError = false;
      activeWakeId = wakeReviveRef.current.id;
    },
    markPollSucceeded() {
      if (activeWakeId > 0) {
        lastSucceededWakeId = activeWakeId;
      }
    },
    consumeRetryOnError(): boolean {
      return retryOnError;
    },
    endPoll() {
      activeWakeId = 0;
      retryOnError = false;
    },
    shouldSkipReconnectResync(inFlight: boolean): boolean {
      const wake = wakeReviveRef.current;
      if (
        wake.id === 0 ||
        wake.id === consumedWakeId ||
        Date.now() - wake.at > WAKE_RECONCILE_DEDUP_MS
      ) {
        return false;
      }
      if (inFlight && activeWakeId === wake.id) {
        consumedWakeId = wake.id;
        retryOnError = true;
        return true;
      }
      if (lastSucceededWakeId === wake.id) {
        consumedWakeId = wake.id;
        return true;
      }
      return false;
    },
  };
}

export interface UseRemoteSyncParams {
  requestWithIdentity: RemoteRequest;
  selected: string;
  setSelected: (value: string) => void;
  onAuthenticationRequired?: (() => void) | undefined;
  panelConfig?: PanelConfig | undefined;
  account?: AccountView | null | undefined;
  settingsOpen: boolean;
  launchRunner: string;
}

export function useRemoteSync({
  requestWithIdentity,
  selected,
  setSelected,
  onAuthenticationRequired,
  panelConfig,
  account,
  settingsOpen,
  launchRunner,
}: UseRemoteSyncParams) {
  const [snapshot, setSnapshot] = useState<RemoteSnapshot>(EMPTY_SNAPSHOT);
  const snapshotRef = useRef(snapshot);
  snapshotRef.current = snapshot;

  const [eventsState, setEventsState] = useState<
    BoundedSessionState<RemoteEvent[]>
  >({ byKey: {}, order: [] });
  const eventsBySession = eventsState.byKey;
  const eventsBySessionRef = useRef(eventsBySession);
  eventsBySessionRef.current = eventsBySession;

  const [commandsState, setCommandsState] = useState<
    BoundedSessionState<RemoteCommandRecord[]>
  >({ byKey: {}, order: [] });
  const commandsBySession = commandsState.byKey;
  const sessionCursorRef = useRef<Map<string, SessionCursorMeta>>(new Map());
  const preloadFreshnessRef = useRef<Map<string, PreloadFreshnessEntry>>(
    new Map(),
  );
  const preloadInFlightRef = useRef<Set<string>>(new Set());
  const selectedRef = useRef(selected);
  selectedRef.current = selected;

  const [error, setError] = useState("");
  const errorRef = useRef(error);
  errorRef.current = error;

  const [loading, setLoading] = useState(true);
  const [sessionLoading, setSessionLoading] = useState(false);
  const [sessionSeeded, setSessionSeeded] = useState(false);
  const [snapshotEpoch, setSnapshotEpoch] = useState(0);

  const refresh = useRef(() => {});
  const refreshSessionDetail = useRef(() => {});
  const wakeReviveRef = useRef<WakeReviveState>({ id: 0, at: 0 });

  const events = selected
    ? (eventsBySession[selected] ?? EMPTY_EVENTS)
    : EMPTY_EVENTS;
  const commands = selected
    ? (commandsBySession[selected] ?? EMPTY_COMMANDS)
    : EMPTY_COMMANDS;

  const setEventsForSession = (sessionKey: string, next: RemoteEvent[]) => {
    setEventsState((prev) => updateBoundedSessionState(prev, sessionKey, next));
  };
  const setCommandsForSession = (
    sessionKey: string,
    next: RemoteCommandRecord[],
  ) => {
    setCommandsState((prev) =>
      updateBoundedSessionState(prev, sessionKey, next),
    );
  };

  useEffect(() => {
    for (const key of Array.from(sessionCursorRef.current.keys())) {
      if (key !== selectedRef.current && !(key in eventsBySession)) {
        sessionCursorRef.current.delete(key);
        preloadFreshnessRef.current.delete(key);
      }
    }
  }, [eventsBySession]);

  useEffect(() => {
    if (!error || !isTransientRemoteMessage(error)) return;
    const timer = setTimeout(() => {
      setError((current) => (isTransientRemoteMessage(current) ? "" : current));
    }, 6000);
    return () => clearTimeout(timer);
  }, [error]);

  // Smart foreground/network wakeup: keep healthy live SSE intact on tab switch,
  // and immediately revive + reconcile only when disconnected, stale, or network changed.
  useEffect(() => {
    if (typeof window === "undefined" || typeof document === "undefined") {
      return;
    }
    let lastWakeAt = 0;
    const wakeOnOnline = () => {
      const now = Date.now();
      if (now - lastWakeAt < 500) return;
      lastWakeAt = now;
      if (reviveContentStreams({ force: true })) {
        wakeReviveRef.current = { id: wakeReviveRef.current.id + 1, at: now };
      }
      refresh.current();
      refreshSessionDetail.current();
    };
    const onVisibility = () => {
      if (document.visibilityState !== "visible") return;
      const now = Date.now();
      if (now - lastWakeAt < 500) return;
      lastWakeAt = now;
      const revived = reviveContentStreams({ force: false });
      if (revived) {
        wakeReviveRef.current = { id: wakeReviveRef.current.id + 1, at: now };
      }
      refresh.current();
      if (revived) {
        refreshSessionDetail.current();
      }
    };
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("online", wakeOnOnline);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("online", wakeOnOnline);
    };
  }, []);

  const aux = useRemoteAuxiliarySync({
    snapshot,
    snapshotRef,
    setSnapshot,
    requestWithIdentity,
    selected,
    setSelected,
    panelConfig,
    settingsOpen,
    launchRunner,
    refresh,
    helloTtlMs: SNAPSHOT_FALLBACK_MS,
  });
  const invalidateRunnerHelloRef = useRef(aux.invalidateRunnerHello);
  invalidateRunnerHelloRef.current = aux.invalidateRunnerHello;

  useEffect(() => {
    let stopped = false;
    const abortController = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    let inFlight = false;
    let again = false;
    const wakeGuard = createWakeReconnectGuard(wakeReviveRef);
    const poll = async () => {
      if (stopped) return;
      if (inFlight) {
        again = true;
        return;
      }
      inFlight = true;
      again = false;
      wakeGuard.beginPoll();
      clearTimeout(timer);
      try {
        const value = await requestWithIdentity<RemoteSnapshot>(
          "/sessions",
          undefined,
          25000,
          undefined,
          abortController.signal,
        );
        if (!stopped) {
          wakeGuard.markPollSucceeded();
          setSnapshot(value);
          setLoading(false);
          if (isTransientRemoteMessage(errorRef.current)) {
            setError("");
          }
        }
      } catch (err) {
        if (
          !stopped &&
          !(err instanceof Error && err.message === "request_aborted")
        ) {
          if (wakeGuard.consumeRetryOnError()) {
            again = true;
          }
          if (
            typeof document !== "undefined" &&
            document.hidden &&
            isTransientRemoteError(err)
          ) {
            // Keep background poll silent when tab is suspended or hidden
          } else {
            setError(remoteError(err));
          }
          setLoading(false);
          if (err instanceof Error && err.message === "authentication_required")
            onAuthenticationRequired?.();
        }
      } finally {
        inFlight = false;
        wakeGuard.endPoll();
        if (!stopped) {
          if (again) {
            void poll();
          } else {
            timer = setTimeout(() => void poll(), SNAPSHOT_FALLBACK_MS);
          }
        }
      }
    };
    refresh.current = () => {
      clearTimeout(timer);
      void poll();
    };
    void poll();
    const unfollow = followContentStream({
      gatewayBase: panelConfig?.gatewayBase ?? "",
      event: "remote",
      onChange: (frames, meta) => {
        if (!frames || frames.length === 0) {
          if (
            !meta?.replayableReconnect ||
            !wakeGuard.shouldSkipReconnectResync(inFlight)
          ) {
            void poll();
          }
          return;
        }
        const bindingUpdates = extractSnapshotBindingUpdates(frames);
        if (bindingUpdates.length > 0) {
          setSnapshot((prev) => upsertSnapshotSessions(prev, bindingUpdates));
        }
        const readyRunnerIds = extractReadyRunnerIds(frames);
        if (readyRunnerIds.length > 0) {
          invalidateRunnerHelloRef.current(readyRunnerIds);
        }
        if (streamBatchAffectsSnapshot(frames)) {
          void poll();
        }
      },
    });
    const unfollowPresence = followContentStream({
      gatewayBase: panelConfig?.gatewayBase ?? "",
      event: "presence",
      onChange: (frames) => {
        if (frames && frames.length > 0) {
          void poll();
        }
      },
    });
    return () => {
      stopped = true;
      abortController.abort();
      clearTimeout(timer);
      unfollow();
      unfollowPresence();
    };
  }, [
    requestWithIdentity,
    onAuthenticationRequired,
    panelConfig?.gatewayBase,
    panelConfig?.userId,
    account?.user.user_id,
  ]);

  // Reset cached preloads when gateway or identity changes
  useEffect(() => {
    preloadFreshnessRef.current.clear();
    preloadInFlightRef.current.clear();
  }, [panelConfig?.gatewayBase, panelConfig?.userId, account?.user.user_id]);

  const discoveredRef = useRef(aux.discovered);
  discoveredRef.current = aux.discovered;

  const preloadSignature = useMemo(() => {
    if (snapshot.sessions.length === 0) return "";
    const awaitingInitialHello =
      snapshot.runners.some((r) => r.online && !r.revoked) &&
      Object.keys(aux.helloEntries).length === 0 &&
      aux.discovered.size === 0;
    if (awaitingInitialHello) return "";
    const top = selectRecentPreloadSessions(
      snapshot.sessions,
      aux.discovered,
      SESSION_PRELOAD_LIMIT,
    );
    return top
      .map((s) => {
        const cand = aux.discovered.get(
          `${s.runner_id}/${s.binding.provider_session_id}`,
        );
        return `${s.runner_id}/${s.binding.hub_session_id}=${buildSessionPreloadFingerprint(s, cand)}`;
      })
      .join(";");
  }, [snapshot.sessions, snapshot.runners, aux.discovered, aux.helloEntries]);

  // Silently preload the 10 most recent bound sessions in background at low priority
  useEffect(() => {
    if (!preloadSignature) return;
    if (typeof document !== "undefined" && document.hidden) return;
    const abortController = new AbortController();
    const timer = setTimeout(() => {
      void runRecentSessionPreloadBatch({
        sessions: snapshotRef.current.sessions,
        discovered: discoveredRef.current,
        requestWithIdentity,
        getSelectedKey: () => selectedRef.current,
        getExistingEvents: (key) =>
          key in eventsBySessionRef.current
            ? eventsBySessionRef.current[key]
            : undefined,
        getExistingCursorMeta: (key) => sessionCursorRef.current.get(key),
        freshness: preloadFreshnessRef.current,
        inFlight: preloadInFlightRef.current,
        signal: abortController.signal,
        onLoaded: (result) => {
          if (selectedRef.current === result.sessionKey) return;
          setEventsForSession(result.sessionKey, result.events);
          setCommandsForSession(result.sessionKey, result.detail.commands);
          sessionCursorRef.current.set(result.sessionKey, result.cursorMeta);
        },
      });
    }, SESSION_PRELOAD_DEBOUNCE_MS);
    return () => {
      clearTimeout(timer);
      abortController.abort();
    };
  }, [
    preloadSignature,
    requestWithIdentity,
    panelConfig?.gatewayBase,
    panelConfig?.userId,
    account?.user.user_id,
  ]);

  useEffect(() => {
    if (!selected) {
      setSessionSeeded(false);
      setSessionLoading(false);
      return;
    }
    const slash = selected.indexOf("/");
    const runnerId = slash > 0 ? selected.slice(0, slash) : "";
    const hub = slash > 0 ? selected.slice(slash + 1) : "";
    if (!runnerId || !hub) {
      setSessionSeeded(false);
      setSessionLoading(false);
      return;
    }
    const sKey = `${runnerId}/${hub}`;
    const abortController = new AbortController();
    const hasCachedEntry = sKey in eventsBySessionRef.current;
    const cachedEvents = hasCachedEntry ? eventsBySessionRef.current[sKey] : [];
    let accumulated = cachedEvents ?? [];
    if (!hasCachedEntry) {
      sessionCursorRef.current.delete(sKey);
      accumulated = [];
    }
    const existingMeta = hasCachedEntry
      ? sessionCursorRef.current.get(sKey)
      : undefined;
    const prewarmed = hasCachedEntry && existingMeta !== undefined;
    setSessionSeeded(prewarmed);
    setSessionLoading(!prewarmed && accumulated.length === 0);
    let stopped = false;
    let inFlight = false;
    let again = false;
    const wakeGuard = createWakeReconnectGuard(wakeReviveRef);
    let seeded = prewarmed;
    let httpCursor = existingMeta?.cursor ?? 0;
    let sseCursor = Math.max(
      httpCursor,
      accumulated.length > 0 ? accumulated[accumulated.length - 1]!.cursor : 0,
    );
    let lastPolledGlobalCursor = existingMeta?.lastPolledGlobalCursor ?? -1;
    let replayEpoch = existingMeta?.replayEpoch;
    let epochRecovering = false;
    let epochResetRetries = 0;
    let preSeedEvents: RemoteEvent[] = [];
    let lastMergedSnapshotCursor = latestNonEmptySnapshotCursor(accumulated);
    const consumeNewSnapshot = (
      nextEvents: readonly RemoteEvent[],
    ): boolean => {
      const nextCursor = latestNonEmptySnapshotCursor(nextEvents);
      if (nextCursor > lastMergedSnapshotCursor) {
        lastMergedSnapshotCursor = nextCursor;
        return true;
      }
      return false;
    };
    let timer: ReturnType<typeof setTimeout>;
    const applyBindingUpdate = (
      resolvedBinding: RemoteSession["binding"],
      provider?: string,
    ) => {
      setSnapshot((prev) =>
        upsertSnapshotSessions(prev, [
          {
            runnerId,
            binding: resolvedBinding,
            ...(provider ? { provider } : {}),
          },
        ]),
      );
    };
    const poll = async () => {
      if (stopped) return;
      if (inFlight) {
        again = true;
        return;
      }
      again = false;
      inFlight = true;
      wakeGuard.beginPoll();
      let latestDetail: RemoteSessionDetail | null = null;
      try {
        const detail = await requestWithIdentity<RemoteSessionDetail>(
          `/sessions/${encodeURIComponent(runnerId)}/${encodeURIComponent(hub)}`,
          undefined,
          25000,
          undefined,
          abortController.signal,
        );
        if (stopped) return;
        latestDetail = detail;
        let resetCleared = false;
        if (
          lastPolledGlobalCursor >= 0 &&
          (detail.cursor < lastPolledGlobalCursor ||
            detail.replay_epoch !== replayEpoch)
        ) {
          liveBatcher.cancel();
          accumulated = [];
          preSeedEvents = [];
          httpCursor = 0;
          sseCursor = 0;
          lastPolledGlobalCursor = -1;
          epochRecovering = true;
          lastMergedSnapshotCursor = -1;
          resetCleared = true;
        }
        if (detail.cursor > lastPolledGlobalCursor || sseCursor > httpCursor) {
          const epochQuery =
            detail.replay_epoch === undefined
              ? ""
              : `&epoch=${encodeURIComponent(detail.replay_epoch)}`;
          const resumeStart = detail.resume
            ? computeResumeStartCursor(detail.resume)
            : 0;
          const jumpToResume = resumeStart > httpCursor;
          if (jumpToResume) {
            liveBatcher.cancel();
            accumulated = [];
            httpCursor = 0;
            sseCursor = 0;
            lastMergedSnapshotCursor = -1;
            resetCleared = true;
          }
          const startCursor = jumpToResume ? resumeStart : httpCursor;
          const result = await fetchSessionEventsSince({
            requestPage: (after) =>
              requestWithIdentity<RemoteEventsBatchResponse>(
                `/events?runner=${encodeURIComponent(runnerId)}&hub=${encodeURIComponent(hub)}&after=${after}${epochQuery}`,
                undefined,
                25000,
                undefined,
                abortController.signal,
              ),
            getAccumulated: () => accumulated,
            setAccumulated: (next) => {
              accumulated = next;
            },
            startCursor,
            resume: detail.resume,
            isStopped: () => stopped,
            onTruncatedReset: () => {
              liveBatcher.cancel();
              preSeedEvents = [];
              httpCursor = 0;
              sseCursor = 0;
              lastPolledGlobalCursor = -1;
              lastMergedSnapshotCursor = -1;
              resetCleared = true;
            },
          });
          if (stopped) return;
          httpCursor = result.truncatedReset
            ? result.nextHttpCursor
            : Math.max(httpCursor, result.nextHttpCursor);
          sseCursor = Math.max(sseCursor, result.maxSeenCursor, httpCursor);
          const wasEpochReplace = resetCleared || epochRecovering;
          if (result.changed || wasEpochReplace || result.truncatedReset) {
            setEventsForSession(sKey, accumulated);
            if (epochRecovering || result.truncatedReset) {
              preSeedEvents = [];
            }
            const hasNewSnapshot = consumeNewSnapshot(accumulated);
            if (wasEpochReplace || hasNewSnapshot) {
              setSnapshotEpoch((n) => n + 1);
            }
          }
          epochRecovering = false;
          epochResetRetries = 0;
          lastPolledGlobalCursor = detail.cursor;
          sessionCursorRef.current.set(sKey, {
            cursor: httpCursor,
            lastPolledGlobalCursor,
            replayEpoch: detail.replay_epoch,
          });
        } else if (resetCleared || epochRecovering) {
          preSeedEvents = [];
          setEventsForSession(sKey, accumulated);
          sessionCursorRef.current.delete(sKey);
          setSnapshotEpoch((n) => n + 1);
          epochRecovering = false;
          epochResetRetries = 0;
        }
        replayEpoch = detail.replay_epoch;
        if (preSeedEvents.length > 0) {
          const buffered = preSeedEvents;
          preSeedEvents = [];
          const merged = mergeMonotonicEvents(
            accumulated,
            buffered,
            httpCursor,
          );
          if (merged.changed) {
            accumulated = merged.nextEvents;
            if (merged.nextCursor > sseCursor) sseCursor = merged.nextCursor;
            setEventsForSession(sKey, accumulated);
            if (consumeNewSnapshot(accumulated)) {
              setSnapshotEpoch((n) => n + 1);
            }
          }
        }
        wakeGuard.markPollSucceeded();
        seeded = true;
        setSessionSeeded(true);
        setCommandsForSession(sKey, detail.commands);
        setSessionLoading(false);
        if (isTransientRemoteMessage(errorRef.current)) {
          setError("");
        }
        if (detail.binding) applyBindingUpdate(detail.binding, detail.provider);
      } catch (err) {
        if (
          !stopped &&
          !(err instanceof Error && err.message === "request_aborted")
        ) {
          if (err instanceof Error && err.message === "cursor_epoch_changed") {
            lastPolledGlobalCursor = -1;
            httpCursor = 0;
            sseCursor = 0;
            replayEpoch = undefined;
            liveBatcher.cancel();
            accumulated = [];
            preSeedEvents = [];
            lastMergedSnapshotCursor = -1;
            sessionCursorRef.current.delete(sKey);
            epochRecovering = true;
            if (epochResetRetries < 2) {
              epochResetRetries += 1;
              again = true;
            }
          } else {
            if (wakeGuard.consumeRetryOnError()) {
              again = true;
            }
            if (
              typeof document !== "undefined" &&
              document.hidden &&
              isTransientRemoteError(err)
            ) {
              // Keep background poll silent when tab is suspended or hidden
            } else {
              setError(remoteError(err));
            }
          }
          setSessionLoading(false);
        }
      } finally {
        inFlight = false;
        wakeGuard.endPoll();
        if (!stopped) {
          if (again) {
            void poll();
          } else {
            const hasPending = latestDetail?.commands?.some((c) => !c.receipt);
            const nextDelay = hasPending ? 1_500 : DETAIL_FALLBACK_MS;
            timer = setTimeout(() => void poll(), nextDelay);
          }
        }
      }
    };
    const liveBatcher = createRafBatcher<RemoteEvent>((incoming) => {
      if (stopped || epochRecovering) return;
      const merged = mergeMonotonicEvents(accumulated, incoming, httpCursor);
      if (!merged.changed) return;
      accumulated = merged.nextEvents;
      if (merged.nextCursor > sseCursor) sseCursor = merged.nextCursor;
      setEventsForSession(sKey, accumulated);
      if (consumeNewSnapshot(accumulated)) {
        setSnapshotEpoch((n) => n + 1);
      }
      setSessionLoading(false);
    });
    refreshSessionDetail.current = () => {
      clearTimeout(timer);
      void poll();
    };
    void poll();
    const unfollow = followContentStream({
      gatewayBase: panelConfig?.gatewayBase ?? "",
      event: "remote",
      onChange: (frames, meta) => {
        if (!frames || frames.length === 0) {
          if (
            !meta?.replayableReconnect ||
            !wakeGuard.shouldSkipReconnectResync(inFlight)
          ) {
            clearTimeout(timer);
            void poll();
          }
          return;
        }
        const parsed = parseDirectSseBatch(frames, runnerId, hub);
        if (!parsed.relevant) return;
        if (epochRecovering) {
          clearTimeout(timer);
          void poll();
          return;
        }
        if (parsed.latestBinding) applyBindingUpdate(parsed.latestBinding);
        if (!seeded) {
          if (parsed.events.length > 0) {
            preSeedEvents.push(...parsed.events);
            if (preSeedEvents.length > 512) {
              preSeedEvents = preSeedEvents.slice(-512);
            }
          }
          if (!parsed.needsDetailReconcile && inFlight) return;
        } else if (parsed.events.length > 0) {
          const possibleRewind = parsed.events.some(
            (ev) => ev.cursor <= sseCursor,
          );
          if (!possibleRewind) {
            liveBatcher.push(parsed.events);
            if (!parsed.needsDetailReconcile) return;
          }
        }
        clearTimeout(timer);
        void poll();
      },
    });
    return () => {
      stopped = true;
      liveBatcher.cancel();
      abortController.abort();
      clearTimeout(timer);
      unfollow();
      refreshSessionDetail.current = () => {};
    };
  }, [requestWithIdentity, selected, panelConfig?.gatewayBase]);

  return {
    snapshot,
    runners: aux.runners,
    helloEntries: aux.helloEntries,
    events,
    commands,
    loading,
    sessionLoading,
    sessionSeeded,
    snapshotEpoch,
    authorizeWorkspaceLocally: aux.authorizeWorkspaceLocally,
    error,
    setError,
    notificationPresentedAt: aux.notificationPresentedAt,
    plugins: aux.plugins,
    allKnownPlugins: aux.allKnownPlugins,
    discovered: aux.discovered,
    refresh,
    refreshSessionDetail,
  };
}
