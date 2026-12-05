use super::claude_tool_normalize::*;
use super::multi_request_claude::ClaudePendingRequest;
use super::*;
use crate::remote_journal::projection::projected_event_raw;

fn make_host_event(kind: &str, raw: Value) -> HostEvent {
    HostEvent {
        event_id: "evt_1".into(),
        host_generation: "gen_1".into(),
        hub_session_id: Some("hub_1".into()),
        provider_session_id: Some("acp_1".into()),
        kind: kind.into(),
        raw,
        binding: None,
        approval_id: None,
        approval: None,
        question_id: None,
        question: None,
    }
}

#[test]
fn claude_tool_classification_maps_bash_edit_and_generic_tools() {
    let (ty, cmd, path, _) = classify_claude_tool("Bash", &json!({ "command": "cargo test" }));
    assert_eq!(ty, "commandExecution");
    assert_eq!(cmd.as_deref(), Some("cargo test"));
    assert_eq!(path, None);

    let (ty, cmd, path, _) = classify_claude_tool("Edit", &json!({ "file_path": "src/main.rs" }));
    assert_eq!(ty, "fileChange");
    assert_eq!(cmd, None);
    assert_eq!(path.as_deref(), Some("src/main.rs"));

    let (ty, cmd, path, inp) = classify_claude_tool("Read", &json!({ "file_path": "README.md" }));
    assert_eq!(ty, "toolCall");
    assert_eq!(cmd, None);
    assert_eq!(path, None);
    assert!(inp.unwrap_or_default().contains("README.md"));
}

#[test]
fn claude_tool_item_obeys_gateway_allowlist_for_file_change_and_tool_call() {
    let edit_tool = ClaudePendingTool {
        id: "toolu_edit_1".into(),
        turn_id: "turn_1".into(),
        item_type: "fileChange".into(),
        name: "Edit".into(),
        command: None,
        path: Some("src/lib.rs".into()),
        input: Some("{\"file_path\":\"src/lib.rs\"}".into()),
    };
    let item = build_claude_tool_item(&edit_tool, "completed", Some("Applied edit"));
    assert_eq!(item["type"], "fileChange");
    assert_eq!(item["path"], "src/lib.rs");
    assert_eq!(item["output"], "Applied edit");
    assert!(
        item.get("input").is_none(),
        "fileChange completed item must not include input (Gateway allowlist)"
    );

    let read_tool = ClaudePendingTool {
        id: "toolu_read_1".into(),
        turn_id: "turn_1".into(),
        item_type: "toolCall".into(),
        name: "Read".into(),
        command: None,
        path: None,
        input: Some("{\"file_path\":\"Cargo.toml\"}".into()),
    };
    let read_item = build_claude_tool_item(&read_tool, "completed", Some("[package]"));
    assert_eq!(read_item["type"], "toolCall");
    assert_eq!(read_item["name"], "Read");
    assert_eq!(read_item["tool"], "Read");
    assert_eq!(read_item["output"], "[package]");
}

#[test]
fn claude_tool_result_extracts_string_and_block_array() {
    assert_eq!(
        extract_claude_tool_result_text(Some(&json!("ok\nline2"))).as_deref(),
        Some("ok\nline2")
    );
    let blocks = json!([
        { "type": "text", "text": "first" },
        { "type": "text", "text": "second" }
    ]);
    assert_eq!(
        extract_claude_tool_result_text(Some(&blocks)).as_deref(),
        Some("first\nsecond")
    );
    assert_eq!(extract_claude_tool_result_text(Some(&json!("   "))), None);
}

#[test]
fn flush_claude_pending_tools_closes_open_tools_and_clears_bucket() {
    let mut map = HashMap::new();
    map.insert(
        "claude_s1".to_string(),
        vec![ClaudePendingTool {
            id: "toolu_1".into(),
            turn_id: "t1".into(),
            item_type: "commandExecution".into(),
            name: "Bash".into(),
            command: Some("ls".into()),
            path: None,
            input: None,
        }],
    );
    let mut out = Vec::new();
    flush_claude_pending_tools(&mut map, "claude_s1", false, &mut out);
    assert!(map.is_empty());
    assert_eq!(out.len(), 1);
    assert_eq!(out[0]["method"], "item/completed");
    assert_eq!(out[0]["params"]["item"]["type"], "commandExecution");
    assert_eq!(out[0]["params"]["item"]["status"], "completed");
}

#[test]
fn promote_claude_real_session_id_migrates_state_without_orphans() {
    let mut transport = MultiProviderTransport::new(None);
    let temp = "claude_temp-uuid".to_string();
    let real = "claude_real-uuid".to_string();
    transport
        .claude_cached_cwds
        .insert(temp.clone(), PathBuf::from("/tmp/ws"));
    transport
        .claude_cached_models
        .insert(temp.clone(), "claude-sonnet-5".into());
    transport.claude_desktop_sessions.insert(temp.clone());
    transport.claude_pending_tools.insert(
        temp.clone(),
        vec![ClaudePendingTool {
            id: "toolu_x".into(),
            turn_id: "turn_1".into(),
            item_type: "toolCall".into(),
            name: "Grep".into(),
            command: None,
            path: None,
            input: None,
        }],
    );
    transport.claude_pending_requests.insert(
        "req_1".into(),
        ClaudePendingRequest {
            session_id: temp.clone(),
            input: json!({"pattern": "needle"}),
        },
    );

    transport.promote_claude_real_session_id(&temp, &real);

    assert!(!transport.claude_cached_cwds.contains_key(&temp));
    assert_eq!(
        transport.claude_cached_cwds.get(&real),
        Some(&PathBuf::from("/tmp/ws"))
    );
    assert_eq!(
        transport
            .claude_cached_models
            .get(&real)
            .map(String::as_str),
        Some("claude-sonnet-5")
    );
    assert!(transport.claude_desktop_sessions.contains(&real));
    assert!(transport.claude_known_real_ids.contains(&real));
    assert_eq!(
        transport.claude_pending_tools.get(&real).map(Vec::len),
        Some(1)
    );
    assert_eq!(
        transport
            .claude_pending_requests
            .get("req_1")
            .map(|pending| pending.session_id.as_str()),
        Some(real.as_str())
    );
    assert_eq!(
        transport
            .claude_pending_requests
            .get("req_1")
            .unwrap()
            .input,
        json!({"pattern": "needle"})
    );
}

#[test]
fn claude_permission_response_preserves_tool_input_and_normalizes_choices() {
    let pending = ClaudePendingRequest {
        session_id: "claude_test".into(),
        input: json!({"questions": [{"question": "Colors?", "multiSelect": true}]}),
    };
    assert_eq!(
        pending.permission_response(json!({"answers": {"Colors?": ["Blue", "Green"]}})),
        json!({"behavior": "allow", "updatedInput": {
            "questions": [{"question": "Colors?", "multiSelect": true}],
            "answers": {"Colors?": "Blue, Green"}
        }})
    );
    assert_eq!(
        pending.permission_response(json!({"decision": "accept"}))["updatedInput"],
        pending.input
    );
    let declined = pending.permission_response(json!({"decision": "decline"}));
    assert_eq!(declined["behavior"], "deny");
    assert!(declined["message"].as_str().is_some());
}

#[test]
fn projection_accepts_both_string_and_object_turn_status_and_output_field() {
    let str_turn = make_host_event(
        "turn/completed",
        json!({
            "method": "turn/completed",
            "params": {
                "threadId": "acp_1",
                "turn": { "id": "turn_1", "status": "failed" }
            }
        }),
    );
    let proj_str = projected_event_raw(&str_turn).expect("string status projects");
    assert_eq!(proj_str["params"]["turn"]["status"], "failed");

    let obj_turn = make_host_event(
        "turn/completed",
        json!({
            "method": "turn/completed",
            "params": {
                "threadId": "acp_1",
                "turn": { "id": "turn_2", "status": { "type": "completed" } }
            }
        }),
    );
    let proj_obj = projected_event_raw(&obj_turn).expect("object status projects");
    assert_eq!(proj_obj["params"]["turn"]["status"], "completed");

    let cmd_done = make_host_event(
        "item/completed",
        json!({
            "method": "item/completed",
            "params": {
                "threadId": "acp_1",
                "turnId": "turn_1",
                "itemId": "tc_1",
                "item": {
                    "id": "tc_1",
                    "type": "commandExecution",
                    "command": "echo hi",
                    "output": "hi",
                    "status": "completed"
                }
            }
        }),
    );
    let proj_cmd = projected_event_raw(&cmd_done).expect("commandExecution projects");
    assert_eq!(proj_cmd["params"]["item"]["output"], "hi");
}
