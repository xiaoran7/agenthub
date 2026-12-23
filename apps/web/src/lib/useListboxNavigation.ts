import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import { isImeComposingEvent } from "./useMenuKeyboard";

function isEnabledAt(
  index: number,
  isDisabled?: (index: number) => boolean,
): boolean {
  return !(isDisabled?.(index) ?? false);
}

export function resolveActiveListboxIndex(
  activeIndex: number,
  count: number,
  isDisabled?: (index: number) => boolean,
): number {
  if (count <= 0) return -1;
  if (
    activeIndex >= 0 &&
    activeIndex < count &&
    isEnabledAt(activeIndex, isDisabled)
  ) {
    return activeIndex;
  }
  for (let i = 0; i < count; i += 1) {
    if (isEnabledAt(i, isDisabled)) return i;
  }
  return -1;
}

export function nextListboxIndex(
  currentIndex: number,
  count: number,
  key: string,
  isDisabled?: (index: number) => boolean,
): number {
  if (count <= 0) return -1;

  switch (key) {
    case "ArrowDown": {
      const start =
        currentIndex < 0 || currentIndex >= count
          ? 0
          : (currentIndex + 1) % count;
      for (let offset = 0; offset < count; offset += 1) {
        const candidate = (start + offset) % count;
        if (isEnabledAt(candidate, isDisabled)) return candidate;
      }
      return -1;
    }
    case "ArrowUp": {
      const start =
        currentIndex <= 0 || currentIndex >= count
          ? count - 1
          : (currentIndex - 1 + count) % count;
      for (let offset = 0; offset < count; offset += 1) {
        const candidate = (start - offset + count) % count;
        if (isEnabledAt(candidate, isDisabled)) return candidate;
      }
      return -1;
    }
    case "Home": {
      for (let i = 0; i < count; i += 1) {
        if (isEnabledAt(i, isDisabled)) return i;
      }
      return -1;
    }
    case "End": {
      for (let i = count - 1; i >= 0; i -= 1) {
        if (isEnabledAt(i, isDisabled)) return i;
      }
      return -1;
    }
    default:
      return -1;
  }
}

export interface UseListboxNavigationOptions {
  count: number;
  disabled?: boolean;
  isItemDisabled?: (index: number) => boolean;
  resetKey?: unknown;
}

export interface ListboxOptionProps {
  role: "option";
  "aria-selected": boolean;
  tabIndex: 0 | -1;
  ref: (el: HTMLElement | null) => void;
  onFocus: () => void;
  onKeyDown: (event: ReactKeyboardEvent<HTMLElement>) => void;
}

export function useListboxNavigation({
  count,
  disabled = false,
  isItemDisabled,
  resetKey,
}: UseListboxNavigationOptions) {
  const [activeIndex, setActiveIndex] = useState(0);
  const optionRefs = useRef<Array<HTMLElement | null>>([]);

  const checkDisabled = useCallback(
    (index: number) => disabled || (isItemDisabled?.(index) ?? false),
    [disabled, isItemDisabled],
  );

  useEffect(() => {
    setActiveIndex(0);
  }, [resetKey]);

  useEffect(() => {
    optionRefs.current.length = count;
  }, [count]);

  const effectiveActiveIndex = resolveActiveListboxIndex(
    activeIndex,
    count,
    checkDisabled,
  );

  const handleOptionKeyDown = useCallback(
    (index: number, event: ReactKeyboardEvent<HTMLElement>) => {
      if (isImeComposingEvent(event)) return;
      const targetIndex = nextListboxIndex(
        index,
        count,
        event.key,
        checkDisabled,
      );
      if (targetIndex < 0) return;
      event.preventDefault();
      setActiveIndex(targetIndex);
      optionRefs.current[targetIndex]?.focus();
    },
    [count, checkDisabled],
  );

  const getOptionProps = useCallback(
    (index: number): ListboxOptionProps => {
      const isSelected = index === effectiveActiveIndex;
      return {
        role: "option",
        "aria-selected": isSelected,
        tabIndex: isSelected ? 0 : -1,
        ref: (el: HTMLElement | null) => {
          optionRefs.current[index] = el;
        },
        onFocus: () => {
          if (!checkDisabled(index)) {
            setActiveIndex(index);
          }
        },
        onKeyDown: (event: ReactKeyboardEvent<HTMLElement>) =>
          handleOptionKeyDown(index, event),
      };
    },
    [effectiveActiveIndex, checkDisabled, handleOptionKeyDown],
  );

  return {
    activeIndex: effectiveActiveIndex,
    setActiveIndex,
    getOptionProps,
  };
}
