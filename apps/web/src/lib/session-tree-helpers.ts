import {
  buildSubagentIndexFromCandidates,
  isKnownSubagentSession,
  type DiscoverySubagent,
  type SubagentIndex,
  type SubagentLink,
} from "@xiaoran7/agenthub-remote-core/subagents";
import type { PluginTreeHint, ProviderDescriptor } from "./session-tree";

/**
 * An untitled conversation is just "新会话".
 */
export function formatFallbackTitle(): string {
  return "新会话";
}

const NATIVE_PROVIDER_BY_NAME: Record<string, ProviderDescriptor> = {
  codex: { type: "codex", name: "Codex", badgeClass: "codex" },
  codex_app_server: { type: "codex", name: "Codex", badgeClass: "codex" },
  claude_code: { type: "claude", name: "Claude Code", badgeClass: "claude" },
  claude: { type: "claude", name: "Claude Code", badgeClass: "claude" },
  // Desktop and the CLI share one transcript tree, so the Runner tags each
  // entry with the entry point that wrote it. Without this entry every
  // Desktop conversation fell through to the id prefix and was filed as a
  // Coding Assistant session.
  claude_desktop: {
    type: "claude_desktop",
    name: "Claude Desktop",
    badgeClass: "claude-desktop",
  },
  antigravity: {
    type: "antigravity",
    name: "Antigravity",
    badgeClass: "antigravity",
  },
  deepseek_harness: {
    type: "deepseek_harness",
    name: "DeepSeek Harness",
    badgeClass: "deepseek",
  },
  deepseek: {
    type: "deepseek_harness",
    name: "DeepSeek Harness",
    badgeClass: "deepseek",
  },
  acp: {
    type: "acp",
    name: "ACP",
    badgeClass: "plugin",
  },
};

/**
 * Classify a Provider from its session id, authoritative Host provider string,
 * and optional Runner-installed ACP plugin list.
 */
interface PluginLookupIndex {
  byKey: Map<string, ProviderDescriptor>;
  byUnderscorePrefix: Map<string, ProviderDescriptor>;
  otherPrefixes: Array<{ prefix: string; desc: ProviderDescriptor }>;
}

const pluginIndexCache = new WeakMap<
  ReadonlyArray<PluginTreeHint>,
  PluginLookupIndex
>();

function getPluginLookupIndex(
  plugins: ReadonlyArray<PluginTreeHint>,
): PluginLookupIndex {
  let index = pluginIndexCache.get(plugins);
  if (index !== undefined) return index;
  const byKey = new Map<string, ProviderDescriptor>();
  const byUnderscorePrefix = new Map<string, ProviderDescriptor>();
  const otherPrefixes: Array<{ prefix: string; desc: ProviderDescriptor }> = [];
  const registerPrefix = (prefix: string, desc: ProviderDescriptor): void => {
    if (!prefix) return;
    if (prefix.endsWith("_") && prefix.indexOf("_") === prefix.length - 1) {
      if (!byUnderscorePrefix.has(prefix)) byUnderscorePrefix.set(prefix, desc);
    } else {
      otherPrefixes.push({ prefix, desc });
    }
  };
  for (const plugin of plugins) {
    const id = plugin.id.toLowerCase();
    const desc: ProviderDescriptor = {
      type: id,
      name: plugin.displayName || plugin.name || plugin.id,
      badgeClass: "plugin",
    };
    if (!byKey.has(id)) byKey.set(id, desc);
    if (plugin.aliases) {
      for (const alias of plugin.aliases) {
        const normAlias = alias.toLowerCase();
        if (!byKey.has(normAlias)) byKey.set(normAlias, desc);
      }
    }
    if (plugin.sessionPrefixes) {
      for (const prefix of plugin.sessionPrefixes) {
        registerPrefix(prefix, desc);
      }
    }
    registerPrefix(plugin.sessionPrefix || `${plugin.id}_`, desc);
  }
  index = { byKey, byUnderscorePrefix, otherPrefixes };
  pluginIndexCache.set(plugins, index);
  return index;
}

export function getProviderInfo(
  providerSessionId: string,
  provider?: string,
  plugins?: ReadonlyArray<PluginTreeHint>,
): ProviderDescriptor {
  const norm = provider?.trim().toLowerCase() ?? "";
  if (norm !== "") {
    const native = NATIVE_PROVIDER_BY_NAME[norm];
    if (native !== undefined) return native;
    if (plugins && plugins.length > 0) {
      const matched = getPluginLookupIndex(plugins).byKey.get(norm);
      if (matched !== undefined) return matched;
    }
    if (norm === "gemini" || norm === "gemini_cli") {
      return { type: "gemini_cli", name: "Gemini CLI", badgeClass: "plugin" };
    }
    if (norm === "grok" || norm === "grok_build" || norm === "grokbuild") {
      return { type: "grok_build", name: "Grok", badgeClass: "plugin" };
    }
    if (norm === "zcode" || norm === "opencode" || norm === "z_code") {
      return { type: "zcode", name: "ZCode", badgeClass: "plugin" };
    }
    return {
      type: norm,
      name: provider!.trim(),
      badgeClass: "plugin",
    };
  }
  if (plugins && plugins.length > 0) {
    const { byUnderscorePrefix, otherPrefixes } = getPluginLookupIndex(plugins);
    if (byUnderscorePrefix.size > 0) {
      const us = providerSessionId.indexOf("_");
      if (us > 0) {
        const hit = byUnderscorePrefix.get(providerSessionId.slice(0, us + 1));
        if (hit !== undefined) return hit;
      }
    }
    for (let i = 0; i < otherPrefixes.length; i++) {
      const entry = otherPrefixes[i]!;
      if (providerSessionId.startsWith(entry.prefix)) return entry.desc;
    }
  }
  if (providerSessionId.startsWith("claude_")) {
    return { type: "claude", name: "Claude Code", badgeClass: "claude" };
  }
  if (providerSessionId.startsWith("antigravity_")) {
    return {
      type: "antigravity",
      name: "Antigravity",
      badgeClass: "antigravity",
    };
  }
  if (providerSessionId.startsWith("deepseek_")) {
    return {
      type: "deepseek_harness",
      name: "DeepSeek Harness",
      badgeClass: "deepseek",
    };
  }
  if (providerSessionId.startsWith("acp_")) {
    return { type: "acp", name: "ACP", badgeClass: "plugin" };
  }
  if (providerSessionId.startsWith("gemini_")) {
    return { type: "gemini_cli", name: "Gemini CLI", badgeClass: "plugin" };
  }
  if (providerSessionId.startsWith("grok_")) {
    return { type: "grok_build", name: "Grok", badgeClass: "plugin" };
  }
  if (
    providerSessionId.startsWith("zcode_") ||
    providerSessionId.startsWith("sess_")
  ) {
    return { type: "zcode", name: "ZCode", badgeClass: "plugin" };
  }
  return { type: "codex", name: "Codex", badgeClass: "codex" };
}

/** Drop the Windows extended-length prefix and any trailing separator. */
export function stripPathPrefix(path: string): string {
  return path.replace(/^\\\\\?\\/u, "");
}

function basename(path: string): string {
  return (
    stripPathPrefix(path)
      .replace(/[\\/]+$/u, "")
      .split(/[\\/]/u)
      .pop() ?? path
  );
}

/**
 * A `ws-` workspace id has no filesystem path, so fall back to a readable
 * slug rather than showing the raw token. Also decodes triple-underscore
 * encoded path slugs (e.g. `C___Projects` -> `Projects`).
 */
const workspaceLabelCache = new Map<string, string>();
const titleSanitizeCache = new Map<string, string>();
const TITLE_NEEDS_REGEX_RE = /[<[`#\r\n\t]| {2}/;

export function workspaceLabel(workspaceId: string): string {
  const cached = workspaceLabelCache.get(workspaceId);
  if (cached !== undefined) return cached;
  let raw = workspaceId.startsWith("ws-")
    ? workspaceId.slice(3).replace(/-[0-9a-f]{16}$/u, "") || workspaceId
    : basename(workspaceId);
  if (raw.includes("___")) {
    const parts = raw
      .split(/___+/u)
      .flatMap((part) => part.split(/_+/u))
      .filter((part) => part.length > 0 && !/^[A-Za-z]:?$/u.test(part));
    if (parts.length > 0) {
      raw = parts[parts.length - 1]!;
    }
  }
  const result = !/[\p{L}\p{N}]/u.test(raw)
    ? (() => {
        const hashMatch = /-([0-9a-f]{4})[0-9a-f]{12}$/iu.exec(workspaceId);
        return hashMatch
          ? `本地目录 · ${hashMatch[1]!.toLowerCase()}`
          : "本地目录";
      })()
    : raw;
  if (workspaceLabelCache.size >= 1024) workspaceLabelCache.clear();
  workspaceLabelCache.set(workspaceId, result);
  return result;
}

/**
 * Cleans raw transcript prompt titles (XML slash-command tags, system wrappers,
 * Markdown links, and inline code backticks) so sidebar session rows read as
 * natural human titles.
 */
export function sanitizeSessionTitle(raw?: string | null): string {
  if (!raw) return formatFallbackTitle();
  const cached = titleSanitizeCache.get(raw);
  if (cached !== undefined) return cached;
  const trimmed = raw.trim();
  if (!trimmed) return formatFallbackTitle();
  let result: string;
  if (!TITLE_NEEDS_REGEX_RE.test(trimmed)) {
    result = trimmed;
  } else {
    const cmdMatch = /<command-name>\s*([^<]+?)\s*<\/command-name>/iu.exec(raw);
    let cleaned = raw
      .replace(/<command-message>[\s\S]*?<\/command-message>/giu, " ")
      .replace(/<user_settings_change>[\s\S]*?<\/user_settings_change>/giu, " ")
      .replace(/<environment_context>[\s\S]*?<\/environment_context>/giu, " ")
      .replace(/<turn_aborted>[\s\S]*?<\/turn_aborted>/giu, " ")
      .replace(/<context_summary>[\s\S]*?<\/context_summary>/giu, " ")
      .replace(/<command-args>([\s\S]*?)<\/command-args>/giu, " $1 ")
      .replace(/<command-name>\s*([^<]+?)\s*<\/command-name>/giu, " $1 ")
      .replace(/<\/?[a-zA-Z][a-zA-Z0-9_-]*(?:\s[^>]*)?>/gu, " ")
      .replace(/\[([^\]]+)\]\([^)]+\)/gu, "$1")
      .replace(/`([^`\n]+)`/gu, "$1")
      .replace(/^\s*#{1,6}\s+/u, "")
      .replace(/[\r\n\t]+/gu, " ")
      .replace(/\s+/gu, " ")
      .trim();
    if (!cleaned && cmdMatch?.[1]) {
      cleaned = cmdMatch[1].trim();
    }
    result = cleaned || formatFallbackTitle();
  }
  if (titleSanitizeCache.size >= 2048) titleSanitizeCache.clear();
  titleSanitizeCache.set(raw, result);
  return result;
}

export type { DiscoverySubagent, SubagentIndex, SubagentLink };
export { isKnownSubagentSession };

export function buildTreeSubagentIndex(
  candidates: ReadonlyArray<{
    runner_id: string;
    provider_session_id: string;
    workspace_path: string;
    title?: string | null | undefined;
    provider?: string | undefined;
    subagents?: DiscoverySubagent[] | undefined;
  }>,
): SubagentIndex {
  return buildSubagentIndexFromCandidates(
    candidates
      .filter((c) => c.subagents && c.subagents.length > 0)
      .map((c) => ({
        runnerId: c.runner_id,
        candidate: {
          provider_session_id: c.provider_session_id,
          workspace_path: c.workspace_path,
          title: c.title ?? null,
          provider: c.provider,
          subagents: c.subagents,
        },
      })),
  );
}
