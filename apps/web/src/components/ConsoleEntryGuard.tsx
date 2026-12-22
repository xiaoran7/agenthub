import { Component, type ReactNode } from "react";

interface BoundaryProps {
  children: ReactNode;
  onRetryLogin?: () => void;
}

interface BoundaryState {
  failed: boolean;
}

/**
 * Prevents post-login blank/stuck loading screens if a lazy JS chunk fails
 * to load (e.g. right after a server redeploy or brief network drop).
 */
export class ConsoleErrorBoundary extends Component<
  BoundaryProps,
  BoundaryState
> {
  override state: BoundaryState = { failed: false };

  static getDerivedStateFromError(): BoundaryState {
    return { failed: true };
  }

  override render() {
    if (!this.state.failed) return this.props.children;
    return (
      <main className="account-entry">
        <section className="account-panel">
          <div
            className="account-panel-inner"
            style={{ textAlign: "center", padding: "36px 24px" }}
          >
            <h1 style={{ fontSize: "1.5em", marginBottom: "8px" }}>
              控制台加载中断
            </h1>
            <p
              style={{
                color: "var(--remote-muted)",
                fontSize: "14px",
                marginBottom: "20px",
              }}
            >
              页面资源可能已更新或网络短暂波动，刷新即可恢复进入。
            </p>
            <div
              style={{ display: "flex", gap: "10px", justifyContent: "center" }}
            >
              <button
                type="button"
                className="account-submit"
                onClick={() => window.location.reload()}
              >
                重新加载
              </button>
              {this.props.onRetryLogin && (
                <button
                  type="button"
                  className="account-submit"
                  style={{ opacity: 0.8 }}
                  onClick={() => {
                    this.setState({ failed: false });
                    this.props.onRetryLogin?.();
                  }}
                >
                  返回登录
                </button>
              )}
            </div>
          </div>
        </section>
      </main>
    );
  }
}

export function AuthBootstrapErrorScreen({
  message,
  onRetry,
  onGoToLogin,
}: {
  message: string;
  onRetry: () => void;
  onGoToLogin: () => void;
}) {
  return (
    <main className="account-entry">
      <section className="account-panel">
        <div
          className="account-panel-inner"
          style={{ textAlign: "center", padding: "36px 24px" }}
        >
          <h1 style={{ fontSize: "1.5em", marginBottom: "8px" }}>
            暂时无法连接控制台
          </h1>
          <p
            style={{
              color: "var(--remote-muted)",
              fontSize: "14px",
              marginBottom: "20px",
            }}
          >
            {message}
          </p>
          <div
            style={{ display: "flex", gap: "10px", justifyContent: "center" }}
          >
            <button type="button" className="account-submit" onClick={onRetry}>
              重试连接
            </button>
            <button
              type="button"
              className="account-submit"
              style={{ opacity: 0.8 }}
              onClick={onGoToLogin}
            >
              前往登录
            </button>
          </div>
        </div>
      </section>
    </main>
  );
}

export function loadRemoteConsoleModule() {
  return import("./RemoteConsole").then((m) => ({
    default: m.RemoteConsole,
  }));
}
