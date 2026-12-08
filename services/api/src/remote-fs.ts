import { randomUUID } from "node:crypto";
import { isRemoteWorkspaceId } from "@agent-pulse/contracts";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { WebSocket } from "ws";
import {
  RemoteStoreError,
  requireOnlyKeys,
} from "./remote-store-validation.js";

export interface FsDirEntry {
  name: string;
  path: string;
  has_children?: boolean;
}

export interface FsResultPayload {
  type: "fs_result";
  request_id: string;
  ok: boolean;
  error?: string;
  current_path?: string;
  display_path?: string;
  parent_path?: string | null;
  home_path?: string;
  roots?: string[];
  entries?: FsDirEntry[];
  has_more?: boolean;
  created_path?: string;
  workspace_id?: string;
  label?: string;
}

const ASCII_CONTROL_RE = /[\u0000-\u001f\u007f]/u;
const UNC_OR_DEVICE_PREFIX_RE = /^(?:\/\/|\\\\)/u;
const TILDE_ESCAPE_RE = /^~[\\/](?:[\\/]|[A-Za-z]:)/u;
const WINDOWS_RESERVED_NAME_RE =
  /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/iu;

const FS_RESULT_KEYS = [
  "type",
  "request_id",
  "ok",
  "error",
  "current_path",
  "display_path",
  "parent_path",
  "home_path",
  "roots",
  "entries",
  "has_more",
  "created_path",
  "workspace_id",
  "label",
];
const FS_ENTRY_KEYS = ["name", "path", "has_children"];

export function validateFsPath(
  value: unknown,
  required: boolean,
): string | undefined {
  if (value === undefined || value === null || value === "") {
    if (required) throw new RemoteStoreError("invalid_fs_path");
    return undefined;
  }
  if (typeof value !== "string") throw new RemoteStoreError("invalid_fs_path");
  const trimmed = value.trim();
  if (!trimmed) {
    if (required) throw new RemoteStoreError("invalid_fs_path");
    return undefined;
  }
  if (
    trimmed.length > 1024 ||
    ASCII_CONTROL_RE.test(trimmed) ||
    UNC_OR_DEVICE_PREFIX_RE.test(trimmed) ||
    TILDE_ESCAPE_RE.test(trimmed)
  ) {
    throw new RemoteStoreError("invalid_fs_path");
  }
  const segments = trimmed.split(/[\\/]+/u);
  if (segments.some((seg) => seg === "..")) {
    throw new RemoteStoreError("invalid_fs_path");
  }
  return trimmed;
}

export function validateFsPrefix(value: unknown): string | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value !== "string") {
    throw new RemoteStoreError("invalid_fs_prefix");
  }
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  if (
    trimmed.length > 128 ||
    ASCII_CONTROL_RE.test(trimmed) ||
    trimmed.includes("/") ||
    trimmed.includes("\\")
  ) {
    throw new RemoteStoreError("invalid_fs_prefix");
  }
  return trimmed;
}

export function validateFolderName(value: unknown): string {
  if (typeof value !== "string") {
    throw new RemoteStoreError("invalid_folder_name");
  }
  const trimmed = value.trim();
  if (
    !trimmed ||
    trimmed.length > 120 ||
    trimmed === "." ||
    trimmed === ".." ||
    trimmed.endsWith(".") ||
    ASCII_CONTROL_RE.test(trimmed) ||
    /[\\/<>:"|?*]/u.test(trimmed) ||
    WINDOWS_RESERVED_NAME_RE.test(trimmed)
  ) {
    throw new RemoteStoreError("invalid_folder_name");
  }
  return trimmed;
}

export function parseFsResultFrame(
  frame: Record<string, unknown>,
): FsResultPayload {
  requireOnlyKeys(frame, FS_RESULT_KEYS, "invalid_fs_result");
  if (
    frame.type !== "fs_result" ||
    typeof frame.request_id !== "string" ||
    !frame.request_id.trim() ||
    frame.request_id.length > 128 ||
    frame.request_id.includes("\0") ||
    typeof frame.ok !== "boolean"
  ) {
    throw new RemoteStoreError("invalid_fs_result");
  }
  const optStr = (val: unknown, max: number): string | undefined => {
    if (val === undefined || val === null) return undefined;
    if (typeof val !== "string" || val.length > max || val.includes("\0")) {
      throw new RemoteStoreError("invalid_fs_result");
    }
    return val;
  };
  const errorStr = optStr(frame.error, 512);
  let entries: FsDirEntry[] | undefined;
  if (frame.entries !== undefined && frame.entries !== null) {
    if (!Array.isArray(frame.entries) || frame.entries.length > 256) {
      throw new RemoteStoreError("invalid_fs_result");
    }
    entries = frame.entries.map((raw) => {
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
        throw new RemoteStoreError("invalid_fs_result");
      }
      const obj = raw as Record<string, unknown>;
      requireOnlyKeys(obj, FS_ENTRY_KEYS, "invalid_fs_result");
      if (
        typeof obj.name !== "string" ||
        !obj.name ||
        obj.name.length > 256 ||
        obj.name.includes("\0") ||
        typeof obj.path !== "string" ||
        !obj.path ||
        obj.path.length > 1024 ||
        obj.path.includes("\0")
      ) {
        throw new RemoteStoreError("invalid_fs_result");
      }
      if (
        obj.has_children !== undefined &&
        obj.has_children !== null &&
        typeof obj.has_children !== "boolean"
      ) {
        throw new RemoteStoreError("invalid_fs_result");
      }
      return {
        name: obj.name,
        path: obj.path,
        ...(typeof obj.has_children === "boolean"
          ? { has_children: obj.has_children }
          : {}),
      };
    });
  }
  let roots: string[] | undefined;
  if (frame.roots !== undefined && frame.roots !== null) {
    if (!Array.isArray(frame.roots) || frame.roots.length > 64) {
      throw new RemoteStoreError("invalid_fs_result");
    }
    roots = frame.roots.map((r) => {
      if (typeof r !== "string" || !r || r.length > 256 || r.includes("\0")) {
        throw new RemoteStoreError("invalid_fs_result");
      }
      return r;
    });
  }
  if (
    frame.has_more !== undefined &&
    frame.has_more !== null &&
    typeof frame.has_more !== "boolean"
  ) {
    throw new RemoteStoreError("invalid_fs_result");
  }
  const workspaceId = optStr(frame.workspace_id, 256);
  if (workspaceId !== undefined && !isRemoteWorkspaceId(workspaceId)) {
    throw new RemoteStoreError("invalid_fs_result");
  }
  const currentPath = optStr(frame.current_path, 1024);
  const displayPath = optStr(frame.display_path, 1024);
  const parentPath =
    frame.parent_path === null ? null : optStr(frame.parent_path, 1024);
  const homePath = optStr(frame.home_path, 1024);
  const createdPath = optStr(frame.created_path, 1024);
  const label = optStr(frame.label, 160);

  return {
    type: "fs_result",
    request_id: frame.request_id,
    ok: frame.ok,
    ...(errorStr !== undefined ? { error: errorStr } : {}),
    ...(currentPath !== undefined ? { current_path: currentPath } : {}),
    ...(displayPath !== undefined ? { display_path: displayPath } : {}),
    ...(parentPath !== undefined ? { parent_path: parentPath } : {}),
    ...(homePath !== undefined ? { home_path: homePath } : {}),
    ...(roots !== undefined ? { roots } : {}),
    ...(entries !== undefined ? { entries } : {}),
    ...(typeof frame.has_more === "boolean"
      ? { has_more: frame.has_more }
      : {}),
    ...(createdPath !== undefined ? { created_path: createdPath } : {}),
    ...(workspaceId !== undefined ? { workspace_id: workspaceId } : {}),
    ...(label !== undefined ? { label } : {}),
  };
}

interface PendingFsCommand {
  owner: string;
  runner: string;
  generation: string;
  resolve: (result: FsResultPayload) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

const MAX_PENDING_PER_RUNNER = 8;
const MAX_PENDING_GLOBAL = 256;

export class PendingFsCommandBroker {
  private readonly pending = new Map<string, PendingFsCommand>();

  register(
    requestId: string,
    owner: string,
    runner: string,
    generation: string,
    timeoutMs: number = 20_000,
  ): Promise<FsResultPayload> {
    if (this.pending.has(requestId)) {
      throw new RemoteStoreError("fs_request_conflict");
    }
    if (this.pending.size >= MAX_PENDING_GLOBAL) {
      throw new RemoteStoreError("fs_busy");
    }
    let forRunner = 0;
    for (const entry of this.pending.values()) {
      if (entry.runner === runner) forRunner += 1;
    }
    if (forRunner >= MAX_PENDING_PER_RUNNER) {
      throw new RemoteStoreError("fs_busy");
    }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(requestId);
        reject(new RemoteStoreError("fs_action_timeout"));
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
    result: FsResultPayload,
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
    clearTimeout(entry.timer);
    this.pending.delete(result.request_id);
    entry.resolve(result);
    return true;
  }

  cancel(requestId: string): void {
    const entry = this.pending.get(requestId);
    if (!entry) return;
    clearTimeout(entry.timer);
    this.pending.delete(requestId);
    entry.reject(new RemoteStoreError("fs_request_aborted"));
  }

  reject(requestId: string, code: string): void {
    const entry = this.pending.get(requestId);
    if (!entry) return;
    clearTimeout(entry.timer);
    this.pending.delete(requestId);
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
    clearTimeout(entry.timer);
    this.pending.delete(requestId);
    entry.reject(new RemoteStoreError(code));
    return true;
  }

  rejectForRunner(runner: string, code: string): void {
    for (const [reqId, entry] of [...this.pending.entries()]) {
      if (entry.runner !== runner) continue;
      clearTimeout(entry.timer);
      this.pending.delete(reqId);
      entry.reject(new RemoteStoreError(code));
    }
  }

  rejectAll(code: string): void {
    for (const [reqId, entry] of [...this.pending.entries()]) {
      clearTimeout(entry.timer);
      this.pending.delete(reqId);
      entry.reject(new RemoteStoreError(code));
    }
  }
}

export interface FsRouteConn {
  socket: WebSocket;
  owner: string;
  runner: string;
  generation: string;
  supportsRemoteFs?: boolean;
}

export interface FsRoutesDeps<C extends FsRouteConn> {
  app: FastifyInstance;
  connections: ReadonlyMap<string, C>;
  fsBroker: PendingFsCommandBroker;
  resolveActor: (
    request: FastifyRequest,
  ) => Promise<{ owner: string; role: "owner" | "admin" | "member" }>;
  requireDevice: (owner: string, runner: string) => Promise<unknown>;
  registerAuthorizedWorkspace: (
    owner: string,
    runner: string,
    generation: string,
    workspaceId: string,
    label?: string,
  ) => void;
  transmit: (conn: C, value: unknown) => void;
}

function requireAdminOrOwner(role: "owner" | "admin" | "member"): void {
  if (role !== "owner" && role !== "admin") {
    throw new RemoteStoreError("workspace_permission_denied");
  }
}

export function registerRemoteFsRoutes<C extends FsRouteConn>(
  deps: FsRoutesDeps<C>,
): void {
  const {
    app,
    connections,
    fsBroker,
    resolveActor,
    requireDevice,
    registerAuthorizedWorkspace,
    transmit,
  } = deps;

  const requireFsConn = (owner: string, runner: string): C => {
    const conn = connections.get(runner);
    if (!conn || conn.owner !== owner || conn.socket.readyState !== 1) {
      throw new RemoteStoreError("runner_offline");
    }
    if (!conn.supportsRemoteFs) {
      throw new RemoteStoreError("runner_upgrade_required");
    }
    return conn;
  };

  const dispatch = async (
    request: FastifyRequest,
    reply: FastifyReply,
    conn: C,
    command: Record<string, unknown>,
  ): Promise<FsResultPayload> => {
    const requestId = `fs-${randomUUID()}`;
    const waitResult = fsBroker.register(
      requestId,
      conn.owner,
      conn.runner,
      conn.generation,
    );
    const onAbort = () => {
      if (!reply.raw.writableEnded) {
        fsBroker.cancel(requestId);
        waitResult.catch(() => {});
      }
    };
    request.raw.once("close", onAbort);
    try {
      transmit(conn, {
        type: "fs_command",
        request_id: requestId,
        ...command,
      });
      return await waitResult;
    } catch (err) {
      const code =
        err instanceof RemoteStoreError ? err.code : "runner_offline";
      fsBroker.reject(requestId, code);
      waitResult.catch(() => {});
      throw err;
    } finally {
      request.raw.off("close", onAbort);
    }
  };

  app.get<{
    Params: { runner: string };
    Querystring: Record<string, unknown>;
  }>("/v3/remote/runners/:runner/fs/dirs", async (request, reply) => {
    const actor = await resolveActor(request);
    requireAdminOrOwner(actor.role);
    const { runner } = request.params;
    await requireDevice(actor.owner, runner);
    if (request.query && typeof request.query === "object") {
      requireOnlyKeys(
        request.query as Record<string, unknown>,
        ["path", "prefix"],
        "invalid_fs_path",
      );
    }
    const path = validateFsPath(request.query?.path, false);
    const prefix = validateFsPrefix(request.query?.prefix);
    const conn = requireFsConn(actor.owner, runner);
    const result = await dispatch(request, reply, conn, {
      action: "list",
      ...(path !== undefined ? { path } : {}),
      ...(prefix !== undefined ? { prefix } : {}),
    });
    return reply.status(result.ok ? 200 : 400).send({
      ok: result.ok,
      ...(result.error ? { error: result.error } : {}),
      ...(result.current_path !== undefined
        ? { current_path: result.current_path }
        : {}),
      ...(result.display_path !== undefined
        ? { display_path: result.display_path }
        : {}),
      ...(result.parent_path !== undefined
        ? { parent_path: result.parent_path }
        : {}),
      ...(result.home_path !== undefined
        ? { home_path: result.home_path }
        : {}),
      ...(result.roots !== undefined ? { roots: result.roots } : {}),
      ...(result.entries !== undefined ? { entries: result.entries } : {}),
      ...(result.has_more !== undefined ? { has_more: result.has_more } : {}),
    });
  });

  app.post<{ Params: { runner: string }; Body: unknown }>(
    "/v3/remote/runners/:runner/fs/mkdir",
    async (request, reply) => {
      const actor = await resolveActor(request);
      requireAdminOrOwner(actor.role);
      const { runner } = request.params;
      await requireDevice(actor.owner, runner);
      if (
        !request.body ||
        typeof request.body !== "object" ||
        Array.isArray(request.body)
      ) {
        throw new RemoteStoreError("invalid_body");
      }
      const body = request.body as Record<string, unknown>;
      requireOnlyKeys(body, ["path", "name"], "invalid_body");
      const path = validateFsPath(body.path, true);
      const name = validateFolderName(body.name);
      const conn = requireFsConn(actor.owner, runner);
      const result = await dispatch(request, reply, conn, {
        action: "mkdir",
        path,
        name,
      });
      return reply.status(result.ok ? 200 : 400).send({
        ok: result.ok,
        ...(result.error ? { error: result.error } : {}),
        ...(result.created_path !== undefined
          ? { created_path: result.created_path }
          : {}),
      });
    },
  );

  app.post<{ Params: { runner: string }; Body: unknown }>(
    "/v3/remote/runners/:runner/fs/select",
    async (request, reply) => {
      const actor = await resolveActor(request);
      requireAdminOrOwner(actor.role);
      const { runner } = request.params;
      await requireDevice(actor.owner, runner);
      if (
        !request.body ||
        typeof request.body !== "object" ||
        Array.isArray(request.body)
      ) {
        throw new RemoteStoreError("invalid_body");
      }
      const body = request.body as Record<string, unknown>;
      requireOnlyKeys(body, ["path"], "invalid_body");
      const path = validateFsPath(body.path, true);
      const conn = requireFsConn(actor.owner, runner);
      const result = await dispatch(request, reply, conn, {
        action: "select",
        path,
      });
      if (result.ok) {
        if (!result.workspace_id) {
          throw new RemoteStoreError("invalid_fs_result");
        }
        registerAuthorizedWorkspace(
          actor.owner,
          runner,
          conn.generation,
          result.workspace_id,
          result.label,
        );
      }
      return reply.status(result.ok ? 200 : 400).send({
        ok: result.ok,
        ...(result.error ? { error: result.error } : {}),
        ...(result.workspace_id !== undefined
          ? { workspace_id: result.workspace_id }
          : {}),
        ...(result.label !== undefined ? { label: result.label } : {}),
        ...(result.display_path !== undefined
          ? { display_path: result.display_path }
          : {}),
      });
    },
  );
}

export function dispatchFsResultFrame(
  broker: PendingFsCommandBroker,
  owner: string,
  runner: string,
  generation: string,
  frame: Record<string, unknown>,
): void {
  let result: FsResultPayload;
  try {
    result = parseFsResultFrame(frame);
  } catch {
    if (typeof frame.request_id === "string" && frame.request_id.trim()) {
      broker.rejectForConnection(
        owner,
        runner,
        generation,
        frame.request_id,
        "invalid_fs_result",
      );
    }
    return;
  }
  broker.resolve(owner, runner, generation, result);
}
