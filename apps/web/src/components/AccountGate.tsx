import {
  AccountBootstrapErrorPanel,
  authBootstrapError,
  authBootstrapLoading,
  authBootstrapReady,
  type AuthBootstrapState,
} from "./AccountBootstrapState";
import { AgentHubLogoMark } from "./AgentHubLogoMark";
import { FormFieldError, useFormFieldError } from "./FormFieldError";
import { useEffect, useState, type FormEvent } from "react";

import {
  accountErrorMessage,
  fetchAuthStatus,
  loginAccount,
  setupAdmin,
  type AccountView,
} from "../lib/account";
import "./account-desktop.css";

export function AccountGate({
  onAuthenticated,
  notice,
}: {
  onAuthenticated: (account: AccountView) => void;
  notice?: string | undefined;
}) {
  const [bootstrapState, setBootstrapState] =
    useState<AuthBootstrapState>(authBootstrapLoading);
  const [bootstrapAttempt, setBootstrapAttempt] = useState(0);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [displayName, setDisplayName] = useState("管理员");
  const [error, setError] = useState<string>();
  const [errorTarget, setErrorTarget] = useState<
    "all" | "password" | "confirm"
  >("all");
  const [busy, setBusy] = useState(false);
  const fieldError = useFormFieldError(error);

  const clearError = () => {
    if (error !== undefined) {
      setError(undefined);
    }
  };

  const retryBootstrap = () => {
    setBootstrapState(authBootstrapLoading());
    setBootstrapAttempt((attempt) => attempt + 1);
  };

  useEffect(() => {
    let cancelled = false;
    void fetchAuthStatus()
      .then((res) => {
        if (!cancelled) {
          setBootstrapState(authBootstrapReady(res.needs_setup));
        }
      })
      .catch((cause) => {
        if (!cancelled) {
          setBootstrapState(authBootstrapError(cause));
        }
      });
    return () => {
      cancelled = true;
    };
  }, [bootstrapAttempt]);

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy || bootstrapState.status !== "ready") return;
    const { needsSetup } = bootstrapState;
    setError(undefined);

    if (needsSetup) {
      if (password.length < 10) {
        setErrorTarget("password");
        setError("密码长度至少需要 10 个字符");
        return;
      }
      if (password !== confirmPassword) {
        setErrorTarget("confirm");
        setError("两次输入的密码不一致");
        return;
      }
    }

    setErrorTarget("all");
    setBusy(true);
    try {
      let account: AccountView;
      if (needsSetup) {
        const payload: {
          email: string;
          password: string;
          display_name?: string;
        } = {
          email: email.trim(),
          password,
        };
        if (displayName.trim()) {
          payload.display_name = displayName.trim();
        }
        account = await setupAdmin(payload);
      } else {
        account = await loginAccount({ email: email.trim(), password });
      }
      onAuthenticated(account);
    } catch (nextError) {
      setError(accountErrorMessage(nextError));
    } finally {
      setBusy(false);
    }
  };

  if (bootstrapState.status === "loading") {
    return (
      <main className="account-entry">
        <section className="account-panel">
          <div
            className="account-panel-inner account-skeleton-card"
            role="status"
            aria-label="正在检测服务器初始化状态"
          >
            <div className="account-brand">
              <AgentHubLogoMark size={34} />
              <span>AgentHub</span>
            </div>
            <div className="account-skel-line is-kicker" aria-hidden="true" />
            <div className="account-skel-line is-heading" aria-hidden="true" />
            <div className="account-skel-line is-sub" aria-hidden="true" />
            <div className="account-skel-field" aria-hidden="true" />
            <div className="account-skel-field" aria-hidden="true" />
            <div className="account-skel-btn" aria-hidden="true" />
            <span className="sr-only">正在检测服务器初始化状态…</span>
          </div>
        </section>
      </main>
    );
  }

  if (bootstrapState.status === "error") {
    return (
      <AccountBootstrapErrorPanel
        message={bootstrapState.message}
        onRetry={retryBootstrap}
      />
    );
  }

  const { needsSetup } = bootstrapState;

  return (
    <main className="account-entry">
      <section className="account-panel">
        <div className="account-panel-inner">
          <div className="account-brand">
            <AgentHubLogoMark size={34} />
            <span>AgentHub</span>
          </div>

          <header className="account-heading">
            <span>{needsSetup ? "系统初次安装" : "开源自部署"}</span>
            <h1>{needsSetup ? "初始化超级管理员" : "管理员登录"}</h1>
            <p>
              {needsSetup
                ? "检测到服务器首次启动，请设定全局唯一的管理员账号。设置后将永久锁定公开注册。"
                : "请输入服务器管理员凭据进入 AgentHub 控制台。"}
            </p>
          </header>

          <form className="account-form" onSubmit={submit}>
            {needsSetup && (
              <label>
                <span>显示名称</span>
                <input
                  autoComplete="name"
                  maxLength={80}
                  onChange={(event) => {
                    clearError();
                    setDisplayName(event.target.value);
                  }}
                  placeholder="管理员显示名称"
                  required
                  value={displayName}
                  {...fieldError.inputProps(errorTarget === "all")}
                />
              </label>
            )}

            <label htmlFor="account-email">
              <span>管理员邮箱</span>
              <input
                id="account-email"
                name="email"
                autoComplete={needsSetup ? "email" : "username"}
                enterKeyHint="next"
                inputMode="email"
                onChange={(event) => {
                  clearError();
                  setEmail(event.target.value);
                }}
                placeholder="admin@example.com"
                required
                spellCheck={false}
                type="email"
                value={email}
                autoFocus
                {...fieldError.inputProps(errorTarget === "all")}
              />
            </label>

            <div className="account-field">
              <label htmlFor="account-password">
                {needsSetup ? "设置密码（至少 10 位）" : "密码"}
              </label>
              <div className="account-password-wrap">
                <input
                  id="account-password"
                  name="password"
                  autoComplete={
                    needsSetup ? "new-password" : "current-password"
                  }
                  enterKeyHint={needsSetup ? "next" : "done"}
                  minLength={needsSetup ? 10 : undefined}
                  onChange={(event) => {
                    clearError();
                    setPassword(event.target.value);
                  }}
                  placeholder={needsSetup ? "至少 10 个字符" : "••••••••••"}
                  required
                  type={showPassword ? "text" : "password"}
                  value={password}
                  {...fieldError.inputProps(true)}
                />
                <button
                  type="button"
                  className="account-password-toggle"
                  aria-label={showPassword ? "隐藏密码" : "显示密码"}
                  title={showPassword ? "隐藏密码" : "显示密码"}
                  onClick={() => setShowPassword((prev) => !prev)}
                >
                  {showPassword ? (
                    <svg
                      width="17"
                      height="17"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.9"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      aria-hidden="true"
                    >
                      <path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94" />
                      <path d="M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19" />
                      <line x1="1" y1="1" x2="23" y2="23" />
                    </svg>
                  ) : (
                    <svg
                      width="17"
                      height="17"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.9"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      aria-hidden="true"
                    >
                      <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z" />
                      <circle cx="12" cy="12" r="3" />
                    </svg>
                  )}
                </button>
              </div>
            </div>

            {needsSetup && (
              <label>
                <span>确认密码</span>
                <input
                  autoComplete="new-password"
                  minLength={10}
                  onChange={(event) => {
                    clearError();
                    setConfirmPassword(event.target.value);
                  }}
                  placeholder="再次输入相同密码"
                  required
                  type={showPassword ? "text" : "password"}
                  value={confirmPassword}
                  {...fieldError.inputProps(
                    errorTarget === "all" || errorTarget === "confirm",
                  )}
                />
              </label>
            )}

            <FormFieldError
              id={fieldError.id}
              className="account-error"
              message={error}
            />
            {!fieldError.hasError &&
              notice !== undefined &&
              notice.trim().length > 0 && (
                <p className="account-error" role="status">
                  {notice}
                </p>
              )}

            <button className="account-submit" disabled={busy} type="submit">
              {busy
                ? "正在验证…"
                : needsSetup
                  ? "完成初始化并进入控制台"
                  : "登录控制台"}
            </button>
          </form>

          <p className="account-policy">
            {needsSetup
              ? "管理员凭据将在服务端加密保存，创建后自动关闭公开初始化入口。"
              : "登录状态仅保存在当前浏览器的加密会话中，公共设备使用后请及时退出。"}
          </p>
        </div>
      </section>
    </main>
  );
}
