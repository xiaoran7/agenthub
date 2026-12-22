import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { RemoteComposer } from "../src/components/remote/RemoteComposer";
import { RemoteSessionTree } from "../src/components/remote/RemoteSessionTree";
import {
  applyClearComposerInput,
  applyEditQueuedDraft,
  applyRollbackDraft,
  applySeedSessionDraft,
  matchesComposerDraft,
  writeSessionDraft,
  type ComposerDraft,
  type RemoteComposerImperativeHandle,
} from "../src/components/remote/useRemoteComposer";
import type { RemoteAttachment, RemoteSession } from "../src/lib/remote-types";
import type { TreeSessionItem } from "../src/lib/session-tree";

function makeSession(
  runnerId: string,
  hubSessionId: string,
  executionState = "idle",
): RemoteSession {
  return {
    runner_id: runnerId,
    online: true,
    provider: "codex",
    binding: {
      hub_session_id: hubSessionId,
      host_generation: "gen-1",
      provider_session_id: `thread-${hubSessionId}`,
      workspace_path: "/work/repo",
      control_connected: true,
      execution_state: executionState,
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

const sampleAttachment: RemoteAttachment = {
  name: "notes.txt",
  media_type: "text/plain",
  data: "hello",
  encoding: "utf8",
};

test("RemoteSessionTree resolves active sessions via O(1) Map lookup without sessions.find", () => {
  const sessionCount = 60;
  const visibleCount = 40;
  const rawSessions: RemoteSession[] = [];
  const flatItems: TreeSessionItem[] = [];

  for (let i = 0; i < sessionCount; i += 1) {
    const state = i === 0 ? "running" : "idle";
    rawSessions.push(makeSession("runner-1", `hub-${i}`, state));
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

  const html = renderToStaticMarkup(
    React.createElement(RemoteSessionTree, {
      activeRunnerId: "runner-1",
      isActiveRunnerHelloPending: false,
      hasAvailableAgents: true,
      activeDeviceOnline: true,
      currentAgentName: "Codex",
      providerFilter: "all",
      sessionSearchQuery: "",
      flatSessionsForDevice: flatItems,
      visibleSessionCount: visibleCount,
      sessions: trackedSessions,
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
    "resolves online running activeSession via Map lookup",
  );
});

test("RemoteComposer initializes local draft and showContinueChip from draftsBySessionRef", () => {
  const draftsBySessionRef: React.MutableRefObject<
    Record<string, ComposerDraft>
  > = {
    current: {
      "runner-1/hub-draft": {
        text: "saved draft text",
        attachments: [sampleAttachment],
      },
    },
  };
  const composerHandleRef: React.MutableRefObject<RemoteComposerImperativeHandle | null> =
    {
      current: null,
    };

  const baseProps = {
    session: makeSession("runner-1", "hub-draft", "interrupted"),
    events: [],
    itemsCount: 2,
    isMobile: false,
    connected: true,
    canTakeControl: false,
    isReadOnlyExternal: false,
    canSend: true,
    busy: false,
    isTurnExecuting: false,
    submittingInterrupt: false,
    hasTerminalFailure: false,
    recentlyInterrupted: true,
    onContinueInterrupted: () => {},
    onSendQueuedNow: () => {},
    onEditQueued: () => {},
    onCancelQueued: () => {},
    draftsBySessionRef,
    composerHandleRef,
    permissionMode: "default" as const,
    onPermissionModeChange: () => {},
    sessionModelOptions: [{ value: "", label: "默认" }],
    onDispatchPrompt: () => {},
    onEnqueuePromptText: () => {},
    onInterrupt: () => {},
    setError: () => {},
  };

  const withDraftHtml = renderToStaticMarkup(
    React.createElement(RemoteComposer, {
      ...baseProps,
      selected: "runner-1/hub-draft",
    }),
  );
  assert.ok(
    withDraftHtml.includes("saved draft text"),
    "initializes textarea value from draftsBySessionRef",
  );
  assert.ok(
    withDraftHtml.includes("notes.txt"),
    "initializes attachment chips from draftsBySessionRef",
  );
  assert.ok(
    !withDraftHtml.includes("remote-continue-chip"),
    "hides continue chip when local draft is non-empty",
  );

  const emptyDraftHtml = renderToStaticMarkup(
    React.createElement(RemoteComposer, {
      ...baseProps,
      selected: "runner-1/hub-empty",
      session: makeSession("runner-1", "hub-empty", "interrupted"),
    }),
  );
  assert.ok(
    emptyDraftHtml.includes("remote-continue-chip"),
    "shows continue chip locally when draft is empty after interrupt",
  );
});

test("imperative draft mutations route to active handle and fall back to draftsBySessionRef when unmounted", () => {
  const drafts: Record<string, ComposerDraft> = {};
  const calls: string[] = [];

  // 1. Unmounted (RemoteWelcome): seedSessionDraft stores into draftsBySessionRef.
  applySeedSessionDraft(drafts, null, "runner-1/hub-new", "  launch prompt ", [
    sampleAttachment,
  ]);
  assert.deepEqual(drafts["runner-1/hub-new"], {
    text: "launch prompt",
    attachments: [sampleAttachment],
  });

  // 2. Active handle mounted: seedSessionDraft updates both ref store and active handle.
  const activeHandle: RemoteComposerImperativeHandle = {
    sessionKey: "runner-1/hub-active",
    getDraft: () => ({ text: "active", attachments: [] }),
    getSettings: () => ({ effort: "high", sessionModel: "gpt-5" }),
    seedSessionDraft: (text, attachments) => {
      calls.push(`seed:${text}:${attachments.length}`);
    },
    restoreRollbackDraft: (draft) => {
      calls.push(`rollback:${draft.text}:${draft.attachments.length}`);
    },
    clearComposerInput: () => {
      calls.push("clear");
    },
    editQueuedPrompt: (queued) => {
      calls.push(`edit:${queued.text}:${queued.attachments.length}`);
    },
  };

  applySeedSessionDraft(
    drafts,
    activeHandle,
    "runner-1/hub-active",
    "seeded live",
    [],
  );
  assert.equal(drafts["runner-1/hub-active"]?.text, "seeded live");
  assert.deepEqual(calls, ["seed:seeded live:0"]);

  // 3. Rollback for active session routes to handle; rollback for background session writes only if empty.
  applyRollbackDraft(drafts, activeHandle, "runner-1/hub-active", {
    text: "failed send",
    attachments: [sampleAttachment],
  });
  assert.equal(calls.at(-1), "rollback:failed send:1");

  applyRollbackDraft(drafts, activeHandle, "runner-1/hub-bg", {
    text: "bg failed send",
    attachments: [],
  });
  assert.equal(drafts["runner-1/hub-bg"]?.text, "bg failed send");

  // Existing background draft is preserved on rollback.
  applyRollbackDraft(drafts, activeHandle, "runner-1/hub-bg", {
    text: "should not overwrite",
    attachments: [],
  });
  assert.equal(drafts["runner-1/hub-bg"]?.text, "bg failed send");

  // 4. Edit queued prompt routes to active handle or merges into draftsBySessionRef when unmounted.
  applyEditQueuedDraft(drafts, activeHandle, "runner-1/hub-active", {
    text: "queued follow-up",
    attachments: [sampleAttachment],
    queuedAt: 1,
  });
  assert.equal(calls.at(-1), "edit:queued follow-up:1");

  applyEditQueuedDraft(drafts, null, "runner-1/hub-bg", {
    text: "queued first",
    attachments: [sampleAttachment],
    queuedAt: 2,
  });
  assert.equal(drafts["runner-1/hub-bg"]?.text, "queued first\nbg failed send");
  assert.equal(drafts["runner-1/hub-bg"]?.attachments.length, 1);

  // 5. Clear removes saved draft and clears active handle when session matches.
  applyClearComposerInput(drafts, activeHandle, "runner-1/hub-active");
  assert.equal(drafts["runner-1/hub-active"], undefined);
  assert.equal(calls.at(-1), "clear");

  // 6. writeSessionDraft removes empty entries and matchesComposerDraft checks exact equality.
  writeSessionDraft(drafts, "runner-1/hub-bg", "", []);
  assert.equal(drafts["runner-1/hub-bg"], undefined);
  assert.equal(
    matchesComposerDraft("hello", [sampleAttachment], {
      text: "hello",
      attachments: [sampleAttachment],
    }),
    true,
  );
  assert.equal(
    matchesComposerDraft("hello!", [sampleAttachment], {
      text: "hello",
      attachments: [sampleAttachment],
    }),
    false,
  );
});

test("RemoteConsole and useRemoteComposer stay isolated from keystroke draft state", () => {
  const webRoot = path.resolve(import.meta.dirname, "..");
  const consoleSrc = fs.readFileSync(
    path.join(webRoot, "src/components/RemoteConsole.tsx"),
    "utf8",
  );
  const composerHookSrc = fs.readFileSync(
    path.join(webRoot, "src/components/remote/useRemoteComposer.ts"),
    "utf8",
  );
  const composerSrc = fs.readFileSync(
    path.join(webRoot, "src/components/remote/RemoteComposer.tsx"),
    "utf8",
  );
  const sessionTreeSrc = fs.readFileSync(
    path.join(webRoot, "src/components/remote/RemoteSessionTree.tsx"),
    "utf8",
  );

  // RemoteConsole must not own or wire keystroke state into RemoteComposer.
  assert.ok(!consoleSrc.includes("composer.text"));
  assert.ok(!consoleSrc.includes("composer.setText"));
  assert.ok(!consoleSrc.includes("composer.attachments"));
  assert.ok(!consoleSrc.includes("shouldShowContinueChip"));
  assert.ok(
    consoleSrc.includes("draftsBySessionRef={composer.draftsBySessionRef}"),
  );
  assert.ok(
    consoleSrc.includes("composerHandleRef={composer.composerHandleRef}"),
  );

  // useRemoteComposer must not hold interactive composer state.
  assert.ok(!composerHookSrc.includes("const [text, setText]"));
  assert.ok(!composerHookSrc.includes("const [attachments, setAttachments]"));
  assert.ok(!composerHookSrc.includes("const [attachMenuOpen,"));
  assert.ok(!composerHookSrc.includes("const [effort, setEffort]"));
  assert.ok(!composerHookSrc.includes("const [sessionModel, setSessionModel]"));

  // RemoteComposer must colocate interactive state via useRemoteComposerInput.
  assert.ok(composerSrc.includes("useRemoteComposerInput("));

  // RemoteSessionTree must not regress to sessions.find linear scan.
  assert.ok(!sessionTreeSrc.includes("sessions.find("));
  assert.ok(sessionTreeSrc.includes("sessionsByKey.get("));
});
