import assert from "node:assert/strict";
import test from "node:test";

import {
  conversationItems,
  pendingOptimisticPrompts,
  pruneOptimisticPrompts,
  rebaseOptimisticPromptsAfterSeed,
  type OptimisticPrompt,
  type RemoteAttachment,
  type RemoteCommandRecord,
  type RemoteEvent,
  type RemoteRequest,
  type RemoteSession,
  type RemoteSnapshot,
} from "../src/lib/remote";
import {
  buildSendPromptPayload,
  captureNavigationIntent,
  deriveConsoleSessionFlags,
  isIndeterminateCommandError,
  mergeAuthorizedWorkspaceIntoSnapshot,
  parseDirectSessionKey,
  reconcileTimedOutPromptCommand,
  resolveDirectSessionSelection,
  shouldApplyAsyncSessionSwitch,
  validateNewFolderName,
} from "../src/lib/remote-command-helpers";

test("[H-5] buildSendPromptPayload always preserves image and binary attachments without modern model catalog hints", () => {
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

test("[H-6] async launch/resume navigation guard refuses to overwrite selected session after user switches", () => {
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

test("[M-8] optimistic prompt guard keeps unseeded prompts until detail.commands observes client_cmd_id or post-seed growth", () => {
  const now = 1_700_000_000_000;
  const prompt: OptimisticPrompt = {
    id: "cmd-fast-1",
    text: "帮我检查日志",
    createdAt: now,
    neededUserRows: 1,
    createdUnseeded: true,
  };
  const historicalUsers = [
    { kind: "user" },
    { kind: "assistant" },
    { kind: "user" },
    { kind: "user" },
  ];

  assert.equal(
    pendingOptimisticPrompts([prompt], historicalUsers, {
      seeded: false,
      commands: [],
    }).length,
    1,
  );
  assert.equal(
    pruneOptimisticPrompts([prompt], historicalUsers, now + 500, {
      seeded: false,
      commands: [],
    }).visible.length,
    1,
  );

  const matchingCmd: RemoteCommandRecord = {
    command: {
      client_cmd_id: "cmd-fast-1",
      hub_session_id: "hub-1",
      host_generation: "gen-1",
      command: { action: "send_prompt", text: "帮我检查日志" },
    },
    receipt: { status: "accepted", result: { turn: { id: "turn-1" } } },
  };
  // Accepted receipt BEFORE the transcript renders the user message must NOT drop the optimistic bubble
  assert.equal(
    pendingOptimisticPrompts([prompt], historicalUsers, {
      seeded: false,
      commands: [matchingCmd],
    }).length,
    1,
  );
  // Once rendered by appendUnansweredPrompts (`cmd-fast-1`) or item/completed (`user:turn-1`), it settles cleanly
  assert.equal(
    pendingOptimisticPrompts([prompt], historicalUsers, {
      seeded: false,
      commands: [matchingCmd],
      renderedItemIds: new Set(["user:turn-1"]),
    }).length,
    0,
  );
  // Rejected receipt clears the optimistic bubble immediately
  assert.equal(
    pendingOptimisticPrompts([prompt], historicalUsers, {
      seeded: false,
      commands: [
        { ...matchingCmd, receipt: { status: "rejected", code: "busy" } },
      ],
    }).length,
    0,
  );

  const rebased = rebaseOptimisticPromptsAfterSeed([prompt], 3);
  assert.equal(rebased[0]?.neededUserRows, 4);
  assert.equal(rebased[0]?.createdUnseeded, false);
  assert.equal(
    pendingOptimisticPrompts(rebased, historicalUsers, {
      seeded: true,
      commands: [],
    }).length,
    1,
  );
  assert.equal(
    pendingOptimisticPrompts(rebased, [...historicalUsers, { kind: "user" }], {
      seeded: true,
      commands: [],
    }).length,
    0,
  );
});

test("[M-8] reconcileTimedOutPromptCommand detects Gateway-persisted send_prompt on timeout to prevent draft rollback double-send", async () => {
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

test("[M-8] mergeAuthorizedWorkspaceIntoSnapshot and validateNewFolderName support remote_fs directory browser", () => {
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

test("[L-4] mode: create session without history/snapshot (historyIndex === -1) hits incremental transcript fold cache", () => {
  const ev1: RemoteEvent = {
    cursor: 1,
    runner_id: "r1",
    payload: {
      type: "event",
      event: {
        kind: "item/started",
        raw: {
          params: {
            turnId: "turn-1",
            item: { id: "u-1", type: "userMessage", text: "你好" },
          },
        },
      },
    },
  };
  const ev2: RemoteEvent = {
    cursor: 2,
    runner_id: "r1",
    payload: {
      type: "event",
      event: {
        kind: "item/agentMessage/delta",
        raw: {
          params: {
            turnId: "turn-1",
            itemId: "a-1",
            delta: "第一段",
          },
        },
      },
    },
  };
  const ev3: RemoteEvent = {
    cursor: 3,
    runner_id: "r1",
    payload: {
      type: "event",
      event: {
        kind: "item/agentMessage/delta",
        raw: {
          params: {
            turnId: "turn-1",
            itemId: "a-1",
            delta: "第二段",
          },
        },
      },
    },
  };

  const scope = "r1/hub-create-incremental/";
  const firstPass = conversationItems([ev1, ev2], [], scope, "turn-1");
  assert.equal(firstPass.length, 2);
  assert.equal(firstPass[1]?.text, "第一段");

  const secondPass = conversationItems([ev1, ev2, ev3], [], scope, "turn-1");
  assert.equal(secondPass.length, 2);
  assert.equal(secondPass[0], firstPass[0]);
  assert.equal(secondPass[1]?.text, "第一段第二段");
});

test("[L-4] select-session string branch validates runnerId/sessionId format and existence in snapshot", () => {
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
  const staleRunners = [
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

test("conversationItems renders awaiting user prompt from atomic connect.initial_prompt command", () => {
  const cmd: RemoteCommandRecord = {
    command: {
      client_cmd_id: "cmd-atomic-fold-1",
      hub_session_id: "hub-atomic-1",
      host_generation: "gen-1",
      command: {
        action: "connect",
        mode: "create",
        workspace_path: "ws-demo-" + "a".repeat(16),
        agent_type: "antigravity",
        initial_prompt: { text: "atomic first prompt" },
      },
    },
    receipt: null,
  };
  const items = conversationItems([], [cmd]);
  assert.equal(items.length, 1);
  assert.equal(items[0]?.id, "cmd-atomic-fold-1");
  assert.equal(items[0]?.kind, "user");
  assert.equal(items[0]?.text, "atomic first prompt");
});
