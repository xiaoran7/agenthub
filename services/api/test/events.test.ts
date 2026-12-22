import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";

import { registerV1StreamRoute } from "../src/app-helpers.js";
import {
  ChangeBroker,
  PostgresChangeBroker,
  type ChangeMessage,
} from "../src/events.js";

const message: ChangeMessage = {
  device_id: `dev_${"a".repeat(32)}`,
  accepted: 1,
  auth_snapshots: true,
};

test("change broker keeps notifications owner scoped", () => {
  const broker = new ChangeBroker();
  const owned: ChangeMessage[] = [];
  const foreign: ChangeMessage[] = [];
  const unsubscribe = broker.subscribe("owner-1", (value) => owned.push(value));
  broker.subscribe("owner-2", (value) => foreign.push(value));

  broker.publish("owner-1", message);
  assert.deepEqual(owned, [message]);
  assert.deepEqual(foreign, []);
  assert.equal(broker.subscriberCount("owner-1"), 1);

  unsubscribe();
  assert.equal(broker.subscriberCount("owner-1"), 0);
});

test("/v1/stream backpressure buffers updates while write-paused and flushes on drain", async () => {
  const broker = new ChangeBroker();
  let streamHandler:
    ((req: unknown, rep: unknown) => Promise<void>) | undefined;
  const openSet = new Set<(destroy?: boolean) => void>();
  const revalSet = new Set<() => void>();
  registerV1StreamRoute(
    {
      get: (
        _path: string,
        handler: (req: unknown, rep: unknown) => Promise<void>,
      ) => {
        streamHandler = handler;
      },
    } as never,
    { authenticate: () => "owner-drain" },
    broker,
    openSet,
    revalSet,
    60_000,
  );
  const written: string[] = [];
  let pauseNext = false;
  const rawRes = Object.assign(new EventEmitter(), {
    destroyed: false,
    writableEnded: false,
    writeHead: () => {},
    end: () => {
      rawRes.writableEnded = true;
    },
    destroy: () => {
      rawRes.destroyed = true;
    },
    write: (chunk: string) => {
      written.push(chunk);
      return !pauseNext;
    },
  });
  const rawReq = Object.assign(new EventEmitter(), {
    socket: { setNoDelay: () => {}, setTimeout: () => {} },
  });
  await streamHandler!(
    { raw: rawReq },
    { hijack: () => {}, raw: rawRes, status: () => ({ send: () => {} }) },
  );
  try {
    assert.equal(written.length, 2); // retry + ready
    pauseNext = true;
    broker.publish("owner-drain", {
      device_id: message.device_id,
      accepted: 1,
    });
    assert.equal(written.length, 3);
    pauseNext = false;
    broker.publish("owner-drain", {
      device_id: message.device_id,
      accepted: 2,
    });
    assert.equal(written.length, 3);
    rawRes.emit("drain");
    assert.equal(written.length, 4);
    assert.equal(
      written[3],
      `event: sessions\ndata: ${JSON.stringify({ device_id: message.device_id, accepted: 2 })}\n\n`,
    );
  } finally {
    for (const closeFn of openSet) closeFn();
  }
});

test(
  "PostgreSQL brokers fan out once across API instances",
  { skip: process.env.AGENT_PLATFORM_TEST_DATABASE_URL === undefined },
  async () => {
    const databaseUrl = process.env.AGENT_PLATFORM_TEST_DATABASE_URL;
    assert.ok(databaseUrl);
    const first = await PostgresChangeBroker.connect(databaseUrl);
    const second = await PostgresChangeBroker.connect(databaseUrl);
    let localCount = 0;
    let remoteCount = 0;
    const remote = new Promise<ChangeMessage>((resolve) => {
      second.subscribe("owner-1", (value) => {
        remoteCount += 1;
        resolve(value);
      });
    });
    first.subscribe("owner-1", () => {
      localCount += 1;
    });

    try {
      first.publish("owner-1", message);
      assert.deepEqual(await withTimeout(remote, 2_000), message);
      await new Promise((resolve) => setTimeout(resolve, 50));
      assert.equal(localCount, 1, "the publishing instance ignores its echo");
      assert.equal(remoteCount, 1);
    } finally {
      await Promise.all([first.close(), second.close()]);
    }
  },
);

async function withTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(
          () => reject(new Error("notification timed out")),
          timeoutMs,
        );
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}
