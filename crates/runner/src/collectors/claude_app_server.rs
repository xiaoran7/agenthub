use std::{
    path::{Path, PathBuf},
    time::Duration,
};

use serde_json::{Value, json};

use super::{
    CollectorError, TurnOptions,
    stream_json_process::{StreamJsonProcess, validate_resume_session_id},
};

/// A persistent, bidirectional Claude Code session running via:
/// `claude -p --input-format stream-json --output-format stream-json --verbose --include-partial-messages`
///
/// Holding stdin open allows multi-turn prompt execution, live delta streaming,
/// and bi-directional control requests (e.g. approvals and permission updates).
pub struct ClaudeProcessSession {
    transport: StreamJsonProcess,
    session_id: String,
    cwd: PathBuf,
    model: Option<String>,
    requested_model: Option<String>,
    reasoning_effort: Option<String>,
    permission_mode: Option<String>,
    claude_desktop: bool,
    is_turn_in_progress: bool,
    current_turn_id: Option<String>,
}

impl ClaudeProcessSession {
    /// Launches a long-lived Claude Code process for a workspace directory.
    pub fn start(
        binary: impl AsRef<Path>,
        cwd: impl AsRef<Path>,
        resume_session_id: Option<&str>,
        options: TurnOptions<'_>,
    ) -> Result<Self, CollectorError> {
        let binary_path = binary.as_ref();
        let program = binary_path.display().to_string();
        let cwd_path = cwd.as_ref().to_path_buf();

        let mut command = super::command_for_binary(binary_path);
        command.current_dir(&cwd_path);

        let mut base_args = vec![
            "-p".to_string(),
            "--input-format".to_string(),
            "stream-json".to_string(),
            "--output-format".to_string(),
            "stream-json".to_string(),
            "--verbose".to_string(),
            "--include-partial-messages".to_string(),
            "--permission-prompt-tool".to_string(),
            "stdio".to_string(),
        ];

        let validated_resume_id = validate_resume_session_id(resume_session_id, &program)?;
        if let Some(id) = validated_resume_id {
            base_args.push("--resume".to_string());
            base_args.push(id.to_string());
        }

        command.args(&base_args);
        if crate::agent_binary::probe_cli_output(binary_path, "--help", Duration::from_secs(2))
            .is_some_and(|help| {
                help.lines()
                    .any(|line| line.trim_start().starts_with("--prompt-suggestions "))
            })
        {
            command.args(["--prompt-suggestions", "true"]);
        }

        // Apply client-appropriate Gateway configuration if present
        let mut effective_model = options
            .model
            .map(str::trim)
            .filter(|s| super::is_safe_model_id(s))
            .map(str::to_string);
        if let Some(gateway) =
            crate::claude_gateway::discover_claude_gateway_for_client(options.claude_desktop)
        {
            gateway.inject_into_command_with_session(
                &mut command,
                &mut effective_model,
                validated_resume_id,
            );
        }

        // Apply CLI flags
        if let Some(ref model) = effective_model
            && super::is_safe_model_id(model)
        {
            command.args(["--model", model.trim()]);
        }
        if let Some(mode) = options
            .permission_mode
            .and_then(super::sanitize_permission_mode)
        {
            command.args(["--permission-mode", mode]);
        }
        if let Some(effort) = options.reasoning_effort.and_then(super::sanitize_effort) {
            command.args(["--effort", effort]);
        }

        let mut transport = StreamJsonProcess::spawn(command, program)?;

        // `claude -p --input-format stream-json` waits for the first user JSONL frame
        // on stdin before emitting `system/init`. Probe briefly (60ms) so immediate
        // CLI flag / resume failures surface right away without adding a 10s delay.
        let mut discovered_session_id = None;
        transport.probe_startup(|msg| {
            if msg.get("type").and_then(Value::as_str) == Some("system")
                && msg.get("subtype").and_then(Value::as_str) == Some("init")
            {
                if let Some(id) = msg.get("session_id").and_then(Value::as_str) {
                    discovered_session_id = Some(id.to_string());
                }
                true
            } else {
                false
            }
        })?;

        Ok(Self {
            transport,
            session_id: discovered_session_id
                .unwrap_or_else(|| validated_resume_id.unwrap_or_default().to_string()),
            cwd: cwd_path,
            model: effective_model,
            requested_model: options.model.map(str::to_string),
            reasoning_effort: options.reasoning_effort.map(str::to_string),
            permission_mode: options.permission_mode.map(str::to_string),
            claude_desktop: options.claude_desktop,
            is_turn_in_progress: false,
            current_turn_id: None,
        })
    }

    pub fn session_id(&self) -> &str {
        &self.session_id
    }

    pub fn cwd(&self) -> &Path {
        &self.cwd
    }

    pub fn model(&self) -> Option<&str> {
        self.model.as_deref()
    }

    pub fn requested_model(&self) -> Option<&str> {
        self.requested_model.as_deref()
    }

    pub fn reasoning_effort(&self) -> Option<&str> {
        self.reasoning_effort.as_deref()
    }

    pub fn permission_mode(&self) -> Option<&str> {
        self.permission_mode.as_deref()
    }

    pub fn is_claude_desktop(&self) -> bool {
        self.claude_desktop
    }

    pub fn is_dead(&self) -> bool {
        self.transport.is_dead()
    }

    pub fn last_stderr(&self) -> String {
        self.transport.last_stderr()
    }

    pub fn is_turn_in_progress(&self) -> bool {
        self.is_turn_in_progress
    }

    /// Sends a new user turn prompt to the long-running Claude process over stdin as JSONL.
    pub fn send_prompt(&mut self, turn_id: &str, prompt: &str) -> Result<(), CollectorError> {
        self.send_prompt_with_blocks(turn_id, prompt, &[])
    }

    /// Sends a user turn with optional extra content blocks (such as base64 image blocks).
    pub fn send_prompt_with_blocks(
        &mut self,
        turn_id: &str,
        prompt: &str,
        extra_blocks: &[Value],
    ) -> Result<(), CollectorError> {
        let mut content = Vec::with_capacity(extra_blocks.len() + 1);
        content.extend_from_slice(extra_blocks);
        content.push(json!({
            "type": "text",
            "text": prompt
        }));
        let msg = json!({
            "type": "user",
            "message": {
                "role": "user",
                "content": content
            }
        });

        self.transport.send_json(&msg)?;
        self.is_turn_in_progress = true;
        self.current_turn_id = Some(turn_id.to_string());
        Ok(())
    }

    /// Sends a control response or request over stdin (e.g. for approvals / permissions).
    pub fn send_control_response(
        &mut self,
        request_id: &str,
        subtype: &str,
        payload: Value,
    ) -> Result<(), CollectorError> {
        let msg = json!({
            "type": "control_response",
            "response": {
                "subtype": subtype,
                "request_id": request_id,
                "response": payload
            }
        });
        self.transport.send_json(&msg)
    }

    /// Drains raw stdout messages collected so far.
    pub fn drain_messages(&mut self) -> Result<Vec<Value>, CollectorError> {
        let (mut messages, eof) = self.transport.drain_messages()?;
        for msg in &mut messages {
            self.track_turn_state(msg);
        }
        if eof && self.is_turn_in_progress {
            self.is_turn_in_progress = false;
            let exit_detail = self.transport.format_unexpected_exit("Claude");
            messages.push(json!({
                "type": "result",
                "subtype": "error_process_exit",
                "is_error": true,
                "result": exit_detail,
            }));
        }
        Ok(messages)
    }

    fn track_turn_state(&mut self, msg: &mut Value) {
        if let Some(msg_type) = msg.get("type").and_then(Value::as_str) {
            if msg_type == "system"
                && msg.get("subtype").and_then(Value::as_str) == Some("init")
                && let Some(sid) = msg.get("session_id").and_then(Value::as_str)
                && !sid.is_empty()
            {
                self.session_id = sid.to_string();
            } else if msg_type == "result" {
                if let Some(sid) = msg.get("session_id").and_then(Value::as_str)
                    && !sid.is_empty()
                {
                    self.session_id = sid.to_string();
                }
            }
            track_suggestion_source(
                msg,
                &mut self.is_turn_in_progress,
                &mut self.current_turn_id,
            );
        }
    }

    /// Gracefully interrupts or kills the process and its attached child job tree.
    pub fn interrupt(&mut self) -> Result<(), CollectorError> {
        self.transport.kill();
        self.is_turn_in_progress = false;
        Ok(())
    }
}

fn track_suggestion_source(msg: &mut Value, running: &mut bool, turn: &mut Option<String>) {
    match msg["type"].as_str() {
        Some("result") => {
            *running = false;
            if msg["is_error"] == true || msg["subtype"] != "success" {
                *turn = None;
            }
        }
        Some("prompt_suggestion") => {
            msg["sourceTurnId"] = if *running {
                Value::Null
            } else {
                json!(turn.take())
            };
        }
        _ => {}
    }
}

#[cfg(test)]
mod prompt_suggestion_tests {
    use super::*;

    #[test]
    fn claude_prompt_suggestion_follows_one_successful_result() {
        let mut running = true;
        let mut turn = Some("turn-a".into());
        let mut suggestion = json!({"type": "prompt_suggestion", "suggestion": "继续"});
        track_suggestion_source(&mut suggestion, &mut running, &mut turn);
        assert!(suggestion["sourceTurnId"].is_null());
        track_suggestion_source(
            &mut json!({"type": "result", "subtype": "success"}),
            &mut running,
            &mut turn,
        );
        track_suggestion_source(&mut suggestion, &mut running, &mut turn);
        assert_eq!(suggestion["sourceTurnId"], "turn-a");
        track_suggestion_source(&mut suggestion, &mut running, &mut turn);
        assert!(suggestion["sourceTurnId"].is_null());
    }
}
