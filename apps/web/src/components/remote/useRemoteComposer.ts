import { useEffect, useRef, useState, type MutableRefObject } from "react";
import type { RemoteCommand } from "@agent-pulse/contracts/remote";
import { safeRandomUUID } from "../../lib/uuid";
import {
  extractCommandAttachmentImages,
  nextOptimisticPromptNeeded,
  pendingOptimisticPrompts,
  pruneOptimisticPrompts,
  rebaseOptimisticPromptsAfterSeed,
  type ConversationItem,
  type OptimisticPrompt,
  type RemoteAttachment,
  type RemoteCommandRecord,
  type RemotePermissionMode,
  type RemoteRunner,
  type RemoteSession,
  type TurnFailure,
} from "../../lib/remote";
import {
  updateBoundedSessionState,
  type BoundedSessionState,
} from "../../lib/remote-session-state";
import { buildSendPromptPayload } from "../../lib/remote-command-helpers";
import { DEFAULT_CONTINUE_PROMPT } from "../../lib/remote-ux-helpers";
import type { QueuedPrompt } from "../QueuedPromptBar";
import { sessionKey } from "./remote-model-options";

const EMPTY_OPTIMISTIC: OptimisticPrompt[] = [];

export type EffortLevel = "default" | "low" | "medium" | "high" | "max";

export interface ComposerDraft {
  text: string;
  attachments: RemoteAttachment[];
}

export interface TakeoverDraft extends ComposerDraft {
  id: string;
}

export interface ComposerPromptSettings {
  effort: EffortLevel;
  sessionModel: string;
}

export interface RemoteComposerImperativeHandle {
  sessionKey: string;
  getDraft: () => ComposerDraft;
  getSettings: () => ComposerPromptSettings;
  seedSessionDraft: (text: string, attachments: RemoteAttachment[]) => void;
  restoreRollbackDraft: (rollbackDraft: ComposerDraft) => void;
  clearComposerInput: () => void;
  editQueuedPrompt: (queued: QueuedPrompt) => void;
}

export interface SubmitCommandFn {
  (
    action: RemoteCommand["command"],
    target?: RemoteSession,
    clientCmdId?: string,
    rollbackDraft?: ComposerDraft,
  ): Promise<boolean>;
}

export function writeSessionDraft(
  draftsBySession: Record<string, ComposerDraft>,
  targetKey: string,
  text: string,
  attachments: readonly RemoteAttachment[],
): void {
  if (!targetKey) return;
  if (!text && attachments.length === 0) {
    delete draftsBySession[targetKey];
    return;
  }
  draftsBySession[targetKey] = {
    text,
    attachments: [...attachments],
  };
}

export function matchesComposerDraft(
  candidateText: string,
  candidateAttachments: readonly RemoteAttachment[],
  target: ComposerDraft,
): boolean {
  return (
    candidateText === target.text &&
    candidateAttachments.length === target.attachments.length &&
    candidateAttachments.every(
      (item, index) => item === target.attachments[index],
    )
  );
}

export function applySeedSessionDraft(
  draftsBySession: Record<string, ComposerDraft>,
  handle: RemoteComposerImperativeHandle | null,
  targetKey: string,
  initialText: string,
  initialAttachments: RemoteAttachment[] = [],
): void {
  const clean = initialText.trim();
  if (!targetKey || (!clean && initialAttachments.length === 0)) return;
  const copiedAttachments = [...initialAttachments];
  draftsBySession[targetKey] = {
    text: clean,
    attachments: copiedAttachments,
  };
  if (handle && handle.sessionKey === targetKey) {
    handle.seedSessionDraft(clean, copiedAttachments);
  }
}

export function applyRollbackDraft(
  draftsBySession: Record<string, ComposerDraft>,
  handle: RemoteComposerImperativeHandle | null,
  targetKey: string,
  rollbackDraft: ComposerDraft,
): void {
  if (handle && handle.sessionKey === targetKey) {
    handle.restoreRollbackDraft(rollbackDraft);
    return;
  }
  const existing = draftsBySession[targetKey];
  const hasExistingDraft =
    Boolean(existing?.text.trim()) || (existing?.attachments.length ?? 0) > 0;
  if (!hasExistingDraft) {
    draftsBySession[targetKey] = {
      text: rollbackDraft.text,
      attachments: [...rollbackDraft.attachments],
    };
  }
}

export function applyClearComposerInput(
  draftsBySession: Record<string, ComposerDraft>,
  handle: RemoteComposerImperativeHandle | null,
  targetKey: string,
): void {
  if (targetKey) {
    delete draftsBySession[targetKey];
  }
  if (handle && (!targetKey || handle.sessionKey === targetKey)) {
    handle.clearComposerInput();
  }
}

export function applyEditQueuedDraft(
  draftsBySession: Record<string, ComposerDraft>,
  handle: RemoteComposerImperativeHandle | null,
  targetKey: string,
  queued: QueuedPrompt,
): void {
  if (handle && handle.sessionKey === targetKey) {
    handle.editQueuedPrompt(queued);
    return;
  }
  const existing = draftsBySession[targetKey];
  const nextText = existing?.text.trim()
    ? `${queued.text}\n${existing.text}`
    : queued.text;
  const nextAttachments =
    queued.attachments.length > 0
      ? [...queued.attachments, ...(existing?.attachments ?? [])].slice(0, 16)
      : [...(existing?.attachments ?? [])];
  draftsBySession[targetKey] = {
    text: nextText,
    attachments: nextAttachments,
  };
}

export interface UseRemoteComposerParams {
  selected: string;
  session: RemoteSession | undefined;
  runners: RemoteRunner[];
  commands: RemoteCommandRecord[];
  settledItems: ConversationItem[];
  sessionSeeded: boolean;
  connected: boolean;
  canTakeControl: boolean;
  busy: boolean;
  baseTurnExecuting: boolean;
  turnFailure: TurnFailure | null;
  permissionMode: RemotePermissionMode;
  setPermissionMode: (mode: RemotePermissionMode) => void;
  permissionModeTouched: boolean;
  setPermissionModeTouched: (touched: boolean) => void;
  pendingLaunchPermissionRef: MutableRefObject<{
    sessionKey: string;
    mode: RemotePermissionMode;
  } | null>;
  submitRef: MutableRefObject<SubmitCommandFn>;
  setError: (msg: string) => void;
  onPromptSubmitted: () => void;
  setDismissedFailure: (val: string | null) => void;
}

export function useRemoteComposer({
  selected,
  session,
  runners: _runners,
  commands,
  settledItems,
  sessionSeeded,
  connected,
  canTakeControl,
  busy,
  baseTurnExecuting,
  turnFailure,
  permissionMode,
  setPermissionMode,
  permissionModeTouched,
  setPermissionModeTouched,
  pendingLaunchPermissionRef,
  submitRef,
  setError: _setError,
  onPromptSubmitted,
  setDismissedFailure,
}: UseRemoteComposerParams) {
  const [optimisticState, setOptimisticState] = useState<
    BoundedSessionState<OptimisticPrompt[]>
  >({ byKey: {}, order: [] });
  const optimisticBySession = optimisticState.byKey;

  const [queuedPrompts, setQueuedPrompts] = useState<
    Record<string, QueuedPrompt>
  >({});
  const [takeoverDrafts, setTakeoverDrafts] = useState<
    Record<string, TakeoverDraft>
  >({});
  const [recentlyInterruptedBySession, setRecentlyInterruptedBySession] =
    useState<Record<string, boolean>>({});

  const draftsBySessionRef = useRef<Record<string, ComposerDraft>>({});
  const composerHandleRef = useRef<RemoteComposerImperativeHandle | null>(null);
  const wasInterruptedBySessionRef = useRef<Record<string, boolean>>({});
  const wasTurnExecutingBySessionRef = useRef<Record<string, boolean>>({});
  const selectedRef = useRef(selected);
  selectedRef.current = selected;

  const optimisticPrompts = selected
    ? (optimisticBySession[selected] ?? EMPTY_OPTIMISTIC)
    : EMPTY_OPTIMISTIC;

  const isTurnExecuting = Boolean(
    session && connected && (baseTurnExecuting || optimisticPrompts.length > 0),
  );

  const updateOptimisticForSession = (
    sKey: string,
    updater: (cur: OptimisticPrompt[]) => OptimisticPrompt[],
  ) => {
    setOptimisticState((prev) => {
      const cur = prev.byKey[sKey] ?? EMPTY_OPTIMISTIC;
      const nextVal = updater(cur);
      if (nextVal === cur && sKey in prev.byKey) return prev;
      return updateBoundedSessionState(prev, sKey, nextVal);
    });
  };

  const forgetTakeoverDraft = (sKey: string) => {
    setTakeoverDrafts((previous) => {
      const next = { ...previous };
      delete next[sKey];
      return next;
    });
  };

  const clearComposerInput = (targetKey = selectedRef.current) => {
    applyClearComposerInput(
      draftsBySessionRef.current,
      composerHandleRef.current,
      targetKey,
    );
  };

  const seedSessionDraft = (
    targetKey: string,
    initialText: string,
    initialAttachments: RemoteAttachment[] = [],
  ) => {
    applySeedSessionDraft(
      draftsBySessionRef.current,
      composerHandleRef.current,
      targetKey,
      initialText,
      initialAttachments,
    );
  };

  const restoreRollbackDraft = (
    targetKey: string,
    rollbackDraft: ComposerDraft,
  ) => {
    applyRollbackDraft(
      draftsBySessionRef.current,
      composerHandleRef.current,
      targetKey,
      rollbackDraft,
    );
  };

  useEffect(() => {
    const pendingPerm = pendingLaunchPermissionRef.current;
    if (pendingPerm && pendingPerm.sessionKey === selected) {
      setPermissionMode(pendingPerm.mode);
      setPermissionModeTouched(pendingPerm.mode !== "default");
    } else {
      if (pendingPerm) {
        pendingLaunchPermissionRef.current = null;
      }
      setPermissionMode("default");
      setPermissionModeTouched(false);
    }
  }, [
    selected,
    setPermissionMode,
    setPermissionModeTouched,
    pendingLaunchPermissionRef,
  ]);

  useEffect(() => {
    if (!sessionSeeded || !selected || optimisticPrompts.length === 0) return;
    if (!optimisticPrompts.some((opt) => opt.createdUnseeded)) return;
    const seededRows = settledItems.filter((i) => i.kind === "user").length;
    updateOptimisticForSession(selected, (prev) =>
      rebaseOptimisticPromptsAfterSeed(prev, seededRows),
    );
  }, [sessionSeeded, selected, settledItems, optimisticPrompts]);

  useEffect(() => {
    if (optimisticPrompts.length === 0) return;
    const rejectedIds = new Set(
      commands
        .filter((c) => c.receipt && c.receipt.status !== "accepted")
        .map((c) => c.command.client_cmd_id),
    );
    const pruneKey = selected;
    if (!pruneKey) return;
    const tick = () => {
      const now = Date.now();
      updateOptimisticForSession(pruneKey, (prev) => {
        const { kept } = pruneOptimisticPrompts(prev, settledItems, now, {
          seeded: sessionSeeded,
          commands,
        });
        const filtered = kept.filter((opt) => !rejectedIds.has(opt.id));
        return filtered.length === prev.length ? prev : filtered;
      });
    };
    tick();
    const timer = setInterval(tick, 1_000);
    return () => clearInterval(timer);
  }, [selected, settledItems, commands, optimisticPrompts, sessionSeeded]);

  useEffect(() => {
    const draft = takeoverDrafts[selected];
    if (!draft) return;
    const receipt = commands.find(
      (item) => item.command.client_cmd_id === draft.id,
    )?.receipt;
    if (!receipt) return;
    forgetTakeoverDraft(selected);
    if (receipt.status !== "accepted") return;
    const saved = draftsBySessionRef.current[selected];
    if (saved && matchesComposerDraft(saved.text, saved.attachments, draft)) {
      delete draftsBySessionRef.current[selected];
    }
    const handle = composerHandleRef.current;
    if (handle && handle.sessionKey === selected) {
      const currentDraft = handle.getDraft();
      if (
        matchesComposerDraft(currentDraft.text, currentDraft.attachments, draft)
      ) {
        handle.clearComposerInput();
      }
    }
  }, [commands, selected, takeoverDrafts]);

  const canSend =
    !takeoverDrafts[selected] &&
    (canTakeControl ||
      (connected &&
        !isTurnExecuting &&
        ["idle", "completed", "error", "failed", "interrupted"].includes(
          session?.binding.execution_state ?? "",
        )));

  const dispatchPromptPayload = (
    rawText: string,
    rawAttachments: RemoteAttachment[],
    acquireControl = false,
    settings?: ComposerPromptSettings,
  ) => {
    if (!session || (!rawText.trim() && rawAttachments.length === 0)) return;
    const targetKey = sessionKey(session);
    wasInterruptedBySessionRef.current[targetKey] = false;
    setRecentlyInterruptedBySession((prev) =>
      prev[targetKey] ? { ...prev, [targetKey]: false } : prev,
    );
    void _runners;
    void _setError;
    const activeSettings = settings ??
      composerHandleRef.current?.getSettings() ?? {
        effort: "default" as EffortLevel,
        sessionModel: "",
      };
    const { promptText, sentAttachments, command } = buildSendPromptPayload({
      rawText,
      rawAttachments,
      acquireControl,
      effort: activeSettings.effort,
      sessionModel: activeSettings.sessionModel,
      permissionMode,
      permissionModeTouched,
    });
    const clientCmdId = safeRandomUUID();
    const userRowCount = settledItems.filter(
      (item) => item.kind === "user",
    ).length;
    const neededUserRows = nextOptimisticPromptNeeded(
      pendingOptimisticPrompts(optimisticPrompts, settledItems, {
        seeded: sessionSeeded,
        commands,
      }).map((opt) => opt.neededUserRows),
      userRowCount,
    );
    const { images: optImages, nonImageLabels } =
      extractCommandAttachmentImages(sentAttachments);
    const optimisticDisplayText = optImages
      ? [nonImageLabels.join(" "), rawText]
          .filter((part) => part && part.trim().length > 0)
          .join("\n")
      : promptText;
    updateOptimisticForSession(targetKey, (prev) => [
      ...prev,
      {
        id: clientCmdId,
        text: optimisticDisplayText,
        ...(optImages ? { images: optImages } : {}),
        createdAt: Date.now(),
        neededUserRows,
        createdUnseeded: !sessionSeeded,
      },
    ]);
    onPromptSubmitted();
    setDismissedFailure(null);

    void submitRef.current(command, session, clientCmdId, {
      text: rawText,
      attachments: sentAttachments,
    });
  };

  const dispatchPromptPayloadRef = useRef(dispatchPromptPayload);
  dispatchPromptPayloadRef.current = dispatchPromptPayload;

  const enqueuePromptText = (
    draftText: string,
    draftAttachments: RemoteAttachment[] = [],
  ) => {
    if (!selected || (!draftText.trim() && draftAttachments.length === 0)) {
      return;
    }
    wasTurnExecutingBySessionRef.current[selected] = true;
    setQueuedPrompts((prev) => {
      const existing = prev[selected];
      const mergedText = existing
        ? [existing.text.trim(), draftText.trim()].filter(Boolean).join("\n")
        : draftText;
      const mergedAttachments = existing
        ? [...existing.attachments, ...draftAttachments].slice(0, 16)
        : draftAttachments;
      return {
        ...prev,
        [selected]: {
          text: mergedText,
          attachments: mergedAttachments,
          queuedAt: Date.now(),
        },
      };
    });
  };

  const sendContinuePrompt = () => {
    if (busy || !canSend || isTurnExecuting) return;
    dispatchPromptPayload(DEFAULT_CONTINUE_PROMPT, [], canTakeControl);
  };

  const queueOrSendFeedback = (feedbackPrompt: string) => {
    const clean = feedbackPrompt.trim();
    if (!clean || !selected) return;
    if (connected && !isTurnExecuting && canSend) {
      dispatchPromptPayload(clean, [], false);
      return;
    }
    enqueuePromptText(clean, []);
  };

  const activeQueuedPrompt = selected ? queuedPrompts[selected] : undefined;

  useEffect(() => {
    if (!selected) return;
    const previouslyExecuting =
      wasTurnExecutingBySessionRef.current[selected] === true;
    if (isTurnExecuting) {
      wasTurnExecutingBySessionRef.current[selected] = true;
      return;
    }
    if (!previouslyExecuting) return;
    if (!activeQueuedPrompt) {
      wasTurnExecutingBySessionRef.current[selected] = false;
      return;
    }
    if (!session) return;
    const hasFailed =
      Boolean(turnFailure && !turnFailure.retrying) ||
      session.binding.execution_state === "error" ||
      session.binding.execution_state === "failed" ||
      session.binding.execution_state === "interrupted" ||
      wasInterruptedBySessionRef.current[selected] === true;
    if (hasFailed) {
      wasTurnExecutingBySessionRef.current[selected] = false;
      return;
    }
    if (!connected || !canSend) return;
    wasTurnExecutingBySessionRef.current[selected] = false;
    const queued = activeQueuedPrompt;
    setQueuedPrompts((prev) => {
      const next = { ...prev };
      delete next[selected];
      return next;
    });
    dispatchPromptPayloadRef.current(queued.text, queued.attachments);
  }, [
    selected,
    isTurnExecuting,
    activeQueuedPrompt,
    session,
    turnFailure,
    connected,
    canSend,
  ]);

  const sendQueuedNow = () => {
    if (!selected || !connected || !canSend || !activeQueuedPrompt) return;
    const queued = activeQueuedPrompt;
    setQueuedPrompts((prev) => {
      const next = { ...prev };
      delete next[selected];
      return next;
    });
    dispatchPromptPayload(queued.text, queued.attachments);
  };

  const editQueuedPrompt = () => {
    if (!selected || !activeQueuedPrompt) return;
    const queued = activeQueuedPrompt;
    applyEditQueuedDraft(
      draftsBySessionRef.current,
      composerHandleRef.current,
      selected,
      queued,
    );
    setQueuedPrompts((prev) => {
      const next = { ...prev };
      delete next[selected];
      return next;
    });
  };

  const cancelQueuedPrompt = () => {
    if (!selected) return;
    setQueuedPrompts((prev) => {
      const next = { ...prev };
      delete next[selected];
      return next;
    });
  };

  const interruptCurrentTurn = () => {
    if (selected) {
      wasInterruptedBySessionRef.current[selected] = true;
      setRecentlyInterruptedBySession((prev) => ({
        ...prev,
        [selected]: true,
      }));
    }
    void submitRef.current({ action: "interrupt" });
  };

  return {
    draftsBySessionRef,
    composerHandleRef,
    optimisticPrompts,
    isTurnExecuting,
    recentlyInterrupted: Boolean(
      selected && recentlyInterruptedBySession[selected],
    ),
    updateOptimisticForSession,
    setTakeoverDrafts,
    forgetTakeoverDraft,
    restoreRollbackDraft,
    seedSessionDraft,
    clearComposerInput,
    canSend,
    activeQueuedPrompt,
    dispatchPromptPayload,
    enqueuePromptText,
    sendContinuePrompt,
    queueOrSendFeedback,
    sendQueuedNow,
    editQueuedPrompt,
    cancelQueuedPrompt,
    interruptCurrentTurn,
  };
}
