import assert from "node:assert/strict";
import { register } from "node:module";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

// AccountGate imports account-desktop.css; ignore .css side-effect imports under tsx/Node.
register(
  "data:text/javascript," +
    encodeURIComponent(
      'export async function load(url, context, nextLoad) { if (url.endsWith(".css")) return { format: "module", source: "", shortCircuit: true }; return nextLoad(url, context); }',
    ),
  import.meta.url,
);

const { ConsoleEntryShell } =
  await import("../src/components/ConsoleEntryShell");
const { default: PanelPage } = await import("../src/pages/PanelPage");
const { default: RemotePage } = await import("../src/pages/RemotePage");

function extractSkeletonRows(markup: string): string[] {
  return [...markup.matchAll(/class="(remote-skel-row(?:\s+is-short)?)"/g)].map(
    (match) => match[1] ?? "",
  );
}

test("ConsoleEntryShell renders accessible loading skeleton with 4 alternating rows by default", () => {
  const markup = renderToStaticMarkup(createElement(ConsoleEntryShell));

  assert.match(markup, /role="status"/);
  assert.match(markup, /aria-label="正在连接 AgentHub Remote"/);
  assert.match(markup, /<span class="sr-only">正在连接 AgentHub…<\/span>/);
  assert.deepEqual(extractSkeletonRows(markup), [
    "remote-skel-row",
    "remote-skel-row is-short",
    "remote-skel-row",
    "remote-skel-row is-short",
  ]);
});

test("ConsoleEntryShell respects skeletonRows prop including edge values", () => {
  const threeRows = renderToStaticMarkup(
    createElement(ConsoleEntryShell, { skeletonRows: 3 }),
  );
  assert.deepEqual(extractSkeletonRows(threeRows), [
    "remote-skel-row",
    "remote-skel-row is-short",
    "remote-skel-row",
  ]);

  const zeroRows = renderToStaticMarkup(
    createElement(ConsoleEntryShell, { skeletonRows: 0 }),
  );
  assert.deepEqual(extractSkeletonRows(zeroRows), []);
});

test("PanelPage and RemotePage render identical initial loading skeleton via ConsoleEntryShell", () => {
  const panelMarkup = renderToStaticMarkup(createElement(PanelPage));
  const remoteMarkup = renderToStaticMarkup(createElement(RemotePage));

  assert.equal(panelMarkup, remoteMarkup);
  assert.match(
    panelMarkup,
    /<div class="sr-only" role="status" aria-live="polite" aria-atomic="true"><\/div>/,
  );
  assert.deepEqual(extractSkeletonRows(panelMarkup), [
    "remote-skel-row",
    "remote-skel-row is-short",
    "remote-skel-row",
    "remote-skel-row is-short",
  ]);
});
