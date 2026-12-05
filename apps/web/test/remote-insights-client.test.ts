import assert from "node:assert/strict";
import test from "node:test";
import { remoteRequest } from "../src/lib/remote-client";
import type { RemoteRequest } from "../src/lib/remote-types";
import {
  fetchRunnerCapabilities,
  fetchRunnerUsage,
  clearUsageSummaryCache,
  fetchUsageSummary,
  getCachedUsageSummary,
  isCachedUsageSummaryFresh,
  preloadUsageSummary,
  shouldWaitForSummaryIndex,
} from "../src/lib/remote-insights-client";

test("the browser sends usage and capabilities to the Gateway routes", async (context) => {
  const paths: string[] = [];
  context.mock.method(globalThis, "fetch", async (path: string) => {
    paths.push(path);
    return Response.json({ runners: [] });
  });
  await fetchUsageSummary(remoteRequest, "7d");
  await fetchRunnerUsage(remoteRequest, "qa-runner", "today");
  await fetchRunnerCapabilities(remoteRequest, "qa-runner", true);
  assert.deepEqual(paths, [
    "/v3/remote/usage/summary?period=7d",
    "/v3/remote/runners/qa-runner/usage?period=today",
    "/v3/remote/runners/qa-runner/capabilities?force=1",
  ]);
});

test("usage retries past a four-minute cold index and forces only the first request", async (context) => {
  context.mock.timers.enable({ apis: ["setTimeout"] });
  const paths: string[] = [];
  const delays = [
    1_000,
    2_000,
    4_000,
    8_000,
    ...Array<number>(16).fill(15_000),
  ];
  const usage = { calls: 123, tokens: 456 };
  const request: RemoteRequest = async <T>(path: string) => {
    paths.push(path);
    if (paths.length <= delays.length) throw new Error("usage_indexing");
    return { usage } as T;
  };
  const pending = fetchRunnerUsage(request, "qa-runner", "7d", true);
  for (const wait of delays) {
    await Promise.resolve();
    context.mock.timers.tick(wait);
    await Promise.resolve();
  }
  assert.deepEqual((await pending).usage, usage);
  assert.equal(paths.length, delays.length + 1);
  assert.match(paths[0]!, /&force=1$/u);
  assert(paths.slice(1).every((path) => !path.includes("force=")));
});

test("aborting the usage view cancels its pending retry", async (context) => {
  context.mock.timers.enable({ apis: ["setTimeout"] });
  const controller = new AbortController();
  let requests = 0;
  const request: RemoteRequest = async () => {
    requests++;
    throw new Error("usage_indexing");
  };
  let indexing = 0;
  const pending = fetchRunnerUsage(
    request,
    "qa-runner",
    "7d",
    false,
    controller.signal,
    () => indexing++,
  );
  const rejected = assert.rejects(pending, { name: "AbortError" });
  await Promise.resolve();
  assert.equal(indexing, 1);
  controller.abort();
  await rejected;
  context.mock.timers.tick(360_000);
  assert.equal(requests, 1);
});

test("preloadUsageSummary warms cache with low priority and does not block when partial data exists", async () => {
  clearUsageSummaryCache();
  const seenPriorities: Array<string | undefined> = [];
  const sampleDigest = {
    period: "7d" as const,
    from: "2026-11-28",
    to: "2026-12-04",
    heat_from: "",
    heat_to: "",
    calls: 5,
    sessions: 1,
    input: 100,
    output: 50,
    cache_read: 20,
    cache_write: 0,
    tokens: 150,
    cost: 0.42,
    errors: 0,
    recovered: 0,
    retried: 0,
    floor_out: 0,
    floor_ms: 0,
    floor_n: 0,
    series: [],
    by: { model: [], agent: [], provider: [] },
    heat: [],
    session_rows: [],
  };
  const partialSummary = {
    ok: true as const,
    period: "7d" as const,
    runners: [
      {
        runner: "r1",
        online: true,
        stale: true,
        stale_reason: "usage_indexing",
      },
      { runner: "r2", online: true, stale: false, usage: sampleDigest },
    ],
    aggregate: sampleDigest,
  };
  assert.equal(shouldWaitForSummaryIndex(partialSummary), false);

  const req: RemoteRequest = async <T>(
    _path: string,
    _body?: unknown,
    _timeout?: number,
    _userId?: string,
    _signal?: AbortSignal,
    priority?: "high" | "low" | "auto",
  ) => {
    seenPriorities.push(priority);
    return partialSummary as T;
  };
  preloadUsageSummary(req, ["7d"]);
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(seenPriorities, ["low"]);
  assert.equal(getCachedUsageSummary("7d")?.aggregate.cost, 0.42);
  assert.equal(isCachedUsageSummaryFresh("7d"), true);
  clearUsageSummaryCache();
});
