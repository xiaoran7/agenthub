import { memo, useState } from "react";
import { readableRemoteText } from "../../lib/remote-client";
import type { ConversationActivityEntry } from "@xiaoran7/agenthub-remote-core/fold";
import { summarizeWebActivitySentence } from "../../lib/remote-ux-helpers";
import { RemoteToolCard } from "../RemoteToolCard";
import { ThinkingAccordion } from "../ThinkingAccordion";
import { RemoteTurnDiffRollup } from "./RemoteTurnDiffRollup";

interface RemoteActivityGroupProps {
  entries: ConversationActivityEntry[];
  activeThinkingId?: string | undefined;
  allowLiveRunning?: boolean | undefined;
  defaultOpen?: boolean | undefined;
  forceOpen?: boolean | undefined;
  highlightQuery?: string | undefined;
  isActiveMatch?: boolean | undefined;
  activeMatchedEntryIds?: readonly string[] | undefined;
  anchorKey?: string | undefined;
}

function sameStringList(
  prev?: readonly string[],
  next?: readonly string[],
): boolean {
  if (prev === next) return true;
  if (!prev || !next || prev.length !== next.length) return false;
  return prev.every((value, index) => value === next[index]);
}

function sameActivityGroup(
  prev: RemoteActivityGroupProps,
  next: RemoteActivityGroupProps,
): boolean {
  return (
    prev.anchorKey === next.anchorKey &&
    prev.activeThinkingId === next.activeThinkingId &&
    (prev.allowLiveRunning ?? true) === (next.allowLiveRunning ?? true) &&
    (prev.defaultOpen ?? false) === (next.defaultOpen ?? false) &&
    (prev.forceOpen ?? false) === (next.forceOpen ?? false) &&
    (prev.highlightQuery ?? "") === (next.highlightQuery ?? "") &&
    (prev.isActiveMatch ?? false) === (next.isActiveMatch ?? false) &&
    sameStringList(prev.activeMatchedEntryIds, next.activeMatchedEntryIds) &&
    prev.entries.length === next.entries.length &&
    prev.entries.every((entry, index) => {
      const other = next.entries[index];
      if (entry.type === "tool") {
        return other?.type === "tool" && entry.item === other.item;
      }
      return (
        other?.type === "thinking" &&
        entry.id === other.id &&
        entry.text === other.text &&
        entry.unclosed === other.unclosed
      );
    })
  );
}

export const RemoteActivityGroup = memo(function RemoteActivityGroup({
  entries,
  activeThinkingId,
  allowLiveRunning = true,
  defaultOpen = false,
  forceOpen = false,
  highlightQuery,
  isActiveMatch = false,
  activeMatchedEntryIds,
  anchorKey,
}: RemoteActivityGroupProps) {
  // Always default collapsed — even while running — so multi-tool turns stay calm and scannable.
  const [open, setOpen] = useState(defaultOpen || forceOpen);
  const [prevForceOpen, setPrevForceOpen] = useState(forceOpen);
  if (forceOpen !== prevForceOpen) {
    setPrevForceOpen(forceOpen);
    if (forceOpen) setOpen(true);
  }
  const tools = entries.flatMap((entry) =>
    entry.type === "tool" ? [entry.item] : [],
  );
  const hasThinking = entries.length > tools.length;
  const lastEntry = entries.at(-1);
  const hasUnclosedThinking =
    lastEntry?.type === "thinking" && lastEntry.unclosed;
  const hasUnsettledRunning =
    activeThinkingId !== undefined ||
    tools.some((tool) => tool.status === "running");
  const isRunning = allowLiveRunning && hasUnsettledRunning;
  const status = isRunning
    ? "running"
    : tools.some((tool) => tool.status === "failed")
      ? "failed"
      : hasUnsettledRunning || hasUnclosedThinking
        ? "unknown"
        : "completed";
  const runningTool = tools.find((tool) => tool.status === "running");
  const sentence = summarizeWebActivitySentence(tools, hasThinking);
  const liveHint =
    isRunning && runningTool?.title ? runningTool.title : undefined;

  return (
    <div
      className={`remote-activity-cluster${isActiveMatch ? " is-find-active" : ""}`}
      data-anchor-key={anchorKey}
      data-find-match={isActiveMatch ? "active" : undefined}
    >
      <details
        className={`remote-activity-group remote-activity-quiet state-${status}`}
        open={open}
        onToggle={(event) => setOpen(event.currentTarget.open)}
      >
        <summary className="remote-activity-group-summary">
          <span className="remote-disclosure" aria-hidden="true">
            <svg
              width="12"
              height="12"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.2"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <polyline points="9 6 15 12 9 18" />
            </svg>
          </span>
          <span className="remote-activity-group-title">{sentence}</span>
          {liveHint && (
            <span className="remote-activity-group-preview">{liveHint}</span>
          )}
          <span className={`remote-tool-status ${status}`}>
            {status === "running" && (
              <span className="remote-tool-pulse-dots" aria-hidden="true">
                <span className="pulse-dot" />
                <span className="pulse-dot" />
                <span className="pulse-dot" />
              </span>
            )}
            <span className="status-label">
              {status === "running"
                ? "进行中"
                : status === "failed"
                  ? "异常"
                  : status === "unknown"
                    ? "状态未知"
                    : "已完成"}
            </span>
          </span>
        </summary>
        {open && (
          <div className="remote-activity-group-body">
            {entries.map((entry) =>
              entry.type === "tool" ? (
                <RemoteToolCard
                  key={entry.item.id}
                  item={entry.item}
                  allowLiveRunning={allowLiveRunning}
                  forceOpen={Boolean(
                    isActiveMatch &&
                    activeMatchedEntryIds?.includes(entry.item.id),
                  )}
                  highlightQuery={highlightQuery}
                  isActiveMatch={Boolean(
                    isActiveMatch &&
                    activeMatchedEntryIds?.includes(entry.item.id),
                  )}
                />
              ) : (
                <ThinkingAccordion
                  key={entry.id}
                  thoughtText={readableRemoteText(entry.text)}
                  isThinking={allowLiveRunning && entry.id === activeThinkingId}
                  embedded
                  highlightQuery={highlightQuery}
                  isActiveMatch={Boolean(
                    isActiveMatch && activeMatchedEntryIds?.includes(entry.id),
                  )}
                />
              ),
            )}
          </div>
        )}
      </details>

      <RemoteTurnDiffRollup tools={tools} />
    </div>
  );
}, sameActivityGroup);
