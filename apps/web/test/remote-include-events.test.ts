import assert from "node:assert/strict";
import test from "node:test";
import {
  buildSessionDetailPath,
  fetchSessionDetailWithEvents,
  fetchSessionEventsSince,
  resolveSessionEventSyncPlan,
} from "@xiaoran7/agenthub-remote-core/transport";
import type {
  RemoteEvent,
  RemoteRequest,
  RemoteSessionDetail,
} from "@xiaoran7/agenthub-remote-core/fold";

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

test("buildSessionDetailPath encodes include_events, after, epoch, and limit", () => {
  assert.equal(buildSessionDetailPath("r1", "h1"), "/sessions/r1/h1");
  assert.equal(
    buildSessionDetailPath("r1", "h1", { includeEvents: true }),
    "/sessions/r1/h1?include_events=1",
  );
  assert.equal(
    buildSessionDetailPath("r1", "h1", {
      includeEvents: true,
      after: 42,
      epoch: "ep-1",
      limit: 100,
    }),
    "/sessions/r1/h1?include_events=1&after=42&epoch=ep-1&limit=100",
  );
});

test("fetchSessionDetailWithEvents falls back to metadata-only detail on 413 / response_too_large", async () => {
  for (const code of ["payload_too_large", "response_too_large"]) {
    const paths: string[] = [];
    const req: RemoteRequest = async <T>(path: string) => {
      paths.push(path);
      if (path.includes("include_events=1")) throw new Error(code);
      return {
        binding: null,
        cursor: 10,
        replay_epoch: "ep-1",
        commands: [],
      } as T;
    };
    const detail = await fetchSessionDetailWithEvents(req, "r1", "h1", {
      after: 5,
      epoch: "ep-1",
    });
    assert.equal(detail.cursor, 10);
    assert.deepEqual(paths, [
      "/sessions/r1/h1?include_events=1&after=5&epoch=ep-1",
      "/sessions/r1/h1",
    ]);
  }
});

test("fetchSessionEventsSince consumes embedded initialBatch in 0 /events calls when events_has_more=false and pages remainder when true", async () => {
  const detail: RemoteSessionDetail = {
    binding: null,
    cursor: 20,
    replay_epoch: "ep-1",
    resume: { transcript: null, approvals: null },
    commands: [],
    events: [makeEvent(10, "a"), makeEvent(20, "b")],
    events_start_cursor: 0,
    events_has_more: false,
    events_truncated: false,
  };
  let accumulated: RemoteEvent[] = [];
  let pageCalls = 0;
  const plan = resolveSessionEventSyncPlan(detail, 0);
  const res = await fetchSessionEventsSince({
    requestPage: async () => {
      pageCalls += 1;
      return { events: [], has_more: false };
    },
    getAccumulated: () => accumulated,
    setAccumulated: (next) => {
      accumulated = next;
    },
    startCursor: plan.startCursor,
    resume: detail.resume,
    initialBatch: plan.initialBatch,
  });
  assert.equal(pageCalls, 0);
  assert.equal(res.nextHttpCursor, 20);
  assert.equal(accumulated.length, 2);

  // Truncated embedded response resets startCursor to events_start_cursor and consumes reseeded page in 0 /events calls
  const truncatedDetail: RemoteSessionDetail = {
    binding: null,
    cursor: 50,
    replay_epoch: "ep-1",
    resume: { transcript: 45, approvals: 46 },
    commands: [],
    events: [makeEvent(45, "snap"), makeEvent(50, "latest")],
    events_start_cursor: 44,
    events_has_more: false,
    events_truncated: true,
  };
  const truncPlan = resolveSessionEventSyncPlan(truncatedDetail, 10);
  assert.equal(truncPlan.embeddedTruncated, true);
  assert.equal(truncPlan.jumpToResume, true);
  assert.equal(truncPlan.startCursor, 44);
  assert.equal(truncPlan.initialBatch?.events.length, 2);
});
