import { useId, useState } from "react";
import type { RemotePendingApproval } from "@agent-pulse/contracts/remote";
import { getDisclosureAriaProps } from "../lib/aria-state";
import {
  approvalHasDiff,
  approvalRequiresFullReview,
  approvalRiskBadgeMeta,
} from "../lib/approval-review";
import type { AttentionEntry, WorkingSessionEntry } from "../lib/session-tree";

/**
 * The strip above the sidebar's device selector that lists sessions blocked on
 * a person, across every computer.
 *
 * The sidebar below it stays a drill-down — pick a computer, then an agent,
 * then a workspace. That shape is right for browsing and this component does
 * not change it. What it adds is the one thing a drill-down cannot show: a
 * session on a machine you are not looking at, sitting in `awaiting_permission`
 * since this morning. The strip reads from every device regardless of which
 * one is selected, because filtering it by the selector would put the waiting
 * session back behind the dropdown it is trying to escape.
 *
 * Collapsed it shows the newest three sessions. Expanded it shows every one.
 * It renders nothing at all when nobody is waiting — a standing banner that is
 * usually empty trains people to ignore it.
 *
 * Visual language follows the sidebar it sits in rather than inventing a
 * second one: same 13.5px title weight as `.remote-session-title`, same 10px
 * row radius, same hover lift and press rebound, same hairline borders. The
 * accent colour is confined to the count and the state dot; an accent-coloured
 * frame around the whole block read as an error banner.
 */

export interface AttentionQueueProps {
  entries: AttentionEntry[];
  /** Sessions actively executing across all online computers. */
  workingSessions?: ReadonlyArray<WorkingSessionEntry> | undefined;
  /** Every pending approval, keyed `${runnerId}/${hubSessionId}`. */
  approvalsBySession: ReadonlyMap<string, RemotePendingApproval[]>;
  /** The approval this page is currently submitting, if any. */
  submitting: { id: string; action: "approve" | "decline" } | null;
  onOpen: (entry: AttentionEntry) => void;
  onOpenWorking?: ((entry: WorkingSessionEntry) => void) | undefined;
  onResolve: (
    entry: AttentionEntry,
    approval: RemotePendingApproval,
    approved: boolean,
  ) => void;
}

/** Sessions shown before the strip is expanded. */
const COLLAPSED_ROW_LIMIT = 3;

const STATE_LABEL: Record<string, string> = {
  awaiting_permission: "等待授权",
  awaiting_input: "等待输入",
};

function stateLabel(state: string): string {
  return STATE_LABEL[state] ?? "等待处理";
}

/**
 * One line describing what the approval is for.
 *
 * A tool name plus its target reads best; the rest are fallbacks for the
 * providers that send only some of the fields. The target outranks the bare
 * tool name on purpose: "Bash" alone says nothing about what is about to run,
 * and the strip is too narrow to show the full card.
 */
function approvalSummary(approval: RemotePendingApproval): string {
  if (approval.tool_name && approval.command_preview) {
    return `${approval.tool_name} · ${approval.command_preview}`;
  }
  if (approval.tool_name && approval.path) {
    return `${approval.tool_name} · ${approval.path}`;
  }
  if (approval.command_preview) return approval.command_preview;
  if (approval.path) return approval.path;
  if (approval.tool_name) return approval.tool_name;
  return approval.description ?? "工具调用";
}

export interface AttentionApprovalRowProps {
  entry: AttentionEntry;
  approval: RemotePendingApproval;
  submitting: { id: string; action: "approve" | "decline" } | null;
  onOpen: (entry: AttentionEntry) => void;
  onResolve: (
    entry: AttentionEntry,
    approval: RemotePendingApproval,
    approved: boolean,
  ) => void;
}

export function AttentionApprovalRow({
  entry,
  approval,
  submitting,
  onOpen,
  onResolve,
}: AttentionApprovalRowProps) {
  const busy = submitting?.id === approval.approval_id;
  const requiresReview = approvalRequiresFullReview(approval);
  const riskBadge = approvalRiskBadgeMeta(approval.risk_level);
  const summary = approvalSummary(approval);
  return (
    <div className="remote-attention-approval">
      <div className="remote-attention-approval-head">
        <span className={`remote-approval-badge ${riskBadge.level}`}>
          {riskBadge.label}
        </span>
        {approvalHasDiff(approval) && (
          <span className="remote-attention-diff-tag">含代码变更</span>
        )}
      </div>
      <code className="remote-attention-approval-text" title={summary}>
        {summary}
      </code>
      <span className="remote-attention-approval-actions">
        {requiresReview ? (
          <button
            type="button"
            className="remote-attention-review"
            onClick={() => onOpen(entry)}
          >
            查看详情
          </button>
        ) : (
          <button
            type="button"
            className="remote-attention-approve"
            disabled={!approval.can_approve || busy}
            onClick={() => onResolve(entry, approval, true)}
          >
            {busy && submitting?.action === "approve" ? "批准中" : "批准"}
          </button>
        )}
        <button
          type="button"
          className="remote-attention-decline"
          disabled={!approval.can_decline || busy}
          onClick={() => onResolve(entry, approval, false)}
        >
          {busy && submitting?.action === "decline" ? "拒绝中" : "拒绝"}
        </button>
      </span>
    </div>
  );
}

export function AttentionQueue({
  entries,
  workingSessions = [],
  approvalsBySession,
  submitting,
  onOpen,
  onOpenWorking,
  onResolve,
}: AttentionQueueProps) {
  const listId = useId();
  const [expanded, setExpanded] = useState(false);

  const totalCount = entries.length + workingSessions.length;
  if (totalCount === 0) return null;

  const visibleWaiting = expanded
    ? entries
    : entries.slice(0, COLLAPSED_ROW_LIMIT);
  const remainingSlots = Math.max(
    0,
    COLLAPSED_ROW_LIMIT - visibleWaiting.length,
  );
  const visibleWorking = expanded
    ? workingSessions
    : workingSessions.slice(0, remainingSlots);
  const hidden = totalCount - (visibleWaiting.length + visibleWorking.length);

  const sectionTitle =
    entries.length > 0 && workingSessions.length > 0
      ? "正在工作"
      : entries.length > 0
        ? "要你处理"
        : "正在工作";

  return (
    <section
      className={`remote-attention${entries.length === 0 ? " is-working-only" : ""}`}
      aria-label={sectionTitle}
    >
      <header className="remote-attention-header">
        <span className="remote-attention-title">{sectionTitle}</span>
        <span
          className={`remote-attention-count${entries.length === 0 ? " is-running" : ""}`}
          aria-hidden="true"
        >
          {totalCount}
        </span>
        {totalCount > COLLAPSED_ROW_LIMIT && (
          <button
            type="button"
            className="remote-attention-toggle"
            {...getDisclosureAriaProps(expanded, listId)}
            onClick={() => setExpanded((prev) => !prev)}
          >
            {expanded ? "收起" : "全部"}
          </button>
        )}
      </header>

      <ul id={listId} className="remote-attention-list">
        {visibleWaiting.map((entry) => {
          const approvals = approvalsBySession.get(entry.sessionKey) ?? [];
          return (
            <li className="remote-attention-item" key={entry.sessionKey}>
              <button
                type="button"
                className="remote-attention-row"
                onClick={() => onOpen(entry)}
              >
                <span
                  className="remote-attention-dot"
                  data-state={entry.executionState}
                  aria-hidden="true"
                />
                <span className="remote-attention-body">
                  <span className="remote-attention-session">
                    {entry.title}
                  </span>
                  <span className="remote-attention-meta">
                    {entry.deviceLabel} · {entry.agentLabel}
                  </span>
                </span>
                <span
                  className="remote-attention-state"
                  data-state={entry.executionState}
                >
                  {stateLabel(entry.executionState)}
                </span>
              </button>

              {approvals.length > 0 && (
                <div className="remote-attention-approvals">
                  {approvals.map((approval) => (
                    <AttentionApprovalRow
                      key={approval.approval_id}
                      entry={entry}
                      approval={approval}
                      submitting={submitting}
                      onOpen={onOpen}
                      onResolve={onResolve}
                    />
                  ))}
                </div>
              )}
            </li>
          );
        })}

        {visibleWorking.map((entry) => (
          <li className="remote-attention-item" key={entry.key}>
            <button
              type="button"
              className="remote-attention-row"
              onClick={() => onOpenWorking?.(entry)}
            >
              <span
                className="remote-attention-dot"
                data-state={entry.kind}
                aria-hidden="true"
              />
              <span className="remote-attention-body">
                <span className="remote-attention-session">{entry.title}</span>
                <span className="remote-attention-meta">
                  {entry.deviceLabel} · {entry.agentLabel}
                </span>
              </span>
              <span className="remote-session-shimmer-label">
                {entry.kind === "desktop_running" ? "桌面端运行中" : "正在工作"}
              </span>
            </button>
          </li>
        ))}
      </ul>

      {!expanded && hidden > 0 && (
        <button
          type="button"
          className="remote-attention-more"
          onClick={() => setExpanded(true)}
        >
          还有 {hidden} 条
        </button>
      )}
    </section>
  );
}
