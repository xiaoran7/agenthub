import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
} from "react";
import { createPortal } from "react-dom";
import type { AccountView } from "../lib/account";
import {
  describeApiError,
  fetchDevices,
  type GatewayIdentity,
} from "../lib/api";
import type { PanelConfig } from "../lib/config";
import { normalizeGatewayBase, normalizeUserId } from "../lib/config";
import { useDialogFocus } from "../lib/dialog-focus";
import type { DeviceRecord } from "../lib/types";
import { FormFieldError, useFormFieldError } from "./FormFieldError";
import { PluginSettingsSection } from "./PluginSettingsSection";
import {
  GatewayStatusSheet,
  LogoutConfirmBottomSheet,
} from "./SettingsActionSheets";
import {
  ArrowLeftIcon,
  SETTINGS_SECTIONS,
  type SettingsSectionKey,
} from "./settings-constants";
import { AccountSettingsSection } from "./settings/AccountSettingsSection";
import {
  AppearanceSettingsSection,
  ConnectionSettingsSection,
  InstallSettingsSection,
  NotificationsSettingsSection,
} from "./settings/AppearanceAndAppSections";
import { AuditSettingsSection } from "./settings/AuditSettingsSection";
import { DevicesSettingsSection } from "./settings/DevicesSettingsSection";

interface SettingsPageProps {
  account: AccountView | undefined;
  config: PanelConfig;
  initialSection?: SettingsSectionKey | undefined;
  onSave: (config: PanelConfig) => void;
  onAccountUpdated?: ((account: AccountView) => void) | undefined;
  onWorkspaceChanged?: (account: AccountView) => void;
  notificationPresentedAt: number | undefined;
  onLoggedOut: () => void;
  onClose: () => void;
}

function ChevronRightGlyph() {
  return (
    <svg
      className="settings-nav-chevron"
      width="16"
      height="16"
      viewBox="0 0 16 16"
      fill="none"
      data-icon="chevron-right"
      aria-hidden="true"
    >
      <path
        className="ah-p ah-chev-r"
        d="M6 3.5L10.5 8L6 12.5"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function SettingsPage({
  account,
  config,
  initialSection,
  onSave,
  onAccountUpdated,
  notificationPresentedAt,
  onLoggedOut,
  onClose,
}: SettingsPageProps) {
  const [activeSection, setActiveSection] = useState<SettingsSectionKey>(
    initialSection ?? "appearance",
  );
  const [mobileView, setMobileView] = useState<"index" | "detail">(
    initialSection ? "detail" : "index",
  );
  const [showGatewaySheet, setShowGatewaySheet] = useState(false);
  const [showLogoutSheet, setShowLogoutSheet] = useState(false);
  const [gatewayBase, setGatewayBase] = useState(config.gatewayBase);
  const [userId, setUserId] = useState(config.userId);
  const identity = useMemo<GatewayIdentity>(
    () => ({ userId: account?.user.user_id ?? config.userId }),
    [account?.user.user_id, config.userId],
  );
  const [error, setError] = useState<string | undefined>(undefined);
  const connectionError = useFormFieldError(error);
  const [devices, setDevices] = useState<DeviceRecord[] | undefined>(undefined);
  const [devicesError, setDevicesError] = useState<string | undefined>(
    undefined,
  );
  const [devicesLoading, setDevicesLoading] = useState(false);
  const [auditRevision, setAuditRevision] = useState(0);

  const sections = SETTINGS_SECTIONS.filter(
    (section) => !section.requiresAccount || account !== undefined,
  );
  const activeEntry =
    sections.find((section) => section.key === activeSection) ??
    sections.find((section) => section.key === "connection")!;

  function selectSection(key: SettingsSectionKey) {
    setActiveSection(key);
    setMobileView("detail");
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(undefined);
    try {
      onSave({
        gatewayBase: normalizeGatewayBase(gatewayBase),
        userId: normalizeUserId(userId),
      });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "配置无效");
    }
  }

  const devicesRequestRef = useRef<Promise<void> | null>(null);
  const devicesSeqRef = useRef(0);

  useEffect(() => {
    return () => {
      devicesSeqRef.current += 1;
      devicesRequestRef.current = null;
      setDevicesLoading(false);
    };
  }, [config, identity]);

  const handleDevicesChange = useCallback((next: DeviceRecord[]) => {
    setDevices(next);
    setDevicesError(undefined);
    setDevicesLoading(false);
  }, []);

  const handleEnsureDevices = useCallback(() => {
    if (devicesRequestRef.current !== null) return;
    const seq = ++devicesSeqRef.current;
    setDevicesLoading(true);
    const req = fetchDevices(config, identity)
      .then((next) => {
        if (devicesSeqRef.current !== seq) return;
        setDevices(next);
        setDevicesError(undefined);
      })
      .catch((cause) => {
        if (devicesSeqRef.current !== seq) return;
        setDevicesError(describeApiError(cause));
      })
      .finally(() => {
        if (devicesRequestRef.current === req) {
          devicesRequestRef.current = null;
        }
        if (devicesSeqRef.current === seq) {
          setDevicesLoading(false);
        }
      });
    devicesRequestRef.current = req;
  }, [config, identity]);

  const settingsDialogRef = useRef<HTMLDivElement>(null);
  useDialogFocus(true, settingsDialogRef, {
    onEscape: showGatewaySheet || showLogoutSheet ? undefined : onClose,
  });

  const content = (
    <div
      ref={settingsDialogRef}
      className="settings-page"
      data-mobile-view={mobileView}
      role="dialog"
      aria-modal="true"
      aria-labelledby="settings-dialog-title"
    >
      <header className="settings-page-header">
        <div>
          <h1 id="settings-dialog-title">
            {mobileView === "detail" ? (
              <>
                <span className="settings-title-desktop">设置</span>
                <span className="settings-title-mobile">
                  {activeEntry.label}
                </span>
              </>
            ) : (
              "设置"
            )}
          </h1>
          <p className="settings-header-subtitle">
            管理外观主题、插件扩展、账户安全、连接、设备与等待提醒。
          </p>
        </div>
        {mobileView === "detail" ? (
          <>
            <button
              type="button"
              className="icon-button settings-back-mobile"
              aria-label="返回设置列表"
              onClick={() => setMobileView("index")}
            >
              <ArrowLeftIcon size={14} />
              <span>设置</span>
            </button>
            <button
              type="button"
              className="icon-button settings-back-desktop"
              aria-label="返回控制台"
              onClick={onClose}
            >
              <ArrowLeftIcon size={14} />
              <span>返回控制台</span>
            </button>
          </>
        ) : (
          <button
            type="button"
            className="icon-button"
            aria-label="返回控制台"
            onClick={onClose}
          >
            <ArrowLeftIcon size={14} />
            <span>返回控制台</span>
          </button>
        )}
      </header>

      <div className="settings-page-body">
        <nav className="settings-page-nav" aria-label="设置分区">
          <div className="settings-nav-group">
            {sections.map((section) => {
              const SectionIcon = section.icon;
              return (
                <button
                  key={section.key}
                  type="button"
                  data-active={section.key === activeEntry.key}
                  aria-current={
                    section.key === activeEntry.key ? "page" : undefined
                  }
                  onClick={() => selectSection(section.key)}
                >
                  <span className="settings-section-icon" aria-hidden="true">
                    <SectionIcon size={16} />
                  </span>
                  <span className="settings-nav-label">{section.label}</span>
                  <ChevronRightGlyph />
                </button>
              );
            })}
          </div>

          <div
            className="settings-nav-actions"
            role="group"
            aria-label="快捷操作"
          >
            <button
              type="button"
              className="settings-direct-action"
              data-tone="primary"
              onClick={() => setShowGatewaySheet(true)}
            >
              <span>检查网关与连接状态</span>
            </button>
            {account !== undefined && (
              <button
                type="button"
                className="settings-direct-action"
                data-tone="danger"
                onClick={() => setShowLogoutSheet(true)}
              >
                <span>退出登录</span>
              </button>
            )}
          </div>
        </nav>

        <div
          key={activeEntry.key}
          className="settings-page-content settings-section-fade"
          role="region"
          aria-label="设置内容"
        >
          {activeEntry.key === "appearance" && <AppearanceSettingsSection />}

          {activeEntry.key === "plugins" && (
            <PluginSettingsSection
              config={config}
              identity={identity}
              devices={devices}
              devicesError={devicesError}
              devicesLoading={devicesLoading}
              onEnsureDevices={handleEnsureDevices}
            />
          )}

          {activeEntry.key === "account" && account !== undefined && (
            <AccountSettingsSection
              account={account}
              onAccountUpdated={onAccountUpdated}
              onLoggedOut={onLoggedOut}
              onAuditMutated={() => setAuditRevision((current) => current + 1)}
            />
          )}

          {activeEntry.key === "audit" && account !== undefined && (
            <AuditSettingsSection revision={auditRevision} />
          )}

          {activeEntry.key === "connection" && (
            <form onSubmit={handleSubmit}>
              <ConnectionSettingsSection
                account={account}
                gatewayBase={gatewayBase}
                userId={userId}
                errorId={connectionError.id}
                hasError={connectionError.hasError}
                onGatewayBaseChange={(value) => {
                  if (error !== undefined) setError(undefined);
                  setGatewayBase(value);
                }}
                onUserIdChange={(value) => {
                  if (error !== undefined) setError(undefined);
                  setUserId(value);
                }}
              />
              <FormFieldError
                id={connectionError.id}
                className="error-text settings-form-error"
                message={error}
              />
            </form>
          )}

          {activeEntry.key === "devices" && (
            <DevicesSettingsSection
              config={config}
              identity={identity}
              devices={devices}
              initialError={devicesError}
              onDevicesChange={handleDevicesChange}
            />
          )}

          {activeEntry.key === "notifications" && (
            <NotificationsSettingsSection
              config={config}
              identity={identity}
              notificationPresentedAt={notificationPresentedAt}
            />
          )}

          {activeEntry.key === "install" && <InstallSettingsSection />}
        </div>
      </div>

      {showGatewaySheet && (
        <GatewayStatusSheet
          config={config}
          onEditConnection={() => selectSection("connection")}
          onClose={() => setShowGatewaySheet(false)}
        />
      )}

      {showLogoutSheet && (
        <LogoutConfirmBottomSheet
          email={account?.user.email}
          onLoggedOut={onLoggedOut}
          onClose={() => setShowLogoutSheet(false)}
        />
      )}
    </div>
  );

  return typeof document === "undefined"
    ? content
    : createPortal(content, document.body);
}
