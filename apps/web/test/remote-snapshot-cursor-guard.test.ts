import assert from "node:assert/strict";
import test from "node:test";
import React from "react";

import { useRemoteSync } from "../src/components/remote/useRemoteSync";
import {
  mergeGuardedSnapshot,
  recordLatestBindingCursor,
  type LatestBindingCursorEntry,
  type SnapshotWithEpoch,
} from "../src/components/remote/remoteSyncGuards";
import type {
  RemoteRequest,
  RemoteSession,
  RemoteSessionDetail,
  RemoteSnapshot,
} from "@xiaoran7/agenthub-remote-core/fold";

type RemoteBinding = RemoteSession["binding"];
type Listener = () => void;

function createFakeDocument() {
  const listeners = new Map<string, Set<Listener>>();
  return {
    hidden: false,
    visibilityState: "visible" as "visible" | "hidden",
    addEventListener(type: string, fn: Listener) {
      let set = listeners.get(type);
      if (!set) {
        set = new Set();
        listeners.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener(type: string, fn: Listener) {
      listeners.get(type)?.delete(fn);
    },
  };
}

function createFakeWindow() {
  const listeners = new Map<string, Set<Listener>>();
  return {
    addEventListener(type: string, fn: Listener) {
      let set = listeners.get(type);
      if (!set) {
        set = new Set();
        listeners.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener(type: string, fn: Listener) {
      listeners.get(type)?.delete(fn);
    },
  };
}

function stubGlobals(t: test.TestContext) {
  const originalDocument = globalThis.document;
  const originalWindow = globalThis.window;
  const originalFetch = globalThis.fetch;

  Object.defineProperty(globalThis, "document", {
    value: createFakeDocument(),
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, "window", {
    value: createFakeWindow(),
    configurable: true,
    writable: true,
  });

  t.after(() => {
    Object.defineProperty(globalThis, "document", {
      value: originalDocument,
      configurable: true,
      writable: true,
    });
    Object.defineProperty(globalThis, "window", {
      value: originalWindow,
      configurable: true,
      writable: true,
    });
    globalThis.fetch = originalFetch;
  });
}

interface EffectEntry {
  create: () => void | (() => void);
  cleanup?: (() => void) | undefined;
}

function mountHook<T>(render: () => T): {
  result: T;
  getState: <S>(slotIndex: number) => S;
  unmount: () => void;
} {
  const internals = (
    React as unknown as {
      __CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE?: {
        H: unknown;
      };
    }
  ).__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE;
  if (!internals) {
    throw new Error("React client internals unavailable");
  }

  const stateSlots: unknown[] = [];
  const effects: EffectEntry[] = [];
  let cursor = 0;

  const dispatcher = {
    useState<S>(initial: S | (() => S)) {
      const idx = cursor++;
      const value =
        typeof initial === "function" ? (initial as () => S)() : initial;
      stateSlots[idx] = value;
      const setState = (next: S | ((prev: S) => S)) => {
        stateSlots[idx] =
          typeof next === "function"
            ? (next as (prev: S) => S)(stateSlots[idx] as S)
            : next;
      };
      return [value, setState] as const;
    },
    useRef<S>(initial: S) {
      const idx = cursor++;
      const ref = { current: initial };
      stateSlots[idx] = ref;
      return ref;
    },
    useMemo<S>(factory: () => S) {
      const idx = cursor++;
      const value = factory();
      stateSlots[idx] = value;
      return value;
    },
    useEffect(create: () => void | (() => void)) {
      cursor++;
      effects.push({ create });
    },
    useCallback<F>(fn: F) {
      cursor++;
      return fn;
    },
  };

  const prevDispatcher = internals.H;
  internals.H = dispatcher;
  let result: T;
  try {
    result = render();
  } finally {
    internals.H = prevDispatcher;
  }

  for (const effect of effects) {
    const cleanup = effect.create();
    if (typeof cleanup === "function") {
      effect.cleanup = cleanup;
    }
  }

  return {
    result,
    getState<S>(slotIndex: number) {
      return stateSlots[slotIndex] as S;
    },
    unmount() {
      for (const effect of effects) {
        effect.cleanup?.();
      }
    },
  };
}

function createDeferred<T = void>() {
  let resolve!: (value: T) => void;
  let reject!: (err: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function createControllableSseStream(initialEpoch = "epoch-1") {
  const encoder = new TextEncoder();
  let streamController: ReadableStreamDefaultController<Uint8Array> | null =
    null;
  const connected = createDeferred<void>();

  const fetchImpl = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        streamController = controller;
        controller.enqueue(encoder.encode("retry: 1000\n: cursor 1\n\n"));
        connected.resolve();
        init?.signal?.addEventListener(
          "abort",
          () => {
            try {
              controller.error(new DOMException("Aborted", "AbortError"));
            } catch {
              // already closed
            }
          },
          { once: true },
        );
      },
    });
    return new Response(stream, {
      status: 200,
      headers: {
        "content-type": "text/event-stream",
        "x-agenthub-replay-epoch": initialEpoch,
      },
    });
  }) as typeof fetch;

  const pushRemoteFrame = (cursor: number, data: unknown) => {
    assert.ok(streamController, "SSE stream must be connected before pushing");
    const chunk = `id: ${cursor}\nevent: remote\ndata: ${JSON.stringify(data)}\n\n`;
    streamController.enqueue(encoder.encode(chunk));
  };

  return {
    fetchImpl,
    waitConnected: () => connected.promise,
    pushRemoteFrame,
  };
}

function makeBinding(
  hub: string,
  executionState: RemoteBinding["execution_state"],
  controlConnected: boolean,
): RemoteBinding {
  return {
    hub_session_id: hub,
    provider_session_id: `prov-${hub}`,
    workspace_path: "/tmp/ws-guard",
    host_generation: "gen-1",
    control_connected: controlConnected,
    execution_state: executionState,
    current_turn_id: executionState === "running" ? "turn-1" : null,
  };
}

async function flushAsync(ms = 25) {
  await new Promise((r) => setTimeout(r, ms));
}

test("mergeGuardedSnapshot preserves newer binding on stale cursor, accepts newer cursor or new epoch, and never resurrects removed sessions", () => {
  const map = new Map<string, LatestBindingCursorEntry>();
  const completedBinding = makeBinding("hub-a", "completed", false);
  const staleRunningBinding = makeBinding("hub-a", "running", true);
  const otherBinding = makeBinding("hub-b", "idle", true);

  recordLatestBindingCursor(map, "runner-1", completedBinding, 12, "epoch-1");

  // Stale /sessions (cursor=10 < 12, same epoch) keeps hub-a completed while updating runners and hub-b.
  const staleSnap: SnapshotWithEpoch = {
    cursor: 10,
    replay_epoch: "epoch-1",
    runners: [
      { runner_id: "runner-1", online: true, revoked: false, hello: null },
    ],
    sessions: [
      {
        runner_id: "runner-1",
        provider: "codex",
        online: true,
        binding: staleRunningBinding,
      },
      {
        runner_id: "runner-1",
        provider: "codex",
        online: true,
        binding: otherBinding,
      },
    ],
  };
  const guarded = mergeGuardedSnapshot(staleSnap, map);
  assert.equal(guarded.runners.length, 1);
  assert.equal(guarded.sessions.length, 2);
  assert.equal(guarded.sessions[0]!.binding.execution_state, "completed");
  assert.equal(guarded.sessions[0]!.binding.control_connected, false);
  assert.equal(guarded.sessions[1]!.binding.hub_session_id, "hub-b");
  assert.equal(map.has("runner-1/hub-a"), true);

  // Newer /sessions (cursor=13 >= 12) overwrites normally and cleans up cache entry.
  const newerBinding = makeBinding("hub-a", "idle", true);
  const newerSnap: SnapshotWithEpoch = {
    cursor: 13,
    replay_epoch: "epoch-1",
    runners: staleSnap.runners,
    sessions: [
      {
        runner_id: "runner-1",
        provider: "codex",
        online: true,
        binding: newerBinding,
      },
    ],
  };
  const accepted = mergeGuardedSnapshot(newerSnap, map);
  assert.equal(accepted.sessions[0]!.binding.execution_state, "idle");
  assert.equal(accepted.sessions[0]!.binding.control_connected, true);
  assert.equal(map.size, 0);

  // New replay_epoch clears stale cache and accepts unconditionally even with lower cursor.
  recordLatestBindingCursor(map, "runner-1", completedBinding, 12, "epoch-1");
  const newEpochSnap: SnapshotWithEpoch = {
    cursor: 4,
    replay_epoch: "epoch-2",
    runners: [],
    sessions: [
      {
        runner_id: "runner-1",
        provider: "codex",
        online: true,
        binding: staleRunningBinding,
      },
    ],
  };
  const afterEpoch = mergeGuardedSnapshot(newEpochSnap, map);
  assert.equal(afterEpoch.sessions[0]!.binding.execution_state, "running");
  assert.equal(afterEpoch.sessions[0]!.binding.control_connected, true);
  assert.equal(map.size, 0);

  // Removed session is never resurrected and its cached entry is evicted.
  recordLatestBindingCursor(map, "runner-1", completedBinding, 12, "epoch-1");
  const removedSnap: SnapshotWithEpoch = {
    cursor: 10,
    replay_epoch: "epoch-1",
    runners: [],
    sessions: [
      {
        runner_id: "runner-1",
        provider: "codex",
        online: true,
        binding: otherBinding,
      },
    ],
  };
  const afterRemoved = mergeGuardedSnapshot(removedSnap, map);
  assert.deepEqual(
    afterRemoved.sessions.map((s) => s.binding.hub_session_id),
    ["hub-b"],
  );
  assert.equal(map.size, 0);
});

test("useRemoteSync keeps detail (cursor=12, completed) when slower /sessions (cursor=10, running) resolves later, then accepts cursor=13, new replay_epoch, and removal", async (t) => {
  stubGlobals(t);
  const sse = createControllableSseStream("epoch-1");
  globalThis.fetch = sse.fetchImpl;

  const runnerId = "runner-1";
  const hub = "hub-a";
  const sKey = `${runnerId}/${hub}`;

  const staleRunning = makeBinding(hub, "running", true);
  const freshCompleted = makeBinding(hub, "completed", false);
  const newerIdle = makeBinding(hub, "idle", true);
  const epoch2Running = makeBinding(hub, "running", true);
  const otherSession = makeBinding("hub-b", "idle", true);

  let sessionsCall = 0;
  const firstSessionsStarted = createDeferred<void>();
  const releaseFirstSessions = createDeferred<void>();
  let nextSnapshot: SnapshotWithEpoch | null = null;
  let nextDetail: RemoteSessionDetail = {
    cursor: 12,
    replay_epoch: "epoch-1",
    provider: "codex",
    binding: freshCompleted,
    commands: [],
    events: [],
    events_start_cursor: 0,
    events_has_more: false,
  };

  const requestWithIdentity: RemoteRequest = async <T>(path: string) => {
    if (path === "/sessions") {
      sessionsCall += 1;
      if (sessionsCall === 1) {
        firstSessionsStarted.resolve();
        await releaseFirstSessions.promise;
        const staleSnap: SnapshotWithEpoch = {
          cursor: 10,
          replay_epoch: "epoch-1",
          runners: [
            { runner_id: runnerId, online: true, revoked: false, hello: null },
          ],
          sessions: [
            {
              runner_id: runnerId,
              provider: "codex",
              online: true,
              binding: staleRunning,
            },
            {
              runner_id: runnerId,
              provider: "codex",
              online: true,
              binding: otherSession,
            },
          ],
        };
        return staleSnap as unknown as T;
      }
      assert.ok(nextSnapshot, "expected nextSnapshot to be configured");
      return nextSnapshot as unknown as T;
    }
    if (path.split("?")[0] === `/sessions/${runnerId}/${hub}`) {
      return nextDetail as unknown as T;
    }
    if (path.startsWith("/events?")) {
      return { events: [], has_more: false } as unknown as T;
    }
    if (path === "/plugins") {
      return { plugins: [], runners: [] } as unknown as T;
    }
    throw new Error(`Unexpected request path: ${path}`);
  };

  const mounted = mountHook(() =>
    useRemoteSync({
      requestWithIdentity,
      selected: sKey,
      setSelected: () => {},
      panelConfig: {
        gatewayBase: "http://127.0.0.1:49982",
        userId: "user-cursor-guard",
      },
      settingsOpen: false,
      launchRunner: "",
    }),
  );

  try {
    await sse.waitConnected();
    await firstSessionsStarted.promise;
    // Allow detail (cursor=12, completed, control_connected=false) to settle first.
    await flushAsync(40);

    const afterDetail = mounted.getState<RemoteSnapshot>(0);
    const detailSession = afterDetail.sessions.find(
      (s) => s.binding.hub_session_id === hub,
    );
    assert.equal(detailSession?.binding.execution_state, "completed");
    assert.equal(detailSession?.binding.control_connected, false);

    // Now let the slower /sessions (cursor=10, running, control_connected=true) resolve.
    releaseFirstSessions.resolve();
    await flushAsync(40);

    const afterStaleSessions = mounted.getState<RemoteSnapshot>(0);
    assert.equal(afterStaleSessions.runners.length, 1);
    assert.equal(afterStaleSessions.sessions.length, 2);
    const guardedSession = afterStaleSessions.sessions.find(
      (s) => s.binding.hub_session_id === hub,
    );
    assert.equal(guardedSession?.binding.execution_state, "completed");
    assert.equal(guardedSession?.binding.control_connected, false);
    assert.ok(
      afterStaleSessions.sessions.some(
        (s) => s.binding.hub_session_id === "hub-b",
      ),
    );

    // Next /sessions (cursor=13) overwrites normally.
    nextSnapshot = {
      cursor: 13,
      replay_epoch: "epoch-1",
      runners: [
        { runner_id: runnerId, online: true, revoked: false, hello: null },
      ],
      sessions: [
        {
          runner_id: runnerId,
          provider: "codex",
          online: true,
          binding: newerIdle,
        },
      ],
    };
    mounted.result.refresh.current();
    await flushAsync(40);

    const afterNewerSessions = mounted.getState<RemoteSnapshot>(0);
    assert.equal(
      afterNewerSessions.sessions[0]?.binding.execution_state,
      "idle",
    );
    assert.equal(
      afterNewerSessions.sessions[0]?.binding.control_connected,
      true,
    );

    // Re-seed detail at cursor=20 (epoch-1), then receive /sessions with new replay_epoch (epoch-2, cursor=5).
    nextDetail = {
      ...nextDetail,
      cursor: 20,
      replay_epoch: "epoch-1",
      binding: freshCompleted,
    };
    mounted.result.refreshSessionDetail.current();
    await flushAsync(40);
    assert.equal(
      mounted.getState<RemoteSnapshot>(0).sessions[0]?.binding.execution_state,
      "completed",
    );

    nextSnapshot = {
      cursor: 5,
      replay_epoch: "epoch-2",
      runners: [
        { runner_id: runnerId, online: true, revoked: false, hello: null },
      ],
      sessions: [
        {
          runner_id: runnerId,
          provider: "codex",
          online: true,
          binding: epoch2Running,
        },
      ],
    };
    mounted.result.refresh.current();
    await flushAsync(40);

    const afterEpochChange = mounted.getState<RemoteSnapshot>(0);
    assert.equal(
      afterEpochChange.sessions[0]?.binding.execution_state,
      "running",
    );
    assert.equal(afterEpochChange.sessions[0]?.binding.control_connected, true);

    // Re-seed detail at cursor=25 (epoch-2), then receive /sessions (cursor=10, epoch-2) where hub-a was removed.
    nextDetail = {
      ...nextDetail,
      cursor: 25,
      replay_epoch: "epoch-2",
      binding: freshCompleted,
    };
    mounted.result.refreshSessionDetail.current();
    await flushAsync(40);

    nextSnapshot = {
      cursor: 10,
      replay_epoch: "epoch-2",
      runners: [
        { runner_id: runnerId, online: true, revoked: false, hello: null },
      ],
      sessions: [
        {
          runner_id: runnerId,
          provider: "codex",
          online: true,
          binding: otherSession,
        },
      ],
    };
    mounted.result.refresh.current();
    await flushAsync(40);

    const afterRemoval = mounted.getState<RemoteSnapshot>(0);
    assert.deepEqual(
      afterRemoval.sessions.map((s) => s.binding.hub_session_id),
      ["hub-b"],
    );
  } finally {
    mounted.unmount();
  }
});

test("useRemoteSync protects SSE binding update (cursor=15) against slower /sessions (cursor=10) even when /sessions omits replay_epoch", async (t) => {
  stubGlobals(t);
  const sse = createControllableSseStream("epoch-1");
  globalThis.fetch = sse.fetchImpl;

  const runnerId = "runner-1";
  const hub = "hub-a";
  const sKey = `${runnerId}/${hub}`;

  const runningBinding = makeBinding(hub, "running", true);
  const sseCompletedBinding = makeBinding(hub, "completed", false);

  let sessionsCall = 0;
  const secondSessionsStarted = createDeferred<void>();
  const releaseSecondSessions = createDeferred<void>();

  const requestWithIdentity: RemoteRequest = async <T>(path: string) => {
    if (path === "/sessions") {
      sessionsCall += 1;
      if (sessionsCall === 2) {
        secondSessionsStarted.resolve();
        await releaseSecondSessions.promise;
      }
      const snap: RemoteSnapshot = {
        cursor: 10,
        runners: [
          { runner_id: runnerId, online: true, revoked: false, hello: null },
        ],
        sessions: [
          {
            runner_id: runnerId,
            provider: "codex",
            online: true,
            binding: runningBinding,
          },
        ],
      };
      return snap as unknown as T;
    }
    if (path.split("?")[0] === `/sessions/${runnerId}/${hub}`) {
      const detail: RemoteSessionDetail = {
        cursor: 10,
        replay_epoch: "epoch-1",
        provider: "codex",
        binding: runningBinding,
        commands: [],
        events: [],
        events_start_cursor: 0,
        events_has_more: false,
      };
      return detail as unknown as T;
    }
    if (path.startsWith("/events?")) {
      return { events: [], has_more: false } as unknown as T;
    }
    if (path === "/plugins") {
      return { plugins: [], runners: [] } as unknown as T;
    }
    throw new Error(`Unexpected request path: ${path}`);
  };

  const mounted = mountHook(() =>
    useRemoteSync({
      requestWithIdentity,
      selected: sKey,
      setSelected: () => {},
      panelConfig: {
        gatewayBase: "http://127.0.0.1:49983",
        userId: "user-sse-cursor-guard",
      },
      settingsOpen: false,
      launchRunner: "",
    }),
  );

  try {
    await sse.waitConnected();
    await flushAsync(40);

    // Trigger a slow /sessions poll (cursor=10, no replay_epoch field).
    mounted.result.refresh.current();
    await secondSessionsStarted.promise;

    // Deliver a newer SSE binding (cursor=15, completed, control_connected=false) before /sessions resolves.
    sse.pushRemoteFrame(15, {
      cursor: 15,
      runner_id: runnerId,
      payload: {
        type: "event",
        event: {
          hub_session_id: hub,
          kind: "item/agentMessage/delta",
          text: "done",
          binding: sseCompletedBinding,
        },
      },
    });
    await flushAsync(30);

    // Now release the stale /sessions (cursor=10) response.
    releaseSecondSessions.resolve();
    await flushAsync(40);

    const finalSnap = mounted.getState<RemoteSnapshot>(0);
    assert.equal(finalSnap.sessions[0]?.binding.execution_state, "completed");
    assert.equal(finalSnap.sessions[0]?.binding.control_connected, false);
  } finally {
    mounted.unmount();
  }
});
