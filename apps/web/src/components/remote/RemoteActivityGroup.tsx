import { memo, useState } from "react";
import { readableRemoteText } from "../../lib/remote-client";
import type {
  ConversationActivityEntry,
  ConversationItem,
} from "../../lib/remote-types";
import { RemoteToolCard } from "../RemoteToolCard";
import { ThinkingAccordion } from "../ThinkingAccordion";

/**
 * A one-line preview of what a tool group actually did.
 *
 * Only distinct command snippets are listed: repeating one label three times
 * (`exec · exec · exec`) or echoing an empty detail buries the single bit that
 * tells a reader what the turn is working on.
 */
function groupPreview(items: ConversationItem[]): string {
  const seen = new Set<string>();
  const parts: string[] = [];
  for (const item of items) {
    const detail = (item.description ?? item.command ?? "").trim();
    const line = detail.split("\n").find((part) => part.trim().length > 0);
    if (!line || line.includes("[local_path_redacted]")) continue;
    const snippet = line.trim().slice(0, 40);
    if (seen.has(snippet)) continue;
    seen.add(snippet);
    parts.push(`${item.title ?? "工具"} ${snippet}`);
    if (parts.length === 2) break;
  }
  return parts.join(" · ");
}

interface RemoteActivityGroupProps {
  entries: ConversationActivityEntry[];
  activeThinkingId?: string | undefined;
}

function sameActivityGroup(
  prev: RemoteActivityGroupProps,
  next: RemoteActivityGroupProps,
): boolean {
  return (
    prev.activeThinkingId === next.activeThinkingId &&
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
}: RemoteActivityGroupProps) {
  const [userOpen, setUserOpen] = useState<boolean | null>(null);
  const tools = entries.flatMap((entry) =>
    entry.type === "tool" ? [entry.item] : [],
  );
  const hasThinking = entries.length > tools.length;
  const isRunning =
    activeThinkingId !== undefined ||
    tools.some((tool) => tool.status === "running");
  const status = isRunning
    ? "running"
    : tools.some((tool) => tool.status === "failed")
      ? "failed"
      : "completed";
  const title = hasThinking
    ? tools.length > 0
      ? `思考摘要 · ${tools.length} 次工具调用`
      : "思考摘要"
    : `执行了 ${tools.length} 项操作`;
  const open = userOpen ?? isRunning;
  return (
    <details
      className={`remote-activity-group state-${status}`}
      open={open}
      onToggle={(event) => {
        const nextOpen = event.currentTarget.open;
        setUserOpen((prev) =>
          prev === null && nextOpen === isRunning ? prev : nextOpen,
        );
      }}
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
        <span className="remote-activity-group-icon" aria-hidden="true">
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
            <path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z" />
          </svg>
        </span>
        <span className="remote-activity-group-title">{title}</span>
        <span className="remote-activity-group-preview">
          {groupPreview(tools)}
        </span>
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
              ? "进行中…"
              : status === "failed"
                ? "异常"
                : "已完成"}
          </span>
        </span>
      </summary>
      <div className="remote-activity-group-body">
        {entries.map((entry) =>
          entry.type === "tool" ? (
            <RemoteToolCard key={entry.item.id} item={entry.item} />
          ) : (
            <ThinkingAccordion
              key={entry.id}
              thoughtText={readableRemoteText(entry.text)}
              isThinking={entry.id === activeThinkingId}
              embedded
            />
          ),
        )}
      </div>
    </details>
  );
}, sameActivityGroup);
