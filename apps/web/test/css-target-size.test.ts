import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  collectStyleRules,
  listCssFilesRecursive,
  normalizeSelector,
  stripImportant,
} from "./css-parse-helpers";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WEB_SRC = path.resolve(__dirname, "../src");

const MIN_TARGET_PX = 24;

function collectSelectorDeclarations(
  relPath: string,
): Map<string, Map<string, string>> {
  const fullPath = path.join(WEB_SRC, relPath);
  const css = fs.readFileSync(fullPath, "utf8");
  const bySelector = new Map<string, Map<string, string>>();

  for (const rule of collectStyleRules(css)) {
    for (const selector of rule.selectors) {
      const merged = bySelector.get(selector) ?? new Map<string, string>();
      for (const [prop, value] of rule.declarations) {
        merged.set(prop, value);
      }
      bySelector.set(selector, merged);
    }
  }

  return bySelector;
}

const COMPACT_CONTROL_SELECTORS: ReadonlyArray<{
  file: string;
  selector: string;
}> = [
  { file: "components/cds-tokens.css", selector: ".cds-thinking-copy" },
  {
    file: "components/remote/styles/01-sidebar-shell.css",
    selector: ".remote-search-clear",
  },
  {
    file: "components/remote/styles/01-sidebar-shell.css",
    selector: ".remote-sidebar-resize-btn",
  },
  {
    file: "components/remote/styles/02-session-tree.css",
    selector: ".remote-session-action-btn",
  },
  {
    file: "components/remote/styles/02-session-tree.css",
    selector: ".remote-main-breadcrumb-root",
  },
  {
    file: "components/remote/styles/02-session-tree.css",
    selector: ".remote-main-breadcrumb-crumb",
  },
  {
    file: "components/remote/styles/02-session-tree.css",
    selector: ".remote-sidebar-subagents-toggle",
  },
  {
    file: "components/remote/styles/02-session-tree.css",
    selector: ".remote-sidebar-subagent-row",
  },
  {
    file: "components/remote/styles/03-header-notices.css",
    selector: '.remote-notice button[aria-label="关闭提示"]',
  },
  {
    file: "components/remote/styles/03-header-notices.css",
    selector: ".remote-subagent-banner-back",
  },
  {
    file: "components/remote/styles/04-timeline-messages.css",
    selector: ".remote-msg-copy-btn",
  },
  {
    file: "components/remote/styles/04-timeline-messages.css",
    selector: '.remote-timeline-error button[aria-label="关闭提示"]',
  },
  {
    file: "components/remote/styles/05-tool-cards.css",
    selector: ".remote-card-mini-copy",
  },
  {
    file: "components/remote/styles/08-composer-popovers.css",
    selector: ".remote-attachment-remove",
  },
  {
    file: "components/remote/styles/15-ux-overhaul.css",
    selector: ".remote-console .remote-palette-close-btn",
  },
];

function extractSubjectCompound(selector: string): string {
  let lastCombinatorEnd = 0;
  let bracketDepth = 0;
  let parenDepth = 0;
  let inString: '"' | "'" | null = null;

  for (let i = 0; i < selector.length; i += 1) {
    const ch = selector[i]!;
    if (inString) {
      if (ch === "\\") {
        i += 1;
        continue;
      }
      if (ch === inString) {
        inString = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      inString = ch;
    } else if (ch === "[") {
      bracketDepth += 1;
    } else if (ch === "]") {
      bracketDepth = Math.max(0, bracketDepth - 1);
    } else if (ch === "(") {
      parenDepth += 1;
    } else if (ch === ")") {
      parenDepth = Math.max(0, parenDepth - 1);
    } else if (
      bracketDepth === 0 &&
      parenDepth === 0 &&
      (ch === " " || ch === ">" || ch === "+" || ch === "~")
    ) {
      lastCombinatorEnd = i + 1;
    }
  }

  return selector.slice(lastCombinatorEnd).trim();
}

function escapeRegExp(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function selectorTargetsControl(candidate: string, target: string): boolean {
  const normalizedCandidate = normalizeSelector(candidate);
  const normalizedTarget = normalizeSelector(target);

  // Pseudo-elements (e.g. ::after coarse-pointer hit expanders) do not shrink
  // the control's own box dimensions.
  if (normalizedCandidate.includes("::")) return false;
  if (normalizedCandidate === normalizedTarget) return true;

  const candidateSubject = extractSubjectCompound(normalizedCandidate);
  const targetSubject = extractSubjectCompound(normalizedTarget);
  if (!candidateSubject || !targetSubject) return false;

  if (targetSubject.startsWith(".")) {
    const classPattern = new RegExp(
      `${escapeRegExp(targetSubject)}(?=$|[.:\\[])`,
    );
    return classPattern.test(candidateSubject);
  }

  if (!candidateSubject.startsWith(targetSubject)) return false;
  const targetPrefix = normalizedTarget
    .slice(0, normalizedTarget.length - targetSubject.length)
    .trim();
  return !targetPrefix || normalizedCandidate.includes(targetPrefix);
}

function isSafeTargetMinValue(rawValue: string, minPx: number): boolean {
  const value = stripImportant(rawValue);
  if (value === "var(--a11y-target-min)") return true;

  const varFallbackMatch = value.match(
    /^var\(\s*--a11y-target-min\s*,\s*(\d+(?:\.\d+)?)px\s*\)$/,
  );
  if (varFallbackMatch) {
    return Number.parseFloat(varFallbackMatch[1]!) >= minPx;
  }

  const pxMatch = value.match(/^(\d+(?:\.\d+)?)px$/);
  if (pxMatch) {
    return Number.parseFloat(pxMatch[1]!) >= minPx;
  }

  const remMatch = value.match(/^(\d+(?:\.\d+)?)rem$/);
  if (remMatch) {
    return Number.parseFloat(remMatch[1]!) * 16 >= minPx;
  }

  return false;
}

function findUndersizedOverrides(
  sources: ReadonlyArray<{ file: string; css: string }>,
  trackedSelectors: ReadonlyArray<string>,
  minPx = MIN_TARGET_PX,
): string[] {
  const violations: string[] = [];

  for (const { file, css } of sources) {
    for (const rule of collectStyleRules(css, { includeAtRules: true })) {
      const minWidth = rule.declarations.get("min-width");
      const minHeight = rule.declarations.get("min-height");
      if (minWidth === undefined && minHeight === undefined) continue;

      const atContext =
        rule.atRules.length > 0 ? ` inside ${rule.atRules.join(" > ")}` : "";

      for (const selector of rule.selectors) {
        const matchedTarget = trackedSelectors.find((target) =>
          selectorTargetsControl(selector, target),
        );
        if (!matchedTarget) continue;

        if (minWidth !== undefined && !isSafeTargetMinValue(minWidth, minPx)) {
          violations.push(
            `${file}${atContext} (${selector} -> ${matchedTarget}): unsafe min-width override "${minWidth}"`,
          );
        }
        if (
          minHeight !== undefined &&
          !isSafeTargetMinValue(minHeight, minPx)
        ) {
          violations.push(
            `${file}${atContext} (${selector} -> ${matchedTarget}): unsafe min-height override "${minHeight}"`,
          );
        }
      }
    }
  }

  return violations;
}

test("--a11y-target-min in cds-tokens.css meets WCAG 2.2 SC 2.5.8 (>= 24px)", () => {
  const selectors = collectSelectorDeclarations("components/cds-tokens.css");
  const rootDecls = selectors.get(":root");
  assert.ok(rootDecls, "Expected :root rule in components/cds-tokens.css");

  const rawValue = rootDecls.get("--a11y-target-min");
  assert.ok(rawValue, "Expected --a11y-target-min to be defined in :root");

  const pxMatch = rawValue.match(/^(\d+(?:\.\d+)?)px$/);
  assert.ok(
    pxMatch,
    `Expected --a11y-target-min to be a px length, got "${rawValue}"`,
  );
  const pxValue = Number.parseFloat(pxMatch[1]!);
  assert.ok(
    pxValue >= MIN_TARGET_PX,
    `Expected --a11y-target-min >= ${MIN_TARGET_PX}px for WCAG 2.2 SC 2.5.8, got ${pxValue}px`,
  );
});

test("Compact interactive controls declare min-width and min-height using --a11y-target-min", () => {
  const cache = new Map<string, Map<string, Map<string, string>>>();
  const failures: string[] = [];

  for (const { file, selector } of COMPACT_CONTROL_SELECTORS) {
    let rules = cache.get(file);
    if (!rules) {
      rules = collectSelectorDeclarations(file);
      cache.set(file, rules);
    }

    const decls = rules.get(normalizeSelector(selector));
    if (!decls) {
      failures.push(`${file}: missing rule for "${selector}"`);
      continue;
    }

    const minWidth = stripImportant(decls.get("min-width"));
    const minHeight = stripImportant(decls.get("min-height"));
    if (minWidth !== "var(--a11y-target-min)") {
      failures.push(
        `${file} (${selector}): expected min-width: var(--a11y-target-min), got "${minWidth || "(missing)"}"`,
      );
    }
    if (minHeight !== "var(--a11y-target-min)") {
      failures.push(
        `${file} (${selector}): expected min-height: var(--a11y-target-min), got "${minHeight || "(missing)"}"`,
      );
    }
  }

  assert.deepEqual(failures, []);
});

test("No stylesheet or @media block overrides tracked controls below 24px min-width/min-height", () => {
  const cssFiles = listCssFilesRecursive(WEB_SRC);
  assert.ok(cssFiles.length > 0, "Expected CSS files under apps/web/src");

  const sources = cssFiles.map((file) => ({
    file,
    css: fs.readFileSync(path.join(WEB_SRC, file), "utf8"),
  }));
  const trackedSelectors = COMPACT_CONTROL_SELECTORS.map(
    (entry) => entry.selector,
  );

  const violations = findUndersizedOverrides(sources, trackedSelectors);
  assert.deepEqual(violations, []);
});

test("findUndersizedOverrides catches @media and cross-file regressions while allowing >=24px overrides", () => {
  const tracked = [".remote-main-breadcrumb-crumb", ".remote-card-mini-copy"];
  const violations = findUndersizedOverrides(
    [
      {
        file: "10-mobile-layout.css",
        css: `
          @media (max-width: 768px) {
            .remote-main-breadcrumb-crumb {
              min-height: 18px;
              max-width: 140px;
            }
            .remote-card-mini-copy::after {
              min-width: 0;
            }
          }
          @media (pointer: coarse) {
            .remote-card-mini-copy {
              min-width: 44px;
              min-height: var(--a11y-target-min);
            }
          }
        `,
      },
      {
        file: "15-ux-overhaul.css",
        css: `
          .remote-console .remote-card-mini-copy {
            min-width: 0;
          }
          .remote-card-mini-copy svg {
            min-width: 12px;
          }
        `,
      },
    ],
    tracked,
  );

  assert.equal(violations.length, 2);
  assert.match(
    violations[0]!,
    /10-mobile-layout\.css inside @media \(max-width: 768px\).*min-height override "18px"/,
  );
  assert.match(
    violations[1]!,
    /15-ux-overhaul\.css \(\.remote-console \.remote-card-mini-copy -> \.remote-card-mini-copy\): unsafe min-width override "0"/,
  );
});

test("Breadcrumb buttons keep inline-block truncation without switching to flex", () => {
  const rules = collectSelectorDeclarations(
    "components/remote/styles/02-session-tree.css",
  );
  for (const selector of [
    ".remote-main-breadcrumb-root",
    ".remote-main-breadcrumb-crumb",
  ]) {
    const decls = rules.get(selector);
    assert.ok(decls, `Expected rule for ${selector}`);
    const display = stripImportant(decls.get("display"));
    assert.notEqual(
      display,
      "flex",
      `${selector} must not use display: flex (breaks text-overflow: ellipsis)`,
    );
    assert.notEqual(
      display,
      "inline-flex",
      `${selector} must not use display: inline-flex (breaks text-overflow: ellipsis)`,
    );
    assert.equal(stripImportant(decls.get("overflow")), "hidden");
    assert.equal(stripImportant(decls.get("text-overflow")), "ellipsis");
    assert.equal(stripImportant(decls.get("white-space")), "nowrap");
  }
});
