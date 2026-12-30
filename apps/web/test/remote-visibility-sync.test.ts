import assert from "node:assert/strict";
import test from "node:test";
import React from "react";

import { useRemoteSync } from "../src/components/remote/useRemoteSync";
import type {
  RemoteRequest,
  RemoteSessionDetail,
  RemoteSnapshot,
} from "@xiaoran7/agenthub-remote-core/fold";

type Listener = () => void;

interface FakeDocument {
  hidden: boolean;
  visibilityState: "visible" | "hidden";
  listeners: Map<string, Set<Listener>>;
  addEventListener: (type: string, fn: Listener) => void;
  removeEventListener: (type: string, fn: Listener) => void;
  dispatch: (type: string) => void;
}

function createFakeDocument(): FakeDocument {
  const listeners = new Map<string, Set<Listener>>();
  return {
    hidden: false,
    visibilityState: "visible",
    listeners,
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
    dispatch(type: string) {
      for (const fn of Array.from(listeners.get(type) ?? [])) {
        fn();
      }
    },
  };
}

function createFakeWindow() {
  const listeners = new Map<string, Set<Listener>>();
  return {
    listeners,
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

function createSseResponse(
  initialChunk: string,
  init?: RequestInit,
  replayEpoch = "epoch-1",
): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoder.encode(initialChunk));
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
      "x-agenthub-replay-epoch": replayEpoch,
    },
  });
}

function createMockRequest(delayMs: number) {
  const paths: string[] = [];
  const snapshot: RemoteSnapshot = {
    cursor: 1,
    runners: [],
    sessions: [],
  };
  const detail: RemoteSessionDetail = {
    cursor: 1,
    provider: "codex",
    binding: {
      hub_session_id: "hub-1",
      provider_session_id: "prov-1",
      workspace_path: "/tmp/ws-1",
      host_generation: "gen-1",
      control_connected: true,
      execution_state: "idle",
      current_turn_id: null,
    },
    commands: [],
  };

  const requestWithIdentity: RemoteRequest = async <T>(path: string) => {
    paths.push(path);
    await new Promise((r) => setTimeout(r, delayMs));
    if (path === "/sessions") {
      return snapshot as unknown as T;
    }
    if (path.split("?")[0] === "/sessions/runner-1/hub-1") {
      return detail as unknown as T;
    }
    if (path.startsWith("/events?")) {
      return {
        cursor: 1,
        events: [],
        has_more: false,
      } as unknown as T;
    }
    if (path === "/plugins") {
      return { plugins: [], runners: [] } as unknown as T;
    }
    throw new Error(`Unexpected request path: ${path}`);
  };

  return { paths, requestWithIdentity };
}

function stubGlobals(t: test.TestContext) {
  const originalDocument = globalThis.document;
  const originalWindow = globalThis.window;
  const originalFetch = globalThis.fetch;

  const fakeDoc = createFakeDocument();
  const fakeWin = createFakeWindow();

  Object.defineProperty(globalThis, "document", {
    value: fakeDoc,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, "window", {
    value: fakeWin,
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

  return { fakeDoc, fakeWin };
}

test("tab focus issues one /sessions request and skips session detail when SSE streams stay healthy", async (t) => {
  const { fakeDoc } = stubGlobals(t);

  globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) =>
    createSseResponse("retry: 1000\n: cursor 1\n\n", init)) as typeof fetch;

  const { paths, requestWithIdentity } = createMockRequest(15);
  const mounted = mountHook(() =>
    useRemoteSync({
      requestWithIdentity,
      selected: "runner-1/hub-1",
      setSelected: () => {},
      panelConfig: {
        gatewayBase: "http://127.0.0.1:49991",
        userId: "user-1",
      },
      settingsOpen: false,
      launchRunner: "",
    }),
  );

  try {
    // Wait for initial mount polls and SSE stream heartbeat to settle.
    await new Promise((r) => setTimeout(r, 80));

    assert.equal(
      fakeDoc.listeners.get("visibilitychange")?.size ?? 0,
      1,
      "only useRemoteSync should register a document visibilitychange listener",
    );

    paths.length = 0;

    // Simulate hiding and returning to the tab while live SSE streams remain healthy.
    fakeDoc.hidden = true;
    fakeDoc.visibilityState = "hidden";
    fakeDoc.dispatch("visibilitychange");

    fakeDoc.hidden = false;
    fakeDoc.visibilityState = "visible";
    fakeDoc.dispatch("visibilitychange");

    // Rapid duplicate visibilitychange within the 500 ms debounce window must be ignored.
    fakeDoc.dispatch("visibilitychange");

    // Wait long enough for any queued sequential poll (again = true) to fire if present.
    await new Promise((r) => setTimeout(r, 80));

    assert.equal(
      paths.filter((p) => p === "/sessions").length,
      1,
      "one tab focus should issue /sessions once instead of twice",
    );
    assert.equal(
      paths.filter((p) => p.split("?")[0] === "/sessions/runner-1/hub-1")
        .length,
      0,
      "healthy SSE streams should skip /sessions/:runner/:hub on tab focus",
    );
  } finally {
    mounted.unmount();
  }
});

test("tab focus issues one /sessions and one /sessions/:runner/:hub when reviveContentStreams revives a stream", async (t) => {
  const { fakeDoc } = stubGlobals(t);
  let streamAttempts = 0;

  globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    streamAttempts += 1;
    // Fail initial stream opens so handles park in reconnect backoff,
    // causing reviveContentStreams({ force: false }) to return true on tab focus.
    if (streamAttempts <= 3) {
      throw new Error("network down");
    }
    return createSseResponse("retry: 1000\n: cursor 1\n\n", init);
  }) as typeof fetch;

  const { paths, requestWithIdentity } = createMockRequest(15);
  const mounted = mountHook(() =>
    useRemoteSync({
      requestWithIdentity,
      selected: "runner-1/hub-1",
      setSelected: () => {},
      panelConfig: {
        gatewayBase: "http://127.0.0.1:49992",
        userId: "user-1",
      },
      settingsOpen: false,
      launchRunner: "",
    }),
  );

  try {
    // Wait for initial mount polls and failed SSE attempts to park in backoff.
    await new Promise((r) => setTimeout(r, 80));

    paths.length = 0;

    fakeDoc.hidden = true;
    fakeDoc.visibilityState = "hidden";
    fakeDoc.dispatch("visibilitychange");

    fakeDoc.hidden = false;
    fakeDoc.visibilityState = "visible";
    fakeDoc.dispatch("visibilitychange");

    await new Promise((r) => setTimeout(r, 80));

    assert.equal(
      paths.filter((p) => p === "/sessions").length,
      1,
      "one tab focus should issue /sessions once",
    );
    assert.equal(
      paths.filter((p) => p.split("?")[0] === "/sessions/runner-1/hub-1")
        .length,
      1,
      "revived SSE stream should issue /sessions/:runner/:hub once",
    );
  } finally {
    mounted.unmount();
  }
});

test("stale existing SSE stream (hasConnectedOnce) -> 21s silence -> tab focus issues one /sessions and one detail even when reconnect onChange([]) fires in-flight", async (t) => {
  const { fakeDoc } = stubGlobals(t);
  const originalNow = Date.now;
  let fakeNow = 10_000;
  Date.now = () => fakeNow;
  t.after(() => {
    Date.now = originalNow;
  });

  let streamConnects = 0;

  globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    streamConnects += 1;
    return createSseResponse("retry: 1000\n: cursor 1\n\n", init);
  }) as typeof fetch;

  // HTTP polls take 30ms so the immediate SSE reconnect emits onChange([]) while polls are inFlight.
  const { paths, requestWithIdentity } = createMockRequest(30);
  const mounted = mountHook(() =>
    useRemoteSync({
      requestWithIdentity,
      selected: "runner-1/hub-1",
      setSelected: () => {},
      panelConfig: {
        gatewayBase: "http://127.0.0.1:49993",
        userId: "user-1",
      },
      settingsOpen: false,
      launchRunner: "",
    }),
  );

  try {
    await new Promise((r) => setTimeout(r, 90));
    assert.equal(streamConnects, 1, "initial SSE stream should be connected");

    paths.length = 0;
    // Advance clock past DEFAULT_FOREGROUND_STALE_MS (20s) without SSE traffic.
    fakeNow += 21_000;

    fakeDoc.hidden = true;
    fakeDoc.visibilityState = "hidden";
    fakeDoc.dispatch("visibilitychange");

    fakeDoc.hidden = false;
    fakeDoc.visibilityState = "visible";
    fakeDoc.dispatch("visibilitychange");

    // Wait long enough for both the initial wake poll and any queued `again = true` poll.
    await new Promise((r) => setTimeout(r, 120));

    assert.equal(
      streamConnects,
      2,
      "stale SSE stream should reconnect once on tab focus",
    );
    assert.equal(
      paths.filter((p) => p === "/sessions").length,
      1,
      "stale SSE reconnect should issue /sessions once instead of twice",
    );
    assert.equal(
      paths.filter((p) => p.split("?")[0] === "/sessions/runner-1/hub-1")
        .length,
      1,
      "stale SSE reconnect should issue /sessions/:runner/:hub once instead of twice",
    );
  } finally {
    mounted.unmount();
  }
});

test("stale existing SSE stream deduplicates compensating onChange([]) when wake HTTP polls finish before SSE reconnects", async (t) => {
  const { fakeDoc } = stubGlobals(t);
  const originalNow = Date.now;
  let fakeNow = 20_000;
  Date.now = () => fakeNow;
  t.after(() => {
    Date.now = originalNow;
  });

  let streamConnects = 0;

  globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    streamConnects += 1;
    // Delay the second SSE handshake so wake HTTP polls finish first.
    if (streamConnects === 2) {
      await new Promise((r) => setTimeout(r, 35));
    }
    return createSseResponse("retry: 1000\n: cursor 1\n\n", init);
  }) as typeof fetch;

  const { paths, requestWithIdentity } = createMockRequest(5);
  const mounted = mountHook(() =>
    useRemoteSync({
      requestWithIdentity,
      selected: "runner-1/hub-1",
      setSelected: () => {},
      panelConfig: {
        gatewayBase: "http://127.0.0.1:49994",
        userId: "user-1",
      },
      settingsOpen: false,
      launchRunner: "",
    }),
  );

  try {
    await new Promise((r) => setTimeout(r, 60));
    assert.equal(streamConnects, 1);

    paths.length = 0;
    fakeNow += 21_000;

    fakeDoc.hidden = true;
    fakeDoc.visibilityState = "hidden";
    fakeDoc.dispatch("visibilitychange");

    fakeDoc.hidden = false;
    fakeDoc.visibilityState = "visible";
    fakeDoc.dispatch("visibilitychange");

    await new Promise((r) => setTimeout(r, 100));

    assert.equal(streamConnects, 2);
    assert.equal(
      paths.filter((p) => p === "/sessions").length,
      1,
      "delayed SSE reconnect should not trigger a second /sessions poll",
    );
    assert.equal(
      paths.filter((p) => p.split("?")[0] === "/sessions/runner-1/hub-1")
        .length,
      1,
      "delayed SSE reconnect should not trigger a second /sessions/:runner/:hub poll",
    );
  } finally {
    mounted.unmount();
  }
});

test("stale tab focus preserves immediate HTTP fallback when SSE reconnect fails and retries if wake HTTP poll fails", async (t) => {
  const { fakeDoc } = stubGlobals(t);
  const originalNow = Date.now;
  let fakeNow = 30_000;
  Date.now = () => fakeNow;
  t.after(() => {
    Date.now = originalNow;
  });

  let streamConnects = 0;
  let failNextStream = false;

  globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    streamConnects += 1;
    if (failNextStream) {
      failNextStream = false;
      throw new Error("sse temporarily unavailable");
    }
    return createSseResponse("retry: 1000\n: cursor 1\n\n", init);
  }) as typeof fetch;

  const { paths, requestWithIdentity: baseRequest } = createMockRequest(25);
  let failNextSessionsOnce = false;
  const requestWithIdentity: RemoteRequest = async <T>(
    path: string,
    body?: unknown,
    timeoutMs?: number,
    method?: string,
    signal?: AbortSignal,
  ) => {
    if (path === "/sessions" && failNextSessionsOnce) {
      failNextSessionsOnce = false;
      paths.push(path);
      await new Promise((r) => setTimeout(r, 25));
      throw new Error("transient network error");
    }
    return baseRequest<T>(path, body, timeoutMs, method, signal);
  };

  const mounted = mountHook(() =>
    useRemoteSync({
      requestWithIdentity,
      selected: "runner-1/hub-1",
      setSelected: () => {},
      panelConfig: {
        gatewayBase: "http://127.0.0.1:49995",
        userId: "user-1",
      },
      settingsOpen: false,
      launchRunner: "",
    }),
  );

  try {
    await new Promise((r) => setTimeout(r, 80));
    assert.equal(streamConnects, 1);

    // 1. SSE reconnect fails on wake -> immediate HTTP fallback still fires once.
    paths.length = 0;
    failNextStream = true;
    fakeNow += 21_000;

    fakeDoc.hidden = true;
    fakeDoc.visibilityState = "hidden";
    fakeDoc.dispatch("visibilitychange");

    fakeDoc.hidden = false;
    fakeDoc.visibilityState = "visible";
    fakeDoc.dispatch("visibilitychange");

    await new Promise((r) => setTimeout(r, 80));

    assert.equal(streamConnects, 2);
    assert.equal(
      paths.filter((p) => p === "/sessions").length,
      1,
      "immediate HTTP fallback should still fetch /sessions when SSE reconnect fails",
    );
    assert.equal(
      paths.filter((p) => p.split("?")[0] === "/sessions/runner-1/hub-1")
        .length,
      1,
      "immediate HTTP fallback should still fetch /sessions/:runner/:hub when SSE reconnect fails",
    );

    // 2. Wake HTTP /sessions fails while SSE reconnect succeeds -> retries /sessions once.
    paths.length = 0;
    failNextSessionsOnce = true;
    fakeNow += 21_000;

    fakeDoc.hidden = true;
    fakeDoc.visibilityState = "hidden";
    fakeDoc.dispatch("visibilitychange");

    fakeDoc.hidden = false;
    fakeDoc.visibilityState = "visible";
    fakeDoc.dispatch("visibilitychange");

    await new Promise((r) => setTimeout(r, 100));

    assert.equal(
      paths.filter((p) => p === "/sessions").length,
      2,
      "failed wake /sessions poll should retry once SSE reconnect succeeds",
    );
    assert.equal(
      paths.filter((p) => p.split("?")[0] === "/sessions/runner-1/hub-1")
        .length,
      1,
      "succeeded wake detail poll should still deduplicate reconnect onChange([])",
    );
  } finally {
    mounted.unmount();
  }
});

test("empty-history account (cursor=0) retains compensating /sessions reconcile when first event lands in HTTP/SSE reconnect gap", async (t) => {
  const { fakeDoc } = stubGlobals(t);
  const originalNow = Date.now;
  let fakeNow = 40_000;
  Date.now = () => fakeNow;
  t.after(() => {
    Date.now = originalNow;
  });

  // Server state following services/api/src/remote-stream-helpers.ts cursor contract:
  // when ?after= is omitted, SSE starts at latestCursor without replaying prior events.
  let serverCursor = 0;
  let serverSessions: RemoteSnapshot["sessions"] = [];
  const streamUrls: string[] = [];
  const paths: string[] = [];
  let wakeSessionsDone = false;

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    streamUrls.push(url);
    // Delay the second SSE handshake until after the wake HTTP /sessions returns cursor=0
    // and the first session event (cursor=1) has landed on the server.
    if (streamUrls.length === 2) {
      await new Promise((r) => setTimeout(r, 40));
    }
    const parsed = new URL(url);
    const afterParam = parsed.searchParams.get("after");
    const startCursor =
      afterParam === null
        ? serverCursor
        : Math.min(Number(afterParam), serverCursor);
    return createSseResponse(`retry: 1000\n: cursor ${startCursor}\n\n`, init);
  }) as typeof fetch;

  const requestWithIdentity: RemoteRequest = async <T>(path: string) => {
    paths.push(path);
    await new Promise((r) => setTimeout(r, 10));
    if (path === "/sessions") {
      const response: RemoteSnapshot = {
        cursor: serverCursor,
        runners: [],
        sessions: serverSessions,
      };
      // Simulate the first session event arriving right after the wake HTTP response
      // and before the cursor=0 SSE reconnect establishes.
      if (wakeSessionsDone && serverCursor === 0) {
        serverCursor = 1;
        serverSessions = [
          {
            runner_id: "runner-1",
            provider: "codex",
            online: true,
            binding: {
              hub_session_id: "hub-first",
              provider_session_id: "prov-first",
              workspace_path: "/tmp/ws-first",
              host_generation: "gen-1",
              control_connected: true,
              execution_state: "idle",
              current_turn_id: null,
            },
          },
        ];
      }
      return response as unknown as T;
    }
    if (path === "/plugins") {
      return { plugins: [], runners: [] } as unknown as T;
    }
    throw new Error(`Unexpected request path: ${path}`);
  };

  const mounted = mountHook(() =>
    useRemoteSync({
      requestWithIdentity,
      selected: "",
      setSelected: () => {},
      panelConfig: {
        gatewayBase: "http://127.0.0.1:49996",
        userId: "user-empty",
      },
      settingsOpen: false,
      launchRunner: "",
    }),
  );

  try {
    await new Promise((r) => setTimeout(r, 60));
    assert.equal(streamUrls.length, 1);
    assert.equal(mounted.getState<RemoteSnapshot>(0).cursor, 0);

    paths.length = 0;
    wakeSessionsDone = true;
    fakeNow += 21_000;

    fakeDoc.hidden = true;
    fakeDoc.visibilityState = "hidden";
    fakeDoc.dispatch("visibilitychange");

    fakeDoc.hidden = false;
    fakeDoc.visibilityState = "visible";
    fakeDoc.dispatch("visibilitychange");

    await new Promise((r) => setTimeout(r, 120));

    assert.equal(
      streamUrls.length,
      2,
      "stale SSE stream should reconnect once",
    );
    assert.equal(
      new URL(streamUrls[1]!).searchParams.has("after"),
      false,
      "after=0 reconnect must omit the after query parameter",
    );
    assert.equal(
      paths.filter((p) => p === "/sessions").length,
      2,
      "non-replayable after=0 reconnect must retain compensating /sessions reconcile",
    );
    const finalSnapshot = mounted.getState<RemoteSnapshot>(0);
    assert.equal(
      finalSnapshot.cursor,
      1,
      "UI snapshot must converge to cursor=1 immediately without waiting for 30s fallback",
    );
    assert.equal(finalSnapshot.sessions.length, 1);
    assert.equal(
      finalSnapshot.sessions[0]?.binding.hub_session_id,
      "hub-first",
    );
  } finally {
    mounted.unmount();
  }
});
