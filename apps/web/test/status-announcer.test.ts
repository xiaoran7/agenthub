import assert from "node:assert/strict";
import test from "node:test";
import React, { createElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import {
  StatusAnnouncerProvider,
  createStatusAnnouncerController,
} from "../src/components/StatusAnnouncer";
import { RemoteHeaderMenu } from "../src/components/remote/RemoteHeaderMenu";
import { performClipboardCopy } from "../src/lib/useClipboardCopy";
import {
  DEFAULT_FILTER_ANNOUNCE_DELAY_MS,
  createDebouncedFilterAnnouncer,
  formatPluginFilterAnnouncement,
  formatSessionFilterAnnouncement,
} from "../src/lib/useDebouncedFilterAnnouncement";
import type { RemoteSession } from "@xiaoran7/agenthub-remote-core/fold";

type AnyReactElement = ReactElement<Record<string, unknown>>;

function findElement(
  node: ReactNode,
  predicate: (el: AnyReactElement) => boolean,
): AnyReactElement | null {
  if (!node || typeof node !== "object") return null;
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findElement(child, predicate);
      if (found) return found;
    }
    return null;
  }
  const el = node as AnyReactElement;
  if (predicate(el)) return el;
  if (typeof el.props?.renderTrigger === "function") {
    const triggerTree = (
      el.props.renderTrigger as (props: {
        ref: { current: null };
        ariaProps: Record<string, unknown>;
        menuId: string;
      }) => ReactNode
    )({
      ref: { current: null },
      ariaProps: { "aria-haspopup": "menu", "aria-expanded": false },
      menuId: "",
    });
    const inTrigger = findElement(triggerTree, predicate);
    if (inTrigger) return inTrigger;
  }
  return findElement(el.props?.children as ReactNode, predicate);
}

test("StatusAnnouncerProvider mounts a persistent empty sr-only polite live region on initial render", () => {
  const markup = renderToStaticMarkup(
    createElement(
      StatusAnnouncerProvider,
      null,
      createElement("main", null, "content"),
    ),
  );
  assert.equal(
    markup,
    '<main>content</main><div class="sr-only" role="status" aria-live="polite" aria-atomic="true"></div>',
  );
});

test("createStatusAnnouncerController clears and re-applies identical consecutive announcements and cancels cleanly on dispose", () => {
  const emitted: string[] = [];
  let pendingCallback: (() => void) | null = null;
  let cancelCount = 0;

  const controller = createStatusAnnouncerController({
    onChange: (msg) => emitted.push(msg),
    schedule: (cb) => {
      pendingCallback = cb;
      return () => {
        cancelCount += 1;
        if (pendingCallback === cb) pendingCallback = null;
      };
    },
  });

  // Blank messages are ignored
  controller.announce("   ");
  assert.deepEqual(emitted, []);

  // First announcement fires immediately
  controller.announce("已复制代码");
  assert.deepEqual(emitted, ["已复制代码"]);
  assert.equal(pendingCallback, null);

  // Repeated identical announcement clears immediately and re-applies on next frame
  controller.announce("已复制代码");
  assert.deepEqual(emitted, ["已复制代码", ""]);
  assert.ok(pendingCallback, "Expected next-frame callback to be scheduled");
  (pendingCallback as () => void)();
  assert.deepEqual(emitted, ["已复制代码", "", "已复制代码"]);

  // Repeat again, then dispose before next frame -> callback cancelled, no stale update
  controller.announce("已复制代码");
  assert.deepEqual(emitted, ["已复制代码", "", "已复制代码", ""]);
  assert.ok(pendingCallback);
  controller.dispose();
  assert.equal(cancelCount, 1);
  assert.equal(pendingCallback, null);

  // Post-dispose announcements are ignored
  controller.announce("已复制会话 ID");
  assert.deepEqual(emitted, ["已复制代码", "", "已复制代码", ""]);
});

test("performClipboardCopy announces on success and stays silent on failure", async () => {
  const announcements: string[] = [];

  const ok = await performClipboardCopy({
    text: "session-123",
    announcement: "已复制会话 ID",
    announce: (msg) => announcements.push(msg),
    copyImpl: async () => true,
  });
  assert.equal(ok, true);
  assert.deepEqual(announcements, ["已复制会话 ID"]);

  const failed = await performClipboardCopy({
    text: "session-123",
    announcement: "已复制会话 ID",
    announce: (msg) => announcements.push(msg),
    copyImpl: async () => false,
  });
  assert.equal(failed, false);
  assert.deepEqual(announcements, ["已复制会话 ID"]);
});

test("RemoteHeaderMenu closes and unmounts its menu after copying session ID while root announcer retains the status message", async () => {
  const internals = (
    React as unknown as {
      __CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE: {
        H: unknown;
      };
    }
  ).__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE;

  const stateSlots: unknown[] = [];
  const refSlots: Array<{ current: unknown }> = [];
  const memoSlots: Array<{
    value: unknown;
    deps: readonly unknown[] | undefined;
  }> = [];
  let initialized = false;
  let stateCursor = 0;
  let refCursor = 0;
  let memoCursor = 0;

  const dispatcher = {
    useState<S>(initial: S | (() => S)) {
      const idx = stateCursor++;
      if (!initialized) {
        stateSlots[idx] =
          typeof initial === "function" ? (initial as () => S)() : initial;
      }
      const setState = (next: S | ((prev: S) => S)) => {
        stateSlots[idx] =
          typeof next === "function"
            ? (next as (prev: S) => S)(stateSlots[idx] as S)
            : next;
      };
      return [stateSlots[idx] as S, setState] as const;
    },
    useRef<R>(initial: R) {
      const idx = refCursor++;
      if (!initialized) {
        refSlots[idx] = { current: initial };
      }
      return refSlots[idx] as { current: R };
    },
    useCallback<F>(fn: F, deps?: readonly unknown[]) {
      const idx = memoCursor++;
      if (!memoSlots[idx]) {
        memoSlots[idx] = { value: fn, deps };
      }
      return memoSlots[idx]!.value as F;
    },
    useEffect() {},
  };

  let rootLiveRegionText = "";
  const rootController = createStatusAnnouncerController({
    onChange: (msg) => {
      rootLiveRegionText = msg;
    },
  });

  const session = {
    runner_id: "runner-1",
    online: true,
    provider: "codex",
    binding: {
      hub_session_id: "hub-1",
      host_generation: "gen-1",
      provider_session_id: "thread-1",
      workspace_path: "/work/repo",
      control_connected: true,
      execution_state: "idle",
      created_at: "2026-12-20T00:00:00Z",
      updated_at: "2026-12-20T00:00:00Z",
    },
  } as unknown as RemoteSession;

  let copyPromise: Promise<boolean> | undefined;
  const renderMenu = () => {
    stateCursor = 0;
    refCursor = 0;
    memoCursor = 0;
    const prev = internals.H;
    internals.H = dispatcher;
    let tree: ReactElement | null;
    try {
      tree = RemoteHeaderMenu({
        selectedSessionKey: "runner-1/hub-1",
        session,
        connected: true,
        codexSession: true,
        canTakeControl: false,
        canReleaseControl: false,
        canDetachSession: false,
        releasingControl: false,
        busy: false,
        copiedSessionId: null,
        onCopySessionId: (id) => {
          copyPromise = performClipboardCopy({
            text: id,
            announcement: "已复制会话 ID",
            announce: rootController.announce,
            copyImpl: async () => true,
          });
        },
        onReconnect: () => {},
        onReleaseControl: () => {},
        onDetachSession: () => {},
      });
    } finally {
      internals.H = prev;
    }
    initialized = true;
    return {
      tree,
      markup: tree ? renderToStaticMarkup(tree) : "",
    };
  };

  try {
    // Open the overflow menu
    const closed = renderMenu();
    const triggerBtn = findElement(
      closed.tree,
      (el) => el.type === "button" && el.props["aria-label"] === "更多会话操作",
    );
    assert.ok(triggerBtn, "Expected overflow menu trigger button");
    (triggerBtn.props.onClick as () => void)();

    const opened = renderMenu();
    assert.match(opened.markup, /role="menu"/);
    const copyMenuItem = findElement(
      opened.tree,
      (el) => el.type === "button" && el.props.role === "menuitem",
    );
    assert.ok(copyMenuItem, "Expected copy session ID menu item");

    // Click copy item: menu closes immediately, async copy finishes after close
    (
      copyMenuItem.props.onClick as (e: { stopPropagation: () => void }) => void
    )({
      stopPropagation: () => {},
    });
    const afterClick = renderMenu();
    assert.doesNotMatch(
      afterClick.markup,
      /role="menu"/,
      "Menu should unmount immediately after clicking copy session ID",
    );

    assert.ok(copyPromise, "Expected clipboard copy to be initiated");
    assert.equal(await copyPromise, true);
    assert.equal(
      rootLiveRegionText,
      "已复制会话 ID",
      "Root live region must still receive the announcement after menu closes",
    );
  } finally {
    rootController.dispose();
  }
});

test("createDebouncedFilterAnnouncer suppresses initial mount, debounces changes, and cancels on dispose", () => {
  assert.ok(
    DEFAULT_FILTER_ANNOUNCE_DELAY_MS >= 250 &&
      DEFAULT_FILTER_ANNOUNCE_DELAY_MS <= 300,
    "Debounce delay should be between 250ms and 300ms",
  );

  const announced: string[] = [];
  let nextTimerId = 1;
  const timers = new Map<number, { cb: () => void; ms: number }>();

  const announcer = createDebouncedFilterAnnouncer({
    initialFilterKey: "\0all",
    announce: (msg) => announced.push(msg),
    delayMs: DEFAULT_FILTER_ANNOUNCE_DELAY_MS,
    setTimer: (cb, ms) => {
      const id = nextTimerId++;
      timers.set(id, { cb, ms });
      return id;
    },
    clearTimer: (id) => {
      timers.delete(id as number);
    },
  });

  // Initial mount update with unchanged filter key emits zero announcements
  announcer.update(
    "\0all",
    formatPluginFilterAnnouncement({ installedCount: 2, catalogCount: 3 }),
    true,
  );
  assert.equal(timers.size, 0);
  assert.deepEqual(announced, []);

  // Rapid typing coalesces into a single debounced announcement
  announcer.update(
    "m\0all",
    formatPluginFilterAnnouncement({ installedCount: 1, catalogCount: 2 }),
    true,
  );
  announcer.update(
    "mag\0all",
    formatPluginFilterAnnouncement({ installedCount: 1, catalogCount: 0 }),
    true,
  );
  assert.equal(timers.size, 1);
  assert.deepEqual(announced, []);

  const [entry] = [...timers.values()];
  assert.equal(entry!.ms, DEFAULT_FILTER_ANNOUNCE_DELAY_MS);
  entry!.cb();
  timers.clear();
  assert.deepEqual(announced, ["已筛选出 1 个已安装插件，0 个可用插件。"]);

  // Empty match state announcement
  announcer.update(
    "zzz\0all",
    formatPluginFilterAnnouncement({ installedCount: 0, catalogCount: 0 }),
    true,
  );
  const [emptyEntry] = [...timers.values()];
  emptyEntry!.cb();
  timers.clear();
  assert.deepEqual(announced, [
    "已筛选出 1 个已安装插件，0 个可用插件。",
    "没有匹配当前筛选条件的插件。",
  ]);

  announcer.update("same", "search results", true);
  assert.equal(timers.size, 1);
  announcer.update("same", "results are hidden", false);
  assert.equal(timers.size, 0);
  announcer.update("same", "unchanged after reopening", true);
  assert.equal(timers.size, 0);

  // Dispose cancels pending timer cleanly
  announcer.update(
    "codex\0agent",
    formatPluginFilterAnnouncement({ installedCount: 1, catalogCount: 1 }),
    true,
  );
  assert.equal(timers.size, 1);
  announcer.dispose();
  assert.equal(timers.size, 0);
  assert.equal(announced.length, 2);
});

test("formatSessionFilterAnnouncement formats non-empty and empty session filter results accurately", () => {
  assert.equal(
    formatSessionFilterAnnouncement({
      query: "auth",
      matchCount: 3,
      activeDeviceOnline: true,
      providerFilter: "all",
      currentAgentName: "全部",
    }),
    "找到 3 个匹配会话",
  );
  assert.equal(
    formatSessionFilterAnnouncement({
      query: "nonexistent",
      matchCount: 0,
      activeDeviceOnline: true,
      providerFilter: "all",
      currentAgentName: "全部",
    }),
    '未找到与 "nonexistent" 匹配的会话',
  );
  assert.equal(
    formatSessionFilterAnnouncement({
      query: "",
      matchCount: 5,
      activeDeviceOnline: true,
      providerFilter: "all",
      currentAgentName: "全部",
    }),
    "当前显示 5 个会话",
  );
  assert.equal(
    formatSessionFilterAnnouncement({
      query: "",
      matchCount: 0,
      activeDeviceOnline: true,
      providerFilter: "codex",
      currentAgentName: "Codex",
    }),
    "暂无 Codex 的会话",
  );
});
