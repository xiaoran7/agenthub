import { useCallback, useId, type RefObject } from "react";
import type {
  DiscoveryCandidate,
  RemoteAttachment,
  RemoteEvent,
  RemotePermissionMode,
  RemoteSession,
} from "@xiaoran7/agenthub-remote-core/fold";
import { getDisclosureAriaProps } from "../../lib/aria-state";
import { MenuPopoverGroup } from "../MenuPopover";
import { QueuedPromptBar, type QueuedPrompt } from "../QueuedPromptBar";
import {
  ChevronDownIcon,
  EFFORT_OPTIONS,
  PERMISSION_MODE_OPTIONS,
  QUICK_PROMPT_SNIPPETS,
} from "../remote-console-constants";
import { RemoteContextCapacity } from "../RemoteContextCapacity";
import { Select } from "../Select";
import { RemoteAttachmentList } from "./RemoteAttachmentList";
import { RemoteAttachMenu } from "./RemoteAttachMenu";
import type { EffortLevel } from "./useRemoteComposer";

export interface RemoteComposerProps {
  session?: RemoteSession | undefined;
  events: RemoteEvent[];
  candidate?: DiscoveryCandidate | undefined;
  itemsCount: number;
  isMobile: boolean;
  connected: boolean;
  canTakeControl: boolean;
  isReadOnlyExternal: boolean;
  canSend: boolean;
  busy: boolean;
  isTurnExecuting: boolean;
  submittingInterrupt: boolean;
  showContinueChip: boolean;
  onContinueInterrupted: () => void;
  text: string;
  setText: React.Dispatch<React.SetStateAction<string>>;
  attachments: RemoteAttachment[];
  onRemoveAttachment: (index: number) => void;
  activeQueuedPrompt?: QueuedPrompt | undefined;
  onSendQueuedNow: () => void;
  onEditQueued: () => void;
  onCancelQueued: () => void;
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  fileInputRef: RefObject<HTMLInputElement | null>;
  attachMenuRef: RefObject<HTMLDivElement | null>;
  attachMenuOpen: boolean;
  setAttachMenuOpen: React.Dispatch<React.SetStateAction<boolean>>;
  attachQuickPromptsOpen: boolean;
  setAttachQuickPromptsOpen: React.Dispatch<React.SetStateAction<boolean>>;
  permissionMode: RemotePermissionMode;
  onPermissionModeChange: (mode: RemotePermissionMode) => void;
  sessionModel: string;
  sessionModelOptions: Array<{ value: string; label: string }>;
  onSessionModelChange: (model: string) => void;
  effort: EffortLevel;
  onEffortChange: (effort: EffortLevel) => void;
  adjustTextareaHeight: () => void;
  onFilesSelected: (files: FileList | File[]) => void;
  onPasteFromClipboard: () => void;
  onInsertCodeSnippet: () => void;
  onSendCurrentPrompt: () => void;
  onEnqueueCurrentPrompt: () => void;
  onInterrupt: () => void;
}

export function RemoteComposer({
  session,
  events,
  candidate,
  itemsCount,
  isMobile,
  connected,
  canTakeControl,
  isReadOnlyExternal,
  canSend,
  busy,
  isTurnExecuting,
  submittingInterrupt,
  showContinueChip,
  onContinueInterrupted,
  text,
  setText,
  attachments,
  onRemoveAttachment,
  activeQueuedPrompt,
  onSendQueuedNow,
  onEditQueued,
  onCancelQueued,
  textareaRef,
  fileInputRef,
  attachMenuRef,
  attachMenuOpen,
  setAttachMenuOpen,
  attachQuickPromptsOpen,
  setAttachQuickPromptsOpen,
  permissionMode,
  onPermissionModeChange,
  sessionModel,
  sessionModelOptions,
  onSessionModelChange,
  effort,
  onEffortChange,
  adjustTextareaHeight,
  onFilesSelected,
  onPasteFromClipboard,
  onInsertCodeSnippet,
  onSendCurrentPrompt,
  onEnqueueCurrentPrompt,
  onInterrupt,
}: RemoteComposerProps) {
  const canComposeControls = (connected || canTakeControl) && !busy;
  const quickPromptsGroupId = useId();
  const closeAttachMenu = useCallback(() => {
    setAttachMenuOpen(false);
    setAttachQuickPromptsOpen(false);
  }, [setAttachMenuOpen, setAttachQuickPromptsOpen]);
  return (
    <div className="remote-composer-region">
      {showContinueChip && (
        <div className="remote-continue-chip-row">
          <button
            type="button"
            className="remote-continue-chip"
            disabled={busy || !canSend}
            onClick={onContinueInterrupted}
          >
            <svg
              width="13"
              height="13"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <polygon points="5 3 19 12 5 21 5 3" />
            </svg>
            <span>继续这一步</span>
          </button>
        </div>
      )}

      <form
        className="remote-composer-card"
        onSubmit={(event) => {
          event.preventDefault();
          onSendCurrentPrompt();
        }}
      >
        {activeQueuedPrompt && (
          <QueuedPromptBar
            queued={activeQueuedPrompt}
            canSendNow={Boolean(
              (connected || canTakeControl) && canSend && !isTurnExecuting,
            )}
            connected={connected}
            canTakeControl={canTakeControl}
            isReadOnlyExternal={isReadOnlyExternal}
            isTurnExecuting={isTurnExecuting}
            onSendNow={onSendQueuedNow}
            onEdit={onEditQueued}
            onCancel={onCancelQueued}
          />
        )}

        <RemoteAttachmentList
          attachments={attachments}
          onRemoveAttachment={onRemoveAttachment}
        />

        <div className="remote-composer-input-wrapper">
          <label htmlFor="remote-prompt" className="sr-only">
            发送消息给当前会话
          </label>
          <textarea
            ref={textareaRef}
            id="remote-prompt"
            value={text}
            onChange={(event) => {
              setText(event.target.value);
              adjustTextareaHeight();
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
                if (canComposeControls) {
                  fileInputRef.current?.click();
                }
                return;
              }
              const isComposing =
                (event.nativeEvent as KeyboardEvent).isComposing ||
                event.keyCode === 229;
              // 移动端不通过回车触发发送；桌面端双重互锁防输入法选词误发
              if (
                !isMobile &&
                event.key === "Enter" &&
                !event.shiftKey &&
                !isComposing
              ) {
                event.preventDefault();
                onSendCurrentPrompt();
              }
            }}
            placeholder={
              !session
                ? "等待电脑确认会话…（可先编辑草稿）"
                : !session.online
                  ? "电脑离线，可先编写草稿…"
                  : isReadOnlyExternal
                    ? "电脑端正在执行中，当前只读同步"
                    : !connected
                      ? canTakeControl
                        ? "输入消息，发送将自动接管会话…"
                        : "等待连接恢复，可先编辑草稿…"
                      : isTurnExecuting
                        ? isMobile
                          ? '输入下一条消息，点"排队"加入待发…'
                          : "输入下一条消息，按 Enter 加入待发队列…"
                        : itemsCount === 0
                          ? "输入指令开始新对话…"
                          : "继续这段工作…"
            }
            rows={1}
            disabled={isReadOnlyExternal}
          />
        </div>

        <div className="remote-composer-toolbar">
          <div className="remote-composer-left">
            <RemoteAttachMenu
              open={attachMenuOpen}
              disabled={!canComposeControls}
              triggerLabel="添加内容或附件"
              fileInputRef={fileInputRef}
              menuWrapRef={attachMenuRef}
              onToggle={() => {
                setAttachMenuOpen((prev) => {
                  if (prev) setAttachQuickPromptsOpen(false);
                  return !prev;
                });
              }}
              onClose={closeAttachMenu}
              onFilesSelected={onFilesSelected}
              onPasteFromClipboard={onPasteFromClipboard}
              onInsertCodeSnippet={onInsertCodeSnippet}
              extraMenuItems={
                <>
                  <div
                    className="remote-attach-menu-divider"
                    role="separator"
                  />
                  <button
                    type="button"
                    role="menuitem"
                    {...getDisclosureAriaProps(
                      attachQuickPromptsOpen,
                      quickPromptsGroupId,
                    )}
                    className={`remote-attach-menu-item ${attachQuickPromptsOpen ? "active" : ""}`}
                    onClick={() => setAttachQuickPromptsOpen((prev) => !prev)}
                  >
                    <span
                      className="remote-attach-menu-icon"
                      aria-hidden="true"
                    >
                      <svg
                        width="15"
                        height="15"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="1.9"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        data-icon="bolt"
                      >
                        <polygon
                          className="ah-p ah-bolt"
                          points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"
                        />
                      </svg>
                    </span>
                    <span className="remote-attach-menu-label">快捷指令</span>
                    <ChevronDownIcon
                      size={12}
                      className={`remote-attach-chevron ${attachQuickPromptsOpen ? "open" : ""}`}
                    />
                  </button>
                  {attachQuickPromptsOpen && (
                    <MenuPopoverGroup
                      id={quickPromptsGroupId}
                      className="remote-attach-sublist"
                      ariaLabel="快捷指令"
                    >
                      {QUICK_PROMPT_SNIPPETS.map((snippet) => (
                        <button
                          key={snippet.label}
                          type="button"
                          role="menuitem"
                          className="remote-attach-subitem"
                          onClick={() => {
                            setAttachMenuOpen(false);
                            setAttachQuickPromptsOpen(false);
                            setText((prev) =>
                              prev ? `${prev}\n${snippet.text}` : snippet.text,
                            );
                            requestAnimationFrame(() => {
                              adjustTextareaHeight();
                              textareaRef.current?.focus();
                            });
                          }}
                        >
                          {snippet.label}
                        </button>
                      ))}
                    </MenuPopoverGroup>
                  )}
                </>
              }
            />
            <div
              className="remote-permission-selector"
              title="设置当前会话执行权限模式"
            >
              <Select
                variant="compact"
                placement="top"
                label="权限模式"
                value={permissionMode}
                disabled={!canComposeControls}
                options={PERMISSION_MODE_OPTIONS}
                onChange={(next) =>
                  onPermissionModeChange(next as RemotePermissionMode)
                }
              />
            </div>
          </div>

          <div className="remote-composer-actions">
            <div className="remote-model-selector" title="选择本轮对话模型">
              <Select
                variant="compact"
                placement="top"
                label="会话模型"
                value={sessionModel}
                disabled={!canComposeControls}
                options={sessionModelOptions}
                onChange={onSessionModelChange}
              />
            </div>
            <div
              className="remote-effort-selector"
              title="设置本轮思考推理深度"
            >
              <Select
                variant="compact"
                placement="top"
                label="推理思考深度"
                value={effort}
                disabled={!canComposeControls}
                options={EFFORT_OPTIONS}
                onChange={(next) => onEffortChange(next as EffortLevel)}
              />
            </div>
            <RemoteContextCapacity
              events={events}
              candidate={candidate}
              readOnly={!connected && !canTakeControl}
            />
            {isTurnExecuting ? (
              <div className="remote-live-action-pair">
                {(text.trim() || attachments.length > 0) && (
                  <button
                    type="button"
                    className="remote-queue-btn"
                    title="加入待发队列，当前轮次完成后自动发送"
                    disabled={!connected || busy}
                    onClick={onEnqueueCurrentPrompt}
                  >
                    排队
                  </button>
                )}
                {session?.binding.current_turn_id ? (
                  <button
                    type="button"
                    className="remote-interrupt-btn"
                    title="停止这一轮"
                    disabled={!connected || busy || submittingInterrupt}
                    onClick={onInterrupt}
                  >
                    <svg
                      width="12"
                      height="12"
                      viewBox="0 0 24 24"
                      fill="currentColor"
                    >
                      <rect x="4" y="4" width="16" height="16" rx="2" />
                    </svg>
                    <span>{submittingInterrupt ? "停止中…" : "停止"}</span>
                  </button>
                ) : null}
              </div>
            ) : (
              <button
                type="submit"
                className="remote-send-btn"
                title={
                  canTakeControl
                    ? "发送消息（自动接管会话）"
                    : !connected
                      ? "等待会话连接恢复"
                      : text.trim() || attachments.length > 0
                        ? "发送消息 (Enter)"
                        : "请输入消息内容"
                }
                aria-label={
                  canTakeControl
                    ? "发送消息并自动接管会话"
                    : text.trim() || attachments.length > 0
                      ? "发送消息"
                      : "请输入消息内容"
                }
                disabled={
                  !canSend || busy || (!text.trim() && attachments.length === 0)
                }
              >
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
                >
                  <g className="ah-p ah-arrow-up">
                    <line x1="12" y1="19" x2="12" y2="5" />
                    <polyline points="5 12 12 5 19 12" />
                  </g>
                </svg>
              </button>
            )}
          </div>
        </div>
      </form>
    </div>
  );
}
