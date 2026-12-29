import assert from "node:assert/strict";
import { describe, it } from "node:test";
import React from "react";
import { useRemoteSync } from "../src/components/remote/useRemoteSync";
import type {
  RemoteEvent,
  RemoteRequest,
  RemoteSessionDetail,
  RemoteSnapshot,
} from "@xiaoran7/agenthub-remote-core/fold";

interface EffectEntry {
  create: () => void | (() => void);
  cleanup?: (() => void) | undefined;
}

function mountHook<T>(render: () => T): {
  read: () => T;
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
  let mounted = false;

  const invokeRender = (): T => {
    let cursor = 0;
    const dispatcher = {
      useState<S>(initial: S | (() => S)) {
        const idx = cursor++;
        if (!mounted) {
          stateSlots[idx] =
            typeof initial === "function" ? (initial as () => S)() : initial;
        }
        const setState = (next: S | ((prev: S) => S)) => {
          stateSlots[idx] =
            typeof next === "function"
              ? (next as (prev: S) => S)(stateSlots[idx] as S)
              : next;
        };
        return [stateSlots[idx] as S, setState] as const;
      },
      useRef<S>(initial: S) {
        const idx = cursor++;
        if (!mounted) {
          stateSlots[idx] = { current: initial };
        }
        return stateSlots[idx] as { current: S };
      },
      useMemo<S>(factory: () => S) {
        const idx = cursor++;
        const value = factory();
        stateSlots[idx] = value;
        return value;
      },
      useEffect(create: () => void | (() => void)) {
        cursor++;
        if (!mounted) {
          effects.push({ create });
        }
      },
      useCallback<F>(fn: F) {
        cursor++;
        return fn;
      },
    };

    const prevDispatcher = internals.H;
    internals.H = dispatcher;
    try {
      return render();
    } finally {
      internals.H = prevDispatcher;
    }
  };

  invokeRender();
  mounted = true;
  for (const effect of effects) {
    const cleanup = effect.create();
    if (typeof cleanup === "function") {
      effect.cleanup = cleanup;
    }
  }

  return {
    read: () => invokeRender(),
    unmount() {
      for (const effect of effects) {
        effect.cleanup?.();
      }
    },
  };
}

function makeSnapshotEvent(cursor: number, itemCount: number): RemoteEvent {
  return {
    cursor,
    runner_id: "runner-1",
    payload: {
      type: "event",
      event: {
        kind: "history/snapshot",
        raw: {
          params: {
            items: Array.from({ length: itemCount }, (_, i) => ({
              id: `m-${i + 1}`,
              kind: i % 2 === 0 ? "user" : "assistant",
              text: `message ${i + 1}`,
            })),
          },
        },
      },
    },
  };
}

function makeDeltaEvent(cursor: number, text: string): RemoteEvent {
  return {
    cursor,
    runner_id: "runner-1",
    payload: {
      type: "event",
      event: {
        kind: "item/agentMessage/delta",
        raw: { params: { itemId: "m-1", delta: text } },
      },
    },
  };
}

function formatSseFrame(ev: RemoteEvent): string {
  const wire = {
    ...ev,
    payload: {
      ...ev.payload,
      event: ev.payload.event
        ? { ...ev.payload.event, hub_session_id: "hub-1" }
        : undefined,
    },
  };
  return `id: ${ev.cursor}\nevent: remote\ndata: ${JSON.stringify(wire)}\n\n`;
}

function makeDetail(cursor: number): RemoteSessionDetail {
  return {
    cursor,
    replay_epoch: "epoch-1",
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
}

describe("useRemoteSync same-epoch history/snapshot snapshotEpoch", () => {
  it("increments snapshotEpoch on same-epoch non-empty history/snapshot across SSE liveBatcher and incremental poll, while ignoring deltas and empty snapshots", async () => {
    const origFetch = globalThis.fetch;
    const encoder = new TextEncoder();
    const controllers: ReadableStreamDefaultController<Uint8Array>[] = [];

    globalThis.fetch = (async (_input: unknown, init?: RequestInit) => {
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controllers.push(controller);
          controller.enqueue(encoder.encode(": connected\n\n"));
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
          "x-agenthub-replay-epoch": "epoch-1",
        },
      });
    }) as typeof fetch;

    let currentDetailCursor = 10;
    const pollEventsByAfter = new Map<number, RemoteEvent[]>([
      [0, [makeSnapshotEvent(10, 100)]],
      [10, [makeDeltaEvent(11, "hi"), makeSnapshotEvent(15, 95)]],
    ]);

    const snapshot: RemoteSnapshot = {
      cursor: 10,
      runners: [],
      sessions: [],
    };
    const requestWithIdentity: RemoteRequest = async <T>(path: string) => {
      if (path === "/sessions") return snapshot as unknown as T;
      if (path.split("?")[0] === "/sessions/runner-1/hub-1") {
        return makeDetail(currentDetailCursor) as unknown as T;
      }
      if (path.startsWith("/events?")) {
        const after = Number(
          new URLSearchParams(path.split("?")[1]).get("after"),
        );
        const events = pollEventsByAfter.get(after) ?? [];
        return {
          cursor: currentDetailCursor,
          events,
          has_more: false,
        } as unknown as T;
      }
      if (path === "/plugins") {
        return { plugins: [], runners: [] } as unknown as T;
      }
      throw new Error(`Unexpected path: ${path}`);
    };

    const hook = mountHook(() =>
      useRemoteSync({
        requestWithIdentity,
        selected: "runner-1/hub-1",
        setSelected: () => {},
        panelConfig: { gatewayBase: "http://127.0.0.1:18789", userId: "u-1" },
        settingsOpen: false,
        launchRunner: "",
      }),
    );

    try {
      await new Promise((r) => setTimeout(r, 40));
      const epochAfterInitial = hook.read().snapshotEpoch;
      assert.equal(epochAfterInitial, 1);

      // 1) Same-epoch incremental poll with a new non-empty history/snapshot (cursor 15)
      currentDetailCursor = 15;
      hook.read().refreshSessionDetail.current();
      await new Promise((r) => setTimeout(r, 40));
      assert.equal(hook.read().snapshotEpoch, epochAfterInitial + 1);

      // 2) Same-epoch SSE delta-only event should NOT increment snapshotEpoch
      const deltaFrame = encoder.encode(
        formatSseFrame(makeDeltaEvent(16, "...")),
      );
      for (const ctrl of controllers) {
        try {
          ctrl.enqueue(deltaFrame);
        } catch {
          // stream closed
        }
      }
      await new Promise((r) => setTimeout(r, 50));
      assert.equal(hook.read().snapshotEpoch, epochAfterInitial + 1);

      // 3) Same-epoch SSE empty history/snapshot (items: []) should NOT increment snapshotEpoch
      const emptySnapFrame = encoder.encode(
        formatSseFrame(makeSnapshotEvent(17, 0)),
      );
      for (const ctrl of controllers) {
        try {
          ctrl.enqueue(emptySnapFrame);
        } catch {
          // stream closed
        }
      }
      await new Promise((r) => setTimeout(r, 50));
      assert.equal(hook.read().snapshotEpoch, epochAfterInitial + 1);

      // 4) Same-epoch SSE non-empty history/snapshot (cursor 18, 95 items) MUST increment snapshotEpoch
      const liveSnapFrame = encoder.encode(
        formatSseFrame(makeSnapshotEvent(18, 95)),
      );
      for (const ctrl of controllers) {
        try {
          ctrl.enqueue(liveSnapFrame);
        } catch {
          // stream closed
        }
      }
      await new Promise((r) => setTimeout(r, 50));
      assert.equal(hook.read().snapshotEpoch, epochAfterInitial + 2);
    } finally {
      hook.unmount();
      globalThis.fetch = origFetch;
    }
  });

  it("increments snapshotEpoch when a same-epoch non-empty history/snapshot arrives via preSeedEvents", async () => {
    const origFetch = globalThis.fetch;
    const encoder = new TextEncoder();
    const controllers: ReadableStreamDefaultController<Uint8Array>[] = [];

    globalThis.fetch = (async (_input: unknown, init?: RequestInit) => {
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controllers.push(controller);
          controller.enqueue(encoder.encode(": connected\n\n"));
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
          "x-agenthub-replay-epoch": "epoch-1",
        },
      });
    }) as typeof fetch;

    let releaseEvents!: () => void;
    const eventsGate = new Promise<void>((resolve) => {
      releaseEvents = resolve;
    });

    const snapshot: RemoteSnapshot = {
      cursor: 10,
      runners: [],
      sessions: [],
    };
    const requestWithIdentity: RemoteRequest = async <T>(path: string) => {
      if (path === "/sessions") return snapshot as unknown as T;
      if (path.split("?")[0] === "/sessions/runner-1/hub-1") {
        return makeDetail(10) as unknown as T;
      }
      if (path.startsWith("/events?")) {
        await eventsGate;
        return {
          cursor: 10,
          events: [makeDeltaEvent(10, "seed")],
          has_more: false,
        } as unknown as T;
      }
      if (path === "/plugins") {
        return { plugins: [], runners: [] } as unknown as T;
      }
      throw new Error(`Unexpected path: ${path}`);
    };

    const hook = mountHook(() =>
      useRemoteSync({
        requestWithIdentity,
        selected: "runner-1/hub-1",
        setSelected: () => {},
        panelConfig: { gatewayBase: "http://127.0.0.1:18789", userId: "u-1" },
        settingsOpen: false,
        launchRunner: "",
      }),
    );

    try {
      await new Promise((r) => setTimeout(r, 20));
      // Push a non-empty history/snapshot over SSE while initial poll is still in flight (buffered in preSeedEvents)
      const preSeedFrame = encoder.encode(
        formatSseFrame(makeSnapshotEvent(12, 95)),
      );
      for (const ctrl of controllers) {
        try {
          ctrl.enqueue(preSeedFrame);
        } catch {
          // stream closed
        }
      }
      await new Promise((r) => setTimeout(r, 20));
      assert.equal(hook.read().snapshotEpoch, 0);

      releaseEvents();
      await new Promise((r) => setTimeout(r, 40));
      assert.equal(hook.read().snapshotEpoch, 1);
    } finally {
      hook.unmount();
      globalThis.fetch = origFetch;
    }
  });
});
