import { useEffect, useState, type RefObject } from "react";
import { Confirm } from "../Confirm";
import type {
  RemotePendingApproval,
  RemotePendingQuestion,
} from "@agent-pulse/contracts/remote";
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
import { RemoteApprovalCard } from "./RemoteApprovalCard";
import { RemoteQuestionCard } from "./RemoteQuestionCard";
import { RemoteActivityGroup } from "./RemoteActivityGroup";

export interface RemoteTimelineProps {
  timelineRef: RefObject<HTMLDivElement | null>;
  session?: RemoteSession | undefined;
  discovered: Map<string, DiscoveryCandidate>;
  allKnownPlugins?: ReadonlyArray<PluginTreeHint> | undefined;
  connected: boolean;
  codexSession: boolean;
  canReleaseControl?: boolean;
  canDetachSession?: boolean;
  releasingControl: boolean;
  busy: boolean;
  sessionLoading: boolean;
  itemsCount: number;
  itemGroups: ConversationGroup[];
  isTurnExecuting: boolean;
  isWaitingFirstAssistant: boolean;
  optimisticPrompts: OptimisticPrompt[];
  hasInFlightPrompt: boolean;
  turnFailure: TurnFailure | null;
  latestFailure?: RemoteCommandRecord | undefined;
  dismissedFailure: string | null;
  approvals: RemotePendingApproval[];
  questions: RemotePendingQuestion[];
  submittingApproval: { id: string; action: "approve" | "decline" } | null;
  submittingQuestionId: string | null;
  followBottom: boolean;
  onScroll: () => void;
  onScrollToBottom: () => void;
  onDismissFailure: (text: string) => void;
  onReconnect: (session: RemoteSession) => void;
  onReleaseControl: () => void;
  onDetachSession?: () => void;
  onResolveApproval: (approvalId: string, approved: boolean) => void;
  onAnswerQuestion: (
    questionId: string,
    answer: string | string[],
  ) => Promise<boolean> | void;
}

export function RemoteTimeline({
  timelineRef,
  session,
  discovered,
  allKnownPlugins,
  connected,
  codexSession,
  canReleaseControl = false,
  canDetachSession = false,
  releasingControl,
  busy,
  sessionLoading,
  itemsCount,
  itemGroups,
  isTurnExecuting,
  isWaitingFirstAssistant,
  optimisticPrompts,
  hasInFlightPrompt,
  turnFailure,
  latestFailure,
  dismissedFailure,
  approvals,
  questions,
  submittingApproval,
  submittingQuestionId,
  followBottom,
  onScroll,
  onScrollToBottom,
  onDismissFailure,
  onReconnect,
  onReleaseControl,
  onDetachSession,
  onResolveApproval,
  onAnswerQuestion,
}: RemoteTimelineProps) {
  const [confirmDetachOpen, setConfirmDetachOpen] = useState(false);
  const INITIAL_VISIBLE_GROUPS = 80;
  const [visibleCount, setVisibleCount] = useState(INITIAL_VISIBLE_GROUPS);
  const sessionKey = session
    ? `${session.runner_id}/${session.binding.provider_session_id}`
    : "";
  useEffect(() => {
    setVisibleCount(INITIAL_VISIBLE_GROUPS);
  }, [sessionKey]);
  const hiddenGroupCount = Math.max(0, itemGroups.length - visibleCount);
  const visibleGroups =
    hiddenGroupCount > 0 ? itemGroups.slice(hiddenGroupCount) : itemGroups;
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

  const lastGroup = itemGroups.at(-1);
  const lastActivity =
    lastGroup?.type === "activity_group" ? lastGroup.entries.at(-1) : undefined;
  const lastVisibleItem =
    lastGroup?.type === "single"
      ? lastGroup.item
      : lastActivity?.type === "tool"
        ? lastActivity.item
        : undefined;

  return (
    <>
      {session && !connected && (
        <div className="remote-notice session-control">
          <span>
            {releasingControl
              ? "正在归还控制…"
              : session.online
                ? "正在只读查看会话"
                : "电脑离线，可查看已同步的历史"}
          </span>
          {session.online && !releasingControl && (
            <div style={{ display: "flex", gap: "8px", alignItems: "center" }}>
              <button disabled={busy} onClick={() => onReconnect(session)}>
                {codexSession ? "接管会话" : "继续续接"}
              </button>
              {canDetachSession && onDetachSession && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => setConfirmDetachOpen(true)}
                >
                  退出托管
                </button>
              )}
            </div>
          )}
        </div>
      )}
      {(codexSession || canReleaseControl) &&
        connected &&
        !isTurnExecuting &&
        approvals.length === 0 &&
        questions.length === 0 && (
          <div className="remote-notice session-control">
            <span>
              {codexSession ? "AgentHub 已接管会话" : "会话已连接托管"}
            </span>
            <div style={{ display: "flex", gap: "8px", alignItems: "center" }}>
              <button disabled={busy} onClick={onReleaseControl}>
                {codexSession ? "归还控制" : "释放控制"}
              </button>
              {canDetachSession && onDetachSession && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => setConfirmDetachOpen(true)}
                >
                  退出托管
                </button>
              )}
            </div>
          </div>
        )}
      <div
        className="remote-timeline cds-scroll-fade-mask"
        ref={timelineRef}
        onScroll={onScroll}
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
        {visibleGroups.map((group) => {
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
          const providerName =
            item.kind !== "user" ? sessionProviderName : undefined;

          return (
            <ErrorBoundary key={item.id} scope="item" resetKey={item.id}>
              <RemoteMessageCard
                item={item}
                answerText={group.answerText}
                isStreamingThis={isStreamingThis}
                providerName={providerName}
              />
            </ErrorBoundary>
          );
        })}

        {isTurnExecuting &&
          approvals.length === 0 &&
          questions.length === 0 &&
          (isWaitingFirstAssistant ||
            (lastVisibleItem?.kind === "tool" &&
              lastVisibleItem?.status === "running")) && (
            <div className="remote-turn-live" role="status" aria-live="polite">
              <div className="remote-turn-live-main">
                <span className="remote-turn-live-dots" aria-hidden="true">
                  <i />
                  <i />
                  <i />
                </span>
                <span className="remote-turn-live-label">
                  {retryingText
                    ? `连接重试中 · ${retryingText}`
                    : optimisticPrompts.length > 0 ||
                        (hasInFlightPrompt && !session?.binding.current_turn_id)
                      ? "已发送，正在等待响应…"
                      : lastVisibleItem?.kind === "tool" &&
                          lastVisibleItem?.status === "running"
                        ? `正在执行 · ${lastVisibleItem?.title || "工具调用"}`
                        : "正在思考并生成回复…"}
                </span>
                {session && (
                  <span className="remote-turn-live-provider">
                    {sessionProviderName}
                  </span>
                )}
              </div>
            </div>
          )}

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

        {!session || ((sessionLoading || busy) && itemsCount === 0) ? (
          <ConversationSkeleton label="正在加载会话内容…" />
        ) : itemsCount === 0 ? (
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
              {session.online ? "暂无已同步的消息" : "电脑离线"}
            </p>
          </div>
        ) : null}

        {approvals.map((approval) => (
          <ErrorBoundary
            key={approval.approval_id}
            scope="item"
            resetKey={approval.approval_id}
          >
            <RemoteApprovalCard
              approval={approval}
              providerName={sessionProviderName}
              connected={connected}
              busy={busy}
              submittingApproval={submittingApproval}
              onResolve={onResolveApproval}
            />
          </ErrorBoundary>
        ))}

        {questions.map((q) => (
          <ErrorBoundary
            key={q.question_id}
            scope="item"
            resetKey={q.question_id}
          >
            <RemoteQuestionCard
              question={q}
              connected={connected}
              busy={busy}
              isSubmitting={submittingQuestionId === q.question_id}
              onAnswer={onAnswerQuestion}
            />
          </ErrorBoundary>
        ))}
      </div>

      {!followBottom && itemsCount > 0 && (
        <button
          type="button"
          className="remote-scroll-bottom-btn"
          onClick={onScrollToBottom}
          aria-label="回到最新消息"
        >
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
      <Confirm
        open={
          confirmDetachOpen &&
          Boolean(session && canDetachSession && onDetachSession)
        }
        title="退出远程托管？"
        description="退出远程托管后，本机 CLI 会话历史仍会保留，可随时从历史候选重新接入。"
        confirmLabel="退出托管"
        cancelLabel="取消"
        danger
        busy={busy}
        onCancel={() => setConfirmDetachOpen(false)}
        onConfirm={() => {
          setConfirmDetachOpen(false);
          onDetachSession?.();
        }}
      />
    </>
  );
}
