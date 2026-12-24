import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { getPluginUninstallConfirmCopy } from "../src/components/PluginSettingsSection";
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

test("getPluginUninstallConfirmCopy names the selected plugin in title and description and reflects busy state", () => {
  const idleCopy = getPluginUninstallConfirmCopy(
    { name: "gemini-cli", displayName: "Gemini CLI" },
    false,
  );
  assert.match(idleCopy.title, /Gemini CLI/);
  assert.match(idleCopy.description, /Gemini CLI/);
  assert.equal(idleCopy.confirmLabel, "确认卸载");
  assert.equal(idleCopy.cancelLabel, "取消");

  const fallbackNameCopy = getPluginUninstallConfirmCopy(
    { name: "codex-acp" },
    true,
  );
  assert.match(fallbackNameCopy.title, /codex-acp/);
  assert.match(fallbackNameCopy.description, /codex-acp/);
  assert.equal(fallbackNameCopy.confirmLabel, "卸载中…");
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
    assert.match(pageSrc, /LogoutConfirmBottomSheet/);
    assert.doesNotMatch(pageSrc, /logoutAccount\(/);
    assert.doesNotMatch(pageSrc, /window\.confirm/);
  }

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
  assert.match(pluginSectionSrc, /<Confirm\b/);
  assert.match(pluginSectionSrc, /busy=\{isUninstallBusy\}/);
  assert.match(pluginSectionSrc, /settings-plugin-danger-zone/);
  assert.doesNotMatch(pluginSectionSrc, /window\.confirm/);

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
