import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { RemoteToolCard } from "../src/components/RemoteToolCard";
import { RemoteActivityGroup } from "../src/components/remote/RemoteActivityGroup";
import {
  RemoteLiveProgress,
  buildActiveTurnKey,
  isProvisionalTurnKeyPromotion,
} from "../src/components/remote/RemoteLiveProgress";
import { RemoteTimeline } from "../src/components/remote/RemoteTimeline";
import type {
  ConversationActivityEntry,
  ConversationGroup,
  ConversationItem,
  PlanStepEntry,
  RemoteSession,
} from "@xiaoran7/agenthub-remote-core/fold";

test("RemoteActivityGroup omits body, tool cards, and thinking blocks while collapsed but keeps summary and diff rollup", () => {
  const entries: ConversationActivityEntry[] = [
    {
      type: "thinking",
      id: "think-1",
      text: "Inspecting layout and preparing a minimal edit.",
      unclosed: false,
    },
    {
      type: "tool",
      item: {
        id: "tool-read-1",
        kind: "tool",
        title: "Read apps/web/src/App.tsx",
        command: "apps/web/src/App.tsx",
        text: "export function App() { return null; }",
        status: "completed",
      },
    },
    {
      type: "tool",
      item: {
        id: "tool-edit-1",
        kind: "tool",
        title: "Edit apps/web/src/components/remote/RemoteActivityGroup.tsx",
        command: JSON.stringify({
          file_path: "apps/web/src/components/remote/RemoteActivityGroup.tsx",
          old_string: '<div className="remote-activity-group-body">',
          new_string: '{open && <div className="remote-activity-group-body">}',
        }),
        text: "Updated RemoteActivityGroup.tsx",
        status: "completed",
      },
    },
  ];

  const markup = renderToStaticMarkup(
    createElement(RemoteActivityGroup, {
      entries,
      anchorKey: "group-1",
    }),
  );

  // Collapsed <details> should not mount body, RemoteToolCard, or ThinkingAccordion
  assert.doesNotMatch(markup, /remote-activity-group-body/);
  assert.doesNotMatch(markup, /remote-tool-summary/);
  assert.doesNotMatch(markup, /cds-thinking/);
  assert.doesNotMatch(
    markup,
    /Inspecting layout and preparing a minimal edit\./,
  );
  assert.doesNotMatch(markup, /export function App\(\)/);

  // Outer anchor, collapsed details, summary sentence, status badge, and turn diff rollup stay rendered
  assert.match(markup, /data-anchor-key="group-1"/);
  assert.match(
    markup,
    /<details class="remote-activity-group remote-activity-quiet state-completed">/,
  );
  assert.match(markup, /<summary class="remote-activity-group-summary">/);
  assert.match(
    markup,
    /<span class="remote-activity-group-title">[^<]+<\/span>/,
  );
  assert.match(markup, /<span class="status-label">已完成<\/span>/);
  assert.match(markup, /class="remote-diff-rollup"/);
  assert.match(markup, /修改了 1 个文件/);
  assert.match(markup, /\+1/);
  assert.match(markup, /-1/);
});

test("RemoteActivityGroup keeps running and failed groups collapsed while surfacing status and live tool hint", () => {
  const runningEntries: ConversationActivityEntry[] = [
    {
      type: "thinking",
      id: "think-live",
      text: "Running targeted unit tests...",
      unclosed: true,
    },
    {
      type: "tool",
      item: {
        id: "tool-run-1",
        kind: "tool",
        title: "Run npm test",
        command: "npm test",
        text: "running...",
        status: "running",
      },
    },
  ];

  const runningMarkup = renderToStaticMarkup(
    createElement(RemoteActivityGroup, {
      entries: runningEntries,
      activeThinkingId: "think-live",
      anchorKey: "group-running",
    }),
  );

  assert.doesNotMatch(runningMarkup, /remote-activity-group-body/);
  assert.doesNotMatch(runningMarkup, /cds-thinking/);
  assert.doesNotMatch(runningMarkup, /Running targeted unit tests\.\.\./);
  assert.match(runningMarkup, /state-running/);
  assert.match(runningMarkup, /remote-tool-pulse-dots/);
  assert.match(
    runningMarkup,
    /<span class="remote-activity-group-preview">Run npm test<\/span>/,
  );
  assert.match(runningMarkup, /<span class="status-label">进行中<\/span>/);

  const failedEntries: ConversationActivityEntry[] = [
    {
      type: "tool",
      item: {
        id: "tool-fail-1",
        kind: "tool",
        title: "Run typecheck",
        command: "npm run typecheck",
        text: "TS2322: Type error",
        status: "failed",
      },
    },
  ];

  const failedMarkup = renderToStaticMarkup(
    createElement(RemoteActivityGroup, {
      entries: failedEntries,
      anchorKey: "group-failed",
    }),
  );

  assert.doesNotMatch(failedMarkup, /remote-activity-group-body/);
  assert.doesNotMatch(failedMarkup, /TS2322: Type error/);
  assert.match(failedMarkup, /state-failed/);
  assert.match(failedMarkup, /<span class="status-label">异常<\/span>/);
  assert.doesNotMatch(failedMarkup, /remote-activity-group-preview/);
});

test("RemoteActivityGroup distinguishes offline unknown status from completed in both collapsed and expanded views without mutating item status", () => {
  const runningToolItem: ConversationItem = {
    id: "tool-stale-1",
    kind: "tool",
    title: "命令执行",
    command: "sleep 30",
    text: "running...",
    status: "running",
  };
  const completedToolItem: ConversationItem = {
    id: "tool-done-1",
    kind: "tool",
    title: "Read README.md",
    command: "README.md",
    text: "# AgentHub",
    status: "completed",
  };
  const staleRunningEntries: ConversationActivityEntry[] = [
    {
      type: "thinking",
      id: "think-stale",
      text: "Waiting for host response...",
      unclosed: true,
    },
    {
      type: "tool",
      item: completedToolItem,
    },
    {
      type: "tool",
      item: runningToolItem,
    },
  ];

  const collapsedMarkup = renderToStaticMarkup(
    createElement(RemoteActivityGroup, {
      entries: staleRunningEntries,
      activeThinkingId: "think-stale",
      allowLiveRunning: false,
      anchorKey: "group-stale-offline",
    }),
  );

  assert.doesNotMatch(collapsedMarkup, /state-running/);
  assert.doesNotMatch(collapsedMarkup, /state-completed/);
  assert.match(collapsedMarkup, /state-unknown/);
  assert.doesNotMatch(collapsedMarkup, /remote-tool-pulse-dots/);
  assert.doesNotMatch(collapsedMarkup, /remote-activity-group-preview/);
  assert.doesNotMatch(collapsedMarkup, /进行中/);
  assert.doesNotMatch(collapsedMarkup, /已完成/);
  assert.match(collapsedMarkup, /<span class="status-label">状态未知<\/span>/);

  const expandedMarkup = renderToStaticMarkup(
    createElement(RemoteActivityGroup, {
      entries: staleRunningEntries,
      activeThinkingId: "think-stale",
      allowLiveRunning: false,
      defaultOpen: true,
      anchorKey: "group-stale-offline-open",
    }),
  );

  assert.match(expandedMarkup, /remote-activity-group-body/);
  assert.doesNotMatch(expandedMarkup, /state-running/);
  assert.doesNotMatch(expandedMarkup, /remote-tool-pulse-dots/);
  assert.doesNotMatch(expandedMarkup, /进行中/);
  assert.doesNotMatch(expandedMarkup, /执行中…/);
  assert.doesNotMatch(expandedMarkup, /正在思考…/);
  assert.match(expandedMarkup, /思考摘要/);
  assert.match(
    expandedMarkup,
    /<details class="remote-activity-group remote-activity-quiet state-unknown" open="">/,
  );
  // Both the group header and the unsettled running child card render unknown,
  // while the already-completed child card stays completed.
  assert.match(
    expandedMarkup,
    /<details class="remote-tool mcp-tool-decision-card state-unknown"[^>]*>[\s\S]*?<span class="remote-tool-title">命令执行<\/span>[\s\S]*?<span class="remote-tool-status unknown"><span class="status-label">状态未知<\/span><\/span>/,
  );
  assert.match(
    expandedMarkup,
    /<details class="remote-tool mcp-tool-decision-card state-completed"[^>]*>[\s\S]*?<span class="remote-tool-title">Read README\.md<\/span>[\s\S]*?<span class="remote-tool-status completed"><span class="status-label">已完成<\/span><\/span>/,
  );

  // Presentation-only: underlying tool status must remain untouched.
  assert.equal(runningToolItem.status, "running");
  assert.equal(completedToolItem.status, "completed");

  // Direct standalone RemoteToolCard follows the same offline unknown semantics.
  const standaloneOfflineMarkup = renderToStaticMarkup(
    createElement(RemoteToolCard, {
      item: runningToolItem,
      allowLiveRunning: false,
      anchorKey: "tool-standalone-offline",
    }),
  );
  assert.match(standaloneOfflineMarkup, /state-unknown/);
  assert.doesNotMatch(standaloneOfflineMarkup, /state-running/);
  assert.doesNotMatch(standaloneOfflineMarkup, /remote-tool-pulse-dots/);
  assert.doesNotMatch(standaloneOfflineMarkup, /执行中…/);
  assert.doesNotMatch(standaloneOfflineMarkup, /已完成/);
  assert.match(
    standaloneOfflineMarkup,
    /<span class="status-label">状态未知<\/span>/,
  );
  assert.equal(runningToolItem.status, "running");
});

function makeRemoteSession(overrides?: {
  online?: boolean;
  execution_state?: string;
  current_turn_id?: string | null;
}): RemoteSession {
  return {
    runner_id: "runner-1",
    online: overrides?.online ?? false,
    provider: "claude",
    binding: {
      hub_session_id: "hub-sess-1",
      provider_session_id: "prov-sess-1",
      workspace_path: "/workspace/agenthub",
      host_generation: "gen-1",
      control_connected: false,
      execution_state: overrides?.execution_state ?? "running",
      current_turn_id:
        overrides && "current_turn_id" in overrides
          ? (overrides.current_turn_id ?? null)
          : "turn-1",
    },
  };
}

function renderTimeline(
  session: RemoteSession,
  itemGroups: ConversationGroup[],
  options?: {
    connected?: boolean;
    isReadOnlyExternal?: boolean;
    isTurnExecuting?: boolean;
    planSteps?: ReadonlyArray<PlanStepEntry>;
  },
): string {
  return renderToStaticMarkup(
    createElement(RemoteTimeline, {
      timelineRef: { current: null },
      session,
      discovered: new Map(),
      isMobile: false,
      connected: options?.connected ?? false,
      isReadOnlyExternal: options?.isReadOnlyExternal ?? false,
      releasingControl: false,
      busy: false,
      sessionLoading: false,
      itemsCount: itemGroups.length,
      itemGroups,
      planSteps: options?.planSteps,
      isTurnExecuting: options?.isTurnExecuting ?? false,
      isWaitingFirstAssistant: false,
      optimisticPrompts: [],
      hasInFlightPrompt: false,
      turnFailure: null,
      dismissedFailure: null,
      hasPendingInterventions: false,
      promptAnchorEpoch: 0,
      onDismissFailure: () => {},
    }),
  );
}

test("RemoteTimeline caller chain renders offline thinking-only unclosed group as unknown, closed as completed, and online live turn as running without mutating state", () => {
  const unclosedThinking: Extract<
    ConversationActivityEntry,
    { type: "thinking" }
  > = {
    type: "thinking",
    id: "think-only-unclosed",
    text: "Analyzing repository state before calling tools...",
    unclosed: true,
  };
  const unclosedGroups: ConversationGroup[] = [
    {
      type: "single",
      item: {
        id: "user-1",
        kind: "user",
        text: "Check status",
      },
    },
    {
      type: "activity_group",
      entries: [unclosedThinking],
    },
  ];

  // Offline with active turn id still set: RemoteTimeline computes hasLiveTurn=false -> activeThinkingId=undefined.
  const offlineSession = makeRemoteSession({
    online: false,
    execution_state: "running",
    current_turn_id: "turn-1",
  });
  const offlineMarkup = renderTimeline(offlineSession, unclosedGroups);
  assert.match(offlineMarkup, /state-unknown/);
  assert.match(offlineMarkup, /<span class="status-label">状态未知<\/span>/);
  assert.doesNotMatch(offlineMarkup, /state-running/);
  assert.doesNotMatch(offlineMarkup, /state-completed/);
  assert.doesNotMatch(offlineMarkup, /remote-tool-pulse-dots/);
  assert.doesNotMatch(offlineMarkup, /进行中/);
  assert.doesNotMatch(offlineMarkup, /已完成/);

  // Presentation-only: neither the thinking entry nor the session execution state is mutated.
  assert.equal(unclosedThinking.unclosed, true);
  assert.equal(offlineSession.binding.execution_state, "running");
  assert.equal(offlineSession.binding.current_turn_id, "turn-1");

  // Offline with current_turn_id=null also keeps unclosed thinking as unknown.
  const offlineNoTurnMarkup = renderTimeline(
    makeRemoteSession({
      online: false,
      execution_state: "idle",
      current_turn_id: null,
    }),
    unclosedGroups,
  );
  assert.match(offlineNoTurnMarkup, /state-unknown/);
  assert.match(
    offlineNoTurnMarkup,
    /<span class="status-label">状态未知<\/span>/,
  );
  assert.doesNotMatch(offlineNoTurnMarkup, /state-completed/);
  assert.doesNotMatch(offlineNoTurnMarkup, /已完成/);

  // Expanded thinking-only group with activeThinkingId=undefined (matching RemoteTimeline offline call)
  // shows header unknown and idle ThinkingAccordion without live thinking animation.
  const expandedThinkingOnlyMarkup = renderToStaticMarkup(
    createElement(RemoteActivityGroup, {
      entries: [unclosedThinking],
      activeThinkingId: undefined,
      allowLiveRunning: false,
      defaultOpen: true,
      anchorKey: "group-thinking-only-open",
    }),
  );
  assert.match(expandedThinkingOnlyMarkup, /state-unknown/);
  assert.match(
    expandedThinkingOnlyMarkup,
    /<span class="status-label">状态未知<\/span>/,
  );
  assert.match(expandedThinkingOnlyMarkup, /思考摘要/);
  assert.doesNotMatch(expandedThinkingOnlyMarkup, /正在思考…/);
  assert.doesNotMatch(expandedThinkingOnlyMarkup, /cds-thinking-dots/);
  assert.doesNotMatch(expandedThinkingOnlyMarkup, /已完成/);

  // Offline with a properly closed thinking entry stays completed.
  const closedGroups: ConversationGroup[] = [
    {
      type: "activity_group",
      entries: [
        {
          type: "thinking",
          id: "think-only-closed",
          text: "Finished reasoning.",
          unclosed: false,
        },
      ],
    },
  ];
  const offlineClosedMarkup = renderTimeline(
    makeRemoteSession({
      online: false,
      execution_state: "idle",
      current_turn_id: null,
    }),
    closedGroups,
  );
  assert.match(offlineClosedMarkup, /state-completed/);
  assert.match(
    offlineClosedMarkup,
    /<span class="status-label">已完成<\/span>/,
  );
  assert.doesNotMatch(offlineClosedMarkup, /state-unknown/);

  // Online live turn with the same unclosed thinking entry still renders running.
  const onlineLiveMarkup = renderTimeline(
    makeRemoteSession({
      online: true,
      execution_state: "running",
      current_turn_id: "turn-1",
    }),
    unclosedGroups,
    { connected: true },
  );
  assert.match(onlineLiveMarkup, /state-running/);
  assert.match(onlineLiveMarkup, /<span class="status-label">进行中<\/span>/);
  assert.match(onlineLiveMarkup, /remote-tool-pulse-dots/);
  assert.doesNotMatch(onlineLiveMarkup, /state-unknown/);
});

test("RemoteTimeline passes allowLiveRunning to RemoteLiveProgress to suppress offline background task shimmer and pulsing plan steps", () => {
  const groupsWithBgAndPlan: ConversationGroup[] = [
    {
      type: "single",
      item: { id: "u-bg-1", kind: "user", text: "Run background job" },
    },
    {
      type: "activity_group",
      entries: [
        {
          type: "tool",
          item: {
            id: "tool-steps-1",
            kind: "tool",
            title: "update_steps",
            text: "updated",
            command: JSON.stringify({
              steps: [
                { title: "Prepare env", status: "done" },
                { title: "Run build", status: "in_progress" },
              ],
            }),
            status: "completed",
          },
        },
        {
          type: "tool",
          item: {
            id: "tool-bg-live-1",
            kind: "tool",
            title: "run_command",
            command: "npm run dev",
            text: "Tool is running as a background task",
            status: "running",
            background: true,
          },
        },
      ],
    },
  ];
  const eventPlanSteps: PlanStepEntry[] = [
    { step: "Prepare env", status: "completed" },
    { step: "Run build", status: "in_progress" },
  ];

  // Offline session: RemoteTimeline computes canShowLiveRunning=false -> RemoteLiveProgress renders nothing.
  const offlineMarkup = renderTimeline(
    makeRemoteSession({
      online: false,
      execution_state: "running",
      current_turn_id: "turn-bg-1",
    }),
    groupsWithBgAndPlan,
    {
      connected: false,
      isTurnExecuting: false,
      planSteps: eventPlanSteps,
    },
  );
  assert.doesNotMatch(offlineMarkup, /remote-live-progress/);
  assert.doesNotMatch(offlineMarkup, /remote-bg-tasks-block/);
  assert.doesNotMatch(offlineMarkup, /remote-text-shimmer/);
  assert.doesNotMatch(offlineMarkup, /remote-plan-checklist/);
  assert.doesNotMatch(offlineMarkup, /remote-plan-dots/);

  // Direct RemoteLiveProgress with allowLiveRunning=false suppresses shimmer, bg tasks, and plan steps even if isTurnExecuting=true.
  const directGatedMarkup = renderToStaticMarkup(
    createElement(RemoteLiveProgress, {
      itemGroups: groupsWithBgAndPlan,
      eventPlanSteps,
      isTurnExecuting: true,
      allowLiveRunning: false,
      hasPendingInterventions: false,
      isStreamingAssistant: false,
      retryingText: "Reconnecting",
    }),
  );
  assert.equal(directGatedMarkup, "");

  // Online active turn still renders RemoteLiveProgress plan steps and background task shimmer normally.
  const onlineMarkup = renderTimeline(
    makeRemoteSession({
      online: true,
      execution_state: "running",
      current_turn_id: "turn-bg-1",
    }),
    groupsWithBgAndPlan,
    {
      connected: true,
      isTurnExecuting: true,
      planSteps: eventPlanSteps,
    },
  );
  assert.match(onlineMarkup, /remote-live-progress/);
  assert.match(onlineMarkup, /remote-plan-checklist/);
  assert.match(onlineMarkup, /remote-plan-dots/);
  assert.match(onlineMarkup, /remote-bg-tasks-block/);
  assert.match(onlineMarkup, /remote-text-shimmer/);
});

test("buildActiveTurnKey formats provisional and real keys consistently", () => {
  assert.equal(
    buildActiveTurnKey("runner-1/hub-1", undefined, 0),
    "runner-1/hub-1:u:0",
  );
  assert.equal(
    buildActiveTurnKey("runner-1/hub-1", null, 3),
    "runner-1/hub-1:u:3",
  );
  assert.equal(
    buildActiveTurnKey("runner-1/hub-1", "", 2),
    "runner-1/hub-1:u:2",
  );
  assert.equal(
    buildActiveTurnKey("runner-1/hub-1", "   ", null),
    "runner-1/hub-1:u:-1",
  );
  assert.equal(
    buildActiveTurnKey("runner-1/hub-1", "turn-real-99", 0),
    "runner-1/hub-1:t:turn-real-99",
  );
  assert.equal(
    buildActiveTurnKey("runner:eu:1/hub:s1", "turn:a:b", 4),
    "runner:eu:1/hub:s1:t:turn:a:b",
  );
});

test("isProvisionalTurnKeyPromotion allows same-session promotion and rejects switches or non-promotions", () => {
  // Same-session provisional -> real promotion
  assert.equal(
    isProvisionalTurnKeyPromotion(
      buildActiveTurnKey("runner-1/hub-1", null, 0),
      buildActiveTurnKey("runner-1/hub-1", "turn-real-99", 0),
    ),
    true,
  );
  assert.equal(
    isProvisionalTurnKeyPromotion(
      buildActiveTurnKey("runner-1/hub-1", undefined, null),
      buildActiveTurnKey("runner-1/hub-1", "turn-real-1", 0),
    ),
    true,
  );

  // Colons inside sessionKey and currentTurnId
  const colonSession = "runner:eu:1/hub:session:u:tag";
  assert.equal(
    isProvisionalTurnKeyPromotion(
      buildActiveTurnKey(colonSession, undefined, 2),
      buildActiveTurnKey(colonSession, "turn:real:99", 2),
    ),
    true,
  );

  // Cross-session switch must reset
  assert.equal(
    isProvisionalTurnKeyPromotion(
      buildActiveTurnKey("runner-1/hub-1", null, 0),
      buildActiveTurnKey("runner-1/hub-2", "turn-real-99", 0),
    ),
    false,
  );

  // Provisional -> provisional must reset
  assert.equal(
    isProvisionalTurnKeyPromotion(
      buildActiveTurnKey("runner-1/hub-1", null, 0),
      buildActiveTurnKey("runner-1/hub-1", null, 1),
    ),
    false,
  );

  // Real -> real must reset
  assert.equal(
    isProvisionalTurnKeyPromotion(
      buildActiveTurnKey("runner-1/hub-1", "turn-1", 0),
      buildActiveTurnKey("runner-1/hub-1", "turn-2", 1),
    ),
    false,
  );

  // Real -> provisional must reset
  assert.equal(
    isProvisionalTurnKeyPromotion(
      buildActiveTurnKey("runner-1/hub-1", "turn-1", 0),
      buildActiveTurnKey("runner-1/hub-1", null, 1),
    ),
    false,
  );

  // Empty sessionKey transitions must never promote
  assert.equal(
    isProvisionalTurnKeyPromotion(
      buildActiveTurnKey("", null, 0),
      buildActiveTurnKey("runner-1/hub-1", "turn-real-99", 0),
    ),
    false,
  );
  assert.equal(
    isProvisionalTurnKeyPromotion(
      buildActiveTurnKey("", null, 0),
      buildActiveTurnKey("", "turn-real-99", 0),
    ),
    false,
  );

  // Malformed or empty turn IDs must return false
  assert.equal(
    isProvisionalTurnKeyPromotion("runner-1/hub-1:u:0", "runner-1/hub-1:t:"),
    false,
  );
  assert.equal(
    isProvisionalTurnKeyPromotion("runner-1/hub-1:u:abc", "runner-1/hub-1:t:1"),
    false,
  );
  assert.equal(
    isProvisionalTurnKeyPromotion(undefined, "runner-1/hub-1:t:1"),
    false,
  );
});
