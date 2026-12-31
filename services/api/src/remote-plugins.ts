import { randomUUID } from "node:crypto";
import type { StatementSync } from "node:sqlite";
import {
  MAX_REMOTE_PLUGINS,
  isValidAgentType,
  isValidPluginCapabilities,
  isValidPluginCategory,
  validateRemotePluginsPayload,
  type AgentPlugin,
  type PluginActionRequest,
  type PluginCapabilities,
  type PluginCategory,
  type PluginCommandAction,
  type PluginRuntimeStatus,
  type PluginStatePayload,
  type RemotePluginsResponse,
} from "@agent-pulse/contracts";
import type { FastifyInstance, FastifyRequest } from "fastify";
import type { WebSocket } from "ws";
import { PendingRpcBroker } from "./pending-rpc-broker.js";
import { isSafeHttpsRegistryUrl } from "./remote-plugin-ssrf.js";
import { RemoteStoreError } from "./remote-store-validation.js";

const PLUGIN_ACTIONS: ReadonlySet<PluginCommandAction> = new Set([
  "list",
  "catalog",
  "refresh_catalog",
  "install",
  "uninstall",
  "toggle",
  "enable",
  "disable",
  "set_registry",
]);

const RUNTIME_STATUSES: ReadonlySet<PluginRuntimeStatus> = new Set([
  "not_installed",
  "idle",
  "ready",
  "running",
  "downloading",
  "error",
  "disabled",
]);

export function parsePluginActionRequest(body: unknown): PluginActionRequest {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new RemoteStoreError("invalid_body");
  }
  const obj = body as Record<string, unknown>;
  const allowed = new Set([
    "action",
    "plugin_id",
    "enabled",
    "source_url",
    "registry_url",
  ]);
  if (Object.keys(obj).some((k) => !allowed.has(k))) {
    throw new RemoteStoreError("invalid_body");
  }
  if (
    typeof obj.action !== "string" ||
    !PLUGIN_ACTIONS.has(obj.action as PluginCommandAction)
  ) {
    throw new RemoteStoreError("invalid_plugin_action");
  }
  const action = obj.action as PluginCommandAction;
  const requiresPluginId = [
    "install",
    "uninstall",
    "toggle",
    "enable",
    "disable",
  ].includes(action);

  let plugin_id: string | undefined;
  if (obj.plugin_id !== undefined) {
    if (!isValidAgentType(obj.plugin_id)) {
      throw new RemoteStoreError("invalid_plugin_id");
    }
    plugin_id = obj.plugin_id;
  } else if (requiresPluginId) {
    throw new RemoteStoreError("invalid_plugin_id");
  }

  if (obj.enabled !== undefined && typeof obj.enabled !== "boolean") {
    throw new RemoteStoreError("invalid_body");
  }
  if (obj.source_url !== undefined && obj.source_url !== null) {
    throw new RemoteStoreError("remote_source_url_unsupported");
  }
  let registry_url: string | undefined;
  if (obj.registry_url !== undefined && obj.registry_url !== null) {
    if (typeof obj.registry_url !== "string") {
      throw new RemoteStoreError("invalid_plugin_registry_url");
    }
    const trimmed = obj.registry_url.trim();
    if (trimmed !== "") {
      if (!isSafeHttpsRegistryUrl(trimmed)) {
        throw new RemoteStoreError("invalid_plugin_registry_url");
      }
      registry_url = new URL(trimmed).toString();
    } else {
      registry_url = "";
    }
  }

  return {
    action,
    ...(plugin_id !== undefined ? { plugin_id } : {}),
    ...(obj.enabled !== undefined ? { enabled: obj.enabled } : {}),
    ...(registry_url !== undefined ? { registry_url } : {}),
  };
}

function normalizeCapabilities(
  raw: unknown,
  category: PluginCategory,
): PluginCapabilities | null {
  const chatDefault = category === "agent";
  if (raw === undefined || raw === null) {
    return {
      discover: chatDefault,
      launch: chatDefault,
      resume: chatDefault,
      models: chatDefault,
      history: chatDefault,
      approvals: false,
    };
  }
  if (!isValidPluginCapabilities(raw)) {
    return null;
  }
  return {
    discover: raw.discover ?? chatDefault,
    launch: raw.launch ?? chatDefault,
    resume: raw.resume ?? chatDefault,
    models: raw.models ?? chatDefault,
    history: raw.history ?? chatDefault,
    approvals: raw.approvals ?? false,
  };
}

function normalizeOptionalTrimmedString(
  raw: unknown,
  maxLen: number,
): string | undefined {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  return trimmed.slice(0, maxLen);
}

function normalizeHttpHomepage(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 2048) return undefined;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return undefined;
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    return undefined;
  }
  const normalized = parsed.toString();
  return normalized.length <= 2048 ? normalized : undefined;
}

export function normalizePluginItem(
  raw: unknown,
  runner?: string,
): AgentPlugin | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  if (!isValidAgentType(obj.id)) return null;
  let category: PluginCategory = "agent";
  if (obj.category !== undefined && obj.category !== null) {
    if (!isValidPluginCategory(obj.category)) return null;
    category = obj.category;
  }
  const capabilities = normalizeCapabilities(obj.capabilities, category);
  if (!capabilities) return null;
  const statusRaw = obj.runtimeStatus ?? obj.runtime_status;
  const runtimeStatus: PluginRuntimeStatus =
    typeof statusRaw === "string" &&
    RUNTIME_STATUSES.has(statusRaw as PluginRuntimeStatus)
      ? (statusRaw as PluginRuntimeStatus)
      : obj.enabled === true
        ? "ready"
        : "idle";
  if (obj.id.length > 128) return null;
  const name = (
    typeof obj.name === "string" && obj.name.trim() ? obj.name.trim() : obj.id
  ).slice(0, 256);
  const displayName = (
    typeof obj.displayName === "string" && obj.displayName.trim()
      ? obj.displayName.trim()
      : typeof obj.display_name === "string" && obj.display_name.trim()
        ? obj.display_name.trim()
        : name
  ).slice(0, 256);
  const installedVersion =
    typeof obj.installedVersion === "string"
      ? obj.installedVersion.slice(0, 128)
      : typeof obj.installed_version === "string"
        ? obj.installed_version.slice(0, 128)
        : undefined;
  const sessionPrefix =
    typeof obj.sessionPrefix === "string"
      ? obj.sessionPrefix.slice(0, 128)
      : typeof obj.session_prefix === "string"
        ? obj.session_prefix.slice(0, 128)
        : undefined;
  const rawPrefixes = obj.sessionPrefixes ?? obj.session_prefixes;
  const sessionPrefixes = Array.isArray(rawPrefixes)
    ? Array.from(
        new Set(
          rawPrefixes
            .filter((p): p is string => typeof p === "string")
            .map((p) => p.trim().slice(0, 128))
            .filter(Boolean),
        ),
      ).slice(0, 32)
    : undefined;
  const binaryPath =
    typeof obj.binaryPath === "string"
      ? obj.binaryPath.slice(0, 2048)
      : typeof obj.binary_path === "string"
        ? obj.binary_path.slice(0, 2048)
        : undefined;
  const sourceUrl =
    typeof obj.sourceUrl === "string"
      ? obj.sourceUrl.slice(0, 2048)
      : typeof obj.source_url === "string"
        ? obj.source_url.slice(0, 2048)
        : undefined;
  const minRunnerVersion =
    normalizeOptionalTrimmedString(obj.minRunnerVersion, 128) ??
    normalizeOptionalTrimmedString(obj.min_runner_version, 128);
  const author = normalizeOptionalTrimmedString(obj.author, 256);
  const license = normalizeOptionalTrimmedString(obj.license, 128);
  const homepage = normalizeHttpHomepage(obj.homepage);
  const updatedAt = (
    typeof obj.updatedAt === "string" && obj.updatedAt.trim()
      ? obj.updatedAt
      : typeof obj.updated_at === "string" && obj.updated_at.trim()
        ? obj.updated_at
        : new Date().toISOString()
  ).slice(0, 128);

  return {
    id: obj.id,
    name,
    displayName,
    category,
    description:
      typeof obj.description === "string" ? obj.description.slice(0, 2048) : "",
    version: (typeof obj.version === "string" && obj.version.trim()
      ? obj.version
      : "1.0.0"
    ).slice(0, 128),
    ...(installedVersion !== undefined ? { installedVersion } : {}),
    installed: Boolean(obj.installed),
    enabled: Boolean(obj.enabled),
    runtimeStatus,
    ...(typeof obj.error === "string"
      ? { error: obj.error.slice(0, 2048) }
      : {}),
    ...(sessionPrefix !== undefined ? { sessionPrefix } : {}),
    ...(sessionPrefixes && sessionPrefixes.length > 0
      ? { sessionPrefixes }
      : {}),
    ...(Array.isArray(obj.aliases)
      ? {
          aliases: obj.aliases
            .filter(
              (a): a is string => typeof a === "string" && a.trim().length > 0,
            )
            .slice(0, 32)
            .map((a) => a.slice(0, 128)),
        }
      : {}),
    ...(typeof obj.icon === "string" ? { icon: obj.icon.slice(0, 2048) } : {}),
    capabilities,
    ...(typeof obj.available === "boolean" ? { available: obj.available } : {}),
    ...(binaryPath !== undefined ? { binaryPath } : {}),
    ...(sourceUrl !== undefined ? { sourceUrl } : {}),
    ...(minRunnerVersion !== undefined ? { minRunnerVersion } : {}),
    ...(author !== undefined ? { author } : {}),
    ...(license !== undefined ? { license } : {}),
    ...(homepage !== undefined ? { homepage } : {}),
    updatedAt,
    ...(runner ? { runner } : {}),
  };
}

export function normalizePluginList(
  raw: unknown,
  runner?: string,
): AgentPlugin[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: AgentPlugin[] = [];
  for (const item of raw) {
    if (out.length >= MAX_REMOTE_PLUGINS) break;
    const parsed = normalizePluginItem(item, runner);
    if (!parsed || seen.has(parsed.id)) continue;
    seen.add(parsed.id);
    out.push(parsed);
  }
  return out;
}

export function parsePluginStateFrame(
  frame: Record<string, unknown>,
  runner?: string,
): PluginStatePayload {
  if (frame.type !== "plugin_state" || !Array.isArray(frame.plugins)) {
    throw new RemoteStoreError("invalid_plugin_state");
  }
  try {
    validateRemotePluginsPayload(frame.plugins);
  } catch {
    throw new RemoteStoreError("invalid_plugin_state");
  }
  if (
    frame.request_id !== undefined &&
    frame.request_id !== null &&
    (typeof frame.request_id !== "string" || frame.request_id.length > 128)
  ) {
    throw new RemoteStoreError("invalid_plugin_state");
  }
  if (
    frame.registry_url !== undefined &&
    frame.registry_url !== null &&
    (typeof frame.registry_url !== "string" || frame.registry_url.length > 1024)
  ) {
    throw new RemoteStoreError("invalid_plugin_state");
  }
  if (frame.ok !== undefined && typeof frame.ok !== "boolean") {
    throw new RemoteStoreError("invalid_plugin_state");
  }
  if (
    frame.error !== undefined &&
    frame.error !== null &&
    (typeof frame.error !== "string" || frame.error.length > 4096)
  ) {
    throw new RemoteStoreError("invalid_plugin_state");
  }
  return {
    type: "plugin_state",
    ...(typeof frame.request_id === "string"
      ? { request_id: frame.request_id }
      : {}),
    ...(runner ? { runner } : {}),
    ...(typeof frame.registry_url === "string"
      ? { registry_url: frame.registry_url }
      : {}),
    plugins: normalizePluginList(frame.plugins, runner),
    ...(typeof frame.ok === "boolean" ? { ok: frame.ok } : {}),
    ...(typeof frame.error === "string" ? { error: frame.error } : {}),
  };
}

const MAX_PENDING_PLUGIN_PER_RUNNER = 8;
const MAX_PENDING_PLUGIN_TOTAL = 256;

export class PendingPluginCommandBroker {
  private readonly broker: PendingRpcBroker<PluginStatePayload>;

  constructor(
    maxPerRunner: number = MAX_PENDING_PLUGIN_PER_RUNNER,
    maxTotal: number = MAX_PENDING_PLUGIN_TOTAL,
  ) {
    this.broker = new PendingRpcBroker<PluginStatePayload>({
      maxPerRunner,
      maxTotal,
      conflictCode: "plugin_request_conflict",
      busyCode: "plugin_busy",
      timeoutCode: "plugin_action_timeout",
      rejectSync: true,
    });
  }

  get pendingCount(): number {
    return this.broker.pendingCount;
  }

  register(
    requestId: string,
    runner: string,
    timeoutMs: number = 60_000,
  ): Promise<PluginStatePayload> {
    return this.broker.register(requestId, runner, timeoutMs, undefined);
  }

  resolve(runner: string, state: PluginStatePayload): boolean {
    if (!state.request_id || typeof state.ok !== "boolean") {
      return false;
    }
    return this.broker.resolveMatching(
      state.request_id,
      (r) => r === runner,
      state,
    );
  }

  reject(requestId: string, code: string): void {
    this.broker.reject(requestId, code);
  }

  rejectForRunner(runner: string, code: string): void {
    this.broker.rejectForRunner(runner, code);
  }

  rejectAll(code: string): void {
    this.broker.rejectAll(code);
  }
}

export type StmtFn = (sql: string) => StatementSync;

export function upsertRunnerPluginsRow(
  stmt: StmtFn,
  owner: string,
  runner: string,
  registryUrl: string | undefined,
  plugins: AgentPlugin[],
): void {
  const now = new Date().toISOString();
  const cleaned = plugins.map((p) => {
    const copy = { ...p };
    delete copy.runner;
    return copy;
  });
  stmt(
    `INSERT INTO remote_runner_plugins (owner, runner, registry_url, plugins_json, updated_at)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(runner) DO UPDATE SET
       owner=excluded.owner,
       registry_url=COALESCE(excluded.registry_url, remote_runner_plugins.registry_url),
       plugins_json=excluded.plugins_json,
       updated_at=excluded.updated_at`,
  ).run(owner, runner, registryUrl ?? null, JSON.stringify(cleaned), now);
}

export function queryRunnerPluginsResponse(
  stmt: StmtFn,
  owner: string,
  runnerFilter?: string,
): RemotePluginsResponse {
  const rows = (
    runnerFilter
      ? stmt(
          "SELECT runner, registry_url, plugins_json, updated_at FROM remote_runner_plugins WHERE owner=? AND runner=? ORDER BY runner",
        ).all(owner, runnerFilter)
      : stmt(
          "SELECT runner, registry_url, plugins_json, updated_at FROM remote_runner_plugins WHERE owner=? ORDER BY runner",
        ).all(owner)
  ) as Array<{
    runner: string;
    registry_url: string | null;
    plugins_json: string;
    updated_at: string;
  }>;

  const runners: RemotePluginsResponse["runners"] = [];
  const byId = new Map<string, AgentPlugin>();
  for (const row of rows) {
    let parsed: AgentPlugin[] = [];
    try {
      parsed = normalizePluginList(
        JSON.parse(row.plugins_json) as unknown,
        row.runner,
      );
    } catch {
      parsed = [];
    }
    runners.push({
      runner: row.runner,
      ...(row.registry_url ? { registry_url: row.registry_url } : {}),
      updated_at: row.updated_at,
      plugins: parsed,
    });
    for (const plugin of parsed) {
      const prev = byId.get(plugin.id);
      if (
        !prev ||
        (!prev.installed && plugin.installed) ||
        (!prev.enabled && plugin.enabled)
      ) {
        byId.set(plugin.id, plugin);
      }
    }
  }
  return { plugins: [...byId.values()], runners };
}

export function updateSingleRunnerPluginStatus(
  stmt: StmtFn,
  owner: string,
  runner: string,
  pluginId: string,
  status: AgentPlugin["runtimeStatus"],
  error?: string | null,
): boolean {
  if (!isValidAgentType(pluginId)) return false;
  const row = stmt(
    "SELECT registry_url, plugins_json FROM remote_runner_plugins WHERE owner=? AND runner=?",
  ).get(owner, runner) as
    { registry_url: string | null; plugins_json: string } | undefined;
  if (!row) return false;
  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(row.plugins_json);
  } catch {
    return false;
  }
  const plugins = normalizePluginList(parsedJson, runner);
  const target = plugins.find((p) => p.id === pluginId);
  if (!target) return false;
  target.runtimeStatus = status;
  target.updatedAt = new Date().toISOString();
  if (error) target.error = error;
  else delete target.error;
  upsertRunnerPluginsRow(
    stmt,
    owner,
    runner,
    row.registry_url ?? undefined,
    plugins,
  );
  return true;
}

export interface PluginRouteConn {
  socket: WebSocket;
  owner: string;
  runner: string;
  supportsPluginsV2?: boolean;
}

export interface PluginRoutesDeps<C extends PluginRouteConn> {
  app: FastifyInstance;
  connections: ReadonlyMap<string, C>;
  pluginBroker: PendingPluginCommandBroker;
  listRunnerPlugins: (owner: string, runner?: string) => RemotePluginsResponse;
  listActiveRunners?: (owner: string) => Promise<Set<string>>;
  resolveOwner: (request: FastifyRequest) => Promise<string>;
  resolveActor: (
    request: FastifyRequest,
  ) => Promise<{ owner: string; role: "owner" | "admin" | "member" }>;
  requireDevice: (owner: string, runner: string) => Promise<unknown>;
  transmit: (conn: C, value: unknown) => void;
}

export function registerRemotePluginRoutes<C extends PluginRouteConn>(
  deps: PluginRoutesDeps<C>,
): void {
  const {
    app,
    connections,
    pluginBroker,
    listRunnerPlugins,
    listActiveRunners,
    resolveActor,
    requireDevice,
    transmit,
  } = deps;

  app.get<{ Querystring: { runner?: string } }>(
    "/v3/remote/plugins",
    async (request) => {
      const actor = await resolveActor(request);
      if (actor.role === "member") {
        throw new RemoteStoreError("plugin_permission_denied");
      }
      const resp = listRunnerPlugins(actor.owner, request.query?.runner);
      if (!listActiveRunners) return resp;
      const active = await listActiveRunners(actor.owner);
      const runners = resp.runners.filter((r) => active.has(r.runner));
      const byId = new Map<string, AgentPlugin>();
      for (const r of runners) {
        for (const plugin of r.plugins) {
          const prev = byId.get(plugin.id);
          if (
            !prev ||
            (!prev.installed && plugin.installed) ||
            (!prev.enabled && plugin.enabled)
          ) {
            byId.set(plugin.id, plugin);
          }
        }
      }
      return { plugins: [...byId.values()], runners };
    },
  );

  app.post<{ Params: { runner: string }; Body: unknown }>(
    "/v3/remote/runners/:runner/plugins/action",
    async (request, reply) => {
      const actor = await resolveActor(request);
      if (actor.role === "member") {
        throw new RemoteStoreError("plugin_permission_denied");
      }
      const { runner } = request.params;
      await requireDevice(actor.owner, runner);
      const actionReq = parsePluginActionRequest(request.body);
      const conn = connections.get(runner);
      if (
        !conn ||
        conn.owner !== actor.owner ||
        conn.socket.readyState !== 1 ||
        !conn.supportsPluginsV2
      ) {
        throw new RemoteStoreError("runner_offline");
      }
      const requestId = `plg-${randomUUID()}`;
      const waitState = pluginBroker.register(requestId, runner);
      let settled = false;
      const onPrematureClose = () => {
        if (!settled && !reply.raw.writableEnded) {
          pluginBroker.reject(requestId, "client_disconnected");
          waitState.catch(() => {});
        }
      };
      const onReqClose = () => {
        if (request.raw.aborted || request.raw.socket?.destroyed) {
          onPrematureClose();
        }
      };
      request.raw.once("aborted", onPrematureClose);
      request.raw.once("close", onReqClose);
      reply.raw.once("close", onPrematureClose);
      let state: PluginStatePayload;
      try {
        try {
          transmit(conn, {
            type: "plugin_command",
            request_id: requestId,
            ...actionReq,
          });
        } catch (err) {
          const code =
            err instanceof RemoteStoreError ? err.code : "runner_offline";
          pluginBroker.reject(requestId, code);
          waitState.catch(() => {});
          throw err;
        }
        state = await waitState;
      } finally {
        settled = true;
        request.raw.off("aborted", onPrematureClose);
        request.raw.off("close", onReqClose);
        reply.raw.off("close", onPrematureClose);
      }
      const status = state.ok === false ? 400 : 200;
      return reply.status(status).send({
        ok: state.ok !== false,
        runner,
        registry_url: state.registry_url,
        plugins: state.plugins,
        ...(state.error ? { error: state.error } : {}),
      });
    },
  );

  app.post<{ Params: { id: string }; Body: unknown }>(
    "/v3/remote/plugins/:id/toggle",
    async (request, reply) => {
      const actor = await resolveActor(request);
      if (actor.role === "member") {
        throw new RemoteStoreError("plugin_permission_denied");
      }
      const { id } = request.params;
      if (!isValidAgentType(id)) {
        throw new RemoteStoreError("invalid_plugin_id");
      }
      let enabled: boolean | undefined;
      let runner: string | undefined;
      if (request.body !== undefined && request.body !== null) {
        if (typeof request.body !== "object" || Array.isArray(request.body)) {
          throw new RemoteStoreError("invalid_body");
        }
        const obj = request.body as Record<string, unknown>;
        if (
          Object.keys(obj).some((key) => key !== "enabled" && key !== "runner")
        ) {
          throw new RemoteStoreError("invalid_body");
        }
        if (obj.enabled !== undefined && typeof obj.enabled !== "boolean") {
          throw new RemoteStoreError("invalid_body");
        }
        if (obj.runner !== undefined && typeof obj.runner !== "string") {
          throw new RemoteStoreError("invalid_body");
        }
        enabled = obj.enabled;
        runner = obj.runner;
      }
      if (runner) {
        await requireDevice(actor.owner, runner);
      }
      const summary = listRunnerPlugins(actor.owner);
      const targetConn = (() => {
        if (runner) {
          const c = connections.get(runner);
          return c &&
            c.owner === actor.owner &&
            c.socket.readyState === 1 &&
            c.supportsPluginsV2
            ? c
            : undefined;
        }
        for (const r of summary.runners) {
          if (r.plugins.some((p) => p.id === id)) {
            const c = connections.get(r.runner);
            if (
              c &&
              c.owner === actor.owner &&
              c.socket.readyState === 1 &&
              c.supportsPluginsV2
            ) {
              return c;
            }
          }
        }
        return undefined;
      })();
      if (!targetConn) {
        throw new RemoteStoreError("runner_offline");
      }
      await requireDevice(actor.owner, targetConn.runner);
      const requestId = `plg-${randomUUID()}`;
      const waitState = pluginBroker.register(requestId, targetConn.runner);
      let settled = false;
      const onPrematureClose = () => {
        if (!settled && !reply.raw.writableEnded) {
          pluginBroker.reject(requestId, "client_disconnected");
          waitState.catch(() => {});
        }
      };
      const onReqClose = () => {
        if (request.raw.aborted || request.raw.socket?.destroyed) {
          onPrematureClose();
        }
      };
      request.raw.once("aborted", onPrematureClose);
      request.raw.once("close", onReqClose);
      reply.raw.once("close", onPrematureClose);
      let state: PluginStatePayload;
      try {
        try {
          transmit(targetConn, {
            type: "plugin_command",
            request_id: requestId,
            action: "toggle",
            plugin_id: id,
            ...(enabled !== undefined ? { enabled } : {}),
          });
        } catch (err) {
          const code =
            err instanceof RemoteStoreError ? err.code : "runner_offline";
          pluginBroker.reject(requestId, code);
          waitState.catch(() => {});
          throw err;
        }
        state = await waitState;
      } finally {
        settled = true;
        request.raw.off("aborted", onPrematureClose);
        request.raw.off("close", onReqClose);
        reply.raw.off("close", onPrematureClose);
      }
      const plugin = state.plugins.find((p) => p.id === id);
      if (state.ok === false) {
        const code = state.error?.includes("not_found") ? 404 : 400;
        return reply.status(code).send({
          error: state.error ?? "plugin_toggle_failed",
          plugins: state.plugins,
        });
      }
      if (!plugin) throw new RemoteStoreError("plugin_not_found");
      return { plugin, plugins: state.plugins, runner: targetConn.runner };
    },
  );
}
