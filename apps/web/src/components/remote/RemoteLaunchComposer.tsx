import { useCallback, useEffect, useRef, useState } from "react";
import type {
  RemoteAttachment,
  RemotePermissionMode,
} from "@xiaoran7/agenthub-remote-core/fold";
import { EFFORT_OPTIONS } from "../remote-console-constants";
import { Select, type SelectOption } from "../Select";
import { RemoteAttachmentList } from "./RemoteAttachmentList";
import { RemoteAttachMenu } from "./RemoteAttachMenu";
import { pasteFromRemoteClipboard } from "./remote-clipboard";
import type { EffortLevel } from "./useRemoteComposer";

export interface LaunchClipboardPasteDeps {
  clipboard?: Partial<Clipboard> | undefined;
  initialPrompt: string;
  closeAndRestoreFocus: () => void;
  focusTextarea: () => void;
  onFilesSelected: (files: FileList | File[]) => void;
  onInitialPromptChange: (value: string) => void;
  onError: (msg: string) => void;
}

export async function pasteFromLaunchClipboard({
  clipboard,
  initialPrompt,
  closeAndRestoreFocus,
  focusTextarea,
  onFilesSelected,
  onInitialPromptChange,
  onError,
}: LaunchClipboardPasteDeps): Promise<void> {
  await pasteFromRemoteClipboard({
    clipboard,
    onBeforeRead: closeAndRestoreFocus,
    onFilesSelected,
    onTextPaste: (clipText) => {
      onInitialPromptChange(
        initialPrompt ? `${initialPrompt}${clipText}` : clipText,
      );
    },
    onAfterTextPaste: focusTextarea,
    onEmpty: focusTextarea,
    onReadError: focusTextarea,
    onError,
    emptyErrorMessage: "剪贴板为空，可直接按 Ctrl+V 粘贴文字或截图",
    readErrorMessage: "浏览器限制了剪贴板读取，请在输入框中直接按 Ctrl+V 粘贴",
  });
}

export interface RemoteLaunchComposerProps {
  busy: boolean;
  isMobile: boolean;
  canSubmit: boolean;
  hasOnlineHost: boolean;
  runner: string;
  workspace: string;
  nativeId: string;
  agentLabel: string;
  model: string;
  effort: EffortLevel;
  launchPermissionMode: RemotePermissionMode;
  sandbox: "read-only" | "workspace-write";
  initialPrompt: string;
  attachments: RemoteAttachment[];
  focusEpoch: number;
  advancedOpen: boolean;
  launchWorkspaceOptions: readonly SelectOption[];
  launchModelOptions: readonly SelectOption[];
  permissionModeOptions: readonly SelectOption[];
  canBrowseRemoteFs: boolean;
  onInitialPromptChange: (value: string) => void;
  onFilesSelected: (files: FileList | File[]) => void;
  onRemoveAttachment: (index: number) => void;
  onWorkspaceChange: (workspacePath: string) => void;
  onModelChange: (model: string) => void;
  onEffortChange: (effort: EffortLevel) => void;
  onPermissionModeChange: (mode: RemotePermissionMode) => void;
  onToggleAdvanced: () => void;
  onOpenFolderBrowser?: (() => void) | undefined;
  onSubmit: () => void;
  onError: (msg: string) => void;
}

export function RemoteLaunchComposer({
  busy,
  isMobile,
  canSubmit,
  hasOnlineHost,
  runner,
  workspace,
  nativeId,
  agentLabel,
  model,
  effort,
  launchPermissionMode,
  sandbox,
  initialPrompt,
  attachments,
  focusEpoch,
  advancedOpen,
  launchWorkspaceOptions,
  launchModelOptions,
  permissionModeOptions,
  canBrowseRemoteFs,
  onInitialPromptChange,
  onFilesSelected,
  onRemoveAttachment,
  onWorkspaceChange,
  onModelChange,
  onEffortChange,
  onPermissionModeChange,
  onToggleAdvanced,
  onOpenFolderBrowser,
  onSubmit,
  onError,
}: RemoteLaunchComposerProps) {
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const attachMenuRef = useRef<HTMLDivElement>(null);
  const [attachMenuOpen, setAttachMenuOpen] = useState(false);
  const [dragOver, setDragOver] = useState(false);

  const closeAttachMenu = useCallback(() => {
    setAttachMenuOpen(false);
  }, []);

  const focusLaunchTextarea = useCallback(() => {
    const el = textareaRef.current;
    if (el && el.isConnected && !el.disabled) {
      el.focus();
    }
  }, []);

  const supportsFieldSizing =
    typeof CSS !== "undefined" &&
    typeof CSS.supports === "function" &&
    CSS.supports("field-sizing", "content");

  const adjustFallbackHeight = useCallback(() => {
    if (supportsFieldSizing) return;
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    const clamped = Math.min(Math.max(el.scrollHeight, 54), 220);
    el.style.height = `${clamped}px`;
    el.style.overflowY = el.scrollHeight > 220 ? "auto" : "hidden";
  }, [supportsFieldSizing]);

  useEffect(() => {
    adjustFallbackHeight();
  }, [initialPrompt, adjustFallbackHeight]);

  useEffect(() => {
    if (focusEpoch === 0) return;
    const raf = requestAnimationFrame(() => {
      textareaRef.current?.focus();
    });
    return () => cancelAnimationFrame(raf);
  }, [focusEpoch]);

  useEffect(() => {
    if (!attachMenuOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      if (
        attachMenuRef.current &&
        !attachMenuRef.current.contains(event.target as Node)
      ) {
        setAttachMenuOpen(false);
      }
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
    };
  }, [attachMenuOpen]);

  const handlePasteFromClipboard = async (
    closeAttachMenuAndRestoreFocus: () => void,
  ) => {
    await pasteFromLaunchClipboard({
      clipboard:
        typeof navigator !== "undefined" ? navigator.clipboard : undefined,
      initialPrompt,
      closeAndRestoreFocus: closeAttachMenuAndRestoreFocus,
      focusTextarea: focusLaunchTextarea,
      onFilesSelected,
      onInitialPromptChange,
      onError,
    });
  };

  const handleInsertCodeSnippet = (
    closeAttachMenuAndRestoreFocus: () => void,
  ) => {
    closeAttachMenuAndRestoreFocus();
    const snippet = "\n```\n\n```";
    const next = initialPrompt ? `${initialPrompt}${snippet}` : "```\n\n```";
    onInitialPromptChange(next);
    requestAnimationFrame(() => {
      const el = textareaRef.current;
      if (!el || el.disabled) return;
      el.focus();
      const pos = next.length - 4;
      el.setSelectionRange(pos, pos);
    });
  };

  const hasSeedContent =
    initialPrompt.trim().length > 0 || attachments.length > 0;
  const hasAdvancedCustom = Boolean(nativeId) || sandbox === "read-only";
  const controlsDisabled = busy || !hasOnlineHost || !runner;

  const placeholderText = !hasOnlineHost
    ? "等待电脑在线后即可下达任务…"
    : !workspace
      ? canBrowseRemoteFs
        ? "先选择或浏览主机目录，再给 Agent 下达任务…"
        : "请先在电脑端 AgentHub 中授权工作区目录…"
      : attachments.length > 0
        ? "补充说明，或按 Enter 直接带着附件启动…"
        : nativeId
          ? "输入追问立即接管，或直接点右侧发送按钮打开会话…"
          : `给 ${agentLabel} 下达任务，留空点发送直接进入空白会话…`;

  const submitTitle = busy
    ? "正在启动…"
    : !hasOnlineHost
      ? "当前暂无在线电脑"
      : !workspace
        ? "请先选择工作区目录"
        : nativeId
          ? hasSeedContent
            ? "接管并发送 (Enter)"
            : "接管已有会话 (Ctrl+Enter)"
          : hasSeedContent
            ? "启动并发送 (Enter)"
            : "开始空白会话 (Ctrl+Enter)";

  return (
    <form
      className={`remote-composer-card remote-launch-composer-card${dragOver ? " is-dragover" : ""}`}
      onSubmit={(event) => {
        event.preventDefault();
        if (canSubmit) onSubmit();
      }}
      onDragOver={(event) => {
        if (controlsDisabled) return;
        if (event.dataTransfer?.types.includes("Files")) {
          event.preventDefault();
          setDragOver(true);
        }
      }}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
          setDragOver(false);
        }
      }}
      onDrop={(event) => {
        event.preventDefault();
        setDragOver(false);
        if (controlsDisabled) return;
        const dropped = event.dataTransfer?.files;
        if (dropped && dropped.length > 0) {
          onFilesSelected(dropped);
        }
      }}
    >
      <RemoteAttachmentList
        attachments={attachments}
        onRemoveAttachment={onRemoveAttachment}
      />

      <div className="remote-composer-input-wrapper">
        <label htmlFor="remote-launch-prompt" className="sr-only">
          输入任务指令并启动会话
        </label>
        <textarea
          ref={textareaRef}
          id="remote-launch-prompt"
          className="remote-launch-composer-textarea"
          value={initialPrompt}
          disabled={busy || !hasOnlineHost}
          rows={2}
          onChange={(event) => {
            onInitialPromptChange(event.target.value);
            adjustFallbackHeight();
          }}
          onPaste={(event) => {
            const pastedFiles = event.clipboardData?.files;
            if (pastedFiles && pastedFiles.length > 0) {
              event.preventDefault();
              onFilesSelected(pastedFiles);
            }
          }}
          onKeyDown={(event) => {
            if (
              (event.ctrlKey || event.metaKey) &&
              event.key.toLowerCase() === "u"
            ) {
              event.preventDefault();
              if (!controlsDisabled) fileInputRef.current?.click();
              return;
            }
            if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
              event.preventDefault();
              if (canSubmit) onSubmit();
              return;
            }
            if (!isMobile && event.key === "Enter" && !event.shiftKey) {
              const isComposing =
                (event.nativeEvent as KeyboardEvent).isComposing ||
                event.keyCode === 229;
              if (isComposing) return;
              if (canSubmit && hasSeedContent) {
                event.preventDefault();
                onSubmit();
              }
            }
          }}
          placeholder={placeholderText}
        />
      </div>

      <div className="remote-composer-toolbar remote-launch-composer-toolbar">
        <div className="remote-composer-left remote-launch-composer-left">
          <RemoteAttachMenu
            open={attachMenuOpen}
            disabled={controlsDisabled}
            triggerLabel="添加附件或代码片段"
            fileInputRef={fileInputRef}
            menuWrapRef={attachMenuRef}
            onToggle={() => setAttachMenuOpen((prev) => !prev)}
            onClose={closeAttachMenu}
            onFilesSelected={onFilesSelected}
            onPasteFromClipboard={(closeAndRestoreFocus) =>
              void handlePasteFromClipboard(closeAndRestoreFocus)
            }
            onInsertCodeSnippet={handleInsertCodeSnippet}
          />

          <div
            className={`remote-launch-ws-group${!workspace && hasOnlineHost ? " needs-choice" : ""}`}
            title="选择任务运行的工作区目录"
          >
            <span className="remote-launch-ws-icon" aria-hidden="true">
              <svg
                width="14"
                height="14"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.9"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z" />
              </svg>
            </span>
            <Select
              variant="compact"
              placement="auto"
              label="工作区"
              value={workspace}
              placeholder="选择工作区"
              disabled={controlsDisabled || launchWorkspaceOptions.length === 0}
              options={launchWorkspaceOptions}
              onChange={onWorkspaceChange}
            />
            {canBrowseRemoteFs && onOpenFolderBrowser && (
              <button
                type="button"
                className="remote-launch-browse-icon-btn"
                title="浏览主机目录并授权"
                aria-label="浏览主机目录并授权"
                disabled={controlsDisabled}
                onClick={onOpenFolderBrowser}
              >
                <svg
                  width="14"
                  height="14"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.9"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="M12 10v6" />
                  <path d="M9 13h6" />
                  <path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z" />
                </svg>
              </button>
            )}
          </div>

          <div
            className="remote-permission-selector"
            title="设置新会话执行权限模式"
          >
            <Select
              variant="compact"
              placement="auto"
              label="执行权限模式"
              value={launchPermissionMode}
              disabled={controlsDisabled}
              options={permissionModeOptions}
              onChange={(next) =>
                onPermissionModeChange(next as RemotePermissionMode)
              }
            />
          </div>
        </div>

        <div className="remote-composer-actions remote-launch-composer-right">
          <div className="remote-model-selector" title="选择模型">
            <Select
              variant="compact"
              placement="auto"
              label="模型"
              value={model}
              disabled={controlsDisabled}
              options={launchModelOptions}
              onChange={onModelChange}
            />
          </div>
          <div className="remote-effort-selector" title="设置思考推理深度">
            <Select
              variant="compact"
              placement="auto"
              label="推理思考深度"
              value={effort}
              disabled={controlsDisabled}
              options={EFFORT_OPTIONS}
              onChange={(next) => onEffortChange(next as EffortLevel)}
            />
          </div>
          <button
            type="button"
            className={`remote-launch-more-btn${advancedOpen ? " open" : ""}${hasAdvancedCustom ? " has-custom" : ""}`}
            aria-expanded={advancedOpen}
            title="沙箱范围与恢复已有会话"
            onClick={onToggleAdvanced}
          >
            <svg
              width="14"
              height="14"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.9"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <line x1="4" y1="21" x2="4" y2="14" />
              <line x1="4" y1="10" x2="4" y2="3" />
              <line x1="12" y1="21" x2="12" y2="12" />
              <line x1="12" y1="8" x2="12" y2="3" />
              <line x1="20" y1="21" x2="20" y2="16" />
              <line x1="20" y1="12" x2="20" y2="3" />
              <line x1="1" y1="14" x2="7" y2="14" />
              <line x1="9" y1="8" x2="15" y2="8" />
              <line x1="17" y1="16" x2="23" y2="16" />
            </svg>
            <span>高级</span>
            {hasAdvancedCustom && (
              <span className="remote-launch-more-dot" aria-hidden="true" />
            )}
          </button>

          <button
            type="submit"
            className="remote-send-btn"
            title={submitTitle}
            aria-label={submitTitle}
            disabled={!canSubmit}
          >
            {busy ? (
              <span className="remote-launch-send-spinner" aria-hidden="true" />
            ) : (
              <svg
                width="16"
                height="16"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.5"
                strokeLinecap="round"
                strokeLinejoin="round"
                data-icon="arrow-up"
                aria-hidden="true"
              >
                <g className="ah-p ah-arrow-up">
                  <line x1="12" y1="19" x2="12" y2="5" />
                  <polyline points="5 12 12 5 19 12" />
                </g>
              </svg>
            )}
          </button>
        </div>
      </div>
    </form>
  );
}
