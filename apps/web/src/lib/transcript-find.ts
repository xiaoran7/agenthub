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

const REGEXP_SYNTAX_CHARS = /[.*+?^${}()|[\]\\]/g;

function escapeRegExpLiteral(value: string): string {
  return value.replace(REGEXP_SYNTAX_CHARS, "\\$&");
}

function createLiteralSearchRegex(
  query: string,
  global: boolean,
): RegExp | null {
  const trimmed = query.trim();
  if (!trimmed) return null;
  const escaped = escapeRegExpLiteral(trimmed);
  try {
    return new RegExp(escaped, global ? "giu" : "iu");
  } catch {
    return new RegExp(escaped, global ? "gi" : "i");
  }
}

function matchesPattern(
  value: string | undefined,
  pattern: RegExp | null,
): boolean {
  return Boolean(value && pattern && pattern.test(value));
}

export function includesCaseInsensitive(
  value: string | undefined,
  query: string,
): boolean {
  return matchesPattern(value, createLiteralSearchRegex(query, false));
}

export function conversationItemMatches(
  item: ConversationItem,
  needleOrPattern: string | RegExp,
  answerText?: string,
): boolean {
  const pattern =
    typeof needleOrPattern === "string"
      ? createLiteralSearchRegex(needleOrPattern, false)
      : needleOrPattern;
  if (!pattern) return false;
  return (
    matchesPattern(item.text, pattern) ||
    matchesPattern(answerText, pattern) ||
    matchesPattern(item.title, pattern) ||
    matchesPattern(item.command, pattern) ||
    matchesPattern(item.output, pattern) ||
    matchesPattern(item.description, pattern)
  );
}

export function findMatchingTranscriptGroups(
  itemGroups: ReadonlyArray<ConversationGroup>,
  query: string,
): TranscriptMatch[] {
  const pattern = createLiteralSearchRegex(query, false);
  if (!pattern || itemGroups.length === 0) return [];

  const matches: TranscriptMatch[] = [];
  for (let groupIndex = 0; groupIndex < itemGroups.length; groupIndex += 1) {
    const group = itemGroups[groupIndex]!;
    if (group.type === "single") {
      if (conversationItemMatches(group.item, pattern, group.answerText)) {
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
        if (conversationItemMatches(entry.item, pattern)) {
          matchedEntryIds.push(entry.item.id);
        }
      } else if (matchesPattern(entry.text, pattern)) {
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
  if (!text) return [];
  const pattern = createLiteralSearchRegex(query, true);
  if (!pattern) {
    return [{ text, matched: false }];
  }

  const segments: HighlightSegment[] = [];
  let cursor = 0;
  let match: RegExpExecArray | null = pattern.exec(text);

  while (match !== null) {
    const matchedText = match[0];
    if (matchedText.length === 0) {
      pattern.lastIndex += 1;
      match = pattern.exec(text);
      continue;
    }
    const foundAt = match.index;
    if (foundAt > cursor) {
      segments.push({ text: text.slice(cursor, foundAt), matched: false });
    }
    const end = foundAt + matchedText.length;
    segments.push({ text: text.slice(foundAt, end), matched: true });
    cursor = end;
    match = pattern.exec(text);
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
