import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WEB_SRC = path.resolve(__dirname, "../src");

function walkFiles(dir: string, exts: string[]): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...walkFiles(full, exts));
    } else if (exts.some((ext) => entry.name.endsWith(ext))) {
      out.push(full);
    }
  }
  return out;
}

test("Web CSS custom properties are defined and avoid unguarded dynamic var(--...${...})", () => {
  const files = walkFiles(WEB_SRC, [".css", ".ts", ".tsx"]);
  const defined = new Set<string>();

  for (const file of files) {
    const text = fs.readFileSync(file, "utf8");
    for (const m of text.matchAll(/(--[a-zA-Z0-9_-]+)\s*:/g)) {
      defined.add(m[1]!);
    }
    for (const m of text.matchAll(
      /setProperty\(\s*["'](--[a-zA-Z0-9_-]+)["']/g,
    )) {
      defined.add(m[1]!);
    }
    for (const m of text.matchAll(/["'](--[a-zA-Z0-9_-]+)["']\s*:/g)) {
      defined.add(m[1]!);
    }
  }

  const undefinedRefs: string[] = [];
  const dynamicVars: string[] = [];

  for (const file of files) {
    const rel = path.relative(WEB_SRC, file).replace(/\\/g, "/");
    const lines = fs.readFileSync(file, "utf8").split("\n");
    lines.forEach((line, idx) => {
      for (const m of line.matchAll(/var\((--[a-zA-Z0-9_-]+)/g)) {
        if (!defined.has(m[1]!)) {
          undefinedRefs.push(`${rel}:${idx + 1} -> ${m[1]}`);
        }
      }
      if (/var\(--[^)]*\$\{/.test(line)) {
        dynamicVars.push(`${rel}:${idx + 1} -> ${line.trim()}`);
      }
    });
  }

  assert.deepEqual(undefinedRefs, []);
  assert.deepEqual(dynamicVars, []);
});
