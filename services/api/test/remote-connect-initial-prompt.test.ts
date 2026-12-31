import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { validateRemoteEventRaw } from "../src/remote-event-validation.js";
import type { WebSocket } from "ws";
import type { RemoteCommand } from "@agent-pulse/contracts";
import { InMemoryAccountStore } from "../src/accounts.js";
import { createGatewayApp } from "../src/app.js";
import { BearerTokenAuthenticator } from "../src/auth.js";
import {
  enforceMemberCommandPolicy,
  isExplicitlyPrivilegedCommand,
} from "../src/remote-member-policy.js";
import { RemoteContentStore, RemoteStoreError } from "../src/remote-store.js";
import { dehydrateRemoteCommandBody } from "../src/remote-store-validation.js";
import { InMemoryGatewayStore } from "../src/store.js";
import { connectRunnerWs, makeRunnerKeys } from "./test-helpers.js";

test("history and live messages accept small image batches and reject oversized or invalid previews", () => {
  const check = (images: unknown[]) => {
    validateRemoteEventRaw(
      {
        kind: "history/snapshot",
        raw: { params: { items: [{ role: "user", images }] } },
      },
      false,
    );
    validateRemoteEventRaw(
      {
        kind: "item/completed",
        raw: {
          params: {
            item: { id: "user", type: "userMessage", text: "photos", images },
          },
        },
      },
      false,
    );
  };
  const image = { media_type: "image/png", data: "iVBORw0KGgo=" };
  check(Array(24).fill(image));
  assert.throws(
    () => check([...Array(24).fill(image), { ...image, data: "bad!" }]),
    /unsafe_provider_event/,
  );
  assert.throws(
    () => check(Array(5).fill({ ...image, data: "A".repeat(262_144) })),
    /unsafe_provider_event/,
  );
});

test("dehydrateRemoteCommandBody strips attachment data inside connect.initial_prompt", () => {
  const raw = JSON.stringify({
    client_cmd_id: "cmd-att-1",
    hub_session_id: "hub-att-1",
    host_generation: "gen-1",
    command: {
      action: "connect",
      mode: "create",
      workspace_path: "ws-demo-" + "a".repeat(16),
      agent_type: "antigravity",
      initial_prompt: {
        text: "inspect image",
        attachments: [
          {
            name: "screen.png",
            media_type: "image/png",
            data: "AAAAABBBBBCCCCC",
            encoding: "base64",
          },
        ],
      },
    },
  });
  const dehydrated = JSON.parse(dehydrateRemoteCommandBody(raw)) as {
    command: {
      initial_prompt: {
        text: string;
        attachments: Array<{ name: string; data: string }>;
      };
    };
  };
  assert.equal(dehydrated.command.initial_prompt.text, "inspect image");
  assert.equal(
    dehydrated.command.initial_prompt.attachments[0]?.name,
    "screen.png",
  );
  assert.equal(dehydrated.command.initial_prompt.attachments[0]?.data, "");
});

test("connect.initial_prompt is gated on connect_initial_prompt capability and advertised in /v3/remote/sessions", async () => {
  const dir = mkdtempSync(join(tmpdir(), "agenthub-atomic-"));
  const devices = new InMemoryGatewayStore();
  const remoteContent = new RemoteContentStore(join(dir, "remote.db"));
  const owner = "owner-atomic";
  const modernId = "dev_" + "a".repeat(32);
  const legacyId = "dev_" + "b".repeat(32);
  const modernKeys = makeRunnerKeys();
  const legacyKeys = makeRunnerKeys();
  await devices.registerDevice(owner, modernId, modernKeys.publicKey);
  await devices.registerDevice(owner, legacyId, legacyKeys.publicKey);

  const ownerToken = "t".repeat(32);
  const app = createGatewayApp({
    store: devices,
    accounts: new InMemoryAccountStore(),
    authenticator: new BearerTokenAuthenticator(owner, ownerToken),
    remoteContent,
  });
  const headers = {
    authorization: `Bearer ${ownerToken}`,
    "content-type": "application/json",
  };
  const wsId = "ws-demo-" + "1".repeat(16);
  let modernWs: WebSocket | undefined;
  let legacyWs: WebSocket | undefined;

  try {
    const address = await app.listen({ port: 0, host: "127.0.0.1" });
    const modern = await connectRunnerWs(
      address,
      modernId,
      "gen-modern",
      [
        "connect_initial_prompt",
        "universal_preview",
        "codex_session_control",
        "codex_turn_steer",
      ],
      modernKeys.keys.privateKey,
    );
    modernWs = modern.ws;
    const legacy = await connectRunnerWs(
      address,
      legacyId,
      "gen-legacy",
      ["universal_preview", "codex_session_control"],
      legacyKeys.keys.privateKey,
    );
    legacyWs = legacy.ws;

    for (const [wsConn, gen] of [
      [modern.ws, "gen-modern"],
      [legacy.ws, "gen-legacy"],
    ] as const) {
      wsConn.send(
        JSON.stringify({
          type: "data",
          seq: 1,
          payload: {
            type: "ready",
            host_generation: gen,
            workspaces: [wsId],
            sessions: [
              {
                hub_session_id: "hub-steer",
                provider_session_id: "5122d034-b94b-42c8-b550-817e30de8a10",
                workspace_path: wsId,
                host_generation: gen,
                control_connected: true,
                execution_state: "running",
                current_turn_id: "turn",
              },
            ],
          },
        }),
      );
    }
    await modern.nextFrame("ack");
    await legacy.nextFrame("ack");

    // 1. /v3/remote/sessions exposes connect_initial_prompt only on modern runner
    const sessionsRes = await fetch(`${address}/v3/remote/sessions`, {
      headers,
    });
    assert.equal(sessionsRes.status, 200);
    const snapshot = (await sessionsRes.json()) as {
      runners: Array<{
        runner_id: string;
        connect_initial_prompt?: boolean;
        codex_turn_steer?: boolean;
      }>;
    };
    assert.equal(
      snapshot.runners.find((r) => r.runner_id === modernId)
        ?.connect_initial_prompt,
      true,
    );
    assert.equal(
      snapshot.runners.find((r) => r.runner_id === legacyId)
        ?.connect_initial_prompt,
      undefined,
    );

    // 2. Legacy runner rejects connect + initial_prompt with 409 runner_upgrade_required
    const legacyCmdRes = await fetch(
      `${address}/v3/remote/runners/${legacyId}/commands`,
      {
        method: "POST",
        headers,
        body: JSON.stringify({
          client_cmd_id: "cmd-legacy-atomic",
          hub_session_id: "hub-legacy-atomic",
          host_generation: "gen-legacy",
          command: {
            action: "connect",
            mode: "create",
            workspace_path: wsId,
            agent_type: "antigravity",
            initial_prompt: { text: "hello" },
          },
        }),
      },
    );
    assert.equal(legacyCmdRes.status, 400);
    const legacyErr = (await legacyCmdRes.json()) as { error?: string };
    assert.equal(legacyErr.error, "runner_upgrade_required");
    for (const [runner, generation] of [
      [legacyId, "gen-legacy"],
      [modernId, "gen-modern"],
    ] as const) {
      const supported = runner === modernId;
      assert.equal(
        snapshot.runners.find((item) => item.runner_id === runner)
          ?.codex_turn_steer === true,
        supported,
      );
      const response = await app.inject({
        method: "POST",
        url: `/v3/remote/runners/${runner}/commands`,
        headers,
        payload: {
          client_cmd_id: "cmd-steer",
          hub_session_id: "hub-steer",
          host_generation: generation,
          command: {
            action: "send_prompt",
            text: "follow up",
            acquire_control: false,
            expected_turn_id: "turn",
          },
        },
      });
      assert.equal(response.statusCode, supported ? 202 : 400);
      if (supported) {
        assert.equal((await modern.nextFrame("command")).seq, 1);
      } else {
        assert.equal(response.json().error, "runner_upgrade_required");
        assert.deepEqual(remoteContent.commands(legacyId, 0), []);
      }
    }

    // 3. Modern runner accepts connect + initial_prompt and forwards command over WS
    const modernCmdRes = await fetch(
      `${address}/v3/remote/runners/${modernId}/commands`,
      {
        method: "POST",
        headers,
        body: JSON.stringify({
          client_cmd_id: "cmd-modern-atomic",
          hub_session_id: "hub-modern-atomic",
          host_generation: "gen-modern",
          command: {
            action: "connect",
            mode: "create",
            workspace_path: wsId,
            agent_type: "antigravity",
            initial_prompt: { text: "hello atomic" },
          },
        }),
      },
    );
    assert.equal(modernCmdRes.status, 202);
    const delivered = await modern.nextFrame("command");
    assert.equal(
      (
        delivered.command as {
          command?: { initial_prompt?: { text?: string } };
        }
      )?.command?.initial_prompt?.text,
      "hello atomic",
    );
  } finally {
    modernWs?.close();
    legacyWs?.close();
    await app.close();
    remoteContent.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("enforceMemberCommandPolicy blocks bypassPermissions in connect.initial_prompt for workspace members", () => {
  const sneakyConnect = {
    client_cmd_id: "cmd-sneaky",
    hub_session_id: "hub-1",
    command: {
      action: "connect",
      mode: "create",
      workspace_path: "ws-demo-0123456789abcdef",
      permission_mode: "default",
      initial_prompt: {
        text: "Run privileged shell",
        permission_mode: "bypassPermissions",
      },
    },
  } as unknown as RemoteCommand;

  assert.equal(isExplicitlyPrivilegedCommand(sneakyConnect), true);
  assert.throws(
    () =>
      enforceMemberCommandPolicy(
        "member",
        "owner-a",
        "runner-1",
        sneakyConnect,
        () => false,
      ),
    (err: unknown) =>
      err instanceof RemoteStoreError &&
      err.code === "workspace_permission_denied",
  );

  const steer: RemoteCommand = {
    client_cmd_id: "cmd-steer",
    hub_session_id: "hub-1",
    host_generation: "generation",
    command: {
      action: "send_prompt",
      text: "detail",
      expected_turn_id: "turn",
    },
  };
  const memberSteer = (privileged: boolean) =>
    enforceMemberCommandPolicy(
      "member",
      "owner-a",
      "runner-1",
      steer,
      () => privileged,
    );
  assert.deepEqual(memberSteer(false), steer);
  assert.throws(() => memberSteer(true), RemoteStoreError);

  const safeConnect = {
    client_cmd_id: "cmd-safe",
    hub_session_id: "hub-2",
    command: {
      action: "connect",
      mode: "create",
      workspace_path: "ws-demo-0123456789abcdef",
      initial_prompt: { text: "Hello" },
    },
  } as unknown as RemoteCommand;
  const normalized = enforceMemberCommandPolicy(
    "member",
    "owner-a",
    "runner-1",
    safeConnect,
    () => false,
  );
  assert.equal(
    normalized.command.action === "connect"
      ? normalized.command.initial_prompt?.permission_mode
      : undefined,
    "default",
  );
});

test("enforceMemberCommandPolicy allows native agents and rejects plugin or raw acp connect for members", () => {
  const wsId = "ws-demo-0123456789abcdef";

  for (const agentType of ["zcode", "grok_build", "acp", " custom_plugin "]) {
    const pluginConnect: RemoteCommand = {
      client_cmd_id: `cmd-${agentType.trim()}`,
      hub_session_id: `hub-${agentType.trim()}`,
      host_generation: "gen-1",
      command: {
        action: "connect",
        mode: "create",
        workspace_path: wsId,
        agent_type: agentType,
      },
    };
    assert.equal(
      isExplicitlyPrivilegedCommand(pluginConnect),
      true,
      `expected ${agentType} to be privileged`,
    );
    assert.throws(
      () =>
        enforceMemberCommandPolicy(
          "member",
          "owner-a",
          "runner-1",
          pluginConnect,
          () => false,
        ),
      (err: unknown) =>
        err instanceof RemoteStoreError &&
        err.code === "workspace_permission_denied",
    );
    // Owner and admin remain allowed to launch plugin sessions.
    assert.deepEqual(
      enforceMemberCommandPolicy(
        "owner",
        "owner-a",
        "runner-1",
        pluginConnect,
        () => false,
      ),
      pluginConnect,
    );
    assert.deepEqual(
      enforceMemberCommandPolicy(
        "admin",
        "owner-a",
        "runner-1",
        pluginConnect,
        () => false,
      ),
      pluginConnect,
    );
  }

  for (const agentType of [
    undefined,
    "codex",
    "claude_code",
    "claude_desktop",
    "antigravity",
  ] as const) {
    const nativeConnect: RemoteCommand = {
      client_cmd_id: `cmd-native-${agentType ?? "default"}`,
      hub_session_id: `hub-native-${agentType ?? "default"}`,
      host_generation: "gen-1",
      command: {
        action: "connect",
        mode: "create",
        workspace_path: wsId,
        ...(agentType !== undefined ? { agent_type: agentType } : {}),
      },
    };
    assert.equal(isExplicitlyPrivilegedCommand(nativeConnect), false);
    const normalized = enforceMemberCommandPolicy(
      "member",
      "owner-a",
      "runner-1",
      nativeConnect,
      () => false,
    );
    assert.equal(normalized.command.action, "connect");
    if (normalized.command.action === "connect") {
      assert.equal(normalized.command.sandbox, "workspace-write");
      assert.equal(normalized.command.approval_policy, "on-request");
      assert.equal(normalized.command.permission_mode, "default");
    }
  }
});

test("owner-launched and runner-discovered plugin sessions are recorded as privileged and block member control while preserving preview", () => {
  const store = new RemoteContentStore(":memory:");
  const owner = "owner-plugin-priv";
  const runner = "dev_" + "f".repeat(32);
  const wsId = "ws-demo-0123456789abcdef";

  try {
    // 1. Owner launches a plugin session; submit() records it in remote_privileged_sessions.
    const ownerLaunch: RemoteCommand = {
      client_cmd_id: "cmd-owner-plugin-launch",
      hub_session_id: "hub-owner-plugin",
      host_generation: "gen-1",
      command: {
        action: "connect",
        mode: "create",
        workspace_path: wsId,
        agent_type: "zcode",
      },
    };
    assert.equal(isExplicitlyPrivilegedCommand(ownerLaunch), true);
    store.submit(owner, runner, ownerLaunch);
    assert.equal(
      store.isPrivilegedSession(owner, runner, "hub-owner-plugin"),
      true,
    );

    // Runner binds provider_session_id on ready, plus pre-existing/discovered plugin & native sessions.
    store.receive(owner, runner, 1, {
      type: "ready",
      host_generation: "gen-1",
      workspaces: [wsId],
      plugins: [
        {
          id: "zcode",
          name: "ZCode",
          displayName: "ZCode",
          category: "agent",
          version: "1.0.0",
          installed: true,
          enabled: true,
          runtimeStatus: "ready",
          sessionPrefix: "zcode_",
          sessionPrefixes: ["zcode_", "legacy_z_"],
        },
      ],
      discovery: {
        candidates: [
          {
            provider_session_id: "discovered-custom-plugin-1",
            provider: "custom_plugin",
            workspace_path: wsId,
          },
          {
            provider_session_id: "claude_native_1",
            provider: "claude_code",
            workspace_path: wsId,
          },
        ],
      },
      sessions: [
        {
          hub_session_id: "hub-owner-plugin",
          provider_session_id: "zcode_owner_1",
          workspace_path: wsId,
          host_generation: "gen-1",
          control_connected: true,
          execution_state: "idle",
          current_turn_id: null,
        },
        {
          hub_session_id: "hub-preexisting-prefix",
          provider_session_id: "legacy_z_999",
          workspace_path: wsId,
          host_generation: "gen-1",
          control_connected: true,
          execution_state: "idle",
          current_turn_id: null,
        },
        {
          hub_session_id: "hub-preexisting-acp",
          provider_session_id: "acp_raw_42",
          workspace_path: wsId,
          host_generation: "gen-1",
          control_connected: true,
          execution_state: "idle",
          current_turn_id: null,
        },
        {
          hub_session_id: "hub-discovered-provider",
          provider_session_id: "discovered-custom-plugin-1",
          workspace_path: wsId,
          host_generation: "gen-1",
          control_connected: true,
          execution_state: "idle",
          current_turn_id: null,
        },
        {
          hub_session_id: "hub-native-claude",
          provider_session_id: "claude_native_1",
          workspace_path: wsId,
          host_generation: "gen-1",
          control_connected: true,
          execution_state: "idle",
          current_turn_id: null,
        },
      ],
    });

    const isPrivileged = (
      o: string,
      r: string,
      hub: string,
      providerSessionId?: string,
    ) => store.isPrivilegedSession(o, r, hub, providerSessionId);

    const assertMemberDenied = (cmd: RemoteCommand) => {
      assert.throws(
        () =>
          enforceMemberCommandPolicy(
            "member",
            owner,
            runner,
            cmd,
            isPrivileged,
          ),
        (err: unknown) =>
          err instanceof RemoteStoreError &&
          err.code === "workspace_permission_denied",
        `expected member denial for ${cmd.client_cmd_id}`,
      );
    };

    // Every control action is denied on owner-launched, prefix-matched, acp_, and discovery-provider plugin sessions.
    for (const [label, hubId, providerId] of [
      ["owner-launched", "hub-owner-plugin", "zcode_owner_1"],
      ["prefix-matched", "hub-preexisting-prefix", "legacy_z_999"],
      ["acp-prefix", "hub-preexisting-acp", "acp_raw_42"],
      [
        "discovery-provider",
        "hub-discovered-provider",
        "discovered-custom-plugin-1",
      ],
    ] as const) {
      for (const mode of ["resume", "take_control", "attach"] as const) {
        assertMemberDenied({
          client_cmd_id: `cmd-${label}-${mode}`,
          hub_session_id: `hub-fresh-${label}-${mode}`,
          host_generation: "gen-1",
          command: {
            action: "connect",
            mode,
            workspace_path: wsId,
            provider_session_id: providerId,
          },
        });
      }
      assertMemberDenied({
        client_cmd_id: `cmd-${label}-prompt`,
        hub_session_id: hubId,
        host_generation: "gen-1",
        command: { action: "send_prompt", text: "run shell" },
      });
      assertMemberDenied({
        client_cmd_id: `cmd-${label}-answer`,
        hub_session_id: hubId,
        host_generation: "gen-1",
        command: {
          action: "answer_question",
          question_id: "q-1",
          answer: "yes",
        },
      });
      assertMemberDenied({
        client_cmd_id: `cmd-${label}-interrupt`,
        hub_session_id: hubId,
        host_generation: "gen-1",
        command: { action: "interrupt" },
      });
      assertMemberDenied({
        client_cmd_id: `cmd-${label}-release`,
        hub_session_id: hubId,
        host_generation: "gen-1",
        command: { action: "release_control" },
      });
      assertMemberDenied({
        client_cmd_id: `cmd-${label}-detach`,
        hub_session_id: hubId,
        host_generation: "gen-1",
        command: { action: "detach_session" },
      });

      // Read-only preview without non-native agent_type remains allowed, while preview with plugin agent_type is denied.
      const previewAllowed = enforceMemberCommandPolicy(
        "member",
        owner,
        runner,
        {
          client_cmd_id: `cmd-${label}-preview`,
          hub_session_id: `hub-preview-${label}`,
          host_generation: "gen-1",
          command: {
            action: "connect",
            mode: "preview",
            workspace_path: wsId,
            provider_session_id: providerId,
          },
        },
        isPrivileged,
      );
      assert.equal(previewAllowed.command.action, "connect");
    }

    // Native discovered session remains usable by member.
    assert.equal(
      store.isPrivilegedSession(
        owner,
        runner,
        "hub-native-claude",
        "claude_native_1",
      ),
      false,
    );
    const nativePrompt = enforceMemberCommandPolicy(
      "member",
      owner,
      runner,
      {
        client_cmd_id: "cmd-native-prompt",
        hub_session_id: "hub-native-claude",
        host_generation: "gen-1",
        command: { action: "send_prompt", text: "hello native" },
      },
      isPrivileged,
    );
    assert.equal(nativePrompt.command.action, "send_prompt");
  } finally {
    store.close();
  }
});
