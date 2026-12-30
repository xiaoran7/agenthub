import { memo } from "react";
import { useClipboardCopy } from "../lib/useClipboardCopy";
import {
  isRedactedPathOnly,
  readableRemoteText,
  splitThinkingContent,
  type ConversationItem,
} from "@xiaoran7/agenthub-remote-core/fold";
import { MarkdownView } from "./MarkdownView";
import { RemoteMessageImages } from "./RemoteMessageImages";
import { ThinkingAccordion } from "./ThinkingAccordion";
import { includesCaseInsensitive } from "../lib/transcript-find";

export function CheckIcon({
  size = 12,
  className = "",
}: {
  size?: number;
  className?: string;
}) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
    >
      <polyline points="20 6 9 17 4 12" />
    </svg>
  );
}

export function CopyIcon({
  size = 12,
  className = "",
}: {
  size?: number;
  className?: string;
}) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      data-icon="copy"
      aria-hidden="true"
    >
      <rect
        className="ah-p ah-copy-front"
        width="14"
        height="14"
        x="8"
        y="8"
        rx="2"
        ry="2"
      />
      <path
        className="ah-p ah-copy-back"
        d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"
      />
    </svg>
  );
}

export interface RemoteMessageCardProps {
  item: ConversationItem;
  answerText?: string | undefined;
  isStreamingThis: boolean;
  providerName?: string | undefined;
  anchorKey?: string | undefined;
  highlightQuery?: string | undefined;
  isActiveMatch?: boolean | undefined;
}

export const RemoteMessageCard = memo(function RemoteMessageCard({
  item,
  answerText,
  isStreamingThis,
  providerName,
  anchorKey,
  highlightQuery,
  isActiveMatch = false,
}: RemoteMessageCardProps) {
  const { copied, copy } = useClipboardCopy({
    resetMs: 1800,
    defaultAnnouncement: "已复制回复内容",
  });

  const text = answerText ?? item.text;
  const hasImages = Boolean(item.images && item.images.length > 0);
  if (isRedactedPathOnly(text) && !hasImages) {
    return null;
  }
  const rawText = isRedactedPathOnly(text) ? "" : readableRemoteText(text);
  const { thinking, cleanText, isThinkingLive } =
    item.kind === "assistant"
      ? splitThinkingContent(rawText, isStreamingThis)
      : {
          thinking: null,
          cleanText: rawText,
          isThinkingLive: false,
        };

  const isSending = item.kind === "user" && item.status === "running";
  const canCopyAssistant =
    item.kind === "assistant" &&
    !isStreamingThis &&
    cleanText.trim().length > 0;

  const copyMessage = () => {
    if (!cleanText) return;
    void copy(cleanText);
  };

  const forceOpenThinking = Boolean(
    isActiveMatch &&
    thinking &&
    highlightQuery &&
    includesCaseInsensitive(thinking, highlightQuery),
  );

  return (
    <article
      className={`remote-message ${item.kind} ${isSending ? "sending optimistic" : ""}${isActiveMatch ? " is-find-active" : ""}`}
      data-anchor-key={anchorKey}
      data-find-match={isActiveMatch ? "active" : undefined}
    >
      {item.kind !== "user" && (
        <div className="remote-turn-tag">
          <span className="remote-turn-marker" aria-hidden="true" />
          <small>{providerName}</small>
          {canCopyAssistant && (
            <button
              type="button"
              className={`remote-msg-copy-btn ${copied ? "copied" : ""}`}
              onClick={copyMessage}
              title={copied ? "已复制回复内容" : "复制回复内容"}
              aria-label={copied ? "已复制回复内容" : "复制回复内容"}
            >
              {copied ? <CheckIcon size={12} /> : <CopyIcon size={12} />}
              <span>{copied ? "已复制" : "复制"}</span>
            </button>
          )}
        </div>
      )}
      <div className="remote-message-body">
        {hasImages && <RemoteMessageImages images={item.images} />}
        {thinking && (
          <ThinkingAccordion
            thoughtText={thinking}
            isThinking={isThinkingLive}
            forceOpen={forceOpenThinking}
            highlightQuery={highlightQuery}
            isActiveMatch={isActiveMatch}
          />
        )}
        {(cleanText || (!thinking && !hasImages)) && (
          <MarkdownView
            content={cleanText}
            streaming={isStreamingThis}
            highlightQuery={highlightQuery}
            isActiveMatch={isActiveMatch}
          />
        )}
        {isSending && (
          <div className="remote-sending-indicator" role="status">
            <span className="remote-sending-dot" aria-hidden="true" />
            <span>发送中…</span>
          </div>
        )}
      </div>
    </article>
  );
});
