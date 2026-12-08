import { randomUUID } from "node:crypto";
import type {
  InsightsCommandAction,
  InsightsResultPayload,
  RemoteAgentStatusItem,
  RemoteCapabilitiesSnapshot,
  RemoteRunnerCapabilitiesResponse,
  RemoteRunnerUsageResponse,
  RemoteUsageDigest,
  RemoteUsageSummaryResponse,
  RemoteUsageSummaryRunnerItem,
  UsagePeriod,
} from "@agent-pulse/contracts";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { WebSocket } from "ws";
import {
  cacheAgeMs,
  createRunnerInsightsCache,
  parseForceParam,
  PendingInsightsCommandBroker,
  parseUsagePeriodParam,
  queryRunnerInsightsRow,
  SingleFlightCoalescer,
  upsertRunnerInsightsRow,
  usageInsightCacheKey,
  USAGE_CACHE_FRESH_TTL_MS,
  USAGE_CACHE_SWR_TTL_MS,
  type RunnerInsightsCache,
  type StoredRunnerInsightRow,
} from "./remote-insights-cache.js";
import {
  compactUsageDigestForSummary,
  mergeUsageDigests,
  parseInsightsResultFrame,
  sanitizeRemoteAgents,
  sanitizeRemoteCapabilities,
  sanitizeRemoteUsageDigest,
} from "./remote-insights-merge.js";

export {
  createRunnerInsightsCache,
  PendingInsightsCommandBroker,
  queryRunnerInsightsRow,
  upsertRunnerInsightsRow,
  type RunnerInsightsCache,
  type StoredRunnerInsightRow,
};
import {
  RemoteStoreError,
  requireOnlyKeys,
} from "./remote-store-validation.js";
import type { GatewayStore } from "./store.js";

export { parseInsightsResultFrame, mergeUsageDigests };

export interface InsightsRouteConn {
  socket: WebSocket;
  owner: string;
  runner: string;
  generation: string;
  supportsRunnerInsights?: boolean;
}

export interface RemoteInsightsRoutesDeps<C extends InsightsRouteConn> {
  app: FastifyInstance;
  devices: GatewayStore;
  connections: Map<string, C>;
  insightsBroker: PendingInsightsCommandBroker;
  isOnline: (runner: string) => boolean;
  resolveActor: (
    request: FastifyRequest,
  ) => Promise<{ owner: string; role: "owner" | "admin" | "member" }>;
  requireDevice: (owner: string, runner: string) => Promise<unknown>;
  listDevices?: (owner: string) => Promise<import("./store.js").DeviceView[]>;
  insightsCache?: RunnerInsightsCache;
  getRunnerDeviceName: (owner: string, runner: string) => string | undefined;
  saveInsightCache: (
    owner: string,
    runner: string,
    kind: string,
    cacheKey: string,
    payload: unknown,
    updatedAt: string,
  ) => void;
  getInsightCache: (
    owner: string,
    runner: string,
    kind: string,
    cacheKey: string,
  ) => StoredRunnerInsightRow | undefined;
  transmit: (conn: C, frame: unknown) => void;
  now?: () => Date;
}

export function registerRemoteInsightsRoutes<C extends InsightsRouteConn>(
  deps: RemoteInsightsRoutesDeps<C>,
): void {
  const {
    app,
    devices,
    connections,
    insightsBroker,
    isOnline,
    resolveActor,
    requireDevice,
    getRunnerDeviceName,
    saveInsightCache,
    getInsightCache,
    transmit,
  } = deps;
  const now = deps.now ?? (() => new Date());

  const requireAdminOrOwner = (role: "owner" | "admin" | "member"): void => {
    if (role === "member") {
      throw new RemoteStoreError("insights_permission_denied");
    }
  };

  const activeInsightsConn = (owner: string, runner: string): C | undefined => {
    const conn = connections.get(runner);
    if (
      !conn ||
      conn.owner !== owner ||
      conn.socket.readyState !== 1 ||
      !conn.supportsRunnerInsights
    ) {
      return undefined;
    }
    return conn;
  };

  const bindDisconnectSignal = (
    request: FastifyRequest,
    reply: FastifyReply,
  ): { signal: AbortSignal; cleanup: () => void } => {
    const controller = new AbortController();
    const onDisconnect = () => {
      if (!reply.raw.writableEnded && !controller.signal.aborted) {
        controller.abort();
      }
    };
    request.raw.once("aborted", onDisconnect);
    reply.raw.once("close", onDisconnect);
    return {
      signal: controller.signal,
      cleanup: () => {
        request.raw.off("aborted", onDisconnect);
        reply.raw.off("close", onDisconnect);
      },
    };
  };

  const dispatch = async (
    signal: AbortSignal,
    conn: C,
    action: InsightsCommandAction,
    params: { period?: UsagePeriod; force?: boolean; summaryOnly?: boolean },
  ): Promise<InsightsResultPayload> => {
    if (signal.aborted) {
      throw new RemoteStoreError("client_disconnected");
    }
    const requestId = `ins-${randomUUID()}`;
    const waitResult = insightsBroker.register(
      requestId,
      conn.owner,
      conn.runner,
      conn.generation,
      action,
    );
    let settled = false;
    const onAbort = () => {
      if (!settled) {
        insightsBroker.reject(requestId, "client_disconnected");
        waitResult.catch(() => {});
      }
    };
    signal.addEventListener("abort", onAbort, { once: true });
    try {
      transmit(conn, {
        type: "insights_command",
        request_id: requestId,
        action,
        ...(params.period ? { period: params.period } : {}),
        ...(params.force ? { force: true } : {}),
        ...(params.summaryOnly ? { summary_only: true } : {}),
      });
      return await waitResult;
    } catch (err) {
      const code =
        err instanceof RemoteStoreError ? err.code : "runner_offline";
      insightsBroker.reject(requestId, code);
      waitResult.catch(() => {});
      throw err;
    } finally {
      settled = true;
      signal.removeEventListener("abort", onAbort);
    }
  };

  const decodeUsageRow = (
    row: StoredRunnerInsightRow | undefined,
    period: UsagePeriod,
    summaryOnly: boolean,
  ):
    | {
        usage: RemoteUsageDigest;
        updatedAt: string;
        updatedAtMs?: number | undefined;
      }
    | undefined => {
    if (!row) return undefined;
    if (summaryOnly && row.summary_usage) {
      return {
        usage: row.summary_usage,
        updatedAt: row.updated_at,
        updatedAtMs: row.updated_at_ms,
      };
    }
    if (row.sanitized_usage) {
      return {
        usage: summaryOnly
          ? compactUsageDigestForSummary(row.sanitized_usage)
          : row.sanitized_usage,
        updatedAt: row.updated_at,
        updatedAtMs: row.updated_at_ms,
      };
    }
    try {
      const sanitized = sanitizeRemoteUsageDigest(row.payload, period);
      return {
        usage: summaryOnly
          ? compactUsageDigestForSummary(sanitized)
          : sanitized,
        updatedAt: row.updated_at,
        updatedAtMs: row.updated_at_ms,
      };
    } catch {
      return undefined;
    }
  };

  const loadCachedUsage = (
    owner: string,
    runner: string,
    period: UsagePeriod,
    summaryOnly = false,
  ) => {
    const fullHit = decodeUsageRow(
      getInsightCache(owner, runner, "usage", period),
      period,
      summaryOnly,
    );
    if (!summaryOnly) return fullHit;
    const summaryHit = decodeUsageRow(
      getInsightCache(
        owner,
        runner,
        "usage",
        usageInsightCacheKey(period, true),
      ),
      period,
      true,
    );
    if (!fullHit) return summaryHit;
    if (!summaryHit) return fullHit;
    const fullTs = fullHit.updatedAtMs ?? Date.parse(fullHit.updatedAt);
    const sumTs = summaryHit.updatedAtMs ?? Date.parse(summaryHit.updatedAt);
    return Number.isFinite(sumTs) &&
      (!Number.isFinite(fullTs) || sumTs > fullTs)
      ? summaryHit
      : fullHit;
  };

  const loadCachedCapabilities = (
    owner: string,
    runner: string,
  ):
    | {
        capabilities: RemoteCapabilitiesSnapshot;
        agents: RemoteAgentStatusItem[];
        updatedAt: string;
      }
    | undefined => {
    const cached = getInsightCache(owner, runner, "capabilities", "default");
    if (!cached) return undefined;
    if (cached.sanitized_capabilities) {
      return { ...cached.sanitized_capabilities, updatedAt: cached.updated_at };
    }
    if (!cached.payload || typeof cached.payload !== "object") return undefined;
    const obj = cached.payload as Record<string, unknown>;
    try {
      return {
        capabilities: sanitizeRemoteCapabilities(obj.capabilities),
        agents: sanitizeRemoteAgents(obj.agents),
        updatedAt: cached.updated_at,
      };
    } catch {
      return undefined;
    }
  };

  const bgUsageRefreshes = new Set<string>();
  const usageFlight = new SingleFlightCoalescer<InsightsResultPayload>();

  const scheduleBackgroundUsageRefresh = (
    owner: string,
    runner: string,
    period: UsagePeriod,
    summaryOnly: boolean,
  ) => {
    const cacheKey = usageInsightCacheKey(period, summaryOnly);
    const key = `${owner}:${runner}:${cacheKey}`;
    if (bgUsageRefreshes.has(key)) return;
    const conn = activeInsightsConn(owner, runner);
    if (!conn) return;
    bgUsageRefreshes.add(key);
    const controller = new AbortController();
    void dispatch(controller.signal, conn, "usage", {
      period,
      force: false,
      summaryOnly,
    })
      .then((result) => {
        if (result.ok && result.usage) {
          saveInsightCache(
            owner,
            runner,
            "usage",
            cacheKey,
            result.usage,
            now().toISOString(),
          );
        }
      })
      .catch(() => {})
      .finally(() => {
        bgUsageRefreshes.delete(key);
      });
  };

  const fetchRunnerUsage = async (
    signal: AbortSignal,
    owner: string,
    runner: string,
    period: UsagePeriod,
    force: boolean,
    summaryOnly = false,
  ): Promise<
    | { ok: true; response: RemoteRunnerUsageResponse }
    | { ok: false; code: string }
  > => {
    const conn = activeInsightsConn(owner, runner);
    if (conn) {
      if (!force) {
        const cached = loadCachedUsage(owner, runner, period, summaryOnly);
        if (cached) {
          const ageMs = cacheAgeMs(
            cached.updatedAt,
            now().getTime(),
            cached.updatedAtMs,
          );
          if (ageMs !== undefined && ageMs <= USAGE_CACHE_SWR_TTL_MS) {
            if (ageMs > USAGE_CACHE_FRESH_TTL_MS) {
              scheduleBackgroundUsageRefresh(
                owner,
                runner,
                period,
                summaryOnly,
              );
            }
            return {
              ok: true,
              response: {
                ok: true,
                runner,
                period,
                stale: false,
                cached_at: cached.updatedAt,
                usage: cached.usage,
              },
            };
          }
        }
      }
      try {
        const flightKey = `${owner}\u0000${runner}\u0000${period}\u0000${force ? 1 : 0}\u0000${summaryOnly ? 1 : 0}`;
        const result = await usageFlight.run(
          flightKey,
          (sharedSignal) =>
            dispatch(sharedSignal, conn, "usage", {
              period,
              force,
              summaryOnly,
            }),
          signal,
        );
        if (result.ok && result.usage) {
          const updatedAt = now().toISOString();
          saveInsightCache(
            owner,
            runner,
            "usage",
            usageInsightCacheKey(period, summaryOnly),
            result.usage,
            updatedAt,
          );
          return {
            ok: true,
            response: {
              ok: true,
              runner,
              period,
              stale: false,
              cached_at: updatedAt,
              usage: summaryOnly
                ? compactUsageDigestForSummary(result.usage)
                : result.usage,
            },
          };
        }
        const errCode = result.error || "invalid_insights_result";
        const fallback = loadCachedUsage(owner, runner, period, summaryOnly);
        if (fallback) {
          return {
            ok: true,
            response: {
              ok: true,
              runner,
              period,
              stale: true,
              stale_reason: errCode,
              cached_at: fallback.updatedAt,
              usage: summaryOnly
                ? compactUsageDigestForSummary(fallback.usage)
                : fallback.usage,
            },
          };
        }
        return { ok: false, code: errCode };
      } catch (err) {
        const errCode =
          err instanceof RemoteStoreError ? err.code : "runner_offline";
        if (errCode === "client_disconnected" || signal.aborted) {
          return { ok: false, code: "client_disconnected" };
        }
        const fallback = loadCachedUsage(owner, runner, period, summaryOnly);
        if (fallback) {
          return {
            ok: true,
            response: {
              ok: true,
              runner,
              period,
              stale: true,
              stale_reason: errCode,
              cached_at: fallback.updatedAt,
              usage: summaryOnly
                ? compactUsageDigestForSummary(fallback.usage)
                : fallback.usage,
            },
          };
        }
        return { ok: false, code: errCode };
      }
    }
    const rawConn = connections.get(runner);
    const connectedAsOwner =
      rawConn !== undefined &&
      rawConn.owner === owner &&
      rawConn.socket.readyState === 1;
    const reason = connectedAsOwner
      ? "runner_upgrade_required"
      : "runner_offline";
    const fallback = loadCachedUsage(owner, runner, period, summaryOnly);
    if (fallback) {
      return {
        ok: true,
        response: {
          ok: true,
          runner,
          period,
          stale: true,
          stale_reason: reason,
          cached_at: fallback.updatedAt,
          usage: summaryOnly
            ? compactUsageDigestForSummary(fallback.usage)
            : fallback.usage,
        },
      };
    }
    return { ok: false, code: reason };
  };

  app.get<{
    Params: { runner: string };
    Querystring: Record<string, unknown>;
  }>("/v3/remote/runners/:runner/usage", async (request, reply) => {
    const actor = await resolveActor(request);
    requireAdminOrOwner(actor.role);
    const { runner } = request.params;
    await requireDevice(actor.owner, runner);
    if (request.query && typeof request.query === "object") {
      requireOnlyKeys(
        request.query as Record<string, unknown>,
        ["period", "force"],
        "invalid_usage_period",
      );
    }
    const period = parseUsagePeriodParam(request.query?.period);
    const force = parseForceParam(request.query?.force);
    const { signal, cleanup } = bindDisconnectSignal(request, reply);
    try {
      const outcome = await fetchRunnerUsage(
        signal,
        actor.owner,
        runner,
        period,
        force,
      );
      if (!outcome.ok) {
        throw new RemoteStoreError(outcome.code);
      }
      return outcome.response;
    } finally {
      cleanup();
    }
  });

  app.get<{
    Params: { runner: string };
    Querystring: Record<string, unknown>;
  }>("/v3/remote/runners/:runner/capabilities", async (request, reply) => {
    const actor = await resolveActor(request);
    requireAdminOrOwner(actor.role);
    const { runner } = request.params;
    await requireDevice(actor.owner, runner);
    if (request.query && typeof request.query === "object") {
      requireOnlyKeys(
        request.query as Record<string, unknown>,
        ["force"],
        "invalid_query",
      );
    }
    const force = parseForceParam(request.query?.force);
    const conn = activeInsightsConn(actor.owner, runner);
    if (conn) {
      const { signal, cleanup } = bindDisconnectSignal(request, reply);
      try {
        const result = await dispatch(signal, conn, "capabilities", {
          force,
        });
        if (result.ok && result.capabilities) {
          const updatedAt = now().toISOString();
          const agents = result.agents ?? [];
          saveInsightCache(
            actor.owner,
            runner,
            "capabilities",
            "default",
            { capabilities: result.capabilities, agents },
            updatedAt,
          );
          const response: RemoteRunnerCapabilitiesResponse = {
            ok: true,
            runner,
            stale: false,
            cached_at: updatedAt,
            capabilities: result.capabilities,
            agents,
          };
          return response;
        }
        const errCode = result.error || "invalid_insights_result";
        const fallback = loadCachedCapabilities(actor.owner, runner);
        if (fallback) {
          const response: RemoteRunnerCapabilitiesResponse = {
            ok: true,
            runner,
            stale: true,
            stale_reason: errCode,
            cached_at: fallback.updatedAt,
            capabilities: fallback.capabilities,
            agents: fallback.agents,
          };
          return response;
        }
        throw new RemoteStoreError(errCode);
      } catch (err) {
        const errCode =
          err instanceof RemoteStoreError ? err.code : "runner_offline";
        if (errCode === "client_disconnected" || signal.aborted) {
          throw new RemoteStoreError("client_disconnected");
        }
        const fallback = loadCachedCapabilities(actor.owner, runner);
        if (fallback) {
          const response: RemoteRunnerCapabilitiesResponse = {
            ok: true,
            runner,
            stale: true,
            stale_reason: errCode,
            cached_at: fallback.updatedAt,
            capabilities: fallback.capabilities,
            agents: fallback.agents,
          };
          return response;
        }
        throw new RemoteStoreError(errCode);
      } finally {
        cleanup();
      }
    }
    const rawConn = connections.get(runner);
    const connectedAsOwner =
      rawConn !== undefined &&
      rawConn.owner === actor.owner &&
      rawConn.socket.readyState === 1;
    const reason = connectedAsOwner
      ? "runner_upgrade_required"
      : "runner_offline";
    const fallback = loadCachedCapabilities(actor.owner, runner);
    if (fallback) {
      const response: RemoteRunnerCapabilitiesResponse = {
        ok: true,
        runner,
        stale: true,
        stale_reason: reason,
        cached_at: fallback.updatedAt,
        capabilities: fallback.capabilities,
        agents: fallback.agents,
      };
      return response;
    }
    throw new RemoteStoreError(reason);
  });

  app.get<{
    Querystring: Record<string, unknown>;
  }>("/v3/remote/usage/summary", async (request, reply) => {
    const actor = await resolveActor(request);
    requireAdminOrOwner(actor.role);
    if (request.query && typeof request.query === "object") {
      requireOnlyKeys(
        request.query as Record<string, unknown>,
        ["period", "force"],
        "invalid_usage_period",
      );
    }
    const period = parseUsagePeriodParam(request.query?.period);
    const force = parseForceParam(request.query?.force);
    const listOwnerDevices =
      deps.listDevices ?? ((o: string) => devices.listDevices(o));
    const activeDevices = (await listOwnerDevices(actor.owner)).filter(
      (d) => !d.revoked,
    );
    const runnerKey = activeDevices
      .map((d) => `${d.device_id}:${isOnline(d.device_id) ? 1 : 0}`)
      .join(",");
    const nowMs = now().getTime();
    if (!force && deps.insightsCache) {
      const memo = deps.insightsCache.getSummaryMemo(
        actor.owner,
        period,
        runnerKey,
        nowMs,
      );
      if (memo) return memo;
    }

    const { signal, cleanup } = bindDisconnectSignal(request, reply);
    let results: RemoteUsageSummaryRunnerItem[];
    try {
      results = await Promise.all(
        activeDevices.map(
          async (device): Promise<RemoteUsageSummaryRunnerItem> => {
            const runner = device.device_id;
            const deviceName = getRunnerDeviceName(actor.owner, runner);
            const outcome = await fetchRunnerUsage(
              signal,
              actor.owner,
              runner,
              period,
              force,
              true,
            );
            const online =
              (outcome.ok && !outcome.response.stale) || isOnline(runner);
            if (outcome.ok) {
              return {
                runner,
                ...(deviceName ? { device_name: deviceName } : {}),
                online,
                stale: outcome.response.stale,
                ...(outcome.response.stale_reason
                  ? { stale_reason: outcome.response.stale_reason }
                  : {}),
                cached_at: outcome.response.cached_at,
                usage: outcome.response.usage,
              };
            }
            return {
              runner,
              ...(deviceName ? { device_name: deviceName } : {}),
              online,
              stale: true,
              stale_reason: outcome.code,
            };
          },
        ),
      );
    } finally {
      cleanup();
    }

    const digests = results
      .map((item) => item.usage)
      .filter((d): d is RemoteUsageDigest => d !== undefined);
    const response: RemoteUsageSummaryResponse = {
      ok: true,
      period,
      runners: results,
      aggregate: compactUsageDigestForSummary(
        mergeUsageDigests(period, digests),
      ),
    };
    if (deps.insightsCache && results.every((r) => !r.stale)) {
      deps.insightsCache.putSummaryMemo(
        actor.owner,
        period,
        runnerKey,
        response,
        nowMs + USAGE_CACHE_FRESH_TTL_MS,
      );
    }
    return response;
  });
}

export function dispatchInsightsResultFrame(
  broker: PendingInsightsCommandBroker,
  owner: string,
  runner: string,
  generation: string,
  frame: Record<string, unknown>,
): void {
  let result: InsightsResultPayload;
  try {
    result = parseInsightsResultFrame(frame);
  } catch {
    if (typeof frame.request_id === "string" && frame.request_id.trim()) {
      broker.rejectForConnection(
        owner,
        runner,
        generation,
        frame.request_id,
        "invalid_insights_result",
      );
    }
    return;
  }
  broker.resolve(owner, runner, generation, result);
}
