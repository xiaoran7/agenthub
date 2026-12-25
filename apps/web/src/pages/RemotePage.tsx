import { Suspense, lazy, useCallback, useEffect, useState } from "react";
import { AccountGate } from "../components/AccountGate";
import {
  AuthBootstrapErrorScreen,
  ConsoleErrorBoundary,
  loadRemoteConsoleModule,
} from "../components/ConsoleEntryGuard";
import {
  accountErrorMessage,
  currentAccount,
  logoutAccount,
  type AccountView,
} from "../lib/account";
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
          <div className="remote-skel-row is-short" />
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

export default function RemotePage() {
  const [account, setAccount] = useState<AccountView | null | undefined>(
    undefined,
  );
  const [bootstrapError, setBootstrapError] = useState<string | undefined>(
    undefined,
  );
  const [authNotice, setAuthNotice] = useState<string | undefined>(undefined);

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

  const requireLogin = useCallback(() => {
    clearUsageSummaryCache();
    setAuthNotice(
      "登录状态未生效或已过期，请检查浏览器 Cookie 设置后重新登录。",
    );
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
    <ConsoleErrorBoundary onRetryLogin={requireLogin}>
      <Suspense fallback={<LoadingScreen />}>
        <RemoteConsole
          account={account}
          onAccountUpdated={setAccount}
          onAuthenticationRequired={requireLogin}
          onLoggedOut={() => {
            clearUsageSummaryCache();
            setAuthNotice(undefined);
            setAccount(null);
          }}
          onLogout={() => {
            clearUsageSummaryCache();
            void logoutAccount().finally(() => {
              setAuthNotice(undefined);
              setAccount(null);
            });
          }}
        />
      </Suspense>
    </ConsoleErrorBoundary>
  );
}
