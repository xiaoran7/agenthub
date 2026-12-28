use std::collections::HashMap;
use std::fs;
use std::path::Path;
use std::sync::atomic::{AtomicUsize, Ordering};

use super::*;

fn write_magpie_providers(root: &Path, json: &str) -> PathBuf {
    let dir = root.join(".config").join("magpie");
    fs::create_dir_all(&dir).expect("create magpie config dir");
    let path = dir.join("providers.json");
    fs::write(&path, json).expect("write providers.json");
    path
}

fn write_claude_settings(home: &Path, json: &str) -> PathBuf {
    let dir = home.join(".claude");
    fs::create_dir_all(&dir).expect("create .claude dir");
    let path = dir.join("settings.json");
    fs::write(&path, json).expect("write settings.json");
    path
}

fn sample_models(primary: &str) -> Vec<ClaudeGatewayModel> {
    vec![ClaudeGatewayModel {
        name: primary.to_string(),
        label: None,
        supports_1m: true,
    }]
}

#[test]
fn parity_fixture_custom_anthropic_base_url_and_source_naming() {
    let tmp = tempfile::tempdir().expect("tempdir");
    let fixture_key = "sk-fixture-custom-only";
    let providers_path = write_magpie_providers(
        tmp.path(),
        &format!(
            r#"[
                {{"name":"CleartextPublic","anthropic":"http://api.example.com/v1","key":"{fixture_key}"}},
                {{"name":"SealedEntry","anthropic":"https://relay.example.com/v1","key":"__sealed__:v1:opaque"}},
                {{"name":"PrimaryRelay","anthropic":"https://relay.example.com/v1","key":"{fixture_key}"}}
            ]"#
        ),
    );

    let fetch_calls = AtomicUsize::new(0);
    let outcome = resolve_claude_desktop_fallback_in(
        &[providers_path],
        Some(tmp.path()),
        BuiltinMagpieFallback::Enabled,
        false,
        |url| url == "https://relay.example.com/v1",
        |url, token| {
            fetch_calls.fetch_add(1, Ordering::SeqCst);
            assert_eq!(url, "https://relay.example.com/v1");
            assert_eq!(token, fixture_key);
            sample_models("claude-sonnet-5")
        },
    );

    assert_eq!(fetch_calls.load(Ordering::SeqCst), 1);
    assert_eq!(outcome.migration_hint, None);
    let profile = outcome.profile.expect("expected custom Magpie profile");
    assert_eq!(profile.base_url, "https://relay.example.com/v1");
    assert_eq!(profile.auth_token, fixture_key);
    assert_eq!(profile.source, "magpie:PrimaryRelay");
    assert_eq!(profile.model_namespace, GatewayModelNamespace::Upstream);
    assert_eq!(profile.models.len(), 1);
    assert_eq!(profile.models[0].name, "claude-sonnet-5");

    // Unnamed provider falls back to source "magpie".
    let unnamed_dir = tempfile::tempdir().expect("tempdir");
    let unnamed_path = write_magpie_providers(
        unnamed_dir.path(),
        r#"[{"anthropic":"https://unnamed.example.com/v1","key":"sk-fixture-unnamed"}]"#,
    );
    let unnamed = discover_magpie_provider_in(
        &[unnamed_path],
        |url| url == "https://unnamed.example.com/v1",
        |_, _| sample_models("claude-opus-5"),
    )
    .expect("expected unnamed Magpie provider");
    assert_eq!(unnamed.0, "https://unnamed.example.com/v1");
    assert_eq!(unnamed.3, "magpie");
}

#[test]
fn parity_fixture_local_3425_fallback_default_and_explicit_tokens() {
    let tmp = tempfile::tempdir().expect("tempdir");
    let empty_key_path = write_magpie_providers(
        tmp.path(),
        r#"[{"name":"LocalDefault","anthropic":"","key":""}]"#,
    );

    let outcome = resolve_claude_desktop_fallback_in(
        &[empty_key_path],
        Some(tmp.path()),
        BuiltinMagpieFallback::Enabled,
        false,
        |url| url == MAGPIE_LOCAL_FALLBACK_URL,
        |url, token| {
            assert_eq!(url, "http://127.0.0.1:3425/v1");
            assert_eq!(token, "magpie");
            sample_models("claude-sonnet-5")
        },
    );

    assert_eq!(outcome.migration_hint, None);
    let profile = outcome.profile.expect("expected local 3425 profile");
    assert_eq!(profile.base_url, "http://127.0.0.1:3425/v1");
    assert_eq!(profile.auth_token, "magpie");
    assert_eq!(profile.source, "magpie:LocalDefault");
    assert_eq!(profile.models[0].name, "claude-sonnet-5");

    // Explicit key with omitted `anthropic` passes through to local 3425 endpoint,
    // while unusable placeholders are skipped.
    let explicit_dir = tempfile::tempdir().expect("tempdir");
    let explicit_path = write_magpie_providers(
        explicit_dir.path(),
        r#"[
            {"name":"Placeholder","key":"PROXY_MANAGED"},
            {"name":"CcsMismatch","key":"ccs-local-only"},
            {"name":"LocalKeyed","key":"sk-fixture-local"}
        ]"#,
    );
    let found = discover_magpie_provider_in(
        &[explicit_path],
        |url| url == MAGPIE_LOCAL_FALLBACK_URL,
        |url, token| {
            assert_eq!(url, MAGPIE_LOCAL_FALLBACK_URL);
            assert_eq!(token, "sk-fixture-local");
            sample_models("claude-opus-5")
        },
    )
    .expect("expected keyed local 3425 provider");
    assert_eq!(found.0, "http://127.0.0.1:3425/v1");
    assert_eq!(found.1, "sk-fixture-local");
    assert_eq!(found.3, "magpie:LocalKeyed");
}

#[test]
fn parity_fixture_unreachable_endpoints_skip_and_fall_through() {
    let tmp = tempfile::tempdir().expect("tempdir");
    let providers_path = write_magpie_providers(
        tmp.path(),
        r#"[
            {"name":"OfflineCustom","anthropic":"https://offline.example.com/v1","key":"sk-fixture-offline"},
            {"name":"OnlineFallback","key":"sk-fixture-online"}
        ]"#,
    );

    // Unreachable custom endpoint skips to the next reachable local entry.
    let skipped = discover_magpie_provider_in(
        std::slice::from_ref(&providers_path),
        |url| url == MAGPIE_LOCAL_FALLBACK_URL,
        |_, _| sample_models("claude-sonnet-5"),
    )
    .expect("expected second reachable Magpie entry");
    assert_eq!(skipped.0, MAGPIE_LOCAL_FALLBACK_URL);
    assert_eq!(skipped.3, "magpie:OnlineFallback");

    // When all Magpie endpoints are unreachable and no claude-settings exist,
    // discovery returns None (preserving native Claude session fallback).
    let fetch_calls = AtomicUsize::new(0);
    let native_outcome = resolve_claude_desktop_fallback_in(
        std::slice::from_ref(&providers_path),
        Some(tmp.path()),
        BuiltinMagpieFallback::Enabled,
        false,
        |_| false,
        |_, _| {
            fetch_calls.fetch_add(1, Ordering::SeqCst);
            sample_models("unused")
        },
    );
    assert_eq!(fetch_calls.load(Ordering::SeqCst), 0);
    assert_eq!(native_outcome.profile, None);
    assert_eq!(native_outcome.migration_hint, None);

    // When Magpie endpoints are unreachable but `~/.claude/settings.json` is reachable,
    // non-Magpie `claude-settings` discovery still succeeds.
    write_claude_settings(
        tmp.path(),
        r#"{"env":{"ANTHROPIC_BASE_URL":"https://settings.example.com/v1","ANTHROPIC_AUTH_TOKEN":"sk-fixture-settings"}}"#,
    );
    let settings_outcome = resolve_claude_desktop_fallback_in(
        &[providers_path],
        Some(tmp.path()),
        BuiltinMagpieFallback::Enabled,
        false,
        |url| url == "https://settings.example.com/v1",
        |url, token| {
            assert_eq!(url, "https://settings.example.com/v1");
            assert_eq!(token, "sk-fixture-settings");
            sample_models("claude-sonnet-5")
        },
    );
    let profile = settings_outcome
        .profile
        .expect("expected claude-settings fallback profile");
    assert_eq!(profile.base_url, "https://settings.example.com/v1");
    assert_eq!(profile.source, "claude-settings");
    assert_eq!(settings_outcome.migration_hint, None);
}

#[test]
fn parity_fixture_missing_plugin_state_emits_secret_free_migration_hint() {
    let tmp = tempfile::tempdir().expect("tempdir");
    let secret_key = "sk-fixture-never-copy-or-log-9f3a";
    let providers_path = write_magpie_providers(
        tmp.path(),
        &format!(
            r#"[{{"name":"WorkMagpie","anthropic":"https://magpie.example.com/v1","key":"{secret_key}"}}]"#
        ),
    );

    let fetch_calls = AtomicUsize::new(0);
    let outcome = resolve_claude_desktop_fallback_in(
        std::slice::from_ref(&providers_path),
        Some(tmp.path()),
        BuiltinMagpieFallback::Disabled,
        false,
        |_| true,
        |_, _| {
            fetch_calls.fetch_add(1, Ordering::SeqCst);
            sample_models("should-not-fetch")
        },
    );

    assert_eq!(fetch_calls.load(Ordering::SeqCst), 0);
    assert_eq!(outcome.profile, None);
    let hint = outcome
        .migration_hint
        .as_deref()
        .expect("expected migration hint when Magpie config exists and fallback is disabled");
    assert_eq!(hint, MAGPIE_MIGRATION_HINT);
    assert!(hint.contains("ANTHROPIC_BASE_URL"));
    assert!(hint.contains("ANTHROPIC_AUTH_TOKEN"));
    assert!(hint.contains("~/.claude/settings.json"));
    assert!(hint.contains("cc-switch"));
    assert!(hint.contains("read-only"));
    assert!(hint.contains("never copies, logs, or stores Magpie API keys"));
    assert!(
        !hint.contains("to continue routing through Magpie"),
        "migration hint must not claim the P2 plugin routes Claude CLI traffic"
    );
    assert!(
        !hint.contains(secret_key),
        "migration hint must never contain Magpie API keys"
    );

    // Verify no extra files were created or keys persisted in the isolated fixture tree.
    let magpie_entries: Vec<_> = fs::read_dir(tmp.path().join(".config").join("magpie"))
        .expect("read magpie dir")
        .collect::<Result<Vec<_>, _>>()
        .expect("collect magpie dir entries");
    assert_eq!(magpie_entries.len(), 1);
    assert_eq!(magpie_entries[0].path(), providers_path);

    // Non-Magpie `claude-settings` discovery still succeeds when built-in Magpie is disabled.
    write_claude_settings(
        tmp.path(),
        r#"{"env":{"ANTHROPIC_BASE_URL":"https://settings.example.com/v1","ANTHROPIC_API_KEY":"sk-fixture-settings-api"}}"#,
    );
    let with_settings = resolve_claude_desktop_fallback_in(
        &[providers_path],
        Some(tmp.path()),
        BuiltinMagpieFallback::Disabled,
        false,
        |url| url == "https://settings.example.com/v1",
        |_, _| sample_models("claude-sonnet-5"),
    );
    let profile = with_settings
        .profile
        .expect("non-Magpie claude-settings must remain active after cutover");
    assert_eq!(profile.base_url, "https://settings.example.com/v1");
    assert_eq!(profile.auth_token, "sk-fixture-settings-api");
    assert_eq!(profile.source, "claude-settings");
    assert_eq!(
        with_settings.migration_hint, None,
        "migration hint must be suppressed when claude-settings resolves"
    );

    // Without Magpie config on disk (absent, 0-byte file, or directory), no migration hint is emitted.
    let empty_dir = tempfile::tempdir().expect("tempdir");
    let absent_paths = magpie_provider_candidate_paths_for(Some(empty_dir.path()), None);
    let native_outcome = resolve_claude_desktop_fallback_in(
        &absent_paths,
        Some(empty_dir.path()),
        BuiltinMagpieFallback::Disabled,
        false,
        |_| true,
        |_, _| sample_models("unused"),
    );
    assert_eq!(native_outcome.profile, None);
    assert_eq!(native_outcome.migration_hint, None);

    let empty_file_path = write_magpie_providers(empty_dir.path(), "");
    assert!(!has_local_magpie_config_in(&[empty_file_path]));
    assert!(!has_local_magpie_config_in(&[empty_dir
        .path()
        .to_path_buf()]));

    // On Unix, verify metadata-only detection works even when file contents cannot be opened/read.
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let unreadable_dir = tempfile::tempdir().expect("tempdir");
        let unreadable_path = write_magpie_providers(
            unreadable_dir.path(),
            r#"[{"name":"Secret","key":"sk-unreadable-never-opened"}]"#,
        );
        fs::set_permissions(&unreadable_path, fs::Permissions::from_mode(0o000))
            .expect("chmod 000");
        let detected = has_local_magpie_config_in(std::slice::from_ref(&unreadable_path));
        fs::set_permissions(&unreadable_path, fs::Permissions::from_mode(0o644))
            .expect("restore permissions");
        assert!(
            detected,
            "metadata-only check should detect non-empty providers.json without opening it"
        );
    }
}

#[test]
fn apply_claude_gateway_outcome_preserves_native_and_injects_discovered_profile() {
    // Native / missing-plugin outcome leaves child command env untouched.
    let mut native_cmd = Command::new("claude");
    let mut native_model = Some("claude-sonnet-5".to_string());
    let applied_native = apply_claude_gateway_outcome(
        ClaudeGatewayDiscoveryOutcome {
            profile: None,
            migration_hint: None,
        },
        &mut native_cmd,
        &mut native_model,
        Some("claude_session_1"),
    );
    assert!(applied_native.is_none());
    assert_eq!(native_model.as_deref(), Some("claude-sonnet-5"));
    assert_eq!(native_cmd.get_envs().count(), 0);

    // Discovered profile injects ANTHROPIC_BASE_URL and ANTHROPIC_AUTH_TOKEN as a pair.
    let mut gateway_cmd = Command::new("claude");
    let mut gateway_model = Some("claude-sonnet-5".to_string());
    let profile = ClaudeGatewayProfile::new(
        MAGPIE_LOCAL_FALLBACK_URL,
        "magpie",
        "magpie:LocalDefault",
        sample_models("claude-sonnet-5"),
    );
    let applied = apply_claude_gateway_outcome(
        ClaudeGatewayDiscoveryOutcome {
            profile: Some(profile),
            migration_hint: None,
        },
        &mut gateway_cmd,
        &mut gateway_model,
        Some("claude_session_1"),
    );
    assert!(applied.is_some());
    let envs: HashMap<String, String> = gateway_cmd
        .get_envs()
        .filter_map(|(k, v)| {
            v.map(|val| {
                (
                    k.to_string_lossy().into_owned(),
                    val.to_string_lossy().into_owned(),
                )
            })
        })
        .collect();
    assert_eq!(
        envs.get("ANTHROPIC_BASE_URL").map(String::as_str),
        Some(MAGPIE_LOCAL_FALLBACK_URL)
    );
    assert_eq!(
        envs.get("ANTHROPIC_AUTH_TOKEN").map(String::as_str),
        Some("magpie")
    );
}

#[test]
fn magpie_candidate_paths_order_appdata_before_home_config() {
    let tmp = tempfile::tempdir().expect("tempdir");
    let appdata = tmp.path().join("appdata");
    let home = tmp.path().join("home");
    let paths = magpie_provider_candidate_paths_for(Some(&home), Some(&appdata));
    assert_eq!(
        paths,
        vec![
            appdata.join("magpie").join("providers.json"),
            home.join(".config").join("magpie").join("providers.json"),
        ]
    );
}

#[test]
fn discover_claude_gateway_outcome_propagates_and_suppresses_migration_hint() {
    use std::ffi::OsString;

    struct Guard(&'static str, Option<OsString>);
    impl Guard {
        fn set(key: &'static str, val: Option<&str>) -> Self {
            let prev = env::var_os(key);
            unsafe {
                match val {
                    Some(v) => env::set_var(key, v),
                    None => env::remove_var(key),
                }
            }
            Self(key, prev)
        }
    }
    impl Drop for Guard {
        fn drop(&mut self) {
            unsafe {
                match self.1.take() {
                    Some(v) => env::set_var(self.0, v),
                    None => env::remove_var(self.0),
                }
            }
        }
    }

    let _env_lock = GATEWAY_TEST_ENV_LOCK
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    let dir = tempfile::tempdir().expect("tempdir");
    let home_str = dir.path().to_string_lossy().to_string();
    let providers_path = write_magpie_providers(
        dir.path(),
        r#"[{"name":"SecretMagpie","anthropic":"https://magpie.example.com/v1","key":"sk-magpie-never-read"}]"#,
    );

    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&providers_path, fs::Permissions::from_mode(0o000)).expect("chmod 000");
    }

    let _g_home = Guard::set("HOME", Some(&home_str));
    let _g_userprofile = Guard::set("USERPROFILE", Some(&home_str));
    let _g_appdata = Guard::set("APPDATA", Some(&home_str));
    let _g_localappdata = Guard::set("LOCALAPPDATA", Some(&home_str));
    let _g_disable = Guard::set(DISABLE_BUILTIN_MAGPIE_DISCOVERY_ENV, None);
    let _g_url = Guard::set("ANTHROPIC_BASE_URL", None);
    let _g_tok = Guard::set("ANTHROPIC_AUTH_TOKEN", None);
    let _g_key = Guard::set("ANTHROPIC_API_KEY", None);

    // 1. Default-off Desktop discovery with local providers.json and no other gateway
    //    returns no profile and propagates the secret-free migration hint without reading the file.
    let desktop_outcome = discover_claude_gateway_outcome_for_client(true);
    assert_eq!(desktop_outcome.profile, None);
    assert_eq!(
        desktop_outcome.migration_hint.as_deref(),
        Some(MAGPIE_MIGRATION_HINT)
    );

    // 2. Claude Code CLI discovery does not emit the Desktop Magpie hint.
    let cli_outcome = discover_claude_gateway_outcome_for_client(false);
    assert_eq!(cli_outcome.profile, None);
    assert_eq!(cli_outcome.migration_hint, None);

    // 3. When another gateway resolves (e.g. Desktop context tier 1), migration_hint is suppressed.
    let always_reachable = |_: &str| true;
    let no_models = |_: &str, _: &str| Vec::new();
    let ctx = DesktopDiscoveryContext {
        home_dir: Some(dir.path().to_path_buf()),
        appdata_dir: None,
        search_roots: Vec::new(),
        env_gateway: Some((
            "https://other.example.com/v1".to_string(),
            "sk-other-live-token".to_string(),
        )),
        cc_desktop: None,
        is_reachable: &always_reachable,
        fetch_models: &no_models,
    };
    let resolved = discover_claude_desktop_gateway_outcome_with(&ctx);
    assert!(resolved.profile.is_some());
    assert_eq!(resolved.migration_hint, None);

    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&providers_path, fs::Permissions::from_mode(0o644))
            .expect("restore permissions");
    }
}

#[test]
fn desktop_outcome_for_client_propagates_hint_and_clears_on_claude_code_fallback() {
    let code_profile = ClaudeGatewayProfile::new(
        "https://code-fallback.example/v1",
        "sk-code-fallback",
        "cc-switch:ClaudeCode",
        sample_models("claude-sonnet-5"),
    );

    // 1. Desktop unresolved with Magpie migration hint and no Claude Code fallback -> preserves hint.
    let unresolved = discover_claude_gateway_outcome_for_client_with(
        true,
        || ClaudeGatewayDiscoveryOutcome {
            profile: None,
            migration_hint: Some(MAGPIE_MIGRATION_HINT.to_string()),
        },
        || None,
    );
    assert_eq!(unresolved.profile, None);
    assert_eq!(
        unresolved.migration_hint.as_deref(),
        Some(MAGPIE_MIGRATION_HINT)
    );

    // 2. Desktop unresolved with hint, but Claude Code fallback succeeds -> clears hint.
    let code_fallback = discover_claude_gateway_outcome_for_client_with(
        true,
        || ClaudeGatewayDiscoveryOutcome {
            profile: None,
            migration_hint: Some(MAGPIE_MIGRATION_HINT.to_string()),
        },
        || Some(code_profile.clone()),
    );
    assert_eq!(code_fallback.profile, Some(code_profile.clone()));
    assert_eq!(code_fallback.migration_hint, None);

    // 3. Desktop resolved directly -> returns desktop outcome without invoking Claude Code fallback.
    let code_calls = AtomicUsize::new(0);
    let desktop_profile = ClaudeGatewayProfile::new(
        "https://desktop.example/v1",
        "sk-desktop",
        "configLibrary:Main",
        sample_models("claude-opus-5"),
    );
    let desktop_hit = discover_claude_gateway_outcome_for_client_with(
        true,
        || ClaudeGatewayDiscoveryOutcome {
            profile: Some(desktop_profile.clone()),
            migration_hint: None,
        },
        || {
            code_calls.fetch_add(1, Ordering::SeqCst);
            Some(code_profile.clone())
        },
    );
    assert_eq!(code_calls.load(Ordering::SeqCst), 0);
    assert_eq!(desktop_hit.profile, Some(desktop_profile));
    assert_eq!(desktop_hit.migration_hint, None);

    // 4. Non-desktop client skips desktop discovery and never emits a Magpie hint.
    let desktop_calls = AtomicUsize::new(0);
    let cli_outcome = discover_claude_gateway_outcome_for_client_with(
        false,
        || {
            desktop_calls.fetch_add(1, Ordering::SeqCst);
            ClaudeGatewayDiscoveryOutcome {
                profile: None,
                migration_hint: Some(MAGPIE_MIGRATION_HINT.to_string()),
            }
        },
        || Some(code_profile.clone()),
    );
    assert_eq!(desktop_calls.load(Ordering::SeqCst), 0);
    assert_eq!(cli_outcome.profile, Some(code_profile));
    assert_eq!(cli_outcome.migration_hint, None);
}

#[test]
fn enabled_gateway_plugin_suppresses_magpie_migration_hint_even_with_local_config() {
    let tmp = tempfile::tempdir().expect("tempdir");
    let providers_path = write_magpie_providers(
        tmp.path(),
        r#"[{"name":"WorkMagpie","anthropic":"https://magpie.example.com/v1","key":"sk-fixture-secret"}]"#,
    );

    let fetch_calls = AtomicUsize::new(0);
    let outcome = resolve_claude_desktop_fallback_in(
        std::slice::from_ref(&providers_path),
        Some(tmp.path()),
        BuiltinMagpieFallback::Disabled,
        true,
        |_| true,
        |_, _| {
            fetch_calls.fetch_add(1, Ordering::SeqCst);
            sample_models("should-not-fetch")
        },
    );

    assert_eq!(fetch_calls.load(Ordering::SeqCst), 0);
    assert_eq!(outcome.profile, None);
    assert_eq!(
        outcome.migration_hint, None,
        "enabled gateway plugin must suppress MAGPIE_MIGRATION_HINT"
    );
}
