import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WEB_SRC = path.resolve(__dirname, "../src");

interface TopLevelBlock {
  prelude: string;
  body: string;
}

function stripCssComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, "");
}

function extractTopLevelBlocks(css: string): TopLevelBlock[] {
  const blocks: TopLevelBlock[] = [];
  let depth = 0;
  let preludeStart = 0;
  let bodyStart = 0;
  let currentPrelude = "";
  let inString: '"' | "'" | null = null;

  for (let i = 0; i < css.length; i += 1) {
    const ch = css[i]!;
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
      continue;
    }

    if (depth === 0) {
      if (ch === ";") {
        preludeStart = i + 1;
      } else if (ch === "{") {
        currentPrelude = css.slice(preludeStart, i).trim();
        bodyStart = i + 1;
        depth = 1;
      }
    } else if (ch === "{") {
      depth += 1;
    } else if (ch === "}") {
      depth -= 1;
      if (depth === 0) {
        blocks.push({
          prelude: currentPrelude,
          body: css.slice(bodyStart, i),
        });
        preludeStart = i + 1;
      }
    }
  }

  return blocks;
}

function normalizeSelector(selector: string): string {
  return selector.replace(/\s+/g, " ").trim();
}

function splitSelectorList(prelude: string): string[] {
  const selectors: string[] = [];
  let start = 0;
  let bracketDepth = 0;
  let parenDepth = 0;
  let inString: '"' | "'" | null = null;

  for (let i = 0; i < prelude.length; i += 1) {
    const ch = prelude[i]!;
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
    } else if (ch === "," && bracketDepth === 0 && parenDepth === 0) {
      selectors.push(normalizeSelector(prelude.slice(start, i)));
      start = i + 1;
    }
  }

  const tail = normalizeSelector(prelude.slice(start));
  if (tail) selectors.push(tail);
  return selectors;
}

function parseDeclarations(body: string): Map<string, string> {
  const declarations = new Map<string, string>();
  let start = 0;
  let parenDepth = 0;
  let inString: '"' | "'" | null = null;

  const commit = (rawDecl: string) => {
    const trimmed = rawDecl.trim();
    if (!trimmed) return;
    const colon = trimmed.indexOf(":");
    if (colon <= 0) return;
    const prop = trimmed.slice(0, colon).trim().toLowerCase();
    const value = trimmed.slice(colon + 1).trim();
    if (prop) declarations.set(prop, value);
  };

  for (let i = 0; i < body.length; i += 1) {
    const ch = body[i]!;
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
    } else if (ch === "(") {
      parenDepth += 1;
    } else if (ch === ")") {
      parenDepth = Math.max(0, parenDepth - 1);
    } else if (ch === ";" && parenDepth === 0) {
      commit(body.slice(start, i));
      start = i + 1;
    }
  }
  commit(body.slice(start));
  return declarations;
}

function stripImportant(value: string | undefined): string {
  return (value ?? "").replace(/\s*!important\s*$/i, "").trim();
}

function collectSelectorDeclarations(
  relPath: string,
): Map<string, Map<string, string>> {
  const fullPath = path.join(WEB_SRC, relPath);
  const css = stripCssComments(fs.readFileSync(fullPath, "utf8"));
  const bySelector = new Map<string, Map<string, string>>();

  for (const block of extractTopLevelBlocks(css)) {
    if (!block.prelude || block.prelude.startsWith("@")) continue;
    const decls = parseDeclarations(block.body);
    for (const selector of splitSelectorList(block.prelude)) {
      const merged = bySelector.get(selector) ?? new Map<string, string>();
      for (const [prop, value] of decls) {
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
    pxValue >= 24,
    `Expected --a11y-target-min >= 24px for WCAG 2.2 SC 2.5.8, got ${pxValue}px`,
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
