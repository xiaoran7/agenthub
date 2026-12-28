import { useEffect, useId, useRef, useState } from "react";
import type { RemotePendingApproval } from "@agent-pulse/contracts/remote";
import { getDisclosureAriaProps } from "../../lib/aria-state";
import { useClipboardCopy } from "../../lib/useClipboardCopy";
import { FormFieldError, useFormFieldError } from "../FormFieldError";
import { ChevronDownIcon } from "../remote-console-constants";
import { CheckIcon, CopyIcon } from "../RemoteMessageCard";
import { parseDiffStats } from "../RemoteToolCard";
import {
  sanitizeDeclineFeedbackError,
  type DeclineFeedbackResult,
} from "../../lib/decline-feedback";
import { ScrollableCodeRegion } from "./ScrollableCodeRegion";

export interface RemoteApprovalCardProps {
  approval: RemotePendingApproval;
  providerName: string;
  connected: boolean;
  busy: boolean;
  submittingApproval: { id: string; action: "approve" | "decline" } | null;
  onResolve: (approvalId: string, approved: boolean) => void;
  onDeclineWithFeedback?:
    | ((
        approval: RemotePendingApproval,
        feedback: string,
      ) => Promise<DeclineFeedbackResult | boolean> | boolean | void)
    | undefined;
}

export function RemoteApprovalCard({
  approval,
  providerName,
  connected,
  busy,
  submittingApproval,
  onResolve,
  onDeclineWithFeedback,
}: RemoteApprovalCardProps) {
  const { copiedKey: copiedId, copy } = useClipboardCopy({ resetMs: 2000 });
  const [diffCollapsed, setDiffCollapsed] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const [feedbackOpen, setFeedbackOpen] = useState(false);
  const [feedbackText, setFeedbackText] = useState("");
  const [feedbackError, setFeedbackError] = useState<string | null>(null);
  const [submittingFeedback, setSubmittingFeedback] = useState(false);
  const diffBodyId = useId();
  const feedbackInputId = useId();
  const feedbackFieldError = useFormFieldError(feedbackError ?? undefined);
  const feedbackInputRef = useRef<HTMLInputElement>(null);
  const submittingFeedbackRef = useRef(false);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const handleCopyText = (
    id: string,
    textToCopy: string,
    announcement: string,
  ) => {
    void copy(textToCopy, { key: id, announcement });
  };

  const isSubmittingThis =
    submittingApproval?.id === approval.approval_id || submittingFeedback;
  const isApproving =
    submittingApproval?.id === approval.approval_id &&
    submittingApproval?.action === "approve";
  const isDeclining =
    (submittingApproval?.id === approval.approval_id &&
      submittingApproval?.action === "decline") ||
    submittingFeedback;
  const isCopied = copiedId === approval.approval_id;
  const diffStats = approval.diff ? parseDiffStats(approval.diff) : null;
  const isDiffCopied = copiedId === `${approval.approval_id}-diff`;
  const toolLabel = approval.tool_name ?? "系统工具";
  const canDecline =
    connected && !busy && approval.can_decline && !isSubmittingThis;

  const submitFeedbackDecline = async () => {
    const clean = feedbackText.trim();
    if (
      !clean ||
      !canDecline ||
      submittingFeedbackRef.current ||
      !onDeclineWithFeedback
    )
      return;
    submittingFeedbackRef.current = true;
    setSubmittingFeedback(true);
    setFeedbackError(null);
    try {
      const outcome = await onDeclineWithFeedback(approval, clean);
      if (!mountedRef.current) return;
      const accepted =
        outcome === true ||
        (typeof outcome === "object" && outcome !== null && outcome.ok);
      if (accepted) {
        setFeedbackText("");
        setFeedbackError(null);
        setFeedbackOpen(false);
      } else {
        const rawErr =
          typeof outcome === "object" && outcome !== null
            ? outcome.error
            : undefined;
        setFeedbackError(sanitizeDeclineFeedbackError(rawErr));
      }
    } catch {
      if (mountedRef.current) {
        setFeedbackError(sanitizeDeclineFeedbackError());
      }
    } finally {
      submittingFeedbackRef.current = false;
      if (mountedRef.current) {
        setSubmittingFeedback(false);
      }
    }
  };

  if (collapsed) {
    return (
      <section className="remote-intervention-collapsed approval">
        <span className="awaiting-dot" aria-hidden="true" />
        <span className="remote-intervention-collapsed-title">
          待授权 · <strong>{toolLabel}</strong>
        </span>
        {approval.risk_level && (
          <span className={`remote-approval-badge ${approval.risk_level}`}>
            {approval.risk_level === "high"
              ? "高风险"
              : approval.risk_level === "medium"
                ? "中风险"
                : "受控"}
          </span>
        )}
        <button
          type="button"
          className="remote-intervention-expand-btn"
          onClick={() => setCollapsed(false)}
        >
          展开处理
        </button>
      </section>
    );
  }

  return (
    <section className="remote-approval mcp-tool-decision-card state-pending-approval">
      <div className="remote-approval-header">
        <div className="remote-approval-title-wrap">
          <span className="remote-approval-shield-icon" aria-hidden="true">
            <svg
              width="14"
              height="14"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
            </svg>
          </span>
          <h3>权限与工具执行审批</h3>
          <span className="remote-approval-tool-badge">{toolLabel}</span>
        </div>
        <div className="remote-approval-meta-right">
          {approval.risk_level && (
            <span className={`remote-approval-badge ${approval.risk_level}`}>
              {approval.risk_level === "high"
                ? "高风险拦截"
                : approval.risk_level === "medium"
                  ? "中风险操作"
                  : "受控操作"}
            </span>
          )}
          <span className="remote-approval-awaiting-pill">
            <span className="awaiting-dot" />
            等待决策
          </span>
          <button
            type="button"
            className="remote-intervention-collapse-btn"
            onClick={() => setCollapsed(true)}
            title="先收起，继续查看上方对话"
          >
            先收起
          </button>
        </div>
      </div>

      <div className="remote-approval-desc">
        <strong>{providerName}</strong> 请求在当前工作区执行 "{toolLabel}"
        {approval.description && `：${approval.description}`}
      </div>

      {approval.command_preview && (
        <div className="remote-approval-box-wrapper">
          <div className="remote-approval-box-bar">
            <span className="remote-approval-box-label">待执行命令参数</span>
            <button
              type="button"
              className="remote-card-mini-copy"
              onClick={() =>
                handleCopyText(
                  approval.approval_id,
                  approval.command_preview!,
                  "已复制待执行命令",
                )
              }
              title="复制完整命令"
            >
              {isCopied ? (
                <span className="remote-copied-badge">
                  <CheckIcon size={12} />
                  <span>已复制</span>
                </span>
              ) : (
                <span className="remote-copy-action">
                  <CopyIcon size={12} />
                  <span>复制命令</span>
                </span>
              )}
            </button>
          </div>
          <ScrollableCodeRegion
            as="div"
            className="remote-approval-command-box"
            label="待执行命令参数"
          >
            {approval.command_preview}
          </ScrollableCodeRegion>
        </div>
      )}

      {approval.path && !approval.command_preview && (
        <div className="remote-approval-box-wrapper">
          <div className="remote-approval-box-bar">
            <span className="remote-approval-box-label">涉及目标文件路径</span>
            <button
              type="button"
              className="remote-card-mini-copy"
              onClick={() =>
                handleCopyText(
                  approval.approval_id,
                  approval.path!,
                  "已复制文件路径",
                )
              }
              title="复制文件路径"
            >
              {isCopied ? (
                <span className="remote-copied-badge">
                  <CheckIcon size={12} />
                  <span>已复制</span>
                </span>
              ) : (
                <span className="remote-copy-action">
                  <CopyIcon size={12} />
                  <span>复制路径</span>
                </span>
              )}
            </button>
          </div>
          <ScrollableCodeRegion
            as="div"
            className="remote-approval-command-box"
            label="涉及目标文件路径"
          >
            {approval.path}
          </ScrollableCodeRegion>
        </div>
      )}

      {approval.diff && diffStats && (
        <div className="remote-approval-diff-section">
          <div className="remote-approval-diff-header">
            <div className="remote-approval-diff-title-wrap">
              <span className="remote-approval-box-label">
                拟修改代码变更 (Diff)
              </span>
              {(diffStats.additions > 0 || diffStats.deletions > 0) && (
                <span className="remote-approval-diff-badge">
                  {diffStats.additions > 0 && (
                    <span className="remote-diff-stat-add">
                      +{diffStats.additions}
                    </span>
                  )}
                  {diffStats.deletions > 0 && (
                    <span className="remote-diff-stat-del">
                      -{diffStats.deletions}
                    </span>
                  )}
                </span>
              )}
            </div>
            <div className="remote-approval-diff-actions">
              <button
                type="button"
                className="remote-card-mini-copy"
                onClick={() =>
                  handleCopyText(
                    `${approval.approval_id}-diff`,
                    approval.diff!,
                    "已复制代码变更",
                  )
                }
                title="复制完整 Diff 内容"
              >
                {isDiffCopied ? (
                  <span className="remote-copied-badge">
                    <CheckIcon size={12} />
                    <span>已复制</span>
                  </span>
                ) : (
                  <span className="remote-copy-action">
                    <CopyIcon size={12} />
                    <span>复制变更</span>
                  </span>
                )}
              </button>
              <button
                type="button"
                className="remote-approval-diff-toggle-btn"
                {...getDisclosureAriaProps(!diffCollapsed, diffBodyId)}
                onClick={() => setDiffCollapsed((prev) => !prev)}
                title={diffCollapsed ? "展开比对" : "折叠比对"}
              >
                <span>{diffCollapsed ? "展开比对" : "折叠比对"}</span>
                <ChevronDownIcon
                  size={12}
                  className={`remote-diff-chevron ${diffCollapsed ? "" : "open"}`}
                  aria-hidden="true"
                />
              </button>
            </div>
          </div>
          {!diffCollapsed && (
            <ScrollableCodeRegion
              as="div"
              id={diffBodyId}
              className="remote-approval-diff-body"
              label="拟修改代码变更"
            >
              {diffStats.oldText || diffStats.newText ? (
                <div className="remote-diff-viewer">
                  {diffStats.oldText && (
                    <div className="remote-diff-chunk del">
                      <div className="remote-diff-bar">
                        <span className="remote-diff-tag">- 变更前代码</span>
                        <button
                          type="button"
                          className="remote-card-mini-copy"
                          onClick={() =>
                            handleCopyText(
                              `${approval.approval_id}-diff-del`,
                              diffStats.oldText!,
                              "已复制变更前代码",
                            )
                          }
                        >
                          {copiedId === `${approval.approval_id}-diff-del` ? (
                            <span className="remote-copied-badge">
                              <CheckIcon size={12} />
                              <span>已复制</span>
                            </span>
                          ) : (
                            <span className="remote-copy-action">
                              <CopyIcon size={12} />
                              <span>复制</span>
                            </span>
                          )}
                        </button>
                      </div>
                      <pre className="remote-diff-pre">{diffStats.oldText}</pre>
                    </div>
                  )}
                  {diffStats.newText && (
                    <div className="remote-diff-chunk add">
                      <div className="remote-diff-bar">
                        <span className="remote-diff-tag">+ 变更后代码</span>
                        <button
                          type="button"
                          className="remote-card-mini-copy"
                          onClick={() =>
                            handleCopyText(
                              `${approval.approval_id}-diff-add`,
                              diffStats.newText!,
                              "已复制变更后代码",
                            )
                          }
                        >
                          {copiedId === `${approval.approval_id}-diff-add` ? (
                            <span className="remote-copied-badge">
                              <CheckIcon size={12} />
                              <span>已复制</span>
                            </span>
                          ) : (
                            <span className="remote-copy-action">
                              <CopyIcon size={12} />
                              <span>复制</span>
                            </span>
                          )}
                        </button>
                      </div>
                      <pre className="remote-diff-pre">{diffStats.newText}</pre>
                    </div>
                  )}
                </div>
              ) : (
                <pre className="remote-diff-pre remote-approval-raw-diff">
                  {approval.diff}
                </pre>
              )}
            </ScrollableCodeRegion>
          )}
        </div>
      )}

      {feedbackOpen && onDeclineWithFeedback ? (
        <form
          className="remote-approval-feedback-form"
          onSubmit={(e) => {
            e.preventDefault();
            void submitFeedbackDecline();
          }}
        >
          <label htmlFor={feedbackInputId} className="sr-only">
            告诉 Agent 应该怎么调整
          </label>
          <input
            ref={feedbackInputRef}
            id={feedbackInputId}
            type="text"
            className="remote-approval-feedback-input"
            placeholder="告诉 Agent 为什么拒绝以及希望如何调整…"
            disabled={!canDecline}
            value={feedbackText}
            {...feedbackFieldError.inputProps()}
            onChange={(e) => {
              setFeedbackText(e.target.value);
              if (feedbackError) setFeedbackError(null);
            }}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                if (isSubmittingThis) return;
                e.preventDefault();
                setFeedbackError(null);
                setFeedbackOpen(false);
                return;
              }
              if (e.key === "Enter") {
                e.preventDefault();
                if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                void submitFeedbackDecline();
              }
            }}
          />
          <FormFieldError
            id={feedbackFieldError.id}
            message={feedbackError ?? undefined}
            className="remote-approval-feedback-error"
          />
          <div className="remote-approval-feedback-actions">
            <button
              type="button"
              className="remote-approval-btn-decline"
              disabled={isSubmittingThis}
              onClick={() => {
                setFeedbackError(null);
                setFeedbackOpen(false);
              }}
            >
              取消
            </button>
            <button
              type="submit"
              className="remote-primary remote-approval-btn-approve"
              disabled={!canDecline || !feedbackText.trim()}
            >
              {isDeclining
                ? "提交中…"
                : feedbackError
                  ? "重试发送"
                  : "拒绝并提意见"}
            </button>
          </div>
        </form>
      ) : (
        <div className="remote-approval-actions">
          {onDeclineWithFeedback && (
            <button
              type="button"
              className="remote-approval-btn-feedback"
              disabled={!canDecline}
              onClick={() => {
                setFeedbackOpen(true);
                requestAnimationFrame(() => feedbackInputRef.current?.focus());
              }}
            >
              拒绝并提意见
            </button>
          )}
          <button
            type="button"
            className="remote-approval-btn-decline"
            disabled={!canDecline}
            onClick={() => onResolve(approval.approval_id, false)}
          >
            {isDeclining ? "正在拒绝…" : "拒绝授权"}
          </button>
          <button
            type="button"
            className="remote-primary remote-approval-btn-approve"
            disabled={
              !connected || busy || !approval.can_approve || isSubmittingThis
            }
            onClick={() => onResolve(approval.approval_id, true)}
          >
            {isApproving ? "正在授权…" : "允许此次执行"}
          </button>
        </div>
      )}
    </section>
  );
}
