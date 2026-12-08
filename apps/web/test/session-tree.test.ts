import assert from "node:assert/strict";
import test from "node:test";

import {
  attentionEntries,
  buildSessionTree,
  flattenDeviceSessions,
  getDeviceLabel,
  getItemActivityMs,
  getProviderInfo,
  groupPendingApprovals,
  groupPendingQuestions,
  isWaitingOnPerson,
  sanitizeSessionTitle,
  workingSessionEntries,
  workspaceLabel,
  workspaceTooltip,
} from "../src/lib/session-tree";

/**
 * The tree is built from the wire shapes the console already holds
 * (`RemoteRunner` / `RemoteSession` / `DiscoveryCandidate`), which are
 * snake_case. These helpers keep the test bodies readable without weakening
 * the production types to accept both spellings.
 */
const active = (
  runnerId: string,
  providerSessionId: string,
  workspacePath: string,
  extra: Partial<{
    online: boolean;
    control_connected: boolean;
    execution_state: string;
    title: string;
    provider: string;
    hub_session_id: string;
  }> = {},
) => ({
  runner_id: runnerId,
  hub_session_id: `hub-${providerSessionId}`,
  provider_session_id: providerSessionId,
  workspace_path: workspacePath,
  online: true,
  control_connected: true,
  execution_state: "idle",
  ...extra,
});

const host = (runnerId: string, online = true) => ({
  runner_id: runnerId,
  online,
  hello: null,
});

const candidate = (
  runnerId: string,
  providerSessionId: string,
  workspacePath: string,
  extra: {
    title?: string;
    provider?: string;
    resumable?: boolean;
  } = {},
) => ({
  runner_id: runnerId,
  provider_session_id: providerSessionId,
  workspace_path: workspacePath,
  ...extra,
});

test("a session is filed under exactly one device, agent and workspace", () => {
  const tree = buildSessionTree({
    discovered: new Map(),
    devices: [host("dev_a", true)],
    activeSessions: [
      active("dev_a", "codex-1", "D:\\Work\\Web", { title: "侧边栏重构" }),
      active("dev_a", "codex-2", "D:\\Work\\Web", { title: "E2E 全绿" }),
    ],
    candidates: [],
    providerFilter: "all",
  });

  assert.equal(tree.length, 1);
  const device = tree[0]!;
  assert.equal(device.totalCount, 2);
  assert.equal(device.workspaces.length, 1, "one agent folder per device");

  const agent = device.workspaces[0]!;
  assert.equal(agent.provider, "codex");
  assert.equal(agent.totalCount, 2);
  assert.equal(agent.workspaces.length, 1, "one workspace folder per agent");

  const workspace = agent.workspaces[0]!;
  assert.equal(workspace.label, "Web", "shows the folder name, not the path");
  assert.equal(workspace.items.length, 2);
  assert.deepEqual(
    workspace.items.map((item) => item.title),
    ["侧边栏重构", "E2E 全绿"],
    "sessions sort by title so the order does not jitter between polls",
  );
});

test("the same agent is one folder per device, not one per session", () => {
  const tree = buildSessionTree({
    discovered: new Map(),
    devices: [host("dev_a", true)],
    activeSessions: [
      active("dev_a", "codex-1", "D:\\Work\\One"),
      active("dev_a", "codex-2", "D:\\Work\\Two"),
    ],
    candidates: [],
    providerFilter: "all",
  });

  const agent = tree[0]!.workspaces[0]!;
  assert.equal(tree[0]!.workspaces.length, 1, "Codex appears once");
  assert.equal(agent.workspaces.length, 2, "with a folder per workspace");
  assert.deepEqual(
    agent.workspaces.map((workspace) => workspace.label),
    ["One", "Two"],
  );
});

test("different agents on one device are separate folders", () => {
  const tree = buildSessionTree({
    discovered: new Map(),
    devices: [host("dev_a", true)],
    activeSessions: [
      active("dev_a", "codex-1", "D:\\Work"),
      active("dev_a", "claude_1", "D:\\Work"),
      active("dev_a", "sess_1", "D:\\Work", { provider: "zcode" }),
    ],
    candidates: [],
    providerFilter: "all",
  });

  assert.deepEqual(
    tree[0]!.workspaces.map((agent) => agent.provider),
    ["codex", "claude", "zcode"],
    "managed engines sort before dynamic plugins",
  );
});

test("a discovered candidate with a live session is not listed twice", () => {
  const tree = buildSessionTree({
    discovered: new Map(),
    devices: [host("dev_a", true)],
    activeSessions: [active("dev_a", "codex-1", "D:\\Work")],
    candidates: [
      candidate("dev_a", "codex-1", "D:\\Work", { title: "同一会话" }),
      candidate("dev_a", "codex-2", "D:\\Work", { title: "另一会话" }),
    ],
    providerFilter: "all",
  });

  const items = tree[0]!.workspaces[0]!.workspaces[0]!.items;
  assert.equal(items.length, 2, "the live session replaces its read-only stub");
  assert.equal(items.filter((item) => item.kind === "active").length, 1);
  assert.equal(items.filter((item) => item.kind === "candidate").length, 1);
});

test("an offline device still appears, and sorts after online ones", () => {
  const tree = buildSessionTree({
    discovered: new Map(),
    devices: [host("dev_offline", false), host("dev_online", true)],
    activeSessions: [],
    candidates: [],
    providerFilter: "all",
  });

  assert.equal(tree.length, 2, "a device with no sessions is still listed");
  assert.equal(tree[0]!.online, true, "online devices sort first");
  assert.equal(tree[1]!.online, false);
});

test("filtering by agent hides the other agent folders", () => {
  const tree = buildSessionTree({
    discovered: new Map(),
    devices: [host("dev_a", true)],
    activeSessions: [
      active("dev_a", "codex-1", "D:\\Work"),
      active("dev_a", "sess_1", "D:\\Work", { provider: "zcode" }),
    ],
    candidates: [],
    providerFilter: "zcode",
  });

  assert.equal(tree[0]!.workspaces.length, 1);
  assert.equal(tree[0]!.workspaces[0]!.provider, "zcode");
  assert.equal(tree[0]!.workspaces[0]!.totalCount, 1);
});

test("provider metadata from discovery wins over the id prefix", () => {
  const tree = buildSessionTree({
    discovered: new Map([["dev_a/antigravity_1", { provider: "claude_code" }]]),
    devices: [host("dev_a", true)],
    activeSessions: [active("dev_a", "antigravity_1", "D:\\Work")],
    candidates: [],
    providerFilter: "all",
  });

  assert.equal(
    tree[0]!.workspaces[0]!.provider,
    "claude",
    "authoritative discovery provider overrides id prefix",
  );
});

test("a session for an unknown device creates that device", () => {
  const tree = buildSessionTree({
    discovered: new Map(),
    devices: [],
    activeSessions: [active("dev_new", "codex-1", "D:\\Work")],
    candidates: [],
    providerFilter: "all",
  });

  assert.equal(tree.length, 1);
  assert.equal(tree[0]!.runnerId, "dev_new");
  assert.equal(tree[0]!.online, false);
});

test("workspace labels read as folder names and keep the full path as a hint", () => {
  assert.equal(workspaceLabel("D:\\Work\\Web"), "Web");
  assert.equal(
    workspaceLabel("ws-claude-space-0123456789abcdef"),
    "claude-space",
  );
  assert.equal(
    workspaceTooltip("\\\\?\\D:\\Work\\Web"),
    "D:\\Work\\Web",
    "the extended-length prefix is not shown to the user",
  );
});

test("device labels show the advertised name and never the device id", () => {
  assert.equal(
    getDeviceLabel("dev_zzz", { device_name: "工作机 (work-pc)" }),
    "工作机 (work-pc)",
  );
  assert.equal(getDeviceLabel("dev_zzz", { device_name: "备用机" }), "备用机");
  assert.equal(
    getDeviceLabel("dev_abcdef123456", null),
    "电脑 · 123456",
    "a device that advertised no name falls back to the id's tail, so two of them stay apart",
  );
});

test("an active item exposes the hub session key the console selects by", () => {
  const tree = buildSessionTree({
    discovered: new Map(),
    devices: [host("dev_a", true)],
    activeSessions: [
      active("dev_a", "sess-1", "D:\\Work", { hub_session_id: "hub-xyz" }),
    ],
    candidates: [],
    providerFilter: "all",
  });

  const item = tree[0]!.workspaces[0]!.workspaces[0]!.items[0]!;
  assert.equal(item.kind, "active");
  // `key` is the Provider's own id (shared with the discovery candidate);
  // `sessionKey` is the Hub's stable id the Web client actually selects.
  // Conflating the two silently breaks selection and the breadcrumb.
  assert.equal(item.key, "dev_a/sess-1");
  assert.equal(
    item.kind === "active" ? item.sessionKey : undefined,
    "dev_a/hub-xyz",
  );
});

test("provider detection covers native engines and dynamic plugins", () => {
  const plugins = [
    { id: "zcode", displayName: "ZCode", sessionPrefix: "sess_" },
    { id: "gemini_cli", displayName: "Gemini CLI", sessionPrefix: "gemini_" },
    { id: "grok_build", displayName: "Grok", sessionPrefix: "grok_" },
  ];
  assert.equal(getProviderInfo("sess_1", undefined, plugins).type, "zcode");
  assert.equal(
    getProviderInfo("gemini_1", undefined, plugins).type,
    "gemini_cli",
  );
  assert.equal(
    getProviderInfo("any", "gemini_cli", plugins).name,
    "Gemini CLI",
  );
  assert.equal(getProviderInfo("claude_1").type, "claude");
  assert.equal(getProviderInfo("antigravity_1").type, "antigravity");
  assert.equal(
    getProviderInfo("any", "deepseek_harness").type,
    "deepseek_harness",
  );
  assert.equal(
    getProviderInfo("grok_1", undefined, plugins).type,
    "grok_build",
  );
  assert.equal(getProviderInfo("any", "my_acp_bot").type, "my_acp_bot");
  assert.equal(getProviderInfo("anything-else").type, "codex");
});

test("session tree items preserve token counts, model and activity timestamps", () => {
  const tree = buildSessionTree({
    discovered: new Map([
      [
        "dev_a/sess-1",
        {
          provider: "zcode",
          model: "gemini-2.5-flash",
          total_tokens: 14200,
          last_activity_at_ms: 1700000000000,
        },
      ],
    ]),
    devices: [host("dev_a", true)],
    activeSessions: [
      active("dev_a", "sess-1", "D:\\Work", { hub_session_id: "hub-1" }),
    ],
    candidates: [
      {
        runner_id: "dev_a",
        provider_session_id: "cand-2",
        workspace_path: "D:\\Work",
        title: "Discovered Session",
        model: "claude-3-7-sonnet",
        total_tokens: 5800,
        last_activity_at_ms: 1700000005000,
      },
    ],
    providerFilter: "all",
  });

  const allItems = tree[0]!.workspaces.flatMap((agent) =>
    agent.workspaces.flatMap((ws) => ws.items),
  );
  const activeItem = allItems.find((i) => i.kind === "active")!;
  assert.equal(activeItem.model, "gemini-2.5-flash");
  assert.equal(activeItem.totalTokens, 14200);
  assert.equal(activeItem.lastActivityAtMs, 1700000000000);

  const candItem = allItems.find((i) => i.kind === "candidate")!;
  assert.equal(candItem.model, "claude-3-7-sonnet");
  assert.equal(candItem.totalTokens, 5800);
  assert.equal(candItem.lastActivityAtMs, 1700000005000);
});

test("untitled sessions fall back to a plain name with no id fragment", () => {
  const tree = buildSessionTree({
    discovered: new Map(),
    devices: [host("dev_a", true)],
    activeSessions: [active("dev_a", "sess_971bd511-xxxx", "D:\\Work")],
    candidates: [candidate("dev_a", "sess_a82fe102-yyyy", "D:\\Work")],
    providerFilter: "all",
  });
  const items = tree[0]!.workspaces[0]!.workspaces[0]!.items;
  assert.equal(items[0]!.title, "新会话");
  assert.equal(items[1]!.title, "新会话");
});

test("getItemActivityMs tiers active connected sessions above candidates regardless of timestamps", () => {
  const activeWithTime = {
    kind: "active" as const,
    key: "dev_a/sess-1",
    runnerId: "dev_a",
    providerSessionId: "sess-1",
    workspaceId: "D:\\Work",
    title: "Active With Time",
    provider: getProviderInfo("sess-1"),
    sessionKey: "dev_a/hub-1",
    session: { online: true, control_connected: true, execution_state: "idle" },
    lastActivityAtMs: 1700000000000,
  };
  const activeWithoutTime = {
    ...activeWithTime,
    providerSessionId: "sess-2",
    title: "Active Without Time",
    lastActivityAtMs: undefined,
  };
  const activeOnlineOnly = {
    ...activeWithTime,
    providerSessionId: "sess-3",
    title: "Active Online Only",
    session: {
      online: true,
      control_connected: false,
      execution_state: "idle",
    },
    lastActivityAtMs: 1700000050000,
  };
  const candidateNewer = {
    kind: "candidate" as const,
    key: "dev_a/cand-1",
    runnerId: "dev_a",
    providerSessionId: "cand-1",
    workspaceId: "D:\\Work",
    title: "Candidate Newer",
    provider: getProviderInfo("cand-1"),
    candidate: { resumable: true },
    lastActivityAtMs: 1700000090000,
  };

  const list = [
    candidateNewer,
    activeWithoutTime,
    activeOnlineOnly,
    activeWithTime,
  ];
  list.sort((a, b) => getItemActivityMs(b) - getItemActivityMs(a));

  assert.deepEqual(
    list.map((i) => i.title),
    [
      "Active With Time",
      "Active Without Time",
      "Active Online Only",
      "Candidate Newer",
    ],
  );
});

test("buildSessionTree sorts workspaces by most recent activity descending", () => {
  const tree = buildSessionTree({
    discovered: new Map([
      ["dev_a/cand-old", { last_activity_at_ms: 1700000001000 }],
      ["dev_a/cand-new", { last_activity_at_ms: 1700000099000 }],
    ]),
    devices: [host("dev_a", true)],
    activeSessions: [],
    candidates: [
      candidate("dev_a", "cand-old", "D:\\Work\\AlphabeticallyFirst", {
        title: "Old Work",
      }),
      candidate("dev_a", "cand-new", "D:\\Work\\AlphabeticallySecond", {
        title: "Recent Work",
      }),
    ],
    providerFilter: "all",
  });

  const workspaces = tree[0]!.workspaces[0]!.workspaces;
  assert.deepEqual(
    workspaces.map((ws) => ws.label),
    ["AlphabeticallySecond", "AlphabeticallyFirst"],
    "more recently active workspace sorts first regardless of alphabetical label",
  );
});

/* ================= 跨机 "要你处理" 收集 ================= */

const treeWithWaiting = () =>
  buildSessionTree({
    discovered: new Map(),
    devices: [
      { runner_id: "dev_a", online: true, hello: { device_name: "工作室" } },
      { runner_id: "dev_b", online: true, hello: { device_name: "笔记本" } },
    ],
    activeSessions: [
      active("dev_a", "claude_a1", "ws-aaaaaaaaaaaaaaa1-0123456789abcdef", {
        execution_state: "awaiting_permission",
        title: "等审批的会话",
      }),
      active("dev_a", "claude_a2", "ws-aaaaaaaaaaaaaaa1-0123456789abcdef", {
        execution_state: "running",
        title: "正在跑",
      }),
      active("dev_b", "claude_b1", "ws-bbbbbbbbbbbbbbb1-0123456789abcdef", {
        execution_state: "awaiting_input",
        title: "等回答的会话",
      }),
      active("dev_b", "claude_b2", "ws-bbbbbbbbbbbbbbb1-0123456789abcdef", {
        execution_state: "idle",
        title: "空闲",
      }),
    ],
    candidates: [],
    providerFilter: "all",
  });

test("attentionEntries lists waiting sessions from every device", () => {
  const entries = attentionEntries(treeWithWaiting());
  // Compared as sets: which device sorts first is `buildSessionTree`'s
  // business, and this test is about *whether* both devices are represented.
  assert.deepEqual(
    new Set(entries.map((e) => e.title)),
    new Set(["等审批的会话", "等回答的会话"]),
  );
  assert.deepEqual(
    new Set(entries.map((e) => e.deviceLabel)),
    new Set(["工作室", "笔记本"]),
  );
});

test("attentionEntries skips sessions that are not waiting on a person", () => {
  const entries = attentionEntries(treeWithWaiting());
  for (const entry of entries) {
    assert.ok(
      isWaitingOnPerson(entry.executionState),
      `${entry.title} should be waiting, was ${entry.executionState}`,
    );
  }
});

test("attentionEntries ignores a session whose Host is not controlling it", () => {
  // The approval strip offers approve/decline inline. A session no Host is
  // driving cannot answer either command, so listing it would offer buttons
  // that always fail.
  const tree = buildSessionTree({
    discovered: new Map(),
    devices: [{ runner_id: "dev_a", online: true, hello: null }],
    activeSessions: [
      active("dev_a", "claude_a1", "ws-aaaaaaaaaaaaaaa1-0123456789abcdef", {
        control_connected: false,
        execution_state: "awaiting_permission",
      }),
    ],
    candidates: [],
    providerFilter: "all",
  });
  assert.deepEqual(attentionEntries(tree), []);
});

test("attentionEntries includes a session the Host reports approvals for", () => {
  // The two sources publish on different clocks: a session can be holding an
  // open approval before its execution_state flips. Taking either signal makes
  // the row appear as soon as either source knows.
  const tree = buildSessionTree({
    discovered: new Map(),
    devices: [{ runner_id: "dev_a", online: true, hello: null }],
    activeSessions: [
      active("dev_a", "claude_a1", "ws-aaaaaaaaaaaaaaa1-0123456789abcdef", {
        execution_state: "running",
        hub_session_id: "hub-a1",
        title: "刚弹审批",
      }),
    ],
    candidates: [],
    providerFilter: "all",
  });
  const pending = new Map<string, unknown[]>([["dev_a/hub-a1", [{}]]]);
  const entries = attentionEntries(tree, pending);
  assert.equal(entries.length, 1);
  assert.equal(entries[0]!.pendingApprovals, 1);
});

test("attentionEntries sorts newest activity first", () => {
  const now = Date.now();
  const tree = buildSessionTree({
    discovered: new Map([
      [
        "dev_a/claude_old",
        { last_activity_at_ms: now - 60 * 60 * 1000, provider: "claude" },
      ],
      ["dev_a/claude_new", { last_activity_at_ms: now, provider: "claude" }],
    ]),
    devices: [{ runner_id: "dev_a", online: true, hello: null }],
    activeSessions: [
      active("dev_a", "claude_old", "ws-aaaaaaaaaaaaaaa1-0123456789abcdef", {
        execution_state: "awaiting_permission",
        title: "一小时前就等你",
      }),
      active("dev_a", "claude_new", "ws-aaaaaaaaaaaaaaa1-0123456789abcdef", {
        execution_state: "awaiting_permission",
        title: "刚刚等你",
      }),
    ],
    candidates: [],
    providerFilter: "all",
  });
  assert.deepEqual(
    attentionEntries(tree).map((e) => e.title),
    ["刚刚等你", "一小时前就等你"],
  );
});

test("attentionEntries splits the session key on the runner boundary", () => {
  // `sessionKey` is `${runnerId}/${hubSessionId}`. Slicing by the runner id's
  // own length keeps a `/` inside either half from cutting the wrong place.
  const tree = buildSessionTree({
    discovered: new Map(),
    devices: [{ runner_id: "dev_a", online: true, hello: null }],
    activeSessions: [
      active("dev_a", "claude_a1", "ws-aaaaaaaaaaaaaaa1-0123456789abcdef", {
        execution_state: "awaiting_input",
        hub_session_id: "hub/with/slashes",
      }),
    ],
    candidates: [],
    providerFilter: "all",
  });
  const entries = attentionEntries(tree);
  assert.equal(entries.length, 1);
  assert.equal(entries[0]!.runnerId, "dev_a");
  assert.equal(entries[0]!.hubSessionId, "hub/with/slashes");
  assert.equal(entries[0]!.sessionKey, "dev_a/hub/with/slashes");
});

test("groupPendingApprovals buckets approvals by runner and session", () => {
  const runners = [
    {
      runner_id: "dev_a",
      hello: {
        pending_approvals: [
          { approval_id: "a1", hub_session_id: "hub-a" },
          { approval_id: "a2", hub_session_id: "hub-a" },
        ],
      },
    },
    {
      runner_id: "dev_b",
      hello: {
        pending_approvals: [{ approval_id: "b1", hub_session_id: "hub-b" }],
      },
    },
    // A device that has published nothing yet must not throw or invent a key.
    { runner_id: "dev_c", hello: null },
  ];
  const grouped = groupPendingApprovals(runners);
  assert.equal(grouped.get("dev_a/hub-a")?.length, 2);
  assert.equal(grouped.get("dev_b/hub-b")?.length, 1);
  assert.equal(grouped.size, 2);
});

test("sanitizeSessionTitle strips XML command tags, markdown links and empty wrappers", () => {
  assert.equal(
    sanitizeSessionTitle(
      "<command-name>/compact</command-name><command-message>compact</command-message><command-args></command-args>",
    ),
    "/compact",
  );
  assert.equal(
    sanitizeSessionTitle(
      "<USER_REQUEST>审查 [README.md](file:///d:/README.md) 的排版</USER_REQUEST>",
    ),
    "审查 README.md 的排版",
  );
  assert.equal(sanitizeSessionTitle("<conversation_history>"), "新会话");
  assert.equal(workspaceLabel("D___ClaudeSpace"), "ClaudeSpace");
  assert.equal(workspaceLabel("C___Users_tanner_Project_agenthub"), "agenthub");
  assert.equal(workspaceLabel("ws-__-4a2f89c011223344"), "本地目录 · 4a2f");
  assert.equal(workspaceLabel("____"), "本地目录");
});
test("buildSessionTree respects active session provider even when discovered map is empty", () => {
  const tree = buildSessionTree({
    discovered: new Map(),
    devices: [
      { runner_id: "dev_a", online: true, hello: { device_name: "xiaotang" } },
    ],
    activeSessions: [
      active("dev_a", "claude_desktop_session_1", "ws-demo-0123456789abcdef", {
        provider: "claude_desktop",
      }),
      active("dev_a", "claude_code_session_1", "ws-demo-0123456789abcdef", {
        provider: "claude_code",
      }),
    ],
    candidates: [],
    providerFilter: "all",
  });

  assert.equal(tree.length, 1);
  const agents = tree[0]!.workspaces.map((a) => ({
    provider: a.provider,
    count: a.totalCount,
  }));
  assert.deepEqual(agents, [
    { provider: "claude", count: 1 },
    { provider: "claude_desktop", count: 1 },
  ]);
});

test("getProviderInfo matches legacy sess_* sessions to zcode via sessionPrefixes", () => {
  const info = getProviderInfo("sess_legacy_99", undefined, [
    {
      id: "zcode",
      displayName: "ZCode",
      sessionPrefix: "zcode_",
      sessionPrefixes: ["zcode_", "sess_"],
    },
  ]);
  assert.equal(info.type, "zcode");
  assert.equal(info.name, "ZCode");
  assert.equal(info.badgeClass, "plugin");
});

test("unfiltered session tree surfaces cross-agent plugin approvals in attentionEntries", () => {
  const plugins = [
    {
      id: "zcode",
      displayName: "ZCode",
      sessionPrefix: "zcode_",
      sessionPrefixes: ["zcode_", "sess_"],
    },
  ];
  const allTree = buildSessionTree({
    discovered: new Map(),
    devices: [
      { runner_id: "dev_a", online: true, hello: { device_name: "主力机" } },
    ],
    activeSessions: [
      active("dev_a", "claude_1", "ws-demo-0123456789abcdef", {
        execution_state: "idle",
        title: "Claude 会话",
      }),
      active("dev_a", "sess_plugin_42", "ws-demo-0123456789abcdef", {
        execution_state: "awaiting_permission",
        title: "插件审批会话",
      }),
    ],
    candidates: [],
    providerFilter: "all",
    plugins,
  });

  const entries = attentionEntries(allTree);
  assert.equal(entries.length, 1);
  assert.equal(entries[0]?.agentLabel, "ZCode");
  assert.equal(entries[0]?.title, "插件审批会话");
});

import {
  buildLaunchSessionOptions,
  buildSessionModelOptions,
  filterDeviceGroups,
} from "../src/components/remote/remote-model-options";

test("buildSessionModelOptions and buildLaunchSessionOptions resolve custom plugins via sessionPrefix", () => {
  const plugins = [
    {
      id: "zcode",
      displayName: "ZCode",
      sessionPrefix: "zcode_",
      sessionPrefixes: ["zcode_", "sess_"],
    },
  ];
  const runner = {
    runner_id: "dev_a",
    online: true,
    revoked: false,
    hello: {
      host_generation: "gen-1",
      workspaces: ["ws-demo"],
      models: {
        data: [],
        agents: {
          zcode: [{ id: "zcode-pro", display_name: "ZCode Pro" }],
        },
      },
      discovery: {
        candidates: [
          {
            provider_session_id: "sess_legacy_7",
            workspace_path: "ws-demo",
            title: "Legacy ZCode",
          },
        ],
      },
    },
  };
  const launchOpts = buildLaunchSessionOptions(runner, "ws-demo", plugins);
  const candidateOpt = launchOpts[1];
  assert.ok(candidateOpt && "tag" in candidateOpt);
  assert.equal(candidateOpt.tag, "ZCode");
  assert.equal(candidateOpt.tagTone, "plugin");

  const session = {
    runner_id: "dev_a",
    online: true,
    binding: {
      hub_session_id: "hub-z",
      provider_session_id: "sess_legacy_7",
      workspace_path: "ws-demo",
      host_generation: "gen-1",
      control_connected: true,
      execution_state: "idle",
      current_turn_id: null,
    },
  };
  const modelOpts = buildSessionModelOptions(
    session,
    [runner],
    new Map(),
    plugins,
  );
  assert.deepEqual(
    modelOpts.map((o) => o.value),
    ["", "zcode-pro"],
  );
});

test("getProviderInfo and buildSessionModelOptions classify ACP and official plugin fallbacks without hydrated plugins", () => {
  assert.equal(getProviderInfo("acp_001").type, "acp");
  assert.equal(getProviderInfo("acp_001").name, "ACP");
  assert.equal(getProviderInfo("gemini_001").type, "gemini_cli");
  assert.equal(getProviderInfo("grok_001").type, "grok_build");
  assert.equal(getProviderInfo("zcode_001").type, "zcode");
  assert.equal(getProviderInfo("any", "gemini").type, "gemini_cli");
  assert.equal(getProviderInfo("any", "grok").type, "grok_build");

  const runner = {
    runner_id: "dev_b",
    online: true,
    revoked: false,
    hello: {
      host_generation: "gen-1",
      workspaces: ["ws-demo"],
      models: {
        data: [],
        agents: {
          gemini_cli: [
            { id: "gemini-2.5-pro", display_name: "Gemini 2.5 Pro" },
          ],
          acp: [{ id: "acp-default", display_name: "ACP Default" }],
        },
      },
    },
  };
  const gemSession = {
    runner_id: "dev_b",
    online: true,
    provider: "gemini",
    binding: {
      hub_session_id: "hub-g",
      provider_session_id: "gemini_123",
      workspace_path: "ws-demo",
      host_generation: "gen-1",
      control_connected: true,
      execution_state: "idle",
      current_turn_id: null,
    },
  };
  assert.deepEqual(
    buildSessionModelOptions(gemSession, [runner], new Map()).map(
      (o) => o.value,
    ),
    ["", "gemini-2.5-pro"],
  );
  const acpSession = {
    ...gemSession,
    provider: "acp",
    binding: {
      ...gemSession.binding,
      hub_session_id: "hub-a",
      provider_session_id: "acp_123",
    },
  };
  assert.deepEqual(
    buildSessionModelOptions(acpSession, [runner], new Map()).map(
      (o) => o.value,
    ),
    ["", "acp-default"],
  );
});

test("flattenDeviceSessions sorts across agents and workspaces newest-first and keeps token breakdown", () => {
  const tree = buildSessionTree({
    discovered: new Map([
      [
        "dev_a/claude_live",
        {
          provider: "claude_code",
          model: "claude-opus-4-6",
          input_tokens: 1200,
          completion_tokens: 300,
          cache_read_tokens: 50000,
          total_tokens: 1500,
          last_activity_at_ms: 1_700_000_000_000,
        },
      ],
    ]),
    devices: [
      { runner_id: "dev_a", online: true, hello: { device_name: "DevA" } },
    ],
    activeSessions: [active("dev_a", "claude_live", "/work/alpha")],
    candidates: [
      {
        runner_id: "dev_a",
        provider_session_id: "codex-older",
        workspace_path: "/work/beta",
        title: "Older Codex",
        provider: "codex",
        input_tokens: 800,
        completion_tokens: 200,
        cache_read_tokens: 9000,
        total_tokens: 1000,
        last_activity_at_ms: 1_700_000_100_000,
      },
      {
        runner_id: "dev_a",
        provider_session_id: "antigravity_newer",
        workspace_path: "/work/gamma",
        title: "Newer Antigravity",
        provider: "antigravity",
        input_tokens: 4000,
        completion_tokens: 1000,
        cache_read_tokens: 80000,
        total_tokens: 5000,
        last_activity_at_ms: 1_700_000_500_000,
      },
    ],
    providerFilter: "all",
  });

  const flat = flattenDeviceSessions(tree[0]);
  assert.deepEqual(
    flat.map((item) => item.providerSessionId),
    ["claude_live", "antigravity_newer", "codex-older"],
  );
  assert.equal(flat[0]?.totalTokens, 1500);
  assert.equal(flat[0]?.cacheReadTokens, 50000);
  assert.equal(flat[1]?.totalTokens, 5000);
  assert.equal(flat[1]?.inputTokens, 4000);
  assert.equal(flat[1]?.completionTokens, 1000);
  assert.equal(flat[1]?.cacheReadTokens, 80000);
});

test("filterDeviceGroups matches model names and full workspace paths and preserves cacheWriteTokens", () => {
  const tree = buildSessionTree({
    discovered: new Map(),
    devices: [
      {
        runner_id: "dev_a",
        online: true,
        hello: { device_name: "DevBox" },
      },
    ],
    activeSessions: [],
    candidates: [
      {
        runner_id: "dev_a",
        provider_session_id: "claude_cw",
        workspace_path: "/srv/deep/payments-service",
        title: "排查结算异常",
        provider: "claude_code",
        model: "claude-opus-4-6",
        input_tokens: 1200,
        cache_write_tokens: 45000,
        completion_tokens: 3800,
        cache_read_tokens: 900000,
        total_tokens: 50000,
        last_activity_at_ms: 1_700_000_200_000,
      },
      {
        runner_id: "dev_a",
        provider_session_id: "codex-search",
        workspace_path: "/srv/other/repo",
        title: "普通任务",
        provider: "codex",
        model: "gpt-6.2-astra",
        total_tokens: 12000,
        last_activity_at_ms: 1_700_000_100_000,
      },
    ],
    providerFilter: "all",
  });

  const byModel = filterDeviceGroups(tree, "gpt-6.2-astra");
  assert.deepEqual(
    flattenDeviceSessions(byModel[0]).map((i) => i.providerSessionId),
    ["codex-search"],
  );

  const byPath = filterDeviceGroups(tree, "deep/payments-service");
  const pathItems = flattenDeviceSessions(byPath[0]);
  assert.deepEqual(
    pathItems.map((i) => i.providerSessionId),
    ["claude_cw"],
  );
  assert.equal(pathItems[0]?.cacheWriteTokens, 45000);
});

test("workingSessionEntries collects active running and desktop_running candidates across online devices", () => {
  const tree = buildSessionTree({
    discovered: new Map(),
    devices: [
      { runner_id: "dev_a", online: true, hello: { device_name: "主工作站" } },
      { runner_id: "dev_b", online: true, hello: { device_name: "笔记本" } },
      { runner_id: "dev_off", online: false, hello: { device_name: "离线机" } },
    ],
    activeSessions: [
      active("dev_a", "codex-run", "D:\\Work\\App", {
        execution_state: "running",
        title: "远程执行中",
      }),
      active("dev_a", "codex-wait", "D:\\Work\\App", {
        execution_state: "awaiting_permission",
        title: "等待审批",
      }),
      active("dev_a", "codex-idle", "D:\\Work\\App", {
        execution_state: "idle",
        title: "空闲任务",
      }),
    ],
    candidates: [
      {
        runner_id: "dev_b",
        provider_session_id: "claude_desk",
        workspace_path: "D:\\Work\\Lab",
        title: "桌面正在跑",
        provider: "claude_code",
        execution_state: "running",
        last_activity_at_ms: 1_700_000_500_000,
      },
      {
        runner_id: "dev_off",
        provider_session_id: "claude_off",
        workspace_path: "D:\\Work\\Lab",
        title: "离线残留",
        provider: "claude_code",
        execution_state: "running",
        last_activity_at_ms: 1_700_000_900_000,
      },
    ],
    providerFilter: "all",
  });

  const attention = attentionEntries(tree);
  const working = workingSessionEntries(tree, attention);
  assert.deepEqual(
    working.map((entry) => [entry.kind, entry.title, entry.deviceLabel]),
    [
      ["running", "远程执行中", "主工作站"],
      ["desktop_running", "桌面正在跑", "笔记本"],
    ],
  );
  // Desktop-running candidate also keeps executionState in the session tree.
  const devBFlat = flattenDeviceSessions(
    tree.find((d) => d.runnerId === "dev_b"),
  );
  assert.equal(devBFlat[0]?.kind, "candidate");
  assert.equal(
    devBFlat[0]?.kind === "candidate"
      ? devBFlat[0].candidate.executionState
      : undefined,
    "running",
  );
});
test("groupPendingQuestions and attentionEntries surface pending questions and normalize executionState", () => {
  const devices = [
    {
      runner_id: "dev_q",
      online: true,
      hello: {
        device_name: "开发机",
        pending_approvals: [
          { approval_id: "ap_1", hub_session_id: "hub_appr" },
        ],
        pending_questions: [
          { question_id: "q_1", hub_session_id: "hub_quest" },
        ],
      },
    },
  ];
  const tree = buildSessionTree({
    discovered: new Map(),
    devices,
    activeSessions: [
      active("dev_q", "codex_q1", "/srv/app", {
        hub_session_id: "hub_quest",
        execution_state: "running",
        title: "等待补充需求",
      }),
      active("dev_q", "codex_a1", "/srv/app", {
        hub_session_id: "hub_appr",
        execution_state: "running",
        title: "等待命令授权",
      }),
    ],
    candidates: [],
    providerFilter: "all",
  });

  const approvalsMap = groupPendingApprovals(devices);
  const questionsMap = groupPendingQuestions(devices);
  const attention = attentionEntries(tree, approvalsMap, questionsMap);
  const byHub = new Map(attention.map((e) => [e.hubSessionId, e]));
  assert.equal(attention.length, 2);
  assert.equal(byHub.get("hub_quest")?.executionState, "awaiting_input");
  assert.equal(byHub.get("hub_quest")?.pendingApprovals, 0);
  assert.equal(byHub.get("hub_appr")?.executionState, "awaiting_permission");
  assert.equal(byHub.get("hub_appr")?.pendingApprovals, 1);
});
