use super::*;

struct UninstallPluginGuard(&'static str);

impl Drop for UninstallPluginGuard {
    fn drop(&mut self) {
        let _ = crate::plugins::uninstall_plugin(self.0);
    }
}

#[test]
fn plugin_workspaces_http_route_updates_lists_clears_and_validates_inputs() {
    let _env_lock = crate::TEST_ENV_LOCK
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    let _allow_insecure = crate::plugins::tests::EnvVarGuard::set(
        "AGENTHUB_ALLOW_INSECURE_PLUGIN_REGISTRY",
        Some("1"),
    );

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

    let plugin_id = "http_ws_scoped_plugin";
    let _cleanup = UninstallPluginGuard(plugin_id);

    let src_dir = tmp.path().join("http_ws_src");
    std::fs::create_dir_all(&src_dir).unwrap();
    std::fs::write(src_dir.join("adapter.mjs"), "export {};\n").unwrap();
    std::fs::write(
        src_dir.join("plugin.json"),
        serde_json::to_vec_pretty(&json!({
            "schema_version": 1,
            "id": plugin_id,
            "name": "HTTP WS Scoped",
            "version": "1.0.0",
            "category": "agent",
            "session_prefix": "httpws_",
            "runtime": { "protocol": "acp", "command": "node", "args": ["adapter.mjs"] }
        }))
        .unwrap(),
    )
    .unwrap();

    let install_resp = agent
        .post(&format!("http://127.0.0.1:{port}/api/plugins/install"))
        .header("Authorization", &bearer)
        .header("X-AgentHub-Csrf", &csrf)
        .content_type("application/json")
        .send(
            &json!({
                "plugin_id": plugin_id,
                "source_url": src_dir.to_string_lossy(),
                "enable_after": false,
            })
            .to_string(),
        )
        .expect("install plugin");
    assert_eq!(install_resp.status().as_u16(), 200);

    // 1. GET /api/plugins includes allowedWorkspaces: [] for installed plugin.
    let list_before: serde_json::Value = agent
        .get(&format!("http://127.0.0.1:{port}/api/plugins"))
        .header("Authorization", &bearer)
        .call()
        .expect("GET /api/plugins")
        .body_mut()
        .read_json()
        .expect("plugins json");
    let view_before = list_before["plugins"]
        .as_array()
        .unwrap()
        .iter()
        .find(|p| p["id"] == plugin_id)
        .expect("installed plugin in GET /api/plugins");
    assert_eq!(view_before["allowedWorkspaces"], json!([]));

    // 2. POST /api/plugins/workspaces returns 400 on unknown plugin ID.
    let mut unknown_resp = agent
        .post(&format!("http://127.0.0.1:{port}/api/plugins/workspaces"))
        .header("Authorization", &bearer)
        .header("X-AgentHub-Csrf", &csrf)
        .content_type("application/json")
        .send(
            &json!({
                "plugin_id": "unknown_ws_plugin",
                "allowed_workspaces": [],
            })
            .to_string(),
        )
        .expect("unknown plugin request");
    assert_eq!(unknown_resp.status().as_u16(), 400);
    let unknown_body: serde_json::Value = unknown_resp.body_mut().read_json().unwrap();
    assert_eq!(unknown_body["ok"], false);
    assert_eq!(
        unknown_body["error"],
        "plugin_not_installed:unknown_ws_plugin"
    );

    // 3. POST /api/plugins/workspaces returns 400 on malformed payload (missing allowed_workspaces).
    let mut malformed_resp = agent
        .post(&format!("http://127.0.0.1:{port}/api/plugins/workspaces"))
        .header("Authorization", &bearer)
        .header("X-AgentHub-Csrf", &csrf)
        .content_type("application/json")
        .send(&json!({ "plugin_id": plugin_id }).to_string())
        .expect("malformed payload request");
    assert_eq!(malformed_resp.status().as_u16(), 400);
    let malformed_body: serde_json::Value = malformed_resp.body_mut().read_json().unwrap();
    assert_eq!(malformed_body["ok"], false);
    assert!(
        malformed_body["error"]
            .as_str()
            .unwrap_or("")
            .starts_with("invalid_plugin_workspaces_payload:")
    );

    // 4. POST /api/plugins/workspaces returns 400 on invalid, empty, relative, or forbidden paths.
    let forbidden_ssh = tmp.path().join(".ssh");
    std::fs::create_dir_all(&forbidden_ssh).unwrap();
    for (bad_path, expected_err) in [
        ("".to_string(), "invalid_allowed_workspace"),
        (".".to_string(), "invalid_allowed_workspace"),
        ("./relative".to_string(), "invalid_allowed_workspace"),
        (
            tmp.path().join("missing_dir").to_string_lossy().to_string(),
            "invalid_allowed_workspace",
        ),
        (
            forbidden_ssh.to_string_lossy().to_string(),
            "workspace_path_forbidden",
        ),
    ] {
        let mut bad_resp = agent
            .post(&format!("http://127.0.0.1:{port}/api/plugins/workspaces"))
            .header("Authorization", &bearer)
            .header("X-AgentHub-Csrf", &csrf)
            .content_type("application/json")
            .send(
                &json!({
                    "plugin_id": plugin_id,
                    "allowed_workspaces": [bad_path],
                })
                .to_string(),
            )
            .expect("bad workspace request");
        assert_eq!(bad_resp.status().as_u16(), 400, "bad_path={bad_path}");
        let bad_body: serde_json::Value = bad_resp.body_mut().read_json().unwrap();
        assert_eq!(bad_body["ok"], false);
        assert_eq!(bad_body["error"], expected_err, "bad_path={bad_path}");
    }

    // 5. POST /api/plugins/workspaces succeeds (200), normalizes paths, bumps state_generation(),
    // and returns updated PluginView list including allowedWorkspaces.
    let ws_a = tmp.path().join("ws_http_a");
    let ws_b = tmp.path().join("ws_http_b");
    std::fs::create_dir_all(&ws_a).unwrap();
    std::fs::create_dir_all(&ws_b).unwrap();
    let canon_a = dunce::canonicalize(&ws_a)
        .unwrap()
        .to_string_lossy()
        .to_string();
    let canon_b = dunce::canonicalize(&ws_b)
        .unwrap()
        .to_string_lossy()
        .to_string();

    let gen_before = crate::plugins::state_generation();
    let mut set_resp = agent
        .post(&format!("http://127.0.0.1:{port}/api/plugins/workspaces"))
        .header("Authorization", &bearer)
        .header("X-AgentHub-Csrf", &csrf)
        .content_type("application/json")
        .send(
            &json!({
                "plugin_id": plugin_id,
                "allowed_workspaces": [
                    ws_a.join("..").join("ws_http_a").to_string_lossy(),
                    ws_b.to_string_lossy(),
                ],
            })
            .to_string(),
        )
        .expect("set workspaces request");
    assert_eq!(set_resp.status().as_u16(), 200);
    assert!(crate::plugins::state_generation() > gen_before);

    let set_body: serde_json::Value = set_resp.body_mut().read_json().unwrap();
    assert_eq!(set_body["ok"], true);
    assert_eq!(set_body["plugin"]["id"], plugin_id);
    assert_eq!(
        set_body["plugin"]["allowed_workspaces"],
        json!([canon_a, canon_b])
    );
    let view_in_resp = set_body["plugins"]
        .as_array()
        .unwrap()
        .iter()
        .find(|p| p["id"] == plugin_id)
        .expect("updated plugin in response list");
    assert_eq!(view_in_resp["allowedWorkspaces"], json!([canon_a, canon_b]));

    // 6. GET /api/plugins reflects the persisted allowedWorkspaces.
    let list_after: serde_json::Value = agent
        .get(&format!("http://127.0.0.1:{port}/api/plugins"))
        .header("Authorization", &bearer)
        .call()
        .expect("GET /api/plugins after set")
        .body_mut()
        .read_json()
        .unwrap();
    let view_after = list_after["plugins"]
        .as_array()
        .unwrap()
        .iter()
        .find(|p| p["id"] == plugin_id)
        .expect("plugin in GET /api/plugins after set");
    assert_eq!(view_after["allowedWorkspaces"], json!([canon_a, canon_b]));

    // 7. POST /api/plugins/workspaces with [] clears restrictions.
    let mut clear_resp = agent
        .post(&format!("http://127.0.0.1:{port}/api/plugins/workspaces"))
        .header("Authorization", &bearer)
        .header("X-AgentHub-Csrf", &csrf)
        .content_type("application/json")
        .send(
            &json!({
                "plugin_id": plugin_id,
                "allowed_workspaces": [],
            })
            .to_string(),
        )
        .expect("clear workspaces request");
    assert_eq!(clear_resp.status().as_u16(), 200);
    let clear_body: serde_json::Value = clear_resp.body_mut().read_json().unwrap();
    assert_eq!(clear_body["ok"], true);
    let view_cleared = clear_body["plugins"]
        .as_array()
        .unwrap()
        .iter()
        .find(|p| p["id"] == plugin_id)
        .expect("plugin in clear response");
    assert_eq!(view_cleared["allowedWorkspaces"], json!([]));

    stopped.store(true, Ordering::Relaxed);
}
