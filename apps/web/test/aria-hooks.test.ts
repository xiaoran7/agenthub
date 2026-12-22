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
  getSidebarWidthPresetLabel,
  nextSidebarPresetWidth,
  nextSidebarWidthForKey,
} from "../src/lib/sidebar-resizer";
import { nextMenuFocusIndex } from "../src/lib/useMenuKeyboard";
import { getTabElementIds, nextTabIndex } from "../src/lib/useRovingTablist";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WEB_SRC_DIR = path.resolve(__dirname, "../src");

function readSrc(relPath: string): string {
  return fs.readFileSync(path.join(WEB_SRC_DIR, relPath), "utf8");
}

function collectTsxFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...collectTsxFiles(full));
    } else if (entry.name.endsWith(".tsx")) {
      out.push(full);
    }
  }
  return out;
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

test("sidebar resizer single-pointer preset cycle loops compact -> default -> wide", () => {
  assert.equal(nextSidebarPresetWidth(220), 280);
  assert.equal(nextSidebarPresetWidth(280), 380);
  assert.equal(nextSidebarPresetWidth(380), 220);
  assert.equal(nextSidebarPresetWidth(520), 220);
  assert.equal(nextSidebarPresetWidth(180), 220);

  assert.equal(getSidebarWidthPresetLabel(220), "紧凑");
  assert.equal(getSidebarWidthPresetLabel(280), "默认");
  assert.equal(getSidebarWidthPresetLabel(380), "宽屏");
});

test("useMenuKeyboard index helper wraps ArrowDown, ArrowUp, Home, and End", () => {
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

test("RemoteSidebar exposes accessible search label and vertical separator resizer", () => {
  const src = readSrc("components/remote/RemoteSidebar.tsx");
  assert.match(
    src,
    /className="remote-sidebar-search-input"[\s\S]*?aria-label=/,
  );
  assert.match(src, /className="remote-sidebar-resizer"/);
  assert.match(src, /role="separator"/);
  assert.match(src, /tabIndex=\{0\}/);
  assert.match(src, /aria-orientation="vertical"/);
  assert.match(src, /aria-valuemin=\{SIDEBAR_WIDTH_MIN\}/);
  assert.match(src, /aria-valuemax=\{SIDEBAR_WIDTH_MAX\}/);
  assert.match(src, /aria-valuenow=\{sidebarWidth\}/);
  assert.match(src, /onKeyDown=\{onResizerKeyDown\}/);
  assert.match(src, /onClick=\{onResizerClick\}/);
  assert.match(src, /onClick=\{onCycleSidebarWidth\}/);
});

test("RemoteCommandPalette and Select expose combobox ARIA and Label-in-Name close buttons", () => {
  const paletteSrc = readSrc("components/remote/RemoteCommandPalette.tsx");
  assert.match(paletteSrc, /role="combobox"/);
  assert.match(paletteSrc, /aria-expanded=\{open\}/);
  assert.match(paletteSrc, /aria-controls=\{listboxId\}/);
  assert.match(paletteSrc, /aria-autocomplete="list"/);
  assert.match(paletteSrc, /aria-activedescendant=\{activeDescendantId\}/);
  assert.match(paletteSrc, /id=\{`\$\{listboxId\}-opt-\$\{flatIndex\}`\}/);
  assert.match(
    paletteSrc,
    /aria-label="Esc [^"]*"[\s\S]*?>\s*Esc\s*<\/button>/,
  );

  const selectSrc = readSrc("components/Select.tsx");
  assert.match(
    selectSrc,
    /aria-label="完成[^"]*"[\s\S]*?>\s*完成\s*<\/button>/,
  );
});

test("menus and Runner Insights tablists wire shared ARIA hooks and direct tablist ownership", () => {
  for (const rel of [
    "components/remote/RemoteHeaderMenu.tsx",
    "components/remote/RemoteComposer.tsx",
    "components/remote/RemoteSidebarSelectors.tsx",
  ]) {
    const src = readSrc(rel);
    assert.match(src, /useMenuKeyboard/, `${rel} should use useMenuKeyboard`);
    assert.match(
      src,
      /onKeyDown=\{on\w*MenuKeyDown\}/,
      `${rel} should bind menu keydown`,
    );
  }

  const panelSrc = readSrc("components/remote/RunnerInsightsPanel.tsx");
  assert.match(
    panelSrc,
    /<div className="ri-tabs-inner" role="tablist" aria-label="洞察功能标签">/,
  );
  assert.doesNotMatch(panelSrc, /<nav[^>]*role="tablist"/);

  for (const rel of [
    "components/remote/RunnerInsightsPanel.tsx",
    "components/remote/RunnerInsightsCapabilitiesTab.tsx",
    "components/remote/RunnerInsightsUsageTab.tsx",
  ]) {
    const src = readSrc(rel);
    assert.match(src, /useRovingTablist/, `${rel} should use useRovingTablist`);
    assert.match(src, /getTabProps\(/, `${rel} should spread getTabProps`);
    assert.match(src, /getPanelProps\(/, `${rel} should spread getPanelProps`);
  }
});

test("static TSX audit finds zero unlabeled visible text/search inputs in RemoteSidebar", () => {
  const tsxFiles = collectTsxFiles(WEB_SRC_DIR);
  assert.ok(tsxFiles.length > 0, "expected TSX files under apps/web/src");

  const sidebarSrc = readSrc("components/remote/RemoteSidebar.tsx");
  const inputTags = sidebarSrc.match(/<input\b[\s\S]*?\/>/g) ?? [];
  assert.ok(
    inputTags.length >= 1,
    "expected at least one input in RemoteSidebar",
  );
  for (const tag of inputTags) {
    assert.match(
      tag,
      /(?:aria-label|aria-labelledby|id)=/,
      `unlabeled input in RemoteSidebar.tsx: ${tag}`,
    );
  }
});
