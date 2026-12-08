import assert from "node:assert/strict";
import test from "node:test";

import { deviceShortId } from "../src/lib/format";
import { deriveConsoleSessionFlags } from "../src/lib/remote-command-helpers";
import { formatCacheHitRate } from "../src/lib/remote-insights-client";

test("device IDs shorten but stay recognizable", () => {
  assert.equal(
    deviceShortId("dev_56475aa75463474c0285df5dbf2bcab7"),
    "dev_56475aa7…",
  );
  assert.equal(deviceShortId("dev_short"), "dev_short");
});

test("formatCacheHitRate uses uncached input + cacheRead + cacheWrite denominator", () => {
  assert.equal(formatCacheHitRate(40_000, 20_000, 0), "33.3%");
  assert.equal(formatCacheHitRate(6_302_626, 68_289_792, 0), "91.6%");
  assert.equal(formatCacheHitRate(100, 100, 100), "33.3%");
  assert.equal(formatCacheHitRate(1, 100_000, 0), "99.9%");
  assert.equal(formatCacheHitRate(0, 10_000, 0), "100%");
  assert.equal(formatCacheHitRate(0, 0, 0), "0%");
});

test("deriveConsoleSessionFlags lets idle universal_preview sessions take control on send while locking running external sessions", () => {
  const runner = {
    runner_id: "r1",
    online: true,
    codex_session_control: true,
    universal_preview: true,
    session_release: true,
    hello: {
      discovery: {
        candidates: [
          {
            provider_session_id: "antigravity_idle-1",
            resumable: true,
            execution_state: "idle",
          },
          {
            provider_session_id: "antigravity_busy-1",
            resumable: false,
            execution_state: "running",
          },
        ],
      },
    },
  } as any;
  const idleSession = {
    runner_id: "r1",
    online: true,
    binding: {
      hub_session_id: "hub-idle",
      provider_session_id: "antigravity_idle-1",
      control_connected: false,
      execution_state: "idle",
    },
  } as any;
  const busySession = {
    runner_id: "r1",
    online: true,
    binding: {
      hub_session_id: "hub-busy",
      provider_session_id: "antigravity_busy-1",
      control_connected: false,
      execution_state: "running",
    },
  } as any;

  const idleFlags = deriveConsoleSessionFlags(
    "r1/hub-idle",
    [idleSession, busySession],
    [runner],
    [],
    "r1",
  );
  assert.equal(idleFlags.isReadOnlyExternal, false);
  assert.equal(idleFlags.canTakeControl, true);

  const busyFlags = deriveConsoleSessionFlags(
    "r1/hub-busy",
    [idleSession, busySession],
    [runner],
    [],
    "r1",
  );
  assert.equal(busyFlags.isReadOnlyExternal, true);
  assert.equal(busyFlags.canTakeControl, false);
});
