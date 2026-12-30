import assert from "node:assert/strict";
import test from "node:test";
import type { AgentPlugin } from "@agent-pulse/contracts";
import type { RemoteRunner } from "@xiaoran7/agenthub-remote-core/fold";
import { resolveAvailableLaunchAgents } from "../src/components/remote/useRemoteLaunch";

const LEGACY_AGENT_PLUGIN: AgentPlugin = {
  id: "legacy_acp",
  name: "Legacy ACP",
  displayName: "Legacy ACP Agent",
  category: "agent",
  description: "Legacy ACP coding agent",
  version: "1.0.0",
  installed: true,
  enabled: true,
  runtimeStatus: "ready",
  available: true,
  capabilities: {
    discover: true,
    launch: true,
    resume: true,
    models: true,
    history: true,
    approvals: false,
  },
  updatedAt: "2026-01-01T00:00:00Z",
};

const READONLY_TOOL_PLUGIN: AgentPlugin = {
  id: "readonly_tool",
  name: "Read-Only Tool",
  category: "tool",
  description: "Read-only session viewer",
  version: "1.0.0",
  installed: true,
  enabled: true,
  runtimeStatus: "ready",
  available: true,
  capabilities: {
    discover: true,
    launch: false,
    resume: false,
    models: false,
    history: true,
    approvals: false,
  },
  updatedAt: "2026-01-01T00:00:00Z",
};

const GATEWAY_PLUGIN: AgentPlugin = {
  id: "feishu_gateway",
  name: "Feishu Gateway",
  category: "gateway",
  description: "Non-session IM gateway",
  version: "1.0.0",
  installed: true,
  enabled: true,
  runtimeStatus: "ready",
  available: true,
  capabilities: {
    discover: false,
    launch: false,
    resume: false,
    models: false,
    history: false,
    approvals: false,
  },
  updatedAt: "2026-01-01T00:00:00Z",
};

const LEGACY_GATEWAY_WITHOUT_CAPS: AgentPlugin = {
  id: "legacy_gateway",
  name: "Legacy Gateway",
  category: "gateway",
  description: "Non-session IM gateway without capabilities field",
  version: "1.0.0",
  installed: true,
  enabled: true,
  runtimeStatus: "ready",
  available: true,
  updatedAt: "2026-01-01T00:00:00Z",
};

function makeRunner(
  availableAgents?: NonNullable<RemoteRunner["hello"]>["available_agents"],
): RemoteRunner {
  return {
    runner_id: "runner-1",
    online: true,
    revoked: false,
    hello: {
      runner_id: "runner-1",
      host_generation: "gen-1",
      workspaces: ["/work"],
      available_agents: availableAgents,
    },
  } as RemoteRunner;
}

test("resolveAvailableLaunchAgents excludes gateway and non-launchable tool plugins in probed path", () => {
  const plugins = [
    LEGACY_AGENT_PLUGIN,
    READONLY_TOOL_PLUGIN,
    GATEWAY_PLUGIN,
    LEGACY_GATEWAY_WITHOUT_CAPS,
  ];
  const runner = makeRunner([
    {
      id: "codex",
      label: "Codex",
      kind: "native",
      available: true,
      launchable: true,
    },
    {
      id: "legacy_acp",
      label: "Legacy ACP Agent",
      kind: "plugin",
      available: true,
      launchable: true,
    },
    {
      id: "readonly_tool",
      label: "Read-Only Tool",
      kind: "plugin",
      available: true,
      launchable: false,
    },
    // Defense-in-depth: even if an older Runner reports a gateway plugin as launchable,
    // Web excludes it based on plugin category.
    {
      id: "feishu_gateway",
      label: "Feishu Gateway",
      kind: "plugin",
      available: true,
      launchable: true,
    },
  ]);

  const values = resolveAvailableLaunchAgents(runner, plugins).map(
    (item) => item.value,
  );
  assert.deepEqual(values, ["codex", "legacy_acp"]);
});

test("resolveAvailableLaunchAgents excludes gateway and read-only tool plugins in fallback path", () => {
  const plugins = [
    LEGACY_AGENT_PLUGIN,
    READONLY_TOOL_PLUGIN,
    GATEWAY_PLUGIN,
    LEGACY_GATEWAY_WITHOUT_CAPS,
  ];
  const runner = makeRunner(undefined);

  const values = resolveAvailableLaunchAgents(runner, plugins).map(
    (item) => item.value,
  );
  assert.ok(values.includes("codex"));
  assert.ok(values.includes("claude_code"));
  assert.ok(values.includes("legacy_acp"));
  assert.ok(!values.includes("readonly_tool"));
  assert.ok(!values.includes("feishu_gateway"));
  assert.ok(!values.includes("legacy_gateway"));
});

test("resolveAvailableLaunchAgents overrides stale launchable probe with current-machine plugin manifest", () => {
  const disabledAgent: AgentPlugin = {
    ...LEGACY_AGENT_PLUGIN,
    id: "disabled_agent",
    name: "Disabled Agent",
    displayName: "Disabled Agent",
    enabled: false,
    runtimeStatus: "disabled",
  };
  const unavailableAgent: AgentPlugin = {
    ...LEGACY_AGENT_PLUGIN,
    id: "offline_agent",
    name: "Offline Agent",
    displayName: "Offline Agent",
    available: false,
  };
  const otherRunnerDisabledLegacy: AgentPlugin = {
    ...LEGACY_AGENT_PLUGIN,
    enabled: false,
    runtimeStatus: "disabled",
    runner: "runner-2",
  };
  const currentRunnerEnabledLegacy: AgentPlugin = {
    ...LEGACY_AGENT_PLUGIN,
    runner: "runner-1",
  };
  const currentRunnerReadonly: AgentPlugin = {
    ...READONLY_TOOL_PLUGIN,
    runner: "runner-1",
  };

  const runner = makeRunner([
    {
      id: "codex",
      label: "Codex",
      kind: "native",
      available: true,
      launchable: true,
    },
    {
      id: "legacy_acp",
      label: "Legacy ACP Agent",
      kind: "plugin",
      available: true,
      launchable: true,
    },
    // Stale probe still reports readonly tool, unavailable agent, and disabled agent as launchable
    {
      id: "readonly_tool",
      label: "Read-Only Tool",
      kind: "plugin",
      available: true,
      launchable: true,
    },
    {
      id: "disabled_agent",
      label: "Disabled Agent",
      kind: "plugin",
      available: true,
      launchable: true,
    },
    {
      id: "offline_agent",
      label: "Offline Agent",
      kind: "plugin",
      available: true,
      launchable: true,
    },
    {
      id: "feishu_gateway",
      label: "Feishu Gateway",
      kind: "plugin",
      available: true,
      launchable: true,
    },
  ]);

  const values = resolveAvailableLaunchAgents(runner, [
    otherRunnerDisabledLegacy,
    currentRunnerEnabledLegacy,
    currentRunnerReadonly,
    disabledAgent,
    unavailableAgent,
    GATEWAY_PLUGIN,
  ]).map((item) => item.value);

  assert.deepEqual(values, ["codex", "legacy_acp"]);
});

const TOOL_WITHOUT_CAPS: AgentPlugin = {
  id: "magpie_tool",
  name: "Magpie Tool",
  category: "tool",
  description: "Tool plugin without capabilities field",
  version: "1.0.0",
  installed: true,
  enabled: true,
  runtimeStatus: "ready",
  available: true,
  updatedAt: "2026-01-01T00:00:00Z",
};

const TOOL_WITH_LAUNCH_TRUE: AgentPlugin = {
  id: "synth_tool_launch",
  name: "Synth Tool Launch",
  category: "tool",
  description: "Tool plugin with stale capabilities.launch=true",
  version: "1.0.0",
  installed: true,
  enabled: true,
  runtimeStatus: "ready",
  available: true,
  capabilities: {
    discover: false,
    launch: true,
    resume: false,
    models: false,
    history: false,
    approvals: false,
  },
  updatedAt: "2026-01-01T00:00:00Z",
};

const LEGACY_ACP_CATEGORY_AGENT = {
  ...LEGACY_AGENT_PLUGIN,
  id: "legacy_acp_cat",
  name: "Legacy ACP Cat",
  displayName: "Legacy ACP Cat",
  category: "acp",
} as unknown as AgentPlugin;

const OMITTED_CATEGORY_AGENT = {
  id: "omitted_cat_agent",
  name: "Omitted Category Agent",
  displayName: "Omitted Category Agent",
  description: "Legacy agent plugin without category",
  version: "1.0.0",
  installed: true,
  enabled: true,
  runtimeStatus: "ready",
  available: true,
  updatedAt: "2026-01-01T00:00:00Z",
} as unknown as AgentPlugin;

const NON_LAUNCHABLE_AGENT: AgentPlugin = {
  ...LEGACY_AGENT_PLUGIN,
  id: "readonly_agent",
  name: "Read-Only Agent",
  displayName: "Read-Only Agent",
  capabilities: {
    discover: true,
    launch: false,
    resume: false,
    models: false,
    history: true,
    approvals: false,
  },
};

test("resolveAvailableLaunchAgents excludes tool plugins regardless of capabilities and plugin: prefix in probed path", () => {
  const plugins = [
    LEGACY_AGENT_PLUGIN,
    LEGACY_ACP_CATEGORY_AGENT,
    OMITTED_CATEGORY_AGENT,
    NON_LAUNCHABLE_AGENT,
    TOOL_WITHOUT_CAPS,
    TOOL_WITH_LAUNCH_TRUE,
    GATEWAY_PLUGIN,
    LEGACY_GATEWAY_WITHOUT_CAPS,
  ];
  const runner = makeRunner([
    {
      id: "codex",
      label: "Codex",
      kind: "native",
      available: true,
      launchable: true,
    },
    {
      id: "legacy_acp",
      label: "Legacy ACP Agent",
      kind: "plugin",
      available: true,
      launchable: true,
    },
    {
      id: "legacy_acp_cat",
      label: "Legacy ACP Cat",
      kind: "plugin",
      available: true,
      launchable: true,
    },
    {
      id: "omitted_cat_agent",
      label: "Omitted Category Agent",
      kind: "plugin",
      available: true,
      launchable: true,
    },
    {
      id: "readonly_agent",
      label: "Read-Only Agent",
      kind: "plugin",
      available: true,
      launchable: true,
    },
    {
      id: "magpie_tool",
      label: "Magpie Tool",
      kind: "plugin",
      available: true,
      launchable: true,
    },
    {
      id: "plugin:magpie_tool",
      label: "Magpie Tool Prefixed",
      kind: "plugin",
      available: true,
      launchable: true,
    },
    {
      id: "synth_tool_launch",
      label: "Synth Tool Launch",
      kind: "plugin",
      available: true,
      launchable: true,
    },
    {
      id: "plugin:synth_tool_launch",
      label: "Synth Tool Launch Prefixed",
      kind: "plugin",
      available: true,
      launchable: true,
    },
    {
      id: "plugin:legacy_gateway",
      label: "Legacy Gateway Prefixed",
      kind: "plugin",
      available: true,
      launchable: true,
    },
  ]);

  const values = resolveAvailableLaunchAgents(runner, plugins).map(
    (item) => item.value,
  );
  assert.deepEqual(values, [
    "codex",
    "legacy_acp",
    "legacy_acp_cat",
    "omitted_cat_agent",
  ]);
});

test("resolveAvailableLaunchAgents excludes tool plugins regardless of capabilities in fallback path while retaining legacy agents", () => {
  const plugins = [
    LEGACY_AGENT_PLUGIN,
    LEGACY_ACP_CATEGORY_AGENT,
    OMITTED_CATEGORY_AGENT,
    NON_LAUNCHABLE_AGENT,
    TOOL_WITHOUT_CAPS,
    TOOL_WITH_LAUNCH_TRUE,
    READONLY_TOOL_PLUGIN,
    GATEWAY_PLUGIN,
    LEGACY_GATEWAY_WITHOUT_CAPS,
  ];
  const runner = makeRunner(undefined);

  const values = resolveAvailableLaunchAgents(runner, plugins).map(
    (item) => item.value,
  );
  assert.ok(values.includes("codex"));
  assert.ok(values.includes("claude_code"));
  assert.ok(values.includes("legacy_acp"));
  assert.ok(values.includes("legacy_acp_cat"));
  assert.ok(values.includes("omitted_cat_agent"));
  assert.ok(!values.includes("readonly_agent"));
  assert.ok(!values.includes("magpie_tool"));
  assert.ok(!values.includes("synth_tool_launch"));
  assert.ok(!values.includes("readonly_tool"));
  assert.ok(!values.includes("feishu_gateway"));
  assert.ok(!values.includes("legacy_gateway"));
});
