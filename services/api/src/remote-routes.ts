import { randomBytes } from "node:crypto";
import { parseRemoteCommand } from "@agent-pulse/contracts";
import type { FastifyInstance, FastifyRequest } from "fastify";
import type { WebSocket } from "ws";
import type { OwnerAuthenticator } from "./auth.js";
import type { AccountStore } from "./accounts.js";
import { RemoteAuthCache } from "./remote-auth-cache.js";
import { RunnerPresence } from "./presence.js";
import type { GatewayStore, RegisteredDevice } from "./store.js";
import {
  PendingFsCommandBroker,
  dispatchFsResultFrame,
  registerRemoteFsRoutes,
} from "./remote-fs.js";
import {
  PendingInsightsCommandBroker,
  dispatchInsightsResultFrame,
  registerRemoteInsightsRoutes,
} from "./remote-insights.js";
import {
  PendingPluginCommandBroker,
  parsePluginStateFrame,
  registerRemotePluginRoutes,
} from "./remote-plugins.js";
import { enforceMemberCommandPolicy } from "./remote-member-policy.js";
import { registerRemoteQueryRoutes } from "./remote-query-routes.js";
import { RemoteFcmDispatcher } from "./remote-fcm.js";
import { registerRemoteFcmRoutes } from "./remote-fcm-routes.js";
import { RemoteContentStore, RemoteStoreError } from "./remote-store.js";
import {
  createRemoteErrorHandler,
  pumpRemoteCommands,
  registerRemoteStreamEndpoint,
  verifyRunnerHandshake,
} from "./remote-stream-helpers.js";

const MAX_WS_CONNECTIONS = 256;
const MAX_UNAUTH_WS_CONNECTIONS = 64;
const MAX_UNAUTH_WS_PER_IP = 8;

interface Connection {
  socket: WebSocket;
  owner: string;
  runner: string;
  generation: string;
  offered: number;
  receiptReplay?: { offered: number; through: number };
  lastSeen: number;
  verifiedAt: number;
  supportsPlugins?: boolean;
  supportsPluginsV2?: boolean;
  supportsCodexSessionControl?: boolean;
  supportsUniversalPreview?: boolean;
  supportsRemoteFs?: boolean;
  supportsSessionRelease?: boolean;
  supportsRunnerInsights?: boolean;
  supportsConnectInitialPrompt?: boolean;
}

export interface RemoteControlHooks {
  revokeRunner: (runner: string, expectedOwner?: string) => void;
  invalidateStreamAuth: () => void;
  invalidateSessionCache?: () => void;
  invalidateDevices?: (owner?: string, runner?: string) => void;
}

export interface RemoteRouteOptions {
  isBackpressured?: (socket: WebSocket) => boolean;
  /** Account store used to resolve a browser session cookie to its owner. */
  accounts?: AccountStore | undefined;
  /** Clock injection point for the session-expiry check. */
  now?: (() => Date) | undefined;
  /** Live stream presence, shared with the device list. */
  presence?: RunnerPresence | undefined;
  /** Grace window before a dropped WebSocket flips runner presence offline. */
  offlineGraceMs?: number | undefined;
  /** Minimum interval between DB device-revocation re-checks on an active WebSocket. */
  deviceRevalidateMs?: number | undefined;
  /** Minimum interval between DB cookie re-checks when pumping SSE frames. */
  streamAuthRevalidateMs?: number | undefined;
  /** Whether secure `__Host-` session cookies are strictly required. */
  secureCookies?: boolean | undefined;
  /** Optional FCM dispatcher for zero-persistent-notification mobile pushes. */
  fcmDispatcher?: RemoteFcmDispatcher | undefined;
  /** Receives hooks so revocation routes can evict live sockets/caches immediately. */
  onControlHooks?: ((hooks: RemoteControlHooks) => void) | undefined;
}

export function registerRemoteRoutes(
  app: FastifyInstance,
  devices: GatewayStore,
  auth: OwnerAuthenticator,
  content: RemoteContentStore,
  options: RemoteRouteOptions = {},
): void {
  const connections = new Map<string, Connection>();
  const pluginBroker = new PendingPluginCommandBroker();
  const fsBroker = new PendingFsCommandBroker();
  const insightsBroker = new PendingInsightsCommandBroker();
  const streams = new Set<(destroySocket?: boolean) => void>();
  const ownerStreams = new Map<
    string,
    Set<(destroySocket?: boolean) => void>
  >();
  const streamRevalidators = new Set<() => void>();
  const sockets = new Set<WebSocket>();
  const unauthSockets = new Set<WebSocket>();
  const unauthByIp = new Map<string, number>();
  const releaseUnauth = (socket: WebSocket, ip: string): void => {
    if (!unauthSockets.delete(socket)) return;
    const count = unauthByIp.get(ip) ?? 0;
    if (count <= 1) {
      unauthByIp.delete(ip);
    } else {
      unauthByIp.set(ip, count - 1);
    }
  };
  const now = options.now ?? (() => new Date());
  const presence = options.presence ?? new RunnerPresence();
  const isOnline = (runner: string): boolean => presence.isOnline(runner);
  const deviceRevalidateMs = options.deviceRevalidateMs ?? 0;
  const streamAuthRevalidateMs = options.streamAuthRevalidateMs ?? 0;
  const authCache = new RemoteAuthCache(
    options.accounts,
    devices,
    auth,
    now,
    options.secureCookies ?? false,
    streamAuthRevalidateMs,
    deviceRevalidateMs,
  );
  const insightsCache = content.insightsCache();
  const fcm =
    options.fcmDispatcher ?? new RemoteFcmDispatcher(content.fcmTokens(), null);
  let authEpoch = 0;
  options.onControlHooks?.({
    revokeRunner(runner: string, expectedOwner?: string): void {
      const conn = connections.get(runner);
      if (expectedOwner) {
        if (conn && conn.owner !== expectedOwner) return;
        if (!conn) {
          const recordedOwner = content.runnerOwner(runner);
          if (recordedOwner && recordedOwner !== expectedOwner) return;
        }
      }
      authCache.invalidateDevice(runner, conn?.owner ?? expectedOwner);
      pluginBroker.rejectForRunner(runner, "runner_offline");
      fsBroker.rejectForRunner(runner, "runner_offline");
      insightsBroker.rejectForRunner(runner, "runner_offline");
      content.deleteRunnerPlugins(runner, expectedOwner);
      insightsCache.deleteForRunner(runner, expectedOwner);
      if (conn) {
        conn.verifiedAt = 0;
        conn.socket.close(1008, "device_revoked");
        connections.delete(runner);
      }
      presence.markOffline(runner, conn?.owner ?? expectedOwner);
    },
    invalidateStreamAuth(): void {
      authCache.invalidateSessions();
      authEpoch += 1;
      for (const revalidate of [...streamRevalidators]) {
        revalidate();
      }
    },
    invalidateSessionCache: () => authCache.invalidateSessions(),
    invalidateDevices(owner?: string, runner?: string): void {
      if (runner !== undefined) authCache.invalidateDevice(runner, owner);
      else authCache.invalidateOwnerDevices(owner);
    },
  });
  const resolveActor = (request: FastifyRequest) =>
    authCache.resolveActor(request);
  const resolveOwner = async (request: FastifyRequest): Promise<string> =>
    (await resolveActor(request)).owner;
  const requireDevice = async (
    owner: string,
    runner: string,
  ): Promise<RegisteredDevice> => {
    const device = await authCache.getRegisteredDevice(runner);
    if (!device || device.owner_id !== owner || device.revoked_at)
      throw new RemoteStoreError("device_not_found");
    return device;
  };
  const listOwnerDevices = (owner: string) => authCache.listDevices(owner);
  const assertCurrentConnection = (connection: Connection): void => {
    if (connections.get(connection.runner) !== connection)
      throw new RemoteStoreError("stale_connection");
  };
  const transmit = (connection: Connection, value: unknown): void => {
    if (
      connection.socket.readyState !== 1 ||
      (options.isBackpressured?.(connection.socket) ??
        connection.socket.bufferedAmount > 1024 * 1024)
    )
      throw new RemoteStoreError("runner_backpressure");
    connection.socket.send(JSON.stringify(value));
  };
  const pump = (connection: Connection): void =>
    pumpRemoteCommands(content, connection, (frame) =>
      transmit(connection, frame),
    );
  app.setErrorHandler(createRemoteErrorHandler(app));
  app.get("/v3/remote/ws", { websocket: true }, (socket, request) => {
    const clientIp = request.ip || "unknown";
    const ipUnauthCount = unauthByIp.get(clientIp) ?? 0;
    if (
      sockets.size >= MAX_WS_CONNECTIONS ||
      unauthSockets.size >= MAX_UNAUTH_WS_CONNECTIONS ||
      ipUnauthCount >= MAX_UNAUTH_WS_PER_IP
    ) {
      app.log.warn(
        { clientIp, sockets: sockets.size, unauth: unauthSockets.size },
        "remote_ws_rejected_too_many_connections",
      );
      socket.close(1013, "too_many_connections");
      const rejectTimer = setTimeout(() => socket.terminate?.(), 1_000);
      rejectTimer.unref?.();
      socket.once("close", () => clearTimeout(rejectTimer));
      return;
    }
    (
      socket as unknown as { _socket?: { setNoDelay?: (v: boolean) => void } }
    )._socket?.setNoDelay?.(true);
    sockets.add(socket);
    unauthSockets.add(socket);
    unauthByIp.set(clientIp, ipUnauthCount + 1);
    const nonce = randomBytes(32).toString("hex");
    let connection: Connection | undefined;
    let closing = false;
    let terminateTimer: ReturnType<typeof setTimeout> | undefined;
    const scheduleForceTerminate = (): void => {
      if (terminateTimer !== undefined) return;
      terminateTimer = setTimeout(() => {
        socket.terminate?.();
      }, 1_000);
      terminateTimer.unref?.();
    };
    let chain = Promise.resolve();
    let queued = 0;
    let queuedBytes = 0;
    socket.send(JSON.stringify({ type: "challenge", version: 3, nonce }));
    const timeout = setTimeout(() => {
      closing = true;
      app.log.warn({ clientIp }, "remote_ws_handshake_timeout");
      socket.close(1008, "handshake_timeout");
      scheduleForceTerminate();
    }, 10_000);
    timeout.unref?.();
    socket.on("pong", () => {
      if (connection) connection.lastSeen = Date.now();
    });
    socket.on("message", (data) => {
      if (closing) return;
      const bytes = Buffer.isBuffer(data)
        ? data.byteLength
        : Array.isArray(data)
          ? data.reduce((sum, part) => sum + part.byteLength, 0)
          : Buffer.byteLength(String(data));
      if (
        queued + 1 > 128 ||
        queuedBytes + bytes > 16 * 1024 * 1024 ||
        bytes > (connection ? 4 * 1024 * 1024 : 16 * 1024)
      ) {
        closing = true;
        app.log.warn(
          {
            runner: connection?.runner ?? "unauthenticated",
            clientIp,
            bytes,
            queued,
            queuedBytes,
          },
          "remote_ws_frame_too_large",
        );
        socket.close(1009, "frame_too_large");
        scheduleForceTerminate();
        return;
      }
      const serialized = data.toString("utf8");
      queued += 1;
      queuedBytes += bytes;
      chain = chain
        .then(async () => {
          if (closing) return;
          const frame = JSON.parse(serialized) as Record<string, unknown>;
          if (!connection) {
            const handshake = await verifyRunnerHandshake(
              devices,
              frame,
              nonce,
            );
            if (closing) return;
            const device = handshake.device;
            content.register(device.owner_id, device.device_id);
            // A restarted Host publishes a new generation, and a command is
            // addressed to exactly one generation. Commands still waiting for
            // the previous one can never be applied, so they are dropped here
            // instead of being re-delivered on every reconnect.
            content.supersedeStaleCommands(
              device.device_id,
              handshake.hostGeneration,
            );
            const marks = content.watermarks(device.device_id);
            let received = handshake.receivedCommandSeq;
            if (!Number.isSafeInteger(received) || received < 0) {
              throw new RemoteStoreError("command_journal_mismatch");
            }
            if (received > marks.command_seq) {
              received = marks.command_seq;
            }
            if (received < marks.command_ack) {
              content.acknowledgeCommands(device.device_id, received, true);
            }
            const previous = connections.get(device.device_id);
            if (previous) {
              pluginBroker.rejectForRunner(device.device_id, "runner_offline");
              fsBroker.rejectForRunner(device.device_id, "runner_offline");
              insightsBroker.rejectForRunner(
                device.device_id,
                "runner_offline",
              );
              previous.socket.close(1000, "connection_replaced");
            }
            const caps = Array.isArray(frame.capabilities)
              ? frame.capabilities
              : [];
            const supportsPlugins =
              caps.includes("plugins") || frame.plugins === true;
            const supportsPluginsV2 = caps.includes("plugins_v2");
            const supportsReceiptReplay = caps.includes("receipt_replay");
            const nextConnection: Connection = {
              socket,
              owner: device.owner_id,
              runner: device.device_id,
              generation: handshake.hostGeneration,
              offered: received,
              ...(supportsReceiptReplay && received > 0
                ? { receiptReplay: { offered: 0, through: received } }
                : {}),
              lastSeen: Date.now(),
              verifiedAt: Date.now(),
              supportsPlugins,
              supportsPluginsV2,
              supportsCodexSessionControl: caps.includes(
                "codex_session_control",
              ),
              supportsUniversalPreview: caps.includes("universal_preview"),
              supportsRemoteFs: caps.includes("remote_fs"),
              supportsSessionRelease: caps.includes("session_release"),
              supportsRunnerInsights: caps.includes("runner_insights"),
              supportsConnectInitialPrompt: caps.includes(
                "connect_initial_prompt",
              ),
            };
            connection = nextConnection;
            releaseUnauth(socket, clientIp);
            connections.set(nextConnection.runner, nextConnection);
            presence.markOnline(nextConnection.runner, nextConnection.owner);
            clearTimeout(timeout);
            app.log.info(
              {
                runner: nextConnection.runner,
                generation: nextConnection.generation,
                receivedSeq: marks.received,
                commandSeq: marks.command_seq,
              },
              "remote_ws_connected",
            );
            transmit(nextConnection, {
              type: "hello_ack",
              version: 3,
              received_seq: marks.received,
              // The highest command this journal still holds. A Runner that has
              // applied more than this is remembering a journal that no longer
              // exists, so it has to pull its own watermark back instead of
              // rejecting every replayed command as already-seen.
              command_seq: marks.command_seq,
              ...(supportsReceiptReplay ? { receipt_replay: true } : {}),
            });
            pump(nextConnection);
            return;
          }
          assertCurrentConnection(connection);
          const frameNow = Date.now();
          if (
            deviceRevalidateMs <= 0 ||
            frameNow - connection.verifiedAt >= deviceRevalidateMs
          ) {
            await requireDevice(connection.owner, connection.runner);
            if (closing) return;
            assertCurrentConnection(connection);
            connection.verifiedAt = Date.now();
          }
          connection.lastSeen = frameNow;
          if (frame.type === "data") {
            if (
              typeof frame.payload !== "object" ||
              frame.payload === null ||
              Array.isArray(frame.payload)
            )
              throw new RemoteStoreError("invalid_payload");
            const prevSeq = content.watermarks(connection.runner).received;
            const framePayload = frame.payload as Record<string, unknown>;
            let ackSeq: number;
            try {
              ackSeq = content.receive(
                connection.owner,
                connection.runner,
                Number(frame.seq),
                framePayload,
                connection.generation,
              );
            } catch (err) {
              if (
                err instanceof RemoteStoreError &&
                err.code === "sequence_pruned"
              ) {
                ackSeq = content.watermarks(connection.runner).received;
              } else {
                throw err;
              }
            }
            transmit(connection, { type: "ack", seq: ackSeq });
            if (ackSeq > prevSeq) {
              const fcmOwner = connection.owner;
              const fcmRunner = connection.runner;
              void fcm
                .onRunnerFrame(fcmOwner, fcmRunner, framePayload, (hubId) => {
                  const s = content.session(fcmOwner, fcmRunner, hubId);
                  return s?.workspace_path?.split(/[\\/]/u).pop() || undefined;
                })
                .catch(() => {});
            }
          } else if (frame.type === "command_ack") {
            const seq = Number(frame.seq);
            if (seq > connection.offered)
              throw new RemoteStoreError("invalid_command_ack");
            content.acknowledgeCommands(connection.runner, seq);
            pump(connection);
          } else if (frame.type === "plugin_state") {
            const state = parsePluginStateFrame(frame, connection.runner);
            content.saveRunnerPlugins(
              connection.owner,
              connection.runner,
              state.registry_url,
              state.plugins,
            );
            pluginBroker.resolve(connection.runner, state);
          } else if (frame.type === "fs_result") {
            dispatchFsResultFrame(
              fsBroker,
              connection.owner,
              connection.runner,
              connection.generation,
              frame,
            );
          } else if (frame.type === "insights_result") {
            dispatchInsightsResultFrame(
              insightsBroker,
              connection.owner,
              connection.runner,
              connection.generation,
              frame,
            );
          } else if (frame.type === "heartbeat") {
            transmit(connection, { type: "heartbeat_ack" });
            pump(connection);
          } else throw new RemoteStoreError("invalid_frame");
        })
        .catch((error: unknown) => {
          if (closing) return;
          closing = true;
          if (connection && connections.get(connection.runner) === connection) {
            const disconnectedOwner = connection.owner;
            connections.delete(connection.runner);
            pluginBroker.rejectForRunner(connection.runner, "runner_offline");
            fsBroker.rejectForRunner(connection.runner, "runner_offline");
            insightsBroker.rejectForRunner(connection.runner, "runner_offline");
            presence.scheduleOffline(
              connection.runner,
              options?.offlineGraceMs ?? 0,
              () => content.notify(disconnectedOwner),
              disconnectedOwner,
            );
          }
          const code =
            error instanceof RemoteStoreError
              ? error.code
              : "invalid_remote_frame";
          app.log.warn(
            {
              runner: connection?.runner ?? "unauthenticated",
              clientIp,
              code,
            },
            "remote_ws_error_close",
          );
          if (socket.readyState === 1)
            socket.send(JSON.stringify({ type: "error", code }));
          socket.close(1008, code);
          if (!connection) scheduleForceTerminate();
        })
        .finally(() => {
          queued--;
          queuedBytes -= bytes;
        });
    });
    socket.on("close", (closeCode, closeReason) => {
      closing = true;
      clearTimeout(timeout);
      if (terminateTimer !== undefined) clearTimeout(terminateTimer);
      releaseUnauth(socket, clientIp);
      sockets.delete(socket);
      if (connection) {
        app.log.info(
          {
            runner: connection.runner,
            closeCode,
            closeReason: closeReason?.toString("utf8").slice(0, 128) ?? "",
          },
          "remote_ws_closed",
        );
      }
      // A replaced socket closes after its successor is already registered;
      // only the current connection may clear presence.
      if (connection && connections.get(connection.runner) === connection) {
        const disconnectedOwner = connection.owner;
        connections.delete(connection.runner);
        pluginBroker.rejectForRunner(connection.runner, "runner_offline");
        fsBroker.rejectForRunner(connection.runner, "runner_offline");
        insightsBroker.rejectForRunner(connection.runner, "runner_offline");
        presence.scheduleOffline(
          connection.runner,
          options?.offlineGraceMs ?? 0,
          () => content.notify(disconnectedOwner),
          disconnectedOwner,
        );
      }
    });
  });
  const watchdog = setInterval(() => {
    const nowMs = Date.now();
    for (const connection of connections.values()) {
      const idleMs = nowMs - connection.lastSeen;
      if (idleMs > 60_000) {
        app.log.warn(
          { runner: connection.runner, idleMs },
          "remote_ws_heartbeat_timeout",
        );
        connection.socket.terminate?.();
        connection.socket.close(1001, "heartbeat_timeout");
      } else if (idleMs > 30_000) {
        try {
          connection.socket.ping?.();
        } catch {
          // ignore send errors on closing sockets
        }
      }
    }
  }, 10_000);
  watchdog.unref();

  registerRemotePluginRoutes({
    app,
    connections,
    pluginBroker,
    listRunnerPlugins: (owner, runner) =>
      content.listRunnerPlugins(owner, runner),
    listActiveRunners: async (owner) =>
      new Set(
        (await listOwnerDevices(owner))
          .filter((d) => !d.revoked)
          .map((d) => d.device_id),
      ),
    resolveOwner,
    resolveActor,
    requireDevice,
    transmit,
  });

  registerRemoteFsRoutes({
    app,
    connections,
    fsBroker,
    resolveActor,
    requireDevice,
    registerAuthorizedWorkspace: (
      owner,
      runner,
      generation,
      workspaceId,
      label,
    ) =>
      content.registerAuthorizedWorkspace(
        owner,
        runner,
        generation,
        workspaceId,
        label,
      ),
    transmit,
  });

  registerRemoteInsightsRoutes({
    listDevices: listOwnerDevices,
    insightsCache,
    app,
    devices,
    connections,
    insightsBroker,
    isOnline,
    resolveActor,
    requireDevice,
    getRunnerDeviceName: (o, r) => content.runnerDeviceName(o, r),
    saveInsightCache: (...args) => insightsCache.save(...args),
    getInsightCache: (...args) => insightsCache.get(...args),
    transmit,
    ...(options.now ? { now: options.now } : {}),
  });

  registerRemoteQueryRoutes({
    app,
    devices,
    listDevices: listOwnerDevices,
    content,
    connections,
    presence,
    pluginBroker,
    fsBroker,
    insightsBroker,
    isOnline,
    resolveOwner,
    requireDevice,
  });
  app.post<{ Params: { runner: string } }>(
    "/v3/remote/runners/:runner/commands",
    { bodyLimit: 10 * 1024 * 1024 },
    async (request, reply) => {
      const { owner, role } = await resolveActor(request);
      const { runner } = request.params;
      await requireDevice(owner, runner);
      const parsedCommand = parseRemoteCommand(request.body);
      const command = enforceMemberCommandPolicy(
        role,
        owner,
        runner,
        parsedCommand,
        (o, r, hub, providerSessionId) =>
          content.isPrivilegedSession(o, r, hub, providerSessionId),
      );
      const conn = connections.get(runner);
      const onlineConn =
        conn && conn.owner === owner && conn.socket.readyState === 1
          ? conn
          : undefined;
      const existing = content.existingCommandInfo(owner, runner, command);
      if (existing !== undefined) {
        if (!existing.receipted && onlineConn) {
          if (command.host_generation !== onlineConn.generation) {
            throw new RemoteStoreError("host_generation_mismatch");
          }
          try {
            pump(onlineConn);
          } catch (error) {
            if (
              !(error instanceof RemoteStoreError) ||
              error.code !== "runner_backpressure"
            ) {
              throw error;
            }
          }
        }
        return reply.status(202).send({
          status: "queued",
          seq: existing.seq,
          client_cmd_id: command.client_cmd_id,
        });
      }
      if (!onlineConn) throw new RemoteStoreError("runner_offline");
      if (command.host_generation !== onlineConn.generation)
        throw new RemoteStoreError("host_generation_mismatch");
      const action = command.command;
      const needsCodexControl =
        (action.action === "send_prompt" &&
          action.acquire_control !== undefined) ||
        (action.action === "connect" && action.mode === "take_control");
      const needsReleaseControl = action.action === "release_control";
      const needsDetachSession = action.action === "detach_session";
      const isCodexUuid =
        action.action === "connect" &&
        typeof action.provider_session_id === "string" &&
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu.test(
          action.provider_session_id,
        );
      const needsCodexPreview =
        action.action === "connect" && action.mode === "preview" && isCodexUuid;
      const needsUniversalPreview =
        action.action === "connect" &&
        action.mode === "preview" &&
        !isCodexUuid;
      const needsConnectInitialPrompt =
        action.action === "connect" && action.initial_prompt !== undefined;
      if (
        (needsCodexControl && !onlineConn.supportsCodexSessionControl) ||
        (needsReleaseControl &&
          !onlineConn.supportsSessionRelease &&
          !onlineConn.supportsCodexSessionControl) ||
        (needsDetachSession && !onlineConn.supportsSessionRelease) ||
        (needsCodexPreview &&
          !onlineConn.supportsUniversalPreview &&
          !onlineConn.supportsCodexSessionControl) ||
        (needsUniversalPreview && !onlineConn.supportsUniversalPreview) ||
        (needsConnectInitialPrompt && !onlineConn.supportsConnectInitialPrompt)
      ) {
        throw new RemoteStoreError("runner_upgrade_required");
      }
      if (command.command.action === "connect") {
        const workspaceStatus = content.workspaceStatus(
          owner,
          runner,
          onlineConn.generation,
          command.command.workspace_path,
        );
        if (workspaceStatus !== "ready")
          throw new RemoteStoreError(workspaceStatus);
      } else {
        const binding = content.session(owner, runner, command.hub_session_id);
        if (!binding) throw new RemoteStoreError("session_not_found");
        if (
          binding.host_generation !== onlineConn.generation ||
          command.host_generation !== onlineConn.generation ||
          (!binding.control_connected &&
            command.command.action !== "release_control" &&
            command.command.action !== "detach_session" &&
            !(
              command.command.action === "send_prompt" &&
              command.command.acquire_control
            ))
        )
          throw new RemoteStoreError("session_control_lost");
      }
      const queued = content.submit(owner, runner, command);
      try {
        const replayPending =
          onlineConn.receiptReplay &&
          onlineConn.receiptReplay.offered < onlineConn.receiptReplay.through;
        if (!replayPending && onlineConn.offered === queued.seq - 1) {
          transmit(onlineConn, { type: "command", seq: queued.seq, command });
          onlineConn.offered = queued.seq;
        } else {
          pump(onlineConn);
        }
      } catch (error) {
        if (
          !(error instanceof RemoteStoreError) ||
          error.code !== "runner_backpressure"
        )
          throw error;
      }
      return reply.status(202).send({
        status: "queued",
        seq: queued.seq,
        client_cmd_id: command.client_cmd_id,
      });
    },
  );
  registerRemoteFcmRoutes({
    app,
    tokenStore: content.fcmTokens(),
    dispatcher: fcm,
    resolveOwner,
  });
  registerRemoteStreamEndpoint(
    app,
    content,
    streams,
    ownerStreams,
    streamRevalidators,
    resolveOwner,
    () => authEpoch,
    streamAuthRevalidateMs,
    presence,
  );
  app.addHook("preClose", async () => {
    pluginBroker.rejectAll("runner_offline");
    fsBroker.rejectAll("runner_offline");
    insightsBroker.rejectAll("runner_offline");
    for (const close of [...streams]) close(true);
    for (const socket of [...sockets]) socket.terminate();
    app.server.closeIdleConnections?.();
  });
  app.addHook("onClose", async () => {
    clearInterval(watchdog);
    presence.close();
    for (const close of [...streams]) close(true);
    for (const socket of [...sockets]) socket.terminate();
    content.close();
  });
}
