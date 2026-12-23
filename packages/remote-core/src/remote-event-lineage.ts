import type { ConversationItem, RemoteEvent } from "./remote-types.js";

const MAX_LINEAGE_HOPS = 64;

/**
 * Immutable append-chain node attached via WeakMap to arrays returned by
 * `mergeMonotonicEvents`. Each call allocates a distinct node object so
 * React StrictMode double-invocations always produce separate branches.
 */
export interface AppendNode {
  readonly parent: AppendNode | null;
  readonly length: number;
  readonly first: RemoteEvent | undefined;
  readonly last: RemoteEvent | undefined;
  readonly maxCursor: number;
  readonly trimmed: boolean;
}

const eventLineage = new WeakMap<RemoteEvent[], AppendNode>();

export function isNonEmptyHistorySnapshot(ev: RemoteEvent): boolean {
  const native = ev.payload.event;
  return (
    native?.kind === "history/snapshot" &&
    Array.isArray(native.raw?.params?.items) &&
    (native.raw.params.items as unknown[]).length > 0
  );
}

export function recordAppendNode(
  events: RemoteEvent[],
  parent: AppendNode | null,
  maxCursor: number,
  trimmed: boolean,
): AppendNode {
  const node: AppendNode = {
    parent,
    length: events.length,
    first: events.length > 0 ? events[0] : undefined,
    last: events.length > 0 ? events[events.length - 1] : undefined,
    maxCursor,
    trimmed,
  };
  eventLineage.set(events, node);
  return node;
}

export function getVerifiedAppendNode(
  events: RemoteEvent[],
): AppendNode | undefined {
  const node = eventLineage.get(events);
  if (node === undefined) return undefined;
  if (events.length !== node.length) return undefined;
  if (node.length > 0) {
    if (events[0] !== node.first || events[node.length - 1] !== node.last) {
      return undefined;
    }
  }
  return node;
}

/**
 * Verifies whether `prefix` is a prefix of `all` using bounded append-chain
 * lineage traversal with boundary validation, falling back to full
 * element-by-element comparison whenever metadata is absent, branched, or
 * fails boundary checks.
 */
export function isVerifiedEventPrefix(
  prefix: RemoteEvent[],
  all: RemoteEvent[],
): boolean {
  if (prefix.length > all.length) return false;
  if (prefix.length === 0) return true;
  if (prefix === all) return true;

  const prefixNode = getVerifiedAppendNode(prefix);
  const allNode = getVerifiedAppendNode(all);
  if (prefixNode !== undefined && allNode !== undefined) {
    let curr: AppendNode | null = allNode;
    let hops = 0;
    while (curr !== null && hops <= MAX_LINEAGE_HOPS) {
      if (curr === prefixNode) {
        if (
          all[0] === prefixNode.first &&
          all[prefixNode.length - 1] === prefixNode.last
        ) {
          return true;
        }
        break;
      }
      if (curr.length <= prefixNode.length) {
        break;
      }
      curr = curr.parent;
      hops++;
    }
  }

  for (let index = 0; index < prefix.length; index++) {
    if (prefix[index] !== all[index]) return false;
  }
  return true;
}

/**
 * Immutable prefix-lineage node attached via WeakMap to arrays returned by
 * `conversationItems`, enabling mutation-safe completed-group prefix reuse
 * in `groupConversationItems`.
 */
export interface ItemPrefixNode {
  readonly parent: ItemPrefixNode | null;
  readonly sharedPrefixLength: number;
  readonly length: number;
  readonly first: ConversationItem | undefined;
  readonly last: ConversationItem | undefined;
}

const itemLineage = new WeakMap<ConversationItem[], ItemPrefixNode>();

export function recordItemPrefixNode(
  items: ConversationItem[],
  parent: ItemPrefixNode | null,
  sharedPrefixLength: number,
): ItemPrefixNode {
  const node: ItemPrefixNode = {
    parent,
    sharedPrefixLength,
    length: items.length,
    first: items.length > 0 ? items[0] : undefined,
    last: items.length > 0 ? items[items.length - 1] : undefined,
  };
  itemLineage.set(items, node);
  return node;
}

export function getVerifiedItemPrefixNode(
  items: ConversationItem[],
): ItemPrefixNode | undefined {
  const node = itemLineage.get(items);
  if (node === undefined) return undefined;
  if (items.length !== node.length) return undefined;
  if (node.length > 0) {
    if (items[0] !== node.first || items[node.length - 1] !== node.last) {
      return undefined;
    }
  }
  return node;
}

/**
 * Returns the verified shared prefix length between two distinct
 * `ConversationItem[]` arrays linked by `conversationItems` lineage, or `0`
 * if lineage is absent, branched, or fails boundary verification.
 */
export function verifiedSharedItemPrefixLength(
  prev: ConversationItem[],
  next: ConversationItem[],
): number {
  if (prev === next || prev.length === 0 || next.length === 0) return 0;
  const prevNode = getVerifiedItemPrefixNode(prev);
  const nextNode = getVerifiedItemPrefixNode(next);
  if (prevNode === undefined || nextNode === undefined) return 0;

  let curr: ItemPrefixNode | null = nextNode;
  let minShared = Math.min(prevNode.length, nextNode.length);
  let hops = 0;
  while (curr !== null && hops <= MAX_LINEAGE_HOPS) {
    if (curr === prevNode) {
      if (
        minShared > 0 &&
        next[0] === prevNode.first &&
        next[minShared - 1] === prev[minShared - 1]
      ) {
        return minShared;
      }
      return 0;
    }
    if (curr.sharedPrefixLength < minShared) {
      minShared = curr.sharedPrefixLength;
    }
    if (minShared === 0) return 0;
    curr = curr.parent;
    hops++;
  }
  return 0;
}
