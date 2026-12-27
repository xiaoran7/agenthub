import type { RemotePendingApproval } from "@agent-pulse/contracts/remote";
import { formatDeclineFeedbackPrompt } from "./remote-ux-helpers";

export interface DeclineFeedbackResult {
  ok: boolean;
  error?: string;
}

const DEFAULT_DECLINE_ERROR = "拒绝请求未送达，已保留你的意见，可点击重试。";

/**
 * Normalizes error text shown inline on approval decline / feedback recovery
 * so internal command IDs, host generation strings, or raw error codes are
 * never leaked to end users.
 */
export function sanitizeDeclineFeedbackError(raw?: string | null): string {
  const clean = (raw ?? "").trim();
  if (!clean) return DEFAULT_DECLINE_ERROR;
  if (
    /\b(?:cmd|client_cmd_id|host_generation|gen[_-]?[a-z0-9-]+|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\b/iu.test(
      clean,
    ) ||
    /^[a-z0-9_.:-]+$/u.test(clean) ||
    /\b(?:HTTP\s*\d{3}|ERR_[A-Z0-9_]+|ECONN[A-Z]+)\b/u.test(clean)
  ) {
    return DEFAULT_DECLINE_ERROR;
  }
  return clean;
}

export interface AutoDispatchQueueParams {
  isDeclineFeedback: boolean;
  autoDispatchBlocked: boolean;
  previouslyExecuting: boolean;
  isTurnExecuting: boolean;
  hasFailedTurn: boolean;
  wasManuallyInterrupted: boolean;
  connected: boolean;
  canSend: boolean;
}

/**
 * Decides whether a queued prompt should auto-dispatch once the turn settles.
 * Decline-feedback entries do not require a prior busy turn and do not strand
 * when rejecting a tool causes the current turn to end in error/interrupted.
 */
export function shouldAutoDispatchQueuedPrompt({
  isDeclineFeedback,
  autoDispatchBlocked,
  previouslyExecuting,
  isTurnExecuting,
  hasFailedTurn,
  wasManuallyInterrupted,
  connected,
  canSend,
}: AutoDispatchQueueParams): boolean {
  if (isTurnExecuting || !connected || !canSend) return false;
  if (isDeclineFeedback) {
    return !autoDispatchBlocked && !wasManuallyInterrupted;
  }
  return previouslyExecuting && !hasFailedTurn && !wasManuallyInterrupted;
}

export interface DeclineFeedbackRecoveryHintParams {
  isDeclineFeedback: boolean;
  connected: boolean;
  canTakeControl: boolean;
  isReadOnlyExternal: boolean;
  canSendNow: boolean;
  isTurnExecuting: boolean;
  blockedReason?: string | undefined;
}

/**
 * Returns an inline recovery status message when a queued decline-feedback
 * entry cannot auto-dispatch (disconnected, lost control, or rejected prompt).
 */
export function resolveDeclineFeedbackRecoveryHint({
  isDeclineFeedback,
  connected,
  canTakeControl,
  isReadOnlyExternal,
  canSendNow,
  isTurnExecuting,
  blockedReason,
}: DeclineFeedbackRecoveryHintParams): string | null {
  if (!isDeclineFeedback) return null;
  if (blockedReason) return sanitizeDeclineFeedbackError(blockedReason);
  if (isTurnExecuting) return null;
  if (isReadOnlyExternal) {
    return "当前会话为只读同步状态，已保留拒绝意见，接管控制权后可一键发送或编辑。";
  }
  if (!connected) {
    return canTakeControl
      ? "当前未持有会话控制权，已保留拒绝意见，可点击立即发送以接管并发送，或先编辑。"
      : "连接已断开，已保留拒绝意见，恢复连接后可一键发送或编辑。";
  }
  if (!canSendNow) {
    return "当前会话暂不可自动发送，已保留拒绝意见，就绪后可一键发送或编辑。";
  }
  return null;
}

export interface RecoveryQueueEntry {
  text: string;
  attachments: unknown[];
  queuedAt: number;
  isDeclineFeedback?: boolean;
  autoDispatchBlocked?: boolean;
  blockedReason?: string;
}

export function buildDeclineFeedbackRecoveryEntry<T>(
  existing: { text: string; attachments: T[] } | undefined,
  feedbackText: string,
  blockedReason: string,
  now = Date.now(),
): {
  text: string;
  attachments: T[];
  queuedAt: number;
  isDeclineFeedback: true;
  autoDispatchBlocked: true;
  blockedReason: string;
} {
  const mergedText = existing
    ? [existing.text.trim(), feedbackText.trim()].filter(Boolean).join("\n")
    : feedbackText;
  return {
    text: mergedText,
    attachments: existing?.attachments ?? [],
    queuedAt: now,
    isDeclineFeedback: true,
    autoDispatchBlocked: true,
    blockedReason,
  };
}

export function mergeQueuedPromptEntry<T>(
  existing:
    { text: string; attachments: T[]; isDeclineFeedback?: boolean } | undefined,
  draftText: string,
  draftAttachments: T[],
  isDeclineFeedback: boolean,
  now = Date.now(),
): {
  text: string;
  attachments: T[];
  queuedAt: number;
  isDeclineFeedback?: boolean;
} {
  const mergedText = existing
    ? [existing.text.trim(), draftText.trim()].filter(Boolean).join("\n")
    : draftText;
  const mergedAttachments = existing
    ? [...existing.attachments, ...draftAttachments]
    : draftAttachments;
  return {
    text: mergedText,
    attachments: mergedAttachments,
    queuedAt: now,
    ...(existing?.isDeclineFeedback || isDeclineFeedback
      ? { isDeclineFeedback: true }
      : {}),
  };
}

export function reconcileDeclineFeedbackCommands(
  tracked: Record<string, { sessionKey: string; text: string }>,
  commands: ReadonlyArray<{
    command: { client_cmd_id: string };
    receipt?: { status: string } | null | undefined;
  }>,
): Array<{ sessionKey: string; text: string }> {
  if (Object.keys(tracked).length === 0) return [];
  const rejected: Array<{ sessionKey: string; text: string }> = [];
  for (const cmd of commands) {
    const cid = cmd.command.client_cmd_id;
    const entry = tracked[cid];
    if (!entry || !cmd.receipt) continue;
    delete tracked[cid];
    if (cmd.receipt.status !== "accepted") rejected.push(entry);
  }
  return rejected;
}

export async function submitDeclineWithFeedbackFlow(params: {
  approval: RemotePendingApproval;
  feedback: string;
  submitDecline: (approvalId: string) => Promise<boolean>;
  onFeedbackReady: (formattedPrompt: string) => boolean;
  getLastError?: () => string | null | undefined;
}): Promise<DeclineFeedbackResult> {
  const clean = params.feedback.trim();
  if (!clean) {
    return { ok: false, error: "请先输入拒绝原因或调整意见。" };
  }
  const accepted = await params.submitDecline(params.approval.approval_id);
  if (!accepted) {
    return {
      ok: false,
      error: sanitizeDeclineFeedbackError(params.getLastError?.()),
    };
  }
  const formatted = formatDeclineFeedbackPrompt(
    params.approval.tool_name,
    clean,
  );
  const handedOff = params.onFeedbackReady(formatted);
  if (!handedOff) {
    return {
      ok: false,
      error: "审批已拒绝，但跟进意见未能入队，请点击重试或复制保留。",
    };
  }
  return { ok: true };
}
