import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import React, { createElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type {
  AgentPlugin,
  RemotePluginsResponse,
} from "@agent-pulse/contracts";

import {
  InstalledPluginCard,
  OFFLINE_ACTION_TOOLTIP,
  PluginSettingsSection,
  getPluginBadgeState,
} from "../src/components/PluginSettingsSection";
import { CatalogPluginCard } from "../src/components/settings/PluginCardViews";
import { PluginCatalogToolbar } from "../src/components/settings/PluginCatalogToolbar";
import { getPluginCapabilityChips } from "../src/components/settings/plugin-catalog-model";
import {
  DEFAULT_PLUGIN_REGISTRY_URL,
  buildPluginInstallActionRequest,
  comparePluginVersions,
  createPendingPluginInstall,
  formatPluginCategory,
  formatPluginRegistryOrigin,
  getPluginCapabilityLabels,
  getPluginInstallConfirmCopy,
  getPluginInstallSuccessMessage,
  hasPluginUpgradeAvailable,
  isPendingPluginInstallValid,
  omitPluginFailure,
  reconcileRemotePluginsResponse,
  resolvePluginActionErrorMessage,
  resolvePluginFailureRetry,
  resolveSectionPluginActionError,
  translatePluginActionError,
  type PluginActionFailure,
} from "../src/components/settings/plugin-lifecycle-helpers";
import { ApiError, describeApiError, sendPluginAction } from "../src/lib/api";
import type { PanelConfig } from "../src/lib/config";
import type { DeviceRecord } from "../src/lib/types";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WEB_SRC_DIR = path.resolve(__dirname, "../src");

const SAMPLE_CONFIG: PanelConfig = {
  gatewayBase: "https://gateway.example.test",
  userId: "usr_1",
};
const SAMPLE_IDENTITY = { userId: "usr_1" };

const ONLINE_DEVICE: DeviceRecord = {
  device_id: "dev_online_01",
  display_name: "Workstation",
  online: true,
  revoked: false,
  created_at: "2026-01-01T00:00:00.000Z",
  last_seen_at: "2026-01-01T00:00:00.000Z",
};

const SECOND_DEVICE: DeviceRecord = {
  device_id: "dev_online_02",
  display_name: "Studio Mac",
  online: true,
  revoked: false,
  created_at: "2026-01-01T00:00:00.000Z",
  last_seen_at: "2026-01-01T00:00:00.000Z",
};

function makePlugin(overrides: Partial<AgentPlugin> = {}): AgentPlugin {
  const base: AgentPlugin = {
    id: "gemini-cli",
    name: "gemini-cli",
    displayName: "Gemini CLI",
    description: "Google Gemini CLI adapter",
    category: "agent",
    version: "1.4.0",
    installedVersion: "1.2.0",
    installed: true,
    enabled: true,
    available: true,
    runtimeStatus: "ready",
    capabilities: {
      discover: true,
      launch: true,
      resume: true,
      models: false,
      history: true,
      approvals: false,
    },
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
  if (
    overrides.installed === false &&
    overrides.installedVersion === undefined
  ) {
    delete base.installedVersion;
  }
  return base;
}

test("install and upgrade confirmation helpers format category, version transition, registry origin, capabilities, and auto-cancel stale targets", () => {
  assert.equal(formatPluginCategory("agent"), "智能体插件 (agent)");
  assert.equal(formatPluginCategory("gateway"), "网关插件 (gateway)");
  assert.equal(formatPluginCategory("tool"), "工具插件 (tool)");
  assert.equal(formatPluginCategory("custom"), "扩展插件 (custom)");
  assert.equal(formatPluginCategory(""), "扩展插件");

  assert.equal(formatPluginRegistryOrigin(undefined), "官方默认插件仓库");
  assert.equal(
    formatPluginRegistryOrigin(DEFAULT_PLUGIN_REGISTRY_URL),
    "官方默认插件仓库",
  );
  assert.equal(
    formatPluginRegistryOrigin("https://plugins.example.com/registry.json"),
    "自定义仓库（https://plugins.example.com/registry.json）",
  );

  const catalogPlugin = makePlugin({
    installed: false,
    version: "1.4.0",
    category: "tool",
  });
  const pendingInstall = createPendingPluginInstall(
    ONLINE_DEVICE.device_id,
    catalogPlugin,
    "install",
    "",
    [ONLINE_DEVICE, SECOND_DEVICE],
  );
  assert.ok(pendingInstall);

  const installCopy = getPluginInstallConfirmCopy(pendingInstall, false);
  assert.match(installCopy.title, /安装插件 "Gemini CLI"/);
  assert.match(installCopy.description, /Workstation/);
  assert.match(installCopy.description, /工具插件 \(tool\)/);
  assert.match(installCopy.description, /v1\.4\.0/);
  assert.match(installCopy.description, /官方默认插件仓库/);
  assert.match(
    installCopy.description,
    /发现会话、远程启动、恢复会话、历史消息/,
  );
  assert.match(installCopy.description, /无沙箱宿主子进程/);
  assert.match(installCopy.description, /受信任来源/);
  assert.equal(installCopy.confirmLabel, "确认安装");
  assert.equal(
    getPluginInstallConfirmCopy(pendingInstall, true).confirmLabel,
    "安装中…",
  );

  assert.equal(
    isPendingPluginInstallValid(pendingInstall, {
      selectedRunner: ONLINE_DEVICE.device_id,
      runnerIds: [ONLINE_DEVICE.device_id, SECOND_DEVICE.device_id],
      activeDevices: [ONLINE_DEVICE, SECOND_DEVICE],
      plugins: [catalogPlugin],
    }),
    true,
  );
  // Switching selected runner invalidates pending install
  assert.equal(
    isPendingPluginInstallValid(pendingInstall, {
      selectedRunner: SECOND_DEVICE.device_id,
      runnerIds: [ONLINE_DEVICE.device_id, SECOND_DEVICE.device_id],
      activeDevices: [ONLINE_DEVICE, SECOND_DEVICE],
      plugins: [catalogPlugin],
    }),
    false,
  );
  // Selected runner going offline invalidates pending install
  assert.equal(
    isPendingPluginInstallValid(pendingInstall, {
      selectedRunner: ONLINE_DEVICE.device_id,
      runnerIds: [ONLINE_DEVICE.device_id],
      activeDevices: [{ ...ONLINE_DEVICE, online: false }],
      plugins: [catalogPlugin],
    }),
    false,
  );
  // Already installed via SSE invalidates pending install
  assert.equal(
    isPendingPluginInstallValid(pendingInstall, {
      selectedRunner: ONLINE_DEVICE.device_id,
      runnerIds: [ONLINE_DEVICE.device_id],
      activeDevices: [ONLINE_DEVICE],
      plugins: [{ ...catalogPlugin, installed: true }],
    }),
    false,
  );
  // Candidate version changing after dialog opens invalidates pending install
  assert.equal(
    isPendingPluginInstallValid(pendingInstall, {
      selectedRunner: ONLINE_DEVICE.device_id,
      runnerIds: [ONLINE_DEVICE.device_id],
      activeDevices: [ONLINE_DEVICE],
      plugins: [{ ...catalogPlugin, version: "3.0.0" }],
      registryUrl: "",
    }),
    false,
  );
  // Same official origin ("" vs DEFAULT_PLUGIN_REGISTRY_URL) remains valid
  assert.equal(
    isPendingPluginInstallValid(pendingInstall, {
      selectedRunner: ONLINE_DEVICE.device_id,
      runnerIds: [ONLINE_DEVICE.device_id],
      activeDevices: [ONLINE_DEVICE],
      plugins: [catalogPlugin],
      registryUrl: DEFAULT_PLUGIN_REGISTRY_URL,
    }),
    true,
  );
  // Registry origin changing after dialog opens invalidates pending install
  assert.equal(
    isPendingPluginInstallValid(pendingInstall, {
      selectedRunner: ONLINE_DEVICE.device_id,
      runnerIds: [ONLINE_DEVICE.device_id],
      activeDevices: [ONLINE_DEVICE],
      plugins: [catalogPlugin],
      registryUrl: "https://custom.example.test/registry.json",
    }),
    false,
  );
  // Plugin sourceUrl changing after dialog opens invalidates pending install
  assert.equal(
    isPendingPluginInstallValid(pendingInstall, {
      selectedRunner: ONLINE_DEVICE.device_id,
      runnerIds: [ONLINE_DEVICE.device_id],
      activeDevices: [ONLINE_DEVICE],
      plugins: [
        {
          ...catalogPlugin,
          sourceUrl: "https://mirror.example.test/gemini-cli.tar.gz",
        },
      ],
      registryUrl: "",
    }),
    false,
  );

  // Upgrade mode includes version transition and custom registry URL
  const upgradablePlugin = makePlugin({
    installed: true,
    installedVersion: "1.2.0",
    version: "1.4.0",
    category: "gateway",
    sourceUrl: "https://registry.example.test/gemini-cli-1.4.0.tar.gz",
  });
  const pendingUpgrade = createPendingPluginInstall(
    ONLINE_DEVICE.device_id,
    upgradablePlugin,
    "upgrade",
    "https://registry.example.test/plugins.json",
    [ONLINE_DEVICE],
  );
  assert.ok(pendingUpgrade);
  assert.equal(
    isPendingPluginInstallValid(pendingUpgrade, {
      selectedRunner: ONLINE_DEVICE.device_id,
      runnerIds: [ONLINE_DEVICE.device_id],
      activeDevices: [ONLINE_DEVICE],
      plugins: [upgradablePlugin],
      registryUrl: "https://registry.example.test/plugins.json",
    }),
    true,
  );
  // Changing target version, installed version, or registry origin invalidates pending upgrade
  assert.equal(
    isPendingPluginInstallValid(pendingUpgrade, {
      selectedRunner: ONLINE_DEVICE.device_id,
      runnerIds: [ONLINE_DEVICE.device_id],
      activeDevices: [ONLINE_DEVICE],
      plugins: [{ ...upgradablePlugin, version: "1.5.0" }],
      registryUrl: "https://registry.example.test/plugins.json",
    }),
    false,
  );
  assert.equal(
    isPendingPluginInstallValid(pendingUpgrade, {
      selectedRunner: ONLINE_DEVICE.device_id,
      runnerIds: [ONLINE_DEVICE.device_id],
      activeDevices: [ONLINE_DEVICE],
      plugins: [{ ...upgradablePlugin, installedVersion: "1.3.0" }],
      registryUrl: "https://registry.example.test/plugins.json",
    }),
    false,
  );
  assert.equal(
    isPendingPluginInstallValid(pendingUpgrade, {
      selectedRunner: ONLINE_DEVICE.device_id,
      runnerIds: [ONLINE_DEVICE.device_id],
      activeDevices: [ONLINE_DEVICE],
      plugins: [upgradablePlugin],
      registryUrl: "https://other.example.test/plugins.json",
    }),
    false,
  );
  const upgradeCopy = getPluginInstallConfirmCopy(pendingUpgrade, false);
  assert.match(upgradeCopy.title, /升级插件 "Gemini CLI"/);
  assert.match(upgradeCopy.description, /v1\.2\.0 -> v1\.4\.0/);
  assert.match(upgradeCopy.description, /网关插件 \(gateway\)/);
  assert.match(
    upgradeCopy.description,
    /自定义仓库（https:\/\/registry\.example\.test\/plugins\.json）/,
  );
  assert.match(upgradeCopy.description, /无沙箱宿主子进程/);
  assert.match(upgradeCopy.description, /受信任来源/);
  assert.equal(upgradeCopy.confirmLabel, "确认升级");
  assert.equal(
    getPluginInstallConfirmCopy(pendingUpgrade, true).confirmLabel,
    "升级中…",
  );

  // Offline runner refuses creating pending install
  assert.equal(
    createPendingPluginInstall(
      ONLINE_DEVICE.device_id,
      catalogPlugin,
      "install",
      undefined,
      [{ ...ONLINE_DEVICE, online: false }],
    ),
    undefined,
  );
});

test("PluginSettingsSection gates catalog install and installed upgrade behind non-danger Confirm dialog", () => {
  const sectionSrc = fs.readFileSync(
    path.join(WEB_SRC_DIR, "components/PluginSettingsSection.tsx"),
    "utf8",
  );
  assert.match(sectionSrc, /danger=\{false\}/);
  assert.match(sectionSrc, /busy=\{isInstallBusy\}/);
  assert.match(sectionSrc, /requestInstall\(target, "install"\)/);
  assert.match(sectionSrc, /requestInstall\(target, "upgrade"\)/);
  assert.match(sectionSrc, /isPendingPluginInstallValid\(/);
  assert.match(sectionSrc, /registryUrl:\s*currentRegistryUrl/);
  assert.match(sectionSrc, /resolvePluginFailureRetry\(/);
});

test("hasPluginUpgradeAvailable and InstalledPluginCard surface available upgrades and disable upgrade offline or busy", () => {
  assert.equal(comparePluginVersions("1.10.0", "1.9.0"), 1);
  assert.equal(comparePluginVersions("1.9.0", "2.0.0"), -1);
  assert.equal(comparePluginVersions("2.0.0", "2.0.0-rc.1"), 1);
  assert.equal(comparePluginVersions("2.0.0-alpha.10", "2.0.0-alpha.2"), 1);
  assert.equal(comparePluginVersions("2.0.0+build.1", "2.0.0+build.2"), 0);
  assert.equal(comparePluginVersions("dev", "2.0.0"), undefined);

  assert.equal(
    hasPluginUpgradeAvailable({
      installed: true,
      installedVersion: "1.2.0",
      version: "1.4.0",
    }),
    true,
  );
  assert.equal(
    hasPluginUpgradeAvailable({
      installed: true,
      installedVersion: "1.9.0",
      version: "1.10.0",
    }),
    true,
  );
  assert.equal(
    hasPluginUpgradeAvailable({
      installed: true,
      installedVersion: "v1.2.0",
      version: "v1.4.0",
    }),
    true,
  );
  assert.equal(
    hasPluginUpgradeAvailable({
      installed: true,
      installedVersion: "2.0.0-beta.1",
      version: "2.0.0",
    }),
    true,
  );
  // Downgrade must not be prompted as an upgrade
  assert.equal(
    hasPluginUpgradeAvailable({
      installed: true,
      installedVersion: "2.0.0",
      version: "1.9.0",
    }),
    false,
  );
  assert.equal(
    hasPluginUpgradeAvailable({
      installed: true,
      installedVersion: "2.0.0",
      version: "2.0.0-beta.1",
    }),
    false,
  );
  assert.equal(
    hasPluginUpgradeAvailable({
      installed: true,
      installedVersion: "2.0.0",
      version: "dev",
    }),
    false,
  );
  assert.equal(
    hasPluginUpgradeAvailable({
      installed: true,
      installedVersion: "1.4.0",
      version: "1.4.0",
    }),
    false,
  );
  assert.equal(
    hasPluginUpgradeAvailable({
      installed: true,
      installedVersion: "",
      version: "1.4.0",
    }),
    false,
  );
  assert.equal(
    hasPluginUpgradeAvailable({
      installed: false,
      installedVersion: "1.2.0",
      version: "1.4.0",
    }),
    false,
  );

  const onlineUpgradeMarkup = renderToStaticMarkup(
    createElement(InstalledPluginCard, {
      plugin: makePlugin({ installedVersion: "1.2.0", version: "1.4.0" }),
      busyKey: null,
      selectedRunner: ONLINE_DEVICE.device_id,
      isSelectedRunnerOffline: false,
      onToggle: () => {},
      onRequestUninstall: () => {},
      onRequestUpgrade: () => {},
    }),
  );
  assert.match(onlineUpgradeMarkup, /v1\.2\.0/);
  assert.match(onlineUpgradeMarkup, /可升级至 v1\.4\.0/);
  assert.match(
    onlineUpgradeMarkup,
    /<button type="button" class="primary">升级<\/button>/,
  );

  const offlineUpgradeMarkup = renderToStaticMarkup(
    createElement(InstalledPluginCard, {
      plugin: makePlugin({ installedVersion: "1.2.0", version: "1.4.0" }),
      busyKey: null,
      selectedRunner: ONLINE_DEVICE.device_id,
      isSelectedRunnerOffline: true,
      onToggle: () => {},
      onRequestUninstall: () => {},
      onRequestUpgrade: () => {},
    }),
  );
  assert.match(
    offlineUpgradeMarkup,
    new RegExp(
      `<button type="button" class="primary" disabled="" title="${OFFLINE_ACTION_TOOLTIP}">升级</button>`,
    ),
  );

  const busyUpgradeMarkup = renderToStaticMarkup(
    createElement(InstalledPluginCard, {
      plugin: makePlugin({ installedVersion: "1.2.0", version: "1.4.0" }),
      busyKey: `upgrade:${ONLINE_DEVICE.device_id}:gemini-cli`,
      selectedRunner: ONLINE_DEVICE.device_id,
      isSelectedRunnerOffline: false,
      onToggle: () => {},
      onRequestUninstall: () => {},
      onRequestUpgrade: () => {},
    }),
  );
  assert.match(
    busyUpgradeMarkup,
    /<button type="button" class="primary" disabled="">升级中…<\/button>/,
  );

  const upToDateMarkup = renderToStaticMarkup(
    createElement(InstalledPluginCard, {
      plugin: makePlugin({ installedVersion: "1.4.0", version: "1.4.0" }),
      busyKey: null,
      selectedRunner: ONLINE_DEVICE.device_id,
      isSelectedRunnerOffline: false,
      onToggle: () => {},
      onRequestUninstall: () => {},
      onRequestUpgrade: () => {},
    }),
  );
  assert.doesNotMatch(upToDateMarkup, /可升级至/);
  assert.doesNotMatch(upToDateMarkup, />升级<\/button>/);
});

test("getPluginBadgeState returns distinct tones and Chinese labels for running, idle, ready, downloading, disabled, and error with matching CSS rules", () => {
  const states = [
    getPluginBadgeState({
      enabled: true,
      runtimeStatus: "running",
      available: true,
    }),
    getPluginBadgeState({
      enabled: true,
      runtimeStatus: "idle",
      available: true,
    }),
    getPluginBadgeState({
      enabled: true,
      runtimeStatus: "ready",
      available: true,
    }),
    getPluginBadgeState({
      enabled: true,
      runtimeStatus: "downloading",
      available: true,
    }),
    getPluginBadgeState({
      enabled: false,
      runtimeStatus: "disabled",
      available: true,
    }),
    getPluginBadgeState({
      enabled: true,
      runtimeStatus: "error",
      available: true,
      error: "boom",
    }),
  ];

  const tones = new Set(states.map((s) => s.tone));
  const labels = new Set(states.map((s) => s.label));
  assert.equal(tones.size, 6, "all 6 badge tones must be distinct");
  assert.equal(labels.size, 6, "all 6 badge labels must be distinct");

  assert.deepEqual(states[0], { tone: "running", label: "运行中" });
  assert.deepEqual(states[1], { tone: "idle", label: "空闲 · 已启用" });
  assert.deepEqual(states[2], { tone: "ready", label: "就绪 · 已启用" });
  assert.deepEqual(states[3], { tone: "downloading", label: "下载校验中…" });
  assert.deepEqual(states[4], { tone: "disabled", label: "已停用" });
  assert.deepEqual(states[5], { tone: "error", label: "已启用 · 异常" });

  const css = fs.readFileSync(
    path.join(WEB_SRC_DIR, "styles/settings-sections.css"),
    "utf8",
  );
  for (const tone of [
    "running",
    "idle",
    "ready",
    "downloading",
    "disabled",
    "error",
  ]) {
    assert.match(
      css,
      new RegExp(
        `\\.settings-plugin-badge\\.${tone}(?:,\\s*\\.settings-plugin-badge\\.neutral)?\\s*\\{`,
      ),
      `missing CSS rule for .settings-plugin-badge.${tone}`,
    );
  }
});

test("sendPluginAction returns parsed payload on HTTP 400 with ok:false and plugins array while throwing ApiError for other errors", async () => {
  const originalFetch = globalThis.fetch;
  try {
    const failedPlugin = makePlugin({
      installed: false,
      runtimeStatus: "error",
      error: "download_http_status:502:https://example.test/plugin.js",
    });

    // 1. HTTP 400 with { ok: false, plugins: [...] } returns payload
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          ok: false,
          runner: "dev_online_01",
          registry_url: DEFAULT_PLUGIN_REGISTRY_URL,
          plugins: [failedPlugin],
          error: "download_http_status:502:https://example.test/plugin.js",
        }),
        { status: 400, headers: { "content-type": "application/json" } },
      )) as typeof fetch;

    const result = await sendPluginAction(
      SAMPLE_CONFIG,
      SAMPLE_IDENTITY,
      "dev_online_01",
      { action: "install", plugin_id: "gemini-cli" },
    );
    assert.equal(result.ok, false);
    assert.equal(result.runner, "dev_online_01");
    assert.equal(result.plugins.length, 1);
    assert.equal(result.plugins[0]!.id, "gemini-cli");
    assert.equal(
      result.error,
      "download_http_status:502:https://example.test/plugin.js",
    );

    // 2. HTTP 400 without plugins array still throws ApiError
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ error: "invalid_body" }), {
        status: 400,
        headers: { "content-type": "application/json" },
      })) as typeof fetch;
    await assert.rejects(
      () =>
        sendPluginAction(SAMPLE_CONFIG, SAMPLE_IDENTITY, "dev_online_01", {
          action: "install",
          plugin_id: "gemini-cli",
        }),
      (err: unknown) =>
        err instanceof ApiError &&
        err.status === 400 &&
        err.code === "invalid_body",
    );

    // 3. HTTP 400 with non-JSON body still throws ApiError
    globalThis.fetch = (async () =>
      new Response("bad request", { status: 400 })) as typeof fetch;
    await assert.rejects(
      () =>
        sendPluginAction(SAMPLE_CONFIG, SAMPLE_IDENTITY, "dev_online_01", {
          action: "install",
          plugin_id: "gemini-cli",
        }),
      (err: unknown) =>
        err instanceof ApiError &&
        err.status === 400 &&
        err.code === "http_error",
    );

    // 4. HTTP 500 still throws ApiError
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ error: "internal_error" }), {
        status: 500,
        headers: { "content-type": "application/json" },
      })) as typeof fetch;
    await assert.rejects(
      () =>
        sendPluginAction(SAMPLE_CONFIG, SAMPLE_IDENTITY, "dev_online_01", {
          action: "install",
          plugin_id: "gemini-cli",
        }),
      (err: unknown) =>
        err instanceof ApiError &&
        err.status === 500 &&
        err.code === "internal_error",
    );

    // 5. Network failure throws ApiError(0, "network_error")
    globalThis.fetch = (async () => {
      throw new TypeError("fetch failed");
    }) as typeof fetch;
    await assert.rejects(
      () =>
        sendPluginAction(SAMPLE_CONFIG, SAMPLE_IDENTITY, "dev_online_01", {
          action: "install",
          plugin_id: "gemini-cli",
        }),
      (err: unknown) =>
        err instanceof ApiError &&
        err.status === 0 &&
        err.code === "network_error",
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("reconcileRemotePluginsResponse reconciles post-failure snapshots and cards render translated error with targeted retry", () => {
  const prev: RemotePluginsResponse = {
    plugins: [makePlugin({ id: "gemini-cli", runtimeStatus: "downloading" })],
    runners: [
      {
        runner: "dev_online_01",
        updated_at: "2026-01-01T00:00:00.000Z",
        plugins: [
          makePlugin({ id: "gemini-cli", runtimeStatus: "downloading" }),
        ],
      },
    ],
  };
  const reconciled = reconcileRemotePluginsResponse(prev, "dev_online_01", {
    registry_url: "https://plugins.example.test/registry.json",
    plugins: [
      makePlugin({
        id: "gemini-cli",
        runtimeStatus: "idle",
        installedVersion: "1.2.0",
        version: "1.4.0",
      }),
    ],
  });
  assert.equal(
    reconciled.runners[0]!.registry_url,
    "https://plugins.example.test/registry.json",
  );
  assert.equal(reconciled.runners[0]!.plugins[0]!.runtimeStatus, "idle");
  assert.equal(reconciled.plugins[0]!.runtimeStatus, "idle");

  assert.equal(
    translatePluginActionError("untrusted_remote_registry_origin"),
    "插件来源地址不受信任，已阻止下载。",
  );
  assert.equal(
    translatePluginActionError("untrusted_local_source_url"),
    "当前安全策略默认禁止从本机目录直接安装插件；如需本地开发调试，请先设置 AGENTHUB_ALLOW_INSECURE_PLUGIN_REGISTRY=1。",
  );
  assert.equal(
    translatePluginActionError(
      "download_http_status:502:https://example.test/a.js",
    ),
    "下载插件文件失败，请检查网络连接或仓库地址后重试。",
  );
  assert.equal(
    translatePluginActionError("sha256_mismatch:index.js"),
    "插件文件校验失败（摘要不匹配），已中止安装。",
  );
  assert.equal(
    translatePluginActionError("runner_offline"),
    "目标电脑当前离线，请上线后重试。",
  );
  assert.match(
    translatePluginActionError("custom_weird_error"),
    /custom_weird_error/,
  );

  const failure: PluginActionFailure = {
    pluginId: "gemini-cli",
    message: translatePluginActionError("download_failed:timeout"),
    request: { action: "install", plugin_id: "gemini-cli" },
    okMessage: "升级成功",
    busyKey: "upgrade:dev_online_01:gemini-cli",
  };

  const installedFailureMarkup = renderToStaticMarkup(
    createElement(InstalledPluginCard, {
      plugin: makePlugin({ installedVersion: "1.2.0", version: "1.4.0" }),
      busyKey: null,
      selectedRunner: "dev_online_01",
      isSelectedRunnerOffline: false,
      onToggle: () => {},
      onRequestUninstall: () => {},
      onRequestUpgrade: () => {},
      actionFailure: failure,
      onRetryFailure: () => {},
    }),
  );
  assert.match(
    installedFailureMarkup,
    /class="settings-plugin-inline-error" role="alert"/,
  );
  assert.match(
    installedFailureMarkup,
    /下载插件文件失败，请检查网络连接或仓库地址后重试。/,
  );
  assert.match(
    installedFailureMarkup,
    /<button type="button" class="secondary">重试<\/button>/,
  );

  const catalogFailureMarkup = renderToStaticMarkup(
    createElement(CatalogPluginCard, {
      plugin: makePlugin({ installed: false }),
      busyKey: failure.busyKey,
      selectedRunner: "dev_online_01",
      isSelectedRunnerOffline: false,
      actionFailure: failure,
      onRequestInstall: () => {},
      onRetryFailure: () => {},
    }),
  );
  assert.match(
    catalogFailureMarkup,
    /class="settings-plugin-inline-error" role="alert"/,
  );
  assert.match(
    catalogFailureMarkup,
    /<button type="button" class="secondary" disabled="">重试中…<\/button>/,
  );
});

test("resolvePluginFailureRetry re-opens confirmation against current reconciled card when catalog changes after failure", () => {
  // 1. Install v2.0.0 fails and reconciled snapshot updates the same plugin ID to v3.0.0 with new origin
  const prevCatalog: RemotePluginsResponse = {
    plugins: [makePlugin({ installed: false, version: "2.0.0" })],
    runners: [
      {
        runner: ONLINE_DEVICE.device_id,
        registry_url: DEFAULT_PLUGIN_REGISTRY_URL,
        updated_at: "2026-01-01T00:00:00.000Z",
        plugins: [makePlugin({ installed: false, version: "2.0.0" })],
      },
    ],
  };
  const v3CatalogPlugin = makePlugin({
    installed: false,
    version: "3.0.0",
    sourceUrl: "https://mirror.example.test/gemini-cli-3.0.0.tar.gz",
  });
  const reconciledAfterInstallFail = reconcileRemotePluginsResponse(
    prevCatalog,
    ONLINE_DEVICE.device_id,
    {
      registry_url: "https://mirror.example.test/registry.json",
      plugins: [v3CatalogPlugin],
    },
  );
  const currentCatalogCard = reconciledAfterInstallFail.runners[0]!.plugins[0]!;
  const installFailure: PluginActionFailure = {
    pluginId: "gemini-cli",
    message: translatePluginActionError("download_failed:timeout"),
    request: { action: "install", plugin_id: "gemini-cli" },
    okMessage: "已在 Workstation 上安装并启用插件 Gemini CLI（v2.0.0）。",
    busyKey: `install:${ONLINE_DEVICE.device_id}:gemini-cli`,
  };
  const installRetryPlan = resolvePluginFailureRetry(
    installFailure,
    currentCatalogCard,
  );
  assert.equal(installRetryPlan.kind, "confirm-install");
  assert.equal(installRetryPlan.mode, "install");
  assert.equal(installRetryPlan.plugin.version, "3.0.0");

  const reconfirmedInstall = createPendingPluginInstall(
    ONLINE_DEVICE.device_id,
    installRetryPlan.plugin,
    installRetryPlan.mode,
    reconciledAfterInstallFail.runners[0]!.registry_url,
    [ONLINE_DEVICE],
  );
  assert.ok(reconfirmedInstall);
  assert.equal(reconfirmedInstall.targetVersion, "3.0.0");
  const reconfirmInstallCopy = getPluginInstallConfirmCopy(
    reconfirmedInstall,
    false,
  );
  assert.match(reconfirmInstallCopy.description, /v3\.0\.0/);
  assert.doesNotMatch(reconfirmInstallCopy.description, /v2\.0\.0/);
  assert.match(
    reconfirmInstallCopy.description,
    /自定义仓库（https:\/\/mirror\.example\.test\/registry\.json）/,
  );

  // 2. Upgrade v1.2.0 -> v2.0.0 fails and reconciled snapshot updates catalog to v3.0.0
  const v3UpgradablePlugin = makePlugin({
    installed: true,
    installedVersion: "1.2.0",
    version: "3.0.0",
  });
  const upgradeFailure: PluginActionFailure = {
    pluginId: "gemini-cli",
    message: translatePluginActionError("download_failed:timeout"),
    request: { action: "install", plugin_id: "gemini-cli" },
    okMessage: "已在 Workstation 上将插件 Gemini CLI 升级至 v2.0.0。",
    busyKey: `upgrade:${ONLINE_DEVICE.device_id}:gemini-cli`,
  };
  const upgradeRetryPlan = resolvePluginFailureRetry(
    upgradeFailure,
    v3UpgradablePlugin,
  );
  assert.equal(upgradeRetryPlan.kind, "confirm-install");
  assert.equal(upgradeRetryPlan.mode, "upgrade");
  const reconfirmedUpgrade = createPendingPluginInstall(
    ONLINE_DEVICE.device_id,
    upgradeRetryPlan.plugin,
    upgradeRetryPlan.mode,
    DEFAULT_PLUGIN_REGISTRY_URL,
    [ONLINE_DEVICE],
  );
  assert.ok(reconfirmedUpgrade);
  assert.match(
    getPluginInstallConfirmCopy(reconfirmedUpgrade, false).description,
    /v1\.2\.0 -> v3\.0\.0/,
  );

  // 3. Upgrade fails and reconciled catalog downgrades below installedVersion -> stale (no install/upgrade)
  const downgradedPlugin = makePlugin({
    installed: true,
    installedVersion: "2.0.0",
    version: "1.9.0",
  });
  const staleUpgradePlan = resolvePluginFailureRetry(
    upgradeFailure,
    downgradedPlugin,
  );
  assert.equal(staleUpgradePlan.kind, "stale");

  // 4. Install fails and plugin is removed from catalog -> stale
  assert.equal(
    resolvePluginFailureRetry(installFailure, undefined).kind,
    "stale",
  );

  // 5. Uninstall fails -> re-confirms if still installed, stale if already removed
  const uninstallFailure: PluginActionFailure = {
    pluginId: "gemini-cli",
    message: translatePluginActionError("remove_plugin_dir"),
    request: { action: "uninstall", plugin_id: "gemini-cli" },
    okMessage: "已卸载",
    busyKey: `uninstall:${ONLINE_DEVICE.device_id}:gemini-cli`,
  };
  assert.equal(
    resolvePluginFailureRetry(uninstallFailure, v3UpgradablePlugin).kind,
    "confirm-uninstall",
  );
  assert.equal(
    resolvePluginFailureRetry(uninstallFailure, v3CatalogPlugin).kind,
    "stale",
  );

  // 6. Toggle fails -> direct run-action retry
  const toggleFailure: PluginActionFailure = {
    pluginId: "gemini-cli",
    message: translatePluginActionError("runner_offline"),
    request: { action: "toggle", plugin_id: "gemini-cli", enabled: false },
    okMessage: "已停用",
    busyKey: "toggle:gemini-cli",
  };
  const togglePlan = resolvePluginFailureRetry(
    toggleFailure,
    v3UpgradablePlugin,
  );
  assert.equal(togglePlan.kind, "run-action");
  assert.equal(togglePlan.failure, toggleFailure);

  // 7. omitPluginFailure removes stale failure key without mutating original map
  const key = `${ONLINE_DEVICE.device_id}:gemini-cli`;
  const failures = { [key]: installFailure };
  assert.equal(omitPluginFailure(failures, "missing"), failures);
  const cleared = omitPluginFailure(failures, key);
  assert.equal(key in cleared, false);
  assert.equal(key in failures, true);
});

test("upgrading a disabled plugin preserves disabled intent in confirm copy, request payload, receipt, and reconciled card", async () => {
  const disabledV1 = makePlugin({
    installed: true,
    enabled: false,
    runtimeStatus: "disabled",
    installedVersion: "1.0.0",
    version: "2.0.0",
  });
  assert.equal(hasPluginUpgradeAvailable(disabledV1), true);

  const pending = createPendingPluginInstall(
    ONLINE_DEVICE.device_id,
    disabledV1,
    "upgrade",
    DEFAULT_PLUGIN_REGISTRY_URL,
    [ONLINE_DEVICE],
  );
  assert.ok(pending);
  assert.equal(pending.enabled, false);

  const copy = getPluginInstallConfirmCopy(pending, false);
  assert.match(copy.description, /v1\.0\.0 -> v2\.0\.0/);
  assert.match(copy.description, /升级后将保持停用状态/);

  // Flipping enabled state while confirmation is open invalidates the pending upgrade
  assert.equal(
    isPendingPluginInstallValid(pending, {
      selectedRunner: ONLINE_DEVICE.device_id,
      runnerIds: [ONLINE_DEVICE.device_id],
      activeDevices: [ONLINE_DEVICE],
      plugins: [disabledV1],
      registryUrl: DEFAULT_PLUGIN_REGISTRY_URL,
    }),
    true,
  );
  assert.equal(
    isPendingPluginInstallValid(pending, {
      selectedRunner: ONLINE_DEVICE.device_id,
      runnerIds: [ONLINE_DEVICE.device_id],
      activeDevices: [ONLINE_DEVICE],
      plugins: [{ ...disabledV1, enabled: true }],
      registryUrl: DEFAULT_PLUGIN_REGISTRY_URL,
    }),
    false,
  );

  // Action request explicitly sends enabled: false and receipt reflects disabled preservation
  const req = buildPluginInstallActionRequest(pending);
  assert.deepEqual(req, {
    action: "install",
    plugin_id: "gemini-cli",
    enabled: false,
  });
  assert.match(
    getPluginInstallSuccessMessage(pending),
    /升级至 v2\.0\.0（仍保持停用）/,
  );

  // End-to-end sendPluginAction + reconciliation keeps the upgraded plugin disabled in UI
  const originalFetch = globalThis.fetch;
  let capturedBody: Record<string, unknown> | undefined;
  try {
    const upgradedDisabled = makePlugin({
      installed: true,
      enabled: false,
      runtimeStatus: "disabled",
      installedVersion: "2.0.0",
      version: "2.0.0",
    });
    globalThis.fetch = (async (_input: unknown, init?: RequestInit) => {
      capturedBody = JSON.parse(String(init?.body ?? "{}")) as Record<
        string,
        unknown
      >;
      return new Response(
        JSON.stringify({
          ok: true,
          runner: ONLINE_DEVICE.device_id,
          registry_url: DEFAULT_PLUGIN_REGISTRY_URL,
          plugins: [upgradedDisabled],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }) as typeof fetch;

    const res = await sendPluginAction(
      SAMPLE_CONFIG,
      SAMPLE_IDENTITY,
      ONLINE_DEVICE.device_id,
      req,
    );
    assert.equal(capturedBody?.action, "install");
    assert.equal(capturedBody?.plugin_id, "gemini-cli");
    assert.equal(capturedBody?.enabled, false);
    assert.equal(res.ok, true);

    const prev: RemotePluginsResponse = {
      plugins: [disabledV1],
      runners: [
        {
          runner: ONLINE_DEVICE.device_id,
          registry_url: DEFAULT_PLUGIN_REGISTRY_URL,
          updated_at: "2026-01-01T00:00:00.000Z",
          plugins: [disabledV1],
        },
      ],
    };
    const reconciled = reconcileRemotePluginsResponse(
      prev,
      ONLINE_DEVICE.device_id,
      res,
    );
    const afterCardPlugin = reconciled.runners[0]!.plugins[0]!;
    assert.equal(afterCardPlugin.installedVersion, "2.0.0");
    assert.equal(afterCardPlugin.enabled, false);
    assert.equal(afterCardPlugin.runtimeStatus, "disabled");
    assert.equal(hasPluginUpgradeAvailable(afterCardPlugin), false);
    assert.deepEqual(getPluginBadgeState(afterCardPlugin), {
      tone: "disabled",
      label: "已停用",
    });

    const cardMarkup = renderToStaticMarkup(
      createElement(InstalledPluginCard, {
        plugin: afterCardPlugin,
        busyKey: null,
        selectedRunner: ONLINE_DEVICE.device_id,
        isSelectedRunnerOffline: false,
        onToggle: () => {},
        onRequestUninstall: () => {},
        onRequestUpgrade: () => {},
      }),
    );
    assert.match(cardMarkup, /v2\.0\.0/);
    assert.match(cardMarkup, />已停用</);
    assert.match(cardMarkup, />启用<\/button>/);
    assert.doesNotMatch(cardMarkup, />升级<\/button>/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("translatePluginActionError translates A2 version, probe, rollback and A3 security, limit, install errors without leaking raw prefixes or Runner jargon", () => {
  // Compound rollback errors must take precedence over primary error prefixes
  const rollbackCases = [
    "plugin_probe_failed:demo: timeout; rollback_restore_backup: permission denied",
    "plugin_probe_failed:demo: exit 1 ; rollback_move_failed_dir: resource busy",
    "save_state_failed: io error; rollback_restore_backup: eacces",
    "rollback_move_failed_dir: sharing violation",
    "rollback_restore_backup: backup missing",
  ];
  for (const raw of rollbackCases) {
    const translated = translatePluginActionError(raw);
    assert.match(translated, /自动回滚/);
    assert.match(translated, /目标电脑/);
    assert.doesNotMatch(
      translated,
      /rollback_|plugin_probe_failed|save_state_failed/i,
    );
    assert.doesNotMatch(translated, /runner/i);
  }

  // A2 version errors with and without extracted version numbers
  const versionFull = translatePluginActionError(
    "runner_version_too_old: requires >= 2.9.0, current 2.8.80",
  );
  assert.match(versionFull, /当前 v2\.8\.80/);
  assert.match(versionFull, /v2\.9\.0/);
  assert.match(versionFull, /升级客户端/);
  assert.doesNotMatch(versionFull, /runner_version_too_old|runner/i);

  const versionWithVPrefix = translatePluginActionError(
    "runner_version_too_old: requires >= v3.0.0-rc.1, current v2.9.1",
  );
  assert.match(versionWithVPrefix, /当前 v2\.9\.1/);
  assert.match(versionWithVPrefix, /v3\.0\.0-rc\.1/);
  assert.doesNotMatch(versionWithVPrefix, /vv|runner/i);

  const versionRequiredOnly = translatePluginActionError(
    "runner_version_too_old: requires >= 2.9.0",
  );
  assert.match(versionRequiredOnly, /v2\.9\.0/);
  assert.match(versionRequiredOnly, /升级客户端/);
  assert.doesNotMatch(versionRequiredOnly, /runner/i);

  const versionBare = translatePluginActionError("runner_version_too_old");
  assert.match(versionBare, /客户端版本过低/);
  assert.match(versionBare, /升级客户端/);
  assert.doesNotMatch(versionBare, /runner/i);

  // Remaining A2 and A3 prefix rules
  const a2AndA3Cases: Array<{
    prefix: string;
    raw: string;
    expectedPattern: RegExp;
  }> = [
    {
      prefix: "invalid_min_runner_version",
      raw: "invalid_min_runner_version:not-a-semver",
      expectedPattern: /最低客户端版本格式无效/,
    },
    {
      prefix: "invalid_runner_version",
      raw: "invalid_runner_version:dev-build",
      expectedPattern: /客户端版本号/,
    },
    {
      prefix: "plugin_probe_failed",
      raw: "plugin_probe_failed:demo: rpc timeout",
      expectedPattern: /健康检查未通过/,
    },
    {
      prefix: "plugin_start_failed",
      raw: "plugin_start_failed:demo: ENOENT",
      expectedPattern: /进程启动失败/,
    },
    {
      prefix: "plugin_too_many_files",
      raw: "plugin_too_many_files:256",
      expectedPattern: /文件数量超出安全限制/,
    },
    {
      prefix: "plugin_not_installed",
      raw: "plugin_not_installed:demo",
      expectedPattern: /尚未在目标电脑上安装/,
    },
    {
      prefix: "forbidden_private_plugin_host",
      raw: "forbidden_private_plugin_host",
      expectedPattern: /本机或内网地址/,
    },
    {
      prefix: "forbidden_private_plugin_ip",
      raw: "forbidden_private_plugin_ip",
      expectedPattern: /本机或内网地址/,
    },
    {
      prefix: "remote_url_credentials_forbidden",
      raw: "remote_url_credentials_forbidden",
      expectedPattern: /用户名或密码凭据/,
    },
    {
      prefix: "insecure_plugin_url_scheme",
      raw: "insecure_plugin_url_scheme:http",
      expectedPattern: /HTTPS/,
    },
    {
      prefix: "unsupported_plugin_url_scheme",
      raw: "unsupported_plugin_url_scheme:ftp",
      expectedPattern: /不支持的协议/,
    },
    {
      prefix: "remote_url_missing_host",
      raw: "remote_url_missing_host",
      expectedPattern: /缺少有效的主机名/,
    },
    {
      prefix: "unresolvable_plugin_host",
      raw: "unresolvable_plugin_host",
      expectedPattern: /无法解析/,
    },
    {
      prefix: "forbidden_runtime_command",
      raw: "forbidden_runtime_command:bash",
      expectedPattern: /运行命令被安全策略禁止/,
    },
    {
      prefix: "forbidden_node_runtime_arg",
      raw: "forbidden_node_runtime_arg:--eval",
      expectedPattern: /受限的 Node 运行参数/,
    },
    {
      prefix: "forbidden_plugin_env_key",
      raw: "forbidden_plugin_env_key:NODE_OPTIONS",
      expectedPattern: /受限的环境变量/,
    },
    {
      prefix: "missing_runtime_command",
      raw: "missing_runtime_command",
      expectedPattern: /缺少有效的启动命令/,
    },
    {
      prefix: "missing_node_entrypoint",
      raw: "missing_node_entrypoint",
      expectedPattern: /缺少启动入口文件/,
    },
    {
      prefix: "missing_plugin_entrypoint",
      raw: "missing_plugin_entrypoint:adapter/entry.js",
      expectedPattern: /缺少启动入口文件/,
    },
    {
      prefix: "invalid_node_entrypoint",
      raw: "invalid_node_entrypoint:index.py",
      expectedPattern: /Node 入口文件配置无效/,
    },
    {
      prefix: "unsafe_plugin_entrypoint_symlink",
      raw: "unsafe_plugin_entrypoint_symlink:index.js",
      expectedPattern: /入口文件路径不安全/,
    },
    {
      prefix: "unsafe_plugin_entrypoint_escape",
      raw: "unsafe_plugin_entrypoint_escape:../escape.js",
      expectedPattern: /入口文件路径不安全/,
    },
    {
      prefix: "unsafe_plugin_file_path",
      raw: "unsafe_plugin_file_path:/etc/passwd",
      expectedPattern: /不安全的文件路径/,
    },
    {
      prefix: "unsafe_plugin_file_segment",
      raw: "unsafe_plugin_file_segment:../secret.js",
      expectedPattern: /不安全的文件路径/,
    },
  ];

  for (const { prefix, raw, expectedPattern } of a2AndA3Cases) {
    const translated = translatePluginActionError(raw);
    assert.match(
      translated,
      expectedPattern,
      `unexpected translation for ${raw}`,
    );
    assert.ok(
      !translated.includes(prefix),
      `raw prefix ${prefix} leaked into "${translated}"`,
    );
    assert.ok(
      !translated.startsWith("操作失败："),
      `${raw} fell through to raw fallback: "${translated}"`,
    );
    assert.doesNotMatch(
      translated,
      /runner/i,
      `Runner jargon leaked into "${translated}" for ${raw}`,
    );
  }

  // Unknown custom errors still fall through cleanly
  assert.equal(
    translatePluginActionError("custom_unknown_error:42"),
    "操作失败：custom_unknown_error:42",
  );
});

test("getPluginCapabilityLabels matches getPluginCapabilityChips strictly and falls back to 未声明额外能力", () => {
  const cases = [
    {
      label: "tool with partial capabilities ({ discover: true })",
      capabilities: { discover: true },
      expected: ["发现会话"],
    },
    {
      label: "gateway with empty capabilities object ({})",
      capabilities: {},
      expected: [],
    },
    {
      label: "gateway with all false capabilities",
      capabilities: {
        discover: false,
        launch: false,
        resume: false,
        models: false,
        history: false,
        approvals: false,
      },
      expected: [],
    },
    {
      label: "gateway with only models enabled",
      capabilities: {
        discover: false,
        launch: false,
        resume: false,
        models: true,
        history: false,
        approvals: false,
      },
      expected: ["模型列表"],
    },
    {
      label: "legacy agent default capabilities (approvals false)",
      capabilities: {
        discover: true,
        launch: true,
        resume: true,
        models: true,
        history: true,
        approvals: false,
      },
      expected: ["发现会话", "远程启动", "恢复会话", "模型列表", "历史消息"],
    },
  ];

  for (const tc of cases) {
    assert.deepEqual(
      getPluginCapabilityLabels(tc.capabilities),
      tc.expected,
      tc.label,
    );
    assert.deepEqual(
      getPluginCapabilityLabels(tc.capabilities),
      getPluginCapabilityChips({ capabilities: tc.capabilities }),
      `${tc.label} must match card chips`,
    );
  }
  assert.deepEqual(getPluginCapabilityLabels(undefined), []);
  assert.deepEqual(getPluginCapabilityChips({ capabilities: undefined }), []);

  // Tool plugin with partial capabilities shows only declared true capability
  const partialTool = makePlugin({
    id: "usage-tool",
    name: "usage-tool",
    displayName: "Usage Tool",
    category: "tool",
    installed: false,
    capabilities: { discover: true } as NonNullable<
      AgentPlugin["capabilities"]
    >,
  });
  const pendingPartialTool = createPendingPluginInstall(
    ONLINE_DEVICE.device_id,
    partialTool,
    "install",
    "",
    [ONLINE_DEVICE],
  );
  assert.ok(pendingPartialTool);
  assert.deepEqual(pendingPartialTool.capabilities, ["发现会话"]);
  assert.deepEqual(
    pendingPartialTool.capabilities,
    getPluginCapabilityChips(partialTool),
  );
  const partialToolCopy = getPluginInstallConfirmCopy(
    pendingPartialTool,
    false,
  );
  assert.match(partialToolCopy.description, /声明能力：发现会话。/);
  assert.doesNotMatch(
    partialToolCopy.description,
    /远程启动|恢复会话|模型列表|历史消息|审批交互/,
  );

  // Gateway plugin with all-false or omitted capabilities displays 未声明额外能力
  for (const capabilities of [
    undefined,
    {
      discover: false,
      launch: false,
      resume: false,
      models: false,
      history: false,
      approvals: false,
    },
  ]) {
    const gatewayPlugin = makePlugin({
      id: "relay-gateway",
      name: "relay-gateway",
      displayName: "Relay Gateway",
      category: "gateway",
      installed: false,
      ...(capabilities ? { capabilities } : {}),
    });
    if (!capabilities) {
      delete gatewayPlugin.capabilities;
    }
    const pendingGateway = createPendingPluginInstall(
      ONLINE_DEVICE.device_id,
      gatewayPlugin,
      "install",
      "",
      [ONLINE_DEVICE],
    );
    assert.ok(pendingGateway);
    assert.deepEqual(pendingGateway.capabilities, []);
    assert.deepEqual(
      pendingGateway.capabilities,
      getPluginCapabilityChips(gatewayPlugin),
    );
    const gatewayCopy = getPluginInstallConfirmCopy(pendingGateway, false);
    assert.match(gatewayCopy.description, /声明能力：未声明额外能力。/);
  }

  // Legacy agent plugin with 5 default capabilities does not add approvals
  const legacyAgent = makePlugin({
    id: "legacy-agent",
    name: "legacy-agent",
    displayName: "Legacy Agent",
    category: "agent",
    installed: false,
    capabilities: {
      discover: true,
      launch: true,
      resume: true,
      models: true,
      history: true,
      approvals: false,
    },
  });
  const pendingAgent = createPendingPluginInstall(
    ONLINE_DEVICE.device_id,
    legacyAgent,
    "install",
    "",
    [ONLINE_DEVICE],
  );
  assert.ok(pendingAgent);
  assert.deepEqual(
    pendingAgent.capabilities,
    getPluginCapabilityChips(legacyAgent),
  );
  const agentCopy = getPluginInstallConfirmCopy(pendingAgent, false);
  assert.match(
    agentCopy.description,
    /声明能力：发现会话、远程启动、恢复会话、模型列表、历史消息。/,
  );
  assert.doesNotMatch(agentCopy.description, /审批交互/);
});

test("sendPluginAction validates HTTP 200 receipts strictly for ok boolean, plugins array, and non-JSON payloads", async () => {
  const originalFetch = globalThis.fetch;
  try {
    const installedPlugin = makePlugin({ installed: true, enabled: true });

    // 1. Valid HTTP 200 with ok: true and plugins array returns normalized receipt
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          ok: true,
          registry_url: DEFAULT_PLUGIN_REGISTRY_URL,
          plugins: [installedPlugin],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      )) as typeof fetch;

    const okResult = await sendPluginAction(
      SAMPLE_CONFIG,
      SAMPLE_IDENTITY,
      "dev_online_01",
      { action: "install", plugin_id: "gemini-cli" },
    );
    assert.equal(okResult.ok, true);
    assert.equal(okResult.runner, "dev_online_01");
    assert.equal(okResult.registry_url, DEFAULT_PLUGIN_REGISTRY_URL);
    assert.equal(okResult.plugins.length, 1);

    // 2. HTTP 200 missing ok throws ApiError(500, "invalid_response")
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({ runner: "dev_online_01", plugins: [installedPlugin] }),
        { status: 200, headers: { "content-type": "application/json" } },
      )) as typeof fetch;
    await assert.rejects(
      () =>
        sendPluginAction(SAMPLE_CONFIG, SAMPLE_IDENTITY, "dev_online_01", {
          action: "install",
          plugin_id: "gemini-cli",
        }),
      (err: unknown) =>
        err instanceof ApiError &&
        err.status === 500 &&
        err.code === "invalid_response",
    );

    // 3. HTTP 200 with non-boolean ok throws ApiError(500, "invalid_response")
    for (const badOk of ["true", 1, null]) {
      globalThis.fetch = (async () =>
        new Response(
          JSON.stringify({ ok: badOk, plugins: [installedPlugin] }),
          {
            status: 200,
            headers: { "content-type": "application/json" },
          },
        )) as typeof fetch;
      await assert.rejects(
        () =>
          sendPluginAction(SAMPLE_CONFIG, SAMPLE_IDENTITY, "dev_online_01", {
            action: "install",
            plugin_id: "gemini-cli",
          }),
        (err: unknown) =>
          err instanceof ApiError &&
          err.status === 500 &&
          err.code === "invalid_response",
      );
    }

    // 4. HTTP 200 with ok: true but missing plugins array throws ApiError(500, "invalid_response")
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ ok: true, runner: "dev_online_01" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      })) as typeof fetch;
    await assert.rejects(
      () =>
        sendPluginAction(SAMPLE_CONFIG, SAMPLE_IDENTITY, "dev_online_01", {
          action: "install",
          plugin_id: "gemini-cli",
        }),
      (err: unknown) =>
        err instanceof ApiError &&
        err.status === 500 &&
        err.code === "invalid_response",
    );

    // 5. HTTP 200 with non-JSON body throws ApiError(500, "invalid_response")
    globalThis.fetch = (async () =>
      new Response("<html>ok</html>", { status: 200 })) as typeof fetch;
    await assert.rejects(
      () =>
        sendPluginAction(SAMPLE_CONFIG, SAMPLE_IDENTITY, "dev_online_01", {
          action: "install",
          plugin_id: "gemini-cli",
        }),
      (err: unknown) =>
        err instanceof ApiError &&
        err.status === 500 &&
        err.code === "invalid_response",
    );

    // 6. HTTP 200 with ok: false and plugins array returns normalized failure receipt
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          ok: false,
          plugins: [installedPlugin],
          error: "download_failed:timeout",
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      )) as typeof fetch;
    const failedWithPlugins = await sendPluginAction(
      SAMPLE_CONFIG,
      SAMPLE_IDENTITY,
      "dev_online_01",
      { action: "install", plugin_id: "gemini-cli" },
    );
    assert.equal(failedWithPlugins.ok, false);
    assert.equal(failedWithPlugins.runner, "dev_online_01");
    assert.equal(failedWithPlugins.plugins.length, 1);
    assert.equal(failedWithPlugins.error, "download_failed:timeout");

    // 7. HTTP 200 with ok: false and no plugins array throws ApiError(400, code || "invalid_response")
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({ ok: false, error: "unsupported_plugin_action" }),
        { status: 200, headers: { "content-type": "application/json" } },
      )) as typeof fetch;
    await assert.rejects(
      () =>
        sendPluginAction(SAMPLE_CONFIG, SAMPLE_IDENTITY, "dev_online_01", {
          action: "install",
          plugin_id: "gemini-cli",
        }),
      (err: unknown) =>
        err instanceof ApiError &&
        err.status === 400 &&
        err.code === "unsupported_plugin_action",
    );

    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ ok: false, error: "   " }), {
        status: 200,
        headers: { "content-type": "application/json" },
      })) as typeof fetch;
    await assert.rejects(
      () =>
        sendPluginAction(SAMPLE_CONFIG, SAMPLE_IDENTITY, "dev_online_01", {
          action: "install",
          plugin_id: "gemini-cli",
        }),
      (err: unknown) =>
        err instanceof ApiError &&
        err.status === 400 &&
        err.code === "invalid_response",
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("resolvePluginActionErrorMessage translates known plugin ApiError codes and falls back to describeApiError for gateway errors", () => {
  assert.equal(
    resolvePluginActionErrorMessage(
      new ApiError(503, "runner_offline"),
      describeApiError,
    ),
    "目标电脑当前离线，请上线后重试。",
  );
  assert.equal(
    resolvePluginActionErrorMessage(
      new ApiError(403, "plugin_permission_denied"),
      describeApiError,
    ),
    "当前账号没有管理插件的权限。",
  );
  assert.equal(
    resolvePluginActionErrorMessage(
      new ApiError(400, "unsupported_plugin_action"),
      describeApiError,
    ),
    "目标电脑暂不支持此插件操作，请升级客户端后重试。",
  );
  assert.equal(
    resolvePluginActionErrorMessage(
      new ApiError(500, "invalid_response"),
      describeApiError,
    ),
    "网关返回了无法解析的插件操作结果，请刷新后重试。",
  );
  assert.equal(
    translatePluginActionError("invalid_response"),
    "网关返回了无法解析的插件操作结果，请刷新后重试。",
  );

  // Gateway transport, auth, and internal errors fall back to describeApiError
  assert.equal(
    resolvePluginActionErrorMessage(
      new ApiError(0, "network_error"),
      describeApiError,
    ),
    describeApiError(new ApiError(0, "network_error")),
  );
  assert.equal(
    resolvePluginActionErrorMessage(
      new ApiError(401, "authentication_required"),
      describeApiError,
    ),
    describeApiError(new ApiError(401, "authentication_required")),
  );
  assert.equal(
    resolvePluginActionErrorMessage(
      new ApiError(500, "internal_error"),
      describeApiError,
    ),
    describeApiError(new ApiError(500, "internal_error")),
  );
  assert.equal(
    resolvePluginActionErrorMessage(new Error("boom"), describeApiError),
    "未知错误",
  );
});

test("PluginSettingsSection strictly gates receipts on res.ok === true and records per-plugin failures on thrown errors", () => {
  const sectionSrc = fs.readFileSync(
    path.join(WEB_SRC_DIR, "components/PluginSettingsSection.tsx"),
    "utf8",
  );
  assert.match(sectionSrc, /if\s*\(\s*res\.ok\s*!==\s*true\s*\)/);
  assert.doesNotMatch(sectionSrc, /if\s*\(\s*res\.ok\s*===\s*false\s*\)/);
  assert.match(
    sectionSrc,
    /resolvePluginActionErrorMessage\(\s*err,\s*describeApiError\s*\)/,
  );
  assert.match(
    sectionSrc,
    /catch\s*\(\s*err\s*\)\s*\{\s*recordFailure\(\s*resolvePluginActionErrorMessage\(\s*err,\s*describeApiError\s*\)\s*\);/,
  );
});

type HookEffectSlot = {
  deps: readonly unknown[] | undefined;
  create: () => void | (() => void);
  cleanup: (() => void) | undefined;
};

function mountStatefulComponent(renderFn: () => ReactElement): {
  render: () => { element: ReactElement; markup: string };
  unmount: () => void;
} {
  const internals = (
    React as unknown as {
      __CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE?: {
        H: unknown;
      };
    }
  ).__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE;
  if (!internals) {
    throw new Error("React client internals unavailable");
  }

  const stateSlots: unknown[] = [];
  const refSlots: Array<{ current: unknown }> = [];
  const memoSlots: Array<{
    value: unknown;
    deps: readonly unknown[] | undefined;
  }> = [];
  const effectSlots: HookEffectSlot[] = [];
  let stateCursor = 0;
  let refCursor = 0;
  let memoCursor = 0;
  let effectCursor = 0;
  let initialized = false;
  const pendingEffects: number[] = [];
  let idCursor = 0;

  const depsChanged = (
    prev: readonly unknown[] | undefined,
    next: readonly unknown[] | undefined,
  ): boolean => {
    if (!prev || !next || prev.length !== next.length) return true;
    for (let i = 0; i < prev.length; i++) {
      if (!Object.is(prev[i], next[i])) return true;
    }
    return false;
  };

  const dispatcher = {
    useId() {
      return `:r${idCursor++}:`;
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

  const render = (): { element: ReactElement; markup: string } => {
    stateCursor = 0;
    refCursor = 0;
    memoCursor = 0;
    effectCursor = 0;
    idCursor = 0;
    pendingEffects.length = 0;
    const prevDispatcher = internals.H;
    internals.H = dispatcher;
    let element: ReactElement;
    try {
      element = renderFn();
    } finally {
      internals.H = prevDispatcher;
    }
    initialized = true;
    for (const idx of pendingEffects) {
      const slot = effectSlots[idx]!;
      slot.cleanup?.();
      slot.cleanup = slot.create() || undefined;
    }
    return { element, markup: renderToStaticMarkup(element) };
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

function findElementByType(
  node: ReactNode,
  targetType: unknown,
): ReactElement | undefined {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findElementByType(child, targetType);
      if (found) return found;
    }
    return undefined;
  }
  if (!React.isValidElement(node)) {
    return undefined;
  }
  if (node.type === targetType) {
    return node;
  }
  const props = node.props as { children?: ReactNode };
  return findElementByType(props.children, targetType);
}

test("resolveSectionPluginActionError falls back to section error only when latest failed plugin card is not visible on selected runner", () => {
  const failure: PluginActionFailure = {
    pluginId: "gemini-cli",
    message: "无法连接到服务，请检查网络或服务地址",
    request: { action: "toggle", plugin_id: "gemini-cli", enabled: false },
    okMessage: "已停用插件 Gemini CLI。",
    busyKey: "toggle:gemini-cli",
  };
  const pluginFailures = { "dev_online_01:gemini-cli": failure };

  // Explicit section actionError always wins
  assert.equal(
    resolveSectionPluginActionError({
      actionError: "仓库地址无效",
      selectedRunner: "dev_online_01",
      latestPluginFailure: {
        runner: "dev_online_01",
        pluginId: "gemini-cli",
      },
      pluginFailures,
      visiblePluginIds: new Set(),
    }),
    "仓库地址无效",
  );

  // Visible card suppresses duplicate section fallback
  assert.equal(
    resolveSectionPluginActionError({
      actionError: undefined,
      selectedRunner: "dev_online_01",
      latestPluginFailure: {
        runner: "dev_online_01",
        pluginId: "gemini-cli",
      },
      pluginFailures,
      visiblePluginIds: new Set(["gemini-cli"]),
    }),
    undefined,
  );

  // Filtered-out or removed card falls back to section error
  assert.equal(
    resolveSectionPluginActionError({
      actionError: undefined,
      selectedRunner: "dev_online_01",
      latestPluginFailure: {
        runner: "dev_online_01",
        pluginId: "gemini-cli",
      },
      pluginFailures,
      visiblePluginIds: new Set(["relay-gateway"]),
    }),
    failure.message,
  );

  // Different selected runner does not display previous runner's failure
  assert.equal(
    resolveSectionPluginActionError({
      actionError: undefined,
      selectedRunner: "dev_other_02",
      latestPluginFailure: {
        runner: "dev_online_01",
        pluginId: "gemini-cli",
      },
      pluginFailures,
      visiblePluginIds: new Set(),
    }),
    undefined,
  );
});

test("PluginSettingsSection falls back to section FormFieldError when a plugin action fails after search or category filters hide its card", async () => {
  const originalFetch = globalThis.fetch;
  let resolveInitialPlugins: ((res: Response) => void) | undefined;
  const rejectActionFetches: Array<(err: unknown) => void> = [];

  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input.toString();
    if (init?.method === "POST") {
      return new Promise<Response>((_resolve, reject) => {
        rejectActionFetches.push(reject);
      });
    }
    if (url.includes("/v3/remote/plugins")) {
      return new Promise<Response>((resolve) => {
        resolveInitialPlugins = resolve;
      });
    }
    return new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => {
        reject(new DOMException("Aborted", "AbortError"));
      });
    });
  }) as typeof fetch;

  const agentPlugin = makePlugin({
    id: "gemini-cli",
    name: "gemini-cli",
    displayName: "Gemini CLI",
    category: "agent",
    installed: true,
    enabled: true,
  });
  const gatewayPlugin = makePlugin({
    id: "relay-gateway",
    name: "relay-gateway",
    displayName: "Relay Gateway",
    description: "Relay gateway bridge",
    category: "gateway",
    installed: false,
    enabled: false,
    runtimeStatus: "not_installed",
  });

  const mounted = mountStatefulComponent(() =>
    PluginSettingsSection({
      config: SAMPLE_CONFIG,
      identity: SAMPLE_IDENTITY,
      devices: [ONLINE_DEVICE],
      onEnsureDevices: () => {},
    }),
  );

  try {
    mounted.render();
    assert.ok(resolveInitialPlugins);
    resolveInitialPlugins(
      new Response(
        JSON.stringify({
          plugins: [agentPlugin, gatewayPlugin],
          runners: [
            {
              runner: ONLINE_DEVICE.device_id,
              registry_url: DEFAULT_PLUGIN_REGISTRY_URL,
              updated_at: "2026-01-01T00:00:00.000Z",
              plugins: [agentPlugin, gatewayPlugin],
            },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );
    await new Promise((resolve) => setTimeout(resolve, 0));

    const loaded = mounted.render();
    const card = findElementByType(loaded.element, InstalledPluginCard);
    const toolbar = findElementByType(loaded.element, PluginCatalogToolbar);
    assert.ok(card, "expected InstalledPluginCard to be rendered");
    assert.ok(toolbar, "expected PluginCatalogToolbar to be rendered");

    // 1. Start toggle action on gemini-cli, then filter it out via search query before network failure settles
    (card.props as { onToggle: (p: AgentPlugin) => void }).onToggle(
      agentPlugin,
    );
    const rejectFirstAction = rejectActionFetches.shift();
    assert.ok(
      rejectFirstAction,
      "expected plugin action fetch to be in flight",
    );
    (toolbar.props as { onQueryChange: (next: string) => void }).onQueryChange(
      "relay",
    );
    mounted.render();

    rejectFirstAction(new TypeError("fetch failed"));
    await new Promise((resolve) => setTimeout(resolve, 0));

    const filteredOutAfterError = mounted.render();
    const expectedNetworkError = describeApiError(
      new ApiError(0, "network_error"),
    );
    assert.doesNotMatch(filteredOutAfterError.markup, /Gemini CLI/);
    assert.match(
      filteredOutAfterError.markup,
      new RegExp(
        `<p id="[^"]+" class="error-text" role="alert">${expectedNetworkError}</p>`,
      ),
    );
    assert.doesNotMatch(filteredOutAfterError.markup, /aria-invalid="true"/);

    // 2. Clearing search brings the card back with its inline error + retry button and clears duplicate section error
    const toolbarAfterFilter = findElementByType(
      filteredOutAfterError.element,
      PluginCatalogToolbar,
    );
    assert.ok(toolbarAfterFilter);
    (
      toolbarAfterFilter.props as { onQueryChange: (next: string) => void }
    ).onQueryChange("");
    const restored = mounted.render();
    assert.match(
      restored.markup,
      /class="settings-plugin-inline-error" role="alert"/,
    );
    assert.doesNotMatch(restored.markup, /class="error-text" role="alert"/);

    // 3. Filtering out via category change while a second action fails also surfaces section-level fallback
    const restoredCard = findElementByType(
      restored.element,
      InstalledPluginCard,
    );
    const restoredToolbar = findElementByType(
      restored.element,
      PluginCatalogToolbar,
    );
    assert.ok(restoredCard);
    assert.ok(restoredToolbar);
    (restoredCard.props as { onToggle: (p: AgentPlugin) => void }).onToggle(
      agentPlugin,
    );
    const rejectSecondAction = rejectActionFetches.shift();
    assert.ok(rejectSecondAction);
    (
      restoredToolbar.props as {
        onCategoryFilterChange: (
          next: "all" | "agent" | "gateway" | "tool",
        ) => void;
      }
    ).onCategoryFilterChange("gateway");
    mounted.render();

    rejectSecondAction(new TypeError("fetch failed"));
    await new Promise((resolve) => setTimeout(resolve, 0));
    const categoryHidden = mounted.render();
    assert.doesNotMatch(categoryHidden.markup, /Gemini CLI/);
    assert.match(
      categoryHidden.markup,
      new RegExp(
        `<p id="[^"]+" class="error-text" role="alert">${expectedNetworkError}</p>`,
      ),
    );
  } finally {
    mounted.unmount();
    globalThis.fetch = originalFetch;
  }
});

test("PluginSettingsSection falls back to section FormFieldError when catalog refresh removes the failing plugin card", async () => {
  const originalFetch = globalThis.fetch;
  let resolveInitialPlugins: ((res: Response) => void) | undefined;
  let resolveActionFetch: ((res: Response) => void) | undefined;

  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input.toString();
    if (init?.method === "POST") {
      return new Promise<Response>((resolve) => {
        resolveActionFetch = resolve;
      });
    }
    if (url.includes("/v3/remote/plugins")) {
      return new Promise<Response>((resolve) => {
        resolveInitialPlugins = resolve;
      });
    }
    return new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => {
        reject(new DOMException("Aborted", "AbortError"));
      });
    });
  }) as typeof fetch;

  const agentPlugin = makePlugin({
    id: "gemini-cli",
    name: "gemini-cli",
    displayName: "Gemini CLI",
    category: "agent",
    installed: true,
    enabled: true,
  });

  const mounted = mountStatefulComponent(() =>
    PluginSettingsSection({
      config: SAMPLE_CONFIG,
      identity: SAMPLE_IDENTITY,
      devices: [ONLINE_DEVICE],
      onEnsureDevices: () => {},
    }),
  );

  try {
    mounted.render();
    assert.ok(resolveInitialPlugins);
    resolveInitialPlugins(
      new Response(
        JSON.stringify({
          plugins: [agentPlugin],
          runners: [
            {
              runner: ONLINE_DEVICE.device_id,
              registry_url: DEFAULT_PLUGIN_REGISTRY_URL,
              updated_at: "2026-01-01T00:00:00.000Z",
              plugins: [agentPlugin],
            },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );
    await new Promise((resolve) => setTimeout(resolve, 0));

    const loaded = mounted.render();
    const card = findElementByType(loaded.element, InstalledPluginCard);
    assert.ok(card);
    (card.props as { onToggle: (p: AgentPlugin) => void }).onToggle(
      agentPlugin,
    );
    assert.ok(resolveActionFetch);

    // Server responds with ok: false and a refreshed snapshot where gemini-cli was removed
    resolveActionFetch(
      new Response(
        JSON.stringify({
          ok: false,
          runner: ONLINE_DEVICE.device_id,
          registry_url: DEFAULT_PLUGIN_REGISTRY_URL,
          plugins: [],
          error: "plugin_not_found",
        }),
        { status: 400, headers: { "content-type": "application/json" } },
      ),
    );
    await new Promise((resolve) => setTimeout(resolve, 0));

    const afterRemoval = mounted.render();
    assert.doesNotMatch(afterRemoval.markup, /Gemini CLI/);
    assert.match(
      afterRemoval.markup,
      /<p id="[^"]+" class="error-text" role="alert">未在目标电脑或目录中找到该插件，请刷新目录后重试。<\/p>/,
    );
  } finally {
    mounted.unmount();
    globalThis.fetch = originalFetch;
  }
});
