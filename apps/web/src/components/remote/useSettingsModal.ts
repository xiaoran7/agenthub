import { useCallback, useEffect, useState } from "react";
import { loadConfig, type PanelConfig } from "../../lib/config";
import {
  SETTINGS_SECTIONS,
  type SettingsSectionKey,
} from "../settings-constants";

const VALID_SETTINGS_SECTIONS = new Set<string>(
  SETTINGS_SECTIONS.map((section) => section.key),
);

export function parseSettingsSectionParam(
  search: string,
): SettingsSectionKey | undefined {
  if (!search) return undefined;
  const raw = new URLSearchParams(search).get("settings")?.trim().toLowerCase();
  if (!raw || !VALID_SETTINGS_SECTIONS.has(raw)) return undefined;
  return raw as SettingsSectionKey;
}

function clearSettingsQueryParam(): void {
  if (typeof window === "undefined") return;
  try {
    const url = new URL(window.location.href);
    if (!url.searchParams.has("settings")) return;
    url.searchParams.delete("settings");
    const nextSearch = url.searchParams.toString();
    const nextUrl = `${url.pathname}${nextSearch ? `?${nextSearch}` : ""}${url.hash}`;
    window.history.replaceState(window.history.state, "", nextUrl);
  } catch {
    // ignore history errors in restricted contexts
  }
}

export function useSettingsModal(config?: PanelConfig | undefined) {
  const [initialDeepLink] = useState<SettingsSectionKey | undefined>(() =>
    typeof window === "undefined"
      ? undefined
      : parseSettingsSectionParam(window.location.search),
  );
  const [settingsOpen, setSettingsOpenState] = useState<boolean>(
    () => initialDeepLink !== undefined,
  );
  const [settingsSection, setSettingsSection] = useState<
    SettingsSectionKey | undefined
  >(() => initialDeepLink);
  const [panelConfig, setPanelConfig] = useState<PanelConfig | undefined>(
    config,
  );

  useEffect(() => {
    setPanelConfig(
      config !== undefined ? config : loadConfig(window.localStorage),
    );
  }, [config]);

  const openSettings = useCallback((section?: SettingsSectionKey) => {
    setSettingsSection(section);
    setSettingsOpenState(true);
  }, []);

  const closeSettings = useCallback(() => {
    setSettingsOpenState(false);
    setSettingsSection(undefined);
    clearSettingsQueryParam();
  }, []);

  const setSettingsOpen = useCallback(
    (open: boolean) => {
      if (open) {
        openSettings();
      } else {
        closeSettings();
      }
    },
    [openSettings, closeSettings],
  );

  return {
    settingsOpen,
    settingsSection,
    openSettings,
    closeSettings,
    setSettingsOpen,
    panelConfig,
    setPanelConfig,
  };
}
