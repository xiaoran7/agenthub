import { useRef, type ReactNode, type RefObject } from "react";
import { useMenuKeyboard } from "../../lib/useMenuKeyboard";

export interface RemoteAttachMenuProps {
  open: boolean;
  disabled: boolean;
  triggerLabel: string;
  fileInputRef: RefObject<HTMLInputElement | null>;
  menuWrapRef: RefObject<HTMLDivElement | null>;
  onToggle: () => void;
  onClose: () => void;
  onFilesSelected: (files: FileList | File[]) => void;
  onPasteFromClipboard: (closeAndRestoreFocus: () => void) => void;
  onInsertCodeSnippet: (closeAndRestoreFocus: () => void) => void;
  extraMenuItems?: ReactNode;
}

export function RemoteAttachMenu({
  open,
  disabled,
  triggerLabel,
  fileInputRef,
  menuWrapRef,
  onToggle,
  onClose,
  onFilesSelected,
  onPasteFromClipboard,
  onInsertCodeSnippet,
  extraMenuItems,
}: RemoteAttachMenuProps) {
  const attachTriggerRef = useRef<HTMLButtonElement>(null);
  const attachPopoverRef = useRef<HTMLDivElement>(null);
  const {
    onMenuKeyDown: onAttachMenuKeyDown,
    closeAndRestoreFocus: closeAttachMenuAndRestoreFocus,
  } = useMenuKeyboard({
    open,
    menuRef: attachPopoverRef,
    triggerRef: attachTriggerRef,
    onClose,
  });

  return (
    <>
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
      <div className="remote-attach-menu-wrap" ref={menuWrapRef}>
        <button
          ref={attachTriggerRef}
          type="button"
          className={`remote-attach-btn ${open ? "open" : ""}`}
          title={triggerLabel}
          aria-label={triggerLabel}
          aria-haspopup="menu"
          aria-expanded={open}
          disabled={disabled}
          onClick={onToggle}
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
        {open && (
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
              <span className="remote-attach-menu-label">添加文件或图片</span>
              <kbd className="remote-attach-menu-kbd">Ctrl+U</kbd>
            </button>
            <button
              type="button"
              role="menuitem"
              tabIndex={-1}
              className="remote-attach-menu-item"
              onClick={() =>
                onPasteFromClipboard(closeAttachMenuAndRestoreFocus)
              }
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
              onClick={() =>
                onInsertCodeSnippet(closeAttachMenuAndRestoreFocus)
              }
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
            {extraMenuItems}
          </div>
        )}
      </div>
    </>
  );
}
