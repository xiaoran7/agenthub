import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import {
  FormFieldError,
  getFormFieldAriaProps,
} from "../src/components/FormFieldError";
import { SkipLink, canFocusSkipTarget } from "../src/components/SkipLink";
import { AuthBootstrapErrorScreen } from "../src/components/ConsoleEntryGuard";
import { GatewayStatusSheet } from "../src/components/SettingsActionSheets";
import { ConnectionSettingsSection } from "../src/components/settings/AppearanceAndAppSections";
import {
  RemoteFolderBrowserModal,
  getFolderBrowserStatusMessage,
} from "../src/components/remote/RemoteFolderBrowserModal";
import {
  RemoteInAppToast,
  formatToastAnnouncement,
  isToastBlurLeaving,
  shouldPauseToastAutoDismiss,
} from "../src/components/remote/RemoteInAppToast";
import { RemoteHeader } from "../src/components/remote/RemoteHeader";
import {
  REMOTE_SIDEBAR_ID,
  RemoteSidebar,
  type RemoteSidebarProps,
} from "../src/components/remote/RemoteSidebar";
import { resolveSidebarToggleFocusTarget } from "../src/components/remote/useRemoteSidebarState";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WEB_SRC_DIR = path.resolve(__dirname, "../src");

test("getFormFieldAriaProps links aria-invalid and aria-describedby only when in error", () => {
  assert.deepEqual(getFormFieldAriaProps("err-1", true), {
    "aria-invalid": true,
    "aria-describedby": "err-1",
  });
  assert.deepEqual(getFormFieldAriaProps("err-1", true, "hint-1"), {
    "aria-invalid": true,
    "aria-describedby": "hint-1 err-1",
  });
  assert.deepEqual(getFormFieldAriaProps("err-1", false), {});
  assert.deepEqual(getFormFieldAriaProps("err-1", false, "hint-1"), {
    "aria-describedby": "hint-1",
  });
});

test("FormFieldError renders role=alert with stable id when message is non-empty and omits when empty or whitespace", () => {
  const rendered = renderToStaticMarkup(
    createElement(FormFieldError, {
      id: "pw-err",
      className: "account-error",
      message: "两次输入的密码不一致",
    }),
  );
  assert.equal(
    rendered,
    '<p id="pw-err" class="account-error" role="alert">两次输入的密码不一致</p>',
  );

  for (const emptyMessage of [undefined, "", "   ", "\n\t  "]) {
    assert.equal(
      renderToStaticMarkup(
        createElement(FormFieldError, {
          id: "pw-err",
          className: "account-error",
          message: emptyMessage,
        }),
      ),
      "",
    );
  }
});

test("SkipLink renders an anchor targeting the main landmark id", () => {
  const markup = renderToStaticMarkup(
    createElement(SkipLink, { targetId: "remote-main-content" }),
  );
  assert.equal(
    markup,
    '<a class="skip-link" href="#remote-main-content">跳到主内容</a>',
  );
});

test("canFocusSkipTarget rejects null, inert elements, and descendants of inert ancestors", () => {
  assert.equal(canFocusSkipTarget(null), false);

  const makeTarget = (opts: {
    inert?: boolean;
    hasInertAttr?: boolean;
    hasInertAncestor?: boolean;
  }) =>
    ({
      inert: opts.inert ?? false,
      hasAttribute: (name: string) => name === "inert" && !!opts.hasInertAttr,
      closest: (selector: string) =>
        selector === "[inert]" && opts.hasInertAncestor
          ? ({} as Element)
          : null,
    }) as unknown as HTMLElement;

  assert.equal(canFocusSkipTarget(makeTarget({})), true);
  assert.equal(canFocusSkipTarget(makeTarget({ inert: true })), false);
  assert.equal(canFocusSkipTarget(makeTarget({ hasInertAttr: true })), false);
  assert.equal(
    canFocusSkipTarget(makeTarget({ hasInertAncestor: true })),
    false,
  );
});

test("AuthBootstrapErrorScreen renders a level-one heading inside main", () => {
  const markup = renderToStaticMarkup(
    createElement(AuthBootstrapErrorScreen, {
      message: "网络断开",
      onRetry: () => {},
      onGoToLogin: () => {},
    }),
  );
  assert.match(markup, /<main class="account-entry">/);
  assert.match(markup, /<h1[^>]*>暂时无法连接控制台<\/h1>/);
  assert.doesNotMatch(markup, /<h2[\s>]/);
});

test("ConnectionSettingsSection binds aria-invalid and aria-describedby on error and removes them when cleared", () => {
  const withError = renderToStaticMarkup(
    createElement(ConnectionSettingsSection, {
      account: undefined,
      gatewayBase: "http://example.com",
      userId: "dev",
      errorId: "conn-err",
      hasError: true,
      onGatewayBaseChange: () => {},
      onUserIdChange: () => {},
    }),
  );
  assert.equal(
    (withError.match(/aria-invalid="true"/g) ?? []).length,
    2,
    "Both gateway and user-id inputs should be marked aria-invalid when in error",
  );
  assert.equal(
    (withError.match(/aria-describedby="conn-err"/g) ?? []).length,
    2,
    "Both gateway and user-id inputs should reference errorId when in error",
  );

  const cleared = renderToStaticMarkup(
    createElement(ConnectionSettingsSection, {
      account: undefined,
      gatewayBase: "",
      userId: "dev",
      errorId: "conn-err",
      hasError: false,
      onGatewayBaseChange: () => {},
      onUserIdChange: () => {},
    }),
  );
  assert.doesNotMatch(cleared, /aria-invalid=/);
  assert.doesNotMatch(cleared, /aria-describedby=/);
});

test("RemoteInAppToast mounts a persistent atomic polite live region separated from interactive buttons", () => {
  const markup = renderToStaticMarkup(
    createElement(RemoteInAppToast, {
      attention: [],
      sessions: [],
      discovered: new Map(),
      runners: [],
      selected: "",
      onJumpSession: () => {},
    }),
  );
  assert.equal(
    markup,
    '<div class="sr-only" role="status" aria-live="polite" aria-atomic="true"></div>',
  );

  assert.equal(formatToastAnnouncement(null), "");
  const summary = formatToastAnnouncement({
    label: "等待授权",
    meta: "MacBook · Claude",
    title: "修复构建",
  });
  assert.equal(summary, "等待授权，MacBook · Claude，修复构建");
  assert.doesNotMatch(summary, /查看|关闭提醒/);
});

test("RemoteInAppToast pauses auto-dismiss on hover or focus and preserves pause across internal focus moves", () => {
  assert.equal(shouldPauseToastAutoDismiss(false, false), false);
  assert.equal(shouldPauseToastAutoDismiss(true, false), true);
  assert.equal(shouldPauseToastAutoDismiss(false, true), true);
  assert.equal(shouldPauseToastAutoDismiss(true, true), true);

  const actionButton = {} as Node;
  const closeButton = {} as Node;
  const outsideNode = {} as Node;
  const toastContainer = {
    contains: (target: Node | null) =>
      target === actionButton || target === closeButton,
  };

  assert.equal(isToastBlurLeaving(toastContainer, closeButton), false);
  assert.equal(isToastBlurLeaving(toastContainer, actionButton), false);
  assert.equal(isToastBlurLeaving(toastContainer, outsideNode), true);
  assert.equal(isToastBlurLeaving(toastContainer, null), true);

  const source = fs.readFileSync(
    path.join(WEB_SRC_DIR, "components/remote/RemoteInAppToast.tsx"),
    "utf8",
  );
  assert.match(source, /onFocus=\{\(\) => setFocused\(true\)\}/);
  assert.match(source, /onBlur=\{\(event\) =>/);
  assert.match(source, /setHovered\(false\);\s*setFocused\(false\);/);
});

test("GatewayStatusSheet exposes role=status, aria-live=polite, and aria-atomic=true on its status card", () => {
  const markup = renderToStaticMarkup(
    createElement(GatewayStatusSheet, {
      config: { gatewayBase: "https://gateway.example.test", userId: "dev" },
      onEditConnection: () => {},
      onClose: () => {},
    }),
  );
  assert.match(
    markup,
    /<div class="settings-sheet-status-card" role="status" aria-live="polite" aria-atomic="true" data-tone="pending">/,
  );
});

test("RemoteFolderBrowserModal keeps a persistent polite live region outside listbox and omits role=listbox when empty", () => {
  assert.equal(getFolderBrowserStatusMessage(true, 0, 0), "正在读取主机目录…");
  assert.equal(
    getFolderBrowserStatusMessage(false, 0, 0),
    "当前目录下没有子文件夹，可直接授权当前目录或新建文件夹。",
  );
  assert.equal(
    getFolderBrowserStatusMessage(false, 5, 0),
    "没有匹配筛选条件的子文件夹。",
  );
  assert.equal(getFolderBrowserStatusMessage(false, 5, 3), "");

  const markup = renderToStaticMarkup(
    createElement(RemoteFolderBrowserModal, {
      open: true,
      runnerId: "runner-1",
      runnerLabel: "Dev Workstation",
      requestWithIdentity: async () => ({ ok: true }) as never,
      onClose: () => {},
      onAuthorized: () => {},
    }),
  );
  assert.match(
    markup,
    /<div class="sr-only" role="status" aria-live="polite" aria-atomic="true">当前目录下没有子文件夹，可直接授权当前目录或新建文件夹。<\/div>/,
  );
  assert.doesNotMatch(
    markup,
    /role="listbox"/,
    "Empty directory state should not mount role=listbox",
  );
  assert.match(
    markup,
    /<div class="remote-fs-list"><div class="remote-fs-empty">/,
  );
});

function createSidebarProps(
  overrides: Partial<RemoteSidebarProps> = {},
): RemoteSidebarProps {
  const nullRef = { current: null };
  return {
    isMobile: false,
    mobileDrawerOpen: false,
    drawerAnimated: false,
    sidebarCollapsed: false,
    sidebarWidth: 280,
    mobileDrawerRef: nullRef,
    searchInputRef: nullRef,
    collapseSidebarBtnRef: nullRef,
    deviceMenuRef: nullRef,
    deviceMenuButtonRef: nullRef,
    agentMenuRef: nullRef,
    agentMenuButtonRef: nullRef,
    onSidebarTouchStart: () => {},
    onSidebarTouchMove: () => {},
    onSidebarTouchEnd: () => {},
    onCloseMobileDrawer: () => {},
    onToggleSidebar: () => {},
    resizerProps: {
      role: "separator",
      tabIndex: 0,
      "aria-orientation": "vertical",
      "aria-label": "调整侧边栏宽度",
      "aria-valuemin": 180,
      "aria-valuemax": 520,
      "aria-valuenow": 280,
      "aria-valuetext": "280 像素",
      title: "拖拽调整宽度，双击重置",
      onMouseDown: () => {},
      onKeyDown: () => {},
      onDoubleClick: () => {},
    },
    onNarrowSidebar: () => {},
    onWidenSidebar: () => {},
    searchOpen: false,
    setSearchOpen: () => {},
    sessionSearchQuery: "",
    setSessionSearchQuery: () => {},
    attention: [],
    workingSessions: [],
    pendingApprovalsBySessionKey: new Map(),
    submittingApproval: null,
    onOpenAttention: () => {},
    onOpenWorking: () => {},
    onResolveAttentionApproval: () => {},
    deviceList: [],
    activeRunnerId: "",
    deviceMenuOpen: false,
    setDeviceMenuOpen: () => {},
    agentMenuOpen: false,
    setAgentMenuOpen: () => {},
    isActiveRunnerHelloPending: false,
    availableAgentsForCurrentDevice: [],
    totalSessionsForCurrentDevice: 0,
    currentAgentInfo: { type: "all", name: "全部", count: 0 },
    providerFilter: "all",
    onSelectDevice: () => {},
    onSelectAgent: () => {},
    flatSessionsForDevice: [],
    visibleSessionCount: 30,
    sessions: [],
    runners: [],
    selected: "",
    busy: false,
    resumingCandidateKey: null,
    copiedSessionId: null,
    pendingApprovalCounts: new Map(),
    supportsCodexControl: () => false,
    onShowMore: () => {},
    onOpenLaunchModal: () => {},
    onSelectActiveSession: () => {},
    onResumeCandidate: () => {},
    onCopySessionId: () => {},
    onOpenInsights: () => {},
    onOpenSettings: () => {},
    ...overrides,
  };
}

test("RemoteSidebar unifies aria-hidden, inert, and disclosure attributes across desktop and mobile states", () => {
  const desktopExpanded = renderToStaticMarkup(
    createElement(
      RemoteSidebar,
      createSidebarProps({ sidebarCollapsed: false }),
    ),
  );
  assert.match(
    desktopExpanded,
    new RegExp(`<aside id="${REMOTE_SIDEBAR_ID}" class="remote-sidebar "`),
  );
  assert.doesNotMatch(desktopExpanded, /<aside[^>]*aria-hidden=/);
  assert.doesNotMatch(desktopExpanded, /<aside[^>]*\binert\b/);
  assert.match(
    desktopExpanded,
    new RegExp(
      `aria-label="收起侧边栏" aria-controls="${REMOTE_SIDEBAR_ID}" aria-expanded="true"`,
    ),
  );

  const desktopCollapsed = renderToStaticMarkup(
    createElement(
      RemoteSidebar,
      createSidebarProps({ sidebarCollapsed: true }),
    ),
  );
  assert.match(
    desktopCollapsed,
    new RegExp(
      `<aside id="${REMOTE_SIDEBAR_ID}" class="remote-sidebar collapsed"[^>]*aria-hidden="true"[^>]*inert=""`,
    ),
  );
  assert.match(
    desktopCollapsed,
    new RegExp(
      `aria-label="收起侧边栏" aria-controls="${REMOTE_SIDEBAR_ID}" aria-expanded="false"`,
    ),
  );

  const mobileClosed = renderToStaticMarkup(
    createElement(
      RemoteSidebar,
      createSidebarProps({ isMobile: true, mobileDrawerOpen: false }),
    ),
  );
  assert.match(
    mobileClosed,
    new RegExp(
      `<aside id="${REMOTE_SIDEBAR_ID}"[^>]*aria-hidden="true"[^>]*inert=""`,
    ),
  );

  const mobileOpen = renderToStaticMarkup(
    createElement(
      RemoteSidebar,
      createSidebarProps({ isMobile: true, mobileDrawerOpen: true }),
    ),
  );
  assert.doesNotMatch(mobileOpen, /<aside[^>]*aria-hidden=/);
  assert.doesNotMatch(mobileOpen, /<aside[^>]*\binert\b/);
  assert.doesNotMatch(mobileOpen, /remote-sidebar-resizer-wrap/);
  assert.doesNotMatch(mobileOpen, /remote-sidebar-resize-btn/);
});

test("RemoteSidebar renders desktop single-pointer resize step buttons outside separator with bound disabled states", () => {
  const defaultHtml = renderToStaticMarkup(
    createElement(
      RemoteSidebar,
      createSidebarProps({ sidebarCollapsed: false, sidebarWidth: 280 }),
    ),
  );
  assert.match(defaultHtml, /class="remote-sidebar-resizer-wrap"/);
  assert.match(
    defaultHtml,
    /<div class="remote-sidebar-resizer" role="separator"[^>]*><\/div><div class="remote-sidebar-resize-controls" role="group" aria-label="调整侧边栏宽度">/,
  );
  assert.match(
    defaultHtml,
    /<button type="button" class="remote-sidebar-resize-btn" aria-label="调窄侧边栏" title="调窄侧边栏">/,
  );
  assert.match(
    defaultHtml,
    /<button type="button" class="remote-sidebar-resize-btn" aria-label="加宽侧边栏" title="加宽侧边栏">/,
  );

  const minHtml = renderToStaticMarkup(
    createElement(
      RemoteSidebar,
      createSidebarProps({ sidebarCollapsed: false, sidebarWidth: 180 }),
    ),
  );
  assert.match(
    minHtml,
    /<button type="button" class="remote-sidebar-resize-btn" aria-label="调窄侧边栏" title="调窄侧边栏" disabled="">/,
  );
  assert.match(
    minHtml,
    /<button type="button" class="remote-sidebar-resize-btn" aria-label="加宽侧边栏" title="加宽侧边栏">/,
  );

  const maxHtml = renderToStaticMarkup(
    createElement(
      RemoteSidebar,
      createSidebarProps({ sidebarCollapsed: false, sidebarWidth: 520 }),
    ),
  );
  assert.match(
    maxHtml,
    /<button type="button" class="remote-sidebar-resize-btn" aria-label="调窄侧边栏" title="调窄侧边栏">/,
  );
  assert.match(
    maxHtml,
    /<button type="button" class="remote-sidebar-resize-btn" aria-label="加宽侧边栏" title="加宽侧边栏" disabled="">/,
  );

  const collapsedHtml = renderToStaticMarkup(
    createElement(
      RemoteSidebar,
      createSidebarProps({ sidebarCollapsed: true, sidebarWidth: 280 }),
    ),
  );
  assert.doesNotMatch(collapsedHtml, /remote-sidebar-resizer-wrap/);
  assert.doesNotMatch(collapsedHtml, /remote-sidebar-resize-btn/);
});

test("RemoteHeader exposes aria-controls and aria-expanded on the desktop expand button", () => {
  const baseProps = {
    isMobile: false,
    mobileDrawerOpen: false,
    sidebarCollapsed: true,
    mobileMenuBtnRef: { current: null },
    expandSidebarBtnRef: { current: null },
    attention: [],
    selected: "",
    discovered: new Map(),
    releasingControl: false,
    sessionLoading: false,
    itemsCount: 0,
    connected: false,
    codexSession: false,
    canTakeControl: false,
    isReadOnlyExternal: false,
    canReleaseControl: false,
    canDetachSession: false,
    busy: false,
    copiedSessionId: null,
    onOpenMobileDrawer: () => {},
    onToggleSidebar: () => {},
    onSelectSession: () => {},
    onSelectRunnerAndProvider: () => {},
    onCloseMobileDrawer: () => {},
    onCopySessionId: () => {},
    onNewSession: () => {},
    onOpenAttentionSingle: () => {},
    onOpenCommandPalette: () => {},
    onReconnect: () => {},
    onReleaseControl: () => {},
    onDetachSession: () => {},
  };

  const collapsedHeader = renderToStaticMarkup(
    createElement(RemoteHeader, baseProps),
  );
  assert.match(
    collapsedHeader,
    new RegExp(
      `aria-label="展开侧边栏" aria-controls="${REMOTE_SIDEBAR_ID}" aria-expanded="false"`,
    ),
  );

  const expandedHeader = renderToStaticMarkup(
    createElement(RemoteHeader, { ...baseProps, sidebarCollapsed: false }),
  );
  assert.doesNotMatch(expandedHeader, /aria-label="展开侧边栏"/);
});

test("resolveSidebarToggleFocusTarget hands off focus only on desktop user toggles", () => {
  assert.equal(resolveSidebarToggleFocusTarget(true, false, true), "expand");
  assert.equal(resolveSidebarToggleFocusTarget(false, false, true), "collapse");
  assert.equal(resolveSidebarToggleFocusTarget(false, false, false), null);
  assert.equal(resolveSidebarToggleFocusTarget(true, true, true), null);
  assert.equal(resolveSidebarToggleFocusTarget(false, true, true), null);
});
