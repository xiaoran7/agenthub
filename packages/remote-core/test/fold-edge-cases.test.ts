import assert from "node:assert/strict";
import test from "node:test";
import {
  extractCommandAttachmentImages,
  parseWireMessageImages,
} from "../src/message-images.js";

import {
  conversationItems,
  pendingOptimisticPrompts,
  pruneOptimisticPrompts,
  rebaseOptimisticPromptsAfterSeed,
  type OptimisticPrompt,
  type RemoteCommandRecord,
  type RemoteEvent,
} from "../src/fold.js";
import {
  collectCurrentTurnToolsFromItems,
  resolveLiveActivityLabelFromItems,
} from "../src/live-progress.js";
import { parseDirectSseBatch } from "../src/remote-sse-sync.js";

test("image previews keep file order and stop at the byte budget", () => {
  const files = Array.from({ length: 24 }, (_, index) => ({
    name: `${index}.png`,
    media_type: "image/png",
    encoding: "base64" as const,
    data: "iVBORw0KGgo=",
  }));
  const images = extractCommandAttachmentImages(files);
  assert.deepEqual(images.nonImageLabels, []);
  assert.deepEqual(
    parseWireMessageImages(images.images)?.map((image) => image.name),
    files.map((file) => file.name),
  );
  const large = { ...files[0]!, data: "A".repeat(262_144) };
  assert.equal(parseWireMessageImages(Array(6).fill(large))?.length, 4);
  const original = { ...large, data: "A".repeat(6 * 1024 * 1024) };
  const local = extractCommandAttachmentImages([original, original]);
  assert.equal(local.images?.length, 1);
  assert.equal(local.nonImageLabels.length, 1);
});

test("optimistic prompt guard keeps unseeded prompts until detail.commands observes client_cmd_id or post-seed growth", () => {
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

test("mode: create session without history/snapshot (historyIndex === -1) hits incremental transcript fold cache", () => {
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

test("turn/started synthesizes user prompt from connect.initial_prompt without duplicating pre-folded userMessage", () => {
  const connectCmd: RemoteCommandRecord = {
    command: {
      client_cmd_id: "cmd-A-init",
      hub_session_id: "hub-A",
      host_generation: "gen-1",
      command: {
        action: "connect",
        mode: "create",
        workspace_path: "ws-demo-" + "a".repeat(16),
        initial_prompt: { text: "初始提示词" },
      },
    },
    receipt: { status: "accepted", result: { turn: { id: "turn-A1" } } },
  };
  const turnStarted: RemoteEvent = {
    cursor: 3,
    runner_id: "r1",
    payload: {
      type: "event",
      event: {
        kind: "turn/started",
        raw: { params: { turn: { id: "turn-A1" } } },
      },
    },
  };
  const agentDone: RemoteEvent = {
    cursor: 4,
    runner_id: "r1",
    payload: {
      type: "event",
      event: {
        kind: "item/completed",
        raw: {
          params: {
            turnId: "turn-A1",
            item: { id: "msg-A1", type: "agentMessage", text: "收到" },
          },
        },
      },
    },
  };

  const rendered = conversationItems(
    [turnStarted, agentDone],
    [connectCmd],
    "replay-",
    "turn-A1",
  );
  const users = rendered.filter((item) => item.kind === "user");
  assert.equal(users.length, 1);
  assert.equal(users[0]?.id, "cmd-A-init");
  assert.equal(users[0]?.text, "初始提示词");

  const preFoldedUser: RemoteEvent = {
    cursor: 2,
    runner_id: "r1",
    payload: {
      type: "event",
      event: {
        kind: "item/completed",
        raw: {
          params: {
            turnId: "turn-A1",
            item: {
              id: "user:turn-A1",
              type: "userMessage",
              text: "初始提示词",
            },
          },
        },
      },
    },
  };
  const deduped = conversationItems(
    [preFoldedUser, turnStarted, agentDone],
    [connectCmd],
    "replay-dedup-",
    "turn-A1",
  );
  assert.equal(deduped.filter((item) => item.kind === "user").length, 1);
});

test("history/snapshot indexes canonical IDs in fold.byId so overlapping deltas and tool completions update in place", () => {
  const snapshot: RemoteEvent = {
    cursor: 11,
    runner_id: "r1",
    payload: {
      type: "event",
      event: {
        kind: "history/snapshot",
        raw: {
          params: {
            items: [
              {
                id: "user-A1",
                role: "user",
                kind: "message",
                text: "检查状态",
              },
              {
                id: "msg-A1",
                role: "assistant",
                kind: "message",
                text: "正在处理 ",
              },
              {
                id: "tool-A1",
                role: "assistant",
                kind: "tool",
                label: "命令执行",
                text: "ls -la",
                status: "running",
              },
              { role: "assistant", kind: "message", text: "无 ID 历史条目" },
            ],
          },
        },
      },
    },
  };
  const assistantDelta: RemoteEvent = {
    cursor: 12,
    runner_id: "r1",
    payload: {
      type: "event",
      event: {
        kind: "item/agentMessage/delta",
        raw: {
          params: {
            turnId: "turn-A1",
            itemId: "msg-A1",
            delta: "已完成。",
          },
        },
      },
    },
  };
  const toolCompleted: RemoteEvent = {
    cursor: 13,
    runner_id: "r1",
    payload: {
      type: "event",
      event: {
        kind: "item/completed",
        raw: {
          params: {
            turnId: "turn-A1",
            item: {
              id: "tool-A1",
              type: "commandExecution",
              command: "ls -la",
              aggregatedOutput: "README.md\n",
              status: "completed",
            },
          },
        },
      },
    },
  };
  const assistantCompleted: RemoteEvent = {
    cursor: 14,
    runner_id: "r1",
    payload: {
      type: "event",
      event: {
        kind: "item/completed",
        raw: {
          params: {
            turnId: "turn-A1",
            item: {
              id: "msg-A1",
              type: "agentMessage",
              text: "正在处理 已完成。",
            },
          },
        },
      },
    },
  };

  const scope = "replay-";
  const mid = conversationItems(
    [snapshot, assistantDelta],
    [],
    scope,
    "turn-A1",
  );
  const midAssistant = mid.filter((item) => item.id === "msg-A1");
  assert.equal(midAssistant.length, 1);
  assert.equal(midAssistant[0]?.text, "正在处理 已完成。");

  const final = conversationItems(
    [snapshot, assistantDelta, toolCompleted, assistantCompleted],
    [],
    scope,
    null,
  );
  const finalAssistant = final.filter((item) => item.id === "msg-A1");
  assert.equal(finalAssistant.length, 1);
  assert.equal(finalAssistant[0]?.text, "正在处理 已完成。");

  const finalTools = final.filter((item) => item.kind === "tool");
  assert.equal(finalTools.length, 1);
  assert.equal(finalTools[0]?.id, "tool-A1");
  assert.equal(finalTools[0]?.status, "completed");
  assert.equal(finalTools[0]?.output, "README.md\n");

  // Snapshot entries without upstream IDs still keep scoped synthetic IDs.
  const synthetic = final.find((item) => item.text === "无 ID 历史条目");
  assert.equal(synthetic?.id, "replay-history-3");
});

test("conversationItems clears turnActive after turn/completed even with stale activeTurnId", () => {
  const started: RemoteEvent = {
    cursor: 1,
    runner_id: "r1",
    payload: {
      type: "event",
      event: {
        kind: "turn/started",
        raw: { params: { turn: { id: "turn-1" } } },
      },
    },
  };
  const delta: RemoteEvent = {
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
            delta: "Done.\n<oai-mem",
          },
        },
      },
    },
  };
  const completed: RemoteEvent = {
    cursor: 3,
    runner_id: "r1",
    payload: {
      type: "event",
      event: {
        kind: "turn/completed",
        raw: { params: { turn: { id: "turn-1", status: "completed" } } },
      },
    },
  };

  const scope = "r1/hub-stale-active-turn/";
  // While turn is active, streaming hides partial `<oai-mem` citation prefix.
  const activePass = conversationItems([started, delta], [], scope, "turn-1");
  assert.equal(activePass[0]?.text, "Done.");

  // Once turn/completed arrives incrementally, stale activeTurnId="turn-1" must not keep turnActive=true.
  const completedPass = conversationItems(
    [started, delta, completed],
    [],
    scope,
    "turn-1",
  );
  assert.equal(completedPass[0]?.text, "Done.\n<oai-mem");

  // A genuinely new unseen activeTurnId="turn-2" still activates streaming mode.
  const nextTurnPass = conversationItems(
    [started, delta, completed],
    [],
    scope,
    "turn-2",
  );
  assert.equal(nextTurnPass[0]?.text, "Done.");
});

test("parseDirectSseBatch scopes session_detached reconcile by hub_session_id", () => {
  const eventBatch = parseDirectSseBatch(
    [
      {
        id: "23",
        event: "remote",
        data: JSON.stringify({
          cursor: 23,
          runner_id: "r1",
          payload: {
            type: "event",
            event: { hub_session_id: "hub-1", kind: "session_detached" },
          },
        }),
      },
    ],
    "r1",
    "hub-1",
  );
  assert.equal(eventBatch.relevant, true);
  assert.equal(eventBatch.needsDetailReconcile, true);
  assert.deepEqual(
    eventBatch.events.map((ev) => ev.cursor),
    [23],
  );

  // Matching top-level session_detached triggers detail reconcile without pushing to events.
  const matchedBatch = parseDirectSseBatch(
    [
      {
        id: "24",
        event: "remote",
        data: JSON.stringify({
          cursor: 24,
          runner_id: "r1",
          payload: { type: "session_detached", hub_session_id: "hub-1" },
        }),
      },
    ],
    "r1",
    "hub-1",
  );
  assert.equal(matchedBatch.relevant, true);
  assert.equal(matchedBatch.needsDetailReconcile, true);
  assert.deepEqual(matchedBatch.events, []);

  // Mismatched same-runner top-level session_detached is ignored.
  const mismatchedBatch = parseDirectSseBatch(
    [
      {
        id: "25",
        event: "remote",
        data: JSON.stringify({
          cursor: 25,
          runner_id: "r1",
          payload: { type: "session_detached", hub_session_id: "hub-2" },
        }),
      },
    ],
    "r1",
    "hub-1",
  );
  assert.equal(mismatchedBatch.relevant, false);
  assert.equal(mismatchedBatch.needsDetailReconcile, false);
  assert.deepEqual(mismatchedBatch.events, []);

  // Missing or empty hub_session_id on top-level session_detached is ignored.
  const missingIdBatch = parseDirectSseBatch(
    [
      {
        id: "26",
        event: "remote",
        data: JSON.stringify({
          cursor: 26,
          runner_id: "r1",
          payload: { type: "session_detached" },
        }),
      },
      {
        id: "27",
        event: "remote",
        data: JSON.stringify({
          cursor: 27,
          runner_id: "r1",
          payload: { type: "session_detached", hub_session_id: "" },
        }),
      },
    ],
    "r1",
    "hub-1",
  );
  assert.equal(missingIdBatch.relevant, false);
  assert.equal(missingIdBatch.needsDetailReconcile, false);
  assert.deepEqual(missingIdBatch.events, []);
});

test("active-turn reconnect deduplicates snapshot user prompt and preserves live tool progress", () => {
  const cmd: RemoteCommandRecord = {
    command: {
      client_cmd_id: "cmd-a-init-1",
      hub_session_id: "hub-a",
      host_generation: "gen-1",
      command: { action: "send_prompt", text: "运行测试并检查状态" },
    },
    receipt: { status: "accepted", result: { turn: { id: "turn-a-1" } } },
  };
  const snapshot: RemoteEvent = {
    cursor: 10,
    runner_id: "r1",
    payload: {
      type: "event",
      event: {
        kind: "history/snapshot",
        binding: {
          hub_session_id: "hub-a",
          provider_session_id: "prov-a",
          workspace_path: "/ws/demo",
          host_generation: "gen-1",
          control_connected: true,
          execution_state: "running",
          current_turn_id: "turn-a-1",
        },
        raw: {
          params: {
            items: [
              { role: "user", kind: "message", text: "运行测试并检查状态" },
              {
                role: "assistant",
                kind: "tool",
                label: "命令执行",
                text: "bash -lc 'npm test'\n\n〔结果〕\nrunning...",
                status: "running",
              },
              { role: "assistant", kind: "message", text: "正在执行测试" },
            ],
          },
        },
      },
    },
  };
  const delta1: RemoteEvent = {
    cursor: 11,
    runner_id: "r1",
    payload: {
      type: "event",
      event: {
        kind: "item/agentMessage/delta",
        raw: { params: { itemId: "msg-live-1", delta: "，请稍候" } },
      },
    },
  };
  const delta2: RemoteEvent = {
    cursor: 12,
    runner_id: "r1",
    payload: {
      type: "event",
      event: {
        kind: "item/agentMessage/delta",
        raw: { params: { itemId: "msg-live-1", delta: "。" } },
      },
    },
  };

  const scope = "r1/hub-reconnect-dedup/";
  const pass1 = conversationItems([snapshot, delta1], [cmd], scope, "turn-a-1");
  assert.equal(pass1.filter((item) => item.kind === "user").length, 1);
  const tools1 = collectCurrentTurnToolsFromItems(pass1);
  assert.equal(tools1.length, 1);
  assert.equal(tools1[0]?.status, "running");
  const label1 = resolveLiveActivityLabelFromItems(pass1, null);
  assert.notEqual(label1, "Thinking");

  // Incremental continueFold with another turnId-less delta keeps single user item.
  const pass2 = conversationItems(
    [snapshot, delta1, delta2],
    [cmd],
    scope,
    "turn-a-1",
  );
  assert.equal(pass2.filter((item) => item.kind === "user").length, 1);
  assert.equal(collectCurrentTurnToolsFromItems(pass2).length, 1);
  assert.notEqual(resolveLiveActivityLabelFromItems(pass2, null), "Thinking");
});

test("overlapping turn/started after history/snapshot deduplicates snapshot user prompt", () => {
  const cmd: RemoteCommandRecord = {
    command: {
      client_cmd_id: "cmd-overlap-1",
      hub_session_id: "hub-b",
      host_generation: "gen-1",
      command: { action: "send_prompt", text: "检查构建日志" },
    },
    receipt: { status: "accepted", result: { turn: { id: "turn-b-1" } } },
  };
  const snapshot: RemoteEvent = {
    cursor: 20,
    runner_id: "r1",
    payload: {
      type: "event",
      event: {
        kind: "history/snapshot",
        binding: {
          hub_session_id: "hub-b",
          provider_session_id: "prov-b",
          workspace_path: "/ws/demo",
          host_generation: "gen-1",
          control_connected: true,
          execution_state: "running",
          current_turn_id: "turn-b-1",
        },
        raw: {
          params: {
            items: [{ role: "user", kind: "message", text: "检查构建日志" }],
          },
        },
      },
    },
  };
  const turnStarted: RemoteEvent = {
    cursor: 21,
    runner_id: "r1",
    payload: {
      type: "event",
      event: {
        kind: "turn/started",
        raw: { params: { turn: { id: "turn-b-1" } } },
      },
    },
  };
  const scope = "r1/hub-overlap-turn-started/";
  const beforeStart = conversationItems([snapshot], [cmd], scope, "turn-b-1");
  assert.equal(beforeStart.filter((item) => item.kind === "user").length, 1);
  const afterStart = conversationItems(
    [snapshot, turnStarted],
    [cmd],
    scope,
    "turn-b-1",
  );
  assert.equal(afterStart.filter((item) => item.kind === "user").length, 1);
});

test("idle snapshot and post-turn/completed new turns keep identical user prompt text", () => {
  const newCmd: RemoteCommandRecord = {
    command: {
      client_cmd_id: "cmd-idle-repeat-2",
      hub_session_id: "hub-c",
      host_generation: "gen-1",
      command: { action: "send_prompt", text: "继续" },
    },
    receipt: { status: "accepted", result: { turn: { id: "turn-c-2" } } },
  };
  const idleSnapshot: RemoteEvent = {
    cursor: 30,
    runner_id: "r1",
    payload: {
      type: "event",
      event: {
        kind: "history/snapshot",
        binding: {
          hub_session_id: "hub-c",
          provider_session_id: "prov-c",
          workspace_path: "/ws/demo",
          host_generation: "gen-1",
          control_connected: true,
          execution_state: "idle",
          current_turn_id: null,
        },
        raw: {
          params: {
            items: [
              { role: "user", kind: "message", text: "继续" },
              { role: "assistant", kind: "message", text: "上一轮已完成" },
            ],
          },
        },
      },
    },
  };
  const turnStarted2: RemoteEvent = {
    cursor: 31,
    runner_id: "r1",
    payload: {
      type: "event",
      event: {
        kind: "turn/started",
        raw: { params: { turn: { id: "turn-c-2" } } },
      },
    },
  };

  const scope = "r1/hub-idle-repeat/";
  const awaiting = conversationItems(
    [idleSnapshot],
    [newCmd],
    scope,
    "turn-c-2",
  );
  assert.equal(awaiting.filter((item) => item.kind === "user").length, 2);

  const started = conversationItems(
    [idleSnapshot, turnStarted2],
    [newCmd],
    scope,
    "turn-c-2",
  );
  assert.equal(started.filter((item) => item.kind === "user").length, 2);
});

test("binding-less history/snapshot does not swallow accepted new turn with identical prompt text", () => {
  const newCmd: RemoteCommandRecord = {
    command: {
      client_cmd_id: "cmd-nobinding-t2",
      hub_session_id: "hub-d",
      host_generation: "gen-1",
      command: { action: "send_prompt", text: "again" },
    },
    receipt: { status: "accepted", result: { turn: { id: "t2" } } },
  };
  const bindinglessSnapshot: RemoteEvent = {
    cursor: 40,
    runner_id: "r1",
    payload: {
      type: "event",
      event: {
        kind: "history/snapshot",
        raw: {
          params: {
            items: [
              { role: "user", kind: "message", text: "again" },
              { role: "assistant", kind: "message", text: "finished" },
            ],
          },
        },
      },
    },
  };
  const turnStarted2: RemoteEvent = {
    cursor: 41,
    runner_id: "r1",
    payload: {
      type: "event",
      event: {
        kind: "turn/started",
        raw: { params: { turn: { id: "t2" } } },
      },
    },
  };

  const scope = "r1/hub-nobinding-repeat/";
  const beforeStart = conversationItems(
    [bindinglessSnapshot],
    [newCmd],
    scope,
    "t2",
  );
  assert.deepEqual(
    beforeStart.filter((item) => item.kind === "user").map((item) => item.text),
    ["again", "again"],
  );

  const afterStart = conversationItems(
    [bindinglessSnapshot, turnStarted2],
    [newCmd],
    scope,
    "t2",
  );
  assert.deepEqual(
    afterStart.filter((item) => item.kind === "user").map((item) => item.text),
    ["again", "again"],
  );
});

test("host_lost settles open thinking and all running/background tools while normal turn/completed preserves background tasks", () => {
  const started: RemoteEvent = {
    cursor: 1,
    runner_id: "r1",
    payload: {
      type: "event",
      event: {
        kind: "turn/started",
        raw: { params: { turn: { id: "turn-lost-1" } } },
      },
    },
  };
  const thinkingDelta: RemoteEvent = {
    cursor: 2,
    runner_id: "r1",
    payload: {
      type: "event",
      event: {
        kind: "item/agentMessage/delta",
        raw: {
          params: {
            turnId: "turn-lost-1",
            itemId: "msg-lost-1",
            delta: "<thinking>正在检查远端状态",
          },
        },
      },
    },
  };
  const normalTool: RemoteEvent = {
    cursor: 3,
    runner_id: "r1",
    payload: {
      type: "event",
      event: {
        kind: "item/started",
        raw: {
          params: {
            turnId: "turn-lost-1",
            item: {
              id: "tool-normal-1",
              type: "commandExecution",
              command: "npm test",
            },
          },
        },
      },
    },
  };
  const backgroundTool: RemoteEvent = {
    cursor: 4,
    runner_id: "r1",
    payload: {
      type: "event",
      event: {
        kind: "item/started",
        raw: {
          params: {
            turnId: "turn-lost-1",
            item: {
              id: "tool-bg-1",
              type: "commandExecution",
              command: "npm run dev",
              background: true,
            },
          },
        },
      },
    },
  };
  const hostLost: RemoteEvent = {
    cursor: 5,
    runner_id: "r1",
    payload: {
      type: "host_lost",
    },
  };

  const lostScope = "r1/hub-host-lost/";
  const beforeLost = conversationItems(
    [started, thinkingDelta, normalTool, backgroundTool],
    [],
    lostScope,
    "turn-lost-1",
  );
  assert.equal(
    beforeLost
      .find((item) => item.id === "msg-lost-1")
      ?.text.includes("</thinking>"),
    false,
  );
  assert.equal(
    beforeLost.find((item) => item.id === "tool-normal-1")?.status,
    "running",
  );
  assert.equal(
    beforeLost.find((item) => item.id === "tool-bg-1")?.status,
    "running",
  );

  // Incremental fold with stale activeTurnId still settles thinking and all running tools.
  const afterLost = conversationItems(
    [started, thinkingDelta, normalTool, backgroundTool, hostLost],
    [],
    lostScope,
    "turn-lost-1",
  );
  const settledMsg = afterLost.find((item) => item.id === "msg-lost-1");
  assert.equal(settledMsg?.text, "<thinking>正在检查远端状态</thinking>");
  for (const toolId of ["tool-normal-1", "tool-bg-1"]) {
    const tool = afterLost.find((item) => item.id === toolId);
    assert.equal(tool?.status, "failed");
    assert.equal(tool?.background, false);
    assert.equal(tool?.text, "宿主连接中断，执行已终止");
  }

  // Normal turn/completed closes thinking and settles regular tools while keeping background tasks running.
  const completed: RemoteEvent = {
    cursor: 5,
    runner_id: "r1",
    payload: {
      type: "event",
      event: {
        kind: "turn/completed",
        raw: { params: { turn: { id: "turn-lost-1", status: "completed" } } },
      },
    },
  };
  const afterComplete = conversationItems(
    [started, thinkingDelta, normalTool, backgroundTool, completed],
    [],
    "r1/hub-turn-complete-bg/",
    null,
  );
  assert.equal(
    afterComplete.find((item) => item.id === "msg-lost-1")?.text,
    "<thinking>正在检查远端状态</thinking>",
  );
  assert.equal(
    afterComplete.find((item) => item.id === "tool-normal-1")?.status,
    "completed",
  );
  const preservedBg = afterComplete.find((item) => item.id === "tool-bg-1");
  assert.equal(preservedBg?.status, "running");
  assert.equal(preservedBg?.background, true);
});
