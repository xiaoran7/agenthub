import assert from "node:assert/strict";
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
import { BearerTokenAuthenticator } from "../src/auth.js";
import {
  KeyframeGate,
  RECORD_DELTA,
  RECORD_HEADER_BYTES,
  RECORD_KEY,
  RECORD_META,
  sanitizeStreamControl,
} from "../src/remote-desktop-stream.js";
import { RemoteContentStore } from "../src/remote-store.js";
import { InMemoryGatewayStore } from "../src/store.js";
import { connectRunnerWs, makeRunnerKeys } from "./test-helpers.js";

function record(kind: number, seq: number, bytes = 32): Buffer {
  const out = Buffer.alloc(RECORD_HEADER_BYTES + bytes, seq & 0xff);
  out[0] = kind;
  out.writeUInt32BE(seq, 1);
  return out;
}

async function* readRecords(body: ReadableStream<Uint8Array>) {
  let buffered = Buffer.alloc(0);
  for await (const chunk of body) {
    buffered = Buffer.concat([buffered, chunk]);
    while (buffered.length >= 4) {
      const length = buffered.readUInt32BE(0);
      if (buffered.length < 4 + length) break;
      yield buffered.subarray(4, 4 + length);
      buffered = buffered.subarray(4 + length);
    }
  }
}

const meta = (payload: Buffer) =>
  JSON.parse(payload.subarray(RECORD_HEADER_BYTES).toString()) as Record<
    string,
    unknown
  >;

test("a dropped delta keeps the gate shut until a keyframe fits", () => {
  const gate = new KeyframeGate();
  const full = 1024 * 1024;
  assert.equal(gate.admit(RECORD_DELTA, 0), "drop");
  assert.equal(gate.admit(RECORD_KEY, 0), "send");
  assert.equal(gate.admit(RECORD_DELTA, 0), "send");
  assert.equal(gate.admit(RECORD_DELTA, full), "resync");
  assert.equal(gate.admit(RECORD_DELTA, 0), "drop");
  assert.equal(gate.admit(RECORD_KEY, full), "resync");
  assert.equal(gate.admit(RECORD_META, full), "send");
  assert.equal(gate.admit(RECORD_KEY, 0), "send");
  assert.equal(gate.admit(RECORD_DELTA, 0), "send");
});

test("stream control is bounded and rejects malformed input", () => {
  assert.deepEqual(
    sanitizeStreamControl({
      ack: 7,
      travel_ms: -12,
      keyframe: true,
      config: { fps: 999, max_width: 10, evil: 1 },
      inputs: [
        { kind: "MOVE", x: 5, y: -1, extra: true },
        { kind: "text", text: "hi", id: 3 },
      ],
    }),
    {
      ack: 7,
      travel_ms: -12,
      keyframe: true,
      config: { fps: 60, max_width: 320 },
      inputs: [
        { kind: "move", x: 1, y: 0 },
        { kind: "text", text: "hi", id: 3 },
      ],
    },
  );
  for (const inputs of ["x", [null], new Array(65).fill({ kind: "move" })]) {
    assert.throws(() => sanitizeStreamControl({ inputs }));
  }
  for (const half of [{ ack: 7 }, { travel_ms: 3 }]) {
    assert.throws(() => sanitizeStreamControl(half), /invalid_desktop_ack/);
  }
});

test("desktop stream relays media, forwards control and enforces access", async () => {
  const dir = mkdtempSync(join(tmpdir(), "agenthub-desktop-stream-"));
  const store = new InMemoryGatewayStore();
  const content = new RemoteContentStore(join(dir, "remote.db"));
  const owner = "owner-stream";
  const token = "s".repeat(32);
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
  const streaming = makeRunnerKeys();
  const legacy = makeRunnerKeys();
  const runner = "dev_" + "4".repeat(32);
  const legacyRunner = "dev_" + "5".repeat(32);
  await store.registerDevice(owner, runner, streaming.publicKey);
  await store.registerDevice(owner, legacyRunner, legacy.publicKey);
  const app = createGatewayApp({
    store,
    accounts,
    authenticator: new BearerTokenAuthenticator(owner, token),
    remoteContent: content,
  });
  const address = await app.listen({ port: 0, host: "127.0.0.1" });
  const mediaUrl = address.replace(/^http/, "ws") + "/v3/remote/media";
  const headers = {
    authorization: `Bearer ${token}`,
    "content-type": "application/json",
  };
  const base = `${address}/v3/remote/runners/${runner}/desktop/stream`;
  let host = await connectRunnerWs(
    address,
    runner,
    "gen-1",
    ["host_rpc", "desktop_stream"],
    streaming.keys.privateKey,
  );
  const old = await connectRunnerWs(
    address,
    legacyRunner,
    "gen-1",
    ["host_rpc"],
    legacy.keys.privateKey,
  );

  const open = async () => {
    const response = fetch(`${base}?fps=60&max_width=1920`, { headers });
    const rpc = await host.nextFrame("host_rpc");
    assert.equal(rpc.action, "desktop_stream_open");
    const params = rpc.params as Record<string, unknown>;
    host.ws.send(
      JSON.stringify({
        type: "host_rpc_result",
        request_id: rpc.request_id,
        ok: true,
        data: {},
      }),
    );
    const media = new WebSocket(mediaUrl);
    media.on("open", () => media.send(String(params.ticket)));
    const control: Record<string, unknown>[] = [];
    let wake = () => {};
    media.on("message", (data) => {
      control.push(JSON.parse(data.toString()) as Record<string, unknown>);
      wake();
    });
    const nextControl = async () => {
      while (control.length === 0) {
        await new Promise<void>((resolve) => (wake = resolve));
      }
      return control.shift()!;
    };
    assert.deepEqual(await nextControl(), { start: true });
    const res = await response;
    assert.equal(res.status, 200);
    const records = readRecords(res.body!);
    const first = meta((await records.next()).value!);
    assert.equal(first.type, "stream");
    return {
      params,
      media,
      nextControl,
      records,
      id: String(first.stream_id),
    };
  };

  try {
    const unsupported = await fetch(
      `${address}/v3/remote/runners/${legacyRunner}/desktop/stream`,
      { headers },
    );
    assert.equal(unsupported.status, 501);
    const member = await fetch(base, {
      headers: { cookie: `agent_pulse_session=${memberCookie}` },
    });
    assert.equal(member.status, 403);

    const crossSite = await fetch(base, {
      headers: { ...headers, "sec-fetch-site": "cross-site" },
    });
    assert.equal(crossSite.status, 403);

    // Browsers send no Sec-Fetch-Site from plain HTTP pages.
    for (const from of [
      { origin: "https://evil.example" },
      { referer: "https://evil.example/page" },
    ]) {
      const foreign = await fetch(base, {
        headers: { cookie: `agent_pulse_session=${memberCookie}`, ...from },
      });
      assert.equal(foreign.status, 403);
      assert.equal(
        ((await foreign.json()) as { error: string }).error,
        "csrf_rejected",
      );
    }
    const samePage = await fetch(base, {
      headers: {
        cookie: `agent_pulse_session=${memberCookie}`,
        referer: `${address}/remote`,
      },
    });
    assert.equal(
      ((await samePage.json()) as { error: string }).error,
      "workspace_permission_denied",
    );

    // Silent anonymous sockets must not keep a Runner with a ticket out.
    const silent = await Promise.all(
      Array.from({ length: 40 }, async () => {
        const ws = new WebSocket(mediaUrl);
        ws.on("error", () => {});
        await new Promise((resolve) => ws.once("open", resolve));
        return ws;
      }),
    );
    const stream = await open();
    for (const ws of silent) ws.terminate();
    assert.equal(stream.params.fps, 60);
    assert.equal(stream.params.max_width, 1920);

    const replay = new WebSocket(mediaUrl);
    replay.on("open", () => replay.send(String(stream.params.ticket)));
    const replayCode = await new Promise((resolve) =>
      replay.on("close", resolve),
    );
    assert.equal(replayCode, 1008);

    stream.media.send(record(RECORD_KEY, 1));
    stream.media.send(record(RECORD_DELTA, 2));
    assert.deepEqual(
      (await stream.records.next()).value,
      record(RECORD_KEY, 1),
    );
    assert.deepEqual(
      (await stream.records.next()).value,
      record(RECORD_DELTA, 2),
    );

    const posted = await fetch(`${base}/${stream.id}`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        ack: 2,
        travel_ms: 4,
        inputs: [{ kind: "move", x: 0.5, y: 0.5 }],
      }),
    });
    assert.equal(posted.status, 200);
    assert.deepEqual(await stream.nextControl(), {
      ack: 2,
      travel_ms: 4,
      inputs: [{ kind: "move", x: 0.5, y: 0.5 }],
    });

    stream.media.close();
    const end = meta((await stream.records.next()).value!);
    assert.deepEqual(end, { type: "end", reason: "runner_media_closed" });
    assert.equal((await stream.records.next()).done, true);
    const late = await fetch(`${base}/${stream.id}`, {
      method: "POST",
      headers,
      body: "{}",
    });
    assert.equal(late.status, 409);

    const second = await open();
    const mediaClosed = new Promise((resolve) =>
      second.media.on("close", resolve),
    );
    await second.records.return(undefined);
    await mediaClosed;

    // The media channel can come and go before the open result arrives.
    const delayed = fetch(base, { headers });
    const rpc = await host.nextFrame("host_rpc");
    const early = new WebSocket(mediaUrl);
    early.on("open", () => {
      early.send(String((rpc.params as Record<string, unknown>).ticket));
      early.close();
    });
    await new Promise((resolve) => early.on("close", resolve));
    host.ws.send(
      JSON.stringify({
        type: "host_rpc_result",
        request_id: rpc.request_id,
        ok: true,
        data: {},
      }),
    );
    const ended = await delayed;
    assert.equal(ended.status, 504);
    assert.equal(
      ((await ended.json()) as { error: string }).error,
      "runner_media_closed",
    );

    // A Runner error longer than a close reason still ends the request.
    const failing = fetch(base, { headers });
    const failedRpc = await host.nextFrame("host_rpc");
    const failedMedia = new WebSocket(mediaUrl);
    await new Promise((resolve) => failedMedia.once("open", resolve));
    failedMedia.send(
      String((failedRpc.params as Record<string, unknown>).ticket),
    );
    const failedClose = new Promise((resolve) =>
      failedMedia.once("close", (_code, reason) => resolve(String(reason))),
    );
    // The pong proves the gateway has already read the ticket.
    failedMedia.ping();
    await new Promise((resolve) => failedMedia.once("pong", resolve));
    const longError = "x".repeat(200);
    host.ws.send(
      JSON.stringify({
        type: "host_rpc_result",
        request_id: failedRpc.request_id,
        ok: false,
        error: longError,
      }),
    );
    const failed = await failing;
    assert.equal(((await failed.json()) as { error: string }).error, longError);
    assert.equal(await failedClose, "stream_closed");

    const third = await open();
    const capabilities = ["host_rpc", "desktop_stream"];
    const reconnect = (generation: string) =>
      connectRunnerWs(
        address,
        runner,
        generation,
        capabilities,
        streaming.keys.privateKey,
      );
    host = await reconnect("gen-1");
    third.media.send(record(RECORD_KEY, 1));
    assert.deepEqual((await third.records.next()).value, record(RECORD_KEY, 1));
    host = await reconnect("gen-2");
    assert.deepEqual(meta((await third.records.next()).value!), {
      type: "end",
      reason: "runner_restarted",
    });
  } finally {
    host.ws.terminate();
    old.ws.terminate();
    await app.close();
    content.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
