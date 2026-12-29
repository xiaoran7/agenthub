import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { ConversationGroup } from "@xiaoran7/agenthub-remote-core/fold";
import {
  alignContainerToAnchor,
  alignContainerToFindMatch,
  captureFirstVisibleAnchor,
  computeFrozenVisibleCount,
  ensureAnchorVisibleCount,
  getGroupAnchorKey,
  hasGroupAnchorKey,
  type AnchorNodeLike,
  type FindMarkNodeLike,
  type ScrollContainerLike,
  type ScrollableElementLike,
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

  it("preserves anchor visibility and compensates scrollTop when same-epoch snapshot shrinks 100 -> 95 groups", () => {
    // Before snapshot: 100 groups (m-1..m-100), visibleCount=80 -> hiddenGroupCount=20 (m-21..m-100 rendered)
    const beforeGroups = Array.from({ length: 100 }, (_, i) =>
      singleGroup(`m-${i + 1}`),
    );
    const beforeNodes = beforeGroups.slice(20).map((g, i) => ({
      key: getGroupAnchorKey(g),
      docTop: i * 100,
      height: 80,
    }));
    // m-47 is at rendered index 26 (docTop=2600). At scrollTop=2638, offsetTop=-38.
    const beforeContainer = makeFakeContainer(2638, 60, beforeNodes);
    const savedAnchor = captureFirstVisibleAnchor(beforeContainer);
    assert.deepEqual(savedAnchor, { anchorItemKey: "m-47", offsetTop: -38 });

    // Same-epoch snapshot shrinks to 95 groups (m-1..m-95).
    // computeFrozenVisibleCount keeps visibleCount=80 -> hiddenGroupCount shrinks from 20 to 15,
    // prepending 5 older groups (m-16..m-20) at the top of the rendered list.
    const afterGroups = Array.from({ length: 95 }, (_, i) =>
      singleGroup(`m-${i + 1}`),
    );
    const nextVisible = computeFrozenVisibleCount(100, 95, 80, false);
    assert.equal(nextVisible, 80);
    assert.equal(
      ensureAnchorVisibleCount(
        afterGroups,
        nextVisible,
        savedAnchor!.anchorItemKey,
      ),
      80,
    );
    assert.equal(
      hasGroupAnchorKey(afterGroups, savedAnchor!.anchorItemKey),
      true,
    );

    const afterHidden = Math.max(0, afterGroups.length - nextVisible);
    assert.equal(afterHidden, 15);
    const afterNodes = afterGroups.slice(afterHidden).map((g, i) => ({
      key: getGroupAnchorKey(g),
      docTop: i * 100,
      height: 80,
    }));
    // Before alignment, scrollTop is still 2638, so m-47 shifted down by 500px (index 31 -> docTop=3100).
    const afterContainer = makeFakeContainer(2638, 60, afterNodes);
    const aligned = alignContainerToAnchor(
      afterContainer,
      savedAnchor!.anchorItemKey,
      savedAnchor!.offsetTop,
    );
    assert.equal(aligned, true);
    assert.equal(afterContainer.scrollTop, 3138);

    // Re-capturing after compensation preserves exact anchor and offsetTop
    const recapped = captureFirstVisibleAnchor(afterContainer);
    assert.deepEqual(recapped, savedAnchor);
  });

  it("detects removed anchor keys so stale pending anchors can be cleared and re-captured", () => {
    const shrunkGroups = Array.from({ length: 95 }, (_, i) =>
      singleGroup(`m-${i + 1}`),
    ).filter((g) => getGroupAnchorKey(g) !== "m-47");

    assert.equal(hasGroupAnchorKey(shrunkGroups, "m-47"), false);
    assert.equal(hasGroupAnchorKey(shrunkGroups, "m-48"), true);
    assert.equal(hasGroupAnchorKey(shrunkGroups, ""), false);

    const nodes = shrunkGroups.slice(15).map((g, i) => ({
      key: getGroupAnchorKey(g),
      docTop: i * 100,
      height: 80,
    }));
    const container = makeFakeContainer(2638, 60, nodes);
    assert.equal(alignContainerToAnchor(container, "m-47", -38), false);
    // Fallback re-capture picks the current first visible item instead of leaving a stale anchor
    const fallback = captureFirstVisibleAnchor(container);
    assert.ok(fallback !== null && fallback.anchorItemKey !== "m-47");
  });

  it("alignContainerToFindMatch scrolls to the active mark inside a tall message card", () => {
    // Reproduces the 500px viewport case: card top=1000 (height=1200), active mark top=1900 (height=20).
    const viewportTop = 0;
    const viewportHeight = 500;
    const cardDocTop = 1000;
    const markDocTop = 1900;

    const container: ScrollContainerLike = {
      scrollTop: 0,
      clientHeight: viewportHeight,
      getBoundingClientRect: () => ({
        top: viewportTop,
        bottom: viewportTop + viewportHeight,
      }),
      querySelectorAll: () => [
        {
          getAttribute: (name) =>
            name === "data-anchor-key" ? "long-msg-1" : null,
          getBoundingClientRect: () => ({
            top: viewportTop + (cardDocTop - container.scrollTop),
            bottom: viewportTop + (cardDocTop + 1200 - container.scrollTop),
            width: 600,
            height: 1200,
          }),
          querySelectorAll: (): Iterable<FindMarkNodeLike> => [
            {
              getBoundingClientRect: () => ({
                top: viewportTop + (markDocTop - container.scrollTop),
                bottom: viewportTop + (markDocTop + 20 - container.scrollTop),
                width: 80,
                height: 20,
              }),
            },
          ],
        },
      ],
    };

    assert.equal(alignContainerToFindMatch(container, "long-msg-1", 64), true);
    assert.equal(container.scrollTop, 1836);
    const markTopInViewport = markDocTop - container.scrollTop;
    assert.ok(
      markTopInViewport >= 0 && markTopInViewport + 20 <= viewportHeight,
      `expected active mark inside [0, ${viewportHeight}], got ${markTopInViewport}`,
    );
  });

  it("alignContainerToFindMatch scrolls nested scrollable code regions vertically and horizontally before aligning outer container", () => {
    const viewportHeight = 500;
    const codeDocTop = 1100;
    const codeClientHeight = 200;
    const codeScrollHeight = 1000;
    const codeClientWidth = 400;
    const codeScrollWidth = 1200;
    const markOffsetInCodeY = 640;
    const markOffsetInCodeX = 760;

    const container: ScrollContainerLike = {
      scrollTop: 0,
      clientHeight: viewportHeight,
      getBoundingClientRect: () => ({
        top: 0,
        bottom: viewportHeight,
        left: 0,
        right: 600,
      }),
      querySelectorAll: () => [cardNode],
    };

    const nestedPre: ScrollableElementLike = {
      scrollTop: 0,
      scrollLeft: 0,
      clientHeight: codeClientHeight,
      scrollHeight: codeScrollHeight,
      clientWidth: codeClientWidth,
      scrollWidth: codeScrollWidth,
      parentElement: container as unknown as ScrollableElementLike,
      getBoundingClientRect: () => ({
        top: codeDocTop - container.scrollTop,
        bottom: codeDocTop + codeClientHeight - container.scrollTop,
        left: 40,
        right: 40 + codeClientWidth,
        width: codeClientWidth,
        height: codeClientHeight,
      }),
    };

    const activeMark: FindMarkNodeLike = {
      parentElement: nestedPre,
      getBoundingClientRect: () => {
        const top =
          codeDocTop -
          container.scrollTop +
          markOffsetInCodeY -
          nestedPre.scrollTop;
        const left = 40 + markOffsetInCodeX - (nestedPre.scrollLeft ?? 0);
        return {
          top,
          bottom: top + 20,
          left,
          right: left + 60,
          width: 60,
          height: 20,
        };
      },
    };

    const cardNode: AnchorNodeLike = {
      getAttribute: (name) =>
        name === "data-anchor-key" ? "code-card-1" : null,
      getBoundingClientRect: () => ({
        top: 1000 - container.scrollTop,
        bottom: 1400 - container.scrollTop,
        left: 20,
        right: 580,
        width: 560,
        height: 400,
      }),
      querySelectorAll: () => [activeMark],
    };

    assert.equal(alignContainerToFindMatch(container, "code-card-1", 64), true);

    const finalPreRect = nestedPre.getBoundingClientRect();
    const finalMarkRect = activeMark.getBoundingClientRect();
    // Active mark is visible within the nested scrollable code block (both Y and X)
    assert.ok(
      finalMarkRect.top >= finalPreRect.top &&
        finalMarkRect.bottom <= finalPreRect.bottom,
      `expected mark Y [${finalMarkRect.top}, ${finalMarkRect.bottom}] within nested pre [${finalPreRect.top}, ${finalPreRect.bottom}]`,
    );
    assert.ok(
      (finalMarkRect.left ?? 0) >= (finalPreRect.left ?? 0) &&
        (finalMarkRect.right ?? 0) <= (finalPreRect.right ?? 0),
      `expected mark X [${finalMarkRect.left}, ${finalMarkRect.right}] within nested pre [${finalPreRect.left}, ${finalPreRect.right}]`,
    );
    // Active mark is also visible within the outer timeline viewport
    assert.ok(
      finalMarkRect.top >= 0 && finalMarkRect.bottom <= viewportHeight,
      `expected mark Y [${finalMarkRect.top}, ${finalMarkRect.bottom}] within viewport [0, ${viewportHeight}]`,
    );
  });
});
