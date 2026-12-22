export function cleanSnippet(raw: unknown, maxChars = 240): string {
  if (typeof raw !== "string") return "";
  return raw
    .replace(
      /<(?:think|thinking|thought)>[\s\S]*?(?:<\/(?:think|thinking|thought)>|$)/giu,
      " ",
    )
    .replace(/```[a-zA-Z0-9_-]*\s*[\s\S]*?```/gu, " [代码块] ")
    .replace(/`([^`]+)`/gu, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/gu, "$1")
    .replace(/[*_~#>]/gu, "")
    .replace(/\s+/gu, " ")
    .trim()
    .slice(0, maxChars);
}

export function strField(
  obj: Record<string, unknown> | undefined,
  key: string,
): string {
  const val = obj?.[key];
  return typeof val === "string" ? val.trim() : "";
}

export function asObj(val: unknown): Record<string, unknown> | undefined {
  return typeof val === "object" && val !== null && !Array.isArray(val)
    ? (val as Record<string, unknown>)
    : undefined;
}

export function workspaceBasename(path: string): string {
  const trimmed = path.trim().replace(/[\\/]+$/u, "");
  if (!trimmed) return "";
  const parts = trimmed.split(/[\\/]/u);
  return parts[parts.length - 1] ?? "";
}
