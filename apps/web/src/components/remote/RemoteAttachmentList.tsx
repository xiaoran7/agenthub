import type { RemoteAttachment } from "@xiaoran7/agenthub-remote-core/fold";

const PREVIEWABLE_IMAGE_MIME_RE = /^image\/(?:png|jpe?g|gif|webp|bmp|avif)$/iu;

export interface RemoteAttachmentListProps {
  attachments: readonly RemoteAttachment[];
  onRemoveAttachment: (index: number) => void;
}

export function RemoteAttachmentList({
  attachments,
  onRemoveAttachment,
}: RemoteAttachmentListProps) {
  if (attachments.length === 0) return null;

  return (
    <div
      className="remote-composer-attachments"
      role="list"
      aria-label="已选附件"
    >
      {attachments.map((att, idx) => (
        <div
          className="remote-attachment-chip"
          role="listitem"
          key={`${att.name}-${idx}`}
        >
          {att.encoding === "base64" &&
          att.data.length > 0 &&
          PREVIEWABLE_IMAGE_MIME_RE.test(att.media_type) ? (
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
  );
}
