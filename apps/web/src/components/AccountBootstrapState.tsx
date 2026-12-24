import { accountErrorMessage } from "../lib/account";
import { AgentHubLogoMark } from "./AgentHubLogoMark";

export type AuthBootstrapState =
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "ready"; needsSetup: boolean };

export function authBootstrapLoading(): AuthBootstrapState {
  return { status: "loading" };
}

export function authBootstrapReady(needsSetup: boolean): AuthBootstrapState {
  return { status: "ready", needsSetup };
}

export function authBootstrapError(cause: unknown): AuthBootstrapState {
  return { status: "error", message: accountErrorMessage(cause) };
}

export interface AccountBootstrapErrorPanelProps {
  message: string;
  onRetry: () => void;
}

export function AccountBootstrapErrorPanel({
  message,
  onRetry,
}: AccountBootstrapErrorPanelProps) {
  return (
    <main className="account-entry">
      <section className="account-panel">
        <div className="account-panel-inner account-bootstrap-error">
          <div className="account-brand">
            <AgentHubLogoMark size={34} />
            <span>AgentHub</span>
          </div>
          <header className="account-heading">
            <span>连接异常</span>
            <h1>无法检测服务器状态</h1>
            <p>请确认服务端正在运行且网络连接正常，然后重试检测。</p>
          </header>
          <p className="account-error" role="alert">
            {message}
          </p>
          <button type="button" className="account-submit" onClick={onRetry}>
            重试连接
          </button>
        </div>
      </section>
    </main>
  );
}
