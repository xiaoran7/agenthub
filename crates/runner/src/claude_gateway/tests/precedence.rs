use super::*;

fn write_claude_settings(home: &Path, content: &str) {
    let dir = home.join(".claude");
    fs::create_dir_all(&dir).unwrap();
    fs::write(dir.join("settings.json"), content).unwrap();
}

fn write_magpie_providers(base: &Path, under_config: bool, content: &str) {
    let dir = if under_config {
        base.join(".config").join("magpie")
    } else {
        base.join("magpie")
    };
    fs::create_dir_all(&dir).unwrap();
    fs::write(dir.join("providers.json"), content).unwrap();
}

#[test]
fn desktop_discovery_prefers_explicit_claude_settings_over_magpie() {
    let dir = tempfile::tempdir().unwrap();
    let home = dir.path().join("home");
    let appdata = dir.path().join("appdata");

    write_claude_settings(
        &home,
        r#"{"env":{"ANTHROPIC_BASE_URL":"https://settings.example/v1","ANTHROPIC_AUTH_TOKEN":"sk-settings-key"}}"#,
    );
    let magpie_json =
        r#"[{"name":"HomeMagpie","anthropic":"https://magpie.example/v1","key":"sk-magpie-key"}]"#;
    write_magpie_providers(&home, true, magpie_json);
    write_magpie_providers(
        &appdata,
        false,
        r#"[{"name":"AppDataMagpie","anthropic":"https://appdata.example/v1","key":"sk-appdata-key"}]"#,
    );

    let always_reachable = |_: &str| true;
    let no_models = |_: &str, _: &str| Vec::new();
    let ctx = DesktopDiscoveryContext {
        home_dir: Some(home.clone()),
        appdata_dir: Some(appdata),
        search_roots: Vec::new(),
        env_gateway: None,
        cc_desktop: None,
        is_reachable: &always_reachable,
        fetch_models: &no_models,
    };

    let profile = discover_claude_desktop_gateway_with(&ctx).unwrap();
    assert_eq!(profile.source, "claude-settings");
    assert_eq!(profile.base_url, "https://settings.example/v1");
    assert_eq!(profile.auth_token, "sk-settings-key");

    // Read-only guarantee: Magpie config remains untouched.
    let on_disk = fs::read_to_string(home.join(".config/magpie/providers.json")).unwrap();
    assert_eq!(on_disk, magpie_json);
}

#[test]
fn desktop_discovery_falls_back_to_magpie_when_claude_settings_unusable_or_unreachable() {
    use std::ffi::OsString;

    struct ToggleGuard(Option<OsString>);
    impl ToggleGuard {
        fn set(val: Option<&str>) -> Self {
            let prev = env::var_os(DISABLE_BUILTIN_MAGPIE_DISCOVERY_ENV);
            unsafe {
                match val {
                    Some(v) => env::set_var(DISABLE_BUILTIN_MAGPIE_DISCOVERY_ENV, v),
                    None => env::remove_var(DISABLE_BUILTIN_MAGPIE_DISCOVERY_ENV),
                }
            }
            Self(prev)
        }
    }
    impl Drop for ToggleGuard {
        fn drop(&mut self) {
            unsafe {
                match self.0.take() {
                    Some(v) => env::set_var(DISABLE_BUILTIN_MAGPIE_DISCOVERY_ENV, v),
                    None => env::remove_var(DISABLE_BUILTIN_MAGPIE_DISCOVERY_ENV),
                }
            }
        }
    }

    let _env_lock = GATEWAY_TEST_ENV_LOCK
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    let dir = tempfile::tempdir().unwrap();
    let home = dir.path().join("home");
    let appdata = dir.path().join("appdata");
    let no_models = |_: &str, _: &str| Vec::new();

    write_magpie_providers(
        &home,
        true,
        r#"[{"name":"HomeMagpie","anthropic":"https://magpie.example/v1","key":"sk-magpie-key"}]"#,
    );

    // 0. By default (unset), unreachable ~/.claude/settings.json does NOT fall back to Magpie
    //    and surfaces the secret-free migration hint.
    write_claude_settings(
        &home,
        r#"{"env":{"ANTHROPIC_BASE_URL":"https://settings.example/v1","ANTHROPIC_AUTH_TOKEN":"sk-settings-key"}}"#,
    );
    let only_magpie_reachable = |url: &str| url == "https://magpie.example/v1";
    let ctx = DesktopDiscoveryContext {
        home_dir: Some(home.clone()),
        appdata_dir: None,
        search_roots: Vec::new(),
        env_gateway: None,
        cc_desktop: None,
        is_reachable: &only_magpie_reachable,
        fetch_models: &no_models,
    };
    {
        let _default_off = ToggleGuard::set(None);
        let outcome = discover_claude_desktop_gateway_outcome_with(&ctx);
        assert_eq!(outcome.profile, None);
        assert_eq!(
            outcome.migration_hint.as_deref(),
            Some(MAGPIE_MIGRATION_HINT)
        );
    }

    // 1. With explicit legacy opt-in, unreachable ~/.claude/settings.json falls back to Magpie.
    let _legacy_opt_in = ToggleGuard::set(Some("0"));
    let profile = discover_claude_desktop_gateway_with(&ctx).unwrap();
    assert_eq!(profile.source, "magpie:HomeMagpie");
    assert_eq!(profile.base_url, "https://magpie.example/v1");
    assert_eq!(profile.auth_token, "sk-magpie-key");

    let always_reachable = |_: &str| true;
    let base_ctx = |appdata_dir: Option<PathBuf>| DesktopDiscoveryContext {
        home_dir: Some(home.clone()),
        appdata_dir,
        search_roots: Vec::new(),
        env_gateway: None,
        cc_desktop: None,
        is_reachable: &always_reachable,
        fetch_models: &no_models,
    };

    // 2. Empty ANTHROPIC_BASE_URL falls back to Magpie.
    write_claude_settings(
        &home,
        r#"{"env":{"ANTHROPIC_BASE_URL":"   ","ANTHROPIC_AUTH_TOKEN":"sk-settings-key"}}"#,
    );
    let profile = discover_claude_desktop_gateway_with(&base_ctx(None)).unwrap();
    assert_eq!(profile.source, "magpie:HomeMagpie");

    // 3. Incompatible token (placeholder or ccs-* on non-CCS URL) falls back to Magpie.
    write_claude_settings(
        &home,
        r#"{"env":{"ANTHROPIC_BASE_URL":"https://settings.example/v1","ANTHROPIC_AUTH_TOKEN":"ccs-wrong-target"}}"#,
    );
    let profile = discover_claude_desktop_gateway_with(&base_ctx(None)).unwrap();
    assert_eq!(profile.source, "magpie:HomeMagpie");

    // 4. Malformed JSON in settings.json falls back to Magpie cleanly.
    write_claude_settings(&home, "{not-valid-json");
    let profile = discover_claude_desktop_gateway_with(&base_ctx(None)).unwrap();
    assert_eq!(profile.source, "magpie:HomeMagpie");

    // 5. Absent settings.json falls back to Magpie, with APPDATA checked before ~/.config.
    fs::remove_file(home.join(".claude/settings.json")).unwrap();
    write_magpie_providers(
        &appdata,
        false,
        r#"[{"name":"WinMagpie","anthropic":"https://appdata.example/v1","key":"sk-appdata-key"}]"#,
    );
    let profile = discover_claude_desktop_gateway_with(&base_ctx(Some(appdata))).unwrap();
    assert_eq!(profile.source, "magpie:WinMagpie");
    assert_eq!(profile.base_url, "https://appdata.example/v1");
    assert_eq!(profile.auth_token, "sk-appdata-key");
}

#[test]
fn desktop_discovery_higher_tiers_override_claude_settings_and_magpie() {
    let dir = tempfile::tempdir().unwrap();
    let home = dir.path().join("home");
    let root = dir.path().join("desktop-root");
    fs::create_dir_all(&root).unwrap();

    write_claude_settings(
        &home,
        r#"{"env":{"ANTHROPIC_BASE_URL":"https://settings.example/v1","ANTHROPIC_AUTH_TOKEN":"sk-settings-key"}}"#,
    );
    write_magpie_providers(
        &home,
        true,
        r#"[{"name":"HomeMagpie","anthropic":"https://magpie.example/v1","key":"sk-magpie-key"}]"#,
    );

    let always_reachable = |_: &str| true;
    let no_models = |_: &str, _: &str| Vec::new();

    let cc_desktop = CcSwitchActiveProvider {
        id: "cc-1".into(),
        name: "CPA".into(),
        app_type: "claude-desktop".into(),
        upstream_base_url: Some("https://cpa.example/v1".into()),
        upstream_auth_token: Some("sk-cpa-key".into()),
        models: Vec::new(),
        upstream_models: Vec::new(),
        is_routed: false,
        proxy_takeover: false,
    };

    // Tier 4 (cc-switch.db upstream) overrides settings.json and Magpie.
    let ctx_tier4 = DesktopDiscoveryContext {
        home_dir: Some(home.clone()),
        appdata_dir: None,
        search_roots: vec![root.clone()],
        env_gateway: None,
        cc_desktop: Some(cc_desktop.clone()),
        is_reachable: &always_reachable,
        fetch_models: &no_models,
    };
    let tier4 = discover_claude_desktop_gateway_with(&ctx_tier4).unwrap();
    assert_eq!(tier4.source, "cc-switch:upstream:CPA");
    assert_eq!(tier4.base_url, "https://cpa.example/v1");

    // Tier 3 (host-creds-*.json) overrides Tier 4, settings.json, and Magpie.
    let future_ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_millis() as u64
        + 3_600_000;
    fs::write(
        root.join("host-creds-1.json"),
        format!(
            r#"{{"expiresAt":{future_ms},"env":{{"ANTHROPIC_BASE_URL":"https://host-creds.example/v1","ANTHROPIC_AUTH_TOKEN":"sk-host-creds"}}}}"#
        ),
    )
    .unwrap();
    let tier3 = discover_claude_desktop_gateway_with(&ctx_tier4).unwrap();
    assert_eq!(tier3.source, "host-creds:host-creds-1.json");
    assert_eq!(tier3.base_url, "https://host-creds.example/v1");

    // Tier 2 (configLibrary) overrides Tier 3, Tier 4, settings.json, and Magpie.
    let cfg_dir = root.join("configLibrary");
    fs::create_dir_all(&cfg_dir).unwrap();
    fs::write(cfg_dir.join("_meta.json"), r#"{"appliedId":"prof-1"}"#).unwrap();
    fs::write(
        cfg_dir.join("prof-1.json"),
        r#"{"inferenceGatewayBaseUrl":"https://cfg-lib.example/v1","inferenceGatewayApiKey":"sk-cfg-lib"}"#,
    )
    .unwrap();
    let tier2 = discover_claude_desktop_gateway_with(&ctx_tier4).unwrap();
    assert_eq!(tier2.source, "configLibrary:prof-1");
    assert_eq!(tier2.base_url, "https://cfg-lib.example/v1");

    // Tier 1 (explicit env pair) overrides all lower tiers.
    let ctx_tier1 = DesktopDiscoveryContext {
        home_dir: Some(home),
        appdata_dir: None,
        search_roots: vec![root],
        env_gateway: Some((
            "https://env-override.example/v1".into(),
            "sk-env-override".into(),
        )),
        cc_desktop: Some(cc_desktop),
        is_reachable: &always_reachable,
        fetch_models: &no_models,
    };
    let tier1 = discover_claude_desktop_gateway_with(&ctx_tier1).unwrap();
    assert_eq!(tier1.source, "environment");
    assert_eq!(tier1.base_url, "https://env-override.example/v1");
}
