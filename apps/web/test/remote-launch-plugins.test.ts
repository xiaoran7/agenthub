import assert from "node:assert/strict";
import test from "node:test";
import type { AgentPlugin } from "@agent-pulse/contracts";
import type { RemoteRunner } from "@xiaoran7/agenthub-remote-core/fold";
import { resolveAvailableLaunchAgents } from "../src/components/remote/useRemoteLaunch";

function makePlugin(overrides: Partial<AgentPlugin> = {}): AgentPlugin {
  return {
    id: "opencode",
    name: "OpenCode",
    displayName: "OpenCode",
    category: "agent",
    description: "ACP agent plugin",
    version: "1.0.0",
    installed: true,
    enabled: true,
    available: true,
    runtimeStatus: "ready",
    updatedAt: "2026-01-01T00:00:00.000Z",
    capabilities: {
      discover: true,
      launch: true,
      resume: true,
      models: true,
      history: true,
      approvals: false,
    },
    ...overrides,
  };
}

const AGENT_PLUGIN = makePlugin({
  id: "opencode",
  name: "OpenCode",
  displayName: "OpenCode",
  category: "agent",
});

const READ_ONLY_TOOL_PLUGIN = makePlugin({
  id: "ro_tool",
  name: "Read-Only Tool",
  displayName: "Read-Only Tool",
  category: "tool",
  capabilities: {
    discover: true,
    history: true,
    launch: false,
    resume: false,
    models: false,
    approvals: false,
  },
});

const GATEWAY_PLUGIN = makePlugin({
  id: "gw_bridge",
  name: "Gateway Bridge",
  displayName: "Gateway Bridge",
  category: "gateway",
  capabilities: {
    discover: false,
    history: false,
    launch: false,
    resume: false,
    models: false,
    approvals: false,
  },
});

test("resolveAvailableLaunchAgents excludes gateway and non-launchable tool plugins on probed path", () => {
  const runner: RemoteRunner = {
    runner_id: "runner-1",
    online: true,
    revoked: false,
    hello: {
      host_generation: "gen-1",
      workspaces: ["/repo"],
      available_agents: [
        {
          id: "codex",
          label: "Codex",
          kind: "native",
          available: true,
          launchable: true,
        },
        {
          id: "opencode",
          label: "OpenCode",
          kind: "plugin",
          available: true,
          launchable: true,
        },
        {
          id: "ro_tool",
          label: "Read-Only Tool",
          kind: "plugin",
          available: true,
          launchable: false,
        },
        {
          id: "gw_bridge",
          label: "Gateway Bridge",
          kind: "plugin",
          available: true,
          launchable: true,
        },
      ],
    },
  };

  const agents = resolveAvailableLaunchAgents(runner, [
    AGENT_PLUGIN,
    READ_ONLY_TOOL_PLUGIN,
    GATEWAY_PLUGIN,
  ]);
  const ids = agents.map((a) => a.value);
  assert.deepEqual(ids, ["codex", "opencode"]);
});

test("resolveAvailableLaunchAgents excludes gateway and non-launchable tool plugins on fallback path", () => {
  const legacyRunner: RemoteRunner = {
    runner_id: "runner-legacy",
    online: true,
    revoked: false,
    hello: {
      host_generation: "gen-1",
      workspaces: ["/repo"],
    },
  };

  const agents = resolveAvailableLaunchAgents(legacyRunner, [
    AGENT_PLUGIN,
    READ_ONLY_TOOL_PLUGIN,
    GATEWAY_PLUGIN,
  ]);
  const ids = agents.map((a) => a.value);
  assert.ok(ids.includes("codex"));
  assert.ok(ids.includes("claude_code"));
  assert.ok(ids.includes("opencode"));
  assert.ok(!ids.includes("ro_tool"));
  assert.ok(!ids.includes("gw_bridge"));
});

test("resolveAvailableLaunchAgents caps stale launchable probe with disabled plugin state and manifest permissions", () => {
  const disabledPlugin = makePlugin({
    id: "disabled_agent",
    name: "Disabled Agent",
    displayName: "Disabled Agent",
    category: "agent",
    enabled: false,
  });
  const unavailablePlugin = makePlugin({
    id: "offline_agent",
    name: "Offline Agent",
    displayName: "Offline Agent",
    category: "agent",
    available: false,
  });
  const runner: RemoteRunner = {
    runner_id: "runner-stale-probe",
    online: true,
    revoked: false,
    hello: {
      host_generation: "gen-2",
      workspaces: ["/repo"],
      available_agents: [
        {
          id: "codex",
          label: "Codex",
          kind: "native",
          available: true,
          launchable: true,
        },
        {
          id: "opencode",
          label: "OpenCode",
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
          id: "ro_tool",
          label: "Read-Only Tool",
          kind: "plugin",
          available: true,
          launchable: true,
        },
        {
          id: "gw_bridge",
          label: "Gateway Bridge",
          kind: "plugin",
          available: true,
          launchable: true,
        },
      ],
    },
  };

  const agents = resolveAvailableLaunchAgents(runner, [
    AGENT_PLUGIN,
    disabledPlugin,
    unavailablePlugin,
    READ_ONLY_TOOL_PLUGIN,
    GATEWAY_PLUGIN,
  ]);
  assert.deepEqual(
    agents.map((a) => a.value),
    ["codex", "opencode"],
  );
});
