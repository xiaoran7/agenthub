import type { RemoteAttachment } from "@xiaoran7/agenthub-remote-core/fold";
import { resolveDeclineFeedbackRecoveryHint } from "../lib/decline-feedback";

export interface QueuedPrompt {
  text: string;
  attachments: RemoteAttachment[];
  queuedAt: number;
  isDeclineFeedback?: boolean;
  autoDispatchBlocked?: boolean;
  blockedReason?: string;
}

interface QueuedPromptBarProps {
  queued: QueuedPrompt;
  canSendNow: boolean;
  connected?: boolean;
  canTakeControl?: boolean;
  isReadOnlyExternal?: boolean;
  isTurnExecuting?: boolean;
  onEdit: () => void;
  onCancel: () => void;
  onSendNow: () => void;
}

export function QueuedPromptBar({
  queued,
  canSendNow,
  connected = true,
  canTakeControl = false,
  isReadOnlyExternal = false,
  isTurnExecuting = false,
  onEdit,
  onCancel,
  onSendNow,
}: QueuedPromptBarProps) {
  const isDecline = Boolean(queued.isDeclineFeedback);
  const recoveryHint = resolveDeclineFeedbackRecoveryHint({
    isDeclineFeedback: isDecline,
    connected,
    canTakeControl,
    isReadOnlyExternal,
    canSendNow,
    isTurnExecuting,
    blockedReason: queued.blockedReason,
  });
  const isRecovery = Boolean(recoveryHint);
  const preview =
    queued.text.trim().replace(/\s+/gu, " ") ||
    (queued.attachments.length > 0
      ? `${queued.attachments.length} 个附件`
      : "");
  const badgeLabel = isRecovery
    ? "拒绝意见 · 待发送"
    : isDecline
      ? canSendNow
        ? "拒绝意见 · 已暂存"
        : "拒绝意见 · 待发"
      : canSendNow
        ? "已暂存"
        : "待发";

  return (
    <div
      className={`remote-queued-prompt-bar${isRecovery ? " recovery" : ""}`}
      role={isRecovery ? "alert" : "status"}
      aria-live={isRecovery ? "assertive" : "polite"}
      aria-label={isRecovery ? "拒绝意见待恢复发送" : "待发送消息"}
    >
      <div className="remote-queued-prompt-main">
        <div className="remote-queued-prompt-info">
          <span className="remote-queued-prompt-badge">
            <svg
              width="12"
              height="12"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <circle cx="12" cy="12" r="9" />
              <polyline points="12 7 12 12 15.5 14" />
            </svg>
            <span>{badgeLabel}</span>
          </span>
          <span
            className={`remote-queued-prompt-text${isRecovery ? " full" : ""}`}
            title={queued.text}
          >
            {isRecovery ? queued.text : preview}
          </span>
          {queued.attachments.length > 0 && queued.text.trim().length > 0 && (
            <span className="remote-queued-prompt-att">
              +{queued.attachments.length} 附件
            </span>
          )}
        </div>
        {recoveryHint && (
          <div className="remote-queued-prompt-hint">{recoveryHint}</div>
        )}
      </div>
      <div className="remote-queued-prompt-actions">
        {canSendNow && (
          <button
            type="button"
            className="remote-queued-prompt-btn primary"
            onClick={onSendNow}
          >
            {queued.blockedReason ? "重试发送" : "立即发送"}
          </button>
        )}
        <button
          type="button"
          className="remote-queued-prompt-btn"
          onClick={onEdit}
        >
          编辑
        </button>
        <button
          type="button"
          className="remote-queued-prompt-btn cancel"
          aria-label="取消排队消息"
          title="取消排队消息"
          onClick={onCancel}
        >
          取消
        </button>
      </div>
    </div>
  );
}
