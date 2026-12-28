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
        // Explicit legacy opt-in suppresses the disabled migration notice.
        let _g_toggle = Guard::set(
            crate::claude_gateway::DISABLE_BUILTIN_MAGPIE_DISCOVERY_ENV,
            Some("0"),
        );
        assert!(discovery::take_magpie_migration_notice_once(&logged, false).is_none());
    }

    {
        // Default (unset): built-in Magpie discovery is disabled.
        let _g_toggle = Guard::set(
            crate::claude_gateway::DISABLE_BUILTIN_MAGPIE_DISCOVERY_ENV,
            None,
        );
        // Resolved gateway must not emit or latch the notice.
        assert!(discovery::take_magpie_migration_notice_once(&logged, true).is_none());
        // Unresolved fallback emits the static notice once, then suppresses duplicates.
        let notice = discovery::take_magpie_migration_notice_once(&logged, false)
            .expect("first unresolved call should emit migration notice");
        assert_eq!(notice.code, "builtin_magpie_discovery_disabled");
        let serialized = serde_json::to_string(&notice).unwrap();
        assert!(serialized.contains("ANTHROPIC_BASE_URL"));
        assert!(serialized.contains("~/.claude/settings.json"));
        assert!(serialized.contains("cc-switch"));
        assert!(serialized.contains("read-only"));
        assert!(serialized.contains("never copies, logs, or stores Magpie API keys"));
        assert!(!serialized.contains("sk-super-secret-magpie-key"));
        assert!(discovery::take_magpie_migration_notice_once(&logged, false).is_none());

        // End-to-end discover_active_upstream returns None when only Magpie exists by default.
        assert!(discover_active_upstream().is_none());
    }
}

#[test]
fn magpie_migration_notice_skips_missing_config_and_uses_metadata_only() {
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
    let _g_openai_url = Guard::set("OPENAI_BASE_URL", None);
    let _g_openai_key = Guard::set("OPENAI_API_KEY", None);
    let _g_gemini_url = Guard::set("GOOGLE_GEMINI_BASE_URL", None);
    let _g_gemini_url2 = Guard::set("GEMINI_BASE_URL", None);
    let _g_gemini_url3 = Guard::set("GOOGLE_BASE_URL", None);
    let _g_gemini_key = Guard::set("GEMINI_API_KEY", None);
    let _g_google_key = Guard::set("GOOGLE_API_KEY", None);

    let logged = AtomicBool::new(false);
    // Absent providers.json must not emit or latch a migration notice.
    assert!(discovery::take_magpie_migration_notice_once(&logged, false).is_none());

    // Empty (0-byte) providers.json must not emit or latch a migration notice.
    let magpie_dir = dir.path().join(".config").join("magpie");
    fs::create_dir_all(&magpie_dir).unwrap();
    let providers_path = magpie_dir.join("providers.json");
    fs::write(&providers_path, "").unwrap();
    assert!(discovery::take_magpie_migration_notice_once(&logged, false).is_none());

    // Non-empty providers.json (even when unreadable on Unix) emits the unified secret-free notice
    // via metadata-only check without opening the file.
    let secret_key = "sk-catalog-unreadable-secret-9e2a";
    fs::write(
        &providers_path,
        format!(
            r#"[{{"name":"SecretMagpie","anthropic":"https://1.1.1.1/v1","key":"{secret_key}"}}]"#
        ),
    )
    .unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&providers_path, fs::Permissions::from_mode(0o000)).unwrap();
    }
    let notice = discovery::take_magpie_migration_notice_once(&logged, false);
    let upstream = discover_active_upstream();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&providers_path, fs::Permissions::from_mode(0o644)).unwrap();
    }

    let notice = notice.expect("metadata-only check should emit unified notice");
    assert_eq!(notice.summary, crate::claude_gateway::MAGPIE_MIGRATION_HINT);
    let serialized = serde_json::to_string(&notice).unwrap();
    assert!(!serialized.contains(secret_key));
    assert!(upstream.is_none());
}
