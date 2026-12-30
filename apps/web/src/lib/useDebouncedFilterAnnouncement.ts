import { useEffect, useRef } from "react";
import { useStatusAnnouncer } from "../components/StatusAnnouncer";

export const DEFAULT_FILTER_ANNOUNCE_DELAY_MS = 280;

export interface DebouncedFilterAnnouncer {
  update: (filterKey: string, message: string, enabled?: boolean) => void;
  dispose: () => void;
}

export function createDebouncedFilterAnnouncer(options: {
  initialFilterKey: string;
  announce: (message: string) => void;
  delayMs?: number | undefined;
  deferWhileDisabled?: boolean | undefined;
  setTimer?: ((cb: () => void, ms: number) => unknown) | undefined;
  clearTimer?: ((id: unknown) => void) | undefined;
}): DebouncedFilterAnnouncer {
  const delayMs = options.delayMs ?? DEFAULT_FILTER_ANNOUNCE_DELAY_MS;
  const deferWhileDisabled = options.deferWhileDisabled ?? false;
  const setTimer =
    options.setTimer ?? ((cb: () => void, ms: number) => setTimeout(cb, ms));
  const clearTimer =
    options.clearTimer ??
    ((id: unknown) => clearTimeout(id as ReturnType<typeof setTimeout>));

  let lastFilterKey = options.initialFilterKey;
  let lastAnnouncedKey = options.initialFilterKey;
  let pendingMessage = "";
  let timerId: unknown = null;
  let disposed = false;

  const cancelPending = () => {
    if (timerId !== null) {
      clearTimer(timerId);
      timerId = null;
    }
  };

  return {
    update(filterKey: string, message: string, enabled = true) {
      if (disposed) return;
      if (!enabled) {
        if (deferWhileDisabled) {
          lastFilterKey = lastAnnouncedKey;
        } else {
          lastFilterKey = filterKey;
          lastAnnouncedKey = filterKey;
        }
        cancelPending();
        return;
      }
      if (filterKey === lastFilterKey) {
        // Keep latest message fresh if a debounced announcement is already queued.
        if (timerId !== null) {
          pendingMessage = message;
        }
        return;
      }
      lastFilterKey = filterKey;
      cancelPending();
      pendingMessage = message;
      timerId = setTimer(() => {
        timerId = null;
        if (disposed) return;
        lastAnnouncedKey = lastFilterKey;
        const next = pendingMessage.trim();
        if (next) {
          options.announce(next);
        }
      }, delayMs);
    },
    dispose() {
      disposed = true;
      cancelPending();
    },
  };
}

export function formatPluginFilterAnnouncement(params: {
  installedCount: number;
  catalogCount: number;
}): string {
  const { installedCount, catalogCount } = params;
  if (installedCount === 0 && catalogCount === 0) {
    return "没有匹配当前筛选条件的插件。";
  }
  return `已筛选出 ${installedCount} 个已安装插件，${catalogCount} 个可用插件。`;
}

export function formatSessionFilterAnnouncement(params: {
  query: string;
  matchCount: number;
  activeDeviceOnline: boolean;
  providerFilter: string;
  currentAgentName: string;
}): string {
  const cleanQuery = params.query.trim();
  if (params.matchCount === 0) {
    if (cleanQuery) {
      return `未找到与 "${cleanQuery}" 匹配的会话`;
    }
    if (!params.activeDeviceOnline) {
      return "电脑已离线";
    }
    if (params.providerFilter === "all") {
      return "当前电脑暂无会话";
    }
    return `暂无 ${params.currentAgentName} 的会话`;
  }
  if (cleanQuery) {
    return `找到 ${params.matchCount} 个匹配会话`;
  }
  return `当前显示 ${params.matchCount} 个会话`;
}

export function formatFindInChatAnnouncement(params: {
  query: string;
  matchCount: number;
  currentMatch: number;
}): string {
  const cleanQuery = params.query.trim();
  if (!cleanQuery) return "";
  if (params.matchCount <= 0) {
    return `未找到与 "${cleanQuery}" 匹配的内容`;
  }
  const safeIndex = Math.min(
    Math.max(0, params.currentMatch),
    params.matchCount - 1,
  );
  return `第 ${safeIndex + 1} 处，共 ${params.matchCount} 处匹配`;
}

export function formatCapabilitiesFilterAnnouncement(params: {
  filter: "all" | "mcp" | "skills" | "hooks";
  query: string;
  mcpCount: number;
  skillsCount: number;
  hooksCount: number;
}): string {
  const cleanQuery = params.query.trim();
  const { filter, mcpCount, skillsCount, hooksCount } = params;

  if (filter === "mcp") {
    if (mcpCount === 0) {
      return cleanQuery
        ? `未找到与 "${cleanQuery}" 匹配的 MCP 服务。`
        : "未发现匹配的 MCP 服务。";
    }
    return `已筛选出 ${mcpCount} 个 MCP 服务。`;
  }
  if (filter === "skills") {
    if (skillsCount === 0) {
      return cleanQuery
        ? `未找到与 "${cleanQuery}" 匹配的扩展技能。`
        : "未发现匹配的扩展技能。";
    }
    return `已筛选出 ${skillsCount} 个扩展技能。`;
  }
  if (filter === "hooks") {
    if (hooksCount === 0) {
      return cleanQuery
        ? `未找到与 "${cleanQuery}" 匹配的生命周期钩子。`
        : "未发现匹配的生命周期钩子。";
    }
    return `已筛选出 ${hooksCount} 个生命周期钩子。`;
  }

  if (mcpCount === 0 && skillsCount === 0 && hooksCount === 0) {
    return cleanQuery
      ? `未找到与 "${cleanQuery}" 匹配的能力项。`
      : "没有匹配当前筛选条件的能力项。";
  }
  return `已筛选出 ${mcpCount} 个 MCP 服务，${skillsCount} 个技能，${hooksCount} 个钩子。`;
}

export function useDebouncedFilterAnnouncement(
  filterKey: string,
  message: string,
  options: {
    delayMs?: number | undefined;
    enabled?: boolean | undefined;
    deferWhileDisabled?: boolean | undefined;
  } = {},
): void {
  const { announce } = useStatusAnnouncer();
  const delayMs = options.delayMs ?? DEFAULT_FILTER_ANNOUNCE_DELAY_MS;
  const enabled = options.enabled ?? true;
  const deferWhileDisabled = options.deferWhileDisabled ?? false;
  const announcerRef = useRef<DebouncedFilterAnnouncer | null>(null);
  const initialFilterKeyRef = useRef(filterKey);

  useEffect(() => {
    const announcer = createDebouncedFilterAnnouncer({
      initialFilterKey: initialFilterKeyRef.current,
      announce,
      delayMs,
      deferWhileDisabled,
    });
    announcerRef.current = announcer;
    return () => {
      announcer.dispose();
      announcerRef.current = null;
    };
  }, [announce, delayMs, deferWhileDisabled]);

  useEffect(() => {
    initialFilterKeyRef.current = filterKey;
    announcerRef.current?.update(filterKey, message, enabled);
  }, [filterKey, message, enabled]);
}
