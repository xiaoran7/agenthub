import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { RemoteToolCard } from "../src/components/RemoteToolCard";
import { RemoteActivityGroup } from "../src/components/remote/RemoteActivityGroup";
import type {
  ConversationActivityEntry,
  ConversationItem,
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
