import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { createElement } from "react";
import type { RemotePendingApproval } from "@agent-pulse/contracts/remote";
import {
  buildDeclineFeedbackRecoveryEntry,
  mergeQueuedPromptEntry,
  reconcileDeclineFeedbackCommands,
  resolveDeclineFeedbackRecoveryHint,
  sanitizeDeclineFeedbackError,
  shouldAutoDispatchQueuedPrompt,
  submitDeclineWithFeedbackFlow,
} from "../src/lib/decline-feedback";
import { QueuedPromptBar } from "../src/components/QueuedPromptBar";

const sampleApproval: RemotePendingApproval = {
  approval_id: "appr-1",
  hub_session_id: "hub-1",
  host_generation: "gen-1",
  turn_id: "turn-1",
  tool_name: "Bash",
  description: "Run rm -rf",
  can_approve: true,
  can_decline: true,
};

describe("Web decline-feedback resilience", () => {
  it("restores rejected feedback and attachments once without rearming automatic delivery", () => {
    const pending = {
      actual: { sessionKey: "session-a", text: "feedback", attachments: ["a"] },
    };
    const rejected = {
      command: { client_cmd_id: "actual" },
      receipt: { status: "rejected" },
    };
    assert.deepEqual(
      reconcileDeclineFeedbackCommands(pending, [
        { ...rejected, receipt: null },
      ]),
      [],
    );
    const entries = reconcileDeclineFeedbackCommands(pending, [rejected]);
    assert.equal(entries[0]?.sessionKey, "session-a");
    assert.deepEqual(reconcileDeclineFeedbackCommands(pending, [rejected]), []);
    const recovery = buildDeclineFeedbackRecoveryEntry(
      { text: "next", attachments: ["b"] },
      entries[0]!,
      "请重试",
    );
    const merged = mergeQueuedPromptEntry(recovery, "more", ["c"], false);
    assert.equal(merged.text, "feedback\nnext\nmore");
    assert.deepEqual(merged.attachments, ["a", "b", "c"]);
    assert.equal(merged.autoDispatchBlocked, true);
    assert.equal(merged.blockedReason, "请重试");
  });

  it("awaits resolve_approval before dispatching feedback in idle state", async () => {
    const events: string[] = [];
    let releaseDecline!: (ok: boolean) => void;
    const declinePromise = new Promise<boolean>((resolve) => {
      releaseDecline = resolve;
    });

    const flowPromise = submitDeclineWithFeedbackFlow({
      approval: sampleApproval,
      feedback: "请改用安全命令",
      submitDecline: async (approvalId) => {
        events.push(`resolve_approval:start:${approvalId}`);
        const ok = await declinePromise;
        events.push(`resolve_approval:done:${ok}`);
        return ok;
      },
      onFeedbackReady: (prompt) => {
        events.push(`send_prompt:${prompt}`);
        return true;
      },
    });

    // While resolve_approval is still in flight, send_prompt must not have fired.
    assert.deepEqual(events, ["resolve_approval:start:appr-1"]);

    releaseDecline(true);
    const result = await flowPromise;
    assert.equal(result.ok, true);
    assert.equal(events.length, 3);
    assert.equal(events[1], "resolve_approval:done:true");
    assert.ok(events[2]?.startsWith("send_prompt:"));
    assert.ok(events[2]?.includes("请改用安全命令"));
  });

  it("rolls back without dispatching feedback when resolve_approval fails", async () => {
    let feedbackCalled = false;
    const result = await submitDeclineWithFeedbackFlow({
      approval: sampleApproval,
      feedback: "不要修改这个文件",
      submitDecline: async () => false,
      onFeedbackReady: () => {
        feedbackCalled = true;
        return true;
      },
      getLastError: () => "host_generation_mismatch gen-abc-123",
    });

    assert.equal(result.ok, false);
    assert.equal(feedbackCalled, false);
    assert.ok(result.error && result.error.length > 0);
    assert.ok(!result.error.includes("gen-abc-123"));
    assert.ok(!result.error.includes("host_generation"));
  });

  it("sanitizes internal command IDs, generation strings, and raw error codes", () => {
    const sanitizedUuid = sanitizeDeclineFeedbackError(
      "command 550e8400-e29b-41d4-a716-446655440000 failed",
    );
    assert.ok(!sanitizedUuid.includes("550e8400"));

    const sanitizedCode = sanitizeDeclineFeedbackError("ERR_CONNECTION_RESET");
    assert.ok(!sanitizedCode.includes("ERR_CONNECTION_RESET"));

    const sanitizedGen = sanitizeDeclineFeedbackError(
      "stale host_generation gen_42",
    );
    assert.ok(!sanitizedGen.includes("gen_42"));

    const humanMessage = sanitizeDeclineFeedbackError("连接超时，请稍后重试。");
    assert.equal(humanMessage, "连接超时，请稍后重试。");
  });

  it("auto-dispatches decline feedback after error, failed, interrupted, or idle turns", () => {
    // Decline feedback when session was NOT previously busy
    assert.equal(
      shouldAutoDispatchQueuedPrompt({
        isDeclineFeedback: true,
        autoDispatchBlocked: false,
        previouslyExecuting: false,
        isTurnExecuting: false,
        hasFailedTurn: false,
        wasManuallyInterrupted: false,
        connected: true,
        canSend: true,
      }),
      true,
    );

    // Decline feedback after declined turn ended in error/failed/interrupted/turnFailure
    assert.equal(
      shouldAutoDispatchQueuedPrompt({
        isDeclineFeedback: true,
        autoDispatchBlocked: false,
        previouslyExecuting: true,
        isTurnExecuting: false,
        hasFailedTurn: true,
        wasManuallyInterrupted: false,
        connected: true,
        canSend: true,
      }),
      true,
    );

    // Normal queued prompt still pauses on failed turn or when not previously busy
    assert.equal(
      shouldAutoDispatchQueuedPrompt({
        isDeclineFeedback: false,
        autoDispatchBlocked: false,
        previouslyExecuting: true,
        isTurnExecuting: false,
        hasFailedTurn: true,
        wasManuallyInterrupted: false,
        connected: true,
        canSend: true,
      }),
      false,
    );
    assert.equal(
      shouldAutoDispatchQueuedPrompt({
        isDeclineFeedback: false,
        autoDispatchBlocked: false,
        previouslyExecuting: false,
        isTurnExecuting: false,
        hasFailedTurn: false,
        wasManuallyInterrupted: false,
        connected: true,
        canSend: true,
      }),
      false,
    );

    // Blocked decline feedback (e.g. after rejected send_prompt) does not loop
    assert.equal(
      shouldAutoDispatchQueuedPrompt({
        isDeclineFeedback: true,
        autoDispatchBlocked: true,
        previouslyExecuting: true,
        isTurnExecuting: false,
        hasFailedTurn: false,
        wasManuallyInterrupted: false,
        connected: true,
        canSend: true,
      }),
      false,
    );
  });

  it("renders inline recovery banner with full text and send/edit controls when disconnected or rejected", () => {
    const feedbackText = "已拒绝执行 Bash，请改用只读命令检查日志。";

    const disconnectedHint = resolveDeclineFeedbackRecoveryHint({
      isDeclineFeedback: true,
      connected: false,
      canTakeControl: false,
      isReadOnlyExternal: false,
      canSendNow: false,
      isTurnExecuting: false,
    });
    assert.ok(disconnectedHint?.includes("连接已断开"));

    const lostControlHint = resolveDeclineFeedbackRecoveryHint({
      isDeclineFeedback: true,
      connected: false,
      canTakeControl: true,
      isReadOnlyExternal: false,
      canSendNow: true,
      isTurnExecuting: false,
    });
    assert.ok(lostControlHint?.includes("控制权"));

    const html = renderToStaticMarkup(
      createElement(QueuedPromptBar, {
        queued: {
          text: feedbackText,
          attachments: [],
          queuedAt: Date.now(),
          isDeclineFeedback: true,
          autoDispatchBlocked: true,
          blockedReason: "跟进意见被拒绝，已保留完整内容，可重试发送或编辑。",
        },
        canSendNow: true,
        connected: true,
        canTakeControl: false,
        isReadOnlyExternal: false,
        isTurnExecuting: false,
        onEdit: () => {},
        onCancel: () => {},
        onSendNow: () => {},
      }),
    );

    assert.ok(html.includes("remote-queued-prompt-bar recovery"));
    assert.ok(html.includes(feedbackText));
    assert.ok(html.includes("重试发送"));
    assert.ok(html.includes("编辑"));
  });
});
