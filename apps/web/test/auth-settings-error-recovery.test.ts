import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import {
  AccountBootstrapErrorPanel,
  authBootstrapError,
  authBootstrapLoading,
  authBootstrapReady,
} from "../src/components/AccountBootstrapState";
import { AccountSettingsSection } from "../src/components/settings/AccountSettingsSection";
import { AuditSettingsSection } from "../src/components/settings/AuditSettingsSection";
import { DevicesSettingsSection } from "../src/components/settings/DevicesSettingsSection";
import { SectionErrorBanner } from "../src/components/settings/SectionErrorBanner";
import {
  AccountApiError,
  accountErrorMessage,
  type AccountView,
} from "../src/lib/account";
import type { PanelConfig } from "../src/lib/config";
import type { DeviceRecord } from "../src/lib/types";

const SAMPLE_ACCOUNT: AccountView = {
  user: {
    user_id: "usr_1",
    email: "admin@example.com",
    display_name: "管理员",
    status: "active",
    created_at: "2026-01-01T00:00:00.000Z",
  },
  subscription: {
    plan: "pro",
    status: "active",
  },
  entitlements: {
    max_devices: 5,
    max_concurrent_tasks: 10,
    history_days: 30,
    remote_tasks: true,
    team_members: 5,
  },
};

const SAMPLE_CONFIG: PanelConfig = {
  gatewayBase: "https://gateway.example.test",
  userId: "usr_1",
};

const SAMPLE_DEVICE: DeviceRecord = {
  device_id: "dev_abc123",
  display_name: "MacBook Pro",
  online: true,
  revoked: false,
  created_at: "2026-01-01T00:00:00.000Z",
  last_seen_at: "2026-01-01T00:00:00.000Z",
};

test("AuthBootstrapState transitions cleanly through loading, error, retry, and ready states", () => {
  const initial = authBootstrapLoading();
  assert.deepEqual(initial, { status: "loading" });

  const apiCause = new AccountApiError(503, "service_unavailable");
  const failed = authBootstrapError(apiCause);
  assert.deepEqual(failed, {
    status: "error",
    message: accountErrorMessage(apiCause),
  });
  assert.notEqual(failed.status, "ready");

  const retrying = authBootstrapLoading();
  assert.deepEqual(retrying, { status: "loading" });

  assert.deepEqual(authBootstrapReady(true), {
    status: "ready",
    needsSetup: true,
  });
  assert.deepEqual(authBootstrapReady(false), {
    status: "ready",
    needsSetup: false,
  });
});

test("AccountBootstrapErrorPanel renders role=alert, level-one heading, retry button, and never renders login form", () => {
  const markup = renderToStaticMarkup(
    createElement(AccountBootstrapErrorPanel, {
      message: "服务端暂时不可用",
      onRetry: () => {},
    }),
  );
  assert.match(markup, /<main class="account-entry">/);
  assert.match(markup, /<h1>无法检测服务器状态<\/h1>/);
  assert.match(
    markup,
    /<p class="account-error" role="alert">服务端暂时不可用<\/p>/,
  );
  assert.match(
    markup,
    /<button type="button" class="account-submit">重试连接<\/button>/,
  );
  assert.doesNotMatch(markup, /<form\b/);
  assert.doesNotMatch(markup, /登录控制台/);
});

test("SectionErrorBanner renders accessible alert with optional retry button and disabled retrying state", () => {
  const withoutRetry = renderToStaticMarkup(
    createElement(SectionErrorBanner, {
      message: "网络请求超时",
    }),
  );
  assert.match(withoutRetry, /role="alert"/);
  assert.match(withoutRetry, /网络请求超时/);
  assert.doesNotMatch(withoutRetry, /<button\b/);

  const withRetry = renderToStaticMarkup(
    createElement(SectionErrorBanner, {
      message: "加载会话失败",
      onRetry: () => {},
      retrying: false,
    }),
  );
  assert.match(withRetry, /role="alert"/);
  assert.match(withRetry, /加载会话失败/);
  assert.match(
    withRetry,
    /<button type="button" class="secondary section-error-banner-retry">重试<\/button>/,
  );

  const retryingMarkup = renderToStaticMarkup(
    createElement(SectionErrorBanner, {
      message: "加载会话失败",
      onRetry: () => {},
      retrying: true,
    }),
  );
  assert.match(retryingMarkup, /disabled=""/);
  assert.match(retryingMarkup, />重试中…<\/button>/);

  for (const empty of ["", "   ", "\n\t"]) {
    assert.equal(
      renderToStaticMarkup(
        createElement(SectionErrorBanner, {
          message: empty,
          onRetry: () => {},
        }),
      ),
      "",
    );
  }
});

test("AccountSettingsSection renders initial loading placeholder before sessions resolve", () => {
  const markup = renderToStaticMarkup(
    createElement(AccountSettingsSection, {
      account: SAMPLE_ACCOUNT,
      onLoggedOut: () => {},
      onAuditMutated: () => {},
    }),
  );
  assert.match(markup, /正在读取登录会话…/);
  assert.doesNotMatch(markup, /section-error-banner/);
});

test("AuditSettingsSection renders initial loading placeholder instead of an empty event list", () => {
  const markup = renderToStaticMarkup(
    createElement(AuditSettingsSection, { revision: 0 }),
  );
  assert.match(markup, /正在读取审计记录…/);
  assert.doesNotMatch(markup, /audit-event-list/);
});

test("DevicesSettingsSection shows loading hint initially, surfaces initialError via SectionErrorBanner, and hides banner once devices are loaded", () => {
  const loadingMarkup = renderToStaticMarkup(
    createElement(DevicesSettingsSection, {
      config: SAMPLE_CONFIG,
      identity: { userId: "usr_1" },
      devices: undefined,
      onDevicesChange: () => {},
    }),
  );
  assert.match(loadingMarkup, /正在读取已绑定设备…/);
  assert.doesNotMatch(loadingMarkup, /section-error-banner/);

  const errorMarkup = renderToStaticMarkup(
    createElement(DevicesSettingsSection, {
      config: SAMPLE_CONFIG,
      identity: { userId: "usr_1" },
      devices: undefined,
      initialError: "网关连接失败",
      onDevicesChange: () => {},
    }),
  );
  assert.match(errorMarkup, /role="alert"/);
  assert.match(errorMarkup, /section-error-banner/);
  assert.match(errorMarkup, /网关连接失败/);
  assert.doesNotMatch(errorMarkup, /正在读取已绑定设备…/);

  const loadedMarkup = renderToStaticMarkup(
    createElement(DevicesSettingsSection, {
      config: SAMPLE_CONFIG,
      identity: { userId: "usr_1" },
      devices: [SAMPLE_DEVICE],
      initialError: "网关连接失败",
      onDevicesChange: () => {},
    }),
  );
  assert.match(loadedMarkup, /MacBook Pro/);
  assert.doesNotMatch(loadedMarkup, /section-error-banner/);
  assert.doesNotMatch(loadedMarkup, /正在读取已绑定设备…/);
});
