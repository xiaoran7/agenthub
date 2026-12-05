import assert from "node:assert/strict";
import { generateKeyPairSync, sign, type KeyObject } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { WebSocket } from "ws";
import {
  InMemoryAccountStore,
  tokenDigest,
  type SessionIdentity,
} from "../src/accounts.js";
import { createGatewayApp } from "../src/app.js";
import { AuthenticationError, BearerTokenAuthenticator } from "../src/auth.js";
import { InMemoryGatewayStore } from "../src/store.js";
import { RemoteContentStore } from "../src/remote-store.js";

function makeRunnerKeys() {
  const keys = generateKeyPairSync("ed25519");
  const publicKey = keys.publicKey
    .export({ format: "der", type: "spki" })
    .subarray(-32)
    .toString("hex");
  return { keys, publicKey };
}

async function connectRunnerWs(
  address: string,
  runnerId: string,
  generation: string,
  capabilities: string[],
  privateKey: KeyObject,
) {
  const ws = new WebSocket(address.replace("http:", "ws:") + "/v3/remote/ws");
  const frames: Record<string, unknown>[] = [];
  ws.on("message", (data) => {
    frames.push(JSON.parse(data.toString()) as Record<string, unknown>);
  });
  const nextFrame = async (type: string): Promise<Record<string, unknown>> => {
    for (let i = 0; i < 400; i++) {
      const idx = frames.findIndex((f) => f.type === type);
      if (idx >= 0) return frames.splice(idx, 1)[0]!;
      await new Promise((r) => setTimeout(r, 10));
    }
    assert.fail(`missing frame ${type}`);
  };
  const challenge = await nextFrame("challenge");
  const signed = Buffer.from(
    `agenthub.remote.v3\n${runnerId}\n${String(challenge.nonce)}\n${generation}\n0`,
  );
  ws.send(
    JSON.stringify({
      type: "hello",
      runner_id: runnerId,
      host_generation: generation,
      received_command_seq: 0,
      capabilities,
      signature: sign(null, signed, privateKey).toString("hex"),
    }),
  );
  assert.equal((await nextFrame("hello_ack")).version, 3);
  return { ws, frames, nextFrame };
}

function sampleUsage(cost: number, tokens: number, model: string) {
  return {
    period: "7d",
    from: "2026-11-24",
    to: "2026-11-30",
    heat_from: "2025-11-30",
    heat_to: "2026-11-30",
    calls: 12,
    sessions: 3,
    input: Math.floor(tokens * 0.7),
    output: Math.floor(tokens * 0.3),
    cache_read: Math.floor(tokens * 0.2),
    cache_write: 0,
    tokens,
    cost,
    errors: 1,
    recovered: 1,
    retried: 1,
    floor_out: 1200,
    floor_ms: 4000,
    floor_n: 2,
    series: [
      {
        t: 1795910400000,
        calls: 12,
        input: Math.floor(tokens * 0.7),
        output: Math.floor(tokens * 0.3),
        cache_read: Math.floor(tokens * 0.2),
        cache_write: 0,
        tokens,
        cost,
        errors: 1,
        floor_out: 1200,
        floor_ms: 4000,
        floor_n: 2,
      },
    ],
    by: {
      model: [
        {
          id: model,
          name: model,
          calls: 12,
          input: Math.floor(tokens * 0.7),
          output: Math.floor(tokens * 0.3),
          cache_read: Math.floor(tokens * 0.2),
          cache_write: 0,
          tokens,
          cost,
          errors: 1,
          floor_out: 1200,
          floor_ms: 4000,
          floor_n: 2,
        },
      ],
      agent: [
        {
          id: "claude_code",
          name: "Claude Code",
          calls: 12,
          input: Math.floor(tokens * 0.7),
          output: Math.floor(tokens * 0.3),
          cache_read: Math.floor(tokens * 0.2),
          cache_write: 0,
          tokens,
          cost,
          errors: 1,
          floor_out: 1200,
          floor_ms: 4000,
          floor_n: 2,
        },
      ],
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
