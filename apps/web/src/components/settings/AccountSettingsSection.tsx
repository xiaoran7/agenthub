import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type FormEvent,
} from "react";
import {
  accountErrorMessage,
  changePassword,
  fetchWebSessions,
  requestEmailVerification,
  revokeOtherWebSessions,
  revokeWebSession,
  updateAvatar,
  type AccountView,
  type WebSessionView,
} from "../../lib/account";
import { AvatarError, fileToAvatarDataUrl } from "../../lib/avatar";
import { formatClock } from "../../lib/format";
import { Confirm } from "../Confirm";
import { FormFieldError, useFormFieldError } from "../FormFieldError";
import { ShieldIcon } from "../settings-constants";
import { SectionErrorBanner } from "./SectionErrorBanner";

export type PendingSessionRevoke =
  | { kind: "single"; session: WebSessionView }
  | { kind: "others"; count: number };

export function getSessionRevokeConfirmCopy(
  pending: PendingSessionRevoke,
  busy: boolean,
): {
  title: string;
  description: string;
  confirmLabel: string;
  cancelLabel: string;
} {
  if (pending.kind === "others") {
    return {
      title: `撤销其余 ${pending.count} 个登录会话？`,
      description: `将立即下线其余 ${pending.count} 个网页登录会话，这些设备需要重新登录；当前浏览器会话不受影响。`,
      confirmLabel: busy ? "撤销中…" : "撤销其他会话",
      cancelLabel: "取消",
    };
  }
  if (pending.session.current) {
    return {
      title: "撤销当前登录会话？",
      description:
        "撤销当前会话会立即退出当前浏览器登录，需要重新登录才能继续访问。电脑端正在运行的任务不受影响。",
      confirmLabel: busy ? "撤销中…" : "撤销并退出",
      cancelLabel: "取消",
    };
  }
  return {
    title: "撤销该网页登录会话？",
    description: "该浏览器会话将立即失效，对应设备需要重新登录才能继续访问。",
    confirmLabel: busy ? "撤销中…" : "确认撤销",
    cancelLabel: "取消",
  };
}

export interface AccountSettingsSectionProps {
  account: AccountView;
  onAccountUpdated?: ((account: AccountView) => void) | undefined;
  onLoggedOut: () => void;
  onAuditMutated: () => void;
}

export function AccountSettingsSection({
  account,
  onAccountUpdated,
  onLoggedOut,
  onAuditMutated,
}: AccountSettingsSectionProps) {
  const [webSessions, setWebSessions] = useState<WebSessionView[]>();
  const [sessionsLoading, setSessionsLoading] = useState(true);
  const [sessionsError, setSessionsError] = useState<string>();
  const sessionsSeqRef = useRef(0);
  const [accountAction, setAccountAction] = useState<string>();
  const [accountMessage, setAccountMessage] = useState<string>();
  const [accountError, setAccountError] = useState<string>();
  const [pendingRevoke, setPendingRevoke] = useState<
    PendingSessionRevoke | undefined
  >(undefined);
  const [passwordErrorMessage, setPasswordErrorMessage] = useState<string>();
  const [passwordErrorTarget, setPasswordErrorTarget] = useState<
    "none" | "mismatch" | "all"
  >("none");
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const passwordError = useFormFieldError(passwordErrorMessage);

  const clearPasswordError = () => {
    if (passwordErrorTarget !== "none" || passwordErrorMessage !== undefined) {
      setPasswordErrorTarget("none");
      setPasswordErrorMessage(undefined);
    }
  };
  const [avatarPreview, setAvatarPreview] = useState<string | undefined>(
    account.user.avatar_data_url,
  );
  const avatarInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setAvatarPreview(account.user.avatar_data_url);
  }, [account.user.avatar_data_url]);

  const loadWebSessions = useCallback((clearError = false) => {
    const seq = ++sessionsSeqRef.current;
    setSessionsLoading(true);
    if (clearError) setSessionsError(undefined);
    void fetchWebSessions()
      .then((sessions) => {
        if (sessionsSeqRef.current !== seq) return;
        setWebSessions(sessions);
        setSessionsError(undefined);
      })
      .catch((cause) => {
        if (sessionsSeqRef.current !== seq) return;
        setSessionsError(accountErrorMessage(cause));
      })
      .finally(() => {
        if (sessionsSeqRef.current === seq) setSessionsLoading(false);
      });
  }, []);

  useEffect(() => {
    loadWebSessions(true);
    return () => {
      sessionsSeqRef.current += 1;
    };
  }, [account, loadWebSessions]);

  async function pickAvatar(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (file === undefined) return;
    setAccountError(undefined);
    setAccountMessage(undefined);
    let dataUrl: string;
    try {
      dataUrl = await fileToAvatarDataUrl(file);
    } catch (cause) {
      setAccountError(
        cause instanceof AvatarError ? cause.message : "这张图片无法读取",
      );
      return;
    }
    setAccountAction("avatar");
    try {
      const stored = await updateAvatar(dataUrl);
      const nextAvatar = stored ?? undefined;
      setAvatarPreview(nextAvatar);
      const { avatar_data_url: _prevAvatar, ...restUser } = account.user;
      onAccountUpdated?.({
        ...account,
        user: {
          ...restUser,
          ...(nextAvatar !== undefined ? { avatar_data_url: nextAvatar } : {}),
        },
      });
      setAccountMessage("头像已更新。");
      onAuditMutated();
    } catch (cause) {
      setAccountError(accountErrorMessage(cause));
    } finally {
      setAccountAction(undefined);
    }
  }

  async function clearAvatar() {
    setAccountError(undefined);
    setAccountMessage(undefined);
    setAccountAction("avatar");
    try {
      await updateAvatar(null);
      setAvatarPreview(undefined);
      const { avatar_data_url: _removedAvatar, ...restUser } = account.user;
      onAccountUpdated?.({
        ...account,
        user: restUser,
      });
      setAccountMessage("头像已移除。");
      onAuditMutated();
    } catch (cause) {
      setAccountError(accountErrorMessage(cause));
    } finally {
      setAccountAction(undefined);
    }
  }

  async function resendVerification() {
    setAccountAction("verification");
    setAccountError(undefined);
    setAccountMessage(undefined);
    try {
      const result = await requestEmailVerification();
      setAccountMessage(
        result.verified
          ? "邮箱已经验证。"
          : result.accepted
            ? "验证邮件已发送。"
            : "验证请求没有产生新邮件。",
      );
      if (result.accepted) onAuditMutated();
    } catch (cause) {
      setAccountError(accountErrorMessage(cause));
    } finally {
      setAccountAction(undefined);
    }
  }

  async function executeRevokeSession(session: WebSessionView) {
    setAccountAction(session.session_id);
    setAccountError(undefined);
    setAccountMessage(undefined);
    try {
      await revokeWebSession(session.session_id);
      if (session.current) {
        onLoggedOut();
        return;
      }
      setWebSessions((current) =>
        current?.filter((item) => item.session_id !== session.session_id),
      );
      setAccountMessage("登录会话已撤销。");
      onAuditMutated();
    } catch (cause) {
      setAccountError(accountErrorMessage(cause));
    } finally {
      setAccountAction(undefined);
    }
  }

  function revokeSession(session: WebSessionView) {
    if (accountAction !== undefined) return;
    setPendingRevoke({ kind: "single", session });
  }

  async function revokeOthers() {
    setAccountAction("others");
    setAccountError(undefined);
    setAccountMessage(undefined);
    try {
      const revoked = await revokeOtherWebSessions();
      setWebSessions((current) =>
        current?.filter((session) => session.current),
      );
      setAccountMessage(`已撤销 ${revoked} 个其他登录会话。`);
      if (revoked > 0) onAuditMutated();
    } catch (cause) {
      setAccountError(accountErrorMessage(cause));
    } finally {
      setAccountAction(undefined);
    }
  }

  async function submitPasswordChange() {
    setPasswordErrorMessage(undefined);
    setPasswordErrorTarget("none");
    setAccountMessage(undefined);
    if (newPassword !== confirmPassword) {
      setPasswordErrorTarget("mismatch");
      setPasswordErrorMessage("两次输入的新密码不一致");
      return;
    }
    setAccountAction("password");
    try {
      const revoked = await changePassword({
        current_password: currentPassword,
        new_password: newPassword,
      });
      setCurrentPassword("");
      setNewPassword("");
      setConfirmPassword("");
      setWebSessions((current) =>
        current?.filter((session) => session.current),
      );
      setAccountMessage(`密码已更新，并撤销 ${revoked} 个其他登录会话。`);
      onAuditMutated();
    } catch (cause) {
      setPasswordErrorTarget("all");
      setPasswordErrorMessage(accountErrorMessage(cause));
    } finally {
      setAccountAction(undefined);
    }
  }

  const otherSessionsCount =
    webSessions?.filter((session) => !session.current).length ?? 0;

  const isRevokeBusy =
    pendingRevoke !== undefined &&
    accountAction ===
      (pendingRevoke.kind === "others"
        ? "others"
        : pendingRevoke.session.session_id);

  async function confirmPendingRevoke() {
    if (pendingRevoke === undefined || isRevokeBusy) return;
    const target = pendingRevoke;
    try {
      if (target.kind === "others") {
        await revokeOthers();
      } else {
        await executeRevokeSession(target.session);
      }
    } finally {
      setPendingRevoke(undefined);
    }
  }

  const revokeConfirmCopy =
    pendingRevoke !== undefined
      ? getSessionRevokeConfirmCopy(pendingRevoke, isRevokeBusy)
      : undefined;

  return (
    <section className="settings-section" aria-labelledby="account-settings">
      <div className="settings-section-heading">
        <span className="settings-section-icon" aria-hidden="true">
          <ShieldIcon size={18} />
        </span>
        <div>
          <h3 id="account-settings">账户安全</h3>
          <p>检查邮箱状态并管理所有网页登录会话。</p>
        </div>
      </div>
      <div className="account-avatar-row">
        <span className="settings-subheading">头像</span>
        <div className="account-avatar-controls">
          <span className="account-avatar-preview" aria-hidden="true">
            {avatarPreview && avatarPreview.trim().length > 0 ? (
              <img
                src={avatarPreview}
                alt=""
                referrerPolicy="no-referrer"
                onError={(e) => {
                  e.currentTarget.style.display = "none";
                }}
              />
            ) : (
              (
                account.user.display_name?.[0] ||
                account.user.email?.[0] ||
                "U"
              ).toUpperCase()
            )}
          </span>
          <input
            ref={avatarInputRef}
            type="file"
            id="accountAvatarInput"
            accept="image/png,image/jpeg,image/webp,image/gif"
            className="sr-only"
            disabled={accountAction === "avatar"}
            onChange={(event) => void pickAvatar(event)}
          />
          <label
            className="secondary account-avatar-input-label"
            htmlFor="accountAvatarInput"
            aria-disabled={accountAction === "avatar"}
          >
            {accountAction === "avatar" ? "上传中…" : "上传图片"}
          </label>
          {avatarPreview !== undefined && (
            <button
              type="button"
              className="secondary danger-button"
              disabled={accountAction === "avatar"}
              onClick={() => void clearAvatar()}
            >
              移除
            </button>
          )}
        </div>
        <p className="settings-hint">
          支持 PNG、JPEG、WebP 或 GIF，会自动缩放为方形头像。
        </p>
      </div>
      <div className="account-security-status">
        <span
          className="account-verification-dot"
          data-verified={account.user.email_verified_at !== undefined}
        />
        <span>
          <strong>{account.user.email}</strong>
          <small>
            {account.user.email_verified_at === undefined
              ? "邮箱尚未验证"
              : `已验证 · ${formatClock(account.user.email_verified_at)}`}
          </small>
        </span>
        {account.user.email_verified_at === undefined && (
          <button
            type="button"
            className="secondary"
            disabled={accountAction === "verification"}
            onClick={() => void resendVerification()}
          >
            {accountAction === "verification" ? "发送中…" : "发送验证邮件"}
          </button>
        )}
      </div>
      <form
        className="account-password-form"
        onSubmit={(event: FormEvent<HTMLFormElement>) => {
          event.preventDefault();
          if (
            accountAction !== undefined ||
            currentPassword.length < 10 ||
            newPassword.length < 10 ||
            confirmPassword.length < 10
          ) {
            return;
          }
          void submitPasswordChange();
        }}
      >
        <span className="settings-subheading">更改密码</span>
        <div className="account-password-fields">
          <label>
            当前密码
            <input
              autoComplete="current-password"
              minLength={10}
              onChange={(event) => {
                clearPasswordError();
                setCurrentPassword(event.target.value);
              }}
              type="password"
              value={currentPassword}
              {...passwordError.inputProps(passwordErrorTarget === "all")}
            />
          </label>
          <label>
            新密码
            <input
              autoComplete="new-password"
              minLength={10}
              onChange={(event) => {
                clearPasswordError();
                setNewPassword(event.target.value);
              }}
              type="password"
              value={newPassword}
              {...passwordError.inputProps(passwordErrorTarget !== "none")}
            />
          </label>
          <label>
            确认新密码
            <input
              autoComplete="new-password"
              minLength={10}
              onChange={(event) => {
                clearPasswordError();
                setConfirmPassword(event.target.value);
              }}
              type="password"
              value={confirmPassword}
              {...passwordError.inputProps(passwordErrorTarget !== "none")}
            />
          </label>
        </div>
        <FormFieldError
          id={passwordError.id}
          className="error-text"
          message={passwordErrorMessage}
        />
        <button
          type="submit"
          className="secondary"
          disabled={
            accountAction !== undefined ||
            currentPassword.length < 10 ||
            newPassword.length < 10 ||
            confirmPassword.length < 10
          }
        >
          {accountAction === "password" ? "更新中…" : "更新密码"}
        </button>
      </form>
      <div className="settings-toggle account-session-heading">
        <span>登录会话</span>
        <button
          type="button"
          className="secondary danger-button"
          disabled={accountAction !== undefined || otherSessionsCount === 0}
          onClick={() => {
            if (otherSessionsCount > 0) {
              setPendingRevoke({ kind: "others", count: otherSessionsCount });
            }
          }}
        >
          {accountAction === "others" ? "撤销中…" : "撤销其他会话"}
        </button>
      </div>
      <div className="account-session-list">
        {webSessions === undefined && sessionsError !== undefined ? (
          <SectionErrorBanner
            message={sessionsError}
            onRetry={() => loadWebSessions(false)}
            retrying={sessionsLoading}
          />
        ) : webSessions === undefined && sessionsLoading ? (
          <p className="settings-hint">正在读取登录会话…</p>
        ) : (
          <>
            {sessionsError !== undefined && (
              <SectionErrorBanner
                message={sessionsError}
                onRetry={() => loadWebSessions(false)}
                retrying={sessionsLoading}
              />
            )}
            {(webSessions ?? []).map((session) => (
              <div className="account-session-row" key={session.session_id}>
                <span>
                  <strong>{session.current ? "当前会话" : "网页登录"}</strong>
                  <small>
                    最近活动 {formatClock(session.last_seen_at)} · 到期{" "}
                    {formatClock(session.expires_at)}
                  </small>
                </span>
                <button
                  type="button"
                  className="secondary danger-button"
                  disabled={accountAction === session.session_id}
                  onClick={() => void revokeSession(session)}
                >
                  {accountAction === session.session_id ? "撤销中…" : "撤销"}
                </button>
              </div>
            ))}
          </>
        )}
      </div>
      {accountMessage !== undefined && (
        <p className="settings-receipt" role="status">
          {accountMessage}
        </p>
      )}
      {accountError !== undefined && accountError.trim().length > 0 && (
        <p className="error-text" role="alert">
          {accountError}
        </p>
      )}
      <Confirm
        open={pendingRevoke !== undefined}
        title={revokeConfirmCopy?.title ?? "撤销登录会话？"}
        {...(revokeConfirmCopy !== undefined
          ? { description: revokeConfirmCopy.description }
          : {})}
        confirmLabel={revokeConfirmCopy?.confirmLabel ?? "确认撤销"}
        cancelLabel={revokeConfirmCopy?.cancelLabel ?? "取消"}
        danger
        busy={isRevokeBusy}
        onConfirm={() => void confirmPendingRevoke()}
        onCancel={() => {
          if (!isRevokeBusy) setPendingRevoke(undefined);
        }}
      />
    </section>
  );
}
