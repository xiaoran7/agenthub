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
} from "@xiaoran7/agenthub-remote-core/fold";
import {
  updateBoundedSessionState,
  type BoundedSessionState,
} from "@xiaoran7/agenthub-remote-core/transport";
import { buildSendPromptPayload } from "../../lib/remote-command-helpers";
import {
  buildDeclineFeedbackRecoveryEntry,
  mergeQueuedPromptEntry,
  reconcileDeclineFeedbackCommands,
  shouldAutoDispatchQueuedPrompt,
} from "../../lib/decline-feedback";
import { DEFAULT_CONTINUE_PROMPT } from "../../lib/remote-ux-helpers";
import type { QueuedPrompt } from "../QueuedPromptBar";
import {
  attachmentsFit,
  readSelectedAttachments,
  sessionKey,
} from "./remote-model-options";

const EMPTY_OPTIMISTIC: OptimisticPrompt[] = [];

export type EffortLevel = "default" | "low" | "medium" | "high" | "max";

export interface ComposerDraft {
  text: string;
  attachments: RemoteAttachment[];
}

export interface TakeoverDraft extends ComposerDraft {
  id: string;
}

export interface SubmitCommandFn {
  (
    action: RemoteCommand["command"],
    target?: RemoteSession,
    clientCmdId?: string,
    rollbackDraft?: ComposerDraft,
  ): Promise<boolean>;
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
  setError,
  onPromptSubmitted,
  setDismissedFailure,
}: UseRemoteComposerParams) {
  const [text, setText] = useState("");
  const textRef = useRef(text);
  textRef.current = text;

  const [attachments, setAttachments] = useState<RemoteAttachment[]>([]);
  const attachmentsRef = useRef(attachments);
  attachmentsRef.current = attachments;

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

  const [effort, setEffort] = useState<EffortLevel>("default");
  const [sessionModel, setSessionModel] = useState("");

  const [attachMenuOpen, setAttachMenuOpen] = useState(false);
  const [attachQuickPromptsOpen, setAttachQuickPromptsOpen] = useState(false);

  const attachMenuRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  const draftsBySessionRef = useRef<Record<string, ComposerDraft>>({});
  const wasInterruptedBySessionRef = useRef<Record<string, boolean>>({});
  const wasTurnExecutingBySessionRef = useRef<Record<string, boolean>>({});
  const inFlightDeclineFeedbackRef = useRef<
    Record<string, { sessionKey: string; text: string }>
  >({});
  const prevSelectedSessionRef = useRef("");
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

  const clearComposerInput = () => {
    setText("");
    setAttachments([]);
    if (selectedRef.current) {
      delete draftsBySessionRef.current[selectedRef.current];
    }
    if (textareaRef.current) {
      textareaRef.current.style.height = "auto";
      textareaRef.current.style.overflowY = "hidden";
    }
  };

  const seedSessionDraft = (
    targetKey: string,
    initialText: string,
    initialAttachments: RemoteAttachment[] = [],
  ) => {
    const clean = initialText.trim();
    if (!targetKey || (!clean && initialAttachments.length === 0)) return;
    const copiedAttachments = [...initialAttachments];
    draftsBySessionRef.current[targetKey] = {
      text: clean,
      attachments: copiedAttachments,
    };
    if (selectedRef.current === targetKey) {
      textRef.current = clean;
      attachmentsRef.current = copiedAttachments;
      setText(clean);
      setAttachments(copiedAttachments);
    }
  };

  const restoreRollbackDraft = (
    targetKey: string,
    rollbackDraft: ComposerDraft,
  ) => {
    if (selectedRef.current === targetKey) {
      if (!textRef.current.trim() && attachmentsRef.current.length === 0) {
        setText(rollbackDraft.text);
        setAttachments([...rollbackDraft.attachments]);
      }
    } else {
      const existing = draftsBySessionRef.current[targetKey];
      const hasExistingDraft =
        Boolean(existing?.text.trim()) ||
        (existing?.attachments.length ?? 0) > 0;
      if (!hasExistingDraft) {
        draftsBySessionRef.current[targetKey] = {
          text: rollbackDraft.text,
          attachments: [...rollbackDraft.attachments],
        };
      }
    }
  };

  const adjustTextareaHeight = () => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    const scrollH = el.scrollHeight;
    const clamped = Math.min(Math.max(scrollH, 28), 220);
    el.style.height = `${clamped}px`;
    el.style.overflowY = scrollH > 220 ? "auto" : "hidden";
  };

  useEffect(() => {
    const previousKey = prevSelectedSessionRef.current;
    if (previousKey && previousKey !== selected) {
      draftsBySessionRef.current[previousKey] = {
        text: textRef.current,
        attachments: [...attachmentsRef.current],
      };
    }
    prevSelectedSessionRef.current = selected;
    const savedDraft = selected
      ? draftsBySessionRef.current[selected]
      : undefined;
    const nextText = savedDraft?.text ?? "";
    const nextAttachments = savedDraft ? [...savedDraft.attachments] : [];
    textRef.current = nextText;
    attachmentsRef.current = nextAttachments;
    setText(nextText);
    setAttachments(nextAttachments);
    setSessionModel("");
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
    setAttachMenuOpen(false);
    setAttachQuickPromptsOpen(false);
  }, [
    selected,
    setPermissionMode,
    setPermissionModeTouched,
    pendingLaunchPermissionRef,
  ]);

  useEffect(() => {
    if (!attachMenuOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      if (
        attachMenuRef.current &&
        !attachMenuRef.current.contains(event.target as Node)
      ) {
        setAttachMenuOpen(false);
        setAttachQuickPromptsOpen(false);
      }
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
    };
  }, [attachMenuOpen]);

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

  const restoreDeclineFeedbackToQueue = (
    targetKey: string,
    feedbackText: string,
    reason: string,
  ) => {
    setQueuedPrompts((prev) => ({
      ...prev,
      [targetKey]: buildDeclineFeedbackRecoveryEntry(
        prev[targetKey],
        feedbackText,
        reason,
      ),
    }));
  };

  useEffect(() => {
    const rejected = reconcileDeclineFeedbackCommands(
      inFlightDeclineFeedbackRef.current,
      commands,
    );
    for (const entry of rejected) {
      restoreDeclineFeedbackToQueue(
        entry.sessionKey,
        entry.text,
        "跟进意见被拒绝，已保留完整内容，可重试发送或编辑。",
      );
    }
  }, [commands]);

  useEffect(() => {
    const draft = takeoverDrafts[selected];
    if (!draft) return;
    const receipt = commands.find(
      (item) => item.command.client_cmd_id === draft.id,
    )?.receipt;
    if (!receipt) return;
    forgetTakeoverDraft(selected);
    if (receipt.status !== "accepted") return;
    const matchesTarget = (
      candidateText: string,
      candidateAttachments: readonly RemoteAttachment[],
    ) =>
      candidateText === draft.text &&
      candidateAttachments.length === draft.attachments.length &&
      candidateAttachments.every(
        (item, index) => item === draft.attachments[index],
      );
    const saved = draftsBySessionRef.current[selected];
    if (saved && matchesTarget(saved.text, saved.attachments)) {
      delete draftsBySessionRef.current[selected];
    }
    if (matchesTarget(textRef.current, attachmentsRef.current)) {
      clearComposerInput();
    }
  }, [commands, selected, takeoverDrafts]);

  const handleFilesSelected = async (fileList: FileList | File[]) => {
    const loaded = await readSelectedAttachments(fileList, setError);
    if (loaded.length > 0) {
      setAttachments((prev) => {
        const merged = [...prev, ...loaded];
        return attachmentsFit(merged, setError) ? merged : prev;
      });
    }
  };

  const handlePasteFromClipboardMenu = async () => {
    setAttachMenuOpen(false);
    setAttachQuickPromptsOpen(false);
    if (typeof navigator === "undefined" || !navigator.clipboard) {
      setError("当前浏览器环境不支持直接读取剪贴板，请使用 Ctrl+V 粘贴。");
      return;
    }
    try {
      if (typeof navigator.clipboard.read === "function") {
        const items = await navigator.clipboard.read();
        const files: File[] = [];
        for (const clipItem of items) {
          const imgType = clipItem.types.find((t) => t.startsWith("image/"));
          if (imgType) {
            const blob = await clipItem.getType(imgType);
            const ext = imgType.split("/")[1] || "png";
            files.push(
              new File([blob], `clipboard-${Date.now()}.${ext}`, {
                type: imgType,
              }),
            );
          }
        }
        if (files.length > 0) {
          await handleFilesSelected(files);
          textareaRef.current?.focus();
          return;
        }
      }
      const clipText = await navigator.clipboard.readText();
      if (clipText) {
        if (clipText.length > 8192) {
          const textFile = new File([clipText], `clipboard-${Date.now()}.txt`, {
            type: "text/plain",
          });
          await handleFilesSelected([textFile]);
        } else {
          setText((prev) => (prev ? `${prev}\n${clipText}` : clipText));
          requestAnimationFrame(adjustTextareaHeight);
        }
        textareaRef.current?.focus();
      }
    } catch {
      setError("浏览器未授权读取剪贴板，请直接在输入框按 Ctrl+V 粘贴。");
    }
  };

  const handleInsertCodeSnippet = () => {
    setAttachMenuOpen(false);
    setAttachQuickPromptsOpen(false);
    const el = textareaRef.current;
    const start = el?.selectionStart ?? text.length;
    const end = el?.selectionEnd ?? text.length;
    const selectedSlice = text.slice(start, end);
    const prefix = start > 0 && text[start - 1] !== "\n" ? "\n" : "";
    const block = `${prefix}\`\`\`\n${selectedSlice}\n\`\`\`\n`;
    const nextText = text.slice(0, start) + block + text.slice(end);
    setText(nextText);
    const cursorOffset = start + prefix.length + 4 + selectedSlice.length;
    requestAnimationFrame(() => {
      adjustTextareaHeight();
      if (textareaRef.current) {
        textareaRef.current.focus();
        textareaRef.current.setSelectionRange(cursorOffset, cursorOffset);
      }
    });
  };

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
    options?: { isDeclineFeedback?: boolean },
  ) => {
    if (!session || (!rawText.trim() && rawAttachments.length === 0)) return;
    const targetKey = sessionKey(session);
    const isDeclineFeedback = Boolean(options?.isDeclineFeedback);
    wasInterruptedBySessionRef.current[targetKey] = false;
    setRecentlyInterruptedBySession((prev) =>
      prev[targetKey] ? { ...prev, [targetKey]: false } : prev,
    );
    void _runners;
    const { promptText, sentAttachments, command } = buildSendPromptPayload({
      rawText,
      rawAttachments,
      acquireControl,
      effort,
      sessionModel,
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

    if (isDeclineFeedback) {
      inFlightDeclineFeedbackRef.current[clientCmdId] = {
        sessionKey: targetKey,
        text: rawText,
      };
    }
    const rollbackDraft = isDeclineFeedback
      ? undefined
      : { text: rawText, attachments: sentAttachments };
    void submitRef
      .current(command, session, clientCmdId, rollbackDraft)
      .then((ok) => {
        if (!ok && isDeclineFeedback) {
          delete inFlightDeclineFeedbackRef.current[clientCmdId];
          restoreDeclineFeedbackToQueue(
            targetKey,
            rawText,
            "拒绝意见发送未成功，已保留完整内容，可一键重试或编辑。",
          );
        }
      });
  };

  const dispatchPromptPayloadRef = useRef(dispatchPromptPayload);
  dispatchPromptPayloadRef.current = dispatchPromptPayload;

  const enqueuePromptText = (
    draftText: string,
    draftAttachments: RemoteAttachment[] = [],
    options?: { isDeclineFeedback?: boolean },
  ) => {
    if (!selected || (!draftText.trim() && draftAttachments.length === 0))
      return;
    const isDecline = Boolean(options?.isDeclineFeedback);
    if (isDecline) wasInterruptedBySessionRef.current[selected] = false;
    else wasTurnExecutingBySessionRef.current[selected] = true;
    setQueuedPrompts((prev) => ({
      ...prev,
      [selected]: mergeQueuedPromptEntry(
        prev[selected],
        draftText,
        draftAttachments,
        isDecline,
      ),
    }));
  };

  const enqueueCurrentPrompt = () => {
    if (!selected || !connected || (!text.trim() && attachments.length === 0))
      return;
    const draftText = text;
    const draftAttachments = [...attachments];
    if (
      !attachmentsFit(
        [...(queuedPrompts[selected]?.attachments ?? []), ...draftAttachments],
        setError,
      )
    )
      return;
    clearComposerInput();
    enqueuePromptText(draftText, draftAttachments);
  };

  const sendCurrentPrompt = () => {
    if (busy) return;
    if (!text.trim() && attachments.length === 0) return;
    if (isTurnExecuting && connected) {
      enqueueCurrentPrompt();
      return;
    }
    if (!canSend) return;
    const draftText = text;
    const draftAttachments = [...attachments];
    if (!canTakeControl) clearComposerInput();
    dispatchPromptPayload(draftText, draftAttachments, canTakeControl);
  };

  const sendContinuePrompt = () => {
    if (busy || !canSend || isTurnExecuting) return;
    dispatchPromptPayload(DEFAULT_CONTINUE_PROMPT, [], canTakeControl);
  };

  const queueOrSendFeedback = (feedbackPrompt: string): boolean => {
    const clean = feedbackPrompt.trim();
    if (!clean || !selected) return false;
    if (connected && !isTurnExecuting && canSend && !queuedPrompts[selected]) {
      dispatchPromptPayload(clean, [], false, { isDeclineFeedback: true });
      return true;
    }
    enqueuePromptText(clean, [], { isDeclineFeedback: true });
    return true;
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
    if (!activeQueuedPrompt) {
      if (previouslyExecuting) {
        wasTurnExecutingBySessionRef.current[selected] = false;
      }
      return;
    }
    if (!session) return;
    const hasFailed =
      Boolean(turnFailure && !turnFailure.retrying) ||
      session.binding.execution_state === "error" ||
      session.binding.execution_state === "failed" ||
      session.binding.execution_state === "interrupted";
    const wasManuallyInterrupted =
      wasInterruptedBySessionRef.current[selected] === true;
    const canDispatch = shouldAutoDispatchQueuedPrompt({
      isDeclineFeedback: Boolean(activeQueuedPrompt.isDeclineFeedback),
      autoDispatchBlocked: Boolean(activeQueuedPrompt.autoDispatchBlocked),
      previouslyExecuting,
      isTurnExecuting,
      hasFailedTurn: hasFailed,
      wasManuallyInterrupted,
      connected,
      canSend,
    });
    if (!canDispatch) {
      if (
        !activeQueuedPrompt.isDeclineFeedback &&
        previouslyExecuting &&
        (hasFailed || wasManuallyInterrupted)
      ) {
        wasTurnExecutingBySessionRef.current[selected] = false;
      }
      return;
    }
    wasTurnExecutingBySessionRef.current[selected] = false;
    const queued = activeQueuedPrompt;
    setQueuedPrompts((prev) => {
      const next = { ...prev };
      delete next[selected];
      return next;
    });
    dispatchPromptPayloadRef.current(queued.text, queued.attachments, false, {
      isDeclineFeedback: Boolean(queued.isDeclineFeedback),
    });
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
    if (!selected || (!connected && !canTakeControl) || !canSend) return;
    const queued = activeQueuedPrompt;
    if (!queued) return;
    setQueuedPrompts((prev) => {
      const next = { ...prev };
      delete next[selected];
      return next;
    });
    dispatchPromptPayload(
      queued.text,
      queued.attachments,
      !connected && canTakeControl,
      {
        isDeclineFeedback: Boolean(queued.isDeclineFeedback),
      },
    );
  };

  const editQueuedPrompt = () => {
    if (!selected || !activeQueuedPrompt) return;
    if (
      !attachmentsFit(
        [...activeQueuedPrompt.attachments, ...attachments],
        setError,
      )
    )
      return;
    setText((prev) =>
      prev.trim()
        ? `${activeQueuedPrompt.text}\n${prev}`
        : activeQueuedPrompt.text,
    );
    if (activeQueuedPrompt.attachments.length > 0) {
      setAttachments((prev) => [...activeQueuedPrompt.attachments, ...prev]);
    }
    setQueuedPrompts((prev) => {
      const next = { ...prev };
      delete next[selected];
      return next;
    });
    requestAnimationFrame(() => {
      adjustTextareaHeight();
      textareaRef.current?.focus();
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
    text,
    setText,
    attachments,
    setAttachments,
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
    effort,
    setEffort,
    sessionModel,
    setSessionModel,
    attachMenuOpen,
    setAttachMenuOpen,
    attachQuickPromptsOpen,
    setAttachQuickPromptsOpen,
    attachMenuRef,
    fileInputRef,
    textareaRef,
    canSend,
    activeQueuedPrompt,
    adjustTextareaHeight,
    handleFilesSelected,
    handlePasteFromClipboardMenu,
    handleInsertCodeSnippet,
    enqueueCurrentPrompt,
    sendCurrentPrompt,
    sendContinuePrompt,
    queueOrSendFeedback,
    sendQueuedNow,
    editQueuedPrompt,
    cancelQueuedPrompt,
    interruptCurrentTurn,
  };
}
