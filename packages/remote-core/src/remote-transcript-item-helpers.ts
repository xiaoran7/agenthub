export interface LiveEventItem {
  id?: string;
  type?: string;
  text?: string;
  command?: string;
  aggregatedOutput?: string;
  output?: string;
  name?: string;
  tool?: string;
  toolName?: string;
  server?: string;
  status?: string;
  description?: string;
  background?: boolean;
  path?: string;
  diff?: string;
  patch?: string;
  failureReason?: string;
  input?: { command?: string } | string;
  arguments?: string;
  content?: Array<{ type?: string; text?: string }>;
  images?: unknown;
  summary?: Array<{ text?: string }>;
  changes?: Array<{
    path?: string;
    diff?: string;
    patch?: string;
  }>;
}

export function extractReasoningText(item: LiveEventItem | undefined): string {
  if (!item) return "";
  if (typeof item.text === "string" && item.text.trim()) {
    return item.text.trim();
  }
  const parts = Array.isArray(item.summary) ? item.summary : item.content;
  if (Array.isArray(parts) && parts.length > 0) {
    return parts
      .map((part) => (typeof part?.text === "string" ? part.text.trim() : ""))
      .filter((part) => part.length > 0)
      .join("\n");
  }
  return "";
}

function basenameOfPath(rawPath: string): string {
  const clean = rawPath.replace(/[\\/]+$/u, "");
  return clean.split(/[\\/]/u).pop() || rawPath;
}

export function extractFileChangeDetails(item: LiveEventItem | undefined): {
  title: string;
  diff: string | undefined;
} {
  const directPath = typeof item?.path === "string" ? item.path.trim() : "";
  const firstChangePath =
    Array.isArray(item?.changes) && typeof item.changes[0]?.path === "string"
      ? item.changes[0].path.trim()
      : "";
  const primaryPath = directPath || firstChangePath;
  const title = primaryPath
    ? `文件修改 · ${basenameOfPath(primaryPath)}`
    : "文件修改";

  if (typeof item?.diff === "string" && item.diff.trim()) {
    return { title, diff: item.diff };
  }
  if (typeof item?.patch === "string" && item.patch.trim()) {
    return { title, diff: item.patch };
  }
  if (Array.isArray(item?.changes) && item.changes.length > 0) {
    const chunks: string[] = [];
    for (const change of item.changes) {
      const rawDiff =
        typeof change?.diff === "string" && change.diff.trim()
          ? change.diff
          : typeof change?.patch === "string" && change.patch.trim()
            ? change.patch
            : "";
      if (!rawDiff) continue;
      const changePath =
        typeof change?.path === "string" ? change.path.trim() : primaryPath;
      if (rawDiff.startsWith("--- ") || !changePath) {
        chunks.push(rawDiff);
      } else if (rawDiff.startsWith("@@")) {
        chunks.push(`--- a/${changePath}\n+++ b/${changePath}\n${rawDiff}`);
      } else {
        chunks.push(rawDiff);
      }
    }
    if (chunks.length > 0) return { title, diff: chunks.join("\n") };
  }
  if (typeof item?.input === "string" && item.input.trim()) {
    return { title, diff: item.input };
  }
  return { title, diff: undefined };
}

export function parseBareCommandJson(
  raw: string,
): { command: string; description: string | undefined } | null {
  const trimmed = raw.trim();
  if (
    !trimmed.startsWith('{"command":') ||
    !trimmed.endsWith("}") ||
    !trimmed.includes('"description":')
  ) {
    return null;
  }
  try {
    const parsed = JSON.parse(trimmed) as {
      command?: unknown;
      description?: unknown;
    };
    if (parsed && typeof parsed.command === "string") {
      return {
        command: parsed.command,
        description:
          typeof parsed.description === "string"
            ? parsed.description
            : undefined,
      };
    }
  } catch {
    // ignore malformed json fragment
  }
  return null;
}
