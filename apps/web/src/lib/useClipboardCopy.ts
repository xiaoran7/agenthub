import { useCallback, useEffect, useRef, useState } from "react";
import { useStatusAnnouncer } from "../components/StatusAnnouncer";
import { copyTextToClipboard } from "./clipboard";

const DEFAULT_COPY_KEY = "__default__";
const DEFAULT_RESET_MS = 2000;
const DEFAULT_ANNOUNCEMENT = "已复制到剪贴板";

export interface UseClipboardCopyOptions {
  /** Milliseconds before clearing copied state. Pass `0` to keep until `reset()`. */
  resetMs?: number | undefined;
  /** Default polite status message announced after a successful copy. */
  defaultAnnouncement?: string | undefined;
}

export interface CopyActionOptions {
  key?: string | undefined;
  announcement?: string | undefined;
}

export interface UseClipboardCopyResult {
  copiedKey: string | null;
  copied: boolean;
  isCopied: (key?: string) => boolean;
  copy: (text: string, options?: CopyActionOptions) => Promise<boolean>;
  reset: () => void;
}

export async function performClipboardCopy(options: {
  text: string;
  announcement: string;
  announce: (message: string) => void;
  copyImpl?: ((text: string) => Promise<boolean>) | undefined;
}): Promise<boolean> {
  const copyImpl = options.copyImpl ?? copyTextToClipboard;
  const ok = await copyImpl(options.text);
  if (!ok) return false;
  if (options.announcement.trim()) {
    options.announce(options.announcement);
  }
  return true;
}

export function useClipboardCopy(
  options: UseClipboardCopyOptions = {},
): UseClipboardCopyResult {
  const resetMs = options.resetMs ?? DEFAULT_RESET_MS;
  const defaultAnnouncement =
    options.defaultAnnouncement ?? DEFAULT_ANNOUNCEMENT;
  const { announce } = useStatusAnnouncer();

  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (timerRef.current !== null) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };
  }, []);

  const reset = useCallback(() => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    if (mountedRef.current) {
      setCopiedKey(null);
    }
  }, []);

  const copy = useCallback(
    async (
      text: string,
      actionOptions: CopyActionOptions = {},
    ): Promise<boolean> => {
      const targetKey = actionOptions.key ?? DEFAULT_COPY_KEY;
      const announcement = actionOptions.announcement ?? defaultAnnouncement;
      const ok = await performClipboardCopy({
        text,
        announcement,
        announce,
      });
      if (!ok) return false;
      if (!mountedRef.current) return true;

      setCopiedKey(targetKey);
      if (timerRef.current !== null) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      if (resetMs > 0) {
        timerRef.current = setTimeout(() => {
          timerRef.current = null;
          if (mountedRef.current) {
            setCopiedKey((current) => (current === targetKey ? null : current));
          }
        }, resetMs);
      }
      return true;
    },
    [announce, defaultAnnouncement, resetMs],
  );

  const isCopied = useCallback(
    (key = DEFAULT_COPY_KEY) => copiedKey === key,
    [copiedKey],
  );

  return {
    copiedKey,
    copied: copiedKey !== null,
    isCopied,
    copy,
    reset,
  };
}
