import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { ConversationGroup } from "@xiaoran7/agenthub-remote-core/fold";
import {
  alignContainerToAnchor,
  captureFirstVisibleAnchor,
  computeFrozenVisibleCount,
  ensureAnchorVisibleCount,
  getGroupAnchorKey,
  type AnchorNodeLike,
  type ScrollContainerLike,
} from "../src/lib/timeline-anchor";

function singleGroup(
  id: string,
  kind: "user" | "assistant" | "tool" = "assistant",
): ConversationGroup {
  return {
    type: "single",
    item: {
      id,
      kind,
      text: `msg ${id}`,
    },
  };
}

function makeFakeContainer(
  scrollTop: number,
  containerTop: number,
  nodes: Array<{ key: string; docTop: number; height: number }>,
): ScrollContainerLike {
  const container: ScrollContainerLike = {
    scrollTop,
    getBoundingClientRect: () => ({
      top: containerTop,
      bottom: containerTop + 800,
    }),
    querySelectorAll: (): Iterable<AnchorNodeLike> =>
      nodes.map((n) => ({
        getAttribute: (name: string) =>
          name === "data-anchor-key" ? n.key : null,
        getBoundingClientRect: () => {
          const top = containerTop + (n.docTop - container.scrollTop);
          return {
            top,
            bottom: top + n.height,
            width: 600,
            height: n.height,
          };
        },
      })),
  };
  return container;
}

describe("timeline-anchor helpers", () => {
  it("extracts deterministic anchor keys for single items and activity groups", () => {
    assert.equal(getGroupAnchorKey(singleGroup("msg-022", "user")), "msg-022");
    assert.equal(
      getGroupAnchorKey({
        type: "activity_group",
        entries: [
          {
            type: "tool",
            item: { id: "tool-7", kind: "tool", text: "" },
          },
        ],
      }),
      "activity-tool-7",
    );
    assert.equal(
      getGroupAnchorKey({
        type: "activity_group",
        entries: [
          {
            type: "thinking",
            id: "think-3",
            text: "hmm",
            unclosed: false,
          },
        ],
      }),
      "activity-think-3",
    );
  });

  it("freezes top eviction when scrolled up and new groups append", () => {
    // 90 groups with visibleCount=80 (10 hidden); 6 new groups arrive while scrolled up
    assert.equal(computeFrozenVisibleCount(90, 96, 80, false), 86);
    // hiddenGroupCount remains 96 - 86 === 10
    assert.equal(96 - computeFrozenVisibleCount(90, 96, 80, false), 10);

    // 75 groups with visibleCount=80 (0 hidden); 10 new groups arrive while scrolled up
    assert.equal(computeFrozenVisibleCount(75, 85, 80, false), 85);

    // Pinned to bottom: keep normal 80-group sliding window
    assert.equal(computeFrozenVisibleCount(90, 96, 80, true), 80);

    // Initial load from 0 -> 90 does not bypass initial 80-group window
    assert.equal(computeFrozenVisibleCount(0, 90, 80, false), 80);
  });

  it("expands visibleCount when restoring a hidden anchor item", () => {
    const groups = Array.from({ length: 100 }, (_, i) =>
      singleGroup(`msg-${String(i + 1).padStart(3, "0")}`),
    );
    // visibleCount=80 hides indices 0..19 (msg-001..msg-020); msg-015 is at index 14
    assert.equal(ensureAnchorVisibleCount(groups, 80, "msg-015"), 86);
    // Already visible item keeps existing visibleCount
    assert.equal(ensureAnchorVisibleCount(groups, 80, "msg-025"), 80);
    // Unknown key leaves visibleCount unchanged
    assert.equal(ensureAnchorVisibleCount(groups, 80, "msg-999"), 80);
  });

  it("captures first visible anchor and compensates scrollTop after prepending older items", () => {
    const initialNodes = Array.from({ length: 80 }, (_, i) => ({
      key: `msg-${String(i + 17).padStart(3, "0")}`,
      docTop: i * 100,
      height: 80,
    }));
    // Scrolled to 150px: msg-017 is at -150..-70 (above fold), msg-018 is at -50..+30 (first visible!)
    const container = makeFakeContainer(150, 60, initialNodes);
    const captured = captureFirstVisibleAnchor(container);
    assert.deepEqual(captured, { anchorItemKey: "msg-018", offsetTop: -50 });

    // Prepend 16 older items (1600px taller above msg-017) while scrollTop stays at 150
    const expandedNodes = Array.from({ length: 96 }, (_, i) => ({
      key: `msg-${String(i + 1).padStart(3, "0")}`,
      docTop: i * 100,
      height: 80,
    }));
    const expandedContainer = makeFakeContainer(150, 60, expandedNodes);
    const aligned = alignContainerToAnchor(
      expandedContainer,
      captured!.anchorItemKey,
      captured!.offsetTop,
    );
    assert.equal(aligned, true);
    assert.equal(expandedContainer.scrollTop, 1750);

    // Re-capturing after compensation yields the exact same anchor and offsetTop
    const after = captureFirstVisibleAnchor(expandedContainer);
    assert.deepEqual(after, captured);
  });
});
