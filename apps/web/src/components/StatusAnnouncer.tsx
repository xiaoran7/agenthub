import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";

export interface StatusAnnouncerContextValue {
  announce: (message: string) => void;
}

export interface StatusAnnouncerController {
  announce: (message: string) => void;
  dispose: () => void;
}

export type FrameScheduler = (callback: () => void) => () => void;

function defaultFrameScheduler(callback: () => void): () => void {
  if (
    typeof requestAnimationFrame === "function" &&
    typeof cancelAnimationFrame === "function"
  ) {
    const frameId = requestAnimationFrame(callback);
    return () => cancelAnimationFrame(frameId);
  }
  const timerId = setTimeout(callback, 0);
  return () => clearTimeout(timerId);
}

export function createStatusAnnouncerController(options: {
  onChange: (message: string) => void;
  schedule?: FrameScheduler | undefined;
}): StatusAnnouncerController {
  const schedule = options.schedule ?? defaultFrameScheduler;
  let lastMessage = "";
  let cancelPending: (() => void) | null = null;
  let disposed = false;

  const cancelScheduled = () => {
    if (cancelPending !== null) {
      const cancel = cancelPending;
      cancelPending = null;
      cancel();
    }
  };

  return {
    announce(rawMessage: string) {
      if (disposed) return;
      const message = rawMessage.trim();
      if (!message) return;

      cancelScheduled();

      if (message === lastMessage) {
        options.onChange("");
        cancelPending = schedule(() => {
          cancelPending = null;
          if (disposed) return;
          lastMessage = message;
          options.onChange(message);
        });
        return;
      }

      lastMessage = message;
      options.onChange(message);
    },
    dispose() {
      disposed = true;
      cancelScheduled();
    },
  };
}

const NOOP_ANNOUNCER: StatusAnnouncerContextValue = {
  announce: () => {},
};

const StatusAnnouncerContext =
  createContext<StatusAnnouncerContextValue>(NOOP_ANNOUNCER);

export interface StatusAnnouncerProviderProps {
  children: ReactNode;
}

export function StatusAnnouncerProvider({
  children,
}: StatusAnnouncerProviderProps) {
  const [message, setMessage] = useState("");
  const controllerRef = useRef<StatusAnnouncerController | null>(null);

  if (controllerRef.current === null) {
    controllerRef.current = createStatusAnnouncerController({
      onChange: setMessage,
    });
  }

  useEffect(() => {
    const controller = createStatusAnnouncerController({
      onChange: setMessage,
    });
    controllerRef.current = controller;
    return () => {
      controller.dispose();
    };
  }, []);

  const announce = useCallback((nextMessage: string) => {
    controllerRef.current?.announce(nextMessage);
  }, []);

  const value = useMemo<StatusAnnouncerContextValue>(
    () => ({ announce }),
    [announce],
  );

  return (
    <StatusAnnouncerContext.Provider value={value}>
      {children}
      <div
        className="sr-only"
        role="status"
        aria-live="polite"
        aria-atomic="true"
      >
        {message}
      </div>
    </StatusAnnouncerContext.Provider>
  );
}

export function useStatusAnnouncer(): StatusAnnouncerContextValue {
  return useContext(StatusAnnouncerContext);
}
