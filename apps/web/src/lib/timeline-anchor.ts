import type { ConversationGroup } from "@xiaoran7/agenthub-remote-core/fold";

export interface TimelineAnchorSnapshot {
  anchorItemKey: string;
  offsetTop: number;
  visibleCount: number;
  isPinnedBottom: boolean;
}

export interface CapturedAnchor {
  anchorItemKey: string;
  offsetTop: number;
}

export function getGroupAnchorKey(group: ConversationGroup): string {
  if (group.type === "activity_group") {
    const first = group.entries[0];
    if (!first) return "activity-empty";
    return `activity-${first.type === "tool" ? first.item.id : first.id}`;
  }
  return group.item.id;
}

export function computeFrozenVisibleCount(
  prevGroupCount: number,
  nextGroupCount: number,
  currentVisibleCount: number,
  isPinnedBottom: boolean,
): number {
  if (
    isPinnedBottom ||
    prevGroupCount <= 0 ||
    nextGroupCount <= prevGroupCount
  ) {
    return currentVisibleCount;
  }
  const prevHidden = Math.max(0, prevGroupCount - currentVisibleCount);
  const nextVisible = nextGroupCount - prevHidden;
  return nextVisible > currentVisibleCount ? nextVisible : currentVisibleCount;
}

export function ensureAnchorVisibleCount(
  itemGroups: ReadonlyArray<ConversationGroup>,
  currentVisibleCount: number,
  anchorItemKey: string,
): number {
  if (!anchorItemKey || itemGroups.length === 0) return currentVisibleCount;
  const hiddenCount = Math.max(0, itemGroups.length - currentVisibleCount);
  if (hiddenCount === 0) return currentVisibleCount;
  for (let i = 0; i < hiddenCount; i += 1) {
    if (getGroupAnchorKey(itemGroups[i]!) === anchorItemKey) {
      return itemGroups.length - i;
    }
  }
  return currentVisibleCount;
}

export function hasGroupAnchorKey(
  itemGroups: ReadonlyArray<ConversationGroup>,
  anchorItemKey: string,
): boolean {
  if (!anchorItemKey || itemGroups.length === 0) return false;
  for (let i = 0; i < itemGroups.length; i += 1) {
    if (getGroupAnchorKey(itemGroups[i]!) === anchorItemKey) return true;
  }
  return false;
}

export interface AnchorNodeLike {
  getAttribute(name: string): string | null;
  getBoundingClientRect(): {
    top: number;
    bottom: number;
    width: number;
    height: number;
  };
}

export interface ScrollContainerLike {
  scrollTop: number;
  getBoundingClientRect(): { top: number; bottom: number };
  querySelectorAll(selector: string): Iterable<AnchorNodeLike>;
}

function getElementTranslateY(node: AnchorNodeLike): number {
  if (
    typeof window === "undefined" ||
    typeof getComputedStyle !== "function" ||
    typeof Element === "undefined" ||
    !(node instanceof Element)
  ) {
    return 0;
  }
  const transform = getComputedStyle(node).transform;
  if (!transform || transform === "none") return 0;
  const match2d = /^matrix\(([^)]+)\)$/.exec(transform);
  if (match2d) {
    const ty = Number(match2d[1]!.split(",")[5]);
    return Number.isFinite(ty) ? ty : 0;
  }
  const match3d = /^matrix3d\(([^)]+)\)$/.exec(transform);
  if (match3d) {
    const ty = Number(match3d[1]!.split(",")[13]);
    return Number.isFinite(ty) ? ty : 0;
  }
  return 0;
}

export function captureFirstVisibleAnchor(
  container: ScrollContainerLike,
): CapturedAnchor | null {
  const containerRect = container.getBoundingClientRect();
  for (const node of container.querySelectorAll("[data-anchor-key]")) {
    const key = node.getAttribute("data-anchor-key");
    if (!key) continue;
    const rect = node.getBoundingClientRect();
    if (rect.height === 0 && rect.width === 0) continue;
    const ty = getElementTranslateY(node);
    const restingTop = rect.top - ty;
    const restingBottom = rect.bottom - ty;
    if (restingBottom > containerRect.top + 1) {
      return {
        anchorItemKey: key,
        offsetTop: restingTop - containerRect.top,
      };
    }
  }
  return null;
}

export function alignContainerToAnchor(
  container: ScrollContainerLike,
  anchorItemKey: string,
  targetOffsetTop: number,
): boolean {
  if (!anchorItemKey) return false;
  let targetNode: AnchorNodeLike | null = null;
  for (const node of container.querySelectorAll("[data-anchor-key]")) {
    if (node.getAttribute("data-anchor-key") === anchorItemKey) {
      targetNode = node;
      break;
    }
  }
  if (!targetNode) return false;
  const containerRect = container.getBoundingClientRect();
  const nodeRect = targetNode.getBoundingClientRect();
  const restingTop = nodeRect.top - getElementTranslateY(targetNode);
  const currentOffsetTop = restingTop - containerRect.top;
  const delta = currentOffsetTop - targetOffsetTop;
  if (Math.abs(delta) > 0.5) {
    container.scrollTop = Math.max(0, container.scrollTop + delta);
  }
  return true;
}
