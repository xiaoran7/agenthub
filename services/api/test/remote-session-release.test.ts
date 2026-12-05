import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { RemoteContentStore } from "../src/remote-store.js";

test("detach_session receipt and session_detached event unbind active remote_sessions row", () => {
  const dir = mkdtempSync(join(tmpdir(), "agenthub-release-"));
  const store = new RemoteContentStore(join(dir, "remote.db"));
  try {
    const owner = "owner-1";
    const runner = "runner-1";
    const gen = "gen-1";
    const ws = "ws-demo-0123456789abcdef";
    store.register(owner, runner);

    const binding = {
      hub_session_id: "hub-claude-1",
      provider_session_id: "claude_abc123",
      workspace_path: ws,
      host_generation: gen,
      control_connected: true,
      execution_state: "idle",
      current_turn_id: null,
    };

    // 1. Runner publishes ready with an active managed session.
    store.receive(
      owner,
      runner,
      1,
      {
        type: "ready",
        provider: "codex_app_server",
        host_generation: gen,
        workspaces: [ws],
        sessions: [binding],
      },
      gen,
    );
    assert.equal(store.sessions(owner).length, 1);
    assert.equal(
      store.session(owner, runner, "hub-claude-1")?.control_connected,
      true,
    );

    // 2. Submit detach_session command and ingest accepted receipt with detached: true.
    const cmd = {
      client_cmd_id: "cmd-detach-1",
      hub_session_id: "hub-claude-1",
      host_generation: gen,
      command: { action: "detach_session" as const },
    };
    store.submit(owner, runner, cmd);
    store.receive(
      owner,
      runner,
      2,
      {
        type: "receipt",
        receipt: {
          client_cmd_id: "cmd-detach-1",
          hub_session_id: "hub-claude-1",
          status: "accepted",
          code: null,
          result: { detached: true },
        },
      },
      gen,
    );
    assert.equal(store.sessions(owner).length, 0);
    assert.equal(store.session(owner, runner, "hub-claude-1"), undefined);

    // 3. Re-add another binding and verify session_detached event also deletes it.
    const binding2 = {
      ...binding,
      hub_session_id: "hub-ag-2",
      provider_session_id: "antigravity_xyz",
    };
    store.receive(
      owner,
      runner,
      3,
      {
        type: "ready",
        provider: "codex_app_server",
        host_generation: gen,
        workspaces: [ws],
        sessions: [binding2],
      },
      gen,
    );
    assert.equal(store.sessions(owner).length, 1);

    store.receive(
      owner,
      runner,
      4,
      {
        type: "event",
        event: {
          event_id: "evt-detach-2",
          host_generation: gen,
          binding: null,
          hub_session_id: "hub-ag-2",
          provider_session_id: "antigravity_xyz",
          kind: "session_detached",
          approval_id: null,
          approval: null,
          question_id: null,
          question: null,
        },
      },
      gen,
    );
    assert.equal(store.sessions(owner).length, 0);
    assert.equal(store.session(owner, runner, "hub-ag-2"), undefined);
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
