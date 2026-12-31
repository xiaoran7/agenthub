import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { get as httpGet } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { WebSocket } from "ws";
import { InMemoryAccountStore, SessionAuthenticator } from "../src/accounts.js";
import { createGatewayApp } from "../src/app.js";
import { BearerTokenAuthenticator } from "../src/auth.js";
import {
  isForbiddenHost,
  isSafeHttpsRegistryUrl,
} from "../src/remote-plugin-ssrf.js";
import {
  PendingPluginCommandBroker,
  normalizePluginItem,
  normalizePluginList,
  parsePluginStateFrame,
} from "../src/remote-plugins.js";
import { RemoteContentStore, RemoteStoreError } from "../src/remote-store.js";
import { InMemoryGatewayStore } from "../src/store.js";
import type { RemotePluginsResponse } from "@agent-pulse/contracts";
import {
  connectRunnerWs,
  makeDevice,
  makeRunnerKeys,
  sessionCookie,
  setupTeamOwnerAndMember,
} from "./test-helpers.js";

test("Runner-authoritative plugins API: ready sync, intermediate downloading state, action relay, and toggle", async () => {
  const dir = mkdtempSync(join(tmpdir(), "agenthub-plugins-"));
  const database = join(dir, "gateway.db");
  const devices = new InMemoryGatewayStore();
  const remoteContent = new RemoteContentStore(database);
  const token = "a".repeat(32);
  const owner = "test-owner-plugins";
  const runnerId = "dev_" + "c".repeat(32);
  const { keys, publicKey } = makeRunnerKeys();
  await devices.registerDevice(owner, runnerId, publicKey);

  const app = createGatewayApp({
    store: devices,
    authenticator: new BearerTokenAuthenticator(owner, token),
    remoteContent,
  });

  let ws: WebSocket | undefined;
  try {
    const address = await app.listen({ port: 0, host: "127.0.0.1" });
    const authHeaders = { authorization: `Bearer ${token}` };

    // 1. Before Runner connects: zero hardcoded plugins exist on Gateway.
    const initialRes = await app.inject({
      method: "GET",
      url: "/v3/remote/plugins",
      headers: authHeaders,
    });
    assert.equal(initialRes.statusCode, 200);
    const initialBody = JSON.parse(initialRes.body) as RemotePluginsResponse;
    assert.deepEqual(initialBody.plugins, []);
    assert.deepEqual(initialBody.runners, []);

    // 2. Offline Runner returns 503 runner_offline.
    const offlineAction = await app.inject({
      method: "POST",
      url: `/v3/remote/runners/${runnerId}/plugins/action`,
      headers: authHeaders,
      payload: { action: "refresh_catalog" },
    });
    assert.equal(offlineAction.statusCode, 503);

    // 3. Connect Runner with plugins_v2 capability and send ready.plugins.
    const conn = await connectRunnerWs(
      address,
      runnerId,
      "gen-1",
      ["plugins", "plugins_v2"],
      keys.privateKey,
    );
    ws = conn.ws;
    const { frames, nextFrame } = conn;
    // Gateway must never push legacy plugins_sync when Runner is authoritative.
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(
      frames.some((f) => f.type === "plugins_sync"),
      false,
    );

    const zcodePlugin = {
      id: "zcode",
      name: "ZCode",
      displayName: "ZCode",
      category: "agent",
      description: "ACP ZCode adapter",
      version: "1.0.0",
      installedVersion: "1.0.0",
      installed: true,
      enabled: true,
      runtimeStatus: "ready",
      available: true,
      updatedAt: "2026-11-20T00:00:00Z",
    };
    const grokCatalog = {
      id: "grok_build",
      name: "Grok",
      displayName: "Grok",
      category: "agent",
      description: "ACP Grok adapter",
      version: "1.0.0",
      installed: false,
      enabled: false,
      runtimeStatus: "not_installed",
      updatedAt: "2026-11-20T00:00:00Z",
    };
    ws.send(
      JSON.stringify({
        type: "data",
        seq: 1,
        payload: {
          type: "ready",
          host_generation: "gen-1",
          workspaces: ["ws-demo-" + "a".repeat(16)],
          sessions: [],
          plugins: [zcodePlugin, grokCatalog],
        },
      }),
    );
    await nextFrame("ack");

    const listRes = await app.inject({
      method: "GET",
      url: `/v3/remote/plugins?runner=${runnerId}`,
      headers: authHeaders,
    });
    assert.equal(listRes.statusCode, 200);
    const listData = JSON.parse(listRes.body) as RemotePluginsResponse;
    assert.equal(listData.plugins.length, 2);
    assert.equal(
      listData.plugins.find((p) => p.id === "grok_build")?.runtimeStatus,
      "not_installed",
    );
    assert.equal(listData.runners.length, 1);
    assert.equal(listData.runners[0]!.runner, runnerId);

    // 4. Relay install action -> intermediate downloading frame -> terminal ready frame.
    let installSettled = false;
    const installPromise = app
      .inject({
        method: "POST",
        url: `/v3/remote/runners/${runnerId}/plugins/action`,
        headers: authHeaders,
        payload: { action: "install", plugin_id: "grok_build" },
      })
      .then((res) => {
        installSettled = true;
        return res;
      });

    const cmd1 = await nextFrame("plugin_command");
    assert.equal(cmd1.action, "install");
    assert.equal(cmd1.plugin_id, "grok_build");
    assert.equal(typeof cmd1.request_id, "string");

    ws.send(
      JSON.stringify({
        type: "plugin_state",
        request_id: cmd1.request_id,
        registry_url: "https://example.com/registry.json",
        plugins: [
          zcodePlugin,
          { ...grokCatalog, runtimeStatus: "downloading" },
        ],
      }),
    );
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(
      installSettled,
      false,
      "intermediate downloading frame must not settle HTTP request",
    );

    ws.send(
      JSON.stringify({
        type: "plugin_state",
        request_id: cmd1.request_id,
        registry_url: "https://example.com/registry.json",
        ok: true,
        plugins: [
          zcodePlugin,
          {
            ...grokCatalog,
            installed: true,
            enabled: true,
            installedVersion: "1.0.0",
            runtimeStatus: "ready",
            available: true,
          },
        ],
      }),
    );

    const installRes = await installPromise;
    assert.equal(installRes.statusCode, 200);
    const installBody = JSON.parse(installRes.body) as {
      ok: boolean;
      plugins: Array<{ id: string; installed: boolean; enabled: boolean }>;
    };
    assert.equal(installBody.ok, true);
    assert.equal(
      installBody.plugins.find((p) => p.id === "grok_build")?.installed,
      true,
    );

    // 5. Legacy /v3/remote/plugins/:id/toggle relays via plugin_command.
    const togglePromise = app.inject({
      method: "POST",
      url: "/v3/remote/plugins/grok_build/toggle",
      headers: authHeaders,
      payload: { enabled: false },
    });
    const cmd2 = await nextFrame("plugin_command");
    assert.equal(cmd2.action, "toggle");
    assert.equal(cmd2.plugin_id, "grok_build");
    assert.equal(cmd2.enabled, false);
    ws.send(
      JSON.stringify({
        type: "plugin_state",
        request_id: cmd2.request_id,
        ok: true,
        plugins: [
          zcodePlugin,
          {
            ...grokCatalog,
            installed: true,
            enabled: false,
            runtimeStatus: "disabled",
          },
        ],
      }),
    );
    const toggleRes = await togglePromise;
    assert.equal(toggleRes.statusCode, 200);
    const toggleBody = JSON.parse(toggleRes.body) as {
      plugin: { id: string; enabled: boolean; runtimeStatus: string };
    };
    assert.equal(toggleBody.plugin.id, "grok_build");
    assert.equal(toggleBody.plugin.enabled, false);
    assert.equal(toggleBody.plugin.runtimeStatus, "disabled");

    // 6. Security validations on plugin actions & legacy toggle.
    const srcRes = await app.inject({
      method: "POST",
      url: `/v3/remote/runners/${runnerId}/plugins/action`,
      headers: authHeaders,
      payload: {
        action: "install",
        plugin_id: "grok_build",
        source_url: "http://127.0.0.1:9000/evil",
      },
    });
    assert.equal(srcRes.statusCode, 400);
    assert.equal(
      (JSON.parse(srcRes.body) as { error: string }).error,
      "remote_source_url_unsupported",
    );

    const ssrfRes = await app.inject({
      method: "POST",
      url: `/v3/remote/runners/${runnerId}/plugins/action`,
      headers: authHeaders,
      payload: {
        action: "set_registry",
        registry_url: "https://169.254.169.254/registry.json",
      },
    });
    assert.equal(ssrfRes.statusCode, 400);
    assert.equal(
      (JSON.parse(ssrfRes.body) as { error: string }).error,
      "invalid_plugin_registry_url",
    );

    const badToggle = await app.inject({
      method: "POST",
      url: "/v3/remote/plugins/BAD_ID!/toggle",
      headers: authHeaders,
      payload: { enabled: true },
    });
    assert.equal(badToggle.statusCode, 400);

    const foreignRunnerToggle = await app.inject({
      method: "POST",
      url: "/v3/remote/plugins/grok_build/toggle",
      headers: authHeaders,
      payload: { enabled: true, runner: "dev_nonexistent" },
    });
    assert.equal(foreignRunnerToggle.statusCode, 404);

    // 7. plugin_state pushes an `event: plugins` wakeup on /v3/remote/stream.
    const sseAbort = new AbortController();
    const sseRes = await fetch(`${address}/v3/remote/stream`, {
      headers: authHeaders,
      signal: sseAbort.signal,
    });
    assert.equal(sseRes.status, 200);
    const reader = sseRes.body!.getReader();
    const dec = new TextDecoder();
    let sseBuf = "";
    ws.send(
      JSON.stringify({
        type: "plugin_state",
        registry_url: "https://example.com/registry.json",
        plugins: [zcodePlugin],
      }),
    );
    const deadline = Date.now() + 2000;
    while (Date.now() < deadline && !sseBuf.includes("event: plugins")) {
      const chunk = await reader.read();
      if (chunk.done) break;
      sseBuf += dec.decode(chunk.value, { stream: true });
    }
    sseAbort.abort();
    assert.ok(
      sseBuf.includes("event: plugins") && sseBuf.includes(runnerId),
      `expected event: plugins for ${runnerId}, got: ${sseBuf}`,
    );

    // 8. Expanded / mapped IPv6 SSRF hosts must all be rejected with 400.
    for (const badHostUrl of [
      "https://[::ffff:127.0.0.1]/registry.json",
      "https://[::ffff:169.254.169.254]/registry.json",
      "https://[0:0:0:0:0:0:0:1]/registry.json",
      "https://[feb0::1]/registry.json",
      "https://[ff02::1]/registry.json",
    ]) {
      const badV6 = await app.inject({
        method: "POST",
        url: `/v3/remote/runners/${runnerId}/plugins/action`,
        headers: authHeaders,
        payload: { action: "set_registry", registry_url: badHostUrl },
      });
      assert.equal(badV6.statusCode, 400, `expected 400 for ${badHostUrl}`);
      assert.equal(
        (JSON.parse(badV6.body) as { error: string }).error,
        "invalid_plugin_registry_url",
      );
    }

    // 9. sessionPrefixes passes cleanly through plugin_state and GET /v3/remote/plugins.
    ws.send(
      JSON.stringify({
        type: "plugin_state",
        registry_url: "HTTPS://Example.COM/registry.json",
        plugins: [
          {
            ...zcodePlugin,
            sessionPrefix: "zcode_",
            sessionPrefixes: ["zcode_", "sess_"],
          },
        ],
      }),
    );
    let prefixBody: RemotePluginsResponse | undefined;
    const pollUntil = Date.now() + 2000;
    while (Date.now() < pollUntil) {
      const r = await app.inject({
        method: "GET",
        url: "/v3/remote/plugins",
        headers: authHeaders,
      });
      const parsed = JSON.parse(r.body) as RemotePluginsResponse;
      if (
        parsed.plugins
          .find((p) => p.id === "zcode")
          ?.sessionPrefixes?.includes("sess_")
      ) {
        prefixBody = parsed;
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    assert.deepEqual(
      prefixBody?.plugins.find((p) => p.id === "zcode")?.sessionPrefixes,
      ["zcode_", "sess_"],
    );

    // 10. Revoking a runner removes its plugin state and hides stale rows.
    const revokeRes = await app.inject({
      method: "DELETE",
      url: `/v1/devices/${runnerId}`,
      headers: authHeaders,
    });
    assert.equal(revokeRes.statusCode, 204);
    const afterRevoke = await app.inject({
      method: "GET",
      url: "/v3/remote/plugins",
      headers: authHeaders,
    });
    assert.equal(afterRevoke.statusCode, 200);
    assert.deepEqual(JSON.parse(afterRevoke.body), {
      plugins: [],
      runners: [],
    });

    // Even if a stale cache row reappears for the revoked runner, active runner filtering drops it.
    remoteContent.saveRunnerPlugins(owner, runnerId, undefined, [
      zcodePlugin as never,
    ]);
    const stillHidden = await app.inject({
      method: "GET",
      url: "/v3/remote/plugins",
      headers: authHeaders,
    });
    assert.deepEqual(JSON.parse(stillHidden.body), {
      plugins: [],
      runners: [],
    });
  } finally {
    ws?.close();
    await app.close();
    remoteContent.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("plugin SSRF guard blocks trailing dots, single-label hosts, reserved IPv4/IPv6, 6to4/Teredo, and private insecure URLs; normalizePluginList bounds output", () => {
  const blockedUrls = [
    "https://localhost./registry.json",
    "https://example.com./registry.json",
    "https://127.0.0.1./registry.json",
    "https://metadata/registry.json",
    "https://redis/registry.json",
    "https://192.0.0.1/registry.json",
    "https://198.18.0.1/registry.json",
    "https://198.19.255.254/registry.json",
    "https://[64:ff9b::127.0.0.1]/registry.json",
    "https://[64:ff9b:1::1]/registry.json",
    "https://[::ffff:0:127.0.0.1]/registry.json",
    "https://[fec0::1]/registry.json",
    "https://[100::1]/registry.json",
    "https://[::ffff:198.18.0.1]/registry.json",
    "https://[2002:7f00:0001::1]/registry.json",
    "https://[2001:0000:4136:e378:8000:63bf:3fff:fdd2]/registry.json",
  ];
  for (const url of blockedUrls) {
    assert.equal(
      isSafeHttpsRegistryUrl(url),
      false,
      `expected SSRF guard to reject ${url}`,
    );
  }
  assert.equal(isForbiddenHost("metadata"), true);
  assert.equal(isForbiddenHost("example.com."), true);
  assert.equal(isForbiddenHost("registry.example.com"), false);
  assert.equal(
    isSafeHttpsRegistryUrl("https://registry.example.com/plugins.json"),
    true,
  );
  assert.equal(
    isSafeHttpsRegistryUrl("https://[2606:4700:4700::1111]/plugins.json"),
    true,
  );

  const prevInsecure = process.env.AGENTHUB_ALLOW_INSECURE_PLUGIN_REGISTRY;
  process.env.AGENTHUB_ALLOW_INSECURE_PLUGIN_REGISTRY = "1";
  try {
    assert.equal(
      isSafeHttpsRegistryUrl("http://plugins.example.com/registry.json"),
      true,
    );
    assert.equal(
      isSafeHttpsRegistryUrl("http://169.254.169.254/latest/meta-data/"),
      false,
    );
    assert.equal(
      isSafeHttpsRegistryUrl("http://127.0.0.1:8080/registry.json"),
      false,
    );
  } finally {
    if (prevInsecure === undefined) {
      delete process.env.AGENTHUB_ALLOW_INSECURE_PLUGIN_REGISTRY;
    } else {
      process.env.AGENTHUB_ALLOW_INSECURE_PLUGIN_REGISTRY = prevInsecure;
    }
  }

  const normalized = normalizePluginList(
    Array.from({ length: 150 }, (_, i) => ({
      id: `plg_${i}`,
      name: "N".repeat(400),
      description: "D".repeat(3000),
      icon: "I".repeat(3000),
    })),
  );
  assert.equal(normalized.length, 128);
  assert.equal(normalized[0]!.name.length, 256);
  assert.equal(normalized[0]!.description.length, 2048);
  assert.equal(normalized[0]!.icon?.length, 2048);
});

test("PendingPluginCommandBroker caps per-runner at 8, cleans up on abort, avoids unrelated runner fallback, notifies SSE on plugin_status, and rejects on eviction", async () => {
  const broker = new PendingPluginCommandBroker(8, 256);
  const pending: Array<Promise<unknown>> = [];
  for (let i = 0; i < 8; i += 1) {
    pending.push(broker.register(`req-${i}`, "dev_r1", 5_000).catch(() => {}));
  }
  assert.throws(
    () => broker.register("req-9", "dev_r1", 5_000),
    (err: unknown) =>
      err instanceof RemoteStoreError && err.code === "plugin_busy",
  );
  broker.rejectAll("cleanup");
  await Promise.all(pending);
  assert.equal(broker.pendingCount, 0);

  const devices = new InMemoryGatewayStore();
  const content = new RemoteContentStore(":memory:");
  const dev = makeDevice("plugins-broker-dev");
  const token = "k".repeat(32);
  const owner = "owner-m2";
  await devices.registerDevice(owner, dev.deviceId, dev.publicKey);

  const app = createGatewayApp({
    store: devices,
    remoteContent: content,
    authenticator: new BearerTokenAuthenticator(owner, token),
  });
  let ws: WebSocket | undefined;
  try {
    const addr = await app.listen({ host: "127.0.0.1", port: 0 });
    const authHeaders = { authorization: `Bearer ${token}` };
    const conn = await connectRunnerWs(
      addr,
      dev.deviceId,
      "gen-m2",
      ["plugins", "plugins_v2"],
      dev.privateKey,
    );
    ws = conn.ws;

    ws.send(
      JSON.stringify({
        type: "data",
        seq: 1,
        payload: {
          type: "ready",
          host_generation: "gen-m2",
          workspaces: [],
          sessions: [],
          plugins: [
            {
              id: "zcode",
              name: "ZCode",
              displayName: "ZCode",
              installed: true,
              enabled: true,
              runtimeStatus: "idle",
            },
          ],
        },
      }),
    );
    await conn.nextFrame("ack");

    // Toggle for unknown plugin without explicit runner returns 503 instead of hitting unrelated runner
    const badToggle = await app.inject({
      method: "POST",
      url: "/v3/remote/plugins/other_plugin/toggle",
      headers: authHeaders,
      payload: { enabled: true },
    });
    assert.equal(badToggle.statusCode, 503);
    assert.equal(
      conn.frames.some((f) => f.type === "plugin_command"),
      false,
    );

    // 9 sequential aborted HTTP requests clean up slots so none hit 429
    for (let i = 0; i < 9; i += 1) {
      const ac = new AbortController();
      const reqPromise = fetch(
        `${addr}/v3/remote/runners/${dev.deviceId}/plugins/action`,
        {
          method: "POST",
          headers: { ...authHeaders, "content-type": "application/json" },
          body: JSON.stringify({ action: "refresh_catalog" }),
          signal: ac.signal,
        },
      ).catch(() => null);
      await conn.nextFrame("plugin_command");
      ac.abort();
      await reqPromise;
      await new Promise((r) => setTimeout(r, 15));
    }

    // plugin_status pushes event: plugins on /v3/remote/stream
    let sseBuf = "";
    const sseReq = httpGet(`${addr}/v3/remote/stream`, {
      headers: authHeaders,
      agent: false,
    });
    await new Promise<void>((resolve, reject) => {
      sseReq.on("error", reject);
      sseReq.on("response", (res) => {
        if (res.statusCode !== 200) {
          reject(new Error(`unexpected SSE status ${res.statusCode}`));
          return;
        }
        res.setEncoding("utf8");
        res.on("data", (chunk: string) => {
          sseBuf += chunk;
        });
        resolve();
      });
    });
    ws.send(
      JSON.stringify({
        type: "data",
        seq: 2,
        payload: {
          type: "plugin_status",
          plugin_id: "zcode",
          runtime_status: "running",
        },
      }),
    );
    await conn.nextFrame("ack");
    const deadline = Date.now() + 2_000;
    while (Date.now() < deadline && !sseBuf.includes("event: plugins")) {
      await new Promise((r) => setTimeout(r, 15));
    }
    sseReq.destroy();
    assert.ok(
      sseBuf.includes("event: plugins") && sseBuf.includes(dev.deviceId),
      `expected event: plugins on plugin_status, got: ${sseBuf}`,
    );

    // Revoking device in store + /v3/remote/sessions eviction rejects pending plugin action with 503
    const actionPromise = app.inject({
      method: "POST",
      url: `/v3/remote/runners/${dev.deviceId}/plugins/action`,
      headers: authHeaders,
      payload: { action: "refresh_catalog" },
    });
    await conn.nextFrame("plugin_command");
    await devices.revokeDevice(owner, dev.deviceId);
    const sessionsRes = await app.inject({
      method: "GET",
      url: "/v3/remote/sessions",
      headers: authHeaders,
    });
    assert.equal(sessionsRes.statusCode, 200);
    const actionRes = await actionPromise;
    assert.equal(actionRes.statusCode, 503);
    assert.equal(actionRes.json().error, "runner_offline");
  } finally {
    ws?.terminate();
    content.close();
    await app.close();
  }
});

test("ready frame with valid A1 plugins and sessions syncs cleanly; raw legacy custom category is rejected without corrupting synced state", async () => {
  const dir = mkdtempSync(join(tmpdir(), "agenthub-plugins-ready-a1-"));
  const database = join(dir, "gateway.db");
  const devices = new InMemoryGatewayStore();
  const remoteContent = new RemoteContentStore(database);
  const token = "b".repeat(32);
  const owner = "test-owner-ready-a1";
  const runnerId = "dev_" + "e".repeat(32);
  const { keys, publicKey } = makeRunnerKeys();
  await devices.registerDevice(owner, runnerId, publicKey);

  const app = createGatewayApp({
    store: devices,
    authenticator: new BearerTokenAuthenticator(owner, token),
    remoteContent,
  });

  let ws: WebSocket | undefined;
  try {
    const address = await app.listen({ port: 0, host: "127.0.0.1" });
    const authHeaders = { authorization: `Bearer ${token}` };
    const conn = await connectRunnerWs(
      address,
      runnerId,
      "gen-a1-1",
      ["plugins", "plugins_v2"],
      keys.privateKey,
    );
    ws = conn.ws;

    const wsId = "ws-demo-" + "a".repeat(16);
    const validPlugins = [
      {
        id: "valid_agent",
        name: "Valid Agent",
        displayName: "Valid Agent",
        category: "agent",
        description: "ACP agent plugin",
        version: "1.0.0",
        installedVersion: "1.0.0",
        installed: true,
        enabled: true,
        runtimeStatus: "ready",
        available: true,
        capabilities: {
          discover: true,
          launch: true,
          resume: true,
          models: true,
          history: true,
          approvals: false,
        },
        updatedAt: "2026-12-26T00:00:00Z",
      },
      {
        id: "ro_tool",
        name: "Read-Only Tool",
        displayName: "Read-Only Tool",
        category: "tool",
        description: "Read-only tool plugin",
        version: "1.0.0",
        installedVersion: "1.0.0",
        installed: true,
        enabled: true,
        runtimeStatus: "ready",
        available: true,
        capabilities: {
          discover: true,
          launch: false,
          resume: false,
          models: false,
          history: true,
          approvals: false,
        },
        updatedAt: "2026-12-26T00:00:00Z",
      },
      {
        id: "gw_bridge",
        name: "Gateway Bridge",
        displayName: "Gateway Bridge",
        category: "gateway",
        description: "Non-session gateway plugin",
        version: "1.0.0",
        installedVersion: "1.0.0",
        installed: true,
        enabled: true,
        runtimeStatus: "ready",
        available: true,
        capabilities: {
          discover: false,
          launch: false,
          resume: false,
          models: false,
          history: false,
          approvals: false,
        },
        updatedAt: "2026-12-26T00:00:00Z",
      },
    ];

    ws.send(
      JSON.stringify({
        type: "data",
        seq: 1,
        payload: {
          type: "ready",
          host_generation: "gen-a1-1",
          workspaces: [wsId],
          sessions: [
            {
              hub_session_id: "hub-valid-1",
              provider_session_id: "codex-valid-1",
              workspace_path: wsId,
              host_generation: "gen-a1-1",
              control_connected: true,
              execution_state: "idle",
              current_turn_id: null,
            },
          ],
          plugins: validPlugins,
        },
      }),
    );
    await conn.nextFrame("ack");

    const sessionsRes = await app.inject({
      method: "GET",
      url: "/v3/remote/sessions",
      headers: authHeaders,
    });
    assert.equal(sessionsRes.statusCode, 200);
    const sessionsBody = sessionsRes.json() as {
      sessions: Array<{ binding: { hub_session_id: string } }>;
    };
    assert.ok(
      sessionsBody.sessions.some(
        (s) => s.binding.hub_session_id === "hub-valid-1",
      ),
      "valid session in ready frame must sync cleanly",
    );

    const pluginsRes = await app.inject({
      method: "GET",
      url: "/v3/remote/plugins",
      headers: authHeaders,
    });
    assert.equal(pluginsRes.statusCode, 200);
    const pluginsBody = pluginsRes.json() as RemotePluginsResponse;
    assert.deepEqual(
      pluginsBody.plugins.map((p) => `${p.id}:${p.category}`).sort(),
      ["gw_bridge:gateway", "ro_tool:tool", "valid_agent:agent"],
    );

    // An unfiltered raw ready frame containing legacy `category: "custom"` must still be
    // rejected by Gateway with invalid_ready without clobbering already-synced sessions/plugins.
    assert.throws(
      () =>
        remoteContent.receive(
          owner,
          runnerId,
          2,
          {
            type: "ready",
            host_generation: "gen-a1-1",
            workspaces: [wsId],
            sessions: [],
            plugins: [
              ...validPlugins,
              {
                id: "legacy_custom",
                name: "Legacy Custom",
                category: "custom",
              },
            ],
          },
          "gen-a1-1",
        ),
      (err: unknown) =>
        err instanceof RemoteStoreError && err.code === "invalid_ready",
    );

    const sessionsAfterRes = await app.inject({
      method: "GET",
      url: "/v3/remote/sessions",
      headers: authHeaders,
    });
    assert.equal(sessionsAfterRes.statusCode, 200);
    const sessionsAfterBody = sessionsAfterRes.json() as {
      sessions: Array<{ binding: { hub_session_id: string } }>;
    };
    assert.ok(
      sessionsAfterBody.sessions.some(
        (s) => s.binding.hub_session_id === "hub-valid-1",
      ),
      "previously synced valid session must remain intact after rejected raw frame",
    );
  } finally {
    ws?.terminate();
    remoteContent.close();
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("plugin install action forwards explicit enabled flag and preserves omitted enabled for reinstall state from request body to response snapshot", async () => {
  const devices = new InMemoryGatewayStore();
  const content = new RemoteContentStore(":memory:");
  const dev = makeDevice("plugins-install-enabled-dev");
  const token = "e".repeat(32);
  const owner = "owner-install-enabled";
  await devices.registerDevice(owner, dev.deviceId, dev.publicKey);

  const app = createGatewayApp({
    store: devices,
    remoteContent: content,
    authenticator: new BearerTokenAuthenticator(owner, token),
  });
  let ws: WebSocket | undefined;
  try {
    const addr = await app.listen({ host: "127.0.0.1", port: 0 });
    const authHeaders = { authorization: `Bearer ${token}` };
    const conn = await connectRunnerWs(
      addr,
      dev.deviceId,
      "gen-install",
      ["plugins", "plugins_v2"],
      dev.privateKey,
    );
    ws = conn.ws;

    const grokBase = {
      id: "grok_build",
      name: "Grok",
      displayName: "Grok",
      category: "agent",
      description: "ACP Grok adapter",
      version: "1.0.0",
      updatedAt: "2026-12-26T00:00:00Z",
    };

    ws.send(
      JSON.stringify({
        type: "data",
        seq: 1,
        payload: {
          type: "ready",
          host_generation: "gen-install",
          workspaces: [],
          sessions: [],
          plugins: [
            {
              ...grokBase,
              installed: false,
              enabled: false,
              runtimeStatus: "not_installed",
            },
          ],
        },
      }),
    );
    await conn.nextFrame("ack");

    // 1. Web "安装并启用" sends explicit enabled: true -> Runner receives enabled: true -> response & cached snapshot enabled.
    const installEnabledPromise = app.inject({
      method: "POST",
      url: `/v3/remote/runners/${dev.deviceId}/plugins/action`,
      headers: authHeaders,
      payload: { action: "install", plugin_id: "grok_build", enabled: true },
    });
    const cmdInstallEnabled = await conn.nextFrame("plugin_command");
    assert.equal(cmdInstallEnabled.action, "install");
    assert.equal(cmdInstallEnabled.plugin_id, "grok_build");
    assert.equal(cmdInstallEnabled.enabled, true);

    ws.send(
      JSON.stringify({
        type: "plugin_state",
        request_id: cmdInstallEnabled.request_id,
        ok: true,
        plugins: [
          {
            ...grokBase,
            installed: true,
            installedVersion: "1.0.0",
            enabled: true,
            runtimeStatus: "ready",
            available: true,
          },
        ],
      }),
    );
    const installEnabledRes = await installEnabledPromise;
    assert.equal(installEnabledRes.statusCode, 200);
    const installEnabledBody = installEnabledRes.json() as {
      ok: boolean;
      plugins: Array<{
        id: string;
        installed: boolean;
        enabled: boolean;
        runtimeStatus: string;
      }>;
    };
    assert.equal(installEnabledBody.ok, true);
    assert.equal(installEnabledBody.plugins[0]?.installed, true);
    assert.equal(installEnabledBody.plugins[0]?.enabled, true);
    assert.equal(installEnabledBody.plugins[0]?.runtimeStatus, "ready");

    const snapAfterEnable = (
      await app.inject({
        method: "GET",
        url: `/v3/remote/plugins?runner=${dev.deviceId}`,
        headers: authHeaders,
      })
    ).json() as RemotePluginsResponse;
    assert.equal(snapAfterEnable.plugins[0]?.enabled, true);
    assert.equal(snapAfterEnable.plugins[0]?.runtimeStatus, "ready");

    // 2. Reinstall omitting enabled -> Gateway does NOT inject enabled -> Runner preserves disabled state in response & snapshot.
    const reinstallOmittedPromise = app.inject({
      method: "POST",
      url: `/v3/remote/runners/${dev.deviceId}/plugins/action`,
      headers: authHeaders,
      payload: { action: "install", plugin_id: "grok_build" },
    });
    const cmdReinstall = await conn.nextFrame("plugin_command");
    assert.equal(cmdReinstall.action, "install");
    assert.equal(cmdReinstall.plugin_id, "grok_build");
    assert.equal("enabled" in cmdReinstall, false);

    ws.send(
      JSON.stringify({
        type: "plugin_state",
        request_id: cmdReinstall.request_id,
        ok: true,
        plugins: [
          {
            ...grokBase,
            installed: true,
            installedVersion: "1.0.1",
            enabled: false,
            runtimeStatus: "disabled",
          },
        ],
      }),
    );
    const reinstallRes = await reinstallOmittedPromise;
    assert.equal(reinstallRes.statusCode, 200);
    const reinstallBody = reinstallRes.json() as {
      ok: boolean;
      plugins: Array<{
        id: string;
        installed: boolean;
        enabled: boolean;
        runtimeStatus: string;
      }>;
    };
    assert.equal(reinstallBody.ok, true);
    assert.equal(reinstallBody.plugins[0]?.installed, true);
    assert.equal(reinstallBody.plugins[0]?.enabled, false);
    assert.equal(reinstallBody.plugins[0]?.runtimeStatus, "disabled");

    const snapAfterReinstall = (
      await app.inject({
        method: "GET",
        url: `/v3/remote/plugins?runner=${dev.deviceId}`,
        headers: authHeaders,
      })
    ).json() as RemotePluginsResponse;
    assert.equal(snapAfterReinstall.plugins[0]?.enabled, false);
    assert.equal(snapAfterReinstall.plugins[0]?.runtimeStatus, "disabled");

    // 3. Explicit enabled: false -> forwarded as false to Runner and reflected in snapshot.
    const installDisabledPromise = app.inject({
      method: "POST",
      url: `/v3/remote/runners/${dev.deviceId}/plugins/action`,
      headers: authHeaders,
      payload: { action: "install", plugin_id: "grok_build", enabled: false },
    });
    const cmdInstallDisabled = await conn.nextFrame("plugin_command");
    assert.equal(cmdInstallDisabled.action, "install");
    assert.equal(cmdInstallDisabled.plugin_id, "grok_build");
    assert.equal(cmdInstallDisabled.enabled, false);

    ws.send(
      JSON.stringify({
        type: "plugin_state",
        request_id: cmdInstallDisabled.request_id,
        ok: true,
        plugins: [
          {
            ...grokBase,
            installed: true,
            installedVersion: "1.0.1",
            enabled: false,
            runtimeStatus: "disabled",
          },
        ],
      }),
    );
    const installDisabledRes = await installDisabledPromise;
    assert.equal(installDisabledRes.statusCode, 200);
    const installDisabledBody = installDisabledRes.json() as {
      ok: boolean;
      plugins: Array<{ enabled: boolean; runtimeStatus: string }>;
    };
    assert.equal(installDisabledBody.plugins[0]?.enabled, false);
    assert.equal(installDisabledBody.plugins[0]?.runtimeStatus, "disabled");
  } finally {
    ws?.terminate();
    content.close();
    await app.close();
  }
});

test("normalizePluginItem and parsePluginStateFrame normalize compatibility/provenance metadata, drop unsafe homepage schemes, and accept legacy payloads", () => {
  const camel = normalizePluginItem({
    id: "rich_plugin",
    name: "Rich",
    version: "1.2.0",
    minRunnerVersion: "  2.9.0  ",
    author: "  Tanner  ",
    license: " MIT ",
    homepage: "https://example.com/plugins/rich",
    sourceUrl: "https://example.com/registry.json",
  });
  assert.ok(camel);
  assert.equal(camel.minRunnerVersion, "2.9.0");
  assert.equal(camel.author, "Tanner");
  assert.equal(camel.license, "MIT");
  assert.equal(camel.homepage, "https://example.com/plugins/rich");
  assert.equal(camel.sourceUrl, "https://example.com/registry.json");

  const snake = normalizePluginItem({
    id: "snake_plugin",
    name: "Snake",
    version: "1.0.0",
    min_runner_version: "2.8.80",
    author: "Community",
    license: "Apache-2.0",
    homepage: "http://example.org/snake",
  });
  assert.ok(snake);
  assert.equal(snake.minRunnerVersion, "2.8.80");
  assert.equal(snake.author, "Community");
  assert.equal(snake.license, "Apache-2.0");
  assert.equal(snake.homepage, "http://example.org/snake");

  // Unsafe or malformed homepage schemes are dropped
  for (const unsafeHomepage of [
    "javascript:alert(1)",
    "data:text/html,<script>alert(1)</script>",
    "file:///etc/passwd",
    "ftp://example.com/plugin",
    "not a url",
    `https://example.com/${"a".repeat(2040)}`,
  ]) {
    const normalized = normalizePluginItem({
      id: "unsafe_hp",
      homepage: unsafeHomepage,
    });
    assert.ok(normalized);
    assert.equal(
      normalized.homepage,
      undefined,
      `expected homepage to be dropped for ${unsafeHomepage}`,
    );
  }

  // Legacy payload without new fields remains accepted
  const frame = parsePluginStateFrame(
    {
      type: "plugin_state",
      ok: true,
      plugins: [
        {
          id: "legacy_plugin",
          name: "Legacy",
          version: "1.0.0",
          installed: false,
          enabled: false,
          runtimeStatus: "not_installed",
          updatedAt: "2026-12-26T00:00:00Z",
        },
      ],
    },
    "dev_legacy",
  );
  assert.equal(frame.plugins.length, 1);
  assert.equal(frame.plugins[0]!.minRunnerVersion, undefined);
  assert.equal(frame.plugins[0]!.author, undefined);
  assert.equal(frame.plugins[0]!.license, undefined);
  assert.equal(frame.plugins[0]!.homepage, undefined);
});

test("GET /v3/remote/plugins denies workspace members with plugin_permission_denied while preserving full output for owner and admin", async () => {
  const accounts = new InMemoryAccountStore();
  const devices = new InMemoryGatewayStore();
  const remoteContent = new RemoteContentStore(":memory:");
  const app = createGatewayApp({
    accounts,
    store: devices,
    remoteContent,
    authenticator: new SessionAuthenticator(accounts),
    singleAdmin: false,
  });

  try {
    const { ownerId, ownerCookie, memberCookie } =
      await setupTeamOwnerAndMember(app, accounts, "plugins-rbac");

    // Also invite and accept an admin user on the same team.
    const adminEmail = "plugins-rbac-admin@example.com";
    const adminReg = await app.inject({
      method: "POST",
      url: "/v1/auth/register",
      payload: { email: adminEmail, password: "correct horse battery staple" },
    });
    assert.equal(adminReg.statusCode, 201);
    const adminCookie = sessionCookie(adminReg);
    const adminInv = await app.inject({
      method: "POST",
      url: "/v1/team/invitations",
      headers: { cookie: ownerCookie },
      payload: { email: adminEmail, role: "admin" },
    });
    assert.equal(adminInv.statusCode, 201);
    const adminToken = decodeURIComponent(
      String(adminInv.json().invitation_url).split("#token=")[1]!,
    );
    const adminAccept = await app.inject({
      method: "POST",
      url: "/v1/team/invitations/accept",
      headers: { cookie: adminCookie },
      payload: { token: adminToken },
    });
    assert.equal(adminAccept.statusCode, 200);
    const adminSwitch = await app.inject({
      method: "POST",
      url: "/v1/team/workspace",
      headers: { cookie: adminCookie },
      payload: { workspace_owner_id: ownerId },
    });
    assert.equal(adminSwitch.statusCode, 200);

    const dev = makeDevice("plugins-rbac-runner");
    await devices.registerDevice(ownerId, dev.deviceId, dev.publicKey);
    remoteContent.saveRunnerPlugins(
      ownerId,
      dev.deviceId,
      "https://plugins.example.com/registry.json",
      [
        {
          id: "zcode",
          name: "ZCode",
          displayName: "ZCode",
          category: "agent",
          description: "ACP ZCode adapter",
          version: "1.0.0",
          installedVersion: "1.0.0",
          installed: true,
          enabled: true,
          runtimeStatus: "ready",
          available: true,
          binaryPath: "/Users/owner/.agenthub/plugins/zcode/bin/zcode",
          sourceUrl: "https://plugins.example.com/zcode.json",
          capabilities: {
            discover: true,
            launch: true,
            resume: true,
            models: true,
            history: true,
            approvals: false,
          },
          updatedAt: "2026-12-31T00:00:00Z",
        },
      ],
    );

    // Member is rejected with 403 plugin_permission_denied and receives no host-local paths.
    for (const url of [
      "/v3/remote/plugins",
      `/v3/remote/plugins?runner=${dev.deviceId}`,
    ]) {
      const memberRes = await app.inject({
        method: "GET",
        url,
        headers: { cookie: memberCookie },
      });
      assert.equal(memberRes.statusCode, 403, url);
      assert.deepEqual(memberRes.json(), { error: "plugin_permission_denied" });
      assert.equal(memberRes.body.includes("/Users/owner"), false);
      assert.equal(memberRes.body.includes("plugins.example.com"), false);
      assert.equal(memberRes.body.includes("zcode"), false);
    }

    // Owner and admin retain full plugin inventory output.
    for (const [roleLabel, cookie] of [
      ["owner", ownerCookie],
      ["admin", adminCookie],
    ] as const) {
      const res = await app.inject({
        method: "GET",
        url: "/v3/remote/plugins",
        headers: { cookie },
      });
      assert.equal(res.statusCode, 200, roleLabel);
      const body = res.json() as RemotePluginsResponse;
      assert.equal(body.plugins.length, 1, roleLabel);
      assert.equal(body.plugins[0]?.id, "zcode", roleLabel);
      assert.equal(
        body.plugins[0]?.binaryPath,
        "/Users/owner/.agenthub/plugins/zcode/bin/zcode",
        roleLabel,
      );
      assert.equal(
        body.plugins[0]?.sourceUrl,
        "https://plugins.example.com/zcode.json",
        roleLabel,
      );
      assert.equal(
        body.runners[0]?.registry_url,
        "https://plugins.example.com/registry.json",
        roleLabel,
      );
    }
  } finally {
    await app.close();
    remoteContent.close();
  }
});
