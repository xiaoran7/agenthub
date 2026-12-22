import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import {
  FormFieldError,
  getFormFieldAriaProps,
} from "../src/components/FormFieldError";
import { SkipLink, canFocusSkipTarget } from "../src/components/SkipLink";
import { AuthBootstrapErrorScreen } from "../src/components/ConsoleEntryGuard";
import { ConnectionSettingsSection } from "../src/components/settings/AppearanceAndAppSections";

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

test("FormFieldError renders role=alert with stable id when message is non-empty and omits when empty or whitespace", () => {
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

  for (const emptyMessage of [undefined, "", "   ", "\n\t  "]) {
    assert.equal(
      renderToStaticMarkup(
        createElement(FormFieldError, {
          id: "pw-err",
          className: "account-error",
          message: emptyMessage,
        }),
      ),
      "",
    );
  }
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

test("canFocusSkipTarget rejects null, inert elements, and descendants of inert ancestors", () => {
  assert.equal(canFocusSkipTarget(null), false);

  const makeTarget = (opts: {
    inert?: boolean;
    hasInertAttr?: boolean;
    hasInertAncestor?: boolean;
  }) =>
    ({
      inert: opts.inert ?? false,
      hasAttribute: (name: string) => name === "inert" && !!opts.hasInertAttr,
      closest: (selector: string) =>
        selector === "[inert]" && opts.hasInertAncestor
          ? ({} as Element)
          : null,
    }) as unknown as HTMLElement;

  assert.equal(canFocusSkipTarget(makeTarget({})), true);
  assert.equal(canFocusSkipTarget(makeTarget({ inert: true })), false);
  assert.equal(canFocusSkipTarget(makeTarget({ hasInertAttr: true })), false);
  assert.equal(
    canFocusSkipTarget(makeTarget({ hasInertAncestor: true })),
    false,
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
