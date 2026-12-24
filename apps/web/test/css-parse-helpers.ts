import fs from "node:fs";
import path from "node:path";

export interface TopLevelBlock {
  prelude: string;
  body: string;
}

export interface StyleRuleBlock {
  selectors: string[];
  declarations: Map<string, string>;
  atRules: string[];
}

const NESTED_RULE_AT_RULES = new Set([
  "@media",
  "@supports",
  "@layer",
  "@container",
  "@scope",
  "@document",
]);

export function stripCssComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, "");
}

export function extractTopLevelBlocks(css: string): TopLevelBlock[] {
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

export function normalizeSelector(selector: string): string {
  return selector.replace(/\s+/g, " ").trim();
}

export function splitSelectorList(prelude: string): string[] {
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

export function parseDeclarations(body: string): Map<string, string> {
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

export function stripImportant(value: string | undefined): string {
  return (value ?? "").replace(/\s*!important\s*$/i, "").trim();
}

function getAtRuleName(prelude: string): string {
  const match = prelude.match(/^@[a-zA-Z-]+/);
  return match ? match[0].toLowerCase() : "";
}

export function collectStyleRules(
  cssSource: string,
  options: { includeAtRules?: boolean } = {},
  enclosingAtRules: string[] = [],
): StyleRuleBlock[] {
  const includeAtRules = options.includeAtRules ?? false;
  const css =
    enclosingAtRules.length === 0 ? stripCssComments(cssSource) : cssSource;
  const rules: StyleRuleBlock[] = [];

  for (const block of extractTopLevelBlocks(css)) {
    if (!block.prelude) continue;
    if (block.prelude.startsWith("@")) {
      if (
        includeAtRules &&
        NESTED_RULE_AT_RULES.has(getAtRuleName(block.prelude))
      ) {
        rules.push(
          ...collectStyleRules(block.body, options, [
            ...enclosingAtRules,
            normalizeSelector(block.prelude),
          ]),
        );
      }
      continue;
    }
    rules.push({
      selectors: splitSelectorList(block.prelude),
      declarations: parseDeclarations(block.body),
      atRules: enclosingAtRules,
    });
  }

  return rules;
}

export function listCssFilesRecursive(rootDir: string): string[] {
  const results: string[] = [];

  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(fullPath);
      } else if (entry.isFile() && entry.name.endsWith(".css")) {
        results.push(
          path.relative(rootDir, fullPath).split(path.sep).join("/"),
        );
      }
    }
  };

  walk(rootDir);
  return results.sort();
}
