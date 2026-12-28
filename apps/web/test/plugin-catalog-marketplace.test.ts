import assert from "node:assert/strict";
import test from "node:test";
import React, { createElement, type ReactElement } from "react";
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
    makePlugin({ id: "p1", category: "agent" }),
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
    category: "agent",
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
      selectedRunner: "test",
      onRetryFailure: () => {},
      onRequestInstall: () => {},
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
      selectedRunner: "test",
      onRetryFailure: () => {},
      onRequestInstall: () => {},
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

test("classifyPluginRegistryUrl and classifyPluginSource distinguish unknown, official default, and custom third-party registries", () => {
  const missingRegistry = classifyPluginRegistryUrl(undefined);
  assert.equal(missingRegistry.kind, "unknown");
  assert.equal(missingRegistry.label, "来源待确认");
  assert.doesNotMatch(missingRegistry.detail, /官方插件|来源校验/);
  assert.equal(classifyPluginRegistryUrl("").kind, "unknown");
  assert.equal(classifyPluginRegistryUrl("   ").kind, "unknown");

  const officialRegistry = classifyPluginRegistryUrl(
    OFFICIAL_PLUGIN_REGISTRY_URL,
  );
  assert.equal(officialRegistry.kind, "official");
  assert.equal(officialRegistry.label, "官方插件源");

  const custom = classifyPluginRegistryUrl(
    "https://registry.example.org/plugins/registry.json",
  );
  assert.equal(custom.kind, "custom");
  assert.equal(custom.host, "registry.example.org");
  assert.match(custom.detail, /第三方/);

  const unknownSource = classifyPluginSource({}, undefined);
  assert.equal(unknownSource.kind, "unknown");
  assert.equal(unknownSource.label, "来源未知");
  assert.equal(classifyPluginSource({}, "").kind, "unknown");
  assert.equal(
    classifyPluginSource(
      {
        sourceUrl:
          "https://github.com/xiaoran7/agenthub-plugins/releases/download/v1/plugin.tar.gz",
      },
      undefined,
    ).kind,
    "unknown",
  );
  const externalWithoutRegistry = classifyPluginSource(
    { sourceUrl: "https://evil.example.net/plugin.json" },
    undefined,
  );
  assert.equal(externalWithoutRegistry.kind, "custom");
  assert.equal(externalWithoutRegistry.host, "evil.example.net");

  assert.equal(
    classifyPluginSource({}, OFFICIAL_PLUGIN_REGISTRY_URL).kind,
    "official",
  );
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

  const unknownCardMarkup = renderToStaticMarkup(
    createElement(CatalogPluginCard, {
      plugin: makePlugin({
        id: "pending-plugin",
        installed: false,
        enabled: false,
      }),
      activeRegistryUrl: undefined,
      busyKey: null,
      isSelectedRunnerOffline: false,
      selectedRunner: "test",
      onRetryFailure: () => {},
      onRequestInstall: () => {},
    }),
  );
  assert.match(
    unknownCardMarkup,
    /<span class="settings-plugin-trust-badge unknown">来源未知<\/span>/,
  );
  assert.doesNotMatch(unknownCardMarkup, /官方源/);
});

test("PluginCatalogToolbar and PluginSettingsSection render search, segmented category filter, neutral unknown trust bar without snapshot, and non-chat section copy", () => {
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
  assert.match(sectionMarkup, /class="settings-plugin-registry-trust unknown"/);
  assert.match(sectionMarkup, /来源待确认/);
  assert.doesNotMatch(sectionMarkup, /官方插件源|安装前已做来源校验/);
  assert.match(sectionMarkup, /aria-label="搜索插件"/);
});

interface HookEffectSlot {
  deps: readonly unknown[] | undefined;
  create: () => void | (() => void);
  cleanup?: (() => void) | undefined;
}

function mountStatefulComponent(renderFn: () => ReactElement): {
  renderMarkup: () => string;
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

  const pendingEffects: number[] = [];
  let idCursor = 0;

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

  const renderMarkup = (): string => {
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
    return renderToStaticMarkup(element);
  };

  return {
    renderMarkup,
    unmount() {
      for (const slot of effectSlots) {
        slot.cleanup?.();
      }
    },
  };
}

test("PluginSettingsSection shows unknown trust while snapshot is missing and transitions to custom warning once custom registry snapshot loads", async () => {
  const originalFetch = globalThis.fetch;
  let resolvePluginsFetch: ((res: Response) => void) | undefined;
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input.toString();
    if (url.includes("/v3/remote/plugins")) {
      return new Promise<Response>((resolve) => {
        resolvePluginsFetch = resolve;
      });
    }
    return new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => {
        reject(new DOMException("Aborted", "AbortError"));
      });
    });
  }) as typeof fetch;

  const customRegistryUrl = "https://plugins.thirdparty.example/registry.json";
  const mounted = mountStatefulComponent(() =>
    PluginSettingsSection({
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

  try {
    const beforeSnapshotMarkup = mounted.renderMarkup();
    assert.match(
      beforeSnapshotMarkup,
      /class="settings-plugin-registry-trust unknown"/,
    );
    assert.match(beforeSnapshotMarkup, /来源待确认/);
    assert.doesNotMatch(beforeSnapshotMarkup, /官方插件源|安装前已做来源校验/);

    assert.ok(
      resolvePluginsFetch,
      "expected /v3/remote/plugins fetch to be initiated",
    );
    const customPlugin = makePlugin({
      id: "thirdparty-tool",
      name: "thirdparty-tool",
      displayName: "Third-Party Tool",
      category: "tool",
      installed: false,
      enabled: false,
      runtimeStatus: "not_installed",
      sourceUrl: "https://plugins.thirdparty.example/thirdparty-tool.json",
    });
    resolvePluginsFetch(
      new Response(
        JSON.stringify({
          plugins: [customPlugin],
          runners: [
            {
              runner: "dev_1",
              registry_url: customRegistryUrl,
              updated_at: "2026-01-01T00:00:00.000Z",
              plugins: [customPlugin],
            },
          ],
        }),
        {
          status: 200,
          headers: { "content-type": "application/json" },
        },
      ),
    );
    await new Promise((r) => setTimeout(r, 0));

    const afterSnapshotMarkup = mounted.renderMarkup();
    assert.match(
      afterSnapshotMarkup,
      /class="settings-plugin-registry-trust custom"/,
    );
    assert.match(
      afterSnapshotMarkup,
      /自定义第三方源 · plugins\.thirdparty\.example/,
    );
    assert.match(
      afterSnapshotMarkup,
      /当前使用第三方插件仓库，安装前请确认来源与代码可信。/,
    );
    assert.match(
      afterSnapshotMarkup,
      /<span class="settings-plugin-trust-badge custom">第三方源 · plugins\.thirdparty\.example<\/span>/,
    );
    assert.doesNotMatch(
      afterSnapshotMarkup,
      /官方插件源|官方源|来源待确认|安装前已做来源校验/,
    );
  } finally {
    mounted.unmount();
    globalThis.fetch = originalFetch;
  }
});
