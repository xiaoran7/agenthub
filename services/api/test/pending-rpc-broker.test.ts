import assert from "node:assert/strict";
import test from "node:test";

import { PendingRpcBroker } from "../src/pending-rpc-broker.js";
import { RemoteStoreError } from "../src/remote-event-validation.js";
import { PendingFsCommandBroker } from "../src/remote-fs.js";
import { PendingHostRpcBroker } from "../src/remote-host-rpc.js";
import { PendingInsightsCommandBroker } from "../src/remote-insights-cache.js";
import { PendingPluginCommandBroker } from "../src/remote-plugins.js";

test("PendingRpcBroker decrements O(1) runnerCounts on resolve, timeout, cancel, and runner disconnect", async () => {
  const broker = new PendingRpcBroker<string, { gen: string }>({
    maxPerRunner: 2,
    maxTotal: 4,
    conflictCode: "req_conflict",
    busyCode: "req_busy",
    timeoutCode: "req_timeout",
    rejectSync: true,
  });

  // 1. Resolve decrements runner count and restores per-runner capacity.
  const p1 = broker.register("r1-1", "runner-a", 5_000, { gen: "g1" });
  const p2 = broker.register("r1-2", "runner-a", 5_000, { gen: "g1" });
  assert.equal(broker.pendingCount, 2);
  assert.equal(broker.runnerPendingCount("runner-a"), 2);
  assert.throws(
    () => broker.register("r1-3", "runner-a", 5_000, { gen: "g1" }),
    (err: unknown) =>
      err instanceof RemoteStoreError && err.code === "req_busy",
  );
  // Non-matching predicate leaves entry and counts intact.
  assert.equal(
    broker.resolveMatching(
      "r1-1",
      (r, m) => r === "runner-a" && m.gen === "wrong",
      "ok",
    ),
    false,
  );
  assert.equal(broker.runnerPendingCount("runner-a"), 2);

  assert.equal(
    broker.resolveMatching(
      "r1-1",
      (r, m) => r === "runner-a" && m.gen === "g1",
      "ok-1",
    ),
    true,
  );
  assert.equal(await p1, "ok-1");
  assert.equal(broker.pendingCount, 1);
  assert.equal(broker.runnerPendingCount("runner-a"), 1);

  // 2. Timeout decrements runner count (keep event loop alive since broker timer is unref'd).
  const keepAlive = setTimeout(() => {}, 200);
  try {
    const pTimeout = broker.register("r1-timeout", "runner-a", 15, {
      gen: "g1",
    });
    assert.equal(broker.runnerPendingCount("runner-a"), 2);
    await assert.rejects(
      pTimeout,
      (err: unknown) =>
        err instanceof RemoteStoreError && err.code === "req_timeout",
    );
  } finally {
    clearTimeout(keepAlive);
  }
  assert.equal(broker.runnerPendingCount("runner-a"), 1);
  assert.equal(broker.pendingCount, 1);

  // 3. Cancel (with code and silent) decrements runner count.
  broker.cancel("r1-2", "req_aborted");
  await assert.rejects(
    p2,
    (err: unknown) =>
      err instanceof RemoteStoreError && err.code === "req_aborted",
  );
  assert.equal(broker.runnerPendingCount("runner-a"), 0);
  assert.equal(broker.pendingCount, 0);

  let settledSilently = false;
  const pSilent = broker.register("r1-silent", "runner-a", 5_000, {
    gen: "g1",
  });
  pSilent.then(
    () => {
      settledSilently = true;
    },
    () => {
      settledSilently = true;
    },
  );
  broker.cancel("r1-silent");
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(settledSilently, false);
  assert.equal(broker.runnerPendingCount("runner-a"), 0);
  assert.equal(broker.pendingCount, 0);

  // 4. Runner disconnect (rejectForRunner) clears only that runner's entries and counts.
  const pa1 = broker.register("ra-1", "runner-a", 5_000, { gen: "g1" });
  const pa2 = broker.register("ra-2", "runner-a", 5_000, { gen: "g1" });
  const pb1 = broker.register("rb-1", "runner-b", 5_000, { gen: "g2" });
  assert.equal(broker.pendingCount, 3);
  assert.equal(broker.runnerPendingCount("runner-a"), 2);
  assert.equal(broker.runnerPendingCount("runner-b"), 1);

  broker.rejectForRunner("runner-a", "runner_disconnected");
  await assert.rejects(
    pa1,
    (err: unknown) =>
      err instanceof RemoteStoreError && err.code === "runner_disconnected",
  );
  await assert.rejects(
    pa2,
    (err: unknown) =>
      err instanceof RemoteStoreError && err.code === "runner_disconnected",
  );
  assert.equal(broker.runnerPendingCount("runner-a"), 0);
  assert.equal(broker.runnerPendingCount("runner-b"), 1);
  assert.equal(broker.pendingCount, 1);

  // Runner A can immediately accept new requests after disconnect cleanup.
  const pa3 = broker.register("ra-3", "runner-a", 5_000, { gen: "g3" });
  assert.equal(broker.runnerPendingCount("runner-a"), 1);

  broker.rejectAll("shutdown");
  await assert.rejects(
    pb1,
    (err: unknown) =>
      err instanceof RemoteStoreError && err.code === "shutdown",
  );
  await assert.rejects(
    pa3,
    (err: unknown) =>
      err instanceof RemoteStoreError && err.code === "shutdown",
  );
  assert.equal(broker.pendingCount, 0);
  assert.equal(broker.runnerPendingCount("runner-a"), 0);
  assert.equal(broker.runnerPendingCount("runner-b"), 0);
});

test("PendingRpcBroker honors rejectSync=false (Promise.reject) vs rejectSync=true (sync throw)", async () => {
  const asyncBroker = new PendingRpcBroker<string>({
    maxPerRunner: 1,
    conflictCode: "async_conflict",
    busyCode: "async_busy",
    timeoutCode: "async_timeout",
    rejectSync: false,
  });

  const p1 = asyncBroker.register("id-1", "r1", 5_000, undefined);
  await assert.rejects(
    asyncBroker.register("id-1", "r1", 5_000, undefined),
    (err: unknown) =>
      err instanceof RemoteStoreError && err.code === "async_conflict",
  );
  await assert.rejects(
    asyncBroker.register("id-2", "r1", 5_000, undefined),
    (err: unknown) =>
      err instanceof RemoteStoreError && err.code === "async_busy",
  );
  asyncBroker.rejectAll("cleanup");
  await p1.catch(() => {});
});

test("Domain broker facades preserve sync/async errors, cancel semantics, and domain validation", async () => {
  // PendingFsCommandBroker: sync throws, rejecting cancel, owner/runner/generation check
  const fsBroker = new PendingFsCommandBroker();
  const fsP = fsBroker.register("fs-1", "o1", "r1", "g1", 5_000);
  assert.throws(
    () => fsBroker.register("fs-1", "o1", "r1", "g1", 5_000),
    (err: unknown) =>
      err instanceof RemoteStoreError && err.code === "fs_request_conflict",
  );
  assert.equal(
    fsBroker.rejectForConnection("o1", "r1", "wrong-gen", "fs-1", "bad"),
    false,
  );
  fsBroker.cancel("fs-1");
  await assert.rejects(
    fsP,
    (err: unknown) =>
      err instanceof RemoteStoreError && err.code === "fs_request_aborted",
  );

  // PendingHostRpcBroker: async Promise.reject and silent cancel
  const hostBroker = new PendingHostRpcBroker();
  const hostP = hostBroker.register("h-1", "o1", "r1", "g1", 5_000);
  let hostSettled = false;
  hostP.then(
    () => {
      hostSettled = true;
    },
    () => {
      hostSettled = true;
    },
  );
  hostBroker.cancel("h-1");
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(hostSettled, false);

  // PendingInsightsCommandBroker: async Promise.reject and action mismatch rejection
  const insightsBroker = new PendingInsightsCommandBroker();
  const insP = insightsBroker.register(
    "ins-1",
    "o1",
    "r1",
    "g1",
    "usage",
    5_000,
  );
  await assert.rejects(
    insightsBroker.register("ins-1", "o1", "r1", "g1", "usage", 5_000),
    (err: unknown) =>
      err instanceof RemoteStoreError &&
      err.code === "insights_request_conflict",
  );
  assert.equal(
    insightsBroker.resolve("o1", "r1", "g1", {
      type: "insights_result",
      request_id: "ins-1",
      action: "capabilities",
      ok: true,
    }),
    true,
  );
  await assert.rejects(
    insP,
    (err: unknown) =>
      err instanceof RemoteStoreError && err.code === "invalid_insights_result",
  );

  // PendingPluginCommandBroker: sync throws and state.request_id / boolean state.ok guard
  const pluginBroker = new PendingPluginCommandBroker(2, 4);
  const plP = pluginBroker.register("pl-1", "r1", 5_000);
  assert.throws(
    () => pluginBroker.register("pl-1", "r1", 5_000),
    (err: unknown) =>
      err instanceof RemoteStoreError && err.code === "plugin_request_conflict",
  );
  assert.equal(
    pluginBroker.resolve("r1", {
      type: "plugin_state",
      request_id: "pl-1",
      plugins: [],
    }),
    false,
  );
  assert.equal(pluginBroker.pendingCount, 1);
  assert.equal(
    pluginBroker.resolve("r1", {
      type: "plugin_state",
      request_id: "pl-1",
      ok: true,
      plugins: [],
    }),
    true,
  );
  assert.equal((await plP).ok, true);
  assert.equal(pluginBroker.pendingCount, 0);
});
