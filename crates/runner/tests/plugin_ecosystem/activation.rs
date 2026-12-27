use super::*;

#[test]
fn hot_install_disabled_then_enable_without_host_restart() {
    let _test_guard = ECOSYSTEM_TEST_LOCK
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    let tmp = tempfile::tempdir().unwrap();
    let _plugins_dir = ensure_global_plugins_env();
    let workspace_dir = tmp.path().join("workspace");
    std::fs::create_dir_all(&workspace_dir).unwrap();

    let mut routes = HashMap::new();
    let hot_entry = add_plugin_routes(&mut routes, "hot_acp", "hot_", false);
    let registry_doc = json!({
        "schema_version": 1,
        "plugins": [hot_entry]
    });
    routes.insert(
        "/registry.json".to_string(),
        serde_json::to_vec_pretty(&registry_doc).unwrap(),
    );

    let (base_url, stop, server_thread) = spawn_mock_http_registry(routes);
    let registry_url = format!("{base_url}/registry.json");
    plugins::set_registry_url(Some(&registry_url)).unwrap();

    // Start host transport BEFORE installing the plugin to prove hot lifecycle without restart.
    let mut transport = MultiProviderTransport::new(None);
    let cwd = workspace_dir.to_string_lossy().to_string();

    // 1. Hot-install with enable_after = false: hidden, no models registered, cannot launch.
    let installed = plugins::install_plugin("hot_acp", None, false).unwrap();
    assert!(!installed.enabled);
    assert_eq!(installed.runtime_status, "disabled");
    assert!(
        plugins::discover_all_plugin_sessions()
            .iter()
            .all(|s| s["provider"] != "hot_acp"),
        "disabled plugin must not expose discovered sessions"
    );
    assert!(
        plugins::collect_plugin_models()
            .iter()
            .all(|(agent, _)| agent != "hot_acp"),
        "disabled plugin must not register models"
    );
    let launch_err = transport
        .request(
            "thread/start",
            json!({ "agentType": "hot_acp", "cwd": cwd }),
        )
        .unwrap_err();
    assert_eq!(launch_err.code, "plugin_disabled");

    // 2. Reinstall with enable_after = None preserves disabled state.
    let reinstalled = plugins::install_plugin_with_option("hot_acp", None, None).unwrap();
    assert!(!reinstalled.enabled);
    assert_eq!(reinstalled.runtime_status, "disabled");
    let still_disabled_err = transport
        .request(
            "thread/start",
            json!({ "agentType": "hot_acp", "cwd": cwd }),
        )
        .unwrap_err();
    assert_eq!(still_disabled_err.code, "plugin_disabled");

    // 3. Explicitly enable without restarting the host transport: immediately discoverable & launchable.
    let enabled = plugins::toggle_plugin("hot_acp", Some(true)).unwrap();
    assert!(enabled.enabled);
    assert_eq!(enabled.runtime_status, "ready");

    let sessions = plugins::discover_all_plugin_sessions();
    assert!(
        sessions
            .iter()
            .any(|s| s["id"] == "hot_sess_1" && s["provider"] == "hot_acp"),
        "expected hot_acp session immediately after enable, got: {sessions:?}"
    );
    let models = plugins::collect_plugin_models();
    assert!(
        models.iter().any(|(agent, list)| {
            agent == "hot_acp" && list.iter().any(|m| m["id"] == "demo-model-1")
        }),
        "expected demo-model-1 under hot_acp immediately after enable, got: {models:?}"
    );

    let started = transport
        .request(
            "thread/start",
            json!({ "agentType": "hot_acp", "cwd": cwd }),
        )
        .unwrap();
    let thread_id = started["thread"]["id"].as_str().unwrap();
    assert!(
        thread_id.starts_with("hot_"),
        "unexpected thread id: {thread_id}"
    );
    assert_eq!(started["thread"]["provider"], "hot_acp");

    plugins::uninstall_plugin("hot_acp").unwrap();
    let _ = transport.drain();

    stop.store(true, Ordering::Release);
    let _ = TcpStream::connect(base_url.trim_start_matches("http://"));
    let _ = server_thread.join();
}
