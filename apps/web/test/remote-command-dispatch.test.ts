import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import type { RemoteCommand } from "@agent-pulse/contracts/remote";
import type {
  RemoteCommandRecord,
  RemoteRequest,
  RemoteRunner,
  RemoteSession,
  RemoteSnapshot,
} from "@xiaoran7/agenthub-remote-core/fold";
import {
  useRemoteCommandDispatch,
  type UseRemoteCommandDispatchParams,
} from "../src/components/remote/useRemoteCommandDispatch";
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

  render();

  return {
    get current() {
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

function makeRunner(id = "r1"): RemoteRunner {
  return {
    runner_id: id,
    online: true,
    revoked: false,
    codex_session_control: true,
    hello: {
      host_generation: "gen-1",
      workspaces: ["/work/alpha", "/work/beta"],
      available_agents: [
        {
          id: "codex",
          label: "Codex",
          kind: "native",
          available: true,
          launchable: true,
        },
      ],
    },
  };
}

function makeSession(
  hubId: string,
  workspacePath = "/work/beta",
  runnerId = "r1",
): RemoteSession {
  return {
    runner_id: runnerId,
    online: true,
    binding: {
      hub_session_id: hubId,
      provider_session_id: `prov-${hubId}`,
      workspace_path: workspacePath,
      host_generation: "gen-1",
      control_connected: true,
      execution_state: "idle",
      current_turn_id: null,
    },
  };
}

function makeDispatchProps(
  overrides: Partial<UseRemoteCommandDispatchParams> & {
    selected: string;
    session?: RemoteSession | undefined;
    runners: RemoteRunner[];
    requestWithIdentity: RemoteRequest;
  },
): UseRemoteCommandDispatchParams {
  return {
    commands: [] as RemoteCommandRecord[],
    codexSession: false,
    sessionLoading: false,
    itemsCount: 1,
    attempts: { current: new Map<string, RemoteCommand>() },
    refresh: { current: () => {} },
    refreshSessionDetail: { current: () => {} },
    setError: () => {},
    setDismissedFailure: () => {},
    supportsCodexControl: () => true,
    composerCallbacksRef: {
      current: {
        setTakeoverDrafts: () => {},
        forgetTakeoverDraft: () => {},
        updateOptimisticForSession: () => {},
        restoreRollbackDraft: () => {},
      },
    },
    ...overrides,
  };
}

test("dispatch.busy stays false for idle session B while global launchBusy is active for session A, and send_prompt succeeds", async () => {
  const runner = makeRunner("r1");
  const sessionB = makeSession("hub-B", "/work/beta", "r1");
  const snapshot: RemoteSnapshot = {
    cursor: 1,
    runners: [runner],
    sessions: [sessionB],
  };

  let resolveLaunch!: (value: unknown) => void;
  const launchRequests: Array<{ path: string; body: unknown }> = [];
  const launchRequest = (async (path: string, body?: unknown) => {
    launchRequests.push({ path, body });
    return new Promise<unknown>((resolve) => {
      resolveLaunch = resolve;
    });
  }) as RemoteRequest;

  const dispatchRequests: Array<{ path: string; body: unknown }> = [];
  const dispatchRequest = (async (path: string, body?: unknown) => {
    dispatchRequests.push({ path, body });
    return { ok: true };
  }) as RemoteRequest;

  const selectedRef = { current: "" };
  const navigationEpochRef = { current: 0 };
  const launchHarness = createHookHarness(useRemoteLaunch, {
    snapshot,
    runners: [runner],
    plugins: [],
    runner: "r1",
    setRunner: () => {},
    selected: "",
    onSelectSession: (next) => {
      selectedRef.current = next;
    },
    activeRunnerId: "r1",
    providerFilter: "all",
    isMobile: false,
    attempts: { current: new Map<string, RemoteCommand>() },
    requestWithIdentity: launchRequest,
    refresh: { current: () => {} },
    refreshSessionDetail: { current: () => {} },
    setError: () => {},
    selectedRef,
    navigationEpochRef,
    setSelectedRunnerId: () => {},
    setProviderFilter: () => {},
    userSelectedProviderRef: { current: false },
    setPermissionMode: () => {},
    setPermissionModeTouched: () => {},
    pendingLaunchPermissionRef: { current: null },
    setMobileDrawerOpen: () => {},
  });

  const dispatchHarness = createHookHarness(
    useRemoteCommandDispatch,
    makeDispatchProps({
      selected: "r1/hub-B",
      session: sessionB,
      runners: [runner],
      requestWithIdentity: dispatchRequest,
    }),
  );

  // Start resuming candidate session A so global launchBusy becomes true.
  const resumePromise = launchHarness.current.resumeCandidate(
    "r1",
    "/work/alpha",
    "cand-A",
  );
  launchHarness.rerender();
  assert.equal(launchHarness.current.launchBusy, true);
  assert.equal(launchRequests.length, 1);

  // Selected session B has no in-flight commands: dispatch.busy must remain false.
  dispatchHarness.rerender();
  assert.equal(dispatchHarness.current.busy, false);

  // Sending a prompt to idle session B succeeds while session A is still launching.
  const dispatched = await dispatchHarness.current.submit(
    { action: "send_prompt", text: "hello session B" },
    sessionB,
  );
  dispatchHarness.rerender();
  assert.equal(dispatched, true);
  assert.equal(dispatchHarness.current.busy, false);
  assert.equal(dispatchRequests.length, 1);
  assert.equal(dispatchRequests[0]!.path, "/runners/r1/commands");
  const sentCmd = dispatchRequests[0]!.body as RemoteCommand;
  assert.equal(sentCmd.hub_session_id, "hub-B");
  assert.deepEqual(sentCmd.command, {
    action: "send_prompt",
    text: "hello session B",
  });

  // Global launchBusy is still active until session A finishes launching.
  assert.equal(launchHarness.current.launchBusy, true);
  resolveLaunch({ ok: true });
  await resumePromise;
  launchHarness.rerender();
  assert.equal(launchHarness.current.launchBusy, false);

  launchHarness.unmount();
  dispatchHarness.unmount();
});

test("dispatch.busy remains true when selected session B itself has an in-flight command and clears on settlement", async () => {
  const runner = makeRunner("r1");
  const sessionB = makeSession("hub-B", "/work/beta", "r1");
  const sessionC = makeSession("hub-C", "/work/gamma", "r1");

  let resolveCommand!: (value: unknown) => void;
  const requestWithIdentity = (async () =>
    new Promise<unknown>((resolve) => {
      resolveCommand = resolve;
    })) as RemoteRequest;

  const baseProps = makeDispatchProps({
    selected: "r1/hub-B",
    session: sessionB,
    runners: [runner],
    requestWithIdentity,
  });
  const harness = createHookHarness(useRemoteCommandDispatch, baseProps);

  assert.equal(harness.current.busy, false);

  // Start an in-flight command on session B.
  const submitPromise = harness.current.submit(
    { action: "send_prompt", text: "in-flight on B" },
    sessionB,
  );
  harness.rerender();
  assert.equal(harness.current.busy, true);

  // Switching to idle session C isolates busy state to session B.
  harness.rerender({
    ...baseProps,
    selected: "r1/hub-C",
    session: sessionC,
  });
  assert.equal(harness.current.busy, false);

  // Switching back to session B while still in flight restores busy = true.
  harness.rerender({
    ...baseProps,
    selected: "r1/hub-B",
    session: sessionB,
  });
  assert.equal(harness.current.busy, true);

  // Settling the command clears busy back to false.
  resolveCommand({ ok: true });
  const ok = await submitPromise;
  harness.rerender();
  assert.equal(ok, true);
  assert.equal(harness.current.busy, false);

  harness.unmount();
});
