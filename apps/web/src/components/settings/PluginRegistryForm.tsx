import type { FormEvent } from "react";
import type { FormFieldAriaProps } from "../FormFieldError";
import { OFFLINE_ACTION_TOOLTIP } from "./plugin-lifecycle-helpers";
import {
  OFFICIAL_PLUGIN_REGISTRY_URL,
  type PluginRegistryTrust,
} from "./plugin-catalog-model";

export interface PluginRegistryFormProps {
  registryInput: string;
  onRegistryInputChange: (next: string) => void;
  onSubmit: () => void;
  busy: boolean;
  isSaving: boolean;
  isOffline: boolean;
  registryTrust: PluginRegistryTrust;
  inputAriaProps: FormFieldAriaProps;
}

export function PluginRegistryForm({
  registryInput,
  onRegistryInputChange,
  onSubmit,
  busy,
  isSaving,
  isOffline,
  registryTrust,
  inputAriaProps,
}: PluginRegistryFormProps) {
  return (
    <>
      <form
        className="settings-toggle"
        style={{ gap: 8, flexWrap: "wrap", alignItems: "center" }}
        onSubmit={(event: FormEvent<HTMLFormElement>) => {
          event.preventDefault();
          if (busy || isOffline) return;
          onSubmit();
        }}
      >
        <input
          value={registryInput}
          onChange={(e) => onRegistryInputChange(e.target.value)}
          placeholder={OFFICIAL_PLUGIN_REGISTRY_URL}
          aria-label="插件仓库地址"
          disabled={isOffline}
          readOnly={isSaving}
          title={isOffline ? OFFLINE_ACTION_TOOLTIP : undefined}
          style={{ flex: 1, minWidth: 220 }}
          {...inputAriaProps}
        />
        <button
          type="submit"
          className="secondary"
          disabled={busy || isOffline}
          title={isOffline ? OFFLINE_ACTION_TOOLTIP : undefined}
        >
          {isSaving ? "保存中…" : "保存仓库"}
        </button>
      </form>
      <div
        className={`settings-plugin-registry-trust ${registryTrust.kind}`}
        role={registryTrust.kind === "custom" ? "status" : undefined}
      >
        <span className={`settings-plugin-trust-badge ${registryTrust.kind}`}>
          {registryTrust.host
            ? `${registryTrust.label} · ${registryTrust.host}`
            : registryTrust.label}
        </span>
        <span className="settings-plugin-registry-detail">
          {registryTrust.detail}
        </span>
      </div>
    </>
  );
}
