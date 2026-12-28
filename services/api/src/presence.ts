import { OwnerListenerRegistry } from "./owner-listeners.js";

/**
 * Which Runners currently hold an authenticated v3 stream.
 *
 * Presence is a property of the live connection, not of the database. The
 * `web`/`daemon` Runner keeps a WebSocket open and never calls the HTTP
 * heartbeat endpoint, so `last_seen_at` stops advancing after pairing and the
 * device list reported a connected Runner as offline forever. The console and
 * the device list read this set, so the two surfaces cannot disagree.
 */
export type PresenceChangeListener = (
  runner: string,
  online: boolean,
  owner?: string,
) => void;

export class RunnerPresence {
  readonly #online = new Set<string>();
  readonly #owners = new Map<string, string>();
  readonly #offlineTimers = new Map<string, ReturnType<typeof setTimeout>>();
  readonly #listeners = new OwnerListenerRegistry<PresenceChangeListener>();

  onChange(listener: PresenceChangeListener): () => void;
  onChange(owner: string, listener: PresenceChangeListener): () => void;
  onChange(
    ownerOrListener: string | PresenceChangeListener,
    listener?: PresenceChangeListener,
  ): () => void {
    return this.#listeners.subscribe(ownerOrListener, listener);
  }

  #emit(runner: string, online: boolean, owner?: string): void {
    this.#listeners.notify(owner, runner, online, owner);
  }

  markOnline(runner: string, owner?: string): boolean {
    const pending = this.#offlineTimers.get(runner);
    if (pending !== undefined) {
      clearTimeout(pending);
      this.#offlineTimers.delete(runner);
    }
    if (owner !== undefined) {
      this.#owners.set(runner, owner);
    }
    const wasOnline = this.#online.has(runner);
    this.#online.add(runner);
    if (!wasOnline) {
      this.#emit(runner, true, owner ?? this.#owners.get(runner));
    }
    return !wasOnline;
  }

  markOffline(runner: string, owner?: string): boolean {
    const pending = this.#offlineTimers.get(runner);
    if (pending !== undefined) {
      clearTimeout(pending);
      this.#offlineTimers.delete(runner);
    }
    const resolvedOwner = owner ?? this.#owners.get(runner);
    const removed = this.#online.delete(runner);
    this.#owners.delete(runner);
    if (removed) {
      this.#emit(runner, false, resolvedOwner);
    }
    return removed;
  }

  scheduleOffline(
    runner: string,
    graceMs: number,
    onOffline?: () => void,
    owner?: string,
  ): void {
    if (owner !== undefined) {
      this.#owners.set(runner, owner);
    }
    if (graceMs <= 0) {
      if (this.markOffline(runner, owner)) {
        onOffline?.();
      }
      return;
    }
    const existing = this.#offlineTimers.get(runner);
    if (existing !== undefined) {
      clearTimeout(existing);
    }
    const timer = setTimeout(() => {
      this.#offlineTimers.delete(runner);
      const resolvedOwner = owner ?? this.#owners.get(runner);
      if (this.#online.delete(runner)) {
        this.#owners.delete(runner);
        this.#emit(runner, false, resolvedOwner);
        onOffline?.();
      }
    }, graceMs);
    timer.unref();
    this.#offlineTimers.set(runner, timer);
  }

  close(): void {
    for (const timer of this.#offlineTimers.values()) {
      clearTimeout(timer);
    }
    this.#offlineTimers.clear();
    this.#owners.clear();
    this.#listeners.clear();
  }

  isOnline(runner: string): boolean {
    return this.#online.has(runner);
  }
}
