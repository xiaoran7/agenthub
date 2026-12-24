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
import { SkipLink, canFocusSkipTarget } from "../src/components/SkipLink";
import { AuthBootstrapErrorScreen } from "../src/components/ConsoleEntryGuard";
import { GatewayStatusSheet } from "../src/components/SettingsActionSheets";
import { ConnectionSettingsSection } from "../src/components/settings/AppearanceAndAppSections";
import {
  RemoteFolderBrowserModal,
  getFolderBrowserStatusMessage,
} from "../src/components/remote/RemoteFolderBrowserModal";
import {
  RemoteInAppToast,
  formatToastAnnouncement,
  isToastBlurLeaving,
  shouldPauseToastAutoDismiss,
} from "../src/components/remote/RemoteInAppToast";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WEB_SRC_DIR = path.resolve(__dirname, "../src");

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

test("RemoteInAppToast mounts a persistent atomic polite live region separated from interactive buttons", () => {
  const markup = renderToStaticMarkup(
    createElement(RemoteInAppToast, {
      attention: [],
      sessions: [],
      discovered: new Map(),
      runners: [],
      selected: "",
      onJumpSession: () => {},
    }),
  );
  assert.equal(
    markup,
    '<div class="sr-only" role="status" aria-live="polite" aria-atomic="true"></div>',
  );

  assert.equal(formatToastAnnouncement(null), "");
  const summary = formatToastAnnouncement({
    label: "等待授权",
    meta: "MacBook · Claude",
    title: "修复构建",
  });
  assert.equal(summary, "等待授权，MacBook · Claude，修复构建");
  assert.doesNotMatch(summary, /查看|关闭提醒/);
});

test("RemoteInAppToast pauses auto-dismiss on hover or focus and preserves pause across internal focus moves", () => {
  assert.equal(shouldPauseToastAutoDismiss(false, false), false);
  assert.equal(shouldPauseToastAutoDismiss(true, false), true);
  assert.equal(shouldPauseToastAutoDismiss(false, true), true);
  assert.equal(shouldPauseToastAutoDismiss(true, true), true);

  const actionButton = {} as Node;
  const closeButton = {} as Node;
  const outsideNode = {} as Node;
  const toastContainer = {
    contains: (target: Node | null) =>
      target === actionButton || target === closeButton,
  };

  assert.equal(isToastBlurLeaving(toastContainer, closeButton), false);
  assert.equal(isToastBlurLeaving(toastContainer, actionButton), false);
  assert.equal(isToastBlurLeaving(toastContainer, outsideNode), true);
  assert.equal(isToastBlurLeaving(toastContainer, null), true);

  const source = fs.readFileSync(
    path.join(WEB_SRC_DIR, "components/remote/RemoteInAppToast.tsx"),
    "utf8",
  );
  assert.match(source, /onFocus=\{\(\) => setFocused\(true\)\}/);
  assert.match(source, /onBlur=\{\(event\) =>/);
  assert.match(source, /setHovered\(false\);\s*setFocused\(false\);/);
});

test("GatewayStatusSheet exposes role=status, aria-live=polite, and aria-atomic=true on its status card", () => {
  const markup = renderToStaticMarkup(
    createElement(GatewayStatusSheet, {
      config: { gatewayBase: "https://gateway.example.test", userId: "dev" },
      onEditConnection: () => {},
      onClose: () => {},
    }),
  );
  assert.match(
    markup,
    /<div class="settings-sheet-status-card" role="status" aria-live="polite" aria-atomic="true" data-tone="pending">/,
  );
});

test("RemoteFolderBrowserModal keeps a persistent polite live region outside listbox and omits role=listbox when empty", () => {
  assert.equal(getFolderBrowserStatusMessage(true, 0, 0), "正在读取主机目录…");
  assert.equal(
    getFolderBrowserStatusMessage(false, 0, 0),
    "当前目录下没有子文件夹，可直接授权当前目录或新建文件夹。",
  );
  assert.equal(
    getFolderBrowserStatusMessage(false, 5, 0),
    "没有匹配筛选条件的子文件夹。",
  );
  assert.equal(getFolderBrowserStatusMessage(false, 5, 3), "");

  const markup = renderToStaticMarkup(
    createElement(RemoteFolderBrowserModal, {
      open: true,
      runnerId: "runner-1",
      runnerLabel: "Dev Workstation",
      requestWithIdentity: async () => ({ ok: true }) as never,
      onClose: () => {},
      onAuthorized: () => {},
    }),
  );
  assert.match(
    markup,
    /<div class="sr-only" role="status" aria-live="polite" aria-atomic="true">当前目录下没有子文件夹，可直接授权当前目录或新建文件夹。<\/div>/,
  );
  assert.doesNotMatch(
    markup,
    /role="listbox"/,
    "Empty directory state should not mount role=listbox",
  );
  assert.match(
    markup,
    /<div class="remote-fs-list"><div class="remote-fs-empty">/,
  );
});
