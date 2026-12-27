use std::{
    collections::VecDeque,
    io::BufWriter,
    process::{Child, ChildStderr, ChildStdin, ChildStdout, Command, Stdio},
    sync::mpsc::{self, Receiver, TryRecvError},
    thread::JoinHandle,
    time::{Duration, Instant},
};

use serde_json::Value;

use super::{
    ChildJob, CollectorError, MAX_PROTOCOL_LINE_BYTES, ProtocolRead, configure_process_group,
    stdio_transport::{StderrCapture, spawn_json_line_reader, write_json_line},
};

const STARTUP_PROBE_TIMEOUT: Duration = Duration::from_millis(60);

pub(crate) fn validate_resume_session_id<'a>(
    resume_session_id: Option<&'a str>,
    program: &str,
) -> Result<Option<&'a str>, CollectorError> {
    match resume_session_id.map(str::trim).filter(|s| !s.is_empty()) {
        Some(id) => {
            if !super::validate_safe_session_id(id) {
                return Err(CollectorError::Protocol {
                    program: program.to_owned(),
                    code: "invalid_session_id".to_owned(),
                    message: "resume session id contains disallowed characters".to_owned(),
                });
            }
            Ok(Some(id))
        }
        None => Ok(None),
    }
}

fn take_child_stdio(
    child: &mut Child,
    program: &str,
) -> Result<(ChildStdin, ChildStdout, ChildStderr), CollectorError> {
    let missing = || CollectorError::MissingStdio {
        program: program.to_string(),
    };
    let stdin = child.stdin.take().ok_or_else(missing)?;
    let stdout = child.stdout.take().ok_or_else(missing)?;
    let stderr = child.stderr.take().ok_or_else(missing)?;
    Ok((stdin, stdout, stderr))
}

/// Shared lifecycle and NDJSON stdio transport for persistent stream-json CLI sessions.
pub(crate) struct StreamJsonProcess {
    program: String,
    child: Child,
    stdin: BufWriter<ChildStdin>,
    receiver: Receiver<ProtocolRead>,
    _reader: Option<JoinHandle<()>>,
    stderr: StderrCapture,
    job: Option<ChildJob>,
    pending_messages: VecDeque<Value>,
    eof_reached: bool,
}

impl StreamJsonProcess {
    pub(crate) fn spawn(mut command: Command, program: String) -> Result<Self, CollectorError> {
        command
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        configure_process_group(&mut command);

        let mut child = command.spawn().map_err(|source| CollectorError::Start {
            program: program.clone(),
            source,
        })?;
        let mut job = Some(ChildJob::attach(&child).map_err(|source| {
            let _ = child.kill();
            let _ = child.wait();
            CollectorError::Io {
                program: program.clone(),
                source,
            }
        })?);

        let (stdin, stdout, stderr) = take_child_stdio(&mut child, &program).inspect_err(|_| {
            drop(job.take());
            let _ = child.kill();
            let _ = child.wait();
        })?;

        let stderr = StderrCapture::spawn(stderr);
        let (receiver, reader) = spawn_json_line_reader(stdout, false);

        Ok(Self {
            program,
            child,
            stdin: BufWriter::new(stdin),
            receiver,
            _reader: Some(reader),
            stderr,
            job,
            pending_messages: VecDeque::new(),
            eof_reached: false,
        })
    }

    pub(crate) fn probe_startup(
        &mut self,
        mut on_message: impl FnMut(&Value) -> bool,
    ) -> Result<(), CollectorError> {
        let deadline = Instant::now() + STARTUP_PROBE_TIMEOUT;
        while Instant::now() < deadline {
            let remaining = deadline.saturating_duration_since(Instant::now());
            match self.receiver.recv_timeout(remaining) {
                Ok(ProtocolRead::Message(msg)) => {
                    let done = on_message(&msg);
                    self.pending_messages.push_back(msg);
                    if done {
                        break;
                    }
                }
                Ok(ProtocolRead::InvalidJson(source)) => {
                    return Err(CollectorError::InvalidJson {
                        program: self.program.clone(),
                        source,
                    });
                }
                Ok(ProtocolRead::LineTooLarge) => {
                    return Err(CollectorError::ProtocolLineTooLarge {
                        program: self.program.clone(),
                        limit: MAX_PROTOCOL_LINE_BYTES,
                    });
                }
                Ok(ProtocolRead::Io(source)) => {
                    return Err(CollectorError::Io {
                        program: self.program.clone(),
                        source,
                    });
                }
                Ok(ProtocolRead::Eof) => {
                    let detail = self.last_stderr();
                    let status = match self.child.try_wait() {
                        Ok(Some(code)) if !detail.is_empty() => format!("{code}: {detail}"),
                        Ok(Some(code)) => code.to_string(),
                        _ if !detail.is_empty() => detail,
                        _ => "unexpected EOF during startup".to_string(),
                    };
                    return Err(CollectorError::Exit {
                        program: self.program.clone(),
                        status,
                    });
                }
                Err(mpsc::RecvTimeoutError::Timeout) => break,
                Err(mpsc::RecvTimeoutError::Disconnected) => {
                    return Err(CollectorError::ReaderStopped {
                        program: self.program.clone(),
                    });
                }
            }
        }
        Ok(())
    }

    pub(crate) fn send_json(&mut self, message: &Value) -> Result<(), CollectorError> {
        write_json_line(&mut self.stdin, &self.program, message)
    }

    pub(crate) fn drain_messages(&mut self) -> Result<(Vec<Value>, bool), CollectorError> {
        let mut messages = Vec::new();
        while let Some(msg) = self.pending_messages.pop_front() {
            messages.push(msg);
        }

        let mut eof = false;
        loop {
            match self.receiver.try_recv() {
                Ok(ProtocolRead::Message(msg)) => {
                    messages.push(msg);
                }
                Ok(ProtocolRead::InvalidJson(source)) => {
                    return Err(CollectorError::InvalidJson {
                        program: self.program.clone(),
                        source,
                    });
                }
                Ok(ProtocolRead::LineTooLarge) => {
                    return Err(CollectorError::ProtocolLineTooLarge {
                        program: self.program.clone(),
                        limit: MAX_PROTOCOL_LINE_BYTES,
                    });
                }
                Ok(ProtocolRead::Io(source)) => {
                    return Err(CollectorError::Io {
                        program: self.program.clone(),
                        source,
                    });
                }
                Ok(ProtocolRead::Eof) | Err(TryRecvError::Disconnected) => {
                    self.eof_reached = true;
                    eof = true;
                    break;
                }
                Err(TryRecvError::Empty) => break,
            }
        }

        Ok((messages, eof))
    }

    pub(crate) fn format_unexpected_exit(&mut self, provider: &str) -> String {
        let stderr_detail = self.last_stderr();
        match self.child.try_wait() {
            Ok(Some(status)) if !stderr_detail.is_empty() => {
                format!("{provider} 进程异常退出 ({status}): {stderr_detail}")
            }
            Ok(Some(status)) => format!("{provider} 进程异常退出 ({status})"),
            _ if !stderr_detail.is_empty() => {
                format!("{provider} 会话连接中断: {stderr_detail}")
            }
            _ => format!("{provider} 会话连接中断，未返回执行结果"),
        }
    }

    pub(crate) fn last_stderr(&self) -> String {
        self.stderr.last_stderr()
    }

    pub(crate) fn is_dead(&self) -> bool {
        self.eof_reached
    }

    pub(crate) fn kill(&mut self) {
        drop(self.job.take());
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

impl Drop for StreamJsonProcess {
    fn drop(&mut self) {
        self.kill();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validate_resume_session_id_trims_valid_and_rejects_disallowed() {
        assert_eq!(validate_resume_session_id(None, "prog").unwrap(), None);
        assert_eq!(
            validate_resume_session_id(Some("   "), "prog").unwrap(),
            None
        );
        assert_eq!(
            validate_resume_session_id(Some("  sess_123:abc-4.5  "), "prog").unwrap(),
            Some("sess_123:abc-4.5")
        );

        let err = validate_resume_session_id(Some("../escape"), "prog")
            .expect_err("path traversal session id must fail");
        assert!(matches!(
            err,
            CollectorError::Protocol {
                ref program,
                ref code,
                ref message,
            } if program == "prog"
                && code == "invalid_session_id"
                && message == "resume session id contains disallowed characters"
        ));

        let err_flag = validate_resume_session_id(Some("--inject"), "prog")
            .expect_err("leading dash session id must fail");
        assert!(matches!(
            err_flag,
            CollectorError::Protocol { ref code, .. } if code == "invalid_session_id"
        ));
    }

    #[cfg(unix)]
    mod unix_tests {
        use std::{io, thread};

        use serde_json::json;

        use super::*;

        fn sh_command(script: &str) -> Command {
            let mut cmd = Command::new("sh");
            cmd.args(["-c", script]);
            cmd
        }

        fn with_injected_receiver(script: &str) -> (StreamJsonProcess, mpsc::Sender<ProtocolRead>) {
            let mut proc = StreamJsonProcess::spawn(sh_command(script), "test-prog".into())
                .expect("spawn test process");
            let (tx, rx) = mpsc::channel();
            proc.receiver = rx;
            (proc, tx)
        }

        #[test]
        fn probe_startup_maps_protocol_and_reader_errors() {
            // InvalidJson
            let (mut proc, tx) = with_injected_receiver("sleep 5");
            let json_err = serde_json::from_str::<Value>("{").unwrap_err();
            tx.send(ProtocolRead::InvalidJson(json_err)).unwrap();
            let err = proc.probe_startup(|_| false).unwrap_err();
            assert!(matches!(
                err,
                CollectorError::InvalidJson { ref program, .. } if program == "test-prog"
            ));

            // LineTooLarge
            let (mut proc, tx) = with_injected_receiver("sleep 5");
            tx.send(ProtocolRead::LineTooLarge).unwrap();
            let err = proc.probe_startup(|_| false).unwrap_err();
            assert!(matches!(
                err,
                CollectorError::ProtocolLineTooLarge { ref program, limit }
                    if program == "test-prog" && limit == MAX_PROTOCOL_LINE_BYTES
            ));

            // Io
            let (mut proc, tx) = with_injected_receiver("sleep 5");
            tx.send(ProtocolRead::Io(io::Error::new(
                io::ErrorKind::BrokenPipe,
                "broken",
            )))
            .unwrap();
            let err = proc.probe_startup(|_| false).unwrap_err();
            assert!(matches!(
                err,
                CollectorError::Io { ref program, ref source }
                    if program == "test-prog" && source.kind() == io::ErrorKind::BrokenPipe
            ));

            // Disconnected
            let (mut proc, tx) = with_injected_receiver("sleep 5");
            drop(tx);
            let err = proc.probe_startup(|_| false).unwrap_err();
            assert!(matches!(
                err,
                CollectorError::ReaderStopped { ref program } if program == "test-prog"
            ));

            // Eof with stderr and exit status
            let mut proc = StreamJsonProcess::spawn(
                sh_command("printf 'startup boom /Users/alice/secret\\n' >&2; exit 7"),
                "test-prog".into(),
            )
            .expect("spawn failing process");
            // Wait deterministically for child exit and stderr capture before probing EOF so
            // slow CI runners do not hit the 60ms startup probe timeout prematurely.
            let settle_deadline = Instant::now() + Duration::from_secs(2);
            let mut child_exited = false;
            while Instant::now() < settle_deadline {
                if !child_exited {
                    child_exited = matches!(proc.child.try_wait(), Ok(Some(_)));
                }
                if child_exited && !proc.last_stderr().is_empty() {
                    break;
                }
                thread::sleep(Duration::from_millis(10));
            }
            assert!(child_exited, "failing test process did not exit in time");
            let err = proc.probe_startup(|_| false).unwrap_err();
            match err {
                CollectorError::Exit { program, status } => {
                    assert_eq!(program, "test-prog");
                    assert!(
                        status.contains("startup boom"),
                        "expected stderr detail in status, got: {status}"
                    );
                    assert!(!status.contains("/Users/alice"));
                    assert!(status.contains("[local_path_redacted]"));
                }
                other => panic!("expected CollectorError::Exit, got: {other:?}"),
            }
        }

        #[test]
        fn probe_startup_buffers_messages_and_drain_handles_roundtrip_and_eof() {
            let mut proc = StreamJsonProcess::spawn(
                sh_command(
                    r#"printf '{"type":"system","subtype":"init","session_id":"s-1"}\n'; read line; printf '%s\n' "$line""#,
                ),
                "test-prog".into(),
            )
            .expect("spawn echo process");

            let mut saw_init = None;
            proc.probe_startup(|msg| {
                if msg["type"] == "system" && msg["subtype"] == "init" {
                    saw_init = msg["session_id"].as_str().map(str::to_string);
                    true
                } else {
                    false
                }
            })
            .expect("probe_startup should succeed");

            // Drain immediately returns buffered startup message (or receives it via non-blocking poll).
            let mut collected = Vec::new();
            let deadline = Instant::now() + Duration::from_secs(2);
            while collected.is_empty() && Instant::now() < deadline {
                let (batch, eof) = proc.drain_messages().expect("drain should succeed");
                assert!(!eof);
                assert!(!proc.is_dead());
                collected.extend(batch);
                if collected.is_empty() {
                    thread::sleep(Duration::from_millis(10));
                }
            }
            assert_eq!(collected.len(), 1);
            assert_eq!(collected[0]["session_id"], "s-1");
            if let Some(id) = saw_init {
                assert_eq!(id, "s-1");
            }

            // Send a JSON frame and wait for echo + EOF transition.
            proc.send_json(&json!({"type": "user", "text": "hello"}))
                .expect("send_json should succeed");

            let mut echoed = Vec::new();
            let mut reached_eof = false;
            let deadline = Instant::now() + Duration::from_secs(2);
            while !reached_eof && Instant::now() < deadline {
                let (batch, eof) = proc.drain_messages().expect("drain should succeed");
                echoed.extend(batch);
                reached_eof = eof;
                if !reached_eof {
                    thread::sleep(Duration::from_millis(10));
                }
            }
            assert!(reached_eof);
            assert!(proc.is_dead());
            assert_eq!(echoed, vec![json!({"type": "user", "text": "hello"})]);
        }

        #[test]
        fn format_unexpected_exit_includes_exit_status_and_redacted_stderr() {
            let mut proc = StreamJsonProcess::spawn(
                sh_command("printf 'fatal in /Users/bob/proj\\n' >&2; exit 3"),
                "test-prog".into(),
            )
            .expect("spawn exiting process");

            let deadline = Instant::now() + Duration::from_secs(2);
            let mut reached_eof = false;
            while !reached_eof && Instant::now() < deadline {
                let (_, eof) = proc.drain_messages().expect("drain should succeed");
                reached_eof = eof;
                if !reached_eof {
                    thread::sleep(Duration::from_millis(10));
                }
            }
            assert!(reached_eof);
            assert!(proc.is_dead());

            // Wait briefly for stderr capture thread to finish reading.
            let stderr_deadline = Instant::now() + Duration::from_secs(1);
            while proc.last_stderr().is_empty() && Instant::now() < stderr_deadline {
                thread::sleep(Duration::from_millis(10));
            }
            let _ = proc.child.wait();

            let msg = proc.format_unexpected_exit("Claude");
            assert!(
                msg.starts_with("Claude 进程异常退出 ("),
                "unexpected message: {msg}"
            );
            assert!(msg.contains("fatal in [local_path_redacted]"));
            assert!(!msg.contains("/Users/bob"));
        }

        #[test]
        fn drop_kills_and_reaps_child_process() {
            let proc = StreamJsonProcess::spawn(sh_command("sleep 30"), "test-prog".into())
                .expect("spawn sleep process");
            let pid = proc.child.id();

            drop(proc);

            // `Drop` calls `child.kill()` and `child.wait()`, so the PID must no longer exist.
            let alive = Command::new("kill")
                .args(["-0", &pid.to_string()])
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .status()
                .map(|s| s.success())
                .unwrap_or(false);
            assert!(!alive, "child process {pid} should be terminated on Drop");
        }
    }
}
