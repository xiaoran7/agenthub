import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type MutableRefObject,
} from "react";
import type { RemoteCommand } from "@agent-pulse/contracts/remote";
import type { AgentPlugin } from "@agent-pulse/contracts";
import {
  captureNavigationIntent,
  shouldApplyAsyncSessionSwitch,
  type NavigationIntentSnapshot,
} from "../../lib/remote-command-helpers";
import { buildLaunchConnectCommand } from "../../lib/remote-ux-helpers";
import { safeRandomUUID } from "../../lib/uuid";
import {
  extractCommandAttachmentImages,
  remoteError,
  type MessageImage,
  type RemoteAttachment,
  type RemotePermissionMode,
  type RemoteRequest,
  type RemoteRunner,
  type RemoteSnapshot,
} from "@xiaoran7/agenthub-remote-core/fold";
import type { ProviderKind } from "../../lib/session-tree";
import {
  CORE_LAUNCH_AGENTS,
  type LaunchAgentType,
} from "../remote-console-constants";
import {
  buildLaunchModelOptions,
  buildLaunchSessionOptions,
  buildLaunchWorkspaceOptions,
  buildOnlineDeviceOptions,
  isCodexThreadId,
  attachmentsFit,
  readSelectedAttachments,
} from "./remote-model-options";
import type { EffortLevel } from "./useRemoteComposer";

export interface AvailableLaunchAgent {
  value: string;
  label: string;
  catalog: readonly string[];
}

function isGatewayPlugin(plugin: AgentPlugin | undefined): boolean {
  return plugin?.category?.trim().toLowerCase() === "gateway";
}

function isLaunchablePlugin(plugin: AgentPlugin): boolean {
  return (
    plugin.installed !== false &&
    plugin.enabled &&
    plugin.runtimeStatus !== "disabled" &&
    plugin.available !== false &&
    !isGatewayPlugin(plugin) &&
    plugin.capabilities?.launch !== false
  );
}

export function resolveAvailableLaunchAgents(
  runnerInfo: RemoteRunner | undefined,
  plugins: AgentPlugin[],
): AvailableLaunchAgent[] {
  const probed = runnerInfo?.hello?.available_agents;
  const runnerId = runnerInfo?.runner_id;
  const scopedPlugins = runnerId
    ? plugins.filter((plugin) => !plugin.runner || plugin.runner === runnerId)
    : plugins;
  const coreByValue = new Map<string, (typeof CORE_LAUNCH_AGENTS)[number]>(
    CORE_LAUNCH_AGENTS.map((item) => [item.value, item]),
  );
  const pluginById = new Map<string, AgentPlugin>();
  for (const plugin of scopedPlugins) {
    const existing = pluginById.get(plugin.id);
    if (
      !existing ||
      (runnerId && plugin.runner === runnerId && !existing.runner)
    ) {
      pluginById.set(plugin.id, plugin);
    }
  }
  if (Array.isArray(probed) && probed.length > 0) {
    const list: Array<{
      value: string;
      label: string;
      catalog: readonly string[];
    }> = [];
    const seen = new Set<string>();
    for (const agent of probed) {
      if (!agent.launchable || !agent.id || seen.has(agent.id)) continue;
      const plugin =
        pluginById.get(agent.id) ??
        (agent.id.startsWith("plugin:")
          ? pluginById.get(agent.id.slice("plugin:".length))
          : undefined);
      if (plugin && !isLaunchablePlugin(plugin)) continue;
      seen.add(agent.id);
      const core = coreByValue.get(agent.id);
      list.push({
        value: agent.id,
        label:
          agent.label ||
          core?.label ||
          plugin?.displayName ||
          plugin?.name ||
          agent.id,
        catalog: core
          ? core.catalog
          : plugin
            ? [plugin.id, ...(plugin.aliases ?? [])]
            : [agent.id],
      });
    }
    if (list.length > 0) return list;
  }
  const list: Array<{
    value: string;
    label: string;
    catalog: readonly string[];
  }> = [...CORE_LAUNCH_AGENTS];
  const seen = new Set<string>(list.map((item) => item.value));
  for (const plugin of pluginById.values()) {
    if (isLaunchablePlugin(plugin) && !seen.has(plugin.id)) {
      seen.add(plugin.id);
      list.push({
        value: plugin.id,
        label: plugin.displayName || plugin.name || plugin.id,
        catalog: [plugin.id, ...(plugin.aliases ?? [])],
      });
    }
  }
  return list;
}

function mapProviderFilterToAgent(
  providerFilter: ProviderKind,
): LaunchAgentType {
  if (providerFilter === "claude" || providerFilter === "claude_desktop") {
    return "claude_code";
  }
  if (providerFilter === "antigravity") return "antigravity";
  if (providerFilter !== "all" && providerFilter !== "codex") {
    return providerFilter;
  }
  return "codex";
}

export interface UseRemoteLaunchParams {
  snapshot: RemoteSnapshot;
  runners: RemoteRunner[];
  plugins: AgentPlugin[];
  runner: string;
  setRunner: (id: string) => void;
  selected: string;
  onSelectSession: (key: string) => void;
  activeRunnerId: string;
  providerFilter: ProviderKind;
  isMobile: boolean;
  attempts: MutableRefObject<Map<string, RemoteCommand>>;
  requestWithIdentity: RemoteRequest;
  refresh: MutableRefObject<() => void>;
  refreshSessionDetail: MutableRefObject<() => void>;
  setError: (msg: string) => void;
  selectedRef: MutableRefObject<string>;
  navigationEpochRef: MutableRefObject<number>;
  setSelectedRunnerId: (id: string) => void;
  setProviderFilter: (provider: ProviderKind) => void;
  userSelectedProviderRef: MutableRefObject<boolean>;
  setPermissionMode: (mode: RemotePermissionMode) => void;
  setPermissionModeTouched: (touched: boolean) => void;
  pendingLaunchPermissionRef: MutableRefObject<{
    sessionKey: string;
    mode: RemotePermissionMode;
  } | null>;
  setMobileDrawerOpen: (open: boolean) => void;
  onSeedSessionDraft?:
    | ((
        sessionKey: string,
        text: string,
        attachments?: RemoteAttachment[],
      ) => void)
    | undefined;
  onSeedOptimisticPrompt?:
    | ((
        sessionKey: string,
        clientCmdId: string,
        text: string,
        images?: MessageImage[],
      ) => void)
    | undefined;
}

export function useRemoteLaunch({
  snapshot,
  runners,
  plugins,
  runner,
  setRunner,
  selected,
  onSelectSession,
  activeRunnerId,
  providerFilter,
  isMobile,
  attempts,
  requestWithIdentity,
  refresh,
  refreshSessionDetail,
  setError,
  selectedRef,
  navigationEpochRef,
  setSelectedRunnerId,
  setProviderFilter,
  userSelectedProviderRef,
  setPermissionMode,
  setPermissionModeTouched,
  pendingLaunchPermissionRef,
  setMobileDrawerOpen,
  onSeedSessionDraft,
  onSeedOptimisticPrompt,
}: UseRemoteLaunchParams) {
  const [workspace, setWorkspace] = useState("");
  const [agentType, setAgentType] = useState<LaunchAgentType>("codex");
  const [model, setModel] = useState("");
  const [effort, setEffort] = useState<EffortLevel>("default");
  const [sandbox, setSandbox] = useState<"read-only" | "workspace-write">(
    "workspace-write",
  );
  const [launchPermissionMode, setLaunchPermissionMode] =
    useState<RemotePermissionMode>("default");
  const [nativeId, setNativeId] = useState("");
  const [initialPrompt, setInitialPrompt] = useState("");
  const [attachments, setAttachments] = useState<RemoteAttachment[]>([]);
  const [focusEpoch, setFocusEpoch] = useState(0);
  const [launchBusy, setLaunchBusy] = useState(false);
  const [resumingCandidateKey, setResumingCandidateKey] = useState<
    string | null
  >(null);

  const prevActiveRunnerRef = useRef(activeRunnerId);
  const prevProviderFilterRef = useRef(providerFilter);
  const snapshotRef = useRef(snapshot);
  snapshotRef.current = snapshot;
  const pendingStaleSelectedRef = useRef<NavigationIntentSnapshot | null>(null);

  useEffect(() => {
    const pending = pendingStaleSelectedRef.current;
    if (!pending) return;
    if (
      !shouldApplyAsyncSessionSwitch(
        pending,
        selectedRef.current,
        navigationEpochRef.current,
      )
    ) {
      pendingStaleSelectedRef.current = null;
      return;
    }
    const stillExists = snapshot.sessions.some(
      (item) =>
        `${item.runner_id}/${item.binding.hub_session_id}` ===
        pending.selectedAtStart,
    );
    if (!stillExists) {
      pendingStaleSelectedRef.current = null;
      onSelectSession("");
    }
  }, [
    snapshot.sessions,
    selected,
    selectedRef,
    navigationEpochRef,
    onSelectSession,
  ]);

  const runnerInfo = runners.find((item) => item.runner_id === runner);

  const availableLaunchAgents = useMemo(
    () => resolveAvailableLaunchAgents(runnerInfo, plugins),
    [runnerInfo, plugins],
  );

  const launchAgentOptions = useMemo(
    () => availableLaunchAgents.map(({ value, label }) => ({ value, label })),
    [availableLaunchAgents],
  );

  useEffect(() => {
    if (!availableLaunchAgents.some((a) => a.value === agentType)) {
      setAgentType(availableLaunchAgents[0]?.value ?? "codex");
    }
  }, [availableLaunchAgents, agentType]);

  const onlineDeviceOptions = useMemo(
    () => buildOnlineDeviceOptions(runners),
    [runners],
  );
  const launchWorkspaceOptions = useMemo(
    () => buildLaunchWorkspaceOptions(runnerInfo),
    [runnerInfo],
  );
  const launchSessionOptions = useMemo(
    () => buildLaunchSessionOptions(runnerInfo, workspace, plugins),
    [runnerInfo, workspace, plugins],
  );
  const launchModelOptions = useMemo(
    () => buildLaunchModelOptions(runnerInfo, agentType, availableLaunchAgents),
    [runnerInfo, agentType, availableLaunchAgents],
  );

  // Auto-keep inline launch runner synced with online hosts and sidebar selection.
  useEffect(() => {
    const activeRunners = runners.filter((item) => !item.revoked);
    if (activeRunners.length === 0) {
      if (runner) setRunner("");
      return;
    }
    const sidebarChanged = prevActiveRunnerRef.current !== activeRunnerId;
    prevActiveRunnerRef.current = activeRunnerId;
    if (sidebarChanged && activeRunnerId) {
      const target = activeRunners.find(
        (item) => item.runner_id === activeRunnerId,
      );
      if (target && target.runner_id !== runner) {
        setRunner(target.runner_id);
        setWorkspace(target.hello?.workspaces[0] ?? "");
        setNativeId("");
        setModel("");
        return;
      }
    }
    const current = activeRunners.find((item) => item.runner_id === runner);
    const hasBetterOnline = activeRunners.find(
      (item) => item.online && (item.hello?.workspaces.length ?? 0) > 0,
    );
    const anyOnline = activeRunners.find((item) => item.online);
    if (!current || (!current.online && anyOnline)) {
      const activeMatch = activeRunners.find(
        (item) => item.runner_id === activeRunnerId && item.online,
      );
      const next =
        activeMatch ?? hasBetterOnline ?? anyOnline ?? activeRunners[0];
      if (next && next.runner_id !== runner) {
        setRunner(next.runner_id);
        setWorkspace(next.hello?.workspaces[0] ?? "");
        setNativeId("");
        setModel("");
      }
    }
  }, [runners, activeRunnerId, runner, setRunner]);

  // Auto-fill workspace when the selected host's hello workspaces arrive or change.
  useEffect(() => {
    const authorized = runnerInfo?.hello?.workspaces ?? [];
    if (authorized.length === 0) {
      if (workspace) setWorkspace("");
      return;
    }
    if (!workspace || !authorized.includes(workspace)) {
      setWorkspace(authorized[0] ?? "");
    }
  }, [runnerInfo, workspace]);

  // Keep engine synced when switching sidebar Agent filter on the inline launch stage.
  useEffect(() => {
    const filterChanged = prevProviderFilterRef.current !== providerFilter;
    prevProviderFilterRef.current = providerFilter;
    if (!filterChanged || selected || providerFilter === "all") return;
    const mapped = mapProviderFilterToAgent(providerFilter);
    if (
      mapped !== agentType &&
      availableLaunchAgents.some((a) => a.value === mapped)
    ) {
      setAgentType(mapped);
      setModel("");
    }
  }, [providerFilter, selected, agentType, availableLaunchAgents]);

  const handleFilesSelected = async (fileList: FileList | File[]) => {
    const loaded = await readSelectedAttachments(fileList, setError);
    if (loaded.length === 0) return;
    setAttachments((prev) => {
      const merged = [...prev, ...loaded];
      return attachmentsFit(merged, setError) ? merged : prev;
    });
  };

  const removeAttachment = (index: number) => {
    setAttachments((prev) => prev.filter((_, i) => i !== index));
  };

  const openLaunchModal = (preferredWorkspace?: string) => {
    const available = runners.find(
      (item) => !item.revoked && item.online && item.hello?.workspaces.length,
    );
    const nextRunnerId =
      activeRunnerId || available?.runner_id || runners[0]?.runner_id || "";
    const rInfo = runners.find(
      (r) => !r.revoked && r.runner_id === nextRunnerId,
    );
    const authorized = rInfo?.hello?.workspaces ?? [];
    const nextWorkspace =
      preferredWorkspace && authorized.includes(preferredWorkspace)
        ? preferredWorkspace
        : workspace && nextRunnerId === runner && authorized.includes(workspace)
          ? workspace
          : (authorized[0] ?? "");
    const mappedAgent = mapProviderFilterToAgent(providerFilter);
    if (availableLaunchAgents.some((a) => a.value === mappedAgent)) {
      setAgentType(mappedAgent);
    } else if (availableLaunchAgents[0]) {
      setAgentType(availableLaunchAgents[0].value as LaunchAgentType);
    }
    setRunner(nextRunnerId);
    setWorkspace(nextWorkspace);
    setNativeId("");
    setModel("");
    setEffort("default");
    setInitialPrompt("");
    setAttachments([]);
    setError("");
    if (isMobile) setMobileDrawerOpen(false);
    if (selectedRef.current) {
      onSelectSession("");
    }
    setFocusEpoch((n) => n + 1);
  };

  const launch = async () => {
    const launchRunner = runners.find((item) => item.runner_id === runner);
    const generation = launchRunner?.hello?.host_generation;
    if (!runner || !workspace || !generation || !launchRunner?.online) return;
    navigationEpochRef.current += 1;
    const navIntent = captureNavigationIntent(
      selectedRef.current,
      navigationEpochRef.current,
    );
    setLaunchBusy(true);
    setError("");
    const trimmedPrompt = initialPrompt.trim();
    const currentAttachments = [...attachments];
    const attachmentSignature = currentAttachments.map(
      (att) => `${att.name}:${att.media_type}:${att.data.length}`,
    );
    const attemptKey = JSON.stringify([
      "launch",
      runner,
      workspace,
      nativeId,
      agentType,
      sandbox,
      launchPermissionMode,
      model,
      effort,
      trimmedPrompt,
      attachmentSignature,
      generation,
    ]);
    const existingSession = nativeId
      ? snapshot.sessions.find(
          (s) =>
            s.runner_id === runner &&
            s.binding.provider_session_id === nativeId,
        )
      : undefined;
    const built = buildLaunchConnectCommand({
      clientCmdId: safeRandomUUID(),
      hubSessionId: existingSession?.binding.hub_session_id ?? safeRandomUUID(),
      hostGeneration: generation,
      workspacePath: workspace,
      agentType,
      nativeId,
      isCodexThread: isCodexThreadId(nativeId.trim()),
      supportsCodexControl: launchRunner?.codex_session_control === true,
      supportsConnectInitialPrompt:
        launchRunner?.connect_initial_prompt === true,
      sandbox,
      launchPermissionMode,
      model,
      effort,
      initialPrompt: trimmedPrompt,
      attachments: currentAttachments,
    });
    const command = attempts.current.get(attemptKey) ?? built.command;
    attempts.current.set(attemptKey, command);
    try {
      await requestWithIdentity(
        `/runners/${encodeURIComponent(runner)}/commands`,
        command,
      );
      attempts.current.delete(attemptKey);
      setInitialPrompt("");
      setAttachments([]);
      setNativeId("");
      if (
        !shouldApplyAsyncSessionSwitch(
          navIntent,
          selectedRef.current,
          navigationEpochRef.current,
        )
      ) {
        refresh.current();
        return;
      }
      setSelectedRunnerId(runner);
      if (!nativeId) {
        const nextProvider: ProviderKind =
          agentType === "claude_code"
            ? "claude"
            : agentType === "antigravity"
              ? "antigravity"
              : agentType === "codex"
                ? "codex"
                : agentType;
        userSelectedProviderRef.current = true;
        setProviderFilter(nextProvider);
      }
      const launchedKey = `${runner}/${command.hub_session_id}`;
      pendingLaunchPermissionRef.current = {
        sessionKey: launchedKey,
        mode: launchPermissionMode,
      };
      setPermissionMode(launchPermissionMode);
      setPermissionModeTouched(launchPermissionMode !== "default");
      if (
        (built.fallbackDraftText ||
          built.fallbackDraftAttachments.length > 0) &&
        onSeedSessionDraft
      ) {
        onSeedSessionDraft(
          launchedKey,
          built.fallbackDraftText ?? "",
          built.fallbackDraftAttachments,
        );
      } else if (
        (trimmedPrompt || currentAttachments.length > 0) &&
        command.command.action === "connect" &&
        command.command.initial_prompt &&
        onSeedOptimisticPrompt
      ) {
        const { images: optimisticImages, nonImageLabels } =
          extractCommandAttachmentImages(currentAttachments);
        const optimisticText = trimmedPrompt || nonImageLabels.join(" ");
        onSeedOptimisticPrompt(
          launchedKey,
          command.client_cmd_id,
          optimisticText,
          optimisticImages,
        );
      }
      onSelectSession(launchedKey);
      if (isMobile) setMobileDrawerOpen(false);
      refresh.current();
    } catch (err) {
      if (!(err instanceof Error) || err.name === "RemoteRequestRejected") {
        attempts.current.delete(attemptKey);
      }
      setError(remoteError(err));
    } finally {
      setLaunchBusy(false);
    }
  };

  const resumeCandidate = async (
    targetRunnerId: string,
    targetWorkspace: string,
    providerSessionId: string,
  ) => {
    const runnerObj = runners.find((item) => item.runner_id === targetRunnerId);
    const generation = runnerObj?.hello?.host_generation;
    if (!runnerObj || !generation || launchBusy) return;
    pendingStaleSelectedRef.current = null;
    navigationEpochRef.current += 1;
    const navIntent = captureNavigationIntent(
      selectedRef.current,
      navigationEpochRef.current,
    );
    const candidateKey = `${targetRunnerId}/${providerSessionId}`;
    setResumingCandidateKey(candidateKey);
    setLaunchBusy(true);
    setError("");
    const attemptKey = JSON.stringify([
      "launch",
      targetRunnerId,
      targetWorkspace,
      providerSessionId,
      "read-only",
      "",
      generation,
    ]);
    const existingSession = snapshot.sessions.find(
      (s) =>
        s.runner_id === targetRunnerId &&
        s.binding.provider_session_id === providerSessionId,
    );
    const preferPreview =
      (runnerObj.codex_session_control && isCodexThreadId(providerSessionId)) ||
      runnerObj.universal_preview === true;
    const command =
      attempts.current.get(attemptKey) ??
      ({
        client_cmd_id: safeRandomUUID(),
        hub_session_id:
          existingSession?.binding.hub_session_id ??
          (isCodexThreadId(providerSessionId)
            ? providerSessionId
            : safeRandomUUID()),
        host_generation: generation,
        command: {
          action: "connect",
          mode: preferPreview ? "preview" : "resume",
          workspace_path: targetWorkspace,
          sandbox: "read-only",
          approval_policy: "untrusted",
          provider_session_id: providerSessionId,
        },
      } satisfies RemoteCommand);
    attempts.current.set(attemptKey, command);
    try {
      await requestWithIdentity(
        `/runners/${encodeURIComponent(targetRunnerId)}/commands`,
        command,
      );
      attempts.current.delete(attemptKey);
      if (
        !shouldApplyAsyncSessionSwitch(
          navIntent,
          selectedRef.current,
          navigationEpochRef.current,
        )
      ) {
        refresh.current();
        return;
      }
      onSelectSession(`${targetRunnerId}/${command.hub_session_id}`);
      refresh.current();
      refreshSessionDetail.current();
    } catch (err) {
      if (!(err instanceof Error) || err.name === "RemoteRequestRejected") {
        attempts.current.delete(attemptKey);
      }
      setError(remoteError(err));
      const currentSelected = selectedRef.current;
      if (
        currentSelected &&
        shouldApplyAsyncSessionSwitch(
          navIntent,
          currentSelected,
          navigationEpochRef.current,
        )
      ) {
        const stillExists = snapshotRef.current.sessions.some(
          (item) =>
            `${item.runner_id}/${item.binding.hub_session_id}` ===
            currentSelected,
        );
        if (!stillExists) {
          onSelectSession("");
        } else {
          pendingStaleSelectedRef.current = navIntent;
        }
      }
    } finally {
      setLaunchBusy(false);
      setResumingCandidateKey(null);
    }
  };

  return {
    workspace,
    setWorkspace,
    agentType,
    setAgentType,
    model,
    setModel,
    effort,
    setEffort,
    sandbox,
    setSandbox,
    launchPermissionMode,
    setLaunchPermissionMode,
    nativeId,
    setNativeId,
    initialPrompt,
    setInitialPrompt,
    attachments,
    handleFilesSelected,
    removeAttachment,
    focusEpoch,
    launchBusy,
    resumingCandidateKey,
    launchAgentOptions,
    onlineDeviceOptions,
    launchWorkspaceOptions,
    launchSessionOptions,
    launchModelOptions,
    openLaunchModal,
    launch,
    resumeCandidate,
  };
}
