import assert from "node:assert/strict";
import test from "node:test";
import React from "react";

import { useRemoteSync } from "../src/components/remote/useRemoteSync";
import type {
  RemoteEvent,
  RemoteRequest,
  RemoteSession,
  RemoteSessionDetail,
  RemoteSnapshot,
} from "@xiaoran7/agenthub-remote-core/fold";
import type { BoundedSessionState } from "@xiaoran7/agenthub-remote-core/transport";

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
  let currentEpoch = initialEpoch;
  let currentInitialCursor = 1;
  let connected = createDeferred<void>();

  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const parsed = new URL(String(input));
    const reqEpoch = parsed.searchParams.get("epoch");
    if (reqEpoch && reqEpoch !== currentEpoch) {
      return new Response("cursor_epoch_changed", { status: 400 });
    }
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        streamController = controller;
        controller.enqueue(
          encoder.encode(`retry: 1000\n: cursor ${currentInitialCursor}\n\n`),
        );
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
        "x-agenthub-replay-epoch": currentEpoch,
      },
    });
  }) as typeof fetch;

  const pushRemoteFrame = (cursor: number, data: unknown) => {
    assert.ok(streamController, "SSE stream must be connected before pushing");
    const chunk = `id: ${cursor}\nevent: remote\ndata: ${JSON.stringify(data)}\n\n`;
    streamController.enqueue(encoder.encode(chunk));
  };

  const rotateEpoch = async (newEpoch: string, initialCursor: number) => {
    currentEpoch = newEpoch;
    currentInitialCursor = initialCursor;
    connected = createDeferred<void>();
    const prev = streamController;
    streamController = null;
    prev?.close();
    await connected.promise;
  };

  return {
    fetchImpl,
    waitConnected: () => connected.promise,
    pushRemoteFrame,
    rotateEpoch,
  };
}

function makeBinding(
  hub: string,
  hostGeneration: string,
  executionState: RemoteBinding["execution_state"] = "idle",
): RemoteBinding {
  return {
    hub_session_id: hub,
    provider_session_id: `prov-${hub}`,
    workspace_path: "/tmp/ws-epoch",
    host_generation: hostGeneration,
    control_connected: true,
    execution_state: executionState,
    current_turn_id: null,
  };
}

function makeDeltaEvent(
  runnerId: string,
  hub: string,
  cursor: number,
  text: string,
  binding?: RemoteBinding,
): RemoteEvent {
  return {
    cursor,
    runner_id: runnerId,
    payload: {
      type: "event",
      event: {
        hub_session_id: hub,
        kind: "item/agentMessage/delta",
        text,
        ...(binding ? { binding } : {}),
      },
    },
  } as RemoteEvent;
}

function extractEventTexts(events: RemoteEvent[]): string[] {
  return events.map((ev) => {
    const payload = ev.payload as { event?: { text?: string } };
    return payload.event?.text ?? "";
  });
}

async function flushAsync(ms = 25) {
  await new Promise((r) => setTimeout(r, ms));
}

test("409 cursor_epoch_changed isolates in-flight stale SSE (cursor=500) and renders subsequent epoch-2 SSE (cursor=11) with 0 extra HTTP polls", async (t) => {
  stubGlobals(t);
  const sse = createControllableSseStream("epoch-1");
  globalThis.fetch = sse.fetchImpl;

  const runnerId = "runner-1";
  const hub = "hub-a";
  const sKey = `${runnerId}/${hub}`;
  const paths: string[] = [];

  let phase: "epoch1" | "trigger409" | "epoch2" = "epoch1";
  const epoch2EventsStarted = createDeferred<void>();
  const releaseEpoch2Events = createDeferred<void>();

  const bindingEpoch1 = makeBinding(hub, "gen-1", "idle");
  const bindingEpoch2 = makeBinding(hub, "gen-2", "idle");
  const staleBinding = makeBinding(hub, "gen-stale", "running");

  const requestWithIdentity: RemoteRequest = async <T>(path: string) => {
    paths.push(path);
    if (path === "/sessions") {
      const snap: RemoteSnapshot = {
        cursor: phase === "epoch2" ? 10 : 100,
        runners: [],
        sessions: [
          {
            runner_id: runnerId,
            provider: "codex",
            online: true,
            binding: phase === "epoch2" ? bindingEpoch2 : bindingEpoch1,
          },
        ],
      };
      return snap as unknown as T;
    }
    if (path.split("?")[0] === `/sessions/${runnerId}/${hub}`) {
      const detail: RemoteSessionDetail =
        phase === "epoch1"
          ? {
              cursor: 100,
              replay_epoch: "epoch-1",
              provider: "codex",
              binding: bindingEpoch1,
              commands: [],
            }
          : phase === "trigger409"
            ? {
                cursor: 101,
                replay_epoch: "epoch-1",
                provider: "codex",
                binding: bindingEpoch1,
                commands: [],
              }
            : {
                cursor: 10,
                replay_epoch: "epoch-2",
                provider: "codex",
                binding: bindingEpoch2,
                commands: [],
              };
      return detail as unknown as T;
    }
    if (path.startsWith("/events?")) {
      const parsed = new URL(`http://127.0.0.1${path}`);
      const after = Number(parsed.searchParams.get("after") ?? "0");
      const epoch = parsed.searchParams.get("epoch");
      if (phase === "epoch1") {
        return {
          events: [makeDeltaEvent(runnerId, hub, 100, "OLD_EPOCH_USER")],
          has_more: false,
        } as unknown as T;
      }
      if (phase === "trigger409") {
        phase = "epoch2";
        throw new Error("cursor_epoch_changed");
      }
      assert.equal(epoch, "epoch-2");
      assert.equal(after, 0);
      epoch2EventsStarted.resolve();
      await releaseEpoch2Events.promise;
      return {
        events: [makeDeltaEvent(runnerId, hub, 10, "NEW_EPOCH_ASSISTANT")],
        has_more: false,
      } as unknown as T;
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
        gatewayBase: "http://127.0.0.1:49981",
        userId: "user-epoch-1",
      },
      settingsOpen: false,
      launchRunner: "",
    }),
  );

  try {
    await sse.waitConnected();
    await flushAsync(40);

    const initialEvents =
      mounted.getState<BoundedSessionState<RemoteEvent[]>>(2).byKey[sKey] ?? [];
    assert.deepEqual(extractEventTexts(initialEvents), ["OLD_EPOCH_USER"]);

    // Trigger 409 cursor_epoch_changed via a receipt SSE frame.
    phase = "trigger409";
    sse.pushRemoteFrame(101, {
      cursor: 101,
      runner_id: runnerId,
      payload: {
        type: "receipt",
        receipt: {
          hub_session_id: hub,
          client_cmd_id: "cmd-trigger",
          ok: true,
        },
      },
    });

    // Wait until the recovery poll is in-flight fetching epoch-2 events.
    await epoch2EventsStarted.promise;

    // Inject a stale old-epoch SSE frame (cursor=500) with a stale binding during epochRecovering.
    sse.pushRemoteFrame(500, {
      cursor: 500,
      runner_id: runnerId,
      payload: {
        type: "event",
        event: {
          hub_session_id: hub,
          kind: "item/agentMessage/delta",
          text: "STALE_OLD_EPOCH_EVENT_CURSOR_500",
          binding: staleBinding,
        },
      },
    });
    await flushAsync(15);

    // Stale binding must not have overwritten the snapshot during epochRecovering.
    const midSnapshot = mounted.getState<RemoteSnapshot>(0);
    assert.notEqual(
      midSnapshot.sessions[0]?.binding.host_generation,
      "gen-stale",
      "stale SSE binding must be dropped during epochRecovering",
    );

    // Old-epoch SSE closes and reconnects on epoch-2 (cursor=10), then recovery finishes.
    await sse.rotateEpoch("epoch-2", 10);
    releaseEpoch2Events.resolve();
    await flushAsync(50);

    const recoveredEvents =
      mounted.getState<BoundedSessionState<RemoteEvent[]>>(2).byKey[sKey] ?? [];
    assert.deepEqual(
      extractEventTexts(recoveredEvents),
      ["NEW_EPOCH_ASSISTANT"],
      "stale cursor=500 SSE frame must not be merged into epoch-2 timeline",
    );

    // Now push a valid epoch-2 live SSE delta (cursor=11) and verify 0 extra HTTP polls.
    paths.length = 0;
    sse.pushRemoteFrame(11, {
      cursor: 11,
      runner_id: runnerId,
      payload: {
        type: "event",
        event: {
          hub_session_id: hub,
          kind: "item/agentMessage/delta",
          text: "NEW_EPOCH_LIVE_CURSOR_11",
        },
      },
    });
    await flushAsync(40);

    const liveEvents =
      mounted.getState<BoundedSessionState<RemoteEvent[]>>(2).byKey[sKey] ?? [];
    assert.deepEqual(extractEventTexts(liveEvents), [
      "NEW_EPOCH_ASSISTANT",
      "NEW_EPOCH_LIVE_CURSOR_11",
    ]);
    assert.equal(
      paths.length,
      0,
      `valid epoch-2 cursor=11 SSE should render via liveBatcher with 0 extra HTTP polls, got: ${JSON.stringify(paths)}`,
    );
  } finally {
    mounted.unmount();
  }
});

test("replay_epoch change / cursor rewind clears preSeedEvents, drops stale SSE, and reconciles valid new-epoch SSE via coalesced poll", async (t) => {
  stubGlobals(t);
  const sse = createControllableSseStream("epoch-1");
  globalThis.fetch = sse.fetchImpl;

  const runnerId = "runner-1";
  const hub = "hub-b";
  const sKey = `${runnerId}/${hub}`;
  const paths: string[] = [];

  let phase: "epoch1" | "epoch2_initial" | "epoch2_after_live" = "epoch1";
  const epoch2FetchStarted = createDeferred<void>();
  const releaseEpoch2Fetch = createDeferred<void>();

  const bindingEpoch1 = makeBinding(hub, "gen-1", "idle");
  const bindingEpoch2 = makeBinding(hub, "gen-2", "idle");

  const requestWithIdentity: RemoteRequest = async <T>(path: string) => {
    paths.push(path);
    if (path === "/sessions") {
      return {
        cursor: phase === "epoch1" ? 100 : 11,
        runners: [],
        sessions: [
          {
            runner_id: runnerId,
            provider: "codex",
            online: true,
            binding: phase === "epoch1" ? bindingEpoch1 : bindingEpoch2,
          },
        ],
      } as unknown as T;
    }
    if (path.split("?")[0] === `/sessions/${runnerId}/${hub}`) {
      if (phase === "epoch1") {
        return {
          cursor: 100,
          replay_epoch: "epoch-1",
          provider: "codex",
          binding: bindingEpoch1,
          commands: [],
        } as unknown as T;
      }
      if (phase === "epoch2_initial") {
        return {
          cursor: 10,
          replay_epoch: "epoch-2",
          provider: "codex",
          binding: bindingEpoch2,
          commands: [],
        } as unknown as T;
      }
      return {
        cursor: 11,
        replay_epoch: "epoch-2",
        provider: "codex",
        binding: bindingEpoch2,
        commands: [],
      } as unknown as T;
    }
    if (path.startsWith("/events?")) {
      const parsed = new URL(`http://127.0.0.1${path}`);
      const after = Number(parsed.searchParams.get("after") ?? "0");
      if (phase === "epoch1") {
        return {
          events: [makeDeltaEvent(runnerId, hub, 100, "OLD_EPOCH_EVENT")],
          has_more: false,
        } as unknown as T;
      }
      if (after === 0) {
        epoch2FetchStarted.resolve();
        await releaseEpoch2Fetch.promise;
        return {
          events: [makeDeltaEvent(runnerId, hub, 10, "NEW_EPOCH_BASE_10")],
          has_more: false,
        } as unknown as T;
      }
      if (after === 10) {
        return {
          events: [makeDeltaEvent(runnerId, hub, 11, "NEW_EPOCH_IN_FLIGHT_11")],
          has_more: false,
        } as unknown as T;
      }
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
        userId: "user-epoch-2",
      },
      settingsOpen: false,
      launchRunner: "",
    }),
  );

  try {
    await sse.waitConnected();
    await flushAsync(40);

    // Server switches to epoch-2 (cursor rewound from 100 to 10) without 409.
    phase = "epoch2_initial";
    mounted.result.refreshSessionDetail.current();
    await epoch2FetchStarted.promise;

    // While epoch-2 initial fetch is in-flight:
    // 1. Stale epoch-1 frame (cursor=500) arrives.
    sse.pushRemoteFrame(500, {
      cursor: 500,
      runner_id: runnerId,
      payload: {
        type: "event",
        event: {
          hub_session_id: hub,
          kind: "item/agentMessage/delta",
          text: "STALE_EPOCH1_500",
        },
      },
    });
    // 2. Valid epoch-2 frame (cursor=11) also lands on the server & SSE during recovery.
    phase = "epoch2_after_live";
    sse.pushRemoteFrame(11, {
      cursor: 11,
      runner_id: runnerId,
      payload: {
        type: "event",
        event: {
          hub_session_id: hub,
          kind: "item/agentMessage/delta",
          text: "NEW_EPOCH_IN_FLIGHT_11",
        },
      },
    });
    await flushAsync(15);

    releaseEpoch2Fetch.resolve();
    await flushAsync(60);

    const events =
      mounted.getState<BoundedSessionState<RemoteEvent[]>>(2).byKey[sKey] ?? [];
    assert.deepEqual(
      extractEventTexts(events),
      ["NEW_EPOCH_BASE_10", "NEW_EPOCH_IN_FLIGHT_11"],
      "stale cursor=500 must be dropped while valid in-flight cursor=11 is reconciled via coalesced follow-up poll",
    );

    // Subsequent valid epoch-2 live SSE (cursor=12) must render via liveBatcher with 0 extra HTTP polls.
    paths.length = 0;
    sse.pushRemoteFrame(12, {
      cursor: 12,
      runner_id: runnerId,
      payload: {
        type: "event",
        event: {
          hub_session_id: hub,
          kind: "item/agentMessage/delta",
          text: "NEW_EPOCH_LIVE_12",
        },
      },
    });
    await flushAsync(40);

    const finalEvents =
      mounted.getState<BoundedSessionState<RemoteEvent[]>>(2).byKey[sKey] ?? [];
    assert.deepEqual(extractEventTexts(finalEvents), [
      "NEW_EPOCH_BASE_10",
      "NEW_EPOCH_IN_FLIGHT_11",
      "NEW_EPOCH_LIVE_12",
    ]);
    assert.equal(paths.length, 0);
  } finally {
    mounted.unmount();
  }
});

test("initial cold-start (!seeded) pre-buffering still merges same-epoch SSE events arriving before first poll finishes", async (t) => {
  stubGlobals(t);
  const sse = createControllableSseStream("epoch-1");
  globalThis.fetch = sse.fetchImpl;

  const runnerId = "runner-1";
  const hub = "hub-cold";
  const sKey = `${runnerId}/${hub}`;
  const firstEventsStarted = createDeferred<void>();
  const releaseFirstEvents = createDeferred<void>();
  const binding = makeBinding(hub, "gen-1", "idle");

  const requestWithIdentity: RemoteRequest = async <T>(path: string) => {
    if (path === "/sessions") {
      return {
        cursor: 5,
        runners: [],
        sessions: [
          { runner_id: runnerId, provider: "codex", online: true, binding },
        ],
      } as unknown as T;
    }
    if (path.split("?")[0] === `/sessions/${runnerId}/${hub}`) {
      return {
        cursor: 5,
        replay_epoch: "epoch-1",
        provider: "codex",
        binding,
        commands: [],
      } as unknown as T;
    }
    if (path.startsWith("/events?")) {
      firstEventsStarted.resolve();
      await releaseFirstEvents.promise;
      return {
        events: [makeDeltaEvent(runnerId, hub, 5, "COLD_START_HTTP_5")],
        has_more: false,
      } as unknown as T;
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
        userId: "user-cold",
      },
      settingsOpen: false,
      launchRunner: "",
    }),
  );

  try {
    await sse.waitConnected();
    await firstEventsStarted.promise;

    // Push a same-epoch live SSE delta before initial cold-start poll finishes.
    sse.pushRemoteFrame(6, {
      cursor: 6,
      runner_id: runnerId,
      payload: {
        type: "event",
        event: {
          hub_session_id: hub,
          kind: "item/agentMessage/delta",
          text: "COLD_START_SSE_6",
        },
      },
    });
    await flushAsync(15);

    releaseFirstEvents.resolve();
    await flushAsync(40);

    const events =
      mounted.getState<BoundedSessionState<RemoteEvent[]>>(2).byKey[sKey] ?? [];
    assert.deepEqual(extractEventTexts(events), [
      "COLD_START_HTTP_5",
      "COLD_START_SSE_6",
    ]);
  } finally {
    mounted.unmount();
  }
});
