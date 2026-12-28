use super::*;

/// Default local loopback endpoint used by Magpie when a provider entry omits `anthropic`.
pub const MAGPIE_LOCAL_FALLBACK_URL: &str = "http://127.0.0.1:3425/v1";

/// Actionable, secret-free hint emitted when local Magpie config exists on disk after
/// built-in Magpie discovery is disabled and no gateway plugin resolved the session.
pub const MAGPIE_MIGRATION_HINT: &str = "Local Magpie configuration detected, but built-in Magpie gateway discovery is disabled. Install the official Magpie gateway plugin to continue routing through Magpie; AgentHub never copies or stores Magpie API keys.";

/// Environment variable that disables built-in Magpie gateway discovery when set
/// to a truthy value (`1`, `true`, `yes`, `on`). Defaults to enabled when unset.
pub const DISABLE_BUILTIN_MAGPIE_DISCOVERY_ENV: &str = "AGENTHUB_DISABLE_BUILTIN_MAGPIE_DISCOVERY";

/// Controls whether built-in `discover_magpie_provider` participates in Claude Desktop fallback.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BuiltinMagpieFallback {
    /// Active during Stage 1 until A1, A3, and P2 merge on `main` and pass parity checks.
    Enabled,
    /// Post-cutover state where built-in Magpie discovery is disabled and a local Magpie
    /// config without an installed gateway plugin surfaces [`MAGPIE_MIGRATION_HINT`].
    Disabled,
}

/// Static, read-only migration notice surfaced when built-in Magpie discovery is
/// explicitly disabled, local Magpie config exists on disk, and no other gateway resolved.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub struct MagpieMigrationNotice {
    pub code: &'static str,
    pub env_var: &'static str,
    pub summary: &'static str,
    pub action: &'static str,
}

pub(crate) const BUILTIN_MAGPIE_MIGRATION_NOTICE: MagpieMigrationNotice = MagpieMigrationNotice {
    code: "builtin_magpie_discovery_disabled",
    env_var: DISABLE_BUILTIN_MAGPIE_DISCOVERY_ENV,
    summary: MAGPIE_MIGRATION_HINT,
    action: "Configure an external gateway plugin or another supported gateway (environment variables, configLibrary, cc-switch, or ~/.claude/settings.json), or unset AGENTHUB_DISABLE_BUILTIN_MAGPIE_DISCOVERY to re-enable built-in fallback.",
};

pub(crate) fn is_disable_toggle_active(raw: Option<&str>) -> bool {
    raw.map(str::trim).is_some_and(|v| {
        v.eq_ignore_ascii_case("1")
            || v.eq_ignore_ascii_case("true")
            || v.eq_ignore_ascii_case("yes")
            || v.eq_ignore_ascii_case("on")
    })
}

/// Returns `true` when built-in Magpie gateway discovery has been explicitly
/// disabled via `AGENTHUB_DISABLE_BUILTIN_MAGPIE_DISCOVERY`. Defaults to `false`
/// (enabled) when unset.
pub fn is_builtin_magpie_discovery_disabled() -> bool {
    let raw = env::var(DISABLE_BUILTIN_MAGPIE_DISCOVERY_ENV).ok();
    is_disable_toggle_active(raw.as_deref())
}

pub(crate) fn current_builtin_magpie_fallback() -> BuiltinMagpieFallback {
    if is_builtin_magpie_discovery_disabled() {
        BuiltinMagpieFallback::Disabled
    } else {
        BuiltinMagpieFallback::Enabled
    }
}

pub(crate) fn magpie_migration_notice_in(
    magpie_fallback: BuiltinMagpieFallback,
    gateway_resolved: bool,
    candidate_paths: &[PathBuf],
) -> Option<MagpieMigrationNotice> {
    (magpie_fallback == BuiltinMagpieFallback::Disabled
        && !gateway_resolved
        && has_local_magpie_config_in(candidate_paths))
    .then_some(BUILTIN_MAGPIE_MIGRATION_NOTICE)
}

/// Returns a static, read-only migration notice when built-in Magpie discovery
/// is disabled, local Magpie configuration exists on disk, and no active gateway
/// resolved. Uses filesystem metadata only and never opens Magpie config files
/// or accesses API keys.
pub fn magpie_migration_notice(gateway_resolved: bool) -> Option<MagpieMigrationNotice> {
    let candidate_paths = magpie_provider_candidate_paths();
    magpie_migration_notice_in(
        current_builtin_magpie_fallback(),
        gateway_resolved,
        &candidate_paths,
    )
}

pub(crate) fn magpie_provider_candidate_paths_for(
    home: Option<&Path>,
    appdata: Option<&Path>,
) -> Vec<PathBuf> {
    let mut candidate_paths = Vec::new();
    if let Some(appdata) = appdata {
        candidate_paths.push(appdata.join("magpie").join("providers.json"));
    }
    if let Some(home) = home {
        candidate_paths.push(home.join(".config").join("magpie").join("providers.json"));
    }
    candidate_paths
}

pub(crate) fn magpie_provider_candidate_paths() -> Vec<PathBuf> {
    #[cfg(windows)]
    let appdata = env::var_os("APPDATA")
        .filter(|v| !v.is_empty())
        .map(PathBuf::from);
    #[cfg(not(windows))]
    let appdata: Option<PathBuf> = None;
    let home = crate::collectors::home_dir();
    magpie_provider_candidate_paths_for(home.as_deref(), appdata.as_deref())
}

/// Checks whether any candidate Magpie `providers.json` path exists as a non-empty regular file
/// using filesystem metadata only, without opening or reading its contents or any API keys.
pub(crate) fn has_local_magpie_config_in(candidate_paths: &[PathBuf]) -> bool {
    candidate_paths
        .iter()
        .any(|path| fs::metadata(path).is_ok_and(|meta| meta.is_file() && meta.len() > 0))
}

/// Discovers active gateway from magpie configuration (`~/.config/magpie/providers.json` or `%APPDATA%/magpie/providers.json`).
pub fn discover_magpie_provider() -> Option<(String, String, Vec<ClaudeGatewayModel>, String)> {
    if is_builtin_magpie_discovery_disabled() {
        return None;
    }
    let candidate_paths = magpie_provider_candidate_paths();
    discover_magpie_provider_in(
        &candidate_paths,
        is_gateway_url_reachable,
        fetch_live_upstream_models,
    )
}

pub(crate) fn discover_magpie_provider_in<R, F>(
    candidate_paths: &[PathBuf],
    is_reachable: R,
    fetch_models: F,
) -> Option<(String, String, Vec<ClaudeGatewayModel>, String)>
where
    R: Fn(&str) -> bool,
    F: Fn(&str, &str) -> Vec<ClaudeGatewayModel>,
{
    for path in candidate_paths {
        let Ok(Some(val)) = crate::collectors::read_bounded_json_de::<Value>(
            path,
            4 * 1024 * 1024,
            "magpie-providers",
        ) else {
            continue;
        };
        let Some(providers) = val.as_array() else {
            continue;
        };
        for p in providers {
            let key = p.get("key").and_then(Value::as_str).unwrap_or("").trim();
            let name = p.get("name").and_then(Value::as_str).unwrap_or("").trim();
            let anthropic_base = p
                .get("anthropic")
                .and_then(Value::as_str)
                .unwrap_or("")
                .trim();

            let (base_url, auth_token) = if !anthropic_base.is_empty() {
                if !is_token_compatible_with_endpoint(anthropic_base, key) {
                    continue;
                }
                (anthropic_base.to_string(), key.to_string())
            } else {
                let local_url = MAGPIE_LOCAL_FALLBACK_URL;
                let token = if key.is_empty() {
                    "magpie"
                } else if is_token_compatible_with_endpoint(local_url, key) {
                    key
                } else {
                    continue;
                };
                (local_url.to_string(), token.to_string())
            };

            if !is_reachable(&base_url) {
                continue;
            }
            let live_models = fetch_models(&base_url, &auth_token);
            let display_name = if name.is_empty() {
                "magpie".to_string()
            } else {
                format!("magpie:{name}")
            };
            return Some((base_url, auth_token, live_models, display_name));
        }
    }
    None
}
