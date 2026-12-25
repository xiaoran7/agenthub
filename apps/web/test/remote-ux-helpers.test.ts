import assert from "node:assert/strict";
import test from "node:test";

import type { ConversationItem } from "@xiaoran7/agenthub-remote-core/fold";
import type { AttentionEntry, DeviceGroup } from "../src/lib/session-tree";
import {
  buildCommandPaletteItems,
  buildLaunchConnectCommand,
  buildWebTurnDiffRollup,
  formatDeclineFeedbackPrompt,
  shouldShowContinueChip,
  summarizeWebActivitySentence,
} from "../src/lib/remote-ux-helpers";

test("buildLaunchConnectCommand attaches initial_prompt atomically when runner supports it and defaults Codex to workspace-write", () => {
  const { command, fallbackDraftText } = buildLaunchConnectCommand({
    clientCmdId: "cmd-1",
    hubSessionId: "hub-1",
    hostGeneration: "gen-1",
    workspacePath: "/work/repo",
    agentType: "codex",
    nativeId: "",
    isCodexThread: false,
    supportsCodexControl: true,
    supportsConnectInitialPrompt: true,
    sandbox: "workspace-write",
    launchPermissionMode: "acceptEdits",
    model: "gpt-5.3-codex",
    initialPrompt: "修复移动端审批栏体验",
  });

  assert.equal(fallbackDraftText, null);
  assert.equal(command.command.action, "connect");
  if (command.command.action === "connect") {
    assert.equal(command.command.mode, "create");
    assert.equal(command.command.sandbox, "workspace-write");
    assert.equal(command.command.initial_prompt?.text, "修复移动端审批栏体验");
    assert.equal(command.command.initial_prompt?.model, "gpt-5.3-codex");
    assert.equal(
      command.command.initial_prompt?.permission_mode,
      "acceptEdits",
    );
  }
});

test("buildLaunchConnectCommand preserves typed prompt as fallbackDraftText when runner lacks connect_initial_prompt", () => {
  const { command, fallbackDraftText, fallbackDraftAttachments } =
    buildLaunchConnectCommand({
      clientCmdId: "cmd-2",
      hubSessionId: "hub-2",
      hostGeneration: "gen-1",
      workspacePath: "/work/repo",
      agentType: "claude_code",
      nativeId: "",
      isCodexThread: false,
      supportsCodexControl: false,
      supportsConnectInitialPrompt: false,
      sandbox: "workspace-write",
      launchPermissionMode: "default",
      model: "",
      initialPrompt: "帮我检查单测失败原因",
      attachments: [
        {
          name: "error.log",
          media_type: "text/plain",
          data: "boom",
          encoding: "utf8",
        },
      ],
    });

  assert.equal(fallbackDraftText, "帮我检查单测失败原因");
  assert.equal(fallbackDraftAttachments.length, 1);
  if (command.command.action === "connect") {
    assert.equal(command.command.initial_prompt, undefined);
  }
});

test("buildLaunchConnectCommand forwards effort and attachments on atomic create and resume", () => {
  const { command, fallbackDraftText, fallbackDraftAttachments } =
    buildLaunchConnectCommand({
      clientCmdId: "cmd-3",
      hubSessionId: "hub-3",
      hostGeneration: "gen-1",
      workspacePath: "ws-repo-0123456789abcdef",
      agentType: "codex",
      nativeId: "",
      isCodexThread: false,
      supportsCodexControl: true,
      supportsConnectInitialPrompt: true,
      sandbox: "workspace-write",
      launchPermissionMode: "default",
      model: "gpt-5.3-codex",
      effort: "high",
      initialPrompt: "",
      attachments: [
        {
          name: "screen.png",
          media_type: "image/png",
          data: "iVBORw0KGgo=",
          encoding: "base64",
        },
      ],
    });

  assert.equal(fallbackDraftText, null);
  assert.equal(fallbackDraftAttachments.length, 0);
  if (command.command.action === "connect") {
    assert.equal(command.command.initial_prompt?.text, "");
    assert.equal(command.command.initial_prompt?.effort, "high");
    assert.equal(command.command.initial_prompt?.attachments?.length, 1);
  }

  const resumed = buildLaunchConnectCommand({
    clientCmdId: "cmd-4",
    hubSessionId: "hub-4",
    hostGeneration: "gen-1",
    workspacePath: "ws-repo-0123456789abcdef",
    agentType: "claude_code",
    nativeId: "claude_session_123",
    isCodexThread: false,
    supportsCodexControl: false,
    supportsConnectInitialPrompt: true,
    sandbox: "workspace-write",
    launchPermissionMode: "acceptEdits",
    model: "",
    effort: "medium",
    initialPrompt: "继续刚才那一步",
  });
  if (resumed.command.command.action === "connect") {
    assert.equal(resumed.command.command.mode, "resume");
    assert.equal(
      resumed.command.command.initial_prompt?.text,
      "继续刚才那一步",
    );
    assert.equal(resumed.command.command.initial_prompt?.effort, "medium");
  }
});

test("formatDeclineFeedbackPrompt and shouldShowContinueChip handle interrupt and feedback cleanly", () => {
  assert.equal(
    formatDeclineFeedbackPrompt("bash", "不要删 build 目录，只清理 dist"),
    "我拒绝了刚才的 bash 操作，请按以下要求调整：不要删 build 目录，只清理 dist",
  );
  assert.equal(
    shouldShowContinueChip({
      connected: true,
      canTakeControl: false,
      isTurnExecuting: false,
      executionState: "interrupted",
      hasTerminalFailure: false,
      recentlyInterrupted: false,
      draftEmpty: true,
      hasQueuedPrompt: false,
    }),
    true,
  );
  assert.equal(
    shouldShowContinueChip({
      connected: true,
      canTakeControl: false,
      isTurnExecuting: false,
      executionState: "interrupted",
      hasTerminalFailure: false,
      recentlyInterrupted: true,
      draftEmpty: false,
      hasQueuedPrompt: false,
    }),
    false,
  );
});

test("buildWebTurnDiffRollup merges multiple edits to same file across unified diff and apply_patch headers", () => {
  const tools: ConversationItem[] = [
    {
      id: "t1",
      kind: "tool",
      text: "",
      title: "edit",
      description: "--- a/apps/web/src/App.tsx",
      command:
        "--- a/apps/web/src/App.tsx\n+++ b/apps/web/src/App.tsx\n@@ -1,2 +1,3 @@\n-const a = 1;\n+const a = 2;\n+const b = 3;",
    },
    {
      id: "t2",
      kind: "tool",
      text: "",
      title: "apply_patch",
      command:
        "*** Begin Patch\n*** Update File: apps/web/src/App.tsx\n@@\n-return a;\n+return a + b;\n*** End Patch",
    },
    {
      id: "t3",
      kind: "tool",
      text: "",
      title: "read_file",
      command: "apps/web/src/main.tsx",
    },
  ];

  const rollup = buildWebTurnDiffRollup(tools);
  assert.ok(rollup);
  assert.equal(rollup.files.length, 1);
  assert.equal(rollup.files[0]?.path, "apps/web/src/App.tsx");
  assert.equal(rollup.files[0]?.fileName, "App.tsx");
  assert.equal(rollup.files[0]?.editCount, 2);
  assert.equal(rollup.totalAdditions, 3);
  assert.equal(rollup.totalDeletions, 2);

  const sentence = summarizeWebActivitySentence(tools, true);
  assert.equal(sentence, "思考并读取 1 个文件 · 修改 2 处文件");
});

test("buildCommandPaletteItems prioritizes attention then running then recent with deduplication", () => {
  const attention: AttentionEntry[] = [
    {
      sessionKey: "r1/hub-att",
      runnerId: "r1",
      hubSessionId: "hub-att",
      deviceLabel: "MacBook",
      agentLabel: "Codex",
      title: "修复鉴权超时",
      executionState: "waiting_approval",
      pendingApprovals: 2,
      activityMs: 1_700_000_001_000,
    },
  ];
  const devices: DeviceGroup[] = [
    {
      runnerId: "r1",
      label: "MacBook",
      online: true,
      totalCount: 3,
      workspaces: [
        {
          provider: "codex",
          label: "Codex",
          badgeClass: "codex",
          totalCount: 3,
          workspaces: [
            {
              id: "/w/agenthub",
              label: "agenthub",
              items: [
                {
                  kind: "active",
                  key: "r1/p-att",
                  runnerId: "r1",
                  providerSessionId: "p-att",
                  workspaceId: "/w/agenthub",
                  title: "修复鉴权超时",
                  sessionKey: "r1/hub-att",
                  provider: {
                    type: "codex",
                    name: "Codex",
                    badgeClass: "codex",
                  },
                  session: {
                    online: true,
                    control_connected: true,
                    execution_state: "running",
                  },
                },
                {
                  kind: "active",
                  key: "r1/p-run",
                  runnerId: "r1",
                  providerSessionId: "p-run",
                  workspaceId: "/w/agenthub",
                  title: "重构打包脚本",
                  sessionKey: "r1/hub-run",
                  provider: {
                    type: "codex",
                    name: "Codex",
                    badgeClass: "codex",
                  },
                  session: {
                    online: true,
                    control_connected: true,
                    execution_state: "running",
                  },
                },
                {
                  kind: "candidate",
                  key: "r1/p-hist",
                  runnerId: "r1",
                  providerSessionId: "p-hist",
                  workspaceId: "/w/agenthub",
                  title: "昨日排查笔记",
                  lastActivityAtMs: 1_700_000_000_000,
                  provider: {
                    type: "codex",
                    name: "Codex",
                    badgeClass: "codex",
                  },
                  candidate: { resumable: true },
                },
              ],
            },
          ],
        },
      ],
    },
  ];

  const items = buildCommandPaletteItems({
    allDeviceGroups: devices,
    attention,
    selectedSessionKey: "r1/hub-run",
    query: "",
    isMobile: false,
    sidebarCollapsed: false,
    showDeviceLabel: false,
  });

  // Deduplicated: r1/hub-att appears only in attention, not again in running
  const attItems = items.filter((i) => i.sessionKey === "r1/hub-att");
  assert.equal(attItems.length, 1);
  assert.equal(attItems[0]?.section, "attention");
  assert.equal(items[0]?.section, "attention");
  assert.equal(items[1]?.section, "running");
  assert.equal(items[1]?.isCurrent, true);
  assert.equal(items[2]?.section, "recent");
  assert.equal(items[2]?.kind, "candidate");
  assert.ok(items.some((i) => i.actionId === "new_session"));
});
