/**
 * Owner-indexed listener registry with backward-compatible wildcard support.
 *
 * Mirrors `ChangeBroker` (`events.ts`): owner-scoped listeners live in
 * `Map<string, Set<L>>` with empty-bucket pruning on unsubscribe, while
 * unscoped 1-argument callers live in a separate wildcard `Set<L>`.
 */
export class OwnerListenerRegistry<L extends (...args: never[]) => void> {
  readonly #byOwner = new Map<string, Set<L>>();
  readonly #wildcard = new Set<L>();

  subscribe(listener: L): () => void;
  subscribe(owner: string, listener: L): () => void;
  subscribe(ownerOrListener: string | L, listener?: L): () => void;
  subscribe(ownerOrListener: string | L, maybeListener?: L): () => void {
    if (typeof ownerOrListener === "function") {
      this.#wildcard.add(ownerOrListener);
      return () => {
        this.#wildcard.delete(ownerOrListener);
      };
    }
    if (maybeListener === undefined) {
      return () => {};
    }
    const owner = ownerOrListener;
    const listener = maybeListener;
    let bucket = this.#byOwner.get(owner);
    if (bucket === undefined) {
      bucket = new Set();
      this.#byOwner.set(owner, bucket);
    }
    bucket.add(listener);
    const registeredBucket = bucket;
    return () => {
      const current = this.#byOwner.get(owner);
      if (current === undefined || current !== registeredBucket) {
        return;
      }
      current.delete(listener);
      if (current.size === 0) {
        this.#byOwner.delete(owner);
      }
    };
  }

  notify(owner: string | undefined, ...args: Parameters<L>): void {
    if (owner === undefined) {
      if (this.#byOwner.size > 0) {
        for (const bucket of [...this.#byOwner.values()]) {
          this.#invokeBucket(bucket, args);
        }
      }
    } else {
      const bucket = this.#byOwner.get(owner);
      if (bucket !== undefined) {
        this.#invokeBucket(bucket, args);
      }
    }
    if (this.#wildcard.size > 0) {
      this.#invokeBucket(this.#wildcard, args);
    }
  }

  clear(): void {
    this.#byOwner.clear();
    this.#wildcard.clear();
  }

  get ownerBucketCount(): number {
    return this.#byOwner.size;
  }

  get wildcardCount(): number {
    return this.#wildcard.size;
  }

  #invokeBucket(bucket: Set<L>, args: Parameters<L>): void {
    // Copy first: a listener may unsubscribe itself while being notified.
    for (const listener of [...bucket]) {
      try {
        (listener as (...invokeArgs: Parameters<L>) => void)(...args);
      } catch {
        // Listener wakeup failures must never break caller lifecycle.
      }
    }
  }
}
