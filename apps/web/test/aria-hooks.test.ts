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
  handoffSidebarResizeButtonFocus,
  nextSidebarWidthForKey,
  stepSidebarWidth,
} from "../src/lib/sidebar-resizer";
import {
  nextListboxIndex,
  resolveActiveListboxIndex,
  resolveListboxOptionSelected,
} from "../src/lib/useListboxNavigation";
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

  assert.equal(stepSidebarWidth(280, "narrow"), 280 - SIDEBAR_WIDTH_STEP);
  assert.equal(stepSidebarWidth(280, "widen"), 280 + SIDEBAR_WIDTH_STEP);
  assert.equal(
    stepSidebarWidth(SIDEBAR_WIDTH_MIN, "narrow"),
    SIDEBAR_WIDTH_MIN,
  );
  assert.equal(stepSidebarWidth(SIDEBAR_WIDTH_MAX, "widen"), SIDEBAR_WIDTH_MAX);
  assert.equal(
    stepSidebarWidth(SIDEBAR_WIDTH_MIN + 4, "narrow"),
    SIDEBAR_WIDTH_MIN,
  );
  assert.equal(
    stepSidebarWidth(SIDEBAR_WIDTH_MAX - 4, "widen"),
    SIDEBAR_WIDTH_MAX,
  );
  assert.equal(
    stepSidebarWidth(Number.NaN, "widen"),
    SIDEBAR_WIDTH_DEFAULT + SIDEBAR_WIDTH_STEP,
  );
});

test("handoffSidebarResizeButtonFocus moves focus with preventScroll only when active button hits min/max bound", () => {
  const calls: Array<{ target: string; options: FocusOptions | undefined }> =
    [];
  const narrowBtn = {
    focus(options?: FocusOptions) {
      calls.push({ target: "narrow", options });
    },
  };
  const widenBtn = {
    focus(options?: FocusOptions) {
      calls.push({ target: "widen", options });
    },
  };

  // Reaching min bound while narrow button is active hands focus to widen button
  assert.equal(
    handoffSidebarResizeButtonFocus(
      SIDEBAR_WIDTH_MIN + SIDEBAR_WIDTH_STEP,
      "narrow",
      narrowBtn,
      narrowBtn,
      widenBtn,
    ),
    true,
  );
  assert.deepEqual(calls, [
    { target: "widen", options: { preventScroll: true } },
  ]);

  // Reaching max bound while widen button is active hands focus to narrow button
  calls.length = 0;
  assert.equal(
    handoffSidebarResizeButtonFocus(
      SIDEBAR_WIDTH_MAX - 4,
      "widen",
      widenBtn,
      widenBtn,
      narrowBtn,
    ),
    true,
  );
  assert.deepEqual(calls, [
    { target: "narrow", options: { preventScroll: true } },
  ]);

  // Intermediate step does not hand off focus
  calls.length = 0;
  assert.equal(
    handoffSidebarResizeButtonFocus(
      SIDEBAR_WIDTH_DEFAULT,
      "narrow",
      narrowBtn,
      narrowBtn,
      widenBtn,
    ),
    false,
  );
  assert.equal(
    handoffSidebarResizeButtonFocus(
      SIDEBAR_WIDTH_DEFAULT,
      "widen",
      widenBtn,
      widenBtn,
      narrowBtn,
    ),
    false,
  );
  assert.deepEqual(calls, []);

  // Unfocused click or missing refs do not hand off focus
  assert.equal(
    handoffSidebarResizeButtonFocus(
      SIDEBAR_WIDTH_MIN + SIDEBAR_WIDTH_STEP,
      "narrow",
      null,
      narrowBtn,
      widenBtn,
    ),
    false,
  );
  assert.equal(
    handoffSidebarResizeButtonFocus(
      SIDEBAR_WIDTH_MIN + SIDEBAR_WIDTH_STEP,
      "narrow",
      narrowBtn,
      narrowBtn,
      null,
    ),
    false,
  );
  assert.deepEqual(calls, []);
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

test("useListboxNavigation helpers handle wrapping, empty lists, and disabled items", () => {
  // Basic wrapping
  assert.equal(nextListboxIndex(-1, 4, "ArrowDown"), 0);
  assert.equal(nextListboxIndex(0, 4, "ArrowDown"), 1);
  assert.equal(nextListboxIndex(3, 4, "ArrowDown"), 0);

  assert.equal(nextListboxIndex(-1, 4, "ArrowUp"), 3);
  assert.equal(nextListboxIndex(0, 4, "ArrowUp"), 3);
  assert.equal(nextListboxIndex(2, 4, "ArrowUp"), 1);

  assert.equal(nextListboxIndex(2, 4, "Home"), 0);
  assert.equal(nextListboxIndex(1, 4, "End"), 3);

  // Empty lists and unhandled keys
  assert.equal(nextListboxIndex(0, 0, "ArrowDown"), -1);
  assert.equal(nextListboxIndex(0, 0, "Home"), -1);
  assert.equal(nextListboxIndex(0, 0, "End"), -1);
  assert.equal(nextListboxIndex(0, 4, "Escape"), -1);
  assert.equal(nextListboxIndex(0, 4, "Tab"), -1);

  // Skipping disabled items
  const isDisabled = (i: number) => i === 0 || i === 2;
  assert.equal(nextListboxIndex(1, 4, "ArrowDown", isDisabled), 3);
  assert.equal(nextListboxIndex(3, 4, "ArrowDown", isDisabled), 1);
  assert.equal(nextListboxIndex(3, 4, "ArrowUp", isDisabled), 1);
  assert.equal(nextListboxIndex(1, 4, "ArrowUp", isDisabled), 3);
  assert.equal(nextListboxIndex(3, 4, "Home", isDisabled), 1);
  assert.equal(nextListboxIndex(1, 4, "End", isDisabled), 3);

  // All items disabled
  const allDisabled = () => true;
  assert.equal(nextListboxIndex(0, 3, "ArrowDown", allDisabled), -1);
  assert.equal(nextListboxIndex(0, 3, "ArrowUp", allDisabled), -1);
  assert.equal(nextListboxIndex(0, 3, "Home", allDisabled), -1);
  assert.equal(nextListboxIndex(0, 3, "End", allDisabled), -1);

  // Resolving active index
  assert.equal(resolveActiveListboxIndex(0, 0), -1);
  assert.equal(resolveActiveListboxIndex(1, 4), 1);
  assert.equal(resolveActiveListboxIndex(5, 4), 0);
  assert.equal(resolveActiveListboxIndex(-1, 4), 0);
  assert.equal(resolveActiveListboxIndex(0, 4, isDisabled), 1);
  assert.equal(resolveActiveListboxIndex(2, 4, isDisabled), 1);
  assert.equal(resolveActiveListboxIndex(3, 4, isDisabled), 3);
  assert.equal(resolveActiveListboxIndex(0, 3, allDisabled), -1);

  // Decoupling aria-selected from roving focus
  assert.equal(resolveListboxOptionSelected(1, 1, undefined), true);
  assert.equal(resolveListboxOptionSelected(0, 1, undefined), false);
  assert.equal(resolveListboxOptionSelected(1, 1, null), false);
  assert.equal(resolveListboxOptionSelected(0, 0, -1), false);
  assert.equal(resolveListboxOptionSelected(2, 0, 2), true);
  assert.equal(resolveListboxOptionSelected(0, 0, 2), false);
});

test("remote console widgets wire shared keyboard hooks and valid ARIA semantics", () => {
  const subagentSrc = readSrc("components/remote/RemoteSubagentSwitcher.tsx");
  assert.match(subagentSrc, /useMenuKeyboard\(/);
  assert.doesNotMatch(
    subagentSrc,
    /document\.addEventListener\("keydown"/,
    "RemoteSubagentSwitcher should delegate Escape handling to useMenuKeyboard",
  );
  assert.match(subagentSrc, /role="menuitemradio"/);
  assert.match(subagentSrc, /aria-checked=\{!family\.isViewingSubagent\}/);
  assert.match(subagentSrc, /aria-checked=\{isCurrent\}/);
  assert.match(
    subagentSrc,
    /<span className="remote-subagent-live-dot" aria-hidden="true" \/>/,
  );
  assert.match(subagentSrc, /className="sr-only"/);
  assert.match(
    subagentSrc,
    /<div className="remote-subagent-popover-head" role="presentation">/,
  );
  assert.match(subagentSrc, /className="remote-subagent-list"\s+role="group"/);

  const composerSrc = readSrc("components/remote/RemoteComposer.tsx");
  assert.match(composerSrc, /useMenuKeyboard\(/);
  assert.match(composerSrc, /onKeyDown=\{onAttachMenuKeyDown\}/);
  assert.match(
    composerSrc,
    /<div\s+className="remote-attach-menu-divider"\s+role="separator"\s*\/>/,
  );

  const composerHookSrc = readSrc("components/remote/useRemoteComposer.ts");
  assert.doesNotMatch(
    composerHookSrc,
    /document\.addEventListener\("keydown"/,
    "useRemoteComposer should not register a duplicate Escape listener",
  );

  const listboxHookSrc = readSrc("lib/useListboxNavigation.ts");
  assert.doesNotMatch(
    listboxHookSrc,
    /useEffect\(\(\)\s*=>\s*\{\s*setActiveIndex\(0\);\s*\},\s*\[resetKey\]\)/,
    "useListboxNavigation should reset active index synchronously during render rather than in useEffect",
  );

  const folderSrc = readSrc("components/remote/RemoteFolderBrowserModal.tsx");
  assert.match(folderSrc, /useListboxNavigation\(/);
  assert.match(folderSrc, /selectedIndex:\s*null/);
  assert.match(folderSrc, /\{\.\.\.getOptionProps\(idx\)\}/);
  assert.match(
    folderSrc,
    /className="sr-only"\s+role="status"\s+aria-live="polite"\s+aria-atomic="true"/,
  );
  assert.doesNotMatch(folderSrc, /className="remote-fs-empty" role="status"/);
  assert.doesNotMatch(
    folderSrc,
    /className="remote-fs-more-note" role="status"/,
  );

  const folderCss = readSrc("components/remote/styles/13-folder-browser.css");
  assert.doesNotMatch(
    folderCss,
    /\.remote-fs-empty,\s*\.remote-fs-more-note/,
    ".remote-fs-more-note should be decoupled from .remote-fs-empty padding",
  );
  assert.match(folderCss, /\.remote-fs-more-note\s*\{[^}]*padding:\s*4px 8px;/);

  const overhaulCss = readSrc("components/remote/styles/15-ux-overhaul.css");
  assert.match(overhaulCss, /\.remote-fs-modal \.sr-only/);

  const questionSrc = readSrc("components/remote/RemoteQuestionCard.tsx");
  assert.match(questionSrc, /role=\{isMulti \? "group" : undefined\}/);
  assert.match(
    questionSrc,
    /aria-labelledby=\{isMulti \? promptId : undefined\}/,
  );
  assert.match(
    questionSrc,
    /aria-pressed=\{isMulti \? isOptionSelected : undefined\}/,
  );
});
