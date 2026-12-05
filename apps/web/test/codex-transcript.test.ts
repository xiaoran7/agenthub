import assert from "node:assert/strict";
import test from "node:test";
import { conversationItems } from "../src/lib/remote-transcript-fold";
import type { RemoteEvent } from "../src/lib/remote-types";

const citation = [
  "<oai-mem-citation>",
  "<citation_entries>",
  "MEMORY.md:1-2|note=[example]",
  "</citation_entries>",
  "<rollout_ids>",
  "</rollout_ids>",
  "</oai-mem-citation>",
].join("\n");

function event(
  cursor: number,
  kind: string,
  params: Record<string, unknown>,
): RemoteEvent {
  return {
    cursor,
    runner_id: "runner-test",
    payload: { type: "event", event: { kind, raw: { params } } },
  };
}

test("Codex memory citations stay out of historical assistant messages", () => {
  const message = (role: string, text: string) => ({
    kind: "message",
    role,
    text,
  });
  const fencedExample = "\x60\x60\x60xml\n" + citation + "\n\x60\x60\x60";
  const items = conversationItems(
    [
      event(1, "history/snapshot", {
        items: [
          message("user", citation),
          message("assistant", `已完成。\n\n${citation}`),
          message("assistant", citation),
          message("assistant", fencedExample),
          message("assistant", `${citation}\n普通正文`),
        ],
      }),
    ],
    [],
    "memory-history",
  );
  assert.deepEqual(
    items.map(({ text }) => text),
    [citation, "已完成。", fencedExample, `${citation}\n普通正文`],
  );
});

test("streaming Codex citations do not flash or lose their fold state", () => {
  const prefix = [
    event(1, "history/snapshot", {
      items: [{ kind: "message", role: "user", text: "检查" }],
    }),
    event(2, "turn/started", { turn: { id: "t1" } }),
  ];
  const first = event(3, "item/agentMessage/delta", {
    itemId: "m1",
    delta: "已完成。\n\n<",
  });
  const rest = event(4, "item/agentMessage/delta", {
    itemId: "m1",
    delta: citation.slice(1),
  });
  const finished = event(5, "turn/completed", { turn: { id: "t1" } });
  assert.equal(
    conversationItems([...prefix, first], [], "memory-live").at(-1)?.text,
    "已完成。",
  );
  assert.equal(
    conversationItems([...prefix, first, rest], [], "memory-live").at(-1)?.text,
    "已完成。",
  );
  assert.equal(
    conversationItems([...prefix, first, rest, finished], [], "memory-live").at(
      -1,
    )?.text,
    "已完成。",
  );
});

test("preserves citation-shaped XML in a fenced example while it streams", () => {
  const fence = "\x60\x60\x60";
  const example = fence + "xml\n" + citation;
  const events = [
    event(1, "turn/started", { turn: { id: "example-turn" } }),
    event(2, "item/agentMessage/delta", { itemId: "example", delta: example }),
  ];
  assert.equal(
    conversationItems(events, [], "memory-xml-example").at(-1)?.text,
    example,
  );
  const closed = event(3, "item/agentMessage/delta", {
    itemId: "example",
    delta: "\n" + fence + "\n\n" + citation,
  });
  assert.equal(
    conversationItems([...events, closed], [], "memory-xml-example").at(-1)
      ?.text,
    example + "\n" + fence,
  );
});
