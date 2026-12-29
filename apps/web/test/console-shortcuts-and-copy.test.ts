import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createElement, createRef } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import {
  GLOBAL_SHORTCUTS,
  GLOBAL_SHORTCUT_LIST,
  formatShortcutTooltip,
  matchGlobalShortcut,
} from "../src/lib/console-shortcuts";
import { buildCommandPaletteItems } from "../src/lib/remote-ux-helpers";
import { getDeviceLabel } from "../src/lib/session-tree";
import {
  PluginSettingsSection,
  createPendingPluginUninstall,
} from "../src/components/PluginSettingsSection";
import { GatewayStatusSheet } from "../src/components/SettingsActionSheets";
import { RemoteHeader } from "../src/components/remote/RemoteHeader";
import { RemoteSidebar } from "../src/components/remote/RemoteSidebar";
import { RemoteSidebarSelectors } from "../src/components/remote/RemoteSidebarSelectors";
import { RunnerInsightsUsageTab } from "../src/components/remote/RunnerInsightsUsageTab";
import { ConnectionSettingsSection } from "../src/components/settings/AppearanceAndAppSections";
import { DevicesSettingsSection } from "../src/components/settings/DevicesSettingsSection";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WEB_SRC_DIR = path.resolve(__dirname, "../src");

function readSrc(relPath: string): string {
  return fs.readFileSync(path.join(WEB_SRC_DIR, relPath), "utf8");
}

test("global shortcut registry assigns unique key combinations and labels", () => {
  const comboKeys = new Set<string>();
  const labels = new Set<string>();

  for (const spec of GLOBAL_SHORTCUT_LIST) {
    const combo = `${spec.mod ? "mod+" : ""}${spec.shift ? "shift+" : ""}${spec.key}`;
    assert.equal(
      comboKeys.has(combo),
      false,
      `Duplicate key combination in GLOBAL_SHORTCUTS: ${combo}`,
    );
    comboKeys.add(combo);

    assert.equal(
      labels.has(spec.label),
      false,
      `Duplicate display label in GLOBAL_SHORTCUTS: ${spec.label}`,
    );
    labels.add(spec.label);
  }

  assert.equal(GLOBAL_SHORTCUTS.commandPalette.label, "Ctrl+K");
  assert.equal(GLOBAL_SHORTCUTS.sidebarSearch.label, "Ctrl+Shift+F");
  assert.equal(GLOBAL_SHORTCUTS.findInSession.label, "Ctrl+F");
  assert.equal(GLOBAL_SHORTCUTS.toggleSidebar.label, "Ctrl+B");
});

test("matchGlobalShortcut matches Ctrl/Cmd+K, Ctrl/Cmd+Shift+F, Ctrl/Cmd+F, and Ctrl/Cmd+B exclusively", () => {
  assert.equal(
    matchGlobalShortcut({
      key: "k",
      ctrlKey: true,
      metaKey: false,
      shiftKey: false,
      altKey: false,
    }),
    "commandPalette",
  );
  assert.equal(
    matchGlobalShortcut({
      key: "K",
      ctrlKey: false,
      metaKey: true,
      shiftKey: false,
      altKey: false,
    }),
    "commandPalette",
  );
  assert.equal(
    matchGlobalShortcut({
      key: "F",
      ctrlKey: true,
      metaKey: false,
      shiftKey: true,
      altKey: false,
    }),
    "sidebarSearch",
  );
  assert.equal(
    matchGlobalShortcut({
      key: "f",
      ctrlKey: false,
      metaKey: true,
      shiftKey: true,
      altKey: false,
    }),
    "sidebarSearch",
  );
  assert.equal(
    matchGlobalShortcut({
      key: "b",
      ctrlKey: true,
      metaKey: false,
      shiftKey: false,
      altKey: false,
    }),
    "toggleSidebar",
  );
  // Plain Ctrl/Cmd+F matches findInSession (guarded in useRemoteSidebarState to active session + no modal);
  // Ctrl+Shift+K and Alt combos must not match.
  assert.equal(
    matchGlobalShortcut({
      key: "f",
      ctrlKey: true,
      metaKey: false,
      shiftKey: false,
      altKey: false,
    }),
    "findInSession",
  );
  assert.equal(
    matchGlobalShortcut({
      key: "F",
      ctrlKey: false,
      metaKey: true,
      shiftKey: false,
      altKey: false,
    }),
    "findInSession",
  );
  assert.equal(
    matchGlobalShortcut({
      key: "k",
      ctrlKey: true,
      metaKey: false,
      shiftKey: true,
      altKey: false,
    }),
    null,
  );
  assert.equal(
    matchGlobalShortcut({
      key: "k",
      ctrlKey: true,
      metaKey: false,
      shiftKey: false,
      altKey: true,
    }),
    null,
  );
});

test("RemoteHeader, RemoteSidebar, and command palette render distinct registry-backed shortcuts", () => {
  const headerMarkup = renderToStaticMarkup(
    createElement(RemoteHeader, {
      isMobile: false,
      mobileDrawerOpen: false,
      sidebarCollapsed: true,
      mobileMenuBtnRef: createRef<HTMLButtonElement>(),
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
    }),
  );
  assert.match(
    headerMarkup,
    new RegExp(
      formatShortcutTooltip("快速切换会话或操作", "commandPalette").replace(
        /[.*+?^${}()|[\]\\]/g,
        "\\$&",
      ),
    ),
  );
  assert.match(headerMarkup, /<kbd class="remote-palette-kbd">Ctrl\+K<\/kbd>/);
  assert.match(headerMarkup, /展开侧边栏 \(Ctrl\+B\)/);

  const sidebarMarkup = renderToStaticMarkup(
    createElement(RemoteSidebar, {
      isMobile: false,
      mobileDrawerOpen: false,
      drawerAnimated: false,
      sidebarCollapsed: false,
      sidebarWidth: 280,
      mobileDrawerRef: createRef<HTMLElement>(),
      searchInputRef: createRef<HTMLInputElement>(),
      deviceMenuRef: createRef<HTMLDivElement>(),
      deviceMenuButtonRef: createRef<HTMLButtonElement>(),
      agentMenuRef: createRef<HTMLDivElement>(),
      agentMenuButtonRef: createRef<HTMLButtonElement>(),
      onSidebarTouchStart: () => {},
      onSidebarTouchMove: () => {},
      onSidebarTouchEnd: () => {},
      onCloseMobileDrawer: () => {},
      onToggleSidebar: () => {},
      resizerProps: {
        role: "separator",
        "aria-orientation": "vertical",
        "aria-label": "调整侧边栏宽度",
        "aria-valuemin": 180,
        "aria-valuemax": 520,
        "aria-valuenow": 280,
        "aria-valuetext": "280px",
        title: "拖拽调整侧边栏宽度",
        tabIndex: 0,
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
      currentAgentInfo: { type: "all", name: "全部 Agent", count: 0 },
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
    }),
  );
  assert.match(sidebarMarkup, /搜索会话 \(Ctrl\+Shift\+F\)/);
  assert.match(sidebarMarkup, /收起侧边栏 \(Ctrl\+B\)/);
  assert.doesNotMatch(sidebarMarkup, /Ctrl\+K/);

  const paletteItems = buildCommandPaletteItems({
    allDeviceGroups: [],
    attention: [],
    selectedSessionKey: "",
    query: "",
    isMobile: false,
    sidebarCollapsed: false,
    showDeviceLabel: false,
  });
  const toggleAction = paletteItems.find(
    (item) => item.actionId === "toggle_sidebar",
  );
  assert.equal(toggleAction?.subtitle, "快捷键 Ctrl+B");
  assert.equal(
    paletteItems.some((item) => item.actionId === "find_in_session"),
    false,
  );

  const activeSessionPaletteItems = buildCommandPaletteItems({
    allDeviceGroups: [],
    attention: [],
    selectedSessionKey: "runner-1/hub-1",
    query: "",
    isMobile: false,
    sidebarCollapsed: false,
    showDeviceLabel: false,
  });
  const findAction = activeSessionPaletteItems.find(
    (item) => item.actionId === "find_in_session",
  );
  assert.equal(findAction?.title, "在当前会话中查找");
  assert.equal(findAction?.subtitle, "快捷键 Ctrl+F");

  const hookSrc = readSrc("components/remote/useRemoteSidebarState.ts");
  assert.match(hookSrc, /matchGlobalShortcut\(e\)/);
  assert.match(hookSrc, /shortcut === "commandPalette"/);
  assert.match(hookSrc, /shortcut === "sidebarSearch"/);
  assert.match(hookSrc, /shortcut === "findInSession"/);
  assert.match(hookSrc, /shortcut === "toggleSidebar"/);
  assert.match(hookSrc, /e\.key === "Escape"/);
});

test("device naming across plugins, devices, sidebar selectors, and insights uses shared 电脑 · <shortId> format", () => {
  assert.equal(getDeviceLabel("dev_001122334455"), "电脑 · 334455");
  assert.equal(
    getDeviceLabel("dev_001122334455", { device_name: "  工作室主机  " }),
    "工作室主机",
  );

  const pluginUninstall = createPendingPluginUninstall(
    "dev_aabbcc998877",
    { id: "sample", name: "sample" },
    [{ device_id: "dev_aabbcc998877", display_name: "", online: true }],
  );
  assert.equal(pluginUninstall?.runnerLabel, "电脑 · 998877");

  const devicesMarkup = renderToStaticMarkup(
    createElement(DevicesSettingsSection, {
      config: { gatewayBase: "", userId: "" },
      identity: { userId: "u1" },
      devices: [
        {
          device_id: "runner_xyz123456",
          display_name: "",
          created_at: "",
          last_seen_at: "",
          online: true,
          revoked: false,
        },
      ],
      onDevicesChange: () => {},
    }),
  );
  assert.match(devicesMarkup, /电脑 · 123456/);
  assert.doesNotMatch(devicesMarkup, /Runner/);

  const selectorMarkup = renderToStaticMarkup(
    createElement(RemoteSidebarSelectors, {
      deviceMenuRef: createRef<HTMLDivElement>(),
      deviceMenuButtonRef: createRef<HTMLButtonElement>(),
      agentMenuRef: createRef<HTMLDivElement>(),
      agentMenuButtonRef: createRef<HTMLButtonElement>(),
      deviceList: [],
      activeRunnerId: "dev_9999abcdef",
      deviceMenuOpen: false,
      setDeviceMenuOpen: () => {},
      agentMenuOpen: false,
      setAgentMenuOpen: () => {},
      isActiveRunnerHelloPending: false,
      availableAgentsForCurrentDevice: [],
      totalSessionsForCurrentDevice: 0,
      currentAgentInfo: { type: "all", name: "全部 Agent", count: 0 },
      providerFilter: "all",
      onSelectDevice: () => {},
      onSelectAgent: () => {},
    }),
  );
  assert.match(selectorMarkup, /电脑 · abcdef/);

  const usageMarkup = renderToStaticMarkup(
    createElement(RunnerInsightsUsageTab, {
      period: "7d",
      onPeriodChange: () => {},
      digest: undefined,
      summaryRunners: [
        {
          runner: "dev_112233445566",
          online: false,
          stale: true,
          stale_reason: "runner_offline",
        },
      ],
      selectedRunnerId: "all",
      onSelectRunner: () => {},
      stale: false,
      loading: false,
      indexing: false,
      onRefresh: () => {},
    }),
  );
  assert.match(usageMarkup, /电脑 · 445566/);
  assert.doesNotMatch(usageMarkup, /Runner/);
});

test("primary settings, plugins, gateway sheet, and detach dialog copy avoids internal protocol jargon", () => {
  const pluginMarkup = renderToStaticMarkup(
    createElement(PluginSettingsSection, {
      config: { gatewayBase: "", userId: "" },
      identity: { userId: "u1" },
      devices: [],
      onEnsureDevices: () => {},
    }),
  );
  assert.doesNotMatch(pluginMarkup, /Runner|ACP|统一纳管|底层 CLI/);

  const loggedInConnectionMarkup = renderToStaticMarkup(
    createElement(ConnectionSettingsSection, {
      account: {
        user: {
          user_id: "u1",
          email: "tanner@example.com",
          display_name: "Tanner",
          status: "active",
          created_at: "2026-01-01T00:00:00Z",
        },
        subscription: {
          plan: "pro",
          status: "active",
        },
        entitlements: {
          max_devices: 5,
          max_concurrent_tasks: 5,
          history_days: 30,
          remote_tasks: true,
          team_members: 1,
        },
      },
      gatewayBase: "",
      userId: "",
      onGatewayBaseChange: () => {},
      onUserIdChange: () => {},
    }),
  );
  assert.doesNotMatch(loggedInConnectionMarkup, /Cookie|\/v1|\/v3|x-user-id/);

  const loggedOutConnectionMarkup = renderToStaticMarkup(
    createElement(ConnectionSettingsSection, {
      account: undefined,
      gatewayBase: "",
      userId: "",
      onGatewayBaseChange: () => {},
      onUserIdChange: () => {},
    }),
  );
  assert.doesNotMatch(loggedOutConnectionMarkup, /Cookie|\/v1|\/v3|x-user-id/);

  const sheetMarkup = renderToStaticMarkup(
    createElement(GatewayStatusSheet, {
      config: { gatewayBase: "", userId: "" },
      onEditConnection: () => {},
      onClose: () => {},
    }),
  );
  assert.doesNotMatch(sheetMarkup, /Gateway 网关/);

  const sheetSrc = readSrc("components/SettingsActionSheets.tsx");
  assert.doesNotMatch(sheetSrc, /Gateway 网关/);
  assert.match(
    sheetSrc,
    /服务返回异常（HTTP \$\{res\.status\}），请稍后重试。/,
  );

  const headerMenuSrc = readSrc("components/remote/RemoteHeaderMenu.tsx");
  assert.doesNotMatch(headerMenuSrc, /历史候选|本机 CLI/);
});
