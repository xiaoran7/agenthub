import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { RemoteSessionTree } from "../src/components/remote/RemoteSessionTree";
import type { RemoteSession } from "@xiaoran7/agenthub-remote-core/fold";
import type { TreeSessionItem } from "../src/lib/session-tree";

function makeSession(
  runnerId: string,
  hubSessionId: string,
  overrides: { online?: boolean; executionState?: string } = {},
): RemoteSession {
  return {
    runner_id: runnerId,
    online: overrides.online ?? true,
    provider: "codex",
    binding: {
      hub_session_id: hubSessionId,
      host_generation: "gen-1",
      provider_session_id: `thread-${hubSessionId}`,
      workspace_path: "/work/repo",
      control_connected: true,
      execution_state: overrides.executionState ?? "idle",
      created_at: "2026-12-20T00:00:00Z",
      updated_at: "2026-12-20T00:00:00Z",
    },
  } as unknown as RemoteSession;
}

function makeActiveTreeItem(
  runnerId: string,
  hubSessionId: string,
  executionState = "idle",
): TreeSessionItem {
  const sKey = `${runnerId}/${hubSessionId}`;
  return {
    kind: "active",
    key: `active:${sKey}`,
    sessionKey: sKey,
    runnerId,
    workspaceId: "/work/repo",
    providerSessionId: `thread-${hubSessionId}`,
    title: `Session ${hubSessionId}`,
    provider: {
      type: "codex",
      name: "Codex",
      shortName: "Codex",
    },
    session: {
      runner_id: runnerId,
      hub_session_id: hubSessionId,
      provider_session_id: `thread-${hubSessionId}`,
      workspace_path: "/work/repo",
      online: true,
      control_connected: true,
      execution_state: executionState,
    },
  } as unknown as TreeSessionItem;
}

function renderTree(
  sessions: RemoteSession[],
  flatItems: TreeSessionItem[],
  visibleSessionCount = flatItems.length,
): string {
  return renderToStaticMarkup(
    React.createElement(RemoteSessionTree, {
      activeRunnerId: "runner-1",
      isActiveRunnerHelloPending: false,
      hasAvailableAgents: true,
      activeDeviceOnline: true,
      currentAgentName: "Codex",
      providerFilter: "all",
      sessionSearchQuery: "",
      flatSessionsForDevice: flatItems,
      visibleSessionCount,
      sessions,
      selected: "runner-1/hub-0",
      busy: false,
      resumingCandidateKey: null,
      copiedSessionId: null,
      pendingApprovalCounts: new Map(),
      supportsCodexControl: () => true,
      supportsUniversalPreview: () => true,
      onShowMore: () => {},
      onOpenLaunchModal: () => {},
      onSelectActiveSession: () => {},
      onResumeCandidate: () => {},
      onCopySessionId: () => {},
    }),
  );
}

test("RemoteSessionTree resolves active sessions via O(1) Map lookup without sessions.find", () => {
  const sessionCount = 60;
  const visibleCount = 40;
  const rawSessions: RemoteSession[] = [];
  const flatItems: TreeSessionItem[] = [];

  for (let i = 0; i < sessionCount; i += 1) {
    const state = i === 0 ? "running" : "idle";
    rawSessions.push(
      makeSession("runner-1", `hub-${i}`, { executionState: state }),
    );
  }
  for (let i = 0; i < visibleCount; i += 1) {
    const state = i === 0 ? "running" : "idle";
    flatItems.push(makeActiveTreeItem("runner-1", `hub-${i}`, state));
  }

  let findCalls = 0;
  let indexReads = 0;
  const trackedSessions = new Proxy(rawSessions, {
    get(target, prop, receiver) {
      if (prop === "find") {
        findCalls += 1;
      }
      if (typeof prop === "string" && /^\d+$/.test(prop)) {
        indexReads += 1;
      }
      return Reflect.get(target, prop, receiver);
    },
  });

  const html = renderTree(trackedSessions, flatItems, visibleCount);

  assert.equal(
    findCalls,
    0,
    "RemoteSessionTree must not call sessions.find(...) inside visibleItems.map",
  );
  assert.ok(
    indexReads <= sessionCount * 2,
    `Expected O(S) element reads (<= ${sessionCount * 2}), got ${indexReads}`,
  );
  assert.ok(html.includes("Session hub-0"), "renders first session title");
  assert.ok(
    html.includes("正在工作"),
    "renders running state resolved via sessionsByKey Map",
  );
});

test("RemoteSessionTree preserves first-match semantics when duplicate session keys exist", () => {
  const sessions = [
    makeSession("runner-1", "hub-0", {
      online: true,
      executionState: "running",
    }),
    makeSession("runner-1", "hub-0", {
      online: false,
      executionState: "running",
    }),
  ];
  const flatItems = [makeActiveTreeItem("runner-1", "hub-0", "running")];

  const html = renderTree(sessions, flatItems);

  assert.ok(
    html.includes("正在工作"),
    "uses the first matching session entry (online: true) just like Array.prototype.find",
  );
});
