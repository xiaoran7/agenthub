import { useEffect, useMemo, useState, type RefObject } from "react";
import { groupVisibleIntoTurns } from "../../lib/chat-viewport-stage";
import {
  cleanBannerText,
  remoteError,
  type ConversationGroup,
  type DiscoveryCandidate,
  type OptimisticPrompt,
  type RemoteCommandRecord,
  type RemoteSession,
  type TurnFailure,
} from "../../lib/remote";
import {
  formatFallbackTitle,
  getProviderInfo,
  type PluginTreeHint,
} from "../../lib/session-tree";
import { ConversationSkeleton } from "../ConversationSkeleton";
import { ErrorBoundary } from "../ErrorBoundary";
import { RemoteMessageCard } from "../RemoteMessageCard";
import { RemoteToolCard } from "../RemoteToolCard";
import type { PlanStepEntry } from "../../lib/remote-types";
import { RemoteActivityGroup } from "./RemoteActivityGroup";
import {
  RemoteLiveProgress,
  isWebAwaitingPromptDelivery,
} from "./RemoteLiveProgress";
import { useChatViewportStage } from "./useChatViewportStage";

export interface RemoteTimelineProps {
  timelineRef: RefObject<HTMLDivElement | null>;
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
}

export function RemoteTimeline({
  timelineRef,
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
}: RemoteTimelineProps) {
  const INITIAL_VISIBLE_GROUPS = 80;
  const [visibleCount, setVisibleCount] = useState(INITIAL_VISIBLE_GROUPS);
  const sessionKey = session
    ? `${session.runner_id}/${session.binding.hub_session_id}`
    : "";
  useEffect(() => {
    setVisibleCount(INITIAL_VISIBLE_GROUPS);
  }, [sessionKey]);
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
  });

  const renderGroupNode = (group: ConversationGroup) => {
    if (group.type === "activity_group") {
      const first = group.entries[0]!;
      const groupKey = `activity-${first.type === "tool" ? first.item.id : first.id}`;
      const last = group.entries.at(-1);
      const activeThinkingId =
        session?.binding.current_turn_id &&
        last?.type === "thinking" &&
        last.unclosed &&
        group === lastGroup
          ? last.id
          : undefined;
      return (
        <ErrorBoundary key={groupKey} scope="item" resetKey={groupKey}>
          <RemoteActivityGroup
            entries={group.entries}
            activeThinkingId={activeThinkingId}
          />
        </ErrorBoundary>
      );
    }
    const item = group.item;
    if (item.kind === "tool") {
      return (
        <ErrorBoundary key={item.id} scope="item" resetKey={item.id}>
          <RemoteToolCard item={item} />
        </ErrorBoundary>
      );
    }

    const isStreamingThis = Boolean(
      item.kind === "assistant" &&
      session?.binding.current_turn_id &&
      item === lastVisibleItem,
    );
    const providerName = item.kind !== "user" ? sessionProviderName : undefined;

    const displayItem =
      item.kind === "user" &&
      item.status === "running" &&
      session?.binding.execution_state === "running"
        ? { ...item, status: undefined }
        : item;

    return (
      <ErrorBoundary key={item.id} scope="item" resetKey={item.id}>
        <RemoteMessageCard
          item={displayItem}
          answerText={group.answerText}
          isStreamingThis={isStreamingThis}
          providerName={providerName}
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
        awaitingPromptDelivery={isWebAwaitingPromptDelivery({
          executionState: session?.binding.execution_state,
          hasOptimisticPrompts: optimisticPrompts.length > 0,
          hasInFlightPrompt,
          itemGroups,
        })}
        hasPendingInterventions={hasPendingInterventions}
        isStreamingAssistant={Boolean(
          lastVisibleItem?.kind === "assistant" &&
          session?.binding.current_turn_id,
        )}
        retryingText={retryingText}
        activeTurnKey={`${sessionKey}:${session?.binding.current_turn_id ?? latestUserTurnIndex}`}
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

      <div
        className="remote-timeline cds-scroll-fade-mask"
        ref={timelineRef}
        onScroll={viewportStage.handleScroll}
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
                  setVisibleCount((prev) => prev + INITIAL_VISIBLE_GROUPS)
                }
              >
                加载更早 {Math.min(INITIAL_VISIBLE_GROUPS, hiddenGroupCount)} 条
              </button>
              <button
                type="button"
                onClick={() => setVisibleCount(itemGroups.length)}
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
          onClick={viewportStage.scrollToBottom}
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
