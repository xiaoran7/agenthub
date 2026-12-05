import assert from "node:assert/strict";
import test from "node:test";

import {
  SseDecoder,
  backoffMs,
  followContentStream,
  openContentStream,
  parseCursorComment,
  streamBatchAffectsSession,
  streamBatchAffectsSnapshot,
} from "../src/lib/stream";

test("frames are only emitted once the blank-line boundary arrives", () => {
  const decoder = new SseDecoder();
  assert.deepEqual(decoder.push("event: sessi"), []);
  assert.deepEqual(decoder.push('ons\ndata: {"accepted":1}'), []);
  assert.deepEqual(decoder.push("\n\n"), [
    { event: "sessions", data: '{"accepted":1}' },
  ]);
});

test("comments, retry hints and multi-line data follow the SSE grammar", () => {
  const decoder = new SseDecoder();
  const frames = decoder.push(
    ": keepalive\n\nretry: 5000\n\nevent: ready\ndata: {}\n\ndata: one\ndata: two\n\n",
  );
  assert.deepEqual(frames, [
    // A comment-only frame carries no field and must not reach the panel.
    { event: "ready", data: "{}" },
    { event: "message", data: "one\ntwo" },
  ]);
});

test("a chunk boundary inside CRLF does not split a line", () => {
  const decoder = new SseDecoder();
  assert.deepEqual(decoder.push("event: sessions\r"), []);
  assert.deepEqual(decoder.push("\ndata: {}\r\n\r\n"), [
    { event: "sessions", data: "{}" },
  ]);
});

test("values keep everything after the first colon", () => {
  const decoder = new SseDecoder();
  assert.deepEqual(decoder.push('data: {"device_id":"dev_00"}\n\n'), [
    { event: "message", data: '{"device_id":"dev_00"}' },
  ]);
});

test("reconnect backoff grows and then stops at the cap", () => {
  assert.equal(backoffMs(1), 1_000);
  assert.equal(backoffMs(2), 2_000);
  assert.equal(backoffMs(4), 8_000);
  assert.equal(backoffMs(9), 15_000);
  assert.equal(backoffMs(50), 15_000);
});

test("an id line is carried as the resume cursor and a retry line is not a frame", () => {
  const decoder = new SseDecoder();
  const frames = decoder.push(
    'id: 42\nevent: remote\ndata: {"cursor":42}\n\nretry: 1000\n\n: keepalive\n\n',
  );
  assert.equal(frames.length, 1);
  assert.equal(frames[0]?.event, "remote");
  assert.equal(frames[0]?.id, "42");
  assert.equal(frames[0]?.data, '{"cursor":42}');
});

test("streamBatchAffectsSnapshot skips pure streaming text deltas without binding changes", () => {
  const deltaFrame = {
    event: "remote",
    id: "10",
    data: JSON.stringify({
      cursor: 10,
      runner_id: "dev_1",
      payload: {
        type: "event",
        event: {
          kind: "item/agentMessage/delta",
          hub_session_id: "hub-1",
          binding: null,
        },
      },
    }),
  };
  assert.equal(streamBatchAffectsSnapshot([deltaFrame]), false);

  const turnStartedFrame = {
    event: "remote",
    id: "11",
    data: JSON.stringify({
      cursor: 11,
      runner_id: "dev_1",
      payload: {
        type: "event",
        event: {
          kind: "turn/started",
          hub_session_id: "hub-1",
          binding: null,
        },
      },
    }),
  };
  assert.equal(
    streamBatchAffectsSnapshot([deltaFrame, turnStartedFrame]),
    true,
  );

  const readyFrame = {
    event: "remote",
    id: "12",
    data: JSON.stringify({
      cursor: 12,
      runner_id: "dev_1",
      payload: { type: "ready" },
    }),
  };
  assert.equal(streamBatchAffectsSnapshot([readyFrame]), true);
});

test("streamBatchAffectsSession isolates open session polling from other runners and hubs", () => {
  const otherRunner = {
    event: "remote",
    id: "20",
    data: JSON.stringify({
      cursor: 20,
      runner_id: "dev_other",
      payload: { type: "ready" },
    }),
  };
  const otherHub = {
    event: "remote",
    id: "21",
    data: JSON.stringify({
      cursor: 21,
      runner_id: "dev_target",
      payload: {
        type: "event",
        event: { kind: "item/agentMessage/delta", hub_session_id: "hub-other" },
      },
    }),
  };
  assert.equal(
    streamBatchAffectsSession(
      [otherRunner, otherHub],
      "dev_target",
      "hub-open",
    ),
    false,
  );

  const sameHub = {
    event: "remote",
    id: "22",
    data: JSON.stringify({
      cursor: 22,
      runner_id: "dev_target",
      payload: {
        type: "event",
        event: { kind: "item/agentMessage/delta", hub_session_id: "hub-open" },
      },
    }),
  };
  assert.equal(
    streamBatchAffectsSession([otherHub, sameHub], "dev_target", "hub-open"),
    true,
  );

  const runnerBroadcast = {
    event: "remote",
    id: "23",
    data: JSON.stringify({
      cursor: 23,
      runner_id: "dev_target",
      payload: { type: "ready" },
    }),
  };
  assert.equal(
    streamBatchAffectsSession([runnerBroadcast], "dev_target", "hub-open"),
    true,
  );
});

test("followContentStream ignores duplicate unsubscribe calls without tearing down sibling listeners", (t) => {
  const originalFetch = globalThis.fetch;
  let fetchCount = 0;
  let abortedCount = 0;
  t.after(() => {
    globalThis.fetch = originalFetch;
  });

  globalThis.fetch = ((_input: unknown, init?: RequestInit) => {
    fetchCount += 1;
    return new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener(
        "abort",
        () => {
          abortedCount += 1;
          reject(new DOMException("Aborted", "AbortError"));
        },
        { once: true },
      );
    });
  }) as typeof fetch;

  const base = "http://127.0.0.1:49999/double-unsub-test";
  const unsub1 = followContentStream({
    gatewayBase: base,
    event: "remote",
    onChange: () => {},
  });
  const unsub2 = followContentStream({
    gatewayBase: base,
    event: "plugins",
    onChange: () => {},
  });

  assert.equal(fetchCount, 1);
  // Calling unsub1 twice must NOT decrement references twice and abort unsub2's stream.
  unsub1();
  unsub1();
  assert.equal(abortedCount, 0);

  unsub2();
  assert.equal(abortedCount, 1);
});

test("parseCursorComment and SseDecoder extract : cursor <n> comments without emitting frames", () => {
  assert.equal(parseCursorComment(": cursor 0"), 0);
  assert.equal(parseCursorComment(": cursor 481"), 481);
  assert.equal(parseCursorComment(":keepalive"), null);
  assert.equal(parseCursorComment(": cursor -5"), null);
  assert.equal(parseCursorComment("data: 123"), null);

  const decoder = new SseDecoder();
  assert.deepEqual(decoder.push(": cursor 19\n\n: keepalive\n\n"), []);
  assert.deepEqual(decoder.takeCursorComments(), [19]);
  assert.deepEqual(decoder.takeCursorComments(), []);
});

test("openContentStream initializes after from : cursor <n>, resets on rollback/400, and reconciles on reconnect", async (t) => {
  const originalFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = originalFetch;
  });

  const requestedUrls: string[] = [];
  const batches: Array<
    readonly { event: string; data: string; id?: string }[]
  > = [];
  let doneResolve: (() => void) | undefined;
  const allStepsDone = new Promise<void>((resolve) => {
    doneResolve = resolve;
  });

  const makeStreamResponse = (payload: string) => {
    const encoded = new TextEncoder().encode(payload);
    return new Response(
      new ReadableStream<Uint8Array>({
        start(ctrl) {
          ctrl.enqueue(encoded);
          ctrl.close();
        },
      }),
      {
        status: 200,
        headers: {
          "content-type": "text/event-stream",
          "x-agenthub-replay-epoch": "original-store",
        },
      },
    );
  };

  let callIndex = 0;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    requestedUrls.push(url);
    callIndex += 1;
    if (callIndex === 1) {
      return makeStreamResponse(": cursor 42\n\n");
    }
    if (callIndex === 2) {
      return makeStreamResponse(": cursor 7\n\n");
    }
    if (callIndex === 3) {
      return makeStreamResponse(
        'id: 90\nevent: remote\ndata: {"cursor":90}\n\n',
      );
    }
    if (callIndex === 4) {
      return new Response('{"error":"cursor_epoch_changed"}', { status: 400 });
    }
    doneResolve?.();
    return await new Promise<Response>((_res, reject) => {
      init?.signal?.addEventListener(
        "abort",
        () => reject(new DOMException("Aborted", "AbortError")),
        { once: true },
      );
    });
  }) as typeof fetch;

  const handle = openContentStream({
    gatewayBase: "http://127.0.0.1:49998",
    event: "remote",
    onChange: (frames) => {
      batches.push(frames);
    },
  });

  await allStepsDone;
  handle.close();

  assert.deepEqual(requestedUrls.slice(0, 5), [
    "http://127.0.0.1:49998/v3/remote/stream",
    "http://127.0.0.1:49998/v3/remote/stream?after=42&epoch=original-store",
    "http://127.0.0.1:49998/v3/remote/stream",
    "http://127.0.0.1:49998/v3/remote/stream?after=90&epoch=original-store",
    "http://127.0.0.1:49998/v3/remote/stream",
  ]);
  assert.equal(
    batches.some((b) => b.length === 0),
    true,
  );
  assert.equal(
    batches.some((b) => b.length === 1 && b[0]?.id === "90"),
    true,
  );
});
