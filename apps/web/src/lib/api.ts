import type { PanelConfig } from "./config";
import type { DeviceRecord } from "./types";

/**
 * The identity a gateway request carries.
 *
 * The signed-in account's id is the real identity; the panel config's id is
 * only the fallback for a Gateway running without accounts. Passing the
 * identity explicitly keeps every call site from silently falling back to the
 * fallback and reading another owner's devices.
 */
export interface GatewayIdentity {
  userId: string;
}

export class ApiError extends Error {
  /** HTTP status; 0 means the request never reached the gateway. */
  readonly status: number;
  /** Stable gateway error code, or a client-side classification. */
  readonly code: string;

  constructor(status: number, code: string) {
    super(`gateway request failed: ${status} ${code}`);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
  }
}

export function devicesUrl(base: string): string {
  return `${base}/v1/devices`;
}

import type {
  AgentPlugin,
  PluginActionRequest,
  RemotePluginsResponse,
} from "@agent-pulse/contracts";

export function deviceBindingsUrl(base: string): string {
  return `${base}/v1/device-bindings`;
}

export function deviceUrl(base: string, deviceId: string): string {
  return `${base}/v1/devices/${encodeURIComponent(deviceId)}`;
}

export function pushKeyUrl(base: string): string {
  return `${base}/v1/push/key`;
}

export function pushSubscriptionsUrl(base: string): string {
  return `${base}/v1/push/subscriptions`;
}

export function describeApiError(error: unknown): string {
  if (!(error instanceof ApiError)) {
    return "未知错误";
  }
  if (error.status === 0) {
    return "无法连接网关";
  }
  if (error.code === "authentication_required") {
    return "网关访问令牌缺失或无效，请检查服务端配置";
  }
  if (error.status === 401 || error.status === 403) {
    return "网关拒绝了当前身份";
  }
  if (error.status >= 500) {
    return "网关内部错误";
  }
  return `网关返回错误（${error.status} ${error.code}）`;
}

async function fetchJson<T>(
  url: string,
  identity: GatewayIdentity,
): Promise<T> {
  let response: Response;
  try {
    response = await fetch(url, {
      headers: { "x-user-id": identity.userId },
      cache: "no-store",
    });
  } catch {
    throw new ApiError(0, "network_error");
  }
  if (!response.ok) {
    throw new ApiError(response.status, await errorCode(response));
  }
  return (await response.json()) as T;
}

async function sendJson(
  url: string,
  identity: GatewayIdentity,
  method: "POST" | "DELETE",
  body: unknown,
): Promise<void> {
  let response: Response;
  try {
    response = await fetch(url, {
      method,
      headers: {
        "x-user-id": identity.userId,
        "content-type": "application/json",
      },
      body: JSON.stringify(body),
      cache: "no-store",
    });
  } catch {
    throw new ApiError(0, "network_error");
  }
  if (!response.ok) {
    throw new ApiError(response.status, await errorCode(response));
  }
}

async function errorCode(response: Response): Promise<string> {
  try {
    const body: unknown = await response.json();
    if (
      typeof body === "object" &&
      body !== null &&
      "error" in body &&
      typeof body.error === "string"
    ) {
      return body.error;
    }
  } catch {
    // Keep the generic classification when the body is not JSON.
  }
  return "http_error";
}

export async function fetchPushKey(
  config: PanelConfig,
  identity: GatewayIdentity,
): Promise<string> {
  const body = await fetchJson<{ public_key: string }>(
    pushKeyUrl(config.gatewayBase),
    identity,
  );
  return body.public_key;
}

export async function savePushSubscription(
  config: PanelConfig,
  identity: GatewayIdentity,
  subscription: PushSubscriptionJSON,
): Promise<void> {
  await sendJson(pushSubscriptionsUrl(config.gatewayBase), identity, "POST", {
    endpoint: subscription.endpoint,
    keys: {
      p256dh: subscription.keys?.p256dh,
      auth: subscription.keys?.auth,
    },
  });
}

export async function deletePushSubscription(
  config: PanelConfig,
  identity: GatewayIdentity,
  endpoint: string,
): Promise<void> {
  await sendJson(pushSubscriptionsUrl(config.gatewayBase), identity, "DELETE", {
    endpoint,
  });
}

export async function fetchDevices(
  config: PanelConfig,
  identity: GatewayIdentity,
): Promise<DeviceRecord[]> {
  const body = await fetchJson<{ devices: DeviceRecord[] }>(
    devicesUrl(config.gatewayBase),
    identity,
  );
  return body.devices;
}

export interface DeviceBinding {
  binding_code: string;
  expires_at: string;
}

export async function createDeviceBinding(
  config: PanelConfig,
  identity: GatewayIdentity,
): Promise<DeviceBinding> {
  let response: Response;
  try {
    response = await fetch(deviceBindingsUrl(config.gatewayBase), {
      method: "POST",
      headers: {
        "x-user-id": identity.userId,
        "content-type": "application/json",
      },
      body: JSON.stringify({ expires_in_seconds: 600 }),
      cache: "no-store",
    });
  } catch {
    throw new ApiError(0, "network_error");
  }
  if (!response.ok) {
    throw new ApiError(response.status, await errorCode(response));
  }
  return (await response.json()) as DeviceBinding;
}

export async function revokeDevice(
  config: PanelConfig,
  identity: GatewayIdentity,
  deviceId: string,
): Promise<void> {
  let response: Response;
  try {
    response = await fetch(deviceUrl(config.gatewayBase, deviceId), {
      method: "DELETE",
      headers: { "x-user-id": identity.userId },
      cache: "no-store",
    });
  } catch {
    throw new ApiError(0, "network_error");
  }
  if (!response.ok) {
    throw new ApiError(response.status, await errorCode(response));
  }
}

export function pluginsUrl(base: string, runnerId?: string): string {
  const qs = runnerId ? `?runner=${encodeURIComponent(runnerId)}` : "";
  return `${base}/v3/remote/plugins${qs}`;
}

export function runnerPluginActionUrl(base: string, runnerId: string): string {
  return `${base}/v3/remote/runners/${encodeURIComponent(runnerId)}/plugins/action`;
}

export async function fetchRemotePlugins(
  config: PanelConfig,
  identity: GatewayIdentity,
  runnerId?: string,
): Promise<RemotePluginsResponse> {
  const body = await fetchJson<{
    plugins?: AgentPlugin[];
    runners?: RemotePluginsResponse["runners"];
  }>(pluginsUrl(config.gatewayBase, runnerId), identity);
  return {
    plugins: Array.isArray(body.plugins) ? body.plugins : [],
    runners: Array.isArray(body.runners) ? body.runners : [],
  };
}

export interface PluginActionResponse {
  ok: boolean;
  runner: string;
  registry_url?: string;
  plugins: AgentPlugin[];
  error?: string;
}

function normalizePluginActionResponse(
  record: Record<string, unknown>,
  runnerId: string,
  ok: boolean,
): PluginActionResponse {
  return {
    ok,
    runner: typeof record.runner === "string" ? record.runner : runnerId,
    ...(typeof record.registry_url === "string"
      ? { registry_url: record.registry_url }
      : {}),
    plugins: record.plugins as AgentPlugin[],
    ...(typeof record.error === "string" ? { error: record.error } : {}),
  };
}

export async function sendPluginAction(
  config: PanelConfig,
  identity: GatewayIdentity,
  runnerId: string,
  action: PluginActionRequest,
): Promise<PluginActionResponse> {
  let response: Response;
  try {
    response = await fetch(
      runnerPluginActionUrl(config.gatewayBase, runnerId),
      {
        method: "POST",
        headers: {
          "x-user-id": identity.userId,
          "content-type": "application/json",
        },
        body: JSON.stringify(action),
        cache: "no-store",
      },
    );
  } catch {
    throw new ApiError(0, "network_error");
  }
  if (!response.ok) {
    if (response.status === 400) {
      let body: unknown;
      try {
        body = await response.json();
      } catch {
        throw new ApiError(response.status, "http_error");
      }
      if (
        typeof body === "object" &&
        body !== null &&
        "ok" in body &&
        body.ok === false &&
        "plugins" in body &&
        Array.isArray(body.plugins)
      ) {
        return normalizePluginActionResponse(
          body as Record<string, unknown>,
          runnerId,
          false,
        );
      }
      const code =
        typeof body === "object" &&
        body !== null &&
        "error" in body &&
        typeof body.error === "string"
          ? body.error
          : "http_error";
      throw new ApiError(response.status, code);
    }
    throw new ApiError(response.status, await errorCode(response));
  }
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    throw new ApiError(500, "invalid_response");
  }
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    throw new ApiError(500, "invalid_response");
  }
  const record = body as Record<string, unknown>;
  if (typeof record.ok !== "boolean") {
    throw new ApiError(500, "invalid_response");
  }
  if (record.ok === false) {
    if (Array.isArray(record.plugins)) {
      return normalizePluginActionResponse(record, runnerId, false);
    }
    const code =
      typeof record.error === "string" && record.error.trim().length > 0
        ? record.error.trim()
        : "invalid_response";
    throw new ApiError(400, code);
  }
  if (!Array.isArray(record.plugins)) {
    throw new ApiError(500, "invalid_response");
  }
  return normalizePluginActionResponse(record, runnerId, true);
}
