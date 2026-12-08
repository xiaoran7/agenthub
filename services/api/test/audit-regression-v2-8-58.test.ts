import assert from "node:assert/strict";
import { generateKeyPairSync, sign, type KeyObject } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { WebSocket } from "ws";
import type { RemoteCommand } from "@agent-pulse/contracts";
import { InMemoryAccountStore } from "../src/accounts.js";
import { createGatewayApp } from "../src/app.js";
import { BearerTokenAuthenticator } from "../src/auth.js";
import { parseRemoteReceipt } from "../src/remote-event-validation.js";
import { SingleFlightCoalescer } from "../src/remote-insights-cache.js";
import {
  enforceMemberCommandPolicy,
  isExplicitlyPrivilegedCommand,
} from "../src/remote-member-policy.js";
import {
  RUNNER_HELLO_LIST_FIELDS,
  RemoteContentStore,
  RemoteStoreError,
  projectRunnerHello,
} from "../src/remote-store.js";
import { SqliteAccountStore } from "../src/sqlite-account-store.js";
import { InMemoryGatewayStore } from "../src/store.js";

function makeTempDir(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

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

test("parseRemoteReceipt accepts question_id and interrupt outcome fields while rejecting malformed question_id", () => {
  const parsedQuestion = parseRemoteReceipt({
    client_cmd_id: "cmd_q1",
    hub_session_id: "hub_1",
    status: "accepted",
    code: null,
    result: {
      question_id: "q:turn-1:0",
      response_sent: true,
    },
  });
  assert.equal(parsedQuestion.result?.question_id, "q:turn-1:0");
  assert.equal(parsedQuestion.result?.response_sent, true);

  const parsedInterrupt = parseRemoteReceipt({
    client_cmd_id: "cmd_int1",
    hub_session_id: "hub_1",
    status: "accepted",
    code: null,
    result: {
      ok: true,
      interrupted: false,
      already_completed: false,
      stale_turn: true,
    },
  });
  assert.equal(parsedInterrupt.result?.ok, true);
  assert.equal(parsedInterrupt.result?.interrupted, false);
  assert.equal(parsedInterrupt.result?.stale_turn, true);

  assert.throws(
    () =>
      parseRemoteReceipt({
        client_cmd_id: "cmd_bad_q",
        hub_session_id: "hub_1",
        status: "accepted",
        code: null,
        result: {
          question_id: "bad/question/id",
          response_sent: true,
        },
      }),
    (err: unknown) =>
      err instanceof RemoteStoreError && err.code === "invalid_receipt",
  );
});

test("enforceMemberCommandPolicy blocks bypassPermissions in connect.initial_prompt for workspace members", () => {
  const sneakyConnect = {
    client_cmd_id: "cmd-sneaky",
    hub_session_id: "hub-1",
    command: {
      action: "connect",
      mode: "create",
      workspace_path: "ws-demo-0123456789abcdef",
      permission_mode: "default",
      initial_prompt: {
        text: "Run privileged shell",
        permission_mode: "bypassPermissions",
      },
    },
  } as unknown as RemoteCommand;

  assert.equal(isExplicitlyPrivilegedCommand(sneakyConnect), true);
  assert.throws(
    () =>
      enforceMemberCommandPolicy(
        "member",
        "owner-a",
        "runner-1",
        sneakyConnect,
        () => false,
      ),
    (err: unknown) =>
      err instanceof RemoteStoreError &&
      err.code === "workspace_permission_denied",
  );

  const safeConnect = {
    client_cmd_id: "cmd-safe",
    hub_session_id: "hub-2",
    command: {
      action: "connect",
      mode: "create",
      workspace_path: "ws-demo-0123456789abcdef",
      initial_prompt: {
        text: "Hello",
      },
    },
  } as unknown as RemoteCommand;
  const normalized = enforceMemberCommandPolicy(
    "member",
    "owner-a",
    "runner-1",
    safeConnect,
    () => false,
  );
  assert.equal(
    normalized.command.action === "connect"
      ? normalized.command.initial_prompt?.permission_mode
      : undefined,
    "default",
  );
});

test("projectRunnerHello preserves pending_questions in thin runner list snapshots", () => {
  assert.ok(RUNNER_HELLO_LIST_FIELDS.includes("pending_questions"));
  const projected = projectRunnerHello({
    host_generation: "gen-1",
    device_name: "Studio",
    pending_approvals: [],
    pending_questions: [{ question_id: "q-1", hub_session_id: "hub-1" }],
    discovery: { candidates: [{ provider_session_id: "heavy" }] },
  });
  assert.deepEqual(projected?.pending_questions, [
    { question_id: "q-1", hub_session_id: "hub-1" },
  ]);
  assert.equal("discovery" in (projected ?? {}), false);
});

test("SingleFlightCoalescer survives partial caller abort and only cancels upstream when all waiters abort", async () => {
  const coalescer = new SingleFlightCoalescer<string>();
  let upstreamAborted = false;
  let resolveWork!: (val: string) => void;

  const c1 = new AbortController();
  const c2 = new AbortController();

  const p1 = coalescer.run(
    "k1",
    (sharedSignal) =>
      new Promise<string>((resolve) => {
        sharedSignal.addEventListener("abort", () => {
          upstreamAborted = true;
        });
        resolveWork = resolve;
      }),
    c1.signal,
  );
  const p2 = coalescer.run(
    "k1",
    () => {
      assert.fail("should coalesce into existing flight");
    },
    c2.signal,
  );

  // Caller 1 disconnects early; Caller 2 must still receive the result and upstream stays alive
  c1.abort();
  await assert.rejects(
    p1,
    (err: unknown) =>
      err instanceof RemoteStoreError && err.code === "client_disconnected",
  );
  assert.equal(upstreamAborted, false);

  resolveWork("ok-shared");
  assert.equal(await p2, "ok-shared");

  // When all waiters abort an in-flight call, upstream sharedSignal aborts
  let secondUpstreamAborted = false;
  const c3 = new AbortController();
  const p3 = coalescer.run(
    "k2",
    (sharedSignal) =>
      new Promise<string>(() => {
        sharedSignal.addEventListener("abort", () => {
          secondUpstreamAborted = true;
        });
      }),
    c3.signal,
  );
  c3.abort();
  await assert.rejects(p3);
  assert.equal(secondUpstreamAborted, true);
});

test("RemoteContentStore dehydrates commandHistory cache on receipt and purges insightsCache on runner owner change", () => {
  const dir = makeTempDir("agenthub-audit-store-");
  try {
    const store = new RemoteContentStore(join(dir, "remote.db"));
    store.register("owner-a", "runner-1");

    const cmdWithAttachment: RemoteCommand = {
      client_cmd_id: "cmd-att-1",
      hub_session_id: "hub-1",
      host_generation: "gen-1",
      command: {
        action: "send_prompt",
        text: "Check image",
        attachments: [
          {
            name: "shot.png",
            media_type: "image/png",
            data: "QUJDREVGR0hJSktMTU5PUFFSU1RVVldYWVo=",
          },
        ],
      },
    };
    store.submit("owner-a", "runner-1", cmdWithAttachment);

    // Prime hot commandHistory cache before receipt arrives
    const beforeReceipt = store.commandHistory("owner-a", "runner-1", "hub-1");
    assert.equal(beforeReceipt.length, 1);

    store.receive("owner-a", "runner-1", 1, {
      type: "receipt",
      receipt: {
        client_cmd_id: "cmd-att-1",
        hub_session_id: "hub-1",
        status: "accepted",
        code: null,
        result: { turn: { id: "t-1" } },
      },
    });

    const afterReceipt = store.commandHistory("owner-a", "runner-1", "hub-1");
    const cachedAction = afterReceipt[0]?.command.command;
    assert.equal(cachedAction?.action, "send_prompt");
    if (cachedAction?.action === "send_prompt") {
      assert.equal(cachedAction.attachments?.[0]?.data, "");
    }

    // Populate insights cache under owner-a, then re-register runner-1 to owner-b
    const insights = store.insightsCache();
    insights.save(
      "owner-a",
      "runner-1",
      "usage",
      "7d",
      { period: "7d", calls: 3, tokens: 100, cost: 0.5 },
      "2026-12-08T00:00:00.000Z",
    );
    assert.ok(insights.get("owner-a", "runner-1", "usage", "7d"));

    store.register("owner-b", "runner-1");
    assert.equal(insights.get("owner-a", "runner-1", "usage", "7d"), undefined);
    assert.equal(
      store.insightsCache().get("owner-a", "runner-1", "usage", "7d"),
      undefined,
    );

    store.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("usage/summary summaryOnly cache never strips session_rows from per-runner usage endpoint", async () => {
  const dir = makeTempDir("agenthub-usage-isolation-");
  const token = "0123456789abcdef0123456789abcdef";
  const owner = "owner_usage_iso";
  const runnerId = "dev_" + "c".repeat(32);
  const k1 = makeRunnerKeys();
  const gatewayStore = new InMemoryGatewayStore();
  await gatewayStore.registerDevice(owner, runnerId, k1.publicKey);
  const remoteStore = new RemoteContentStore(join(dir, "remote.db"));
  const app = createGatewayApp({
    store: gatewayStore,
    remoteContent: remoteStore,
    accounts: new InMemoryAccountStore(),
    authenticator: new BearerTokenAuthenticator(owner, token),
  });
  const address = await app.listen({ host: "127.0.0.1", port: 0 });
  const headers = { authorization: `Bearer ${token}` };

  try {
    const r1 = await connectRunnerWs(
      address,
      runnerId,
      "gen-iso",
      ["runner_insights"],
      k1.keys.privateKey,
    );
    const fullDigest = {
      period: "7d",
      generated_at_ms: 1_765_000_000_000,
      calls: 4,
      tokens: 12_000,
      input_tokens: 8_000,
      output_tokens: 4_000,
      cache_read_tokens: 0,
      cache_creation_tokens: 0,
      cost: 0.42,
      errors: 0,
      duration_ms: 1200,
      series: [],
      heat: [],
      by: { model: [], agent: [], workspace: [] },
      session_rows: [
        {
          id: "sess-keep-1",
          agent: "codex",
          agent_name: "Codex",
          label: "Must stay intact",
          calls: 4,
          tokens: 12_000,
          cost: 0.42,
          errors: 0,
          first: 1,
          last: 2,
          model: "gpt-5.4",
          models: ["gpt-5.4"],
          context: 4096,
        },
      ],
    };

    // 1. Hit /v3/remote/usage/summary first (writes 7d:summary)
    const sumReq = fetch(`${address}/v3/remote/usage/summary?period=7d`, {
      headers,
    });
    const cmdSum = await r1.nextFrame("insights_command");
    assert.equal(cmdSum.summary_only, true);
    r1.ws.send(
      JSON.stringify({
        type: "insights_result",
        request_id: cmdSum.request_id,
        action: "usage",
        period: "7d",
        ok: true,
        usage: { ...fullDigest, session_rows: [] },
      }),
    );
    const sumRes = await sumReq;
    assert.equal(sumRes.status, 200);

    // 2. Hit /v3/remote/runners/:runner/usage?period=7d — MUST NOT serve stripped 7d:summary!
    const detailReq = fetch(
      `${address}/v3/remote/runners/${runnerId}/usage?period=7d`,
      { headers },
    );
    const cmdDetail = await r1.nextFrame("insights_command");
    assert.equal(Boolean(cmdDetail.summary_only), false);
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

    r1.ws.close();
  } finally {
    await app.close();
    remoteStore.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("SqliteAccountStore records email verification request and completion audit events", async () => {
  const dir = makeTempDir("agenthub-sqlite-email-audit-");
  const accounts = new SqliteAccountStore(join(dir, "accounts.db"));
  try {
    await accounts.createAccount({
      userId: "u_audit_email",
      email: "verify@example.com",
      displayName: "Tanner",
      passwordHash: "scrypt$mock",
    });

    const issued = await accounts.issueEmailVerification({
      digest: "digest_email_1",
      userId: "u_audit_email",
      createdAt: "2026-12-08T01:00:00.000Z",
      expiresAt: "2026-12-08T02:00:00.000Z",
      minimumIntervalSeconds: 60,
    });
    assert.equal(issued.allowed, true);

    const verified = await accounts.consumeEmailVerification(
      "digest_email_1",
      "2026-12-08T01:05:00.000Z",
    );
    assert.equal(verified?.user.user_id, "u_audit_email");

    const events = await accounts.listAuditEvents({
      scope: "account",
      actorUserId: "u_audit_email",
      workspaceOwnerId: "u_audit_email",
      limit: 10,
    });
    const actions = events.map((e) => e.action);
    assert.ok(actions.includes("auth.email_verification_requested"));
    assert.ok(actions.includes("auth.email_verified"));
  } finally {
    accounts.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
