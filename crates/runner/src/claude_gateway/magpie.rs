use super::*;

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
