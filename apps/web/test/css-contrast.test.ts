import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  collectStyleRules,
  extractTopLevelBlocks,
  stripCssComments,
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
  // Status amber & red on core surfaces
  ...["--remote-amber", "--remote-red"].flatMap((fg) =>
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
