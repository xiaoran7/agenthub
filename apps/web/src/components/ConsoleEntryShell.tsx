import { Suspense, lazy, useCallback, useEffect, useState } from "react";
import { AccountGate } from "./AccountGate";
import {
  AuthBootstrapErrorScreen,
  ConsoleErrorBoundary,
  loadRemoteConsoleModule,
} from "./ConsoleEntryGuard";
import { LogoutConfirmBottomSheet } from "./SettingsActionSheets";
import { StatusAnnouncerProvider } from "./StatusAnnouncer";
import {
  accountErrorMessage,
  currentAccount,
  type AccountView,
} from "../lib/account";
import type { PanelConfig } from "../lib/config";
import { clearUsageSummaryCache } from "@xiaoran7/agenthub-remote-core/cache";

const RemoteConsole = lazy(loadRemoteConsoleModule);

const DEFAULT_SKELETON_ROWS = 4;

function LoadingScreen({ rows = DEFAULT_SKELETON_ROWS }: { rows?: number }) {
  const rowCount = Number.isFinite(rows)
    ? Math.max(0, Math.floor(rows))
    : DEFAULT_SKELETON_ROWS;

  return (
    <div
      className="remote-shell-skeleton"
      role="status"
      aria-label="正在连接 AgentHub Remote"
    >
      <aside className="remote-skel-sidebar" aria-hidden="true">
        <div className="remote-skel-bar is-brand" />
        <div className="remote-skel-bar is-selector" />
        <div className="remote-skel-bar is-selector" />
        <div className="remote-skel-list">
          {Array.from({ length: rowCount }, (_, index) => (
            <div
              key={index}
              className={
                index % 2 === 1 ? "remote-skel-row is-short" : "remote-skel-row"
              }
            />
          ))}
        </div>
      </aside>
      <main className="remote-skel-main" aria-hidden="true">
        <div className="remote-skel-header" />
        <div className="remote-skel-stage">
          <div className="remote-skel-bar is-title" />
          <div className="remote-skel-composer" />
        </div>
      </main>
      <span className="sr-only">正在连接 AgentHub…</span>
    </div>
  );
}

export interface ConsoleEntryShellProps {
  config?: PanelConfig | undefined;
  skeletonRows?: number | undefined;
}

export function ConsoleEntryShell({
  config,
  skeletonRows = DEFAULT_SKELETON_ROWS,
}: ConsoleEntryShellProps) {
  const [account, setAccount] = useState<AccountView | null | undefined>(
    undefined,
  );
  const [bootstrapError, setBootstrapError] = useState<string | undefined>(
    undefined,
  );
  const [authNotice, setAuthNotice] = useState<string | undefined>(undefined);
  const [showLogoutSheet, setShowLogoutSheet] = useState(false);

  const probeAccount = useCallback(() => {
    setBootstrapError(undefined);
    setAccount(undefined);
    void currentAccount()
      .then((next) => setAccount(next ?? null))
      .catch((err) => {
        setBootstrapError(accountErrorMessage(err));
      });
  }, []);

  useEffect(() => {
    probeAccount();
  }, [probeAccount]);

  const handleRequireLogin = useCallback(() => {
    setShowLogoutSheet(false);
    clearUsageSummaryCache();
    setAuthNotice(
      "登录状态未生效或已过期，请检查浏览器 Cookie 设置后重新登录。",
    );
    setAccount(null);
  }, []);

  const handleLoggedOut = useCallback(() => {
    setShowLogoutSheet(false);
    clearUsageSummaryCache();
    setAuthNotice(undefined);
    setAccount(null);
  }, []);

  let content;
  if (bootstrapError !== undefined) {
    content = (
      <AuthBootstrapErrorScreen
        message={bootstrapError}
        onRetry={probeAccount}
        onGoToLogin={() => {
          setBootstrapError(undefined);
          setAccount(null);
        }}
      />
    );
  } else if (account === undefined) {
    content = <LoadingScreen rows={skeletonRows} />;
  } else if (account === null) {
    content = (
      <AccountGate
        notice={authNotice}
        onAuthenticated={(authenticated) => {
          setAuthNotice(undefined);
          setAccount(authenticated);
        }}
      />
    );
  } else {
    content = (
      <>
        <ConsoleErrorBoundary onRetryLogin={handleRequireLogin}>
          <Suspense fallback={<LoadingScreen rows={skeletonRows} />}>
            <RemoteConsole
              account={account}
              {...(config !== undefined ? { config } : {})}
              onAccountUpdated={setAccount}
              onAuthenticationRequired={handleRequireLogin}
              onLoggedOut={handleLoggedOut}
              onLogout={() => setShowLogoutSheet(true)}
            />
          </Suspense>
        </ConsoleErrorBoundary>
        {showLogoutSheet && (
          <LogoutConfirmBottomSheet
            email={account.user.email}
            onLoggedOut={handleLoggedOut}
            onClose={() => setShowLogoutSheet(false)}
          />
        )}
      </>
    );
  }

  return <StatusAnnouncerProvider>{content}</StatusAnnouncerProvider>;
}
