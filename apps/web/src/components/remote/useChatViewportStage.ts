import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from "react";
import {
  computeAwayFromBottomState,
  computeChatViewportStageMetrics,
  computePromptAnchorScrollTop,
  prefersReducedMotion,
  resolveScrollModeAfterUserScroll,
  scrollToAsync,
  type ChatScrollMode,
} from "@xiaoran7/agenthub-remote-core/chat-ux";

export interface UseChatViewportStageParams {
  containerRef: RefObject<HTMLDivElement | null>;
  sessionKey: string;
  isMobile: boolean;
  hasItems: boolean;
  isLoading: boolean;
  isStreaming: boolean;
  contentVersion: number;
  latestUserTurnIndex: number | null;
  promptAnchorEpoch: number;
  initialPinnedBottom?: boolean | undefined;
}

export interface ChatViewportStageHandle {
  scrollMode: ChatScrollMode;
  activeStageTurnIndex: number | null;
  showScrollToBottom: boolean;
  useInitialScrollTarget: boolean;
  getScrollMode: () => ChatScrollMode;
  pauseFollow: () => void;
  syncScrollPosition: () => void;
  handleScroll: () => void;
  scrollToBottom: () => void;
}

export function useChatViewportStage({
  containerRef,
  sessionKey,
  isMobile,
  hasItems,
  isLoading,
  isStreaming,
  contentVersion,
  latestUserTurnIndex,
  promptAnchorEpoch,
  initialPinnedBottom = true,
}: UseChatViewportStageParams): ChatViewportStageHandle {
  const [scrollMode, setScrollMode] = useState<ChatScrollMode>(() =>
    initialPinnedBottom ? "follow" : "paused",
  );
  const [activeStageTurnIndex, setActiveStageTurnIndex] = useState<
    number | null
  >(null);
  const [showScrollToBottom, setShowScrollToBottom] = useState(
    () => !initialPinnedBottom,
  );
  const [useInitialScrollTarget, setUseInitialScrollTarget] = useState(
    () => initialPinnedBottom,
  );

  const scrollModeRef = useRef<ChatScrollMode>(
    initialPinnedBottom ? "follow" : "paused",
  );
  scrollModeRef.current = scrollMode;
  const activeStageRef = useRef<number | null>(null);
  activeStageRef.current = activeStageTurnIndex;

  const prevScrollTopRef = useRef(0);
  const awayFromBottomRef = useRef(!initialPinnedBottom);
  const anchoredScrollTopRef = useRef<number | null>(null);
  const programmaticTokenRef = useRef(0);
  const isProgrammaticRef = useRef(false);
  const settledSessionRef = useRef<string>(
    initialPinnedBottom ? "" : sessionKey,
  );
  const lastSessionKeyRef = useRef<string>(sessionKey);
  const lastHandledAnchorEpochRef = useRef<number>(promptAnchorEpoch);
  const preSendTurnRef = useRef<number>(-1);
  const prevLatestTurnRef = useRef<number | null>(latestUserTurnIndex);
  const waitingForNewTurnRef = useRef(false);
  const pendingAnchorScrollRef = useRef(false);
  const userInteractedRef = useRef(false);

  const syncStageCssVars = useCallback(
    (el: HTMLElement | null) => {
      if (!el) return;
      const metrics = computeChatViewportStageMetrics(
        el.clientHeight,
        isMobile,
      );
      el.style.setProperty("--chat-stage-min-h", `${metrics.stageMinHeight}px`);
      el.style.setProperty("--chat-rest-cushion", `${metrics.restCushion}px`);
    },
    [isMobile],
  );

  // Sync live viewport height into CSS custom properties without React re-renders.
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    syncStageCssVars(el);
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => syncStageCssVars(el));
    ro.observe(el);
    return () => ro.disconnect();
  }, [containerRef, sessionKey, syncStageCssVars]);

  // Any direct user wheel/touch/pointer gesture immediately cancels programmatic scroll lock.
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const yieldProgrammatic = () => {
      userInteractedRef.current = true;
      if (isProgrammaticRef.current) {
        programmaticTokenRef.current += 1;
        isProgrammaticRef.current = false;
      }
      setUseInitialScrollTarget(false);
    };
    el.addEventListener("wheel", yieldProgrammatic, { passive: true });
    el.addEventListener("touchstart", yieldProgrammatic, { passive: true });
    el.addEventListener("pointerdown", yieldProgrammatic, { passive: true });
    return () => {
      el.removeEventListener("wheel", yieldProgrammatic);
      el.removeEventListener("touchstart", yieldProgrammatic);
      el.removeEventListener("pointerdown", yieldProgrammatic);
    };
  }, [containerRef, sessionKey]);

  // Reset per-session scroll & stage state when switching conversations.
  useEffect(() => {
    if (lastSessionKeyRef.current === sessionKey) return;
    lastSessionKeyRef.current = sessionKey;
    const pinned = initialPinnedBottom;
    settledSessionRef.current = pinned ? "" : sessionKey;
    userInteractedRef.current = !pinned;
    waitingForNewTurnRef.current = false;
    pendingAnchorScrollRef.current = false;
    preSendTurnRef.current = -1;
    prevLatestTurnRef.current = null;
    anchoredScrollTopRef.current = null;
    awayFromBottomRef.current = !pinned;
    prevScrollTopRef.current = 0;
    isProgrammaticRef.current = false;
    programmaticTokenRef.current += 1;
    lastHandledAnchorEpochRef.current = promptAnchorEpoch;
    scrollModeRef.current = pinned ? "follow" : "paused";
    activeStageRef.current = null;
    setScrollMode(pinned ? "follow" : "paused");
    setActiveStageTurnIndex(null);
    setShowScrollToBottom(!pinned);
    setUseInitialScrollTarget(pinned);
  }, [sessionKey]);

  // Trigger turn-stage anchoring when user submits a prompt.
  useEffect(() => {
    if (promptAnchorEpoch === lastHandledAnchorEpochRef.current) return;
    lastHandledAnchorEpochRef.current = promptAnchorEpoch;
    userInteractedRef.current = false;
    scrollModeRef.current = "anchored";
    setScrollMode("anchored");
    setShowScrollToBottom(false);
    setUseInitialScrollTarget(false);

    const priorTurn = prevLatestTurnRef.current ?? -1;
    preSendTurnRef.current = priorTurn;
    if (latestUserTurnIndex !== null && latestUserTurnIndex > priorTurn) {
      waitingForNewTurnRef.current = false;
      pendingAnchorScrollRef.current = true;
      activeStageRef.current = latestUserTurnIndex;
      setActiveStageTurnIndex(latestUserTurnIndex);
    } else {
      waitingForNewTurnRef.current = true;
      pendingAnchorScrollRef.current = false;
    }
  }, [promptAnchorEpoch, latestUserTurnIndex]);

  // Complete arming once the newly submitted user turn mounts, or clear on rollback.
  useEffect(() => {
    if (
      waitingForNewTurnRef.current &&
      latestUserTurnIndex !== null &&
      latestUserTurnIndex > preSendTurnRef.current
    ) {
      waitingForNewTurnRef.current = false;
      pendingAnchorScrollRef.current = true;
      activeStageRef.current = latestUserTurnIndex;
      setActiveStageTurnIndex(latestUserTurnIndex);
    } else if (
      activeStageRef.current !== null &&
      (latestUserTurnIndex === null ||
        latestUserTurnIndex < activeStageRef.current)
    ) {
      activeStageRef.current = null;
      setActiveStageTurnIndex(null);
      pendingAnchorScrollRef.current = false;
      waitingForNewTurnRef.current = false;
    }
    prevLatestTurnRef.current = latestUserTurnIndex;
  }, [latestUserTurnIndex]);

  // Smoothly glide the newly sent user prompt up into the upper ~20% anchor
  // so ~80% of the viewport opens below it as a calm streaming stage.
  useLayoutEffect(() => {
    if (!pendingAnchorScrollRef.current || activeStageTurnIndex === null) {
      return;
    }
    const el = containerRef.current;
    if (!el) return;
    const turnNode = el.querySelector<HTMLElement>(
      `[data-turn-index="${activeStageTurnIndex}"]`,
    );
    if (!turnNode) return;

    pendingAnchorScrollRef.current = false;
    syncStageCssVars(el);

    const promptNode =
      turnNode.querySelector<HTMLElement>(".remote-message.user") ?? turnNode;
    const elRect = el.getBoundingClientRect();
    const promptRect = promptNode.getBoundingClientRect();
    const promptOffsetTop = promptRect.top - elRect.top + el.scrollTop;
    const maxScrollTop = Math.max(0, el.scrollHeight - el.clientHeight);
    const targetTop = computePromptAnchorScrollTop({
      viewportHeight: el.clientHeight,
      promptOffsetTop,
      promptHeight: promptRect.height,
      maxScrollTop,
      isMobile,
    });

    anchoredScrollTopRef.current = targetTop;
    if (Math.abs(targetTop - el.scrollTop) <= 2) {
      prevScrollTopRef.current = el.scrollTop;
      return;
    }

    const token = ++programmaticTokenRef.current;
    isProgrammaticRef.current = true;
    const behavior: ScrollBehavior = prefersReducedMotion()
      ? "instant"
      : "smooth";
    void scrollToAsync(el, { top: targetTop, behavior }).then(() => {
      if (programmaticTokenRef.current !== token) return;
      isProgrammaticRef.current = false;
      prevScrollTopRef.current = el.scrollTop;
      const dist = Math.max(
        0,
        el.scrollHeight - el.scrollTop - el.clientHeight,
      );
      const nextAway = computeAwayFromBottomState({
        distFromBottom: dist,
        wasAway: awayFromBottomRef.current,
      });
      awayFromBottomRef.current = nextAway;
      setShowScrollToBottom(nextAway);
    });
  }, [
    activeStageTurnIndex,
    contentVersion,
    containerRef,
    isMobile,
    syncStageCssVars,
  ]);

  // Settled conversation initial load: instant snap to bottom with resting breathing room.
  useEffect(() => {
    if (!sessionKey || !hasItems || isLoading) return;
    if (settledSessionRef.current === sessionKey) return;
    const el = containerRef.current;
    if (!el) return;
    settledSessionRef.current = sessionKey;
    syncStageCssVars(el);
    if (scrollModeRef.current !== "follow" || userInteractedRef.current) return;

    const snapBottom = () => {
      const host = containerRef.current;
      if (
        !host ||
        scrollModeRef.current !== "follow" ||
        userInteractedRef.current
      ) {
        return;
      }
      host.scrollTop = host.scrollHeight;
      prevScrollTopRef.current = host.scrollTop;
      awayFromBottomRef.current = false;
      setShowScrollToBottom(false);
    };

    snapBottom();
    const raf = window.requestAnimationFrame(snapBottom);
    const timer = window.setTimeout(snapBottom, 180);
    return () => {
      window.cancelAnimationFrame(raf);
      window.clearTimeout(timer);
    };
  }, [sessionKey, hasItems, isLoading, containerRef, syncStageCssVars]);

  // Content growth during streaming:
  // - "follow": stay anchored to the tail.
  // - "anchored": keep user prompt steady; only surface the jump pill once reply overflows fold.
  useEffect(() => {
    const el = containerRef.current;
    if (!el || !hasItems) return;

    if (scrollModeRef.current === "follow" && !isProgrammaticRef.current) {
      const raf = window.requestAnimationFrame(() => {
        const host = containerRef.current;
        if (
          !host ||
          scrollModeRef.current !== "follow" ||
          isProgrammaticRef.current
        ) {
          return;
        }
        host.scrollTop = host.scrollHeight;
        prevScrollTopRef.current = host.scrollTop;
        awayFromBottomRef.current = false;
        setShowScrollToBottom(false);
      });
      return () => window.cancelAnimationFrame(raf);
    }

    if (scrollModeRef.current === "anchored" && !isProgrammaticRef.current) {
      const raf = window.requestAnimationFrame(() => {
        const host = containerRef.current;
        if (!host || isProgrammaticRef.current) return;
        const dist = Math.max(
          0,
          host.scrollHeight - host.scrollTop - host.clientHeight,
        );
        const nextAway = computeAwayFromBottomState({
          distFromBottom: dist,
          wasAway: awayFromBottomRef.current,
        });
        awayFromBottomRef.current = nextAway;
        setShowScrollToBottom(nextAway);
      });
      return () => window.cancelAnimationFrame(raf);
    }

    return undefined;
  }, [contentVersion, isStreaming, hasItems, containerRef]);

  const handleScroll = useCallback(() => {
    const el = containerRef.current;
    if (!el) return;
    const currentTop = el.scrollTop;
    const deltaY = currentTop - prevScrollTopRef.current;
    prevScrollTopRef.current = currentTop;

    if (isProgrammaticRef.current) return;

    const dist = Math.max(0, el.scrollHeight - currentTop - el.clientHeight);
    const nextMode = resolveScrollModeAfterUserScroll({
      currentMode: scrollModeRef.current,
      distFromBottom: dist,
      scrollTop: currentTop,
      anchoredScrollTop: anchoredScrollTopRef.current,
      deltaY,
    });
    if (nextMode !== scrollModeRef.current) {
      scrollModeRef.current = nextMode;
      setScrollMode(nextMode);
    }

    const nextAway =
      nextMode === "follow"
        ? false
        : computeAwayFromBottomState({
            distFromBottom: dist,
            wasAway: awayFromBottomRef.current,
          });
    awayFromBottomRef.current = nextAway;
    setShowScrollToBottom((prev) => (prev === nextAway ? prev : nextAway));
  }, [containerRef]);

  const scrollToBottom = useCallback(() => {
    const el = containerRef.current;
    if (!el) return;
    userInteractedRef.current = false;
    scrollModeRef.current = "follow";
    awayFromBottomRef.current = false;
    setScrollMode("follow");
    setShowScrollToBottom(false);
    setUseInitialScrollTarget(false);

    const token = ++programmaticTokenRef.current;
    isProgrammaticRef.current = true;
    const behavior: ScrollBehavior = prefersReducedMotion()
      ? "instant"
      : "smooth";
    void scrollToAsync(el, { top: el.scrollHeight, behavior }).then(() => {
      if (programmaticTokenRef.current !== token) return;
      isProgrammaticRef.current = false;
      prevScrollTopRef.current = el.scrollTop;
    });
  }, [containerRef]);

  const getScrollMode = useCallback(() => scrollModeRef.current, []);

  const pauseFollow = useCallback(() => {
    userInteractedRef.current = true;
    if (isProgrammaticRef.current) {
      programmaticTokenRef.current += 1;
      isProgrammaticRef.current = false;
    }
    setUseInitialScrollTarget(false);
    if (scrollModeRef.current !== "paused") {
      scrollModeRef.current = "paused";
      setScrollMode("paused");
    }
  }, []);

  const syncScrollPosition = useCallback(() => {
    const el = containerRef.current;
    if (!el) return;
    prevScrollTopRef.current = el.scrollTop;
    const dist = Math.max(0, el.scrollHeight - el.scrollTop - el.clientHeight);
    const nextAway =
      scrollModeRef.current === "follow"
        ? false
        : computeAwayFromBottomState({
            distFromBottom: dist,
            wasAway: awayFromBottomRef.current,
          });
    awayFromBottomRef.current = nextAway;
    setShowScrollToBottom((prev) => (prev === nextAway ? prev : nextAway));
  }, [containerRef]);

  return {
    scrollMode,
    activeStageTurnIndex,
    showScrollToBottom,
    useInitialScrollTarget,
    getScrollMode,
    pauseFollow,
    syncScrollPosition,
    handleScroll,
    scrollToBottom,
  };
}
