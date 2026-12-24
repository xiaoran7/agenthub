import { RemoteStoreError } from "./remote-event-validation.js";

export interface PendingRpcBrokerOptions {
  maxTotal?: number;
  maxPerRunner?: number;
  conflictCode?: string;
  busyCode: string;
  timeoutCode: string;
  rejectSync: boolean;
}

interface PendingRpcEntry<TResult, TMeta> {
  runner: string;
  meta: TMeta;
  resolve: (result: TResult) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

export class PendingRpcBroker<TResult, TMeta = undefined> {
  private readonly pending = new Map<string, PendingRpcEntry<TResult, TMeta>>();
  private readonly runnerCounts = new Map<string, number>();

  constructor(private readonly options: PendingRpcBrokerOptions) {}

  get pendingCount(): number {
    return this.pending.size;
  }

  runnerPendingCount(runner: string): number {
    return this.runnerCounts.get(runner) ?? 0;
  }

  private fail<T>(code: string): Promise<T> {
    const err = new RemoteStoreError(code);
    if (this.options.rejectSync) throw err;
    return Promise.reject(err);
  }

  private removeEntry(
    requestId: string,
  ): PendingRpcEntry<TResult, TMeta> | undefined {
    const entry = this.pending.get(requestId);
    if (!entry) return undefined;
    clearTimeout(entry.timer);
    this.pending.delete(requestId);
    const prev = this.runnerCounts.get(entry.runner) ?? 0;
    if (prev <= 1) this.runnerCounts.delete(entry.runner);
    else this.runnerCounts.set(entry.runner, prev - 1);
    return entry;
  }

  register(
    requestId: string,
    runner: string,
    timeoutMs: number,
    meta: TMeta,
  ): Promise<TResult> {
    if (this.pending.has(requestId)) {
      if (this.options.conflictCode !== undefined) {
        return this.fail(this.options.conflictCode);
      }
      this.removeEntry(requestId);
    }
    const runnerActive = this.runnerCounts.get(runner) ?? 0;
    if (
      (this.options.maxTotal !== undefined &&
        this.pending.size >= this.options.maxTotal) ||
      (this.options.maxPerRunner !== undefined &&
        runnerActive >= this.options.maxPerRunner)
    ) {
      return this.fail(this.options.busyCode);
    }
    return new Promise<TResult>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.removeEntry(requestId);
        reject(new RemoteStoreError(this.options.timeoutCode));
      }, timeoutMs);
      timer.unref?.();
      this.pending.set(requestId, { runner, meta, resolve, reject, timer });
      this.runnerCounts.set(runner, runnerActive + 1);
    });
  }

  resolveMatching(
    requestId: string,
    predicate: (runner: string, meta: TMeta) => boolean,
    result: TResult,
    validate?: (meta: TMeta) => string | undefined,
  ): boolean {
    const entry = this.pending.get(requestId);
    if (!entry || !predicate(entry.runner, entry.meta)) return false;
    this.removeEntry(requestId);
    const errorCode = validate?.(entry.meta);
    if (errorCode) {
      entry.reject(new RemoteStoreError(errorCode));
      return true;
    }
    entry.resolve(result);
    return true;
  }

  cancel(requestId: string, rejectCode?: string): void {
    const entry = this.removeEntry(requestId);
    if (entry && rejectCode !== undefined) {
      entry.reject(new RemoteStoreError(rejectCode));
    }
  }

  reject(requestId: string, code: string): void {
    this.cancel(requestId, code);
  }

  rejectMatching(
    requestId: string,
    predicate: (runner: string, meta: TMeta) => boolean,
    code: string,
  ): boolean {
    const entry = this.pending.get(requestId);
    if (!entry || !predicate(entry.runner, entry.meta)) return false;
    this.removeEntry(requestId);
    entry.reject(new RemoteStoreError(code));
    return true;
  }

  rejectForRunner(runner: string, code: string): void {
    for (const [reqId, entry] of [...this.pending.entries()]) {
      if (entry.runner !== runner) continue;
      this.removeEntry(reqId);
      entry.reject(new RemoteStoreError(code));
    }
  }

  rejectAll(code: string): void {
    for (const [reqId, entry] of [...this.pending.entries()]) {
      this.removeEntry(reqId);
      entry.reject(new RemoteStoreError(code));
    }
  }
}
