import type {
  RemoteEvent,
  RemoteSession,
  RemoteSnapshot,
} from "@xiaoran7/agenthub-remote-core/fold";

const WAKE_RECONCILE_DEDUP_MS = 5_000;

export interface WakeReviveState {
  id: number;
  at: number;
}

export function createWakeReconnectGuard(wakeReviveRef: {
  current: WakeReviveState;
}) {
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

export type SnapshotWithEpoch = RemoteSnapshot & {
  replay_epoch?: string | undefined;
};

export interface LatestBindingCursorEntry {
  cursor: number;
  replayEpoch: string | undefined;
  binding: RemoteSession["binding"];
}

export function extractLatestBindingCursor(
  events: readonly RemoteEvent[],
): number | undefined {
  let latestBindingCursor: number | undefined;
  let latestAnyCursor: number | undefined;
  for (const ev of events) {
    if (!Number.isSafeInteger(ev.cursor) || ev.cursor <= 0) continue;
    if (latestAnyCursor === undefined || ev.cursor > latestAnyCursor) {
      latestAnyCursor = ev.cursor;
    }
    const hasBinding =
      ev.payload.event?.binding != null ||
      (ev.payload.receipt_replay !== true &&
        ev.payload.receipt?.result?.binding != null);
    if (
      hasBinding &&
      (latestBindingCursor === undefined || ev.cursor > latestBindingCursor)
    ) {
      latestBindingCursor = ev.cursor;
    }
  }
  return latestBindingCursor ?? latestAnyCursor;
}

export function recordLatestBindingCursor(
  map: Map<string, LatestBindingCursorEntry>,
  runnerId: string,
  binding: RemoteSession["binding"],
  cursor: number | undefined,
  replayEpoch: string | undefined,
): void {
  if (
    typeof cursor !== "number" ||
    !Number.isSafeInteger(cursor) ||
    cursor <= 0
  ) {
    return;
  }
  if (replayEpoch !== undefined) {
    for (const entry of map.values()) {
      if (
        entry.replayEpoch !== undefined &&
        entry.replayEpoch !== replayEpoch
      ) {
        map.clear();
        break;
      }
    }
  }
  const key = `${runnerId}/${binding.hub_session_id}`;
  const existing = map.get(key);
  if (
    existing &&
    (replayEpoch === undefined ||
      existing.replayEpoch === undefined ||
      existing.replayEpoch === replayEpoch) &&
    cursor < existing.cursor
  ) {
    return;
  }
  map.set(key, { cursor, replayEpoch, binding });
}

export function mergeGuardedSnapshot(
  value: SnapshotWithEpoch,
  map: Map<string, LatestBindingCursorEntry>,
): RemoteSnapshot {
  if (map.size === 0) return value;
  const incomingEpoch = value.replay_epoch;
  if (incomingEpoch !== undefined) {
    for (const entry of map.values()) {
      if (
        entry.replayEpoch !== undefined &&
        entry.replayEpoch !== incomingEpoch
      ) {
        map.clear();
        return value;
      }
    }
  }

  const presentKeys = new Set<string>();
  let guardedSessions: RemoteSession[] | null = null;
  for (let i = 0; i < value.sessions.length; i += 1) {
    const session = value.sessions[i]!;
    const key = `${session.runner_id}/${session.binding.hub_session_id}`;
    presentKeys.add(key);
    const recorded = map.get(key);
    if (!recorded) continue;
    if (value.cursor >= recorded.cursor) {
      map.delete(key);
      continue;
    }
    if (guardedSessions === null) {
      guardedSessions = [...value.sessions];
    }
    guardedSessions[i] = {
      ...session,
      binding: recorded.binding,
    };
  }

  for (const key of Array.from(map.keys())) {
    if (!presentKeys.has(key)) {
      map.delete(key);
    }
  }

  return guardedSessions === null
    ? value
    : { ...value, sessions: guardedSessions };
}
