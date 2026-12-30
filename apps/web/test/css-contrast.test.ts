import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  collectStyleRules,
  extractTopLevelBlocks,
  stripCssComments,
  stripImportant,
  type StyleRuleBlock,
} from "./css-parse-helpers";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WEB_SRC = path.resolve(__dirname, "../src");

type ThemeName = "light" | "dark";

interface Rgba {
  r: number;
  g: number;
  b: number;
  a: number;
}

interface ContrastCheck {
  label: string;
  fgToken: string;
  bgToken: string;
  minRatio: number;
  bgTintToken?: string;
  bgTintAlpha?: number;
}

function parseThemeTokensFromCssSources(
  sources: string[],
): Record<ThemeName, Map<string, string>> {
  const light = new Map<string, string>();
  const darkOverrides = new Map<string, string>();

  for (const source of sources) {
    const css = stripCssComments(source);
    for (const block of extractTopLevelBlocks(css)) {
      const selector = block.prelude;
      // Ignore nested at-rules such as @media (forced-colors: active) { :root { ... } }
      // and @supports (...) { ... } so conditional overrides never pollute base theme tokens.
      if (!selector || selector.startsWith("@")) continue;

      const isDark =
        selector.includes('data-theme="dark"') ||
        selector.split(",").some((part) => part.trim() === ".dark");
      const isLight =
        !isDark &&
        (selector.includes(":root") || selector.includes('data-theme="light"'));

      if (!isLight && !isDark) continue;

      const target = isDark ? darkOverrides : light;
      for (const decl of block.body.matchAll(
        /(--[a-zA-Z0-9_-]+)\s*:\s*([^;]+);/g,
      )) {
        target.set(decl[1]!.trim(), decl[2]!.trim());
      }
    }
  }

  const dark = new Map<string, string>(light);
  for (const [k, v] of darkOverrides) {
    dark.set(k, v);
  }

  return { light, dark };
}

function parseThemeTokens(
  files: string[],
): Record<ThemeName, Map<string, string>> {
  return parseThemeTokensFromCssSources(
    files.map((file) => fs.readFileSync(file, "utf8")),
  );
}

function resolveTokenValue(
  tokens: Map<string, string>,
  token: string,
  depth = 0,
): string {
  if (depth > 10) {
    throw new Error(`Circular CSS custom property reference: ${token}`);
  }
  const raw = tokens.get(token);
  if (raw === undefined) {
    throw new Error(`Missing CSS custom property: ${token}`);
  }
  const varMatch = raw.match(
    /^var\(\s*(--[a-zA-Z0-9_-]+)\s*(?:,\s*([^)]+))?\)$/,
  );
  if (!varMatch) return raw;
  const refName = varMatch[1]!;
  const fallback = varMatch[2]?.trim();
  if (tokens.has(refName)) {
    return resolveTokenValue(tokens, refName, depth + 1);
  }
  if (fallback) return fallback;
  throw new Error(`Unresolved CSS custom property: ${refName} (from ${token})`);
}

function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  const hue = ((h % 360) + 360) % 360;
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((hue / 60) % 2) - 1));
  const m = l - c / 2;
  let r1 = 0;
  let g1 = 0;
  let b1 = 0;
  if (hue < 60) [r1, g1, b1] = [c, x, 0];
  else if (hue < 120) [r1, g1, b1] = [x, c, 0];
  else if (hue < 180) [r1, g1, b1] = [0, c, x];
  else if (hue < 240) [r1, g1, b1] = [0, x, c];
  else if (hue < 300) [r1, g1, b1] = [x, 0, c];
  else [r1, g1, b1] = [c, 0, x];
  return [
    Math.round((r1 + m) * 255),
    Math.round((g1 + m) * 255),
    Math.round((b1 + m) * 255),
  ];
}

function parseColor(value: string): Rgba {
  const v = value.trim();
  if (v.startsWith("#")) {
    const hex = v.slice(1);
    if (hex.length === 3) {
      return {
        r: Number.parseInt(hex[0]! + hex[0]!, 16),
        g: Number.parseInt(hex[1]! + hex[1]!, 16),
        b: Number.parseInt(hex[2]! + hex[2]!, 16),
        a: 1,
      };
    }
    if (hex.length === 6) {
      return {
        r: Number.parseInt(hex.slice(0, 2), 16),
        g: Number.parseInt(hex.slice(2, 4), 16),
        b: Number.parseInt(hex.slice(4, 6), 16),
        a: 1,
      };
    }
  }

  const rgbMatch = v.match(
    /^rgba?\(\s*([0-9.]+)\s*,\s*([0-9.]+)\s*,\s*([0-9.]+)(?:\s*,\s*([0-9.]+))?\s*\)$/i,
  );
  if (rgbMatch) {
    return {
      r: Number.parseFloat(rgbMatch[1]!),
      g: Number.parseFloat(rgbMatch[2]!),
      b: Number.parseFloat(rgbMatch[3]!),
      a: rgbMatch[4] !== undefined ? Number.parseFloat(rgbMatch[4]) : 1,
    };
  }

  const hslMatch = v.match(
    /^hsla?\(\s*([0-9.]+)\s*,\s*([0-9.]+)%\s*,\s*([0-9.]+)%(?:\s*,\s*([0-9.]+))?\s*\)$/i,
  );
  if (hslMatch) {
    const [r, g, b] = hslToRgb(
      Number.parseFloat(hslMatch[1]!),
      Number.parseFloat(hslMatch[2]!) / 100,
      Number.parseFloat(hslMatch[3]!) / 100,
    );
    return {
      r,
      g,
      b,
      a: hslMatch[4] !== undefined ? Number.parseFloat(hslMatch[4]) : 1,
    };
  }

  throw new Error(`Unsupported CSS color syntax: ${value}`);
}

function compositeOver(fg: Rgba, bg: Rgba): Rgba {
  const a = fg.a;
  return {
    r: fg.r * a + bg.r * (1 - a),
    g: fg.g * a + bg.g * (1 - a),
    b: fg.b * a + bg.b * (1 - a),
    a: 1,
  };
}

function relativeLuminance(c: Rgba): number {
  const toLinear = (channel: number): number => {
    const s = channel / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return (
    0.2126 * toLinear(c.r) + 0.7152 * toLinear(c.g) + 0.0722 * toLinear(c.b)
  );
}

function contrastRatio(fg: Rgba, bg: Rgba): number {
  const effectiveBg =
    bg.a < 1 ? compositeOver(bg, { r: 255, g: 255, b: 255, a: 1 }) : bg;
  const effectiveFg = fg.a < 1 ? compositeOver(fg, effectiveBg) : fg;
  const l1 = relativeLuminance(effectiveFg);
  const l2 = relativeLuminance(effectiveBg);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

const themes = parseThemeTokens([
  path.join(WEB_SRC, "components/cds-tokens.css"),
  path.join(WEB_SRC, "styles/tokens.css"),
]);

const TEXT_CHECKS: ContrastCheck[] = [
  // Primary, secondary, and muted remote text across core surfaces
  ...["--remote-ink", "--remote-secondary", "--remote-muted"].flatMap((fg) =>
    [
      "--remote-bg",
      "--remote-sidebar",
      "--remote-surface",
      "--remote-surface-strong",
    ].map((bg) => ({
      label: `${fg} on ${bg}`,
      fgToken: fg,
      bgToken: bg,
      minRatio: 4.5,
    })),
  ),
  // Status amber, strong amber shimmer peak, & red on core surfaces
  ...["--remote-amber", "--remote-amber-strong", "--remote-red"].flatMap((fg) =>
    [
      "--remote-bg",
      "--remote-sidebar",
      "--remote-surface",
      "--remote-surface-strong",
    ].map((bg) => ({
      label: `${fg} on ${bg}`,
      fgToken: fg,
      bgToken: bg,
      minRatio: 4.5,
    })),
  ),
  {
    label: "--remote-red on --remote-status-error-bg (.ri-banner-error)",
    fgToken: "--remote-red",
    bgToken: "--remote-status-error-bg",
    minRatio: 4.5,
  },
  // Tinted warning (16%) and .account-error (12%) banners
  {
    label: "--remote-amber on 16% tinted --remote-bg",
    fgToken: "--remote-amber",
    bgToken: "--remote-bg",
    bgTintToken: "--remote-amber",
    bgTintAlpha: 0.16,
    minRatio: 4.5,
  },
  {
    label: "--remote-amber on 16% tinted --remote-surface",
    fgToken: "--remote-amber",
    bgToken: "--remote-surface",
    bgTintToken: "--remote-amber",
    bgTintAlpha: 0.16,
    minRatio: 4.5,
  },
  {
    label: "--remote-red on 12% tinted --remote-bg (.account-error)",
    fgToken: "--remote-red",
    bgToken: "--remote-bg",
    bgTintToken: "--remote-red",
    bgTintAlpha: 0.12,
    minRatio: 4.5,
  },
  {
    label: "--remote-red on 12% tinted --remote-surface (.account-error)",
    fgToken: "--remote-red",
    bgToken: "--remote-surface",
    bgTintToken: "--remote-red",
    bgTintAlpha: 0.12,
    minRatio: 4.5,
  },
  // Paired on-color button foregrounds
  {
    label: "--remote-on-terracotta on --remote-terracotta",
    fgToken: "--remote-on-terracotta",
    bgToken: "--remote-terracotta",
    minRatio: 4.5,
  },
  {
    label: "--remote-on-terracotta on --remote-terracotta-hover",
    fgToken: "--remote-on-terracotta",
    bgToken: "--remote-terracotta-hover",
    minRatio: 4.5,
  },
  {
    label: "--remote-on-danger on --remote-red (.settings-sheet-danger)",
    fgToken: "--remote-on-danger",
    bgToken: "--remote-red",
    minRatio: 4.5,
  },
  // CDS text hierarchy across surfaces
  ...["--cds-text-primary", "--cds-text-secondary", "--cds-text-muted"].flatMap(
    (fg) =>
      [
        "--cds-surface-0",
        "--cds-surface-1",
        "--cds-surface-2",
        "--cds-surface-popover",
      ].map((bg) => ({
        label: `${fg} on ${bg}`,
        fgToken: fg,
        bgToken: bg,
        minRatio: 4.5,
      })),
  ),
  // CDS brand & secondary action pairings
  {
    label: "--cds-on-clay on --cds-clay",
    fgToken: "--cds-on-clay",
    bgToken: "--cds-clay",
    minRatio: 4.5,
  },
  {
    label: "--cds-on-clay on --cds-clay-hover",
    fgToken: "--cds-on-clay",
    bgToken: "--cds-clay-hover",
    minRatio: 4.5,
  },
  {
    label: "--cds-clay-ink on --cds-clay-light (.account-submit-secondary)",
    fgToken: "--cds-clay-ink",
    bgToken: "--cds-clay-light",
    minRatio: 4.5,
  },
  {
    label: "--cds-clay-ink on --cds-surface-2",
    fgToken: "--cds-clay-ink",
    bgToken: "--cds-surface-2",
    minRatio: 4.5,
  },
  // Paired code-copy button, diff badge, select tag, palette tag, and running tool tokens
  ...[
    ["--remote-code-copy-fg", "--remote-code-copy-bg"],
    ["--remote-code-copy-hover-fg", "--remote-code-copy-hover-bg"],
    ["--remote-code-copy-copied-fg", "--remote-code-copy-copied-bg"],
    ["--remote-muted", "--remote-code-header-bg"],
    ["--remote-red", "--remote-diff-badge-bg"],
    ["--remote-green", "--remote-diff-badge-bg"],
    ["--cds-tag-fg", "--cds-tag-bg"],
    ["--cds-tag-claude-fg", "--cds-tag-claude-bg"],
    ["--cds-tag-claude-desktop-fg", "--cds-tag-claude-desktop-bg"],
    ["--cds-tag-codex-fg", "--cds-tag-codex-bg"],
    ["--cds-tag-zcode-fg", "--cds-tag-zcode-bg"],
    ["--cds-tag-antigravity-fg", "--cds-tag-antigravity-bg"],
    ["--remote-badge-neutral-fg", "--remote-badge-neutral-bg"],
    ["--remote-badge-warn-fg", "--remote-badge-warn-bg"],
    ["--remote-badge-live-fg", "--remote-badge-live-bg"],
    ["--remote-badge-current-fg", "--remote-badge-current-bg"],
    ["--remote-tool-running-fg", "--remote-tool-running-bg"],
    ["--remote-heat-lv0-fg", "--remote-heat-lv0-bg"],
    ["--remote-heat-lv0-date", "--remote-heat-lv0-bg"],
    ["--remote-heat-lv1-fg", "--remote-heat-lv1-bg"],
    ["--remote-heat-lv1-date", "--remote-heat-lv1-bg"],
    ["--remote-heat-lv2-fg", "--remote-heat-lv2-bg"],
    ["--remote-heat-lv2-date", "--remote-heat-lv2-bg"],
    ["--remote-heat-lv3-fg", "--remote-heat-lv3-bg"],
    ["--remote-heat-lv3-date", "--remote-heat-lv3-bg"],
    ["--remote-heat-lv4-fg", "--remote-heat-lv4-bg"],
    ["--remote-heat-lv4-date", "--remote-heat-lv4-bg"],
    ["--remote-find-mark-fg", "--remote-find-mark-bg"],
    ["--remote-find-mark-active-fg", "--remote-find-mark-active-bg"],
  ].map(([fg, bg]) => ({
    label: `${fg} on ${bg}`,
    fgToken: fg!,
    bgToken: bg!,
    minRatio: 4.5,
  })),
];

const BORDER_CHECKS: ContrastCheck[] = [
  ...[
    "--remote-bg",
    "--remote-sidebar",
    "--remote-surface",
    "--remote-raised",
    "--cds-surface-popover",
  ].map((bg) => ({
    label: `--remote-control-border against ${bg}`,
    fgToken: "--remote-control-border",
    bgToken: bg,
    minRatio: 3.0,
  })),
  ...[
    "--remote-code-copy-border",
    "--remote-code-copy-hover-border",
    "--remote-code-copy-copied-border",
  ].map((fg) => ({
    label: `${fg} against --remote-code-header-bg`,
    fgToken: fg,
    bgToken: "--remote-code-header-bg",
    minRatio: 3.0,
  })),
  ...["--remote-bg", "--remote-composer-bg"].map((bg) => ({
    label: `--cds-focus-ring-color against ${bg}`,
    fgToken: "--cds-focus-ring-color",
    bgToken: bg,
    minRatio: 3.0,
  })),
];

function evaluateChecks(theme: ThemeName, checks: ContrastCheck[]): string[] {
  const tokens = themes[theme];
  const failures: string[] = [];

  for (const check of checks) {
    const fg = parseColor(resolveTokenValue(tokens, check.fgToken));
    let bg = parseColor(resolveTokenValue(tokens, check.bgToken));
    if (check.bgTintToken && check.bgTintAlpha !== undefined) {
      const tint = parseColor(resolveTokenValue(tokens, check.bgTintToken));
      bg = compositeOver({ ...tint, a: check.bgTintAlpha }, bg);
    }
    const ratio = contrastRatio(fg, bg);
    if (ratio < check.minRatio) {
      failures.push(
        `[${theme}] ${check.label}: ${ratio.toFixed(2)}:1 < ${check.minRatio.toFixed(1)}:1`,
      );
    }
  }

  return failures;
}

test("WCAG 2.2 SC 1.4.3 text and on-color token pairs meet 4.5:1 in light and dark themes", () => {
  const failures = [
    ...evaluateChecks("light", TEXT_CHECKS),
    ...evaluateChecks("dark", TEXT_CHECKS),
  ];
  assert.deepEqual(failures, []);
});

test("WCAG 2.2 SC 1.4.11 interactive control border tokens meet 3.0:1 in light and dark themes", () => {
  const failures = [
    ...evaluateChecks("light", BORDER_CHECKS),
    ...evaluateChecks("dark", BORDER_CHECKS),
  ];
  assert.deepEqual(failures, []);
});

test("ConsoleEntryGuard avoids translucent opacity on active buttons and danger button uses semantic foreground", () => {
  const guardSource = fs.readFileSync(
    path.join(WEB_SRC, "components/ConsoleEntryGuard.tsx"),
    "utf8",
  );
  assert.equal(
    /opacity\s*:\s*0\.8/.test(guardSource),
    false,
    "ConsoleEntryGuard.tsx must not use inline opacity: 0.8 on active buttons",
  );

  const settingsCss = fs.readFileSync(
    path.join(WEB_SRC, "styles/settings-sections.css"),
    "utf8",
  );
  const dangerBlock = settingsCss.match(
    /\.settings-sheet-danger\s*\{([^}]+)\}/,
  );
  assert.ok(dangerBlock, "Expected .settings-sheet-danger rule");
  assert.match(dangerBlock[1]!, /color\s*:\s*var\(--remote-on-danger\)/);

  const controlsCss = fs.readFileSync(
    path.join(WEB_SRC, "components/remote/styles/11-controls-responsive.css"),
    "utf8",
  );
  const confirmDangerBlock = controlsCss.match(
    /\.cds-confirm-primary\.danger\s*\{([^}]+)\}/,
  );
  assert.ok(confirmDangerBlock, "Expected .cds-confirm-primary.danger rule");
  assert.match(
    confirmDangerBlock[1]!,
    /color\s*:\s*var\(--remote-on-danger(?:\s*,\s*[^)]+)?\)/,
  );
  assert.equal(
    /#1c1c1a/i.test(controlsCss),
    false,
    "11-controls-responsive.css should not hardcode #1c1c1a for .cds-confirm-primary.danger",
  );
});

test("parseThemeTokens ignores nested @media and @supports :root overrides", () => {
  const parsed = parseThemeTokensFromCssSources([
    `
    @import "./other.css";
    :root {
      --remote-ink: #16221c;
      --remote-bg: #f7faf8;
    }
    :root[data-theme="dark"] {
      --remote-ink: #f4f5f3;
      --remote-bg: #0f1110;
    }
    @media (forced-colors: active) {
      :root {
        --remote-ink: CanvasText;
        --remote-bg: Canvas;
      }
      :root[data-theme="dark"] {
        --remote-ink: HighlightText;
      }
    }
    @supports (color: oklch(0 0 0)) {
      :root {
        --remote-bg: oklch(1 0 0);
      }
    }
    `,
  ]);

  assert.equal(parsed.light.get("--remote-ink"), "#16221c");
  assert.equal(parsed.light.get("--remote-bg"), "#f7faf8");
  assert.equal(parsed.dark.get("--remote-ink"), "#f4f5f3");
  assert.equal(parsed.dark.get("--remote-bg"), "#0f1110");
});

test("desktop-sidebar.css and 01-sidebar-shell.css exclude .remote-sidebar-resize-btn from generic button overrides and preserve drag gap hit-testing", () => {
  for (const relPath of [
    "components/remote/styles/01-sidebar-shell.css",
    "components/remote/styles/desktop-sidebar.css",
  ]) {
    const css = fs.readFileSync(path.join(WEB_SRC, relPath), "utf8");
    const rules = collectStyleRules(css);
    const genericButtonSelectors = rules
      .flatMap((rule) => rule.selectors)
      .filter(
        (selector) =>
          selector.includes(".remote-console") &&
          selector.includes(":where( button:not("),
      );

    assert.ok(
      genericButtonSelectors.length >= 2,
      `Expected base and hover generic button rules in ${relPath}`,
    );
    for (const selector of genericButtonSelectors) {
      assert.ok(
        selector.includes(".remote-sidebar-resize-btn"),
        `${relPath} generic button rule must exclude .remote-sidebar-resize-btn: ${selector}`,
      );
      assert.ok(
        selector.includes(".remote-code-copy-btn"),
        `${relPath} generic button rule must exclude .remote-code-copy-btn: ${selector}`,
      );
    }
  }

  const shellCss = fs.readFileSync(
    path.join(WEB_SRC, "components/remote/styles/01-sidebar-shell.css"),
    "utf8",
  );
  const shellRules = collectStyleRules(shellCss);
  const findRule = (targetSelector: string) =>
    shellRules.find((rule) => rule.selectors.includes(targetSelector));

  const controlsRule = findRule(".remote-sidebar-resize-controls");
  assert.ok(controlsRule, "Expected .remote-sidebar-resize-controls rule");
  assert.equal(controlsRule.declarations.get("pointer-events"), "none");

  const btnRule = findRule(".remote-sidebar-resize-btn");
  assert.ok(btnRule, "Expected .remote-sidebar-resize-btn rule");
  assert.equal(btnRule.declarations.get("pointer-events"), "auto");
  assert.ok(
    (btnRule.declarations.get("border") ?? "").includes(
      "var(--remote-control-border",
    ),
    "Expected .remote-sidebar-resize-btn border to use --remote-control-border",
  );

  const btnHoverRule = findRule(
    ".remote-sidebar-resize-btn:hover:not(:disabled)",
  );
  assert.ok(
    btnHoverRule,
    "Expected .remote-sidebar-resize-btn:hover:not(:disabled) rule",
  );
  assert.ok(
    (btnHoverRule.declarations.get("background") ?? "").includes(
      "var(--cds-surface-2",
    ),
    "Expected .remote-sidebar-resize-btn hover background to use opaque --cds-surface-2",
  );
});

interface SourcedRule extends StyleRuleBlock {
  sourceFile: string;
}

function loadCssCascade(entryFile: string): SourcedRule[] {
  const rules: SourcedRule[] = [];
  const visit = (filePath: string) => {
    const css = stripCssComments(fs.readFileSync(filePath, "utf8"));
    const dir = path.dirname(filePath);
    for (const m of css.matchAll(/@import\s+["']([^"']+)["']\s*;/g)) {
      const target = m[1]!;
      if (target.startsWith(".")) {
        visit(path.resolve(dir, target));
      }
    }
    const rel = path.relative(WEB_SRC, filePath).split(path.sep).join("/");
    for (const rule of collectStyleRules(css)) {
      rules.push({ ...rule, sourceFile: rel });
    }
  };
  visit(entryFile);
  return rules;
}

function resolveCssColorExpr(
  tokens: Map<string, string>,
  rawValue: string,
  context: string,
): { color: Rgba; error?: string } {
  const cleaned = stripImportant(rawValue);
  if (/#[0-9a-fA-F]{3,8}\b/.test(cleaned)) {
    return {
      color: { r: 0, g: 0, b: 0, a: 1 },
      error: `${context} uses unapproved hardcoded hex literal: ${rawValue}`,
    };
  }
  if (cleaned === "transparent") {
    return { color: { r: 0, g: 0, b: 0, a: 0 } };
  }
  const varMatch = cleaned.match(
    /var\(\s*(--[a-zA-Z0-9_-]+)\s*(?:,\s*([^)]+))?\)/,
  );
  if (varMatch) {
    const resolved = resolveTokenValue(tokens, varMatch[1]!);
    return { color: parseColor(resolved) };
  }
  return { color: parseColor(cleaned) };
}

function resolveRuleChain(
  rules: SourcedRule[],
  selectors: string[],
  theme: ThemeName,
): {
  props: Map<string, { value: string; sourceFile: string }>;
  importantErrors: string[];
} {
  const props = new Map<string, { value: string; sourceFile: string }>();
  const importantErrors: string[] = [];
  const matchSet = new Set(selectors);
  const darkPrefixes = ['[data-theme="dark"] ', ':root[data-theme="dark"] '];

  for (const rule of rules) {
    const matched = rule.selectors.some((sel) => {
      if (matchSet.has(sel)) return true;
      if (theme === "dark") {
        return darkPrefixes.some(
          (prefix) =>
            sel.startsWith(prefix) && matchSet.has(sel.slice(prefix.length)),
        );
      }
      return false;
    });
    if (!matched) continue;

    for (const [prop, value] of rule.declarations) {
      if (
        (prop === "color" ||
          prop === "background" ||
          prop === "background-color" ||
          prop === "border" ||
          prop === "border-color") &&
        /!important/i.test(value)
      ) {
        importantErrors.push(
          `[${theme}] ${selectors[selectors.length - 1]} in ${rule.sourceFile} uses !important on ${prop}: ${value}`,
        );
      }
      props.set(prop, { value, sourceFile: rule.sourceFile });
    }
  }
  return { props, importantErrors };
}

function compositeStack(
  tokens: Map<string, string>,
  layers: Array<string | Rgba>,
): Rgba {
  let acc: Rgba = { r: 255, g: 255, b: 255, a: 1 };
  for (const layer of layers) {
    const c =
      typeof layer === "string"
        ? parseColor(resolveTokenValue(tokens, layer))
        : layer;
    acc = c.a < 1 ? compositeOver(c, acc) : c;
  }
  return acc;
}

test("Component stylesheets in remote.css cascade order meet WCAG 2.2 AA contrast without hardcoded hex overrides", () => {
  const cascadeRules = loadCssCascade(
    path.join(WEB_SRC, "components/remote.css"),
  );
  const standaloneMarkdownRules = loadCssCascade(
    path.join(WEB_SRC, "components/remote/styles/09-markdown.css"),
  );
  const failures: string[] = [];

  for (const theme of ["light", "dark"] as ThemeName[]) {
    const tokens = themes[theme];
    const checkRule = (
      rules: SourcedRule[],
      scope: string,
      selectors: string[],
      baseLayers: Array<string | Rgba>,
      opts?: {
        checkBorderAgainst?: Rgba;
        fgSelector?: string[];
        requireOpaqueBg?: boolean;
        allowInheritedBg?: boolean;
        requireTokenBorder?: boolean;
      },
    ) => {
      const { props, importantErrors } = resolveRuleChain(
        rules,
        selectors,
        theme,
      );
      failures.push(...importantErrors);
      const bgEntry = props.get("background-color") ?? props.get("background");
      let effectiveBg: Rgba;
      if (bgEntry) {
        const bgRes = resolveCssColorExpr(
          tokens,
          bgEntry.value,
          `[${theme}] ${scope} (${bgEntry.sourceFile})`,
        );
        if (bgRes.error) failures.push(bgRes.error);
        if (opts?.requireOpaqueBg && bgRes.color.a < 1) {
          failures.push(
            `[${theme}] ${scope} (${bgEntry.sourceFile}) must use an opaque background, got alpha=${bgRes.color.a}: ${bgEntry.value}`,
          );
        }
        effectiveBg = compositeStack(tokens, [...baseLayers, bgRes.color]);
      } else if (opts?.allowInheritedBg) {
        effectiveBg = compositeStack(tokens, baseLayers);
      } else {
        assert.ok(
          bgEntry,
          `[${theme}] ${scope} missing background declaration`,
        );
        return;
      }

      const fgSource = opts?.fgSelector
        ? resolveRuleChain(rules, opts.fgSelector, theme)
        : { props, importantErrors: [] };
      failures.push(...fgSource.importantErrors);
      const fgEntry = fgSource.props.get("color");
      assert.ok(fgEntry, `[${theme}] ${scope} missing color declaration`);
      const fgRes = resolveCssColorExpr(
        tokens,
        fgEntry.value,
        `[${theme}] ${scope} (${fgEntry.sourceFile})`,
      );
      if (fgRes.error) failures.push(fgRes.error);
      const ratio = contrastRatio(fgRes.color, effectiveBg);
      if (ratio < 4.5) {
        failures.push(
          `[${theme}] ${scope} text contrast ${ratio.toFixed(2)}:1 < 4.5:1`,
        );
      }

      if (opts?.requireTokenBorder) {
        const borderEntry = props.get("border-color") ?? props.get("border");
        assert.ok(
          borderEntry,
          `[${theme}] ${scope} missing border declaration`,
        );
        const borderRes = resolveCssColorExpr(
          tokens,
          borderEntry.value,
          `[${theme}] ${scope} border (${borderEntry.sourceFile})`,
        );
        if (borderRes.error) failures.push(borderRes.error);
        if (!/var\(--[a-zA-Z0-9_-]+/.test(borderEntry.value)) {
          failures.push(
            `[${theme}] ${scope} border (${borderEntry.sourceFile}) must use a semantic CSS token: ${borderEntry.value}`,
          );
        }
      }

      if (opts?.checkBorderAgainst) {
        const borderEntry = props.get("border-color") ?? props.get("border");
        assert.ok(
          borderEntry,
          `[${theme}] ${scope} missing border declaration`,
        );
        const borderRes = resolveCssColorExpr(
          tokens,
          borderEntry.value,
          `[${theme}] ${scope} border (${borderEntry.sourceFile})`,
        );
        if (borderRes.error) failures.push(borderRes.error);
        const borderRatio = contrastRatio(
          borderRes.color,
          opts.checkBorderAgainst,
        );
        if (borderRatio < 3.0) {
          failures.push(
            `[${theme}] ${scope} border contrast ${borderRatio.toFixed(2)}:1 < 3.0:1`,
          );
        }
      }
    };

    // 1. Code header + copy button (full remote.css cascade AND standalone 09-markdown.css)
    for (const [label, rules] of [
      ["remote.css", cascadeRules],
      ["09-markdown.css", standaloneMarkdownRules],
    ] as const) {
      const hdr = resolveRuleChain(rules, [".remote-code-header"], theme);
      failures.push(...hdr.importantErrors);
      const hdrBgEntry = hdr.props.get("background");
      assert.ok(
        hdrBgEntry,
        `[${theme}] ${label} .remote-code-header missing bg`,
      );
      const hdrBg = resolveCssColorExpr(
        tokens,
        hdrBgEntry.value,
        `[${theme}] ${label} .remote-code-header`,
      );
      if (hdrBg.error) failures.push(hdrBg.error);

      for (const state of [
        [".remote-code-copy-btn"],
        [".remote-code-copy-btn", ".remote-code-copy-btn:hover"],
        [".remote-code-copy-btn", ".remote-code-copy-btn.copied"],
      ]) {
        checkRule(
          rules,
          `${label} ${state[state.length - 1]}`,
          state,
          [hdrBg.color],
          { checkBorderAgainst: hdrBg.color },
        );
      }
    }

    // 2. Approval diff badge + .remote-diff-stat-del / .remote-diff-stat-add
    for (const statSel of [".remote-diff-stat-del", ".remote-diff-stat-add"]) {
      checkRule(
        cascadeRules,
        `${statSel} on .remote-approval-diff-badge`,
        [".remote-approval-diff-badge"],
        ["--cds-surface-1"],
        { fgSelector: [statSel] },
      );
    }
    const delRule = resolveRuleChain(
      cascadeRules,
      [".remote-diff-stat-del"],
      theme,
    );
    assert.equal(
      delRule.props.get("color")?.value,
      "var(--remote-red)",
      `[${theme}] .remote-diff-stat-del must use var(--remote-red)`,
    );

    // 3. .cds-select-tag tones across rest, .active, and .selected.active rows
    const selectTones = [
      "default",
      "claude",
      "claude-desktop",
      "codex",
      "zcode",
      "antigravity",
    ];
    for (const tone of selectTones) {
      const sels =
        tone === "default"
          ? [".cds-select-tag"]
          : [".cds-select-tag", `.cds-select-tag[data-tone="${tone}"]`];
      for (const [rowName, layers] of [
        ["rest", ["--cds-surface-popover"]],
        [".active", ["--cds-surface-popover", "--cds-alpha-1"]],
        [".selected.active", ["--cds-surface-popover", "--cds-clay-soft"]],
      ] as const) {
        checkRule(cascadeRules, `.cds-select-tag[${tone}] (${rowName})`, sels, [
          ...layers,
        ]);
      }
    }

    // 4. .remote-palette-tag variants across rest and .selected/:hover rows
    for (const variant of ["default", "warn", "live", "current"]) {
      const sels =
        variant === "default"
          ? [".remote-palette-tag"]
          : [".remote-palette-tag", `.remote-palette-tag.${variant}`];
      for (const [rowName, layers] of [
        ["rest", ["--cds-surface-popover"]],
        [".selected/:hover", ["--cds-surface-popover", "--cds-alpha-1"]],
      ] as const) {
        checkRule(
          cascadeRules,
          `.remote-palette-tag.${variant} (${rowName})`,
          sels,
          [...layers],
        );
      }
    }

    // 5. .remote-tool-status.running over --remote-raised and --remote-bg
    for (const surface of ["--remote-raised", "--remote-bg"]) {
      checkRule(
        cascadeRules,
        `.remote-tool-status.running on ${surface}`,
        [".remote-tool-status.running"],
        [surface],
      );
    }

    // 6. Runner Insights status selectors: .ri-banner-error, .ri-pill-danger, .ri-warn
    for (const surface of ["--remote-bg", "--remote-surface"]) {
      checkRule(
        cascadeRules,
        `.ri-banner-error on ${surface}`,
        [".ri-banner", ".ri-banner-error"],
        [surface],
        { requireOpaqueBg: true, requireTokenBorder: true },
      );
      checkRule(
        cascadeRules,
        `.ri-pill-danger on ${surface}`,
        [".ri-pill", ".ri-pill-danger"],
        [surface],
        { requireOpaqueBg: true, requireTokenBorder: true },
      );
      checkRule(
        cascadeRules,
        `.ri-warn on ${surface}`,
        [".ri-warn"],
        [surface],
        {
          allowInheritedBg: true,
        },
      );
    }

    // 7. Live progress warning states: .remote-text-shimmer.is-warn (gradient stops + reduced motion) and .remote-live-status-plain.is-warn
    const shimmerWarn = resolveRuleChain(
      cascadeRules,
      [".remote-text-shimmer.is-warn"],
      theme,
    );
    failures.push(...shimmerWarn.importantErrors);
    const shimmerBgImage = shimmerWarn.props.get("background-image");
    assert.ok(
      shimmerBgImage,
      `[${theme}] .remote-text-shimmer.is-warn missing background-image`,
    );
    if (
      /#[0-9a-fA-F]{3,8}\b/.test(shimmerBgImage.value) ||
      /\brgba?\s*\(/i.test(shimmerBgImage.value)
    ) {
      failures.push(
        `[${theme}] .remote-text-shimmer.is-warn (${shimmerBgImage.sourceFile}) must not hardcode hex/rgba gradient stops: ${shimmerBgImage.value}`,
      );
    }
    const stopTokens = [
      ...new Set(
        Array.from(
          shimmerBgImage.value.matchAll(/var\(\s*(--[a-zA-Z0-9_-]+)/g),
          (m) => m[1]!,
        ),
      ),
    ];
    assert.ok(
      stopTokens.includes("--remote-amber") &&
        stopTokens.includes("--remote-amber-strong"),
      `[${theme}] .remote-text-shimmer.is-warn must use --remote-amber and --remote-amber-strong stops, got: ${stopTokens.join(", ")}`,
    );
    for (const surface of ["--remote-bg", "--remote-surface"]) {
      const surfaceColor = compositeStack(tokens, [surface]);
      for (const stopToken of stopTokens) {
        const stopColor = parseColor(resolveTokenValue(tokens, stopToken));
        const ratio = contrastRatio(stopColor, surfaceColor);
        if (ratio < 4.5) {
          failures.push(
            `[${theme}] .remote-text-shimmer.is-warn stop ${stopToken} on ${surface} contrast ${ratio.toFixed(2)}:1 < 4.5:1`,
          );
        }
      }
      checkRule(
        cascadeRules,
        `.remote-live-status-plain.is-warn on ${surface}`,
        [".remote-live-status-plain", ".remote-live-status-plain.is-warn"],
        [surface],
        { allowInheritedBg: true },
      );
    }

    // 8. Session tree status badges across default sidebar and selected-row backgrounds
    for (const state of ["running", "waiting", "reconnecting"]) {
      const sels = [".remote-session-badge", `.remote-session-badge.${state}`];
      for (const [rowName, layers] of [
        ["sidebar", ["--remote-sidebar"]],
        ["selected", ["--remote-sidebar", "--remote-selected"]],
      ] as const) {
        checkRule(
          cascadeRules,
          `.remote-session-badge.${state} (${rowName})`,
          sels,
          [...layers],
          { requireOpaqueBg: true },
        );
      }
    }

    // 9. Runner Insights heatmap tiles (.ri-heat-tile lv-0..lv-4) & .ri-heat-tile-date
    const heatDateRule = resolveRuleChain(
      cascadeRules,
      [".ri-heat-tile-date"],
      theme,
    );
    assert.equal(
      heatDateRule.props.get("opacity"),
      undefined,
      `[${theme}] .ri-heat-tile-date must not apply translucent opacity`,
    );
    assert.equal(
      heatDateRule.props.get("color")?.value,
      "var(--ri-heat-date)",
      `[${theme}] .ri-heat-tile-date must consume var(--ri-heat-date)`,
    );

    for (const lv of [0, 1, 2, 3, 4] as const) {
      const sels =
        lv === 0
          ? [".ri-heat-tile"]
          : [".ri-heat-tile", `.ri-heat-tile.lv-${lv}`];
      checkRule(
        cascadeRules,
        `.ri-heat-tile.lv-${lv}`,
        sels,
        ["--remote-surface"],
        { requireOpaqueBg: true, requireTokenBorder: true },
      );

      const tileChain = resolveRuleChain(cascadeRules, sels, theme);
      const bgEntry = tileChain.props.get("background");
      const dateVarEntry = tileChain.props.get("--ri-heat-date");
      assert.ok(
        bgEntry,
        `[${theme}] .ri-heat-tile.lv-${lv} missing background`,
      );
      assert.ok(
        dateVarEntry,
        `[${theme}] .ri-heat-tile.lv-${lv} missing --ri-heat-date`,
      );
      const bgRes = resolveCssColorExpr(
        tokens,
        bgEntry.value,
        `[${theme}] .ri-heat-tile.lv-${lv} bg`,
      );
      const dateRes = resolveCssColorExpr(
        tokens,
        dateVarEntry.value,
        `[${theme}] .ri-heat-tile.lv-${lv} date`,
      );
      if (bgRes.error) failures.push(bgRes.error);
      if (dateRes.error) failures.push(dateRes.error);
      const dateRatio = contrastRatio(dateRes.color, bgRes.color);
      if (dateRatio < 4.5) {
        failures.push(
          `[${theme}] .ri-heat-tile.lv-${lv} .ri-heat-tile-date contrast ${dateRatio.toFixed(2)}:1 < 4.5:1`,
        );
      }
    }

    assert.notEqual(
      resolveTokenValue(tokens, "--remote-heat-lv3-bg").toLowerCase(),
      resolveTokenValue(tokens, "--remote-heat-lv4-bg").toLowerCase(),
      `[${theme}] lv-3 and lv-4 heatmap fills must stay distinct`,
    );
    assert.notEqual(
      resolveTokenValue(tokens, "--remote-heat-lv3-border").toLowerCase(),
      resolveTokenValue(tokens, "--remote-heat-lv4-border").toLowerCase(),
      `[${theme}] lv-3 and lv-4 heatmap borders must stay distinct`,
    );

    // 10. Find-in-chat marks (.remote-find-mark and .remote-find-mark.is-active) use opaque semantic tokens
    checkRule(
      cascadeRules,
      ".remote-find-mark",
      [".remote-find-mark"],
      ["--remote-bg"],
      { requireOpaqueBg: true },
    );
    checkRule(
      cascadeRules,
      ".remote-find-mark.is-active",
      [".remote-find-mark", ".remote-find-mark.is-active"],
      ["--remote-bg"],
      { requireOpaqueBg: true },
    );
  }

  // Verify 19-find-in-chat.css defines forced-colors Mark/MarkText styling without redundant dark overrides
  const findInChatCss = fs.readFileSync(
    path.join(WEB_SRC, "components/remote/styles/19-find-in-chat.css"),
    "utf8",
  );
  const findInChatAtRules = collectStyleRules(findInChatCss, {
    includeAtRules: true,
  });
  const forcedColorsFindMarkRule = findInChatAtRules.find(
    (rule) =>
      rule.atRules.some((at) =>
        /@media\s*\(\s*forced-colors\s*:\s*active\s*\)/i.test(at),
      ) &&
      rule.selectors.includes(".remote-find-mark") &&
      rule.selectors.includes(".remote-find-mark.is-active"),
  );
  assert.ok(
    forcedColorsFindMarkRule,
    "Expected @media (forced-colors: active) rule for .remote-find-mark and .remote-find-mark.is-active in 19-find-in-chat.css",
  );
  assert.equal(
    forcedColorsFindMarkRule.declarations.get("background"),
    "Mark",
    "Forced-colors .remote-find-mark must use system Mark background",
  );
  assert.equal(
    forcedColorsFindMarkRule.declarations.get("color"),
    "MarkText",
    "Forced-colors .remote-find-mark must use system MarkText foreground",
  );
  const redundantDarkFindMarks = collectStyleRules(findInChatCss).filter(
    (rule) =>
      rule.selectors.some((sel) =>
        /(?:data-theme="dark"|\.dark).*\.remote-find-mark\b/.test(sel),
      ),
  );
  assert.deepEqual(
    redundantDarkFindMarks,
    [],
    "19-find-in-chat.css must not keep redundant dark-theme overrides for .remote-find-mark",
  );

  // Verify 14-runner-insights.css heatmap rules avoid color-mix()
  const runnerInsightsCss = fs.readFileSync(
    path.join(WEB_SRC, "components/remote/styles/14-runner-insights.css"),
    "utf8",
  );
  const heatColorMixRules = collectStyleRules(runnerInsightsCss).filter(
    (rule) =>
      rule.selectors.some((sel) => /\.ri-heat-(?:cell|tile)\b/.test(sel)) &&
      [...rule.declarations.values()].some((val) =>
        /color-mix\s*\(/i.test(val),
      ),
  );
  assert.deepEqual(
    heatColorMixRules,
    [],
    "14-runner-insights.css heatmap rules must not use color-mix()",
  );

  // Verify reduced-motion fallback for .remote-text-shimmer.is-warn uses --remote-amber
  const liveProgressCss = fs.readFileSync(
    path.join(WEB_SRC, "components/remote/styles/16-live-progress.css"),
    "utf8",
  );
  const liveProgressAtRules = collectStyleRules(liveProgressCss, {
    includeAtRules: true,
  });
  const reducedMotionWarnRule = liveProgressAtRules.find(
    (rule) =>
      rule.atRules.some((at) =>
        /@media\s*\(\s*prefers-reduced-motion\s*:\s*reduce\s*\)/i.test(at),
      ) && rule.selectors.includes(".remote-text-shimmer.is-warn"),
  );
  assert.ok(
    reducedMotionWarnRule,
    "Expected @media (prefers-reduced-motion: reduce) .remote-text-shimmer.is-warn rule in 16-live-progress.css",
  );
  assert.equal(
    reducedMotionWarnRule.declarations.get("color"),
    "var(--remote-amber)",
    "Reduced-motion .remote-text-shimmer.is-warn must use var(--remote-amber)",
  );
  assert.equal(
    reducedMotionWarnRule.declarations.get("background-image"),
    "none",
    "Reduced-motion warning must clear the higher-specificity amber gradient",
  );

  // Verify 02-session-tree.css has no redundant dark-theme overrides for running/waiting/reconnecting badges
  const sessionTreeCss = fs.readFileSync(
    path.join(WEB_SRC, "components/remote/styles/02-session-tree.css"),
    "utf8",
  );
  const redundantDarkBadges = collectStyleRules(sessionTreeCss).filter((rule) =>
    rule.selectors.some((sel) =>
      /data-theme="dark".*\.remote-session-badge\.(running|waiting|reconnecting)\b/.test(
        sel,
      ),
    ),
  );
  assert.deepEqual(
    redundantDarkBadges,
    [],
    "02-session-tree.css must not keep redundant dark-theme overrides for running/waiting/reconnecting badges",
  );

  assert.deepEqual(failures, []);
});

test("shared .remote-composer-card defines keyboard and forced-colors focus rings without conflicting desktop-content.css overrides", () => {
  const normalizeParenSpacing = (sel: string) =>
    sel.replace(/\(\s+/g, "(").replace(/\s+\)/g, ")");

  const composerCss = fs.readFileSync(
    path.join(WEB_SRC, "components/remote/styles/07-composer-base.css"),
    "utf8",
  );
  const composerRules = collectStyleRules(composerCss, {
    includeAtRules: true,
  });

  const targetSelector =
    ".remote-composer-card:has(.remote-composer-input-wrapper textarea:focus-visible)";

  const cardFocusRule = composerRules.find(
    (rule) =>
      rule.atRules.length === 0 &&
      rule.selectors.some(
        (sel) => normalizeParenSpacing(sel) === targetSelector,
      ),
  );
  assert.ok(
    cardFocusRule,
    `Expected top-level ${targetSelector} rule in 07-composer-base.css`,
  );
  assert.match(
    cardFocusRule.declarations.get("outline") ?? "",
    /var\(--cds-focus-ring-width\b.*solid\s+var\(--cds-focus-ring-color\b/,
  );
  assert.match(
    cardFocusRule.declarations.get("outline-offset") ?? "",
    /var\(--cds-focus-ring-offset\b/,
  );

  const forcedColorsFocusRule = composerRules.find(
    (rule) =>
      rule.atRules.some((at) =>
        /@media\s*\(\s*forced-colors\s*:\s*active\s*\)/i.test(at),
      ) &&
      rule.selectors.some(
        (sel) => normalizeParenSpacing(sel) === targetSelector,
      ),
  );
  assert.ok(
    forcedColorsFocusRule,
    `Expected @media (forced-colors: active) ${targetSelector} rule in 07-composer-base.css`,
  );
  assert.match(
    forcedColorsFocusRule.declarations.get("outline") ?? "",
    /2px\s+solid\s+Highlight/i,
  );
  assert.equal(forcedColorsFocusRule.declarations.get("outline-offset"), "2px");

  const unguardedTextareaOutlineRule = composerRules.find(
    (rule) =>
      rule.atRules.length === 0 &&
      rule.selectors.some(
        (sel) =>
          !sel.includes(":has(") &&
          sel.includes(".remote-composer-input-wrapper textarea"),
      ) &&
      /^none\b/i.test(rule.declarations.get("outline") ?? ""),
  );
  assert.equal(
    unguardedTextareaOutlineRule,
    undefined,
    "07-composer-base.css must not unconditionally suppress textarea:focus-visible outline outside @supports selector(:has(*))",
  );

  const guardedTextareaOutlineRule = composerRules.find(
    (rule) =>
      rule.atRules.some((at) =>
        /@supports\s+selector\(\s*:has\(\s*\*\s*\)\s*\)/i.test(at),
      ) &&
      rule.selectors.some(
        (sel) =>
          sel === ".remote-composer-input-wrapper textarea:focus-visible",
      ) &&
      /^none\b/i.test(rule.declarations.get("outline") ?? ""),
  );
  assert.ok(
    guardedTextareaOutlineRule,
    "07-composer-base.css must guard inner textarea outline suppression inside @supports selector(:has(*))",
  );

  const desktopContentCss = fs.readFileSync(
    path.join(WEB_SRC, "components/remote/styles/desktop-content.css"),
    "utf8",
  );
  const desktopContentRules = collectStyleRules(desktopContentCss, {
    includeAtRules: true,
  });

  const conflictingCardFocusWithin = desktopContentRules.find((rule) =>
    rule.selectors.some((sel) =>
      sel.includes(".remote-composer-card:focus-within"),
    ),
  );
  assert.equal(
    conflictingCardFocusWithin,
    undefined,
    "desktop-content.css must not override .remote-composer-card:focus-within",
  );

  const conflictingTextareaOutline = desktopContentRules.find(
    (rule) =>
      rule.selectors.some((sel) =>
        sel.includes(".remote-composer-input-wrapper textarea"),
      ) &&
      /outline/i.test([...rule.declarations.keys()].join(",")) &&
      /!important/i.test(rule.declarations.get("outline") ?? ""),
  );
  assert.equal(
    conflictingTextareaOutline,
    undefined,
    "desktop-content.css must not suppress .remote-composer-input-wrapper textarea outline with !important",
  );
});
