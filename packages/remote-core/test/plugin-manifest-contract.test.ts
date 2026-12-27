import assert from "node:assert/strict";
import test from "node:test";
import {
  ACP_EXTENSION_METHODS,
  PLUGIN_CAPABILITY_KEYS,
  PLUGIN_CATEGORIES,
  isValidPluginCapabilities,
  isValidPluginCapabilityKey,
  isValidPluginCategory,
  validateAcpPluginManifest,
  validatePluginCapabilities,
  type AcpPluginManifest,
} from "../src/index.js";

test("plugin category and capability constants and helpers enforce closed v1 contract", () => {
  assert.deepEqual(PLUGIN_CATEGORIES, ["agent", "gateway", "tool"]);
  assert.deepEqual(PLUGIN_CAPABILITY_KEYS, [
    "discover",
    "launch",
    "resume",
    "models",
    "history",
    "approvals",
  ]);
  assert.equal(ACP_EXTENSION_METHODS.includes("agenthub/probe"), true);

  for (const category of PLUGIN_CATEGORIES) {
    assert.equal(isValidPluginCategory(category), true);
  }
  for (const invalid of ["acp", "", "AGENT", "plugin", null, undefined, 42]) {
    assert.equal(isValidPluginCategory(invalid), false);
  }

  for (const key of PLUGIN_CAPABILITY_KEYS) {
    assert.equal(isValidPluginCapabilityKey(key), true);
  }
  assert.equal(isValidPluginCapabilityKey("streaming"), false);
  assert.equal(isValidPluginCapabilityKey("launc"), false);

  assert.equal(isValidPluginCapabilities({}), true);
  assert.equal(
    isValidPluginCapabilities({ launch: false, discover: true }),
    true,
  );
  assert.deepEqual(validatePluginCapabilities({ streaming: true }), [
    'capabilities contains unknown key "streaming"',
  ]);
  assert.deepEqual(validatePluginCapabilities({ launc: false }), [
    'capabilities contains unknown key "launc"',
  ]);
  assert.deepEqual(validatePluginCapabilities({ launch: "no" }), [
    "capabilities.launch must be a boolean",
  ]);
  assert.deepEqual(validatePluginCapabilities([]), [
    "capabilities must be a JSON object",
  ]);
});

test("validateAcpPluginManifest accepts legacy ACP, read-only tool, and non-session gateway fixtures", () => {
  const legacyAcp: AcpPluginManifest = {
    schema_version: 1,
    id: "legacy_acp",
    name: "Legacy ACP",
    version: "1.0.0",
    runtime: {
      protocol: "acp",
      command: "node",
      args: ["adapter.mjs"],
    },
  };
  assert.deepEqual(validateAcpPluginManifest(legacyAcp), {
    ok: true,
    errors: [],
  });

  const readOnlyTool: AcpPluginManifest = {
    schema_version: 1,
    id: "ccusage",
    name: "ccusage",
    display_name: "CCUsage",
    version: "1.0.0",
    category: "tool",
    min_runner_version: "2.8.80",
    aliases: ["usage_tool"],
    capabilities: {
      discover: false,
      launch: false,
      resume: false,
      models: false,
      history: false,
      approvals: false,
    },
    runtime: {
      protocol: "acp",
      command: "node",
      args: ["adapter.mjs"],
    },
  };
  assert.deepEqual(validateAcpPluginManifest(readOnlyTool), {
    ok: true,
    errors: [],
  });

  const nonSessionGateway: AcpPluginManifest = {
    schema_version: 1,
    id: "model_gw",
    name: "Model Gateway",
    display_name: "Model Gateway",
    version: "1.0.0",
    category: "gateway",
    session_prefixes: ["mgw_"],
    capabilities: {
      discover: false,
      launch: false,
      resume: false,
      models: true,
      history: false,
      approvals: false,
    },
    runtime: {
      protocol: "acp",
      command: "node",
      args: ["gateway.mjs"],
    },
  };
  assert.deepEqual(validateAcpPluginManifest(nonSessionGateway), {
    ok: true,
    errors: [],
  });
});

test("validateAcpPluginManifest rejects invalid categories, unknown or non-boolean capabilities, and malformed optional v1 fields", () => {
  const base = {
    schema_version: 1,
    id: "demo_plugin",
    name: "Demo Plugin",
    version: "1.0.0",
    runtime: {
      protocol: "acp",
      command: "node",
      args: ["adapter.mjs"],
    },
  };

  const badCategory = validateAcpPluginManifest({
    ...base,
    category: "acp",
  });
  assert.equal(badCategory.ok, false);
  assert.equal(
    badCategory.errors.some((e) => e.includes("category")),
    true,
  );

  const unknownCap = validateAcpPluginManifest({
    ...base,
    category: "tool",
    capabilities: { launch: false, streaming: true },
  });
  assert.equal(unknownCap.ok, false);
  assert.equal(
    unknownCap.errors.some((e) => e.includes("streaming")),
    true,
  );

  const nonBoolCap = validateAcpPluginManifest({
    ...base,
    category: "agent",
    capabilities: { launch: "false" },
  });
  assert.equal(nonBoolCap.ok, false);
  assert.equal(
    nonBoolCap.errors.some((e) => e.includes("capabilities.launch")),
    true,
  );

  const badOptional = validateAcpPluginManifest({
    ...base,
    display_name: "   ",
    min_runner_version: "",
    session_prefixes: ["ok_", ""],
    aliases: [123],
  });
  assert.equal(badOptional.ok, false);
  assert.equal(badOptional.errors.length, 4);
});
