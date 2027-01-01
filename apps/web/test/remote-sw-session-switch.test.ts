import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import React, { useCallback, useRef, useState } from "react";
import type { RemoteCommand } from "@agent-pulse/contracts/remote";
import type {
  RemoteRequest,
  RemoteRunner,
  RemoteSession,
  RemoteSnapshot,
} from "@xiaoran7/agenthub-remote-core/fold";
import { useRemoteAuxiliarySync } from "../src/components/remote/useRemoteAuxiliarySync";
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
  const stateSetters: Array<(next: unknown) => void> = [];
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
          stateSetters[idx] = (next: unknown) => {
            const cur = slots[idx]!.value as S;
            slots[idx]!.value =
              typeof next === "function" ? (next as (prev: S) => S)(cur) : next;
          };
        }
        return [
          slots[idx]!.value as S,
          stateSetters[idx]! as React.Dispatch<React.SetStateAction<S>>,
        ] as const;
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
      useCallback<F>(fn: F, deps?: readonly unknown[]) {
        const idx = cursor++;
        const prev = slots[idx]?.value as
          { fn: F; deps?: readonly unknown[] | undefined } | undefined;
        if (!mounted || !prev || depsChanged(prev.deps, deps)) {
          slots[idx] = { value: { fn, deps } };
          return fn;
        }
        return prev.fn;
      },
      useEffect(create: () => void | (() => void), deps?: readonly unknown[]) {
        const idx = cursor++;
        const prev = effects[idx];
        if (!mounted || !prev || depsChanged(prev.deps, deps)) {
          effects[idx] = { create, cleanup: prev?.cleanup, deps };
          pendingEffects.push(idx);
        }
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

interface MockServiceWorkerEnv {
  addListenerCalls: number;
  removeListenerCalls: number;
  controllerPostMessages: unknown[];
  readyActivePostMessages: unknown[];
  dispatchMessage: (data: unknown) => void;
  restore: () => void;
}

function installMockServiceWorker(): MockServiceWorkerEnv {
  const nav = globalThis.navigator;
  const hadOwn = Object.prototype.hasOwnProperty.call(nav, "serviceWorker");
  const prevDescriptor = Object.getOwnPropertyDescriptor(nav, "serviceWorker");

  const listeners = new Set<(event: MessageEvent) => void>();
  const env: MockServiceWorkerEnv = {
    addListenerCalls: 0,
    removeListenerCalls: 0,
    controllerPostMessages: [],
    readyActivePostMessages: [],
    dispatchMessage(data: unknown) {
      const event = { data } as MessageEvent;
      for (const listener of [...listeners]) {
        listener(event);
      }
    },
    restore() {
      if (hadOwn && prevDescriptor) {
        Object.defineProperty(nav, "serviceWorker", prevDescriptor);
      } else {
        delete (nav as unknown as Record<string, unknown>).serviceWorker;
      }
    },
  };

  const mockContainer = {
    addEventListener(type: string, listener: (event: MessageEvent) => void) {
      if (type === "message") {
        env.addListenerCalls += 1;
        listeners.add(listener);
      }
    },
    removeEventListener(type: string, listener: (event: MessageEvent) => void) {
      if (type === "message") {
        env.removeListenerCalls += 1;
        listeners.delete(listener);
      }
    },
    controller: {
      postMessage(msg: unknown) {
        env.controllerPostMessages.push(msg);
      },
    },
    ready: Promise.resolve({
      active: {
        postMessage(msg: unknown) {
          env.readyActivePostMessages.push(msg);
        },
      },
    }),
  };

  Object.defineProperty(nav, "serviceWorker", {
    value: mockContainer,
    configurable: true,
  });

  return env;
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

test("SW select-session to B while detach_session(A) is in flight does not clear selection", async (t) => {
  const sw = installMockServiceWorker();

  const runner = makeRunner("r1");
  const sessionA = makeSession("r1", "hub-A", "prov-A");
  const sessionB = makeSession("r1", "hub-B", "prov-B");
  const initialSnapshot: RemoteSnapshot = {
    cursor: 1,
    runners: [runner],
    sessions: [sessionA, sessionB],
  };

  const requestWithIdentity: RemoteRequest = (async (pathName: string) => {
    if (pathName === "/plugins") return { plugins: [] };
    return { hello: runner.hello };
  }) as RemoteRequest;

  const harness = createHookHarness(
    ({ initialSelected }: { initialSelected: string }) => {
      const [selected, setSelected] = useState(initialSelected);
      const selectedRef = useRef(selected);
      selectedRef.current = selected;
      const navigationEpochRef = useRef(0);
      const selectUserSession = useCallback((next: string) => {
        navigationEpochRef.current += 1;
        selectedRef.current = next;
        setSelected(next);
      }, []);

      const [snapshot, setSnapshot] = useState(initialSnapshot);
      const snapshotRef = useRef(snapshot);
      snapshotRef.current = snapshot;
      const refresh = useRef(() => {});

      useRemoteAuxiliarySync({
        snapshot,
        snapshotRef,
        setSnapshot,
        requestWithIdentity,
        selected,
        setSelected: selectUserSession,
        settingsOpen: false,
        launchRunner: "r1",
        refresh,
        helloTtlMs: 30_000,
      });

      return {
        selected,
        selectedRef,
        navigationEpochRef,
        selectUserSession,
      };
    },
    { initialSelected: "r1/hub-A" },
  );
  t.after(() => {
    try {
      harness.unmount();
    } finally {
      sw.restore();
    }
  });

  let resolveDetach!: (ok: boolean) => void;
  const detachPromise = completeDetachSession({
    targetKey: harness.result.selected,
    navigationEpochAtStart: harness.result.navigationEpochRef.current,
    submitDetach: () =>
      new Promise<boolean>((resolve) => {
        resolveDetach = resolve;
      }),
    getCurrentSelected: () => harness.result.selectedRef.current,
    getCurrentNavigationEpoch: () => harness.result.navigationEpochRef.current,
    clearSelection: () => harness.result.selectUserSession(""),
    refresh: () => {},
  });

  // User clicks a push notification for Session B while detach_session(A) is in flight.
  sw.dispatchMessage({ type: "select-session", session: "r1/hub-B" });

  // Even before React re-renders, selectedRef and navigationEpochRef must reflect B.
  assert.equal(harness.result.selectedRef.current, "r1/hub-B");
  assert.equal(harness.result.navigationEpochRef.current, 1);

  // detach_session(A) finishes before the next render: must NOT clear selection.
  resolveDetach(true);
  assert.equal(await detachPromise, true);

  const after = harness.rerender();
  assert.equal(after.selected, "r1/hub-B");
  assert.equal(after.selectedRef.current, "r1/hub-B");
  assert.equal(after.navigationEpochRef.current, 1);
});

test("SW navigation A -> B -> A while resumeCandidate(C) is in flight does not steal focus to C", async (t) => {
  const sw = installMockServiceWorker();

  const runner = makeRunner("r1");
  const sessionA = makeSession("r1", "hub-A", "prov-A");
  const sessionB = makeSession("r1", "hub-B", "prov-B");
  const initialSnapshot: RemoteSnapshot = {
    cursor: 1,
    runners: [runner],
    sessions: [sessionA, sessionB],
  };

  let resolveConnect!: () => void;
  const requestWithIdentity: RemoteRequest = (async (pathName: string) => {
    if (pathName === "/plugins") return { plugins: [] };
    if (pathName.endsWith("/commands")) {
      await new Promise<void>((resolve) => {
        resolveConnect = resolve;
      });
      return {};
    }
    return { hello: runner.hello };
  }) as RemoteRequest;

  const harness = createHookHarness(
    ({ initialSelected }: { initialSelected: string }) => {
      const [selected, setSelected] = useState(initialSelected);
      const selectedRef = useRef(selected);
      selectedRef.current = selected;
      const navigationEpochRef = useRef(0);
      const selectUserSession = useCallback((next: string) => {
        navigationEpochRef.current += 1;
        selectedRef.current = next;
        setSelected(next);
      }, []);

      const [snapshot, setSnapshot] = useState(initialSnapshot);
      const snapshotRef = useRef(snapshot);
      snapshotRef.current = snapshot;
      const refresh = useRef(() => {});
      const refreshSessionDetail = useRef(() => {});
      const attempts = useRef(new Map<string, RemoteCommand>());
      const userSelectedProviderRef = useRef(false);
      const pendingLaunchPermissionRef = useRef(null);

      useRemoteAuxiliarySync({
        snapshot,
        snapshotRef,
        setSnapshot,
        requestWithIdentity,
        selected,
        setSelected: selectUserSession,
        settingsOpen: false,
        launchRunner: "r1",
        refresh,
        helloTtlMs: 30_000,
      });

      const launchState = useRemoteLaunch({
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
        attempts,
        requestWithIdentity,
        refresh,
        refreshSessionDetail,
        setError: () => {},
        selectedRef,
        navigationEpochRef,
        setSelectedRunnerId: () => {},
        setProviderFilter: () => {},
        userSelectedProviderRef,
        setPermissionMode: () => {},
        setPermissionModeTouched: () => {},
        pendingLaunchPermissionRef,
        setMobileDrawerOpen: () => {},
      });

      return {
        selected,
        selectedRef,
        navigationEpochRef,
        resumeCandidate: launchState.resumeCandidate,
      };
    },
    { initialSelected: "r1/hub-A" },
  );
  t.after(() => {
    try {
      harness.unmount();
    } finally {
      sw.restore();
    }
  });

  // Start resumeCandidate(C) while on A.
  const providerC = "cccccccc-2222-3333-4444-555555555555";
  const resumePromise = harness.result.resumeCandidate(
    "r1",
    "/work",
    providerC,
  );
  const epochAfterResumeStart = harness.result.navigationEpochRef.current;

  // User navigates A -> B (SW) -> A (SW), rendering between switches.
  sw.dispatchMessage({ type: "select-session", session: "r1/hub-B" });
  harness.rerender();
  assert.equal(harness.result.selected, "r1/hub-B");

  sw.dispatchMessage({ type: "select-session", session: "r1/hub-A" });
  harness.rerender();
  assert.equal(harness.result.selected, "r1/hub-A");
  assert.equal(
    harness.result.navigationEpochRef.current,
    epochAfterResumeStart + 2,
  );

  // Now resumeCandidate(C) resolves: epoch advanced, so it must NOT steal focus to C.
  resolveConnect();
  await resumePromise;

  const after = harness.rerender();
  assert.equal(after.selected, "r1/hub-A");
  assert.equal(after.selectedRef.current, "r1/hub-A");
  assert.equal(after.navigationEpochRef.current, epochAfterResumeStart + 2);
});

test("re-rendering with useCallback selectUserSession does not re-bind SW listener or re-send consume-pending-session", async (t) => {
  const sw = installMockServiceWorker();

  const initialSnapshot: RemoteSnapshot = {
    cursor: 1,
    runners: [],
    sessions: [],
  };
  const requestWithIdentity: RemoteRequest = (async () => ({
    plugins: [],
  })) as RemoteRequest;

  const harness = createHookHarness(
    ({ tick }: { tick: number }) => {
      const [selected, setSelected] = useState("");
      const selectedRef = useRef(selected);
      selectedRef.current = selected;
      const navigationEpochRef = useRef(0);
      const selectUserSession = useCallback((next: string) => {
        navigationEpochRef.current += 1;
        selectedRef.current = next;
        setSelected(next);
      }, []);

      const [snapshot, setSnapshot] = useState(initialSnapshot);
      const snapshotRef = useRef(snapshot);
      snapshotRef.current = snapshot;
      const refresh = useRef(() => {});

      useRemoteAuxiliarySync({
        snapshot,
        snapshotRef,
        setSnapshot,
        requestWithIdentity,
        selected,
        setSelected: selectUserSession,
        settingsOpen: false,
        launchRunner: "",
        refresh,
        helloTtlMs: 30_000,
      });

      return { tick, selectUserSession };
    },
    { tick: 0 },
  );
  t.after(() => {
    try {
      harness.unmount();
    } finally {
      sw.restore();
    }
  });

  await Promise.resolve();
  const initialCallback = harness.result.selectUserSession;

  assert.equal(sw.addListenerCalls, 1);
  assert.equal(sw.removeListenerCalls, 0);
  assert.deepEqual(sw.controllerPostMessages, [
    { type: "consume-pending-session" },
  ]);
  assert.deepEqual(sw.readyActivePostMessages, [
    { type: "consume-pending-session" },
  ]);

  // Trigger multiple re-renders.
  harness.rerender({ tick: 1 });
  harness.rerender({ tick: 2 });
  harness.rerender({ tick: 3 });
  await Promise.resolve();

  assert.equal(harness.result.selectUserSession, initialCallback);
  assert.equal(sw.addListenerCalls, 1);
  assert.equal(sw.removeListenerCalls, 0);
  assert.equal(sw.controllerPostMessages.length, 1);
  assert.equal(sw.readyActivePostMessages.length, 1);
});

test("RemoteConsole stabilizes selectUserSession with useCallback and passes it to useRemoteSync", () => {
  const source = fs.readFileSync(
    path.resolve(import.meta.dirname, "../src/components/RemoteConsole.tsx"),
    "utf8",
  );

  assert.match(
    source,
    /const selectUserSession = useCallback\(\(next: string\) => \{\s*navigationEpochRef\.current \+= 1;\s*selectedRef\.current = next;\s*setSelected\(next\);\s*\}, \[\]\);/,
    "RemoteConsole must wrap selectUserSession in useCallback(..., [])",
  );
  assert.match(
    source,
    /useRemoteSync\(\{[\s\S]*?\bsetSelected:\s*selectUserSession,[\s\S]*?\}\);/,
    "RemoteConsole must pass selectUserSession to useRemoteSync",
  );
});
