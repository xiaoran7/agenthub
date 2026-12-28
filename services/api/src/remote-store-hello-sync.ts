import { isRemoteWorkspaceId } from "@agent-pulse/contracts";

export type DynamicWorkspaceOverlay = {
  owner: string;
  generation: string;
  entries: Map<string, string | undefined>;
};

export type RunnerHelloApprovalUpdate =
  | {
      kind: "upsert_approval";
      hostGeneration?: string | undefined;
      approval: Record<string, unknown>;
    }
  | {
      kind: "remove_approval";
      hostGeneration?: string | undefined;
      approvalId: string;
    }
  | {
      kind: "upsert_question";
      hostGeneration?: string | undefined;
      question: Record<string, unknown>;
    }
  | {
      kind: "remove_question";
      hostGeneration?: string | undefined;
      questionId: string;
    }
  | {
      kind: "clear_hub";
      hostGeneration?: string | undefined;
      hubSessionId: string;
    }
  | {
      kind: "clear_all";
      hostGeneration?: string | undefined;
    };

const MAX_PENDING_ITEMS = 256;

function recordArray(value: unknown): Array<Record<string, unknown>> {
  if (!Array.isArray(value)) return [];
  return value.filter(
    (item): item is Record<string, unknown> =>
      item !== null && typeof item === "object" && !Array.isArray(item),
  );
}

function generationMatches(
  existingHello: Record<string, unknown>,
  incomingGeneration?: string,
): boolean {
  if (!incomingGeneration) return true;
  const current = existingHello.host_generation;
  if (typeof current !== "string" || current.length === 0) return true;
  return current === incomingGeneration;
}

/**
 * Write-through synchronization for `remote_runners.hello.pending_approvals`
 * (and `pending_questions`) when live approval/question events, receipts, turn
 * completions, or `host_lost` frames arrive between `ready` snapshots.
 *
 * Returns a new shallow-cloned `hello` object only when state actually changes;
 * returns `null` when no mutation is needed.
 */
export function syncRunnerHelloApprovals(
  existingHello: Record<string, unknown> | null,
  update: RunnerHelloApprovalUpdate,
): Record<string, unknown> | null {
  if (
    !existingHello ||
    !generationMatches(existingHello, update.hostGeneration)
  ) {
    return null;
  }

  switch (update.kind) {
    case "upsert_approval": {
      const approvalId = update.approval.approval_id;
      if (typeof approvalId !== "string" || approvalId.length === 0)
        return null;
      const current = recordArray(existingHello.pending_approvals);
      const next = current.filter((item) => item.approval_id !== approvalId);
      next.push(update.approval);
      const bounded =
        next.length > MAX_PENDING_ITEMS
          ? next.slice(next.length - MAX_PENDING_ITEMS)
          : next;
      return { ...existingHello, pending_approvals: bounded };
    }

    case "remove_approval": {
      if (!update.approvalId) return null;
      const current = recordArray(existingHello.pending_approvals);
      const next = current.filter(
        (item) => item.approval_id !== update.approvalId,
      );
      if (next.length === current.length) return null;
      return { ...existingHello, pending_approvals: next };
    }

    case "upsert_question": {
      const questionId = update.question.question_id;
      if (typeof questionId !== "string" || questionId.length === 0)
        return null;
      const current = recordArray(existingHello.pending_questions);
      const next = current.filter((item) => item.question_id !== questionId);
      next.push(update.question);
      const bounded =
        next.length > MAX_PENDING_ITEMS
          ? next.slice(next.length - MAX_PENDING_ITEMS)
          : next;
      return { ...existingHello, pending_questions: bounded };
    }

    case "remove_question": {
      if (!update.questionId) return null;
      const current = recordArray(existingHello.pending_questions);
      const next = current.filter(
        (item) => item.question_id !== update.questionId,
      );
      if (next.length === current.length) return null;
      return { ...existingHello, pending_questions: next };
    }

    case "clear_hub": {
      if (!update.hubSessionId) return null;
      const currentApprovals = recordArray(existingHello.pending_approvals);
      const nextApprovals = currentApprovals.filter(
        (item) => item.hub_session_id !== update.hubSessionId,
      );
      const hasQuestions = Array.isArray(existingHello.pending_questions);
      const currentQuestions = hasQuestions
        ? recordArray(existingHello.pending_questions)
        : [];
      const nextQuestions = hasQuestions
        ? currentQuestions.filter(
            (item) => item.hub_session_id !== update.hubSessionId,
          )
        : [];
      if (
        nextApprovals.length === currentApprovals.length &&
        nextQuestions.length === currentQuestions.length
      ) {
        return null;
      }
      return {
        ...existingHello,
        pending_approvals: nextApprovals,
        ...(hasQuestions ? { pending_questions: nextQuestions } : {}),
      };
    }

    case "clear_all": {
      const currentApprovals = recordArray(existingHello.pending_approvals);
      const hasQuestions = Array.isArray(existingHello.pending_questions);
      const currentQuestions = hasQuestions
        ? recordArray(existingHello.pending_questions)
        : [];
      if (currentApprovals.length === 0 && currentQuestions.length === 0) {
        return null;
      }
      return {
        ...existingHello,
        pending_approvals: [],
        ...(hasQuestions ? { pending_questions: [] } : {}),
      };
    }
  }
}

const MAX_WORKSPACES = 512;

/**
 * When a freshly booted Runner publishes a fast bootstrap `ready` frame before
 * its background `CatalogWorker` finishes scanning models and local sessions,
 * `models` and/or `discovery` are `null`. Preserve the previous known snapshot
 * for those fields so mobile/web clients see the Runner online in <1s without
 * flickering out the session list or workspace labels until the full scan lands.
 */
export function mergeBootstrapReadyHello(
  incoming: Record<string, unknown>,
  previous: Record<string, unknown> | null,
): Record<string, unknown> {
  if (!previous) return incoming;
  const merged: Record<string, unknown> = { ...incoming };
  if (
    merged.runner_version == null &&
    merged.discovery == null &&
    typeof previous.runner_version === "string" &&
    previous.runner_version.trim() !== ""
  ) {
    merged.runner_version = previous.runner_version;
  }
  if (merged.models == null && previous.models != null) {
    merged.models = previous.models;
  }
  if (merged.available_agents === null && previous.available_agents != null) {
    merged.available_agents = previous.available_agents;
  }
  if (merged.discovery == null && previous.discovery != null) {
    merged.discovery = previous.discovery;
    if (Array.isArray(previous.workspaces)) {
      const nextWs = Array.isArray(merged.workspaces)
        ? [...(merged.workspaces as unknown[])]
        : [];
      const seen = new Set(
        nextWs.filter((w): w is string => typeof w === "string"),
      );
      for (const ws of previous.workspaces) {
        if (nextWs.length >= MAX_WORKSPACES) break;
        if (typeof ws === "string" && !seen.has(ws)) {
          seen.add(ws);
          nextWs.push(ws);
        }
      }
      merged.workspaces = nextWs;
    }
    if (
      previous.workspace_labels &&
      typeof previous.workspace_labels === "object" &&
      !Array.isArray(previous.workspace_labels)
    ) {
      const nextLabels =
        merged.workspace_labels &&
        typeof merged.workspace_labels === "object" &&
        !Array.isArray(merged.workspace_labels)
          ? (merged.workspace_labels as Record<string, unknown>)
          : {};
      const combined: Record<string, unknown> = { ...nextLabels };
      for (const [k, v] of Object.entries(
        previous.workspace_labels as Record<string, unknown>,
      )) {
        if (Object.keys(combined).length >= MAX_WORKSPACES) break;
        if (!(k in combined)) combined[k] = v;
      }
      merged.workspace_labels = combined;
    }
  }
  return merged;
}

export function recordDynamicWorkspaceOverlay(
  overlays: Map<string, DynamicWorkspaceOverlay>,
  owner: string,
  runner: string,
  generation: string,
  workspaceId: string,
  label?: string,
): { valid: boolean; cleanLabel?: string | undefined } {
  if (!isRemoteWorkspaceId(workspaceId)) return { valid: false };
  const cleanLabel =
    label && !label.includes("\0") && label.trim() !== ""
      ? label.trim().slice(0, 160)
      : undefined;
  let overlay = overlays.get(runner);
  if (
    !overlay ||
    overlay.owner !== owner ||
    overlay.generation !== generation
  ) {
    overlay = { owner, generation, entries: new Map() };
    overlays.set(runner, overlay);
  }
  if (
    !overlay.entries.has(workspaceId) &&
    overlay.entries.size >= MAX_WORKSPACES
  ) {
    const oldest = overlay.entries.keys().next().value;
    if (oldest !== undefined) overlay.entries.delete(oldest);
  }
  overlay.entries.set(workspaceId, cleanLabel);
  return { valid: true, cleanLabel };
}

export function applyAuthorizedWorkspaceToHello(
  existing: Record<string, unknown>,
  workspaceId: string,
  label?: string,
): Record<string, unknown> {
  if (!isRemoteWorkspaceId(workspaceId)) return existing;
  const nextHello: Record<string, unknown> = { ...existing };
  const workspaces = Array.isArray(existing.workspaces)
    ? existing.workspaces.filter((w): w is string => typeof w === "string")
    : [];
  if (!workspaces.includes(workspaceId)) {
    if (workspaces.length >= MAX_WORKSPACES) {
      workspaces.pop();
    }
    workspaces.unshift(workspaceId);
  }
  nextHello.workspaces = workspaces.slice(0, MAX_WORKSPACES);
  const cleanLabel = label?.trim();
  if (cleanLabel && !cleanLabel.includes("\0")) {
    const prevLabels =
      existing.workspace_labels &&
      typeof existing.workspace_labels === "object" &&
      !Array.isArray(existing.workspace_labels)
        ? (existing.workspace_labels as Record<string, unknown>)
        : {};
    const mergedLabels: Record<string, unknown> = {
      ...prevLabels,
      [workspaceId]: cleanLabel.slice(0, 160),
    };
    const keys = Object.keys(mergedLabels);
    if (keys.length > MAX_WORKSPACES) {
      const keep = new Set(nextHello.workspaces as string[]);
      const pruned: Record<string, unknown> = {};
      for (const k of keys) {
        if (keep.has(k) && Object.keys(pruned).length < MAX_WORKSPACES) {
          pruned[k] = mergedLabels[k];
        }
      }
      nextHello.workspace_labels = pruned;
    } else {
      nextHello.workspace_labels = mergedLabels;
    }
  }
  return nextHello;
}

export function applyDynamicWorkspaceOverlay(
  hello: Record<string, unknown>,
  overlay: DynamicWorkspaceOverlay | undefined,
): Record<string, unknown> {
  if (!overlay || overlay.entries.size === 0) return hello;
  let current = hello;
  for (const [workspaceId, label] of overlay.entries) {
    current = applyAuthorizedWorkspaceToHello(current, workspaceId, label);
  }
  return current;
}

export function loadExistingRunnerHello(
  ctx: {
    readonly runnerHelloCache: ReadonlyMap<
      string,
      { owner: string; full: Record<string, unknown> | null }
    >;
    stmt(sql: string): { get(...params: unknown[]): unknown };
  },
  owner: string,
  runner: string,
): Record<string, unknown> | null {
  const cached = ctx.runnerHelloCache.get(runner);
  if (cached && cached.owner === owner) return cached.full;
  const row = ctx
    .stmt("SELECT hello FROM remote_runners WHERE runner=? AND owner=?")
    .get(runner, owner) as { hello: string | null } | undefined;
  if (!row?.hello) return null;
  try {
    const parsed = JSON.parse(String(row.hello)) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}
