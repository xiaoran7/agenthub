import type { FastifyInstance, FastifyRequest } from "fastify";
import type { WebSocket } from "ws";
import type { RunnerPresence } from "./presence.js";
import type { PendingFsCommandBroker } from "./remote-fs.js";
import type { PendingInsightsCommandBroker } from "./remote-insights.js";
import type { PendingPluginCommandBroker } from "./remote-plugins.js";
import { RemoteContentStore, RemoteStoreError } from "./remote-store.js";
import type { DeviceView, GatewayStore, RegisteredDevice } from "./store.js";

export interface QueryRouteConn {
  socket: WebSocket;
  owner: string;
  runner: string;
  generation: string;
  supportsCodexSessionControl?: boolean;
  supportsUniversalPreview?: boolean;
  supportsRemoteFs?: boolean;
  supportsSessionRelease?: boolean;
  supportsRunnerInsights?: boolean;
  supportsConnectInitialPrompt?: boolean;
}

export interface RemoteQueryRoutesDeps<C extends QueryRouteConn> {
  app: FastifyInstance;
  devices: GatewayStore;
  content: RemoteContentStore;
  connections: Map<string, C>;
  presence: RunnerPresence;
  pluginBroker: PendingPluginCommandBroker;
  fsBroker: PendingFsCommandBroker;
  insightsBroker: PendingInsightsCommandBroker;
  isOnline: (runner: string) => boolean;
  resolveOwner: (request: FastifyRequest) => Promise<string>;
  requireDevice: (owner: string, runner: string) => Promise<RegisteredDevice>;
  listDevices?: (owner: string) => Promise<DeviceView[]>;
}

function runnerCapabilityFlags(conn: QueryRouteConn | undefined): {
  codex_session_control?: true;
  universal_preview?: true;
  remote_fs?: true;
  session_release?: true;
  runner_insights?: true;
  connect_initial_prompt?: true;
} {
  return {
    ...(conn?.supportsCodexSessionControl
      ? { codex_session_control: true as const }
      : {}),
    ...(conn?.supportsUniversalPreview
      ? { universal_preview: true as const }
      : {}),
    ...(conn?.supportsRemoteFs ? { remote_fs: true as const } : {}),
    ...(conn?.supportsSessionRelease ? { session_release: true as const } : {}),
    ...(conn?.supportsRunnerInsights ? { runner_insights: true as const } : {}),
    ...(conn?.supportsConnectInitialPrompt
      ? { connect_initial_prompt: true as const }
      : {}),
  };
}

export function registerRemoteQueryRoutes<C extends QueryRouteConn>(
  deps: RemoteQueryRoutesDeps<C>,
): void {
  const {
    app,
    devices,
    content,
    connections,
    presence,
    pluginBroker,
    fsBroker,
    insightsBroker,
    isOnline,
    resolveOwner,
    requireDevice,
  } = deps;

  app.get("/v3/remote/sessions", async (request) => {
    const owner = await resolveOwner(request);
    const registeredDevices = await (deps.listDevices
      ? deps.listDevices(owner)
      : devices.listDevices(owner));
    for (const reg of registeredDevices) {
      if (!reg.revoked) {
        try {
          content.register(owner, reg.device_id);
        } catch {
          // Ignore runner_owner_conflict
        }
      }
    }
    const runners = content.thinRunners(owner);
    const allowed = new Set<string>();
    const registeredById = new Map(
      registeredDevices.map((d) => [d.device_id, d]),
    );
    const unknownRunnerIds = runners
      .map((r) => r.runner_id)
      .filter((id) => !registeredById.has(id));
    const unknownDevices =
      unknownRunnerIds.length > 0
        ? await devices.getRegisteredDevices(unknownRunnerIds)
        : new Map();
    for (const runner of runners) {
      const reg = registeredById.get(runner.runner_id);
      const device = reg
        ? { owner_id: owner, revoked_at: reg.revoked ? "revoked" : undefined }
        : unknownDevices.get(runner.runner_id);
      if (device?.owner_id === owner && !device.revoked_at) {
        allowed.add(runner.runner_id);
      } else {
        const conn = connections.get(runner.runner_id);
        if (conn && conn.owner === owner) {
          conn.socket.close(1008, "device_revoked");
          connections.delete(runner.runner_id);
          pluginBroker.rejectForRunner(runner.runner_id, "runner_offline");
          fsBroker.rejectForRunner(runner.runner_id, "runner_offline");
          insightsBroker.rejectForRunner(runner.runner_id, "runner_offline");
          presence.markOffline(runner.runner_id, owner);
        } else if (!conn && (!device || device.owner_id === owner)) {
          pluginBroker.rejectForRunner(runner.runner_id, "runner_offline");
          fsBroker.rejectForRunner(runner.runner_id, "runner_offline");
          insightsBroker.rejectForRunner(runner.runner_id, "runner_offline");
          presence.markOffline(runner.runner_id, owner);
        }
      }
    }
    const runnerSet = new Set(runners.map((r) => r.runner_id));
    for (const reg of registeredDevices) {
      if (!reg.revoked && !runnerSet.has(reg.device_id)) {
        runners.push({ runner_id: reg.device_id, hello: null });
        allowed.add(reg.device_id);
      }
    }
    const rawSessions = content
      .sessions(owner)
      .filter((session) => allowed.has(session.runner_id));
    const providersByRunner = new Map<string, ReadonlyMap<string, string>>();
    for (const session of rawSessions) {
      if (!providersByRunner.has(session.runner_id)) {
        providersByRunner.set(
          session.runner_id,
          content.runnerDiscoveryProviders(owner, session.runner_id),
        );
      }
    }
    return {
      cursor: content.cursor(owner),
      runners: runners
        .filter((runner) => allowed.has(runner.runner_id))
        .map((runner) => {
          const conn = connections.get(runner.runner_id);
          const ownedConn = conn?.owner === owner ? conn : undefined;
          return {
            runner_id: runner.runner_id,
            online: isOnline(runner.runner_id),
            revoked: false,
            hello: runner.hello,
            ...runnerCapabilityFlags(ownedConn),
          };
        }),
      sessions: rawSessions.map((session) => {
        const conn = connections.get(session.runner_id);
        const ownedConn = conn?.owner === owner ? conn : undefined;
        const provider = providersByRunner
          .get(session.runner_id)
          ?.get(session.binding.provider_session_id);
        return {
          ...session,
          ...(provider ? { provider } : {}),
          online: isOnline(session.runner_id),
          binding: {
            ...session.binding,
            control_connected:
              session.binding.control_connected &&
              ownedConn?.generation === session.binding.host_generation,
          },
        };
      }),
    };
  });

  app.get<{ Params: { runner: string; hub: string } }>(
    "/v3/remote/sessions/:runner/:hub",
    async (request) => {
      const owner = await resolveOwner(request);
      const { runner, hub } = request.params;
      const device = await requireDevice(owner, runner);
      const binding = content.session(owner, runner, hub);
      const cursor = content.sessionCursor(owner, runner, hub);
      const checkpoints = content.resumePoint(owner, runner, hub);
      const resume =
        checkpoints.transcript !== null && checkpoints.approvals !== null
          ? checkpoints
          : { transcript: null, approvals: null };
      const replay_epoch = content.replayEpoch;
      if (!binding) {
        const commands = content.commandHistory(owner, runner, hub);
        if (!commands.length) throw new RemoteStoreError("session_not_found");
        return { binding: null, cursor, replay_epoch, resume, commands };
      }
      const conn = connections.get(runner);
      const ownedConn = conn?.owner === owner ? conn : undefined;
      const provider = content
        .runnerDiscoveryProviders(owner, runner)
        .get(binding.provider_session_id);
      return {
        ...(provider ? { provider } : {}),
        binding: {
          ...binding,
          control_connected:
            binding.control_connected &&
            ownedConn?.generation === binding.host_generation &&
            device?.owner_id === owner &&
            !device.revoked_at,
        },
        cursor,
        replay_epoch,
        resume,
        commands: content.commandHistory(owner, runner, hub),
      };
    },
  );

  app.get<{ Params: { runner: string } }>(
    "/v3/remote/runners/:runner/hello",
    async (request) => {
      const owner = await resolveOwner(request);
      const { runner } = request.params;
      await requireDevice(owner, runner);
      const hello = content.runnerHello(owner, runner);
      if (!hello) throw new RemoteStoreError("runner_not_ready");
      const conn = connections.get(runner);
      const ownedConn = conn?.owner === owner ? conn : undefined;
      return {
        runner_id: runner,
        online: isOnline(runner),
        revoked: false,
        ...runnerCapabilityFlags(ownedConn),
        hello,
      };
    },
  );

  app.get<{
    Querystring: {
      after?: string;
      epoch?: string;
      runner?: string;
      hub?: string;
      limit?: string;
    };
  }>("/v3/remote/events", async (request, reply) => {
    const owner = await resolveOwner(request);
    const { after, epoch, runner, hub, limit } = request.query;
    if (epoch !== undefined && epoch !== content.replayEpoch)
      throw new RemoteStoreError("cursor_epoch_changed");
    const cursor = Number(after ?? 0);
    if (!Number.isSafeInteger(cursor) || cursor < 0)
      throw new RemoteStoreError("invalid_cursor");
    if (hub && !runner) throw new RemoteStoreError("runner_required");
    const parsedLimit = limit ? Number(limit) : undefined;
    if (
      parsedLimit !== undefined &&
      (!Number.isSafeInteger(parsedLimit) || parsedLimit <= 0)
    )
      throw new RemoteStoreError("invalid_cursor");
    const page = content.eventsRawJsonPage(
      owner,
      cursor,
      runner,
      hub,
      parsedLimit,
    );
    const minCursor = content.minCursor(owner, runner);
    const truncated =
      cursor > content.cursor(owner) ||
      (cursor > 0 && minCursor !== null && cursor < minCursor - 1);
    const extras = `${truncated ? ',"truncated":true' : ""}${page.hasMore ? ',"has_more":true' : ""}`;
    const body = `{"events":[${page.rawJson}]${extras}}`;
    return reply.type("application/json; charset=utf-8").send(body);
  });
}
