import assert from "node:assert/strict";
import test from "node:test";
import React, { createElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import {
  StatusAnnouncerProvider,
  createStatusAnnouncerController,
} from "../src/components/StatusAnnouncer";
import { MenuPopover, MenuPopoverItem } from "../src/components/MenuPopover";
import { RemoteHeaderMenu } from "../src/components/remote/RemoteHeaderMenu";
import {
  RemoteFindInChatBar,
  useFindInSessionBar,
} from "../src/components/remote/RemoteFindInChatBar";
import { RunnerInsightsCapabilitiesTab } from "../src/components/remote/RunnerInsightsCapabilitiesTab";
import { SegmentedToggleGroup } from "../src/components/remote/SegmentedToggleGroup";
import {
  AuditSettingsSection,
  formatAuditScopeStatusAnnouncement,
} from "../src/components/settings/AuditSettingsSection";
import { performClipboardCopy } from "../src/lib/useClipboardCopy";
import {
  DEFAULT_FILTER_ANNOUNCE_DELAY_MS,
  createDebouncedFilterAnnouncer,
  formatCapabilitiesFilterAnnouncement,
  formatFindInChatAnnouncement,
  formatPluginFilterAnnouncement,
  formatSessionFilterAnnouncement,
} from "../src/lib/useDebouncedFilterAnnouncement";
import type { RemoteCapabilitiesSnapshot } from "@agent-pulse/contracts/insights";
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
    const menuPopoverEl = findElement(
      opened.tree,
      (el) => el.type === MenuPopover,
    );
    assert.ok(menuPopoverEl, "Expected MenuPopover in RemoteHeaderMenu");
    const copyMenuItem = findElement(
      opened.tree,
      (el) => el.type === MenuPopoverItem,
    );
    assert.ok(copyMenuItem, "Expected copy session ID menu item");

    // Click copy item via MenuPopoverItem with MenuPopover close context: menu closes immediately, async copy finishes after close
    const closeMenu = menuPopoverEl.props.onClose as () => void;
    const prev = internals.H;
    internals.H = {
      ...dispatcher,
      useContext: () => ({
        menuId: "menu-copy",
        closeMenu,
        closeAndRestoreFocus: closeMenu,
      }),
    };
    let copyButtonEl: ReactElement;
    try {
      copyButtonEl = MenuPopoverItem(
        copyMenuItem.props as Parameters<typeof MenuPopoverItem>[0],
      );
    } finally {
      internals.H = prev;
    }
    (
      copyButtonEl.props as {
        onClick: (e: { stopPropagation: () => void }) => void;
      }
    ).onClick({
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

test("createDebouncedFilterAnnouncer with deferWhileDisabled defers changes made while disabled and resumes interrupted announcements without announcing initial mount", () => {
  const announced: string[] = [];
  let nextTimerId = 1;
  const timers = new Map<number, { cb: () => void; ms: number }>();

  const announcer = createDebouncedFilterAnnouncer({
    initialFilterKey: "\0all",
    announce: (msg) => announced.push(msg),
    delayMs: DEFAULT_FILTER_ANNOUNCE_DELAY_MS,
    deferWhileDisabled: true,
    setTimer: (cb, ms) => {
      const id = nextTimerId++;
      timers.set(id, { cb, ms });
      return id;
    },
    clearTimer: (id) => {
      timers.delete(id as number);
    },
  });

  // Initial mount while loading -> ready with unchanged key stays silent
  announcer.update("\0all", "loading", false);
  assert.equal(timers.size, 0);
  announcer.update("\0all", "initial ready", true);
  assert.equal(timers.size, 0);
  assert.deepEqual(announced, []);

  // Filter changed during loading -> announces latest result when ready
  announcer.update("a\0all", "stale while loading", false);
  assert.equal(timers.size, 0);
  announcer.update("a\0all", "fresh result for a", true);
  assert.equal(timers.size, 1);
  const [deferredEntry] = [...timers.values()];
  deferredEntry!.cb();
  timers.clear();
  assert.deepEqual(announced, ["fresh result for a"]);

  // Refreshing without changing the already-announced key stays silent
  announcer.update("a\0all", "refreshing", false);
  assert.equal(timers.size, 0);
  announcer.update("a\0all", "refreshed same key", true);
  assert.equal(timers.size, 0);
  assert.deepEqual(announced, ["fresh result for a"]);

  // Queued announcement interrupted by loading -> re-schedules and announces latest when ready
  announcer.update("b\0all", "initial result for b", true);
  assert.equal(timers.size, 1);
  announcer.update("b\0all", "interrupted by loading", false);
  assert.equal(timers.size, 0);
  announcer.update("b\0all", "updated result for b", true);
  assert.equal(timers.size, 1);
  const [resumedEntry] = [...timers.values()];
  resumedEntry!.cb();
  timers.clear();
  assert.deepEqual(announced, ["fresh result for a", "updated result for b"]);

  announcer.dispose();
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

test("formatCapabilitiesFilterAnnouncement formats zero-result, all, and category-specific announcements", () => {
  assert.equal(
    formatCapabilitiesFilterAnnouncement({
      filter: "all",
      query: "",
      mcpCount: 2,
      skillsCount: 3,
      hooksCount: 1,
    }),
    "已筛选出 2 个 MCP 服务，3 个技能，1 个钩子。",
  );
  assert.equal(
    formatCapabilitiesFilterAnnouncement({
      filter: "all",
      query: "nonexistent",
      mcpCount: 0,
      skillsCount: 0,
      hooksCount: 0,
    }),
    '未找到与 "nonexistent" 匹配的能力项。',
  );
  assert.equal(
    formatCapabilitiesFilterAnnouncement({
      filter: "all",
      query: "",
      mcpCount: 0,
      skillsCount: 0,
      hooksCount: 0,
    }),
    "没有匹配当前筛选条件的能力项。",
  );
  assert.equal(
    formatCapabilitiesFilterAnnouncement({
      filter: "mcp",
      query: "git",
      mcpCount: 1,
      skillsCount: 0,
      hooksCount: 0,
    }),
    "已筛选出 1 个 MCP 服务。",
  );
  assert.equal(
    formatCapabilitiesFilterAnnouncement({
      filter: "mcp",
      query: "missing",
      mcpCount: 0,
      skillsCount: 0,
      hooksCount: 0,
    }),
    '未找到与 "missing" 匹配的 MCP 服务。',
  );
  assert.equal(
    formatCapabilitiesFilterAnnouncement({
      filter: "skills",
      query: "",
      mcpCount: 0,
      skillsCount: 2,
      hooksCount: 0,
    }),
    "已筛选出 2 个扩展技能。",
  );
  assert.equal(
    formatCapabilitiesFilterAnnouncement({
      filter: "skills",
      query: "",
      mcpCount: 0,
      skillsCount: 0,
      hooksCount: 0,
    }),
    "未发现匹配的扩展技能。",
  );
  assert.equal(
    formatCapabilitiesFilterAnnouncement({
      filter: "hooks",
      query: "",
      mcpCount: 0,
      skillsCount: 0,
      hooksCount: 1,
    }),
    "已筛选出 1 个生命周期钩子。",
  );
  assert.equal(
    formatCapabilitiesFilterAnnouncement({
      filter: "hooks",
      query: "pre",
      mcpCount: 0,
      skillsCount: 0,
      hooksCount: 0,
    }),
    '未找到与 "pre" 匹配的生命周期钩子。',
  );
});

function createHookHarness(options: { announce: (msg: string) => void }) {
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
  const effectSlots: Array<{
    deps: readonly unknown[] | undefined;
    cleanup: (() => void) | void;
  }> = [];
  let pendingEffects: Array<{
    idx: number;
    create: () => void | (() => void);
    deps: readonly unknown[] | undefined;
  }> = [];
  const subscriptions = new Map<number, () => void>();
  let initialized = false;
  let stateCursor = 0;
  let refCursor = 0;
  let memoCursor = 0;
  let effectCursor = 0;
  let idCursor = 0;
  let storeCursor = 0;

  const depsChanged = (
    prev: readonly unknown[] | undefined,
    next: readonly unknown[] | undefined,
  ) => {
    if (!prev || !next || prev.length !== next.length) return true;
    for (let i = 0; i < prev.length; i++) {
      if (!Object.is(prev[i], next[i])) return true;
    }
    return false;
  };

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
    useMemo<T>(factory: () => T, deps?: readonly unknown[]) {
      const idx = memoCursor++;
      const slot = memoSlots[idx];
      if (!slot || depsChanged(slot.deps, deps)) {
        const value = factory();
        memoSlots[idx] = { value, deps };
        return value;
      }
      return slot.value as T;
    },
    useCallback<F>(fn: F, deps?: readonly unknown[]) {
      const idx = memoCursor++;
      const slot = memoSlots[idx];
      if (!slot || depsChanged(slot.deps, deps)) {
        memoSlots[idx] = { value: fn, deps };
        return fn;
      }
      return slot.value as F;
    },
    useEffect(create: () => void | (() => void), deps?: readonly unknown[]) {
      const idx = effectCursor++;
      const prev = effectSlots[idx];
      if (!prev || depsChanged(prev.deps, deps)) {
        pendingEffects.push({ idx, create, deps });
      }
    },
    useContext() {
      return { announce: options.announce };
    },
    useId() {
      return `:r${idCursor++}:`;
    },
    useSyncExternalStore<T>(
      subscribe: (onStoreChange: () => void) => () => void,
      getSnapshot: () => T,
    ) {
      const idx = storeCursor++;
      if (!subscriptions.has(idx)) {
        subscriptions.set(
          idx,
          subscribe(() => {}),
        );
      }
      return getSnapshot();
    },
  };

  return {
    render<T>(fn: () => T): T {
      stateCursor = 0;
      refCursor = 0;
      memoCursor = 0;
      effectCursor = 0;
      idCursor = 0;
      storeCursor = 0;
      pendingEffects = [];
      const prev = internals.H;
      internals.H = dispatcher;
      let result: T;
      try {
        result = fn();
      } finally {
        internals.H = prev;
      }
      initialized = true;
      for (const eff of pendingEffects) {
        const prevSlot = effectSlots[eff.idx];
        if (prevSlot?.cleanup) prevSlot.cleanup();
        const cleanup = eff.create();
        effectSlots[eff.idx] = { deps: eff.deps, cleanup };
      }
      return result;
    },
    unmount() {
      for (const slot of effectSlots) {
        if (slot?.cleanup) slot.cleanup();
      }
      for (const unsub of subscriptions.values()) {
        unsub();
      }
      subscriptions.clear();
    },
  };
}

function makeSampleCapabilities(): RemoteCapabilitiesSnapshot {
  return {
    total_mcp_servers: 1,
    total_skills: 1,
    total_hooks: 1,
    mcp_servers: [
      {
        id: "mcp-1",
        name: "github-mcp",
        transport: "stdio",
        status: "active",
        command: "npx",
        args: ["@modelcontextprotocol/server-github"],
        env_keys: [],
        header_keys: [],
        agents: ["claude"],
        source: "claude",
      },
    ],
    skills: [
      {
        id: "skill-1",
        name: "a11y-audit",
        description: "WCAG accessibility checker",
        has_scripts: false,
        enabled: true,
        agents: ["codex"],
        source: "codex",
      },
    ],
    hooks: [
      {
        id: "hook-1",
        name: "pre-commit-lint",
        event: "PreToolUse",
        event_display: "PreToolUse",
        matcher: "Bash",
        command_preview: "npm run lint",
        timeout_sec: 10,
        enabled: true,
        agents: ["claude"],
        source: "claude",
      },
    ],
  };
}

test("RunnerInsightsCapabilitiesTab debounces filter announcements at 280ms and stays silent while loading or capabilities undefined", () => {
  const origSetTimeout = globalThis.setTimeout;
  const origClearTimeout = globalThis.clearTimeout;
  let nextTimerId = 1;
  const timers = new Map<number, { cb: () => void; ms: number }>();

  globalThis.setTimeout = ((cb: () => void, ms?: number) => {
    const id = nextTimerId++;
    timers.set(id, { cb, ms: ms ?? 0 });
    return id as unknown as ReturnType<typeof setTimeout>;
  }) as typeof setTimeout;
  globalThis.clearTimeout = ((id?: ReturnType<typeof setTimeout>) => {
    if (id !== undefined) timers.delete(id as unknown as number);
  }) as typeof clearTimeout;

  const announcements: string[] = [];
  const harness = createHookHarness({
    announce: (msg) => announcements.push(msg),
  });

  try {
    const caps = makeSampleCapabilities();
    let currentProps = {
      capabilities: caps as RemoteCapabilitiesSnapshot | undefined,
      stale: false,
      loading: false,
      onRefresh: () => {},
    };

    const renderTab = () =>
      harness.render(() => RunnerInsightsCapabilitiesTab(currentProps));

    // Initial render produces no announcement
    const initialTree = renderTab();
    assert.equal(timers.size, 0);
    assert.deepEqual(announcements, []);

    // Typing in search input schedules a 280ms debounced announcement
    const searchInput = findElement(
      initialTree,
      (el) => el.type === "input" && el.props["aria-label"] === "筛选能力项",
    );
    assert.ok(searchInput, "Expected capability search input");
    (searchInput.props.onChange as (e: { target: { value: string } }) => void)({
      target: { value: "github" },
    });
    renderTab();
    assert.equal(timers.size, 1);
    const [searchTimer] = [...timers.values()];
    assert.equal(searchTimer!.ms, DEFAULT_FILTER_ANNOUNCE_DELAY_MS);
    assert.deepEqual(announcements, []);
    searchTimer!.cb();
    timers.clear();
    assert.deepEqual(announcements, [
      "已筛选出 1 个 MCP 服务，0 个技能，0 个钩子。",
    ]);

    // Switching category filter schedules a 280ms debounced announcement
    const afterSearchTree = renderTab();
    const categoryGroup = findElement(
      afterSearchTree,
      (el) => el.type === SegmentedToggleGroup && el.props.label === "能力分类",
    );
    assert.ok(categoryGroup, "Expected capability category toggle group");
    const categoryGroupTree = SegmentedToggleGroup(
      categoryGroup.props as unknown as Parameters<
        typeof SegmentedToggleGroup
      >[0],
    );
    const skillsTab = findElement(
      categoryGroupTree,
      (el) =>
        el.type === "button" &&
        typeof el.props["aria-pressed"] === "boolean" &&
        String(el.props.children).startsWith("技能"),
    );
    assert.ok(skillsTab, "Expected skills category toggle button");
    (skillsTab.props.onClick as () => void)();
    renderTab();
    assert.equal(timers.size, 1);
    const [tabTimer] = [...timers.values()];
    assert.equal(tabTimer!.ms, DEFAULT_FILTER_ANNOUNCE_DELAY_MS);
    tabTimer!.cb();
    timers.clear();
    assert.deepEqual(announcements, [
      "已筛选出 1 个 MCP 服务，0 个技能，0 个钩子。",
      '未找到与 "github" 匹配的扩展技能。',
    ]);

    // While loading is true, filter changes stay silent
    currentProps = { ...currentProps, loading: true };
    const loadingTree = renderTab();
    const loadingInput = findElement(
      loadingTree,
      (el) => el.type === "input" && el.props["aria-label"] === "筛选能力项",
    );
    (
      loadingInput!.props.onChange as (e: { target: { value: string } }) => void
    )({
      target: { value: "a11y" },
    });
    renderTab();
    assert.equal(timers.size, 0);
    assert.equal(announcements.length, 2);

    // While capabilities is undefined, filter changes stay silent
    currentProps = { ...currentProps, loading: false, capabilities: undefined };
    const emptyTree = renderTab();
    const emptyInput = findElement(
      emptyTree,
      (el) => el.type === "input" && el.props["aria-label"] === "筛选能力项",
    );
    (emptyInput!.props.onChange as (e: { target: { value: string } }) => void)({
      target: { value: "hook" },
    });
    renderTab();
    assert.equal(timers.size, 0);
    assert.equal(announcements.length, 2);
  } finally {
    harness.unmount();
    globalThis.setTimeout = origSetTimeout;
    globalThis.clearTimeout = origClearTimeout;
  }
});

test("RunnerInsightsCapabilitiesTab announces filters typed during loading and queued announcements interrupted by loading once ready while keeping initial loading->ready silent", () => {
  const origSetTimeout = globalThis.setTimeout;
  const origClearTimeout = globalThis.clearTimeout;
  let nextTimerId = 1;
  const timers = new Map<number, { cb: () => void; ms: number }>();

  globalThis.setTimeout = ((cb: () => void, ms?: number) => {
    const id = nextTimerId++;
    timers.set(id, { cb, ms: ms ?? 0 });
    return id as unknown as ReturnType<typeof setTimeout>;
  }) as typeof setTimeout;
  globalThis.clearTimeout = ((id?: ReturnType<typeof setTimeout>) => {
    if (id !== undefined) timers.delete(id as unknown as number);
  }) as typeof clearTimeout;

  try {
    const caps = makeSampleCapabilities();

    // Path 0: Initial mount while loading -> ready with no user interaction stays silent
    {
      const announcements: string[] = [];
      const harness = createHookHarness({
        announce: (msg) => announcements.push(msg),
      });
      try {
        let props = {
          capabilities: undefined as RemoteCapabilitiesSnapshot | undefined,
          stale: false,
          loading: true,
          onRefresh: () => {},
        };
        const renderTab = () =>
          harness.render(() => RunnerInsightsCapabilitiesTab(props));

        renderTab();
        assert.equal(timers.size, 0);
        assert.deepEqual(announcements, []);

        props = { ...props, loading: false, capabilities: caps };
        renderTab();
        assert.equal(timers.size, 0);
        assert.deepEqual(announcements, []);
      } finally {
        harness.unmount();
      }
    }

    // Path 1: Empty initial key -> user types "github" while loading -> loading completes with "github" still selected
    {
      const announcements: string[] = [];
      const harness = createHookHarness({
        announce: (msg) => announcements.push(msg),
      });
      try {
        let props = {
          capabilities: undefined as RemoteCapabilitiesSnapshot | undefined,
          stale: false,
          loading: true,
          onRefresh: () => {},
        };
        const renderTab = () =>
          harness.render(() => RunnerInsightsCapabilitiesTab(props));

        const initialLoadingTree = renderTab();
        const searchInput = findElement(
          initialLoadingTree,
          (el) =>
            el.type === "input" && el.props["aria-label"] === "筛选能力项",
        );
        assert.ok(
          searchInput,
          "Expected capability search input during loading",
        );
        (
          searchInput.props.onChange as (e: {
            target: { value: string };
          }) => void
        )({
          target: { value: "github" },
        });
        renderTab();
        assert.equal(timers.size, 0);
        assert.deepEqual(announcements, []);

        props = { ...props, loading: false, capabilities: caps };
        renderTab();
        assert.equal(timers.size, 1);
        const [timer] = [...timers.values()];
        assert.equal(timer!.ms, DEFAULT_FILTER_ANNOUNCE_DELAY_MS);
        timer!.cb();
        timers.clear();
        assert.deepEqual(announcements, [
          "已筛选出 1 个 MCP 服务，0 个技能，0 个钩子。",
        ]);
      } finally {
        harness.unmount();
      }
    }

    // Path 2: Queued filter announcement interrupted by loading -> loading completes -> announces latest result
    {
      const announcements: string[] = [];
      const harness = createHookHarness({
        announce: (msg) => announcements.push(msg),
      });
      try {
        let props = {
          capabilities: caps as RemoteCapabilitiesSnapshot | undefined,
          stale: false,
          loading: false,
          onRefresh: () => {},
        };
        const renderTab = () =>
          harness.render(() => RunnerInsightsCapabilitiesTab(props));

        const readyTree = renderTab();
        const categoryGroup = findElement(
          readyTree,
          (el) =>
            el.type === SegmentedToggleGroup && el.props.label === "能力分类",
        );
        assert.ok(categoryGroup, "Expected capability category toggle group");
        const categoryGroupTree = SegmentedToggleGroup(
          categoryGroup.props as unknown as Parameters<
            typeof SegmentedToggleGroup
          >[0],
        );
        const skillsTab = findElement(
          categoryGroupTree,
          (el) =>
            el.type === "button" &&
            typeof el.props["aria-pressed"] === "boolean" &&
            String(el.props.children).startsWith("技能"),
        );
        assert.ok(skillsTab, "Expected skills category toggle button");
        (skillsTab.props.onClick as () => void)();
        renderTab();
        assert.equal(timers.size, 1);
        assert.deepEqual(announcements, []);

        // Interrupted by loading before debounce fires
        props = { ...props, loading: true };
        renderTab();
        assert.equal(timers.size, 0);
        assert.deepEqual(announcements, []);

        // Loading finishes with updated capabilities containing 0 skills
        const updatedCaps: RemoteCapabilitiesSnapshot = {
          ...caps,
          total_skills: 0,
          skills: [],
        };
        props = { ...props, loading: false, capabilities: updatedCaps };
        renderTab();
        assert.equal(timers.size, 1);
        const [resumedTimer] = [...timers.values()];
        assert.equal(resumedTimer!.ms, DEFAULT_FILTER_ANNOUNCE_DELAY_MS);
        resumedTimer!.cb();
        timers.clear();
        assert.deepEqual(announcements, ["未发现匹配的扩展技能。"]);
      } finally {
        harness.unmount();
      }
    }
  } finally {
    globalThis.setTimeout = origSetTimeout;
    globalThis.clearTimeout = origClearTimeout;
  }
});

test("formatAuditScopeStatusAnnouncement maps loading, empty, loaded count, and error states cleanly", () => {
  assert.equal(
    formatAuditScopeStatusAnnouncement({
      loading: true,
      page: undefined,
      error: undefined,
    }),
    "正在读取审计记录…",
  );
  assert.equal(
    formatAuditScopeStatusAnnouncement({
      loading: false,
      page: { scope: "workspace", events: [] },
      error: undefined,
    }),
    "当前范围还没有审计记录。",
  );
  assert.equal(
    formatAuditScopeStatusAnnouncement({
      loading: false,
      page: {
        scope: "account",
        events: [
          {
            event_id: "evt_1",
            scope: "account",
            action: "auth.session_revoked",
            metadata: {},
            created_at: "2026-12-28T00:00:00Z",
          },
          {
            event_id: "evt_2",
            scope: "account",
            action: "auth.session_revoked",
            metadata: {},
            created_at: "2026-12-28T00:01:00Z",
          },
        ],
      },
      error: undefined,
    }),
    "已加载 2 条审计记录。",
  );
  assert.equal(
    formatAuditScopeStatusAnnouncement({
      loading: false,
      page: undefined,
      error: { kind: "initial", message: "服务不可用" },
    }),
    null,
  );
});

test("AuditSettingsSection announces user-triggered scope transitions without moving focus or duplicating alerts", async () => {
  const origFetch = globalThis.fetch;
  const resolvers: Array<{
    url: string;
    resolve: (res: Response) => void;
  }> = [];

  globalThis.fetch = ((input: string | URL | Request) =>
    new Promise<Response>((resolve) => {
      resolvers.push({ url: String(input), resolve });
    })) as typeof fetch;

  const announcements: string[] = [];
  const harness = createHookHarness({
    announce: (msg) => announcements.push(msg),
  });

  const renderSection = () =>
    harness.render(() => AuditSettingsSection({ revision: 0 }));

  try {
    // 1. Initial mount starts loading account scope silently (no spurious speech)
    let tree = renderSection();
    assert.equal(resolvers.length, 1);
    assert.match(resolvers[0]!.url, /scope=account/);
    assert.deepEqual(announcements, []);

    resolvers.shift()!.resolve(
      new Response(JSON.stringify({ scope: "account", events: [] }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );
    await new Promise((r) => setTimeout(r, 0));
    tree = renderSection();
    assert.deepEqual(announcements, []);

    // 2. Click "当前工作区" button -> announces loading, keeps button mounted/enabled
    const workspaceBtn = findElement(
      tree,
      (el) => el.type === "button" && el.props.children === "当前工作区",
    );
    assert.ok(workspaceBtn, "Expected workspace scope button");
    assert.equal(workspaceBtn.props["aria-pressed"], false);
    (workspaceBtn.props.onClick as () => void)();

    tree = renderSection();
    const activeWorkspaceBtn = findElement(
      tree,
      (el) => el.type === "button" && el.props.children === "当前工作区",
    );
    assert.ok(activeWorkspaceBtn, "Workspace button must stay mounted");
    assert.equal(activeWorkspaceBtn.props["aria-pressed"], true);
    assert.equal(activeWorkspaceBtn.props.disabled, undefined);
    assert.deepEqual(announcements, ["正在读取审计记录…"]);
    assert.equal(resolvers.length, 1);
    assert.match(resolvers[0]!.url, /scope=workspace/);

    // 3. Workspace resolves empty -> announces empty state once
    resolvers.shift()!.resolve(
      new Response(JSON.stringify({ scope: "workspace", events: [] }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );
    await new Promise((r) => setTimeout(r, 0));
    tree = renderSection();
    assert.deepEqual(announcements, [
      "正在读取审计记录…",
      "当前范围还没有审计记录。",
    ]);

    // 4. Switch back to "账户" with 2 events -> announces loading then loaded count
    const accountBtn = findElement(
      tree,
      (el) => el.type === "button" && el.props.children === "账户",
    );
    assert.ok(accountBtn, "Expected account scope button");
    (accountBtn.props.onClick as () => void)();
    tree = renderSection();
    assert.deepEqual(announcements, [
      "正在读取审计记录…",
      "当前范围还没有审计记录。",
      "正在读取审计记录…",
    ]);

    resolvers.shift()!.resolve(
      new Response(
        JSON.stringify({
          scope: "account",
          events: [
            {
              event_id: "evt_1",
              scope: "account",
              action: "auth.session_revoked",
              metadata: {},
              created_at: "2026-12-28T00:00:00Z",
            },
            {
              event_id: "evt_2",
              scope: "account",
              action: "auth.session_revoked",
              metadata: {},
              created_at: "2026-12-28T00:01:00Z",
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );
    await new Promise((r) => setTimeout(r, 0));
    tree = renderSection();
    assert.deepEqual(announcements, [
      "正在读取审计记录…",
      "当前范围还没有审计记录。",
      "正在读取审计记录…",
      "已加载 2 条审计记录。",
    ]);

    // 5. Switch to workspace and fail with 503 -> loading announces, error delegates to SectionErrorBanner role="alert"
    const wsBtn2 = findElement(
      tree,
      (el) => el.type === "button" && el.props.children === "当前工作区",
    );
    (wsBtn2!.props.onClick as () => void)();
    tree = renderSection();
    assert.equal(announcements.length, 5);
    assert.equal(announcements[4], "正在读取审计记录…");

    resolvers.shift()!.resolve(
      new Response(JSON.stringify({ error: "service_unavailable" }), {
        status: 503,
        headers: { "Content-Type": "application/json" },
      }),
    );
    await new Promise((r) => setTimeout(r, 0));
    tree = renderSection();
    assert.equal(announcements.length, 5);
    const errorMarkup = renderToStaticMarkup(tree);
    assert.match(errorMarkup, /role="alert"/);
  } finally {
    harness.unmount();
    globalThis.fetch = origFetch;
  }
});

test("formatFindInChatAnnouncement formats blank, zero-match, and matched find results clearly in Chinese", () => {
  assert.equal(
    formatFindInChatAnnouncement({ query: "", matchCount: 0, currentMatch: 0 }),
    "",
  );
  assert.equal(
    formatFindInChatAnnouncement({
      query: "   ",
      matchCount: 3,
      currentMatch: 0,
    }),
    "",
  );
  assert.equal(
    formatFindInChatAnnouncement({
      query: " missing ",
      matchCount: 0,
      currentMatch: 0,
    }),
    '未找到与 "missing" 匹配的内容',
  );
  assert.equal(
    formatFindInChatAnnouncement({
      query: "error",
      matchCount: 4,
      currentMatch: 0,
    }),
    "第 1 处，共 4 处匹配",
  );
  assert.equal(
    formatFindInChatAnnouncement({
      query: "error",
      matchCount: 4,
      currentMatch: 2,
    }),
    "第 3 处，共 4 处匹配",
  );
});

test("RemoteFindInChatBar hides visual counter from AT, debounces typing at 280ms, and announces prev/next navigation immediately", () => {
  const origSetTimeout = globalThis.setTimeout;
  const origClearTimeout = globalThis.clearTimeout;
  const origWindow = (globalThis as { window?: unknown }).window;
  const origRaf = globalThis.requestAnimationFrame;
  const origCancelRaf = globalThis.cancelAnimationFrame;

  let nextTimerId = 1;
  const timers = new Map<number, { cb: () => void; ms: number }>();

  globalThis.setTimeout = ((cb: () => void, ms?: number) => {
    const id = nextTimerId++;
    timers.set(id, { cb, ms: ms ?? 0 });
    return id as unknown as ReturnType<typeof setTimeout>;
  }) as typeof setTimeout;
  globalThis.clearTimeout = ((id?: ReturnType<typeof setTimeout>) => {
    if (id !== undefined) timers.delete(id as unknown as number);
  }) as typeof clearTimeout;
  (globalThis as { window?: unknown }).window = {
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  globalThis.requestAnimationFrame = (() => 1) as typeof requestAnimationFrame;
  globalThis.cancelAnimationFrame = (() => {}) as typeof cancelAnimationFrame;

  const announcements: string[] = [];
  const harness = createHookHarness({
    announce: (msg) => announcements.push(msg),
  });

  try {
    let query = "";
    let matchCount = 0;
    let currentMatch = 0;
    const renderBar = () =>
      harness.render(() =>
        RemoteFindInChatBar({
          query,
          onQueryChange: (next) => {
            query = next;
          },
          matchCount,
          currentMatch,
          onPrev: () => {
            currentMatch =
              matchCount > 0 ? (currentMatch - 1 + matchCount) % matchCount : 0;
          },
          onNext: () => {
            currentMatch = matchCount > 0 ? (currentMatch + 1) % matchCount : 0;
          },
          onClose: () => {},
        }),
      );

    // Initial mount with empty query stays silent and hides counter from AT
    const initialTree = renderBar();
    const initialMarkup = renderToStaticMarkup(initialTree);
    assert.match(
      initialMarkup,
      /class="remote-find-counter" aria-hidden="true">0\/0<\/span>/,
    );
    assert.doesNotMatch(initialMarkup, /role="status"/);
    assert.doesNotMatch(initialMarkup, /aria-live=/);
    assert.equal(timers.size, 0);
    assert.deepEqual(announcements, []);

    // Typing a query with zero matches debounces at 280ms and announces zero-match message
    const input = findElement(initialTree, (el) => el.type === "input");
    assert.ok(input, "Expected find input");
    (input.props.onChange as (e: { target: { value: string } }) => void)({
      target: { value: "notfound" },
    });
    matchCount = 0;
    currentMatch = 0;
    renderBar();
    assert.equal(timers.size, 1);
    const [zeroTimer] = [...timers.values()];
    assert.equal(zeroTimer!.ms, DEFAULT_FILTER_ANNOUNCE_DELAY_MS);
    assert.deepEqual(announcements, []);
    zeroTimer!.cb();
    timers.clear();
    assert.deepEqual(announcements, ['未找到与 "notfound" 匹配的内容']);

    // Typing a matching query debounces at 280ms and announces match position
    let tree = renderBar();
    const input2 = findElement(tree, (el) => el.type === "input");
    (input2!.props.onChange as (e: { target: { value: string } }) => void)({
      target: { value: "err" },
    });
    matchCount = 3;
    currentMatch = 0;
    tree = renderBar();
    assert.equal(timers.size, 1);
    const [matchTimer] = [...timers.values()];
    assert.equal(matchTimer!.ms, DEFAULT_FILTER_ANNOUNCE_DELAY_MS);
    matchTimer!.cb();
    timers.clear();
    assert.deepEqual(announcements, [
      '未找到与 "notfound" 匹配的内容',
      "第 1 处，共 3 处匹配",
    ]);

    // Clicking Next announces immediately without scheduling a debounce timer
    const nextBtn = findElement(
      tree,
      (el) => el.type === "button" && el.props["aria-label"] === "下一处匹配",
    );
    assert.ok(nextBtn, "Expected next match button");
    (nextBtn.props.onClick as () => void)();
    tree = renderBar();
    assert.equal(timers.size, 0);
    assert.deepEqual(announcements, [
      '未找到与 "notfound" 匹配的内容',
      "第 1 处，共 3 处匹配",
      "第 2 处，共 3 处匹配",
    ]);

    // Pressing Shift+Enter announces Prev immediately
    const input3 = findElement(tree, (el) => el.type === "input");
    (
      input3!.props.onKeyDown as (e: {
        key: string;
        shiftKey: boolean;
        keyCode: number;
        nativeEvent: { isComposing: boolean };
        preventDefault: () => void;
      }) => void
    )({
      key: "Enter",
      shiftKey: true,
      keyCode: 13,
      nativeEvent: { isComposing: false },
      preventDefault: () => {},
    });
    tree = renderBar();
    assert.equal(timers.size, 0);
    assert.deepEqual(announcements, [
      '未找到与 "notfound" 匹配的内容',
      "第 1 处，共 3 处匹配",
      "第 2 处，共 3 处匹配",
      "第 1 处，共 3 处匹配",
    ]);

    // Navigating immediately while a typing debounce is still pending cancels the pending debounce
    const input4 = findElement(tree, (el) => el.type === "input");
    (input4!.props.onChange as (e: { target: { value: string } }) => void)({
      target: { value: "warn" },
    });
    matchCount = 2;
    currentMatch = 0;
    tree = renderBar();
    assert.equal(timers.size, 1);

    const nextBtn2 = findElement(
      tree,
      (el) => el.type === "button" && el.props["aria-label"] === "下一处匹配",
    );
    (nextBtn2!.props.onClick as () => void)();
    renderBar();
    assert.equal(timers.size, 0);
    assert.deepEqual(announcements, [
      '未找到与 "notfound" 匹配的内容',
      "第 1 处，共 3 处匹配",
      "第 2 处，共 3 处匹配",
      "第 1 处，共 3 处匹配",
      "第 2 处，共 2 处匹配",
    ]);

    // After navigation on the same query, streaming match count growth still schedules a debounced update
    matchCount = 4;
    currentMatch = 1;
    renderBar();
    assert.equal(timers.size, 1);
    const [postNavGrowthTimer] = [...timers.values()];
    assert.equal(postNavGrowthTimer!.ms, DEFAULT_FILTER_ANNOUNCE_DELAY_MS);
    postNavGrowthTimer!.cb();
    timers.clear();
    assert.deepEqual(announcements, [
      '未找到与 "notfound" 匹配的内容',
      "第 1 处，共 3 处匹配",
      "第 2 处，共 3 处匹配",
      "第 1 处，共 3 处匹配",
      "第 2 处，共 2 处匹配",
      "第 2 处，共 4 处匹配",
    ]);

    // Shrinking back to the previously navigated result count also announces (suppression was cleared)
    matchCount = 2;
    currentMatch = 1;
    renderBar();
    assert.equal(timers.size, 1);
    const [shrinkTimer] = [...timers.values()];
    shrinkTimer!.cb();
    timers.clear();
    assert.deepEqual(announcements, [
      '未找到与 "notfound" 匹配的内容',
      "第 1 处，共 3 处匹配",
      "第 2 处，共 3 处匹配",
      "第 1 处，共 3 处匹配",
      "第 2 处，共 2 处匹配",
      "第 2 处，共 4 处匹配",
      "第 2 处，共 2 处匹配",
    ]);

    // After a 0-match debounce completes, same-query streaming matches (0 -> 2) announce via debounce
    tree = renderBar();
    const input5 = findElement(tree, (el) => el.type === "input");
    (input5!.props.onChange as (e: { target: { value: string } }) => void)({
      target: { value: "alpha" },
    });
    matchCount = 0;
    currentMatch = 0;
    renderBar();
    assert.equal(timers.size, 1);
    const [alphaZeroTimer] = [...timers.values()];
    alphaZeroTimer!.cb();
    timers.clear();
    assert.equal(
      announcements[announcements.length - 1],
      '未找到与 "alpha" 匹配的内容',
    );

    matchCount = 2;
    currentMatch = 0;
    renderBar();
    assert.equal(timers.size, 1);
    const [alphaFoundTimer] = [...timers.values()];
    assert.equal(alphaFoundTimer!.ms, DEFAULT_FILTER_ANNOUNCE_DELAY_MS);
    alphaFoundTimer!.cb();
    timers.clear();
    assert.equal(
      announcements[announcements.length - 1],
      "第 1 处，共 2 处匹配",
    );

    // Single-match navigation while a typing debounce is pending cancels the pending debounce
    tree = renderBar();
    const input6 = findElement(tree, (el) => el.type === "input");
    (input6!.props.onChange as (e: { target: { value: string } }) => void)({
      target: { value: "solo" },
    });
    matchCount = 1;
    currentMatch = 0;
    tree = renderBar();
    assert.equal(timers.size, 1);
    const nextBtnSolo = findElement(
      tree,
      (el) => el.type === "button" && el.props["aria-label"] === "下一处匹配",
    );
    (nextBtnSolo!.props.onClick as () => void)();
    renderBar();
    assert.equal(timers.size, 0);
    assert.equal(
      announcements[announcements.length - 1],
      "第 1 处，共 1 处匹配",
    );
  } finally {
    harness.unmount();
    globalThis.setTimeout = origSetTimeout;
    globalThis.clearTimeout = origClearTimeout;
    (globalThis as { window?: unknown }).window = origWindow;
    globalThis.requestAnimationFrame = origRaf;
    globalThis.cancelAnimationFrame = origCancelRaf;
  }
});

test("useFindInSessionBar saves focus on open, restores on close, falls back if trigger unmounted, preserves outside focus, and resets on session switch", () => {
  const origDocument = (globalThis as { document?: unknown }).document;

  interface FakeFocusNode {
    name: string;
    isConnected: boolean;
    disabled?: boolean;
    inFindBar?: boolean;
    focusCalls: Array<unknown>;
    focus: (opts?: unknown) => void;
    closest: (selector: string) => FakeFocusNode | null;
    contains: (node: FakeFocusNode | null) => boolean;
    getAttribute: (attr: string) => string | null;
  }

  let activeElement: FakeFocusNode | null = null;
  const selectorMap = new Map<string, FakeFocusNode[]>();

  const makeNode = (
    name: string,
    opts: { isConnected?: boolean; inFindBar?: boolean } = {},
  ): FakeFocusNode => {
    const node: FakeFocusNode = {
      name,
      isConnected: opts.isConnected ?? true,
      inFindBar: opts.inFindBar ?? false,
      focusCalls: [],
      focus(focusOpts?: unknown) {
        node.focusCalls.push(focusOpts);
        activeElement = node;
      },
      closest(selector: string) {
        return selector === ".remote-find-bar" && node.inFindBar ? node : null;
      },
      contains(target: FakeFocusNode | null) {
        return target === node;
      },
      getAttribute() {
        return null;
      },
    };
    return node;
  };

  const bodyNode = makeNode("body");
  const docElementNode = makeNode("html");
  const triggerBtn = makeNode("header-find-trigger");
  const findInput = makeNode("find-input", { inFindBar: true });
  const composerInput = makeNode("composer-textarea");
  const otherControl = makeNode("sidebar-button");
  const transientMenuItem = makeNode("menu-item");

  selectorMap.set(
    ".remote-session-view .remote-composer-input-wrapper textarea:not(:disabled)",
    [composerInput],
  );

  (globalThis as { document?: unknown }).document = {
    body: bodyNode,
    documentElement: docElementNode,
    get activeElement() {
      return activeElement;
    },
    querySelector(selector: string) {
      return selectorMap.get(selector)?.[0] ?? null;
    },
    querySelectorAll(selector: string) {
      return selectorMap.get(selector) ?? [];
    },
  };

  const harness = createHookHarness({ announce: () => {} });
  let sessionKey = "runner-1/session-a";
  const renderHook = () =>
    harness.render(() => useFindInSessionBar(sessionKey));

  try {
    // 1. Open captures active element; repeated Ctrl+F while open does not overwrite it; close restores focus
    activeElement = triggerBtn;
    let bar = renderHook();
    bar.openFind();
    bar = renderHook();
    assert.equal(bar.findOpen, true);
    assert.equal(bar.findFocusEpoch, 1);

    // Move focus into find input and press Ctrl+F again while open
    activeElement = findInput;
    bar.openFind();
    bar = renderHook();
    assert.equal(bar.findFocusEpoch, 2);

    // Closing while focus is inside find bar restores focus to original triggerBtn
    bar.closeFind();
    bar = renderHook();
    assert.equal(bar.findOpen, false);
    assert.equal(activeElement, triggerBtn);
    assert.deepEqual(triggerBtn.focusCalls, [{ preventScroll: true }]);

    // 2. Disconnected saved trigger falls back to connected composer input in session view
    activeElement = transientMenuItem;
    bar.openFind();
    bar = renderHook();
    transientMenuItem.isConnected = false;
    activeElement = findInput;
    bar.closeFind();
    bar = renderHook();
    assert.equal(bar.findOpen, false);
    assert.equal(activeElement, composerInput);
    assert.deepEqual(composerInput.focusCalls, [{ preventScroll: true }]);

    // 3. Closing after user clicked outside find bar does not steal focus
    activeElement = triggerBtn;
    bar.openFind();
    bar = renderHook();
    activeElement = otherControl;
    bar.closeFind();
    bar = renderHook();
    assert.equal(bar.findOpen, false);
    assert.equal(activeElement, otherControl);
    assert.equal(triggerBtn.focusCalls.length, 1);

    // 4. Switching selectedSessionKey closes find bar and clears saved focus without jumping focus
    activeElement = triggerBtn;
    bar.openFind();
    bar = renderHook();
    assert.equal(bar.findOpen, true);
    activeElement = findInput;
    sessionKey = "runner-1/session-b";
    renderHook();
    bar = renderHook();
    assert.equal(bar.findOpen, false);
    assert.equal(activeElement, findInput);
    bar.closeFind();
    assert.equal(activeElement, findInput);
    assert.equal(triggerBtn.focusCalls.length, 1);
  } finally {
    harness.unmount();
    (globalThis as { document?: unknown }).document = origDocument;
  }
});
