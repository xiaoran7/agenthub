import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  InMemoryAccountStore,
  tokenDigest,
  type SessionIdentity,
} from "../src/accounts.js";
import { createGatewayApp } from "../src/app.js";
import { AuthenticationError, BearerTokenAuthenticator } from "../src/auth.js";
import { InMemoryGatewayStore } from "../src/store.js";
import { RemoteContentStore } from "../src/remote-store.js";
import { connectRunnerWs, makeRunnerKeys } from "./test-helpers.js";

function sampleUsage(cost: number, tokens: number, model: string) {
  const m = {
    calls: 12,
    input: Math.floor(tokens * 0.7),
    output: Math.floor(tokens * 0.3),
    cache_read: Math.floor(tokens * 0.2),
    cache_write: 0,
    tokens,
    cost,
    errors: 1,
    decode_out: 900,
    decode_ms: 3000,
    decode_n: 3,
    ttft_ms: 6000,
    ttft_n: 3,
    floor_out: 1200,
    floor_ms: 4000,
    floor_n: 2,
  };
  return {
    period: "7d",
    from: "2026-11-24",
    to: "2026-11-30",
    heat_from: "2025-11-30",
    heat_to: "2026-11-30",
    sessions: 3,
    recovered: 1,
    retried: 1,
    ...m,
    series: [{ t: 1795910400000, ...m }],
    by: {
      model: [{ id: model, name: model, ...m }],
      agent: [{ id: "claude_code", name: "Claude Code", ...m }],
      provider: [],
    },
    heat: [{ date: "2026-11-30", calls: 12, tokens, cost, errors: 1 }],
    session_rows: [
      {
        id: "sess-1",
        agent: "claude_code",
        agent_name: "Claude Code",
        label: "agenthub",
        calls: 12,
        tokens,
        cost,
        errors: 1,
        first: 1795910400000,
        last: 1795914000000,
        model,
        models: [model],
        context: 18000,
      },
    ],
  };
}

test("remote insights supports online RPC, offline snapshot fallback, summary merge, and member RBAC", async () => {
  const dir = mkdtempSync(join(tmpdir(), "agenthub-insights-"));
  const store = new InMemoryGatewayStore();
  const content = new RemoteContentStore(join(dir, "remote.db"));
  const owner = "owner-insights-1";
  const ownerToken = "o".repeat(32);
  const memberCookie = "m".repeat(43);

  const sessions = new Map<string, SessionIdentity>([
    [
      tokenDigest(memberCookie),
      {
        actor_user_id: "usr-member",
        workspace_owner_id: owner,
        role: "member",
      },
    ],
  ]);
  const accounts = Object.assign(new InMemoryAccountStore(), {
    findWebSession: async (digest: string) => sessions.get(digest),
  });

  const k1 = makeRunnerKeys();
  const k2 = makeRunnerKeys();
  const runnerA = "dev_" + "a".repeat(32);
  const runnerB = "dev_" + "b".repeat(32);
  await store.registerDevice(owner, runnerA, k1.publicKey);
  await store.registerDevice(owner, runnerB, k2.publicKey);

  const app = createGatewayApp({
    store,
    accounts,
    authenticator: new BearerTokenAuthenticator(owner, ownerToken),
    remoteContent: content,
  });
  const address = await app.listen({ port: 0, host: "127.0.0.1" });
  const ownerHeaders = { authorization: `Bearer ${ownerToken}` };

  try {
    const r1 = await connectRunnerWs(
      address,
      runnerA,
      "gen-a",
      ["runner_insights"],
      k1.keys.privateKey,
    );
    const r2 = await connectRunnerWs(
      address,
      runnerB,
      "gen-b",
      ["runner_insights"],
      k2.keys.privateKey,
    );

    // 1. Member is forbidden from viewing usage/capabilities
    const forbiddenRes = await fetch(
      `${address}/v3/remote/runners/${runnerA}/usage?period=7d`,
      { headers: { cookie: `agent_pulse_session=${memberCookie}` } },
    );
    assert.equal(forbiddenRes.status, 403);

    const coldUsage = fetch(
      `${address}/v3/remote/runners/${runnerA}/usage?period=7d`,
      {
        headers: ownerHeaders,
      },
    );
    const coldCommand = await r1.nextFrame("insights_command");
    r1.ws.send(
      JSON.stringify({
        type: "insights_result",
        request_id: coldCommand.request_id,
        action: "usage",
        ok: false,
        error: "usage_indexing",
      }),
    );
    const coldResponse = await coldUsage;
    assert.equal(coldResponse.status, 503);
    assert.deepEqual(await coldResponse.json(), { error: "usage_indexing" });
    assert.equal(
      content.insightsCache().get(owner, runnerA, "usage", "7d"),
      undefined,
    );

    // 2. Online usage fetch on runnerA
    const usageReq = fetch(
      `${address}/v3/remote/runners/${runnerA}/usage?period=7d`,
      { headers: ownerHeaders },
    );
    const cmd1 = await r1.nextFrame("insights_command");
    assert.equal(cmd1.action, "usage");
    assert.equal(cmd1.period, "7d");
    r1.ws.send(
      JSON.stringify({
        type: "insights_result",
        request_id: cmd1.request_id,
        action: "usage",
        period: "7d",
        ok: true,
        usage: sampleUsage(1.5, 50_000, "claude-sonnet-4-6"),
      }),
    );
    const usageRes = await usageReq;
    assert.equal(usageRes.status, 200);
    const usageBody = (await usageRes.json()) as {
      stale: boolean;
      usage: { cost: number; tokens: number };
    };
    assert.equal(usageBody.stale, false);
    assert.equal(usageBody.usage.cost, 1.5);

    // 3. Online capabilities fetch on runnerA
    const capReq = fetch(
      `${address}/v3/remote/runners/${runnerA}/capabilities`,
      { headers: ownerHeaders },
    );
    const capCmd = await r1.nextFrame("insights_command");
    assert.equal(capCmd.action, "capabilities");
    r1.ws.send(
      JSON.stringify({
        type: "insights_result",
        request_id: capCmd.request_id,
        action: "capabilities",
        ok: true,
        capabilities: {
          skills: [
            {
              id: "sk-1",
              name: "ui-design",
              description: "Visual guide",
              source: "claude",
              agents: ["claude_code"],
              enabled: true,
              has_scripts: false,
            },
          ],
          mcp_servers: [
            {
              id: "mcp-1",
              name: "github",
              transport: "stdio",
              command: "npx",
              args: ["-y", "server-github"],
              env_keys: ["GITHUB_TOKEN"],
              header_keys: [],
              source: "claude",
              agents: ["claude_code"],
              status: "active",
            },
          ],
          hooks: [],
          total_skills: 1,
          total_mcp_servers: 1,
          total_hooks: 0,
        },
        agents: [
          {
            id: "claude_code",
            label: "Claude Code",
            kind: "native",
            available: true,
            launchable: true,
          },
        ],
      }),
    );
    const capRes = await capReq;
    assert.equal(capRes.status, 200);
    const capBody = (await capRes.json()) as {
      stale: boolean;
      capabilities: {
        mcp_servers: Array<{ name: string; env_keys: string[] }>;
      };
      agents: Array<{ id: string }>;
    };
    assert.equal(capBody.stale, false);
    assert.equal(capBody.capabilities.mcp_servers[0]?.name, "github");
    assert.deepEqual(capBody.capabilities.mcp_servers[0]?.env_keys, [
      "GITHUB_TOKEN",
    ]);
    assert.equal(capBody.agents[0]?.id, "claude_code");

    // 4. Disconnect runnerA -> offline fallback serves cached snapshots with stale=true
    r1.ws.close();
    await new Promise((r) => setTimeout(r, 80));

    const offlineUsageRes = await fetch(
      `${address}/v3/remote/runners/${runnerA}/usage?period=7d`,
      { headers: ownerHeaders },
    );
    assert.equal(offlineUsageRes.status, 200);
    const offlineUsage = (await offlineUsageRes.json()) as {
      stale: boolean;
      stale_reason: string;
      usage: { cost: number };
    };
    assert.equal(offlineUsage.stale, true);
    assert.equal(offlineUsage.stale_reason, "runner_offline");
    assert.equal(offlineUsage.usage.cost, 1.5);

    const offlineCapRes = await fetch(
      `${address}/v3/remote/runners/${runnerA}/capabilities`,
      { headers: ownerHeaders },
    );
    assert.equal(offlineCapRes.status, 200);
    const offlineCap = (await offlineCapRes.json()) as {
      stale: boolean;
      capabilities: { total_mcp_servers: number };
    };
    assert.equal(offlineCap.stale, true);
    assert.equal(offlineCap.capabilities.total_mcp_servers, 1);

    // 5. Summary aggregates offline cached runnerA + online runnerB
    const summaryReq = fetch(`${address}/v3/remote/usage/summary?period=7d`, {
      headers: ownerHeaders,
    });
    const cmd2 = await r2.nextFrame("insights_command");
    r2.ws.send(
      JSON.stringify({
        type: "insights_result",
        request_id: cmd2.request_id,
        action: "usage",
        period: "7d",
        ok: true,
        usage: sampleUsage(2.5, 80_000, "gpt-6.1-sol"),
      }),
    );
    const summaryRes = await summaryReq;
    assert.equal(summaryRes.status, 200);
    const summaryBody = (await summaryRes.json()) as {
      runners: Array<{ runner: string; stale: boolean; online: boolean }>;
      aggregate: {
        cost: number;
        tokens: number;
        by: { model: Array<{ id: string }> };
      };
    };
    assert.equal(summaryBody.runners.length, 2);
    assert.equal(summaryBody.aggregate.cost, 4.0);
    assert.equal(summaryBody.aggregate.tokens, 130_000);
    assert.equal(summaryBody.aggregate.by.model.length, 2);

    r2.ws.close();
  } finally {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("slow GET insights request survives HTTP request-end, rejects legacy runner, and clears cache on revoke", async () => {
  const dir = mkdtempSync(join(tmpdir(), "agenthub-insights-edge-"));
  const store = new InMemoryGatewayStore();
  const content = new RemoteContentStore(join(dir, "remote.db"));
  const owner = "owner-insights-edge";
  const ownerToken = "p".repeat(32);
  const k1 = makeRunnerKeys();
  const kLegacy = makeRunnerKeys();
  const runnerOk = "dev_" + "c".repeat(32);
  const runnerLegacy = "dev_" + "f".repeat(32);
  await store.registerDevice(owner, runnerOk, k1.publicKey);
  await store.registerDevice(owner, runnerLegacy, kLegacy.publicKey);

  const app = createGatewayApp({
    store,
    accounts: new InMemoryAccountStore(),
    authenticator: new BearerTokenAuthenticator(owner, ownerToken),
    remoteContent: content,
  });
  const address = await app.listen({ port: 0, host: "127.0.0.1" });
  const headers = { authorization: `Bearer ${ownerToken}` };

  try {
    const rOk = await connectRunnerWs(
      address,
      runnerOk,
      "gen-ok",
      ["runner_insights"],
      k1.keys.privateKey,
    );
    const rLegacy = await connectRunnerWs(
      address,
      runnerLegacy,
      "gen-legacy",
      ["plugins_v2"],
      kLegacy.keys.privateKey,
    );

    // 1. Legacy runner without runner_insights capability returns 400 runner_upgrade_required
    const legacyRes = await fetch(
      `${address}/v3/remote/runners/${runnerLegacy}/usage?period=7d`,
      { headers },
    );
    assert.equal(legacyRes.status, 400);
    const legacyErr = (await legacyRes.json()) as { error: string };
    assert.equal(legacyErr.error, "runner_upgrade_required");

    // 2. Slow GET response (150ms delay after request stream ends) must NOT abort as client_disconnected
    const slowReq = fetch(
      `${address}/v3/remote/runners/${runnerOk}/usage?period=today`,
      { headers },
    );
    const cmd = await rOk.nextFrame("insights_command");
    await new Promise((r) => setTimeout(r, 150));
    rOk.ws.send(
      JSON.stringify({
        type: "insights_result",
        request_id: cmd.request_id,
        action: "usage",
        period: "today",
        ok: true,
        usage: { ...sampleUsage(0.42, 12_000, "gpt-6.1-sol"), period: "today" },
      }),
    );
    const slowRes = await slowReq;
    assert.equal(slowRes.status, 200);
    const slowBody = (await slowRes.json()) as {
      stale: boolean;
      usage: { cost: number };
    };
    assert.equal(slowBody.stale, false);
    assert.equal(slowBody.usage.cost, 0.42);

    // 3. Revoking runner deletes cached insights so offline query no longer leaks old data
    const revokeRes = await fetch(`${address}/v1/devices/${runnerOk}`, {
      method: "DELETE",
      headers,
    });
    assert.equal(revokeRes.status, 204);
    assert.equal(
      content.insightsCache().get(owner, runnerOk, "usage", "today"),
      undefined,
    );

    rOk.ws.close();
    rLegacy.ws.close();
  } finally {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("remote stream pushes owner-scoped presence SSE events on connect/disconnect and isolates malformed insights frames", async () => {
  const dir = mkdtempSync(join(tmpdir(), "agenthub-presence-sse-"));
  const store = new InMemoryGatewayStore();
  const content = new RemoteContentStore(join(dir, "remote.db"));
  const ownerA = "owner-presence-a";
  const ownerB = "owner-presence-b";
  const tokenA = "a".repeat(32);
  const tokenB = "b".repeat(32);
  const kA = makeRunnerKeys();
  const kB = makeRunnerKeys();
  const runnerA = "dev_" + "1".repeat(32);
  const runnerB = "dev_" + "2".repeat(32);
  await store.registerDevice(ownerA, runnerA, kA.publicKey);
  await store.registerDevice(ownerB, runnerB, kB.publicKey);

  const authenticator = {
    async authenticate(request: { headers: Record<string, unknown> }) {
      const auth = request.headers.authorization;
      if (auth === `Bearer ${tokenA}`) return ownerA;
      if (auth === `Bearer ${tokenB}`) return ownerB;
      throw new AuthenticationError();
    },
  };

  const app = createGatewayApp({
    store,
    accounts: new InMemoryAccountStore(),
    authenticator,
    remoteContent: content,
    remoteRoutes: { offlineGraceMs: 60 },
  });
  const address = await app.listen({ port: 0, host: "127.0.0.1" });

  const openSseCollector = async (token: string) => {
    const controller = new AbortController();
    const res = await fetch(`${address}/v3/remote/stream`, {
      headers: {
        authorization: `Bearer ${token}`,
        accept: "text/event-stream",
      },
      signal: controller.signal,
    });
    assert.equal(res.status, 200);
    const reader = res.body!.getReader();
    const decoder = new TextDecoder();
    const events: Array<{ event: string; data: string }> = [];
    let buffer = "";
    const pump = (async () => {
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          for (;;) {
            const idx = buffer.indexOf("\n\n");
            if (idx < 0) break;
            const block = buffer.slice(0, idx);
            buffer = buffer.slice(idx + 2);
            let event = "";
            let data = "";
            for (const line of block.split("\n")) {
              if (line.startsWith("event:")) event = line.slice(6).trim();
              else if (line.startsWith("data:")) data += line.slice(5).trim();
            }
            if (event) events.push({ event, data });
          }
        }
      } catch {
        // aborted on cleanup
      }
    })();
    const waitForPresence = async (runner: string, online: boolean) => {
      for (let i = 0; i < 200; i++) {
        const hit = events.find((e) => {
          if (e.event !== "presence") return false;
          const parsed = JSON.parse(e.data) as {
            runner?: string;
            online?: boolean;
          };
          return parsed.runner === runner && parsed.online === online;
        });
        if (hit) return hit;
        await new Promise((r) => setTimeout(r, 15));
      }
      assert.fail(
        `missing presence(${runner}, ${String(online)}); got ${JSON.stringify(events)}`,
      );
    };
    return {
      events,
      waitForPresence,
      close: async () => {
        controller.abort();
        await pump.catch(() => {});
      },
    };
  };

  const streamA = await openSseCollector(tokenA);
  const streamB = await openSseCollector(tokenB);

  try {
    const rA = await connectRunnerWs(
      address,
      runnerA,
      "gen-a1",
      ["runner_insights"],
      kA.keys.privateKey,
    );
    const rB = await connectRunnerWs(
      address,
      runnerB,
      "gen-b1",
      ["runner_insights"],
      kB.keys.privateKey,
    );

    await streamA.waitForPresence(runnerA, true);
    await streamB.waitForPresence(runnerB, true);

    // Owner isolation: streamB must never see runnerA presence, and streamA must never see runnerB
    assert.equal(
      streamB.events.some(
        (e) => e.event === "presence" && e.data.includes(runnerA),
      ),
      false,
    );
    assert.equal(
      streamA.events.some(
        (e) => e.event === "presence" && e.data.includes(runnerB),
      ),
      false,
    );

    // Cross-runner malformed insights_result must not abort another owner's pending request
    const usageReq = fetch(
      `${address}/v3/remote/runners/${runnerA}/usage?period=7d`,
      { headers: { authorization: `Bearer ${tokenA}` } },
    );
    const cmdA = await rA.nextFrame("insights_command");
    rB.ws.send(
      JSON.stringify({
        type: "insights_result",
        request_id: cmdA.request_id,
        action: "invalid_action",
        ok: "not_bool",
      }),
    );
    await new Promise((r) => setTimeout(r, 40));
    rA.ws.send(
      JSON.stringify({
        type: "insights_result",
        request_id: cmdA.request_id,
        action: "usage",
        period: "7d",
        ok: true,
        usage: sampleUsage(1.25, 42_000, "gpt-5.4"),
      }),
    );
    const usageRes = await usageReq;
    assert.equal(usageRes.status, 200);
    const usageBody = (await usageRes.json()) as {
      stale: boolean;
      usage: { cost: number };
    };
    assert.equal(usageBody.stale, false);
    assert.equal(usageBody.usage.cost, 1.25);

    // Closing runnerA emits online:false after offlineGraceMs to ownerA only
    rA.ws.close();
    await streamA.waitForPresence(runnerA, false);
    assert.equal(
      streamB.events.some(
        (e) => e.event === "presence" && e.data.includes(runnerA),
      ),
      false,
    );

    rB.ws.close();
  } finally {
    await streamA.close();
    await streamB.close();
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("usage summary serves fresh SQLite cache without live RPC, compacts detail fields, and honors force=1", async () => {
  const dir = mkdtempSync(join(tmpdir(), "agenthub-insights-swr-"));
  const store = new InMemoryGatewayStore();
  const content = new RemoteContentStore(join(dir, "remote.db"));
  const owner = "owner-insights-swr";
  const ownerToken = "s".repeat(32);
  const k1 = makeRunnerKeys();
  const runnerA = "dev_" + "e".repeat(32);
  await store.registerDevice(owner, runnerA, k1.publicKey);

  const app = createGatewayApp({
    store,
    accounts: new InMemoryAccountStore(),
    authenticator: new BearerTokenAuthenticator(owner, ownerToken),
    remoteContent: content,
  });
  const address = await app.listen({ port: 0, host: "127.0.0.1" });
  const headers = { authorization: `Bearer ${ownerToken}` };

  try {
    const r1 = await connectRunnerWs(
      address,
      runnerA,
      "gen-swr",
      ["runner_insights"],
      k1.keys.privateKey,
    );

    const richUsage = {
      ...sampleUsage(3.2, 95_000, "gpt-5.4"),
      heat: Array.from({ length: 180 }, (_, idx) => ({
        date: `2026-01-${String(idx + 1).padStart(3, "0")}`,
        calls: 1,
        tokens: 100,
        cost: 0.01,
        errors: 0,
      })),
      session_rows: [
        {
          id: "sess-1",
          agent: "codex",
          agent_name: "Codex",
          label: "Heavy detail row",
          calls: 5,
          tokens: 40_000,
          cost: 1.8,
          errors: 0,
          first: 1,
          last: 2,
          model: "gpt-5.4",
          models: ["gpt-5.4"],
          context: 4096,
        },
      ],
    };

    // First summary call populates cache and sends summary_only: true
    const firstReq = fetch(`${address}/v3/remote/usage/summary?period=7d`, {
      headers,
    });
    const cmd1 = await r1.nextFrame("insights_command");
    assert.equal(cmd1.summary_only, true);
    r1.ws.send(
      JSON.stringify({
        type: "insights_result",
        request_id: cmd1.request_id,
        action: "usage",
        period: "7d",
        ok: true,
        usage: richUsage,
      }),
    );
    const firstRes = await firstReq;
    assert.equal(firstRes.status, 200);
    const firstBody = (await firstRes.json()) as {
      aggregate: { cost: number; session_rows: unknown[]; heat: unknown[] };
      runners: Array<{ usage?: { session_rows: unknown[]; heat: unknown[] } }>;
    };
    assert.equal(firstBody.aggregate.cost, 3.2);
    assert.equal(firstBody.aggregate.session_rows.length, 0);
    assert.equal(firstBody.aggregate.heat.length, 112);
    assert.equal(firstBody.runners[0]?.usage?.session_rows.length, 0);

    // Second non-force call within TTL returns cached snapshot immediately without live RPC
    const secondRes = await fetch(
      `${address}/v3/remote/usage/summary?period=7d`,
      {
        headers,
      },
    );
    assert.equal(secondRes.status, 200);
    const secondBody = (await secondRes.json()) as {
      aggregate: { cost: number };
      runners: Array<{ stale: boolean }>;
    };
    assert.equal(secondBody.aggregate.cost, 3.2);
    assert.equal(secondBody.runners[0]?.stale, false);

    // Per-runner /usage must NOT serve stripped 7d:summary cache (preserves session_rows)
    const detailReq = fetch(
      `${address}/v3/remote/runners/${runnerA}/usage?period=7d`,
      { headers },
    );
    const cmdDetail = await r1.nextFrame("insights_command");
    assert.equal(Boolean(cmdDetail.summary_only), false);
    const fullDigest = sampleUsage(3.2, 95_000, "gpt-5.4");
    fullDigest.session_rows[0]!.id = "sess-keep-1";
    r1.ws.send(
      JSON.stringify({
        type: "insights_result",
        request_id: cmdDetail.request_id,
        action: "usage",
        period: "7d",
        ok: true,
        usage: fullDigest,
      }),
    );
    const detailRes = await detailReq;
    assert.equal(detailRes.status, 200);
    const detailBody = (await detailRes.json()) as {
      usage: { session_rows: Array<{ id: string }> };
    };
    assert.equal(detailBody.usage.session_rows.length, 1);
    assert.equal(detailBody.usage.session_rows[0]?.id, "sess-keep-1");

    // Explicit force=1 bypasses cache and dispatches a live RPC
    const forceReq = fetch(
      `${address}/v3/remote/usage/summary?period=7d&force=1`,
      { headers },
    );
    const cmd2 = await r1.nextFrame("insights_command");
    assert.equal(cmd2.force, true);
    r1.ws.send(
      JSON.stringify({
        type: "insights_result",
        request_id: cmd2.request_id,
        action: "usage",
        period: "7d",
        ok: true,
        usage: sampleUsage(4.5, 110_000, "gpt-5.4"),
      }),
    );
    const forceRes = await forceReq;
    assert.equal(forceRes.status, 200);
    const forceBody = (await forceRes.json()) as {
      aggregate: { cost: number };
    };
    assert.equal(forceBody.aggregate.cost, 4.5);

    r1.ws.close();
  } finally {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("mergeUsageDigests preserves and sums measured decode speed and TTFT", async () => {
  const { sanitizeRemoteUsageDigest, mergeUsageDigests } =
    await import("../src/remote-insights-merge.js");
  const a = sanitizeRemoteUsageDigest(
    sampleUsage(1.5, 5000, "gemini-4-neon"),
    "7d",
  );
  const b = sanitizeRemoteUsageDigest(
    sampleUsage(2.5, 7000, "gemini-4-neon"),
    "7d",
  );
  const merged = mergeUsageDigests("7d", [a, b]);
  assert.equal(merged.decode_out, 1800);
  assert.equal(merged.decode_ms, 6000);
  assert.equal(merged.decode_n, 6);
  assert.equal(merged.ttft_ms, 12000);
  assert.equal(merged.ttft_n, 6);
  assert.equal(merged.series[0]?.decode_out, 1800);
  assert.equal(merged.by.model[0]?.decode_out, 1800);
});
