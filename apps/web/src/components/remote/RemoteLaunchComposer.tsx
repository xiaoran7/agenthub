import { useCallback, useEffect, useRef, useState } from "react";
import type {
  RemoteAttachment,
  RemotePermissionMode,
} from "@xiaoran7/agenthub-remote-core/fold";
import { useMenuKeyboard } from "../../lib/useMenuKeyboard";
import { EFFORT_OPTIONS } from "../remote-console-constants";
import { Select, type SelectOption } from "../Select";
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
  closeAndRestoreFocus();
  try {
    if (clipboard && typeof clipboard.read === "function") {
      const clipItems = await clipboard.read();
      const files: File[] = [];
      for (const item of clipItems) {
        const imgType = item.types.find((t) => t.startsWith("image/"));
        if (imgType) {
          const blob = await item.getType(imgType);
          const ext = imgType.split("/")[1]?.split("+")[0] || "png";
          files.push(
            new File([blob], `clipboard-${Date.now()}.${ext}`, {
              type: imgType,
            }),
          );
        }
      }
      if (files.length > 0) {
        onFilesSelected(files);
        return;
      }
    }
    if (clipboard && typeof clipboard.readText === "function") {
      const clipText = await clipboard.readText();
      if (clipText) {
        onInitialPromptChange(
          initialPrompt ? `${initialPrompt}${clipText}` : clipText,
        );
        focusTextarea();
        return;
      }
    }
    onError("剪贴板为空，可直接按 Ctrl+V 粘贴文字或截图");
    focusTextarea();
  } catch {
    onError("浏览器限制了剪贴板读取，请在输入框中直接按 Ctrl+V 粘贴");
    focusTextarea();
  }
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
  const attachTriggerRef = useRef<HTMLButtonElement>(null);
  const attachPopoverRef = useRef<HTMLDivElement>(null);
  const [attachMenuOpen, setAttachMenuOpen] = useState(false);
  const [dragOver, setDragOver] = useState(false);

  const closeAttachMenu = useCallback(() => {
    setAttachMenuOpen(false);
  }, []);
  const {
    onMenuKeyDown: onAttachMenuKeyDown,
    closeAndRestoreFocus: closeAttachMenuAndRestoreFocus,
  } = useMenuKeyboard({
    open: attachMenuOpen,
    menuRef: attachPopoverRef,
    triggerRef: attachTriggerRef,
    onClose: closeAttachMenu,
  });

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

  const handlePasteFromClipboard = async () => {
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

  const handleInsertCodeSnippet = () => {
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
      {attachments.length > 0 && (
        <div className="remote-composer-attachments" aria-label="已选附件">
          {attachments.map((att, idx) => (
            <div className="remote-attachment-chip" key={`${att.name}-${idx}`}>
              {att.encoding === "base64" &&
              att.data.length > 0 &&
              /^image\/(?:png|jpe?g|gif|webp|bmp|avif)$/iu.test(
                att.media_type,
              ) ? (
                <img
                  className="remote-attachment-thumb"
                  src={`data:${att.media_type};base64,${att.data}`}
                  alt={att.name}
                  onError={(e) => {
                    e.currentTarget.style.display = "none";
                  }}
                />
              ) : (
                <span className="remote-attachment-icon" aria-hidden="true">
                  <svg
                    width="13"
                    height="13"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
                    <polyline points="14 2 14 8 20 8" />
                  </svg>
                </span>
              )}
              <span className="remote-attachment-name" title={att.name}>
                {att.name}
              </span>
              <button
                type="button"
                className="remote-attachment-remove"
                aria-label={`移除附件 ${att.name}`}
                onClick={() => onRemoveAttachment(idx)}
              >
                ×
              </button>
            </div>
          ))}
        </div>
      )}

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
          <input
            ref={fileInputRef}
            type="file"
            multiple
            hidden
            onChange={(event) => {
              if (event.target.files) {
                onFilesSelected(event.target.files);
                event.target.value = "";
              }
            }}
          />
          <div className="remote-attach-menu-wrap" ref={attachMenuRef}>
            <button
              ref={attachTriggerRef}
              type="button"
              className={`remote-attach-btn ${attachMenuOpen ? "open" : ""}`}
              title="添加附件或代码片段"
              aria-label="添加附件或代码片段"
              aria-haspopup="menu"
              aria-expanded={attachMenuOpen}
              disabled={controlsDisabled}
              onClick={() => setAttachMenuOpen((prev) => !prev)}
            >
              <svg
                width="17"
                height="17"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <line x1="12" y1="5" x2="12" y2="19" />
                <line x1="5" y1="12" x2="19" y2="12" />
              </svg>
            </button>
            {attachMenuOpen && (
              <div
                ref={attachPopoverRef}
                className="remote-attach-popover"
                role="menu"
                aria-label="添加附件或快捷内容"
                onKeyDown={onAttachMenuKeyDown}
              >
                <button
                  type="button"
                  role="menuitem"
                  tabIndex={-1}
                  className="remote-attach-menu-item"
                  onClick={() => {
                    closeAttachMenuAndRestoreFocus();
                    fileInputRef.current?.click();
                  }}
                >
                  <span className="remote-attach-menu-icon" aria-hidden="true">
                    <svg
                      width="15"
                      height="15"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.9"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      data-icon="paperclip"
                    >
                      <path
                        className="ah-p ah-clip"
                        d="m21.44 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l8.57-8.57A4 4 0 1 1 18 8.84l-8.59 8.57a2 2 0 0 1-2.83-2.83l8.49-8.48"
                      />
                    </svg>
                  </span>
                  <span className="remote-attach-menu-label">
                    添加文件或图片
                  </span>
                  <kbd className="remote-attach-menu-kbd">Ctrl+U</kbd>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  tabIndex={-1}
                  className="remote-attach-menu-item"
                  onClick={() => void handlePasteFromClipboard()}
                >
                  <span className="remote-attach-menu-icon" aria-hidden="true">
                    <svg
                      width="15"
                      height="15"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.9"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      data-icon="clipboard"
                    >
                      <rect
                        className="ah-p ah-clip-top"
                        x="9"
                        y="2"
                        width="6"
                        height="4"
                        rx="1"
                        ry="1"
                      />
                      <path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2" />
                    </svg>
                  </span>
                  <span className="remote-attach-menu-label">从剪贴板粘贴</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  tabIndex={-1}
                  className="remote-attach-menu-item"
                  onClick={handleInsertCodeSnippet}
                >
                  <span className="remote-attach-menu-icon" aria-hidden="true">
                    <svg
                      width="15"
                      height="15"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.9"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      data-icon="code"
                    >
                      <polyline
                        className="ah-p ah-code-right"
                        points="16 18 22 12 16 6"
                      />
                      <polyline
                        className="ah-p ah-code-left"
                        points="8 6 2 12 8 18"
                      />
                    </svg>
                  </span>
                  <span className="remote-attach-menu-label">插入代码片段</span>
                </button>
              </div>
            )}
          </div>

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
