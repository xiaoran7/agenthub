import type { ConversationItem, RemoteEvent } from "./remote-types.js";

export interface EventArrayLineage {
  readonly lineageId: number;
  readonly length: number;
  readonly maxCursor: number;
  readonly lastHistoryIndex: number;
  readonly monotonic: boolean;
  firstChildFresh?: readonly RemoteEvent[];
}

export interface ItemArrayLineage {
  readonly lineageId: number;
  readonly version: number;
  readonly length: number;
  readonly safePrefixLength: number;
}

const eventLineageMap = new WeakMap<RemoteEvent[], EventArrayLineage>();
const itemLineageMap = new WeakMap<ConversationItem[], ItemArrayLineage>();

let nextEventLineageId = 1;
let nextItemLineageId = 1;

export function isNonEmptyHistorySnapshot(envelope: RemoteEvent): boolean {
  const native = envelope.payload.event;
  return (
    native?.kind === "history/snapshot" &&
    Array.isArray(native.raw?.params?.items) &&
    (native.raw.params.items as unknown[]).length > 0
  );
}

export function getEventLineage(
  events: RemoteEvent[],
): EventArrayLineage | undefined {
  const meta = eventLineageMap.get(events);
  if (meta === undefined || meta.length !== events.length) return undefined;
  return meta;
}

export function recordEventLineage(
  events: RemoteEvent[],
  maxCursor: number,
  lastHistoryIndex: number,
  monotonic: boolean,
): EventArrayLineage {
  const meta: EventArrayLineage = {
    lineageId: nextEventLineageId++,
    length: events.length,
    maxCursor,
    lastHistoryIndex,
    monotonic,
  };
  eventLineageMap.set(events, meta);
  return meta;
}

function sameEventRefs(
  a: readonly RemoteEvent[],
  b: readonly RemoteEvent[],
): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

/**
 * Records append-only lineage for `merged = [...parent, ...fresh]`.
 *
 * Reuses `parent`'s `lineageId` on the first append or on an identical
 * React StrictMode double-invocation, and allocates a fresh `lineageId`
 * if a caller branches from the same `parent` with different events.
 */
export function extendEventLineage(
  parent: RemoteEvent[],
  parentMeta: EventArrayLineage | undefined,
  merged: RemoteEvent[],
  fresh: readonly RemoteEvent[],
  maxCursor: number,
  lastHistoryIndex: number,
  monotonic: boolean,
): EventArrayLineage {
  let lineageId: number;
  if (parentMeta !== undefined && parentMeta.length === parent.length) {
    if (parentMeta.firstChildFresh === undefined) {
      parentMeta.firstChildFresh = fresh;
      lineageId = parentMeta.lineageId;
    } else if (sameEventRefs(parentMeta.firstChildFresh, fresh)) {
      lineageId = parentMeta.lineageId;
    } else {
      lineageId = nextEventLineageId++;
    }
  } else {
    lineageId = nextEventLineageId++;
  }
  const meta: EventArrayLineage = {
    lineageId,
    length: merged.length,
    maxCursor,
    lastHistoryIndex,
    monotonic,
  };
  eventLineageMap.set(merged, meta);
  return meta;
}

export function eventsArePrefixOf(
  prefix: RemoteEvent[],
  all: RemoteEvent[],
): boolean {
  if (prefix === all) return true;
  if (prefix.length > all.length) return false;
  if (prefix.length === 0) return true;
  const prefixMeta = getEventLineage(prefix);
  if (prefixMeta !== undefined) {
    const allMeta = getEventLineage(all);
    if (allMeta !== undefined && prefixMeta.lineageId === allMeta.lineageId) {
      return true;
    }
  }
  for (let index = 0; index < prefix.length; index++) {
    if (prefix[index] !== all[index]) return false;
  }
  return true;
}

export function getItemLineage(
  items: ConversationItem[],
): ItemArrayLineage | undefined {
  const meta = itemLineageMap.get(items);
  if (meta === undefined || meta.length !== items.length) return undefined;
  return meta;
}

export function recordFreshItemLineage(
  items: ConversationItem[],
): ItemArrayLineage {
  const meta: ItemArrayLineage = {
    lineageId: nextItemLineageId++,
    version: 1,
    length: items.length,
    safePrefixLength: 0,
  };
  itemLineageMap.set(items, meta);
  return meta;
}

export function recordIncrementalItemLineage(
  previous: ConversationItem[],
  next: ConversationItem[],
  safePrefixLength: number,
): ItemArrayLineage {
  const prevMeta = getItemLineage(previous);
  if (prevMeta === undefined) {
    return recordFreshItemLineage(next);
  }
  const meta: ItemArrayLineage = {
    lineageId: prevMeta.lineageId,
    version: prevMeta.version + 1,
    length: next.length,
    safePrefixLength,
  };
  itemLineageMap.set(next, meta);
  return meta;
}
