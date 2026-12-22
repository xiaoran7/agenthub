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
import { validateRemoteEventRaw } from "../src/remote-event-validation.js";
import { BearerTokenAuthenticator } from "../src/auth.js";
import { RemoteContentStore } from "../src/remote-store.js";
import { InMemoryGatewayStore } from "../src/store.js";
import { connectRunnerWs, makeRunnerKeys } from "./test-helpers.js";

function sampleSystemSnapshot(cpuPct = 24.5) {
  return {
    ok: true,
    hostname: "xiaotang",
    platform: "win32",
    osName: "Windows 11 Pro",
    osVersion: "Build 26100",
    arch: "x64",
    activityState: "active",
    idleSeconds: 5,
    power: { source: "ac", batteryPct: 100, charging: false },
    cpu: { model: "AMD Ryzen 7", logicalCores: 16, usagePct: cpuPct },
    memory: {
      totalBytes: 16_000_000_000,
      usedBytes: 8_000_000_000,
      availableBytes: 8_000_000_000,
      usedPct: 50,
    },
    disk: {
      mount: "C:",
      totalBytes: 512_000_000_000,
      usedBytes: 256_000_000_000,
      freeBytes: 256_000_000_000,
      usedPct: 50,
    },
    version: {
      component: "agenthub-runner",
      currentVersion: "0.2.0",
      latestVersion: null,
      upToDate: null,
    },
    sampledAt: new Date().toISOString(),
  };
}

test("remote host_rpc supports live hardware telemetry, cache/force, desktop RPC, RBAC, and capability checks", async () => {
  const dir = mkdtempSync(join(tmpdir(), "agenthub-host-rpc-"));
  const store = new InMemoryGatewayStore();
  const content = new RemoteContentStore(join(dir, "remote.db"));
  const owner = "owner-host-rpc-1";
  const ownerToken = "h".repeat(32);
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

  const kCap = makeRunnerKeys();
  const kLegacy = makeRunnerKeys();
  const kOffline = makeRunnerKeys();
  const runnerCap = "dev_" + "1".repeat(32);
  const runnerLegacy = "dev_" + "2".repeat(32);
  const runnerOffline = "dev_" + "3".repeat(32);
  await store.registerDevice(owner, runnerCap, kCap.publicKey);
  await store.registerDevice(owner, runnerLegacy, kLegacy.publicKey);
  await store.registerDevice(owner, runnerOffline, kOffline.publicKey);

  const app = createGatewayApp({
    store,
    accounts,
    authenticator: new BearerTokenAuthenticator(owner, ownerToken),
    remoteContent: content,
  });
  const address = await app.listen({ port: 0, host: "127.0.0.1" });
  const ownerHeaders = {
    authorization: `Bearer ${ownerToken}`,
    "content-type": "application/json",
  };

  try {
    const rCap = await connectRunnerWs(
      address,
      runnerCap,
      "gen-cap",
      ["host_rpc"],
      kCap.keys.privateKey,
    );
    const rLegacy = await connectRunnerWs(
      address,
      runnerLegacy,
      "gen-leg",
      ["runner_insights"],
      kLegacy.keys.privateKey,
    );

    // 1. Offline runner -> 503
    const offSys = await fetch(
      `${address}/v3/remote/runners/${runnerOffline}/system`,
      {
        headers: { authorization: `Bearer ${ownerToken}` },
      },
    );
    assert.equal(offSys.status, 503);
    assert.equal(
      ((await offSys.json()) as { error: string }).error,
      "runner_offline",
    );

    // 2. Runner without host_rpc capability -> 501
    const legSys = await fetch(
      `${address}/v3/remote/runners/${runnerLegacy}/system`,
      {
        headers: { authorization: `Bearer ${ownerToken}` },
      },
    );
    assert.equal(legSys.status, 501);
    assert.equal(
      ((await legSys.json()) as { error: string }).error,
      "host_rpc_unsupported",
    );

    // 3. Live hardware telemetry RPC + cache + force bypass
    const sysReq1 = fetch(`${address}/v3/remote/runners/${runnerCap}/system`, {
      headers: { authorization: `Bearer ${ownerToken}` },
    });
    const frame1 = await rCap.nextFrame("host_rpc");
    assert.equal(frame1.action, "system_status");
    rCap.ws.send(
      JSON.stringify({
        type: "host_rpc_result",
        request_id: frame1.request_id,
        ok: true,
        data: { system: sampleSystemSnapshot(31.2) },
      }),
    );
    const sysRes1 = await sysReq1;
    assert.equal(sysRes1.status, 200);
    const sysBody1 = (await sysRes1.json()) as {
      ok: boolean;
      system: { cpu: { usagePct: number } };
    };
    assert.equal(sysBody1.ok, true);
    assert.equal(sysBody1.system.cpu.usagePct, 31.2);

    // Cached hit within TTL (no runner frame needed)
    const sysResCached = await fetch(
      `${address}/v3/remote/runners/${runnerCap}/system`,
      {
        headers: { authorization: `Bearer ${ownerToken}` },
      },
    );
    assert.equal(sysResCached.status, 200);
    const sysBodyCached = (await sysResCached.json()) as {
      system: { cpu: { usagePct: number } };
    };
    assert.equal(sysBodyCached.system.cpu.usagePct, 31.2);

    // force=1 bypasses cache
    const sysReqForce = fetch(
      `${address}/v3/remote/runners/${runnerCap}/system?force=1`,
      {
        headers: { authorization: `Bearer ${ownerToken}` },
      },
    );
    const frameForce = await rCap.nextFrame("host_rpc");
    assert.equal(frameForce.action, "system_status");
    rCap.ws.send(
      JSON.stringify({
        type: "host_rpc_result",
        request_id: frameForce.request_id,
        ok: true,
        data: { system: sampleSystemSnapshot(67.8) },
      }),
    );
    const sysResForce = await sysReqForce;
    assert.equal(sysResForce.status, 200);
    assert.equal(
      ((await sysResForce.json()) as { system: { cpu: { usagePct: number } } })
        .system.cpu.usagePct,
      67.8,
    );

    // 4. Desktop RPC RBAC: member forbidden (403)
    const memberDesk = await fetch(
      `${address}/v3/remote/runners/${runnerCap}/desktop`,
      {
        method: "POST",
        headers: {
          cookie: `agent_pulse_session=${memberCookie}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ action: "screen_info" }),
      },
    );
    assert.equal(memberDesk.status, 403);

    // 5. Desktop RPC invalid action -> 400
    const badDesk = await fetch(
      `${address}/v3/remote/runners/${runnerCap}/desktop`,
      {
        method: "POST",
        headers: ownerHeaders,
        body: JSON.stringify({ action: "shell_exec" }),
      },
    );
    assert.equal(badDesk.status, 400);

    // 6. Desktop RPC capture clamps max_width/quality & returns frame
    const capReq = fetch(`${address}/v3/remote/runners/${runnerCap}/desktop`, {
      method: "POST",
      headers: ownerHeaders,
      body: JSON.stringify({
        action: "capture",
        max_width: 9999,
        quality: 999,
      }),
    });
    const capFrame = await rCap.nextFrame("host_rpc");
    assert.equal(capFrame.action, "desktop_capture");
    const capParams = capFrame.params as { max_width: number; quality: number };
    assert.equal(capParams.max_width, 1920);
    assert.equal(capParams.quality, 90);
    rCap.ws.send(
      JSON.stringify({
        type: "host_rpc_result",
        request_id: capFrame.request_id,
        ok: true,
        data: {
          width: 1920,
          height: 1080,
          hash: "abcd",
          unchanged: false,
          jpeg_b64: "/9j/4AAQ",
        },
      }),
    );
    const capRes = await capReq;
    assert.equal(capRes.status, 200);
    const capBody = (await capRes.json()) as {
      ok: boolean;
      width: number;
      jpeg_b64: string;
    };
    assert.equal(capBody.ok, true);
    assert.equal(capBody.width, 1920);
    assert.equal(capBody.jpeg_b64, "/9j/4AAQ");

    // 7. Desktop RPC input clamps normalized coordinates [0, 1]
    const inputReq = fetch(
      `${address}/v3/remote/runners/${runnerCap}/desktop`,
      {
        method: "POST",
        headers: ownerHeaders,
        body: JSON.stringify({
          action: "input",
          kind: "click",
          x: 1.5,
          y: -0.2,
          button: "left",
        }),
      },
    );
    const inputFrame = await rCap.nextFrame("host_rpc");
    assert.equal(inputFrame.action, "desktop_input");
    const inputParams = inputFrame.params as {
      kind: string;
      x: number;
      y: number;
      button: string;
    };
    assert.equal(inputParams.kind, "click");
    assert.equal(inputParams.x, 1);
    assert.equal(inputParams.y, 0);
    rCap.ws.send(
      JSON.stringify({
        type: "host_rpc_result",
        request_id: inputFrame.request_id,
        ok: true,
        data: { applied: true },
      }),
    );
    const inputRes = await inputReq;
    assert.equal(inputRes.status, 200);
    assert.equal(
      ((await inputRes.json()) as { applied: boolean }).applied,
      true,
    );

    const openPage = (url: string) =>
      fetch(`${address}/v3/remote/runners/${runnerCap}/desktop`, {
        method: "POST",
        headers: ownerHeaders,
        body: JSON.stringify({ action: "open_local_page", url }),
      });
    for (const url of [
      "file:///x",
      "https://localhost.example.org",
      "https://name@localhost/",
      "http://10.0.0.1",
    ]) {
      assert.equal((await openPage(url)).status, 400);
    }
    const url = "http://127.0.0.1:8000/demo?x=1#ok";
    const pageRequest = openPage(url);
    const pageFrame = await rCap.nextFrame("host_rpc");
    assert.equal(pageFrame.action, "desktop_open_local_page");
    assert.deepEqual(pageFrame.params, { url });
    rCap.ws.send(
      JSON.stringify({
        type: "host_rpc_result",
        request_id: pageFrame.request_id,
        ok: true,
        data: { opened: true },
      }),
    );
    assert.deepEqual(await (await pageRequest).json(), {
      ok: true,
      opened: true,
    });

    const filesUrl = `${address}/v3/remote/runners/${runnerCap}/fs/workspace`;
    const filesBody = { action: "list", hub_session_id: "test", path: "" };
    const denied = await fetch(filesUrl, {
      method: "POST",
      headers: {
        cookie: `agent_pulse_session=${memberCookie}`,
        "content-type": "application/json",
      },
      body: JSON.stringify(filesBody),
    });
    assert.equal(denied.status, 403);
    const workspaceRequest = async (
      action: string,
      path: string,
      response: Record<string, unknown>,
    ) => {
      const request = fetch(filesUrl, {
        method: "POST",
        headers: ownerHeaders,
        body: JSON.stringify({
          ...filesBody,
          action,
          path,
          workspace: "ignored",
        }),
      });
      const frame = await rCap.nextFrame("host_rpc");
      assert.equal(frame.action, "workspace_files");
      assert.deepEqual(frame.params, { ...filesBody, action, path });
      rCap.ws.send(
        JSON.stringify({
          type: "host_rpc_result",
          request_id: frame.request_id,
          ...response,
        }),
      );
      return request;
    };
    for (const parent of ["", "docs/notes"]) {
      const file = {
        name: "示例.txt",
        path: "ws-file-1234567890abcdef",
        isDir: false,
      };
      const listing = await workspaceRequest("list", parent, {
        ok: true,
        data: { entries: [file] },
      });
      const result = (await listing.json()) as { entries: { path: string }[] };
      const path = result.entries[0]!.path;
      assert.equal(path, parent ? "docs/notes/示例.txt" : "示例.txt");
      const preview = await workspaceRequest("read", path, {
        ok: true,
        data: { content: "ok" },
      });
      assert.deepEqual(await preview.json(), { ok: true, content: "ok" });
    }
    const invalid = await workspaceRequest("list", "", {
      ok: true,
      data: { entries: [{ name: "../private" }] },
    });
    assert.equal(invalid.status, 502);
    const binary = await workspaceRequest("read", "image.png", {
      ok: false,
      error: "binary_file",
    });
    assert.equal(binary.status, 415);
    assert.deepEqual(await binary.json(), { ok: false, error: "binary_file" });
    rCap.ws.close();
    rLegacy.ws.close();
  } finally {
    await app.close();
    content.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("validates measured turn and snapshot times", () => {
  for (const duration of [0, 3553, 87626, -1, "1", 1.5, 1e30]) {
    for (const event of [
      {
        kind: "turn/completed",
        raw: { params: { turn: { id: "test", durationMs: duration } } },
      },
      {
        kind: "history/snapshot",
        raw: {
          params: {
            items: [{ role: "assistant", text: "ok", duration_ms: duration }],
          },
        },
      },
    ]) {
      if (
        typeof duration === "number" &&
        Number.isSafeInteger(duration) &&
        duration >= 0
      ) {
        validateRemoteEventRaw(event, false);
      } else {
        assert.throws(() => validateRemoteEventRaw(event, false));
      }
    }
  }
});
