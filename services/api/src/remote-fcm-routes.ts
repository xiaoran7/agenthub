import type { FastifyInstance, FastifyRequest } from "fastify";

import type { ResolvedRemoteActor } from "./remote-auth-cache.js";
import type { RemoteFcmDispatcher } from "./remote-fcm.js";
import {
  validateFcmToken,
  type RemoteFcmTokenStore,
} from "./remote-fcm-store.js";

export interface RegisterRemoteFcmRoutesOptions {
  readonly app: FastifyInstance;
  readonly tokenStore: RemoteFcmTokenStore;
  readonly dispatcher: RemoteFcmDispatcher;
  readonly resolveActor: (
    request: FastifyRequest,
  ) => Promise<ResolvedRemoteActor>;
}

export function registerRemoteFcmRoutes({
  app,
  tokenStore,
  dispatcher,
  resolveActor,
}: RegisterRemoteFcmRoutesOptions): void {
  app.get("/v3/remote/push/fcm/status", async (request) => {
    const actor = await resolveActor(request);
    const registeredDevices = tokenStore.countForOwner(
      actor.owner,
      actor.actorUserId,
    );
    if (actor.role !== "member" && actor.actorUserId !== undefined) {
      return {
        enabled: dispatcher.isEnabled(),
        registered_devices: registeredDevices,
        workspace_registered_devices: tokenStore.countForOwner(actor.owner),
      };
    }
    return {
      enabled: dispatcher.isEnabled(),
      registered_devices: registeredDevices,
    };
  });

  app.post("/v3/remote/push/fcm/register", async (request, reply) => {
    const actor = await resolveActor(request);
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
    const ok = tokenStore.upsert(
      actor.owner,
      token,
      body.device_label,
      body.platform,
      undefined,
      {
        subscriberUserId: actor.actorUserId,
        role: actor.role,
      },
    );
    if (!ok) {
      return reply.status(403).send({ error: "workspace_permission_denied" });
    }
    return reply.send({
      ok: true,
      enabled: dispatcher.isEnabled(),
      registered_devices: tokenStore.countForOwner(
        actor.owner,
        actor.actorUserId,
      ),
    });
  });

  app.post("/v3/remote/push/fcm/unregister", async (request, reply) => {
    const actor = await resolveActor(request);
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
    const subscriberFilter =
      actor.role === "member" ? actor.actorUserId : undefined;
    const removed = tokenStore.remove(actor.owner, token, subscriberFilter);
    return reply.send({
      ok: true,
      removed,
      registered_devices: tokenStore.countForOwner(
        actor.owner,
        actor.actorUserId,
      ),
    });
  });

  app.post("/v3/remote/push/fcm/test", async (request, reply) => {
    const actor = await resolveActor(request);
    const testScope = actor.actorUserId;
    if (!dispatcher.isEnabled()) {
      return reply.status(503).send({
        ok: false,
        error: "fcm_not_configured",
        enabled: false,
        registered_devices: tokenStore.countForOwner(actor.owner, testScope),
      });
    }
    const summary = await dispatcher.sendTestPush(actor.owner, testScope);
    return reply.send({
      ok: summary.sent > 0,
      ...summary,
      registered_devices: tokenStore.countForOwner(actor.owner, testScope),
    });
  });
}
