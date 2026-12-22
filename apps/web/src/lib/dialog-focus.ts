import { useEffect, useRef, type RefObject } from "react";

export function nextDialogFocusIndex(
  currentIndex: number,
  focusableCount: number,
  reverse: boolean,
): number {
  if (focusableCount <= 0) {
    return -1;
  }
  if (currentIndex < 0) {
    return reverse ? focusableCount - 1 : 0;
  }
  return reverse
    ? (currentIndex - 1 + focusableCount) % focusableCount
    : (currentIndex + 1) % focusableCount;
}

const FOCUSABLE_SELECTOR = [
  "a[href]",
  "button:not([disabled])",
  "input:not([disabled])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  '[tabindex]:not([tabindex="-1"])',
].join(", ");

const inertState = new WeakMap<Element, { count: number; wasInert: boolean }>();
const activeDialogStack: Element[] = [];
const SKIP_INERT_TAGS = new Set(["SCRIPT", "LINK", "STYLE"]);

function isElementInert(el: Element): boolean {
  if ("inert" in el && Boolean((el as HTMLElement).inert)) {
    return true;
  }
  return typeof el.hasAttribute === "function" && el.hasAttribute("inert");
}

function pushInert(el: Element): void {
  const existing = inertState.get(el);
  if (existing) {
    existing.count += 1;
    return;
  }
  const wasInert = isElementInert(el);
  inertState.set(el, { count: 1, wasInert });
  if (!wasInert && "inert" in el) {
    (el as HTMLElement).inert = true;
  }
}

function popInert(el: Element): void {
  const existing = inertState.get(el);
  if (!existing) return;
  if (existing.count <= 1) {
    inertState.delete(el);
    if (!existing.wasInert && "inert" in el) {
      (el as HTMLElement).inert = false;
    }
  } else {
    existing.count -= 1;
  }
}

/**
 * Walks up from `container` to `root` (defaults to `document.body`) and
 * collects sibling elements at each ancestor level so both portaled dialogs
 * and non-portaled dialogs inside `#root` hide background branches from
 * keyboard and assistive-technology users.
 */
export function collectDialogInertSiblings(
  container: Element,
  root: Element | null = container.ownerDocument?.body ?? null,
): Element[] {
  const hidden: Element[] = [];
  let current: Element | null = container;
  while (current !== null && current !== root) {
    const parent: Element | null = current.parentElement;
    if (parent === null) break;
    for (const child of Array.from(parent.children)) {
      if (child === current) continue;
      if (SKIP_INERT_TAGS.has(child.tagName.toUpperCase())) continue;
      if (child.getAttribute("data-dialog-inert-ignore") === "true") continue;
      hidden.push(child);
    }
    current = parent;
  }
  return hidden;
}

export interface DialogFocusOptions {
  initialFocusRef?: RefObject<HTMLElement | null>;
  restoreFocus?: boolean;
  onEscape?: (() => void) | undefined;
}

export interface ActivateDialogFocusOptions {
  initialFocus?: HTMLElement | null;
  restoreFocus?: boolean;
  onEscape?: (() => void) | undefined;
  getOnEscape?: () => (() => void) | undefined;
  doc?: Document;
}

/**
 * Imperative core of `useDialogFocus`: tracks the active dialog stack, marks
 * ancestor-level background siblings `inert` (reference-counted for nested
 * dialogs), moves focus into the dialog, traps Tab/Shift+Tab and optional
 * Escape on the topmost active dialog, and restores `inert` + caller focus on
 * cleanup.
 */
export function activateDialogFocus(
  container: HTMLElement,
  options?: ActivateDialogFocusOptions,
): () => void {
  const doc = options?.doc ?? container.ownerDocument ?? document;
  const previouslyFocused =
    doc.activeElement &&
    typeof (doc.activeElement as HTMLElement).focus === "function"
      ? (doc.activeElement as HTMLElement)
      : null;

  const hiddenSiblings = collectDialogInertSiblings(container, doc.body);
  for (const sibling of hiddenSiblings) {
    pushInert(sibling);
  }

  activeDialogStack.push(container);

  const focusTarget =
    options?.initialFocus ??
    container.querySelector<HTMLElement>(FOCUSABLE_SELECTOR);
  if (focusTarget && !container.contains(doc.activeElement)) {
    focusTarget.focus({ preventScroll: true });
  }

  const onKeyDown = (event: KeyboardEvent) => {
    if (activeDialogStack[activeDialogStack.length - 1] !== container) {
      return;
    }
    if (event.isComposing || event.keyCode === 229) {
      return;
    }
    if (event.key === "Escape") {
      if (event.defaultPrevented) return;
      const escapeHandler = options?.getOnEscape
        ? options.getOnEscape()
        : options?.onEscape;
      if (escapeHandler) {
        event.preventDefault();
        escapeHandler();
      }
      return;
    }
    if (event.key !== "Tab") return;
    const focusable = Array.from(
      container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR),
    ).filter((el) => el.offsetParent !== null || el === doc.activeElement);
    if (focusable.length === 0) return;
    const active = doc.activeElement as HTMLElement | null;
    const currentIndex = active ? focusable.indexOf(active) : -1;
    const nextIndex = nextDialogFocusIndex(
      currentIndex,
      focusable.length,
      event.shiftKey,
    );
    if (nextIndex >= 0 && focusable[nextIndex]) {
      event.preventDefault();
      focusable[nextIndex]!.focus();
    }
  };

  doc.addEventListener("keydown", onKeyDown);
  return () => {
    doc.removeEventListener("keydown", onKeyDown);
    const stackIndex = activeDialogStack.lastIndexOf(container);
    if (stackIndex >= 0) {
      activeDialogStack.splice(stackIndex, 1);
    }
    for (const el of hiddenSiblings) {
      popInert(el);
    }
    if (
      options?.restoreFocus !== false &&
      previouslyFocused !== null &&
      previouslyFocused.isConnected
    ) {
      previouslyFocused.focus({ preventScroll: true });
    }
  };
}

/**
 * Manages modal dialog accessibility: traps Tab focus, handles optional Escape
 * dismissal, marks ancestor-level background DOM `inert` (stacked safely for
 * nested confirms), and restores caller focus on close.
 */
export function useDialogFocus(
  open: boolean,
  containerRef: RefObject<HTMLElement | null>,
  options?: DialogFocusOptions,
): void {
  const onEscapeRef = useRef(options?.onEscape);
  onEscapeRef.current = options?.onEscape;

  useEffect(() => {
    if (!open || typeof document === "undefined") return;
    const container = containerRef.current;
    if (container === null) return;

    return activateDialogFocus(container, {
      initialFocus: options?.initialFocusRef?.current ?? null,
      restoreFocus: options?.restoreFocus ?? true,
      getOnEscape: () => onEscapeRef.current,
      doc: container.ownerDocument ?? document,
    });
  }, [open, containerRef, options?.initialFocusRef, options?.restoreFocus]);
}
