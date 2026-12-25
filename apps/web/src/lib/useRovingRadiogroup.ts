import {
  useCallback,
  useRef,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import { isImeComposingEvent } from "./useMenuKeyboard";

function isEnabledAt(
  index: number,
  isDisabled?: (index: number) => boolean,
): boolean {
  return !(isDisabled?.(index) ?? false);
}

export function nextRadioIndex(
  currentIndex: number,
  count: number,
  key: string,
  isDisabled?: (index: number) => boolean,
): number {
  if (count <= 0) return -1;

  switch (key) {
    case "ArrowRight":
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
    case "ArrowLeft":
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

export function resolveRovingRadioIndex<T extends string>(
  options: readonly T[],
  value: T,
  isDisabled?: (index: number) => boolean,
): number {
  if (options.length === 0) return -1;
  const matchedIndex = options.indexOf(value);
  if (matchedIndex >= 0 && isEnabledAt(matchedIndex, isDisabled)) {
    return matchedIndex;
  }
  for (let i = 0; i < options.length; i += 1) {
    if (isEnabledAt(i, isDisabled)) return i;
  }
  return -1;
}

export interface UseRovingRadiogroupOptions<T extends string> {
  options: readonly T[];
  value: T;
  onSelect: (value: T) => void;
  disabled?: boolean;
  isOptionDisabled?: (value: T, index: number) => boolean;
}

export interface RovingRadioProps {
  role: "radio";
  tabIndex: 0 | -1;
  "aria-checked": boolean;
  ref: (el: HTMLButtonElement | null) => void;
  onKeyDown: (event: ReactKeyboardEvent<HTMLButtonElement>) => void;
}

export function useRovingRadiogroup<T extends string>({
  options,
  value,
  onSelect,
  disabled = false,
  isOptionDisabled,
}: UseRovingRadiogroupOptions<T>) {
  const radioRefs = useRef<Record<string, HTMLButtonElement | null>>({});

  const checkDisabledAt = useCallback(
    (index: number) => {
      const option = options[index];
      if (option === undefined) return true;
      return isOptionDisabled?.(option, index) ?? false;
    },
    [options, isOptionDisabled],
  );

  const focusTargetIndex = resolveRovingRadioIndex(
    options,
    value,
    isOptionDisabled ? checkDisabledAt : undefined,
  );
  const focusTargetValue =
    focusTargetIndex >= 0 ? options[focusTargetIndex] : undefined;

  const handleKeyDown = useCallback(
    (optionValue: T, event: ReactKeyboardEvent<HTMLButtonElement>) => {
      if (disabled || isImeComposingEvent(event)) return;
      const currentIndex = options.indexOf(optionValue);
      const targetIndex = nextRadioIndex(
        currentIndex,
        options.length,
        event.key,
        isOptionDisabled ? checkDisabledAt : undefined,
      );
      if (targetIndex < 0) return;
      const nextValue = options[targetIndex];
      if (nextValue === undefined) return;
      event.preventDefault();
      if (nextValue !== value) {
        onSelect(nextValue);
      }
      radioRefs.current[nextValue]?.focus();
    },
    [disabled, options, isOptionDisabled, checkDisabledAt, value, onSelect],
  );

  const getRadioProps = useCallback(
    (optionValue: T): RovingRadioProps => ({
      role: "radio",
      tabIndex: optionValue === focusTargetValue ? 0 : -1,
      "aria-checked": optionValue === value,
      ref: (el: HTMLButtonElement | null) => {
        radioRefs.current[optionValue] = el;
      },
      onKeyDown: (event: ReactKeyboardEvent<HTMLButtonElement>) =>
        handleKeyDown(optionValue, event),
    }),
    [focusTargetValue, value, handleKeyDown],
  );

  return {
    getRadioProps,
  };
}
