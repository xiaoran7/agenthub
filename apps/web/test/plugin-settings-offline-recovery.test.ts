import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { AgentPlugin } from "@agent-pulse/contracts";

import {
  InstalledPluginCard,
  OFFLINE_ACTION_TOOLTIP,
  OFFLINE_RUNNER_NOTICE,
  PluginSettingsSection,
  getPluginActionBlockReason,
  getPluginBadgeState,
} from "../src/components/PluginSettingsSection";
import { sendPluginAction } from "../src/lib/api";
import { buildPluginInstallActionRequest } from "../src/components/settings/plugin-lifecycle-helpers";
import type { PanelConfig } from "../src/lib/config";
import type { DeviceRecord } from "../src/lib/types";

const SAMPLE_CONFIG: PanelConfig = {
  gatewayBase: "https://gateway.example.test",
  userId: "usr_1",
};

const SAMPLE_IDENTITY = { userId: "usr_1" };

const OFFLINE_DEVICE: DeviceRecord = {
  device_id: "dev_offline_01",
  display_name: "Studio Mac",
  online: false,
  revoked: false,
  created_at: "2026-01-01T00:00:00.000Z",
  last_seen_at: "2026-01-01T00:00:00.000Z",
};

const ONLINE_DEVICE: DeviceRecord = {
  device_id: "dev_online_01",
  display_name: "Workstation",
  online: true,
  revoked: false,
  created_at: "2026-01-01T00:00:00.000Z",
  last_seen_at: "2026-01-01T00:00:00.000Z",
};

function makePlugin(overrides: Partial<AgentPlugin> = {}): AgentPlugin {
  return {
    id: "gemini-cli",
    name: "gemini-cli",
    displayName: "Gemini CLI",
    description: "Google Gemini CLI ACP adapter",
    category: "agent",
    version: "1.2.0",
    installedVersion: "1.2.0",
    installed: true,
    enabled: true,
    available: true,
    runtimeStatus: "ready",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

test("getPluginActionBlockReason blocks missing and offline runners and allows online or synced-only runners", () => {
  assert.equal(
    getPluginActionBlockReason("", [ONLINE_DEVICE]),
    "请先选择一台在线电脑。",
  );
  assert.equal(
    getPluginActionBlockReason(OFFLINE_DEVICE.device_id, [
      OFFLINE_DEVICE,
      ONLINE_DEVICE,
    ]),
    OFFLINE_RUNNER_NOTICE,
  );
  assert.equal(
    getPluginActionBlockReason(ONLINE_DEVICE.device_id, [
      OFFLINE_DEVICE,
      ONLINE_DEVICE,
    ]),
    undefined,
  );
  assert.equal(
    getPluginActionBlockReason("dev_synced_only", [OFFLINE_DEVICE]),
    undefined,
  );
});

test("PluginSettingsSection disables refresh catalog and registry controls with tooltips and shows full offline notice when selected Runner is offline", () => {
  const markup = renderToStaticMarkup(
    createElement(PluginSettingsSection, {
      config: SAMPLE_CONFIG,
      identity: SAMPLE_IDENTITY,
      devices: [OFFLINE_DEVICE],
      onEnsureDevices: () => {},
    }),
  );

  assert.match(markup, new RegExp(OFFLINE_RUNNER_NOTICE));
  assert.match(
    markup,
    new RegExp(
      `<button type="button" class="secondary" disabled="" title="${OFFLINE_ACTION_TOOLTIP}">刷新目录</button>`,
    ),
  );
  assert.match(
    markup,
    new RegExp(
      `<input[^>]*aria-label="插件仓库地址"[^>]*disabled=""[^>]*title="${OFFLINE_ACTION_TOOLTIP}"`,
    ),
  );
  assert.match(
    markup,
    new RegExp(
      `<button type="submit" class="secondary" disabled="" title="${OFFLINE_ACTION_TOOLTIP}">保存仓库</button>`,
    ),
  );
});

test("PluginSettingsSection renders SectionErrorBanner for devicesError, suppresses empty paired-Runner text, and clears banner once devices load", () => {
  const errorMarkup = renderToStaticMarkup(
    createElement(PluginSettingsSection, {
      config: SAMPLE_CONFIG,
      identity: SAMPLE_IDENTITY,
      devices: undefined,
      devicesError: "网关连接超时",
      devicesLoading: false,
      onEnsureDevices: () => {},
    }),
  );

  assert.match(errorMarkup, /class="section-error-banner" role="alert"/);
  assert.match(errorMarkup, /网关连接超时/);
  assert.match(
    errorMarkup,
    /<button type="button" class="secondary section-error-banner-retry">重试<\/button>/,
  );
  assert.doesNotMatch(errorMarkup, /暂无已配对电脑/);
  assert.doesNotMatch(errorMarkup, /连接在线电脑后/);

  const retryingMarkup = renderToStaticMarkup(
    createElement(PluginSettingsSection, {
      config: SAMPLE_CONFIG,
      identity: SAMPLE_IDENTITY,
      devices: undefined,
      devicesError: "网关连接超时",
      devicesLoading: true,
      onEnsureDevices: () => {},
    }),
  );
  assert.match(
    retryingMarkup,
    /<button type="button" class="secondary section-error-banner-retry" disabled="">重试中…<\/button>/,
  );
  assert.doesNotMatch(retryingMarkup, /暂无已配对电脑/);

  const loadedMarkup = renderToStaticMarkup(
    createElement(PluginSettingsSection, {
      config: SAMPLE_CONFIG,
      identity: SAMPLE_IDENTITY,
      devices: [ONLINE_DEVICE],
      devicesError: "网关连接超时",
      devicesLoading: false,
      onEnsureDevices: () => {},
    }),
  );
  assert.doesNotMatch(loadedMarkup, /section-error-banner/);
  assert.match(loadedMarkup, /Workstation/);
});

test("getPluginBadgeState returns concise labels without embedding verbose probe errors", () => {
  const verboseErrors = [
    "gemini CLI 未在 PATH 或 ~/.local/bin 中找到",
    "grok CLI 未在 PATH 或 ~/.local/bin 中找到",
    "zcode.cjs 未在本机常见安装路径找到",
  ];

  for (const probeError of verboseErrors) {
    const missingCli = getPluginBadgeState({
      enabled: true,
      available: false,
      runtimeStatus: "error",
      error: probeError,
    });
    assert.deepEqual(missingCli, {
      tone: "error",
      label: "已启用 · 缺少本机运行程序",
    });
    assert.equal(missingCli.label.includes(probeError), false);
  }

  assert.deepEqual(
    getPluginBadgeState({
      enabled: true,
      available: true,
      runtimeStatus: "error",
      error: "adapter handshake timeout",
    }),
    { tone: "error", label: "已启用 · 异常" },
  );
  assert.deepEqual(
    getPluginBadgeState({
      enabled: true,
      available: true,
      runtimeStatus: "ready",
    }),
    { tone: "ready", label: "就绪 · 已启用" },
  );
  assert.deepEqual(
    getPluginBadgeState({
      enabled: true,
      runtimeStatus: "downloading",
    }),
    { tone: "downloading", label: "下载校验中…" },
  );
  assert.deepEqual(
    getPluginBadgeState({
      enabled: false,
      available: false,
      runtimeStatus: "error",
      error: "gemini CLI 未在 PATH 或 ~/.local/bin 中找到",
    }),
    { tone: "disabled", label: "已停用" },
  );
});

test("InstalledPluginCard renders verbose probe error once in card body, keeps badge concise, and disables toggle/uninstall offline", () => {
  const probeError = "gemini CLI 未在 PATH 或 ~/.local/bin 中找到";
  const markup = renderToStaticMarkup(
    createElement(InstalledPluginCard, {
      plugin: makePlugin({
        enabled: true,
        available: false,
        runtimeStatus: "error",
        error: probeError,
      }),
      busyKey: null,
      selectedRunner: OFFLINE_DEVICE.device_id,
      isSelectedRunnerOffline: true,
      onToggle: () => {},
      onRequestUninstall: () => {},
    }),
  );

  const occurrences = markup.split(probeError).length - 1;
  assert.equal(occurrences, 1, "plugin.error should appear exactly once");
  assert.match(
    markup,
    /<span class="settings-plugin-badge error">已启用 · 缺少本机运行程序<\/span>/,
  );
  assert.match(
    markup,
    new RegExp(
      `<button type="button" class="secondary" disabled="" title="${OFFLINE_ACTION_TOOLTIP}">停用</button>`,
    ),
  );
  assert.match(
    markup,
    /<button type="button" class="secondary danger-button" disabled="" title="目标电脑当前离线，请上线后再卸载">卸载<\/button>/,
  );
});

test("PluginSettingsSection install-and-enable button sends enabled: true and surfaces enabled snapshot", async () => {
  const payload = buildPluginInstallActionRequest({
    mode: "install",
    pluginId: "grok_build",
    enabled: false,
  });
  assert.deepEqual(payload, {
    action: "install",
    plugin_id: "grok_build",
    enabled: true,
  });

  const componentPath = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "../src/components/PluginSettingsSection.tsx",
  );
  const source = readFileSync(componentPath, "utf8");
  assert.match(
    source,
    /buildPluginInstallActionRequest\(target\)/,
  );

  const originalFetch = globalThis.fetch;
  let capturedUrl = "";
  let capturedBody = "";
  globalThis.fetch = (async (
    input: string | URL | Request,
    init?: RequestInit,
  ) => {
    capturedUrl = String(input);
    capturedBody = typeof init?.body === "string" ? init.body : "";
    const installedPlugin = makePlugin({
      id: "grok_build",
      name: "grok_build",
      displayName: "Grok",
      installed: true,
      enabled: true,
      runtimeStatus: "ready",
    });
    return new Response(
      JSON.stringify({
        ok: true,
        runner: ONLINE_DEVICE.device_id,
        plugins: [installedPlugin],
      }),
      {
        status: 200,
        headers: { "content-type": "application/json" },
      },
    );
  }) as typeof fetch;

  try {
    const res = await sendPluginAction(
      SAMPLE_CONFIG,
      SAMPLE_IDENTITY,
      ONLINE_DEVICE.device_id,
      payload,
    );
    assert.equal(
      capturedUrl,
      `${SAMPLE_CONFIG.gatewayBase}/v3/remote/runners/${ONLINE_DEVICE.device_id}/plugins/action`,
    );
    assert.deepEqual(JSON.parse(capturedBody), {
      action: "install",
      plugin_id: "grok_build",
      enabled: true,
    });
    assert.equal(res.ok, true);
    assert.equal(res.plugins[0]?.installed, true);
    assert.equal(res.plugins[0]?.enabled, true);
    assert.equal(res.plugins[0]?.runtimeStatus, "ready");
    assert.deepEqual(getPluginBadgeState(res.plugins[0]!), {
      tone: "ready",
      label: "就绪 · 已启用",
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
});
