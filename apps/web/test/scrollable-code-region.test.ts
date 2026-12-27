import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type {
  RemotePendingApproval,
  RemotePendingQuestion,
} from "@agent-pulse/contracts/remote";
import type { ConversationItem } from "@xiaoran7/agenthub-remote-core/fold";

import { MarkdownView } from "../src/components/MarkdownView";
import { RemoteToolCard } from "../src/components/RemoteToolCard";
import { RemoteApprovalCard } from "../src/components/remote/RemoteApprovalCard";
import { RemoteQuestionCard } from "../src/components/remote/RemoteQuestionCard";
import { ScrollableCodeRegion } from "../src/components/remote/ScrollableCodeRegion";
import { collectStyleRules } from "./css-parse-helpers";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WEB_SRC_DIR = path.resolve(__dirname, "../src");

function makeBaseApproval(
  overrides: Partial<RemotePendingApproval>,
): RemotePendingApproval {
  return {
    approval_id: "appr-1",
    hub_session_id: "hub-1",
    host_generation: "gen-1",
    turn_id: "turn-1",
    can_approve: true,
    can_decline: true,
    tool_name: "Bash",
    ...overrides,
  };
}

test("ScrollableCodeRegion renders div by default and pre when requested with region semantics", () => {
  const divMarkup = renderToStaticMarkup(
    createElement(ScrollableCodeRegion, {
      label: "变更详情",
      className: "custom-box",
      children: "diff body",
    }),
  );
  assert.match(
    divMarkup,
    /<div class="remote-scrollable-region custom-box" role="region" aria-label="变更详情" tabindex="0">diff body<\/div>/,
  );

  const preMarkup = renderToStaticMarkup(
    createElement(ScrollableCodeRegion, {
      as: "pre",
      label: "代码块（ts）",
      className: "remote-code-pre",
      children: "const x = 1;",
    }),
  );
  assert.match(
    preMarkup,
    /<pre class="remote-scrollable-region remote-code-pre" role="region" aria-label="代码块（ts）" tabindex="0">const x = 1;<\/pre>/,
  );
});

test("ScrollableCodeRegion forwards stable id consistently on both div and pre elements", () => {
  const divMarkup = renderToStaticMarkup(
    createElement(ScrollableCodeRegion, {
      id: "approval-diff-panel-1",
      label: "拟修改代码变更",
      className: "remote-approval-diff-body",
      children: "diff body",
    }),
  );
  assert.match(
    divMarkup,
    /<div id="approval-diff-panel-1" class="remote-scrollable-region remote-approval-diff-body" role="region" aria-label="拟修改代码变更" tabindex="0">diff body<\/div>/,
  );

  const preMarkup = renderToStaticMarkup(
    createElement(ScrollableCodeRegion, {
      as: "pre",
      id: "tool-output-panel-1",
      label: "执行结果输出",
      className: "remote-tool-output",
      children: "ok",
    }),
  );
  assert.match(
    preMarkup,
    /<pre id="tool-output-panel-1" class="remote-scrollable-region remote-tool-output" role="region" aria-label="执行结果输出" tabindex="0">ok<\/pre>/,
  );
});

test("MarkdownView wraps fenced code blocks in a keyboard-focusable ScrollableCodeRegion", () => {
  const tsMarkup = renderToStaticMarkup(
    createElement(MarkdownView, {
      content: "```typescript\nconst a = 1;\n```",
    }),
  );
  assert.match(
    tsMarkup,
    /<pre class="remote-scrollable-region remote-code-pre" role="region" aria-label="代码块（typescript）" tabindex="0"><code>const a = 1;<\/code><\/pre>/,
  );

  const plainMarkup = renderToStaticMarkup(
    createElement(MarkdownView, {
      content: "```\nplain output\n```",
    }),
  );
  assert.match(
    plainMarkup,
    /<pre class="remote-scrollable-region remote-code-pre" role="region" aria-label="代码块（text）" tabindex="0"><code>plain output<\/code><\/pre>/,
  );
});

test("RemoteToolCard wraps option preview and tool output in ScrollableCodeRegion", () => {
  const questionTool: ConversationItem = {
    id: "tool-q",
    kind: "tool",
    title: "AskUserQuestion",
    text: "",
    status: "completed",
    command: JSON.stringify({
      questions: [
        {
          question: "选择方案",
          options: [
            {
              label: "方案 A",
              preview: "line 1\nline 2\nline 3",
            },
          ],
        },
      ],
    }),
    output: "方案 A",
  };
  const questionMarkup = renderToStaticMarkup(
    createElement(RemoteToolCard, { item: questionTool }),
  );
  assert.match(
    questionMarkup,
    /<pre class="remote-scrollable-region remote-option-preview" role="region" aria-label="选项预览" tabindex="0">line 1\nline 2\nline 3<\/pre>/,
  );

  const cmdTool: ConversationItem = {
    id: "tool-cmd",
    kind: "tool",
    title: "Bash",
    text: "",
    status: "completed",
    command: "npm test",
    output: "ok 1\nok 2",
  };
  const cmdMarkup = renderToStaticMarkup(
    createElement(RemoteToolCard, { item: cmdTool }),
  );
  assert.match(
    cmdMarkup,
    /<pre class="remote-scrollable-region remote-tool-output" role="region" aria-label="执行结果输出" tabindex="0">ok 1\nok 2<\/pre>/,
  );
});

test("RemoteApprovalCard wraps command preview, target path, and diff body in ScrollableCodeRegion", () => {
  const cmdMarkup = renderToStaticMarkup(
    createElement(RemoteApprovalCard, {
      approval: makeBaseApproval({
        command_preview: "git status --short",
        diff: "-old line\n+new line",
      }),
      providerName: "Codex",
      connected: true,
      busy: false,
      submittingApproval: null,
      onResolve: () => {},
    }),
  );
  assert.match(
    cmdMarkup,
    /<div class="remote-scrollable-region remote-approval-command-box" role="region" aria-label="待执行命令参数" tabindex="0">git status --short<\/div>/,
  );
  assert.match(
    cmdMarkup,
    /<div(?:\s+id="[^"]+")?\s+class="remote-scrollable-region remote-approval-diff-body" role="region" aria-label="拟修改代码变更" tabindex="0">/,
  );

  const pathMarkup = renderToStaticMarkup(
    createElement(RemoteApprovalCard, {
      approval: makeBaseApproval({
        path: "apps/web/src/components/MarkdownView.tsx",
        diff: "raw diff without plus/minus prefix",
      }),
      providerName: "Claude",
      connected: true,
      busy: false,
      submittingApproval: null,
      onResolve: () => {},
    }),
  );
  assert.match(
    pathMarkup,
    /<div class="remote-scrollable-region remote-approval-command-box" role="region" aria-label="涉及目标文件路径" tabindex="0">apps\/web\/src\/components\/MarkdownView\.tsx<\/div>/,
  );
  assert.match(
    pathMarkup,
    /<div(?:\s+id="[^"]+")?\s+class="remote-scrollable-region remote-approval-diff-body" role="region" aria-label="拟修改代码变更" tabindex="0"><pre class="remote-diff-pre remote-approval-raw-diff">raw diff without plus\/minus prefix<\/pre><\/div>/,
  );
});

test("RemoteQuestionCard renders option preview as a sibling ScrollableCodeRegion outside button inside .remote-option-card", () => {
  const question: RemotePendingQuestion = {
    question_id: "q-1",
    hub_session_id: "hub-1",
    host_generation: "gen-1",
    turn_id: "turn-1",
    prompt: "请选择一个配置",
    options: [
      {
        label: "默认配置",
        description: "推荐",
        preview: "port: 4200\nmode: local",
      },
      {
        label: "仅标题选项",
      },
    ],
  };
  const markup = renderToStaticMarkup(
    createElement(RemoteQuestionCard, {
      question,
      connected: true,
      busy: false,
      isSubmitting: false,
      onAnswer: () => {},
    }),
  );
  assert.match(
    markup,
    /<div class="remote-option-card"><button type="button" class="remote-option-btn"><div class="remote-option-top-row"><strong>默认配置<\/strong><\/div><span class="remote-option-desc">推荐<\/span><\/button><pre class="remote-scrollable-region remote-option-preview" role="region" aria-label="选项预览" tabindex="0">port: 4200\nmode: local<\/pre><\/div>/,
  );
  assert.match(
    markup,
    /<div class="remote-option-card"><button type="button" class="remote-option-btn"><div class="remote-option-top-row"><strong>仅标题选项<\/strong><\/div><\/button><\/div>/,
  );
  const buttonBlocks = markup.match(/<button\b[\s\S]*?<\/button>/g) ?? [];
  assert.ok(buttonBlocks.length > 0);
  for (const block of buttonBlocks) {
    assert.doesNotMatch(block, /<pre\b/);
  }
});

test("shared .remote-scrollable-region:focus-visible rule uses focus ring tokens with inset offset and forced-colors fallback", () => {
  const cssPath = path.join(
    WEB_SRC_DIR,
    "components/remote/styles/15-ux-overhaul.css",
  );
  const rules = collectStyleRules(fs.readFileSync(cssPath, "utf8"), {
    includeAtRules: true,
  });

  const baseRule = rules.find(
    (rule) =>
      rule.atRules.length === 0 &&
      rule.selectors.includes(".remote-scrollable-region:focus-visible"),
  );
  assert.ok(baseRule, "expected .remote-scrollable-region:focus-visible rule");

  const outline = baseRule.declarations.get("outline") ?? "";
  assert.match(outline, /--cds-focus-ring-width/);
  assert.match(outline, /--cds-focus-ring-color/);

  const outlineOffset = baseRule.declarations.get("outline-offset") ?? "";
  assert.match(outlineOffset, /--cds-focus-ring-offset/);
  assert.match(outlineOffset, /-1\s*\*/);

  const forcedColorsRule = rules.find(
    (rule) =>
      rule.atRules.some((at) =>
        at.replace(/\s+/g, " ").includes("@media (forced-colors: active)"),
      ) && rule.selectors.includes(".remote-scrollable-region:focus-visible"),
  );
  assert.ok(
    forcedColorsRule,
    "expected @media (forced-colors: active) fallback for .remote-scrollable-region:focus-visible",
  );
  assert.equal(
    forcedColorsRule.declarations.get("outline"),
    "2px solid Highlight",
  );
  assert.equal(forcedColorsRule.declarations.get("outline-offset"), "-2px");
});
