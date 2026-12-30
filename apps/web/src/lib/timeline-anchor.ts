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
  alignToActiveMark?: boolean | undefined;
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

export interface RectLike {
  top: number;
  bottom: number;
  left?: number | undefined;
  right?: number | undefined;
  width: number;
  height: number;
}

export interface ScrollableElementLike {
  scrollTop: number;
  scrollLeft?: number | undefined;
  clientHeight?: number | undefined;
  scrollHeight?: number | undefined;
  clientWidth?: number | undefined;
  scrollWidth?: number | undefined;
  parentElement?: ScrollableElementLike | null | undefined;
  getBoundingClientRect(): RectLike;
}

export interface FindMarkNodeLike {
  getBoundingClientRect(): RectLike;
  parentElement?: ScrollableElementLike | null | undefined;
}

export interface AnchorNodeLike {
  getAttribute(name: string): string | null;
  getBoundingClientRect(): RectLike;
  querySelectorAll?:
    ((selector: string) => Iterable<FindMarkNodeLike>) | undefined;
}

export interface ScrollContainerLike {
  scrollTop: number;
  clientHeight?: number | undefined;
  getBoundingClientRect(): {
    top: number;
    bottom: number;
    left?: number | undefined;
    right?: number | undefined;
  };
  querySelectorAll(selector: string): Iterable<AnchorNodeLike>;
}

const ACTIVE_FIND_MARK_SELECTOR =
  'mark[data-find-active="true"], .remote-find-mark.is-active';

function isOverflowScrollable(overflow: string): boolean {
  return overflow === "auto" || overflow === "scroll" || overflow === "overlay";
}

function canScrollAxis(el: ScrollableElementLike, axis: "y" | "x"): boolean {
  if (axis === "y") {
    if (
      typeof el.scrollHeight !== "number" ||
      typeof el.clientHeight !== "number" ||
      el.scrollHeight <= el.clientHeight + 1
    ) {
      return false;
    }
  } else {
    if (
      typeof el.scrollLeft !== "number" ||
      typeof el.scrollWidth !== "number" ||
      typeof el.clientWidth !== "number" ||
      el.scrollWidth <= el.clientWidth + 1
    ) {
      return false;
    }
  }
  if (
    typeof window !== "undefined" &&
    typeof getComputedStyle === "function" &&
    typeof Element !== "undefined" &&
    el instanceof Element
  ) {
    const style = getComputedStyle(el);
    return isOverflowScrollable(
      axis === "y" ? style.overflowY : style.overflowX,
    );
  }
  return true;
}

function scrollNestedAncestorsToMark(
  mark: FindMarkNodeLike,
  outerContainer: ScrollContainerLike,
): void {
  let ancestor = mark.parentElement ?? null;
  let depth = 0;
  while (ancestor && ancestor !== (outerContainer as unknown) && depth < 32) {
    depth += 1;
    if (canScrollAxis(ancestor, "y")) {
      const markRect = mark.getBoundingClientRect();
      const ancRect = ancestor.getBoundingClientRect();
      const ancHeight = ancRect.bottom - ancRect.top;
      const pad = Math.min(24, Math.max(8, ancHeight * 0.15));
      if (
        markRect.top < ancRect.top + pad ||
        markRect.bottom > ancRect.bottom - pad
      ) {
        const desiredTop = Math.max(0, (ancHeight - markRect.height) / 2);
        const deltaY = markRect.top - ancRect.top - desiredTop;
        const maxScrollTop = Math.max(
          0,
          (ancestor.scrollHeight ?? 0) - (ancestor.clientHeight ?? 0),
        );
        ancestor.scrollTop = Math.min(
          maxScrollTop,
          Math.max(0, ancestor.scrollTop + deltaY),
        );
      }
    }
    if (canScrollAxis(ancestor, "x")) {
      const markRect = mark.getBoundingClientRect();
      const ancRect = ancestor.getBoundingClientRect();
      if (
        typeof markRect.left === "number" &&
        typeof markRect.right === "number" &&
        typeof ancRect.left === "number" &&
        typeof ancRect.right === "number" &&
        typeof ancestor.scrollLeft === "number"
      ) {
        const ancWidth = ancRect.right - ancRect.left;
        const padX = Math.min(32, Math.max(8, ancWidth * 0.15));
        if (
          markRect.left < ancRect.left + padX ||
          markRect.right > ancRect.right - padX
        ) {
          const desiredLeft = Math.max(0, (ancWidth - markRect.width) / 2);
          const deltaX = markRect.left - ancRect.left - desiredLeft;
          const maxScrollLeft = Math.max(
            0,
            (ancestor.scrollWidth ?? 0) - (ancestor.clientWidth ?? 0),
          );
          ancestor.scrollLeft = Math.min(
            maxScrollLeft,
            Math.max(0, ancestor.scrollLeft + deltaX),
          );
        }
      }
    }
    ancestor = ancestor.parentElement ?? null;
  }
}

function findAnchorNode(
  container: ScrollContainerLike,
  anchorItemKey: string,
): AnchorNodeLike | null {
  for (const node of container.querySelectorAll("[data-anchor-key]")) {
    if (node.getAttribute("data-anchor-key") === anchorItemKey) {
      return node;
    }
  }
  return null;
}

function findFirstVisibleActiveMark(
  targetNode: AnchorNodeLike,
): FindMarkNodeLike | null {
  if (!targetNode.querySelectorAll) return null;
  for (const mark of targetNode.querySelectorAll(ACTIVE_FIND_MARK_SELECTOR)) {
    const rect = mark.getBoundingClientRect();
    if (rect.width > 0 || rect.height > 0) {
      return mark;
    }
  }
  return null;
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
  const targetNode = findAnchorNode(container, anchorItemKey);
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

export function alignContainerToFindMatch(
  container: ScrollContainerLike,
  anchorItemKey: string,
  targetOffsetTop: number,
): boolean {
  if (!anchorItemKey) return false;
  const targetNode = findAnchorNode(container, anchorItemKey);
  if (!targetNode) return false;
  const activeMark = findFirstVisibleActiveMark(targetNode);
  if (!activeMark) {
    return alignContainerToAnchor(container, anchorItemKey, targetOffsetTop);
  }
  scrollNestedAncestorsToMark(activeMark, container);
  const containerRect = container.getBoundingClientRect();
  const markRect = activeMark.getBoundingClientRect();
  const containerHeight =
    container.clientHeight ??
    Math.max(0, containerRect.bottom - containerRect.top);
  const maxOffset = Math.max(0, containerHeight - markRect.height - 16);
  const effectiveOffsetTop = Math.min(targetOffsetTop, maxOffset);
  const restingTop = markRect.top - getElementTranslateY(targetNode);
  const currentOffsetTop = restingTop - containerRect.top;
  const delta = currentOffsetTop - effectiveOffsetTop;
  if (Math.abs(delta) > 0.5) {
    container.scrollTop = Math.max(0, container.scrollTop + delta);
  }
  return true;
}
