import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import {
  FormFieldError,
  getFormFieldAriaProps,
} from "../src/components/FormFieldError";
import { SkipLink } from "../src/components/SkipLink";
import { AuthBootstrapErrorScreen } from "../src/components/ConsoleEntryGuard";
import { ConnectionSettingsSection } from "../src/components/settings/AppearanceAndAppSections";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WEB_SRC = path.resolve(__dirname, "../src");

test("getFormFieldAriaProps links aria-invalid and aria-describedby only when in error", () => {
  assert.deepEqual(getFormFieldAriaProps("err-1", true), {
    "aria-invalid": true,
    "aria-describedby": "err-1",
  });
  assert.deepEqual(getFormFieldAriaProps("err-1", true, "hint-1"), {
    "aria-invalid": true,
    "aria-describedby": "hint-1 err-1",
  });
  assert.deepEqual(getFormFieldAriaProps("err-1", false), {});
  assert.deepEqual(getFormFieldAriaProps("err-1", false, "hint-1"), {
    "aria-describedby": "hint-1",
  });
});

test("FormFieldError renders role=alert with stable id when message is present and omits when empty", () => {
  const rendered = renderToStaticMarkup(
    createElement(FormFieldError, {
      id: "pw-err",
      className: "account-error",
      message: "两次输入的密码不一致",
    }),
  );
  assert.equal(
    rendered,
    '<p id="pw-err" class="account-error" role="alert">两次输入的密码不一致</p>',
  );

  assert.equal(
    renderToStaticMarkup(
      createElement(FormFieldError, {
        id: "pw-err",
        className: "account-error",
        message: undefined,
      }),
    ),
    "",
  );
  assert.equal(
    renderToStaticMarkup(
      createElement(FormFieldError, {
        id: "pw-err",
        className: "account-error",
        message: "",
      }),
    ),
    "",
  );
});

test("SkipLink renders an anchor targeting the main landmark id", () => {
  const markup = renderToStaticMarkup(
    createElement(SkipLink, { targetId: "remote-main-content" }),
  );
  assert.equal(
    markup,
    '<a class="skip-link" href="#remote-main-content">跳到主内容</a>',
  );
});

test("AuthBootstrapErrorScreen renders a level-one heading inside main", () => {
  const markup = renderToStaticMarkup(
    createElement(AuthBootstrapErrorScreen, {
      message: "网络断开",
      onRetry: () => {},
      onGoToLogin: () => {},
    }),
  );
  assert.match(markup, /<main class="account-entry">/);
  assert.match(markup, /<h1[^>]*>暂时无法连接控制台<\/h1>/);
  assert.doesNotMatch(markup, /<h2[\s>]/);
});

test("ConnectionSettingsSection binds aria-invalid and aria-describedby on error and removes them when cleared", () => {
  const withError = renderToStaticMarkup(
    createElement(ConnectionSettingsSection, {
      account: undefined,
      gatewayBase: "http://example.com",
      userId: "dev",
      errorId: "conn-err",
      hasError: true,
      onGatewayBaseChange: () => {},
      onUserIdChange: () => {},
    }),
  );
  assert.equal(
    (withError.match(/aria-invalid="true"/g) ?? []).length,
    2,
    "Both gateway and user-id inputs should be marked aria-invalid when in error",
  );
  assert.equal(
    (withError.match(/aria-describedby="conn-err"/g) ?? []).length,
    2,
    "Both gateway and user-id inputs should reference errorId when in error",
  );

  const cleared = renderToStaticMarkup(
    createElement(ConnectionSettingsSection, {
      account: undefined,
      gatewayBase: "",
      userId: "dev",
      errorId: "conn-err",
      hasError: false,
      onGatewayBaseChange: () => {},
      onUserIdChange: () => {},
    }),
  );
  assert.doesNotMatch(cleared, /aria-invalid=/);
  assert.doesNotMatch(cleared, /aria-describedby=/);
});

test("landmark and heading invariants hold across entry, console, and insights components", () => {
  const runnerInsights = fs.readFileSync(
    path.join(WEB_SRC, "components/remote/RunnerInsightsPanel.tsx"),
    "utf8",
  );
  assert.doesNotMatch(
    runnerInsights,
    /<main\b/,
    "RunnerInsightsPanel dialog must not render a duplicate <main> landmark",
  );
  assert.match(runnerInsights, /<div className="ri-body">/);

  const remoteConsole = fs.readFileSync(
    path.join(WEB_SRC, "components/RemoteConsole.tsx"),
    "utf8",
  );
  const skipIdx = remoteConsole.indexOf(
    '<SkipLink targetId="remote-main-content"',
  );
  const sidebarIdx = remoteConsole.indexOf("<RemoteSidebar");
  assert.ok(skipIdx !== -1 && sidebarIdx !== -1 && skipIdx < sidebarIdx);
  assert.match(
    remoteConsole,
    /<main[\s\S]*?id="remote-main-content"[\s\S]*?tabIndex=\{-1\}[\s\S]*?className="remote-main"/,
  );

  const accountGate = fs.readFileSync(
    path.join(WEB_SRC, "components/AccountGate.tsx"),
    "utf8",
  );
  assert.match(accountGate, /<h1>\{needsSetup \?/);
  assert.doesNotMatch(accountGate, /<h2>/);

  const accountCss = fs.readFileSync(
    path.join(WEB_SRC, "styles/account.css"),
    "utf8",
  );
  const accountDesktopCss = fs.readFileSync(
    path.join(WEB_SRC, "components/account-desktop.css"),
    "utf8",
  );
  assert.match(accountCss, /\.account-heading h1\s*\{/);
  assert.doesNotMatch(accountCss, /\.account-heading h2\s*\{/);
  assert.equal(
    (accountDesktopCss.match(/\.account-heading h1\s*\{/g) ?? []).length,
    2,
  );
  assert.doesNotMatch(accountDesktopCss, /\.account-heading h2\s*\{/);
});
