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
import {
  RunnerInsightsPanel,
  reconcileInsightsRunnerScope,
} from "../src/components/remote/RunnerInsightsPanel";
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

test("reconcileInsightsRunnerScope reconciles stale explicit selection on list removal while preserving explicit all", () => {
  const runnerC: RemoteRunner = {
    ...ONLINE_RUNNER,
    runner_id: "runner_online_2",
    hello: {
      ...ONLINE_RUNNER.hello!,
      device_name: "Linux Box",
    },
  };

  // Explicit selection A remains unchanged while still present in active runners.
  assert.equal(
    reconcileInsightsRunnerScope("runner_online", [
      ONLINE_RUNNER,
      OFFLINE_RUNNER,
    ]),
    "runner_online",
  );

  // Explicit selection A removed ([A, B] -> [B]): reconciles to remaining B so usage/capabilities/plugins stay consistent.
  assert.equal(
    reconcileInsightsRunnerScope("runner_online", [OFFLINE_RUNNER]),
    "runner_offline",
  );

  // Explicit selection A removed with multiple remaining runners: prefers online runner (matching effectiveSingleRunner).
  assert.equal(
    reconcileInsightsRunnerScope("runner_online", [OFFLINE_RUNNER, runnerC]),
    "runner_online_2",
  );

  // Explicit selection A removed leaving no active runners: falls back to "all" so usage tab stays valid.
  assert.equal(reconcileInsightsRunnerScope("runner_online", []), "all");

  // User-chosen "all" is preserved regardless of runner list shrinkage or emptiness.
  assert.equal(reconcileInsightsRunnerScope("all", [OFFLINE_RUNNER]), "all");
  assert.equal(reconcileInsightsRunnerScope("all", []), "all");
});

test("RunnerInsightsPanel keeps header selector consistent across tabs after selected runner is removed or revoked", () => {
  const revokedA: RemoteRunner = { ...ONLINE_RUNNER, revoked: true };

  // When explicit runner A was revoked/removed leaving only B, usage tab reconciles to B (within [all, B]).
  const usageAfterRemoval = renderToStaticMarkup(
    createElement(RunnerInsightsPanel, {
      open: true,
      initialTab: "usage",
      initialRunnerId: "runner_online",
      runners: [revokedA, OFFLINE_RUNNER],
      requestWithIdentity: noopRequest,
      panelConfig: SAMPLE_CONFIG,
      identity: SAMPLE_IDENTITY,
      onClose: () => {},
    }),
  );
  assert.match(
    usageAfterRemoval,
    /<option value="all">全部电脑汇总 \(1\)<\/option>/,
  );
  assert.match(
    usageAfterRemoval,
    /<option value="runner_offline" selected="">Studio Windows · 离线<\/option>/,
  );
  assert.doesNotMatch(usageAfterRemoval, /value="runner_online"/);

  // Capabilities and plugins tabs also show B consistently.
  const capAfterRemoval = renderToStaticMarkup(
    createElement(RunnerInsightsPanel, {
      open: true,
      initialTab: "capabilities",
      initialRunnerId: "runner_online",
      runners: [revokedA, OFFLINE_RUNNER],
      requestWithIdentity: noopRequest,
      panelConfig: SAMPLE_CONFIG,
      identity: SAMPLE_IDENTITY,
      onClose: () => {},
    }),
  );
  assert.match(
    capAfterRemoval,
    /<option value="runner_offline" selected="">Studio Windows · 离线<\/option>/,
  );
  assert.match(
    capAfterRemoval,
    /<span class="ri-pill ri-pill-muted" aria-label="当前电脑">Studio Windows · 离线<\/span>/,
  );

  // When all runners disappear after an explicit selection, usage tab falls back to "all".
  const usageAfterEmpty = renderToStaticMarkup(
    createElement(RunnerInsightsPanel, {
      open: true,
      initialTab: "usage",
      initialRunnerId: "runner_online",
      runners: [],
      requestWithIdentity: noopRequest,
      panelConfig: SAMPLE_CONFIG,
      identity: SAMPLE_IDENTITY,
      onClose: () => {},
    }),
  );
  assert.match(
    usageAfterEmpty,
    /<option value="all" selected="">全部电脑汇总 \(0\)<\/option>/,
  );

  // Explicit "all" stays selected on usage tab when list shrinks from [A, B] to [B].
  const usageAllPreserved = renderToStaticMarkup(
    createElement(RunnerInsightsPanel, {
      open: true,
      initialTab: "usage",
      runners: [OFFLINE_RUNNER],
      requestWithIdentity: noopRequest,
      panelConfig: SAMPLE_CONFIG,
      identity: SAMPLE_IDENTITY,
      onClose: () => {},
    }),
  );
  assert.match(
    usageAllPreserved,
    /<option value="all" selected="">全部电脑汇总 \(1\)<\/option>/,
  );
});
