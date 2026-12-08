import assert from "node:assert/strict";
import test from "node:test";
import { conversationItems } from "../src/lib/remote-transcript-fold";
import type { RemoteEvent } from "../src/lib/remote-types";

test("remote-transcript-events keeps raw Codex background exec_command running until explicit background false", () => {
  const events: RemoteEvent[] = [
    {
      cursor: 1,
      runner_id: "r1",
      payload: {
        type: "event",
        event: {
          kind: "item/completed",
          raw: {
            params: {
              turnId: "t1",
              itemId: "cmd-bg-1",
              item: {
                id: "cmd-bg-1",
                type: "commandExecution",
                command: "cargo test",
                status: "completed",
                aggregatedOutput: "Process running with session ID 4242",
              },
            },
          },
        },
      },
    },
  ];
  const items = conversationItems(events, [], "bg-scope", null);
  const bg = items.find((i) => i.id === "cmd-bg-1");
  assert.equal(bg?.status, "running");
  assert.equal(bg?.background, true);
  assert.equal(bg?.text, "工具执行中…");

  const closedEvents: RemoteEvent[] = [
    ...events,
    {
      cursor: 2,
      runner_id: "r1",
      payload: {
        type: "event",
        event: {
          kind: "item/completed",
          raw: {
            params: {
              turnId: "t1",
              itemId: "cmd-bg-1",
              item: {
                id: "cmd-bg-1",
                type: "commandExecution",
                status: "completed",
                background: false,
              },
            },
          },
        },
      },
    },
  ];
  const after = conversationItems(closedEvents, [], "bg-scope-2", null);
  const closed = after.find((i) => i.id === "cmd-bg-1");
  assert.equal(closed?.status, "completed");
  assert.equal(closed?.background, false);
  assert.equal(closed?.text, "工具执行已完成");
});
