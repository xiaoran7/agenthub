use std::path::{Path, PathBuf};

use serde_json::{Value, json};

use super::super::{
    CollectorError, TurnOptions,
    stream_json_process::{StreamJsonProcess, validate_resume_session_id},
};
use super::config::is_model_placeholder;

/// Maps AgentHub `permission_mode` values to documented Antigravity CLI (`agy`) flags.
pub(crate) fn map_antigravity_permission_args(mode: &str) -> Vec<&'static str> {
    match mode.trim() {
        "bypassPermissions" | "danger-full-access" | "yolo" => {
            vec!["--dangerously-skip-permissions"]
        }
        "acceptEdits" | "accept-edits" => vec!["--mode", "accept-edits"],
        "plan" | "read-only" => vec!["--mode", "plan"],
        "auto" => vec!["--mode", "auto"],
        _ => Vec::new(),
    }
}

/// Builds headless bidirectional CLI arguments with the prompt supplied through stdin.
pub(crate) fn build_antigravity_stream_args(
    resume_session_id: Option<&str>,
    effective_model: Option<&str>,
    permission_mode: Option<&str>,
) -> Vec<String> {
    let mut args = vec![
        "-p=".to_string(),
        "--input-format".to_string(),
        "stream-json".to_string(),
        "--output-format".to_string(),
        "stream-json".to_string(),
    ];
    if let Some(id) = resume_session_id
        .map(str::trim)
        .filter(|s| super::super::validate_safe_session_id(s))
    {
        args.push("--conversation".to_string());
        args.push(id.to_string());
    }
    if let Some(model) = effective_model
        .map(str::trim)
        .filter(|m| !is_model_placeholder(m) && super::super::is_safe_model_id(m))
    {
        args.push("--model".to_string());
        args.push(model.to_string());
    }
    if let Some(mode) = permission_mode.and_then(super::super::sanitize_permission_mode) {
        let mapped = map_antigravity_permission_args(mode);
        for flag in mapped {
            args.push(flag.to_string());
        }
    }
    args
}

fn track_antigravity_state(msg: &Value, session_id: &mut String, is_turn_in_progress: &mut bool) {
    if let Some(sid) = super::stream::extract_antigravity_session_id(msg) {
        *session_id = sid;
    }
    let kind = msg
        .get("event")
        .or_else(|| msg.get("type"))
        .and_then(Value::as_str)
        .unwrap_or("");
    if kind == "result" {
        *is_turn_in_progress = false;
    }
}

/// Persistent bidirectional Antigravity session driven via NDJSON `stdin`/`stdout`.
pub struct AntigravityProcessSession {
    transport: StreamJsonProcess,
    session_id: String,
    cwd: PathBuf,
    model: Option<String>,
    requested_model: Option<String>,
    reasoning_effort: Option<String>,
    permission_mode: Option<String>,
    is_turn_in_progress: bool,
    interrupted: bool,
    current_turn_id: Option<String>,
}

impl AntigravityProcessSession {
    /// Starts a long-lived `agy` / `antigravity` process in `cwd`.
    pub fn start(
        binary: impl AsRef<Path>,
        cwd: impl AsRef<Path>,
        resume_session_id: Option<&str>,
        options: TurnOptions<'_>,
    ) -> Result<Self, CollectorError> {
        let binary_path = binary.as_ref();
        let program = binary_path.display().to_string();
        let cwd_path = cwd.as_ref().to_path_buf();

        let validated_resume_id = validate_resume_session_id(resume_session_id, &program)?;

        let mut command = super::super::command_for_binary(binary_path);
        command.current_dir(&cwd_path);

        let mut effective_model = options
            .model
            .map(str::trim)
            .filter(|s| !s.is_empty() && !is_model_placeholder(s))
            .map(str::to_string);
        if let Some(gateway) = crate::claude_gateway::discover_antigravity_gateway() {
            gateway.inject_into_command_with_session(
                &mut command,
                &mut effective_model,
                validated_resume_id,
            );
        }

        let base_args = build_antigravity_stream_args(
            validated_resume_id,
            effective_model.as_deref(),
            options.permission_mode,
        );
        command.args(&base_args);

        let mut transport = StreamJsonProcess::spawn(command, program)?;
        let mut session_id = validated_resume_id.unwrap_or_default().to_string();
        let mut is_turn_in_progress = false;

        // Briefly probe startup so unsupported `--input-format stream-json` or
        // bad CLI flags surface quickly without stalling fallback.
        transport.probe_startup(|msg| {
            track_antigravity_state(msg, &mut session_id, &mut is_turn_in_progress);
            !session_id.is_empty()
        })?;

        Ok(Self {
            transport,
            session_id,
            cwd: cwd_path,
            model: effective_model,
            requested_model: options.model.map(str::to_string),
            reasoning_effort: options.reasoning_effort.map(str::to_string),
            permission_mode: options.permission_mode.map(str::to_string),
            is_turn_in_progress,
            interrupted: false,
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

    pub fn is_dead(&self) -> bool {
        self.transport.is_dead()
    }

    pub fn is_turn_in_progress(&self) -> bool {
        self.is_turn_in_progress
    }

    pub fn is_interrupted(&self) -> bool {
        self.interrupted
    }

    pub fn current_turn_id(&self) -> Option<&str> {
        self.current_turn_id.as_deref()
    }

    pub fn last_stderr(&self) -> String {
        self.transport.last_stderr()
    }

    pub fn send_prompt(&mut self, turn_id: &str, prompt: &str) -> Result<(), CollectorError> {
        self.send_prompt_with_blocks(turn_id, prompt, &[])
    }

    pub fn send_prompt_with_blocks(
        &mut self,
        turn_id: &str,
        prompt: &str,
        extra_blocks: &[Value],
    ) -> Result<(), CollectorError> {
        let mut msg = json!({
            "event": "user",
            "message": {
                "content": prompt
            }
        });
        if !extra_blocks.is_empty() {
            msg["message"]["blocks"] = Value::Array(extra_blocks.to_vec());
        }
        self.transport.send_json(&msg)?;
        self.interrupted = false;
        self.is_turn_in_progress = true;
        self.current_turn_id = Some(turn_id.to_string());
        Ok(())
    }

    pub fn send_control_response(
        &mut self,
        request_id: &str,
        decision: &str,
        payload: Value,
    ) -> Result<(), CollectorError> {
        let msg = json!({
            "event": "control_response",
            "request_id": request_id,
            "decision": decision,
            "response": payload
        });
        self.transport.send_json(&msg)
    }

    pub fn drain_messages(&mut self) -> Result<Vec<Value>, CollectorError> {
        let (mut messages, eof) = self.transport.drain_messages()?;
        for msg in &messages {
            self.track_state(msg);
        }
        if eof && self.is_turn_in_progress {
            self.is_turn_in_progress = false;
            if self.interrupted {
                messages.push(json!({
                    "event": "result",
                    "interrupted": true,
                    "status": "INTERRUPTED"
                }));
            } else {
                let detail = self.transport.format_unexpected_exit("Antigravity");
                messages.push(json!({
                    "event": "result",
                    "is_error": true,
                    "status": "ERROR",
                    "response": detail
                }));
            }
        }
        Ok(messages)
    }

    fn track_state(&mut self, msg: &Value) {
        track_antigravity_state(msg, &mut self.session_id, &mut self.is_turn_in_progress);
    }

    pub fn interrupt(&mut self) -> Result<(), CollectorError> {
        self.interrupted = true;
        self.transport.kill();
        Ok(())
    }
}
