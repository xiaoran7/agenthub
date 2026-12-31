import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import {
  conversationItems,
  pruneOptimisticPrompts,
  rebaseOptimisticPromptsAfterSeed,
  settledConversationItems,
  type OptimisticPrompt,
  type RemoteAttachment,
  type RemoteCommandRecord,
  type RemoteEvent,
  type RemoteRequest,
  type RemoteRunner,
  type RemoteSession,
  type RemoteSnapshot,
} from "@xiaoran7/agenthub-remote-core/fold";
import { RemoteComposer } from "../src/components/remote/RemoteComposer";
import {
  isSessionCounterActive,
  updateSessionCounter,
} from "../src/components/remote/useRemoteCommandDispatch";
import {
  buildSendPromptPayload,
  captureNavigationIntent,
  completeDetachSession,
  computeEffectiveConversationItems,
  deriveConsoleSessionFlags,
  isIndeterminateCommandError,
  mergeAuthorizedWorkspaceIntoSnapshot,
  parseDirectSessionKey,
  reconcileTimedOutPromptCommand,
  resolveDirectSessionSelection,
  shouldApplyAsyncSessionSwitch,
  validateNewFolderName,
} from "../src/lib/remote-command-helpers";

test("buildSendPromptPayload always preserves image and binary attachments without modern model catalog hints", () => {
  const imageAttachment: RemoteAttachment = {
    name: "architecture.png",
    media_type: "image/png",
    data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
    encoding: "base64",
  };
  const textAttachment: RemoteAttachment = {
    name: "notes.md",
    media_type: "text/markdown",
    data: "# Hello",
    encoding: "utf8",
  };

  const built = buildSendPromptPayload({
    rawText: "",
    rawAttachments: [imageAttachment, textAttachment],
  });

  assert.equal(built.promptText, "请查看附件：architecture.png、notes.md");
  assert.equal(built.promptText.includes("[附件 architecture.png"), false);
  assert.deepEqual(built.command.attachments, [
    imageAttachment,
    textAttachment,
  ]);
  assert.equal(built.command.attachments?.[0]?.data, imageAttachment.data);
});

test("async launch/resume navigation guard refuses to overwrite selected session after user switches", () => {
  let selected = "r1/hub-initial";
  let epoch = 1;
  const intent = captureNavigationIntent(selected, epoch);

  assert.equal(shouldApplyAsyncSessionSwitch(intent, selected, epoch), true);

  epoch += 1;
  selected = "r1/hub-user-picked";
  assert.equal(shouldApplyAsyncSessionSwitch(intent, selected, epoch), false);

  selected = "r1/hub-initial";
  assert.equal(shouldApplyAsyncSessionSwitch(intent, selected, epoch), false);
});

test("reconcileTimedOutPromptCommand detects Gateway-persisted send_prompt on timeout to prevent draft rollback double-send", async () => {
  const rejected400 = Object.assign(new Error("invalid_prompt"), {
    name: "RemoteRequestRejected",
  });
  assert.equal(isIndeterminateCommandError(rejected400), false);
  assert.equal(
    isIndeterminateCommandError(new Error("request_aborted")),
    false,
  );
  assert.equal(isIndeterminateCommandError(new Error("request_timeout")), true);
  assert.equal(
    isIndeterminateCommandError(new Error("gateway_unreachable")),
    true,
  );

  const mockRequestAccepted: RemoteRequest = (async (path: string) => {
    assert.equal(path, "/sessions/runner_1/hub_1");
    return {
      binding: null,
      cursor: 12,
      commands: [
        {
          command: {
            client_cmd_id: "cmd-timeout-ok",
            hub_session_id: "hub_1",
            host_generation: "g1",
            command: { action: "send_prompt", text: "deploy" },
          },
          receipt: null,
        },
      ],
    };
  }) as RemoteRequest;

  const acceptedOutcome = await reconcileTimedOutPromptCommand(
    mockRequestAccepted,
    "runner_1",
    "hub_1",
    "cmd-timeout-ok",
  );
  assert.equal(acceptedOutcome.status, "accepted");

  const missingOutcome = await reconcileTimedOutPromptCommand(
    mockRequestAccepted,
    "runner_1",
    "hub_1",
    "cmd-never-arrived",
  );
  assert.equal(missingOutcome.status, "not_found");
});

test("mergeAuthorizedWorkspaceIntoSnapshot and validateNewFolderName support remote_fs directory browser", () => {
  assert.equal(validateNewFolderName("my-project"), null);
  assert.notEqual(validateNewFolderName(""), null);
  assert.notEqual(validateNewFolderName(".."), null);
  assert.notEqual(validateNewFolderName("CON"), null);
  assert.notEqual(validateNewFolderName("bad/name"), null);

  const snap: RemoteSnapshot = {
    cursor: 1,
    runners: [
      {
        runner_id: "r1",
        online: true,
        revoked: false,
        remote_fs: true,
        hello: {
          host_generation: "g1",
          workspaces: ["ws-existing"],
          workspace_labels: { "ws-existing": "/work/existing" },
        },
      },
    ],
    sessions: [],
  };
  const updated = mergeAuthorizedWorkspaceIntoSnapshot(
    snap,
    "r1",
    "ws-new",
    "/work/new-app",
  );
  assert.deepEqual(updated.runners[0]?.hello?.workspaces, [
    "ws-existing",
    "ws-new",
  ]);
  assert.equal(
    updated.runners[0]?.hello?.workspace_labels?.["ws-new"],
    "/work/new-app",
  );
});

test("select-session string branch validates runnerId/sessionId format and existence in snapshot", () => {
  assert.equal(parseDirectSessionKey(""), null);
  assert.equal(parseDirectSessionKey("no-slash"), null);
  assert.equal(parseDirectSessionKey("a/b/c"), null);
  assert.equal(parseDirectSessionKey("r1/bad space"), null);
  assert.equal(parseDirectSessionKey("../hub1"), null);

  const valid = parseDirectSessionKey("dev_01/hub_abc");
  assert.deepEqual(valid, { runnerId: "dev_01", sessionId: "hub_abc" });

  const sessions: RemoteSession[] = [
    {
      runner_id: "dev_01",
      online: true,
      binding: {
        hub_session_id: "hub_abc",
        provider_session_id: "prov_999",
        workspace_path: "ws-1",
        host_generation: "g1",
        control_connected: true,
        execution_state: "idle",
        current_turn_id: null,
      },
    },
  ];

  assert.equal(
    resolveDirectSessionSelection(valid!, sessions),
    "dev_01/hub_abc",
  );
  assert.equal(
    resolveDirectSessionSelection(
      parseDirectSessionKey("dev_01/nonexistent")!,
      sessions,
    ),
    null,
  );
});

test("deriveConsoleSessionFlags unlocks settled binding even when stale candidate reports resumable=false", () => {
  const ws = "ws-demo-" + "a".repeat(16);
  const session: RemoteSession = {
    runner_id: "runner-1",
    online: true,
    binding: {
      hub_session_id: "hub-1",
      provider_session_id: "antigravity_sess_1",
      workspace_path: ws,
      host_generation: "gen-1",
      control_connected: false,
      execution_state: "idle",
      current_turn_id: null,
    },
  };
  const staleRunners: RemoteRunner[] = [
    {
      runner_id: "runner-1",
      online: true,
      revoked: false,
      universal_preview: true,
      hello: {
        host_generation: "gen-1",
        workspaces: [ws],
        discovery: {
          candidates: [
            {
              provider_session_id: "antigravity_sess_1",
              workspace_path: ws,
              title: "stale running",
              resumable: false,
              execution_state: "running",
            },
          ],
        },
      },
    },
  ];
  const flags = deriveConsoleSessionFlags(
    "runner-1/hub-1",
    [session],
    staleRunners,
    [],
    "runner-1",
  );
  assert.equal(flags.isReadOnlyExternal, false);
  assert.equal(flags.canTakeControl, true);

  const runningFlags = deriveConsoleSessionFlags(
    "runner-1/hub-1",
    [
      {
        ...session,
        binding: { ...session.binding, execution_state: "running" },
      },
    ],
    staleRunners,
    [],
    "runner-1",
  );
  assert.equal(runningFlags.isReadOnlyExternal, true);
  assert.equal(runningFlags.canTakeControl, false);
});

test("deriveConsoleSessionFlags lets idle universal_preview sessions take control on send while locking running external sessions", () => {
  const ws = "ws-demo-" + "b".repeat(16);
  const runner: RemoteRunner = {
    runner_id: "r1",
    online: true,
    revoked: false,
    codex_session_control: true,
    universal_preview: true,
    session_release: true,
    hello: {
      host_generation: "gen-1",
      workspaces: [ws],
      discovery: {
        candidates: [
          {
            provider_session_id: "antigravity_idle-1",
            workspace_path: ws,
            title: "idle session",
            resumable: true,
            execution_state: "idle",
          },
          {
            provider_session_id: "antigravity_busy-1",
            workspace_path: ws,
            title: "busy session",
            resumable: false,
            execution_state: "running",
          },
        ],
      },
    },
  };
  const idleSession: RemoteSession = {
    runner_id: "r1",
    online: true,
    binding: {
      hub_session_id: "hub-idle",
      provider_session_id: "antigravity_idle-1",
      workspace_path: ws,
      host_generation: "gen-1",
      control_connected: false,
      execution_state: "idle",
      current_turn_id: null,
    },
  };
  const busySession: RemoteSession = {
    runner_id: "r1",
    online: true,
    binding: {
      hub_session_id: "hub-busy",
      provider_session_id: "antigravity_busy-1",
      workspace_path: ws,
      host_generation: "gen-1",
      control_connected: false,
      execution_state: "running",
      current_turn_id: null,
    },
  };

  const idleFlags = deriveConsoleSessionFlags(
    "r1/hub-idle",
    [idleSession, busySession],
    [runner],
    [],
    "r1",
  );
  assert.equal(idleFlags.isReadOnlyExternal, false);
  assert.equal(idleFlags.canTakeControl, true);

  const busyFlags = deriveConsoleSessionFlags(
    "r1/hub-busy",
    [idleSession, busySession],
    [runner],
    [],
    "r1",
  );
  assert.equal(busyFlags.isReadOnlyExternal, true);
  assert.equal(busyFlags.canTakeControl, false);
});

test("completeDetachSession preserves Session B focus when user switches before Session A detach resolves", async () => {
  let selected = "r1/hub-A";
  let clearCount = 0;
  let refreshCount = 0;
  let resolveDetach!: (ok: boolean) => void;

  const detachPromise = completeDetachSession({
    targetKey: selected,
    submitDetach: () =>
      new Promise<boolean>((resolve) => {
        resolveDetach = resolve;
      }),
    getCurrentSelected: () => selected,
    clearSelection: () => {
      clearCount += 1;
      selected = "";
    },
    refresh: () => {
      refreshCount += 1;
    },
  });

  // User switches to Session B while Session A's detach is still in flight.
  selected = "r1/hub-B";
  resolveDetach(true);

  const ok = await detachPromise;
  assert.equal(ok, true);
  assert.equal(selected, "r1/hub-B");
  assert.equal(clearCount, 0);
  assert.equal(refreshCount, 1);
});

test("completeDetachSession clears selection when user stays on detached session and skips on failure", async () => {
  let selected = "r1/hub-A";
  let clearCount = 0;
  let refreshCount = 0;

  const ok = await completeDetachSession({
    targetKey: selected,
    submitDetach: async () => true,
    getCurrentSelected: () => selected,
    clearSelection: () => {
      clearCount += 1;
      selected = "";
    },
    refresh: () => {
      refreshCount += 1;
    },
  });

  assert.equal(ok, true);
  assert.equal(selected, "");
  assert.equal(clearCount, 1);
  assert.equal(refreshCount, 1);

  selected = "r1/hub-C";
  const failed = await completeDetachSession({
    targetKey: selected,
    submitDetach: async () => false,
    getCurrentSelected: () => selected,
    clearSelection: () => {
      clearCount += 1;
      selected = "";
    },
    refresh: () => {
      refreshCount += 1;
    },
  });

  assert.equal(failed, false);
  assert.equal(selected, "r1/hub-C");
  assert.equal(clearCount, 1);
  assert.equal(refreshCount, 1);
});

test("completeDetachSession skips clearSelection when navigationEpoch advances for concurrent resumeCandidate", async () => {
  let selected = "r1/hub-A";
  let navigationEpoch = 1;
  let clearCount = 0;
  let refreshCount = 0;
  let resolveDetach!: (ok: boolean) => void;

  const selectUserSession = (next: string) => {
    navigationEpoch += 1;
    selected = next;
  };

  const detachPromise = completeDetachSession({
    targetKey: selected,
    navigationEpochAtStart: navigationEpoch,
    submitDetach: () =>
      new Promise<boolean>((resolve) => {
        resolveDetach = resolve;
      }),
    getCurrentSelected: () => selected,
    getCurrentNavigationEpoch: () => navigationEpoch,
    clearSelection: () => {
      clearCount += 1;
      selectUserSession("");
    },
    refresh: () => {
      refreshCount += 1;
    },
  });

  // Concurrent resumeCandidate(B) bumps navigationEpoch while selected is still Session A.
  navigationEpoch += 1;
  const resumeIntent = captureNavigationIntent(selected, navigationEpoch);

  // detach_session(A) resolves before connect(B) finishes.
  resolveDetach(true);
  const ok = await detachPromise;

  assert.equal(ok, true);
  assert.equal(clearCount, 0);
  assert.equal(refreshCount, 1);
  assert.equal(selected, "r1/hub-A");
  assert.equal(navigationEpoch, 2);
  assert.equal(
    shouldApplyAsyncSessionSwitch(resumeIntent, selected, navigationEpoch),
    true,
  );

  // connect(B) resolves and applies selection via selectUserSession.
  selectUserSession("r1/hub-B");
  assert.equal(selected, "r1/hub-B");
  assert.equal(navigationEpoch, 3);
});

test("completeDetachSession clears to Welcome when navigationEpoch is unchanged", async () => {
  let selected = "r1/hub-A";
  let navigationEpoch = 4;
  let clearCount = 0;
  let refreshCount = 0;

  const ok = await completeDetachSession({
    targetKey: selected,
    navigationEpochAtStart: navigationEpoch,
    submitDetach: async () => true,
    getCurrentSelected: () => selected,
    getCurrentNavigationEpoch: () => navigationEpoch,
    clearSelection: () => {
      clearCount += 1;
      navigationEpoch += 1;
      selected = "";
    },
    refresh: () => {
      refreshCount += 1;
    },
  });

  assert.equal(ok, true);
  assert.equal(clearCount, 1);
  assert.equal(refreshCount, 1);
  assert.equal(selected, "");
  assert.equal(navigationEpoch, 5);
});

test("dual-session switch settles connect.initial_prompt on return without snapshot and after GEN2 history/snapshot reconnect", () => {
  const now = 1_700_000_000_000;
  const runner: RemoteRunner = {
    runner_id: "r1",
    online: true,
    revoked: false,
    hello: { host_generation: "gen-2", workspaces: ["/work/demo"] },
  };
  const idleSessionA: RemoteSession = {
    runner_id: "r1",
    online: true,
    binding: {
      hub_session_id: "hub-A",
      provider_session_id: "prov-A",
      workspace_path: "/work/demo",
      host_generation: "gen-2",
      control_connected: true,
      execution_state: "idle",
      current_turn_id: null,
    },
  };
  const connectCmd: RemoteCommandRecord = {
    command: {
      client_cmd_id: "cmd-init-A",
      hub_session_id: "hub-A",
      host_generation: "gen-1",
      command: {
        action: "connect",
        mode: "create",
        agent_type: "codex",
        workspace_path: "/work/demo",
        initial_prompt: { text: "检查构建状态" },
      },
    },
    receipt: { status: "accepted", result: { turn: { id: "turn-A1" } } },
  };
  // RemoteConsole seeds connect.initial_prompt with createdUnseeded: false, neededUserRows: 1.
  const initialOptimistic: OptimisticPrompt[] = [
    {
      id: "cmd-init-A",
      text: "检查构建状态",
      createdAt: now,
      neededUserRows: 1,
      createdUnseeded: false,
    },
  ];

  // Case 1: No history/snapshot (Session A finished in background while viewing Session B).
  const noSnapshotEvents: RemoteEvent[] = [
    {
      cursor: 1,
      runner_id: "r1",
      payload: {
        type: "event",
        event: {
          kind: "item/started",
          raw: {
            params: {
              turnId: "turn-A1",
              item: {
                id: "user:turn-A1",
                type: "userMessage",
                text: "检查构建状态",
              },
            },
          },
        },
      },
    },
    {
      cursor: 2,
      runner_id: "r1",
      payload: {
        type: "event",
        event: {
          kind: "item/agentMessage/delta",
          raw: {
            params: {
              turnId: "turn-A1",
              itemId: "assistant-A1",
              delta: "构建通过。",
            },
          },
        },
      },
    },
    {
      cursor: 3,
      runner_id: "r1",
      payload: {
        type: "event",
        event: {
          kind: "turn/completed",
          raw: { params: { turnId: "turn-A1" } },
        },
      },
    },
  ];

  // Case 2: Runner reconnects with GEN2 and emits history/snapshot (IDs become history-0 / history-1).
  const snapshotEvents: RemoteEvent[] = [
    {
      cursor: 4,
      runner_id: "r1",
      payload: {
        type: "event",
        event: {
          kind: "history/snapshot",
          raw: {
            params: {
              items: [
                { role: "user", kind: "message", text: "检查构建状态" },
                { role: "assistant", kind: "message", text: "构建通过。" },
              ],
            },
          },
        },
      },
    },
  ];

  const verifyReturnPath = (
    events: RemoteEvent[],
    startingOptimistic: OptimisticPrompt[],
  ) => {
    const items = conversationItems(events, [connectCmd], "r1/hub-A");
    const settled = settledConversationItems(
      items,
      events,
      [connectCmd],
      idleSessionA.binding.current_turn_id,
    );
    const renderedItemIds = new Set(items.map((item) => item.id));
    const flags = deriveConsoleSessionFlags(
      "r1/hub-A",
      [idleSessionA],
      [runner],
      [connectCmd],
      "r1",
    );
    const sessionIdle = !flags.baseTurnExecuting;
    const seededRows = settled.filter((i) => i.kind === "user").length;
    const afterRebase = rebaseOptimisticPromptsAfterSeed(
      startingOptimistic,
      seededRows,
      {
        commands: [connectCmd],
        renderedItemIds,
        userItems: settled,
        sessionIdle,
      },
    );
    const { kept: optimisticPrompts } = pruneOptimisticPrompts(
      afterRebase,
      settled,
      now + 5_000,
      {
        seeded: true,
        commands: [connectCmd],
        renderedItemIds,
        sessionIdle,
      },
    );
    const effective = computeEffectiveConversationItems(
      items,
      settled,
      [connectCmd],
      optimisticPrompts,
      true,
      now + 5_000,
      sessionIdle,
    );
    const isTurnExecuting = Boolean(
      flags.session &&
      flags.connected &&
      (flags.baseTurnExecuting || optimisticPrompts.length > 0),
    );
    const canSend =
      flags.connected &&
      !isTurnExecuting &&
      ["idle", "completed", "error", "failed", "interrupted"].includes(
        flags.session?.binding.execution_state ?? "",
      );
    const userMessageCount = effective.filter((i) => i.kind === "user").length;

    assert.equal(optimisticPrompts.length, 0);
    assert.equal(isTurnExecuting, false);
    assert.equal(canSend, true);
    assert.equal(userMessageCount, 1);
  };

  verifyReturnPath(noSnapshotEvents, initialOptimistic);
  verifyReturnPath(snapshotEvents, initialOptimistic);
  // Also verify an unseeded send_prompt that landed before GEN2 history/snapshot settles cleanly.
  verifyReturnPath(snapshotEvents, [
    { ...initialOptimistic[0]!, createdUnseeded: true },
  ]);
});

test("updateSessionCounter tracks per-session counts with zero floor and key cleanup", () => {
  const empty: Record<string, number> = {};
  assert.equal(updateSessionCounter(empty, "r1/hub-A", -1), empty);
  assert.equal(isSessionCounterActive(empty, ""), false);
  assert.equal(isSessionCounterActive(empty, "r1/hub-A"), false);

  let counters = updateSessionCounter(empty, "r1/hub-A", 1);
  assert.deepEqual(counters, { "r1/hub-A": 1 });
  assert.equal(isSessionCounterActive(counters, "r1/hub-A"), true);
  assert.equal(isSessionCounterActive(counters, "r1/hub-B"), false);

  // Overlapping interrupt on Session A increments counter and keeps Session B isolated.
  counters = updateSessionCounter(counters, "r1/hub-A", 1);
  assert.deepEqual(counters, { "r1/hub-A": 2 });
  assert.equal(isSessionCounterActive(counters, "r1/hub-A"), true);
  assert.equal(isSessionCounterActive(counters, "r1/hub-B"), false);

  // First settlement decrements to 1; Session A remains active.
  counters = updateSessionCounter(counters, "r1/hub-A", -1);
  assert.deepEqual(counters, { "r1/hub-A": 1 });
  assert.equal(isSessionCounterActive(counters, "r1/hub-A"), true);

  // Final settlement deletes the zero-count key; extra decrements stay floored at 0.
  counters = updateSessionCounter(counters, "r1/hub-A", -1);
  assert.deepEqual(counters, {});
  assert.equal("r1/hub-A" in counters, false);
  assert.equal(isSessionCounterActive(counters, "r1/hub-A"), false);
  assert.equal(updateSessionCounter(counters, "r1/hub-A", -1), counters);
});

test("per-session submittingInterrupt preserves Session A state across A -> B -> A switches", () => {
  let submittingInterruptBySession: Record<string, number> = {};
  let selected = "r1/hub-A";

  // Start interrupt on Session A.
  submittingInterruptBySession = updateSessionCounter(
    submittingInterruptBySession,
    "r1/hub-A",
    1,
  );
  assert.equal(
    isSessionCounterActive(submittingInterruptBySession, selected),
    true,
  );

  // Switch to Session B while Session A interrupt is in flight: Session B is unaffected.
  selected = "r1/hub-B";
  assert.equal(
    isSessionCounterActive(submittingInterruptBySession, selected),
    false,
  );

  // Switch back to Session A before settlement: Session A still shows in-flight interrupt.
  selected = "r1/hub-A";
  assert.equal(
    isSessionCounterActive(submittingInterruptBySession, selected),
    true,
  );

  // Interrupt settles in finally: Session A clears and deletes key.
  submittingInterruptBySession = updateSessionCounter(
    submittingInterruptBySession,
    "r1/hub-A",
    -1,
  );
  assert.equal(
    isSessionCounterActive(submittingInterruptBySession, selected),
    false,
  );
  assert.deepEqual(submittingInterruptBySession, {});
});

test("RemoteComposer renders enabled Stop when submittingInterrupt is false and disabled Stopping when true", () => {
  const runningSession: RemoteSession = {
    runner_id: "r1",
    online: true,
    binding: {
      hub_session_id: "hub-beta",
      provider_session_id: "codex-beta",
      workspace_path: "/work/beta",
      host_generation: "gen-1",
      control_connected: true,
      execution_state: "running",
      current_turn_id: "turn-beta-1",
    },
  };
  const noop = () => {};
  const baseProps = {
    session: runningSession,
    events: [],
    itemsCount: 1,
    isMobile: false,
    connected: true,
    canTakeControl: false,
    isReadOnlyExternal: false,
    canSend: true,
    busy: false,
    isTurnExecuting: true,
    showContinueChip: false,
    onContinueInterrupted: noop,
    text: "",
    setText: noop,
    attachments: [],
    onRemoveAttachment: noop,
    onSendQueuedNow: noop,
    onEditQueued: noop,
    onCancelQueued: noop,
    textareaRef: { current: null },
    fileInputRef: { current: null },
    attachMenuRef: { current: null },
    attachMenuOpen: false,
    setAttachMenuOpen: noop,
    attachQuickPromptsOpen: false,
    setAttachQuickPromptsOpen: noop,
    permissionMode: "default" as const,
    onPermissionModeChange: noop,
    sessionModel: "",
    sessionModelOptions: [],
    onSessionModelChange: noop,
    effort: "default" as const,
    onEffortChange: noop,
    adjustTextareaHeight: noop,
    onFilesSelected: noop,
    onPasteFromClipboard: noop,
    onInsertCodeSnippet: noop,
    onSendCurrentPrompt: noop,
    onEnqueueCurrentPrompt: noop,
    onInterrupt: noop,
  };

  const idleInterruptHtml = renderToStaticMarkup(
    createElement(RemoteComposer, {
      ...baseProps,
      submittingInterrupt: false,
    }),
  );
  const idleBtnMatch = idleInterruptHtml.match(
    /<button[^>]*class="remote-interrupt-btn"[^>]*>.*?<\/button>/,
  );
  assert.ok(idleBtnMatch, "expected Stop button markup when idle");
  assert.equal(idleBtnMatch[0].includes("disabled"), false);
  assert.ok(idleBtnMatch[0].includes("<span>停止</span>"));

  const activeInterruptHtml = renderToStaticMarkup(
    createElement(RemoteComposer, {
      ...baseProps,
      submittingInterrupt: true,
    }),
  );
  const activeBtnMatch = activeInterruptHtml.match(
    /<button[^>]*class="remote-interrupt-btn"[^>]*>.*?<\/button>/,
  );
  assert.ok(activeBtnMatch, "expected Stop button markup when submitting");
  assert.equal(activeBtnMatch[0].includes("disabled"), true);
  assert.ok(activeBtnMatch[0].includes("<span>停止中…</span>"));
});

test("running seed settles trailing unseeded prompt (with or without tool) and recovers immediately to idle on turn completion", () => {
  const now = 1_700_000_030_000;
  const runner: RemoteRunner = {
    runner_id: "r1",
    online: true,
    revoked: false,
    hello: { host_generation: "gen-1", workspaces: ["/work/demo"] },
  };
  const runningSession: RemoteSession = {
    runner_id: "r1",
    online: true,
    binding: {
      hub_session_id: "hub-run",
      provider_session_id: "prov-run",
      workspace_path: "/work/demo",
      host_generation: "gen-1",
      control_connected: true,
      execution_state: "running",
      current_turn_id: "turn-live-1",
    },
  };
  const idleSession: RemoteSession = {
    ...runningSession,
    binding: {
      ...runningSession.binding,
      execution_state: "idle",
      current_turn_id: null,
    },
  };
  const sendCmd: RemoteCommandRecord = {
    command: {
      client_cmd_id: "cmd-unseeded-run-1",
      hub_session_id: "hub-run",
      host_generation: "gen-1",
      command: { action: "send_prompt", text: "部署预发环境" },
    },
    receipt: { status: "accepted", result: { turn: { id: "turn-live-1" } } },
  };
  const unseededPrompt: OptimisticPrompt = {
    id: "cmd-unseeded-run-1",
    text: "部署预发环境",
    createdAt: now,
    neededUserRows: 1,
    createdUnseeded: true,
  };

  const makeRunningSnapshot = (includeTool: boolean): RemoteEvent[] => [
    {
      cursor: 10,
      runner_id: "r1",
      payload: {
        type: "event",
        event: {
          kind: "history/snapshot",
          raw: {
            params: {
              items: [
                { role: "user", kind: "message", text: "上一轮问题" },
                { role: "assistant", kind: "message", text: "上一轮回答" },
                { role: "user", kind: "message", text: "部署预发环境" },
                ...(includeTool
                  ? [
                      {
                        role: "tool",
                        kind: "tool",
                        name: "bash",
                        text: "npm run build",
                      },
                    ]
                  : []),
              ],
            },
          },
        },
      },
    },
  ];

  for (const includeTool of [false, true]) {
    const runningEvents = makeRunningSnapshot(includeTool);
    const items = conversationItems(runningEvents, [sendCmd], "r1/hub-run");
    const settled = settledConversationItems(
      items,
      runningEvents,
      [sendCmd],
      runningSession.binding.current_turn_id,
    );
    const renderedItemIds = new Set(items.map((item) => item.id));
    const runningFlags = deriveConsoleSessionFlags(
      "r1/hub-run",
      [runningSession],
      [runner],
      [sendCmd],
      "r1",
    );
    assert.equal(runningFlags.baseTurnExecuting, true);
    const runningSessionIdle = !runningFlags.baseTurnExecuting;
    assert.equal(runningSessionIdle, false);

    const seededRows = settled.filter((i) => i.kind === "user").length;
    const afterRebase = rebaseOptimisticPromptsAfterSeed(
      [unseededPrompt],
      seededRows,
      {
        commands: [sendCmd],
        renderedItemIds,
        userItems: settled,
        sessionIdle: runningSessionIdle,
      },
    );
    const { kept: optimisticWhileRunning } = pruneOptimisticPrompts(
      afterRebase,
      settled,
      now + 1_000,
      {
        seeded: true,
        commands: [sendCmd],
        renderedItemIds,
        sessionIdle: runningSessionIdle,
      },
    );
    const effectiveRunning = computeEffectiveConversationItems(
      items,
      settled,
      [sendCmd],
      optimisticWhileRunning,
      true,
      now + 1_000,
      runningSessionIdle,
    );
    assert.equal(afterRebase.length, 0);
    assert.equal(optimisticWhileRunning.length, 0);
    assert.equal(
      effectiveRunning.filter(
        (i) => i.kind === "user" && i.text === "部署预发环境",
      ).length,
      1,
    );

    // Turn completes: assistant reply arrives and session returns to idle immediately.
    const completedEvents: RemoteEvent[] = [
      ...runningEvents,
      {
        cursor: 11,
        runner_id: "r1",
        payload: {
          type: "event",
          event: {
            kind: "item/agentMessage/delta",
            raw: {
              params: {
                turnId: "turn-live-1",
                itemId: "assistant-live-1",
                delta: "预发环境已部署完成。",
              },
            },
          },
        },
      },
      {
        cursor: 12,
        runner_id: "r1",
        payload: {
          type: "event",
          event: {
            kind: "turn/completed",
            raw: { params: { turnId: "turn-live-1" } },
          },
        },
      },
    ];
    const doneItems = conversationItems(
      completedEvents,
      [sendCmd],
      "r1/hub-run",
    );
    const doneSettled = settledConversationItems(
      doneItems,
      completedEvents,
      [sendCmd],
      idleSession.binding.current_turn_id,
    );
    const idleFlags = deriveConsoleSessionFlags(
      "r1/hub-run",
      [idleSession],
      [runner],
      [sendCmd],
      "r1",
    );
    const isTurnExecuting = Boolean(
      idleFlags.session &&
      idleFlags.connected &&
      (idleFlags.baseTurnExecuting || optimisticWhileRunning.length > 0),
    );
    const canSend =
      idleFlags.connected &&
      !isTurnExecuting &&
      ["idle", "completed", "error", "failed", "interrupted"].includes(
        idleFlags.session?.binding.execution_state ?? "",
      );
    const effectiveDone = computeEffectiveConversationItems(
      doneItems,
      doneSettled,
      [sendCmd],
      optimisticWhileRunning,
      true,
      now + 5_000,
      !idleFlags.baseTurnExecuting,
    );

    assert.equal(isTurnExecuting, false);
    assert.equal(canSend, true);
    assert.equal(
      effectiveDone.filter(
        (i) => i.kind === "user" && i.text === "部署预发环境",
      ).length,
      1,
    );
  }
});
