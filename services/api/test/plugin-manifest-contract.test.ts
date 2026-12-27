import assert from "node:assert/strict";
import test from "node:test";
import {
  normalizePluginItem,
  normalizePluginList,
  parsePluginStateFrame,
} from "../src/remote-plugins.js";
import { RemoteStoreError } from "../src/remote-store-validation.js";

test("normalizePluginItem and parsePluginStateFrame accept legacy ACP defaults, read-only tool, and non-session gateway", () => {
  const legacy = normalizePluginItem(
    {
      id: "legacy_acp",
      name: "Legacy ACP",
      version: "1.0.0",
      installed: true,
      enabled: true,
    },
    "dev_runner_1",
  );
  assert.ok(legacy);
  assert.equal(legacy.category, "agent");
  assert.deepEqual(legacy.capabilities, {
    discover: true,
    launch: true,
    resume: true,
    models: true,
    history: true,
    approvals: false,
  });

  const tool = normalizePluginItem({
    id: "ccusage",
    name: "ccusage",
    category: "tool",
    capabilities: {
      discover: false,
      launch: false,
      resume: false,
      models: false,
      history: false,
      approvals: false,
    },
  });
  assert.ok(tool);
  assert.equal(tool.category, "tool");
  assert.equal(tool.capabilities?.launch, false);
  assert.equal(tool.capabilities?.discover, false);

  const gateway = normalizePluginItem({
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
  });
  assert.ok(gateway);
  assert.equal(gateway.category, "gateway");
  assert.equal(gateway.capabilities?.models, true);
  assert.equal(gateway.capabilities?.launch, false);

  const frame = parsePluginStateFrame(
    {
      type: "plugin_state",
      ok: true,
      plugins: [
        { id: "legacy_acp", name: "Legacy ACP" },
        {
          id: "ccusage",
          name: "ccusage",
          category: "tool",
          capabilities: { launch: false },
        },
        {
          id: "model_gw",
          name: "Model Gateway",
          category: "gateway",
          capabilities: { discover: false, launch: false, models: true },
        },
      ],
    },
    "dev_runner_1",
  );
  assert.equal(frame.plugins.length, 3);
  assert.deepEqual(
    frame.plugins.map((p) => p.category),
    ["agent", "tool", "gateway"],
  );
});

test("normalizePluginItem, normalizePluginList, and parsePluginStateFrame reject invalid categories and unknown or non-boolean capabilities", () => {
  assert.equal(normalizePluginItem({ id: "bad_cat", category: "acp" }), null);
  assert.equal(normalizePluginItem({ id: "empty_cat", category: "" }), null);
  assert.equal(
    normalizePluginItem({
      id: "unknown_cap",
      category: "tool",
      capabilities: { streaming: true },
    }),
    null,
  );
  assert.equal(
    normalizePluginItem({
      id: "typo_cap",
      category: "agent",
      capabilities: { launc: false },
    }),
    null,
  );
  assert.equal(
    normalizePluginItem({
      id: "non_bool_cap",
      category: "gateway",
      capabilities: { models: "yes" },
    }),
    null,
  );

  const filtered = normalizePluginList([
    { id: "bad_cat", category: "acp" },
    { id: "unknown_cap", capabilities: { streaming: true } },
    { id: "valid_tool", category: "tool", capabilities: { launch: false } },
  ]);
  assert.deepEqual(
    filtered.map((p) => p.id),
    ["valid_tool"],
  );

  for (const badPlugin of [
    { id: "bad_cat", category: "acp" },
    { id: "unknown_cap", category: "tool", capabilities: { streaming: true } },
    { id: "non_bool_cap", category: "agent", capabilities: { launch: 1 } },
  ]) {
    assert.throws(
      () =>
        parsePluginStateFrame({
          type: "plugin_state",
          plugins: [badPlugin],
        }),
      (err: unknown) =>
        err instanceof RemoteStoreError && err.code === "invalid_plugin_state",
    );
  }
});
