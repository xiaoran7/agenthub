import type { FastifyInstance, FastifyRequest } from "fastify";

import type { RemoteFcmDispatcher } from "./remote-fcm.js";
import {
  validateFcmToken,
  type RemoteFcmTokenStore,
} from "./remote-fcm-store.js";

export interface RegisterRemoteFcmRoutesOptions {
  readonly app: FastifyInstance;
  readonly tokenStore: RemoteFcmTokenStore;
  readonly dispatcher: RemoteFcmDispatcher;
  readonly resolveOwner: (request: FastifyRequest) => Promise<string>;
}

export function registerRemoteFcmRoutes({
  app,
  tokenStore,
  dispatcher,
  resolveOwner,
}: RegisterRemoteFcmRoutesOptions): void {
  app.get("/v3/remote/push/fcm/status", async (request) => {
    const owner = await resolveOwner(request);
    return {
      enabled: dispatcher.isEnabled(),
      registered_devices: tokenStore.countForOwner(owner),
    };
  });

  app.post("/v3/remote/push/fcm/register", async (request, reply) => {
    const owner = await resolveOwner(request);
    const body =
      typeof request.body === "object" &&
      request.body !== null &&
      !Array.isArray(request.body)
        ? (request.body as Record<string, unknown>)
        : {};
    const token = validateFcmToken(body.token);
    if (!token) {
      return reply.status(400).send({ error: "invalid_fcm_token" });
    }
    tokenStore.upsert(owner, token, body.device_label, body.platform);
    return reply.send({
      ok: true,
      enabled: dispatcher.isEnabled(),
      registered_devices: tokenStore.countForOwner(owner),
    });
  });

  app.post("/v3/remote/push/fcm/unregister", async (request, reply) => {
    const owner = await resolveOwner(request);
    const body =
      typeof request.body === "object" &&
      request.body !== null &&
      !Array.isArray(request.body)
        ? (request.body as Record<string, unknown>)
        : {};
    const token = validateFcmToken(body.token);
    if (!token) {
      return reply.status(400).send({ error: "invalid_fcm_token" });
    }
    const removed = tokenStore.remove(owner, token);
    return reply.send({
      ok: true,
      removed,
      registered_devices: tokenStore.countForOwner(owner),
    });
  });

  app.post("/v3/remote/push/fcm/test", async (request, reply) => {
    const owner = await resolveOwner(request);
    if (!dispatcher.isEnabled()) {
      return reply.status(503).send({
        ok: false,
        error: "fcm_not_configured",
        enabled: false,
        registered_devices: tokenStore.countForOwner(owner),
      });
    }
    const summary = await dispatcher.sendTestPush(owner);
    return reply.send({
      ok: summary.sent > 0,
      ...summary,
      registered_devices: tokenStore.countForOwner(owner),
    });
  });
}
