import { randomUUID } from "node:crypto";
import type { FastifyInstance, FastifyRequest } from "fastify";

import { RemoteStoreError } from "./remote-store.js";
import type { RegisteredDevice } from "./store.js";

const MOBILE_NODE_TTL_MS = 90_000;
const REMOTE_CONTROL_TTL_MS = 5 * 60_000;
const MAX_OWNERS = 512;
const MAX_MOBILE_NODES_PER_OWNER = 16;
const MAX_COMMANDS_PER_NODE = 16;
const MAX_REMOTE_CONTROL_ENTRIES = 1024;
const MAX_PARAMS_BYTES = 32_768;
const MAX_POLL_WAIT_MS = 25_000;
const ALLOWED_PHONE_ACTIONS = new Set([
  "observe",
  "act",
  "launch",
  "termux_exec",
  "media",
  "ping",
]);
const BLOCKED_RELAY_HOSTS = [
  "1kb.ren",
  "openuu.org",
  "iroh.network",
  "iroh.link",
  "iroh.computer",
  "n0.computer",
  "stun.l.google.com",
  "stun.cloudflare.com",
];

export type RemoteActorRole = "owner" | "admin" | "member";

interface MobileNodeRecord {
  nodeId: string;
  deviceName: string;
  platform: string;
  capabilities: string[];
  lastSeenMs: number;
}

interface QueuedMobileCommand {
  commandId: string;
  action: string;
  params: Record<string, unknown>;
  createdAtMs: number;
}

interface PendingMobileWaiter {
  resolve: (value: { ok: boolean; status: number; body: unknown }) => void;
  timer: ReturnType<typeof setTimeout>;
}

interface PendingPollWaiter {
  resolve: (cmd: QueuedMobileCommand | null) => void;
  timer: ReturnType<typeof setTimeout>;
}

interface AnnouncedRemoteControl {
  runnerId: string;
  deviceCode: string;
  tailnetCoordUrl: string;
  tailnetRelayUrl: string;
  publicCoordUrl: string;
  publicRelayUrl: string;
  hostRunning: boolean;
  updatedAtMs: number;
}

export interface RegisterRemoteCrossDeviceRoutesOptions {
  readonly app: FastifyInstance;
  readonly resolveActor: (
    request: FastifyRequest,
  ) => Promise<{ owner: string; role: RemoteActorRole }>;
  readonly requireDevice: (
    owner: string,
    runner: string,
  ) => Promise<RegisteredDevice>;
  readonly isOnline: (runner: string) => boolean;
  readonly now?: (() => Date) | undefined;
}

function requireAdminOrOwner(role: RemoteActorRole): void {
  if (role !== "owner" && role !== "admin") {
    throw new RemoteStoreError("workspace_permission_denied");
  }
}

function asRecord(input: unknown): Record<string, unknown> {
  return typeof input === "object" && input !== null && !Array.isArray(input)
    ? (input as Record<string, unknown>)
    : {};
}

function sanitizeNodeId(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 96) return null;
  return /^[A-Za-z0-9_.:-]+$/.test(trimmed) ? trimmed : null;
}

function sanitizeDeviceCode(raw: unknown): string {
  if (typeof raw !== "string") return "";
  const digits = raw.replace(/[^0-9]/g, "").slice(0, 9);
  return digits.length >= 6 ? digits : "";
}

function isStrictPrivateOrTailnetHost(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (h === "localhost" || h === "::1" || h.endsWith(".ts.net")) return true;
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
  if (!m) return false;
  const [a, b, c, d] = [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4])];
  if (a > 255 || b > 255 || c > 255 || d > 255) return false;
  if (a === 10 || a === 127) return true;
  if (a === 192 && b === 168) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  return false;
}

function sanitizeEndpointUrl(
  raw: unknown,
  kind: "coord" | "relay",
  scope: "tailnet" | "public",
): string {
  if (typeof raw !== "string") return "";
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 256) return "";
  try {
    const parsed = new URL(trimmed);
    if (parsed.username || parsed.password) return "";
    const proto = parsed.protocol.toLowerCase();
    const allowedProtos =
      kind === "coord"
        ? scope === "public"
          ? ["https:"]
          : ["http:", "https:"]
        : scope === "public"
          ? ["https:", "wss:"]
          : ["http:", "https:", "ws:", "wss:"];
    if (!allowedProtos.includes(proto)) return "";
    const host = parsed.hostname.toLowerCase();
    if (
      BLOCKED_RELAY_HOSTS.some(
        (banned) => host === banned || host.endsWith(`.${banned}`),
      )
    ) {
      return "";
    }
    const isPrivate = isStrictPrivateOrTailnetHost(host);
    if (scope === "tailnet" && !isPrivate) return "";
    const cleanPath = parsed.pathname === "/" ? "" : parsed.pathname;
    return `${proto}//${parsed.host}${cleanPath}`.replace(/\/+$/, "");
  } catch {
    return "";
  }
}

export function registerRemoteCrossDeviceRoutes({
  app,
  resolveActor,
  requireDevice,
  isOnline,
  now = () => new Date(),
}: RegisterRemoteCrossDeviceRoutesOptions): { close: () => void } {
  const mobileNodesByOwner = new Map<string, Map<string, MobileNodeRecord>>();
  const commandQueues = new Map<string, QueuedMobileCommand[]>();
  const waiters = new Map<string, PendingMobileWaiter>();
  const pollWaiters = new Map<string, PendingPollWaiter>();
  const remoteControlByKey = new Map<string, AnnouncedRemoteControl>();

  const nowMs = (): number => now().getTime();
  const nodeQueueKey = (owner: string, nodeId: string): string =>
    `${owner}\0${nodeId}`;
  const waiterKey = (owner: string, nodeId: string, cmdId: string): string =>
    `${owner}\0${nodeId}\0${cmdId}`;
  const rcKey = (owner: string, runner: string): string =>
    `${owner}\0${runner}`;

  const resolveAuthorizedOwner = async (
    request: FastifyRequest,
  ): Promise<string> => {
    const actor = await resolveActor(request);
    requireAdminOrOwner(actor.role);
    return actor.owner;
  };

  const pruneOwnerNodes = (
    owner: string,
  ): Map<string, MobileNodeRecord> | undefined => {
    const map = mobileNodesByOwner.get(owner);
    if (!map) return undefined;
    const cutoff = nowMs() - MOBILE_NODE_TTL_MS;
    for (const [id, rec] of map) {
      if (rec.lastSeenMs < cutoff) {
        map.delete(id);
        commandQueues.delete(nodeQueueKey(owner, id));
      }
    }
    if (map.size === 0) {
      mobileNodesByOwner.delete(owner);
      return undefined;
    }
    return map;
  };

  const pruneStaleGlobalState = (): void => {
    const cutoff = nowMs() - MOBILE_NODE_TTL_MS;
    for (const owner of [...mobileNodesByOwner.keys()]) {
      pruneOwnerNodes(owner);
    }
    if (mobileNodesByOwner.size >= MAX_OWNERS) {
      const oldestOwner = mobileNodesByOwner.keys().next().value;
      if (oldestOwner !== undefined) {
        const oldMap = mobileNodesByOwner.get(oldestOwner);
        if (oldMap) {
          for (const id of oldMap.keys()) {
            commandQueues.delete(nodeQueueKey(oldestOwner, id));
          }
        }
        mobileNodesByOwner.delete(oldestOwner);
      }
    }
    const rcCutoff = nowMs() - REMOTE_CONTROL_TTL_MS;
    for (const [key, rec] of remoteControlByKey) {
      if (rec.updatedAtMs < rcCutoff) remoteControlByKey.delete(key);
    }
    while (remoteControlByKey.size >= MAX_REMOTE_CONTROL_ENTRIES) {
      const oldestKey = remoteControlByKey.keys().next().value;
      if (oldestKey === undefined) break;
      remoteControlByKey.delete(oldestKey);
    }
    void cutoff;
  };

  app.post("/v3/remote/mobile-nodes/heartbeat", async (request, reply) => {
    const owner = await resolveAuthorizedOwner(request);
    const body = asRecord(request.body);
    const nodeId = sanitizeNodeId(body.node_id ?? body.nodeId);
    if (!nodeId) {
      return reply.status(400).send({
        ok: false,
        error: "invalid_node_id",
        message: "node_id is required.",
      });
    }
    const rawName =
      typeof body.device_name === "string"
        ? body.device_name.trim()
        : typeof body.deviceName === "string"
          ? body.deviceName.trim()
          : nodeId;
    const deviceName = (rawName || nodeId).slice(0, 96);
    const platformRaw =
      typeof body.platform === "string"
        ? body.platform.trim().toLowerCase()
        : "";
    const platform =
      platformRaw === "ios" || platformRaw === "mobile"
        ? platformRaw
        : "android";
    const capabilities = Array.isArray(body.capabilities)
      ? body.capabilities
          .filter((item): item is string => typeof item === "string")
          .map((item) => item.trim().slice(0, 40))
          .filter(Boolean)
          .slice(0, 16)
      : ["observe", "act", "launch", "termux_exec", "media"];

    let map = pruneOwnerNodes(owner);
    if (!map) {
      if (mobileNodesByOwner.size >= MAX_OWNERS) pruneStaleGlobalState();
      map = new Map<string, MobileNodeRecord>();
      mobileNodesByOwner.set(owner, map);
    }
    if (!map.has(nodeId) && map.size >= MAX_MOBILE_NODES_PER_OWNER) {
      let oldestId: string | null = null;
      let oldestSeen = Number.POSITIVE_INFINITY;
      for (const [id, rec] of map) {
        if (rec.lastSeenMs < oldestSeen) {
          oldestSeen = rec.lastSeenMs;
          oldestId = id;
        }
      }
      if (oldestId) {
        map.delete(oldestId);
        commandQueues.delete(nodeQueueKey(owner, oldestId));
      }
    }
    map.set(nodeId, {
      nodeId,
      deviceName,
      platform,
      capabilities,
      lastSeenMs: nowMs(),
    });
    return reply.send({
      ok: true,
      node_id: nodeId,
      online: true,
      ttl_ms: MOBILE_NODE_TTL_MS,
    });
  });

  app.get("/v3/remote/mobile-nodes", async (request, reply) => {
    const owner = await resolveAuthorizedOwner(request);
    const map = pruneOwnerNodes(owner);
    const nodes = map
      ? [...map.values()].map((rec) => ({
          node_id: rec.nodeId,
          device_name: rec.deviceName,
          platform: rec.platform,
          capabilities: rec.capabilities,
          online: true,
          last_seen_at: new Date(rec.lastSeenMs).toISOString(),
        }))
      : [];
    return reply.send({ ok: true, nodes });
  });

  app.post<{ Params: { nodeId: string } }>(
    "/v3/remote/mobile-nodes/:nodeId/invoke",
    async (request, reply) => {
      const owner = await resolveAuthorizedOwner(request);
      const nodeId = sanitizeNodeId(request.params.nodeId);
      if (!nodeId) {
        return reply.status(400).send({ ok: false, error: "invalid_node_id" });
      }
      const map = pruneOwnerNodes(owner);
      if (!map?.has(nodeId)) {
        return reply.status(404).send({
          ok: false,
          error: "mobile_node_offline",
          message: "Target same-account mobile node is offline.",
        });
      }
      const body = asRecord(request.body);
      const action =
        typeof body.action === "string" ? body.action.trim().toLowerCase() : "";
      if (!ALLOWED_PHONE_ACTIONS.has(action)) {
        return reply.status(400).send({
          ok: false,
          error: "unsupported_phone_action",
          message: "Unsupported mobile action.",
        });
      }
      const params = asRecord(body.params);
      if (
        Buffer.byteLength(JSON.stringify(params), "utf8") > MAX_PARAMS_BYTES
      ) {
        return reply.status(413).send({ ok: false, error: "params_too_large" });
      }
      const rawTimeout =
        typeof body.timeout_ms === "number" && Number.isFinite(body.timeout_ms)
          ? Math.round(body.timeout_ms)
          : 25_000;
      const timeoutMs = Math.max(1_000, Math.min(30_000, rawTimeout));
      const qKey = nodeQueueKey(owner, nodeId);
      const queue = commandQueues.get(qKey) ?? [];
      if (queue.length >= MAX_COMMANDS_PER_NODE) {
        return reply
          .status(429)
          .send({ ok: false, error: "mobile_node_queue_full" });
      }
      const commandId = `mcmd_${randomUUID().replace(/-/g, "").slice(0, 16)}`;
      const entry: QueuedMobileCommand = {
        commandId,
        action,
        params,
        createdAtMs: nowMs(),
      };

      const wKey = waiterKey(owner, nodeId, commandId);
      const outcome = await new Promise<{
        ok: boolean;
        status: number;
        body: unknown;
      }>((resolve) => {
        const removeQueued = (): void => {
          const q = commandQueues.get(qKey);
          if (!q) return;
          const idx = q.findIndex((item) => item.commandId === commandId);
          if (idx >= 0) q.splice(idx, 1);
          if (q.length === 0) commandQueues.delete(qKey);
        };
        const onDisconnect = (): void => {
          const existing = waiters.get(wKey);
          if (!existing) return;
          waiters.delete(wKey);
          clearTimeout(existing.timer);
          removeQueued();
          resolve({
            ok: false,
            status: 499,
            body: { ok: false, error: "client_disconnected" },
          });
        };
        const timer = setTimeout(() => {
          request.raw.off("close", onDisconnect);
          waiters.delete(wKey);
          removeQueued();
          resolve({
            ok: false,
            status: 504,
            body: {
              ok: false,
              error: "mobile_node_timeout",
              message: "Timed out waiting for mobile node result.",
            },
          });
        }, timeoutMs);
        timer.unref?.();
        waiters.set(wKey, {
          resolve: (val) => {
            request.raw.off("close", onDisconnect);
            resolve(val);
          },
          timer,
        });
        request.raw.once("close", onDisconnect);

        // Wake a parked long-poll immediately if present; otherwise enqueue.
        const poller = pollWaiters.get(qKey);
        if (poller) {
          pollWaiters.delete(qKey);
          clearTimeout(poller.timer);
          poller.resolve(entry);
        } else {
          queue.push(entry);
          commandQueues.set(qKey, queue);
        }
      });
      if (reply.sent || request.raw.destroyed) return;
      return reply.status(outcome.status).send(outcome.body);
    },
  );

  app.get<{
    Params: { nodeId: string };
    Querystring: { wait_ms?: string };
  }>("/v3/remote/mobile-nodes/:nodeId/poll", async (request, reply) => {
    const owner = await resolveAuthorizedOwner(request);
    const nodeId = sanitizeNodeId(request.params.nodeId);
    if (!nodeId) {
      return reply.status(400).send({ ok: false, error: "invalid_node_id" });
    }
    const map = pruneOwnerNodes(owner);
    const existing = map?.get(nodeId);
    if (existing) existing.lastSeenMs = nowMs();
    const qKey = nodeQueueKey(owner, nodeId);
    const queue = commandQueues.get(qKey);
    let next = queue?.shift() ?? null;
    if (queue && queue.length === 0) commandQueues.delete(qKey);

    const parsedWait = request.query?.wait_ms
      ? Number(request.query.wait_ms)
      : 0;
    const waitMs =
      Number.isFinite(parsedWait) && parsedWait > 0
        ? Math.min(MAX_POLL_WAIT_MS, Math.round(parsedWait))
        : 0;

    if (!next && waitMs > 0) {
      const prevPoller = pollWaiters.get(qKey);
      if (prevPoller) {
        pollWaiters.delete(qKey);
        clearTimeout(prevPoller.timer);
        prevPoller.resolve(null);
      }
      next = await new Promise<QueuedMobileCommand | null>((resolve) => {
        const onClose = (): void => {
          const cur = pollWaiters.get(qKey);
          if (cur && cur.resolve === finish) {
            pollWaiters.delete(qKey);
            clearTimeout(cur.timer);
            resolve(null);
          }
        };
        const finish = (cmd: QueuedMobileCommand | null): void => {
          request.raw.off("close", onClose);
          resolve(cmd);
        };
        const timer = setTimeout(() => {
          const cur = pollWaiters.get(qKey);
          if (cur && cur.resolve === finish) pollWaiters.delete(qKey);
          finish(null);
        }, waitMs);
        timer.unref?.();
        pollWaiters.set(qKey, { resolve: finish, timer });
        request.raw.once("close", onClose);
      });
      const refreshed = pruneOwnerNodes(owner)?.get(nodeId);
      if (refreshed) refreshed.lastSeenMs = nowMs();
    }

    if (reply.sent || request.raw.destroyed) return;
    return reply.send({
      ok: true,
      command: next
        ? {
            command_id: next.commandId,
            action: next.action,
            params: next.params,
          }
        : null,
    });
  });

  app.post<{ Params: { nodeId: string } }>(
    "/v3/remote/mobile-nodes/:nodeId/result",
    async (request, reply) => {
      const owner = await resolveAuthorizedOwner(request);
      const nodeId = sanitizeNodeId(request.params.nodeId);
      if (!nodeId) {
        return reply.status(400).send({ ok: false, error: "invalid_node_id" });
      }
      const body = asRecord(request.body);
      const commandId =
        typeof body.command_id === "string" ? body.command_id.trim() : "";
      if (!commandId) {
        return reply
          .status(400)
          .send({ ok: false, error: "command_id_required" });
      }
      const wKey = waiterKey(owner, nodeId, commandId);
      const waiter = waiters.get(wKey);
      if (!waiter) {
        return reply.send({ ok: true, delivered: false });
      }
      waiters.delete(wKey);
      clearTimeout(waiter.timer);
      const payload =
        typeof body.result === "object" &&
        body.result !== null &&
        !Array.isArray(body.result)
          ? body.result
          : { ok: true, result: body.result ?? null };
      waiter.resolve({ ok: true, status: 200, body: payload });
      return reply.send({ ok: true, delivered: true });
    },
  );

  app.post<{ Params: { runner: string } }>(
    "/v3/remote/runners/:runner/remote-control/announce",
    async (request, reply) => {
      const owner = await resolveAuthorizedOwner(request);
      const runner = request.params.runner;
      await requireDevice(owner, runner);
      if (remoteControlByKey.size >= MAX_REMOTE_CONTROL_ENTRIES) {
        pruneStaleGlobalState();
      }
      const body = asRecord(request.body);
      const deviceCode = sanitizeDeviceCode(
        body.device_code ?? body.deviceCode,
      );
      const tailnetCoordUrl = sanitizeEndpointUrl(
        body.tailnet_coord_url ?? body.tailnetCoordUrl,
        "coord",
        "tailnet",
      );
      const tailnetRelayUrl = sanitizeEndpointUrl(
        body.tailnet_relay_url ?? body.tailnetRelayUrl,
        "relay",
        "tailnet",
      );
      const publicCoordUrl = sanitizeEndpointUrl(
        body.public_coord_url ?? body.publicCoordUrl,
        "coord",
        "public",
      );
      const publicRelayUrl = sanitizeEndpointUrl(
        body.public_relay_url ?? body.publicRelayUrl,
        "relay",
        "public",
      );
      const hostRunning =
        typeof body.host_running === "boolean"
          ? body.host_running
          : typeof body.hostRunning === "boolean"
            ? body.hostRunning
            : Boolean(deviceCode);
      const updatedAtMs = nowMs();
      remoteControlByKey.set(rcKey(owner, runner), {
        runnerId: runner,
        deviceCode,
        tailnetCoordUrl,
        tailnetRelayUrl,
        publicCoordUrl,
        publicRelayUrl,
        hostRunning,
        updatedAtMs,
      });
      return reply.send({
        ok: true,
        runner_id: runner,
        device_code: deviceCode,
        host_running: hostRunning,
        updated_at: new Date(updatedAtMs).toISOString(),
      });
    },
  );

  app.post<{ Params: { runner: string } }>(
    "/v3/remote/runners/:runner/remote-control/session",
    async (request, reply) => {
      const owner = await resolveAuthorizedOwner(request);
      const runner = request.params.runner;
      await requireDevice(owner, runner);
      const key = rcKey(owner, runner);
      const rec = remoteControlByKey.get(key);
      if (!rec || nowMs() - rec.updatedAtMs > REMOTE_CONTROL_TTL_MS) {
        remoteControlByKey.delete(key);
        return reply.status(404).send({
          ok: false,
          error: "remote_control_not_announced",
          runner_id: runner,
          host_running: false,
          online: isOnline(runner),
        });
      }
      return reply.send({
        ok: true,
        runner_id: runner,
        device_code: rec.deviceCode,
        tailnet_coord_url: rec.tailnetCoordUrl,
        tailnet_relay_url: rec.tailnetRelayUrl,
        public_coord_url: rec.publicCoordUrl,
        public_relay_url: rec.publicRelayUrl,
        host_running: rec.hostRunning,
        online: isOnline(runner),
        updated_at: new Date(rec.updatedAtMs).toISOString(),
      });
    },
  );

  return {
    close(): void {
      for (const [key, poller] of pollWaiters) {
        clearTimeout(poller.timer);
        poller.resolve(null);
        pollWaiters.delete(key);
      }
      for (const [key, waiter] of waiters) {
        clearTimeout(waiter.timer);
        waiter.resolve({
          ok: false,
          status: 503,
          body: { ok: false, error: "gateway_closing" },
        });
        waiters.delete(key);
      }
      commandQueues.clear();
    },
  };
}
