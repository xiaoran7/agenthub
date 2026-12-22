import {
  buildTreeSubagentIndex,
  formatFallbackTitle,
  isKnownSubagentSession,
  type DiscoverySubagent,
  type SubagentLink,
  getProviderInfo,
  sanitizeSessionTitle,
  stripPathPrefix,
  workspaceLabel,
} from "./session-tree-helpers";
export {
  formatFallbackTitle,
  getProviderInfo,
  sanitizeSessionTitle,
  workspaceLabel,
};

/**
 * Session tree grouping for the Remote Console sidebar.
 *
 * The tree is a four-level file-folder hierarchy:
 *   device -> agent -> workspace -> session
 *
 * A device is one physical computer (a Runner). An agent is the official
 * Runtime hosting the session (Codex, Claude Code, ZCode, ...). A workspace is
 * an authorized directory the Host may operate in, and a session is one
 * conversation. Every session belongs to exactly one of each, so the tree is a
 * strict partition and no session can appear twice.
 */

export type ProviderKind =
  | "codex"
  | "claude"
  | "claude_desktop"
  | "antigravity"
  | "deepseek_harness"
  | (string & {});

export interface ProviderDescriptor {
  type: ProviderKind;
  name: string;
  badgeClass: string;
}

export interface PluginTreeHint {
  id: string;
  name?: string | undefined;
  displayName?: string | undefined;
  sessionPrefix?: string | undefined;
  sessionPrefixes?: ReadonlyArray<string> | undefined;
  aliases?: ReadonlyArray<string> | undefined;
}

/** Ordering used for agent folders: 5 native core engines first, then plugins alphabetically. */
const NATIVE_PROVIDER_ORDER: Record<string, number> = {
  codex: 0,
  claude: 1,
  claude_desktop: 2,
  antigravity: 3,
  deepseek_harness: 4,
};

function providerSortRank(provider: ProviderKind): number {
  return NATIVE_PROVIDER_ORDER[provider] ?? 5;
}

/**
 * A single explicit collator for every sort in this module. `localeCompare`
 * without a fixed locale is host-ICU dependent, which would make the sidebar
 * order differ between the user's browser and CI.
 */
const collator = new Intl.Collator("zh-Hans-CN", {
  numeric: true,
  sensitivity: "base",
});

function isPrintableAscii(s: string): boolean {
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 0x20 || c > 0x7e) return false;
  }
  return true;
}

/**
 * Natural case-insensitive ASCII comparator matching `Intl.Collator("zh-Hans-CN",
 * { numeric: true, sensitivity: "base" })` for pure ASCII labels while avoiding
 * ICU collation overhead on hot sidebar tree rebuilds. Falls back to `collator`
 * whenever either string contains non-ASCII characters or punctuation edge cases.
 */
function compareNatural(a: string, b: string): number {
  if (a === b) return 0;
  if (!isPrintableAscii(a) || !isPrintableAscii(b)) {
    return collator.compare(a, b);
  }
  let ia = 0;
  let ib = 0;
  const la = a.length;
  const lb = b.length;
  while (ia < la && ib < lb) {
    let ca = a.charCodeAt(ia);
    let cb = b.charCodeAt(ib);
    const da = ca >= 48 && ca <= 57;
    const db = cb >= 48 && cb <= 57;
    if (da && db) {
      let na = 0;
      let startA = ia;
      while (ia < la) {
        const d = a.charCodeAt(ia) - 48;
        if (d < 0 || d > 9) break;
        na = na * 10 + d;
        ia++;
      }
      let nb = 0;
      let startB = ib;
      while (ib < lb) {
        const d = b.charCodeAt(ib) - 48;
        if (d < 0 || d > 9) break;
        nb = nb * 10 + d;
        ib++;
      }
      if (ia - startA > 15 || ib - startB > 15) {
        return collator.compare(a, b);
      }
      if (na !== nb) return na - nb;
      continue;
    }
    if (ca >= 65 && ca <= 90) ca += 32;
    if (cb >= 65 && cb <= 90) cb += 32;
    if (ca !== cb) {
      // Only handle safe ASCII alphanumeric / space directly; delegate punctuation ordering to ICU.
      const safeA =
        ca === 32 || (ca >= 48 && ca <= 57) || (ca >= 97 && ca <= 122);
      const safeB =
        cb === 32 || (cb >= 48 && cb <= 57) || (cb >= 97 && cb <= 122);
      if (!safeA || !safeB) return collator.compare(a, b);
      return ca - cb;
    }
    ia++;
    ib++;
  }
  return la - lb;
}

const byLabel = (a: { label: string }, b: { label: string }): number =>
  compareNatural(a.label, b.label);

/**
 * The tree shows the workspace name (the folder), not the full path, because
 * the full path is long and mostly noise in a narrow sidebar. The full path
 * stays available as the row's tooltip.
 */
export function workspaceTooltip(workspaceId: string): string {
  return stripPathPrefix(workspaceId);
}

/**
 * Present a device with a friendly name.
 *
 * The device id is a key, not a label: it stays in the backend and out of
 * the tree. The name the Runner advertises is what the console shows. Only a
 * Runner that has not advertised a name yet falls back to the id, and then
 * only its last few characters, so two such machines stay tellable apart.
 */
export function getDeviceLabel(
  runnerId: string,
  hello?: {
    device_name?: unknown;
  } | null,
): string {
  if (
    hello !== null &&
    hello !== undefined &&
    typeof hello.device_name === "string" &&
    hello.device_name.trim() !== ""
  ) {
    return hello.device_name.trim();
  }
  return `电脑 · ${runnerId.slice(-6)}`;
}

export interface TreeSessionBase {
  key: string;
  runnerId: string;
  /**
   * The Provider's own session id. Carried explicitly rather than parsed back
   * out of `key`, because a provider id may itself contain a `/`.
   */
  providerSessionId: string;
  workspaceId: string;
  title: string;
  model?: string | null | undefined;
  inputTokens?: number | null | undefined;
  completionTokens?: number | null | undefined;
  cacheReadTokens?: number | null | undefined;
  cacheWriteTokens?: number | null | undefined;
  totalTokens?: number | null | undefined;
  lastActivityAtMs?: number | null | undefined;
  subagents?: ReadonlyArray<SubagentLink> | undefined;
}

export type TreeSessionItem =
  | (TreeSessionBase & {
      kind: "active";
      provider: ProviderDescriptor;
      /**
       * The stable cross-client id (`${runnerId}/${hubSessionId}`) the Web
       * console selects by. It differs from `key`, which is keyed by the
       * Provider's own session id so a discovery candidate can share it.
       */
      sessionKey: string;
      /** A session under live Host control. */
      session: {
        online: boolean;
        control_connected: boolean;
        execution_state: string;
      };
    })
  | (TreeSessionBase & {
      kind: "candidate";
      provider: ProviderDescriptor;
      /** Read-only discovery metadata; resumable unless the Host says not. */
      candidate: {
        resumable?: boolean;
        executionState?: string | null | undefined;
      };
    });

export interface WorkspaceGroup {
  id: string;
  label: string;
  items: TreeSessionItem[];
}

export interface AgentGroup {
  provider: ProviderKind;
  label: string;
  badgeClass: string;
  workspaces: WorkspaceGroup[];
  totalCount: number;
}

export interface DeviceGroup {
  runnerId: string;
  label: string;
  online: boolean;
  workspaces: AgentGroup[];
  totalCount: number;
}

export interface TreeInput {
  /** Session id -> provider metadata, keyed `${runnerId}/${providerSessionId}`. */
  discovered: Map<
    string,
    {
      provider?: string | undefined;
      model?: string | null | undefined;
      input_tokens?: number | null | undefined;
      completion_tokens?: number | null | undefined;
      cache_read_tokens?: number | null | undefined;
      cache_write_tokens?: number | null | undefined;
      total_tokens?: number | null | undefined;
      last_activity_at_ms?: number | null | undefined;
      subagents?: DiscoverySubagent[] | undefined;
    }
  >;
  /** Devices seen by the Gateway, including those with no sessions. */
  devices: Array<{
    runner_id: string;
    online: boolean;
    hello?: { hostname?: unknown; device_name?: unknown } | null;
  }>;
  /** Live sessions the Web client can control. */
  activeSessions: Array<{
    runner_id: string;
    hub_session_id: string;
    provider_session_id: string;
    workspace_path: string;
    title?: string | null | undefined;
    provider?: string | undefined;
    online: boolean;
    control_connected: boolean;
    execution_state: string;
  }>;
  /** Read-only history discovered on a Host. */
  candidates: Array<{
    runner_id: string;
    provider_session_id: string;
    workspace_path: string;
    title?: string | null | undefined;
    provider?: string | undefined;
    resumable?: boolean | undefined;
    execution_state?: string | null | undefined;
    model?: string | null | undefined;
    input_tokens?: number | null | undefined;
    completion_tokens?: number | null | undefined;
    cache_read_tokens?: number | null | undefined;
    cache_write_tokens?: number | null | undefined;
    total_tokens?: number | null | undefined;
    last_activity_at_ms?: number | null | undefined;
    subagents?: DiscoverySubagent[] | undefined;
  }>;
  /** Restrict to one agent folder; "all" shows every agent. */
  providerFilter: ProviderKind | "all";
  /** Optional Runner-reported plugins for prefix and display name resolution. */
  plugins?: ReadonlyArray<PluginTreeHint> | undefined;
}

/**
 * Derives effective activity timestamp in milliseconds for session tree sorting.
 * Recently active sessions sort first, with active connected sessions at the top.
 */
export function getItemActivityMs(item: TreeSessionItem): number {
  const time =
    typeof item.lastActivityAtMs === "number" &&
    !Number.isNaN(item.lastActivityAtMs) &&
    item.lastActivityAtMs > 0
      ? item.lastActivityAtMs
      : 0;

  // Waiting (4e14) and running (3e14) live sessions float to the top, followed
  // by active connected sessions (2e14), desktop-running candidates (1.5e14),
  // online active sessions (1e14), and idle candidates/offline sessions (0).
  // Real timestamps (~1.7e12) preserve recency within each tier.
  if (item.kind === "active") {
    if (
      item.session?.online &&
      isWaitingOnPerson(item.session.execution_state)
    ) {
      return 4e14 + time;
    }
    if (item.session?.online && item.session.execution_state === "running") {
      return 3e14 + time;
    }
    if (item.session?.control_connected) {
      return 2e14 + time;
    }
    if (item.session?.online) {
      return 1e14 + time;
    }
    return time;
  }
  if (item.candidate.executionState === "running") {
    return 1.5e14 + time;
  }
  return time;
}

/**
 * An untitled conversation is just "新会话".
 *
 * It used to append the first four characters of the provider session id, which
 * read as a serial number: the id is an internal key and has no meaning to the
 * person reading the sidebar. Two untitled sessions in the same workspace now
 * share a title, which is honest — neither of them has a name yet.
 */

/**
 * Build the device -> agent -> workspace -> session tree.
 *
 * A discovery candidate that already has a live session is dropped, so the
 * same conversation never renders twice (once controllable, once as a
 * read-only stub).
 */
export function buildSessionTree(input: TreeInput): DeviceGroup[] {
  const { discovered, providerFilter } = input;

  const subagentIndex = buildTreeSubagentIndex(input.candidates);
  const activeProviderIds = new Set<string>();
  const items: TreeSessionItem[] = [];

  for (const session of input.activeSessions) {
    if (
      isKnownSubagentSession(
        subagentIndex,
        session.runner_id,
        session.provider_session_id,
      )
    )
      continue;
    const providerKey = `${session.runner_id}/${session.provider_session_id}`;
    activeProviderIds.add(providerKey);
    const disc = discovered.get(providerKey);
    const provider = getProviderInfo(
      session.provider_session_id,
      disc?.provider ?? session.provider,
      input.plugins,
    );
    if (providerFilter !== "all" && providerFilter !== provider.type) continue;
    items.push({
      kind: "active",
      key: providerKey,
      runnerId: session.runner_id,
      providerSessionId: session.provider_session_id,
      workspaceId: session.workspace_path,
      title: sanitizeSessionTitle(session.title),
      model: disc?.model,
      inputTokens: disc?.input_tokens,
      completionTokens: disc?.completion_tokens,
      cacheReadTokens: disc?.cache_read_tokens,
      cacheWriteTokens: disc?.cache_write_tokens,
      totalTokens: disc?.total_tokens,
      lastActivityAtMs: disc?.last_activity_at_ms,
      subagents: subagentIndex.byParentKey.get(providerKey),
      provider,
      sessionKey: `${session.runner_id}/${session.hub_session_id}`,
      session: {
        online: session.online,
        control_connected: session.control_connected,
        execution_state: session.execution_state,
      },
    });
  }

  for (const candidate of input.candidates) {
    const providerKey = `${candidate.runner_id}/${candidate.provider_session_id}`;
    if (activeProviderIds.has(providerKey)) continue;
    const disc = discovered.get(providerKey);
    const provider = getProviderInfo(
      candidate.provider_session_id,
      candidate.provider ?? disc?.provider,
      input.plugins,
    );
    if (providerFilter !== "all" && providerFilter !== provider.type) continue;
    items.push({
      kind: "candidate",
      key: providerKey,
      runnerId: candidate.runner_id,
      providerSessionId: candidate.provider_session_id,
      workspaceId: candidate.workspace_path,
      title: sanitizeSessionTitle(candidate.title),
      model: candidate.model ?? disc?.model,
      inputTokens: candidate.input_tokens ?? disc?.input_tokens,
      completionTokens: candidate.completion_tokens ?? disc?.completion_tokens,
      cacheReadTokens: candidate.cache_read_tokens ?? disc?.cache_read_tokens,
      cacheWriteTokens:
        candidate.cache_write_tokens ?? disc?.cache_write_tokens,
      totalTokens: candidate.total_tokens ?? disc?.total_tokens,
      lastActivityAtMs:
        candidate.last_activity_at_ms ?? disc?.last_activity_at_ms,
      subagents: subagentIndex.byParentKey.get(providerKey),
      provider,
      candidate: {
        resumable: candidate.resumable ?? true,
        executionState: candidate.execution_state ?? null,
      },
    });
  }

  const devices = new Map<string, DeviceGroup>();
  for (const device of input.devices) {
    devices.set(device.runner_id, {
      runnerId: device.runner_id,
      label: getDeviceLabel(device.runner_id, device.hello),
      online: device.online,
      workspaces: [],
      totalCount: 0,
    });
  }

  const agentsByDevice = new Map<DeviceGroup, Map<string, AgentGroup>>();
  const wsByAgent = new Map<AgentGroup, Map<string, WorkspaceGroup>>();
  const wsMaxActivity = new Map<WorkspaceGroup, number>();
  const itemActivity = new Map<TreeSessionItem, number>();

  for (const item of items) {
    let device = devices.get(item.runnerId);
    if (device === undefined) {
      device = {
        runnerId: item.runnerId,
        label: getDeviceLabel(item.runnerId),
        online: false,
        workspaces: [],
        totalCount: 0,
      };
      devices.set(item.runnerId, device);
    }
    device.totalCount += 1;

    let agentMap = agentsByDevice.get(device);
    if (agentMap === undefined) {
      agentMap = new Map();
      agentsByDevice.set(device, agentMap);
    }
    const provider = item.provider;
    let agent = agentMap.get(provider.type);
    if (agent === undefined) {
      agent = {
        provider: provider.type,
        label: provider.name,
        badgeClass: provider.badgeClass,
        workspaces: [],
        totalCount: 0,
      };
      agentMap.set(provider.type, agent);
      device.workspaces.push(agent);
    }
    agent.totalCount += 1;

    let wsMap = wsByAgent.get(agent);
    if (wsMap === undefined) {
      wsMap = new Map();
      wsByAgent.set(agent, wsMap);
    }
    let workspace = wsMap.get(item.workspaceId);
    if (workspace === undefined) {
      workspace = {
        id: item.workspaceId,
        label: workspaceLabel(item.workspaceId),
        items: [],
      };
      wsMap.set(item.workspaceId, workspace);
      agent.workspaces.push(workspace);
    }
    workspace.items.push(item);
    const act = getItemActivityMs(item);
    itemActivity.set(item, act);
    const prevMax = wsMaxActivity.get(workspace) ?? 0;
    if (act > prevMax) wsMaxActivity.set(workspace, act);
  }

  for (const device of devices.values()) {
    device.workspaces.sort(
      (a, b) =>
        providerSortRank(a.provider) - providerSortRank(b.provider) ||
        compareNatural(a.label, b.label),
    );
    for (const agent of device.workspaces) {
      for (const workspace of agent.workspaces) {
        workspace.items.sort((a, b) => {
          const timeA = itemActivity.get(a) ?? 0;
          const timeB = itemActivity.get(b) ?? 0;
          if (timeA !== timeB) return timeB - timeA;
          return compareNatural(a.title, b.title);
        });
      }
      agent.workspaces.sort((a, b) => {
        const timeA = wsMaxActivity.get(a) ?? 0;
        const timeB = wsMaxActivity.get(b) ?? 0;
        if (timeA !== timeB) return timeB - timeA;
        return a.label === b.label ? 0 : byLabel(a, b);
      });
    }
  }

  return [...devices.values()].sort((a, b) => {
    // Online machines first; an offline machine's sessions cannot be used.
    if (a.online !== b.online) return a.online ? -1 : 1;
    return collator.compare(a.label, b.label);
  });
}

/**
 * Flattens all sessions under a device (across every included agent and
 * workspace) into a single chronologically sorted list (active sessions first,
 * then newest `lastActivityAtMs` descending).
 */
export function flattenDeviceSessions(device?: DeviceGroup): TreeSessionItem[] {
  if (!device) return [];
  const flat: TreeSessionItem[] = [];
  for (const agent of device.workspaces) {
    for (const workspace of agent.workspaces) {
      for (const item of workspace.items) {
        flat.push(item);
      }
    }
  }
  flat.sort((a, b) => {
    const timeA = getItemActivityMs(a);
    const timeB = getItemActivityMs(b);
    if (timeA !== timeB) return timeB - timeA;
    return collator.compare(a.title, b.title);
  });
  return flat;
}

/**
 * Every session across every device that is blocked on the person.
 *
 * The console's sidebar is a drill-down: you pick a computer, then an agent,
 * then a workspace, and only then see that machine's sessions. That is the
 * right shape for browsing, and it is not what this module changes. What it
 * fixes is the one thing a drill-down cannot show: a session on a machine you
 * are *not* looking at, sitting in `awaiting_permission` since this morning.
 *
 * So the sidebar keeps its selectors and gains one strip above them, built
 * from this function. The strip is independent of the selected device by
 * design — filtering it by the device selector would put the waiting session
 * back behind the dropdown it is trying to escape.
 */

/** The two execution states where the agent is blocked on a person. */
export function isWaitingOnPerson(executionState: string): boolean {
  return (
    executionState === "awaiting_permission" ||
    executionState === "awaiting_input"
  );
}

export interface AttentionEntry {
  /** `${runnerId}/${hubSessionId}` — the key the console selects by. */
  sessionKey: string;
  runnerId: string;
  hubSessionId: string;
  /** So a row can say which computer it is on without a second lookup. */
  deviceLabel: string;
  agentLabel: string;
  title: string;
  executionState: string;
  /** How many permission prompts this session is blocked on right now. */
  pendingApprovals: number;
  activityMs: number;
}

/** Group `hello.pending_approvals` by `${runnerId}/${hubSessionId}` across runners. */
export function groupPendingApprovals<
  T extends { approval_id: string; hub_session_id: string },
>(
  runners: ReadonlyArray<{
    runner_id: string;
    hello: { pending_approvals?: T[] } | null;
  }>,
): Map<string, T[]> {
  const grouped = new Map<string, T[]>();
  for (const runner of runners) {
    for (const approval of runner.hello?.pending_approvals ?? []) {
      const k = `${runner.runner_id}/${approval.hub_session_id}`;
      const bucket = grouped.get(k);
      if (bucket === undefined) grouped.set(k, [approval]);
      else bucket.push(approval);
    }
  }
  return grouped;
}

/** Group `hello.pending_questions` by `${runnerId}/${hubSessionId}` across runners. */
export function groupPendingQuestions<
  T extends { question_id: string; hub_session_id: string },
>(
  runners: ReadonlyArray<{
    runner_id: string;
    hello: { pending_questions?: T[] } | null;
  }>,
): Map<string, T[]> {
  const grouped = new Map<string, T[]>();
  for (const runner of runners) {
    for (const question of runner.hello?.pending_questions ?? []) {
      const k = `${runner.runner_id}/${question.hub_session_id}`;
      const bucket = grouped.get(k);
      if (bucket === undefined) grouped.set(k, [question]);
      else bucket.push(question);
    }
  }
  return grouped;
}

/**
 * Sessions a person has to act on (`execution_state`, `pending_approvals`, or
 * `pending_questions`), newest activity first (`control_connected` required,
 * matching Android `SessionTree.kt`).
 */
export function attentionEntries(
  tree: DeviceGroup[],
  pendingBySessionKey?: ReadonlyMap<string, readonly unknown[]>,
  pendingQuestionsBySessionKey?: ReadonlyMap<string, readonly unknown[]>,
): AttentionEntry[] {
  const entries: AttentionEntry[] = [];

  for (const device of tree) {
    for (const agent of device.workspaces) {
      for (const workspace of agent.workspaces) {
        for (const item of workspace.items) {
          if (item.kind !== "active") continue;
          if (!item.session.control_connected) continue;

          const pendingApprovals =
            pendingBySessionKey?.get(item.sessionKey)?.length ?? 0;
          const pendingQuestions =
            pendingQuestionsBySessionKey?.get(item.sessionKey)?.length ?? 0;
          if (
            !isWaitingOnPerson(item.session.execution_state) &&
            pendingApprovals === 0 &&
            pendingQuestions === 0
          ) {
            continue;
          }
          const executionState = isWaitingOnPerson(item.session.execution_state)
            ? item.session.execution_state
            : pendingApprovals > 0
              ? "awaiting_permission"
              : "awaiting_input";

          entries.push({
            sessionKey: item.sessionKey,
            runnerId: item.runnerId,
            // `sessionKey` is built as `${runnerId}/${hubSessionId}` by
            // `buildSessionTree`; slicing keeps a `/` inside either half from
            // splitting the wrong boundary.
            hubSessionId: item.sessionKey.slice(item.runnerId.length + 1),
            deviceLabel: device.label,
            agentLabel: agent.label,
            title: item.title,
            executionState,
            pendingApprovals,
            activityMs: getItemActivityMs(item),
          });
        }
      }
    }
  }

  // Most recent first, the same order Android's `attentionEntries` uses. A
  // strip that reorders itself between polls is one people stop trusting.
  entries.sort((a, b) => b.activityMs - a.activityMs);
  return entries;
}

export interface WorkingSessionEntry {
  key: string;
  kind: "running" | "desktop_running";
  runnerId: string;
  /** Set for bound active sessions (`${runnerId}/${hubSessionId}`). */
  sessionKey?: string | undefined;
  providerSessionId: string;
  workspaceId: string;
  deviceLabel: string;
  agentLabel: string;
  providerType: ProviderKind;
  title: string;
  activityMs: number;
}

/**
 * Every session across every online device that is actively running right now
 * (both managed live turns and unmanaged desktop-running candidates), excluding
 * sessions already surfaced in `attention`.
 */
export function workingSessionEntries(
  tree: DeviceGroup[],
  attention?: ReadonlyArray<AttentionEntry>,
): WorkingSessionEntry[] {
  const waitingKeys = new Set(
    attention?.map((entry) => entry.sessionKey) ?? [],
  );
  const entries: WorkingSessionEntry[] = [];

  for (const device of tree) {
    if (!device.online) continue;
    for (const agent of device.workspaces) {
      for (const workspace of agent.workspaces) {
        for (const item of workspace.items) {
          if (item.kind === "active") {
            if (!item.session.online) continue;
            if (item.session.execution_state !== "running") continue;
            if (waitingKeys.has(item.sessionKey)) continue;
            entries.push({
              key: `active:${item.sessionKey}`,
              kind: "running",
              runnerId: item.runnerId,
              sessionKey: item.sessionKey,
              providerSessionId: item.providerSessionId,
              workspaceId: item.workspaceId,
              deviceLabel: device.label,
              agentLabel: agent.label,
              providerType: item.provider.type,
              title: item.title,
              activityMs: getItemActivityMs(item),
            });
          } else if (item.candidate.executionState === "running") {
            entries.push({
              key: `candidate:${item.key}`,
              kind: "desktop_running",
              runnerId: item.runnerId,
              providerSessionId: item.providerSessionId,
              workspaceId: item.workspaceId,
              deviceLabel: device.label,
              agentLabel: agent.label,
              providerType: item.provider.type,
              title: item.title,
              activityMs: getItemActivityMs(item),
            });
          }
        }
      }
    }
  }

  entries.sort((a, b) => b.activityMs - a.activityMs);
  return entries;
}
