import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { AgentPlugin } from "@agent-pulse/contracts";

import {
  buildPluginProvenanceItems,
  compareSemVer,
  evaluatePluginCompatibility,
  parseSemVer,
  safeExternalHttpUrl,
} from "../src/lib/plugin-compatibility";
import { CatalogPluginCard } from "../src/components/settings/PluginCardViews";
import { InstalledPluginCard } from "../src/components/PluginSettingsSection";

function makePlugin(overrides: Partial<AgentPlugin> = {}): AgentPlugin {
  return {
    id: "demo_plugin",
    name: "demo_plugin",
    displayName: "Demo Plugin",
    category: "agent",
    description: "Demo plugin description",
    version: "1.2.0",
    installed: false,
    enabled: false,
    runtimeStatus: "not_installed",
    updatedAt: "2026-12-26T00:00:00Z",
    ...overrides,
  };
}

test("parseSemVer and compareSemVer handle v-prefix, prereleases, build metadata, and malformed input", () => {
  const v1 = parseSemVer("v2.8.80");
  const v2 = parseSemVer("2.8.81+build.42");
  const pre = parseSemVer("2.8.81-rc.1");
  const pre2 = parseSemVer("2.8.81-rc.2");
  assert.ok(v1 && v2 && pre && pre2);

  assert.equal(compareSemVer(v1, v2), -1);
  assert.equal(compareSemVer(v2, v1), 1);
  assert.equal(compareSemVer(pre, v2), -1);
  assert.equal(compareSemVer(pre, pre2), -1);
  assert.equal(compareSemVer(parseSemVer("2.8.81")!, v2), 0);

  for (const invalid of [
    undefined,
    "",
    "   ",
    "2.8",
    "latest",
    "v2.8.80-",
    "v2.8.80-alpha..1",
    "-1.0.0",
  ]) {
    assert.equal(
      parseSemVer(invalid),
      null,
      `expected null for ${String(invalid)}`,
    );
  }
});

test("evaluatePluginCompatibility covers compatible, incompatible, and unknown states", () => {
  const compatible = evaluatePluginCompatibility("2.8.81", "2.8.80");
  assert.equal(compatible.status, "compatible");
  assert.equal(compatible.badgeTone, "ready");
  assert.equal(compatible.upgradeHint, undefined);

  const exactMatch = evaluatePluginCompatibility("v2.9.0", "2.9.0");
  assert.equal(exactMatch.status, "compatible");

  const incompatible = evaluatePluginCompatibility("2.8.80", "2.9.0");
  assert.equal(incompatible.status, "incompatible");
  assert.equal(incompatible.badgeTone, "error");
  assert.match(incompatible.badgeLabel, /不兼容/);
  assert.ok(incompatible.upgradeHint);
  assert.match(incompatible.upgradeHint, /v2\.8\.80/);
  assert.match(incompatible.upgradeHint, /v2\.9\.0/);
  assert.doesNotMatch(incompatible.badgeLabel, /Runner/);
  assert.doesNotMatch(incompatible.upgradeHint, /Runner/);

  const noMin = evaluatePluginCompatibility("2.8.80", undefined);
  assert.equal(noMin.status, "unknown");
  assert.equal(noMin.badgeTone, "neutral");

  const unknownRunner = evaluatePluginCompatibility(undefined, "2.9.0");
  assert.equal(unknownRunner.status, "unknown");
  assert.equal(unknownRunner.badgeTone, "neutral");

  const malformedMin = evaluatePluginCompatibility("2.8.80", "next");
  assert.equal(malformedMin.status, "unknown");
  assert.equal(malformedMin.badgeTone, "neutral");
});

test("safeExternalHttpUrl and buildPluginProvenanceItems filter unsafe schemes and format metadata", () => {
  assert.equal(
    safeExternalHttpUrl("https://example.com/docs"),
    "https://example.com/docs",
  );
  assert.equal(
    safeExternalHttpUrl("http://example.org/"),
    "http://example.org/",
  );
  assert.equal(safeExternalHttpUrl("javascript:alert(1)"), undefined);
  assert.equal(safeExternalHttpUrl("data:text/html,hi"), undefined);
  assert.equal(safeExternalHttpUrl("file:///etc/passwd"), undefined);

  const items = buildPluginProvenanceItems({
    author: "Tanner",
    license: "MIT",
    homepage: "https://example.com/plugin",
    sourceUrl:
      "https://raw.githubusercontent.com/xiaoran7/agenthub-plugins/main/registry.json",
  });
  assert.deepEqual(
    items.map((i) => i.key),
    ["author", "license", "homepage", "sourceUrl"],
  );
  assert.equal(items[2]!.href, "https://example.com/plugin");
  assert.equal(
    items[3]!.href,
    "https://raw.githubusercontent.com/xiaoran7/agenthub-plugins/main/registry.json",
  );

  const unsafeItems = buildPluginProvenanceItems({
    homepage: "javascript:alert(1)",
    sourceUrl: "/local/plugin/dir",
  });
  assert.deepEqual(
    unsafeItems.map((i) => i.key),
    ["sourceUrl"],
  );
  assert.equal(unsafeItems[0]!.href, undefined);
});

test("CatalogPluginCard blocks install with upgrade hint when incompatible and renders provenance metadata", () => {
  const incompatibleMarkup = renderToStaticMarkup(
    createElement(CatalogPluginCard, {
      plugin: makePlugin({
        minRunnerVersion: "2.9.0",
        author: "Tanner",
        license: "MIT",
        homepage: "https://example.com/demo",
        sourceUrl: "https://example.com/registry.json",
      }),
      busyKey: null,
      isSelectedRunnerOffline: false,
      selectedRunner: "test",
      onRetryFailure: () => {},
      runnerVersion: "2.8.80",
      onRequestInstall: () => {},
    }),
  );

  assert.match(incompatibleMarkup, /disabled=""/);
  assert.match(incompatibleMarkup, /版本不兼容/);
  assert.match(incompatibleMarkup, /需升级至 v2\.9\.0/);
  assert.match(incompatibleMarkup, /作者：.*Tanner/);
  assert.match(incompatibleMarkup, /协议：.*MIT/);
  assert.match(incompatibleMarkup, /href="https:\/\/example\.com\/demo"/);
  assert.match(
    incompatibleMarkup,
    /href="https:\/\/example\.com\/registry\.json"/,
  );
  assert.doesNotMatch(incompatibleMarkup, /Runner/);

  const unknownMarkup = renderToStaticMarkup(
    createElement(CatalogPluginCard, {
      plugin: makePlugin(),
      busyKey: null,
      isSelectedRunnerOffline: false,
      selectedRunner: "test",
      onRetryFailure: () => {},
      runnerVersion: "2.8.80",
      onRequestInstall: () => {},
    }),
  );
  assert.doesNotMatch(unknownMarkup, /disabled=""/);
  assert.match(unknownMarkup, /安装并启用/);
  assert.match(unknownMarkup, /settings-plugin-badge neutral/);
});

test("InstalledPluginCard renders provenance metadata and compatibility badge when minRunnerVersion is present", () => {
  const markup = renderToStaticMarkup(
    createElement(InstalledPluginCard, {
      plugin: makePlugin({
        installed: true,
        installedVersion: "1.2.0",
        enabled: true,
        runtimeStatus: "ready",
        minRunnerVersion: "2.8.80",
        author: "Tanner",
        license: "MIT",
        homepage: "https://example.com/demo",
        sourceUrl: "https://example.com/registry.json",
      }),
      busyKey: null,
      selectedRunner: "dev_1",
      isSelectedRunnerOffline: false,
      runnerVersion: "2.8.81",
      onToggle: () => {},
      onRequestUninstall: () => {},
    }),
  );
  assert.match(markup, /就绪 · 已启用/);
  assert.match(markup, /兼容 \(需 &gt;= v2\.8\.80\)/);
  assert.match(markup, /作者：.*Tanner/);
  assert.match(markup, /协议：.*MIT/);
  assert.match(markup, /href="https:\/\/example\.com\/demo"/);

  const undeclaredMarkup = renderToStaticMarkup(
    createElement(InstalledPluginCard, {
      plugin: makePlugin({
        installed: true,
        installedVersion: "1.0.0",
        version: "2.0.0",
        enabled: true,
        runtimeStatus: "ready",
      }),
      busyKey: null,
      selectedRunner: "dev_1",
      isSelectedRunnerOffline: false,
      runnerVersion: "2.8.80",
      onToggle: () => {},
      onRequestUninstall: () => {},
    }),
  );
  assert.match(undeclaredMarkup, /v1\.0\.0/);
  assert.doesNotMatch(undeclaredMarkup, /不兼容/);
  assert.doesNotMatch(undeclaredMarkup, /settings-plugin-compat-hint/);
});
