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
  parseUsagePeriodParam,
  queryRunnerInsightsRow,
  upsertRunnerInsightsRow,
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

export interface CachedCapabilitiesRecord {
  capabilities: RemoteCapabilitiesSnapshot;
  agents: RemoteAgentStatusItem[];
}

const INSIGHTS_ACTION_TIMEOUT_MS = 15_000;
const MAX_PENDING_INSIGHTS_PER_RUNNER = 8;

interface PendingInsightsRequest {
  owner: string;
  runner: string;
  generation: string;
  action: InsightsCommandAction;
  resolve: (result: InsightsResultPayload) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

export class PendingInsightsCommandBroker {
  private readonly pending = new Map<string, PendingInsightsRequest>();

  register(
    requestId: string,
    owner: string,
    runner: string,
    generation: string,
    action: InsightsCommandAction,
    timeoutMs = INSIGHTS_ACTION_TIMEOUT_MS,
  ): Promise<InsightsResultPayload> {
    if (this.pending.has(requestId)) {
      return Promise.reject(new RemoteStoreError("insights_request_conflict"));
    }
    let countForRunner = 0;
    for (const item of this.pending.values()) {
      if (item.runner === runner) countForRunner += 1;
    }
    if (countForRunner >= MAX_PENDING_INSIGHTS_PER_RUNNER) {
      return Promise.reject(new RemoteStoreError("insights_busy"));
    }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(requestId);
        reject(new RemoteStoreError("insights_action_timeout"));
      }, timeoutMs);
      timer.unref?.();
      this.pending.set(requestId, {
        owner,
        runner,
        generation,
        action,
        resolve,
        reject,
        timer,
      });
    });
  }

  resolve(
    owner: string,
    runner: string,
    generation: string,
    result: InsightsResultPayload,
  ): boolean {
    const entry = this.pending.get(result.request_id);
    if (
      !entry ||
      entry.owner !== owner ||
      entry.runner !== runner ||
      entry.generation !== generation
    ) {
      return false;
    }
    this.pending.delete(result.request_id);
    clearTimeout(entry.timer);
    if (entry.action !== result.action) {
      entry.reject(new RemoteStoreError("invalid_insights_result"));
      return true;
    }
    entry.resolve(result);
    return true;
  }

  reject(requestId: string, code: string): void {
    const entry = this.pending.get(requestId);
    if (!entry) return;
    this.pending.delete(requestId);
    clearTimeout(entry.timer);
    entry.reject(new RemoteStoreError(code));
  }

  rejectForConnection(
    owner: string,
    runner: string,
    generation: string,
    requestId: string,
    code: string,
  ): boolean {
    const entry = this.pending.get(requestId);
    if (
      !entry ||
      entry.owner !== owner ||
      entry.runner !== runner ||
      entry.generation !== generation
    ) {
      return false;
    }
    this.pending.delete(requestId);
    clearTimeout(entry.timer);
    entry.reject(new RemoteStoreError(code));
    return true;
  }

  rejectForRunner(runner: string, code: string): void {
    for (const [id, entry] of this.pending) {
      if (entry.runner !== runner) continue;
      this.pending.delete(id);
      clearTimeout(entry.timer);
      entry.reject(new RemoteStoreError(code));
    }
  }

  rejectAll(code: string): void {
    for (const [id, entry] of this.pending) {
      this.pending.delete(id);
      clearTimeout(entry.timer);
      entry.reject(new RemoteStoreError(code));
    }
  }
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
  requireDevice: (owner: string, runner: string) => Promise<void>;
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

  const loadCachedUsage = (
    owner: string,
    runner: string,
    period: UsagePeriod,
  ): { usage: RemoteUsageDigest; updatedAt: string } | undefined => {
    const cached = getInsightCache(owner, runner, "usage", period);
    if (!cached) return undefined;
    try {
      return {
        usage: sanitizeRemoteUsageDigest(cached.payload, period),
        updatedAt: cached.updated_at,
      };
    } catch {
      return undefined;
    }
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
    if (!cached || !cached.payload || typeof cached.payload !== "object") {
      return undefined;
    }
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

  const scheduleBackgroundUsageRefresh = (
    owner: string,
    runner: string,
    period: UsagePeriod,
    summaryOnly: boolean,
  ) => {
    const key = `${owner}:${runner}:${period}`;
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
            period,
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
        const cached = loadCachedUsage(owner, runner, period);
        if (cached) {
          const ageMs = cacheAgeMs(cached.updatedAt, now().getTime());
          if (ageMs !== undefined && ageMs <= USAGE_CACHE_SWR_TTL_MS) {
            if (ageMs > USAGE_CACHE_FRESH_TTL_MS) {
              scheduleBackgroundUsageRefresh(
                owner,
                runner,
                period,
                summaryOnly,
              );
            }
            const usage = summaryOnly
              ? compactUsageDigestForSummary(cached.usage)
              : cached.usage;
            return {
              ok: true,
              response: {
                ok: true,
                runner,
                period,
                stale: false,
                cached_at: cached.updatedAt,
                usage,
              },
            };
          }
        }
      }
      try {
        const result = await dispatch(signal, conn, "usage", {
          period,
          force,
          summaryOnly,
        });
        if (result.ok && result.usage) {
          const updatedAt = now().toISOString();
          saveInsightCache(
            owner,
            runner,
            "usage",
            period,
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
        const fallback = loadCachedUsage(owner, runner, period);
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
        const fallback = loadCachedUsage(owner, runner, period);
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
    const fallback = loadCachedUsage(owner, runner, period);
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
    const activeDevices = (await devices.listDevices(actor.owner)).filter(
      (d) => !d.revoked,
    );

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
