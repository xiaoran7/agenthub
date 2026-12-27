import assert from "node:assert/strict";
import test from "node:test";
import {
  ContractError,
  PLUGIN_CAPABILITY_KEYS,
  PLUGIN_CATEGORIES,
  isValidPluginCapabilities,
  isValidPluginCategory,
  validateRemotePluginsPayload,
  type AgentPlugin,
} from "../src/index.js";

test("contracts plugin category and capability helpers accept valid v1 fixtures", () => {
  assert.deepEqual(PLUGIN_CATEGORIES, ["agent", "gateway", "tool"]);
  assert.deepEqual(PLUGIN_CAPABILITY_KEYS, [
    "discover",
    "launch",
    "resume",
    "models",
    "history",
    "approvals",
  ]);
  assert.equal(isValidPluginCategory("agent"), true);
  assert.equal(isValidPluginCategory("gateway"), true);
  assert.equal(isValidPluginCategory("tool"), true);
  assert.equal(isValidPluginCategory("acp"), false);
  assert.equal(
    isValidPluginCapabilities({ launch: false, models: true }),
    true,
  );
  assert.equal(isValidPluginCapabilities({ launc: false }), false);

  const sample: AgentPlugin[] = [
    {
      id: "legacy_acp",
      name: "Legacy ACP",
      category: "agent",
      description: "",
      version: "1.0.0",
      enabled: true,
      runtimeStatus: "ready",
      updatedAt: "2026-12-26T00:00:00Z",
    },
  ];
  assert.doesNotThrow(() => validateRemotePluginsPayload(sample));

  // Legacy ACP omitting category and capabilities
  assert.doesNotThrow(() =>
    validateRemotePluginsPayload([
      {
        id: "legacy_acp",
        name: "Legacy ACP",
        version: "1.0.0",
      },
    ]),
  );

  // Read-only tool and non-session gateway
  assert.doesNotThrow(() =>
    validateRemotePluginsPayload([
      {
        id: "ccusage",
        name: "CCUsage",
        category: "tool",
        capabilities: {
          discover: false,
          launch: false,
          resume: false,
          models: false,
          history: false,
          approvals: false,
        },
      },
      {
        id: "model_gw",
        name: "Model Gateway",
        category: "gateway",
        capabilities: {
          discover: false,
          launch: false,
          resume: false,
          models: true,
          history: false,
          approvals: false,
        },
      },
    ]),
  );
});

test("validateRemotePluginsPayload rejects invalid categories and unknown or non-boolean capabilities", () => {
  for (const badPayload of [
    [{ id: "bad_cat", category: "acp" }],
    [{ id: "empty_cat", category: "" }],
    [
      {
        id: "unknown_cap",
        category: "tool",
        capabilities: { streaming: true },
      },
    ],
    [{ id: "typo_cap", category: "agent", capabilities: { launc: false } }],
    [{ id: "non_bool_cap", category: "agent", capabilities: { launch: "no" } }],
    [{ id: "array_cap", category: "gateway", capabilities: [] }],
  ]) {
    assert.throws(
      () => validateRemotePluginsPayload(badPayload),
      (err: unknown) =>
        err instanceof ContractError && err.code === "invalid_field",
    );
  }
});
