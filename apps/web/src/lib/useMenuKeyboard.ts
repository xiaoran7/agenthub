import {
  useCallback,
  useEffect,
  useRef,
  type KeyboardEvent as ReactKeyboardEvent,
  type RefObject,
} from "react";

export const DEFAULT_MENU_ITEM_SELECTOR = [
  '[role="menuitem"]:not(:disabled):not([aria-disabled="true"])',
  '[role="menuitemradio"]:not(:disabled):not([aria-disabled="true"])',
  '[role="menuitemcheckbox"]:not(:disabled):not([aria-disabled="true"])',
].join(", ");

export function isImeComposingEvent(event: {
  isComposing?: boolean;
  keyCode?: number;
  nativeEvent?: { isComposing?: boolean };
}): boolean {
  return Boolean(
    event.isComposing ||
    event.nativeEvent?.isComposing ||
    event.keyCode === 229,
  );
}

export function nextMenuFocusIndex(
  currentIndex: number,
  count: number,
  key: string,
): number {
  if (count <= 0) return -1;
  switch (key) {
    case "ArrowDown":
      return currentIndex < 0 ? 0 : (currentIndex + 1) % count;
    case "ArrowUp":
      return currentIndex <= 0 ? count - 1 : (currentIndex - 1 + count) % count;
    case "Home":
      return 0;
    case "End":
      return count - 1;
    default:
      return -1;
  }
}

export interface UseMenuKeyboardOptions {
  open: boolean;
  menuRef: RefObject<HTMLElement | null>;
  triggerRef?: RefObject<HTMLElement | null>;
  onClose: () => void;
  itemSelector?: string;
  autoFocusFirst?: boolean | "keyboard";
}

export interface UseMenuKeyboardResult {
  onMenuKeyDown: (event: ReactKeyboardEvent<HTMLElement>) => void;
  closeAndRestoreFocus: () => void;
}

function getFocusableMenuItems(
  container: HTMLElement,
  selector: string,
): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>(selector));
}

export function normalizeMenuItemsTabIndex(
  container: Pick<HTMLElement, "querySelectorAll"> | null | undefined,
  selector: string = DEFAULT_MENU_ITEM_SELECTOR,
): number {
  if (!container || typeof container.querySelectorAll !== "function") {
    return 0;
  }
  let normalized = 0;
  for (const item of Array.from(
    container.querySelectorAll<HTMLElement>(selector),
  )) {
    if (item.getAttribute("tabindex") !== "-1") {
      item.setAttribute("tabindex", "-1");
      normalized += 1;
    }
  }
  return normalized;
}

export function isKeyboardFocused(
  element: HTMLElement | null | undefined,
): boolean {
  if (!element) return false;
  try {
    return element.matches(":focus-visible");
  } catch {
    return false;
  }
}

export function shouldCloseMenuOnFocusOut(
  menu: Pick<Node, "contains"> | null | undefined,
  trigger: Pick<Node, "contains"> | null | undefined,
  nextTarget: Node | null | undefined,
  pendingTabExit = false,
): boolean {
  if (nextTarget && menu?.contains(nextTarget)) return false;
  if (!pendingTabExit && nextTarget && trigger?.contains(nextTarget)) {
    return false;
  }
  return true;
}

export interface AttachMenuListenersOptions {
  doc: Pick<
    Document,
    "activeElement" | "addEventListener" | "removeEventListener"
  >;
  getMenu: () => HTMLElement | null;
  getTrigger?: () => HTMLElement | null | undefined;
  moveFocus: (menu: HTMLElement, key: string) => boolean;
  onClose: () => void;
  closeAndRestoreFocus: () => void;
  isTabExitPending: () => boolean;
  clearPendingTabExit: () => void;
}

export function attachMenuListeners({
  doc,
  getMenu,
  getTrigger,
  moveFocus,
  onClose,
  closeAndRestoreFocus,
  isTabExitPending,
  clearPendingTabExit,
}: AttachMenuListenersOptions): () => void {
  const menu = getMenu();
  const onDocumentKeyDown = (event: KeyboardEvent) => {
    if (event.defaultPrevented || isImeComposingEvent(event)) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      closeAndRestoreFocus();
      return;
    }
    if (
      event.key !== "ArrowDown" &&
      event.key !== "ArrowUp" &&
      event.key !== "Home" &&
      event.key !== "End"
    ) {
      return;
    }
    const trigger = getTrigger?.();
    const currentMenu = getMenu();
    if (
      currentMenu &&
      trigger &&
      doc.activeElement === trigger &&
      moveFocus(currentMenu, event.key)
    ) {
      event.preventDefault();
      event.stopPropagation();
    }
  };
  const onMenuFocusOut = (event: FocusEvent) => {
    const nextTarget = event.relatedTarget as Node | null;
    const pendingTabExit = isTabExitPending();
    clearPendingTabExit();
    if (
      shouldCloseMenuOnFocusOut(
        getMenu(),
        getTrigger?.(),
        nextTarget,
        pendingTabExit,
      )
    ) {
      onClose();
    }
  };
  const onDocumentFocusIn = (event: FocusEvent) => {
    const target = event.target as Node | null;
    if (!target) return;
    const currentMenu = getMenu();
    const currentTrigger = getTrigger?.();
    if (currentMenu?.contains(target) || currentTrigger?.contains(target)) {
      return;
    }
    clearPendingTabExit();
    onClose();
  };
  doc.addEventListener("keydown", onDocumentKeyDown);
  doc.addEventListener("focusin", onDocumentFocusIn);
  menu?.addEventListener("focusout", onMenuFocusOut);
  return () => {
    clearPendingTabExit();
    doc.removeEventListener("keydown", onDocumentKeyDown);
    doc.removeEventListener("focusin", onDocumentFocusIn);
    menu?.removeEventListener("focusout", onMenuFocusOut);
  };
}

export function useMenuKeyboard({
  open,
  menuRef,
  triggerRef,
  onClose,
  itemSelector = DEFAULT_MENU_ITEM_SELECTOR,
  autoFocusFirst = "keyboard",
}: UseMenuKeyboardOptions): UseMenuKeyboardResult {
  const tabExitPendingRef = useRef(false);
  const tabExitTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearPendingTabExit = useCallback(() => {
    tabExitPendingRef.current = false;
    if (tabExitTimerRef.current !== null) {
      clearTimeout(tabExitTimerRef.current);
      tabExitTimerRef.current = null;
    }
  }, []);

  const closeAndRestoreFocus = useCallback(() => {
    clearPendingTabExit();
    onClose();
    const trigger = triggerRef?.current;
    if (trigger && trigger.isConnected) {
      trigger.focus({ preventScroll: true });
    }
  }, [clearPendingTabExit, onClose, triggerRef]);

  const moveFocus = useCallback(
    (menu: HTMLElement, key: string): boolean => {
      const items = getFocusableMenuItems(menu, itemSelector);
      if (items.length === 0) return false;
      const currentIndex = items.indexOf(document.activeElement as HTMLElement);
      const nextIndex = nextMenuFocusIndex(currentIndex, items.length, key);
      if (nextIndex >= 0 && items[nextIndex]) {
        items[nextIndex]!.focus();
        return true;
      }
      return false;
    },
    [itemSelector],
  );

  useEffect(() => {
    if (!open || !autoFocusFirst || typeof document === "undefined") return;
    if (
      autoFocusFirst === "keyboard" &&
      !isKeyboardFocused(triggerRef?.current)
    ) {
      return;
    }
    const menu = menuRef.current;
    if (!menu) return;
    const items = getFocusableMenuItems(menu, itemSelector);
    if (items.length === 0) return;
    const checked = items.find(
      (item) => item.getAttribute("aria-checked") === "true",
    );
    const target = checked ?? items[0];
    if (target && !menu.contains(document.activeElement)) {
      target.focus({ preventScroll: true });
    }
  }, [open, autoFocusFirst, menuRef, triggerRef, itemSelector]);

  useEffect(() => {
    if (!open || typeof document === "undefined") return;
    normalizeMenuItemsTabIndex(menuRef.current, itemSelector);
    return attachMenuListeners({
      doc: document,
      getMenu: () => menuRef.current,
      getTrigger: () => triggerRef?.current,
      moveFocus,
      onClose,
      closeAndRestoreFocus,
      isTabExitPending: () => tabExitPendingRef.current,
      clearPendingTabExit,
    });
  }, [
    open,
    itemSelector,
    clearPendingTabExit,
    closeAndRestoreFocus,
    menuRef,
    triggerRef,
    moveFocus,
    onClose,
  ]);

  const onMenuKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLElement>) => {
      if (isImeComposingEvent(event)) return;
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        closeAndRestoreFocus();
        return;
      }
      if (event.key === "Tab") {
        normalizeMenuItemsTabIndex(
          menuRef.current ?? event.currentTarget,
          itemSelector,
        );
        clearPendingTabExit();
        tabExitPendingRef.current = true;
        tabExitTimerRef.current = setTimeout(() => {
          tabExitTimerRef.current = null;
          if (!tabExitPendingRef.current) return;
          tabExitPendingRef.current = false;
          onClose();
        }, 0);
        return;
      }

      if (
        event.key !== "ArrowDown" &&
        event.key !== "ArrowUp" &&
        event.key !== "Home" &&
        event.key !== "End"
      ) {
        return;
      }

      const menu = menuRef.current ?? event.currentTarget;
      if (moveFocus(menu, event.key)) {
        event.preventDefault();
        event.stopPropagation();
      }
    },
    [
      clearPendingTabExit,
      closeAndRestoreFocus,
      itemSelector,
      menuRef,
      moveFocus,
      onClose,
    ],
  );

  return { onMenuKeyDown, closeAndRestoreFocus };
}
