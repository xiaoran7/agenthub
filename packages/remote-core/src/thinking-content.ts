const FENCED_CODE_SEGMENT_RE =
  /(^|\n)(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:\n\2[ \t]*(?=\n|$)|$)/g;
const THINKING_BLOCK_GLOBAL_RE = /<(thinking|thought)>([\s\S]*?)(?:<\/\1>|$)/gi;

/**
 * Extracts <thinking> or <thought> blocks outside fenced Markdown code blocks
 * for CDS ThinkingAccordion, supporting multiple blocks across a turn.
 */
export function splitThinkingContent(
  content: string,
  isStreaming = false,
): {
  thinking: string | null;
  cleanText: string;
  isThinkingLive: boolean;
} {
  const collected: string[] = [];
  let isThinkingLive = false;
  let cleanBuffer = "";
  let cursor = 0;

  const extractProse = (prose: string) => {
    THINKING_BLOCK_GLOBAL_RE.lastIndex = 0;
    let lastPos = 0;
    let match: RegExpExecArray | null;
    while ((match = THINKING_BLOCK_GLOBAL_RE.exec(prose)) !== null) {
      cleanBuffer += prose.slice(lastPos, match.index);
      const inner = (match[2] ?? "").trim();
      if (inner) collected.push(inner);
      const full = match[0];
      const tag = (match[1] ?? "thinking").toLowerCase();
      if (isStreaming && !new RegExp(`</${tag}>\\s*$`, "i").test(full)) {
        isThinkingLive = true;
      }
      lastPos = match.index + full.length;
    }
    cleanBuffer += prose.slice(lastPos);
  };

  FENCED_CODE_SEGMENT_RE.lastIndex = 0;
  let fenceMatch: RegExpExecArray | null;
  while ((fenceMatch = FENCED_CODE_SEGMENT_RE.exec(content)) !== null) {
    extractProse(content.slice(cursor, fenceMatch.index));
    cleanBuffer += fenceMatch[0];
    cursor = fenceMatch.index + fenceMatch[0].length;
  }
  extractProse(content.slice(cursor));

  const thinking = collected.length > 0 ? collected.join("\n\n") : null;
  return {
    thinking,
    cleanText: cleanBuffer.trim(),
    isThinkingLive,
  };
}

const CLOSE_THINKING_RE = /<\/thinking>/i;
const CLOSE_THOUGHT_RE = /<\/thought>/i;

function isAsciiWhitespace(code: number): boolean {
  return code === 32 || code === 9 || code === 10 || code === 13 || code === 12;
}

/** Keeps any prose after a leading thinking block in its original message. */
export function splitLeadingThinkingContent(content: string): {
  thinking: string;
  answerText: string;
  unclosed: boolean;
} | null {
  const len = content.length;
  let pos = 0;
  while (pos < len && isAsciiWhitespace(content.charCodeAt(pos))) pos += 1;
  if (pos >= len || content.charCodeAt(pos) !== 60) return null;

  const collected: string[] = [];
  let unclosed = false;

  while (pos < len && content.charCodeAt(pos) === 60) {
    let openLen = 0;
    let closeLower = "";
    let closeRe: RegExp;
    const head10 = content.slice(pos, pos + 10).toLowerCase();
    if (head10 === "<thinking>") {
      openLen = 10;
      closeLower = "</thinking>";
      closeRe = CLOSE_THINKING_RE;
    } else if (head10.startsWith("<thought>")) {
      openLen = 9;
      closeLower = "</thought>";
      closeRe = CLOSE_THOUGHT_RE;
    } else {
      break;
    }

    const bodyStart = pos + openLen;
    let closeIdx = content.indexOf(closeLower, bodyStart);
    if (closeIdx === -1 && content.indexOf("</", bodyStart) !== -1) {
      const m = closeRe.exec(content.slice(bodyStart));
      if (m) closeIdx = bodyStart + m.index;
    }

    const bodyEnd = closeIdx === -1 ? len : closeIdx;
    const text = content.slice(bodyStart, bodyEnd).trim();
    if (text) collected.push(text);
    unclosed = closeIdx === -1;
    pos = closeIdx === -1 ? len : closeIdx + closeLower.length;
    while (pos < len && isAsciiWhitespace(content.charCodeAt(pos))) pos += 1;
  }

  if (collected.length === 0) return null;
  return {
    thinking: collected.join("\n\n"),
    answerText: pos >= len ? "" : content.slice(pos).trim(),
    unclosed,
  };
}
