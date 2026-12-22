import { useEffect, useRef, useState, type MutableRefObject } from "react";
import type { RemoteAttachment, RemoteSession } from "../../lib/remote-types";
import { shouldShowContinueChip } from "../../lib/remote-ux-helpers";
import type { QueuedPrompt } from "../QueuedPromptBar";
import { readSelectedAttachments } from "./remote-model-options";
import {
  writeSessionDraft,
  type ComposerDraft,
  type ComposerPromptSettings,
  type EffortLevel,
  type RemoteComposerImperativeHandle,
} from "./useRemoteComposer";

export interface UseRemoteComposerInputParams {
  selected: string;
  session?: RemoteSession | undefined;
  connected: boolean;
  canTakeControl: boolean;
  canSend: boolean;
  busy: boolean;
  isTurnExecuting: boolean;
  hasTerminalFailure: boolean;
  recentlyInterrupted: boolean;
  activeQueuedPrompt?: QueuedPrompt | undefined;
  draftsBySessionRef: MutableRefObject<Record<string, ComposerDraft>>;
  composerHandleRef: MutableRefObject<RemoteComposerImperativeHandle | null>;
  onDispatchPrompt: (
    rawText: string,
    rawAttachments: RemoteAttachment[],
    acquireControl: boolean,
    settings: ComposerPromptSettings,
  ) => void;
  onEnqueuePromptText: (
    draftText: string,
    draftAttachments: RemoteAttachment[],
  ) => void;
  setError: (msg: string) => void;
}

export function useRemoteComposerInput({
  selected,
  session,
  connected,
  canTakeControl,
  canSend,
  busy,
  isTurnExecuting,
  hasTerminalFailure,
  recentlyInterrupted,
  activeQueuedPrompt,
  draftsBySessionRef,
  composerHandleRef,
  onDispatchPrompt,
  onEnqueuePromptText,
  setError,
}: UseRemoteComposerInputParams) {
  const [text, setTextState] = useState(
    () => draftsBySessionRef.current[selected]?.text ?? "",
  );
  const textRef = useRef(text);
  textRef.current = text;

  const [attachments, setAttachmentsState] = useState<RemoteAttachment[]>(
    () => {
      const saved = draftsBySessionRef.current[selected];
      return saved ? [...saved.attachments] : [];
    },
  );
  const attachmentsRef = useRef(attachments);
  attachmentsRef.current = attachments;

  const [effort, setEffort] = useState<EffortLevel>("default");
  const effortRef = useRef(effort);
  effortRef.current = effort;

  const [sessionModel, setSessionModel] = useState("");
  const sessionModelRef = useRef(sessionModel);
  sessionModelRef.current = sessionModel;

  const [attachMenuOpen, setAttachMenuOpen] = useState(false);
  const [attachQuickPromptsOpen, setAttachQuickPromptsOpen] = useState(false);

  const attachMenuRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const selectedRef = useRef(selected);
  selectedRef.current = selected;

  const syncDraftStore = (
    nextText: string,
    nextAttachments: readonly RemoteAttachment[],
  ) => {
    writeSessionDraft(
      draftsBySessionRef.current,
      selectedRef.current,
      nextText,
      nextAttachments,
    );
  };

  const setText: React.Dispatch<React.SetStateAction<string>> = (action) => {
    setTextState((prev) => {
      const next = typeof action === "function" ? action(prev) : action;
      textRef.current = next;
      syncDraftStore(next, attachmentsRef.current);
      return next;
    });
  };

  const setAttachments: React.Dispatch<
    React.SetStateAction<RemoteAttachment[]>
  > = (action) => {
    setAttachmentsState((prev) => {
      const next = typeof action === "function" ? action(prev) : action;
      attachmentsRef.current = next;
      syncDraftStore(textRef.current, next);
      return next;
    });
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

  const clearComposerInput = () => {
    textRef.current = "";
    attachmentsRef.current = [];
    setTextState("");
    setAttachmentsState([]);
    if (selectedRef.current) {
      delete draftsBySessionRef.current[selectedRef.current];
    }
    if (textareaRef.current) {
      textareaRef.current.style.height = "auto";
      textareaRef.current.style.overflowY = "hidden";
    }
  };

  const removeAttachment = (index: number) => {
    setAttachments((prev) => prev.filter((_, i) => i !== index));
  };

  useEffect(() => {
    const handle: RemoteComposerImperativeHandle = {
      sessionKey: selected,
      getDraft: () => ({
        text: textRef.current,
        attachments: [...attachmentsRef.current],
      }),
      getSettings: () => ({
        effort: effortRef.current,
        sessionModel: sessionModelRef.current,
      }),
      seedSessionDraft: (clean, copiedAttachments) => {
        const nextAttachments = [...copiedAttachments];
        textRef.current = clean;
        attachmentsRef.current = nextAttachments;
        writeSessionDraft(
          draftsBySessionRef.current,
          selected,
          clean,
          nextAttachments,
        );
        setTextState(clean);
        setAttachmentsState(nextAttachments);
        requestAnimationFrame(adjustTextareaHeight);
      },
      restoreRollbackDraft: (rollbackDraft) => {
        if (!textRef.current.trim() && attachmentsRef.current.length === 0) {
          const copied = [...rollbackDraft.attachments];
          textRef.current = rollbackDraft.text;
          attachmentsRef.current = copied;
          writeSessionDraft(
            draftsBySessionRef.current,
            selected,
            rollbackDraft.text,
            copied,
          );
          setTextState(rollbackDraft.text);
          setAttachmentsState(copied);
          requestAnimationFrame(adjustTextareaHeight);
        }
      },
      clearComposerInput,
      editQueuedPrompt: (queued) => {
        const nextText = textRef.current.trim()
          ? `${queued.text}\n${textRef.current}`
          : queued.text;
        const nextAttachments =
          queued.attachments.length > 0
            ? [...queued.attachments, ...attachmentsRef.current].slice(0, 16)
            : attachmentsRef.current;
        textRef.current = nextText;
        attachmentsRef.current = nextAttachments;
        writeSessionDraft(
          draftsBySessionRef.current,
          selected,
          nextText,
          nextAttachments,
        );
        setTextState(nextText);
        if (queued.attachments.length > 0) {
          setAttachmentsState(nextAttachments);
        }
        requestAnimationFrame(() => {
          adjustTextareaHeight();
          textareaRef.current?.focus();
        });
      },
    };
    composerHandleRef.current = handle;
    if (textRef.current) {
      adjustTextareaHeight();
    }
    return () => {
      writeSessionDraft(
        draftsBySessionRef.current,
        selected,
        textRef.current,
        attachmentsRef.current,
      );
      if (composerHandleRef.current?.sessionKey === selected) {
        composerHandleRef.current = null;
      }
    };
  }, [selected, draftsBySessionRef, composerHandleRef]);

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
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        setAttachMenuOpen(false);
        setAttachQuickPromptsOpen(false);
      }
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [attachMenuOpen]);

  const handleFilesSelected = async (fileList: FileList | File[]) => {
    const loaded = await readSelectedAttachments(fileList, setError);
    if (loaded.length > 0) {
      setAttachments((prev) => [...prev, ...loaded].slice(0, 16));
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
    const currentText = textRef.current;
    const start = el?.selectionStart ?? currentText.length;
    const end = el?.selectionEnd ?? currentText.length;
    const selectedSlice = currentText.slice(start, end);
    const prefix = start > 0 && currentText[start - 1] !== "\n" ? "\n" : "";
    const block = `${prefix}\`\`\`\n${selectedSlice}\n\`\`\`\n`;
    const nextText =
      currentText.slice(0, start) + block + currentText.slice(end);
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

  const enqueueCurrentPrompt = () => {
    if (!selected || !connected || (!text.trim() && attachments.length === 0)) {
      return;
    }
    const draftText = text;
    const draftAttachments = [...attachments];
    clearComposerInput();
    onEnqueuePromptText(draftText, draftAttachments);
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
    onDispatchPrompt(draftText, draftAttachments, canTakeControl, {
      effort: effortRef.current,
      sessionModel: sessionModelRef.current,
    });
  };

  const showContinueChip = shouldShowContinueChip({
    connected,
    canTakeControl,
    isTurnExecuting,
    executionState: session?.binding.execution_state,
    hasTerminalFailure,
    recentlyInterrupted,
    draftEmpty: !text.trim() && attachments.length === 0,
    hasQueuedPrompt: Boolean(activeQueuedPrompt),
  });

  return {
    text,
    setText,
    attachments,
    removeAttachment,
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
    showContinueChip,
    adjustTextareaHeight,
    handleFilesSelected,
    handlePasteFromClipboardMenu,
    handleInsertCodeSnippet,
    enqueueCurrentPrompt,
    sendCurrentPrompt,
  };
}
