import { useCallback, useEffect, useRef, useState } from "react";
import { accountErrorMessage, logoutAccount } from "../lib/account";
import type { PanelConfig } from "../lib/config";
import { useDialogFocus } from "../lib/dialog-focus";

interface HealthProbeState {
  checking: boolean;
  ok: boolean;
  status?: number;
  latencyMs?: number;
  detail: string;
}

export function GatewayStatusSheet({
  config,
  onEditConnection,
  onClose,
}: {
  config: PanelConfig;
  onEditConnection: () => void;
  onClose: () => void;
}) {
  const sheetRef = useRef<HTMLDivElement>(null);
  const abortRef = useRef<AbortController | null>(null);
  const [probe, setProbe] = useState<HealthProbeState>({
    checking: true,
    ok: false,
    detail: "正在检测服务连通性…",
  });

  useDialogFocus(true, sheetRef);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing || event.keyCode === 229) return;
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [onClose]);

  const runProbe = useCallback(async () => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setProbe({ checking: true, ok: false, detail: "正在检测服务连通性…" });
    const base = config.gatewayBase.replace(/\/$/, "");
    const target = base ? `${base}/health` : "/health";
    const started = performance.now();
    try {
      const res = await fetch(target, {
        method: "GET",
        cache: "no-store",
        credentials: "same-origin",
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      const latencyMs = Math.max(1, Math.round(performance.now() - started));
      if (res.ok) {
        setProbe({
          checking: false,
          ok: true,
          status: res.status,
          latencyMs,
          detail: `服务连通正常 · ${latencyMs} ms`,
        });
      } else {
        setProbe({
          checking: false,
          ok: false,
          status: res.status,
          latencyMs,
          detail: `服务返回异常（HTTP ${res.status}），请稍后重试。`,
        });
      }
    } catch {
      if (controller.signal.aborted) return;
      const latencyMs = Math.max(1, Math.round(performance.now() - started));
      setProbe({
        checking: false,
        ok: false,
        latencyMs,
        detail: "无法连接到服务，请检查网络或服务状态。",
      });
    }
  }, [config.gatewayBase]);

  useEffect(() => {
    void runProbe();
    return () => {
      abortRef.current?.abort();
    };
  }, [runProbe]);

  const originFallback =
    typeof window !== "undefined" ? window.location.origin : "当前源";

  return (
    <div
      className="settings-sheet-backdrop"
      role="presentation"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={sheetRef}
        className="settings-bottom-sheet"
        role="dialog"
        aria-modal="true"
        aria-label="连接状态检测"
      >
        <div className="settings-sheet-handle" aria-hidden="true" />
        <header className="settings-sheet-header">
          <h3>连接状态检测</h3>
          <p>实时检测当前浏览器到服务的连通性与响应延迟。</p>
        </header>

        <div
          className="settings-sheet-status-card"
          role="status"
          aria-live="polite"
          aria-atomic="true"
          data-tone={probe.checking ? "pending" : probe.ok ? "ok" : "error"}
        >
          <span className="settings-sheet-dot" aria-hidden="true" />
          <div>
            <strong>
              {probe.checking
                ? "正在检测…"
                : probe.ok
                  ? "连接正常"
                  : "连接异常"}
            </strong>
            <p>{probe.detail}</p>
            <span className="settings-sheet-meta">
              目标地址：{config.gatewayBase || originFallback}
            </span>
          </div>
        </div>

        <div className="settings-action-list">
          <button
            type="button"
            className="settings-action-row"
            data-tone="primary"
            disabled={probe.checking}
            onClick={() => void runProbe()}
          >
            <span>{probe.checking ? "正在重新检测…" : "重新检测连通性"}</span>
          </button>
          <button
            type="button"
            className="settings-action-row"
            onClick={() => {
              onClose();
              onEditConnection();
            }}
          >
            <span>修改连接设置</span>
          </button>
        </div>

        <button
          type="button"
          className="settings-sheet-cancel"
          onClick={onClose}
        >
          关闭
        </button>
      </div>
    </div>
  );
}

export function LogoutConfirmBottomSheet({
  email,
  onLoggedOut,
  onClose,
}: {
  email?: string | undefined;
  onLoggedOut: () => void;
  onClose: () => void;
}) {
  const sheetRef = useRef<HTMLDivElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  useDialogFocus(true, sheetRef);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing || event.keyCode === 229) return;
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation();
        if (!busy) {
          onClose();
        }
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [busy, onClose]);

  async function confirm() {
    setBusy(true);
    setError(undefined);
    try {
      await logoutAccount();
      onClose();
      onLoggedOut();
    } catch (cause) {
      setError(accountErrorMessage(cause));
      setBusy(false);
    }
  }

  return (
    <div
      className="settings-sheet-backdrop"
      role="presentation"
      onClick={(e) => {
        if (e.target === e.currentTarget && !busy) onClose();
      }}
    >
      <div
        ref={sheetRef}
        className="settings-bottom-sheet"
        role="dialog"
        aria-modal="true"
        aria-label="退出登录确认"
      >
        <div className="settings-sheet-handle" aria-hidden="true" />
        <header className="settings-sheet-header">
          <h3>退出当前账号？</h3>
          <p>
            {email
              ? `将清除当前浏览器中 ${email} 的登录会话；电脑端正在运行的任务不受影响。`
              : "将清除当前浏览器的登录会话；电脑端正在运行的任务不受影响。"}
          </p>
        </header>
        {error !== undefined && (
          <p className="error-text settings-form-error" role="alert">
            {error}
          </p>
        )}
        <div className="settings-sheet-actions">
          <button
            type="button"
            className="settings-sheet-danger"
            disabled={busy}
            onClick={() => void confirm()}
          >
            {busy ? "正在退出…" : "确认退出登录"}
          </button>
          <button
            type="button"
            className="settings-sheet-cancel"
            disabled={busy}
            onClick={onClose}
          >
            取消
          </button>
        </div>
      </div>
    </div>
  );
}
