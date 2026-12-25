import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { RemoteRunner } from "@xiaoran7/agenthub-remote-core/fold";

import {
  OFFLINE_ACTION_TOOLTIP,
  OFFLINE_RUNNER_NOTICE,
  PluginSettingsSection,
} from "../src/components/PluginSettingsSection";
import {
  resolveInitialPluginRunner,
  resolvePreferredPluginRunnerSync,
} from "../src/components/settings/plugin-settings-helpers";
import { SettingsPage } from "../src/components/SettingsPage";
import { RunnerInsightsCapabilitiesTab } from "../src/components/remote/RunnerInsightsCapabilitiesTab";
import { RunnerInsightsPanel } from "../src/components/remote/RunnerInsightsPanel";
import type { PanelConfig } from "../src/lib/config";
import type { DeviceRecord } from "../src/lib/types";

const SAMPLE_CONFIG: PanelConfig = {
  gatewayBase: "https://gateway.example.test",
  userId: "usr_1",
};

const SAMPLE_IDENTITY = { userId: "usr_1" };

const ONLINE_RUNNER: RemoteRunner = {
  runner_id: "runner_online",
  online: true,
  revoked: false,
  hello: {
    host_generation: "gen-online-1",
    workspaces: [],
    device_name: "MacBook Pro",
    available_agents: [
      {
        id: "claude",
        label: "Claude Code",
        kind: "native",
        available: true,
        launchable: true,
      },
    ],
  },
};

const OFFLINE_RUNNER: RemoteRunner = {
  runner_id: "runner_offline",
  online: false,
  revoked: false,
  hello: {
    host_generation: "gen-offline-1",
    workspaces: [],
    device_name: "Studio Windows",
    available_agents: [
      {
        id: "codex",
        label: "Codex",
        kind: "native",
        available: false,
        launchable: false,
      },
    ],
  },
};

const ONLINE_DEVICE: DeviceRecord = {
  device_id: "runner_online",
  display_name: "MacBook Pro",
  online: true,
  revoked: false,
  created_at: "2026-01-01T00:00:00.000Z",
  last_seen_at: "2026-01-01T00:00:00.000Z",
};

const OFFLINE_DEVICE: DeviceRecord = {
  device_id: "runner_offline",
  display_name: "Studio Windows",
  online: false,
  revoked: false,
  created_at: "2026-01-01T00:00:00.000Z",
  last_seen_at: "2026-01-01T00:00:00.000Z",
};

const noopRequest = (async () => ({})) as unknown as Parameters<
  typeof RunnerInsightsPanel
>[0]["requestWithIdentity"];

test("RunnerInsightsPanel shows 全部电脑汇总 on usage tab and omits it on capabilities and plugins tabs", () => {
  const usageMarkup = renderToStaticMarkup(
    createElement(RunnerInsightsPanel, {
      open: true,
      initialTab: "usage",
      runners: [OFFLINE_RUNNER, ONLINE_RUNNER],
      requestWithIdentity: noopRequest,
      panelConfig: SAMPLE_CONFIG,
      identity: SAMPLE_IDENTITY,
      onClose: () => {},
    }),
  );

  assert.match(
    usageMarkup,
    /<option value="all" selected="">全部电脑汇总 \(2\)<\/option>/,
  );
  assert.match(
    usageMarkup,
    /<div class="ri-tabs-inner" role="tablist" aria-label="洞察功能标签">/,
  );

  const capMarkup = renderToStaticMarkup(
    createElement(RunnerInsightsPanel, {
      open: true,
      initialTab: "capabilities",
      runners: [OFFLINE_RUNNER, ONLINE_RUNNER],
      requestWithIdentity: noopRequest,
      panelConfig: SAMPLE_CONFIG,
      identity: SAMPLE_IDENTITY,
      onClose: () => {},
    }),
  );

  assert.doesNotMatch(capMarkup, /全部电脑汇总/);
  assert.doesNotMatch(capMarkup, /<option value="all"/);
  assert.match(
    capMarkup,
    /<option value="runner_online" selected="">MacBook Pro · 在线<\/option>/,
  );
  assert.match(
    capMarkup,
    /<span class="ri-pill ri-pill-accent" aria-label="当前电脑">MacBook Pro · 在线<\/span>/,
  );

  const pluginsMarkup = renderToStaticMarkup(
    createElement(RunnerInsightsPanel, {
      open: true,
      initialTab: "plugins",
      runners: [OFFLINE_RUNNER, ONLINE_RUNNER],
      requestWithIdentity: noopRequest,
      panelConfig: SAMPLE_CONFIG,
      identity: SAMPLE_IDENTITY,
      onClose: () => {},
    }),
  );

  assert.doesNotMatch(pluginsMarkup, /全部电脑汇总/);
  assert.match(
    pluginsMarkup,
    /<option value="runner_online" selected="">MacBook Pro · 在线<\/option>/,
  );
  assert.doesNotMatch(pluginsMarkup, /aria-label="选择目标电脑"/);
  assert.doesNotMatch(pluginsMarkup, /<span>目标电脑<\/span>/);
  assert.match(
    pluginsMarkup,
    /<button type="button" class="secondary">刷新目录<\/button>/,
  );
});

test("RunnerInsightsPanel synchronizes offline computer selection to native agents card and controlled PluginSettingsSection", () => {
  const markup = renderToStaticMarkup(
    createElement(RunnerInsightsPanel, {
      open: true,
      initialTab: "plugins",
      initialRunnerId: "runner_offline",
      runners: [ONLINE_RUNNER, OFFLINE_RUNNER],
      requestWithIdentity: noopRequest,
      panelConfig: SAMPLE_CONFIG,
      identity: SAMPLE_IDENTITY,
      onClose: () => {},
    }),
  );

  assert.match(
    markup,
    /<option value="runner_offline" selected="">Studio Windows · 离线<\/option>/,
  );
  assert.match(markup, /<span class="ri-muted">Studio Windows<\/span>/);
  assert.doesNotMatch(markup, /aria-label="选择目标电脑"/);
  assert.match(markup, new RegExp(OFFLINE_RUNNER_NOTICE));
  assert.match(
    markup,
    new RegExp(
      `<button type="button" class="secondary" disabled="" title="${OFFLINE_ACTION_TOOLTIP}">刷新目录</button>`,
    ),
  );
});

test("RunnerInsightsPanel and RunnerInsightsCapabilitiesTab render clear empty-computer state when no runners exist", () => {
  const panelMarkup = renderToStaticMarkup(
    createElement(RunnerInsightsPanel, {
      open: true,
      initialTab: "capabilities",
      runners: [],
      requestWithIdentity: noopRequest,
      panelConfig: SAMPLE_CONFIG,
      identity: SAMPLE_IDENTITY,
      onClose: () => {},
    }),
  );

  assert.doesNotMatch(panelMarkup, /全部电脑汇总/);
  assert.match(
    panelMarkup,
    /<select class="ri-runner-select" disabled="">\s*<option value="" selected="">暂无可用电脑<\/option>/,
  );
  assert.match(
    panelMarkup,
    /<span class="ri-pill ri-pill-muted" aria-label="当前电脑">未选择电脑<\/span>/,
  );

  const offlineTabMarkup = renderToStaticMarkup(
    createElement(RunnerInsightsCapabilitiesTab, {
      runnerLabel: "Studio Windows",
      runnerOnline: false,
      capabilities: undefined,
      stale: false,
      loading: false,
      onRefresh: () => {},
    }),
  );
  assert.match(
    offlineTabMarkup,
    /<span class="ri-pill ri-pill-muted" aria-label="当前电脑">Studio Windows · 离线<\/span>/,
  );
});

test("PluginSettingsSection controlled mode hides duplicate picker while standalone SettingsPage keeps working 目标电脑 dropdown", () => {
  const controlledMarkup = renderToStaticMarkup(
    createElement(PluginSettingsSection, {
      config: SAMPLE_CONFIG,
      identity: SAMPLE_IDENTITY,
      devices: [ONLINE_DEVICE, OFFLINE_DEVICE],
      controlledRunnerId: "runner_offline",
      hideRunnerPicker: true,
      onEnsureDevices: () => {},
    }),
  );

  assert.doesNotMatch(controlledMarkup, /aria-label="选择目标电脑"/);
  assert.doesNotMatch(controlledMarkup, /<span>目标电脑<\/span>/);
  assert.match(controlledMarkup, new RegExp(OFFLINE_RUNNER_NOTICE));
  assert.match(
    controlledMarkup,
    new RegExp(
      `<button type="button" class="secondary" disabled="" title="${OFFLINE_ACTION_TOOLTIP}">刷新目录</button>`,
    ),
  );

  const settingsMarkup = renderToStaticMarkup(
    createElement(SettingsPage, {
      account: undefined,
      config: SAMPLE_CONFIG,
      initialSection: "plugins",
      notificationPresentedAt: undefined,
      onSave: () => {},
      onAccountUpdated: () => {},
      onLoggedOut: () => {},
      onClose: () => {},
    }),
  );

  assert.match(settingsMarkup, /<span>目标电脑<\/span>/);
  assert.match(settingsMarkup, /刷新目录/);
});

test("resolvePreferredPluginRunnerSync applies preferredRunnerId only on change and never snaps back user selections", () => {
  const runnerIds = ["runner_online", "runner_offline"];

  // Initial mount selects preferred runner.
  assert.equal(
    resolveInitialPluginRunner(
      [ONLINE_DEVICE, OFFLINE_DEVICE],
      "runner_offline",
    ),
    "runner_offline",
  );

  // When user later switches uncontrolled runner away while preferredRunnerId is unchanged,
  // sync must return nextRunnerId=undefined (no snap-back).
  const noSnapBack = resolvePreferredPluginRunnerSync({
    preferredRunnerId: "runner_offline",
    lastAppliedPreferredId: "runner_offline",
    runnerIds,
  });
  assert.equal(noSnapBack.nextRunnerId, undefined);
  assert.equal(noSnapBack.nextLastAppliedPreferredId, "runner_offline");

  // When preferredRunnerId itself changes to another available runner, sync applies it once.
  const onPreferredChange = resolvePreferredPluginRunnerSync({
    preferredRunnerId: "runner_online",
    lastAppliedPreferredId: "runner_offline",
    runnerIds,
  });
  assert.equal(onPreferredChange.nextRunnerId, "runner_online");
  assert.equal(onPreferredChange.nextLastAppliedPreferredId, "runner_online");

  // When preferredRunnerId is cleared, lastAppliedPreferredId resets so a future preferred value can apply.
  const onPreferredClear = resolvePreferredPluginRunnerSync({
    preferredRunnerId: undefined,
    lastAppliedPreferredId: "runner_online",
    runnerIds,
  });
  assert.equal(onPreferredClear.nextRunnerId, undefined);
  assert.equal(onPreferredClear.nextLastAppliedPreferredId, undefined);
});
