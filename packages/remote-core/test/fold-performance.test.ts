import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import test from "node:test";
import {
  conversationItems,
  foldWithCache,
  groupConversationItems,
  latestTurnFailure,
  mergeMonotonicEvents,
  pendingApprovals,
  pendingQuestions,
  settledConversationItems,
  splitLeadingThinkingContent,
  trimSupersededEvents,
  type ConversationItem,
  type RemoteCommandRecord,
  type RemoteEvent,
  type ResumableFold,
} from "../src/index.js";

function makeBinding(turnId: string | null, hubSessionId = "hub-1") {
  return {
    hub_session_id: hubSessionId,
    provider_session_id: "prov-1",
    workspace_path: "/repo",
    host_generation: "gen-1",
    control_connected: true,
    execution_state: turnId ? ("running" as const) : ("idle" as const),
    current_turn_id: turnId,
  };
}

function makeDeltaEvent(
  cursor: number,
  turnId: string,
  itemId: string,
  delta: string,
  hubSessionId = "hub-1",
): RemoteEvent {
  return {
    cursor,
    runner_id: "runner-1",
    payload: {
      type: "event",
      event: {
        kind: "item/agentMessage/delta",
        binding: makeBinding(turnId, hubSessionId),
        raw: { params: { turnId, itemId, delta } },
      },
    },
  };
}

function makeTurnStartedEvent(
  cursor: number,
  turnId: string,
  hubSessionId = "hub-1",
): RemoteEvent {
  return {
    cursor,
    runner_id: "runner-1",
    payload: {
      type: "event",
      event: {
        kind: "turn/started",
        binding: makeBinding(turnId, hubSessionId),
        raw: { params: { turn: { id: turnId } } },
      },
    },
  };
}

function makeSnapshotEvent(
  cursor: number,
  items: Array<Record<string, unknown>>,
): RemoteEvent {
  return {
    cursor,
    runner_id: "runner-1",
    payload: {
      type: "event",
      event: {
        kind: "history/snapshot",
        raw: { params: { items } },
      },
    },
  };
}

function makePromptCommand(
  cmdId: string,
  text: string,
  acceptedTurnId: string | null,
): RemoteCommandRecord {
  return {
    command: {
      client_cmd_id: cmdId,
      runner_id: "runner-1",
      hub_session_id: "hub-1",
      command: { action: "send_prompt", text },
    },
    receipt:
      acceptedTurnId === null
        ? null
        : {
            client_cmd_id: cmdId,
            status: "accepted",
            result: { turn: { id: acceptedTurnId } },
          },
  } as unknown as RemoteCommandRecord;
}

test("mergeMonotonicEvents handles monotonic fast path, duplicates, stale cursors, and out-of-order gaps", () => {
  const e1 = makeDeltaEvent(1, "t1", "m1", "a");
  const e2 = makeDeltaEvent(2, "t1", "m1", "b");
  const e3 = makeDeltaEvent(3, "t1", "m1", "c");
  const e4 = makeDeltaEvent(4, "t1", "m1", "d");
  const e5 = makeDeltaEvent(5, "t1", "m1", "e");
  const e6 = makeDeltaEvent(6, "t1", "m1", "f");

  // Monotonic fast path + in-batch dedup + in-batch sort
  const r1 = mergeMonotonicEvents([], [e1, e2], 0);
  assert.equal(r1.changed, true);
  assert.equal(r1.nextCursor, 2);
  assert.deepEqual(
    r1.nextEvents.map((e) => e.cursor),
    [1, 2],
  );

  // Out-of-order & duplicate within batch (all > maxAccCursor)
  const r2 = mergeMonotonicEvents(r1.nextEvents, [e5, e4, e5], 2);
  assert.equal(r2.changed, true);
  assert.equal(r2.nextCursor, 5);
  assert.deepEqual(
    r2.nextEvents.map((e) => e.cursor),
    [1, 2, 4, 5],
  );

  // Stale & duplicate events only -> unchanged reference
  const rStale = mergeMonotonicEvents(r2.nextEvents, [e1, e2, e4], 2);
  assert.equal(rStale.changed, false);
  assert.equal(rStale.nextEvents, r2.nextEvents);
  assert.equal(rStale.nextCursor, 5);

  // Gap event (cursor 3 > floor 2, but <= accMaxCursor 5) triggers slow path sort
  const rGap = mergeMonotonicEvents(r2.nextEvents, [e3, e6], 2);
  assert.equal(rGap.changed, true);
  assert.equal(rGap.nextCursor, 6);
  assert.deepEqual(
    rGap.nextEvents.map((e) => e.cursor),
    [1, 2, 3, 4, 5, 6],
  );

  // Original array was never mutated
  assert.deepEqual(
    r2.nextEvents.map((e) => e.cursor),
    [1, 2, 4, 5],
  );
});

test("WeakMap lineage stays sound under React StrictMode double-invocation and forked branches", () => {
  const base = mergeMonotonicEvents(
    [],
    [makeDeltaEvent(1, "t1", "m1", "hello ")],
    0,
  ).nextEvents;

  const evA = makeDeltaEvent(2, "t1", "m1", "world");
  const evB = makeDeltaEvent(2, "t1", "m1", "different");

  // StrictMode double-invocation with identical event reference
  const strict1 = mergeMonotonicEvents(base, [evA], 1).nextEvents;
  const strict2 = mergeMonotonicEvents(base, [evA], 1).nextEvents;

  // Forked branch with a different event at the same cursor
  const forked = mergeMonotonicEvents(base, [evB], 1).nextEvents;

  const cache = new Map<string, ResumableFold<{ text: string }>>();
  const step = (state: { text: string }, ev: RemoteEvent) => {
    const d = ev.payload.event?.raw?.params?.delta;
    if (typeof d === "string") state.text += d;
  };

  const s1 = foldWithCache(cache, "k", strict1, () => ({ text: "" }), step);
  assert.equal(s1.text, "hello world");

  // Calling with strict2 (same elements) stays consistent
  const s2 = foldWithCache(cache, "k", strict2, () => ({ text: "" }), step);
  assert.equal(s2.text, "hello world");

  // Calling with forked (different element at index 1) MUST NOT reuse strict1's state
  const sf = foldWithCache(cache, "k", forked, () => ({ text: "" }), step);
  assert.equal(sf.text, "hello different");
});

test("mergeMonotonicEvents trims superseded events only when a non-empty history/snapshot lands past index 64", () => {
  let events: RemoteEvent[] = [];
  let cursor = 0;

  // Add 1 ready event + 70 delta events
  const readyEv: RemoteEvent = {
    cursor: 1,
    runner_id: "runner-1",
    payload: { type: "ready" },
  };
  ({ nextEvents: events, nextCursor: cursor } = mergeMonotonicEvents(
    events,
    [readyEv],
    cursor,
  ));
  for (let i = 2; i <= 71; i++) {
    ({ nextEvents: events, nextCursor: cursor } = mergeMonotonicEvents(
      events,
      [makeDeltaEvent(i, "t1", "m1", `d${i}`)],
      cursor,
    ));
  }
  assert.equal(events.length, 71);

  // Empty history/snapshot at index 71 should NOT trim
  ({ nextEvents: events, nextCursor: cursor } = mergeMonotonicEvents(
    events,
    [makeSnapshotEvent(72, [])],
    cursor,
  ));
  assert.equal(events.length, 72);

  // Non-empty history/snapshot at index 72 (> 64) SHOULD trim superseded deltas
  const snap = makeSnapshotEvent(73, [
    { id: "h1", kind: "message", role: "user", text: "from snapshot" },
  ]);
  ({ nextEvents: events, nextCursor: cursor } = mergeMonotonicEvents(
    events,
    [snap],
    cursor,
  ));
  // Keeps readyEv + snap
  assert.equal(events.length, 2);
  assert.equal(events[0], readyEv);
  assert.equal(events[1], snap);
  assert.equal(trimSupersededEvents(events), events);

  // Subsequent monotonic delta appends cleanly
  ({ nextEvents: events, nextCursor: cursor } = mergeMonotonicEvents(
    events,
    [makeDeltaEvent(74, "t2", "m2", "after")],
    cursor,
  ));
  assert.equal(events.length, 3);
  assert.equal(cursor, 74);
});

test("settledConversationItems uses incremental seenTurnIds cache and resets on new non-empty history/snapshot", () => {
  const cmd = makePromptCommand("cmd-1", "hello", "turn-1");
  const pendingCmd = makePromptCommand("cmd-null", "pending", null);

  let events: RemoteEvent[] = [];
  let cursor = 0;
  ({ nextEvents: events, nextCursor: cursor } = mergeMonotonicEvents(
    events,
    [makeDeltaEvent(1, "turn-0", "m0", "old")],
    cursor,
  ));
  const items: ConversationItem[] = [
    { id: "m0", kind: "assistant", text: "old" },
    { id: "cmd-1", kind: "user", text: "hello" },
    { id: "cmd-null", kind: "user", text: "pending" },
  ];

  // Empty commands -> early return same array reference
  assert.equal(settledConversationItems(items, events, [], "turn-1"), items);

  // Only receipt === null command -> filters without scanning events
  const nullOnly = settledConversationItems(items, events, [pendingCmd], null);
  assert.deepEqual(
    nullOnly.map((i) => i.id),
    ["m0", "cmd-1"],
  );

  // Before turn-1 starts, cmd-1 is awaiting turn start -> filtered out
  const beforeStart = settledConversationItems(items, events, [cmd], "turn-1");
  assert.deepEqual(
    beforeStart.map((i) => i.id),
    ["m0", "cmd-null"],
  );

  // Once turn-1 starts, cmd-1 is settled -> returns items unchanged
  ({ nextEvents: events, nextCursor: cursor } = mergeMonotonicEvents(
    events,
    [makeTurnStartedEvent(2, "turn-1")],
    cursor,
  ));
  assert.equal(settledConversationItems(items, events, [cmd], "turn-1"), items);

  // New non-empty history/snapshot resets seenTurnIds -> turn-1 is no longer seen post-snapshot
  ({ nextEvents: events, nextCursor: cursor } = mergeMonotonicEvents(
    events,
    [
      makeSnapshotEvent(3, [
        { id: "h1", kind: "message", role: "assistant", text: "snap" },
      ]),
    ],
    cursor,
  ));
  const afterSnapshot = settledConversationItems(
    items,
    events,
    [cmd],
    "turn-1",
  );
  assert.deepEqual(
    afterSnapshot.map((i) => i.id),
    ["m0", "cmd-null"],
  );
});

test("groupConversationItems incremental prefix reuse and thinking cache match uncached grouping", () => {
  const scope = "test:group-parity/";
  let events: RemoteEvent[] = [];
  let cursor = 0;

  const pushAndVerify = (batch: RemoteEvent[], activeTurnId: string | null) => {
    const merged = mergeMonotonicEvents(events, batch, cursor);
    events = merged.nextEvents;
    cursor = merged.nextCursor;
    const items = conversationItems(events, [], scope, activeTurnId);
    const incrementalGroups = groupConversationItems(items);
    // Fresh cloned array without WeakMap lineage forces uncached full grouping
    const uncachedGroups = groupConversationItems(
      items.map((item) => ({ ...item })),
    );
    assert.deepEqual(incrementalGroups, uncachedGroups);
    return incrementalGroups;
  };

  // Turn 1: user + tool + thinking + answer
  pushAndVerify(
    [
      makeTurnStartedEvent(1, "t1"),
      {
        cursor: 2,
        runner_id: "runner-1",
        payload: {
          type: "event",
          event: {
            kind: "item/completed",
            binding: makeBinding("t1"),
            raw: {
              params: {
                turnId: "t1",
                item: {
                  id: "u1",
                  type: "userMessage",
                  content: [{ type: "text", text: "First question" }],
                },
              },
            },
          },
        },
      },
      {
        cursor: 3,
        runner_id: "runner-1",
        payload: {
          type: "event",
          event: {
            kind: "item/completed",
            binding: makeBinding("t1"),
            raw: {
              params: {
                turnId: "t1",
                item: {
                  id: "tool1",
                  type: "commandExecution",
                  command: "ls",
                  status: "completed",
                  aggregatedOutput: "ok",
                },
              },
            },
          },
        },
      },
    ],
    "t1",
  );

  // Streaming unclosed thinking -> closed thinking -> answer text
  const gUnclosed = pushAndVerify(
    [makeDeltaEvent(4, "t1", "a1", "<thinking>step one")],
    "t1",
  );
  assert.equal(gUnclosed.at(-1)?.type, "activity_group");

  pushAndVerify([makeDeltaEvent(5, "t1", "a1", " still thinking")], "t1");
  const gClosed = pushAndVerify(
    [makeDeltaEvent(6, "t1", "a1", "</thinking>\n\nFinal answer")],
    "t1",
  );
  assert.equal(gClosed.at(-1)?.type, "single");

  // Turn 2: mixed-case <THOUGHT> block
  pushAndVerify(
    [
      makeTurnStartedEvent(7, "t2"),
      makeDeltaEvent(8, "t2", "a2", "  <THOUGHT>hmm</THOUGHT>\n\nDone."),
    ],
    "t2",
  );

  // Verify splitLeadingThinkingContent handles multiple blocks and mixed case
  assert.deepEqual(
    splitLeadingThinkingContent(
      " <thinking>one</thinking>\n<THOUGHT>two</THOUGHT>\nAnswer",
    ),
    { thinking: "one\n\ntwo", answerText: "Answer", unclosed: false },
  );
  assert.equal(splitLeadingThinkingContent("Plain text with <b>tag</b>"), null);
});

test("streaming fold pipeline scales near-linearly across 250, 500, 1000, and 2000 events with exact output parity", () => {
  function runStream(streamCount: number, priorTurns: number, runId: number) {
    const scope = `scale-${streamCount}-${runId}/`;
    const hubId = `hub-scale-${streamCount}-${runId}`;
    const turnId = `live-${runId}`;
    let cursor = 1;
    const priorEvents: RemoteEvent[] = [];
    for (let t = 1; t <= priorTurns; t++) {
      const tid = `pt-${t}`;
      priorEvents.push(makeTurnStartedEvent(cursor++, tid, hubId));
      priorEvents.push({
        cursor: cursor++,
        runner_id: "runner-1",
        payload: {
          type: "event",
          event: {
            kind: "item/completed",
            binding: makeBinding(tid, hubId),
            raw: {
              params: {
                turnId: tid,
                item: {
                  id: `u-${t}`,
                  type: "userMessage",
                  content: [{ type: "text", text: `Prompt ${t}` }],
                },
              },
            },
          },
        },
      });
      priorEvents.push({
        cursor: cursor++,
        runner_id: "runner-1",
        payload: {
          type: "event",
          event: {
            kind: "item/completed",
            binding: makeBinding(tid, hubId),
            raw: {
              params: {
                turnId: tid,
                item: {
                  id: `a-${t}`,
                  type: "agentMessage",
                  text: `<thinking>Reasoning ${t}</thinking>\n\nAnswer ${t}.`,
                },
              },
            },
          },
        },
      });
    }

    const streamEvents: RemoteEvent[] = [
      makeTurnStartedEvent(cursor++, turnId, hubId),
    ];
    for (let i = 1; i < streamCount; i++) {
      streamEvents.push(
        makeDeltaEvent(
          cursor++,
          turnId,
          `live-msg-${Math.floor(i / 50)}`,
          i % 50 === 0
            ? `<thinking>step ${i}</thinking>\n\nchunk ${i} `
            : `tok-${i} `,
          hubId,
        ),
      );
    }

    const commands = [makePromptCommand(`cmd-${runId}`, "go", turnId)];
    let accumulated: RemoteEvent[] = [];
    let cur = 0;
    const seeded = mergeMonotonicEvents(accumulated, priorEvents, cur);
    accumulated = seeded.nextEvents;
    cur = seeded.nextCursor;

    let finalItems: ConversationItem[] = [];
    let finalGroups = groupConversationItems([]);
    const t0 = performance.now();
    for (let i = 0; i < streamEvents.length; i += 2) {
      const batch = streamEvents.slice(i, i + 2);
      const merged = mergeMonotonicEvents(accumulated, batch, cur);
      accumulated = merged.nextEvents;
      cur = merged.nextCursor;
      finalItems = conversationItems(accumulated, commands, scope, turnId);
      settledConversationItems(finalItems, accumulated, commands, turnId);
      pendingApprovals(accumulated, hubId);
      pendingQuestions(accumulated, hubId);
      latestTurnFailure(accumulated, hubId);
      finalGroups = groupConversationItems(finalItems);
    }
    const elapsedMs = performance.now() - t0;

    // Verify exact parity with a cold uncached fold on a fresh copy
    const coldItems = conversationItems(
      accumulated.slice(),
      commands,
      `cold-${streamCount}-${runId}/`,
      turnId,
    );
    assert.deepEqual(finalItems, coldItems);
    assert.deepEqual(
      finalGroups,
      groupConversationItems(coldItems.map((it) => ({ ...it }))),
    );
    return elapsedMs;
  }

  // Warmup
  runStream(250, 10, 0);

  const times = new Map<number, number>();
  let id = 1;
  for (const count of [250, 500, 1000, 2000]) {
    const samples = [
      runStream(count, 10, id++),
      runStream(count, 10, id++),
      runStream(count, 10, id++),
    ].sort((a, b) => a - b);
    times.set(count, samples[1]!);
  }

  const t1000 = times.get(1000)!;
  const t2000 = times.get(2000)!;
  const ratio = t2000 / Math.max(t1000, 0.5);
  assert.ok(
    ratio < 3.2,
    `Expected near-linear 2000/1000 scaling (<3.2x), got ${ratio.toFixed(2)}x (1000=${t1000.toFixed(2)}ms, 2000=${t2000.toFixed(2)}ms)`,
  );
});
