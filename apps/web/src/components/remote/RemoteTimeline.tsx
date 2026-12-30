import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from "react";
import { groupVisibleIntoTurns } from "@xiaoran7/agenthub-remote-core/chat-ux";
import {
  alignContainerToAnchor,
  alignContainerToFindMatch,
  captureFirstVisibleAnchor,
  computeFrozenVisibleCount,
  ensureAnchorVisibleCount,
  getGroupAnchorKey,
  hasGroupAnchorKey,
  type CapturedAnchor,
  type TimelineAnchorSnapshot,
} from "../../lib/timeline-anchor";
import {
  cleanBannerText,
  remoteError,
  type ConversationGroup,
  type DiscoveryCandidate,
  type OptimisticPrompt,
  type RemoteCommandRecord,
  type RemoteSession,
  type TurnFailure,
  type PlanStepEntry,
} from "@xiaoran7/agenthub-remote-core/fold";
import {
  formatFallbackTitle,
  getProviderInfo,
  type PluginTreeHint,
} from "../../lib/session-tree";
import { ConversationSkeleton } from "../ConversationSkeleton";
import { ErrorBoundary } from "../ErrorBoundary";
import { RemoteMessageCard } from "../RemoteMessageCard";
import { RemoteToolCard } from "../RemoteToolCard";
import { RemoteActivityGroup } from "./RemoteActivityGroup";
import { RemoteFindInChatBar } from "./RemoteFindInChatBar";
import {
  RemoteLiveProgress,
  buildActiveTurnKey,
  isWebAwaitingPromptDelivery,
} from "./RemoteLiveProgress";
import { useChatViewportStage } from "./useChatViewportStage";
import {
  clampMatchIndex,
  findMatchingTranscriptGroups,
  stepMatchIndex,
} from "../../lib/transcript-find";

export interface RemoteTimelineProps {
  timelineRef: RefObject<HTMLDivElement | null>;
  anchorCacheRef?: RefObject<Map<string, TimelineAnchorSnapshot>> | undefined;
  snapshotEpoch?: number | undefined;
  session?: RemoteSession | undefined;
  discovered: Map<string, DiscoveryCandidate>;
  allKnownPlugins?: ReadonlyArray<PluginTreeHint> | undefined;
  isMobile: boolean;
  connected: boolean;
  isReadOnlyExternal: boolean;
  releasingControl: boolean;
  busy: boolean;
  sessionLoading: boolean;
  itemsCount: number;
  itemGroups: ConversationGroup[];
  planSteps?: ReadonlyArray<PlanStepEntry> | undefined;
  isTurnExecuting: boolean;
  isWaitingFirstAssistant: boolean;
  optimisticPrompts: OptimisticPrompt[];
  hasInFlightPrompt: boolean;
  turnFailure: TurnFailure | null;
  latestFailure?: RemoteCommandRecord | undefined;
  dismissedFailure: string | null;
  hasPendingInterventions: boolean;
  promptAnchorEpoch: number;
  onDismissFailure: (text: string) => void;
  findOpen?: boolean | undefined;
  findFocusEpoch?: number | undefined;
  initialFindQuery?: string | undefined;
  onCloseFind?: (() => void) | undefined;
}

export function RemoteTimeline({
  timelineRef,
  anchorCacheRef,
  snapshotEpoch = 0,
  session,
  discovered,
  allKnownPlugins,
  isMobile,
  connected,
  isReadOnlyExternal,
  releasingControl,
  busy,
  sessionLoading,
  itemsCount,
  itemGroups,
  planSteps,
  isTurnExecuting,
  isWaitingFirstAssistant: _isWaitingFirstAssistant,
  optimisticPrompts,
  hasInFlightPrompt,
  turnFailure,
  latestFailure,
  dismissedFailure,
  hasPendingInterventions,
  promptAnchorEpoch,
  onDismissFailure,
  findOpen = false,
  findFocusEpoch = 0,
  initialFindQuery = "",
  onCloseFind,
}: RemoteTimelineProps) {
  const INITIAL_VISIBLE_GROUPS = 80;
  const sessionKey = session
    ? `${session.runner_id}/${session.binding.hub_session_id}`
    : "";
  const [findQuery, setFindQuery] = useState(initialFindQuery);
  const [rawMatchIndex, setRawMatchIndex] = useState(0);
  const [findNavSeq, setFindNavSeq] = useState(0);
  const findMatches = useMemo(
    () => (findOpen ? findMatchingTranscriptGroups(itemGroups, findQuery) : []),
    [findOpen, itemGroups, findQuery],
  );
  const activeMatchIndex = clampMatchIndex(rawMatchIndex, findMatches.length);
  const activeMatch =
    findOpen && findMatches.length > 0
      ? (findMatches[activeMatchIndex] ?? null)
      : null;
  const activeHighlightQuery =
    findOpen && findQuery.trim() ? findQuery.trim() : undefined;

  const initialSavedAnchor = sessionKey
    ? anchorCacheRef?.current.get(sessionKey)
    : undefined;
  const initialPinnedBottom = initialSavedAnchor
    ? initialSavedAnchor.isPinnedBottom
    : true;
  const [visibleCount, setVisibleCount] = useState(() => {
    const base = initialSavedAnchor?.visibleCount ?? INITIAL_VISIBLE_GROUPS;
    const withSaved =
      initialSavedAnchor && !initialSavedAnchor.isPinnedBottom
        ? ensureAnchorVisibleCount(
            itemGroups,
            base,
            initialSavedAnchor.anchorItemKey,
          )
        : base;
    return activeMatch
      ? ensureAnchorVisibleCount(itemGroups, withSaved, activeMatch.anchorKey)
      : withSaved;
  });
  const [prevGroupCount, setPrevGroupCount] = useState(itemGroups.length);
  const [prevSnapshotEpoch, setPrevSnapshotEpoch] = useState(snapshotEpoch);
  const isPinnedBottomRef = useRef(initialPinnedBottom);
  const visibleCountRef = useRef(visibleCount);
  const pendingAnchorRef = useRef<CapturedAnchor | null>(
    initialSavedAnchor &&
      !initialSavedAnchor.isPinnedBottom &&
      initialSavedAnchor.anchorItemKey
      ? {
          anchorItemKey: initialSavedAnchor.anchorItemKey,
          offsetTop: initialSavedAnchor.offsetTop,
        }
      : null,
  );
  const lastSessionKeyRef = useRef(sessionKey);

  let effectiveVisibleCount = visibleCount;
  const armSavedAnchor = () => {
    if (isPinnedBottomRef.current || !sessionKey) return;
    const saved = anchorCacheRef?.current.get(sessionKey);
    if (!saved || saved.isPinnedBottom || !saved.anchorItemKey) return;
    const ensured = ensureAnchorVisibleCount(
      itemGroups,
      effectiveVisibleCount,
      saved.anchorItemKey,
    );
    if (ensured !== effectiveVisibleCount) {
      effectiveVisibleCount = ensured;
      setVisibleCount(ensured);
    }
    pendingAnchorRef.current = {
      anchorItemKey: saved.anchorItemKey,
      offsetTop: saved.offsetTop,
    };
  };

  let shouldArmAnchor = false;
  if (itemGroups.length !== prevGroupCount) {
    const prevCount = prevGroupCount;
    setPrevGroupCount(itemGroups.length);
    const nextVisible = computeFrozenVisibleCount(
      prevCount,
      itemGroups.length,
      effectiveVisibleCount,
      isPinnedBottomRef.current,
    );
    if (nextVisible !== effectiveVisibleCount) {
      effectiveVisibleCount = nextVisible;
      setVisibleCount(nextVisible);
    }
    const prevHiddenCount = Math.max(0, prevCount - visibleCount);
    if (
      !isPinnedBottomRef.current &&
      prevHiddenCount > 0 &&
      itemGroups.length < prevCount
    ) {
      shouldArmAnchor = true;
    }
  }

  if (snapshotEpoch !== prevSnapshotEpoch) {
    setPrevSnapshotEpoch(snapshotEpoch);
    shouldArmAnchor = true;
  }

  if (shouldArmAnchor) {
    armSavedAnchor();
  }

  if (pendingAnchorRef.current && itemGroups.length > 0) {
    const ensured = ensureAnchorVisibleCount(
      itemGroups,
      effectiveVisibleCount,
      pendingAnchorRef.current.anchorItemKey,
    );
    if (ensured !== effectiveVisibleCount) {
      effectiveVisibleCount = ensured;
      setVisibleCount(ensured);
    }
  }

  useEffect(() => {
    if (lastSessionKeyRef.current === sessionKey) return;
    lastSessionKeyRef.current = sessionKey;
    setFindQuery("");
    setRawMatchIndex(0);
    const saved = sessionKey
      ? anchorCacheRef?.current.get(sessionKey)
      : undefined;
    const base = saved?.visibleCount ?? INITIAL_VISIBLE_GROUPS;
    setVisibleCount(
      saved && !saved.isPinnedBottom
        ? ensureAnchorVisibleCount(itemGroups, base, saved.anchorItemKey)
        : base,
    );
    setPrevGroupCount(itemGroups.length);
    pendingAnchorRef.current =
      saved && !saved.isPinnedBottom && saved.anchorItemKey
        ? { anchorItemKey: saved.anchorItemKey, offsetTop: saved.offsetTop }
        : null;
  }, [sessionKey]);

  useEffect(() => {
    if (!findOpen) {
      setFindQuery("");
      setRawMatchIndex(0);
    }
  }, [findOpen]);

  const hiddenGroupCount = Math.max(0, itemGroups.length - visibleCount);
  const visibleGroups =
    hiddenGroupCount > 0 ? itemGroups.slice(hiddenGroupCount) : itemGroups;

  const { turns, latestUserTurnIndex } = useMemo(
    () =>
      groupVisibleIntoTurns(
        itemGroups,
        hiddenGroupCount,
        (group) => group.type === "single" && group.item.kind === "user",
      ),
    [itemGroups, hiddenGroupCount],
  );

  const sessionProviderName = session
    ? getProviderInfo(
        session.binding.provider_session_id,
        discovered.get(
          `${session.runner_id}/${session.binding.provider_session_id}`,
        )?.provider ?? session.provider,
        allKnownPlugins,
      ).name
    : getProviderInfo("", undefined, allKnownPlugins).name;

  const retryingText =
    isTurnExecuting && turnFailure?.retrying
      ? cleanBannerText(turnFailure.message)
      : "";
  const failText =
    !isTurnExecuting &&
    !sessionLoading &&
    (turnFailure && !turnFailure.retrying
      ? cleanBannerText(turnFailure.message)
      : latestFailure
        ? remoteError(new Error(latestFailure.receipt?.code ?? ""))
        : session?.binding.execution_state === "error"
          ? "上一轮执行异常中断，请检查当前客户端模型或网关配置后重试。"
          : "");

  const singleTopNotice = (() => {
    if (!session) return null;
    if (releasingControl) {
      return { tone: "info" as const, text: "正在将控制权归还给电脑端…" };
    }
    if (!session.online) {
      return {
        tone: "muted" as const,
        text: "电脑当前离线，可继续浏览已同步的历史与编辑草稿。",
      };
    }
    if (!connected && isReadOnlyExternal) {
      return {
        tone: "info" as const,
        text: "电脑端正在执行中，当前实时只读同步；完成后发消息将自动接管。",
      };
    }
    return null;
  })();

  const lastGroup = itemGroups.at(-1);
  const lastActivity =
    lastGroup?.type === "activity_group" ? lastGroup.entries.at(-1) : undefined;
  const lastVisibleItem =
    lastGroup?.type === "single"
      ? lastGroup.item
      : lastActivity?.type === "tool"
        ? lastActivity.item
        : undefined;

  const lastTextLen =
    lastGroup?.type === "single"
      ? (lastGroup.answerText?.length ?? lastGroup.item.text.length)
      : lastGroup?.type === "activity_group"
        ? lastGroup.entries.length
        : 0;
  const contentVersion =
    itemGroups.length * 100000 +
    lastTextLen +
    (isTurnExecuting ? 1 : 0) +
    (failText ? 2 : 0) +
    (planSteps?.length ?? 0) * 10;

  const viewportStage = useChatViewportStage({
    containerRef: timelineRef,
    sessionKey,
    isMobile,
    hasItems: turns.length > 0,
    isLoading: !session || ((sessionLoading || busy) && itemsCount === 0),
    isStreaming: isTurnExecuting,
    contentVersion,
    latestUserTurnIndex,
    promptAnchorEpoch,
    initialPinnedBottom,
  });

  isPinnedBottomRef.current = viewportStage.scrollMode === "follow";
  visibleCountRef.current = visibleCount;

  const persistAnchor = useCallback(
    (container: HTMLElement | null, isPinned: boolean) => {
      if (!sessionKey || !anchorCacheRef) return;
      if (isPinned) {
        anchorCacheRef.current.set(sessionKey, {
          anchorItemKey: "",
          offsetTop: 0,
          visibleCount: visibleCountRef.current,
          isPinnedBottom: true,
        });
        return;
      }
      if (!container || container.clientHeight === 0) return;
      const captured = captureFirstVisibleAnchor(container);
      if (captured) {
        anchorCacheRef.current.set(sessionKey, {
          anchorItemKey: captured.anchorItemKey,
          offsetTop: captured.offsetTop,
          visibleCount: visibleCountRef.current,
          isPinnedBottom: false,
        });
      }
    },
    [sessionKey, anchorCacheRef],
  );

  useLayoutEffect(() => {
    if (!findOpen || !activeMatch) return;
    const ensured = ensureAnchorVisibleCount(
      itemGroups,
      visibleCountRef.current,
      activeMatch.anchorKey,
    );
    if (ensured !== visibleCountRef.current) {
      setVisibleCount(ensured);
    }
    viewportStage.pauseFollow();
    isPinnedBottomRef.current = false;
    pendingAnchorRef.current = {
      anchorItemKey: activeMatch.anchorKey,
      offsetTop: 64,
      alignToActiveMark: true,
    };
  }, [findOpen, activeMatch?.anchorKey, findNavSeq, viewportStage.pauseFollow]);

  useLayoutEffect(() => {
    const pending = pendingAnchorRef.current;
    const container = timelineRef.current;
    if (!pending || !container || turns.length === 0) return;
    const alignFn = pending.alignToActiveMark
      ? alignContainerToFindMatch
      : alignContainerToAnchor;
    if (alignFn(container, pending.anchorItemKey, pending.offsetTop)) {
      pendingAnchorRef.current = null;
      viewportStage.syncScrollPosition();
      persistAnchor(container, false);
    } else if (!hasGroupAnchorKey(itemGroups, pending.anchorItemKey)) {
      pendingAnchorRef.current = null;
      viewportStage.syncScrollPosition();
      persistAnchor(container, isPinnedBottomRef.current);
    }
  }, [
    visibleCount,
    hiddenGroupCount,
    itemGroups,
    turns.length,
    snapshotEpoch,
    activeMatch?.anchorKey,
    findNavSeq,
    timelineRef,
    viewportStage.syncScrollPosition,
    persistAnchor,
  ]);

  useLayoutEffect(() => {
    return () => {
      persistAnchor(timelineRef.current, isPinnedBottomRef.current);
    };
  }, [persistAnchor, timelineRef]);

  const handleTimelineScroll = useCallback(() => {
    viewportStage.handleScroll();
    const pinned = viewportStage.getScrollMode() === "follow";
    isPinnedBottomRef.current = pinned;
    persistAnchor(timelineRef.current, pinned);
  }, [viewportStage, persistAnchor, timelineRef]);

  const handleLoadOlder = useCallback(
    (nextCount: number) => {
      const container = timelineRef.current;
      if (container) {
        const captured = captureFirstVisibleAnchor(container);
        if (captured) {
          pendingAnchorRef.current = captured;
        }
      }
      viewportStage.pauseFollow();
      isPinnedBottomRef.current = false;
      setVisibleCount(nextCount);
    },
    [timelineRef, viewportStage],
  );

  const handleScrollToBottom = useCallback(() => {
    pendingAnchorRef.current = null;
    isPinnedBottomRef.current = true;
    viewportStage.scrollToBottom();
    persistAnchor(timelineRef.current, true);
  }, [viewportStage, persistAnchor, timelineRef]);

  const canObserveLiveSession = Boolean(
    session?.online && (connected || isReadOnlyExternal),
  );
  const hasLiveTurn = Boolean(
    canObserveLiveSession && session?.binding.current_turn_id,
  );
  const canShowLiveRunning = Boolean(
    canObserveLiveSession &&
    (session?.binding.current_turn_id ||
      session?.binding.execution_state === "running" ||
      isTurnExecuting),
  );

  const handleFindQueryChange = useCallback((next: string) => {
    setFindQuery(next);
    setRawMatchIndex(0);
    setFindNavSeq((n) => n + 1);
  }, []);

  const handleFindStep = useCallback(
    (delta: 1 | -1) => {
      if (findMatches.length === 0) return;
      setRawMatchIndex((prev) =>
        stepMatchIndex(
          clampMatchIndex(prev, findMatches.length),
          findMatches.length,
          delta,
        ),
      );
      setFindNavSeq((n) => n + 1);
    },
    [findMatches.length],
  );

  const handleCloseFind = useCallback(() => {
    setFindQuery("");
    setRawMatchIndex(0);
    onCloseFind?.();
  }, [onCloseFind]);

  const renderGroupNode = (group: ConversationGroup) => {
    const anchorKey = getGroupAnchorKey(group);
    const isActiveMatch = activeMatch?.anchorKey === anchorKey;
    if (group.type === "activity_group") {
      const last = group.entries.at(-1);
      const activeThinkingId =
        hasLiveTurn &&
        last?.type === "thinking" &&
        last.unclosed &&
        group === lastGroup
          ? last.id
          : undefined;
      return (
        <ErrorBoundary key={anchorKey} scope="item" resetKey={anchorKey}>
          <RemoteActivityGroup
            entries={group.entries}
            activeThinkingId={activeThinkingId}
            allowLiveRunning={canShowLiveRunning}
            forceOpen={isActiveMatch}
            highlightQuery={activeHighlightQuery}
            isActiveMatch={isActiveMatch}
            activeMatchedEntryIds={
              isActiveMatch ? activeMatch.matchedEntryIds : undefined
            }
            anchorKey={anchorKey}
          />
        </ErrorBoundary>
      );
    }
    const item = group.item;
    if (item.kind === "tool") {
      return (
        <ErrorBoundary key={anchorKey} scope="item" resetKey={anchorKey}>
          <RemoteToolCard
            item={item}
            allowLiveRunning={canShowLiveRunning}
            forceOpen={isActiveMatch}
            highlightQuery={activeHighlightQuery}
            isActiveMatch={isActiveMatch}
            anchorKey={anchorKey}
          />
        </ErrorBoundary>
      );
    }

    const isStreamingThis = Boolean(
      item.kind === "assistant" && hasLiveTurn && item === lastVisibleItem,
    );
    const providerName = item.kind !== "user" ? sessionProviderName : undefined;

    const displayItem =
      item.kind === "user" &&
      item.status === "running" &&
      session?.binding.execution_state === "running"
        ? { ...item, status: undefined }
        : item;

    return (
      <ErrorBoundary key={anchorKey} scope="item" resetKey={anchorKey}>
        <RemoteMessageCard
          item={displayItem}
          answerText={group.answerText}
          isStreamingThis={isStreamingThis}
          providerName={providerName}
          highlightQuery={activeHighlightQuery}
          isActiveMatch={isActiveMatch}
          anchorKey={anchorKey}
        />
      </ErrorBoundary>
    );
  };

  const renderTurnFooter = () => (
    <>
      <RemoteLiveProgress
        itemGroups={itemGroups}
        eventPlanSteps={planSteps ?? []}
        isTurnExecuting={isTurnExecuting}
        allowLiveRunning={canShowLiveRunning}
        awaitingPromptDelivery={isWebAwaitingPromptDelivery({
          executionState: session?.binding.execution_state,
          hasOptimisticPrompts: optimisticPrompts.length > 0,
          hasInFlightPrompt,
          itemGroups,
        })}
        hasPendingInterventions={hasPendingInterventions}
        isStreamingAssistant={Boolean(
          lastVisibleItem?.kind === "assistant" && hasLiveTurn,
        )}
        retryingText={retryingText}
        activeTurnKey={buildActiveTurnKey(
          sessionKey,
          session?.binding.current_turn_id,
          latestUserTurnIndex,
        )}
      />

      {retryingText && retryingText !== dismissedFailure && (
        <div className="remote-notice session-control" role="status">
          <span>
            <strong>连接重试中：</strong>
            {retryingText}
          </span>
          <button
            type="button"
            aria-label="关闭重试提示"
            onClick={() => onDismissFailure(retryingText)}
          >
            ×
          </button>
        </div>
      )}

      {failText && failText !== dismissedFailure && (
        <div className="remote-timeline-error" role="alert">
          <div className="remote-timeline-error-body">
            <strong>
              {latestFailure?.receipt?.code === "native_writer_busy"
                ? "接管失败"
                : "本轮执行未完成"}
            </strong>
            <span>{failText}</span>
          </div>
          <button
            type="button"
            aria-label="关闭提示"
            onClick={() => onDismissFailure(failText)}
          >
            ×
          </button>
        </div>
      )}
    </>
  );

  const hasVisibleTurns = turns.length > 0;

  return (
    <>
      {singleTopNotice && (
        <div
          className={`remote-slim-status-bar tone-${singleTopNotice.tone}`}
          role="status"
        >
          <span className="remote-slim-status-dot" aria-hidden="true" />
          <span>{singleTopNotice.text}</span>
        </div>
      )}

      {findOpen && (
        <RemoteFindInChatBar
          query={findQuery}
          onQueryChange={handleFindQueryChange}
          matchCount={findMatches.length}
          currentMatch={activeMatchIndex}
          focusEpoch={findFocusEpoch}
          onPrev={() => handleFindStep(-1)}
          onNext={() => handleFindStep(1)}
          onClose={handleCloseFind}
        />
      )}

      <div
        className="remote-timeline cds-scroll-fade-mask"
        ref={timelineRef}
        onScroll={handleTimelineScroll}
        role="region"
        aria-label="会话内容"
      >
        {hiddenGroupCount > 0 && (
          <div
            className="remote-notice session-control"
            style={{ marginBottom: 14 }}
          >
            <span>
              已折叠较早的 {hiddenGroupCount} 条历史记录，优先展示最新{" "}
              {visibleGroups.length} 条以保证流畅度
            </span>
            <div style={{ display: "flex", gap: "8px", alignItems: "center" }}>
              <button
                type="button"
                onClick={() =>
                  handleLoadOlder(visibleCount + INITIAL_VISIBLE_GROUPS)
                }
              >
                加载更早 {Math.min(INITIAL_VISIBLE_GROUPS, hiddenGroupCount)} 条
              </button>
              <button
                type="button"
                onClick={() => handleLoadOlder(itemGroups.length)}
              >
                展开全部
              </button>
            </div>
          </div>
        )}

        {turns.map((turn, idx) => {
          const isLastTurn = idx === turns.length - 1;
          const isStageActive =
            turn.isUserTurn &&
            viewportStage.activeStageTurnIndex !== null &&
            turn.turnIndex === viewportStage.activeStageTurnIndex;
          return (
            <div
              key={turn.key}
              className={`remote-turn-group${isStageActive ? " is-stage-active" : ""}`}
              data-turn-index={turn.turnIndex}
            >
              {turn.items.map(renderGroupNode)}
              {isLastTurn ? renderTurnFooter() : null}
            </div>
          );
        })}

        {!hasVisibleTurns ? renderTurnFooter() : null}

        {!session ||
        ((sessionLoading || busy) && itemsCount === 0 && !hasVisibleTurns) ? (
          <ConversationSkeleton label="正在加载会话内容…" />
        ) : itemsCount === 0 && !hasVisibleTurns ? (
          <div className="remote-timeline-empty">
            <div className="remote-timeline-empty-glyph" aria-hidden="true">
              <svg
                width="26"
                height="26"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
              </svg>
            </div>
            <h3 className="remote-timeline-empty-title">
              {discovered.get(
                `${session.runner_id}/${session.binding.provider_session_id}`,
              )?.title || formatFallbackTitle()}
            </h3>
            <p className="remote-timeline-empty-desc">
              {session.online ? "输入指令开始这段对话" : "电脑离线"}
            </p>
          </div>
        ) : null}

        {hasVisibleTurns && (
          <div
            className={`remote-timeline-bottom-cushion${viewportStage.useInitialScrollTarget ? " is-initial-scroll-target" : ""}`}
            aria-hidden="true"
          />
        )}
      </div>

      {viewportStage.showScrollToBottom && hasVisibleTurns && (
        <button
          type="button"
          className="remote-scroll-bottom-btn"
          onClick={handleScrollToBottom}
          aria-label="回到最新消息"
        >
          {isTurnExecuting && (
            <span
              className="remote-scroll-bottom-live-dot"
              aria-hidden="true"
            />
          )}
          <svg
            width="14"
            height="14"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.2"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <polyline points="6 9 12 15 18 9" />
          </svg>
          <span>回到最新</span>
        </button>
      )}
    </>
  );
}
