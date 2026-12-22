import {
  useCallback,
  useId,
  useRef,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";

export function nextTabIndex(
  currentIndex: number,
  count: number,
  key: string,
): number {
  if (count <= 0) return -1;
  switch (key) {
    case "ArrowRight":
      return currentIndex < 0 ? 0 : (currentIndex + 1) % count;
    case "ArrowLeft":
      return currentIndex <= 0 ? count - 1 : (currentIndex - 1 + count) % count;
    case "Home":
      return 0;
    case "End":
      return count - 1;
    default:
      return -1;
  }
}

export function getTabElementIds(
  prefix: string,
  key: string,
): { tabId: string; panelId: string } {
  return {
    tabId: `${prefix}-tab-${key}`,
    panelId: `${prefix}-panel-${key}`,
  };
}

export interface UseRovingTablistOptions<T extends string> {
  tabs: readonly T[];
  activeTab: T;
  onSelectTab: (tab: T) => void;
  idPrefix?: string;
  hasPanel?: boolean;
}

export interface RovingTabProps {
  id: string;
  role: "tab";
  tabIndex: 0 | -1;
  "aria-selected": boolean;
  "aria-controls"?: string;
  ref: (el: HTMLButtonElement | null) => void;
  onKeyDown: (event: ReactKeyboardEvent<HTMLButtonElement>) => void;
}

export interface RovingTabPanelProps {
  id: string;
  role: "tabpanel";
  "aria-labelledby": string;
}

export function useRovingTablist<T extends string>({
  tabs,
  activeTab,
  onSelectTab,
  idPrefix,
  hasPanel = true,
}: UseRovingTablistOptions<T>) {
  const reactId = useId();
  const prefix = idPrefix ?? reactId;
  const tabRefs = useRef<Record<string, HTMLButtonElement | null>>({});

  const getTabId = useCallback(
    (key: T) => getTabElementIds(prefix, key).tabId,
    [prefix],
  );

  const getPanelId = useCallback(
    (key: T) => getTabElementIds(prefix, key).panelId,
    [prefix],
  );

  const handleKeyDown = useCallback(
    (key: T, event: ReactKeyboardEvent<HTMLButtonElement>) => {
      if (event.nativeEvent.isComposing || event.keyCode === 229) return;
      const currentIndex = tabs.indexOf(key);
      const targetIndex = nextTabIndex(currentIndex, tabs.length, event.key);
      if (targetIndex < 0) return;
      const nextKey = tabs[targetIndex];
      if (!nextKey) return;
      event.preventDefault();
      if (nextKey !== activeTab) {
        onSelectTab(nextKey);
      }
      tabRefs.current[nextKey]?.focus();
    },
    [tabs, activeTab, onSelectTab],
  );

  const getTabProps = useCallback(
    (key: T): RovingTabProps => {
      const { tabId, panelId } = getTabElementIds(prefix, key);
      const selected = activeTab === key;
      return {
        id: tabId,
        role: "tab",
        tabIndex: selected ? 0 : -1,
        "aria-selected": selected,
        ...(hasPanel ? { "aria-controls": panelId } : {}),
        ref: (el: HTMLButtonElement | null) => {
          tabRefs.current[key] = el;
        },
        onKeyDown: (event: ReactKeyboardEvent<HTMLButtonElement>) =>
          handleKeyDown(key, event),
      };
    },
    [prefix, activeTab, hasPanel, handleKeyDown],
  );

  const getPanelProps = useCallback(
    (key: T): RovingTabPanelProps => {
      const { tabId, panelId } = getTabElementIds(prefix, key);
      return {
        id: panelId,
        role: "tabpanel",
        "aria-labelledby": tabId,
      };
    },
    [prefix],
  );

  return {
    getTabId,
    getPanelId,
    getTabProps,
    getPanelProps,
  };
}
