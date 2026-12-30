import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

import {
  RemoteSessionTree,
  type RemoteSessionTreeProps,
} from "../src/components/remote/RemoteSessionTree";
import type { RemoteSession } from "@xiaoran7/agenthub-remote-core/fold";
import type { SubagentLink } from "@xiaoran7/agenthub-remote-core/subagents";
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
  overrides: {
    controlConnected?: boolean;
    model?: string;
    totalTokens?: number;
    subagents?: SubagentLink[];
  } = {},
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
    model: overrides.model,
    totalTokens: overrides.totalTokens,
    subagents: overrides.subagents,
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
      control_connected: overrides.controlConnected ?? true,
      execution_state: executionState,
    },
  } as unknown as TreeSessionItem;
}

function makeCandidateTreeItem(
  runnerId: string,
  providerSessionId: string,
  overrides: {
    title?: string;
    model?: string;
    totalTokens?: number;
    resumable?: boolean;
    executionState?: string;
    subagents?: SubagentLink[];
  } = {},
): TreeSessionItem {
  return {
    kind: "candidate",
    key: `candidate:${runnerId}/${providerSessionId}`,
    runnerId,
    workspaceId: "/work/repo",
    providerSessionId,
    title: overrides.title ?? `Candidate ${providerSessionId}`,
    model: overrides.model,
    totalTokens: overrides.totalTokens,
    subagents: overrides.subagents,
    provider: {
      type: "claude",
      name: "Claude Code",
      shortName: "Claude",
    },
    candidate: {
      runner_id: runnerId,
      provider_session_id: providerSessionId,
      workspace_path: "/work/repo",
      resumable: overrides.resumable ?? true,
      executionState: overrides.executionState,
    },
  } as unknown as TreeSessionItem;
}

function makeSubagentLink(
  runnerId: string,
  subagentId: string,
  title: string,
): SubagentLink {
  return {
    runnerId,
    parentProviderSessionId: "prov-parent",
    parentTitle: "Main",
    parentWorkspacePath: "/work/repo",
    parentProvider: "codex",
    subagent: { id: subagentId, provider_session_id: `prov-${subagentId}` },
    previewSessionId: `prov-${subagentId}`,
    kind: "subagent",
    title,
    depth: 1,
    parentSubagentId: null,
    isRunning: true,
    lastActivityAtMs: 1,
  };
}

function renderTree(
  sessions: RemoteSession[],
  flatItems: TreeSessionItem[],
  visibleSessionCount = flatItems.length,
  overrides: Partial<RemoteSessionTreeProps> = {},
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
      ...overrides,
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

test("RemoteSessionTree renders active row status, metadata tags, pending badge, copy state, and subagents", () => {
  const sessions = [
    makeSession("runner-1", "hub-0", { executionState: "awaiting_permission" }),
    makeSession("runner-1", "hub-1", { executionState: "idle" }),
  ];
  const flatItems = [
    makeActiveTreeItem("runner-1", "hub-0", "awaiting_permission", {
      model: "models/gpt-5.4",
      totalTokens: 12500,
      subagents: [makeSubagentLink("runner-1", "sub-active", "子任务A")],
    }),
    makeActiveTreeItem("runner-1", "hub-1", "idle", {
      controlConnected: false,
    }),
  ];

  const html = renderTree(sessions, flatItems, flatItems.length, {
    selected: "runner-1/hub-0",
    copiedSessionId: "runner-1/hub-0",
    pendingApprovalCounts: new Map([["runner-1/hub-0", 3]]),
  });

  assert.match(
    html,
    /<div class="remote-session selected"><button type="button" class="remote-session-main" aria-current="page">/,
  );
  assert.match(
    html,
    /<div class="remote-session"><button type="button" class="remote-session-main">/,
  );
  assert.equal((html.match(/aria-current="page"/g) ?? []).length, 1);
  assert.ok(html.includes('class="remote-session-state-dot waiting"'));
  assert.ok(
    html.includes('<span class="remote-session-badge waiting">待审批</span>'),
  );
  assert.ok(html.includes('class="remote-session-state-dot reconnecting"'));
  assert.ok(
    html.includes(
      '<span class="remote-session-badge reconnecting">只读</span>',
    ),
  );
  assert.ok(
    html.includes(
      '<span class="remote-session-ws-tag" title="/work/repo">repo</span>',
    ),
  );
  assert.ok(
    html.includes(
      '<span class="remote-session-pill-tag" title="模型: models/gpt-5.4">gpt-5.4</span>',
    ),
  );
  assert.ok(html.includes('class="remote-session-tokens"'));
  assert.ok(
    html.includes(
      'class="remote-tree-badge-pending" title="有 3 项待确认审批"><span aria-hidden="true">! 3</span><span class="sr-only">有 3 项待确认审批</span></span>',
    ),
  );
  assert.ok(
    html.includes(
      'class="remote-session-action-btn copied" title="已复制会话ID" aria-label="复制会话ID"',
    ),
  );
  assert.ok(
    html.includes('<span class="remote-copy-inline-label">已复制</span>'),
  );
  assert.ok(
    html.includes(
      'class="remote-session-action-btn " title="复制会话ID" aria-label="复制会话ID"',
    ),
  );
  assert.ok(html.includes('class="remote-sidebar-subagents"'));
  assert.ok(html.includes("子任务A"));
});

test("RemoteSessionTree renders candidate row states, disabled non-resumable rows, copy state, metadata, and subagents", () => {
  const resumingItem = makeCandidateTreeItem("runner-1", "cand-resuming", {
    model: "models/claude-sonnet-4",
    totalTokens: 4200,
    subagents: [makeSubagentLink("runner-1", "sub-cand", "候选子任务")],
  });
  const desktopRunningItem = makeCandidateTreeItem("runner-1", "cand-running", {
    executionState: "running",
  });
  const nonResumableItem = makeCandidateTreeItem("runner-1", "cand-readonly", {
    resumable: false,
  });

  const html = renderTree(
    [],
    [resumingItem, desktopRunningItem, nonResumableItem],
    3,
    {
      selected: "",
      resumingCandidateKey: resumingItem.key,
      copiedSessionId: "cand-resuming",
      supportsCodexControl: () => false,
      supportsUniversalPreview: () => false,
    },
  );

  assert.equal(html.includes("aria-current"), false);
  assert.ok(html.includes('class="remote-session candidate resuming"'));
  assert.ok(
    html.includes(
      '<span class="remote-session-badge reconnecting">打开中…</span>',
    ),
  );
  assert.ok(html.includes('class="remote-session-state-dot reconnecting"'));
  assert.ok(
    html.includes('class="remote-session candidate is-desktop-running"'),
  );
  assert.ok(
    html.includes(
      '<span class="remote-session-shimmer-label">桌面端运行中</span>',
    ),
  );
  assert.ok(html.includes('class="remote-session-state-dot running"'));
  assert.match(
    html,
    /<button type="button" class="remote-session-main" title="电脑端目前仅发现会话元数据，尚不能远程恢复" disabled="">/,
  );
  assert.ok(
    html.includes(
      '<span class="remote-session-pill-tag" title="模型: models/claude-sonnet-4">claude-sonnet-4</span>',
    ),
  );
  assert.ok(html.includes('class="remote-session-tokens"'));
  assert.ok(
    html.includes(
      'class="remote-session-action-btn copied" title="已复制会话ID" aria-label="复制会话ID"',
    ),
  );
  assert.ok(
    html.includes(
      'class="remote-session-action-btn " title="复制会话ID" aria-label="复制会话ID"',
    ),
  );
  assert.ok(html.includes('class="remote-sidebar-subagents"'));
  assert.ok(html.includes("候选子任务"));
});

test("RemoteSessionTree renders identical 12x12 plus SVG in empty-state pairing and new-session buttons", () => {
  const expectedSvg =
    '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="margin-right:6px"><line x1="12" y1="5" x2="12" y2="19"></line><line x1="5" y1="12" x2="19" y2="12"></line></svg>';

  const pairingHtml = renderTree([], [], 0, {
    activeRunnerId: "",
    hasPairedDevices: false,
    onOpenDevicePairing: () => {},
  });
  assert.ok(
    pairingHtml.includes(
      `<button type="button" class="remote-empty-new-btn">${expectedSvg}配对电脑</button>`,
    ),
    "renders pairing empty-state button with expected plus SVG",
  );

  const newSessionHtml = renderTree([], [], 0, {
    activeRunnerId: "runner-1",
    activeDeviceOnline: true,
    sessionSearchQuery: "",
  });
  assert.ok(
    newSessionHtml.includes(
      `<button type="button" class="remote-empty-new-btn">${expectedSvg}新建会话</button>`,
    ),
    "renders new-session empty-state button with expected plus SVG",
  );
});
