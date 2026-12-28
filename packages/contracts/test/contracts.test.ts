import assert from "node:assert/strict";
import { createPrivateKey, sign } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";

import {
  ContractError,
  coreAgentTypes,
  deviceIdForPublicKey,
  isValidAgentType,
  parseAuthSyncBatch,
  parseDeviceHeartbeat,
  parseDeviceRegistration,
  parseRemoteBinding,
  parseRemoteCommand,
  parseRemotePendingApproval,
  parseRemoteReady,
  parseSyncBatch,
  unsignedAuthSyncBatchJson,
  unsignedDeviceHeartbeatJson,
  validateRemotePluginsPayload,
  verifyAuthSyncBatch,
  verifySyncBatch,
  type AuthSyncBatch,
  type DeviceHeartbeat,
} from "../src/index.js";

const fixture = JSON.parse(
  await readFile(
    new URL("../fixtures/sync-batch-v1.json", import.meta.url),
    "utf8",
  ),
) as unknown;

const fixturePrivateKey = createPrivateKey({
  key: Buffer.concat([
    Buffer.from("302e020100300506032b657004220420", "hex"),
    Buffer.from(
      "000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f",
      "hex",
    ),
  ]),
  format: "der",
  type: "pkcs8",
});

function signedRegistration(bindingCode: string): Record<string, unknown> {
  const batch = parseSyncBatch(fixture);
  const registration = {
    binding_code: bindingCode,
    device_id: batch.device_id,
    public_key: batch.public_key,
  };
  return {
    ...registration,
    signature: sign(
      null,
      Buffer.from(JSON.stringify(registration), "utf8"),
      fixturePrivateKey,
    ).toString("hex"),
  };
}

function signedHeartbeat(): DeviceHeartbeat {
  const batch = parseSyncBatch(fixture);
  const heartbeat: DeviceHeartbeat = {
    protocol_version: 1,
    device_id: batch.device_id,
    public_key: batch.public_key,
    sent_at: "2026-07-25T00:00:01.000Z",
    signature: "",
  };
  heartbeat.signature = sign(
    null,
    Buffer.from(unsignedDeviceHeartbeatJson(heartbeat), "utf8"),
    fixturePrivateKey,
  ).toString("hex");
  return heartbeat;
}

test("remote workspaces accept only daemon-issued identifiers", () => {
  const workspace = "ws-project-0123456789abcdef";
  const command = {
    client_cmd_id: "command-one",
    hub_session_id: "hub-one",
    host_generation: "generation-one",
    command: { action: "connect", mode: "create", workspace_path: workspace },
  };
  const binding = {
    hub_session_id: "hub-one",
    provider_session_id: "native-one",
    workspace_path: workspace,
    host_generation: "generation-one",
    control_connected: true,
    execution_state: "idle",
    current_turn_id: null,
  };
  assert.deepEqual(parseRemoteCommand(command), command);
  assert.deepEqual(parseRemoteBinding(binding), binding);
  for (const unsafe of [
    { ...command, host_generation: null },
    {
      ...command,
      command: { ...command.command, workspace_path: "D:/private" },
    },
    { ...binding, workspace_path: "/home/alice/private" },
    { ...binding, provider_response: { token: "secret" } },
  ]) {
    assert.throws(
      () =>
        "command" in unsafe
          ? parseRemoteCommand(unsafe)
          : parseRemoteBinding(unsafe),
      (error: unknown) =>
        error instanceof ContractError && error.code === "invalid_field",
    );
  }
});

test("remote pending approvals expose only opaque actionable descriptors", () => {
  const approval = {
    approval_id: `approval-${"a".repeat(64)}`,
    hub_session_id: "hub-one",
    host_generation: "generation-one",
    turn_id: "turn-one",
    can_approve: true,
    can_decline: false,
    diff: "@@ -1 +1 @@\n-old\n+new",
  };
  assert.deepEqual(parseRemotePendingApproval(approval), approval);
  for (const unsafe of [
    { ...approval, request_id: 7 },
    { ...approval, raw: { command: "secret" } },
    { ...approval, command: "secret" },
    { ...approval, secret_token: "secret" },
    { ...approval, approval_id: "approval-provider-request" },
    { ...approval, can_approve: "true" },
    { ...approval, diff: "x".repeat(65537) },
  ]) {
    assert.throws(
      () => parseRemotePendingApproval(unsafe),
      (error: unknown) =>
        error instanceof ContractError && error.code === "invalid_field",
    );
  }
});

test("version 1 cross-language vector validates", () => {
  const batch = parseSyncBatch(fixture);
  verifySyncBatch(batch);
  assert.equal(deviceIdForPublicKey(batch.public_key), batch.device_id);
});

test("device heartbeats validate signatures and reject tampering", () => {
  const batch = parseSyncBatch(fixture);
  const heartbeat: DeviceHeartbeat = {
    protocol_version: 1,
    device_id: batch.device_id,
    public_key: batch.public_key,
    sent_at: "2026-07-25T00:00:01.000Z",
    signature: "",
  };
  heartbeat.signature = sign(
    null,
    Buffer.from(unsignedDeviceHeartbeatJson(heartbeat), "utf8"),
    fixturePrivateKey,
  ).toString("hex");
  assert.deepEqual(parseDeviceHeartbeat(heartbeat), heartbeat);

  const tampered = { ...heartbeat, sent_at: "2026-07-25T00:00:02.000Z" };
  assert.throws(
    () => parseDeviceHeartbeat(tampered),
    (error: unknown) =>
      error instanceof ContractError && error.code === "invalid_signature",
  );
  assert.throws(
    () => parseDeviceHeartbeat({ ...heartbeat, extra: true }),
    (error: unknown) =>
      error instanceof ContractError && error.code === "unknown_field",
  );
});

test("redacted auth sync batch validates and rejects token fields", () => {
  const batch: AuthSyncBatch = {
    protocol_version: 1,
    device_id: parseSyncBatch(fixture).device_id,
    public_key: parseSyncBatch(fixture).public_key,
    checked_at: "2026-07-25T00:00:00Z",
    snapshots: [
      {
        provider: "codex",
        state: "authenticated",
        source: "app_server",
        checked_at: "2026-07-25T00:00:00Z",
        account_hint: "a***e@example.com",
        plan_type: "plus",
        auth_mode: "chatgpt",
        access_token_present: true,
        refresh_token_present: true,
        quota: {
          state: "available",
          source: "app_server",
          refreshed_at: "2026-07-25T00:00:00Z",
          windows: [
            {
              name: "primary",
              used_percent: 25,
              window_duration_minutes: 300,
              resets_at: "2026-07-25T05:00:00Z",
            },
          ],
          available_reset_credits: 2,
        },
      },
    ],
    signature: "",
  };
  batch.signature = sign(
    null,
    Buffer.from(unsignedAuthSyncBatchJson(batch), "utf8"),
    fixturePrivateKey,
  ).toString("hex");
  assert.deepEqual(parseAuthSyncBatch(batch), batch);
  verifyAuthSyncBatch(batch);

  const withToken = structuredClone(batch) as unknown as Record<
    string,
    unknown
  >;
  const snapshots = withToken.snapshots as Array<Record<string, unknown>>;
  snapshots[0]!.access_token = "must-never-sync";
  assert.throws(
    () => parseAuthSyncBatch(withToken),
    (error: unknown) =>
      error instanceof ContractError && error.code === "unknown_field",
  );
});

test("auth sync batches reject duplicate providers", () => {
  const batch = {
    protocol_version: 1,
    device_id: parseSyncBatch(fixture).device_id,
    public_key: parseSyncBatch(fixture).public_key,
    checked_at: "2026-07-25T00:00:00Z",
    snapshots: [
      {
        provider: "codex",
        state: "unknown",
        source: "unknown",
        checked_at: "2026-07-25T00:00:00Z",
        access_token_present: false,
        refresh_token_present: false,
      },
      {
        provider: "codex",
        state: "unknown",
        source: "unknown",
        checked_at: "2026-07-25T00:00:00Z",
        access_token_present: false,
        refresh_token_present: false,
      },
    ],
    signature: "0".repeat(128),
  };
  assert.throws(
    () => parseAuthSyncBatch(batch),
    (error: unknown) =>
      error instanceof ContractError &&
      error.code === "duplicate_auth_provider",
  );
});

test("unknown nested fields are rejected", () => {
  const value = structuredClone(fixture) as {
    events: Array<{ payload: Record<string, unknown> }>;
  };
  const firstEvent = value.events[0];
  assert.ok(firstEvent);
  firstEvent.payload.prompt = "must never be accepted";

  assert.throws(
    () => parseSyncBatch(value),
    (error: unknown) =>
      error instanceof ContractError && error.code === "unknown_field",
  );
});

test("tampering is detected after structural validation", () => {
  const value = structuredClone(fixture) as {
    events: Array<{ payload: { state: { raw_status: string } } }>;
  };
  const firstEvent = value.events[0];
  assert.ok(firstEvent);
  firstEvent.payload.state.raw_status = "tampered";
  const batch = parseSyncBatch(value);

  assert.throws(
    () => verifySyncBatch(batch),
    (error: unknown) =>
      error instanceof ContractError && error.code === "invalid_signature",
  );
});

test("uppercase UUIDs are rejected to keep replay idempotent", () => {
  const value = structuredClone(fixture) as {
    events: Array<{ event_id: string }>;
  };
  const firstEvent = value.events[0];
  assert.ok(firstEvent);
  firstEvent.event_id = firstEvent.event_id.toUpperCase();

  assert.throws(
    () => parseSyncBatch(value),
    (error: unknown) =>
      error instanceof ContractError && error.code === "invalid_field",
  );
});

test("lone surrogate strings are rejected", () => {
  const value = structuredClone(fixture) as {
    events: Array<{ payload: { state: { raw_status: string } } }>;
  };
  const firstEvent = value.events[0];
  assert.ok(firstEvent);
  firstEvent.payload.state.raw_status = "\ud800";

  assert.throws(
    () => parseSyncBatch(value),
    (error: unknown) =>
      error instanceof ContractError && error.code === "invalid_field",
  );
});

test("empty raw_status_detail objects are rejected", () => {
  const value = structuredClone(fixture) as {
    events: Array<{
      payload: { state: { raw_status_detail?: Record<string, string> } };
    }>;
  };
  const firstEvent = value.events[0];
  assert.ok(firstEvent);
  firstEvent.payload.state.raw_status_detail = {};

  assert.throws(
    () => parseSyncBatch(value),
    (error: unknown) =>
      error instanceof ContractError && error.code === "invalid_field",
  );
});

test("raw_status_detail keys outside the snake_case charset are rejected", () => {
  const value = structuredClone(fixture) as {
    events: Array<{
      payload: { state: { raw_status_detail?: Record<string, string> } };
    }>;
  };
  const firstEvent = value.events[0];
  assert.ok(firstEvent);
  firstEvent.payload.state.raw_status_detail = { Method: "shell" };

  assert.throws(
    () => parseSyncBatch(value),
    (error: unknown) =>
      error instanceof ContractError && error.code === "invalid_field",
  );
});

test("device registration binds the ID to the public key", () => {
  const batch = parseSyncBatch(fixture);
  assert.throws(
    () =>
      parseDeviceRegistration({
        binding_code: "code",
        device_id: `dev_${"0".repeat(32)}`,
        public_key: batch.public_key,
        signature: "0".repeat(128),
      }),
    (error: unknown) =>
      error instanceof ContractError && error.code === "device_id_mismatch",
  );
});

test("device registration requires proof of private key possession", () => {
  const registration = signedRegistration("code");
  assert.equal(
    parseDeviceRegistration(registration).device_id,
    parseSyncBatch(fixture).device_id,
  );

  assert.throws(
    () => parseDeviceRegistration({ ...registration, binding_code: "other" }),
    (error: unknown) =>
      error instanceof ContractError && error.code === "invalid_signature",
  );
});

test("device registration and heartbeat accept optional device_name", () => {
  const registration = signedRegistration("code");
  const parsed = parseDeviceRegistration({
    ...registration,
    device_name: "xiaotang",
  });
  assert.equal(parsed.device_name, "xiaotang");

  const heartbeat = signedHeartbeat();
  const parsedHeartbeat = parseDeviceHeartbeat({
    ...heartbeat,
    device_name: "xiaotang",
  });
  assert.equal(parsedHeartbeat.device_name, "xiaotang");
});

test("steer is scoped to a turn and cannot reconfigure the running session", () => {
  const command = {
    client_cmd_id: "command-one",
    hub_session_id: "hub-one",
    host_generation: "generation-one",
    command: { action: "send_prompt", text: "hello", expected_turn_id: "turn" },
  };
  assert.deepEqual(parseRemoteCommand(command), command);
  for (const patch of [
    { expected_turn_id: "" },
    { acquire_control: true },
    { permission_mode: "bypassPermissions" },
    { model: "other" },
    { effort: "high" },
  ]) {
    assert.throws(() =>
      parseRemoteCommand({
        ...command,
        command: { ...command.command, ...patch },
      }),
    );
  }
});

test("remote send_prompt accepts a bounded per-turn reasoning effort", () => {
  const command = {
    client_cmd_id: "command-one",
    hub_session_id: "hub-one",
    host_generation: "generation-one",
    command: { action: "send_prompt", text: "hello", effort: "high" },
  };
  assert.deepEqual(parseRemoteCommand(command), command);
  // Omitting effort keeps the thread's own setting.
  assert.deepEqual(
    parseRemoteCommand({
      ...command,
      command: { action: "send_prompt", text: "hello" },
    }),
    { ...command, command: { action: "send_prompt", text: "hello" } },
  );
  for (const unsafe of [
    { ...command, command: { ...command.command, effort: 5 } },
    { ...command, command: { ...command.command, effort: "" } },
    { ...command, command: { ...command.command, effort: "x".repeat(65) } },
  ]) {
    assert.throws(
      () => parseRemoteCommand(unsafe),
      (error: unknown) =>
        error instanceof ContractError && error.code === "invalid_field",
    );
  }
});

test("the ready frame accepts a named device and rejects anything outside the contract", () => {
  const workspace = "ws-project-0123456789abcdef";
  const ready = {
    type: "ready",
    provider: "codex_app_server",
    host_generation: "generation-one",
    device_name: "书房主机",
    workspaces: [workspace],
    sessions: [
      {
        hub_session_id: "hub-one",
        provider_session_id: "native-one",
        workspace_path: workspace,
        host_generation: "generation-one",
        control_connected: true,
        execution_state: "idle",
        current_turn_id: null,
      },
    ],
    pending_approvals: [],
    pending_questions: [],
    plugins: [{ id: "zcode", name: "ZCode", installed: true, enabled: true }],
    attach_running: false,
  };
  assert.deepEqual(parseRemoteReady(ready), ready);
  for (const unsafe of [
    // An unexpected key would let a Runner smuggle data past the contract.
    { ...ready, private_path: "D:/private" },
    // A blank label would render as an empty device name in the console.
    { ...ready, device_name: "   " },
    { ...ready, device_name: 42 },
    // A physical path is not a workspace identifier.
    { ...ready, workspaces: ["D:/private"] },
    { ...ready, workspaces: [workspace, workspace] },
    // A session from another generation cannot be projected.
    {
      ...ready,
      sessions: [
        {
          ...ready.sessions[0],
          host_generation: "generation-two",
        },
      ],
    },
  ]) {
    assert.throws(
      () => parseRemoteReady(unsafe),
      (error: unknown) =>
        error instanceof ContractError && error.code === "invalid_field",
    );
  }
});

test("send_prompt accepts per-turn model override and validated attachments", () => {
  const cmd = {
    client_cmd_id: "cmd-attach-1",
    hub_session_id: "hub-one",
    host_generation: "generation-one",
    command: {
      action: "send_prompt" as const,
      text: "请结合附件分析",
      effort: "high",
      model: "claude-opus-4-6",
      permission_mode: "acceptEdits" as const,
      attachments: [
        {
          name: "schedule.png",
          media_type: "image/png",
          data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
          encoding: "base64" as const,
        },
      ],
    },
  };
  assert.deepEqual(parseRemoteCommand(cmd), cmd);
  const images = Array(24).fill(cmd.command.attachments[0]);
  const batch = { ...cmd, command: { ...cmd.command, attachments: images } };
  assert.deepEqual(parseRemoteCommand(batch), batch);
  const large = { ...images[0], data: "A".repeat(5 * 1024 * 1024) };
  assert.throws(() =>
    parseRemoteCommand({
      ...cmd,
      command: { ...cmd.command, attachments: [large, large] },
    }),
  );
  assert.throws(
    () =>
      parseRemoteCommand({
        ...cmd,
        command: { ...cmd.command, permission_mode: "root-everything" },
      }),
    (error: unknown) =>
      error instanceof ContractError && error.code === "invalid_field",
  );
});

test("core agent types keep five native slots while plugin slugs remain extensible", () => {
  assert.deepEqual(coreAgentTypes, [
    "antigravity",
    "codex",
    "claude_desktop",
    "claude_code",
    "deepseek_harness",
  ]);
  assert.equal(isValidAgentType("zcode"), true);
  assert.equal(isValidAgentType("my-acp-bot_2"), true);
  assert.equal(isValidAgentType("BadSlug"), false);
  assert.equal(isValidAgentType("a"), false);
});

test("Codex preview and control handoff preserve explicit command intent", () => {
  const envelope = {
    client_cmd_id: "request",
    hub_session_id: "session",
    host_generation: "generation",
  };
  const workspace = "ws-repo-0000000000000000";
  for (const mode of ["preview", "take_control"]) {
    const command = {
      ...envelope,
      command: {
        action: "connect",
        mode,
        provider_session_id: "01a10000-1111-4222-8333-555555555555",
        workspace_path: workspace,
      },
    };
    assert.deepEqual(parseRemoteCommand(command), command);
  }
  const send = {
    action: "send_prompt",
    text: "continue",
    acquire_control: true,
  };
  assert.deepEqual(
    parseRemoteCommand({ ...envelope, command: send }).command,
    send,
  );
  assert.throws(
    () =>
      parseRemoteCommand({
        ...envelope,
        command: { ...send, acquire_control: "true" },
      }),
    ContractError,
  );
  const release = { action: "release_control" };
  assert.deepEqual(
    parseRemoteCommand({ ...envelope, command: release }).command,
    release,
  );
  const detach = { action: "detach_session" };
  assert.deepEqual(
    parseRemoteCommand({ ...envelope, command: detach }).command,
    detach,
  );
  assert.throws(
    () =>
      parseRemoteCommand({
        ...envelope,
        command: { ...detach, extra: true },
      }),
    ContractError,
  );
  assert.equal(
    parseRemoteBinding({
      hub_session_id: "session",
      provider_session_id: "native",
      workspace_path: workspace,
      host_generation: "generation",
      control_connected: false,
      current_turn_id: null,
      execution_state: "releasing_control",
    }).execution_state,
    "releasing_control",
  );
});

test("timestamps reject nonexistent calendar dates and accept leap days", () => {
  const validLeap = structuredClone(fixture) as {
    created_at: string;
    events: Array<{ observed_at: string }>;
  };
  validLeap.created_at = "2024-02-29T12:00:00Z";
  validLeap.events[0]!.observed_at = "2024-02-29T12:00:00Z";
  assert.equal(parseSyncBatch(validLeap).created_at, "2024-02-29T12:00:00Z");

  for (const invalidDate of [
    "2026-02-31T00:00:00Z",
    "2026-02-29T00:00:00Z",
    "2026-04-31T00:00:00Z",
    "2026-07-25T24:00:00Z",
    "2026-07-25T00:00:00+25:00",
  ]) {
    const bad = structuredClone(fixture) as { created_at: string };
    bad.created_at = invalidDate;
    assert.throws(
      () => parseSyncBatch(bad),
      (error: unknown) =>
        error instanceof ContractError && error.code === "invalid_field",
    );
  }
});

test("parseRemoteReady enforces question generation matching and unique question IDs", () => {
  const workspace = "ws-project-0123456789abcdef";
  const baseQuestion = {
    question_id: "q-1",
    hub_session_id: "hub-one",
    host_generation: "generation-one",
    turn_id: "turn-1",
    prompt: "Proceed?",
  };
  const validReady = {
    type: "ready",
    host_generation: "generation-one",
    workspaces: [workspace],
    sessions: [],
    pending_questions: [baseQuestion],
  };
  assert.deepEqual(parseRemoteReady(validReady), validReady);

  assert.throws(
    () =>
      parseRemoteReady({
        ...validReady,
        pending_questions: [
          { ...baseQuestion, host_generation: "generation-two" },
        ],
      }),
    (error: unknown) =>
      error instanceof ContractError && error.code === "invalid_field",
  );
  assert.throws(
    () =>
      parseRemoteReady({
        ...validReady,
        pending_questions: [baseQuestion, { ...baseQuestion }],
      }),
    (error: unknown) =>
      error instanceof ContractError && error.code === "invalid_field",
  );
});

test("RFC 3339 timestamps reject year 0000 which PostgreSQL timestamptz refuses", () => {
  const zeroYearBatch = structuredClone(fixture) as {
    created_at: string;
    events: Array<{ observed_at: string }>;
  };
  zeroYearBatch.created_at = "0000-01-01T00:00:00Z";
  assert.throws(
    () => parseSyncBatch(zeroYearBatch),
    (error: unknown) =>
      error instanceof ContractError && error.code === "invalid_field",
  );

  const zeroYearEvent = structuredClone(fixture) as {
    sent_at: string;
    events: Array<{ observed_at: string }>;
  };
  zeroYearEvent.events[0]!.observed_at = "0000-06-15T12:00:00+08:00";
  assert.throws(
    () => parseSyncBatch(zeroYearEvent),
    (error: unknown) =>
      error instanceof ContractError && error.code === "invalid_field",
  );
});

test("parseRemoteReady accepts valid workspace_labels and rejects malformed keys or empty labels", () => {
  const validReady = {
    type: "ready",
    host_generation: "generation-one",
    workspaces: ["ws-alpha-0123456789abcdef"],
    workspace_labels: {
      "ws-alpha-0123456789abcdef": "~/projects/alpha",
    },
    sessions: [],
  };
  assert.deepEqual(parseRemoteReady(validReady), validReady);

  assert.throws(
    () =>
      parseRemoteReady({
        ...validReady,
        workspace_labels: { "/raw/path": "~/projects/alpha" },
      }),
    (error: unknown) =>
      error instanceof ContractError && error.code === "invalid_field",
  );
  assert.throws(
    () =>
      parseRemoteReady({
        ...validReady,
        workspace_labels: { "ws-alpha-0123456789abcdef": "   " },
      }),
    (error: unknown) =>
      error instanceof ContractError && error.code === "invalid_field",
  );
});

test("parseRemoteReady bounds models, discovery, and plugins payloads", () => {
  const ws = "ws-alpha-0123456789abcdef";
  const base = {
    type: "ready" as const,
    host_generation: "gen-bounds",
    workspaces: [ws],
    sessions: [],
  };

  assert.equal(
    parseRemoteReady({
      ...base,
      models: {
        data: [{ id: "gpt-5.4", displayName: "GPT-5.4" }],
        agents: { codex: [{ id: "gpt-5.4" }] },
      },
      discovery: {
        candidates: [
          {
            provider_session_id: "sess-1",
            workspace_path: ws,
            title: "Demo",
            subagents: [{ id: "sub-1", description: "helper" }],
          },
        ],
      },
      plugins: [{ id: "zcode", name: "ZCode", description: "ok" }],
    }).host_generation,
    "gen-bounds",
  );

  // Null bootstrap placeholders remain valid.
  assert.equal(
    parseRemoteReady({
      ...base,
      models: null,
      discovery: null,
      plugins: null,
    }).host_generation,
    "gen-bounds",
  );

  // Too many models (> 512)
  assert.throws(
    () =>
      parseRemoteReady({
        ...base,
        models: {
          data: Array.from({ length: 513 }, (_, i) => ({ id: `m-${i}` })),
        },
      }),
    ContractError,
  );

  // Model ID > 512 chars
  assert.throws(
    () =>
      parseRemoteReady({
        ...base,
        models: { data: [{ id: "m".repeat(513) }] },
      }),
    ContractError,
  );

  // Discovery > 1024 candidates
  assert.throws(
    () =>
      parseRemoteReady({
        ...base,
        discovery: {
          candidates: Array.from({ length: 1025 }, (_, i) => ({
            provider_session_id: `s-${i}`,
            workspace_path: ws,
            title: "t",
          })),
        },
      }),
    ContractError,
  );

  // Plugins > 128 items or description > 2048 chars
  assert.throws(
    () =>
      parseRemoteReady({
        ...base,
        plugins: Array.from({ length: 129 }, (_, i) => ({ id: `plg_${i}` })),
      }),
    ContractError,
  );
  assert.throws(
    () =>
      parseRemoteReady({
        ...base,
        plugins: [{ id: "zcode", description: "d".repeat(2049) }],
      }),
    ContractError,
  );

  // Real Codex app-server model/list metadata includes bounded nested arrays
  // of objects and nested maps (`supportedReasoningEfforts`, `serviceTiers`,
  // `availableAccessPrograms`).
  assert.equal(
    parseRemoteReady({
      ...base,
      models: {
        data: [
          {
            id: "gpt-5.4-codex",
            displayName: "GPT-5.4 Codex",
            supportedReasoningEfforts: [
              { reasoningEffort: "low", description: "Fast responses" },
              { reasoningEffort: "high", description: "Deeper reasoning" },
            ],
            serviceTiers: [
              { id: "priority", name: "Fast", description: "2x speed" },
            ],
            availableAccessPrograms: { cyber: ["standard"] },
          },
        ],
        agents: {
          codex: [
            {
              id: "gpt-5.4-codex",
              supportedReasoningEfforts: [
                { reasoningEffort: "medium", description: "" },
              ],
            },
          ],
        },
      },
    }).host_generation,
    "gen-bounds",
  );

  // Excessive nesting depth (> 4) or NUL bytes inside nested model metadata
  // must still be rejected.
  assert.throws(
    () =>
      parseRemoteReady({
        ...base,
        models: {
          data: [
            {
              id: "deep-model",
              nested: { l2: { l3: { l4: { l5: "too-deep" } } } },
            },
          ],
        },
      }),
    ContractError,
  );
  assert.throws(
    () =>
      parseRemoteReady({
        ...base,
        models: {
          data: [
            {
              id: "nul-model",
              supportedReasoningEfforts: [
                { reasoningEffort: "low", description: "bad\0desc" },
              ],
            },
          ],
        },
      }),
    ContractError,
  );
});

test("connect accepts atomic initial_prompt on create/resume and rejects on preview/attach", () => {
  const validCreate = parseRemoteCommand({
    client_cmd_id: "cmd-atomic-1",
    hub_session_id: "hub-atomic-1",
    host_generation: "gen-1",
    command: {
      action: "connect",
      mode: "create",
      workspace_path: "ws-demo-" + "a".repeat(16),
      agent_type: "antigravity",
      sandbox: "workspace-write",
      approval_policy: "on-request",
      permission_mode: "acceptEdits",
      initial_prompt: {
        text: "optimize android parser",
        effort: "high",
        model: "claude-opus-4-6",
        permission_mode: "acceptEdits",
        attachments: [
          {
            name: "trace.txt",
            media_type: "text/plain",
            data: "hello",
            encoding: "utf8",
          },
        ],
      },
    },
  });
  assert.equal(validCreate.command.action, "connect");
  assert.equal(
    validCreate.command.initial_prompt?.text,
    "optimize android parser",
  );

  // preview/attach are read-only and must reject initial_prompt
  for (const mode of ["preview", "attach"] as const) {
    assert.throws(
      () =>
        parseRemoteCommand({
          client_cmd_id: `cmd-${mode}-invalid`,
          hub_session_id: "hub-atomic-1",
          host_generation: "gen-1",
          command: {
            action: "connect",
            mode,
            workspace_path: "ws-demo-" + "a".repeat(16),
            provider_session_id: "antigravity_sess_1",
            initial_prompt: { text: "must fail" },
          },
        }),
      ContractError,
    );
  }

  // unknown nested field inside initial_prompt must be rejected
  assert.throws(
    () =>
      parseRemoteCommand({
        client_cmd_id: "cmd-atomic-unknown",
        hub_session_id: "hub-atomic-1",
        host_generation: "gen-1",
        command: {
          action: "connect",
          mode: "create",
          workspace_path: "ws-demo-" + "a".repeat(16),
          agent_type: "codex",
          initial_prompt: { text: "hi", action: "send_prompt" },
        },
      }),
    ContractError,
  );
});

test("validateRemotePluginsPayload enforces A1 plugin categories and capability keys", () => {
  assert.doesNotThrow(() =>
    validateRemotePluginsPayload([
      {
        id: "legacy_acp",
        name: "Legacy ACP",
      },
      {
        id: "agent_plugin",
        name: "Agent Plugin",
        category: "agent",
        capabilities: {
          discover: true,
          launch: true,
          resume: true,
          models: true,
          history: true,
          approvals: false,
        },
      },
      {
        id: "ro_tool",
        name: "Read-only Tool",
        category: "tool",
        capabilities: {
          discover: true,
          history: true,
          launch: false,
          resume: false,
          models: false,
          approvals: false,
        },
      },
      {
        id: "gw_bridge",
        name: "Gateway Bridge",
        category: "gateway",
        capabilities: {
          discover: false,
          history: false,
          launch: false,
          resume: false,
          models: false,
          approvals: false,
        },
      },
    ]),
  );

  for (const invalid of [
    [{ id: "bad_cat", category: "invalid_category" }],
    [
      {
        id: "bad_cap_key",
        category: "agent",
        capabilities: { unknown_cap: true },
      },
    ],
    [
      {
        id: "bad_cap_val",
        category: "tool",
        capabilities: { launch: "false" },
      },
    ],
    [{ id: "bad_cap_shape", category: "gateway", capabilities: ["launch"] }],
  ]) {
    assert.throws(
      () => validateRemotePluginsPayload(invalid),
      (error: unknown) =>
        error instanceof ContractError && error.code === "invalid_field",
    );
  }
});

test("validateRemotePluginsPayload accepts compatibility/provenance metadata and legacy payloads, and enforces bounds", () => {
  validateRemotePluginsPayload([
    {
      id: "sample_acp",
      name: "Sample ACP",
      displayName: "Sample ACP",
      category: "agent",
      description: "ACP adapter",
      version: "1.2.0",
      installedVersion: "1.1.0",
      installed: true,
      enabled: true,
      runtimeStatus: "ready",
      minRunnerVersion: "2.8.80",
      author: "Tanner",
      license: "MIT",
      homepage: "https://example.com/sample",
      sourceUrl:
        "https://raw.githubusercontent.com/xiaoran7/agenthub-plugins/main/registry.json",
      updatedAt: "2026-12-26T00:00:00Z",
    },
  ]);

  validateRemotePluginsPayload([
    {
      id: "legacy_acp",
      name: "Legacy",
      version: "1.0.0",
      installed: false,
      enabled: false,
      runtimeStatus: "not_installed",
      updatedAt: "2026-12-26T00:00:00Z",
    },
  ]);

  validateRemotePluginsPayload([
    {
      id: "snake_acp",
      min_runner_version: "2.9.0",
      author: "Community",
      license: "Apache-2.0",
      homepage: "http://example.org/docs",
    },
  ]);

  for (const bad of [
    { id: "bad_min", minRunnerVersion: "1".repeat(129) },
    { id: "bad_min_snake", min_runner_version: "1".repeat(129) },
    { id: "bad_author", author: "a".repeat(257) },
    { id: "bad_license", license: "l".repeat(129) },
    { id: "bad_homepage", homepage: `https://example.com/${"x".repeat(2040)}` },
  ]) {
    assert.throws(
      () => validateRemotePluginsPayload([bad]),
      (err: unknown) =>
        err instanceof ContractError && err.code === "invalid_field",
    );
  }
});

test("parseRemoteReady accepts valid or omitted runner_version and rejects invalid values", () => {
  const base = {
    type: "ready",
    host_generation: "gen-1",
    workspaces: ["ws-example-0123456789abcdef"],
    sessions: [],
  };

  // Omitted runner_version stays valid for older Runners.
  assert.deepEqual(parseRemoteReady(base), base);

  // Valid trimmed runner_version strings (up to 64 chars) are accepted.
  for (const validVersion of [
    "2.8.81",
    "v2.9.0-rc.1+build.42",
    "1".repeat(64),
  ]) {
    const withVersion = { ...base, runner_version: validVersion };
    assert.deepEqual(parseRemoteReady(withVersion), withVersion);
  }

  // Blank, untrimmed, non-string, control-char, or oversized (>64 chars) values are rejected.
  for (const badVersion of [
    "",
    "   ",
    " 2.8.81",
    "2.8.81 ",
    123,
    null,
    {},
    ["2.8.81"],
    "2.8.81\n",
    "2.8.81\r",
    "2.8.81\t",
    "2.8.81\0",
    "2.8.81\x1b",
    "2.8.81\x7f",
    "1".repeat(65),
  ]) {
    assert.throws(
      () => parseRemoteReady({ ...base, runner_version: badVersion }),
      (error: unknown) =>
        error instanceof ContractError && error.code === "invalid_field",
      `expected invalid_field for runner_version=${JSON.stringify(badVersion)}`,
    );
  }
});
