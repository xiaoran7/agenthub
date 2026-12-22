import {
  useCallback,
  useEffect,
  type KeyboardEvent as ReactKeyboardEvent,
  type RefObject,
} from "react";

export const DEFAULT_MENU_ITEM_SELECTOR = [
  '[role="menuitem"]:not(:disabled):not([aria-disabled="true"])',
  '[role="menuitemradio"]:not(:disabled):not([aria-disabled="true"])',
  '[role="menuitemcheckbox"]:not(:disabled):not([aria-disabled="true"])',
].join(", ");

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
  autoFocusFirst?: boolean;
}

export interface UseMenuKeyboardResult {
  onMenuKeyDown: (event: ReactKeyboardEvent<HTMLElement>) => void;
}

function getFocusableMenuItems(
  container: HTMLElement,
  selector: string,
): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>(selector));
}

export function useMenuKeyboard({
  open,
  menuRef,
  triggerRef,
  onClose,
  itemSelector = DEFAULT_MENU_ITEM_SELECTOR,
  autoFocusFirst = true,
}: UseMenuKeyboardOptions): UseMenuKeyboardResult {
  const closeAndRestoreFocus = useCallback(() => {
    onClose();
    const trigger = triggerRef?.current;
    if (trigger && trigger.isConnected) {
      trigger.focus({ preventScroll: true });
    }
  }, [onClose, triggerRef]);

  useEffect(() => {
    if (!open || !autoFocusFirst || typeof document === "undefined") return;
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
  }, [open, autoFocusFirst, menuRef, itemSelector]);

  useEffect(() => {
    if (!open || typeof document === "undefined") return;
    const onDocumentKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      event.preventDefault();
      event.stopPropagation();
      closeAndRestoreFocus();
    };
    document.addEventListener("keydown", onDocumentKeyDown);
    return () => document.removeEventListener("keydown", onDocumentKeyDown);
  }, [open, closeAndRestoreFocus]);

  const onMenuKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLElement>) => {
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

      const menu = menuRef.current ?? event.currentTarget;
      const items = getFocusableMenuItems(menu, itemSelector);
      if (items.length === 0) return;

      const currentIndex = items.indexOf(document.activeElement as HTMLElement);
      const nextIndex = nextMenuFocusIndex(
        currentIndex,
        items.length,
        event.key,
      );
      if (nextIndex >= 0 && items[nextIndex]) {
        event.preventDefault();
        event.stopPropagation();
        items[nextIndex]!.focus();
      }
    },
    [closeAndRestoreFocus, menuRef, itemSelector],
  );

  return { onMenuKeyDown };
}
