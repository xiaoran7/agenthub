import { ContractError } from "./contract-error.js";

export const AGENT_TYPE_PATTERN = /^[a-z][a-z0-9_-]{1,63}$/u;

export function isValidAgentType(value: unknown): value is string {
  return typeof value === "string" && AGENT_TYPE_PATTERN.test(value);
}

export function expectAgentType(value: unknown, field: string): string {
  if (!isValidAgentType(value)) {
    throw new ContractError(
      "invalid_field",
      `${field} must be a lowercase agent identifier`,
    );
  }
  return value;
}

export const PLUGIN_CATEGORIES = ["agent", "gateway", "tool"] as const;

export type PluginCategory = (typeof PLUGIN_CATEGORIES)[number];

const PLUGIN_CATEGORY_SET: ReadonlySet<string> = new Set(PLUGIN_CATEGORIES);

export function isValidPluginCategory(value: unknown): value is PluginCategory {
  return typeof value === "string" && PLUGIN_CATEGORY_SET.has(value);
}

export const PLUGIN_CAPABILITY_KEYS = [
  "discover",
  "launch",
  "resume",
  "models",
  "history",
  "approvals",
] as const;

export type PluginCapabilityKey = (typeof PLUGIN_CAPABILITY_KEYS)[number];

const PLUGIN_CAPABILITY_KEY_SET: ReadonlySet<string> = new Set(
  PLUGIN_CAPABILITY_KEYS,
);

export function isValidPluginCapabilityKey(
  value: unknown,
): value is PluginCapabilityKey {
  return typeof value === "string" && PLUGIN_CAPABILITY_KEY_SET.has(value);
}

export interface PluginCapabilities {
  discover: boolean;
  launch: boolean;
  resume: boolean;
  models: boolean;
  history: boolean;
  approvals: boolean;
}

export function validatePluginCapabilities(input: unknown): string[] {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return ["capabilities must be a JSON object"];
  }
  const errors: string[] = [];
  for (const [key, value] of Object.entries(input as Record<string, unknown>)) {
    if (!PLUGIN_CAPABILITY_KEY_SET.has(key)) {
      errors.push(`capabilities contains unknown key "${key}"`);
    } else if (typeof value !== "boolean") {
      errors.push(`capabilities.${key} must be a boolean`);
    }
  }
  return errors;
}

export function isValidPluginCapabilities(
  input: unknown,
): input is Partial<PluginCapabilities> {
  return validatePluginCapabilities(input).length === 0;
}

export type PluginRuntimeStatus =
  | "not_installed"
  | "idle"
  | "ready"
  | "running"
  | "downloading"
  | "error"
  | "disabled";

export interface AgentPlugin {
  id: string;
  name: string;
  displayName?: string;
  category: PluginCategory;
  description: string;
  version: string;
  installedVersion?: string;
  installed?: boolean;
  enabled: boolean;
  runtimeStatus: PluginRuntimeStatus;
  error?: string | undefined;
  sessionPrefix?: string;
  sessionPrefixes?: string[];
  aliases?: string[];
  icon?: string;
  capabilities?: PluginCapabilities;
  available?: boolean;
  binaryPath?: string;
  sourceUrl?: string;
  minRunnerVersion?: string;
  author?: string;
  license?: string;
  homepage?: string;
  updatedAt: string;
  runner?: string;
}

export type PluginCommandAction =
  | "list"
  | "catalog"
  | "refresh_catalog"
  | "install"
  | "uninstall"
  | "toggle"
  | "enable"
  | "disable"
  | "set_registry";

export interface PluginActionRequest {
  action: PluginCommandAction;
  plugin_id?: string;
  enabled?: boolean;
  source_url?: string;
  registry_url?: string;
}

export interface PluginStatePayload {
  type: "plugin_state";
  request_id?: string;
  runner?: string;
  registry_url?: string;
  plugins: AgentPlugin[];
  ok?: boolean;
  error?: string;
}

export interface RemotePluginsResponse {
  plugins: AgentPlugin[];
  runners: Array<{
    runner: string;
    registry_url?: string;
    updated_at: string;
    plugins: AgentPlugin[];
  }>;
}
