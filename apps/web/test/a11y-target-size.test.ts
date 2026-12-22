import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WEB_SRC = path.resolve(__dirname, "../src");

function readCss(relPath: string): string {
  return fs.readFileSync(path.join(WEB_SRC, relPath), "utf8");
}

function extractRuleBody(css: string, selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(`${escaped}\\s*\\{([^}]*)\\}`, "m");
  const match = css.match(re);
  assert.ok(match, `Expected CSS rule for selector "${selector}"`);
  return match[1]!;
}

test("Shared --a11y-target-min token is 24px in :root and enforced across compact controls", () => {
  const cdsTokens = readCss("components/cds-tokens.css");
  const rootBody = extractRuleBody(cdsTokens, ":root");
  assert.match(rootBody, /--a11y-target-min:\s*24px\s*;/);

  const targets: Array<{ file: string; selector: string }> = [
    {
      file: "components/remote/styles/08-composer-popovers.css",
      selector: ".remote-attachment-remove",
    },
    {
      file: "components/remote/styles/01-sidebar-shell.css",
      selector: ".remote-search-clear",
    },
    {
      file: "components/remote/styles/02-session-tree.css",
      selector: ".remote-session-action-btn",
    },
    {
      file: "components/remote/styles/03-header-notices.css",
      selector: '.remote-notice button[aria-label="关闭提示"]',
    },
    {
      file: "components/remote/styles/04-timeline-messages.css",
      selector: '.remote-timeline-error button[aria-label="关闭提示"]',
    },
    {
      file: "components/remote/styles/04-timeline-messages.css",
      selector: ".remote-msg-copy-btn",
    },
    {
      file: "components/cds-tokens.css",
      selector: ".cds-thinking-copy",
    },
  ];

  for (const { file, selector } of targets) {
    const css = readCss(file);
    const body = extractRuleBody(css, selector);
    assert.match(
      body,
      /min-width:\s*var\(--a11y-target-min\)/,
      `${file} (${selector}) must enforce min-width: var(--a11y-target-min)`,
    );
    assert.match(
      body,
      /min-height:\s*var\(--a11y-target-min\)/,
      `${file} (${selector}) must enforce min-height: var(--a11y-target-min)`,
    );
  }
});

test("Session action copied state keeps auto width and coarse-pointer hit area remains active", () => {
  const sessionTreeCss = readCss(
    "components/remote/styles/02-session-tree.css",
  );
  const copiedBody = extractRuleBody(
    sessionTreeCss,
    ".remote-session-action-btn.copied",
  );
  assert.match(copiedBody, /width:\s*auto\s*!important\s*;/);

  const actionsHoverBody = extractRuleBody(
    sessionTreeCss,
    ".remote-session-actions-hover",
  );
  assert.match(actionsHoverBody, /gap:\s*4px\s*;/);

  const responsiveCss = readCss(
    "components/remote/styles/11-controls-responsive.css",
  );
  assert.match(responsiveCss, /@media\s*\(pointer:\s*coarse\)/);
  assert.match(responsiveCss, /\.remote-session-action-btn::after/);
  assert.match(responsiveCss, /\.remote-attachment-remove::after/);
  assert.match(responsiveCss, /inset:\s*-7px\s*;/);
});
