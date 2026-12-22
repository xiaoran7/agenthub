import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  SIDEBAR_WIDTH_DEFAULT,
  SIDEBAR_WIDTH_MAX,
  SIDEBAR_WIDTH_MIN,
  SIDEBAR_WIDTH_STEP,
  clampSidebarWidth,
  nextSidebarWidthForKey,
} from "../src/lib/sidebar-resizer";
import {
  isImeComposingEvent,
  nextMenuFocusIndex,
} from "../src/lib/useMenuKeyboard";
import { getTabElementIds, nextTabIndex } from "../src/lib/useRovingTablist";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WEB_SRC_DIR = path.resolve(__dirname, "../src");

function readSrc(relPath: string): string {
  return fs.readFileSync(path.join(WEB_SRC_DIR, relPath), "utf8");
}

test("sidebar resizer clamps widths and handles keyboard navigation keys", () => {
  assert.equal(clampSidebarWidth(100), SIDEBAR_WIDTH_MIN);
  assert.equal(clampSidebarWidth(900), SIDEBAR_WIDTH_MAX);
  assert.equal(clampSidebarWidth(Number.NaN), SIDEBAR_WIDTH_DEFAULT);
  assert.equal(clampSidebarWidth(300.6), 301);

  assert.equal(
    nextSidebarWidthForKey(280, "ArrowLeft"),
    280 - SIDEBAR_WIDTH_STEP,
  );
  assert.equal(
    nextSidebarWidthForKey(280, "ArrowRight"),
    280 + SIDEBAR_WIDTH_STEP,
  );
  assert.equal(nextSidebarWidthForKey(SIDEBAR_WIDTH_MIN, "ArrowLeft"), 180);
  assert.equal(nextSidebarWidthForKey(SIDEBAR_WIDTH_MAX, "ArrowRight"), 520);
  assert.equal(nextSidebarWidthForKey(340, "Home"), SIDEBAR_WIDTH_MIN);
  assert.equal(nextSidebarWidthForKey(200, "End"), SIDEBAR_WIDTH_MAX);
  assert.equal(nextSidebarWidthForKey(420, "Enter"), SIDEBAR_WIDTH_DEFAULT);
  assert.equal(nextSidebarWidthForKey(280, "Escape"), null);
});

test("useMenuKeyboard helpers wrap navigation keys and detect IME composition", () => {
  assert.equal(nextMenuFocusIndex(-1, 4, "ArrowDown"), 0);
  assert.equal(nextMenuFocusIndex(0, 4, "ArrowDown"), 1);
  assert.equal(nextMenuFocusIndex(3, 4, "ArrowDown"), 0);

  assert.equal(nextMenuFocusIndex(-1, 4, "ArrowUp"), 3);
  assert.equal(nextMenuFocusIndex(0, 4, "ArrowUp"), 3);
  assert.equal(nextMenuFocusIndex(2, 4, "ArrowUp"), 1);

  assert.equal(nextMenuFocusIndex(2, 4, "Home"), 0);
  assert.equal(nextMenuFocusIndex(1, 4, "End"), 3);
  assert.equal(nextMenuFocusIndex(0, 0, "ArrowDown"), -1);
  assert.equal(nextMenuFocusIndex(0, 4, "Tab"), -1);

  assert.equal(isImeComposingEvent({ isComposing: true }), true);
  assert.equal(
    isImeComposingEvent({ nativeEvent: { isComposing: true } }),
    true,
  );
  assert.equal(isImeComposingEvent({ keyCode: 229 }), true);
  assert.equal(isImeComposingEvent({ isComposing: false, keyCode: 13 }), false);
});

test("useRovingTablist index and ID helpers provide deterministic tab-panel linkage", () => {
  assert.equal(nextTabIndex(0, 3, "ArrowRight"), 1);
  assert.equal(nextTabIndex(2, 3, "ArrowRight"), 0);
  assert.equal(nextTabIndex(0, 3, "ArrowLeft"), 2);
  assert.equal(nextTabIndex(2, 3, "ArrowLeft"), 1);
  assert.equal(nextTabIndex(2, 3, "Home"), 0);
  assert.equal(nextTabIndex(0, 3, "End"), 2);
  assert.equal(nextTabIndex(0, 0, "ArrowRight"), -1);
  assert.equal(nextTabIndex(1, 3, "Enter"), -1);

  assert.deepEqual(getTabElementIds("ri", "usage"), {
    tabId: "ri-tab-usage",
    panelId: "ri-panel-usage",
  });
});

test("RunnerInsightsPanel places role=tablist directly on .ri-tabs-inner and RemoteSidebar labels inputs", () => {
  const panelSrc = readSrc("components/remote/RunnerInsightsPanel.tsx");
  assert.match(panelSrc, /<div className="ri-tabs-inner" role="tablist"/);
  assert.doesNotMatch(panelSrc, /<nav[^>]*role="tablist"/);

  const sidebarSrc = readSrc("components/remote/RemoteSidebar.tsx");
  const inputTags = sidebarSrc.match(/<input\b[\s\S]*?\/>/g) ?? [];
  assert.ok(inputTags.length >= 1, "expected search input in RemoteSidebar");
  for (const tag of inputTags) {
    assert.match(tag, /(?:aria-label|aria-labelledby|id)=/);
  }
});
