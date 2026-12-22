import type {
  RemotePendingApproval,
  RemotePendingQuestion,
} from "./protocol.js";
import { isRedactedPathOnly } from "./remote-client-core.js";
import {
  eventsArePrefixOf,
  getEventLineage,
  getItemLineage,
  isNonEmptyHistorySnapshot,
} from "./remote-fold-lineage.js";
import type {
  ConversationActivityEntry,
  ConversationGroup,
  ConversationItem,
  RemoteEvent,
  TurnFailure,
} from "./remote-types.js";
import { splitLeadingThinkingContent } from "./thinking-content.js";

export function latestTurnFailure(
  events: RemoteEvent[],
  hubSessionId: string,
): TurnFailure | null {
  const state = foldWithCache(
    turnFailureFolds,
    `turn-failure\u0000${hubSessionId}`,
    events,
    () => ({ failure: null as TurnFailure | null }),
    reduceTurnFailure(hubSessionId),
  );
  return state.failure;
}

interface TurnFailureState {
  failure: TurnFailure | null;
}

function reduceTurnFailure(
  hubSessionId: string,
): (state: TurnFailureState, envelope: RemoteEvent) => void {
  return (state, envelope) => {
    const native = envelope.payload.event;
    if (!native) return;
    const belongsToSession =
      native.binding?.hub_session_id === undefined ||
      native.binding.hub_session_id === hubSessionId;
    if (!belongsToSession) return;
    if (native.kind === "turn/started") {
      state.failure = null;
      return;
    }
    if (native.kind === "turn/completed") {
      const turn = native.raw?.params?.turn as
        Record<string, unknown> | undefined;
      const status = typeof turn?.status === "string" ? turn.status : undefined;
      const turnError =
        typeof turn?.error === "string" ? turn.error.trim() : "";
      const isFailedCompletion =
        status === "failed" ||
        status === "error" ||
        Boolean(turnError) ||
        native.binding?.execution_state === "error";
      if (isFailedCompletion) {
        const prevFailure = state.failure;
        const turnId: string | null =
          typeof turn?.id === "string"
            ? turn.id
            : (prevFailure?.turnId ?? null);
        if (turnError) {
          state.failure = { turnId, message: turnError, retrying: false };
        } else if (prevFailure) {
          state.failure = {
            turnId,
            message: prevFailure.message,
            retrying: false,
          };
        }
      } else {
        state.failure = null;
      }
      return;
    }
    if (native.kind !== "error") return;
    const params = native.raw?.params;
    const error = params?.error as Record<string, unknown> | undefined;
    const message = error?.message;
    if (typeof message !== "string" || message.trim() === "") return;
    state.failure = {
      turnId: typeof params?.turnId === "string" ? params.turnId : null,
      message: message.trim(),
      retrying: params?.willRetry === true,
    };
  };
}

const INCREMENTAL_EVENT_LIMIT = 512;
const turnFailureFolds = new Map<string, ResumableFold<TurnFailureState>>();

export interface ResumableFold<T> {
  state: T;
  events: RemoteEvent[];
  key: string;
}

export function foldWithCache<T>(
  cache: Map<string, ResumableFold<T>>,
  key: string,
  events: RemoteEvent[],
  initial: () => T,
  step: (state: T, envelope: RemoteEvent) => void,
): T {
  const cached = cache.get(key);
  const reusable =
    cached !== undefined &&
    cached.events.length <= events.length &&
    events.length - cached.events.length <= INCREMENTAL_EVENT_LIMIT &&
    eventsArePrefixOf(cached.events, events);
  const state = reusable ? cached.state : initial();
  const start = reusable ? cached.events.length : 0;
  if (cache.has(key)) {
    cache.delete(key);
  } else if (cache.size >= 16) {
    const oldestKey = cache.keys().next().value;
    if (oldestKey !== undefined) cache.delete(oldestKey);
  }
  cache.set(key, { state, events, key });
  for (let index = start; index < events.length; index++) {
    step(state, events[index]!);
  }
  return state;
}

type LeadingThinkingResult = ReturnType<typeof splitLeadingThinkingContent>;

const itemThinkingCache = new WeakMap<
  ConversationItem,
  { text: string; result: LeadingThinkingResult }
>();

function splitLeadingThinkingForItem(
  item: ConversationItem,
): LeadingThinkingResult {
  const cached = itemThinkingCache.get(item);
  if (cached !== undefined && cached.text === item.text) {
    return cached.result;
  }
  const result = splitLeadingThinkingContent(item.text);
  itemThinkingCache.set(item, { text: item.text, result });
  return result;
}

interface GroupCacheEntry {
  items: ConversationItem[];
  groups: ConversationGroup[];
  version: number;
  cleanGroupCountAt: number[];
}

const MAX_GROUP_CACHES = 8;
const groupCaches = new Map<number, GroupCacheEntry>();

function cacheGroupEntry(lineageId: number, entry: GroupCacheEntry): void {
  if (groupCaches.has(lineageId)) {
    groupCaches.delete(lineageId);
  } else if (groupCaches.size >= MAX_GROUP_CACHES) {
    const oldest = groupCaches.keys().next().value;
    if (oldest !== undefined) groupCaches.delete(oldest);
  }
  groupCaches.set(lineageId, entry);
}

export function groupConversationItems(
  items: ConversationItem[],
): ConversationGroup[] {
  const lineage = getItemLineage(items);
  const cached =
    lineage !== undefined ? groupCaches.get(lineage.lineageId) : undefined;
  let startIndex = 0;
  let groups: ConversationGroup[] = [];
  let cleanGroupCountAt: number[] = [];

  if (lineage !== undefined && cached !== undefined) {
    if (cached.items === items) {
      return cached.groups.slice();
    }
    let safePrefix = 0;
    if (lineage.version === cached.version + 1) {
      safePrefix = Math.min(
        lineage.safePrefixLength,
        cached.items.length,
        items.length,
      );
    } else {
      const limit = Math.min(cached.items.length, items.length);
      while (
        safePrefix < limit &&
        cached.items[safePrefix] === items[safePrefix]
      ) {
        safePrefix += 1;
      }
    }
    let boundary = safePrefix;
    while (boundary > 0 && cached.cleanGroupCountAt[boundary]! < 0) {
      boundary -= 1;
    }
    if (boundary > 0) {
      const groupCount = cached.cleanGroupCountAt[boundary]!;
      groups = cached.groups.slice(0, groupCount);
      cleanGroupCountAt = cached.cleanGroupCountAt.slice(0, boundary);
      startIndex = boundary;
    }
  }

  let entries: ConversationActivityEntry[] = [];
  let activityTurnId: string | undefined;
  const flush = () => {
    const first = entries[0];
    if (!first) return;
    if (entries.length === 1 && first.type === "tool") {
      groups.push({ type: "single", item: first.item });
    } else {
      groups.push({ type: "activity_group", entries });
    }
    entries = [];
    activityTurnId = undefined;
  };
  const append = (entry: ConversationActivityEntry, turnId?: string) => {
    if (turnId && activityTurnId && turnId !== activityTurnId) flush();
    entries.push(entry);
    activityTurnId ??= turnId;
  };
  for (let i = startIndex; i < items.length; i++) {
    cleanGroupCountAt.push(entries.length === 0 ? groups.length : -1);
    const item = items[i]!;
    if (item.kind === "tool") {
      append({ type: "tool", item }, item.turnId);
      continue;
    }
    const hasImages = Boolean(item.images && item.images.length > 0);
    if (isRedactedPathOnly(item.text) && !hasImages) continue;
    const thought =
      item.kind === "assistant" ? splitLeadingThinkingForItem(item) : null;
    if (thought) {
      append(
        {
          type: "thinking",
          id: item.id,
          text: thought.thinking,
          unclosed: thought.unclosed,
        },
        item.turnId,
      );
      const answerIsBlankOrRedacted =
        !thought.answerText || isRedactedPathOnly(thought.answerText);
      if (answerIsBlankOrRedacted && !hasImages) {
        continue;
      }
      flush();
      groups.push({
        type: "single",
        item,
        answerText: answerIsBlankOrRedacted ? "" : thought.answerText,
      });
      continue;
    }
    flush();
    groups.push({ type: "single", item });
  }
  cleanGroupCountAt.push(entries.length === 0 ? groups.length : -1);
  flush();
  if (lineage !== undefined) {
    cacheGroupEntry(lineage.lineageId, {
      items,
      groups,
      version: lineage.version,
      cleanGroupCountAt,
    });
  }
  return groups;
}

export function pendingApprovals(
  events: RemoteEvent[],
  hubSessionId: string,
): RemotePendingApproval[] {
  const pending = foldWithCache(
    pendingApprovalFolds,
    `approvals\u0000${hubSessionId}`,
    events,
    () => new Map<string, RemotePendingApproval>(),
    reducePendingApprovals(hubSessionId),
  );
  return [...pending.values()];
}

const pendingApprovalFolds = new Map<
  string,
  ResumableFold<Map<string, RemotePendingApproval>>
>();

function reducePendingApprovals(
  hubSessionId: string,
): (state: Map<string, RemotePendingApproval>, envelope: RemoteEvent) => void {
  return (pending, envelope) => {
    if (
      envelope.payload.type === "ready" &&
      Array.isArray(envelope.payload.pending_approvals)
    ) {
      pending.clear();
      for (const approval of envelope.payload.pending_approvals) {
        if (approval.hub_session_id === hubSessionId) {
          pending.set(approval.approval_id, approval);
        }
      }
      return;
    }
    if (envelope.payload.type === "host_lost") {
      pending.clear();
      return;
    }
    const native = envelope.payload.event;
    const receipt = envelope.payload.receipt;
    if (
      native?.kind === "approval_requested" &&
      native.approval &&
      native.approval.hub_session_id === hubSessionId
    ) {
      pending.set(native.approval.approval_id, native.approval);
    }
    if (
      native?.kind === "approval_resolved" &&
      typeof native.approval_id === "string"
    ) {
      pending.delete(native.approval_id);
    }
    if (
      native?.kind === "turn/completed" &&
      native.binding?.hub_session_id === hubSessionId
    ) {
      pending.clear();
    }
    if (
      receipt?.status === "accepted" &&
      receipt.result?.response_sent === true &&
      typeof receipt.result.approval_id === "string"
    ) {
      pending.delete(receipt.result.approval_id);
    }
  };
}

export function pendingQuestions(
  events: RemoteEvent[],
  hubSessionId: string,
): RemotePendingQuestion[] {
  const pending = foldWithCache(
    pendingQuestionFolds,
    `questions\u0000${hubSessionId}`,
    events,
    () => new Map<string, RemotePendingQuestion>(),
    reducePendingQuestions(hubSessionId),
  );
  return [...pending.values()];
}

const pendingQuestionFolds = new Map<
  string,
  ResumableFold<Map<string, RemotePendingQuestion>>
>();

function reducePendingQuestions(
  hubSessionId: string,
): (state: Map<string, RemotePendingQuestion>, envelope: RemoteEvent) => void {
  return (pending, envelope) => {
    if (
      envelope.payload.type === "ready" &&
      Array.isArray(envelope.payload.pending_questions)
    ) {
      pending.clear();
      for (const question of envelope.payload.pending_questions) {
        if (question.hub_session_id === hubSessionId) {
          pending.set(question.question_id, question);
        }
      }
      return;
    }
    if (envelope.payload.type === "host_lost") {
      pending.clear();
      return;
    }
    const native = envelope.payload.event;
    const receipt = envelope.payload.receipt;
    if (
      native?.kind === "question_requested" &&
      native.question &&
      native.question.hub_session_id === hubSessionId
    ) {
      pending.set(native.question.question_id, native.question);
    }
    if (
      native?.kind === "question_resolved" &&
      typeof native.question_id === "string"
    ) {
      pending.delete(native.question_id);
    }
    if (
      native?.kind === "turn/completed" &&
      native.binding?.hub_session_id === hubSessionId
    ) {
      pending.clear();
    }
    if (
      receipt?.status === "accepted" &&
      receipt.result?.response_sent === true &&
      typeof receipt.result.question_id === "string"
    ) {
      pending.delete(receipt.result.question_id);
    }
  };
}

const REPLACEABLE_PAYLOAD_TYPES = new Set(["ready", "host_lost", "models"]);

export function trimSupersededEvents(events: RemoteEvent[]): RemoteEvent[] {
  const lineage = getEventLineage(events);
  if (lineage !== undefined && lineage.lastHistoryIndex <= 64) {
    return events;
  }
  let lastSnapshot = -1;
  for (let index = events.length - 1; index >= 0; index--) {
    if (isNonEmptyHistorySnapshot(events[index]!)) {
      lastSnapshot = index;
      break;
    }
  }
  if (lastSnapshot <= 64) return events;
  const keep = new Set<number>();
  for (let index = 0; index < lastSnapshot; index++) {
    const payload = events[index]!.payload;
    const kind = payload.event?.kind;
    const acceptedResponseReceipt =
      payload.type === "receipt" &&
      payload.receipt?.status === "accepted" &&
      payload.receipt?.result?.response_sent === true;
    if (
      REPLACEABLE_PAYLOAD_TYPES.has(String(payload.type)) ||
      kind === "approval_requested" ||
      kind === "approval_resolved" ||
      kind === "question_requested" ||
      kind === "question_resolved" ||
      kind === "turn/completed" ||
      acceptedResponseReceipt
    ) {
      keep.add(index);
    }
  }
  const kept: RemoteEvent[] = [];
  for (const index of keep) kept.push(events[index]!);
  kept.push(...events.slice(lastSnapshot));
  return kept;
}
