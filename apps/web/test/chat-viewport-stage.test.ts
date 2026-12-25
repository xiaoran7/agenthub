import assert from "node:assert/strict";
import test from "node:test";
import {
  AWAY_ENTER_PX,
  AWAY_EXIT_PX,
  DESKTOP_REST_CUSHION_PX,
  MOBILE_REST_CUSHION_PX,
  computeAwayFromBottomState,
  computeChatViewportStageMetrics,
  computePromptAnchorScrollTop,
  groupVisibleIntoTurns,
  resolveScrollModeAfterUserScroll,
} from "@xiaoran7/agenthub-remote-core/chat-ux";

test("computeChatViewportStageMetrics reserves ~80% live stage below ~20% context anchor", () => {
  const mobile = computeChatViewportStageMetrics(680, true);
  assert.equal(mobile.restCushion, MOBILE_REST_CUSHION_PX);
  assert.equal(mobile.anchorTop, 136);
  assert.equal(
    mobile.stageMinHeight + mobile.restCushion,
    mobile.viewportHeight - mobile.anchorTop,
  );

  const desktop = computeChatViewportStageMetrics(900, false);
  assert.equal(desktop.restCushion, DESKTOP_REST_CUSHION_PX);
  assert.equal(desktop.anchorTop, 148);
  assert.equal(
    desktop.stageMinHeight + desktop.restCushion,
    desktop.viewportHeight - desktop.anchorTop,
  );
});

test("computePromptAnchorScrollTop avoids unnecessary scroll in new/short chats and glides smoothly in long chats", () => {
  // Brand-new session: first prompt near top of viewport -> zero scroll needed
  assert.equal(
    computePromptAnchorScrollTop({
      viewportHeight: 680,
      promptOffsetTop: 20,
      promptHeight: 48,
      maxScrollTop: 0,
      isMobile: true,
    }),
    0,
  );

  // Long conversation: newly sent prompt glides up to ~20% from top (136px)
  const target = computePromptAnchorScrollTop({
    viewportHeight: 680,
    promptOffsetTop: 4200,
    promptHeight: 52,
    maxScrollTop: 4600,
    isMobile: true,
  });
  assert.equal(target, 4200 - 136);

  // Tall pasted prompt (>72% viewport): anchors prompt tail around ~35% so reply starts in view
  const tallTarget = computePromptAnchorScrollTop({
    viewportHeight: 680,
    promptOffsetTop: 4200,
    promptHeight: 560,
    maxScrollTop: 5000,
    isMobile: true,
  });
  assert.equal(tallTarget, 4200 + 560 - Math.round(680 * 0.35));
});

test("groupVisibleIntoTurns keeps turn keys stable across pagination and optimistic confirmation", () => {
  const items = [
    { id: "u0", role: "user" },
    { id: "a0", role: "assistant" },
    { id: "u1", role: "user" },
    { id: "a1", role: "assistant" },
    { id: "opt-u2", role: "user" },
  ];

  // Window showing last 3 items (hiddenCount = 2, 1 preceding user turn)
  const windowed = groupVisibleIntoTurns(items, 2, (x) => x.role === "user");
  assert.equal(windowed.latestUserTurnIndex, 2);
  assert.deepEqual(
    windowed.turns.map((t) => t.key),
    ["turn-1", "turn-2"],
  );

  // After loading earlier messages (hiddenCount = 0), turn-1 and turn-2 keep exact same keys
  const expanded = groupVisibleIntoTurns(items, 0, (x) => x.role === "user");
  assert.deepEqual(
    expanded.turns.map((t) => t.key),
    ["turn-0", "turn-1", "turn-2"],
  );

  // When optimistic user item is replaced by server-confirmed item, turn-2 key stays invariant
  const confirmed = items.map((x) =>
    x.id === "opt-u2" ? { id: "srv-u2", role: "user" } : x,
  );
  const afterConfirm = groupVisibleIntoTurns(
    confirmed,
    2,
    (x) => x.role === "user",
  );
  assert.equal(afterConfirm.latestUserTurnIndex, 2);
  assert.equal(afterConfirm.turns.at(-1)?.key, "turn-2");
});

test("resolveScrollModeAfterUserScroll and away hysteresis protect anchored streaming while yielding to user input", () => {
  // Upward user scroll pauses following immediately
  assert.equal(
    resolveScrollModeAfterUserScroll({
      currentMode: "follow",
      distFromBottom: 180,
      scrollTop: 800,
      anchoredScrollTop: null,
      deltaY: -40,
    }),
    "paused",
  );

  // Anchored short turn at maxScrollTop does NOT falsely flip to follow
  assert.equal(
    resolveScrollModeAfterUserScroll({
      currentMode: "anchored",
      distFromBottom: 0,
      scrollTop: 4064,
      anchoredScrollTop: 4064,
      deltaY: 4,
    }),
    "anchored",
  );

  // Scrolling down past an overflowed anchored turn to the bottom re-engages follow
  assert.equal(
    resolveScrollModeAfterUserScroll({
      currentMode: "anchored",
      distFromBottom: 10,
      scrollTop: 4520,
      anchoredScrollTop: 4064,
      deltaY: 60,
    }),
    "follow",
  );

  // Away-from-bottom hysteresis prevents pill flicker
  assert.equal(
    computeAwayFromBottomState({
      distFromBottom: AWAY_ENTER_PX - 1,
      wasAway: false,
    }),
    false,
  );
  assert.equal(
    computeAwayFromBottomState({
      distFromBottom: AWAY_ENTER_PX + 10,
      wasAway: false,
    }),
    true,
  );
  assert.equal(
    computeAwayFromBottomState({
      distFromBottom: AWAY_EXIT_PX + 20,
      wasAway: true,
    }),
    true,
  );
  assert.equal(
    computeAwayFromBottomState({
      distFromBottom: AWAY_EXIT_PX - 4,
      wasAway: true,
    }),
    false,
  );
});
