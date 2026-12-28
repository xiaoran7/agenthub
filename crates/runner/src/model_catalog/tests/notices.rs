use super::*;

#[test]
fn magpie_migration_notice_reports_once_when_disabled_and_unresolved() {
    use std::ffi::OsString;
    use std::sync::atomic::AtomicBool;

    struct Guard(&'static str, Option<OsString>);
    impl Guard {
        fn set(key: &'static str, val: Option<&str>) -> Self {
            let prev = std::env::var_os(key);
            unsafe {
                match val {
                    Some(v) => std::env::set_var(key, v),
                    None => std::env::remove_var(key),
                }
            }
            Self(key, prev)
        }
    }
    impl Drop for Guard {
        fn drop(&mut self) {
            unsafe {
                match self.1.take() {
                    Some(v) => std::env::set_var(self.0, v),
                    None => std::env::remove_var(self.0),
                }
            }
        }
    }

    let _env_lock = crate::claude_gateway::GATEWAY_TEST_ENV_LOCK
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    let dir = tempfile::tempdir().unwrap();
    let home_str = dir.path().to_string_lossy().to_string();
    let magpie_dir = dir.path().join(".config").join("magpie");
    fs::create_dir_all(&magpie_dir).unwrap();
    fs::write(
        magpie_dir.join("providers.json"),
        r#"[{"name":"SecretMagpie","anthropic":"https://1.1.1.1/v1","key":"sk-super-secret-magpie-key"}]"#,
    )
    .unwrap();

    let _g_home = Guard::set("HOME", Some(&home_str));
    let _g_userprofile = Guard::set("USERPROFILE", Some(&home_str));
    let _g_appdata = Guard::set("APPDATA", Some(&home_str));
    let _g_localappdata = Guard::set("LOCALAPPDATA", Some(&home_str));
    let _g_anth_url = Guard::set("ANTHROPIC_BASE_URL", None);
    let _g_anth_tok = Guard::set("ANTHROPIC_AUTH_TOKEN", None);
    let _g_anth_key = Guard::set("ANTHROPIC_API_KEY", None);
    let _g_openai_url = Guard::set("OPENAI_BASE_URL", None);
    let _g_openai_key = Guard::set("OPENAI_API_KEY", None);
    let _g_gemini_url = Guard::set("GOOGLE_GEMINI_BASE_URL", None);
    let _g_gemini_url2 = Guard::set("GEMINI_BASE_URL", None);
    let _g_gemini_url3 = Guard::set("GOOGLE_BASE_URL", None);
    let _g_gemini_key = Guard::set("GEMINI_API_KEY", None);
    let _g_google_key = Guard::set("GOOGLE_API_KEY", None);

    let logged = AtomicBool::new(false);
    {
        let _g_toggle = Guard::set(
            crate::claude_gateway::DISABLE_BUILTIN_MAGPIE_DISCOVERY_ENV,
            None,
        );
        assert!(discovery::take_magpie_migration_notice_once(&logged, false, false).is_none());
    }

    {
        let _g_toggle = Guard::set(
            crate::claude_gateway::DISABLE_BUILTIN_MAGPIE_DISCOVERY_ENV,
            Some("1"),
        );
        // Resolved gateway or enabled gateway plugin must not emit or latch the notice.
        assert!(discovery::take_magpie_migration_notice_once(&logged, true, false).is_none());
        assert!(discovery::take_magpie_migration_notice_once(&logged, false, true).is_none());
        // Unresolved fallback emits the static notice once, then suppresses duplicates.
        let notice = discovery::take_magpie_migration_notice_once(&logged, false, false)
            .expect("first unresolved call should emit migration notice");
        assert_eq!(notice.code, "builtin_magpie_discovery_disabled");
        let serialized = serde_json::to_string(&notice).unwrap();
        assert!(!serialized.contains("sk-super-secret-magpie-key"));
        assert!(discovery::take_magpie_migration_notice_once(&logged, false, false).is_none());

        // End-to-end discover_active_upstream returns None when only Magpie exists and gate is active.
        assert!(discover_active_upstream().is_none());
    }
}

#[test]
fn gateway_plugin_suppresses_discover_active_upstream_migration_notice() {
    use std::ffi::OsString;
    use std::sync::atomic::AtomicBool;

    struct Guard(&'static str, Option<OsString>);
    impl Guard {
        fn set(key: &'static str, val: Option<&str>) -> Self {
            let prev = std::env::var_os(key);
            unsafe {
                match val {
                    Some(v) => std::env::set_var(key, v),
                    None => std::env::remove_var(key),
                }
            }
            Self(key, prev)
        }
    }
    impl Drop for Guard {
        fn drop(&mut self) {
            unsafe {
                match self.1.take() {
                    Some(v) => std::env::set_var(self.0, v),
                    None => std::env::remove_var(self.0),
                }
            }
        }
    }

    let _env_lock = crate::claude_gateway::GATEWAY_TEST_ENV_LOCK
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    let _g_toggle = Guard::set(
        crate::claude_gateway::DISABLE_BUILTIN_MAGPIE_DISCOVERY_ENV,
        Some("1"),
    );

    let logged = AtomicBool::new(false);
    // When an enabled gateway plugin is active, notice is suppressed and not latched.
    let (upstream, notice) = discovery::discover_active_upstream_with_notice(
        || None,
        || None,
        || None,
        || None,
        || None,
        || true,
        &logged,
    );
    assert!(upstream.is_none());
    assert!(notice.is_none());

    // Without an enabled gateway plugin, notice is emitted once and then suppressed.
    let (upstream, notice) = discovery::discover_active_upstream_with_notice(
        || None,
        || None,
        || None,
        || None,
        || None,
        || false,
        &logged,
    );
    assert!(upstream.is_none());
    assert_eq!(
        notice.map(|n| n.code),
        Some("builtin_magpie_discovery_disabled")
    );

    let (_, repeat_notice) = discovery::discover_active_upstream_with_notice(
        || None,
        || None,
        || None,
        || None,
        || None,
        || false,
        &logged,
    );
    assert!(repeat_notice.is_none());
}

#[test]
fn merge_plugin_catalog_models_partitions_gateway_vs_standalone_with_dedup() {
    let mut out = vec![(
        "claude_code".to_string(),
        vec![json!({
            "id": "claude-sonnet-4-5",
            "name": "claude-sonnet-4-5",
            "display_name": "Built-in Sonnet",
            "upstream_provider": "claude-settings",
        })],
    )];

    let plugin_models = vec![
        (
            "magpie".to_string(),
            vec![
                json!({
                    "id": "CLAUDE-SONNET-4-5",
                    "name": "CLAUDE-SONNET-4-5",
                    "display_name": "Duplicate Case Sonnet",
                }),
                json!({
                    "id": "claude-opus-4-6",
                    "display_name": "Claude Opus 4.6",
                }),
            ],
        ),
        (
            "osmat".to_string(),
            vec![json!({
                "id": "osmat-default",
                "name": "osmat-default",
                "display_name": "Osmat Default",
                "upstream_provider": "osmat",
            })],
        ),
        (
            "lint-tool".to_string(),
            vec![json!({
                "id": "lint-fast",
                "name": "lint-fast",
                "display_name": "Lint Fast",
                "upstream_provider": "lint-tool",
            })],
        ),
    ];
    let gateway_ids: HashSet<String> = ["magpie".to_string()].into_iter().collect();

    static_catalogs::merge_plugin_catalog_models(&mut out, plugin_models, &gateway_ids);

    // Gateway plugin is omitted from top-level standalone keys.
    assert!(!out.iter().any(|(k, _)| k == "magpie"));

    // Non-gateway agent and tool plugins stay under their own top-level plugin_id keys.
    assert!(out.iter().any(|(k, _)| k == "osmat"));
    assert!(out.iter().any(|(k, _)| k == "lint-tool"));

    // claude_code preserves existing built-in entry precedence and appends deduped gateway model.
    let claude_code = out
        .iter()
        .find(|(k, _)| k == "claude_code")
        .map(|(_, v)| v)
        .expect("claude_code catalog");
    assert_eq!(claude_code.len(), 2);
    assert_eq!(claude_code[0]["id"], "claude-sonnet-4-5");
    assert_eq!(claude_code[0]["upstream_provider"], "claude-settings");
    assert_eq!(claude_code[1]["id"], "claude-opus-4-6");
    assert_eq!(claude_code[1]["name"], "claude-opus-4-6");
    assert_eq!(claude_code[1]["display_name"], "Claude Opus 4.6");
    assert_eq!(claude_code[1]["upstream_provider"], "magpie");

    // claude_desktop is populated with all normalized gateway plugin models.
    let claude_desktop = out
        .iter()
        .find(|(k, _)| k == "claude_desktop")
        .map(|(_, v)| v)
        .expect("claude_desktop catalog");
    let desktop_ids: Vec<&str> = claude_desktop
        .iter()
        .filter_map(|m| m.get("id").and_then(Value::as_str))
        .collect();
    assert_eq!(desktop_ids, vec!["CLAUDE-SONNET-4-5", "claude-opus-4-6"]);
    assert_eq!(claude_desktop[0]["upstream_provider"], "magpie");
}

#[test]
fn agent_model_catalogs_with_plugins_preserves_settings_precedence_and_merges_gateway() {
    use std::ffi::OsString;

    struct Guard(&'static str, Option<OsString>);
    impl Guard {
        fn set(key: &'static str, val: Option<&str>) -> Self {
            let prev = std::env::var_os(key);
            unsafe {
                match val {
                    Some(v) => std::env::set_var(key, v),
                    None => std::env::remove_var(key),
                }
            }
            Self(key, prev)
        }
    }
    impl Drop for Guard {
        fn drop(&mut self) {
            unsafe {
                match self.1.take() {
                    Some(v) => std::env::set_var(self.0, v),
                    None => std::env::remove_var(self.0),
                }
            }
        }
    }

    let _env_lock = crate::claude_gateway::GATEWAY_TEST_ENV_LOCK
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    let dir = tempfile::tempdir().unwrap();
    let home_str = dir.path().to_string_lossy().to_string();
    let claude_dir = dir.path().join(".claude");
    fs::create_dir_all(&claude_dir).unwrap();
    fs::write(
        claude_dir.join("settings.json"),
        r#"{"model":"claude-sonnet-4-5"}"#,
    )
    .unwrap();

    let _g_home = Guard::set("HOME", Some(&home_str));
    let _g_userprofile = Guard::set("USERPROFILE", Some(&home_str));
    let _g_appdata = Guard::set("APPDATA", Some(&home_str));
    let _g_localappdata = Guard::set("LOCALAPPDATA", Some(&home_str));
    let _g_toggle = Guard::set(
        crate::claude_gateway::DISABLE_BUILTIN_MAGPIE_DISCOVERY_ENV,
        Some("1"),
    );
    let _g_anth_url = Guard::set("ANTHROPIC_BASE_URL", None);
    let _g_anth_tok = Guard::set("ANTHROPIC_AUTH_TOKEN", None);
    let _g_anth_key = Guard::set("ANTHROPIC_API_KEY", None);

    let plugin_models = vec![
        (
            "magpie".to_string(),
            vec![
                json!({
                    "id": "claude-sonnet-4-5",
                    "name": "claude-sonnet-4-5",
                    "display_name": "Magpie Sonnet",
                    "upstream_provider": "magpie",
                }),
                json!({
                    "id": "claude-haiku-4-5",
                    "name": "claude-haiku-4-5",
                    "display_name": "Magpie Haiku",
                    "upstream_provider": "magpie",
                }),
            ],
        ),
        (
            "agent-plugin".to_string(),
            vec![json!({
                "id": "custom-agent-model",
                "name": "custom-agent-model",
                "display_name": "Custom Agent Model",
                "upstream_provider": "agent-plugin",
            })],
        ),
    ];
    let gateway_ids: HashSet<String> = ["magpie".to_string()].into_iter().collect();

    let catalogs = static_catalogs::agent_model_catalogs_with_plugins(plugin_models, &gateway_ids);

    assert!(!catalogs.iter().any(|(k, _)| k == "magpie"));
    assert!(catalogs.iter().any(|(k, _)| k == "agent-plugin"));

    let claude_code = catalogs
        .iter()
        .find(|(k, _)| k == "claude_code")
        .map(|(_, v)| v)
        .expect("claude_code catalog");
    let cc_ids: Vec<&str> = claude_code
        .iter()
        .filter_map(|m| m.get("id").and_then(Value::as_str))
        .collect();
    assert_eq!(cc_ids, vec!["claude-sonnet-4-5", "claude-haiku-4-5"]);
    assert_eq!(claude_code[0]["upstream_provider"], "claude-settings");
    assert_eq!(claude_code[1]["upstream_provider"], "magpie");

    let claude_desktop = catalogs
        .iter()
        .find(|(k, _)| k == "claude_desktop")
        .map(|(_, v)| v)
        .expect("claude_desktop catalog");
    let cd_ids: Vec<&str> = claude_desktop
        .iter()
        .filter_map(|m| m.get("id").and_then(Value::as_str))
        .collect();
    assert_eq!(cd_ids, vec!["claude-sonnet-4-5", "claude-haiku-4-5"]);
}
