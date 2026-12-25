import {
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
} from "react";

export const SIDEBAR_WIDTH_MIN = 180;
export const SIDEBAR_WIDTH_MAX = 520;
export const SIDEBAR_WIDTH_DEFAULT = 280;
export const SIDEBAR_WIDTH_STEP = 16;

const SIDEBAR_WIDTH_STORAGE_KEY = "agenthub_remote_sidebar_width";

export function clampSidebarWidth(width: number): number {
  if (!Number.isFinite(width)) return SIDEBAR_WIDTH_DEFAULT;
  return Math.min(
    Math.max(Math.round(width), SIDEBAR_WIDTH_MIN),
    SIDEBAR_WIDTH_MAX,
  );
}

export type SidebarResizeDirection = "narrow" | "widen";

export function stepSidebarWidth(
  currentWidth: number,
  direction: SidebarResizeDirection,
): number {
  const clamped = clampSidebarWidth(currentWidth);
  const delta =
    direction === "narrow" ? -SIDEBAR_WIDTH_STEP : SIDEBAR_WIDTH_STEP;
  return clampSidebarWidth(clamped + delta);
}

export interface SidebarResizeFocusable {
  focus: (options?: FocusOptions) => void;
}

export function handoffSidebarResizeButtonFocus(
  currentWidth: number,
  direction: SidebarResizeDirection,
  activeElement: unknown,
  currentButton: SidebarResizeFocusable | null,
  siblingButton: SidebarResizeFocusable | null,
): boolean {
  if (!currentButton || !siblingButton || activeElement !== currentButton) {
    return false;
  }
  const nextWidth = stepSidebarWidth(currentWidth, direction);
  const reachedBound =
    direction === "narrow"
      ? nextWidth <= SIDEBAR_WIDTH_MIN
      : nextWidth >= SIDEBAR_WIDTH_MAX;
  if (!reachedBound) {
    return false;
  }
  siblingButton.focus({ preventScroll: true });
  return true;
}

export function nextSidebarWidthForKey(
  currentWidth: number,
  key: string,
): number | null {
  const clamped = clampSidebarWidth(currentWidth);
  switch (key) {
    case "ArrowLeft":
      return stepSidebarWidth(clamped, "narrow");
    case "ArrowRight":
      return stepSidebarWidth(clamped, "widen");
    case "Home":
      return SIDEBAR_WIDTH_MIN;
    case "End":
      return SIDEBAR_WIDTH_MAX;
    case "Enter":
      return SIDEBAR_WIDTH_DEFAULT;
    default:
      return null;
  }
}

export interface SidebarResizerProps {
  role: "separator";
  tabIndex: 0;
  "aria-orientation": "vertical";
  "aria-label": string;
  "aria-valuemin": number;
  "aria-valuemax": number;
  "aria-valuenow": number;
  "aria-valuetext": string;
  title: string;
  onMouseDown: (e: ReactMouseEvent) => void;
  onKeyDown: (e: ReactKeyboardEvent) => void;
  onDoubleClick: () => void;
}

export function useSidebarResizer() {
  const [sidebarWidth, setSidebarWidth] = useState(() => {
    if (typeof window !== "undefined") {
      try {
        const saved = localStorage.getItem(SIDEBAR_WIDTH_STORAGE_KEY);
        if (saved) {
          const parsed = parseInt(saved, 10);
          if (
            !isNaN(parsed) &&
            parsed >= SIDEBAR_WIDTH_MIN &&
            parsed <= SIDEBAR_WIDTH_MAX
          ) {
            return parsed;
          }
        }
      } catch {
        // ignore storage errors in restricted contexts
      }
    }
    return SIDEBAR_WIDTH_DEFAULT;
  });

  const currentWidthRef = useRef(sidebarWidth);
  currentWidthRef.current = sidebarWidth;
  const isResizingRef = useRef(false);
  const cleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    return () => {
      isResizingRef.current = false;
      cleanupRef.current?.();
    };
  }, []);

  const persistSidebarWidth = (nextWidth: number) => {
    const clamped = clampSidebarWidth(nextWidth);
    setSidebarWidth(clamped);
    try {
      localStorage.setItem(SIDEBAR_WIDTH_STORAGE_KEY, String(clamped));
    } catch {
      // ignore storage errors in restricted contexts
    }
  };

  const onMouseDown = (e: ReactMouseEvent) => {
    e.preventDefault();
    isResizingRef.current = true;
    const startX = e.clientX;
    const startWidth = currentWidthRef.current;
    let latestWidth = startWidth;

    const onMouseMove = (moveEvent: MouseEvent) => {
      if (!isResizingRef.current) return;
      latestWidth = clampSidebarWidth(startWidth + moveEvent.clientX - startX);
      setSidebarWidth(latestWidth);
    };

    const onMouseUp = () => {
      isResizingRef.current = false;
      window.removeEventListener("mousemove", onMouseMove);
      window.removeEventListener("mouseup", onMouseUp);
      cleanupRef.current = null;
      if (latestWidth !== startWidth) {
        persistSidebarWidth(latestWidth);
      }
    };

    cleanupRef.current = () => {
      window.removeEventListener("mousemove", onMouseMove);
      window.removeEventListener("mouseup", onMouseUp);
    };

    window.addEventListener("mousemove", onMouseMove);
    window.addEventListener("mouseup", onMouseUp);
  };

  const onKeyDown = (e: ReactKeyboardEvent) => {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    const nextWidth = nextSidebarWidthForKey(currentWidthRef.current, e.key);
    if (nextWidth === null) return;
    e.preventDefault();
    persistSidebarWidth(nextWidth);
  };

  const onDoubleClick = () => {
    persistSidebarWidth(SIDEBAR_WIDTH_DEFAULT);
  };

  const narrowSidebar = () => {
    persistSidebarWidth(stepSidebarWidth(currentWidthRef.current, "narrow"));
  };

  const widenSidebar = () => {
    persistSidebarWidth(stepSidebarWidth(currentWidthRef.current, "widen"));
  };

  const resizerProps: SidebarResizerProps = {
    role: "separator",
    tabIndex: 0,
    "aria-orientation": "vertical",
    "aria-label": "调整侧边栏宽度",
    "aria-valuemin": SIDEBAR_WIDTH_MIN,
    "aria-valuemax": SIDEBAR_WIDTH_MAX,
    "aria-valuenow": sidebarWidth,
    "aria-valuetext": `${sidebarWidth}px`,
    title: "拖拽、按方向键调整或双击重置侧边栏宽度",
    onMouseDown,
    onKeyDown,
    onDoubleClick,
  };

  return { sidebarWidth, resizerProps, narrowSidebar, widenSidebar };
}
