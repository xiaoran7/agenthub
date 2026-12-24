import assert from "node:assert/strict";
import test from "node:test";
import { createElement, createRef } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { SettingsPage } from "../src/components/SettingsPage";
import { RemoteSessionTree } from "../src/components/remote/RemoteSessionTree";
import { RemoteSidebarSelectors } from "../src/components/remote/RemoteSidebarSelectors";
import { RemoteWelcome } from "../src/components/remote/RemoteWelcome";
import type { useRemoteLaunch } from "../src/components/remote/useRemoteLaunch";
import { parseSettingsSectionParam } from "../src/components/remote/useSettingsModal";

function makeLaunchState(
  overrides: Partial<ReturnType<typeof useRemoteLaunch>> = {},
): ReturnType<typeof useRemoteLaunch> {
  return {
    launchBusy: false,
    workspace: "",
    nativeId: "",
    agentType: "codex",
    model: "",
    effort: "",
    sandbox: "workspace-write",
    launchPermissionMode: "default",
    initialPrompt: "",
    attachments: [],
    focusEpoch: 0,
    onlineDeviceOptions: [],
    launchWorkspaceOptions: [],
    launchSessionOptions: [],
    launchAgentOptions: [{ value: "codex", label: "Codex" }],
    launchModelOptions: [],
    resumingCandidateKey: null,
    setWorkspace: () => {},
    setNativeId: () => {},
    setAgentType: () => {},
    setModel: () => {},
    setEffort: () => {},
    setSandbox: () => {},
    setLaunchPermissionMode: () => {},
    setInitialPrompt: () => {},
    handleFilesSelected: async () => {},
    removeAttachment: () => {},
    openLaunchModal: () => {},
    launch: async () => {},
    resumeCandidate: async () => {},
    ...overrides,
  } as ReturnType<typeof useRemoteLaunch>;
}

test("parseSettingsSectionParam parses valid section keys and ignores invalid values", () => {
  assert.equal(parseSettingsSectionParam("?settings=devices"), "devices");
  assert.equal(
    parseSettingsSectionParam("?foo=1&settings=APPEARANCE&bar=2"),
    "appearance",
  );
  assert.equal(parseSettingsSectionParam("?settings=connection"), "connection");
  assert.equal(parseSettingsSectionParam("?settings=unknown"), undefined);
  assert.equal(parseSettingsSectionParam("?settings="), undefined);
  assert.equal(parseSettingsSectionParam(""), undefined);
});

test("SettingsPage defaults to appearance section and index mobileView when initialSection is omitted", () => {
  const markup = renderToStaticMarkup(
    createElement(SettingsPage, {
      account: undefined,
      config: { gatewayBase: "https://example.test", userId: "u1" },
      notificationPresentedAt: undefined,
      onSave: () => {},
      onLoggedOut: () => {},
      onClose: () => {},
    }),
  );

  assert.match(markup, /data-mobile-view="index"/);
  assert.match(
    markup,
    /data-active="true"[^>]*aria-current="page"[^>]*>[\s\S]*?外观主题/,
  );
  assert.doesNotMatch(markup, /id="device-settings"/);
});

test("SettingsPage opens requested initialSection and detail mobileView when initialSection is provided", () => {
  const markup = renderToStaticMarkup(
    createElement(SettingsPage, {
      account: undefined,
      config: { gatewayBase: "https://example.test", userId: "u1" },
      initialSection: "devices",
      notificationPresentedAt: undefined,
      onSave: () => {},
      onLoggedOut: () => {},
      onClose: () => {},
    }),
  );

  assert.match(markup, /data-mobile-view="detail"/);
  assert.match(markup, /id="device-settings"/);
  assert.match(markup, /生成绑定码/);
  assert.match(
    markup,
    /data-active="true"[^>]*aria-current="page"[^>]*>[\s\S]*?设备/,
  );
});

test("RemoteWelcome renders first-run pairing CTA card instead of composer when zero devices are paired", () => {
  const markup = renderToStaticMarkup(
    createElement(RemoteWelcome, {
      loading: false,
      hasPairedDevices: false,
      isMobile: false,
      runner: "",
      launchState: makeLaunchState(),
      canBrowseRemoteFs: false,
      onRunnerChange: () => {},
      onOpenFolderBrowser: () => {},
      onOpenSettings: () => {},
      onError: () => {},
    }),
  );

  assert.match(markup, /配对你的第一台电脑/);
  assert.match(markup, /remote-welcome-pairing-card/);
  assert.match(markup, /配对电脑/);
  assert.doesNotMatch(markup, /remote-launch-composer-textarea/);
});

test("RemoteWelcome renders distinct offline guidance with device status action when paired devices are all offline", () => {
  const markup = renderToStaticMarkup(
    createElement(RemoteWelcome, {
      loading: false,
      hasPairedDevices: true,
      isMobile: false,
      runner: "",
      launchState: makeLaunchState({ onlineDeviceOptions: [] }),
      canBrowseRemoteFs: false,
      onRunnerChange: () => {},
      onOpenFolderBrowser: () => {},
      onOpenSettings: () => {},
      onError: () => {},
    }),
  );

  assert.match(markup, /已配对电脑均离线/);
  assert.match(markup, /查看设备状态/);
  assert.doesNotMatch(markup, /remote-welcome-pairing-card/);
  assert.match(markup, /remote-launch-composer-textarea/);
});

test("RemoteWelcome does not flash first-run pairing card while initial sync is loading", () => {
  const markup = renderToStaticMarkup(
    createElement(RemoteWelcome, {
      loading: true,
      hasPairedDevices: false,
      isMobile: false,
      runner: "",
      launchState: makeLaunchState(),
      canBrowseRemoteFs: false,
      onRunnerChange: () => {},
      onOpenFolderBrowser: () => {},
      onOpenSettings: () => {},
      onError: () => {},
    }),
  );

  assert.match(markup, /正在连接设备/);
  assert.doesNotMatch(markup, /remote-welcome-pairing-card/);
});

test("RemoteSidebarSelectors renders a keyboard-navigable pairing menuitem when deviceList is empty", () => {
  const markup = renderToStaticMarkup(
    createElement(RemoteSidebarSelectors, {
      deviceMenuRef: createRef<HTMLDivElement>(),
      deviceMenuButtonRef: createRef<HTMLButtonElement>(),
      agentMenuRef: createRef<HTMLDivElement>(),
      agentMenuButtonRef: createRef<HTMLButtonElement>(),
      deviceList: [],
      activeRunnerId: "",
      activeDevice: undefined,
      deviceMenuOpen: true,
      setDeviceMenuOpen: () => {},
      agentMenuOpen: false,
      setAgentMenuOpen: () => {},
      isActiveRunnerHelloPending: false,
      availableAgentsForCurrentDevice: [],
      totalSessionsForCurrentDevice: 0,
      currentAgentInfo: { type: "all", name: "请先选择电脑", count: 0 },
      providerFilter: "all",
      hasPairedDevices: false,
      onOpenDevicePairing: () => {},
      onSelectDevice: () => {},
      onSelectAgent: () => {},
    }),
  );

  assert.match(markup, /role="menuitem"[^>]*>[\s\S]*?配对电脑/);
  assert.match(markup, /尚未配对电脑/);
});

test("RemoteSessionTree replaces circular select-computer copy with pairing CTA when zero devices are paired", () => {
  const markup = renderToStaticMarkup(
    createElement(RemoteSessionTree, {
      activeRunnerId: "",
      hasPairedDevices: false,
      onOpenDevicePairing: () => {},
      isActiveRunnerHelloPending: false,
      hasAvailableAgents: false,
      activeDeviceOnline: false,
      currentAgentName: "请先选择电脑",
      providerFilter: "all",
      sessionSearchQuery: "",
      flatSessionsForDevice: [],
      visibleSessionCount: 30,
      sessions: [],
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
    }),
  );

  assert.match(markup, /尚未配对电脑/);
  assert.match(markup, /配对电脑/);
  assert.doesNotMatch(markup, /请先在上方选择电脑/);
});
