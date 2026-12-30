import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import React, { createElement, type ReactElement, type ReactNode } from "react";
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
import { PluginSettingsSection } from "../src/components/PluginSettingsSection";
import { RemoteSessionTree } from "../src/components/remote/RemoteSessionTree";
import {
  MenuPopover,
  MenuPopoverEmpty,
  MenuPopoverGroup,
  MenuPopoverHeader,
  MenuPopoverItem,
  MenuPopoverSeparator,
  getMenuTriggerAriaProps,
} from "../src/components/MenuPopover";
import { RemoteAttachMenu } from "../src/components/remote/RemoteAttachMenu";
import { RemoteComposer } from "../src/components/remote/RemoteComposer";
import { RemoteHeaderMenu } from "../src/components/remote/RemoteHeaderMenu";
import { RemoteSidebarSelectors } from "../src/components/remote/RemoteSidebarSelectors";
import {
  RemoteHeaderSubagentSwitcher,
  SidebarSubagentBranch,
} from "../src/components/remote/RemoteSubagentSwitcher";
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
      return `:test-id-${idCursor++}:`;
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

test("RemoteApprovalCard binds feedback input aria-invalid and aria-describedby to FormFieldError and clears on edit", async () => {
  const originalRaf = globalThis.requestAnimationFrame;
  globalThis.requestAnimationFrame = (cb) => {
    cb(0);
    return 0;
  };
  const approval: RemotePendingApproval = {
    approval_id: "appr-err-1",
    hub_session_id: "hub-1",
    host_generation: "gen-1",
    turn_id: "turn-1",
    can_approve: true,
    can_decline: true,
    tool_name: "bash",
  };
  const harness = createComponentTestHarness(() =>
    RemoteApprovalCard({
      approval,
      providerName: "Codex",
      connected: true,
      busy: false,
      submittingApproval: null,
      onResolve: () => {},
      onDeclineWithFeedback: async () => ({
        ok: false,
        error: "提交失败，请重试",
      }),
    }),
  );

  try {
    const initial = harness.render();
    const openFeedbackBtn = findElement(
      initial.tree,
      (el) =>
        el.type === "button" &&
        el.props.className === "remote-approval-btn-feedback",
    );
    assert.ok(openFeedbackBtn, "Expected feedback trigger button");
    (openFeedbackBtn.props.onClick as () => void)();

    const opened = harness.render();
    assert.doesNotMatch(opened.markup, /aria-invalid=/);
    assert.doesNotMatch(opened.markup, /aria-describedby=/);
    assert.doesNotMatch(opened.markup, /role="alert"/);

    const feedbackInput = findElement(
      opened.tree,
      (el) =>
        el.type === "input" &&
        el.props.className === "remote-approval-feedback-input",
    );
    assert.ok(feedbackInput, "Expected feedback text input");
    (
      feedbackInput.props.onChange as (e: { target: { value: string } }) => void
    )({
      target: { value: "请先不要修改生产配置" },
    });

    const typed = harness.render();
    const form = findElement(
      typed.tree,
      (el) =>
        el.type === "form" &&
        el.props.className === "remote-approval-feedback-form",
    );
    assert.ok(form, "Expected feedback form");
    (form.props.onSubmit as (e: { preventDefault: () => void }) => void)({
      preventDefault: () => {},
    });
    await new Promise((resolve) => setTimeout(resolve, 0));

    const errored = harness.render();
    const alertMatch = errored.markup.match(
      /<p id="([^"]+)" class="remote-approval-feedback-error" role="alert">[^<]+<\/p>/,
    );
    assert.ok(
      alertMatch?.[1],
      "Expected FormFieldError alert with stable id on feedback submission failure",
    );
    assert.doesNotMatch(errored.markup, /aria-live="assertive"/);
    assert.match(
      errored.markup,
      new RegExp(
        `<input[^>]*class="remote-approval-feedback-input"[^>]*aria-invalid="true"[^>]*aria-describedby="${alertMatch[1]}"`,
      ),
    );

    const erroredInput = findElement(
      errored.tree,
      (el) =>
        el.type === "input" &&
        el.props.className === "remote-approval-feedback-input",
    );
    assert.ok(erroredInput);
    (erroredInput.props.onChange as (e: { target: { value: string } }) => void)(
      {
        target: { value: "改为只读检查" },
      },
    );

    const cleared = harness.render();
    assert.doesNotMatch(cleared.markup, /aria-invalid=/);
    assert.doesNotMatch(cleared.markup, /aria-describedby=/);
    assert.doesNotMatch(cleared.markup, /role="alert"/);
  } finally {
    harness.unmount();
    globalThis.requestAnimationFrame = originalRaf;
  }
});

test("PluginSettingsSection scopes registry input aria-invalid/aria-describedby to set_registry errors only", async () => {
  const originalFetch = globalThis.fetch;
  let runnerId = "runner-1";
  let nextActionError = "invalid_plugin_registry_url";
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input.toString();
    if (init?.method === "POST" || url.includes("/plugins/action")) {
      return Promise.resolve(
        new Response(JSON.stringify({ ok: false, error: nextActionError }), {
          status: 400,
          headers: { "Content-Type": "application/json" },
        }),
      );
    }
    if (url.includes("/v3/remote/plugins")) {
      return Promise.resolve(
        new Response(
          JSON.stringify({
            runners: [{ runner: "runner-1", plugins: [], registry_url: "" }],
            plugins: [],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      );
    }
    return new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => {
        reject(new DOMException("Aborted", "AbortError"));
      });
    });
  }) as typeof fetch;

  const harness = createComponentTestHarness(() =>
    PluginSettingsSection({
      controlledRunnerId: runnerId,
      config: { gatewayBase: "https://gateway.example.test", userId: "dev" },
      identity: { userId: "dev" },
      devices: [
        {
          device_id: "runner-1",
          display_name: "Dev Mac",
          online: true,
          revoked: false,
        } as never,
      ],
      onEnsureDevices: () => {},
    }),
  );

  try {
    const idle = harness.render();
    assert.doesNotMatch(
      idle.markup,
      /aria-label="插件仓库地址"[^>]*aria-invalid=/,
    );
    assert.doesNotMatch(
      idle.markup,
      /aria-label="插件仓库地址"[^>]*aria-describedby=/,
    );

    const registryForm = findElement(idle.tree, (el) => el.type === "form");
    assert.ok(registryForm, "Expected registry URL form");
    (
      registryForm.props.onSubmit as (e: { preventDefault: () => void }) => void
    )({
      preventDefault: () => {},
    });
    await new Promise((resolve) => setTimeout(resolve, 0));

    const registryErrored = harness.render();
    const alertMatch = registryErrored.markup.match(
      /<p id="([^"]+)" class="error-text" role="alert">[^<]+<\/p>/,
    );
    assert.ok(
      alertMatch?.[1],
      "Expected FormFieldError alert when set_registry fails",
    );
    assert.match(
      registryErrored.markup,
      new RegExp(
        `<input[^>]*aria-label="插件仓库地址"[^>]*aria-invalid="true"[^>]*aria-describedby="${alertMatch[1]}"`,
      ),
    );

    runnerId = "runner-2";
    assert.doesNotMatch(harness.render().markup, /aria-invalid=/);
    runnerId = "runner-1";

    const registryInput = findElement(
      registryErrored.tree,
      (el) => el.type === "input" && el.props["aria-label"] === "插件仓库地址",
    );
    assert.ok(registryInput);
    (
      registryInput.props.onChange as (e: { target: { value: string } }) => void
    )({
      target: { value: "https://plugins.example.test/registry.json" },
    });

    const clearedAfterEdit = harness.render();
    assert.doesNotMatch(clearedAfterEdit.markup, /aria-invalid=/);
    assert.doesNotMatch(clearedAfterEdit.markup, /role="alert"/);

    nextActionError = "plugin_busy";
    const refreshBtn = findElement(
      clearedAfterEdit.tree,
      (el) => el.type === "button" && el.props.children === "刷新目录",
    );
    assert.ok(refreshBtn, "Expected refresh catalog button");
    (refreshBtn.props.onClick as () => void)();
    await new Promise((resolve) => setTimeout(resolve, 0));

    const refreshErrored = harness.render();
    assert.match(
      refreshErrored.markup,
      /<p id="[^"]+" class="error-text" role="alert">[^<]+<\/p>/,
    );
    assert.doesNotMatch(
      refreshErrored.markup,
      /aria-invalid=/,
      "Non-field refresh_catalog error must not mark registry input as invalid",
    );
    assert.doesNotMatch(
      refreshErrored.markup,
      /aria-label="插件仓库地址"[^>]*aria-describedby=/,
    );
  } finally {
    harness.unmount();
    globalThis.fetch = originalFetch;
  }
});

test("RemoteFolderBrowserModal scopes aria-invalid and aria-describedby strictly to path, mkdir, or general errors", async () => {
  const originalWindow = globalThis.window;
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: {
      addEventListener() {},
      removeEventListener() {},
    },
  });
  let mode: "ok" | "path-err" | "mkdir-err" | "select-err" = "ok";
  const requestWithIdentity = async (url: string) => {
    if (url.includes("/fs/dirs")) {
      if (mode === "path-err") {
        return { ok: false, error: "path_not_found" };
      }
      return {
        ok: true,
        current_path: "/work/repo",
        display_path: "/work/repo",
        entries: [],
      };
    }
    if (url.includes("/fs/mkdir")) {
      return mode === "mkdir-err"
        ? { ok: false, error: "dir_exists" }
        : { ok: true, created_path: "/work/repo/sub" };
    }
    if (url.includes("/fs/select")) {
      return mode === "select-err"
        ? { ok: false, error: "forbidden_workspace" }
        : { ok: true, workspace_id: "ws-1" };
    }
    return { ok: true };
  };

  const harness = createComponentTestHarness(
    () =>
      RemoteFolderBrowserModal({
        open: true,
        runnerId: "runner-1",
        runnerLabel: "Dev Mac",
        requestWithIdentity: requestWithIdentity as never,
        onClose: () => {},
        onAuthorized: () => {},
      }) as ReactElement,
  );

  try {
    harness.render();
    await new Promise((resolve) => setTimeout(resolve, 0));
    const idle = harness.render();
    assert.doesNotMatch(idle.markup, /aria-invalid=/);
    assert.doesNotMatch(idle.markup, /role="alert"/);

    // 1. Path submission failure flags ONLY host path input
    mode = "path-err";
    const pathForm = findElement(
      idle.tree,
      (el) => el.type === "form" && el.props.className === "remote-fs-pathbar",
    );
    assert.ok(pathForm);
    (pathForm.props.onSubmit as (e: { preventDefault: () => void }) => void)({
      preventDefault: () => {},
    });
    await new Promise((resolve) => setTimeout(resolve, 0));

    const pathErrored = harness.render();
    const pathAlert = pathErrored.markup.match(
      /<p id="([^"]+)" class="remote-fs-error" role="alert">[^<]+<\/p>/,
    );
    assert.ok(pathAlert?.[1], "Expected FormFieldError alert on path failure");
    assert.match(
      pathErrored.markup,
      new RegExp(
        `<input[^>]*aria-label="当前主机路径"[^>]*aria-invalid="true"[^>]*aria-describedby="${pathAlert[1]}"`,
      ),
    );

    // Editing host path clears path error
    const pathInputEl = findElement(
      pathErrored.tree,
      (el) => el.type === "input" && el.props["aria-label"] === "当前主机路径",
    );
    assert.ok(pathInputEl);
    (pathInputEl.props.onChange as (e: { target: { value: string } }) => void)({
      target: { value: "/work/valid" },
    });
    const pathCleared = harness.render();
    assert.doesNotMatch(pathCleared.markup, /aria-invalid=/);
    assert.doesNotMatch(pathCleared.markup, /role="alert"/);

    // 2. Open mkdir form and trigger mkdir failure: flags ONLY new folder input
    const mkdirToggle = findElement(
      pathCleared.tree,
      (el) => el.type === "button" && el.props.children === "新建文件夹",
    );
    assert.ok(mkdirToggle);
    (mkdirToggle.props.onClick as () => void)();
    const mkdirOpened = harness.render();

    const mkdirInput = findElement(
      mkdirOpened.tree,
      (el) => el.type === "input" && el.props["aria-label"] === "新文件夹名称",
    );
    assert.ok(mkdirInput);
    (mkdirInput.props.onChange as (e: { target: { value: string } }) => void)({
      target: { value: "existing-dir" },
    });
    const mkdirTyped = harness.render();

    mode = "mkdir-err";
    const mkdirForm = findElement(
      mkdirTyped.tree,
      (el) => el.type === "form" && el.props.className === "remote-fs-mkdir",
    );
    assert.ok(mkdirForm);
    (mkdirForm.props.onSubmit as (e: { preventDefault: () => void }) => void)({
      preventDefault: () => {},
    });
    await new Promise((resolve) => setTimeout(resolve, 0));

    const mkdirErrored = harness.render();
    const mkdirAlert = mkdirErrored.markup.match(
      /<p id="([^"]+)" class="remote-fs-error" role="alert">[^<]+<\/p>/,
    );
    assert.ok(
      mkdirAlert?.[1],
      "Expected FormFieldError alert on mkdir failure",
    );
    assert.doesNotMatch(
      mkdirErrored.markup,
      /<input[^>]*aria-label="当前主机路径"[^>]*aria-invalid=/,
      "Host path input must stay valid during mkdir error",
    );
    assert.match(
      mkdirErrored.markup,
      new RegExp(
        `<input[^>]*aria-label="新文件夹名称"[^>]*aria-invalid="true"[^>]*aria-describedby="${mkdirAlert[1]}"`,
      ),
    );

    // 3. Authorization failure sets general error: NEITHER input is marked invalid
    mode = "select-err";
    const selectBtn = findElement(
      mkdirErrored.tree,
      (el) => el.type === "button" && el.props.children === "选择此目录",
    );
    assert.ok(selectBtn);
    (selectBtn.props.onClick as () => void)();
    await new Promise((resolve) => setTimeout(resolve, 0));

    const selectErrored = harness.render();
    assert.match(
      selectErrored.markup,
      /<p id="[^"]+" class="remote-fs-error" role="alert">[^<]+<\/p>/,
    );
    assert.doesNotMatch(
      selectErrored.markup,
      /aria-invalid=/,
      "General authorization error must not mark either text input as invalid",
    );
    assert.doesNotMatch(selectErrored.markup, /aria-describedby=/);
  } finally {
    harness.unmount();
    if (originalWindow === undefined) {
      Reflect.deleteProperty(globalThis, "window");
    } else {
      Object.defineProperty(globalThis, "window", {
        configurable: true,
        value: originalWindow,
      });
    }
  }
});

const VALID_ARIA_MENU_CHILD_ROLES = new Set([
  "menuitem",
  "menuitemradio",
  "menuitemcheckbox",
  "group",
  "separator",
  "presentation",
]);

interface ParsedTag {
  tag: string;
  attrs: Record<string, string>;
  selfClosing: boolean;
  isClosing: boolean;
  index: number;
  endIndex: number;
}

const VOID_HTML_TAGS = new Set([
  "area",
  "base",
  "br",
  "col",
  "embed",
  "hr",
  "img",
  "input",
  "link",
  "meta",
  "param",
  "source",
  "track",
  "wbr",
]);

function parseHtmlTags(html: string): ParsedTag[] {
  const tags: ParsedTag[] = [];
  const tagRegex = /<(\/?)([a-zA-Z][\w:-]*)([^>]*?)(\/?)>/g;
  let match: RegExpExecArray | null;
  while ((match = tagRegex.exec(html)) !== null) {
    const isClosing = match[1] === "/";
    const tag = match[2]!.toLowerCase();
    const rawAttrs = match[3] ?? "";
    const selfClosing = match[4] === "/" || VOID_HTML_TAGS.has(tag);
    const attrs: Record<string, string> = {};
    if (!isClosing) {
      const attrRegex = /([\w:-]+)(?:="([^"]*)")?/g;
      let attrMatch: RegExpExecArray | null;
      while ((attrMatch = attrRegex.exec(rawAttrs)) !== null) {
        attrs[attrMatch[1]!] = attrMatch[2] ?? "";
      }
    }
    tags.push({
      tag,
      attrs,
      selfClosing,
      isClosing,
      index: match.index,
      endIndex: tagRegex.lastIndex,
    });
  }
  return tags;
}

function assertValidAriaMenus(markup: string, expectedMenuCount = 1): void {
  const tags = parseHtmlTags(markup);
  const idTextMap = new Map<string, string>();
  const stack: Array<{ tag: ParsedTag; textStart: number }> = [];
  const menuDirectChildren = new Map<ParsedTag, ParsedTag[]>();
  const menus: ParsedTag[] = [];

  for (const token of tags) {
    if (token.isClosing) {
      for (let i = stack.length - 1; i >= 0; i -= 1) {
        if (stack[i]!.tag.tag === token.tag) {
          const popped = stack.splice(i, 1)[0]!;
          const id = popped.tag.attrs.id;
          if (id) {
            const innerText = markup
              .slice(popped.textStart, token.index)
              .replace(/<[^>]+>/g, " ")
              .replace(/\s+/g, " ")
              .trim();
            idTextMap.set(id, innerText);
          }
          break;
        }
      }
      continue;
    }

    const parent = stack[stack.length - 1]?.tag;
    if (parent && menuDirectChildren.has(parent)) {
      menuDirectChildren.get(parent)!.push(token);
    }

    if (token.attrs.role === "menu") {
      menus.push(token);
      menuDirectChildren.set(token, []);
    }

    const insideMenu = stack.some((entry) => entry.tag.attrs.role === "menu");
    if (
      insideMenu &&
      (token.attrs.role === "menuitem" ||
        token.attrs.role === "menuitemradio" ||
        token.attrs.role === "menuitemcheckbox")
    ) {
      assert.equal(
        token.attrs.tabindex,
        "-1",
        `Menu item <${token.tag} class="${token.attrs.class ?? ""}"> with role="${token.attrs.role}" must have tabindex="-1"`,
      );
    }

    if (!token.selfClosing) {
      stack.push({ tag: token, textStart: token.endIndex });
    } else if (token.attrs.id) {
      idTextMap.set(token.attrs.id, "");
    }
  }

  assert.equal(
    menus.length,
    expectedMenuCount,
    `Expected ${expectedMenuCount} role="menu" container(s), found ${menus.length}`,
  );

  for (const menu of menus) {
    const ariaLabel = menu.attrs["aria-label"]?.trim();
    const ariaLabelledBy = menu.attrs["aria-labelledby"]?.trim();
    assert.ok(
      Boolean(ariaLabel) || Boolean(ariaLabelledBy),
      `role="menu" must expose aria-label or aria-labelledby`,
    );
    if (ariaLabelledBy) {
      const resolvedText = idTextMap.get(ariaLabelledBy);
      assert.ok(
        resolvedText && resolvedText.length > 0,
        `aria-labelledby="${ariaLabelledBy}" must resolve to non-empty text`,
      );
    }

    const directChildren = menuDirectChildren.get(menu) ?? [];
    assert.ok(
      directChildren.length > 0,
      `role="menu" must contain direct children`,
    );
    for (const child of directChildren) {
      assert.ok(
        VALID_ARIA_MENU_CHILD_ROLES.has(child.attrs.role ?? ""),
        `Invalid direct child <${child.tag} class="${child.attrs.class ?? ""}"> inside role="menu": role="${child.attrs.role ?? ""}"`,
      );
    }
  }
}

test("MenuPopover and sub-primitives enforce ARIA naming, valid child roles, and conditional aria-controls", () => {
  assert.deepEqual(getMenuTriggerAriaProps(false, "menu-1"), {
    "aria-haspopup": "menu",
    "aria-expanded": false,
  });
  assert.deepEqual(getMenuTriggerAriaProps(true, "menu-1"), {
    "aria-haspopup": "menu",
    "aria-expanded": true,
    "aria-controls": "menu-1",
  });

  const closedMarkup = renderToStaticMarkup(
    createElement(MenuPopover, {
      open: false,
      onClose: () => {},
      wrapperClassName: "demo-wrap",
      menuClassName: "demo-menu",
      ariaLabel: "演示菜单",
      renderTrigger: ({ ref, ariaProps }) =>
        createElement(
          "button",
          { ref, type: "button", className: "demo-trigger", ...ariaProps },
          "打开",
        ),
      children: createElement(
        "button",
        { type: "button", role: "menuitem" },
        "操作一",
      ),
    }),
  );
  assert.match(
    closedMarkup,
    /<button type="button" class="demo-trigger" aria-haspopup="menu" aria-expanded="false">打开<\/button>/,
  );
  assert.doesNotMatch(closedMarkup, /aria-controls=/);
  assert.doesNotMatch(closedMarkup, /role="menu"/);

  const openMarkup = renderToStaticMarkup(
    createElement(MenuPopover, {
      open: true,
      onClose: () => {},
      wrapperClassName: "demo-wrap",
      menuClassName: "demo-menu",
      ariaLabelledBy: "demo-header",
      renderTrigger: ({ ref, ariaProps }) =>
        createElement(
          "button",
          { ref, type: "button", className: "demo-trigger", ...ariaProps },
          "打开",
        ),
      children: [
        createElement(MenuPopoverHeader, {
          key: "h",
          id: "demo-header",
          className: "demo-header",
          children: "菜单标题",
        }),
        createElement(MenuPopoverGroup, {
          key: "g",
          className: "demo-group",
          ariaLabel: "分组一",
          children: createElement(MenuPopoverEmpty, {
            className: "demo-empty",
            children: "暂无项目",
          }),
        }),
        createElement(MenuPopoverSeparator, {
          key: "s",
          className: "demo-sep",
        }),
        createElement(MenuPopoverItem, { key: "b" }, "刷新"),
      ],
    }),
  );
  const triggerControls = openMarkup.match(
    /<button type="button" class="demo-trigger" aria-haspopup="menu" aria-expanded="true" aria-controls="([^"]+)">/,
  );
  assert.ok(
    triggerControls?.[1],
    "Open MenuPopover trigger should expose aria-controls",
  );
  assert.match(
    openMarkup,
    new RegExp(
      `<div id="${triggerControls[1]}" class="demo-menu" role="menu" aria-labelledby="demo-header">`,
    ),
  );
  assertValidAriaMenus(openMarkup, 1);
});

test("RemoteSidebarSelectors exposes accessible menu names, valid ARIA ownership, aria-controls, and aria-hidden decorative icons", () => {
  const nullDivRef = { current: null };
  const nullBtnRef = { current: null };
  const devices = [
    { runnerId: "dev-1", label: "MacBook", online: true, workspaces: [] },
    { runnerId: "dev-2", label: "Linux Box", online: false, workspaces: [] },
  ];
  const agents = [
    { type: "claude" as const, name: "Claude", count: 2 },
    { type: "codex" as const, name: "Codex", count: 1 },
  ];
  const baseProps = {
    deviceMenuRef: nullDivRef,
    deviceMenuButtonRef: nullBtnRef,
    agentMenuRef: nullDivRef,
    agentMenuButtonRef: nullBtnRef,
    deviceList: devices,
    activeRunnerId: "dev-1",
    activeDevice: devices[0],
    deviceMenuOpen: false,
    setDeviceMenuOpen: () => {},
    agentMenuOpen: false,
    setAgentMenuOpen: () => {},
    isActiveRunnerHelloPending: false,
    availableAgentsForCurrentDevice: agents,
    totalSessionsForCurrentDevice: 3,
    currentAgentInfo: { type: "all" as const, name: "全部 Agent", count: 3 },
    providerFilter: "all" as const,
    onSelectDevice: () => {},
    onSelectAgent: () => {},
  };

  const closedMarkup = renderToStaticMarkup(
    createElement(RemoteSidebarSelectors, baseProps),
  );
  assert.doesNotMatch(closedMarkup, /aria-controls=/);
  assert.doesNotMatch(closedMarkup, /role="menu"/);

  // Open device menu
  const deviceOpenMarkup = renderToStaticMarkup(
    createElement(RemoteSidebarSelectors, {
      ...baseProps,
      deviceMenuOpen: true,
    }),
  );
  assertValidAriaMenus(deviceOpenMarkup, 1);
  const deviceTriggerControls = deviceOpenMarkup.match(
    /aria-haspopup="menu" aria-expanded="true" aria-controls="([^"]+)"/,
  );
  assert.ok(deviceTriggerControls?.[1]);
  assert.match(
    deviceOpenMarkup,
    new RegExp(
      `<div id="${deviceTriggerControls[1]}" class="remote-selector-popover remote-device-popover" role="menu" aria-labelledby="([^"]+)">`,
    ),
  );
  // Every decorative status dot and checkmark SVG must be aria-hidden="true"
  for (const dotMatch of deviceOpenMarkup.matchAll(
    /<span[^>]*class="remote-status-dot[^"]*"[^>]*>/g,
  )) {
    assert.match(dotMatch[0], /aria-hidden="true"/);
  }
  for (const checkMatch of deviceOpenMarkup.matchAll(
    /<svg[^>]*class="remote-popover-check"[^>]*>/g,
  )) {
    assert.match(checkMatch[0], /aria-hidden="true"/);
  }

  // Empty device list keeps valid menu ownership with MenuPopoverEmpty
  const emptyDeviceMarkup = renderToStaticMarkup(
    createElement(RemoteSidebarSelectors, {
      ...baseProps,
      deviceList: [],
      activeRunnerId: "",
      activeDevice: undefined,
      deviceMenuOpen: true,
      hasPairedDevices: false,
      onOpenDevicePairing: () => {},
    }),
  );
  assertValidAriaMenus(emptyDeviceMarkup, 1);
  assert.match(
    emptyDeviceMarkup,
    /<div class="remote-popover-empty" role="presentation">尚未配对电脑<\/div>/,
  );

  // Open agent menu
  const agentOpenMarkup = renderToStaticMarkup(
    createElement(RemoteSidebarSelectors, {
      ...baseProps,
      agentMenuOpen: true,
    }),
  );
  assertValidAriaMenus(agentOpenMarkup, 1);
  const agentTriggerControls = agentOpenMarkup.match(
    /aria-haspopup="menu" aria-expanded="true" aria-controls="([^"]+)"/,
  );
  assert.ok(agentTriggerControls?.[1]);
  assert.match(
    agentOpenMarkup,
    new RegExp(
      `<div id="${agentTriggerControls[1]}" class="remote-selector-popover remote-agent-popover" role="menu" aria-labelledby="([^"]+)">`,
    ),
  );
  for (const checkMatch of agentOpenMarkup.matchAll(
    /<svg[^>]*class="remote-popover-check"[^>]*>/g,
  )) {
    assert.match(checkMatch[0], /aria-hidden="true"/);
  }
});

test("RemoteAttachMenu and RemoteComposer wire aria-controls and valid ARIA menu group for quick prompts", () => {
  const nullInputRef = { current: null };
  const nullDivRef = { current: null };
  const nullTextareaRef = { current: null };

  const closedAttach = renderToStaticMarkup(
    createElement(RemoteAttachMenu, {
      open: false,
      disabled: false,
      triggerLabel: "添加内容或附件",
      fileInputRef: nullInputRef,
      menuWrapRef: nullDivRef,
      onToggle: () => {},
      onClose: () => {},
      onFilesSelected: () => {},
      onPasteFromClipboard: () => {},
      onInsertCodeSnippet: () => {},
    }),
  );
  assert.doesNotMatch(closedAttach, /aria-controls=/);
  assert.doesNotMatch(closedAttach, /role="menu"/);

  const composerBaseProps = {
    session: makeTestSession("runner-1", "hub-1"),
    events: [],
    itemsCount: 0,
    isMobile: false,
    connected: true,
    canTakeControl: false,
    isReadOnlyExternal: false,
    canSend: true,
    busy: false,
    isTurnExecuting: false,
    submittingInterrupt: false,
    showContinueChip: false,
    onContinueInterrupted: () => {},
    text: "",
    setText: () => {},
    attachments: [],
    onRemoveAttachment: () => {},
    onSendQueuedNow: () => {},
    onEditQueued: () => {},
    onCancelQueued: () => {},
    textareaRef: nullTextareaRef,
    fileInputRef: nullInputRef,
    attachMenuRef: nullDivRef,
    attachMenuOpen: true,
    setAttachMenuOpen: () => {},
    attachQuickPromptsOpen: false,
    setAttachQuickPromptsOpen: () => {},
    permissionMode: "default" as const,
    onPermissionModeChange: () => {},
    sessionModel: "default",
    sessionModelOptions: [{ value: "default", label: "默认" }],
    onSessionModelChange: () => {},
    effort: "medium" as const,
    onEffortChange: () => {},
    adjustTextareaHeight: () => {},
    onFilesSelected: () => {},
    onPasteFromClipboard: () => {},
    onInsertCodeSnippet: () => {},
    onSendCurrentPrompt: () => {},
    onEnqueueCurrentPrompt: () => {},
    onInterrupt: () => {},
  };

  // Attach menu open, quick prompts collapsed
  const collapsedQuickMarkup = renderToStaticMarkup(
    createElement(RemoteComposer, composerBaseProps),
  );
  assertValidAriaMenus(collapsedQuickMarkup, 1);
  const attachControls = collapsedQuickMarkup.match(
    /aria-label="添加内容或附件" aria-haspopup="menu" aria-expanded="true" aria-controls="([^"]+)"/,
  );
  assert.ok(attachControls?.[1]);
  assert.match(
    collapsedQuickMarkup,
    new RegExp(
      `<div id="${attachControls[1]}" class="remote-attach-popover" role="menu" aria-label="添加附件或快捷内容">`,
    ),
  );
  assert.match(
    collapsedQuickMarkup,
    /<button[^>]*aria-expanded="false"[^>]*class="remote-attach-menu-item "[^>]*type="button"[^>]*role="menuitem"[^>]*tabindex="-1">/,
  );

  // Attach menu open, quick prompts expanded
  const expandedQuickMarkup = renderToStaticMarkup(
    createElement(RemoteComposer, {
      ...composerBaseProps,
      attachQuickPromptsOpen: true,
    }),
  );
  assertValidAriaMenus(expandedQuickMarkup, 1);
  const quickToggle = expandedQuickMarkup.match(
    /<button[^>]*aria-expanded="true"[^>]*aria-controls="([^"]+)"[^>]*class="remote-attach-menu-item active"[^>]*type="button"[^>]*role="menuitem"[^>]*tabindex="-1">/,
  );
  assert.ok(
    quickToggle?.[1],
    "Expanded quick prompts toggle should expose aria-controls",
  );
  assert.match(
    expandedQuickMarkup,
    new RegExp(
      `<div id="${quickToggle[1]}" class="remote-attach-sublist" role="group" aria-label="快捷指令">`,
    ),
  );
});

test("RemoteHeaderMenu and RemoteHeaderSubagentSwitcher expose aria-controls, accessible names, and valid menu children", () => {
  const originalDocument = globalThis.document;
  Object.defineProperty(globalThis, "document", {
    configurable: true,
    value: {
      addEventListener() {},
      removeEventListener() {},
    },
  });
  const session = makeTestSession("runner-1", "hub-1");
  const headerHarness = createComponentTestHarness(
    () =>
      RemoteHeaderMenu({
        selectedSessionKey: "runner-1/hub-1",
        session,
        connected: true,
        codexSession: true,
        canTakeControl: false,
        canReleaseControl: true,
        canDetachSession: true,
        releasingControl: false,
        busy: false,
        copiedSessionId: null,
        onCopySessionId: () => {},
        onReconnect: () => {},
        onReleaseControl: () => {},
        onDetachSession: () => {},
      }) as ReactElement,
  );
  const subagentHarness = createComponentTestHarness(
    () =>
      RemoteHeaderSubagentSwitcher({
        family: {
          runnerId: "runner-1",
          parentProviderSessionId: "prov-parent",
          parentTitle: "主任务",
          parentWorkspacePath: "/work/repo",
          parentProvider: "codex",
          isViewingSubagent: false,
          activeSubagent: null,
          runningCount: 1,
          subagents: [
            {
              runnerId: "runner-1",
              parentProviderSessionId: "prov-parent",
              parentTitle: "主任务",
              parentWorkspacePath: "/work/repo",
              parentProvider: "codex",
              subagent: { id: "sub-1", provider_session_id: "prov-sub-1" },
              previewSessionId: "prov-sub-1",
              kind: "subagent",
              title: "子任务一",
              depth: 1,
              parentSubagentId: null,
              isRunning: true,
              lastActivityAtMs: 1,
            },
          ],
        },
        onOpenSubagent: () => {},
        onOpenParent: () => {},
      }) as ReactElement,
  );
  try {
    const closedHeader = headerHarness.render();
    assert.doesNotMatch(closedHeader.markup, /aria-controls=/);
    assert.doesNotMatch(closedHeader.markup, /role="menu"/);

    const headerPopoverEl = findElement(
      closedHeader.tree,
      (el) => typeof el.props.renderTrigger === "function",
    );
    assert.ok(headerPopoverEl, "Expected MenuPopover in RemoteHeaderMenu");
    const headerTriggerEl = (
      headerPopoverEl.props.renderTrigger as (args: {
        ref: { current: null };
        ariaProps: Record<string, unknown>;
        menuId: string;
      }) => AnyReactElement
    )({
      ref: { current: null },
      ariaProps: { "aria-haspopup": "menu", "aria-expanded": false },
      menuId: "stub",
    });
    (headerTriggerEl.props.onClick as () => void)();

    const openedHeader = headerHarness.render();
    assertValidAriaMenus(openedHeader.markup, 1);
    const headerControls = openedHeader.markup.match(
      /aria-label="更多会话操作" aria-haspopup="menu" aria-expanded="true" aria-controls="([^"]+)"/,
    );
    assert.ok(headerControls?.[1]);
    assert.match(
      openedHeader.markup,
      new RegExp(
        `<div id="${headerControls[1]}" class="remote-header-overflow-menu" role="menu" aria-label="会话控制操作">`,
      ),
    );
    assert.match(
      openedHeader.markup,
      /<div class="remote-header-overflow-divider" role="separator"><\/div>/,
    );

    const closedSubagent = subagentHarness.render();
    assert.doesNotMatch(closedSubagent.markup, /aria-controls=/);
    assert.doesNotMatch(closedSubagent.markup, /role="menu"/);

    const subagentPopoverEl = findElement(
      closedSubagent.tree,
      (el) => typeof el.props.renderTrigger === "function",
    );
    assert.ok(subagentPopoverEl);
    const subagentTriggerEl = (
      subagentPopoverEl.props.renderTrigger as (args: {
        ref: { current: null };
        ariaProps: Record<string, unknown>;
        menuId: string;
      }) => AnyReactElement
    )({
      ref: { current: null },
      ariaProps: { "aria-haspopup": "menu", "aria-expanded": false },
      menuId: "stub",
    });
    (subagentTriggerEl.props.onClick as () => void)();

    const openedSubagent = subagentHarness.render();
    assertValidAriaMenus(openedSubagent.markup, 1);
    const subagentControls = openedSubagent.markup.match(
      /class="remote-subagent-trigger[^"]*" aria-haspopup="menu" aria-expanded="true" aria-controls="([^"]+)"/,
    );
    assert.ok(subagentControls?.[1]);
    assert.match(
      openedSubagent.markup,
      new RegExp(
        `<div id="${subagentControls[1]}" class="remote-subagent-popover" role="menu" aria-label="当前会话子代理">`,
      ),
    );
  } finally {
    headerHarness.unmount();
    subagentHarness.unmount();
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

test("MenuPopoverItem enforces restore, transfer, and none close behaviors via MenuPopover context and handles disconnected triggers", () => {
  const internals = (
    React as unknown as {
      __CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE: {
        H: unknown;
      };
    }
  ).__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE;

  function collectElements(
    node: unknown,
    predicate: (el: AnyReactElement) => boolean,
    out: AnyReactElement[] = [],
  ): AnyReactElement[] {
    if (!node || typeof node !== "object") return out;
    if (Array.isArray(node)) {
      for (const item of node) collectElements(item, predicate, out);
      return out;
    }
    const el = node as AnyReactElement;
    if (el.props && predicate(el)) out.push(el);
    if (el.props && "children" in el.props) {
      collectElements(el.props.children, predicate, out);
    }
    return out;
  }

  function runWithContext<T>(contextValue: unknown, fn: () => T): T {
    const prev = internals.H;
    let idSeq = 0;
    internals.H = {
      useId: () => `id-${++idSeq}`,
      useRef: <R>(v: R) => ({ current: v }),
      useMemo: <V>(factory: () => V) => factory(),
      useCallback: <F>(cb: F) => cb,
      useEffect: () => {},
      useContext: () => contextValue,
    };
    try {
      return fn();
    } finally {
      internals.H = prev;
    }
  }

  let closeCalls = 0;
  let triggerFocusCalls = 0;
  const triggerEl = {
    isConnected: true,
    focus(opts?: { preventScroll?: boolean }) {
      assert.equal(opts?.preventScroll, true);
      triggerFocusCalls += 1;
    },
  };
  const triggerRef = {
    current: triggerEl as unknown as HTMLButtonElement | null,
  };

  const popoverTree = runWithContext(null, () =>
    MenuPopover({
      open: true,
      onClose: () => {
        closeCalls += 1;
      },
      triggerRef,
      ariaLabel: "测试菜单",
      renderTrigger: ({ ref, ariaProps }) =>
        createElement("button", { ref, type: "button", ...ariaProps }, "触发"),
      children: [
        createElement(MenuPopoverItem, { key: "r" }, "恢复焦点"),
        createElement(
          MenuPopoverItem,
          { key: "t", closeBehavior: "transfer" },
          "转移焦点",
        ),
        createElement(
          MenuPopoverItem,
          { key: "n", closeBehavior: "none" },
          "保持展开",
        ),
      ],
    }),
  );

  // Extract the MenuPopoverContext.Provider value produced by MenuPopover
  const providerEl = findElement(popoverTree, (el) =>
    Boolean(el.props && "value" in el.props && el.props.value),
  );
  assert.ok(providerEl, "MenuPopover should render a context provider");
  const contextValue = providerEl.props.value as {
    menuId: string;
    closeMenu: () => void;
    closeAndRestoreFocus: () => void;
  };
  assert.equal(typeof contextValue.closeMenu, "function");
  assert.equal(typeof contextValue.closeAndRestoreFocus, "function");

  // 1. Default "restore" behavior closes menu and restores focus to connected trigger
  let restoreClicked = 0;
  const restoreBtn = runWithContext(contextValue, () =>
    MenuPopoverItem({
      onClick: () => {
        restoreClicked += 1;
      },
      children: "恢复",
    }),
  );
  assert.equal(restoreBtn.props.type, "button");
  assert.equal(restoreBtn.props.role, "menuitem");
  assert.equal(restoreBtn.props.tabIndex, -1);
  (restoreBtn.props.onClick as (e: unknown) => void)({});
  assert.equal(closeCalls, 1);
  assert.equal(triggerFocusCalls, 1);
  assert.equal(restoreClicked, 1);

  // 2. "restore" behavior skips focus when trigger is disconnected (e.g. single-host layout switch)
  triggerEl.isConnected = false;
  (restoreBtn.props.onClick as (e: unknown) => void)({});
  assert.equal(closeCalls, 2);
  assert.equal(triggerFocusCalls, 1);
  assert.equal(restoreClicked, 2);
  triggerEl.isConnected = true;

  // 3. "transfer" behavior closes menu without restoring trigger focus
  let transferClicked = 0;
  const transferBtn = runWithContext(contextValue, () =>
    MenuPopoverItem({
      closeBehavior: "transfer",
      role: "menuitemcheckbox",
      onClick: () => {
        transferClicked += 1;
      },
      children: "转移",
    }),
  );
  assert.equal(transferBtn.props.role, "menuitemcheckbox");
  assert.equal(transferBtn.props.tabIndex, -1);
  (transferBtn.props.onClick as (e: unknown) => void)({});
  assert.equal(closeCalls, 3);
  assert.equal(triggerFocusCalls, 1);
  assert.equal(transferClicked, 1);

  // 4. "none" behavior keeps menu open and invokes onClick
  let noneClicked = 0;
  const noneBtn = runWithContext(contextValue, () =>
    MenuPopoverItem({
      closeBehavior: "none",
      role: "menuitemradio",
      onClick: () => {
        noneClicked += 1;
      },
      children: "保持",
    }),
  );
  assert.equal(noneBtn.props.role, "menuitemradio");
  assert.equal(noneBtn.props.tabIndex, -1);
  (noneBtn.props.onClick as (e: unknown) => void)({});
  assert.equal(closeCalls, 3);
  assert.equal(triggerFocusCalls, 1);
  assert.equal(noneClicked, 1);

  // 5. Disabled item neither closes menu nor invokes onClick
  let disabledClicked = 0;
  const disabledBtn = runWithContext(contextValue, () =>
    MenuPopoverItem({
      disabled: true,
      onClick: () => {
        disabledClicked += 1;
      },
      children: "禁用",
    }),
  );
  (disabledBtn.props.onClick as (e: unknown) => void)({});
  assert.equal(closeCalls, 3);
  assert.equal(triggerFocusCalls, 1);
  assert.equal(disabledClicked, 0);

  // 6. Verify closeBehavior wiring across RemoteHeaderMenu, RemoteSubagentSwitcher, RemoteSidebarSelectors, RemoteAttachMenu, and RemoteComposer
  const originalDocument = globalThis.document;
  Object.defineProperty(globalThis, "document", {
    configurable: true,
    value: {
      addEventListener() {},
      removeEventListener() {},
    },
  });
  try {
    const session = makeTestSession("runner-1", "hub-1");
    const headerHarness = createComponentTestHarness(
      () =>
        RemoteHeaderMenu({
          selectedSessionKey: "runner-1/hub-1",
          session,
          connected: false,
          codexSession: true,
          canTakeControl: true,
          canReleaseControl: true,
          canDetachSession: true,
          releasingControl: false,
          busy: false,
          copiedSessionId: null,
          onCopySessionId: () => {},
          onFindInSession: () => {},
          onReconnect: () => {},
          onReleaseControl: () => {},
          onDetachSession: () => {},
        }) as ReactElement,
    );
    try {
      const closed = headerHarness.render();
      const popover = findElement(closed.tree, (el) => el.type === MenuPopover);
      assert.ok(popover);
      const trigger = (
        popover.props.renderTrigger as (args: {
          ref: { current: null };
          ariaProps: Record<string, unknown>;
          menuId: string;
        }) => AnyReactElement
      )({ ref: { current: null }, ariaProps: {}, menuId: "m" });
      (trigger.props.onClick as () => void)();
      const opened = headerHarness.render();
      const headerItems = collectElements(
        opened.tree,
        (el) => el.type === MenuPopoverItem,
      );
      // copy (restore), find (transfer), takeover (restore), detach (transfer)
      assert.equal(headerItems.length, 4);
      assert.deepEqual(
        headerItems.map((el) => el.props.closeBehavior ?? "restore"),
        ["restore", "transfer", "restore", "transfer"],
      );
    } finally {
      headerHarness.unmount();
    }

    const sidebarTree = runWithContext(null, () =>
      RemoteSidebarSelectors({
        deviceMenuRef: { current: null },
        deviceMenuButtonRef: { current: null },
        agentMenuRef: { current: null },
        agentMenuButtonRef: { current: null },
        deviceList: [],
        activeRunnerId: "dev-1",
        activeDevice: undefined,
        deviceMenuOpen: true,
        setDeviceMenuOpen: () => {},
        agentMenuOpen: true,
        setAgentMenuOpen: () => {},
        isActiveRunnerHelloPending: false,
        availableAgentsForCurrentDevice: [
          { type: "claude", name: "Claude", count: 1 },
        ],
        totalSessionsForCurrentDevice: 1,
        currentAgentInfo: { type: "all", name: "全部 Agent", count: 1 },
        providerFilter: "all",
        hasPairedDevices: false,
        onOpenDevicePairing: () => {},
        onSelectDevice: () => {},
        onSelectAgent: () => {},
      }),
    );
    const sidebarItems = collectElements(
      sidebarTree,
      (el) => el.type === MenuPopoverItem,
    );
    // pairing (transfer), All Agents (restore), Claude (restore)
    assert.deepEqual(
      sidebarItems.map((el) => ({
        role: el.props.role ?? "menuitem",
        closeBehavior: el.props.closeBehavior ?? "restore",
      })),
      [
        { role: "menuitem", closeBehavior: "transfer" },
        { role: "menuitemradio", closeBehavior: "restore" },
        { role: "menuitemradio", closeBehavior: "restore" },
      ],
    );

    const composerTree = runWithContext(null, () =>
      RemoteComposer({
        session,
        events: [],
        itemsCount: 0,
        isMobile: false,
        connected: true,
        canTakeControl: false,
        isReadOnlyExternal: false,
        canSend: true,
        busy: false,
        isTurnExecuting: false,
        submittingInterrupt: false,
        showContinueChip: false,
        onContinueInterrupted: () => {},
        text: "",
        setText: () => {},
        attachments: [],
        onRemoveAttachment: () => {},
        onSendQueuedNow: () => {},
        onEditQueued: () => {},
        onCancelQueued: () => {},
        textareaRef: { current: null },
        fileInputRef: { current: null },
        attachMenuRef: { current: null },
        attachMenuOpen: true,
        setAttachMenuOpen: () => {},
        attachQuickPromptsOpen: true,
        setAttachQuickPromptsOpen: () => {},
        permissionMode: "default",
        onPermissionModeChange: () => {},
        sessionModel: "default",
        sessionModelOptions: [{ value: "default", label: "默认" }],
        onSessionModelChange: () => {},
        effort: "medium",
        onEffortChange: () => {},
        adjustTextareaHeight: () => {},
        onFilesSelected: () => {},
        onPasteFromClipboard: () => {},
        onInsertCodeSnippet: () => {},
        onSendCurrentPrompt: () => {},
        onEnqueueCurrentPrompt: () => {},
        onInterrupt: () => {},
      }),
    );
    const attachMenuEl = findElement(
      composerTree,
      (el) => el.type === RemoteAttachMenu,
    );
    assert.ok(attachMenuEl);
    const extraItems = collectElements(
      attachMenuEl.props.extraMenuItems,
      (el) => el.type === MenuPopoverItem,
    );
    assert.ok(extraItems.length >= 2);
    assert.equal(extraItems[0]!.props.closeBehavior, "none");
    for (const snippetItem of extraItems.slice(1)) {
      assert.equal(snippetItem.props.closeBehavior, "transfer");
    }
  } finally {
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
