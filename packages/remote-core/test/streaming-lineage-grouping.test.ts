import assert from "node:assert/strict";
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
import {
  getVerifiedAppendNode,
  isVerifiedEventPrefix,
} from "../src/remote-event-lineage.js";

function makeDeltaEvent(
  cursor: number,
  itemId: string,
  delta: string,
  turnId = "turn-1",
): RemoteEvent {
  return {
    cursor,
    runner_id: "r1",
    payload: {
      type: "event",
      event: {
        kind: "item/agentMessage/delta",
        raw: { params: { turnId, itemId, delta } },
      },
    },
  };
}

function makeUserEvent(
  cursor: number,
  id: string,
  text: string,
  turnId = "turn-1",
): RemoteEvent {
  return {
    cursor,
    runner_id: "r1",
    payload: {
      type: "event",
      event: {
        kind: "item/started",
        raw: {
          params: {
            turnId,
            item: { id, type: "userMessage", text },
          },
        },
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
    runner_id: "r1",
    payload: {
      type: "event",
      event: {
        kind: "history/snapshot",
        raw: { params: { items } },
      },
    },
  };
}

function makeApprovalEvent(
  cursor: number,
  approvalId: string,
  hubSessionId = "hub-1",
): RemoteEvent {
  return {
    cursor,
    runner_id: "r1",
    payload: {
      type: "event",
      event: {
        kind: "approval_requested",
        approval: {
          approval_id: approvalId,
          hub_session_id: hubSessionId,
          host_generation: "gen-1",
          turn_id: "turn-1",
          can_approve: true,
          can_decline: true,
          tool_name: "run_command",
          description: "Run test",
        },
      },
    },
  };
}

test("mergeMonotonicEvents fast path handles strict appends, cursor floor, duplicates, gaps, and snapshot compaction", () => {
  const e1 = makeUserEvent(1, "u-1", "hello");
  const e2 = makeDeltaEvent(2, "a-1", "world");
  const e3 = makeDeltaEvent(3, "a-1", "!");

  const m1 = mergeMonotonicEvents([], [e1], 0);
  assert.equal(m1.changed, true);
  assert.equal(m1.nextCursor, 1);
  assert.ok(getVerifiedAppendNode(m1.nextEvents));

  // Fast-path no-op when all cursors are <= cursor floor
  const noop = mergeMonotonicEvents(m1.nextEvents, [e1], 5);
  assert.equal(noop.changed, false);
  assert.equal(noop.nextEvents, m1.nextEvents);
  assert.equal(noop.nextCursor, 5);

  // Fast-path strict monotonic append
  const m2 = mergeMonotonicEvents(m1.nextEvents, [e2, e3], 1);
  assert.equal(m2.changed, true);
  assert.equal(m2.nextCursor, 3);
  assert.deepEqual(
    m2.nextEvents.map((e) => e.cursor),
    [1, 2, 3],
  );
  assert.equal(isVerifiedEventPrefix(m1.nextEvents, m2.nextEvents), true);

  // Duplicate + out-of-order gap event falls back to slow path cleanly
  const e5 = makeDeltaEvent(5, "a-1", " end");
  const m3 = mergeMonotonicEvents(m2.nextEvents, [e5], 0);
  const e4Gap = makeDeltaEvent(4, "a-1", " mid");
  const m4 = mergeMonotonicEvents(m3.nextEvents, [e3, e4Gap, e5], 0);
  assert.equal(m4.changed, true);
  assert.equal(m4.nextCursor, 5);
  assert.deepEqual(
    m4.nextEvents.map((e) => e.cursor),
    [1, 2, 3, 4, 5],
  );

  // Non-empty history/snapshot past index 64 triggers trimSupersededEvents compaction
  let acc: RemoteEvent[] = [];
  const approval = makeApprovalEvent(1, "apr-1");
  acc = mergeMonotonicEvents(acc, [approval], 0).nextEvents;
  for (let c = 2; c <= 70; c++) {
    acc = mergeMonotonicEvents(
      acc,
      [makeDeltaEvent(c, "a-old", "x")],
      0,
    ).nextEvents;
  }
  assert.equal(acc.length, 70);
  const snap = makeSnapshotEvent(71, [
    { id: "h-1", kind: "message", role: "user", text: "from snapshot" },
  ]);
  const afterSnap = mergeMonotonicEvents(acc, [snap], 0);
  assert.equal(afterSnap.changed, true);
  assert.equal(afterSnap.nextCursor, 71);
  // approval_requested (cursor 1) and snapshot (cursor 71) are preserved; superseded deltas trimmed
  assert.deepEqual(
    afterSnap.nextEvents.map((e) => e.cursor),
    [1, 71],
  );
  assert.deepEqual(afterSnap.nextEvents, trimSupersededEvents([...acc, snap]));
});

test("StrictMode double-invoked merges with divergent grandchildren never falsely match in isVerifiedEventPrefix", () => {
  const e1 = makeUserEvent(1, "u-1", "start");
  const base = mergeMonotonicEvents([], [e1], 0).nextEvents;

  // Simulate React StrictMode double invocation from the same parent array
  const e2A = makeDeltaEvent(2, "a-1", "branch-A");
  const e2B = makeDeltaEvent(2, "a-1", "branch-B");
  const childA = mergeMonotonicEvents(base, [e2A], 0).nextEvents;
  const childB = mergeMonotonicEvents(base, [e2B], 0).nextEvents;

  const e3A = makeDeltaEvent(3, "a-1", "-leaf-A");
  const e3B = makeDeltaEvent(3, "a-1", "-leaf-B");
  const e4B = makeDeltaEvent(4, "a-1", "-tail-B");
  const grandA = mergeMonotonicEvents(childA, [e3A], 0).nextEvents;
  const grandB = mergeMonotonicEvents(childB, [e3B, e4B], 0).nextEvents;

  assert.equal(isVerifiedEventPrefix(base, childA), true);
  assert.equal(isVerifiedEventPrefix(base, childB), true);
  assert.equal(isVerifiedEventPrefix(childA, grandA), true);
  assert.equal(isVerifiedEventPrefix(childB, grandB), true);
  // Cross-branch checks must NEVER falsely match
  assert.equal(isVerifiedEventPrefix(childA, grandB), false);
  assert.equal(isVerifiedEventPrefix(grandA, grandB), false);

  // Verify foldWithCache and conversationItems stay accurate across divergent branches
  const scope = "strictmode-branch-test/";
  const itemsA = conversationItems(grandA, [], scope, null);
  assert.equal(itemsA[1]?.text, "branch-A-leaf-A");
  const itemsB = conversationItems(grandB, [], scope, null);
  assert.equal(itemsB[1]?.text, "branch-B-leaf-B-tail-B");

  const cache = new Map<string, ResumableFold<string[]>>();
  const resA = foldWithCache(
    cache,
    "strict-k",
    grandA,
    () => [],
    (s, ev) => s.push(String(ev.payload.event?.raw?.params?.delta ?? "")),
  );
  assert.deepEqual(resA, ["", "branch-A", "-leaf-A"]);
  const resB = foldWithCache(
    cache,
    "strict-k",
    grandB,
    () => [],
    (s, ev) => s.push(String(ev.payload.event?.raw?.params?.delta ?? "")),
  );
  assert.deepEqual(resB, ["", "branch-B", "-leaf-B", "-tail-B"]);
});

test("in-place event array mutations invalidate lineage and do not corrupt merge or fold caches", () => {
  const e1 = makeApprovalEvent(1, "apr-1", "hub-mut");
  const e2 = makeApprovalEvent(2, "apr-2", "hub-mut");
  const m1 = mergeMonotonicEvents([], [e1], 0).nextEvents;
  const m2 = mergeMonotonicEvents(m1, [e2], 0).nextEvents;

  assert.equal(pendingApprovals(m2, "hub-mut").length, 2);

  // In-place push invalidates AppendNode and triggers recompute in foldWithCache
  const e3 = makeApprovalEvent(3, "apr-3", "hub-mut");
  m2.push(e3);
  assert.equal(getVerifiedAppendNode(m2), undefined);
  assert.equal(pendingApprovals(m2, "hub-mut").length, 3);

  // mergeMonotonicEvents after in-place push still deduplicates cursor 3
  const m3 = mergeMonotonicEvents(m2, [e3], 0);
  assert.equal(m3.changed, false);
  assert.equal(m3.nextCursor, 3);

  // Same-length boundary replacement on a cached events array triggers recompute
  const e1Alt = makeUserEvent(1, "u-alt", "replaced");
  const m4 = mergeMonotonicEvents([], [e1], 0).nextEvents;
  assert.equal(pendingApprovals(m4, "hub-mut-2").length, 0);
  const m5 = mergeMonotonicEvents(
    [],
    [makeApprovalEvent(1, "a1", "hub-mut-2")],
    0,
  ).nextEvents;
  assert.equal(pendingApprovals(m5, "hub-mut-2").length, 1);
  m5[0] = e1Alt;
  assert.equal(getVerifiedAppendNode(m5), undefined);
  assert.equal(pendingApprovals(m5, "hub-mut-2").length, 0);
  assert.deepEqual(pendingQuestions(m5, "hub-mut-2"), []);
  assert.equal(latestTurnFailure(m5, "hub-mut-2"), null);
});

test("groupConversationItems guards against in-place item mutations, caller mutations, and optimistic prompt copies", () => {
  const u1: ConversationItem = { id: "u1", kind: "user", text: "hi" };
  const a1: ConversationItem = {
    id: "a1",
    kind: "assistant",
    text: "\u3000<THINKING>plan\u00A0step</THINKING>\n\nFinal answer",
  };
  const a2: ConversationItem = {
    id: "a2",
    kind: "assistant",
    text: "[local_path_redacted]",
  };
  const items: ConversationItem[] = [u1, a1, a2];

  const g1 = groupConversationItems(items);
  assert.equal(g1.length, 3); // user, thinking activity_group, assistant answer
  assert.equal(g1[1]?.type, "activity_group");
  assert.equal(g1[2]?.type, "single");
  if (g1[2]?.type === "single") {
    assert.equal(g1[2].answerText, "Final answer");
  }

  // Caller mutating returned groups array must not pollute internal caches
  g1.push({ type: "single", item: { id: "fake", kind: "user", text: "bad" } });
  const g1Again = groupConversationItems(items);
  assert.equal(g1Again.length, 3);

  // Same-length interior element replacement in-place must be reflected
  const a1Replaced: ConversationItem = {
    id: "a1",
    kind: "assistant",
    text: "Plain replaced answer",
  };
  items[1] = a1Replaced;
  const g2 = groupConversationItems(items);
  assert.equal(g2.length, 2);
  assert.equal(g2[1]?.type, "single");
  if (g2[1]?.type === "single") {
    assert.equal(g2[1].item.text, "Plain replaced answer");
  }

  // In-place push on items array must be reflected
  items.push({ id: "u2", kind: "user", text: "follow up" });
  const g3 = groupConversationItems(items);
  assert.equal(g3.length, 3);

  // In-place mutation of item.text on an existing ConversationItem object must invalidate per-item parse cache
  a1Replaced.text = "<Thought>new thought</Thought>\n\nUpdated body";
  const g4 = groupConversationItems(items);
  assert.equal(g4.length, 4);
  assert.equal(g4[1]?.type, "activity_group");

  // Optimistic prompt array copy preserves grouping and matches splitLeadingThinkingContent
  const scope = "group-stream-opt/";
  let acc: RemoteEvent[] = [];
  acc = mergeMonotonicEvents(
    acc,
    [makeUserEvent(1, "u-1", "q1")],
    0,
  ).nextEvents;
  const step1 = conversationItems(acc, [], scope, "turn-1");
  const grp1 = groupConversationItems(step1);
  assert.equal(grp1.length, 1);

  acc = mergeMonotonicEvents(
    acc,
    [makeDeltaEvent(2, "a-1", "<THOUGHT>step 1</THOUGHT>\n\nHello")],
    0,
  ).nextEvents;
  const step2 = conversationItems(acc, [], scope, "turn-1");
  const grp2 = groupConversationItems(step2);
  assert.equal(grp2.length, 3);

  acc = mergeMonotonicEvents(
    acc,
    [makeDeltaEvent(3, "a-1", " world")],
    0,
  ).nextEvents;
  const step3 = conversationItems(acc, [], scope, "turn-1");
  const grp3 = groupConversationItems(step3);
  assert.equal(grp3.length, 3);
  assert.equal(grp3[0], grp2[0]); // Completed prefix group reused

  const withOptimistic: ConversationItem[] = [
    ...step3,
    { id: "opt-1", kind: "user", text: "optimistic prompt", status: "running" },
  ];
  const grpOpt = groupConversationItems(withOptimistic);
  assert.equal(grpOpt.length, 4);
  assert.equal(
    splitLeadingThinkingContent("\u3000<THINKING>a</THINKING> b")?.answerText,
    "b",
  );
});

test("history/snapshot reset updates conversationItems, settledConversationItems, and groupConversationItems cleanly", () => {
  const scope = "snapshot-reset-lineage/";
  let acc: RemoteEvent[] = [];
  acc = mergeMonotonicEvents(
    acc,
    [makeUserEvent(1, "u-old", "old")],
    0,
  ).nextEvents;
  acc = mergeMonotonicEvents(
    acc,
    [makeDeltaEvent(2, "a-old", "old reply")],
    0,
  ).nextEvents;

  const beforeItems = conversationItems(acc, [], scope, null);
  assert.equal(beforeItems.length, 2);
  assert.equal(groupConversationItems(beforeItems).length, 2);

  const snap = makeSnapshotEvent(3, [
    { id: "h-u1", kind: "message", role: "user", text: "snapshot prompt" },
    {
      id: "h-a1",
      kind: "message",
      role: "assistant",
      text: "<thinking>reloaded</thinking>\n\nsnapshot reply",
    },
  ]);
  acc = mergeMonotonicEvents(acc, [snap], 0).nextEvents;

  const afterItems = conversationItems(acc, [], scope, null);
  assert.equal(afterItems.length, 2);
  assert.equal(afterItems[0]?.text, "snapshot prompt");

  const cmd: RemoteCommandRecord = {
    command: {
      client_cmd_id: "cmd-pending",
      hub_session_id: "hub-snap",
      host_generation: "g1",
      command: { action: "send_prompt", text: "pending" },
    },
    receipt: null,
  };
  const settled = settledConversationItems(afterItems, acc, [cmd], null);
  assert.equal(settled.length, 2);

  const groups = groupConversationItems(settled);
  assert.equal(groups.length, 3);
  assert.equal(groups[1]?.type, "activity_group");
  assert.equal(groups[2]?.type, "single");
});
