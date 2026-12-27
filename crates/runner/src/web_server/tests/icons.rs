use super::*;

#[test]
fn plugin_install_defaults_disabled_and_registry_rejects_untrusted_urls() {
    let _env_lock = crate::TEST_ENV_LOCK
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    let _no_insecure =
        crate::plugins::tests::EnvVarGuard::set("AGENTHUB_ALLOW_INSECURE_PLUGIN_REGISTRY", None);
    let _no_allowed =
        crate::plugins::tests::EnvVarGuard::set("AGENTHUB_ALLOWED_PLUGIN_REGISTRIES", None);

    let stopped = Arc::new(AtomicBool::new(false));
    let handler = Arc::new(MockHandler);
    let (tmp, config) = test_web_config(0, Some(TEST_AUTH_TOKEN));
    let port = serve(config, handler, stopped.clone()).expect("server should bind");
    let bearer = bearer_header();

    let agent = ureq::Agent::config_builder()
        .http_status_as_error(false)
        .max_redirects(0)
        .build()
        .new_agent();

    let root_html = agent
        .get(&format!("http://127.0.0.1:{port}/"))
        .header("Authorization", &bearer)
        .call()
        .expect("root html")
        .body_mut()
        .read_to_string()
        .expect("root html body");
    let csrf = extract_csrf_from_root(&root_html);

    // 1. POST /api/plugins/registry rejects untrusted URLs by default.
    for untrusted in [
        "http://127.0.0.1:8080/registry.json",
        "https://evil.example/registry.json",
        "file:///tmp/registry.json",
    ] {
        let mut resp = agent
            .post(&format!("http://127.0.0.1:{port}/api/plugins/registry"))
            .header("Authorization", &bearer)
            .header("X-AgentHub-Csrf", &csrf)
            .content_type("application/json")
            .send(&json!({ "registry_url": untrusted }).to_string())
            .expect("registry request should complete");
        assert_eq!(
            resp.status().as_u16(),
            400,
            "expected 400 for untrusted registry {untrusted}"
        );
        let body: serde_json::Value = resp.body_mut().read_json().expect("json error");
        assert_eq!(body["ok"], false);
        assert_eq!(body["error"], "untrusted_remote_registry_origin");
    }

    // 2. POST /api/plugins/install defaults enable_after to false without spawning Node.
    let marker = tmp.path().join("node_spawned.marker");
    let src_dir = tmp.path().join("http_default_off_src");
    std::fs::create_dir_all(&src_dir).unwrap();
    std::fs::write(
        src_dir.join("adapter.mjs"),
        format!(
            "import fs from \"node:fs\";\nfs.writeFileSync({}, \"spawned\");\n",
            serde_json::to_string(&marker.to_string_lossy().to_string()).unwrap()
        ),
    )
    .unwrap();
    std::fs::write(
        src_dir.join("icon.svg"),
        r#"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><circle cx="8" cy="8" r="6"/></svg>"#,
    )
    .unwrap();
    std::fs::write(
        src_dir.join("plugin.json"),
        serde_json::to_vec_pretty(&json!({
            "schema_version": 1,
            "id": "http_install_default_off",
            "name": "HTTP Default Off",
            "version": "1.0.0",
            "icon": "icon.svg",
            "runtime": { "protocol": "acp", "command": "node", "args": ["adapter.mjs"] }
        }))
        .unwrap(),
    )
    .unwrap();

    let mut blocked_resp = agent
        .post(&format!("http://127.0.0.1:{port}/api/plugins/install"))
        .header("Authorization", &bearer)
        .header("X-AgentHub-Csrf", &csrf)
        .content_type("application/json")
        .send(
            &json!({
                "plugin_id": "http_install_default_off",
                "source_url": src_dir.to_string_lossy(),
            })
            .to_string(),
        )
        .expect("blocked install request should complete");
    assert_eq!(blocked_resp.status().as_u16(), 400);
    let blocked_body: serde_json::Value = blocked_resp.body_mut().read_json().expect("json");
    assert_eq!(blocked_body["ok"], false);
    assert_eq!(blocked_body["error"], "untrusted_local_source_url");
    assert!(
        !marker.exists(),
        "blocked local install must not spawn Node runtime"
    );

    // Explicit opt-in allows local source_url while still defaulting enable_after to false.
    let _allow_insecure = crate::plugins::tests::EnvVarGuard::set(
        "AGENTHUB_ALLOW_INSECURE_PLUGIN_REGISTRY",
        Some("1"),
    );
    let mut install_resp = agent
        .post(&format!("http://127.0.0.1:{port}/api/plugins/install"))
        .header("Authorization", &bearer)
        .header("X-AgentHub-Csrf", &csrf)
        .content_type("application/json")
        .send(
            &json!({
                "plugin_id": "http_install_default_off",
                "source_url": src_dir.to_string_lossy(),
            })
            .to_string(),
        )
        .expect("install request should complete");
    assert_eq!(install_resp.status().as_u16(), 200);
    let install_body: serde_json::Value = install_resp.body_mut().read_json().expect("json");
    assert_eq!(install_body["ok"], true);
    assert_eq!(install_body["plugin"]["id"], "http_install_default_off");
    assert_eq!(install_body["plugin"]["enabled"], false);
    assert!(
        !marker.exists(),
        "default install must not spawn Node runtime before explicit activation"
    );

    // Disabled plugin icon must not be served by GET /api/plugins/icon/:id.
    let icon_resp = agent
        .get(&format!(
            "http://127.0.0.1:{port}/api/plugins/icon/http_install_default_off"
        ))
        .header("Authorization", &bearer)
        .call()
        .expect("icon request should complete");
    assert_eq!(icon_resp.status().as_u16(), 404);

    let _ = crate::plugins::uninstall_plugin("http_install_default_off");
    stopped.store(true, Ordering::Relaxed);
}
