import type { AccountView } from "../../lib/account";
import type { PanelConfig } from "../../lib/config";
import { saveConfig } from "../../lib/config";
import type {
  DiscoveryCandidate,
  RemoteRequest,
  RemoteRunner,
  RemoteSession,
} from "@xiaoran7/agenthub-remote-core/fold";
import {
  getDeviceLabel,
  type AttentionEntry,
  type DeviceGroup,
} from "../../lib/session-tree";
import { LazyModalShell } from "./LazyModalShell";
import { RemoteCommandPalette } from "./RemoteCommandPalette";
import { RemoteFolderBrowserModal } from "./RemoteFolderBrowserModal";
import { RemoteInAppToast } from "./RemoteInAppToast";
import type { SettingsSectionKey } from "../settings-constants";
import type { useRemoteLaunch } from "./useRemoteLaunch";

const loadSettingsPage = () =>
  import("../SettingsPage").then((m) => ({ default: m.SettingsPage }));
const loadRunnerInsightsPanel = () =>
  import("./RunnerInsightsPanel").then((m) => ({
    default: m.RunnerInsightsPanel,
  }));

export interface RemoteConsoleModalsProps {
  paletteOpen: boolean;
  setPaletteOpen: (open: boolean) => void;
  allDeviceGroups: readonly DeviceGroup[];
  attention: readonly AttentionEntry[];
  sessions: readonly RemoteSession[];
  discovered: ReadonlyMap<string, DiscoveryCandidate>;
  selected: string;
  session?: RemoteSession | undefined;
  isMobile: boolean;
  sidebarCollapsed: boolean;
  showDeviceLabel: boolean;
  activeRunnerId: string;
  onSelectActiveSession: (sessionKey: string, runnerId?: string) => void;
  onResumeCandidate: (
    runnerId: string,
    workspaceId: string,
    providerSessionId: string,
  ) => void;
  onToggleSidebar: () => void;
  onOpenFindInSession?: (() => void) | undefined;

  launchState: ReturnType<typeof useRemoteLaunch>;
  runner: string;
  runners: RemoteRunner[];
  selectedLaunchRunner?: RemoteRunner | undefined;

  folderBrowserOpen: boolean;
  setFolderBrowserOpen: (open: boolean) => void;
  requestWithIdentity: RemoteRequest;
  onAuthorizedWorkspace: (
    runnerId: string,
    workspaceId: string,
    label?: string,
  ) => void;

  insightsOpen: boolean;
  setInsightsOpen: (open: boolean) => void;
  insightsRunnerId?: string | undefined;
  setInsightsRunnerId: (id: string | undefined) => void;

  settingsOpen: boolean;
  settingsSection?: SettingsSectionKey | undefined;
  onOpenSettings: (section?: SettingsSectionKey) => void;
  onCloseSettings: () => void;
  account?: AccountView | null | undefined;
  panelConfig?: PanelConfig | undefined;
  setPanelConfig: (next: PanelConfig) => void;
  notificationPresentedAt?: number | undefined;
  onAccountUpdated?: ((next: AccountView) => void) | undefined;
  onLoggedOut?: (() => void) | undefined;
  onRefresh: () => void;
}

export function RemoteConsoleModals({
  paletteOpen,
  setPaletteOpen,
  allDeviceGroups,
  attention,
  sessions,
  discovered,
  selected,
  session,
  isMobile,
  sidebarCollapsed,
  showDeviceLabel,
  activeRunnerId,
  onSelectActiveSession,
  onResumeCandidate,
  onToggleSidebar,
  onOpenFindInSession,
  launchState,
  runner,
  runners,
  selectedLaunchRunner,
  folderBrowserOpen,
  setFolderBrowserOpen,
  requestWithIdentity,
  onAuthorizedWorkspace,
  insightsOpen,
  setInsightsOpen,
  insightsRunnerId,
  setInsightsRunnerId,
  settingsOpen,
  settingsSection,
  onOpenSettings,
  onCloseSettings,
  account,
  panelConfig,
  setPanelConfig,
  notificationPresentedAt,
  onAccountUpdated,
  onLoggedOut,
  onRefresh,
}: RemoteConsoleModalsProps) {
  return (
    <>
      <RemoteInAppToast
        attention={attention}
        sessions={sessions}
        discovered={discovered}
        runners={runners}
        selected={selected}
        onJumpSession={onSelectActiveSession}
      />

      <RemoteCommandPalette
        open={paletteOpen}
        allDeviceGroups={allDeviceGroups}
        attention={attention}
        selectedSessionKey={selected}
        isMobile={isMobile}
        sidebarCollapsed={sidebarCollapsed}
        showDeviceLabel={showDeviceLabel}
        onClose={() => setPaletteOpen(false)}
        onSelectActiveSession={onSelectActiveSession}
        onResumeCandidate={onResumeCandidate}
        onAction={(actionId) => {
          if (actionId === "find_in_session") {
            onOpenFindInSession?.();
          } else if (actionId === "new_session") {
            launchState.openLaunchModal(session?.binding.workspace_path);
          } else if (actionId === "open_insights") {
            setInsightsRunnerId(activeRunnerId || "all");
            setInsightsOpen(true);
          } else if (actionId === "open_settings") {
            onOpenSettings();
          } else if (actionId === "toggle_sidebar") {
            onToggleSidebar();
          }
        }}
      />

      <RemoteFolderBrowserModal
        open={folderBrowserOpen && !selected && Boolean(runner)}
        runnerId={runner}
        runnerLabel={
          selectedLaunchRunner
            ? getDeviceLabel(
                selectedLaunchRunner.runner_id,
                selectedLaunchRunner.hello,
              )
            : runner
        }
        requestWithIdentity={requestWithIdentity}
        onClose={() => setFolderBrowserOpen(false)}
        onAuthorized={({ workspaceId, label }) => {
          onAuthorizedWorkspace(runner, workspaceId, label);
          launchState.setWorkspace(workspaceId);
          launchState.setNativeId("");
          setFolderBrowserOpen(false);
          onRefresh();
        }}
      />

      {insightsOpen && (
        <LazyModalShell
          title="电脑用量与能力洞察"
          loader={loadRunnerInsightsPanel}
          onClose={() => setInsightsOpen(false)}
          render={(RunnerInsightsPanel) => (
            <RunnerInsightsPanel
              open={insightsOpen}
              initialRunnerId={insightsRunnerId}
              runners={runners}
              requestWithIdentity={requestWithIdentity}
              panelConfig={panelConfig}
              identity={
                account?.user
                  ? { userId: account.user.user_id }
                  : { userId: "" }
              }
              onClose={() => setInsightsOpen(false)}
            />
          )}
        />
      )}

      {settingsOpen && panelConfig !== undefined && (
        <LazyModalShell
          title="设置"
          loader={loadSettingsPage}
          onClose={onCloseSettings}
          render={(SettingsPage) => (
            <SettingsPage
              account={account ?? undefined}
              config={panelConfig}
              initialSection={settingsSection}
              notificationPresentedAt={notificationPresentedAt}
              onAccountUpdated={onAccountUpdated}
              onClose={onCloseSettings}
              onLoggedOut={() => {
                onCloseSettings();
                onLoggedOut?.();
              }}
              onSave={(next) => {
                saveConfig(window.localStorage, next);
                setPanelConfig(next);
                onCloseSettings();
                onRefresh();
              }}
              onWorkspaceChanged={onRefresh}
            />
          )}
        />
      )}
    </>
  );
}
