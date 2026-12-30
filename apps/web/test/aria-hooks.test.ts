import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { pasteFromLaunchClipboard } from "../src/components/remote/RemoteLaunchComposer";
import {
  LONG_CLIPBOARD_TEXT_THRESHOLD,
  parseImageMimeExtension,
  pasteFromRemoteClipboard,
} from "../src/components/remote/remote-clipboard";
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
  attachMenuListeners,
  isImeComposingEvent,
  nextMenuFocusIndex,
  normalizeMenuItemsTabIndex,
  shouldCloseMenuOnFocusOut,
  useMenuKeyboard,
} from "../src/lib/useMenuKeyboard";
import {
  nextRadioIndex,
  resolveRovingRadioIndex,
} from "../src/lib/useRovingRadiogroup";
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
  const menuPopoverSrc = readSrc("components/MenuPopover.tsx");
  assert.match(menuPopoverSrc, /useMenuKeyboard\(/);
  assert.match(menuPopoverSrc, /getDisclosureAriaProps\(/);
  assert.match(menuPopoverSrc, /"aria-haspopup": "menu"/);
  assert.match(menuPopoverSrc, /role="menu"/);
  assert.match(menuPopoverSrc, /onKeyDown=\{onMenuKeyDown\}/);

  const subagentSrc = readSrc("components/remote/RemoteSubagentSwitcher.tsx");
  assert.match(subagentSrc, /<MenuPopover\b/);
  assert.doesNotMatch(
    subagentSrc,
    /document\.addEventListener\("keydown"/,
    "RemoteSubagentSwitcher should delegate Escape handling to useMenuKeyboard via MenuPopover",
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
    /<MenuPopoverHeader className="remote-subagent-popover-head">/,
  );
  assert.match(
    subagentSrc,
    /<MenuPopoverGroup\s+className="remote-subagent-list"/,
  );

  const attachMenuSrc = readSrc("components/remote/RemoteAttachMenu.tsx");
  assert.match(attachMenuSrc, /<MenuPopover\b/);
  const sharedMenuItems = attachMenuSrc.match(/<MenuPopoverItem\b/g) ?? [];
  assert.equal(
    sharedMenuItems.length,
    3,
    "RemoteAttachMenu should render its three primary actions via MenuPopoverItem",
  );
  assert.doesNotMatch(
    attachMenuSrc,
    /document\.addEventListener\("keydown"/,
    "RemoteAttachMenu should delegate Escape handling to useMenuKeyboard via MenuPopover",
  );
  const attachMenuCloseRestoreRefs =
    attachMenuSrc.match(/closeAttachMenuAndRestoreFocus\b/g) ?? [];
  assert.ok(
    attachMenuCloseRestoreRefs.length >= 3,
    "RemoteAttachMenu should pass closeAttachMenuAndRestoreFocus to clipboard and code snippet handlers",
  );

  const composerSrc = readSrc("components/remote/RemoteComposer.tsx");
  assert.match(composerSrc, /<RemoteAttachMenu\b/);
  assert.match(composerSrc, /<RemoteAttachmentList\b/);
  assert.doesNotMatch(composerSrc, /remote-composer-attachments/);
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

test("useRovingRadiogroup helpers wrap arrow/Home/End keys and resolve focus target", () => {
  assert.equal(nextRadioIndex(0, 3, "ArrowRight"), 1);
  assert.equal(nextRadioIndex(2, 3, "ArrowRight"), 0);
  assert.equal(nextRadioIndex(0, 3, "ArrowDown"), 1);
  assert.equal(nextRadioIndex(2, 3, "ArrowDown"), 0);
  assert.equal(nextRadioIndex(-1, 3, "ArrowRight"), 0);

  assert.equal(nextRadioIndex(0, 3, "ArrowLeft"), 2);
  assert.equal(nextRadioIndex(2, 3, "ArrowLeft"), 1);
  assert.equal(nextRadioIndex(0, 3, "ArrowUp"), 2);
  assert.equal(nextRadioIndex(1, 3, "ArrowUp"), 0);
  assert.equal(nextRadioIndex(-1, 3, "ArrowLeft"), 2);

  assert.equal(nextRadioIndex(2, 3, "Home"), 0);
  assert.equal(nextRadioIndex(0, 3, "End"), 2);
  assert.equal(nextRadioIndex(0, 0, "ArrowRight"), -1);
  assert.equal(nextRadioIndex(1, 3, "Tab"), -1);
  assert.equal(nextRadioIndex(1, 3, "Enter"), -1);

  const isDisabled = (i: number) => i === 0 || i === 2;
  assert.equal(nextRadioIndex(1, 4, "ArrowRight", isDisabled), 3);
  assert.equal(nextRadioIndex(3, 4, "ArrowDown", isDisabled), 1);
  assert.equal(nextRadioIndex(3, 4, "ArrowLeft", isDisabled), 1);
  assert.equal(nextRadioIndex(1, 4, "ArrowUp", isDisabled), 3);
  assert.equal(nextRadioIndex(3, 4, "Home", isDisabled), 1);
  assert.equal(nextRadioIndex(1, 4, "End", isDisabled), 3);

  const allDisabled = () => true;
  assert.equal(nextRadioIndex(0, 3, "ArrowRight", allDisabled), -1);
  assert.equal(nextRadioIndex(0, 3, "ArrowLeft", allDisabled), -1);
  assert.equal(nextRadioIndex(0, 3, "Home", allDisabled), -1);
  assert.equal(nextRadioIndex(0, 3, "End", allDisabled), -1);

  assert.equal(resolveRovingRadioIndex(["claude", "codex", "agy"], "codex"), 1);
  assert.equal(resolveRovingRadioIndex(["claude", "codex", "agy"], "other"), 0);
  assert.equal(resolveRovingRadioIndex([], "claude"), -1);
  assert.equal(
    resolveRovingRadioIndex(
      ["claude", "codex", "agy", "acp"],
      "claude",
      isDisabled,
    ),
    1,
  );
  assert.equal(
    resolveRovingRadioIndex(["claude", "codex"], "claude", allDisabled),
    -1,
  );
});

test("RemoteWelcome, RemoteLaunchComposer, and RemoteContextCapacity wire ARIA keyboard hooks and contrast rules", () => {
  const welcomeSrc = readSrc("components/remote/RemoteWelcome.tsx");
  assert.match(welcomeSrc, /useRovingRadiogroup\(/);
  assert.match(welcomeSrc, /role="radiogroup"/);
  assert.match(welcomeSrc, /\{\.\.\.getRadioProps\(opt\.value\)\}/);

  const launchComposerSrc = readSrc(
    "components/remote/RemoteLaunchComposer.tsx",
  );
  assert.match(launchComposerSrc, /<RemoteAttachMenu\b/);
  assert.match(launchComposerSrc, /<RemoteAttachmentList\b/);
  assert.doesNotMatch(launchComposerSrc, /remote-composer-attachments/);
  assert.match(
    launchComposerSrc,
    /closeAndRestoreFocus:\s*closeAttachMenuAndRestoreFocus/,
  );
  assert.doesNotMatch(
    launchComposerSrc,
    /document\.addEventListener\("keydown"/,
    "RemoteLaunchComposer should delegate Escape handling to useMenuKeyboard",
  );
  const closeRestoreCalls =
    launchComposerSrc.match(/closeAttachMenuAndRestoreFocus\b/g) ?? [];
  assert.ok(
    closeRestoreCalls.length >= 4,
    "RemoteLaunchComposer should thread closeAttachMenuAndRestoreFocus into paste and snippet actions",
  );

  const capacitySrc = readSrc("components/RemoteContextCapacity.tsx");
  assert.match(capacitySrc, /useId\(\)/);
  assert.match(capacitySrc, /const isHidden = readOnly && !usage;/);
  const hiddenGuards =
    capacitySrc.match(
      /if \(!open \|\| isHidden \|\| typeof document === "undefined"\) return;/g,
    ) ?? [];
  assert.equal(
    hiddenGuards.length,
    2,
    "RemoteContextCapacity should guard both open effects when hidden",
  );
  assert.match(capacitySrc, /if \(isHidden\) \{\s*setOpen\(false\);\s*\}/);
  assert.match(capacitySrc, /aria-controls=\{open \? popoverId : undefined\}/);
  assert.match(capacitySrc, /aria-labelledby=\{headingId\}/);
  assert.match(capacitySrc, /tabIndex=\{-1\}/);
  assert.match(capacitySrc, /isImeComposingEvent\(/);
  assert.match(capacitySrc, /trigger\.focus\(\{ preventScroll: true \}\)/);
  assert.doesNotMatch(
    capacitySrc,
    /opacity:\s*0\.6/,
    "RemoteContextCapacity should not dim the read-only ring with inline opacity: 0.6",
  );

  const desktopCss = readSrc("components/remote/styles/desktop-content.css");
  assert.match(desktopCss, /\.remote-context-popover:focus-visible\s*\{/);
});

test("pasteFromLaunchClipboard restores trigger focus on close and focuses textarea on Ctrl+V fallback or text paste", async () => {
  // 1. Clipboard read() rejected after keyboard-opening the attach menu:
  // menu closes immediately, trigger regains focus before menuitem unmounts,
  // error prompts Ctrl+V, and focus lands in the enabled textarea.
  {
    let menuOpen = true;
    let active: "menuitem" | "trigger" | "textarea" | "body" = "menuitem";
    const focusHistory: string[] = [];
    const errors: string[] = [];

    await pasteFromLaunchClipboard({
      clipboard: {
        read: async () => {
          // While awaiting permission/read, focus must already be off the unmounted menuitem.
          assert.equal(menuOpen, false);
          assert.equal(active, "trigger");
          throw new DOMException("Permission denied", "NotAllowedError");
        },
      },
      initialPrompt: "",
      closeAndRestoreFocus: () => {
        menuOpen = false;
        active = "trigger";
        focusHistory.push("trigger");
      },
      focusTextarea: () => {
        active = "textarea";
        focusHistory.push("textarea");
      },
      onFilesSelected: () => {
        assert.fail("should not select files on rejected clipboard read");
      },
      onInitialPromptChange: () => {
        assert.fail("should not change prompt on rejected clipboard read");
      },
      onError: (msg) => {
        errors.push(msg);
      },
    });

    assert.equal(menuOpen, false);
    assert.equal(active, "textarea");
    assert.deepEqual(focusHistory, ["trigger", "textarea"]);
    assert.equal(errors.length, 1);
    assert.match(errors[0]!, /Ctrl\+V/);
  }

  // 2. Clipboard read() rejected while textarea is disabled:
  // focus stays cleanly restored on trigger rather than falling back to body.
  {
    let menuOpen = true;
    let active: "menuitem" | "trigger" | "textarea" = "menuitem";
    const errors: string[] = [];

    await pasteFromLaunchClipboard({
      clipboard: {
        read: async () => {
          throw new Error("denied");
        },
      },
      initialPrompt: "",
      closeAndRestoreFocus: () => {
        menuOpen = false;
        active = "trigger";
      },
      focusTextarea: () => {
        // Simulate disabled textarea guard in focusLaunchTextarea.
      },
      onFilesSelected: () => {},
      onInitialPromptChange: () => {},
      onError: (msg) => errors.push(msg),
    });

    assert.equal(menuOpen, false);
    assert.equal(active, "trigger");
    assert.equal(errors.length, 1);
  }

  // 3. Empty clipboard: closes menu, restores trigger focus, prompts Ctrl+V, focuses textarea.
  {
    let menuOpen = true;
    let active: "menuitem" | "trigger" | "textarea" = "menuitem";
    const errors: string[] = [];

    await pasteFromLaunchClipboard({
      clipboard: {
        read: async () => [],
        readText: async () => "",
      },
      initialPrompt: "",
      closeAndRestoreFocus: () => {
        menuOpen = false;
        active = "trigger";
      },
      focusTextarea: () => {
        active = "textarea";
      },
      onFilesSelected: () => {},
      onInitialPromptChange: () => {},
      onError: (msg) => errors.push(msg),
    });

    assert.equal(menuOpen, false);
    assert.equal(active, "textarea");
    assert.equal(errors.length, 1);
    assert.match(errors[0]!, /Ctrl\+V/);
  }

  // 4. Image clipboard item: closes menu, attaches file, and keeps focus cleanly on trigger.
  {
    let menuOpen = true;
    let active: "menuitem" | "trigger" | "textarea" = "menuitem";
    let selectedCount = 0;

    await pasteFromLaunchClipboard({
      clipboard: {
        read: async () => [
          {
            types: ["image/png"],
            getType: async () => new Blob(["png-bytes"], { type: "image/png" }),
          } as unknown as ClipboardItem,
        ],
      },
      initialPrompt: "",
      closeAndRestoreFocus: () => {
        menuOpen = false;
        active = "trigger";
      },
      focusTextarea: () => {
        active = "textarea";
      },
      onFilesSelected: (files) => {
        selectedCount = Array.isArray(files) ? files.length : files.length;
      },
      onInitialPromptChange: () => {
        assert.fail("should not change prompt when image is pasted");
      },
      onError: (msg) => {
        assert.fail(`unexpected error: ${msg}`);
      },
    });

    assert.equal(menuOpen, false);
    assert.equal(selectedCount, 1);
    assert.equal(active, "trigger");
  }

  // 5. Text clipboard item: closes menu, updates prompt, and focuses textarea.
  {
    let menuOpen = true;
    let active: "menuitem" | "trigger" | "textarea" = "menuitem";
    let updatedPrompt = "";

    await pasteFromLaunchClipboard({
      clipboard: {
        read: async () => [],
        readText: async () => "hello",
      },
      initialPrompt: "prefix ",
      closeAndRestoreFocus: () => {
        menuOpen = false;
        active = "trigger";
      },
      focusTextarea: () => {
        active = "textarea";
      },
      onFilesSelected: () => {
        assert.fail("should not select files on text paste");
      },
      onInitialPromptChange: (value) => {
        updatedPrompt = value;
      },
      onError: (msg) => {
        assert.fail(`unexpected error: ${msg}`);
      },
    });

    assert.equal(menuOpen, false);
    assert.equal(updatedPrompt, "prefix hello");
    assert.equal(active, "textarea");
  }
});

test("pasteFromRemoteClipboard strips image MIME + suffixes, converts long text above 8192 chars, and handles unsupported clipboard", async () => {
  assert.equal(parseImageMimeExtension("image/svg+xml"), "svg");
  assert.equal(parseImageMimeExtension("image/png"), "png");
  assert.equal(parseImageMimeExtension("image/jpeg; charset=utf-8"), "jpeg");
  assert.equal(parseImageMimeExtension("image/"), "png");

  // 1. Image MIME subtype with + suffix produces clean file extension and invokes onAfterImagePaste.
  {
    const selectedFiles: File[] = [];
    let afterImageCalls = 0;
    await pasteFromRemoteClipboard({
      clipboard: {
        read: async () => [
          {
            types: ["image/svg+xml"],
            getType: async () =>
              new Blob(["<svg/>"], { type: "image/svg+xml" }),
          } as unknown as ClipboardItem,
        ],
      },
      onFilesSelected: (files) => {
        selectedFiles.push(...files);
      },
      onTextPaste: () => {
        assert.fail("should not paste text when image is present");
      },
      onAfterImagePaste: () => {
        afterImageCalls += 1;
      },
      onError: (msg) => {
        assert.fail(`unexpected error: ${msg}`);
      },
      readErrorMessage: "read failed",
    });

    assert.equal(selectedFiles.length, 1);
    assert.match(selectedFiles[0]!.name, /^clipboard-\d+\.svg$/);
    assert.equal(selectedFiles[0]!.type, "image/svg+xml");
    assert.equal(afterImageCalls, 1);
  }

  // 2. Long text exceeding 8192 characters is converted to a .txt File when threshold is set.
  {
    const longText = "a".repeat(LONG_CLIPBOARD_TEXT_THRESHOLD + 1);
    const selectedFiles: File[] = [];
    let afterTextCalls = 0;
    await pasteFromRemoteClipboard({
      clipboard: {
        read: async () => [],
        readText: async () => longText,
      },
      longTextFileThreshold: LONG_CLIPBOARD_TEXT_THRESHOLD,
      onFilesSelected: (files) => {
        selectedFiles.push(...files);
      },
      onTextPaste: () => {
        assert.fail("should convert long text to file instead of inline paste");
      },
      onAfterTextPaste: () => {
        afterTextCalls += 1;
      },
      onError: (msg) => {
        assert.fail(`unexpected error: ${msg}`);
      },
      readErrorMessage: "read failed",
    });

    assert.equal(selectedFiles.length, 1);
    assert.match(selectedFiles[0]!.name, /^clipboard-\d+\.txt$/);
    assert.equal(selectedFiles[0]!.type, "text/plain");
    assert.equal(await selectedFiles[0]!.text(), longText);
    assert.equal(afterTextCalls, 1);
  }

  // 3. Unsupported clipboard reports unsupportedErrorMessage and exits early without onEmpty.
  {
    const errors: string[] = [];
    let emptyCalled = false;
    await pasteFromRemoteClipboard({
      clipboard: undefined,
      onFilesSelected: () => {},
      onTextPaste: () => {},
      onEmpty: () => {
        emptyCalled = true;
      },
      onError: (msg) => errors.push(msg),
      unsupportedErrorMessage: "clipboard unsupported",
      readErrorMessage: "read failed",
    });

    assert.deepEqual(errors, ["clipboard unsupported"]);
    assert.equal(emptyCalled, false);
  }

  // 4. Partial Clipboard API with only writeText (no read / readText) reports readErrorMessage.
  {
    const errors: string[] = [];
    let readErrorCalls = 0;
    let emptyCalled = false;
    await pasteFromRemoteClipboard({
      clipboard: {
        writeText: async () => {},
      },
      onFilesSelected: () => {},
      onTextPaste: () => {},
      onEmpty: () => {
        emptyCalled = true;
      },
      onReadError: () => {
        readErrorCalls += 1;
      },
      onError: (msg) => errors.push(msg),
      unsupportedErrorMessage: "clipboard unsupported",
      readErrorMessage: "read failed",
    });

    assert.deepEqual(errors, ["read failed"]);
    assert.equal(readErrorCalls, 1);
    assert.equal(emptyCalled, false);
  }

  // 5. Partial Clipboard API where read() returns text/plain without image and readText is missing reports readErrorMessage.
  {
    const errors: string[] = [];
    let readErrorCalls = 0;
    let emptyCalled = false;
    await pasteFromRemoteClipboard({
      clipboard: {
        read: async () => [
          {
            types: ["text/plain"],
            getType: async () => new Blob(["hello"], { type: "text/plain" }),
          } as unknown as ClipboardItem,
        ],
      },
      onFilesSelected: () => {
        assert.fail("should not select files when no image is present");
      },
      onTextPaste: () => {
        assert.fail("should not paste text when readText is missing");
      },
      onEmpty: () => {
        emptyCalled = true;
      },
      onReadError: () => {
        readErrorCalls += 1;
      },
      onError: (msg) => errors.push(msg),
      unsupportedErrorMessage: "clipboard unsupported",
      readErrorMessage: "read failed",
    });

    assert.deepEqual(errors, ["read failed"]);
    assert.equal(readErrorCalls, 1);
    assert.equal(emptyCalled, false);
  }

  // 6. Truly empty clipboard (readText returns "") preserves silent empty behavior when emptyErrorMessage is omitted.
  {
    const errors: string[] = [];
    let readErrorCalls = 0;
    let emptyCalls = 0;
    await pasteFromRemoteClipboard({
      clipboard: {
        read: async () => [],
        readText: async () => "",
      },
      onFilesSelected: () => {},
      onTextPaste: () => {},
      onEmpty: () => {
        emptyCalls += 1;
      },
      onReadError: () => {
        readErrorCalls += 1;
      },
      onError: (msg) => errors.push(msg),
      unsupportedErrorMessage: "clipboard unsupported",
      readErrorMessage: "read failed",
    });

    assert.deepEqual(errors, []);
    assert.equal(readErrorCalls, 0);
    assert.equal(emptyCalls, 1);
  }
});

test("useMenuKeyboard closes on Tab/focusout without restoring trigger focus and stops consuming external Escape", () => {
  type Listener = (event: unknown) => void;
  interface FakeNode {
    name: string;
    children: FakeNode[];
    contains: (target: unknown) => boolean;
    addEventListener: (type: string, fn: Listener) => void;
    removeEventListener: (type: string, fn: Listener) => void;
    dispatch: (type: string, event: Record<string, unknown>) => void;
  }
  const makeNode = (name: string): FakeNode => {
    const children: FakeNode[] = [];
    const listeners = new Map<string, Set<Listener>>();
    const node: FakeNode = {
      name,
      children,
      contains(target: unknown): boolean {
        if (target === node) return true;
        return children.some((child) => child.contains(target));
      },
      addEventListener(type: string, fn: Listener) {
        let set = listeners.get(type);
        if (!set) {
          set = new Set();
          listeners.set(type, set);
        }
        set.add(fn);
      },
      removeEventListener(type: string, fn: Listener) {
        listeners.get(type)?.delete(fn);
      },
      dispatch(type: string, event: Record<string, unknown>) {
        for (const fn of [...(listeners.get(type) ?? [])]) {
          fn(event);
        }
      },
    };
    return node;
  };

  const trigger = makeNode("trigger");
  const menu = makeNode("menu");
  const item1 = makeNode("item1");
  const item2 = makeNode("item2");
  menu.children.push(item1, item2);
  const externalControl = makeNode("externalControl");

  // Pure helper checks
  assert.equal(
    shouldCloseMenuOnFocusOut(menu, trigger, item2 as unknown as Node, false),
    false,
  );
  assert.equal(
    shouldCloseMenuOnFocusOut(menu, trigger, item2 as unknown as Node, true),
    false,
  );
  assert.equal(
    shouldCloseMenuOnFocusOut(menu, trigger, trigger as unknown as Node, false),
    false,
  );
  assert.equal(
    shouldCloseMenuOnFocusOut(menu, trigger, trigger as unknown as Node, true),
    true,
  );
  assert.equal(
    shouldCloseMenuOnFocusOut(
      menu,
      trigger,
      externalControl as unknown as Node,
      false,
    ),
    true,
  );
  assert.equal(shouldCloseMenuOnFocusOut(menu, trigger, null, false), true);

  // Full Tab-away + external Escape scenario
  const docListeners = new Map<string, Set<Listener>>();
  const doc = {
    activeElement: item1 as unknown as Element | null,
    addEventListener(type: string, fn: Listener) {
      let set = docListeners.get(type);
      if (!set) {
        set = new Set();
        docListeners.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener(type: string, fn: Listener) {
      docListeners.get(type)?.delete(fn);
    },
    dispatch(type: string, event: Record<string, unknown>) {
      for (const fn of [...(docListeners.get(type) ?? [])]) {
        fn(event);
      }
    },
  };

  let open = true;
  let closeCalls = 0;
  let restoreFocusCalls = 0;
  let pendingTabExit = true;
  let detach = () => {};

  const onClose = () => {
    closeCalls += 1;
    open = false;
    detach();
  };

  detach = attachMenuListeners({
    doc: doc as unknown as Document,
    getMenu: () => menu as unknown as HTMLElement,
    getTrigger: () => trigger as unknown as HTMLElement,
    moveFocus: () => false,
    onClose,
    closeAndRestoreFocus: () => {
      restoreFocusCalls += 1;
      onClose();
    },
    isTabExitPending: () => pendingTabExit,
    clearPendingTabExit: () => {
      pendingTabExit = false;
    },
  });

  // 1. Tab leaves first menu item -> focus moves to externalControl; menu closes via onClose (NOT closeAndRestoreFocus).
  doc.activeElement = externalControl as unknown as Element;
  menu.dispatch("focusout", { relatedTarget: externalControl });

  assert.equal(open, false);
  assert.equal(closeCalls, 1);
  assert.equal(restoreFocusCalls, 0);
  assert.equal(doc.activeElement, externalControl);

  // 2. Subsequent Escape on externalControl must NOT be consumed by the closed menu.
  let escapePrevented = false;
  let escapeStopped = false;
  doc.dispatch("keydown", {
    key: "Escape",
    defaultPrevented: false,
    preventDefault: () => {
      escapePrevented = true;
    },
    stopPropagation: () => {
      escapeStopped = true;
    },
  });
  assert.equal(escapePrevented, false);
  assert.equal(escapeStopped, false);
  assert.equal(restoreFocusCalls, 0);
  assert.equal(doc.activeElement, externalControl);

  // 3. Re-open and Shift+Tab from item1 back to trigger: closes via onClose without restoreFocus.
  open = true;
  closeCalls = 0;
  pendingTabExit = true;
  detach = attachMenuListeners({
    doc: doc as unknown as Document,
    getMenu: () => menu as unknown as HTMLElement,
    getTrigger: () => trigger as unknown as HTMLElement,
    moveFocus: () => false,
    onClose,
    closeAndRestoreFocus: () => {
      restoreFocusCalls += 1;
      onClose();
    },
    isTabExitPending: () => pendingTabExit,
    clearPendingTabExit: () => {
      pendingTabExit = false;
    },
  });

  doc.activeElement = trigger as unknown as Element;
  menu.dispatch("focusout", { relatedTarget: trigger });
  assert.equal(open, false);
  assert.equal(closeCalls, 1);
  assert.equal(restoreFocusCalls, 0);

  // 4. Re-open and focus moves to trigger via mouse click (pendingTabExit=false): stays open for trigger onClick toggle.
  open = true;
  closeCalls = 0;
  pendingTabExit = false;
  detach = attachMenuListeners({
    doc: doc as unknown as Document,
    getMenu: () => menu as unknown as HTMLElement,
    getTrigger: () => trigger as unknown as HTMLElement,
    moveFocus: () => false,
    onClose,
    closeAndRestoreFocus: () => {
      restoreFocusCalls += 1;
      onClose();
    },
    isTabExitPending: () => pendingTabExit,
    clearPendingTabExit: () => {
      pendingTabExit = false;
    },
  });

  menu.dispatch("focusout", { relatedTarget: trigger });
  assert.equal(open, true);
  assert.equal(closeCalls, 0);

  // 5. While open with focus on trigger, Tabbing to externalControl triggers document focusin and closes menu.
  doc.activeElement = externalControl as unknown as Element;
  doc.dispatch("focusin", { target: externalControl });
  assert.equal(open, false);
  assert.equal(closeCalls, 1);
  assert.equal(restoreFocusCalls, 0);
});

test("normalizeMenuItemsTabIndex and useMenuKeyboard harden Tab exit and trigger focus restoration", async () => {
  const React = await import("react");
  const internals = (
    React.default as unknown as {
      __CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE: {
        H: unknown;
      };
    }
  ).__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE;

  interface FakeItem {
    attrs: Map<string, string>;
    getAttribute: (name: string) => string | null;
    setAttribute: (name: string, value: string) => void;
  }
  const makeItem = (initialTabIndex?: string): FakeItem => {
    const attrs = new Map<string, string>();
    if (initialTabIndex !== undefined) attrs.set("tabindex", initialTabIndex);
    return {
      attrs,
      getAttribute: (name) => attrs.get(name) ?? null,
      setAttribute: (name, value) => {
        attrs.set(name, value);
      },
    };
  };

  const itemMissingTabIndex = makeItem();
  const itemZeroTabIndex = makeItem("0");
  const itemAlreadyMinusOne = makeItem("-1");
  const items: FakeItem[] = [
    itemMissingTabIndex,
    itemZeroTabIndex,
    itemAlreadyMinusOne,
  ];
  const fakeMenu = {
    querySelectorAll: () => items,
    addEventListener() {},
    removeEventListener() {},
    contains: () => false,
  };

  // Pure helper normalizes only items missing tabindex="-1"
  assert.equal(normalizeMenuItemsTabIndex(null), 0);
  assert.equal(
    normalizeMenuItemsTabIndex(fakeMenu as unknown as HTMLElement),
    2,
  );
  assert.equal(itemMissingTabIndex.getAttribute("tabindex"), "-1");
  assert.equal(itemZeroTabIndex.getAttribute("tabindex"), "-1");
  assert.equal(itemAlreadyMinusOne.getAttribute("tabindex"), "-1");
  assert.equal(
    normalizeMenuItemsTabIndex(fakeMenu as unknown as HTMLElement),
    0,
  );

  // Hook normalizes dynamically injected items on Tab keydown and restores focus only when trigger is connected
  const dynamicItem = makeItem();
  items.push(dynamicItem);

  const originalDocument = globalThis.document;
  Object.defineProperty(globalThis, "document", {
    configurable: true,
    value: {
      activeElement: null,
      addEventListener() {},
      removeEventListener() {},
    },
  });

  let closeCalls = 0;
  let focusCalls = 0;
  const trigger = {
    isConnected: true,
    focus(opts?: { preventScroll?: boolean }) {
      assert.equal(opts?.preventScroll, true);
      focusCalls += 1;
    },
  };

  const refs: Array<{ current: unknown }> = [];
  let refCursor = 0;
  const effects: Array<() => void | (() => void)> = [];
  const prev = internals.H;
  internals.H = {
    useRef<R>(initial: R) {
      const idx = refCursor++;
      if (!refs[idx]) refs[idx] = { current: initial };
      return refs[idx];
    },
    useCallback<F>(fn: F) {
      return fn;
    },
    useEffect(fn: () => void | (() => void)) {
      effects.push(fn);
    },
  };

  let hookResult: ReturnType<typeof useMenuKeyboard>;
  try {
    hookResult = useMenuKeyboard({
      open: true,
      menuRef: { current: fakeMenu as unknown as HTMLElement },
      triggerRef: { current: trigger as unknown as HTMLElement },
      onClose: () => {
        closeCalls += 1;
      },
      autoFocusFirst: false,
    });
  } finally {
    internals.H = prev;
  }

  const cleanups: Array<() => void> = [];
  try {
    for (const eff of effects) {
      const cleanup = eff();
      if (typeof cleanup === "function") cleanups.push(cleanup);
    }
    assert.equal(
      dynamicItem.getAttribute("tabindex"),
      "-1",
      "Opening menu should normalize custom menuitem without tabindex",
    );

    // Inject another custom item after open, then press Tab
    const lateItem = makeItem("0");
    items.push(lateItem);
    hookResult.onMenuKeyDown({
      key: "Tab",
      currentTarget: fakeMenu as unknown as HTMLElement,
      preventDefault() {},
      stopPropagation() {},
    } as unknown as React.KeyboardEvent<HTMLElement>);
    assert.equal(
      lateItem.getAttribute("tabindex"),
      "-1",
      "Tab keydown should normalize late-mounted custom menuitem before browser focus traversal",
    );

    // Wait for Tab fallback timer to close menu without restoring trigger focus
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(closeCalls, 1);
    assert.equal(focusCalls, 0);

    // closeAndRestoreFocus focuses connected trigger and safely skips disconnected trigger
    hookResult.closeAndRestoreFocus();
    assert.equal(closeCalls, 2);
    assert.equal(focusCalls, 1);

    trigger.isConnected = false;
    hookResult.closeAndRestoreFocus();
    assert.equal(closeCalls, 3);
    assert.equal(focusCalls, 1);
  } finally {
    for (const cleanup of cleanups) cleanup();
    if (originalDocument === undefined) {
      Reflect.deleteProperty(globalThis, "document");
    } else {
      Object.defineProperty(globalThis, "document", {
        configurable: true,
        value: originalDocument,
      });
    }
  }
});
