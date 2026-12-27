import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import type { RemotePendingApproval } from "@agent-pulse/contracts/remote";
import type { RemoteSession } from "@xiaoran7/agenthub-remote-core/fold";
import type { SubagentLink } from "@xiaoran7/agenthub-remote-core/subagents";

import {
  getCurrentItemAriaProps,
  getDisclosureAriaProps,
} from "../src/lib/aria-state";
import type { AttentionEntry, TreeSessionItem } from "../src/lib/session-tree";
import { AttentionQueue } from "../src/components/AttentionQueue";
import { ThinkingAccordion } from "../src/components/ThinkingAccordion";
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
import { RemoteApprovalCard } from "../src/components/remote/RemoteApprovalCard";
import { RemoteSessionTree } from "../src/components/remote/RemoteSessionTree";
import { SidebarSubagentBranch } from "../src/components/remote/RemoteSubagentSwitcher";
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

test("getCurrentItemAriaProps sets aria-current only when active", () => {
  assert.deepEqual(getCurrentItemAriaProps(true), { "aria-current": "page" });
  assert.deepEqual(getCurrentItemAriaProps(true, "step"), {
    "aria-current": "step",
  });
  const inactive = getCurrentItemAriaProps(false);
  assert.deepEqual(inactive, {});
  assert.equal("aria-current" in inactive, false);
});

test("getDisclosureAriaProps sets aria-expanded and binds aria-controls only when expanded with a non-empty id", () => {
  assert.deepEqual(getDisclosureAriaProps(true, "panel-1"), {
    "aria-expanded": true,
    "aria-controls": "panel-1",
  });
  const collapsed = getDisclosureAriaProps(false, "panel-1");
  assert.deepEqual(collapsed, { "aria-expanded": false });
  assert.equal("aria-controls" in collapsed, false);

  for (const emptyId of [undefined, "", "   "]) {
    const props = getDisclosureAriaProps(true, emptyId);
    assert.deepEqual(props, { "aria-expanded": true });
    assert.equal("aria-controls" in props, false);
  }
});

function makeTestSession(
  runnerId: string,
  hubSessionId: string,
  providerSessionId = `thread-${hubSessionId}`,
): RemoteSession {
  return {
    runner_id: runnerId,
    online: true,
    provider: "codex",
    binding: {
      hub_session_id: hubSessionId,
      host_generation: "gen-1",
      provider_session_id: providerSessionId,
      workspace_path: "/work/repo",
      control_connected: true,
      execution_state: "idle",
      created_at: "2026-12-20T00:00:00Z",
      updated_at: "2026-12-20T00:00:00Z",
    },
  } as unknown as RemoteSession;
}

function makeTestTreeItem(
  runnerId: string,
  hubSessionId: string,
): TreeSessionItem {
  const sKey = `${runnerId}/${hubSessionId}`;
  return {
    kind: "active",
    key: `active:${sKey}`,
    sessionKey: sKey,
    runnerId,
    workspaceId: "/work/repo",
    providerSessionId: `thread-${hubSessionId}`,
    title: `Session ${hubSessionId}`,
    provider: { type: "codex", name: "Codex", shortName: "Codex" },
    session: {
      runner_id: runnerId,
      hub_session_id: hubSessionId,
      provider_session_id: `thread-${hubSessionId}`,
      workspace_path: "/work/repo",
      online: true,
      control_connected: true,
      execution_state: "idle",
    },
  } as unknown as TreeSessionItem;
}

test("RemoteSessionTree sets aria-current=page on the selected session button and omits it on unselected sessions", () => {
  const sessions = [
    makeTestSession("runner-1", "hub-1"),
    makeTestSession("runner-1", "hub-2"),
  ];
  const flatItems = [
    makeTestTreeItem("runner-1", "hub-1"),
    makeTestTreeItem("runner-1", "hub-2"),
  ];
  const markup = renderToStaticMarkup(
    createElement(RemoteSessionTree, {
      activeRunnerId: "runner-1",
      isActiveRunnerHelloPending: false,
      hasAvailableAgents: true,
      activeDeviceOnline: true,
      currentAgentName: "Codex",
      providerFilter: "all",
      sessionSearchQuery: "",
      flatSessionsForDevice: flatItems,
      visibleSessionCount: 10,
      sessions,
      selected: "runner-1/hub-1",
      busy: false,
      resumingCandidateKey: null,
      copiedSessionId: null,
      pendingApprovalCounts: new Map(),
      supportsCodexControl: () => true,
      onShowMore: () => {},
      onOpenLaunchModal: () => {},
      onSelectActiveSession: () => {},
      onResumeCandidate: () => {},
      onCopySessionId: () => {},
    }),
  );

  assert.match(
    markup,
    /<div class="remote-session selected"><button type="button" class="remote-session-main" aria-current="page">/,
  );
  assert.match(
    markup,
    /<div class="remote-session"><button type="button" class="remote-session-main">/,
  );
  assert.equal((markup.match(/aria-current="page"/g) ?? []).length, 1);
});

test("SidebarSubagentBranch exposes disclosure aria-controls when expanded and aria-current=page on the active subagent", () => {
  const sessions = [
    makeTestSession("runner-1", "sub-1", "prov-sub-1"),
    makeTestSession("runner-1", "sub-2", "prov-sub-2"),
  ];
  const subagents: SubagentLink[] = [
    {
      runnerId: "runner-1",
      parentProviderSessionId: "prov-parent",
      parentTitle: "Main",
      parentWorkspacePath: "/work/repo",
      parentProvider: "codex",
      subagent: { id: "sub-1", provider_session_id: "prov-sub-1" },
      previewSessionId: "prov-sub-1",
      kind: "subagent",
      title: "子任务一",
      depth: 1,
      parentSubagentId: null,
      isRunning: false,
      lastActivityAtMs: 1,
    },
    {
      runnerId: "runner-1",
      parentProviderSessionId: "prov-parent",
      parentTitle: "Main",
      parentWorkspacePath: "/work/repo",
      parentProvider: "codex",
      subagent: { id: "sub-2", provider_session_id: "prov-sub-2" },
      previewSessionId: "prov-sub-2",
      kind: "subagent",
      title: "子任务二",
      depth: 1,
      parentSubagentId: null,
      isRunning: false,
      lastActivityAtMs: 2,
    },
  ];

  const collapsedMarkup = renderToStaticMarkup(
    createElement(SidebarSubagentBranch, {
      subagents,
      sessions,
      selected: "runner-1/other",
      busy: false,
      onSelectActiveSession: () => {},
      onResumeCandidate: () => {},
    }),
  );
  assert.match(
    collapsedMarkup,
    /<button type="button" class="remote-sidebar-subagents-toggle" aria-expanded="false">/,
  );
  assert.doesNotMatch(collapsedMarkup, /aria-controls=/);
  assert.doesNotMatch(collapsedMarkup, /remote-sidebar-subagents-list/);

  const expandedMarkup = renderToStaticMarkup(
    createElement(SidebarSubagentBranch, {
      subagents,
      sessions,
      selected: "runner-1/sub-1",
      busy: false,
      onSelectActiveSession: () => {},
      onResumeCandidate: () => {},
    }),
  );
  const toggleMatch = expandedMarkup.match(
    /<button type="button" class="remote-sidebar-subagents-toggle" aria-expanded="true" aria-controls="([^"]+)">/,
  );
  assert.ok(
    toggleMatch?.[1],
    "Expanded subagent toggle should expose aria-expanded=true and aria-controls",
  );
  assert.match(
    expandedMarkup,
    new RegExp(
      `<div id="${toggleMatch[1]}" class="remote-sidebar-subagents-list">`,
    ),
  );
  assert.match(
    expandedMarkup,
    /<button type="button" class="remote-sidebar-subagent-row active" aria-current="page"/,
  );
  assert.match(
    expandedMarkup,
    /<button type="button" class="remote-sidebar-subagent-row" style="/,
  );
  assert.equal((expandedMarkup.match(/aria-current="page"/g) ?? []).length, 1);
});

test("RemoteApprovalCard exposes disclosure aria-expanded, aria-controls, and aria-hidden chevron on the diff toggle", () => {
  const approval: RemotePendingApproval = {
    approval_id: "appr-1",
    hub_session_id: "hub-1",
    host_generation: "gen-1",
    turn_id: "turn-1",
    can_approve: true,
    can_decline: true,
    tool_name: "apply_patch",
    diff: "--- a/demo.ts\n+++ b/demo.ts\n@@ -1 +1 @@\n-old\n+new\n",
  };
  const markup = renderToStaticMarkup(
    createElement(RemoteApprovalCard, {
      approval,
      providerName: "Codex",
      connected: true,
      busy: false,
      submittingApproval: null,
      onResolve: () => {},
    }),
  );

  const toggleMatch = markup.match(
    /<button type="button" class="remote-approval-diff-toggle-btn" aria-expanded="true" aria-controls="([^"]+)" title="折叠比对">/,
  );
  assert.ok(
    toggleMatch?.[1],
    "Expanded approval diff toggle should set aria-expanded=true and aria-controls",
  );
  assert.match(
    markup,
    new RegExp(
      `<div id="${toggleMatch[1]}" class="remote-scrollable-region remote-approval-diff-body"`,
    ),
  );
  assert.match(
    markup,
    /<svg[^>]*class="remote-diff-chevron open"[^>]*aria-hidden="true"/,
  );
});

test("ThinkingAccordion binds disclosure aria-controls, aria-hidden, inert, and collapsed visibility rules", () => {
  const collapsed = renderToStaticMarkup(
    createElement(ThinkingAccordion, {
      thoughtText: "先检查边界条件",
      isThinking: false,
    }),
  );
  assert.match(
    collapsed,
    /<button class="cds-thinking-toggle" type="button" aria-expanded="false">/,
  );
  assert.doesNotMatch(collapsed, /aria-controls=/);
  assert.match(
    collapsed,
    /<div id="[^"]+" class="cds-thinking-body" aria-hidden="true" inert="" style="grid-template-rows:0fr">/,
  );

  const thinking = renderToStaticMarkup(
    createElement(ThinkingAccordion, {
      thoughtText: "正在分析",
      isThinking: true,
    }),
  );
  const toggleMatch = thinking.match(
    /<button class="cds-thinking-toggle" type="button" aria-expanded="true" aria-controls="([^"]+)" disabled="">/,
  );
  assert.ok(
    toggleMatch?.[1],
    "Expanded ThinkingAccordion toggle should expose aria-expanded=true and aria-controls",
  );
  assert.match(
    thinking,
    new RegExp(
      `<div id="${toggleMatch[1]}" class="cds-thinking-body" aria-hidden="false" style="grid-template-rows:1fr">`,
    ),
  );
  assert.doesNotMatch(thinking, /class="cds-thinking-body"[^>]*\binert\b/);

  const embedded = renderToStaticMarkup(
    createElement(ThinkingAccordion, {
      thoughtText: "摘要内容",
      embedded: true,
    }),
  );
  assert.match(embedded, /<span class="cds-thinking-toggle is-embedded">/);
  assert.doesNotMatch(embedded, /aria-expanded=/);
  assert.match(
    embedded,
    /<div id="[^"]+" class="cds-thinking-body" aria-hidden="false" style="grid-template-rows:1fr">/,
  );

  const tokensCss = fs.readFileSync(
    path.join(WEB_SRC_DIR, "components/cds-tokens.css"),
    "utf8",
  );
  assert.match(
    tokensCss,
    /\.cds-thinking-body\[aria-hidden="true"\]\s+\.cds-thinking-body-inner\s*\{[^}]*visibility:\s*hidden;/,
  );
});

test("AccountGate renders password label as a sibling outside .account-password-wrap with matching CSS selectors", () => {
  const source = fs.readFileSync(
    path.join(WEB_SRC_DIR, "components/AccountGate.tsx"),
    "utf8",
  );
  assert.match(
    source,
    /<div className="account-field">\s*<label htmlFor="account-password">[\s\S]*?<\/label>\s*<div className="account-password-wrap">/,
  );
  const labelBlocks = source.match(/<label\b[\s\S]*?<\/label>/g) ?? [];
  assert.ok(labelBlocks.length > 0, "Expected form labels in AccountGate.tsx");
  for (const block of labelBlocks) {
    assert.doesNotMatch(
      block,
      /<button\b/,
      "AccountGate <label> must not wrap an interactive <button>",
    );
  }

  const accountCss = fs.readFileSync(
    path.join(WEB_SRC_DIR, "styles/account.css"),
    "utf8",
  );
  assert.match(accountCss, /\.account-form \.account-field\s*\{/);
  assert.match(accountCss, /\.account-form \.account-field > label\s*\{/);

  const desktopCss = fs.readFileSync(
    path.join(WEB_SRC_DIR, "components/account-desktop.css"),
    "utf8",
  );
  assert.match(desktopCss, /\.account-form \.account-field > label\s*\{/);
});

test("AttentionQueue exposes disclosure aria-expanded on toggle and stable id on attention list", () => {
  const entries: AttentionEntry[] = [1, 2, 3, 4].map((idx) => ({
    sessionKey: `runner-1/hub-${idx}`,
    runnerId: "runner-1",
    hubSessionId: `hub-${idx}`,
    deviceLabel: "MacBook",
    agentLabel: "Codex",
    title: `会话 ${idx}`,
    executionState: "awaiting_permission",
    pendingApprovals: 0,
    activityMs: 1_700_000_000_000 + idx,
  }));
  const markup = renderToStaticMarkup(
    createElement(AttentionQueue, {
      entries,
      approvalsBySession: new Map(),
      submitting: null,
      onOpen: () => {},
      onResolve: () => {},
    }),
  );
  assert.match(
    markup,
    /<button type="button" class="remote-attention-toggle" aria-expanded="false">全部<\/button>/,
  );
  assert.doesNotMatch(markup, /aria-controls=/);
  assert.match(markup, /<ul id="[^"]+" class="remote-attention-list">/);

  const source = fs.readFileSync(
    path.join(WEB_SRC_DIR, "components/AttentionQueue.tsx"),
    "utf8",
  );
  assert.match(source, /getDisclosureAriaProps\(expanded,\s*listId\)/);
});

test("RemoteSidebar binds search disclosure aria-expanded/aria-controls with static accessible name", () => {
  const closedMarkup = renderToStaticMarkup(
    createElement(
      RemoteSidebar,
      createSidebarProps({ searchOpen: false, sessionSearchQuery: "" }),
    ),
  );
  assert.match(
    closedMarkup,
    /<button type="button" class="remote-header-icon-btn "[^>]*aria-label="搜索会话" aria-expanded="false">/,
  );
  assert.doesNotMatch(closedMarkup, /aria-label="搜索会话"[^>]*aria-controls=/);
  assert.doesNotMatch(closedMarkup, /remote-sidebar-search-compact/);

  for (const overrides of [
    { searchOpen: true, sessionSearchQuery: "" },
    { searchOpen: false, sessionSearchQuery: "auth" },
  ]) {
    const openMarkup = renderToStaticMarkup(
      createElement(RemoteSidebar, createSidebarProps(overrides)),
    );
    const searchToggle = openMarkup.match(
      /<button type="button" class="remote-header-icon-btn active"[^>]*aria-label="搜索会话" aria-expanded="true" aria-controls="([^"]+)">/,
    );
    assert.ok(
      searchToggle?.[1],
      "Expanded sidebar search toggle should expose aria-expanded=true and aria-controls",
    );
    assert.match(
      openMarkup,
      new RegExp(
        `<div id="${searchToggle[1]}" class="remote-sidebar-search-compact">`,
      ),
    );
  }
});

test("RemoteFolderBrowserModal adopts aria-current=location on directory pills and disclosure ARIA on mkdir toggle", () => {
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
    /<button type="button" class="remote-fs-btn" aria-expanded="false" disabled="">新建文件夹<\/button>/,
  );
  assert.doesNotMatch(markup, /aria-controls=/);

  const source = fs.readFileSync(
    path.join(WEB_SRC_DIR, "components/remote/RemoteFolderBrowserModal.tsx"),
    "utf8",
  );
  assert.match(
    source,
    /getCurrentItemAriaProps\(\s*currentPath === homePath,\s*"location",\s*\)/,
  );
  assert.match(
    source,
    /getCurrentItemAriaProps\(\s*currentPath === rootPath,\s*"location",\s*\)/,
  );
  assert.match(source, /getDisclosureAriaProps\(mkdirOpen,\s*mkdirFormId\)/);
  assert.match(source, /id=\{mkdirFormId\}\s+className="remote-fs-mkdir"/);
});

test("RemoteHeader sets aria-current=page only on the active breadcrumb segment", () => {
  const markup = renderToStaticMarkup(
    createElement(RemoteHeader, {
      isMobile: false,
      mobileDrawerOpen: false,
      sidebarCollapsed: false,
      mobileMenuBtnRef: { current: null },
      expandSidebarBtnRef: { current: null },
      attention: [],
      selected: "runner-1/hub-1",
      selectedSessionPath: [
        {
          key: "runner-1",
          label: "Dev Mac",
          runnerId: "runner-1",
        },
        {
          key: "runner-1/hub-1",
          label: "agenthub",
          runnerId: "runner-1",
          sessionKey: "runner-1/hub-1",
        },
      ],
      discovered: new Map(),
      releasingControl: false,
      sessionLoading: false,
      itemsCount: 0,
      connected: true,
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
    }),
  );
  assert.match(
    markup,
    /<button type="button" class="remote-main-breadcrumb-crumb" data-current="false">Dev Mac<\/button>/,
  );
  assert.match(
    markup,
    /<button type="button" class="remote-main-breadcrumb-crumb" data-current="true" aria-current="page">agenthub<\/button>/,
  );
  assert.equal((markup.match(/aria-current="page"/g) ?? []).length, 1);
});
