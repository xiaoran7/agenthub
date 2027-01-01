import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import type { RemoteCommand } from "@agent-pulse/contracts/remote";
import type {
  MessageImage,
  RemoteAttachment,
  RemotePermissionMode,
  RemoteRequest,
  RemoteRunner,
  RemoteSession,
  RemoteSnapshot,
} from "@xiaoran7/agenthub-remote-core/fold";
import { useRemoteLaunch } from "../src/components/remote/useRemoteLaunch";

interface HookSlot {
  value: unknown;
}

interface EffectEntry {
  create: () => void | (() => void);
  cleanup?: (() => void) | undefined;
  deps?: readonly unknown[] | undefined;
}

function depsChanged(
  prev: readonly unknown[] | undefined,
  next: readonly unknown[] | undefined,
): boolean {
  if (!prev || !next || prev.length !== next.length) return true;
  for (let i = 0; i < prev.length; i += 1) {
    if (!Object.is(prev[i], next[i])) return true;
  }
  return false;
}

function createHookHarness<P, R>(useHook: (props: P) => R, initialProps: P) {
  const internals = (
    React as unknown as {
      __CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE?: {
        H: unknown;
      };
    }
  ).__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE;
  if (!internals) {
    throw new Error("React client internals unavailable");
  }

  const slots: HookSlot[] = [];
  const effects: Array<EffectEntry | undefined> = [];
  let mounted = false;
  let currentProps = initialProps;
  let latestResult!: R;

  const render = (nextProps?: P): R => {
    if (nextProps !== undefined) {
      currentProps = nextProps;
    }
    let cursor = 0;
    const pendingEffects: number[] = [];

    const dispatcher = {
      useState<S>(initial: S | (() => S)) {
        const idx = cursor++;
        if (!mounted) {
          const val =
            typeof initial === "function" ? (initial as () => S)() : initial;
          slots[idx] = { value: val };
        }
        const setState = (next: S | ((prev: S) => S)) => {
          const cur = slots[idx]!.value as S;
          slots[idx]!.value =
            typeof next === "function" ? (next as (prev: S) => S)(cur) : next;
        };
        return [slots[idx]!.value as S, setState] as const;
      },
      useRef<S>(initial: S) {
        const idx = cursor++;
        if (!mounted) {
          slots[idx] = { value: { current: initial } };
        }
        return slots[idx]!.value as { current: S };
      },
      useMemo<S>(factory: () => S, deps?: readonly unknown[]) {
        const idx = cursor++;
        const prev = slots[idx]?.value as
          { value: S; deps?: readonly unknown[] | undefined } | undefined;
        if (!mounted || !prev || depsChanged(prev.deps, deps)) {
          const value = factory();
          slots[idx] = { value: { value, deps } };
          return value;
        }
        return prev.value;
      },
      useEffect(create: () => void | (() => void), deps?: readonly unknown[]) {
        const idx = cursor++;
        const prev = effects[idx];
        if (!mounted || !prev || depsChanged(prev.deps, deps)) {
          effects[idx] = { create, cleanup: prev?.cleanup, deps };
          pendingEffects.push(idx);
        }
      },
      useCallback<F>(fn: F) {
        cursor++;
        return fn;
      },
    };

    const prevDispatcher = internals.H;
    internals.H = dispatcher;
    try {
      latestResult = useHook(currentProps);
    } finally {
      internals.H = prevDispatcher;
    }
    mounted = true;

    for (const idx of pendingEffects) {
      const entry = effects[idx]!;
      entry.cleanup?.();
      const cleanup = entry.create();
      entry.cleanup = typeof cleanup === "function" ? cleanup : undefined;
    }

    return latestResult;
  };

  render(initialProps);

  return {
    get result() {
      return latestResult;
    },
    rerender: render,
    unmount() {
      for (const entry of effects) {
        entry?.cleanup?.();
      }
    },
  };
}

function makeRunner(connectInitialPrompt: boolean): RemoteRunner {
  return {
    runner_id: "r1",
    online: true,
    revoked: false,
    codex_session_control: true,
    universal_preview: true,
    session_release: true,
    connect_initial_prompt: connectInitialPrompt,
    hello: {
      host_generation: "gen-1",
      workspaces: ["/work"],
    },
  };
}

function makeSession(hubSessionId: string): RemoteSession {
  return {
    runner_id: "r1",
    online: true,
    binding: {
      hub_session_id: hubSessionId,
      provider_session_id: `prov-${hubSessionId}`,
      workspace_path: "/work",
      host_generation: "gen-1",
      control_connected: true,
      execution_state: "idle",
      current_turn_id: null,
    },
  };
}

function setupLaunchFixture(opts: {
  connectInitialPrompt: boolean;
  deferConnect: boolean;
  sessions?: RemoteSession[];
  isMobile?: boolean;
}) {
  const runner = makeRunner(opts.connectInitialPrompt);
  const snapshot: RemoteSnapshot = {
    cursor: 1,
    runners: [runner],
    sessions: opts.sessions ?? [],
  };

  let selected = "";
  const selectedRef = { current: selected };
  const navigationEpochRef = { current: 0 };
  const selectCalls: string[] = [];
  const selectUserSession = (next: string) => {
    navigationEpochRef.current += 1;
    selectedRef.current = next;
    selected = next;
    selectCalls.push(next);
  };

  const setSelectedRunnerCalls: string[] = [];
  const setProviderFilterCalls: string[] = [];
  const setPermissionModeCalls: RemotePermissionMode[] = [];
  const setPermissionModeTouchedCalls: boolean[] = [];
  const setMobileDrawerOpenCalls: boolean[] = [];
  const userSelectedProviderRef = { current: false };
  const pendingLaunchPermissionRef: {
    current: { sessionKey: string; mode: RemotePermissionMode } | null;
  } = { current: null };
  let refreshCalls = 0;

  const seededDrafts: Array<{
    sessionKey: string;
    text: string;
    attachments: RemoteAttachment[] | undefined;
  }> = [];
  const seededOptimistic: Array<{
    sessionKey: string;
    clientCmdId: string;
    text: string;
    images: MessageImage[] | undefined;
  }> = [];

  let sentCommand: RemoteCommand | undefined;
  let resolveConnect: (() => void) | undefined;
  const requestWithIdentity: RemoteRequest = (async (_path, body) => {
    sentCommand = body as RemoteCommand;
    if (opts.deferConnect) {
      await new Promise<void>((resolve) => {
        resolveConnect = resolve;
      });
    }
    return {};
  }) as RemoteRequest;

  const makeProps = () => ({
    snapshot,
    runners: [runner],
    plugins: [],
    runner: "r1",
    setRunner: () => {},
    selected,
    onSelectSession: selectUserSession,
    activeRunnerId: "r1",
    providerFilter: "all" as const,
    isMobile: opts.isMobile ?? true,
    attempts: { current: new Map<string, RemoteCommand>() },
    requestWithIdentity,
    refresh: {
      current: () => {
        refreshCalls += 1;
      },
    },
    refreshSessionDetail: { current: () => {} },
    setError: () => {},
    selectedRef,
    navigationEpochRef,
    setSelectedRunnerId: (id: string) => setSelectedRunnerCalls.push(id),
    setProviderFilter: (provider: string) =>
      setProviderFilterCalls.push(provider),
    userSelectedProviderRef,
    setPermissionMode: (mode: RemotePermissionMode) =>
      setPermissionModeCalls.push(mode),
    setPermissionModeTouched: (touched: boolean) =>
      setPermissionModeTouchedCalls.push(touched),
    pendingLaunchPermissionRef,
    setMobileDrawerOpen: (open: boolean) => setMobileDrawerOpenCalls.push(open),
    onSeedSessionDraft: (
      sessionKey: string,
      text: string,
      attachments?: RemoteAttachment[],
    ) => {
      seededDrafts.push({ sessionKey, text, attachments });
    },
    onSeedOptimisticPrompt: (
      sessionKey: string,
      clientCmdId: string,
      text: string,
      images?: MessageImage[],
    ) => {
      seededOptimistic.push({ sessionKey, clientCmdId, text, images });
    },
  });

  const harness = createHookHarness(useRemoteLaunch, makeProps());
  harness.rerender(makeProps());

  return {
    harness,
    rerender: () => harness.rerender(makeProps()),
    selectUserSession,
    selectedRef,
    selectCalls,
    setSelectedRunnerCalls,
    setProviderFilterCalls,
    setPermissionModeCalls,
    setPermissionModeTouchedCalls,
    setMobileDrawerOpenCalls,
    userSelectedProviderRef,
    pendingLaunchPermissionRef,
    get refreshCalls() {
      return refreshCalls;
    },
    seededDrafts,
    seededOptimistic,
    get sentCommand() {
      return sentCommand;
    },
    resolveConnect: () => {
      assert.ok(resolveConnect, "expected deferred connect request");
      resolveConnect();
    },
  };
}

test("launch seeds fallback draft and attachments for launchedKey without stealing focus when switched away (connect_initial_prompt: false)", async (t) => {
  const fx = setupLaunchFixture({
    connectInitialPrompt: false,
    deferConnect: true,
    sessions: [makeSession("hub-B")],
  });
  t.after(() => fx.harness.unmount());

  fx.harness.result.setLaunchPermissionMode("acceptEdits");
  fx.harness.result.setInitialPrompt("Important fallback prompt for Session A");
  await fx.harness.result.handleFilesSelected([
    new File(["attachment body"], "notes.txt", { type: "text/plain" }),
  ]);
  fx.rerender();

  const launchPromise = fx.harness.result.launch();

  // Switch to Session B while connect is still in flight.
  fx.selectUserSession("r1/hub-B");
  fx.rerender();

  fx.resolveConnect();
  await launchPromise;

  assert.ok(fx.sentCommand);
  const launchedKey = `r1/${fx.sentCommand.hub_session_id}`;
  assert.equal(fx.selectedRef.current, "r1/hub-B");
  assert.deepEqual(fx.selectCalls, ["r1/hub-B"]);
  assert.deepEqual(fx.setSelectedRunnerCalls, []);
  assert.deepEqual(fx.setProviderFilterCalls, []);
  assert.equal(fx.userSelectedProviderRef.current, false);
  assert.deepEqual(fx.setPermissionModeCalls, []);
  assert.deepEqual(fx.setPermissionModeTouchedCalls, []);
  assert.deepEqual(fx.setMobileDrawerOpenCalls, []);
  assert.equal(fx.refreshCalls, 1);

  assert.deepEqual(fx.pendingLaunchPermissionRef.current, {
    sessionKey: launchedKey,
    mode: "acceptEdits",
  });
  assert.deepEqual(fx.seededOptimistic, []);
  assert.deepEqual(fx.seededDrafts, [
    {
      sessionKey: launchedKey,
      text: "Important fallback prompt for Session A",
      attachments: [
        {
          name: "notes.txt",
          media_type: "text/plain",
          data: "attachment body",
          encoding: "utf8",
        },
      ],
    },
  ]);
});

test("launch seeds optimistic prompt for launchedKey without stealing focus when switched away (connect_initial_prompt: true)", async (t) => {
  const originalFileReader = globalThis.FileReader;
  class MockFileReader {
    result: string | ArrayBuffer | null = null;
    error: DOMException | null = null;
    onload: (() => void) | null = null;
    onerror: (() => void) | null = null;
    readAsDataURL(file: Blob) {
      void file.arrayBuffer().then((buf) => {
        const b64 = Buffer.from(buf).toString("base64");
        this.result = `data:${file.type || "application/octet-stream"};base64,${b64}`;
        this.onload?.();
      });
    }
  }
  (globalThis as unknown as { FileReader: unknown }).FileReader =
    MockFileReader;
  t.after(() => {
    (globalThis as unknown as { FileReader: unknown }).FileReader =
      originalFileReader;
  });

  const fx = setupLaunchFixture({
    connectInitialPrompt: true,
    deferConnect: true,
    sessions: [makeSession("hub-B")],
  });
  t.after(() => fx.harness.unmount());

  fx.harness.result.setInitialPrompt("Atomic initial prompt for Session A");
  await fx.harness.result.handleFilesSelected([
    new File([new Uint8Array([1, 2, 3])], "shot.png", { type: "image/png" }),
  ]);
  fx.rerender();

  const launchPromise = fx.harness.result.launch();

  // Switch to Session B while connect is still in flight.
  fx.selectUserSession("r1/hub-B");
  fx.rerender();

  fx.resolveConnect();
  await launchPromise;

  assert.ok(fx.sentCommand);
  const launchedKey = `r1/${fx.sentCommand.hub_session_id}`;
  assert.equal(fx.selectedRef.current, "r1/hub-B");
  assert.deepEqual(fx.selectCalls, ["r1/hub-B"]);
  assert.deepEqual(fx.setSelectedRunnerCalls, []);
  assert.deepEqual(fx.setProviderFilterCalls, []);
  assert.deepEqual(fx.setPermissionModeCalls, []);
  assert.deepEqual(fx.setPermissionModeTouchedCalls, []);
  assert.deepEqual(fx.setMobileDrawerOpenCalls, []);
  assert.equal(fx.refreshCalls, 1);

  assert.deepEqual(fx.pendingLaunchPermissionRef.current, {
    sessionKey: launchedKey,
    mode: "default",
  });
  assert.deepEqual(fx.seededDrafts, []);
  assert.deepEqual(fx.seededOptimistic, [
    {
      sessionKey: launchedKey,
      clientCmdId: fx.sentCommand.client_cmd_id,
      text: "Atomic initial prompt for Session A",
      images: [
        {
          name: "shot.png",
          media_type: "image/png",
          data: Buffer.from([1, 2, 3]).toString("base64"),
        },
      ],
    },
  ]);
});

test("launch seeds draft/optimistic prompt and switches focus normally when user does not switch away", async (t) => {
  for (const connectInitialPrompt of [false, true]) {
    const fx = setupLaunchFixture({
      connectInitialPrompt,
      deferConnect: false,
    });
    t.after(() => fx.harness.unmount());

    fx.harness.result.setLaunchPermissionMode("plan");
    fx.harness.result.setInitialPrompt("Normal launch prompt");
    fx.rerender();

    await fx.harness.result.launch();

    assert.ok(fx.sentCommand);
    const launchedKey = `r1/${fx.sentCommand.hub_session_id}`;
    assert.deepEqual(fx.selectCalls, [launchedKey]);
    assert.equal(fx.selectedRef.current, launchedKey);
    assert.deepEqual(fx.setSelectedRunnerCalls, ["r1"]);
    assert.deepEqual(fx.setProviderFilterCalls, ["codex"]);
    assert.equal(fx.userSelectedProviderRef.current, true);
    assert.deepEqual(fx.setPermissionModeCalls, ["plan"]);
    assert.deepEqual(fx.setPermissionModeTouchedCalls, [true]);
    assert.deepEqual(fx.setMobileDrawerOpenCalls, [false]);
    assert.equal(fx.refreshCalls, 1);
    assert.deepEqual(fx.pendingLaunchPermissionRef.current, {
      sessionKey: launchedKey,
      mode: "plan",
    });

    if (connectInitialPrompt) {
      assert.deepEqual(fx.seededDrafts, []);
      assert.deepEqual(fx.seededOptimistic, [
        {
          sessionKey: launchedKey,
          clientCmdId: fx.sentCommand.client_cmd_id,
          text: "Normal launch prompt",
          images: undefined,
        },
      ]);
    } else {
      assert.deepEqual(fx.seededOptimistic, []);
      assert.deepEqual(fx.seededDrafts, [
        {
          sessionKey: launchedKey,
          text: "Normal launch prompt",
          attachments: [],
        },
      ]);
    }
  }
});
