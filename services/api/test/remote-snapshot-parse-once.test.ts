import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { RemoteContentStore } from "../src/remote-store.js";
import { RemoteStoreHotCache } from "../src/remote-store-cache.js";
import {
  LARGE_SNAPSHOT_COLLAPSE_MIN_BYTES,
  SSE_COMPACT_SNAPSHOT_THRESHOLD_BYTES,
  collapseSupersededSnapshotRows,
  formatRawEventJson,
  formatSseRemoteFrameForPayload,
} from "../src/remote-store-events-page.js";

function withJsonParseCounter<T>(fn: () => T): { result: T; parses: number } {
  const originalParse = JSON.parse;
  let parses = 0;
  JSON.parse = ((...args: Parameters<typeof JSON.parse>) => {
    parses += 1;
    return originalParse(...args);
  }) as typeof JSON.parse;
  try {
    return { result: fn(), parses };
  } finally {
    JSON.parse = originalParse;
  }
}

function makeSnapshot(
  hub: string,
  eventId: string,
  text: string,
  extraEventFields: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    type: "event",
    event: {
      event_id: eventId,
      host_generation: "gen-1",
      hub_session_id: hub,
      provider_session_id: "prov-1",
      kind: "history/snapshot",
      binding: null,
      approval_id: null,
      raw: { params: { items: [{ role: "assistant", text }] } },
      ...extraEventFields,
    },
  };
}

function makeDelta(
  hub: string,
  eventId: string,
  delta: string,
): Record<string, unknown> {
  return {
    type: "event",
    event: {
      event_id: eventId,
      host_generation: "gen-1",
      hub_session_id: hub,
      provider_session_id: "prov-1",
      kind: "item/agentMessage/delta",
      raw: { params: { itemId: eventId, delta } },
    },
  };
}

test("OwnerEventRing.readRawEventJsonsPage collapses superseded snapshots with 0 JSON.parse calls", () => {
  const store = new RemoteContentStore(":memory:");
  try {
    store.register("owner-a", "runner-1");
    const big1 = "A".repeat(40 * 1024);
    const big2 = "B".repeat(40 * 1024);
    const big3 = "C".repeat(40 * 1024);
    const big4 = "D".repeat(40 * 1024);

    // Ingest 4 large snapshots plus a delta mentioning "history/snapshot" in text.
    store.receive(
      "owner-a",
      "runner-1",
      1,
      makeSnapshot("hub-1", "snap-1", big1),
    );
    store.receive(
      "owner-a",
      "runner-1",
      2,
      makeDelta(
        "hub-1",
        "delta-1",
        `mentions "history/snapshot" in text ${"z".repeat(LARGE_SNAPSHOT_COLLAPSE_MIN_BYTES)}`,
      ),
    );
    store.receive(
      "owner-a",
      "runner-1",
      3,
      makeSnapshot("hub-1", "snap-2", big2),
    );
    store.receive(
      "owner-a",
      "runner-1",
      4,
      makeSnapshot("hub-1", "snap-3", big3),
    );
    store.receive(
      "owner-a",
      "runner-1",
      5,
      makeSnapshot("hub-1", "snap-4", big4),
    );

    const { result: page, parses } = withJsonParseCounter(() =>
      store.eventsRawJsonPage("owner-a", 0, "runner-1", "hub-1", 100),
    );
    assert.equal(parses, 0, `expected 0 JSON.parse calls, got ${parses}`);

    const parsed = JSON.parse(`[${page.rawJson}]`) as Array<{
      cursor: number;
      payload: { event?: { event_id?: string; kind?: string } };
    }>;
    assert.deepEqual(
      parsed.map((e) => e.payload.event?.event_id),
      ["delta-1", "snap-4"],
    );
  } finally {
    store.close();
  }
});

test("RemoteStoreHotCache.onFrameCommitted formats compact SSE snapshots with 0 JSON.parse calls", () => {
  const cache = new RemoteStoreHotCache();
  const largeText = "S".repeat(SSE_COMPACT_SNAPSHOT_THRESHOLD_BYTES + 4096);
  const snapshotObj = makeSnapshot("hub-sse", "snap-sse-1", largeText);
  const rawSnapshot = JSON.stringify(snapshotObj);

  const largeFakeDeltaObj = makeDelta(
    "hub-sse",
    "delta-sse-1",
    `"history/snapshot" ${"M".repeat(SSE_COMPACT_SNAPSHOT_THRESHOLD_BYTES + 4096)}`,
  );
  const rawFakeDelta = JSON.stringify(largeFakeDeltaObj);

  const { parses: snapshotParses } = withJsonParseCounter(() => {
    cache.onFrameCommitted({
      owner: "owner-a",
      runner: "runner-1",
      hub: "hub-sse",
      eventId: 1,
      rawPayload: rawSnapshot,
      payloadBytes: Buffer.byteLength(rawSnapshot),
      isTranscriptResume: true,
      isApprovalsResume: false,
      isNonEmptyHistorySnapshot: true,
      parsedPayload: snapshotObj,
    });
  });
  assert.equal(snapshotParses, 0);

  const { parses: deltaParses } = withJsonParseCounter(() => {
    cache.onFrameCommitted({
      owner: "owner-a",
      runner: "runner-1",
      hub: "hub-sse",
      eventId: 2,
      rawPayload: rawFakeDelta,
      payloadBytes: Buffer.byteLength(rawFakeDelta),
      isTranscriptResume: false,
      isApprovalsResume: false,
      isNonEmptyHistorySnapshot: false,
      parsedPayload: largeFakeDeltaObj,
    });
  });
  assert.equal(deltaParses, 0);

  const frames = cache.readStreamFramesFromRing("owner-a", 0, 10);
  assert.ok(frames);
  assert.equal(frames.length, 2);

  // Snapshot SSE frame must match the cold raw path byte-for-byte.
  const expectedCompact = formatSseRemoteFrameForPayload(
    1,
    "runner-1",
    rawSnapshot,
    formatRawEventJson(1, "runner-1", rawSnapshot),
  );
  assert.equal(frames[0]!.sseFrame, expectedCompact);
  assert.ok(frames[0]!.sseFrame.includes('"history/snapshot_updated"'));
  assert.ok(frames[0]!.sseFrame.length < 1024);

  // Non-snapshot delta mentioning "history/snapshot" must NOT be compacted.
  assert.ok(frames[1]!.sseFrame.includes('"item/agentMessage/delta"'));
  assert.ok(!frames[1]!.sseFrame.includes('"history/snapshot_updated"'));
});

test("collapseSupersededSnapshotRows parses each candidate SQLite snapshot row at most once", () => {
  const rows: Array<{ id: number; payload: string }> = [];
  const snapIds = new Set([10, 80, 160, 240]);
  const big = "X".repeat(8 * 1024);
  for (let i = 1; i <= 256; i += 1) {
    if (snapIds.has(i)) {
      rows.push({
        id: i,
        payload: JSON.stringify(makeSnapshot("hub-1", `snap-${i}`, big)),
      });
    } else {
      rows.push({
        id: i,
        payload: JSON.stringify(makeDelta("hub-1", `d-${i}`, "chunk")),
      });
    }
  }

  const { result: collapsed, parses } = withJsonParseCounter(() =>
    collapseSupersededSnapshotRows(rows),
  );
  assert.equal(
    parses,
    4,
    `expected 4 JSON.parse calls for 4 snapshots, got ${parses}`,
  );
  assert.equal(collapsed.length, 253);
  assert.equal(
    collapsed.filter((r) => snapIds.has(r.id)).map((r) => r.id)[0],
    240,
  );
});

test("collapseSupersededSnapshotRows preserves small snapshots, empty snapshots, and fake snapshot deltas", () => {
  const large = "L".repeat(LARGE_SNAPSHOT_COLLAPSE_MIN_BYTES + 128);
  const rows = [
    // Small snapshot (< 4 KiB) must NOT be collapsed even when superseded.
    { id: 1, payload: JSON.stringify(makeSnapshot("hub-1", "small-1", "hi")) },
    // Large snapshot superseded by later small snapshot MUST be collapsed.
    {
      id: 2,
      payload: JSON.stringify(makeSnapshot("hub-1", "large-2", large)),
    },
    // Empty snapshot (items: []) is not a non-empty snapshot, must be preserved.
    {
      id: 3,
      payload: JSON.stringify({
        type: "event",
        event: {
          event_id: "empty-3",
          host_generation: "gen-1",
          hub_session_id: "hub-1",
          provider_session_id: "prov-1",
          kind: "history/snapshot",
          raw: { params: { items: [] } },
        },
      }),
    },
    // Large delta containing unescaped `"history/snapshot"` as a nested value must NOT be collapsed.
    {
      id: 4,
      payload: JSON.stringify({
        type: "event",
        event: {
          event_id: "fake-4",
          host_generation: "gen-1",
          hub_session_id: "hub-1",
          provider_session_id: "prov-1",
          kind: "item/agentMessage/delta",
          raw: {
            params: { itemId: "fake-4", tag: "history/snapshot", delta: large },
          },
        },
      }),
    },
    // Newer small snapshot still supersedes large-2.
    {
      id: 5,
      payload: JSON.stringify(makeSnapshot("hub-1", "small-5", "latest")),
    },
  ];

  const { result: collapsed, parses } = withJsonParseCounter(() =>
    collapseSupersededSnapshotRows(rows),
  );
  assert.deepEqual(
    collapsed.map((r) => r.id),
    [1, 3, 4, 5],
  );
  // small-1 and empty-3 (< 4 KiB) are skipped without parsing once lastSnapshotIdx is found;
  // small-5, fake-4, and large-2 are parsed once each (3 parses total).
  assert.equal(parses, 3);
});

test("formatSseRemoteFrameForPayload parses raw >32 KiB snapshots at most once and matches pre-parsed output", () => {
  const largeObj = makeSnapshot(
    "hub-1",
    "snap-1",
    "P".repeat(SSE_COMPACT_SNAPSHOT_THRESHOLD_BYTES + 2048),
  );
  const rawPayload = JSON.stringify(largeObj);
  const rawEventJson = formatRawEventJson(42, "runner-1", rawPayload);

  const { result: coldFrame, parses: coldParses } = withJsonParseCounter(() =>
    formatSseRemoteFrameForPayload(42, "runner-1", rawPayload, rawEventJson),
  );
  assert.equal(
    coldParses,
    1,
    `expected 1 JSON.parse on cold raw snapshot, got ${coldParses}`,
  );

  const { result: hotFrame, parses: hotParses } = withJsonParseCounter(() =>
    formatSseRemoteFrameForPayload(
      42,
      "runner-1",
      rawPayload,
      rawEventJson,
      largeObj,
    ),
  );
  assert.equal(
    hotParses,
    0,
    `expected 0 JSON.parse with pre-parsed payload, got ${hotParses}`,
  );
  assert.equal(hotFrame, coldFrame);

  // Small snapshot (<= 32 KiB) must not parse at all.
  const smallObj = makeSnapshot("hub-1", "snap-small", "ok");
  const smallRaw = JSON.stringify(smallObj);
  const smallRawEvent = formatRawEventJson(43, "runner-1", smallRaw);
  const { parses: smallParses } = withJsonParseCounter(() =>
    formatSseRemoteFrameForPayload(43, "runner-1", smallRaw, smallRawEvent),
  );
  assert.equal(smallParses, 0);
});

test("cold SQLite reopen produces identical collapsed page and SSE frames with single-pass parsing", () => {
  const dir = mkdtempSync(join(tmpdir(), "agenthub-snapshot-parse-once-"));
  const dbPath = join(dir, "remote.db");
  try {
    const store = new RemoteContentStore(dbPath);
    store.register("owner-a", "runner-1");
    const big = "Q".repeat(40 * 1024);
    for (let seq = 1; seq <= 4; seq += 1) {
      store.receive(
        "owner-a",
        "runner-1",
        seq,
        makeSnapshot("hub-cold", `snap-${seq}`, `${seq}:${big}`),
      );
    }
    const hotPage = store.eventsRawJsonPage(
      "owner-a",
      0,
      "runner-1",
      "hub-cold",
      100,
    );
    const hotStream = store.streamFrames("owner-a", 0, 10);
    store.close();

    const reopened = new RemoteContentStore(dbPath);
    try {
      const { result: coldPage, parses: pageParses } = withJsonParseCounter(
        () =>
          reopened.eventsRawJsonPage("owner-a", 0, "runner-1", "hub-cold", 100),
      );
      assert.equal(pageParses, 4);
      assert.deepEqual(coldPage, hotPage);

      const { result: coldStream, parses: streamParses } = withJsonParseCounter(
        () => reopened.streamFrames("owner-a", 0, 10),
      );
      assert.equal(streamParses, 4);
      assert.deepEqual(
        coldStream.map(({ cursor, sseFrame }) => ({ cursor, sseFrame })),
        hotStream.map(({ cursor, sseFrame }) => ({ cursor, sseFrame })),
      );
    } finally {
      reopened.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("RemoteStoreHotCache.onFrameCommitted accurately classifies omitted isNonEmptyHistorySnapshot when hub is null", () => {
  const cache = new RemoteStoreHotCache();
  const largeA = "A".repeat(LARGE_SNAPSHOT_COLLAPSE_MIN_BYTES + 512);
  const largeB = "B".repeat(LARGE_SNAPSHOT_COLLAPSE_MIN_BYTES + 512);
  const largeC = "C".repeat(LARGE_SNAPSHOT_COLLAPSE_MIN_BYTES + 512);

  const snap1 = makeSnapshot("hub-1", "snap-1", largeA);
  const raw1 = JSON.stringify(snap1);
  cache.onFrameCommitted({
    owner: "owner-a",
    runner: "runner-1",
    hub: "hub-1",
    eventId: 1,
    rawPayload: raw1,
    payloadBytes: Buffer.byteLength(raw1),
    isTranscriptResume: true,
    isApprovalsResume: false,
    isNonEmptyHistorySnapshot: true,
    parsedPayload: snap1,
  });

  // Omitted isNonEmptyHistorySnapshot with hub === null and parsedPayload provided:
  // must classify as snapshot with 0 JSON.parse calls.
  const snap2 = makeSnapshot("hub-1", "snap-2", largeB);
  const raw2 = JSON.stringify(snap2);
  const { parses: parsedFallbackParses } = withJsonParseCounter(() => {
    cache.onFrameCommitted({
      owner: "owner-a",
      runner: "runner-1",
      hub: null,
      eventId: 2,
      rawPayload: raw2,
      payloadBytes: Buffer.byteLength(raw2),
      isTranscriptResume: false,
      isApprovalsResume: false,
      parsedPayload: snap2,
    });
  });
  assert.equal(parsedFallbackParses, 0);

  // Omitted isNonEmptyHistorySnapshot AND parsedPayload with hub === null:
  // must fall back to isNonEmptyHistorySnapshotPayloadJson(rawPayload).
  const snap3 = makeSnapshot("hub-1", "snap-3", largeC);
  const raw3 = JSON.stringify(snap3);
  cache.onFrameCommitted({
    owner: "owner-a",
    runner: "runner-1",
    hub: null,
    eventId: 3,
    rawPayload: raw3,
    payloadBytes: Buffer.byteLength(raw3),
    isTranscriptResume: false,
    isApprovalsResume: false,
  });

  const { result: page, parses: readParses } = withJsonParseCounter(() =>
    cache.readRawEventJsonsPageFromRing("owner-a", 0, "runner-1", "hub-1", 10),
  );
  assert.equal(readParses, 0);
  assert.ok(page);
  const ids = page.items.map(
    (item) =>
      (JSON.parse(item) as { payload: { event?: { event_id?: string } } })
        .payload.event?.event_id,
  );
  // Both snap-1 and snap-2 were superseded by snap-3, proving both hub===null
  // entries were classified as non-empty history snapshots.
  assert.deepEqual(ids, ["snap-3"]);
});
