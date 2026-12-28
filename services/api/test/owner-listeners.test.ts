import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";

import { OwnerListenerRegistry } from "../src/owner-listeners.js";
import { RunnerPresence } from "../src/presence.js";
import { RemoteContentStore } from "../src/remote-store.js";
import { registerRemoteStreamEndpoint } from "../src/remote-stream-helpers.js";

test("OwnerListenerRegistry isolates owners, supports wildcards, and prunes empty buckets", () => {
  const registry = new OwnerListenerRegistry<(owner: string) => void>();
  const ownerA: string[] = [];
  const ownerB: string[] = [];
  const wildcard: string[] = [];

  const offA1 = registry.subscribe("owner-a", (o) => ownerA.push(`a1:${o}`));
  const offA2 = registry.subscribe("owner-a", (o) => ownerA.push(`a2:${o}`));
  const offB = registry.subscribe("owner-b", (o) => ownerB.push(`b:${o}`));
  const offWild = registry.subscribe((o) => wildcard.push(`w:${o}`));

  assert.equal(registry.ownerBucketCount, 2);
  assert.equal(registry.wildcardCount, 1);

  registry.notify("owner-a", "owner-a");
  assert.deepEqual(ownerA, ["a1:owner-a", "a2:owner-a"]);
  assert.deepEqual(ownerB, []);
  assert.deepEqual(wildcard, ["w:owner-a"]);

  // Removing one of two listeners keeps the owner bucket intact.
  offA1();
  assert.equal(registry.ownerBucketCount, 2);

  // Removing the last listener for owner-a prunes its empty bucket.
  offA2();
  assert.equal(registry.ownerBucketCount, 1);

  // Calling unsubscribe again is a safe no-op.
  offA2();
  assert.equal(registry.ownerBucketCount, 1);

  // Undefined owner falls back to all remaining owner buckets + wildcards.
  registry.notify(undefined, "broadcast");
  assert.deepEqual(ownerB, ["b:broadcast"]);
  assert.deepEqual(wildcard, ["w:owner-a", "w:broadcast"]);

  offB();
  offWild();
  assert.equal(registry.ownerBucketCount, 0);
  assert.equal(registry.wildcardCount, 0);
});

test("OwnerListenerRegistry handles unsubscribe-during-notify, error isolation, and stale unsubscribes after clear", () => {
  const registry = new OwnerListenerRegistry<(val: string) => void>();
  const seen: string[] = [];

  let offSelf = () => {};
  offSelf = registry.subscribe("owner-a", (val) => {
    seen.push(`first:${val}`);
    offSelf();
  });
  registry.subscribe("owner-a", () => {
    throw new Error("boom");
  });
  registry.subscribe("owner-a", (val) => {
    seen.push(`third:${val}`);
  });

  registry.notify("owner-a", "ev1");
  assert.deepEqual(seen, ["first:ev1", "third:ev1"]);

  // Second notify should not invoke the unsubscribed listener.
  registry.notify("owner-a", "ev2");
  assert.deepEqual(seen, ["first:ev1", "third:ev1", "third:ev2"]);

  // Clear empties maps/sets and stale unsubscribes do not disturb new listeners.
  const staleOff = registry.subscribe("owner-c", () => seen.push("stale"));
  registry.clear();
  assert.equal(registry.ownerBucketCount, 0);
  assert.equal(registry.wildcardCount, 0);

  const freshSeen: string[] = [];
  registry.subscribe("owner-c", (val) => freshSeen.push(val));
  staleOff();
  assert.equal(registry.ownerBucketCount, 1);

  registry.notify("owner-c", "after-clear");
  assert.deepEqual(freshSeen, ["after-clear"]);
});

test("RemoteContentStore scopes content and plugin notifications by owner while preserving wildcards", () => {
  const store = new RemoteContentStore(":memory:");
  try {
    const contentA: string[] = [];
    const contentB: string[] = [];
    const contentWild: string[] = [];
    const pluginA: string[] = [];
    const pluginB: string[] = [];
    const pluginWild: string[] = [];

    const offContentA = store.onChange("owner-a", (o) => contentA.push(o));
    const offContentB = store.onChange("owner-b", (o) => contentB.push(o));
    const offContentWild = store.onChange((o) => contentWild.push(o));
    const offPluginA = store.onPluginChange("owner-a", (o, r) =>
      pluginA.push(`${o}:${r}`),
    );
    const offPluginB = store.onPluginChange("owner-b", (o, r) =>
      pluginB.push(`${o}:${r}`),
    );
    const offPluginWild = store.onPluginChange((o, r) =>
      pluginWild.push(`${o}:${r}`),
    );

    // Content notify only wakes owner-a + wildcard.
    store.notify("owner-a");
    assert.deepEqual(contentA, ["owner-a"]);
    assert.deepEqual(contentB, []);
    assert.deepEqual(contentWild, ["owner-a"]);

    // Plugin save notifies plugin + content listeners for owner-a + wildcards only.
    store.register("owner-a", "runner-1");
    store.saveRunnerPlugins("owner-a", "runner-1", undefined, []);
    assert.deepEqual(pluginA, ["owner-a:runner-1"]);
    assert.deepEqual(pluginB, []);
    assert.deepEqual(pluginWild, ["owner-a:runner-1"]);
    assert.deepEqual(contentA, ["owner-a", "owner-a"]);
    assert.deepEqual(contentB, []);

    // Runner ownership transfer notifies both previous owner and new owner.
    store.register("owner-b", "runner-1");
    assert.deepEqual(contentA, ["owner-a", "owner-a", "owner-a"]);
    assert.deepEqual(contentB, ["owner-b"]);

    // Close clears all listeners and unsubscribe callbacks remain idempotent.
    store.close();
    offContentA();
    offContentB();
    offContentWild();
    offPluginA();
    offPluginB();
    offPluginWild();
    store.notify("owner-a");
    assert.equal(contentA.length, 3);
  } finally {
    store.close();
  }
});

test("RunnerPresence scopes events by owner, supports wildcards, and broadcasts when owner is undefined", async () => {
  const presence = new RunnerPresence();
  try {
    const eventsA: Array<[string, boolean, string | undefined]> = [];
    const eventsB: Array<[string, boolean, string | undefined]> = [];
    const eventsWild: Array<[string, boolean, string | undefined]> = [];

    const offA = presence.onChange("owner-a", (r, online, o) =>
      eventsA.push([r, online, o]),
    );
    const offB = presence.onChange("owner-b", (r, online, o) =>
      eventsB.push([r, online, o]),
    );
    const offWild = presence.onChange((r, online, o) =>
      eventsWild.push([r, online, o]),
    );

    presence.markOnline("runner-a", "owner-a");
    assert.deepEqual(eventsA, [["runner-a", true, "owner-a"]]);
    assert.deepEqual(eventsB, []);
    assert.deepEqual(eventsWild, [["runner-a", true, "owner-a"]]);

    // scheduleOffline with graceMs > 0 notifies only the resolved owner + wildcard.
    let offlineCallbackCalled = false;
    presence.scheduleOffline(
      "runner-a",
      15,
      () => {
        offlineCallbackCalled = true;
      },
      "owner-a",
    );
    await new Promise((resolve) => setTimeout(resolve, 40));
    assert.equal(offlineCallbackCalled, true);
    assert.deepEqual(eventsA, [
      ["runner-a", true, "owner-a"],
      ["runner-a", false, "owner-a"],
    ]);
    assert.deepEqual(eventsB, []);
    assert.deepEqual(eventsWild, [
      ["runner-a", true, "owner-a"],
      ["runner-a", false, "owner-a"],
    ]);

    // Undefined owner broadcasts to all owner buckets and wildcards.
    presence.markOnline("runner-unknown");
    assert.deepEqual(eventsA.at(-1), ["runner-unknown", true, undefined]);
    assert.deepEqual(eventsB.at(-1), ["runner-unknown", true, undefined]);
    assert.deepEqual(eventsWild.at(-1), ["runner-unknown", true, undefined]);

    presence.markOffline("runner-unknown");
    assert.deepEqual(eventsA.at(-1), ["runner-unknown", false, undefined]);
    assert.deepEqual(eventsB.at(-1), ["runner-unknown", false, undefined]);

    // Close clears listeners and unsubscribe stays idempotent.
    presence.close();
    offA();
    offB();
    offWild();
    presence.markOnline("runner-after-close", "owner-a");
    assert.equal(eventsA.length, 4);
  } finally {
    presence.close();
  }
});

test("registerRemoteStreamEndpoint isolates SSE streams by owner and validates undefined-owner presence via runnerOwner", async () => {
  const content = new RemoteContentStore(":memory:");
  const presence = new RunnerPresence();
  const streams = new Set<(destroySocket?: boolean) => void>();
  const ownerStreams = new Map<
    string,
    Set<(destroySocket?: boolean) => void>
  >();
  const revalidators = new Set<() => void>();
  let streamHandler:
    ((req: unknown, rep: unknown) => Promise<void>) | undefined;

  registerRemoteStreamEndpoint(
    {
      get: (
        _path: string,
        handler: (req: unknown, rep: unknown) => Promise<void>,
      ) => {
        streamHandler = handler;
      },
    } as never,
    content,
    streams,
    ownerStreams,
    revalidators,
    async (req) => (req as unknown as { owner: string }).owner,
    () => 1,
    60_000,
    presence,
  );

  const openStream = async (owner: string) => {
    const written: string[] = [];
    const raw = Object.assign(new EventEmitter(), {
      destroyed: false,
      writableEnded: false,
      writableNeedDrain: false,
      socket: { setNoDelay: () => {} },
      writeHead: () => {},
      end: () => {
        raw.writableEnded = true;
      },
      destroy: () => {
        raw.destroyed = true;
      },
      write: (chunk: string) => {
        written.push(chunk);
        return true;
      },
    });
    await streamHandler!({ owner, query: {} }, { hijack: () => {}, raw });
    return { written, raw };
  };

  try {
    content.register("owner-a", "runner-a");
    content.register("owner-b", "runner-b");

    const streamA = await openStream("owner-a");
    const streamB = await openStream("owner-b");
    const baseLenA = streamA.written.length;
    const baseLenB = streamB.written.length;

    // Plugin update for owner-a only writes to streamA.
    content.saveRunnerPlugins("owner-a", "runner-a", undefined, []);
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.ok(
      streamA.written.slice(baseLenA).some((c) => c.includes("event: plugins")),
    );
    assert.equal(streamB.written.length, baseLenB);

    // Presence update with known owner only writes to streamA.
    presence.markOnline("runner-a", "owner-a");
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.ok(
      streamA.written
        .slice(baseLenA)
        .some(
          (c) =>
            c.includes("event: presence") &&
            c.includes('"runner":"runner-a"') &&
            c.includes('"online":true'),
        ),
    );
    assert.equal(streamB.written.length, baseLenB);

    // Presence update with undefined owner resolves via content.runnerOwner(runner)
    // and delivers only to owner-a, not owner-b.
    // Mark runner-a offline first (owned), then mark runner-a online with no owner arg.
    presence.markOffline("runner-a", "owner-a");
    await new Promise((resolve) => setTimeout(resolve, 20));
    const afterOfflineA = streamA.written.length;
    const afterOfflineB = streamB.written.length;

    presence.markOnline("runner-a");
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.ok(
      streamA.written
        .slice(afterOfflineA)
        .some(
          (c) =>
            c.includes("event: presence") &&
            c.includes('"runner":"runner-a"') &&
            c.includes('"online":true'),
        ),
    );
    assert.equal(streamB.written.length, afterOfflineB);
  } finally {
    for (const closeFn of [...streams]) closeFn();
    presence.close();
    content.close();
  }
});

test("O(M_owner) callback scaling stays constant as idle owners grow", () => {
  const store = new RemoteContentStore(":memory:");
  const presence = new RunnerPresence();
  try {
    let activeContentCalls = 0;
    let activePluginCalls = 0;
    let activePresenceCalls = 0;
    let idleCalls = 0;

    // 2 listeners on the active owner
    for (let i = 0; i < 2; i += 1) {
      store.onChange("active-owner", () => {
        activeContentCalls += 1;
      });
      store.onPluginChange("active-owner", () => {
        activePluginCalls += 1;
      });
      presence.onChange("active-owner", () => {
        activePresenceCalls += 1;
      });
    }

    // 250 idle owners with 2 listeners each (500 idle listeners per registry)
    for (let ownerIdx = 0; ownerIdx < 250; ownerIdx += 1) {
      const idleOwner = `idle-owner-${ownerIdx}`;
      for (let i = 0; i < 2; i += 1) {
        store.onChange(idleOwner, () => {
          idleCalls += 1;
        });
        store.onPluginChange(idleOwner, () => {
          idleCalls += 1;
        });
        presence.onChange(idleOwner, () => {
          idleCalls += 1;
        });
      }
    }

    const iterations = 1_000;
    for (let i = 0; i < iterations; i += 1) {
      store.notify("active-owner");
    }
    store.register("active-owner", "runner-active");
    store.saveRunnerPlugins("active-owner", "runner-active", undefined, []);

    for (let i = 0; i < iterations / 2; i += 1) {
      presence.markOnline("runner-active", "active-owner");
      presence.markOffline("runner-active", "active-owner");
    }

    // saveRunnerPlugins also invokes store.notify("active-owner") once.
    assert.equal(activeContentCalls, (iterations + 1) * 2);
    assert.equal(activePluginCalls, 2);
    assert.equal(activePresenceCalls, iterations * 2);
    assert.equal(idleCalls, 0);
  } finally {
    presence.close();
    store.close();
  }
});
