import assert from "node:assert/strict";
import test from "node:test";
import { createElement, isValidElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { RemotePendingApproval } from "@agent-pulse/contracts/remote";
import {
  AttentionApprovalRow,
  AttentionQueue,
} from "../src/components/AttentionQueue";
import {
  approvalHasDiff,
  approvalRequiresFullReview,
  approvalRiskBadgeMeta,
} from "../src/lib/approval-review";
import type { AttentionEntry } from "../src/lib/session-tree";

function makeEntry(id: string): AttentionEntry {
  return {
    sessionKey: `runner-1/${id}`,
    runnerId: "runner-1",
    hubSessionId: id,
    title: `Session ${id}`,
    deviceLabel: "Workstation",
    agentLabel: "Claude Code",
    executionState: "awaiting_permission",
    pendingApprovals: 1,
    activityMs: 1_700_000_000_000,
  };
}

function makeApproval(
  overrides: Partial<RemotePendingApproval>,
): RemotePendingApproval {
  const base: RemotePendingApproval = {
    approval_id: "appr-1",
    hub_session_id: "hub-1",
    host_generation: "gen-1",
    turn_id: "turn-1",
    can_approve: true,
    can_decline: true,
    tool_name: "Bash",
    command_preview: "rm -rf /tmp/demo",
    risk_level: "low",
  };
  return { ...base, ...overrides };
}

type ElementWithProps = ReactElement<{
  className?: string;
  onClick?: () => void;
  children?: unknown;
}>;

function collectButtons(
  node: unknown,
  out: ElementWithProps[] = [],
): ElementWithProps[] {
  if (!node) return out;
  if (Array.isArray(node)) {
    for (const child of node) collectButtons(child, out);
    return out;
  }
  if (isValidElement(node)) {
    const el = node as ElementWithProps;
    if (el.type === "button") {
      out.push(el);
    }
    collectButtons(el.props.children, out);
  }
  return out;
}

test("approvalRequiresFullReview gates high-risk and diff-bearing approvals while allowing low-risk diff-free ones", () => {
  assert.equal(
    approvalRequiresFullReview({ risk_level: "high", diff: undefined }),
    true,
  );
  assert.equal(
    approvalRequiresFullReview({
      risk_level: "low",
      diff: "@@ -1 +1 @@\n-old\n+new",
    }),
    true,
  );
  assert.equal(
    approvalRequiresFullReview({ risk_level: "low", diff: "   " }),
    false,
  );
  assert.equal(
    approvalRequiresFullReview({ risk_level: "medium", diff: undefined }),
    false,
  );
  assert.equal(approvalHasDiff({ diff: "" }), false);
  assert.equal(approvalHasDiff({ diff: "+line" }), true);

  assert.deepEqual(approvalRiskBadgeMeta("high"), {
    level: "high",
    label: "高风险拦截",
  });
  assert.deepEqual(approvalRiskBadgeMeta("medium"), {
    level: "medium",
    label: "中风险操作",
  });
  assert.deepEqual(approvalRiskBadgeMeta("low"), {
    level: "low",
    label: "受控操作",
  });
  assert.deepEqual(approvalRiskBadgeMeta(undefined), {
    level: "low",
    label: "受控操作",
  });
});

test("AttentionQueue renders risk badge and replaces inline approve with review action for high-risk and diff approvals", () => {
  const highEntry = makeEntry("hub-high");
  const diffEntry = makeEntry("hub-diff");
  const lowEntry = makeEntry("hub-low");

  const highApproval = makeApproval({
    approval_id: "appr-high",
    hub_session_id: "hub-high",
    tool_name: "Bash",
    command_preview: "rm -rf dist",
    risk_level: "high",
  });
  const diffApproval: RemotePendingApproval = {
    approval_id: "appr-diff",
    hub_session_id: "hub-diff",
    host_generation: "gen-1",
    turn_id: "turn-1",
    can_approve: true,
    can_decline: true,
    tool_name: "Edit",
    path: "src/app.ts",
    risk_level: "low",
    diff: "@@ -1 +1 @@\n-a\n+b",
  };
  const lowApproval = makeApproval({
    approval_id: "appr-low",
    hub_session_id: "hub-low",
    tool_name: "Read",
    command_preview: "cat README.md",
    risk_level: "low",
  });

  const approvalsBySession = new Map<string, RemotePendingApproval[]>([
    [highEntry.sessionKey, [highApproval]],
    [diffEntry.sessionKey, [diffApproval]],
    [lowEntry.sessionKey, [lowApproval]],
  ]);

  const highMarkup = renderToStaticMarkup(
    createElement(AttentionQueue, {
      entries: [highEntry],
      approvalsBySession,
      submitting: null,
      onOpen: () => {},
      onResolve: () => {},
    }),
  );
  assert.match(highMarkup, /class="remote-approval-badge high">高风险拦截/);
  assert.match(highMarkup, /class="remote-attention-review">查看详情/);
  assert.doesNotMatch(highMarkup, /class="remote-attention-approve"/);
  assert.match(highMarkup, /class="remote-attention-decline">拒绝/);

  const diffMarkup = renderToStaticMarkup(
    createElement(AttentionQueue, {
      entries: [diffEntry],
      approvalsBySession,
      submitting: null,
      onOpen: () => {},
      onResolve: () => {},
    }),
  );
  assert.match(diffMarkup, /class="remote-approval-badge low">受控操作/);
  assert.match(diffMarkup, /class="remote-attention-diff-tag">含代码变更/);
  assert.match(diffMarkup, /class="remote-attention-review">查看详情/);
  assert.doesNotMatch(diffMarkup, /class="remote-attention-approve"/);
  assert.match(diffMarkup, /class="remote-attention-decline">拒绝/);

  const lowMarkup = renderToStaticMarkup(
    createElement(AttentionQueue, {
      entries: [lowEntry],
      approvalsBySession,
      submitting: null,
      onOpen: () => {},
      onResolve: () => {},
    }),
  );
  assert.match(lowMarkup, /class="remote-approval-badge low">受控操作/);
  assert.match(lowMarkup, /class="remote-attention-approve">批准/);
  assert.doesNotMatch(lowMarkup, /class="remote-attention-review"/);
  assert.match(lowMarkup, /class="remote-attention-decline">拒绝/);
});

test("AttentionApprovalRow routes review clicks to onOpen(entry) and keeps low-risk approve and decline dispatching onResolve", () => {
  const highEntry = makeEntry("hub-high");
  const diffEntry = makeEntry("hub-diff");
  const lowEntry = makeEntry("hub-low");

  const highApproval = makeApproval({
    approval_id: "appr-high",
    hub_session_id: "hub-high",
    risk_level: "high",
  });
  const diffApproval = makeApproval({
    approval_id: "appr-diff",
    hub_session_id: "hub-diff",
    risk_level: "low",
    diff: "+const safe = true;",
  });
  const lowApproval = makeApproval({
    approval_id: "appr-low",
    hub_session_id: "hub-low",
    risk_level: "low",
  });

  const opened: string[] = [];
  const resolved: Array<{ id: string; approved: boolean }> = [];

  const highButtons = collectButtons(
    AttentionApprovalRow({
      entry: highEntry,
      approval: highApproval,
      submitting: null,
      onOpen: (e) => opened.push(e.sessionKey),
      onResolve: (_e, a, approved) =>
        resolved.push({ id: a.approval_id, approved }),
    }),
  );
  const highReviewBtn = highButtons.find(
    (b) => b.props.className === "remote-attention-review",
  );
  const highDeclineBtn = highButtons.find(
    (b) => b.props.className === "remote-attention-decline",
  );
  assert.ok(highReviewBtn, "high-risk approval must render review button");
  assert.equal(
    highButtons.find((b) => b.props.className === "remote-attention-approve"),
    undefined,
  );
  highReviewBtn.props.onClick?.();
  highDeclineBtn?.props.onClick?.();

  const diffButtons = collectButtons(
    AttentionApprovalRow({
      entry: diffEntry,
      approval: diffApproval,
      submitting: null,
      onOpen: (e) => opened.push(e.sessionKey),
      onResolve: (_e, a, approved) =>
        resolved.push({ id: a.approval_id, approved }),
    }),
  );
  const diffReviewBtn = diffButtons.find(
    (b) => b.props.className === "remote-attention-review",
  );
  assert.ok(diffReviewBtn, "diff approval must render review button");
  diffReviewBtn.props.onClick?.();

  const lowButtons = collectButtons(
    AttentionApprovalRow({
      entry: lowEntry,
      approval: lowApproval,
      submitting: null,
      onOpen: (e) => opened.push(e.sessionKey),
      onResolve: (_e, a, approved) =>
        resolved.push({ id: a.approval_id, approved }),
    }),
  );
  const lowApproveBtn = lowButtons.find(
    (b) => b.props.className === "remote-attention-approve",
  );
  const lowDeclineBtn = lowButtons.find(
    (b) => b.props.className === "remote-attention-decline",
  );
  assert.ok(lowApproveBtn, "low-risk diff-free approval keeps inline approve");
  assert.equal(
    lowButtons.find((b) => b.props.className === "remote-attention-review"),
    undefined,
  );
  lowApproveBtn.props.onClick?.();
  lowDeclineBtn?.props.onClick?.();

  assert.deepEqual(opened, [highEntry.sessionKey, diffEntry.sessionKey]);
  assert.deepEqual(resolved, [
    { id: "appr-high", approved: false },
    { id: "appr-low", approved: true },
    { id: "appr-low", approved: false },
  ]);
});
