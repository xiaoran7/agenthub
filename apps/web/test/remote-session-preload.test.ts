import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  SESSION_PRELOAD_LIMIT,
  runRecentSessionPreloadBatch,
  scheduleBackgroundTask,
  selectRecentPreloadSessions,
  type PreloadFreshnessEntry,
  type PreloadedWebSessionResult,
  type SessionCursorMeta,
} from "@xiaoran7/agenthub-remote-core/cache";
import type {
  DiscoveryCandidate,
  RemoteEvent,
  RemoteRequest,
  RemoteSession,
  RemoteSessionDetail,
} from "@xiaoran7/agenthub-remote-core/fold";

function makeSession(
  runnerId: string,
  hubId: string,
  providerSessionId: string,
  overrides: Partial<RemoteSession["binding"]> = {},
  online = true,
): RemoteSession {
  return {
    runner_id: runnerId,
    online,
    binding: {
      hub_session_id: hubId,
      provider_session_id: providerSessionId,
      workspace_path: "/work/demo",
      host_generation: "gen-1",
      control_connected: true,
      execution_state: "idle",
      current_turn_id: null,
      ...overrides,
    },
  };
}

function makeEvent(cursor: number, text: string): RemoteEvent {
  return {
    cursor,
    runner_id: "r1",
    payload: {
      type: "event",
      event: {
        kind: "item/completed",
        raw: {
          params: {
            item: { id: `m-${cursor}`, type: "agentMessage", text },
          },
        },
      },
    },
  };
}

describe("selectRecentPreloadSessions", () => {
  it("picks the 10 most recently active sessions sorted descending by timestamp", () => {
    const sessions: RemoteSession[] = [];
    const discovered = new Map<string, DiscoveryCandidate>();
    for (let i = 1; i <= 15; i++) {
      const hub = `hub-${String(i).padStart(2, "0")}`;
      const prov = `prov-${i}`;
      sessions.push(makeSession("r1", hub, prov));
      discovered.set(`r1/${prov}`, {
        provider_session_id: prov,
        workspace_path: "/work/demo",
        title: `Title ${prov}`,
        last_activity_at_ms: i * 1000,
      });
    }
    const picked = selectRecentPreloadSessions(
      sessions,
      discovered,
      SESSION_PRELOAD_LIMIT,
      50_000,
    );
    assert.equal(picked.length, 10);
    assert.deepEqual(
      picked.map((s) => s.binding.hub_session_id),
      [
        "hub-15",
        "hub-14",
        "hub-13",
        "hub-12",
        "hub-11",
        "hub-10",
        "hub-09",
        "hub-08",
        "hub-07",
        "hub-06",
      ],
    );
  });

  it("boosts live running/waiting sessions ahead of stale discovery timestamps", () => {
    const sessions: RemoteSession[] = [];
    const discovered = new Map<string, DiscoveryCandidate>();
    for (let i = 1; i <= 12; i++) {
      const hub = `hub-${i}`;
      const prov = `prov-${i}`;
      sessions.push(
        makeSession("r1", hub, prov, {
          execution_state: i === 1 ? "running" : "idle",
        }),
      );
      discovered.set(`r1/${prov}`, {
        provider_session_id: prov,
        workspace_path: "/work/demo",
        title: `Title ${prov}`,
        last_activity_at_ms: i * 1000,
      });
    }
    const picked = selectRecentPreloadSessions(
      sessions,
      discovered,
      10,
      90_000,
    );
    assert.equal(picked[0]?.binding.hub_session_id, "hub-1");
  });
});

describe("runRecentSessionPreloadBatch", () => {
  it("uses low fetch priority, bounds concurrency to 2, skips selected, and reuses fresh cache", async () => {
    const sessions = [1, 2, 3, 4].map((i) =>
      makeSession("r1", `hub-${i}`, `prov-${i}`),
    );
    const discovered = new Map<string, DiscoveryCandidate>(
      [1, 2, 3, 4].map((i) => [
        `r1/prov-${i}`,
        {
          provider_session_id: `prov-${i}`,
          workspace_path: "/work/demo",
          title: `Title ${i}`,
          last_activity_at_ms: i * 1000,
        },
      ]),
    );
    const priorities: Array<string | undefined> = [];
    const requestedPaths: string[] = [];
    let activeRequests = 0;
    let maxConcurrency = 0;

    const requestWithIdentity: RemoteRequest = async <T>(
      path: string,
      _body?: unknown,
      _timeoutMs?: number,
      _userId?: string,
      _signal?: AbortSignal,
      priority?: "high" | "low" | "auto",
    ): Promise<T> => {
      priorities.push(priority);
      requestedPaths.push(path);
      activeRequests += 1;
      maxConcurrency = Math.max(maxConcurrency, activeRequests);
      await new Promise((r) => setTimeout(r, 10));
      activeRequests -= 1;
      if (path.startsWith("/sessions/")) {
        const hub = path.split("?")[0]!.split("/").pop()!;
        const detail: RemoteSessionDetail = {
          binding:
            sessions.find((s) => s.binding.hub_session_id === hub)?.binding ??
            null,
          cursor: 10,
          replay_epoch: "ep-1",
          resume: { transcript: null, approvals: null },
          commands: [],
        };
        return detail as T;
      }
      const hub = new URL(`http://local${path}`).searchParams.get("hub")!;
      return { events: [makeEvent(10, `msg-${hub}`)] } as T;
    };

    const eventsByKey = new Map<string, RemoteEvent[]>();
    const metaByKey = new Map<string, SessionCursorMeta>();
    const freshness = new Map<string, PreloadFreshnessEntry>();
    const inFlight = new Set<string>();
    const loaded: PreloadedWebSessionResult[] = [];
    const ac = new AbortController();

    const firstCount = await runRecentSessionPreloadBatch({
      sessions,
      discovered,
      requestWithIdentity,
      getSelectedKey: () => "r1/hub-4",
      getExistingEvents: (k) => eventsByKey.get(k),
      getExistingCursorMeta: (k) => metaByKey.get(k),
      freshness,
      inFlight,
      onLoaded: (res) => {
        eventsByKey.set(res.sessionKey, res.events);
        metaByKey.set(res.sessionKey, res.cursorMeta);
        loaded.push(res);
      },
      signal: ac.signal,
      now: () => 10_000,
    });

    assert.equal(firstCount, 3);
    assert.ok(
      maxConcurrency <= 2,
      `expected <=2 concurrent fetches, got ${maxConcurrency}`,
    );
    assert.ok(priorities.every((p) => p === "low"));
    assert.ok(!loaded.some((r) => r.sessionKey === "r1/hub-4"));
    assert.equal(eventsByKey.get("r1/hub-3")?.length, 1);

    // Second pass within TTL with unchanged fingerprints skips all network calls
    const beforeCalls = requestedPaths.length;
    const secondCount = await runRecentSessionPreloadBatch({
      sessions,
      discovered,
      requestWithIdentity,
      getSelectedKey: () => "r1/hub-4",
      getExistingEvents: (k) => eventsByKey.get(k),
      getExistingCursorMeta: (k) => metaByKey.get(k),
      freshness,
      inFlight,
      onLoaded: () => {},
      signal: ac.signal,
      now: () => 20_000,
    });
    assert.equal(secondCount, 0);
    assert.equal(requestedPaths.length, beforeCalls);
  });

  it("incrementally fetches only events after cached cursor when session advances", async () => {
    const s1 = makeSession("r1", "hub-1", "prov-1", {
      execution_state: "running",
      current_turn_id: "t-2",
    });
    const discovered = new Map<string, DiscoveryCandidate>([
      [
        "r1/prov-1",
        {
          provider_session_id: "prov-1",
          workspace_path: "/work/demo",
          title: "Title 1",
          last_activity_at_ms: 20_000,
        },
      ],
    ]);
    const eventsByKey = new Map<string, RemoteEvent[]>([
      ["r1/hub-1", [makeEvent(10, "old")]],
    ]);
    const metaByKey = new Map<string, SessionCursorMeta>([
      [
        "r1/hub-1",
        { cursor: 10, lastPolledGlobalCursor: 10, replayEpoch: "ep-1" },
      ],
    ]);
    const freshness = new Map<string, PreloadFreshnessEntry>([
      ["r1/hub-1", { fetchedAt: 10_000, fingerprint: "idle||gen-1|1|10000" }],
    ]);
    const seenAfter: string[] = [];

    const requestWithIdentity: RemoteRequest = async <T>(
      path: string,
    ): Promise<T> => {
      if (path.startsWith("/sessions/")) {
        return {
          binding: s1.binding,
          cursor: 15,
          replay_epoch: "ep-1",
          resume: { transcript: null, approvals: null },
          commands: [],
        } as T;
      }
      seenAfter.push(
        new URL(`http://local${path}`).searchParams.get("after") ?? "",
      );
      return { events: [makeEvent(15, "new")] } as T;
    };

    const count = await runRecentSessionPreloadBatch({
      sessions: [s1],
      discovered,
      requestWithIdentity,
      getSelectedKey: () => "",
      getExistingEvents: (k) => eventsByKey.get(k),
      getExistingCursorMeta: (k) => metaByKey.get(k),
      freshness,
      inFlight: new Set(),
      onLoaded: (res) => {
        eventsByKey.set(res.sessionKey, res.events);
        metaByKey.set(res.sessionKey, res.cursorMeta);
      },
      signal: new AbortController().signal,
      now: () => 15_000,
    });

    assert.equal(count, 1);
    assert.deepEqual(seenAfter, ["10"]);
    assert.equal(eventsByKey.get("r1/hub-1")?.length, 2);
    assert.equal(metaByKey.get("r1/hub-1")?.cursor, 15);
  });

  it("stops batch immediately on authentication_required", async () => {
    const sessions = [1, 2, 3].map((i) =>
      makeSession("r1", `hub-${i}`, `prov-${i}`),
    );
    const discovered = new Map<string, DiscoveryCandidate>();
    let calls = 0;
    const requestWithIdentity: RemoteRequest = async () => {
      calls += 1;
      throw new Error("authentication_required");
    };
    const count = await runRecentSessionPreloadBatch({
      sessions,
      discovered,
      requestWithIdentity,
      getSelectedKey: () => "",
      getExistingEvents: () => undefined,
      getExistingCursorMeta: () => undefined,
      freshness: new Map(),
      inFlight: new Set(),
      onLoaded: () => {},
      signal: new AbortController().signal,
      concurrency: 1,
    });
    assert.equal(count, 0);
    assert.equal(calls, 1);
  });

  it("completes preload in 1 HTTP request when detail embeds events with events_has_more=false", async () => {
    const s1 = makeSession("r1", "hub-1", "prov-1");
    const discovered = new Map<string, DiscoveryCandidate>([
      [
        "r1/prov-1",
        {
          provider_session_id: "prov-1",
          workspace_path: "/work/demo",
          title: "Title 1",
          last_activity_at_ms: 20_000,
        },
      ],
    ]);
    const requestedPaths: string[] = [];
    const requestWithIdentity: RemoteRequest = async <T>(
      path: string,
    ): Promise<T> => {
      requestedPaths.push(path);
      if (path.startsWith("/sessions/")) {
        const detail: RemoteSessionDetail = {
          binding: s1.binding,
          cursor: 12,
          replay_epoch: "ep-1",
          resume: { transcript: null, approvals: null },
          commands: [],
          events: [makeEvent(10, "first"), makeEvent(12, "second")],
          events_start_cursor: 0,
          events_has_more: false,
          events_truncated: false,
        };
        return detail as T;
      }
      throw new Error(`Unexpected fallback request: ${path}`);
    };

    const loaded: PreloadedWebSessionResult[] = [];
    const count = await runRecentSessionPreloadBatch({
      sessions: [s1],
      discovered,
      requestWithIdentity,
      getSelectedKey: () => "",
      getExistingEvents: () => undefined,
      getExistingCursorMeta: () => undefined,
      freshness: new Map(),
      inFlight: new Set(),
      onLoaded: (res) => loaded.push(res),
      signal: new AbortController().signal,
      now: () => 20_000,
    });

    assert.equal(count, 1);
    assert.deepEqual(requestedPaths, ["/sessions/r1/hub-1?include_events=1"]);
    assert.equal(loaded[0]?.events.length, 2);
    assert.equal(loaded[0]?.cursorMeta.cursor, 12);
  });

  it("continues via /events when embedded events_has_more=true and falls back on payload_too_large", async () => {
    const s1 = makeSession("r1", "hub-1", "prov-1");
    const discovered = new Map<string, DiscoveryCandidate>();
    const requestedPaths: string[] = [];

    // 1. events_has_more=true fetches page 2 after embedded max cursor
    const requestWithMore: RemoteRequest = async <T>(
      path: string,
    ): Promise<T> => {
      requestedPaths.push(path);
      if (path.startsWith("/sessions/")) {
        return {
          binding: s1.binding,
          cursor: 20,
          replay_epoch: "ep-1",
          resume: { transcript: null, approvals: null },
          commands: [],
          events: [makeEvent(10, "p1")],
          events_start_cursor: 0,
          events_has_more: true,
          events_truncated: false,
        } as T;
      }
      return { events: [makeEvent(20, "p2")], has_more: false } as T;
    };
    const loadedMore: PreloadedWebSessionResult[] = [];
    await runRecentSessionPreloadBatch({
      sessions: [s1],
      discovered,
      requestWithIdentity: requestWithMore,
      getSelectedKey: () => "",
      getExistingEvents: () => undefined,
      getExistingCursorMeta: () => undefined,
      freshness: new Map(),
      inFlight: new Set(),
      onLoaded: (res) => loadedMore.push(res),
      signal: new AbortController().signal,
    });
    assert.equal(requestedPaths.length, 2);
    assert.ok(requestedPaths[1]?.includes("after=10"));
    assert.equal(loadedMore[0]?.events.length, 2);
    assert.equal(loadedMore[0]?.cursorMeta.cursor, 20);

    // 2. 413 payload_too_large falls back to metadata-only detail + /events
    const fallbackPaths: string[] = [];
    const requestTooLarge: RemoteRequest = async <T>(
      path: string,
    ): Promise<T> => {
      fallbackPaths.push(path);
      if (path.includes("include_events=1")) {
        throw new Error("payload_too_large");
      }
      if (path === "/sessions/r1/hub-1") {
        return {
          binding: s1.binding,
          cursor: 15,
          replay_epoch: "ep-1",
          resume: { transcript: null, approvals: null },
          commands: [],
        } as T;
      }
      return { events: [makeEvent(15, "fallback")], has_more: false } as T;
    };
    const loadedFallback: PreloadedWebSessionResult[] = [];
    await runRecentSessionPreloadBatch({
      sessions: [s1],
      discovered,
      requestWithIdentity: requestTooLarge,
      getSelectedKey: () => "",
      getExistingEvents: () => undefined,
      getExistingCursorMeta: () => undefined,
      freshness: new Map(),
      inFlight: new Set(),
      onLoaded: (res) => loadedFallback.push(res),
      signal: new AbortController().signal,
    });
    assert.deepEqual(fallbackPaths, [
      "/sessions/r1/hub-1?include_events=1",
      "/sessions/r1/hub-1",
      "/events?runner=r1&hub=hub-1&after=0&epoch=ep-1",
    ]);
    assert.equal(loadedFallback[0]?.events.length, 1);
  });
});

describe("scheduleBackgroundTask", () => {
  it("delegates to scheduler.postTask with background priority when available", async () => {
    const g = globalThis as { scheduler?: unknown };
    const prev = g.scheduler;
    const seenPriorities: Array<string | undefined> = [];
    g.scheduler = {
      postTask<T>(
        fn: () => T | Promise<T>,
        opts?: { priority?: string },
      ): Promise<T> {
        seenPriorities.push(opts?.priority);
        return Promise.resolve(fn());
      },
    };
    try {
      const val = await scheduleBackgroundTask(() => 42);
      assert.equal(val, 42);
      assert.deepEqual(seenPriorities, ["background"]);
    } finally {
      g.scheduler = prev;
    }
  });

  it("degrades cleanly to setTimeout when scheduler.postTask is unavailable", async () => {
    const g = globalThis as { scheduler?: unknown };
    const prev = g.scheduler;
    g.scheduler = undefined;
    try {
      const val = await scheduleBackgroundTask(() => "ok");
      assert.equal(val, "ok");
    } finally {
      g.scheduler = prev;
    }
  });
});
