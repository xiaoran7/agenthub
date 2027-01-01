import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { RemoteContentStore } from "../src/remote-store.js";

const owner = "owner-sqlite-page-has-more";
const runner = "dev_" + "d".repeat(32);

function makeReady(seq: number) {
  return {
    type: "ready",
    host_generation: `host-${seq}`,
    device_name: "sqlite-page-host",
    provider: "codex-app-server",
    attach_running: false,
    workspaces: [],
    sessions: [],
    pending_approvals: [],
  };
}

function makeSessionEvent(hub: string, index: number) {
  return {
    type: "event",
    event: {
      event_id: `ev-${hub}-${index}`,
      host_generation: "host-1",
      hub_session_id: hub,
      provider_session_id: `native-${hub}`,
      kind: "item/agentMessage/delta",
      raw: { params: { itemId: `m-${index}`, delta: `chunk-${index}` } },
    },
  };
}

function parseRawPage(rawJson: string): Array<{ cursor: number }> {
  if (!rawJson) return [];
  return JSON.parse(`[${rawJson}]`) as Array<{ cursor: number }>;
}

function withColdStore(
  populate: (store: RemoteContentStore) => void,
  verify: (reopened: RemoteContentStore) => void,
): void {
  const dir = mkdtempSync(join(tmpdir(), "agenthub-sqlite-page-has-more-"));
  const dbPath = join(dir, "remote.db");
  try {
    const store = new RemoteContentStore(dbPath);
    try {
      store.register(owner, runner);
      populate(store);
    } finally {
      store.close();
    }

    const reopened = new RemoteContentStore(dbPath);
    try {
      verify(reopened);
    } finally {
      reopened.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("SQLite cold-read pagination sets hasMore when merged preNull/session/midNull/postNull rows exceed limit", () => {
  withColdStore(
    (store) => {
      // 1 preNull (1) + 3 session rows (2, 4, 6) + 2 midNull (3, 5) + 1 postNull (7)
      store.receive(owner, runner, 1, makeReady(1));
      store.receive(owner, runner, 2, makeSessionEvent("hub-mix", 1));
      store.receive(owner, runner, 3, makeReady(3));
      store.receive(owner, runner, 4, makeSessionEvent("hub-mix", 2));
      store.receive(owner, runner, 5, makeReady(5));
      store.receive(owner, runner, 6, makeSessionEvent("hub-mix", 3));
      store.receive(owner, runner, 7, makeReady(7));
    },
    (reopened) => {
      const page1 = reopened.eventsRawJsonPage(owner, 0, runner, "hub-mix", 4);
      const events1 = parseRawPage(page1.rawJson);
      assert.deepEqual(
        events1.map((e) => e.cursor),
        [1, 2, 3, 4],
      );
      assert.equal(page1.hasMore, true);

      const page2 = reopened.eventsRawJsonPage(owner, 4, runner, "hub-mix", 4);
      const events2 = parseRawPage(page2.rawJson);
      assert.deepEqual(
        events2.map((e) => e.cursor),
        [5, 6, 7],
      );
      assert.equal(page2.hasMore, false);
    },
  );
});

test("SQLite cold-read pagination sets hasMore on full session page when more session rows or postNull remain", () => {
  withColdStore(
    (store) => {
      for (let seq = 1; seq <= 5; seq += 1) {
        store.receive(owner, runner, seq, makeSessionEvent("hub-full", seq));
      }
      store.receive(owner, runner, 6, makeReady(6));
    },
    (reopened) => {
      // Page 1: 4 session rows, more session rows remain (sessionHasMore = true)
      const page1 = reopened.eventsRawJsonPage(owner, 0, runner, "hub-full", 4);
      assert.deepEqual(
        parseRawPage(page1.rawJson).map((e) => e.cursor),
        [1, 2, 3, 4],
      );
      assert.equal(page1.hasMore, true);

      // Page 2: remaining session row (5) + trailing postNull (6)
      const page2 = reopened.eventsRawJsonPage(owner, 4, runner, "hub-full", 4);
      assert.deepEqual(
        parseRawPage(page2.rawJson).map((e) => e.cursor),
        [5, 6],
      );
      assert.equal(page2.hasMore, false);
    },
  );

  // Exact limit session rows followed by a trailing postNull row
  withColdStore(
    (store) => {
      for (let seq = 1; seq <= 4; seq += 1) {
        store.receive(owner, runner, seq, makeSessionEvent("hub-post", seq));
      }
      store.receive(owner, runner, 5, makeReady(5));
    },
    (reopened) => {
      const page1 = reopened.eventsRawJsonPage(owner, 0, runner, "hub-post", 4);
      assert.deepEqual(
        parseRawPage(page1.rawJson).map((e) => e.cursor),
        [1, 2, 3, 4],
      );
      assert.equal(page1.hasMore, true);

      const page2 = reopened.eventsRawJsonPage(owner, 4, runner, "hub-post", 4);
      assert.deepEqual(
        parseRawPage(page2.rawJson).map((e) => e.cursor),
        [5],
      );
      assert.equal(page2.hasMore, false);
    },
  );

  // midCapped on a full page after collapsing consecutive ready rows must still report hasMore=true
  withColdStore(
    (store) => {
      store.receive(owner, runner, 1, makeSessionEvent("hub-mid-cap", 1));
      store.receive(owner, runner, 2, makeReady(2));
      store.receive(owner, runner, 3, makeReady(3));
      store.receive(owner, runner, 4, makeReady(4));
      store.receive(owner, runner, 5, makeReady(5));
      store.receive(owner, runner, 6, makeSessionEvent("hub-mid-cap", 2));
    },
    (reopened) => {
      const page1 = reopened.eventsRawJsonPage(
        owner,
        0,
        runner,
        "hub-mid-cap",
        2,
      );
      assert.deepEqual(
        parseRawPage(page1.rawJson).map((e) => e.cursor),
        [1, 3],
      );
      assert.equal(page1.hasMore, true);

      const page2 = reopened.eventsRawJsonPage(
        owner,
        3,
        runner,
        "hub-mid-cap",
        2,
      );
      assert.deepEqual(
        parseRawPage(page2.rawJson).map((e) => e.cursor),
        [5, 6],
      );
      assert.equal(page2.hasMore, false);
    },
  );
});

test("SQLite cold-read pagination returns hasMore=false when matching rows exactly equal limit", () => {
  // Exact 4 session rows with no remaining rows
  withColdStore(
    (store) => {
      for (let seq = 1; seq <= 4; seq += 1) {
        store.receive(owner, runner, seq, makeSessionEvent("hub-exact", seq));
      }
    },
    (reopened) => {
      const page = reopened.eventsRawJsonPage(owner, 0, runner, "hub-exact", 4);
      assert.deepEqual(
        parseRawPage(page.rawJson).map((e) => e.cursor),
        [1, 2, 3, 4],
      );
      assert.equal(page.hasMore, false);
    },
  );

  // 1 preNull + 3 session rows = exact 4 rows with no remaining rows
  withColdStore(
    (store) => {
      store.receive(owner, runner, 1, makeReady(1));
      store.receive(owner, runner, 2, makeSessionEvent("hub-exact-mix", 1));
      store.receive(owner, runner, 3, makeSessionEvent("hub-exact-mix", 2));
      store.receive(owner, runner, 4, makeSessionEvent("hub-exact-mix", 3));
    },
    (reopened) => {
      const page = reopened.eventsRawJsonPage(
        owner,
        0,
        runner,
        "hub-exact-mix",
        4,
      );
      assert.deepEqual(
        parseRawPage(page.rawJson).map((e) => e.cursor),
        [1, 2, 3, 4],
      );
      assert.equal(page.hasMore, false);
    },
  );
});

test("SQLite cold-read non-session-scoped pagination accurately reports hasMore across boundary", () => {
  withColdStore(
    (store) => {
      for (let seq = 1; seq <= 5; seq += 1) {
        store.receive(owner, runner, seq, makeSessionEvent("hub-all", seq));
      }
    },
    (reopened) => {
      const page1 = reopened.eventsRawJsonPage(owner, 0, runner, undefined, 4);
      assert.deepEqual(
        parseRawPage(page1.rawJson).map((e) => e.cursor),
        [1, 2, 3, 4],
      );
      assert.equal(page1.hasMore, true);

      const page2 = reopened.eventsRawJsonPage(owner, 4, runner, undefined, 4);
      assert.deepEqual(
        parseRawPage(page2.rawJson).map((e) => e.cursor),
        [5],
      );
      assert.equal(page2.hasMore, false);

      // Exact limit boundary (5 rows with limit=5)
      const exact = reopened.eventsRawJsonPage(owner, 0, runner, undefined, 5);
      assert.deepEqual(
        parseRawPage(exact.rawJson).map((e) => e.cursor),
        [1, 2, 3, 4, 5],
      );
      assert.equal(exact.hasMore, false);
    },
  );
});
