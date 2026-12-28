import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import type { RemoteCommand } from "@agent-pulse/contracts/remote";
import type {
  RemoteRequest,
  RemoteRunner,
  RemoteSession,
  RemoteSnapshot,
} from "@xiaoran7/agenthub-remote-core/fold";
import { useRemoteLaunch } from "../src/components/remote/useRemoteLaunch";
import { completeDetachSession } from "../src/lib/remote-command-helpers";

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

function makeRunner(runnerId = "r1"): RemoteRunner {
  return {
    runner_id: runnerId,
    online: true,
    revoked: false,
    codex_session_control: true,
    universal_preview: true,
    session_release: true,
    hello: {
      host_generation: "gen-1",
      workspaces: ["/work"],
    },
  };
}

function makeSession(
  runnerId: string,
  hubSessionId: string,
  providerSessionId: string,
): RemoteSession {
  return {
    runner_id: runnerId,
    online: true,
    binding: {
      hub_session_id: hubSessionId,
      provider_session_id: providerSessionId,
      workspace_path: "/work",
      host_generation: "gen-1",
      control_connected: true,
      execution_state: "idle",
      current_turn_id: null,
    },
  };
}

test("concurrent detach_session(A) and resumeCandidate(B) preserves navigation to B via onSelectSession", async (t) => {
  const runner = makeRunner("r1");
  const sessionA = makeSession("r1", "hub-A", "prov-A");
  let snapshot: RemoteSnapshot = {
    cursor: 1,
    runners: [runner],
    sessions: [sessionA],
  };

  let selected = "r1/hub-A";
  const selectedRef = { current: selected };
  const navigationEpochRef = { current: 1 };
  const selectCalls: string[] = [];
  const selectUserSession = (next: string) => {
    navigationEpochRef.current += 1;
    selectedRef.current = next;
    selected = next;
    selectCalls.push(next);
  };

  let resolveDetach!: (ok: boolean) => void;
  let resolveConnect!: () => void;
  const requestWithIdentity: RemoteRequest = (async () => {
    await new Promise<void>((resolve) => {
      resolveConnect = resolve;
    });
    return {};
  }) as RemoteRequest;

  const harness = createHookHarness(useRemoteLaunch, {
    snapshot,
    runners: [runner],
    plugins: [],
    runner: "r1",
    setRunner: () => {},
    selected,
    onSelectSession: selectUserSession,
    activeRunnerId: "r1",
    providerFilter: "all",
    isMobile: false,
    attempts: { current: new Map<string, RemoteCommand>() },
    requestWithIdentity,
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
  t.after(() => harness.unmount());

  // 1. Start detach_session for Session A.
  const detachEpoch = navigationEpochRef.current;
  const detachPromise = completeDetachSession({
    targetKey: selected,
    navigationEpochAtStart: detachEpoch,
    submitDetach: () =>
      new Promise<boolean>((resolve) => {
        resolveDetach = resolve;
      }),
    getCurrentSelected: () => selectedRef.current,
    getCurrentNavigationEpoch: () => navigationEpochRef.current,
    clearSelection: () => selectUserSession(""),
    refresh: () => {
      snapshot = { ...snapshot, cursor: 2, sessions: [] };
    },
  });

  // 2. While detach is in flight, user clicks candidate Session B.
  const providerB = "11111111-2222-3333-4444-555555555555";
  const resumePromise = harness.result.resumeCandidate(
    "r1",
    "/work",
    providerB,
  );

  // 3. detach_session(A) resolves first.
  resolveDetach(true);
  assert.equal(await detachPromise, true);
  assert.equal(selectedRef.current, "r1/hub-A");
  assert.equal(navigationEpochRef.current, 2);

  // 4. connect(B) resolves and selects B through selectUserSession.
  resolveConnect();
  await resumePromise;

  assert.equal(selectedRef.current, `r1/${providerB}`);
  assert.equal(selected, `r1/${providerB}`);
  assert.equal(navigationEpochRef.current, 3);
  assert.deepEqual(selectCalls, [`r1/${providerB}`]);
});

test("resumeCandidate failure converges away from deleted Session A both immediately and after delayed refresh", async (t) => {
  const runner = makeRunner("r1");
  const sessionA = makeSession("r1", "hub-A", "prov-A");

  // Case 1: snapshot already dropped Session A before connect(B) rejects.
  {
    let snapshot: RemoteSnapshot = {
      cursor: 1,
      runners: [runner],
      sessions: [sessionA],
    };
    let selected = "r1/hub-A";
    const selectedRef = { current: selected };
    const navigationEpochRef = { current: 1 };
    const selectUserSession = (next: string) => {
      navigationEpochRef.current += 1;
      selectedRef.current = next;
      selected = next;
    };

    let rejectConnect!: (err: Error) => void;
    const requestWithIdentity: RemoteRequest = (async () => {
      await new Promise<void>((_, reject) => {
        rejectConnect = reject;
      });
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
      isMobile: false,
      attempts: { current: new Map<string, RemoteCommand>() },
      requestWithIdentity,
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

    const harness = createHookHarness(useRemoteLaunch, makeProps());
    t.after(() => harness.unmount());

    const resumePromise = harness.result.resumeCandidate(
      "r1",
      "/work",
      "22222222-2222-3333-4444-555555555555",
    );

    // Detach refresh removes Session A before connect(B) fails.
    snapshot = { ...snapshot, cursor: 2, sessions: [] };
    harness.rerender(makeProps());

    rejectConnect(new Error("connect_failed"));
    await resumePromise;

    assert.equal(selected, "");
    assert.equal(selectedRef.current, "");
  }

  // Case 2: connect(B) rejects before detach refresh removes Session A.
  {
    let snapshot: RemoteSnapshot = {
      cursor: 1,
      runners: [runner],
      sessions: [sessionA],
    };
    let selected = "r1/hub-A";
    const selectedRef = { current: selected };
    const navigationEpochRef = { current: 1 };
    const selectUserSession = (next: string) => {
      navigationEpochRef.current += 1;
      selectedRef.current = next;
      selected = next;
    };

    const requestWithIdentity: RemoteRequest = (async () => {
      throw new Error("connect_failed");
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
      isMobile: false,
      attempts: { current: new Map<string, RemoteCommand>() },
      requestWithIdentity,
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

    const harness = createHookHarness(useRemoteLaunch, makeProps());
    t.after(() => harness.unmount());

    await harness.result.resumeCandidate(
      "r1",
      "/work",
      "33333333-2222-3333-4444-555555555555",
    );
    // Session A is still in snapshot before detach refresh finishes.
    assert.equal(selected, "r1/hub-A");

    // Detach refresh arrives and removes Session A from snapshot.
    snapshot = { ...snapshot, cursor: 2, sessions: [] };
    harness.rerender(makeProps());

    assert.equal(selected, "");
    assert.equal(selectedRef.current, "");

    snapshot = { ...snapshot, cursor: 3, sessions: [sessionA] };
    selectUserSession("r1/hub-A");
    harness.rerender(makeProps());
    await harness.result.resumeCandidate(
      "r1",
      "/work",
      "44444444-2222-3333-4444-555555555555",
    );
    selectUserSession("r1/hub-C");
    selectUserSession("r1/hub-A");
    snapshot = { ...snapshot, cursor: 4, sessions: [] };
    harness.rerender(makeProps());
    assert.equal(selected, "r1/hub-A");
    assert.equal(selectedRef.current, "r1/hub-A");
  }
});

test("launch updates selection via onSelectSession so selectedRef and navigationEpochRef stay in sync", async (t) => {
  const runner = makeRunner("r1");
  const snapshot: RemoteSnapshot = {
    cursor: 1,
    runners: [runner],
    sessions: [],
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

  const requestWithIdentity: RemoteRequest =
    (async () => ({})) as RemoteRequest;

  const harness = createHookHarness(useRemoteLaunch, {
    snapshot,
    runners: [runner],
    plugins: [],
    runner: "r1",
    setRunner: () => {},
    selected,
    onSelectSession: selectUserSession,
    activeRunnerId: "r1",
    providerFilter: "all",
    isMobile: false,
    attempts: { current: new Map<string, RemoteCommand>() },
    requestWithIdentity,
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
  t.after(() => harness.unmount());

  // Re-render once so auto-filled workspace state ("/work") is reflected.
  harness.rerender({
    snapshot,
    runners: [runner],
    plugins: [],
    runner: "r1",
    setRunner: () => {},
    selected,
    onSelectSession: selectUserSession,
    activeRunnerId: "r1",
    providerFilter: "all",
    isMobile: false,
    attempts: { current: new Map<string, RemoteCommand>() },
    requestWithIdentity,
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

  await harness.result.launch();

  assert.equal(selectCalls.length, 1);
  assert.ok(selectCalls[0]!.startsWith("r1/"));
  assert.equal(selectedRef.current, selectCalls[0]);
  assert.equal(selected, selectCalls[0]);
  assert.equal(navigationEpochRef.current, 2);
});
