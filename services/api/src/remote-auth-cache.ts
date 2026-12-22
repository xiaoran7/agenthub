import type { FastifyRequest } from "fastify";
import {
  currentSessionDigest,
  currentSessionIdentity,
  type AccountStore,
  type SessionIdentity,
} from "./accounts.js";
import type { OwnerAuthenticator } from "./auth.js";
import { AuthenticationError } from "./auth.js";
import type { DeviceView, GatewayStore, RegisteredDevice } from "./store.js";

const MAX_SESSION_CACHE_ENTRIES = 512;
const MAX_DEVICE_CACHE_ENTRIES = 256;
const MAX_OWNER_LIST_CACHE_ENTRIES = 256;

interface CachedSession {
  identity: SessionIdentity | undefined;
  cachedAt: number;
}

interface CachedDevice {
  device: RegisteredDevice | undefined;
  cachedAt: number;
}

interface CachedDeviceList {
  devices: DeviceView[];
  cachedAt: number;
}

export interface ResolvedRemoteActor {
  readonly owner: string;
  readonly role: "owner" | "admin" | "member";
  readonly actorUserId?: string;
}

/**
 * Short-TTL read-through RAM cache for remote-endpoint authentication and
 * device lookup, avoiding repetitive PostgreSQL roundtrips on hot
 * `/v3/remote/*` requests while staying instantly revocable via
 * `invalidateSessions` / `invalidateDevice` / `invalidateOwnerDevices`.
 *
 * When a TTL is `<= 0` (the default in unit tests unless configured), caching
 * for that dimension is bypassed completely.
 */
export class RemoteAuthCache {
  private readonly sessions = new Map<string, CachedSession>();
  private readonly devicesById = new Map<string, CachedDevice>();
  private readonly devicesByOwner = new Map<string, CachedDeviceList>();
  private sessionEpoch = 0;

  constructor(
    private readonly accounts: AccountStore | undefined,
    private readonly devices: GatewayStore,
    private readonly auth: OwnerAuthenticator,
    private readonly now: () => Date,
    private readonly secureCookies: boolean,
    private readonly sessionTtlMs: number,
    private readonly deviceTtlMs: number,
  ) {}

  async resolveActor(request: FastifyRequest): Promise<ResolvedRemoteActor> {
    if (this.accounts !== undefined) {
      const digest = currentSessionDigest(request, this.secureCookies);
      if (digest !== undefined) {
        const nowDate = this.now();
        const nowMs = nowDate.getTime();
        if (this.sessionTtlMs > 0) {
          const hit = this.sessions.get(digest);
          if (hit !== undefined && nowMs - hit.cachedAt < this.sessionTtlMs) {
            if (hit.identity !== undefined) {
              return {
                owner: hit.identity.workspace_owner_id,
                role: hit.identity.role,
                actorUserId: hit.identity.actor_user_id,
              };
            }
            throw new AuthenticationError();
          }
        }
        const epoch = this.sessionEpoch;
        const identity = await currentSessionIdentity(
          this.accounts,
          request,
          nowDate,
          this.secureCookies,
        );
        if (
          this.sessionTtlMs > 0 &&
          identity !== undefined &&
          epoch === this.sessionEpoch
        ) {
          this.setBounded(
            this.sessions,
            digest,
            {
              identity,
              cachedAt: nowMs,
            },
            MAX_SESSION_CACHE_ENTRIES,
          );
        }
        if (identity !== undefined) {
          return {
            owner: identity.workspace_owner_id,
            role: identity.role,
            actorUserId: identity.actor_user_id,
          };
        }
        throw new AuthenticationError();
      }
    }
    return { owner: await this.auth.authenticate(request), role: "owner" };
  }

  async getRegisteredDevice(
    runner: string,
  ): Promise<RegisteredDevice | undefined> {
    if (this.deviceTtlMs <= 0) {
      return this.devices.getRegisteredDevice(runner);
    }
    const nowMs = this.now().getTime();
    const hit = this.devicesById.get(runner);
    if (hit !== undefined && nowMs - hit.cachedAt < this.deviceTtlMs) {
      return hit.device;
    }
    const device = await this.devices.getRegisteredDevice(runner);
    // Only cache active non-revoked devices so newly registered devices take effect immediately.
    if (device !== undefined && !device.revoked_at) {
      this.setBounded(
        this.devicesById,
        runner,
        { device, cachedAt: nowMs },
        MAX_DEVICE_CACHE_ENTRIES,
      );
    } else {
      this.devicesById.delete(runner);
    }
    return device;
  }

  async listDevices(owner: string): Promise<DeviceView[]> {
    if (this.deviceTtlMs <= 0) {
      return this.devices.listDevices(owner);
    }
    const nowMs = this.now().getTime();
    const hit = this.devicesByOwner.get(owner);
    if (hit !== undefined && nowMs - hit.cachedAt < this.deviceTtlMs) {
      return hit.devices;
    }
    const list = await this.devices.listDevices(owner);
    this.setBounded(
      this.devicesByOwner,
      owner,
      { devices: list, cachedAt: nowMs },
      MAX_OWNER_LIST_CACHE_ENTRIES,
    );
    return list;
  }

  invalidateSessions(): void {
    this.sessionEpoch += 1;
    this.sessions.clear();
  }

  invalidateDevice(runner: string, owner?: string): void {
    const existing = this.devicesById.get(runner);
    this.devicesById.delete(runner);
    if (owner !== undefined) {
      this.devicesByOwner.delete(owner);
    } else if (existing?.device?.owner_id !== undefined) {
      this.devicesByOwner.delete(existing.device.owner_id);
    } else {
      this.devicesByOwner.clear();
    }
  }

  invalidateOwnerDevices(owner?: string): void {
    if (owner === undefined) {
      this.devicesByOwner.clear();
      this.devicesById.clear();
      return;
    }
    this.devicesByOwner.delete(owner);
    for (const [id, entry] of this.devicesById) {
      if (entry.device?.owner_id === owner) {
        this.devicesById.delete(id);
      }
    }
  }

  private setBounded<K, V>(
    map: Map<K, V>,
    key: K,
    value: V,
    maxEntries: number,
  ): void {
    if (map.has(key)) {
      map.delete(key);
    } else if (map.size >= maxEntries) {
      const oldest = map.keys().next().value;
      if (oldest !== undefined) map.delete(oldest);
    }
    map.set(key, value);
  }
}
