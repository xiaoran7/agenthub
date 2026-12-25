import { Suspense, lazy, useCallback, useEffect, useState } from "react";
import { AccountGate } from "../components/AccountGate";
import {
  AuthBootstrapErrorScreen,
  ConsoleErrorBoundary,
  loadRemoteConsoleModule,
} from "../components/ConsoleEntryGuard";
import { LogoutConfirmBottomSheet } from "../components/SettingsActionSheets";
import {
  accountErrorMessage,
  currentAccount,
  type AccountView,
} from "../lib/account";
import { loadConfig, type PanelConfig } from "../lib/config";
import { clearUsageSummaryCache } from "@xiaoran7/agenthub-remote-core/cache";

const RemoteConsole = lazy(loadRemoteConsoleModule);

function LoadingScreen() {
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
          <div className="remote-skel-row" />
          <div className="remote-skel-row is-short" />
          <div className="remote-skel-row" />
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

export default function PanelPage() {
  const [account, setAccount] = useState<AccountView | null | undefined>(
    undefined,
  );
  const [config, setConfig] = useState<PanelConfig | undefined>(undefined);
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
    setConfig(loadConfig(window.localStorage));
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

  if (bootstrapError !== undefined) {
    return (
      <AuthBootstrapErrorScreen
        message={bootstrapError}
        onRetry={probeAccount}
        onGoToLogin={() => {
          setBootstrapError(undefined);
          setAccount(null);
        }}
      />
    );
  }

  if (account === undefined) {
    return <LoadingScreen />;
  }

  if (account === null) {
    return (
      <AccountGate
        notice={authNotice}
        onAuthenticated={(authenticated) => {
          setAuthNotice(undefined);
          setAccount(authenticated);
        }}
      />
    );
  }

  return (
    <>
      <ConsoleErrorBoundary onRetryLogin={handleRequireLogin}>
        <Suspense fallback={<LoadingScreen />}>
          <RemoteConsole
            account={account}
            config={config}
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
