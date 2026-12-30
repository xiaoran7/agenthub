import type { RemoteBinding } from "@agent-pulse/contracts";
import type { FastifyInstance, FastifyRequest } from "fastify";
import type { WebSocket } from "ws";
import type { RunnerPresence } from "./presence.js";
import type { PendingFsCommandBroker } from "./remote-fs.js";
import type { PendingInsightsCommandBroker } from "./remote-insights.js";
import type { PendingHostRpcBroker } from "./remote-host-rpc.js";
import type { PendingPluginCommandBroker } from "./remote-plugins.js";
import {
  registerRemoteCrossDeviceRoutes,
  type RemoteActorRole,
} from "./remote-cross-device-routes.js";
import { RemoteContentStore, RemoteStoreError } from "./remote-store.js";
import type { DeviceView, GatewayStore, RegisteredDevice } from "./store.js";

export interface QueryRouteConn {
  socket: WebSocket;
  owner: string;
  runner: string;
  generation: string;
  supportsCodexSessionControl?: boolean;
  supportsCodexTurnSteer?: boolean;
  supportsUniversalPreview?: boolean;
  supportsRemoteFs?: boolean;
  supportsSessionRelease?: boolean;
  supportsRunnerInsights?: boolean;
  supportsConnectInitialPrompt?: boolean;
  supportsHostRpc?: boolean;
  supportsDesktopStream?: boolean;
}

/** Maps the Runner's `hello.capabilities` onto connection flags. */
export function parseRunnerCapabilities(
  caps: readonly unknown[],
  legacyPlugins: boolean,
) {
  return {
    supportsPlugins: legacyPlugins || caps.includes("plugins"),
    supportsPluginsV2: caps.includes("plugins_v2"),
    supportsCodexSessionControl: caps.includes("codex_session_control"),
    supportsCodexTurnSteer: caps.includes("codex_turn_steer"),
    supportsUniversalPreview: caps.includes("universal_preview"),
    supportsRemoteFs: caps.includes("remote_fs"),
    supportsSessionRelease: caps.includes("session_release"),
    supportsRunnerInsights: caps.includes("runner_insights"),
    supportsConnectInitialPrompt: caps.includes("connect_initial_prompt"),
    supportsHostRpc: caps.includes("host_rpc"),
    supportsDesktopStream: caps.includes("desktop_stream"),
  };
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
  hostRpcBroker?: PendingHostRpcBroker;
  isOnline: (runner: string) => boolean;
  resolveActor: (
    request: FastifyRequest,
  ) => Promise<{ owner: string; role: RemoteActorRole }>;
  requireDevice: (owner: string, runner: string) => Promise<RegisteredDevice>;
  listDevices?: (owner: string) => Promise<DeviceView[]>;
  now?: () => Date;
}

function runnerCapabilityFlags(conn: QueryRouteConn | undefined): {
  codex_session_control?: true;
  codex_turn_steer?: true;
  universal_preview?: true;
  remote_fs?: true;
  session_release?: true;
  runner_insights?: true;
  connect_initial_prompt?: true;
  host_rpc?: true;
  desktop_stream?: true;
} {
  return {
    ...(conn?.supportsCodexSessionControl
      ? { codex_session_control: true as const }
      : {}),
    ...(conn?.supportsCodexTurnSteer
      ? { codex_turn_steer: true as const }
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
    ...(conn?.supportsHostRpc ? { host_rpc: true as const } : {}),
    ...(conn?.supportsDesktopStream ? { desktop_stream: true as const } : {}),
  };
}

function projectRemoteSessionBinding(
  binding: RemoteBinding,
  opts: {
    online: boolean;
    ownedConn: QueryRouteConn | undefined;
    deviceAllowed: boolean;
  },
): RemoteBinding {
  const runnerActiveForBinding =
    opts.online &&
    opts.deviceAllowed &&
    opts.ownedConn?.generation === binding.host_generation;
  if (runnerActiveForBinding) return binding;
  const transient = [
    "running",
    "awaiting_permission",
    "awaiting_input",
    "releasing_control",
  ].includes(binding.execution_state);
  return {
    ...binding,
    control_connected: false,
    execution_state: transient ? "unknown" : binding.execution_state,
    current_turn_id: null,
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
    hostRpcBroker,
    isOnline,
    resolveActor,
    requireDevice,
  } = deps;
  const resolveOwner = async (request: FastifyRequest): Promise<string> =>
    (await resolveActor(request)).owner;

  app.get("/v3/remote/sessions", async (request) => {
    const { owner, role } = await resolveActor(request);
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
          hostRpcBroker?.rejectForRunner(runner.runner_id, "runner_offline");
          presence.markOffline(runner.runner_id, owner);
        } else if (!conn && (!device || device.owner_id === owner)) {
          pluginBroker.rejectForRunner(runner.runner_id, "runner_offline");
          fsBroker.rejectForRunner(runner.runner_id, "runner_offline");
          insightsBroker.rejectForRunner(runner.runner_id, "runner_offline");
          hostRpcBroker?.rejectForRunner(runner.runner_id, "runner_offline");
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
      ...(role !== "member" ? { archives: content.archives.read(owner) } : {}),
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
      sessions: rawSessions.map(({ composer, ...session }) => {
        const conn = connections.get(session.runner_id);
        const ownedConn = conn?.owner === owner ? conn : undefined;
        const provider = providersByRunner
          .get(session.runner_id)
          ?.get(session.binding.provider_session_id);
        const online = isOnline(session.runner_id);
        return {
          ...session,
          ...(role !== "member" ? { composer: composer ?? null } : {}),
          ...(provider ? { provider } : {}),
          online,
          binding: projectRemoteSessionBinding(session.binding, {
            online,
            ownedConn,
            deviceAllowed: true,
          }),
        };
      }),
    };
  });

  app.post("/v3/remote/archives", async (request) => {
    const { owner, role } = await resolveActor(request);
    if (role !== "owner" && role !== "admin")
      throw new RemoteStoreError("workspace_permission_denied");
    return content.archives.patch(owner, request.body);
  });

  app.post<{ Params: { runner: string; hub: string } }>(
    "/v3/remote/sessions/:runner/:hub/composer",
    { bodyLimit: 4096 },
    async (request) => {
      const { owner, role } = await resolveActor(request);
      if (role !== "owner" && role !== "admin") {
        throw new RemoteStoreError("workspace_permission_denied");
      }
      const { runner, hub } = request.params;
      await requireDevice(owner, runner);
      const patch = request.body as Record<string, unknown>;
      if (
        !patch ||
        typeof patch !== "object" ||
        !Object.keys(patch).length ||
        Object.keys(patch).some(
          (key) =>
            !["model", "custom", "effort", "permissionMode"].includes(key),
        ) ||
        (patch.model !== undefined &&
          (typeof patch.model !== "string" ||
            patch.model.length > 512 ||
            /[\x00-\x1f\x7f]/.test(patch.model))) ||
        (patch.custom !== undefined &&
          (typeof patch.custom !== "boolean" || !("model" in patch))) ||
        (patch.effort !== undefined &&
          (typeof patch.effort !== "string" ||
            !/^[a-zA-Z0-9_.-]{0,64}$/.test(patch.effort))) ||
        (patch.permissionMode !== undefined &&
          patch.permissionMode !== "auto" &&
          patch.permissionMode !== "bypassPermissions")
      ) {
        throw new RemoteStoreError("invalid_composer");
      }
      return {
        composer: content.patchComposer(
          owner,
          runner,
          hub,
          JSON.stringify(patch),
        ),
      };
    },
  );

  app.get<{
    Params: { runner: string; hub: string };
    Querystring: { after?: string; commandId?: string };
  }>("/v3/remote/sessions/:runner/:hub/replies", async (request) => {
    const { owner, role } = await resolveActor(request);
    if (role !== "owner" && role !== "admin")
      throw new RemoteStoreError("workspace_permission_denied");
    const { runner, hub } = request.params;
    await requireDevice(owner, runner);
    const after = Number(request.query.after ?? 0);
    if (!Number.isSafeInteger(after) || after < 0)
      throw new RemoteStoreError("invalid_cursor");
    const binding = content.session(owner, runner, hub);
    const { commandId } = request.query;
    const session = {
      runnerId: runner,
      hubSessionId: hub,
      state: binding?.execution_state ?? null,
    };
    if (commandId !== undefined) {
      if (
        typeof commandId !== "string" ||
        !commandId.trim() ||
        commandId.length > 128
      )
        throw new RemoteStoreError("invalid_command");
      const receipt = content.queue.commandReceipt(
        { owner, runner, hub },
        commandId,
      );
      if (receipt === undefined)
        throw new RemoteStoreError("session_not_found");
      // A connect may fail before any binding exists. Don't consume prior replies while waiting.
      if (!binding || receipt?.status !== "accepted") {
        return {
          ...session,
          commandId,
          status: receipt?.status ?? "queued",
          code: receipt?.code ?? null,
          cursor: after,
          reset: false,
          hasMore: false,
          replies: [],
        };
      }
    }
    if (!binding) throw new RemoteStoreError("session_not_found");
    const min = content.minCursor(owner, runner);
    const reset =
      after > content.cursor(owner) ||
      (after > 0 && min !== null && after < min - 1);
    let cursor = reset ? 0 : after;
    const page = content.eventsRawJsonPage(owner, cursor, runner, hub, 256);
    // ACP streams named assistant segments. Other agents send completed messages or snapshots.
    type Item = {
      type?: string;
      role?: string;
      kind?: string;
      text?: string;
      content?: string;
      phase?: string;
    };
    type Frame = {
      cursor: number;
      payload: {
        event?: {
          kind: string;
          binding?: object | null;
          raw?: {
            params?: {
              item?: Item;
              items?: Item[];
              itemId?: string;
              delta?: string;
            };
          };
        };
      };
    };
    const frames = JSON.parse(`[${page.rawJson}]`) as Frame[];
    const replies: {
      cursor: number;
      text: string;
      clipped: boolean;
      segment?: string;
    }[] = [];
    let remaining = 8000;
    for (const frame of frames) {
      const event = frame.payload.event;
      const params = event?.raw?.params;
      const segment =
        event?.kind === "item/agentMessage/delta" &&
        params?.itemId?.startsWith("acp_msg:")
          ? params.itemId
          : undefined;
      let text = segment ? params?.delta : undefined;
      if (
        event?.kind === "item/completed" &&
        params?.item?.type === "agentMessage" &&
        params.item.phase !== "commentary"
      )
        text = params.item.text;
      // Connect and preview replay history with a binding. Only the live
      // transcript mirror sends a snapshot without one.
      if (
        event?.kind === "history/snapshot" &&
        !event.binding &&
        Array.isArray(params?.items)
      ) {
        const last = params.items.findLast(
          (item) =>
            item?.kind === "message" &&
            (item.role === "assistant" || item.role === "user"),
        );
        if (last?.role === "assistant" && last.phase !== "commentary")
          text = last.text ?? last.content;
      }
      if (typeof text === "string" && (segment ? text.length : text.trim())) {
        if (replies.length && text.length > remaining) break;
        const previous = replies.at(-1);
        if (
          segment &&
          previous?.segment === segment &&
          text.length <= remaining
        ) {
          previous.text += text;
          previous.cursor = frame.cursor;
        } else {
          replies.push({
            cursor: frame.cursor,
            text: text.slice(0, remaining),
            clipped: text.length > remaining,
            ...(segment ? { segment } : {}),
          });
        }
        remaining -= text.length;
      }
      cursor = frame.cursor;
    }
    return {
      ...session,
      ...(commandId ? { commandId, status: "accepted" } : {}),
      cursor,
      reset,
      hasMore: page.hasMore || (frames.at(-1)?.cursor ?? cursor) > cursor,
      replies,
    };
  });

  const parseEventsCursorAndLimit = (
    after: string | undefined,
    limit: string | undefined,
  ): { cursor: number; parsedLimit: number | undefined } => {
    const cursor = Number(after ?? 0);
    if (!Number.isSafeInteger(cursor) || cursor < 0)
      throw new RemoteStoreError("invalid_cursor");
    const parsedLimit = limit ? Number(limit) : undefined;
    if (
      parsedLimit !== undefined &&
      (!Number.isSafeInteger(parsedLimit) || parsedLimit <= 0)
    )
      throw new RemoteStoreError("invalid_cursor");
    return { cursor, parsedLimit };
  };

  app.get<{
    Params: { runner: string; hub: string };
    Querystring: {
      include_events?: string;
      after?: string;
      epoch?: string;
      limit?: string;
    };
  }>("/v3/remote/sessions/:runner/:hub", async (request, reply) => {
    const owner = await resolveOwner(request);
    const { runner, hub } = request.params;
    const { include_events, after, epoch, limit } = request.query;
    const includeEvents = include_events === "1";
    const { cursor: requestedAfter, parsedLimit } =
      includeEvents || after !== undefined || limit !== undefined
        ? parseEventsCursorAndLimit(after, limit)
        : { cursor: 0, parsedLimit: undefined };
    const device = await requireDevice(owner, runner);
    const binding = content.session(owner, runner, hub);
    const cursor = content.sessionCursor(owner, runner, hub);
    const checkpoints = content.resumePoint(owner, runner, hub);
    const resume =
      checkpoints.transcript !== null && checkpoints.approvals !== null
        ? checkpoints
        : { transcript: null, approvals: null };
    const replay_epoch = content.replayEpoch;
    let basePayload: Record<string, unknown>;
    if (!binding) {
      const commands = content.commandHistory(owner, runner, hub);
      if (!commands.length) throw new RemoteStoreError("session_not_found");
      basePayload = { binding: null, cursor, replay_epoch, resume, commands };
    } else {
      const conn = connections.get(runner);
      const ownedConn = conn?.owner === owner ? conn : undefined;
      const online = isOnline(runner);
      const provider = content
        .runnerDiscoveryProviders(owner, runner)
        .get(binding.provider_session_id);
      basePayload = {
        ...(provider ? { provider } : {}),
        binding: projectRemoteSessionBinding(binding, {
          online,
          ownedConn,
          deviceAllowed: device?.owner_id === owner && !device.revoked_at,
        }),
        cursor,
        replay_epoch,
        resume,
        commands: content.commandHistory(owner, runner, hub),
      };
    }
    if (!includeEvents) return basePayload;

    const resumeStart =
      resume.transcript !== null &&
      resume.approvals !== null &&
      resume.transcript > 0 &&
      resume.approvals > 0
        ? Math.min(resume.transcript, resume.approvals) - 1
        : 0;
    const epochMismatch = epoch !== undefined && epoch !== replay_epoch;
    let requestedTruncated = false;
    if (requestedAfter > 0 && !epochMismatch) {
      const minCursor = content.minCursor(owner, runner);
      requestedTruncated =
        requestedAfter > content.cursor(owner) ||
        (minCursor !== null && requestedAfter < minCursor - 1);
    }
    const useResumeStart =
      requestedAfter <= 0 ||
      epochMismatch ||
      requestedAfter < resumeStart ||
      requestedTruncated;
    const effectiveStart = useResumeStart ? resumeStart : requestedAfter;
    const eventsTruncated =
      requestedAfter > 0 && !epochMismatch && requestedTruncated;
    const page = content.eventsRawJsonPage(
      owner,
      effectiveStart,
      runner,
      hub,
      parsedLimit,
    );
    const reachedSessionCursor =
      cursor <= effectiveStart ||
      (page.rawJson.length > 0 &&
        page.rawJson.includes(
          `{"cursor":${cursor},"runner_id":${JSON.stringify(runner)},"payload":`,
        ));
    const eventsHasMore = page.hasMore || !reachedSessionCursor;
    const baseJson = JSON.stringify(basePayload);
    const body =
      `${baseJson.slice(0, -1)}` +
      `,"events":[${page.rawJson}]` +
      `,"events_start_cursor":${effectiveStart}` +
      `,"events_has_more":${eventsHasMore ? "true" : "false"}` +
      `,"events_truncated":${eventsTruncated ? "true" : "false"}}`;
    return reply.type("application/json; charset=utf-8").send(body);
  });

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
    if (hub && !runner) throw new RemoteStoreError("runner_required");
    const { cursor, parsedLimit } = parseEventsCursorAndLimit(after, limit);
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

  const crossDevice = registerRemoteCrossDeviceRoutes({
    app,
    resolveActor,
    requireDevice,
    isOnline,
    now: deps.now,
  });
  app.addHook("preClose", async () => {
    crossDevice.close();
  });
}
