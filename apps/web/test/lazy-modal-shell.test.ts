import assert from "node:assert/strict";
import { register } from "node:module";
import test from "node:test";
import { createElement, type ComponentType } from "react";
import { renderToStaticMarkup } from "react-dom/server";

register(
  "data:text/javascript," +
    encodeURIComponent(
      'export async function load(url, context, nextLoad) { if (url.endsWith(".css")) return { format: "module", source: "", shortCircuit: true }; return nextLoad(url, context); }',
    ),
  import.meta.url,
);

const {
  LazyModalErrorBoundary,
  LazyModalErrorOverlay,
  LazyModalLoadingOverlay,
  LazyModalShell,
} = await import("../src/components/remote/LazyModalShell");
const { RemoteConsoleModals } =
  await import("../src/components/remote/RemoteConsoleModals");
const { activateDialogFocus } = await import("../src/lib/dialog-focus");

function createMinimalModalsProps(
  overrides: Partial<Parameters<typeof RemoteConsoleModals>[0]> = {},
): Parameters<typeof RemoteConsoleModals>[0] {
  return {
    paletteOpen: false,
    setPaletteOpen: () => {},
    allDeviceGroups: [],
    attention: [],
    sessions: [],
    discovered: new Map(),
    selected: "",
    isMobile: false,
    sidebarCollapsed: false,
    showDeviceLabel: false,
    activeRunnerId: "",
    onSelectActiveSession: () => {},
    onResumeCandidate: () => {},
    onToggleSidebar: () => {},
    launchState: {
      openLaunchModal: () => {},
      setWorkspace: () => {},
      setNativeId: () => {},
    } as unknown as Parameters<typeof RemoteConsoleModals>[0]["launchState"],
    runner: "",
    runners: [],
    folderBrowserOpen: false,
    setFolderBrowserOpen: () => {},
    requestWithIdentity: async () => ({}) as never,
    onAuthorizedWorkspace: () => {},
    insightsOpen: false,
    setInsightsOpen: () => {},
    setInsightsRunnerId: () => {},
    settingsOpen: false,
    onOpenSettings: () => {},
    onCloseSettings: () => {},
    panelConfig: { gatewayBase: "https://gateway.example.test", userId: "u1" },
    setPanelConfig: () => {},
    onRefresh: () => {},
    ...overrides,
  };
}

function createFakeDialogDom() {
  class FakeElement {
    tagName: string;
    parentElement: FakeElement | null = null;
    children: FakeElement[] = [];
    inert = false;
    isConnected = true;
    offsetParent: FakeElement | null = null;
    ownerDocument: FakeDocument;
    private focusable: boolean;

    constructor(
      doc: FakeDocument,
      tagName: string,
      opts?: { focusable?: boolean },
    ) {
      this.ownerDocument = doc;
      this.tagName = tagName.toUpperCase();
      this.focusable = opts?.focusable ?? false;
      if (this.focusable) {
        this.offsetParent = this;
      }
    }

    appendChild(child: FakeElement): FakeElement {
      child.parentElement = this;
      this.children.push(child);
      return child;
    }

    getAttribute(): string | null {
      return null;
    }

    hasAttribute(): boolean {
      return false;
    }

    contains(target: FakeElement | null): boolean {
      let cur = target;
      while (cur !== null) {
        if (cur === this) return true;
        cur = cur.parentElement;
      }
      return false;
    }

    focus(): void {
      this.ownerDocument.activeElement = this;
    }

    querySelector<T = FakeElement>(_selector: string): T | null {
      return this.querySelectorAll<T>(_selector)[0] ?? null;
    }

    querySelectorAll<T = FakeElement>(_selector: string): T[] {
      const result: FakeElement[] = [];
      const visit = (node: FakeElement) => {
        for (const child of node.children) {
          if (child.focusable) result.push(child);
          visit(child);
        }
      };
      visit(this);
      return result as unknown as T[];
    }
  }

  class FakeDocument {
    body: FakeElement;
    activeElement: FakeElement | null = null;
    private listeners = new Map<string, Set<(event: KeyboardEvent) => void>>();

    constructor() {
      this.body = new FakeElement(this, "body");
    }

    create(tagName: string, opts?: { focusable?: boolean }): FakeElement {
      return new FakeElement(this, tagName, opts);
    }

    addEventListener(type: string, fn: (event: KeyboardEvent) => void): void {
      let set = this.listeners.get(type);
      if (!set) {
        set = new Set();
        this.listeners.set(type, set);
      }
      set.add(fn);
    }

    removeEventListener(
      type: string,
      fn: (event: KeyboardEvent) => void,
    ): void {
      this.listeners.get(type)?.delete(fn);
    }

    dispatchKeyDown(event: Partial<KeyboardEvent>): void {
      const listeners = this.listeners.get("keydown");
      if (!listeners) return;
      const fullEvent = {
        key: "",
        shiftKey: false,
        defaultPrevented: false,
        isComposing: false,
        keyCode: 0,
        preventDefault() {
          fullEvent.defaultPrevented = true;
        },
        ...event,
      };
      for (const fn of listeners) {
        fn(fullEvent as unknown as KeyboardEvent);
      }
    }
  }

  return new FakeDocument();
}

test("LazyModalShell renders accessible loading skeleton dialog while lazy chunk is pending", () => {
  const pendingLoader = () =>
    new Promise<{ default: ComponentType }>((_) => {});
  const markup = renderToStaticMarkup(
    createElement(LazyModalShell, {
      title: "设置",
      loader: pendingLoader,
      onClose: () => {},
      render: (Comp) => createElement(Comp),
    }),
  );

  assert.match(markup, /role="dialog"/);
  assert.match(markup, /aria-modal="true"/);
  assert.match(markup, /aria-labelledby="/);
  assert.match(markup, /role="status"/);
  assert.match(markup, /aria-live="polite"/);
  assert.match(markup, /aria-busy="true"/);
  assert.match(markup, /正在加载设置…/);
  assert.match(markup, /aria-label="关闭设置"/);
  assert.match(markup, />关闭<\/button>/);
});

test("RemoteConsoleModals renders dismissible loading overlay for both SettingsPage and RunnerInsightsPanel while preserving parent console", () => {
  const settingsMarkup = renderToStaticMarkup(
    createElement(
      "div",
      { className: "remote-console" },
      createElement(
        "main",
        { id: "remote-main-content" },
        createElement("textarea", { defaultValue: "保留中的草稿" }),
      ),
      createElement(
        RemoteConsoleModals,
        createMinimalModalsProps({ settingsOpen: true }),
      ),
    ),
  );

  assert.match(settingsMarkup, /保留中的草稿/);
  assert.match(settingsMarkup, /class="lazy-modal-shell-overlay"/);
  assert.match(settingsMarkup, /role="dialog"/);
  assert.match(settingsMarkup, /aria-modal="true"/);
  assert.match(settingsMarkup, /role="status"/);
  assert.match(settingsMarkup, /正在加载设置…/);
  assert.match(settingsMarkup, /aria-label="关闭设置"/);

  const insightsMarkup = renderToStaticMarkup(
    createElement(
      "div",
      { className: "remote-console" },
      createElement(
        "main",
        { id: "remote-main-content" },
        createElement("textarea", { defaultValue: "保留中的草稿" }),
      ),
      createElement(
        RemoteConsoleModals,
        createMinimalModalsProps({ insightsOpen: true }),
      ),
    ),
  );

  assert.match(insightsMarkup, /保留中的草稿/);
  assert.match(insightsMarkup, /class="lazy-modal-shell-overlay"/);
  assert.match(insightsMarkup, /role="dialog"/);
  assert.match(insightsMarkup, /aria-modal="true"/);
  assert.match(insightsMarkup, /role="status"/);
  assert.match(insightsMarkup, /正在加载电脑用量与能力洞察…/);
  assert.match(insightsMarkup, /aria-label="关闭电脑用量与能力洞察"/);
});

test("LazyModalErrorOverlay renders role=alert recovery card with Retry, Close, and Reload actions", () => {
  const markup = renderToStaticMarkup(
    createElement(LazyModalErrorOverlay, {
      title: "电脑用量与能力洞察",
      onRetry: () => {},
      onClose: () => {},
      onReload: () => {},
    }),
  );

  assert.match(markup, /role="dialog"/);
  assert.match(markup, /aria-modal="true"/);
  assert.match(markup, /role="alert"/);
  assert.match(markup, /电脑用量与能力洞察加载失败/);
  assert.match(markup, /当前会话与未发送内容已保留/);
  assert.match(markup, />重试加载<\/button>/);
  assert.match(markup, />关闭<\/button>/);
  assert.match(markup, />刷新页面<\/button>/);
});

test("LazyModalErrorBoundary isolates errors, logs diagnostics, and resets cleanly on retry, close, or resetKey change", () => {
  let retryCalls = 0;
  let closeCalls = 0;
  let reloadCalls = 0;
  const loggedErrors: unknown[][] = [];
  const origError = console.error;
  console.error = (...args: unknown[]) => {
    loggedErrors.push(args);
  };

  try {
    assert.deepEqual(LazyModalErrorBoundary.getDerivedStateFromError(), {
      hasError: true,
    });

    const boundary = new LazyModalErrorBoundary({
      title: "设置",
      resetKey: "k:0",
      onRetry: () => {
        retryCalls += 1;
      },
      onClose: () => {
        closeCalls += 1;
      },
      onReload: () => {
        reloadCalls += 1;
      },
      children: createElement("div", null, "loaded-modal"),
    });

    const stateUpdates: Array<{ hasError: boolean }> = [];
    boundary.setState = ((partial: { hasError: boolean }) => {
      boundary.state = { ...boundary.state, ...partial };
      stateUpdates.push(partial);
    }) as typeof boundary.setState;

    // Simulate dynamic import rejection caught by boundary
    const chunkError = new TypeError(
      "Failed to fetch dynamically imported module",
    );
    boundary.state = LazyModalErrorBoundary.getDerivedStateFromError();
    boundary.componentDidCatch(chunkError, {
      componentStack: "\n    at Lazy\n    at LazyModalShell",
    });

    assert.equal(loggedErrors.length, 1);
    assert.equal(loggedErrors[0]?.[0], "[AgentHub LazyModalShell]");
    assert.equal(loggedErrors[0]?.[1], chunkError);

    // While in error state, render returns the in-modal recovery overlay, keeping siblings untouched
    const errorMarkup = renderToStaticMarkup(
      createElement(
        "div",
        null,
        createElement("main", null, "active-session-and-draft"),
        boundary.render(),
      ),
    );
    assert.match(errorMarkup, /active-session-and-draft/);
    assert.match(errorMarkup, /role="alert"/);
    assert.match(errorMarkup, /设置加载失败/);

    // Clicking Retry invokes onRetry (triggering fresh React.lazy attempt) and clears hasError
    boundary.handleRetry();
    assert.equal(retryCalls, 1);
    assert.equal(boundary.state.hasError, false);
    assert.match(
      renderToStaticMarkup(createElement("div", null, boundary.render())),
      /loaded-modal/,
    );

    // Simulate runtime render error inside modal, then Close resets state and invokes onClose
    boundary.state = LazyModalErrorBoundary.getDerivedStateFromError();
    boundary.handleClose();
    assert.equal(closeCalls, 1);
    assert.equal(boundary.state.hasError, false);

    // Secondary Reload fallback delegates to onReload
    boundary.handleReload();
    assert.equal(reloadCalls, 1);

    // External resetKey change clears error state automatically
    boundary.state = LazyModalErrorBoundary.getDerivedStateFromError();
    boundary.componentDidUpdate({
      ...boundary.props,
      resetKey: "k:previous",
    });
    assert.equal(boundary.state.hasError, false);
    assert.ok(stateUpdates.length >= 3);
  } finally {
    console.error = origError;
  }
});

test("Escape key dismisses loading/error modal overlay while respecting IME composition and restoring background inert state", () => {
  const doc = createFakeDialogDom();
  const consoleMain = doc.create("main");
  const triggerBtn = doc.create("button", { focusable: true });
  consoleMain.appendChild(triggerBtn);
  doc.body.appendChild(consoleMain);

  const modalOverlay = doc.create("div");
  const closeBtn = doc.create("button", { focusable: true });
  modalOverlay.appendChild(closeBtn);
  doc.body.appendChild(modalOverlay);

  triggerBtn.focus();
  let dismissed = 0;
  const cleanup = activateDialogFocus(modalOverlay as unknown as HTMLElement, {
    onEscape: () => {
      dismissed += 1;
    },
    doc: doc as unknown as Document,
  });

  // Console behind modal is marked inert while modal overlay is active, and focus moved into modal
  assert.equal(consoleMain.inert, true);
  assert.equal(doc.activeElement, closeBtn);

  // IME composing Escape must not close the modal
  doc.dispatchKeyDown({ key: "Escape", isComposing: true });
  doc.dispatchKeyDown({ key: "Escape", keyCode: 229 });
  assert.equal(dismissed, 0);

  // Plain Escape dismisses the modal
  doc.dispatchKeyDown({ key: "Escape" });
  assert.equal(dismissed, 1);

  // Cleanup restores background interactivity and caller focus
  cleanup();
  assert.equal(consoleMain.inert, false);
  assert.equal(doc.activeElement, triggerBtn);
});

test("LazyModalLoadingOverlay supports custom loadingLabel", () => {
  const markup = renderToStaticMarkup(
    createElement(LazyModalLoadingOverlay, {
      title: "设置",
      loadingLabel: "正在拉取设置模块…",
      onClose: () => {},
    }),
  );

  assert.match(markup, /正在拉取设置模块…/);
  assert.match(markup, /role="status"/);
});
