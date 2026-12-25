import { randomBytes, randomUUID } from "node:crypto";
import type { FastifyInstance, FastifyRequest } from "fastify";
import type { WebSocket } from "ws";

import type { RemoteActorRole } from "./remote-cross-device-routes.js";
import {
  sanitizeDesktopParams,
  type HostRpcConn,
  type InvokeRunnerRpc,
} from "./remote-host-rpc.js";
import { RemoteStoreError } from "./remote-store.js";
import type { RegisteredDevice } from "./store.js";

/**
 * Pushed desktop video. The Runner dials a dedicated media WebSocket with a
 * one-time ticket so video never shares a connection with session events; the
 * viewer reads length-prefixed records from one long HTTP response.
 *
 * Record: `[u32be length][u8 kind][u32be seq][u64be capture_us][data]`.
 */
export const RECORD_HEADER_BYTES = 13;
export const RECORD_META = 0;
export const RECORD_KEY = 1;
export const RECORD_DELTA = 2;

const MEDIA_CONNECT_TIMEOUT_MS = 10_000;
const MEDIA_TICKET_TIMEOUT_MS = 5_000;
const MAX_PENDING_MEDIA = 32;
const MAX_RECORD_BYTES = 4 * 1024 * 1024;
const MAX_STREAMS_PER_RUNNER = 2;
const MAX_INPUTS_PER_POST = 64;
/** Queued viewer bytes above which deltas are dropped until the next keyframe. */
const VIEWER_HIGH_WATER_BYTES = 512 * 1024;
const KEEPALIVE_MS = 5_000;

export interface DesktopStreamConn extends HostRpcConn {
  supportsDesktopStream?: boolean;
}

interface DesktopStream {
  id: string;
  ticket: string;
  owner: string;
  runner: string;
  generation?: string;
  media?: WebSocket;
  onMedia: () => void;
  close: (code: string) => void;
}

export interface RegisterDesktopStreamOptions<C extends DesktopStreamConn> {
  app: FastifyInstance;
  connections: Map<string, C>;
  invokeRunnerRpc: InvokeRunnerRpc;
  resolveActor: (
    request: FastifyRequest,
  ) => Promise<{ owner: string; role: RemoteActorRole }>;
  requireDevice: (owner: string, runner: string) => Promise<RegisteredDevice>;
  revalidateMs?: number;
}

export function encodeMetaRecord(meta: Record<string, unknown>): Buffer {
  const body = Buffer.from(JSON.stringify(meta), "utf8");
  const payload = Buffer.alloc(RECORD_HEADER_BYTES + body.byteLength);
  payload[0] = RECORD_META;
  body.copy(payload, RECORD_HEADER_BYTES);
  return payload;
}

function withLength(payload: Buffer): Buffer {
  const out = Buffer.allocUnsafe(4 + payload.byteLength);
  out.writeUInt32BE(payload.byteLength, 0);
  payload.copy(out, 4);
  return out;
}

/**
 * A delta is only decodable after every record since the last keyframe, so once
 * one is dropped the gate stays shut until the next keyframe.
 */
export class KeyframeGate {
  private open = false;

  admit(kind: number, queuedBytes: number): "send" | "drop" | "resync" {
    if (kind === RECORD_META) return "send";
    if (kind === RECORD_KEY) {
      if (queuedBytes > VIEWER_HIGH_WATER_BYTES) {
        this.open = false;
        return "resync";
      }
      this.open = true;
      return "send";
    }
    if (!this.open) return "drop";
    if (queuedBytes <= VIEWER_HIGH_WATER_BYTES) return "send";
    this.open = false;
    return "resync";
  }
}

function boundedInt(
  raw: unknown,
  min: number,
  max: number,
): number | undefined {
  const value = typeof raw === "string" && raw ? Number(raw) : raw;
  return typeof value === "number" && Number.isFinite(value)
    ? Math.max(min, Math.min(max, Math.round(value)))
    : undefined;
}

function streamConfig(raw: Record<string, unknown>): Record<string, unknown> {
  const maxWidth = boundedInt(raw.max_width, 320, 3840);
  const fps = boundedInt(raw.fps, 5, 60);
  const hwnd = boundedInt(raw.hwnd, 0, Number.MAX_SAFE_INTEGER);
  return {
    ...(maxWidth !== undefined ? { max_width: maxWidth } : {}),
    ...(fps !== undefined ? { fps } : {}),
    ...(hwnd !== undefined ? { hwnd } : {}),
  };
}

/** Validates one viewer control post into the frame forwarded to the Runner. */
export function sanitizeStreamControl(raw: unknown): Record<string, unknown> {
  const body =
    typeof raw === "object" && raw !== null && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : {};
  const out: Record<string, unknown> = {};
  const ack = boundedInt(body.ack, 0, 0xffffffff);
  const travel = boundedInt(body.travel_ms, -3_600_000, 3_600_000);
  // The Runner paces itself on both; half an ack would stall the picture.
  if ((ack === undefined) !== (travel === undefined)) {
    throw new RemoteStoreError("invalid_desktop_ack");
  }
  if (ack !== undefined) Object.assign(out, { ack, travel_ms: travel });
  if (body.keyframe === true) out.keyframe = true;
  if (typeof body.config === "object" && body.config !== null) {
    out.config = streamConfig(body.config as Record<string, unknown>);
  }
  if (body.inputs !== undefined) {
    if (
      !Array.isArray(body.inputs) ||
      body.inputs.length > MAX_INPUTS_PER_POST
    ) {
      throw new RemoteStoreError("invalid_desktop_input");
    }
    out.inputs = body.inputs.map((input: unknown) => {
      if (typeof input !== "object" || input === null || Array.isArray(input)) {
        throw new RemoteStoreError("invalid_desktop_input");
      }
      const params = input as Record<string, unknown>;
      // The Runner answers an input that carries an id with its outcome.
      const id = boundedInt(params.id, 0, 0xffffffff);
      return {
        ...sanitizeDesktopParams("input", params),
        ...(id !== undefined ? { id } : {}),
      };
    });
  }
  return out;
}

export function registerRemoteDesktopStreamRoutes<C extends DesktopStreamConn>(
  opts: RegisterDesktopStreamOptions<C>,
): {
  /** `generation` spares streams that belong to that Runner instance. */
  closeForRunner: (runner: string, code: string, generation?: string) => void;
} {
  const { app, connections, invokeRunnerRpc, resolveActor, requireDevice } =
    opts;
  const streams = new Map<string, DesktopStream>();
  const pendingMedia = new Set<WebSocket>();
  const revalidateMs = opts.revalidateMs ?? 15_000;

  const requireOperator = async (request: FastifyRequest, runner: string) => {
    const { owner, role } = await resolveActor(request);
    if (role !== "owner" && role !== "admin") {
      throw new RemoteStoreError("workspace_permission_denied");
    }
    await requireDevice(owner, runner);
    return owner;
  };

  app.get("/v3/remote/media", { websocket: true }, (socket: WebSocket) => {
    // A Runner sends its ticket right away, so the longest silent socket yields.
    if (pendingMedia.size >= MAX_PENDING_MEDIA) {
      const [oldest] = pendingMedia;
      pendingMedia.delete(oldest!);
      oldest!.terminate();
    }
    pendingMedia.add(socket);
    const settle = (): void => {
      pendingMedia.delete(socket);
      clearTimeout(timer);
    };
    const timer = setTimeout(() => {
      socket.close(1008, "media_ticket_timeout");
    }, MEDIA_TICKET_TIMEOUT_MS);
    timer.unref?.();
    socket.once("close", settle);
    // The ticket travels as the first frame because the web front replaces
    // `Authorization` on everything it proxies.
    socket.once("message", (data, isBinary) => {
      settle();
      const ticket = isBinary ? "" : data.toString();
      const stream = [...streams.values()].find(
        (item) => !item.media && item.ticket === ticket,
      );
      if (!stream) {
        socket.close(1008, "invalid_media_ticket");
        return;
      }
      (
        socket as unknown as {
          _socket?: { setNoDelay?: (v: boolean) => void };
        }
      )._socket?.setNoDelay?.(true);
      stream.ticket = "";
      stream.media = socket;
      stream.onMedia();
    });
  });

  app.get<{
    Params: { runner: string };
    Querystring: Record<string, string>;
  }>(
    "/v3/remote/runners/:runner/desktop/stream",
    { config: { csrfProtected: true } },
    async (request, reply) => {
      const { runner } = request.params;
      // The web front can add its own bearer, which the CSRF guard lets through.
      const site = request.headers["sec-fetch-site"];
      if (site !== undefined && site !== "same-origin" && site !== "none") {
        throw new RemoteStoreError("workspace_permission_denied");
      }
      const owner = await requireOperator(request, runner);
      const conn = connections.get(runner);
      if (conn?.owner === owner && !conn.supportsDesktopStream) {
        return reply.status(501).send({
          ok: false,
          error: "desktop_stream_unsupported",
          message:
            "Upgrade the workstation runner to enable desktop streaming.",
        });
      }
      const active = [...streams.values()].filter(
        (item) => item.owner === owner && item.runner === runner,
      );
      if (active.length >= MAX_STREAMS_PER_RUNNER) {
        active[0]!.close("replaced");
      }

      const raw = reply.raw;
      const gate = new KeyframeGate();
      let closed: string | null = null;
      let connectTimer: ReturnType<typeof setTimeout> | undefined;
      let settled!: () => void;
      const ready = new Promise<void>((resolve) => (settled = resolve));
      let keepalive: ReturnType<typeof setInterval> | undefined;
      let revalidate: ReturnType<typeof setInterval> | undefined;
      const stream: DesktopStream = {
        id: `dst_${randomUUID().replace(/-/g, "")}`,
        ticket: randomBytes(32).toString("hex"),
        owner,
        runner,
        ...(conn ? { generation: conn.generation } : {}),
        onMedia: () => settled(),
        close: (code) => {
          if (closed !== null) return;
          closed = code;
          clearTimeout(connectTimer);
          clearInterval(keepalive);
          clearInterval(revalidate);
          streams.delete(stream.id);
          // `ws` throws on longer reasons, and a Runner error can be any length.
          stream.media?.close(
            1000,
            Buffer.byteLength(code) <= 123 ? code : "stream_closed",
          );
          settled();
          if (raw.headersSent && !raw.writableEnded) {
            raw.end(
              withLength(encodeMetaRecord({ type: "end", reason: code })),
            );
          }
        },
      };
      streams.set(stream.id, stream);
      raw.once("close", () => stream.close("viewer_closed"));
      raw.on("error", () => stream.close("viewer_closed"));
      connectTimer = setTimeout(
        () => stream.close("media_connect_timeout"),
        MEDIA_CONNECT_TIMEOUT_MS,
      );
      connectTimer.unref?.();

      const opened = await invokeRunnerRpc(
        owner,
        runner,
        "desktop_stream_open",
        {
          stream_id: stream.id,
          ticket: stream.ticket,
          ...streamConfig(request.query),
        },
        MEDIA_CONNECT_TIMEOUT_MS,
      );
      if (!opened.ok) {
        stream.close(opened.error);
        if (raw.destroyed) return reply;
        return reply.status(opened.status).send({
          ok: false,
          error: opened.error,
          message: opened.message,
        });
      }
      await ready;
      if (stream.media?.readyState !== 1) stream.close("runner_media_closed");
      // The stream may have ended between its media arriving and this reply.
      if (closed !== null || !stream.media) {
        if (raw.destroyed) return reply;
        return reply.status(504).send({
          ok: false,
          error: closed ?? "media_connect_timeout",
          message: "The workstation did not open its media channel.",
        });
      }
      clearTimeout(connectTimer);
      const media = stream.media;

      reply.hijack();
      for (const [name, value] of Object.entries(reply.getHeaders())) {
        if (value !== undefined) raw.setHeader(name, value);
      }
      raw.writeHead(200, {
        "Content-Type": "application/octet-stream",
        "Cache-Control": "no-store, no-transform",
        "X-Accel-Buffering": "no",
      });
      raw.socket?.setNoDelay(true);
      const write = (payload: Buffer): void => {
        raw.write(withLength(payload));
      };
      write(encodeMetaRecord({ type: "stream", stream_id: stream.id }));

      media.on("message", (data, isBinary) => {
        if (closed !== null) return;
        const payload = Buffer.isBuffer(data)
          ? data
          : Array.isArray(data)
            ? Buffer.concat(data)
            : Buffer.from(data);
        if (
          !isBinary ||
          payload.byteLength < RECORD_HEADER_BYTES ||
          payload.byteLength > MAX_RECORD_BYTES ||
          payload[0]! > RECORD_DELTA
        ) {
          stream.close("invalid_media_record");
          return;
        }
        const verdict = gate.admit(payload[0]!, raw.writableLength);
        if (verdict === "send") write(payload);
        else if (verdict === "resync" && media.readyState === 1) {
          media.send(JSON.stringify({ congested: true, keyframe: true }));
        }
      });
      media.on("error", () => stream.close("runner_media_closed"));
      media.on("close", () => stream.close("runner_media_closed"));
      media.send(JSON.stringify({ start: true }));

      keepalive = setInterval(() => {
        if (raw.writableLength === 0) write(encodeMetaRecord({ type: "ping" }));
        media.ping?.();
      }, KEEPALIVE_MS);
      keepalive.unref?.();
      revalidate = setInterval(() => {
        requireOperator(request, runner).then(
          (current) => {
            if (current !== owner) stream.close("access_revoked");
          },
          () => stream.close("access_revoked"),
        );
      }, revalidateMs);
      revalidate.unref?.();
      return reply;
    },
  );

  app.post<{ Params: { runner: string; stream: string } }>(
    "/v3/remote/runners/:runner/desktop/stream/:stream",
    { bodyLimit: 256 * 1024 },
    async (request, reply) => {
      const { runner } = request.params;
      const owner = await requireOperator(request, runner);
      const stream = streams.get(request.params.stream);
      if (
        !stream?.media ||
        stream.owner !== owner ||
        stream.runner !== runner ||
        stream.media.readyState !== 1
      ) {
        return reply
          .status(409)
          .send({ ok: false, error: "desktop_stream_closed" });
      }
      stream.media.send(JSON.stringify(sanitizeStreamControl(request.body)));
      return reply.send({ ok: true });
    },
  );

  app.addHook("preClose", async () => {
    for (const stream of [...streams.values()]) stream.close("server_closing");
  });

  return {
    closeForRunner: (runner, code, generation) => {
      for (const stream of [...streams.values()]) {
        if (
          stream.runner === runner &&
          (generation === undefined || stream.generation !== generation)
        ) {
          stream.close(code);
        }
      }
    },
  };
}
