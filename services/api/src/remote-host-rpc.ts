import { randomUUID } from "node:crypto";
import type { FastifyInstance, FastifyRequest } from "fastify";
import type { WebSocket } from "ws";

import type { RemoteActorRole } from "./remote-cross-device-routes.js";
import { RemoteStoreError } from "./remote-store.js";
import type { RegisteredDevice } from "./store.js";

const HOST_RPC_TIMEOUT_MS = 15_000;
const MAX_PENDING_HOST_RPC = 128;
const SYSTEM_CACHE_TTL_MS = 2_500;
const PUSHED_SYSTEM_TTL_MS = 90_000;
const WORKSPACE_ERROR_STATUS = new Map<string, number>([
  ["workspace_path_forbidden", 403],
  ["permission_denied", 403],
  ["session_not_bound", 409],
  ["binary_file", 415],
  ["invalid_fs_path", 422],
  ["path_not_found", 422],
  ["unsupported_host_rpc_action", 501],
]);
const ALLOWED_DESKTOP_ACTIONS = new Set([
  "screen_info",
  "capture",
  "list_windows",
  "focus_window",
  "input",
  "clipboard_get",
  "clipboard_set",
  "open_local_page",
]);

export interface HostRpcConn {
  socket: WebSocket;
  owner: string;
  runner: string;
  generation: string;
  supportsHostRpc?: boolean;
}

export interface HostRpcResultPayload {
  type: "host_rpc_result";
  request_id: string;
  ok: boolean;
  data?: Record<string, unknown>;
  error?: string;
}

interface PendingHostRpcRequest {
  owner: string;
  runner: string;
  generation: string;
  resolve: (value: HostRpcResultPayload) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

export class PendingHostRpcBroker {
  private readonly pending = new Map<string, PendingHostRpcRequest>();

  register(
    requestId: string,
    owner: string,
    runner: string,
    generation: string,
    timeoutMs = HOST_RPC_TIMEOUT_MS,
  ): Promise<HostRpcResultPayload> {
    if (this.pending.size >= MAX_PENDING_HOST_RPC) {
      return Promise.reject(new RemoteStoreError("runner_backpressure"));
    }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(requestId);
        reject(new RemoteStoreError("host_rpc_timeout"));
      }, timeoutMs);
      timer.unref?.();
      this.pending.set(requestId, {
        owner,
        runner,
        generation,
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
    payload: HostRpcResultPayload,
  ): boolean {
    const entry = this.pending.get(payload.request_id);
    if (!entry) return false;
    if (
      entry.owner !== owner ||
      entry.runner !== runner ||
      entry.generation !== generation
    ) {
      return false;
    }
    this.pending.delete(payload.request_id);
    clearTimeout(entry.timer);
    entry.resolve(payload);
    return true;
  }

  cancel(requestId: string): void {
    const entry = this.pending.get(requestId);
    if (!entry) return;
    this.pending.delete(requestId);
    clearTimeout(entry.timer);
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

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

export function dispatchHostRpcResultFrame(
  broker: PendingHostRpcBroker,
  owner: string,
  runner: string,
  generation: string,
  frame: Record<string, unknown>,
): void {
  const requestId =
    typeof frame.request_id === "string" ? frame.request_id.trim() : "";
  if (!requestId || requestId.length > 128 || typeof frame.ok !== "boolean") {
    throw new RemoteStoreError("invalid_host_rpc_result");
  }
  const data =
    frame.data && typeof frame.data === "object" && !Array.isArray(frame.data)
      ? (frame.data as Record<string, unknown>)
      : undefined;
  const error =
    typeof frame.error === "string" ? frame.error.slice(0, 256) : undefined;
  broker.resolve(owner, runner, generation, {
    type: "host_rpc_result",
    request_id: requestId,
    ok: frame.ok,
    ...(data ? { data } : {}),
    ...(error ? { error } : {}),
  });
}

export function sanitizeDesktopParams(
  action: string,
  raw: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (action === "open_local_page") {
    const rawUrl = raw.url;
    if (
      typeof rawUrl !== "string" ||
      rawUrl.length > 8192 ||
      /[\x00-\x1f\x7f]/.test(rawUrl) ||
      !URL.canParse(rawUrl)
    ) {
      throw new RemoteStoreError("invalid_desktop_input");
    }
    const url = new URL(rawUrl);
    if (
      !["http:", "https:"].includes(url.protocol) ||
      url.username ||
      url.password ||
      !/^(?:localhost|127(?:\.\d{1,3}){3}|\[::1\])$/.test(url.hostname)
    ) {
      throw new RemoteStoreError("invalid_desktop_input");
    }
    return { url: url.href };
  }
  if (action === "capture") {
    const maxWidth =
      typeof raw.max_width === "number" && Number.isFinite(raw.max_width)
        ? Math.max(320, Math.min(1920, Math.round(raw.max_width)))
        : 1280;
    const quality =
      typeof raw.quality === "number" && Number.isFinite(raw.quality)
        ? Math.max(25, Math.min(90, Math.round(raw.quality)))
        : 65;
    out.max_width = maxWidth;
    out.quality = quality;
    if (
      typeof raw.hwnd === "number" &&
      Number.isSafeInteger(raw.hwnd) &&
      raw.hwnd > 0
    ) {
      out.hwnd = raw.hwnd;
    }
    if (typeof raw.last_hash === "string" && raw.last_hash.length <= 64) {
      out.last_hash = raw.last_hash.trim();
    }
    return out;
  }
  if (action === "focus_window") {
    if (
      typeof raw.hwnd === "number" &&
      Number.isSafeInteger(raw.hwnd) &&
      raw.hwnd > 0
    ) {
      out.hwnd = raw.hwnd;
    }
    return out;
  }
  if (action === "input") {
    const kind =
      typeof raw.kind === "string" ? raw.kind.trim().toLowerCase() : "";
    if (!kind || kind.length > 32) {
      throw new RemoteStoreError("invalid_desktop_input");
    }
    out.kind = kind;
    if (raw.hwnd !== undefined) {
      if (
        typeof raw.hwnd !== "number" ||
        !Number.isSafeInteger(raw.hwnd) ||
        raw.hwnd <= 0
      ) {
        throw new RemoteStoreError("invalid_desktop_input");
      }
      out.hwnd = raw.hwnd;
    }
    if (typeof raw.x === "number" && Number.isFinite(raw.x)) {
      out.x = Math.max(0, Math.min(1, raw.x));
    }
    if (typeof raw.y === "number" && Number.isFinite(raw.y)) {
      out.y = Math.max(0, Math.min(1, raw.y));
    }
    if (typeof raw.button === "string" && raw.button.length <= 16) {
      out.button = raw.button.trim().toLowerCase();
    }
    if (typeof raw.delta_x === "number" && Number.isFinite(raw.delta_x)) {
      out.delta_x = Math.max(-2400, Math.min(2400, Math.round(raw.delta_x)));
    }
    if (typeof raw.delta_y === "number" && Number.isFinite(raw.delta_y)) {
      out.delta_y = Math.max(-2400, Math.min(2400, Math.round(raw.delta_y)));
    }
    if (typeof raw.key === "string" && raw.key.length <= 64) {
      out.key = raw.key;
    }
    if (typeof raw.code === "string" && raw.code.length <= 64) {
      out.code = raw.code;
    }
    if (typeof raw.state === "string" && raw.state.length <= 16) {
      out.state = raw.state.trim().toLowerCase();
    }
    if (typeof raw.ctrl === "boolean") out.ctrl = raw.ctrl;
    if (typeof raw.alt === "boolean") out.alt = raw.alt;
    if (typeof raw.shift === "boolean") out.shift = raw.shift;
    if (typeof raw.meta === "boolean") out.meta = raw.meta;
    if (typeof raw.text === "string") {
      if (raw.text.length > 2048)
        throw new RemoteStoreError("invalid_desktop_input");
      out.text = raw.text;
    }
    return out;
  }
  if (action === "clipboard_set") {
    const text = typeof raw.text === "string" ? raw.text : "";
    if (text.length > 16_384)
      throw new RemoteStoreError("invalid_desktop_input");
    out.text = text;
    return out;
  }
  return out;
}

export type InvokeRunnerRpc = (
  owner: string,
  runner: string,
  action: string,
  params: Record<string, unknown>,
  timeoutMs?: number,
) => Promise<
  | { ok: true; data: Record<string, unknown> }
  | { ok: false; status: number; error: string; message: string }
>;

export interface RegisterRemoteHostRpcRoutesOptions<C extends HostRpcConn> {
  app: FastifyInstance;
  connections: Map<string, C>;
  broker: PendingHostRpcBroker;
  resolveActor: (
    request: FastifyRequest,
  ) => Promise<{ owner: string; role: RemoteActorRole }>;
  requireDevice: (owner: string, runner: string) => Promise<RegisteredDevice>;
  transmit: (conn: C, frame: Record<string, unknown>) => void;
  now?: () => Date;
}

export function registerRemoteHostRpcRoutes<C extends HostRpcConn>(
  opts: RegisterRemoteHostRpcRoutesOptions<C>,
): InvokeRunnerRpc {
  const { app, connections, broker, resolveActor, requireDevice, transmit } =
    opts;
  const nowMs = (): number => (opts.now ? opts.now().getTime() : Date.now());
  const systemCache = new Map<
    string,
    { at: number; system: Record<string, unknown>; pushed?: boolean }
  >();

  const invokeRunnerRpc: InvokeRunnerRpc = async (
    owner,
    runner,
    action,
    params,
    timeoutMs = HOST_RPC_TIMEOUT_MS,
  ) => {
    const conn = connections.get(runner);
    if (!conn || conn.owner !== owner || conn.socket.readyState !== 1) {
      return {
        ok: false,
        status: 503,
        error: "runner_offline",
        message: "Target workstation runner is offline.",
      };
    }
    if (!conn.supportsHostRpc) {
      return {
        ok: false,
        status: 501,
        error: "host_rpc_unsupported",
        message:
          "Target runner does not support host_rpc yet; upgrade osmat-runner to enable hardware telemetry and zero-config remote control.",
      };
    }
    const requestId = `hrpc_${randomUUID().replace(/-/g, "").slice(0, 16)}`;
    const waitPromise = broker.register(
      requestId,
      owner,
      runner,
      conn.generation,
      timeoutMs,
    );
    try {
      transmit(conn, {
        type: "host_rpc",
        request_id: requestId,
        action,
        params,
      });
    } catch (err) {
      broker.cancel(requestId);
      const code =
        err instanceof RemoteStoreError ? err.code : "runner_backpressure";
      return {
        ok: false,
        status: 503,
        error: code,
        message: "Runner channel is busy; please retry.",
      };
    }
    try {
      const res = await waitPromise;
      if (!res.ok) {
        return {
          ok: false,
          status: res.error === "unsupported_platform" ? 501 : 502,
          error: res.error || "host_rpc_failed",
          message: res.error || "Runner host RPC failed.",
        };
      }
      return { ok: true, data: res.data ?? {} };
    } catch (err) {
      const code =
        err instanceof RemoteStoreError ? err.code : "host_rpc_timeout";
      return {
        ok: false,
        status: code === "runner_offline" ? 503 : 504,
        error: code,
        message:
          code === "runner_offline"
            ? "Runner disconnected during host RPC."
            : "Timed out waiting for workstation response.",
      };
    }
  };

  app.get<{ Params: { runner: string }; Querystring: { force?: string } }>(
    "/v3/remote/runners/:runner/system",
    async (request, reply) => {
      const { owner } = await resolveActor(request);
      const { runner } = request.params;
      await requireDevice(owner, runner);
      const force =
        request.query?.force === "1" || request.query?.force === "true";
      const cacheKey = `${owner}::${runner}`;
      const hit = systemCache.get(cacheKey);
      if (
        hit &&
        !force &&
        !hit.pushed &&
        nowMs() - hit.at < SYSTEM_CACHE_TTL_MS
      ) {
        return reply.send({ ok: true, system: hit.system });
      }

      const rpc = await invokeRunnerRpc(
        owner,
        runner,
        "system_status",
        { force },
        8_000,
      );
      if (rpc.ok) {
        const sys = asRecord(rpc.data.system ?? rpc.data);
        systemCache.set(cacheKey, { at: nowMs(), system: sys, pushed: false });
        return reply.send({ ok: true, system: sys });
      }
      if (hit && hit.pushed && nowMs() - hit.at < PUSHED_SYSTEM_TTL_MS) {
        return reply.send({ ok: true, system: hit.system });
      }
      return reply.status(rpc.status).send({
        ok: false,
        error: rpc.error,
        message: rpc.message,
      });
    },
  );

  app.post<{ Params: { runner: string } }>(
    "/v3/remote/runners/:runner/system",
    async (request, reply) => {
      const { owner, role } = await resolveActor(request);
      if (role !== "owner" && role !== "admin") {
        throw new RemoteStoreError("workspace_permission_denied");
      }
      const { runner } = request.params;
      await requireDevice(owner, runner);
      const body = asRecord(request.body);
      const sys = asRecord(body.system ?? body);
      if (!sys.cpu || typeof sys.cpu !== "object") {
        return reply.status(400).send({
          ok: false,
          error: "invalid_system_snapshot",
          message: "system snapshot requires cpu metrics.",
        });
      }
      systemCache.set(`${owner}::${runner}`, {
        at: nowMs(),
        system: { ...sys, ok: true },
        pushed: true,
      });
      return reply.send({ ok: true });
    },
  );

  app.post<{ Params: { runner: string } }>(
    "/v3/remote/runners/:runner/fs/workspace",
    { bodyLimit: 8192 },
    async (request, reply) => {
      const { owner, role } = await resolveActor(request);
      if (role !== "owner" && role !== "admin") {
        throw new RemoteStoreError("workspace_permission_denied");
      }
      const { runner } = request.params;
      await requireDevice(owner, runner);
      const { hub_session_id, path, action } = asRecord(request.body);
      if (
        typeof hub_session_id !== "string" ||
        !hub_session_id ||
        hub_session_id.length > 256 ||
        typeof path !== "string" ||
        path.length > 1024 ||
        (action !== "list" && action !== "read")
      ) {
        return reply.status(400).send({ ok: false, error: "invalid_body" });
      }
      const rpc = await invokeRunnerRpc(owner, runner, "workspace_files", {
        hub_session_id,
        path,
        action,
      });
      if (!rpc.ok) {
        const status = WORKSPACE_ERROR_STATUS.get(rpc.error) ?? rpc.status;
        return reply.status(status).send({ ok: false, error: rpc.error });
      }
      if (action === "list" && Array.isArray(rpc.data.entries)) {
        for (const item of rpc.data.entries) {
          const entry = asRecord(item);
          const name = entry.name;
          if (
            typeof name !== "string" ||
            !name ||
            name.startsWith(".") ||
            /[\\/:]/.test(name)
          ) {
            return reply
              .status(502)
              .send({ ok: false, error: "invalid_workspace_entry" });
          }
          entry.path = path ? `${path}/${name}` : name;
        }
      }
      return reply.send({ ok: true, ...rpc.data });
    },
  );

  app.post<{ Params: { runner: string } }>(
    "/v3/remote/runners/:runner/desktop",
    { bodyLimit: 1024 * 1024 },
    async (request, reply) => {
      const { owner, role } = await resolveActor(request);
      if (role !== "owner" && role !== "admin") {
        throw new RemoteStoreError("workspace_permission_denied");
      }
      const { runner } = request.params;
      await requireDevice(owner, runner);
      const body = asRecord(request.body);
      const action =
        typeof body.action === "string" ? body.action.trim().toLowerCase() : "";
      if (!ALLOWED_DESKTOP_ACTIONS.has(action)) {
        return reply.status(400).send({
          ok: false,
          error: "unsupported_desktop_action",
          message: `Unsupported desktop action: ${action}`,
        });
      }
      const params = sanitizeDesktopParams(action, body);
      const timeoutMs = action === "capture" ? 10_000 : 8_000;
      const rpc = await invokeRunnerRpc(
        owner,
        runner,
        `desktop_${action}`,
        params,
        timeoutMs,
      );
      if (!rpc.ok) {
        return reply.status(rpc.status).send({
          ok: false,
          error: rpc.error,
          message: rpc.message,
        });
      }
      return reply.send({ ok: true, ...rpc.data });
    },
  );
  return invokeRunnerRpc;
}
