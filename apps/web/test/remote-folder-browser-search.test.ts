import assert from "node:assert/strict";
import test from "node:test";
import React, { type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  FOLDER_BROWSER_FILTER_DEBOUNCE_MS,
  RemoteFolderBrowserModal,
  getFolderBrowserStatusMessage,
  isValidFolderFilterPrefix,
  type RemoteFsDirsResponse,
} from "../src/components/remote/RemoteFolderBrowserModal";

type AnyReactElement = ReactElement<Record<string, unknown>>;

function createComponentTestHarness(renderFn: () => ReactElement) {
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
    create: () => void | (() => void);
    cleanup: (() => void) | undefined;
  }> = [];

  let initialized = false;
  let stateCursor = 0;
  let refCursor = 0;
  let memoCursor = 0;
  let effectCursor = 0;
  let idCursor = 0;
  const pendingEffects: number[] = [];

  const depsChanged = (
    prev: readonly unknown[] | undefined,
    next: readonly unknown[] | undefined,
  ): boolean => {
    if (!prev || !next || prev.length !== next.length) return true;
    for (let i = 0; i < prev.length; i += 1) {
      if (!Object.is(prev[i], next[i])) return true;
    }
    return false;
  };

  const dispatcher = {
    useId() {
      return `:fb-test-${idCursor++}:`;
    },
    useContext<C>(context: { _currentValue: C }) {
      return context._currentValue;
    },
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
      const slot = memoSlots[idx];
      if (!slot || depsChanged(slot.deps, deps)) {
        memoSlots[idx] = { value: fn, deps };
      }
      return memoSlots[idx]!.value as F;
    },
    useMemo<M>(factory: () => M, deps?: readonly unknown[]) {
      const idx = memoCursor++;
      const slot = memoSlots[idx];
      if (!slot || depsChanged(slot.deps, deps)) {
        memoSlots[idx] = { value: factory(), deps };
      }
      return memoSlots[idx]!.value as M;
    },
    useEffect(create: () => void | (() => void), deps?: readonly unknown[]) {
      const idx = effectCursor++;
      const prev = effectSlots[idx];
      if (!prev || depsChanged(prev.deps, deps)) {
        effectSlots[idx] = { deps, create, cleanup: prev?.cleanup };
        pendingEffects.push(idx);
      }
    },
  };

  const render = (): { tree: ReactElement; markup: string } => {
    stateCursor = 0;
    refCursor = 0;
    memoCursor = 0;
    effectCursor = 0;
    idCursor = 0;
    pendingEffects.length = 0;
    const prevDispatcher = internals.H;
    internals.H = dispatcher;
    let tree: ReactElement;
    try {
      tree = renderFn();
    } finally {
      internals.H = prevDispatcher;
    }
    initialized = true;
    for (const idx of pendingEffects) {
      const slot = effectSlots[idx]!;
      slot.cleanup?.();
      slot.cleanup = slot.create() || undefined;
    }
    return { tree, markup: renderToStaticMarkup(tree) };
  };

  return {
    render,
    unmount() {
      for (const slot of effectSlots) {
        slot.cleanup?.();
      }
    },
  };
}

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
  if (typeof el.type === "function") {
    const rendered = (el.type as (props: Record<string, unknown>) => ReactNode)(
      el.props,
    );
    const foundInComponent = findElement(rendered, predicate);
    if (foundInComponent) return foundInComponent;
  }
  return findElement(el.props?.children as ReactNode, predicate);
}

function findAllElements(
  node: ReactNode,
  predicate: (el: AnyReactElement) => boolean,
  acc: AnyReactElement[] = [],
): AnyReactElement[] {
  if (!node || typeof node !== "object") return acc;
  if (Array.isArray(node)) {
    for (const child of node) {
      findAllElements(child, predicate, acc);
    }
    return acc;
  }
  const el = node as AnyReactElement;
  if (predicate(el)) acc.push(el);
  if (typeof el.type === "function") {
    const rendered = (el.type as (props: Record<string, unknown>) => ReactNode)(
      el.props,
    );
    findAllElements(rendered, predicate, acc);
  }
  return findAllElements(el.props?.children as ReactNode, predicate, acc);
}

function withFakeWindow<T>(fn: () => Promise<T>): Promise<T> {
  const originalWindow = globalThis.window;
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: {
      addEventListener() {},
      removeEventListener() {},
    },
  });
  return fn().finally(() => {
    if (originalWindow === undefined) {
      Reflect.deleteProperty(globalThis, "window");
    } else {
      Object.defineProperty(globalThis, "window", {
        configurable: true,
        value: originalWindow,
      });
    }
  });
}

async function flushMicrotasks(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

function createFakeTimers() {
  const originalSetTimeout = globalThis.setTimeout;
  const originalClearTimeout = globalThis.clearTimeout;
  let nextId = 1;
  const timers = new Map<number, { fn: () => void; delay: number }>();

  globalThis.setTimeout = ((fn: () => void, delay = 0) => {
    const id = nextId++;
    timers.set(id, { fn, delay });
    return id as unknown as ReturnType<typeof setTimeout>;
  }) as typeof setTimeout;

  globalThis.clearTimeout = ((id: ReturnType<typeof setTimeout>) => {
    timers.delete(id as unknown as number);
  }) as typeof clearTimeout;

  return {
    pendingCount: () => timers.size,
    pendingDelays: () => [...timers.values()].map((t) => t.delay),
    flushAll() {
      const entries = [...timers.entries()];
      timers.clear();
      for (const [, entry] of entries) {
        entry.fn();
      }
    },
    restore() {
      globalThis.setTimeout = originalSetTimeout;
      globalThis.clearTimeout = originalClearTimeout;
    },
  };
}

test("getFolderBrowserStatusMessage distinguishes searching, empty folder, and zero prefix matches", () => {
  assert.equal(FOLDER_BROWSER_FILTER_DEBOUNCE_MS, 220);
  assert.equal(
    getFolderBrowserStatusMessage(false, 0, 0, {
      searching: true,
      activePrefix: "cfg",
    }),
    "正在搜索匹配的子文件夹…",
  );
  assert.equal(
    getFolderBrowserStatusMessage(false, 3, 3, {
      searching: true,
      activePrefix: "cfg",
    }),
    "",
  );
  assert.equal(
    getFolderBrowserStatusMessage(false, 0, 0, {
      searching: false,
      activePrefix: ".claude",
    }),
    '当前目录下没有匹配 ".claude" 的子文件夹。',
  );
  assert.equal(
    getFolderBrowserStatusMessage(false, 0, 0, {
      searching: false,
      activePrefix: "",
    }),
    "当前目录下没有子文件夹，可直接授权当前目录或新建文件夹。",
  );
});

test("isValidFolderFilterPrefix mirrors backend 128-char, separator, and control-char limits", () => {
  assert.equal(isValidFolderFilterPrefix(""), true);
  assert.equal(isValidFolderFilterPrefix("   "), true);
  assert.equal(isValidFolderFilterPrefix(".config"), true);
  assert.equal(isValidFolderFilterPrefix("a".repeat(128)), true);
  assert.equal(isValidFolderFilterPrefix("a".repeat(129)), false);
  assert.equal(isValidFolderFilterPrefix("src/web"), false);
  assert.equal(isValidFolderFilterPrefix("src\\web"), false);
  assert.equal(isValidFolderFilterPrefix("bad\u0007name"), false);
});

test("RemoteFolderBrowserModal always renders filter input in small dirs and discovers hidden dot-folders via debounced prefix search", async () => {
  await withFakeWindow(async () => {
    const timers = createFakeTimers();
    const calls: string[] = [];

    const requestWithIdentity = async (
      url: string,
    ): Promise<RemoteFsDirsResponse> => {
      calls.push(url);
      const parsed = new URL(url, "http://localhost");
      const prefix = parsed.searchParams.get("prefix");
      if (prefix === ".c") {
        return {
          ok: true,
          current_path: "/home/demo",
          display_path: "/home/demo",
          entries: [
            { name: ".claude", path: "/home/demo/.claude" },
            { name: ".config", path: "/home/demo/.config" },
          ],
          has_more: false,
        };
      }
      return {
        ok: true,
        current_path: "/home/demo",
        display_path: "/home/demo",
        entries: [
          { name: "Desktop", path: "/home/demo/Desktop" },
          { name: "Projects", path: "/home/demo/Projects" },
        ],
        has_more: false,
      };
    };

    const harness = createComponentTestHarness(
      () =>
        RemoteFolderBrowserModal({
          open: true,
          runnerId: "runner-1",
          runnerLabel: "Dev Linux",
          requestWithIdentity: requestWithIdentity as never,
          onClose: () => {},
          onAuthorized: () => {},
        }) as ReactElement,
    );

    try {
      harness.render();
      await flushMicrotasks();
      const loaded = harness.render();

      assert.equal(calls.length, 1);
      assert.equal(calls[0], "/runners/runner-1/fs/dirs");

      const filterInput = findElement(
        loaded.tree,
        (el) =>
          el.type === "input" && el.props["aria-label"] === "筛选子文件夹",
      );
      assert.ok(
        filterInput,
        "Filter input must render even when entries.length <= 6",
      );

      // Type ".c" in two quick keystrokes: only one debounced request should fire
      (
        filterInput.props.onChange as (e: { target: { value: string } }) => void
      )({
        target: { value: "." },
      });
      const afterDot = harness.render();
      const filterInput2 = findElement(
        afterDot.tree,
        (el) =>
          el.type === "input" && el.props["aria-label"] === "筛选子文件夹",
      );
      assert.ok(filterInput2);
      (
        filterInput2.props.onChange as (e: {
          target: { value: string };
        }) => void
      )({
        target: { value: ".c" },
      });
      assert.equal(timers.pendingCount(), 1);
      assert.deepEqual(timers.pendingDelays(), [220]);
      assert.equal(calls.length, 1);

      timers.flushAll();
      await flushMicrotasks();
      const afterSearch = harness.render();

      assert.equal(calls.length, 2);
      assert.equal(
        calls[1],
        "/runners/runner-1/fs/dirs?path=%2Fhome%2Fdemo&prefix=.c",
      );
      assert.match(afterSearch.markup, /\.claude/);
      assert.match(afterSearch.markup, /\.config/);

      // filterText is preserved after same-directory prefix search
      const preservedInput = findElement(
        afterSearch.tree,
        (el) =>
          el.type === "input" && el.props["aria-label"] === "筛选子文件夹",
      );
      assert.equal(preservedInput?.props.value, ".c");
    } finally {
      harness.unmount();
      timers.restore();
    }
  });
});

test("RemoteFolderBrowserModal guides keyword filtering on has_more, aborts superseded searches without flashing empty states, and syncs listbox options", async () => {
  await withFakeWindow(async () => {
    const timers = createFakeTimers();
    interface PendingReq {
      url: string;
      signal?: AbortSignal | undefined;
      resolve: (res: RemoteFsDirsResponse) => void;
    }
    const pending: PendingReq[] = [];

    const requestWithIdentity = (
      url: string,
      _body?: unknown,
      _timeout?: number,
      _opts?: unknown,
      signal?: AbortSignal,
    ): Promise<RemoteFsDirsResponse> =>
      new Promise((resolve) => {
        pending.push({ url, signal, resolve });
      });

    const harness = createComponentTestHarness(
      () =>
        RemoteFolderBrowserModal({
          open: true,
          runnerId: "runner-1",
          runnerLabel: "Big Host",
          requestWithIdentity: requestWithIdentity as never,
          onClose: () => {},
          onAuthorized: () => {},
        }) as ReactElement,
    );

    try {
      harness.render();
      assert.equal(pending.length, 1);
      pending[0]!.resolve({
        ok: true,
        current_path: "/srv/monorepo",
        display_path: "/srv/monorepo",
        parent_path: "/srv",
        home_path: "/home/demo",
        roots: ["/"],
        entries: [
          { name: "alpha", path: "/srv/monorepo/alpha" },
          { name: "beta", path: "/srv/monorepo/beta" },
        ],
        has_more: true,
      });
      await flushMicrotasks();
      const loaded = harness.render();

      assert.match(
        loaded.markup,
        /目录项过多，仅展示前 2 项，可输入关键字筛选。/,
      );
      assert.doesNotMatch(loaded.markup, /输入完整路径/);

      // Start first prefix search "z"
      const filterInput = findElement(
        loaded.tree,
        (el) =>
          el.type === "input" && el.props["aria-label"] === "筛选子文件夹",
      );
      assert.ok(filterInput);
      (
        filterInput.props.onChange as (e: { target: { value: string } }) => void
      )({
        target: { value: "z" },
      });
      timers.flushAll();

      // While "z" is in flight: existing entries remain visible, inline searching badge shows, live region announces searching
      const inFlight = harness.render();
      assert.equal(pending.length, 2);
      assert.equal(
        pending[1]!.url,
        "/runners/runner-1/fs/dirs?path=%2Fsrv%2Fmonorepo&prefix=z",
      );
      assert.match(inFlight.markup, /alpha/);
      assert.match(inFlight.markup, /搜索中…/);
      assert.match(
        inFlight.markup,
        /<div class="sr-only" role="status" aria-live="polite" aria-atomic="true">正在搜索匹配的子文件夹…<\/div>/,
      );
      assert.doesNotMatch(inFlight.markup, /没有匹配/);

      // User refines query to "zeta" before "z" completes: "z" must be aborted
      const filterInput2 = findElement(
        inFlight.tree,
        (el) =>
          el.type === "input" && el.props["aria-label"] === "筛选子文件夹",
      );
      assert.ok(filterInput2);
      assert.equal(filterInput2.props.disabled, false);
      (
        filterInput2.props.onChange as (e: {
          target: { value: string };
        }) => void
      )({
        target: { value: "zeta" },
      });
      assert.equal(pending[1]!.signal?.aborted, true);

      timers.flushAll();
      assert.equal(pending.length, 3);
      assert.equal(
        pending[2]!.url,
        "/runners/runner-1/fs/dirs?path=%2Fsrv%2Fmonorepo&prefix=zeta",
      );

      // Even if stale "z" resolves out of order after "zeta", it must be ignored
      pending[2]!.resolve({
        ok: true,
        current_path: "/srv/monorepo",
        display_path: "/srv/monorepo",
        entries: [{ name: "zeta-service", path: "/srv/monorepo/zeta-service" }],
        has_more: false,
      });
      await flushMicrotasks();

      pending[1]!.resolve({
        ok: true,
        current_path: "/srv/monorepo",
        display_path: "/srv/monorepo",
        entries: [{ name: "stale-z", path: "/srv/monorepo/stale-z" }],
        has_more: false,
      });
      await flushMicrotasks();

      const afterZeta = harness.render();
      assert.match(afterZeta.markup, /zeta-service/);
      assert.doesNotMatch(afterZeta.markup, /stale-z/);
      assert.doesNotMatch(afterZeta.markup, /搜索中…/);

      // Listbox option props stay synced with new entries
      const options = findAllElements(
        afterZeta.tree,
        (el) => el.type === "button" && el.props.role === "option",
      );
      assert.equal(options.length, 1);
      assert.equal(options[0]!.props.tabIndex, 0);

      // Clearing filter reloads unfiltered listing without prefix
      const filterInput3 = findElement(
        afterZeta.tree,
        (el) =>
          el.type === "input" && el.props["aria-label"] === "筛选子文件夹",
      );
      assert.ok(filterInput3);
      (
        filterInput3.props.onChange as (e: {
          target: { value: string };
        }) => void
      )({
        target: { value: "" },
      });
      timers.flushAll();
      assert.equal(pending.length, 4);
      assert.equal(
        pending[3]!.url,
        "/runners/runner-1/fs/dirs?path=%2Fsrv%2Fmonorepo",
      );
    } finally {
      harness.unmount();
      timers.restore();
    }
  });
});

test("RemoteFolderBrowserModal resets filterText on directory navigation and folder creation", async () => {
  await withFakeWindow(async () => {
    const timers = createFakeTimers();
    const calls: string[] = [];

    const requestWithIdentity = async (url: string) => {
      calls.push(url);
      if (url.includes("/fs/mkdir")) {
        return { ok: true, created_path: "/work/new-dir" };
      }
      const parsed = new URL(url, "http://localhost");
      const targetPath = parsed.searchParams.get("path") || "/work";
      return {
        ok: true,
        current_path: targetPath,
        display_path: targetPath,
        parent_path: "/srv",
        home_path: "/home/demo",
        roots: ["/"],
        entries: [{ name: "child", path: `${targetPath}/child` }],
        has_more: false,
      };
    };

    const harness = createComponentTestHarness(
      () =>
        RemoteFolderBrowserModal({
          open: true,
          runnerId: "runner-1",
          runnerLabel: "Dev Box",
          requestWithIdentity: requestWithIdentity as never,
          onClose: () => {},
          onAuthorized: () => {},
        }) as ReactElement,
    );

    try {
      harness.render();
      await flushMicrotasks();
      let state = harness.render();

      const setFilter = (value: string) => {
        const input = findElement(
          state.tree,
          (el) =>
            el.type === "input" && el.props["aria-label"] === "筛选子文件夹",
        );
        assert.ok(input);
        (input.props.onChange as (e: { target: { value: string } }) => void)({
          target: { value },
        });
        state = harness.render();
      };

      const getFilterValue = () =>
        findElement(
          state.tree,
          (el) =>
            el.type === "input" && el.props["aria-label"] === "筛选子文件夹",
        )?.props.value;

      // 1. Subfolder click cancels pending timer, clears filterText, omits prefix
      setFilter("child");
      assert.equal(timers.pendingCount(), 1);
      const childBtn = findElement(
        state.tree,
        (el) => el.type === "button" && el.props.role === "option",
      );
      assert.ok(childBtn);
      (childBtn.props.onClick as () => void)();
      const navigating = findElement(
        harness.render().tree,
        (el) =>
          el.type === "input" && el.props["aria-label"] === "筛选子文件夹",
      );
      assert.equal(navigating?.props.disabled, true);
      assert.equal(timers.pendingCount(), 0);
      await flushMicrotasks();
      state = harness.render();
      assert.equal(getFilterValue(), "");
      assert.equal(
        calls.at(-1),
        "/runners/runner-1/fs/dirs?path=%2Fwork%2Fchild",
      );

      // 2. Parent / home / root pills clear filterText and omit prefix
      for (const [label, expectedPath] of [
        ["上级目录", "%2Fsrv"],
        ["主目录", "%2Fhome%2Fdemo"],
        ["/", "%2F"],
      ] as const) {
        setFilter("abc");
        const pill = findElement(
          state.tree,
          (el) => el.type === "button" && el.props.children === label,
        );
        assert.ok(pill, `Missing nav pill ${label}`);
        (pill.props.onClick as () => void)();
        await flushMicrotasks();
        state = harness.render();
        assert.equal(getFilterValue(), "");
        assert.equal(
          calls.at(-1),
          `/runners/runner-1/fs/dirs?path=${expectedPath}`,
        );
      }

      // 3. Navigate back to /work, set filter, create folder -> clears filterText
      const pathInput = findElement(
        state.tree,
        (el) =>
          el.type === "input" && el.props["aria-label"] === "当前主机路径",
      );
      assert.ok(pathInput);
      (pathInput.props.onChange as (e: { target: { value: string } }) => void)({
        target: { value: "/work" },
      });
      state = harness.render();
      const pathForm = findElement(
        state.tree,
        (el) =>
          el.type === "form" && el.props.className === "remote-fs-pathbar",
      );
      assert.ok(pathForm);
      (pathForm.props.onSubmit as (e: { preventDefault: () => void }) => void)({
        preventDefault: () => {},
      });
      await flushMicrotasks();
      state = harness.render();

      setFilter("old-filter");
      const mkdirToggle = findElement(
        state.tree,
        (el) => el.type === "button" && el.props.children === "新建文件夹",
      );
      assert.ok(mkdirToggle);
      (mkdirToggle.props.onClick as () => void)();
      state = harness.render();

      const mkdirInput = findElement(
        state.tree,
        (el) =>
          el.type === "input" && el.props["aria-label"] === "新文件夹名称",
      );
      assert.ok(mkdirInput);
      (mkdirInput.props.onChange as (e: { target: { value: string } }) => void)(
        {
          target: { value: "new-dir" },
        },
      );
      state = harness.render();

      const mkdirForm = findElement(
        state.tree,
        (el) => el.type === "form" && el.props.className === "remote-fs-mkdir",
      );
      assert.ok(mkdirForm);
      (mkdirForm.props.onSubmit as (e: { preventDefault: () => void }) => void)(
        {
          preventDefault: () => {},
        },
      );
      await flushMicrotasks();
      state = harness.render();

      assert.equal(getFilterValue(), "");
      assert.equal(
        calls.at(-1),
        "/runners/runner-1/fs/dirs?path=%2Fwork%2Fnew-dir",
      );
    } finally {
      harness.unmount();
      timers.restore();
    }
  });
});

test("RemoteFolderBrowserModal binds invalid_fs_prefix errors to filter input via FormFieldError and clears on next edit", async () => {
  await withFakeWindow(async () => {
    const timers = createFakeTimers();
    let rejectOnServer = false;

    const requestWithIdentity = async (
      url: string,
    ): Promise<RemoteFsDirsResponse> => {
      const parsed = new URL(url, "http://localhost");
      if (rejectOnServer && parsed.searchParams.has("prefix")) {
        return { ok: false, error: "invalid_fs_prefix" };
      }
      return {
        ok: true,
        current_path: "/work/repo",
        display_path: "/work/repo",
        entries: [{ name: "packages", path: "/work/repo/packages" }],
        has_more: false,
      };
    };

    const harness = createComponentTestHarness(
      () =>
        RemoteFolderBrowserModal({
          open: true,
          runnerId: "runner-1",
          runnerLabel: "Dev Box",
          requestWithIdentity: requestWithIdentity as never,
          onClose: () => {},
          onAuthorized: () => {},
        }) as ReactElement,
    );

    try {
      harness.render();
      await flushMicrotasks();
      let state = harness.render();

      // 1. Pasting path separator "/" triggers invalid_fs_prefix scoped to filter input
      const filterInput = findElement(
        state.tree,
        (el) =>
          el.type === "input" && el.props["aria-label"] === "筛选子文件夹",
      );
      assert.ok(filterInput);
      (
        filterInput.props.onChange as (e: { target: { value: string } }) => void
      )({
        target: { value: "foo/bar" },
      });
      timers.flushAll();
      await flushMicrotasks();
      state = harness.render();

      const alertMatch = state.markup.match(
        /<p id="([^"]+)" class="remote-fs-error" role="alert">目录筛选前缀无效。<\/p>/,
      );
      assert.ok(alertMatch?.[1], "Expected inline invalid_fs_prefix alert");
      assert.match(
        state.markup,
        new RegExp(
          `<input[^>]*aria-label="筛选子文件夹"[^>]*aria-invalid="true"[^>]*aria-describedby="${alertMatch[1]}"`,
        ),
      );
      assert.doesNotMatch(
        state.markup,
        /<input[^>]*aria-label="当前主机路径"[^>]*aria-invalid=/,
      );
      // Current directory stays browsable
      assert.match(state.markup, /packages/);

      // Editing filter input clears the error immediately
      const filterInputAfterErr = findElement(
        state.tree,
        (el) =>
          el.type === "input" && el.props["aria-label"] === "筛选子文件夹",
      );
      assert.ok(filterInputAfterErr);
      (
        filterInputAfterErr.props.onChange as (e: {
          target: { value: string };
        }) => void
      )({
        target: { value: "pkg" },
      });
      state = harness.render();
      assert.doesNotMatch(state.markup, /role="alert"/);
      assert.doesNotMatch(state.markup, /aria-invalid=/);

      // 2. Server-returned invalid_fs_prefix also scopes error to filter input
      rejectOnServer = true;
      timers.flushAll();
      await flushMicrotasks();
      state = harness.render();
      const serverAlert = state.markup.match(
        /<p id="([^"]+)" class="remote-fs-error" role="alert">目录筛选前缀无效。<\/p>/,
      );
      assert.ok(serverAlert?.[1]);
      assert.match(
        state.markup,
        new RegExp(
          `<input[^>]*aria-label="筛选子文件夹"[^>]*aria-invalid="true"[^>]*aria-describedby="${serverAlert[1]}"`,
        ),
      );
    } finally {
      harness.unmount();
      timers.restore();
    }
  });
});
