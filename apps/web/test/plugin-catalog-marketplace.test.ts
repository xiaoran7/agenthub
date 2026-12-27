import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { AgentPlugin } from "@agent-pulse/contracts";

import {
  OFFICIAL_PLUGIN_REGISTRY_URL,
  classifyPluginRegistryUrl,
  classifyPluginSource,
  countPluginsByCategory,
  createPendingPluginUninstall,
  filterPlugins,
  getPluginCapabilityChips,
  getPluginCategoryMeta,
  getPluginUninstallConfirmCopy,
  normalizePluginCategory,
} from "../src/components/settings/plugin-catalog-model";
import { PluginCatalogToolbar } from "../src/components/settings/PluginCatalogToolbar";
import {
  CatalogPluginCard,
  InstalledPluginCard,
} from "../src/components/settings/PluginCardViews";
import { PluginSettingsSection } from "../src/components/PluginSettingsSection";

function makePlugin(overrides: Partial<AgentPlugin> = {}): AgentPlugin {
  return {
    id: "gemini-cli",
    name: "gemini-cli",
    displayName: "Gemini CLI",
    description: "Google Gemini coding agent adapter",
    category: "acp",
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

test("normalizePluginCategory and countPluginsByCategory map acp/agent, gateway, and tool consistently", () => {
  assert.equal(normalizePluginCategory("acp"), "agent");
  assert.equal(normalizePluginCategory("agent"), "agent");
  assert.equal(normalizePluginCategory("AGENT"), "agent");
  assert.equal(normalizePluginCategory("gateway"), "gateway");
  assert.equal(normalizePluginCategory("tool"), "tool");
  assert.equal(normalizePluginCategory(undefined), "agent");

  assert.deepEqual(getPluginCategoryMeta("acp"), {
    key: "agent",
    label: "智能体",
  });
  assert.deepEqual(getPluginCategoryMeta("gateway"), {
    key: "gateway",
    label: "网关",
  });
  assert.deepEqual(getPluginCategoryMeta("tool"), {
    key: "tool",
    label: "工具",
  });

  const plugins = [
    makePlugin({ id: "p1", category: "acp" }),
    makePlugin({ id: "p2", category: "agent" }),
    makePlugin({ id: "p3", category: "gateway" }),
    makePlugin({ id: "p4", category: "tool" }),
  ];
  assert.deepEqual(countPluginsByCategory(plugins), {
    all: 4,
    agent: 2,
    gateway: 1,
    tool: 1,
  });
});

test("filterPlugins filters installed and catalog plugins by keyword and normalized category", () => {
  const agentPlugin = makePlugin({
    id: "gemini-cli",
    name: "gemini-cli",
    displayName: "Gemini CLI",
    category: "acp",
    description: "Interactive coding agent",
  });
  const gatewayPlugin = makePlugin({
    id: "wechat-bridge",
    name: "wechat-bridge",
    displayName: "WeChat Bridge",
    category: "gateway",
    description: "Relay notifications to WeChat",
  });
  const toolPlugin = makePlugin({
    id: "browser-mcp",
    name: "browser-mcp",
    displayName: "Browser Inspector",
    category: "tool",
    description: "DOM inspection utility",
    aliases: ["devtools"],
  });
  const all = [agentPlugin, gatewayPlugin, toolPlugin];

  assert.deepEqual(
    filterPlugins(all, "", "agent").map((p) => p.id),
    ["gemini-cli"],
  );
  assert.deepEqual(
    filterPlugins(all, "", "gateway").map((p) => p.id),
    ["wechat-bridge"],
  );
  assert.deepEqual(
    filterPlugins(all, "", "tool").map((p) => p.id),
    ["browser-mcp"],
  );
  assert.deepEqual(
    filterPlugins(all, "wechat", "all").map((p) => p.id),
    ["wechat-bridge"],
  );
  assert.deepEqual(
    filterPlugins(all, "devtools", "tool").map((p) => p.id),
    ["browser-mcp"],
  );
  assert.deepEqual(
    filterPlugins(all, "网关", "all").map((p) => p.id),
    ["wechat-bridge"],
  );
  assert.deepEqual(filterPlugins(all, "wechat", "tool"), []);
});

test("getPluginCapabilityChips uses strict === true checks so undefined capabilities emit no chat chips", () => {
  assert.deepEqual(getPluginCapabilityChips({}), []);
  assert.deepEqual(
    getPluginCapabilityChips({
      capabilities: {
        discover: true,
        launch: false,
        resume: true,
        models: false,
        history: false,
        approvals: true,
      },
    }),
    ["发现会话", "恢复会话", "审批交互"],
  );
});

test("InstalledPluginCard and CatalogPluginCard render category badges, strict capability chips, and trust badges", () => {
  const gatewayInstalled = makePlugin({
    id: "wechat-bridge",
    name: "wechat-bridge",
    displayName: "WeChat Bridge",
    category: "gateway",
    description: "Message relay gateway",
  });
  const gatewayMarkup = renderToStaticMarkup(
    createElement(InstalledPluginCard, {
      plugin: gatewayInstalled,
      busyKey: null,
      selectedRunner: "dev_1",
      isSelectedRunnerOffline: false,
      onToggle: () => {},
      onRequestUninstall: () => {},
    }),
  );
  assert.match(
    gatewayMarkup,
    /<span class="settings-plugin-category gateway">网关<\/span>/,
  );
  assert.doesNotMatch(
    gatewayMarkup,
    /发现会话|远程启动|恢复会话|模型列表|历史消息|审批交互/,
  );

  const agentCatalog = makePlugin({
    id: "codex-ext",
    name: "codex-ext",
    displayName: "Codex Extension",
    category: "agent",
    installed: false,
    enabled: false,
    runtimeStatus: "not_installed",
    sourceUrl:
      "https://raw.githubusercontent.com/xiaoran7/agenthub-plugins/main/plugins/codex-ext.json",
    capabilities: {
      discover: true,
      launch: true,
      resume: false,
      models: true,
      history: false,
      approvals: false,
    },
  });
  const officialCatalogMarkup = renderToStaticMarkup(
    createElement(CatalogPluginCard, {
      plugin: agentCatalog,
      activeRegistryUrl: OFFICIAL_PLUGIN_REGISTRY_URL,
      busyKey: null,
      isSelectedRunnerOffline: false,
      onInstall: () => {},
    }),
  );
  assert.match(
    officialCatalogMarkup,
    /<span class="settings-plugin-category agent">智能体<\/span>/,
  );
  assert.match(
    officialCatalogMarkup,
    /<span class="settings-plugin-trust-badge official">官方源<\/span>/,
  );
  assert.match(officialCatalogMarkup, /发现会话/);
  assert.match(officialCatalogMarkup, /远程启动/);
  assert.match(officialCatalogMarkup, /模型列表/);
  assert.doesNotMatch(officialCatalogMarkup, /恢复会话|历史消息|审批交互/);

  const toolCatalog = makePlugin({
    id: "custom-tool",
    name: "custom-tool",
    displayName: "Custom Tool",
    category: "tool",
    installed: false,
    enabled: false,
    runtimeStatus: "not_installed",
    sourceUrl: "https://plugins.thirdparty.example/custom-tool.json",
  });
  const customCatalogMarkup = renderToStaticMarkup(
    createElement(CatalogPluginCard, {
      plugin: toolCatalog,
      activeRegistryUrl: "https://plugins.thirdparty.example/registry.json",
      busyKey: null,
      isSelectedRunnerOffline: false,
      onInstall: () => {},
    }),
  );
  assert.match(
    customCatalogMarkup,
    /<span class="settings-plugin-category tool">工具<\/span>/,
  );
  assert.match(
    customCatalogMarkup,
    /<span class="settings-plugin-trust-badge custom">第三方源 · plugins\.thirdparty\.example<\/span>/,
  );
  assert.doesNotMatch(
    customCatalogMarkup,
    /发现会话|远程启动|恢复会话|模型列表|历史消息|审批交互/,
  );
});

test("getPluginUninstallConfirmCopy uses category-aware copy so gateway and tool plugins never mention session launch/resume", () => {
  const gatewayPending = createPendingPluginUninstall(
    "dev_1",
    makePlugin({
      id: "gw-1",
      displayName: "Feishu Gateway",
      category: "gateway",
    }),
    [{ device_id: "dev_1", display_name: "Studio Mac", online: true }],
  );
  assert.ok(gatewayPending);
  const gatewayCopy = getPluginUninstallConfirmCopy(gatewayPending, false);
  assert.match(gatewayCopy.description, /网关插件/);
  assert.doesNotMatch(gatewayCopy.description, /发起或恢复会话/);

  const toolPending = createPendingPluginUninstall(
    "dev_1",
    makePlugin({
      id: "tool-1",
      displayName: "Browser Tool",
      category: "tool",
    }),
    [{ device_id: "dev_1", display_name: "Studio Mac", online: true }],
  );
  assert.ok(toolPending);
  const toolCopy = getPluginUninstallConfirmCopy(toolPending, false);
  assert.match(toolCopy.description, /工具插件/);
  assert.doesNotMatch(toolCopy.description, /发起或恢复会话/);

  const agentCopy = getPluginUninstallConfirmCopy(
    { pluginName: "Gemini CLI", runnerLabel: "Studio Mac", category: "acp" },
    false,
  );
  assert.match(agentCopy.description, /智能体插件/);
  assert.match(agentCopy.description, /发起或恢复会话/);
});

test("classifyPluginRegistryUrl and classifyPluginSource distinguish official default from custom third-party registries", () => {
  assert.equal(classifyPluginRegistryUrl(undefined).kind, "official");
  assert.equal(classifyPluginRegistryUrl("").kind, "official");
  assert.equal(
    classifyPluginRegistryUrl(OFFICIAL_PLUGIN_REGISTRY_URL).kind,
    "official",
  );

  const custom = classifyPluginRegistryUrl(
    "https://registry.example.org/plugins/registry.json",
  );
  assert.equal(custom.kind, "custom");
  assert.equal(custom.host, "registry.example.org");
  assert.match(custom.detail, /第三方/);

  assert.equal(
    classifyPluginSource(
      {
        sourceUrl:
          "https://github.com/xiaoran7/agenthub-plugins/releases/download/v1/plugin.tar.gz",
      },
      OFFICIAL_PLUGIN_REGISTRY_URL,
    ).kind,
    "official",
  );
  const externalInOfficial = classifyPluginSource(
    { sourceUrl: "https://evil.example.net/xiaoran7/agenthub-plugins/a.json" },
    OFFICIAL_PLUGIN_REGISTRY_URL,
  );
  assert.equal(externalInOfficial.kind, "custom");
  assert.equal(externalInOfficial.host, "evil.example.net");
});

test("PluginCatalogToolbar and PluginSettingsSection render search, segmented category filter, official trust bar, and non-chat section copy", () => {
  const toolbarMarkup = renderToStaticMarkup(
    createElement(PluginCatalogToolbar, {
      query: "gw",
      onQueryChange: () => {},
      categoryFilter: "gateway",
      onCategoryFilterChange: () => {},
      counts: { all: 5, agent: 2, gateway: 2, tool: 1 },
    }),
  );
  assert.match(toolbarMarkup, /aria-label="搜索插件"/);
  assert.match(toolbarMarkup, /aria-label="清空插件搜索"/);
  assert.match(toolbarMarkup, /aria-label="按插件类型筛选"/);
  assert.match(toolbarMarkup, /aria-pressed="true"[^>]*><span>网关<\/span>/);

  const sectionMarkup = renderToStaticMarkup(
    createElement(PluginSettingsSection, {
      config: { gatewayBase: "https://gateway.example.test", userId: "u1" },
      identity: { userId: "u1" },
      devices: [
        {
          device_id: "dev_1",
          display_name: "Studio Mac",
          online: true,
          revoked: false,
          created_at: "2026-01-01T00:00:00.000Z",
          last_seen_at: "2026-01-01T00:00:00.000Z",
        },
      ],
      onEnsureDevices: () => {},
    }),
  );
  assert.match(sectionMarkup, /智能体、网关与工具扩展插件/);
  assert.doesNotMatch(sectionMarkup, /其他扩展智能体/);
  assert.match(sectionMarkup, /官方插件源/);
  assert.match(sectionMarkup, /aria-label="搜索插件"/);
});
