use super::*;

/// Default local loopback endpoint used by Magpie when a provider entry omits `anthropic`.
pub const MAGPIE_LOCAL_FALLBACK_URL: &str = "http://127.0.0.1:3425/v1";

/// Actionable, secret-free hint emitted when local Magpie config exists on disk after
/// built-in Magpie discovery is disabled and no gateway plugin resolved the session.
pub const MAGPIE_MIGRATION_HINT: &str = "Local Magpie configuration detected, but built-in Magpie gateway discovery is disabled. Install the official Magpie gateway plugin to continue routing through Magpie; AgentHub never copies or stores Magpie API keys.";

/// Controls whether built-in `discover_magpie_provider` participates in Claude Desktop fallback.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BuiltinMagpieFallback {
    /// Active during Stage 1 until A1, A3, and P2 merge on `main` and pass parity checks.
    Enabled,
    /// Post-cutover state where built-in Magpie discovery is disabled and a local Magpie
    /// config without an installed gateway plugin surfaces [`MAGPIE_MIGRATION_HINT`].
    Disabled,
}

/// Structured result of Claude gateway discovery, separating the resolved profile from
/// any secret-free migration guidance.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ClaudeGatewayDiscoveryOutcome {
    pub profile: Option<ClaudeGatewayProfile>,
    pub migration_hint: Option<String>,
}

/// Environment variable that disables built-in Magpie gateway discovery when set
/// to a truthy value (`1`, `true`, `yes`, `on`). Defaults to enabled when unset.
pub const DISABLE_BUILTIN_MAGPIE_DISCOVERY_ENV: &str = "AGENTHUB_DISABLE_BUILTIN_MAGPIE_DISCOVERY";

/// Static, read-only migration hint surfaced when built-in Magpie discovery is
/// explicitly disabled and no other gateway resolved.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub struct MagpieMigrationNotice {
    pub code: &'static str,
    pub env_var: &'static str,
    pub summary: &'static str,
    pub action: &'static str,
}

const BUILTIN_MAGPIE_MIGRATION_NOTICE: MagpieMigrationNotice = MagpieMigrationNotice {
    code: "builtin_magpie_discovery_disabled",
    env_var: DISABLE_BUILTIN_MAGPIE_DISCOVERY_ENV,
    summary: "Built-in Magpie gateway discovery is disabled and no active Claude gateway was resolved.",
    action: "Configure an external gateway plugin or another supported gateway (environment variables, configLibrary, cc-switch, or ~/.claude/settings.json), or unset AGENTHUB_DISABLE_BUILTIN_MAGPIE_DISCOVERY to re-enable built-in fallback.",
};

#[cfg(test)]
pub(crate) use crate::TEST_ENV_LOCK as GATEWAY_TEST_ENV_LOCK;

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

pub(crate) fn magpie_migration_notice_for(
    magpie_disabled: bool,
    gateway_resolved: bool,
    gateway_plugin_enabled: bool,
) -> Option<MagpieMigrationNotice> {
    if magpie_disabled && !gateway_resolved && !gateway_plugin_enabled {
        Some(BUILTIN_MAGPIE_MIGRATION_NOTICE)
    } else {
        None
    }
}

/// Returns a static, read-only migration notice when built-in Magpie discovery
/// is disabled and no active gateway or gateway-category plugin resolved. Never
/// opens Magpie config files or accesses API keys.
pub fn magpie_migration_notice(gateway_resolved: bool) -> Option<MagpieMigrationNotice> {
    magpie_migration_notice_for(
        is_builtin_magpie_discovery_disabled(),
        gateway_resolved,
        has_enabled_gateway_plugin(),
    )
}

/// Discovers active Claude gateway configuration for a specific client (`desktop == true` for Claude Desktop,
/// `desktop == false` for Claude Code CLI).
/// For Claude Desktop sessions, if desktop-specific profile discovery yields no viable endpoint,
/// it smoothly falls back to the universal Claude Code gateway before returning None.
pub fn discover_claude_gateway_for_client(desktop: bool) -> Option<ClaudeGatewayProfile> {
    if desktop {
        discover_claude_desktop_gateway().or_else(discover_claude_code_gateway)
    } else {
        discover_claude_code_gateway()
    }
}

/// Discovers active Claude gateway configuration and any secret-free migration guidance
/// for a specific client (`desktop == true` for Claude Desktop, `desktop == false` for Claude Code CLI).
pub fn discover_claude_gateway_outcome_for_client(desktop: bool) -> ClaudeGatewayDiscoveryOutcome {
    ClaudeGatewayDiscoveryOutcome {
        profile: discover_claude_gateway_for_client(desktop),
        migration_hint: None,
    }
}

/// Discovers and applies the active Claude gateway profile to a child CLI command,
/// emitting any secret-free migration hint when present.
pub fn apply_claude_gateway_for_client(
    desktop: bool,
    command: &mut Command,
    model_override: &mut Option<String>,
    session_id: Option<&str>,
) -> Option<ClaudeGatewayProfile> {
    let outcome = discover_claude_gateway_outcome_for_client(desktop);
    apply_claude_gateway_outcome(outcome, command, model_override, session_id)
}

pub(crate) fn apply_claude_gateway_outcome(
    outcome: ClaudeGatewayDiscoveryOutcome,
    command: &mut Command,
    model_override: &mut Option<String>,
    session_id: Option<&str>,
) -> Option<ClaudeGatewayProfile> {
    if let Some(hint) = outcome.migration_hint.as_deref() {
        eprintln!("[Runner] {hint}");
    }
    if let Some(gateway) = outcome.profile {
        gateway.inject_into_command_with_session(command, model_override, session_id);
        return Some(gateway);
    }
    None
}

/// Discovers active gateway configuration for OpenAI Codex CLI (`codex`).
pub fn discover_codex_gateway() -> Option<CodexGatewayProfile> {
    if let (Ok(base_url), Ok(api_key)) = (env::var("OPENAI_BASE_URL"), env::var("OPENAI_API_KEY")) {
        let base_url = base_url.trim().to_string();
        let api_key = api_key.trim().to_string();
        if !base_url.is_empty()
            && is_token_compatible_with_endpoint(&base_url, &api_key)
            && is_gateway_url_reachable(&base_url)
        {
            let cc_codex = discover_cc_switch_provider_for_app("codex");
            let models = cc_codex.map(|c| c.models).unwrap_or_default();
            return Some(CodexGatewayProfile::new(
                base_url,
                api_key,
                "environment",
                models,
            ));
        }
    }

    if let Some(cc) = discover_cc_switch_provider_for_app("codex")
        && let (Some(upstream_url), Some(upstream_token)) =
            (cc.upstream_base_url, cc.upstream_auth_token)
    {
        let upstream_url = upstream_url.trim().to_string();
        let upstream_token = upstream_token.trim().to_string();
        if !upstream_url.is_empty()
            && is_token_compatible_with_endpoint(&upstream_url, &upstream_token)
            && is_gateway_url_reachable(&upstream_url)
        {
            let models = if !cc.upstream_models.is_empty() {
                cc.upstream_models
            } else {
                cc.models
            };
            return Some(CodexGatewayProfile::new(
                upstream_url,
                upstream_token,
                format!("cc-switch:{}", cc.name),
                models,
            ));
        }
    }

    None
}

/// Discovers active gateway configuration for Google Antigravity CLI (`antigravity`).
pub fn discover_antigravity_gateway() -> Option<AntigravityGatewayProfile> {
    let env_url = env::var("GOOGLE_GEMINI_BASE_URL")
        .or_else(|_| env::var("GEMINI_BASE_URL"))
        .or_else(|_| env::var("GOOGLE_BASE_URL"))
        .ok();
    let env_key = env::var("GEMINI_API_KEY")
        .or_else(|_| env::var("GOOGLE_API_KEY"))
        .ok();
    if let (Some(base_url), Some(api_key)) = (env_url, env_key) {
        let base_url = base_url.trim().to_string();
        let api_key = api_key.trim().to_string();
        if !base_url.is_empty()
            && is_token_compatible_with_endpoint(&base_url, &api_key)
            && is_gateway_url_reachable(&base_url)
        {
            let cc = discover_cc_switch_provider_for_app("antigravity")
                .or_else(|| discover_cc_switch_provider_for_app("gemini"));
            let models = cc.map(|c| c.models).unwrap_or_default();
            return Some(AntigravityGatewayProfile::new(
                base_url,
                api_key,
                "environment",
                models,
            ));
        }
    }

    let cc_opt = discover_cc_switch_provider_for_app("antigravity")
        .or_else(|| discover_cc_switch_provider_for_app("gemini"));
    if let Some(cc) = cc_opt
        && let (Some(upstream_url), Some(upstream_token)) =
            (cc.upstream_base_url, cc.upstream_auth_token)
    {
        let upstream_url = upstream_url.trim().to_string();
        let upstream_token = upstream_token.trim().to_string();
        if !upstream_url.is_empty()
            && is_token_compatible_with_endpoint(&upstream_url, &upstream_token)
            && is_gateway_url_reachable(&upstream_url)
        {
            let models = if !cc.upstream_models.is_empty() {
                cc.upstream_models
            } else {
                cc.models
            };
            return Some(AntigravityGatewayProfile::new(
                upstream_url,
                upstream_token,
                format!("cc-switch:{}", cc.name),
                models,
            ));
        }
    }

    None
}

/// Discovers active gateway configuration specifically for Claude Code CLI (`claude`).
///
/// By default, Claude Code uses official OAuth unless explicitly configured via process env,
/// `~/.claude/settings.json`, or an active `cc-switch.db` provider for `app_type = 'claude'`.
/// It never inherits Claude Desktop's `Claude-3p` or `host-creds` profiles.
pub fn discover_claude_code_gateway() -> Option<ClaudeGatewayProfile> {
    #[cfg(not(test))]
    if let Ok(guard) = CLAUDE_CODE_GATEWAY_CACHE.read()
        && let Some((cached_at, ref cached)) = *guard
        && cached_at.elapsed() < Duration::from_secs(10)
    {
        return cached.clone();
    }

    let profile = discover_claude_code_gateway_uncached();

    #[cfg(not(test))]
    if let Ok(mut guard) = CLAUDE_CODE_GATEWAY_CACHE.write() {
        *guard = Some((Instant::now(), profile.clone()));
    }

    profile
}

pub(crate) fn discover_claude_code_gateway_uncached() -> Option<ClaudeGatewayProfile> {
    let env_gateway = discover_environment_gateway();
    let cc_claude = discover_cc_switch_provider_for_app("claude");

    if let Some((base_url, auth_token)) = env_gateway
        && is_gateway_url_reachable(&base_url)
    {
        let mut models = cc_claude
            .as_ref()
            .map(|c| c.models.clone())
            .unwrap_or_default();
        if models.is_empty() {
            models = fetch_live_upstream_models(&base_url, &auth_token);
        }
        return Some(ClaudeGatewayProfile::new(
            base_url,
            auth_token,
            "environment",
            models,
        ));
    }

    if let Some((base_url, auth_token, mut models, source_name)) = discover_claude_settings_env() {
        if is_gateway_url_reachable(&base_url) {
            if let Some(ref cc) = cc_claude
                && cc_switch_manages_live_url(cc, Some(&base_url))
                && !cc.models.is_empty()
            {
                models = cc.models.clone();
            }
            return Some(ClaudeGatewayProfile::new(
                base_url,
                auth_token,
                source_name,
                models,
            ));
        }
    }

    if let Some(cc) = cc_claude
        && let Some(upstream_url) = cc.upstream_base_url
        && let Some(upstream_token) = cc.upstream_auth_token
        && is_token_compatible_with_endpoint(&upstream_url, &upstream_token)
        && is_gateway_url_reachable(&upstream_url)
    {
        let mut models = if !cc.upstream_models.is_empty() {
            cc.upstream_models
        } else {
            cc.models
        };
        if models.is_empty() {
            models = fetch_live_upstream_models(&upstream_url, &upstream_token);
        }
        return Some(ClaudeGatewayProfile::new(
            upstream_url,
            upstream_token,
            format!("cc-switch:{}", cc.name),
            models,
        ));
    }

    None
}

/// A process-level gateway is authoritative only when both the endpoint and its
/// credential are present. A lone inherited `ANTHROPIC_BASE_URL` can belong to
/// another client's proxy while `settings.json` carries the CLI's real token;
/// combining those halves produces an authentication failure.
pub(crate) fn discover_environment_gateway() -> Option<(String, String)> {
    gateway_pair_from_env()
}

/// Reads the current process's gateway variables as a complete pair.
pub fn gateway_pair_from_env() -> Option<(String, String)> {
    let base_url = env::var("ANTHROPIC_BASE_URL").ok();
    let auth_token = env::var("ANTHROPIC_AUTH_TOKEN").ok();
    let api_key = env::var("ANTHROPIC_API_KEY").ok();
    gateway_pair_from_values(
        base_url.as_deref(),
        auth_token.as_deref(),
        api_key.as_deref(),
    )
}

pub(crate) fn gateway_pair_from_values(
    base_url: Option<&str>,
    auth_token: Option<&str>,
    api_key: Option<&str>,
) -> Option<(String, String)> {
    let base_url = base_url.map(str::trim).filter(|v| !v.is_empty())?;
    let auth_token = auth_token
        .map(str::trim)
        .filter(|v| is_token_compatible_with_endpoint(base_url, v))
        .or_else(|| {
            api_key
                .map(str::trim)
                .filter(|v| is_token_compatible_with_endpoint(base_url, v))
        })?;
    Some((base_url.to_string(), auth_token.to_string()))
}

/// Discovers active gateway configuration specifically for Claude Desktop (`claude-desktop`).
pub fn discover_claude_desktop_gateway() -> Option<ClaudeGatewayProfile> {
    #[cfg(not(test))]
    if !is_builtin_magpie_discovery_disabled()
        && let Ok(guard) = CLAUDE_DESKTOP_GATEWAY_CACHE.read()
        && let Some((cached_at, ref cached)) = *guard
        && cached_at.elapsed() < Duration::from_secs(10)
    {
        return cached.clone();
    }

    let profile = discover_claude_desktop_gateway_uncached();

    #[cfg(not(test))]
    if !is_builtin_magpie_discovery_disabled()
        && let Ok(mut guard) = CLAUDE_DESKTOP_GATEWAY_CACHE.write()
    {
        *guard = Some((Instant::now(), profile.clone()));
    }

    profile
}

pub(crate) struct DesktopDiscoveryContext<'a> {
    pub(crate) home_dir: Option<PathBuf>,
    pub(crate) appdata_dir: Option<PathBuf>,
    pub(crate) search_roots: Vec<PathBuf>,
    pub(crate) env_gateway: Option<(String, String)>,
    pub(crate) cc_desktop: Option<CcSwitchActiveProvider>,
    pub(crate) is_reachable: &'a dyn Fn(&str) -> bool,
    pub(crate) fetch_models: &'a dyn Fn(&str, &str) -> Vec<ClaudeGatewayModel>,
}

fn live_appdata_dir() -> Option<PathBuf> {
    #[cfg(windows)]
    {
        env::var_os("APPDATA")
            .filter(|v| !v.is_empty())
            .map(PathBuf::from)
    }
    #[cfg(not(windows))]
    {
        None
    }
}

pub(crate) fn discover_claude_desktop_gateway_uncached() -> Option<ClaudeGatewayProfile> {
    let ctx = DesktopDiscoveryContext {
        home_dir: crate::collectors::home_dir(),
        appdata_dir: live_appdata_dir(),
        search_roots: gateway_search_roots(),
        env_gateway: discover_environment_gateway(),
        cc_desktop: discover_cc_switch_provider_for_app("claude-desktop"),
        is_reachable: &is_gateway_url_reachable,
        fetch_models: &fetch_live_upstream_models,
    };
    discover_claude_desktop_gateway_with(&ctx)
}

pub(crate) fn discover_claude_desktop_gateway_with(
    ctx: &DesktopDiscoveryContext<'_>,
) -> Option<ClaudeGatewayProfile> {
    let cc_desktop = ctx.cc_desktop.as_ref();
    let roots = &ctx.search_roots;

    // 1. Explicit process environment variables take precedence only as a pair.
    if let Some((base_url, auth_token)) = ctx.env_gateway.as_ref()
        && (ctx.is_reachable)(base_url)
    {
        let namespace = ClaudeGatewayProfile::namespace_for_endpoint(base_url, auth_token);
        let mut models = if namespace == GatewayModelNamespace::RouteAlias
            && let Some(cc) = cc_desktop
            && !cc.models.is_empty()
        {
            cc.models.clone()
        } else {
            Vec::new()
        };
        if models.is_empty() && namespace == GatewayModelNamespace::RouteAlias {
            models = discover_config_library_models_in_roots(roots);
        }
        if models.is_empty() {
            models = (ctx.fetch_models)(base_url, auth_token);
        }
        return Some(ClaudeGatewayProfile::new(
            base_url.clone(),
            auth_token.clone(),
            "environment",
            models,
        ));
    }

    // 2. Discover from Claude Desktop's applied configLibrary (`Claude-3p/configLibrary/<appliedId>.json`)
    if let Some((base_url, auth_token, mut models, source_name)) = discover_config_library(roots) {
        let is_ccs_token = auth_token.starts_with("ccs-");
        let is_ccs_target = is_cc_switch_endpoint(&base_url);
        let reachable = (ctx.is_reachable)(&base_url);

        // Internal ccs-* tokens are only valid when communicating directly with a running
        // CC Switch proxy (loopback, Tailnet /claude-desktop, or port 15721). If the endpoint is non-CCS
        // or the proxy is offline, forwarding a ccs-* token causes 401 "Claude Desktop
        // gateway authentication failed". In that case, bypass directly to the live upstream provider.
        let orphan_ccs = is_ccs_token && (!is_ccs_target || !reachable);
        let should_bypass = !reachable || orphan_ccs;

        if should_bypass
            && let Some(cc) = cc_desktop
            && let Some(ref upstream_url) = cc.upstream_base_url
            && let Some(ref upstream_token) = cc.upstream_auth_token
            && is_token_compatible_with_endpoint(upstream_url, upstream_token)
            && (ctx.is_reachable)(upstream_url)
        {
            let mut upstream_models = cc.upstream_models.clone();
            if upstream_models.is_empty() {
                upstream_models = (ctx.fetch_models)(upstream_url, upstream_token);
            }
            let profile = ClaudeGatewayProfile::new(
                upstream_url.clone(),
                upstream_token.clone(),
                format!("cc-switch:upstream:{}", cc.name),
                upstream_models,
            );
            // This branch explicitly bypasses the local route translator. Route
            // aliases are only meaningful when requests actually traverse CCS.
            return Some(profile.with_model_namespace(GatewayModelNamespace::Upstream));
        }

        // Only adopt configLibrary directly if the endpoint is reachable and not an orphaned ccs-* token
        if reachable && !orphan_ccs {
            let namespace = ClaudeGatewayProfile::namespace_for_endpoint(&base_url, &auth_token);
            if models.is_empty() {
                if namespace == GatewayModelNamespace::RouteAlias {
                    if let Some(cc) = cc_desktop {
                        models = cc.models.clone();
                    }
                } else if let Some(cc) = cc_desktop
                    && cc_switch_manages_live_url(cc, Some(&base_url))
                    && !cc.upstream_models.is_empty()
                {
                    models = cc.upstream_models.clone();
                } else {
                    models = (ctx.fetch_models)(&base_url, &auth_token);
                }
            }
            return Some(ClaudeGatewayProfile::new(
                base_url,
                auth_token,
                source_name,
                models,
            ));
        }
    }

    // 3. Discover from unexpired, reachable host-creds-*.json (active local proxy loopback)
    if let Some((proxy_url, proxy_token, source_name)) = discover_host_creds(roots) {
        let namespace = ClaudeGatewayProfile::namespace_for_endpoint(&proxy_url, &proxy_token);
        let mut models = if namespace == GatewayModelNamespace::RouteAlias {
            if let Some(cc) = cc_desktop
                && !cc.models.is_empty()
            {
                cc.models.clone()
            } else {
                discover_config_library_models_in_roots(roots)
            }
        } else if let Some(cc) = cc_desktop
            && !cc.upstream_models.is_empty()
        {
            cc.upstream_models.clone()
        } else {
            (ctx.fetch_models)(&proxy_url, &proxy_token)
        };
        if models.is_empty()
            && let Some(cc) = cc_desktop
            && let Some(ref upstream_url) = cc.upstream_base_url
            && let Some(ref upstream_token) = cc.upstream_auth_token
            && is_token_compatible_with_endpoint(upstream_url, upstream_token)
            && (ctx.is_reachable)(upstream_url)
        {
            models = (ctx.fetch_models)(upstream_url, upstream_token);
        }
        return Some(ClaudeGatewayProfile::new(
            proxy_url,
            proxy_token,
            source_name,
            models,
        ));
    }

    // 4. Fallback directly to cc-switch.db upstream if local proxy is unavailable
    if let Some(cc) = cc_desktop
        && let Some(ref upstream_url) = cc.upstream_base_url
        && let Some(ref upstream_token) = cc.upstream_auth_token
        && is_token_compatible_with_endpoint(upstream_url, upstream_token)
        && (ctx.is_reachable)(upstream_url)
    {
        // Direct upstream connection bypasses CC Switch's local route translator, so prefer
        // upstream target model IDs rather than local route aliases.
        let mut models = cc.upstream_models.clone();
        if models.is_empty() {
            models = (ctx.fetch_models)(upstream_url, upstream_token);
        }
        return Some(
            ClaudeGatewayProfile::new(
                upstream_url.clone(),
                upstream_token.clone(),
                format!("cc-switch:upstream:{}", cc.name),
                models,
            )
            .with_model_namespace(GatewayModelNamespace::Upstream),
        );
    }

    let home = ctx.home_dir.as_deref();
    let magpie_paths = magpie_provider_candidate_paths_for(home, ctx.appdata_dir.as_deref());
    resolve_claude_desktop_fallback_in(
        &magpie_paths,
        home,
        if is_builtin_magpie_discovery_disabled() {
            BuiltinMagpieFallback::Disabled
        } else {
            BuiltinMagpieFallback::Enabled
        },
        has_enabled_gateway_plugin(),
        ctx.is_reachable,
        ctx.fetch_models,
    )
    .profile
}

pub(crate) fn resolve_claude_desktop_fallback_in<R, F>(
    magpie_paths: &[PathBuf],
    home: Option<&Path>,
    magpie_fallback: BuiltinMagpieFallback,
    gateway_plugin_enabled: bool,
    is_reachable: R,
    fetch_models: F,
) -> ClaudeGatewayDiscoveryOutcome
where
    R: Fn(&str) -> bool,
    F: Fn(&str, &str) -> Vec<ClaudeGatewayModel>,
{
    let migration_hint = (magpie_fallback == BuiltinMagpieFallback::Disabled
        && !gateway_plugin_enabled
        && has_local_magpie_config_in(magpie_paths))
    .then(|| MAGPIE_MIGRATION_HINT.to_string());
    let profile = discover_claude_settings_env_in(home, &is_reachable, &fetch_models)
        .or_else(|| match magpie_fallback {
            BuiltinMagpieFallback::Enabled => {
                discover_magpie_provider_in(magpie_paths, &is_reachable, &fetch_models)
            }
            BuiltinMagpieFallback::Disabled => None,
        })
        .map(|(url, token, models, source)| ClaudeGatewayProfile::new(url, token, source, models));
    ClaudeGatewayDiscoveryOutcome {
        profile,
        migration_hint,
    }
}

/// Discovers gateway env vars directly from `~/.claude/settings.json`.
pub fn discover_claude_settings_env() -> Option<(String, String, Vec<ClaudeGatewayModel>, String)> {
    let home = crate::collectors::home_dir();
    discover_claude_settings_env_in(
        home.as_deref(),
        is_gateway_url_reachable,
        fetch_live_upstream_models,
    )
}

pub(crate) fn discover_claude_settings_env_in<R, F>(
    home: Option<&Path>,
    is_reachable: R,
    fetch_models: F,
) -> Option<(String, String, Vec<ClaudeGatewayModel>, String)>
where
    R: Fn(&str) -> bool,
    F: Fn(&str, &str) -> Vec<ClaudeGatewayModel>,
{
    let home = home?;
    let path = home.join(".claude").join("settings.json");
    let val: Value =
        crate::collectors::read_bounded_json_de(&path, 4 * 1024 * 1024, "claude-settings")
            .ok()??;
    let env_obj = val.get("env")?.as_object()?;
    let base_url = env_obj
        .get("ANTHROPIC_BASE_URL")?
        .as_str()?
        .trim()
        .to_string();
    if base_url.is_empty() {
        return None;
    }
    let auth_token = env_obj
        .get("ANTHROPIC_AUTH_TOKEN")
        .or_else(|| env_obj.get("ANTHROPIC_API_KEY"))
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or("")
        .to_string();
    if !is_token_compatible_with_endpoint(&base_url, &auth_token) || !is_reachable(&base_url) {
        return None;
    }
    let live_models = fetch_models(&base_url, &auth_token);
    Some((
        base_url,
        auth_token,
        live_models,
        "claude-settings".to_string(),
    ))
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
