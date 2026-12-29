import type {
  ConversationGroup,
  ConversationItem,
} from "@xiaoran7/agenthub-remote-core/fold";
import { getGroupAnchorKey } from "./timeline-anchor";

export interface TranscriptMatch {
  groupIndex: number;
  anchorKey: string;
  isActivityGroup: boolean;
  matchedEntryIds: string[];
}

export interface HighlightSegment {
  text: string;
  matched: boolean;
}

function includesIgnoreCase(
  value: string | undefined,
  needleLower: string,
): boolean {
  return Boolean(value && value.toLowerCase().includes(needleLower));
}

export function conversationItemMatches(
  item: ConversationItem,
  needleLower: string,
  answerText?: string,
): boolean {
  return (
    includesIgnoreCase(item.text, needleLower) ||
    includesIgnoreCase(answerText, needleLower) ||
    includesIgnoreCase(item.title, needleLower) ||
    includesIgnoreCase(item.command, needleLower) ||
    includesIgnoreCase(item.output, needleLower) ||
    includesIgnoreCase(item.description, needleLower)
  );
}

export function findMatchingTranscriptGroups(
  itemGroups: ReadonlyArray<ConversationGroup>,
  query: string,
): TranscriptMatch[] {
  const needle = query.trim().toLowerCase();
  if (!needle || itemGroups.length === 0) return [];

  const matches: TranscriptMatch[] = [];
  for (let groupIndex = 0; groupIndex < itemGroups.length; groupIndex += 1) {
    const group = itemGroups[groupIndex]!;
    if (group.type === "single") {
      if (conversationItemMatches(group.item, needle, group.answerText)) {
        matches.push({
          groupIndex,
          anchorKey: getGroupAnchorKey(group),
          isActivityGroup: false,
          matchedEntryIds: [group.item.id],
        });
      }
      continue;
    }

    const matchedEntryIds: string[] = [];
    for (const entry of group.entries) {
      if (entry.type === "tool") {
        if (conversationItemMatches(entry.item, needle)) {
          matchedEntryIds.push(entry.item.id);
        }
      } else if (includesIgnoreCase(entry.text, needle)) {
        matchedEntryIds.push(entry.id);
      }
    }
    if (matchedEntryIds.length > 0) {
      matches.push({
        groupIndex,
        anchorKey: getGroupAnchorKey(group),
        isActivityGroup: true,
        matchedEntryIds,
      });
    }
  }
  return matches;
}

export function clampMatchIndex(current: number, total: number): number {
  if (total <= 0) return 0;
  if (current < 0) return 0;
  if (current >= total) return total - 1;
  return current;
}

export function stepMatchIndex(
  current: number,
  total: number,
  delta: 1 | -1,
): number {
  if (total <= 0) return 0;
  return (((current + delta) % total) + total) % total;
}

export function splitHighlightSegments(
  text: string,
  query: string,
): HighlightSegment[] {
  const needle = query.trim().toLowerCase();
  if (!needle || !text) {
    return text ? [{ text, matched: false }] : [];
  }

  const lower = text.toLowerCase();
  const segments: HighlightSegment[] = [];
  let cursor = 0;
  let foundAt = lower.indexOf(needle, cursor);

  while (foundAt !== -1) {
    if (foundAt > cursor) {
      segments.push({ text: text.slice(cursor, foundAt), matched: false });
    }
    const end = foundAt + needle.length;
    segments.push({ text: text.slice(foundAt, end), matched: true });
    cursor = end;
    foundAt = lower.indexOf(needle, cursor);
  }

  if (cursor < text.length) {
    segments.push({ text: text.slice(cursor), matched: false });
  }
  return segments;
}

export interface ModalFocusElementLike {
  closest?: ((selector: string) => unknown) | undefined;
}

export interface FindShortcutGuardParams {
  hasActiveSession: boolean;
  hasBlockingModalOpen: boolean;
  hasOpenDomModal?: boolean | undefined;
  activeElement?: ModalFocusElementLike | null | undefined;
}

const MODAL_FOCUS_SELECTOR = 'dialog[open], [aria-modal="true"]';

export function hasOpenModalDialogInDom(
  doc: Pick<Document, "querySelector"> | undefined = typeof document !==
  "undefined"
    ? document
    : undefined,
): boolean {
  if (!doc) return false;
  return Boolean(doc.querySelector(MODAL_FOCUS_SELECTOR));
}

export function shouldInterceptFindInSession({
  hasActiveSession,
  hasBlockingModalOpen,
  hasOpenDomModal = false,
  activeElement,
}: FindShortcutGuardParams): boolean {
  if (!hasActiveSession || hasBlockingModalOpen || hasOpenDomModal) {
    return false;
  }
  if (activeElement?.closest?.(MODAL_FOCUS_SELECTOR)) {
    return false;
  }
  return true;
}
