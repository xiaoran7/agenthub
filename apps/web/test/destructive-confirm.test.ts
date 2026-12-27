import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import {
  createPendingPluginUninstall,
  getPluginUninstallConfirmCopy,
  isPendingPluginUninstallValid,
} from "../src/components/PluginSettingsSection";
import { LogoutConfirmBottomSheet } from "../src/components/SettingsActionSheets";
import { getSessionRevokeConfirmCopy } from "../src/components/settings/AccountSettingsSection";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WEB_SRC_DIR = path.resolve(__dirname, "../src");

test("getSessionRevokeConfirmCopy differentiates current session, other single session, and bulk other sessions", () => {
  const currentSessionCopy = getSessionRevokeConfirmCopy(
    {
      kind: "single",
      session: {
        session_id: "sess_current",
        created_at: "2026-12-24T00:00:00Z",
        last_seen_at: "2026-12-24T01:00:00Z",
        expires_at: "2027-01-24T00:00:00Z",
        current: true,
      },
    },
    false,
  );
  assert.match(currentSessionCopy.title, /当前/);
  assert.match(currentSessionCopy.description, /退出/);
  assert.equal(currentSessionCopy.confirmLabel, "撤销并退出");
  assert.equal(currentSessionCopy.cancelLabel, "取消");

  const otherSessionCopy = getSessionRevokeConfirmCopy(
    {
      kind: "single",
      session: {
        session_id: "sess_other",
        created_at: "2026-12-23T00:00:00Z",
        last_seen_at: "2026-12-23T01:00:00Z",
        expires_at: "2027-01-23T00:00:00Z",
        current: false,
      },
    },
    false,
  );
  assert.notEqual(otherSessionCopy.title, currentSessionCopy.title);
  assert.notEqual(otherSessionCopy.description, currentSessionCopy.description);
  assert.equal(otherSessionCopy.confirmLabel, "确认撤销");

  const bulkOthersCopy = getSessionRevokeConfirmCopy(
    { kind: "others", count: 3 },
    false,
  );
  assert.match(bulkOthersCopy.title, /3/);
  assert.match(bulkOthersCopy.description, /3/);
  assert.notEqual(bulkOthersCopy.title, otherSessionCopy.title);
  assert.equal(bulkOthersCopy.confirmLabel, "撤销其他会话");

  const busyCopy = getSessionRevokeConfirmCopy(
    { kind: "others", count: 2 },
    true,
  );
  assert.equal(busyCopy.confirmLabel, "撤销中…");
});

test("getPluginUninstallConfirmCopy names the selected plugin and runner in title/description and reflects busy state", () => {
  const idleCopy = getPluginUninstallConfirmCopy(
    { pluginName: "Gemini CLI", runnerLabel: "Mac-A (nner-a)" },
    false,
  );
  assert.match(idleCopy.title, /Gemini CLI/);
  assert.match(idleCopy.description, /Gemini CLI/);
  assert.match(idleCopy.description, /Mac-A \(nner-a\)/);
  assert.equal(idleCopy.confirmLabel, "确认卸载");
  assert.equal(idleCopy.cancelLabel, "取消");

  const fallbackRunnerCopy = getPluginUninstallConfirmCopy(
    { pluginName: "codex-acp", runnerLabel: "" },
    true,
  );
  assert.match(fallbackRunnerCopy.title, /codex-acp/);
  assert.match(fallbackRunnerCopy.description, /codex-acp/);
  assert.match(fallbackRunnerCopy.description, /当前电脑/);
  assert.equal(fallbackRunnerCopy.confirmLabel, "卸载中…");
});

test("plugin uninstall confirmation freezes clicked runner and invalidates when live online status switches preferred runner", () => {
  const initialDevices = [
    {
      device_id: "runner-a",
      display_name: "Mac-A",
      created_at: "",
      last_seen_at: "",
      online: true,
      revoked: false,
    },
    {
      device_id: "runner-b",
      display_name: "Mac-B",
      created_at: "",
      last_seen_at: "",
      online: true,
      revoked: false,
    },
  ];
  const plugin = {
    id: "gemini-cli",
    name: "gemini-cli",
    displayName: "Gemini CLI",
  };

  const pending = createPendingPluginUninstall(
    "runner-a",
    plugin,
    initialDevices,
  );
  assert.deepEqual(pending, {
    runnerId: "runner-a",
    runnerLabel: "Mac-A",
    pluginId: "gemini-cli",
    pluginName: "Gemini CLI",
  });

  // Valid while runner-a remains online, selected, and still has the plugin installed.
  assert.equal(
    isPendingPluginUninstallValid(pending, {
      selectedRunner: "runner-a",
      runnerIds: ["runner-a", "runner-b"],
      activeDevices: initialDevices,
      installedPluginIds: ["gemini-cli"],
    }),
    true,
  );

  // Regression: runner-a goes offline while runner-b stays online; RunnerInsightsPanel
  // switches preferredRunnerId/selectedRunner to runner-b (which also has gemini-cli).
  const afterRunnerAOffline = [
    { ...initialDevices[0]!, online: false },
    initialDevices[1]!,
  ];
  assert.equal(
    isPendingPluginUninstallValid(pending, {
      selectedRunner: "runner-b",
      runnerIds: ["runner-a", "runner-b"],
      activeDevices: afterRunnerAOffline,
      installedPluginIds: ["gemini-cli"],
    }),
    false,
  );

  // Also invalid when selectedRunner stays runner-a (explicitly selected) but runner-a goes offline.
  assert.equal(
    isPendingPluginUninstallValid(pending, {
      selectedRunner: "runner-a",
      runnerIds: ["runner-a", "runner-b"],
      activeDevices: afterRunnerAOffline,
      installedPluginIds: ["gemini-cli"],
    }),
    false,
  );

  // Also invalid when plugin was already removed from runner-a via SSE refresh.
  assert.equal(
    isPendingPluginUninstallValid(pending, {
      selectedRunner: "runner-a",
      runnerIds: ["runner-a", "runner-b"],
      activeDevices: initialDevices,
      installedPluginIds: [],
    }),
    false,
  );

  // Offline runner must not produce a pending uninstall snapshot (avoids confirm flash + misleading loop).
  const offlinePending = createPendingPluginUninstall(
    "runner-a",
    plugin,
    afterRunnerAOffline,
  );
  assert.equal(offlinePending, undefined);

  // Synced-only runner (not in activeDevices) falls back cleanly and remains valid while selected & installed.
  const syncedPending = createPendingPluginUninstall(
    "runner-sync-123456",
    { id: "codex-acp", name: "codex-acp" },
    [],
  );
  assert.deepEqual(syncedPending, {
    runnerId: "runner-sync-123456",
    runnerLabel: "电脑 · 123456",
    pluginId: "codex-acp",
    pluginName: "codex-acp",
  });
  assert.equal(
    isPendingPluginUninstallValid(syncedPending, {
      selectedRunner: "runner-sync-123456",
      runnerIds: ["runner-sync-123456"],
      activeDevices: [],
      installedPluginIds: ["codex-acp"],
    }),
    true,
  );
});

test("LogoutConfirmBottomSheet renders account email and confirmation controls", () => {
  const markup = renderToStaticMarkup(
    createElement(LogoutConfirmBottomSheet, {
      email: "tanner@example.com",
      onLoggedOut: () => {},
      onClose: () => {},
    }),
  );
  assert.match(markup, /tanner@example\.com/);
  assert.match(markup, /确认退出登录/);
  assert.match(markup, /取消/);
});

test("destructive web console flows use shared dialogs without window.confirm and keep RemoteConsole within line limit", () => {
  for (const pageFile of ["pages/RemotePage.tsx", "pages/PanelPage.tsx"]) {
    const pageSrc = fs.readFileSync(path.join(WEB_SRC_DIR, pageFile), "utf8");
    assert.match(pageSrc, /ConsoleEntryShell/);
    assert.doesNotMatch(pageSrc, /logoutAccount\(/);
    assert.doesNotMatch(pageSrc, /window\.confirm/);
  }

  const entryShellSrc = fs.readFileSync(
    path.join(WEB_SRC_DIR, "components/ConsoleEntryShell.tsx"),
    "utf8",
  );
  assert.match(entryShellSrc, /LogoutConfirmBottomSheet/);
  assert.doesNotMatch(entryShellSrc, /logoutAccount\(/);
  assert.doesNotMatch(entryShellSrc, /window\.confirm/);

  const accountSectionSrc = fs.readFileSync(
    path.join(WEB_SRC_DIR, "components/settings/AccountSettingsSection.tsx"),
    "utf8",
  );
  assert.match(accountSectionSrc, /<Confirm\b/);
  assert.match(accountSectionSrc, /busy=\{isRevokeBusy\}/);
  assert.doesNotMatch(accountSectionSrc, /window\.confirm/);

  const pluginSectionSrc = fs.readFileSync(
    path.join(WEB_SRC_DIR, "components/PluginSettingsSection.tsx"),
    "utf8",
  );
  const pluginCardViewsSrc = fs.readFileSync(
    path.join(WEB_SRC_DIR, "components/settings/PluginCardViews.tsx"),
    "utf8",
  );
  assert.match(pluginSectionSrc, /<Confirm\b/);
  assert.match(pluginSectionSrc, /busy=\{isUninstallBusy\}/);
  assert.match(pluginCardViewsSrc, /settings-plugin-danger-zone/);
  assert.match(pluginSectionSrc, /createPendingPluginUninstall\(/);
  assert.match(pluginSectionSrc, /isPendingPluginUninstallValid\(/);
  assert.match(pluginSectionSrc, /isSelectedRunnerOffline/);
  assert.match(pluginSectionSrc, /目标电脑当前离线，请上线后再卸载/);
  assert.match(pluginSectionSrc, /target\.runnerId/);
  assert.doesNotMatch(pluginSectionSrc, /window\.confirm/);
  assert.doesNotMatch(pluginCardViewsSrc, /window\.confirm/);

  const remoteConsoleLines = fs
    .readFileSync(
      path.join(WEB_SRC_DIR, "components/RemoteConsole.tsx"),
      "utf8",
    )
    .split("\n").length;
  assert.ok(
    remoteConsoleLines <= 800,
    `RemoteConsole.tsx must remain <= 800 lines (got ${remoteConsoleLines})`,
  );
});
