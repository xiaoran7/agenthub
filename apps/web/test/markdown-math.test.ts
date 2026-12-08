import assert from "node:assert/strict";
import test from "node:test";
import { splitMarkdownBlocks } from "../src/lib/markdown-blocks";
import { normalizeLatexDelimiters } from "../src/lib/markdown-math";

test("normalizeLatexDelimiters converts paren and bracket math while skipping code", () => {
  const input = [
    "复杂度 \\(O(N \\times 8192)\\) 与 inline `$O(1)$` 和 `\\(x\\)`。",
    "",
    "```ts",
    "const s = '\\(not_math\\)';",
    "```",
    "",
    "\\[",
    "\\sum_{i=1}^{n} x_i = 1",
    "\\]",
  ].join("\n");
  const out = normalizeLatexDelimiters(input);
  assert.ok(out.includes("$O(N \\times 8192)$"));
  assert.ok(out.includes("`\\(x\\)`"));
  assert.ok(out.includes("const s = '\\(not_math\\)';"));
  assert.ok(out.includes("$$\n\\sum_{i=1}^{n} x_i = 1\n$$"));
});

test("splitMarkdownBlocks keeps multi-line display math blocks together", () => {
  const md = "前文\n\n$$\na = 1\n\nb = 2\n$$\n\n后文";
  const blocks = splitMarkdownBlocks(md);
  assert.equal(blocks.length, 3);
  assert.equal(blocks[1], "$$\na = 1\n\nb = 2\n$$");
});
