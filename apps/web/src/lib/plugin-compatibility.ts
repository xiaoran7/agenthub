import type { AgentPlugin } from "@agent-pulse/contracts";

export interface ParsedSemVer {
  major: number;
  minor: number;
  patch: number;
  prerelease: string[];
}

export type PluginCompatibilityStatus =
  "compatible" | "incompatible" | "unknown";

export interface PluginCompatibilityInfo {
  status: PluginCompatibilityStatus;
  badgeTone: "ready" | "error" | "neutral";
  badgeLabel: string;
  minRunnerVersion?: string;
  runnerVersion?: string;
  upgradeHint?: string;
}

export interface PluginProvenanceItem {
  key: "author" | "license" | "homepage" | "sourceUrl";
  label: string;
  value: string;
  href?: string;
}

const SEMVER_PATTERN =
  /^[vV]?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;

function stripLeadingV(version: string): string {
  return version.replace(/^[vV]/, "");
}

export function parseSemVer(raw: string | undefined): ParsedSemVer | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 128) return null;
  const match = SEMVER_PATTERN.exec(trimmed);
  if (!match) return null;
  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = Number(match[3]);
  if (
    !Number.isSafeInteger(major) ||
    !Number.isSafeInteger(minor) ||
    !Number.isSafeInteger(patch)
  ) {
    return null;
  }
  const prereleaseRaw = match[4];
  let prerelease: string[] = [];
  if (prereleaseRaw !== undefined) {
    prerelease = prereleaseRaw.split(".");
    if (prerelease.some((part) => part.length === 0)) {
      return null;
    }
  }
  return { major, minor, patch, prerelease };
}

function comparePrereleasePart(a: string, b: string): -1 | 0 | 1 {
  const aNum = /^\d+$/.test(a);
  const bNum = /^\d+$/.test(b);
  if (aNum && bNum) {
    const diff = Number(a) - Number(b);
    return diff < 0 ? -1 : diff > 0 ? 1 : 0;
  }
  if (aNum) return -1;
  if (bNum) return 1;
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

export function compareSemVer(a: ParsedSemVer, b: ParsedSemVer): -1 | 0 | 1 {
  if (a.major !== b.major) return a.major < b.major ? -1 : 1;
  if (a.minor !== b.minor) return a.minor < b.minor ? -1 : 1;
  if (a.patch !== b.patch) return a.patch < b.patch ? -1 : 1;

  const aPre = a.prerelease;
  const bPre = b.prerelease;
  if (aPre.length === 0 && bPre.length === 0) return 0;
  if (aPre.length === 0) return 1;
  if (bPre.length === 0) return -1;

  const len = Math.min(aPre.length, bPre.length);
  for (let i = 0; i < len; i++) {
    const cmp = comparePrereleasePart(aPre[i]!, bPre[i]!);
    if (cmp !== 0) return cmp;
  }
  if (aPre.length === bPre.length) return 0;
  return aPre.length < bPre.length ? -1 : 1;
}

export function evaluatePluginCompatibility(
  runnerVersion: string | undefined,
  minRunnerVersion: string | undefined,
): PluginCompatibilityInfo {
  const cleanRunner =
    typeof runnerVersion === "string" && runnerVersion.trim()
      ? runnerVersion.trim()
      : undefined;
  const cleanMin =
    typeof minRunnerVersion === "string" && minRunnerVersion.trim()
      ? minRunnerVersion.trim()
      : undefined;

  if (!cleanMin) {
    return {
      status: "unknown",
      badgeTone: "neutral",
      badgeLabel: "未声明最低版本",
      ...(cleanRunner ? { runnerVersion: cleanRunner } : {}),
    };
  }

  const displayMin = stripLeadingV(cleanMin);
  const parsedMin = parseSemVer(cleanMin);
  const parsedRunner = parseSemVer(cleanRunner);

  if (!parsedMin || !parsedRunner || !cleanRunner) {
    return {
      status: "unknown",
      badgeTone: "neutral",
      badgeLabel: `需客户端 >= v${displayMin} · 版本未知`,
      minRunnerVersion: cleanMin,
      ...(cleanRunner ? { runnerVersion: cleanRunner } : {}),
    };
  }

  if (compareSemVer(parsedRunner, parsedMin) >= 0) {
    return {
      status: "compatible",
      badgeTone: "ready",
      badgeLabel: `兼容 (需 >= v${displayMin})`,
      minRunnerVersion: cleanMin,
      runnerVersion: cleanRunner,
    };
  }

  const displayRunner = stripLeadingV(cleanRunner);
  return {
    status: "incompatible",
    badgeTone: "error",
    badgeLabel: `不兼容 · 需客户端 >= v${displayMin}`,
    minRunnerVersion: cleanMin,
    runnerVersion: cleanRunner,
    upgradeHint: `当前电脑客户端版本为 v${displayRunner}，需升级至 v${displayMin} 或更高版本后再安装。`,
  };
}

export function safeExternalHttpUrl(
  raw: string | undefined,
): string | undefined {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 2048) return undefined;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return undefined;
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    return undefined;
  }
  return parsed.toString();
}

function formatUrlLabel(url: string): string {
  try {
    const parsed = new URL(url);
    const path = parsed.pathname === "/" ? "" : parsed.pathname;
    const text = `${parsed.host}${path}`;
    return text.length > 64 ? `${text.slice(0, 61)}...` : text;
  } catch {
    return url.length > 64 ? `${url.slice(0, 61)}...` : url;
  }
}

export function buildPluginProvenanceItems(
  plugin: Pick<AgentPlugin, "author" | "license" | "homepage" | "sourceUrl">,
): PluginProvenanceItem[] {
  const items: PluginProvenanceItem[] = [];
  if (typeof plugin.author === "string" && plugin.author.trim()) {
    items.push({
      key: "author",
      label: "作者",
      value: plugin.author.trim(),
    });
  }
  if (typeof plugin.license === "string" && plugin.license.trim()) {
    items.push({
      key: "license",
      label: "协议",
      value: plugin.license.trim(),
    });
  }
  const safeHomepage = safeExternalHttpUrl(plugin.homepage);
  if (safeHomepage) {
    items.push({
      key: "homepage",
      label: "主页",
      value: formatUrlLabel(safeHomepage),
      href: safeHomepage,
    });
  }
  if (typeof plugin.sourceUrl === "string" && plugin.sourceUrl.trim()) {
    const trimmedSource = plugin.sourceUrl.trim();
    const safeSource = safeExternalHttpUrl(trimmedSource);
    items.push({
      key: "sourceUrl",
      label: "来源",
      value: safeSource ? formatUrlLabel(safeSource) : trimmedSource,
      ...(safeSource ? { href: safeSource } : {}),
    });
  }
  return items;
}
