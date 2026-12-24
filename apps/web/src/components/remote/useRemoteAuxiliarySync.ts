import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type MutableRefObject,
} from "react";
import type {
  AgentPlugin,
  RemotePluginsResponse,
} from "@agent-pulse/contracts";
import type { PanelConfig } from "../../lib/config";
import { parseNotificationPresentedAt } from "../../lib/notifications";
import type {
  DiscoveryCandidate,
  RemoteRequest,
  RemoteRunner,
  RemoteRunnerHelloResponse,
  RemoteSnapshot,
} from "@xiaoran7/agenthub-remote-core/fold";
import {
  mergeAuthorizedWorkspaceIntoSnapshot,
  parseDirectSessionKey,
  resolveDirectSessionSelection,
  type ParsedDirectSessionKey,
} from "../../lib/remote-command-helpers";
import {
  RunnerHelloSyncController,
  mergeRunnerHelloEntries,
  type RunnerHelloEntry,
} from "../../lib/runner-hello-sync";
import { followContentStream } from "@xiaoran7/agenthub-remote-core/transport";
import { parseSessionRef, type SessionRef } from "../../lib/types";

export interface UseRemoteAuxiliarySyncParams {
  snapshot: RemoteSnapshot;
  snapshotRef: MutableRefObject<RemoteSnapshot>;
  setSnapshot: React.Dispatch<React.SetStateAction<RemoteSnapshot>>;
  requestWithIdentity: RemoteRequest;
  selected: string;
  setSelected: (value: string) => void;
  panelConfig?: PanelConfig | undefined;
  settingsOpen: boolean;
  launchRunner: string;
  refresh: MutableRefObject<() => void>;
  refreshSessionDetail: MutableRefObject<() => void>;
  helloTtlMs: number;
}

export function useRemoteAuxiliarySync({
  snapshot,
  snapshotRef,
  setSnapshot,
  requestWithIdentity,
  selected,
  setSelected,
  panelConfig,
  settingsOpen,
  launchRunner,
  refresh,
  refreshSessionDetail,
  helloTtlMs,
}: UseRemoteAuxiliarySyncParams) {
  const pendingPushSessionRef = useRef<SessionRef | null>(null);
  const pendingDirectSessionRef = useRef<ParsedDirectSessionKey | null>(null);
  const prevSelectedForPushRef = useRef(selected);

  const [notificationPresentedAt, setNotificationPresentedAt] = useState<
    number | undefined
  >(undefined);
  const [helloEntries, setHelloEntries] = useState<
    Record<string, RunnerHelloEntry>
  >({});
  const helloSyncRef = useRef<RunnerHelloSyncController | null>(null);
  const [pluginsResponse, setPluginsResponse] =
    useState<RemotePluginsResponse | null>(null);

  useEffect(() => {
    if (prevSelectedForPushRef.current !== selected) {
      prevSelectedForPushRef.current = selected;
      pendingPushSessionRef.current = null;
      pendingDirectSessionRef.current = null;
    }
  }, [selected]);

  const runners = useMemo<RemoteRunner[]>(
    () => mergeRunnerHelloEntries(snapshot.runners, helloEntries),
    [snapshot.runners, helloEntries],
  );

  useEffect(() => {
    setHelloEntries({});
    const controller = new RunnerHelloSyncController({
      fetcher: (id, signal) =>
        requestWithIdentity<RemoteRunnerHelloResponse>(
          `/runners/${encodeURIComponent(id)}/hello`,
          undefined,
          25000,
          undefined,
          signal,
        ),
      onChange: setHelloEntries,
      ttlMs: helloTtlMs,
    });
    helloSyncRef.current = controller;
    return () => {
      controller.dispose();
      if (helloSyncRef.current === controller) {
        helloSyncRef.current = null;
      }
    };
  }, [requestWithIdentity, helloTtlMs]);

  useEffect(() => {
    const targets = snapshot.runners
      .filter((runner) => !runner.revoked)
      .map((runner) => ({
        runnerId: runner.runner_id,
        hasThinHello: runner.hello !== null,
        hostGeneration: runner.hello?.host_generation ?? null,
      }));
    helloSyncRef.current?.sync(targets);
  }, [snapshot.runners, requestWithIdentity]);

  useEffect(() => {
    if (typeof document === "undefined") return;
    const onVisibilityChange = () => {
      if (!document.hidden) {
        refresh.current();
        refreshSessionDetail.current();
      }
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [refresh, refreshSessionDetail]);

  useEffect(() => {
    if (!("serviceWorker" in navigator)) return;
    const onMessage = (event: MessageEvent) => {
      const presentedAt = parseNotificationPresentedAt(event.data);
      if (presentedAt !== undefined) setNotificationPresentedAt(presentedAt);
      if (
        event.data &&
        typeof event.data === "object" &&
        event.data.type === "select-session"
      ) {
        const rawSession = event.data.session;
        if (typeof rawSession === "string") {
          const parsedDirect = parseDirectSessionKey(rawSession);
          if (!parsedDirect) return;
          pendingPushSessionRef.current = null;
          const resolved = resolveDirectSessionSelection(
            parsedDirect,
            snapshotRef.current.sessions,
          );
          if (resolved) {
            pendingDirectSessionRef.current = null;
            setSelected(resolved);
          } else {
            pendingDirectSessionRef.current = parsedDirect;
            refresh.current();
          }
        } else {
          const parsed = parseSessionRef(rawSession);
          if (parsed) {
            const found = snapshotRef.current.sessions.find(
              (s) =>
                s.runner_id === parsed.device_id &&
                s.binding.provider_session_id === parsed.agent_session_id,
            );
            if (found) {
              pendingPushSessionRef.current = null;
              setSelected(`${found.runner_id}/${found.binding.hub_session_id}`);
            } else {
              pendingPushSessionRef.current = parsed;
            }
          }
        }
      }
    };
    navigator.serviceWorker.addEventListener("message", onMessage);
    navigator.serviceWorker.controller?.postMessage({
      type: "consume-pending-session",
    });
    void navigator.serviceWorker.ready
      .then((reg) =>
        reg.active?.postMessage({ type: "consume-pending-session" }),
      )
      .catch(() => undefined);
    return () =>
      navigator.serviceWorker.removeEventListener("message", onMessage);
  }, [setSelected, snapshotRef, refresh]);

  useEffect(() => {
    const pendingDirect = pendingDirectSessionRef.current;
    if (pendingDirect) {
      const resolved = resolveDirectSessionSelection(
        pendingDirect,
        snapshot.sessions,
      );
      if (resolved) {
        pendingDirectSessionRef.current = null;
        setSelected(resolved);
        return;
      }
    }
    const pending = pendingPushSessionRef.current;
    if (!pending) return;
    const found = snapshot.sessions.find(
      (s) =>
        s.runner_id === pending.device_id &&
        s.binding.provider_session_id === pending.agent_session_id,
    );
    if (found) {
      pendingPushSessionRef.current = null;
      setSelected(`${found.runner_id}/${found.binding.hub_session_id}`);
    }
  }, [snapshot.sessions, setSelected]);

  useEffect(() => {
    let cancelled = false;
    const loadPlugins = () => {
      requestWithIdentity<RemotePluginsResponse>("/plugins")
        .then((res) => {
          if (!cancelled && res && Array.isArray(res.plugins)) {
            setPluginsResponse(res);
          }
        })
        .catch(() => {});
    };
    loadPlugins();
    const unfollowPlugins = followContentStream({
      gatewayBase: panelConfig?.gatewayBase ?? "",
      event: "plugins",
      onChange: () => {
        if (!cancelled) loadPlugins();
      },
    });
    return () => {
      cancelled = true;
      unfollowPlugins();
    };
  }, [requestWithIdentity, settingsOpen, panelConfig?.gatewayBase]);

  const plugins = useMemo(() => {
    if (!pluginsResponse) return [];
    if (launchRunner && Array.isArray(pluginsResponse.runners)) {
      const snap = pluginsResponse.runners.find(
        (r) => r.runner === launchRunner,
      );
      if (snap) return snap.plugins;
      if (pluginsResponse.runners.length > 0) return [];
    }
    return pluginsResponse.plugins;
  }, [pluginsResponse, launchRunner]);

  const allKnownPlugins = useMemo(() => {
    if (!pluginsResponse) return [];
    const merged = new Map<string, AgentPlugin>();
    for (const r of pluginsResponse.runners ?? []) {
      for (const p of r.plugins) {
        if (!merged.has(p.id)) merged.set(p.id, p);
      }
    }
    for (const p of pluginsResponse.plugins) {
      if (!merged.has(p.id)) merged.set(p.id, p);
    }
    return [...merged.values()];
  }, [pluginsResponse]);

  const discovered = useMemo(() => {
    const candidates = new Map<string, DiscoveryCandidate>();
    for (const r of runners) {
      if (r.revoked) continue;
      for (const candidate of r.hello?.discovery?.candidates ?? [])
        candidates.set(
          `${r.runner_id}/${candidate.provider_session_id}`,
          candidate,
        );
    }
    return candidates;
  }, [runners]);

  const authorizeWorkspaceLocally = (
    runnerId: string,
    workspaceId: string,
    label?: string,
  ) => {
    setSnapshot((prev) =>
      mergeAuthorizedWorkspaceIntoSnapshot(prev, runnerId, workspaceId, label),
    );
    helloSyncRef.current?.authorizeWorkspace(runnerId, workspaceId, label);
  };

  const invalidateRunnerHello = (runnerIds: readonly string[]) => {
    helloSyncRef.current?.invalidate(runnerIds);
  };

  return {
    runners,
    helloEntries,
    notificationPresentedAt,
    plugins,
    allKnownPlugins,
    discovered,
    authorizeWorkspaceLocally,
    invalidateRunnerHello,
  };
}
