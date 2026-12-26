use std::{
    collections::VecDeque,
    io::{BufReader, Read, Write},
    sync::{
        Arc, Mutex,
        mpsc::{self, RecvTimeoutError, TryRecvError},
    },
    thread::{self, JoinHandle},
    time::{Duration, Instant},
};

use serde_json::Value;

use super::{
    BoundedLine, CollectorError, MAX_PROTOCOL_LINE_BYTES, ProtocolRead, read_bounded_line,
    sanitize_protocol_message,
};

pub(crate) const MAX_STDERR_CAPTURE_BYTES: usize = 8192;
const MAX_LAST_STDERR_CHARS: usize = 512;

pub(crate) fn read_json_lines(
    stdout: impl Read,
    sender: mpsc::Sender<ProtocolRead>,
    skip_non_object_lines: bool,
) {
    let mut reader = BufReader::new(stdout);
    loop {
        match read_bounded_line(&mut reader) {
            BoundedLine::Eof => {
                let _ = sender.send(ProtocolRead::Eof);
                return;
            }
            BoundedLine::TooLarge => {
                let _ = sender.send(ProtocolRead::LineTooLarge);
                return;
            }
            BoundedLine::Line(line) => {
                let payload = if skip_non_object_lines {
                    let trimmed = line.trim();
                    if !trimmed.starts_with('{') {
                        continue;
                    }
                    trimmed
                } else {
                    line.as_str()
                };
                match serde_json::from_str::<Value>(payload) {
                    Ok(message) => {
                        if sender.send(ProtocolRead::Message(message)).is_err() {
                            return;
                        }
                        crate::remote_host::wake::notify();
                    }
                    Err(source) => {
                        let _ = sender.send(ProtocolRead::InvalidJson(source));
                        return;
                    }
                }
            }
            BoundedLine::Io(source) => {
                let _ = sender.send(ProtocolRead::Io(source));
                return;
            }
        }
    }
}

pub(crate) fn spawn_json_line_reader(
    stdout: impl Read + Send + 'static,
    skip_non_object_lines: bool,
) -> (mpsc::Receiver<ProtocolRead>, JoinHandle<()>) {
    let (sender, receiver) = mpsc::channel();
    let handle = thread::spawn(move || read_json_lines(stdout, sender, skip_non_object_lines));
    (receiver, handle)
}

pub(crate) fn write_json_line(
    writer: &mut impl Write,
    program: &str,
    message: &Value,
) -> Result<(), CollectorError> {
    serde_json::to_writer(&mut *writer, message).map_err(|source| CollectorError::InvalidJson {
        program: program.to_owned(),
        source,
    })?;
    writer
        .write_all(b"\n")
        .and_then(|_| writer.flush())
        .map_err(|source| CollectorError::Io {
            program: program.to_owned(),
            source,
        })
}

pub(crate) fn append_bounded_utf8(buf: &mut String, piece: &str, max_bytes: usize) {
    let remaining = max_bytes.saturating_sub(buf.len());
    if remaining == 0 {
        return;
    }
    if piece.len() <= remaining {
        buf.push_str(piece);
        return;
    }
    let end = piece.floor_char_boundary(remaining);
    buf.push_str(&piece[..end]);
}

pub(crate) struct StderrCapture {
    buf: Arc<Mutex<String>>,
    reader: Option<JoinHandle<()>>,
}

impl StderrCapture {
    pub(crate) fn empty() -> Self {
        Self {
            buf: Arc::new(Mutex::new(String::new())),
            reader: None,
        }
    }

    pub(crate) fn spawn(stderr: impl Read + Send + 'static) -> Self {
        let buf = Arc::new(Mutex::new(String::new()));
        let buf_clone = buf.clone();
        let reader = thread::spawn(move || {
            let mut reader = BufReader::new(stderr);
            let mut chunk = [0_u8; 1024];
            while let Ok(n) = reader.read(&mut chunk) {
                if n == 0 {
                    break;
                }
                let piece = String::from_utf8_lossy(&chunk[..n]);
                if let Ok(mut guard) = buf_clone.lock() {
                    append_bounded_utf8(&mut guard, &piece, MAX_STDERR_CAPTURE_BYTES);
                }
            }
        });
        Self {
            buf,
            reader: Some(reader),
        }
    }

    pub(crate) fn spawn_optional(stderr: Option<impl Read + Send + 'static>) -> Self {
        match stderr {
            Some(stderr) => Self::spawn(stderr),
            None => Self::empty(),
        }
    }

    pub(crate) fn last_stderr(&self) -> String {
        let raw = self
            .buf
            .lock()
            .ok()
            .map(|guard| guard.trim().to_string())
            .unwrap_or_default();
        if raw.is_empty() {
            return String::new();
        }
        crate::privacy::redact_paths_inside_text(&raw)
            .chars()
            .take(MAX_LAST_STDERR_CHARS)
            .collect()
    }

    pub(crate) fn join(&mut self) {
        if let Some(reader) = self.reader.take() {
            let _ = reader.join();
        }
    }
}

pub(crate) fn map_protocol_read(
    read: ProtocolRead,
    program: &str,
    request_id: u64,
    stderr: Option<&StderrCapture>,
) -> Result<Value, CollectorError> {
    match read {
        ProtocolRead::Message(message) => Ok(message),
        ProtocolRead::LineTooLarge => Err(CollectorError::ProtocolLineTooLarge {
            program: program.to_owned(),
            limit: MAX_PROTOCOL_LINE_BYTES,
        }),
        ProtocolRead::InvalidJson(source) => Err(CollectorError::InvalidJson {
            program: program.to_owned(),
            source,
        }),
        ProtocolRead::Io(source) => Err(CollectorError::Io {
            program: program.to_owned(),
            source,
        }),
        ProtocolRead::Eof => {
            if let Some(last_stderr) = stderr
                .map(StderrCapture::last_stderr)
                .filter(|s| !s.is_empty())
            {
                Err(CollectorError::Exit {
                    program: program.to_owned(),
                    status: last_stderr,
                })
            } else {
                Err(CollectorError::UnexpectedEof {
                    program: program.to_owned(),
                    request_id,
                })
            }
        }
    }
}

pub(crate) fn recv_protocol_message(
    receiver: &mpsc::Receiver<ProtocolRead>,
    program: &str,
    request_id: u64,
    timeout: Duration,
    stderr: Option<&StderrCapture>,
) -> Result<Value, CollectorError> {
    if timeout.is_zero() {
        return Err(CollectorError::Timeout {
            program: program.to_owned(),
            timeout_ms: timeout.as_millis(),
        });
    }
    match receiver.recv_timeout(timeout) {
        Ok(read) => map_protocol_read(read, program, request_id, stderr),
        Err(RecvTimeoutError::Timeout) => Err(CollectorError::Timeout {
            program: program.to_owned(),
            timeout_ms: timeout.as_millis(),
        }),
        Err(RecvTimeoutError::Disconnected) => Err(CollectorError::ReaderStopped {
            program: program.to_owned(),
        }),
    }
}

pub(crate) fn drain_protocol_messages(
    receiver: &mpsc::Receiver<ProtocolRead>,
    program: &str,
    request_id: u64,
    out: &mut Vec<Value>,
) -> Result<(), CollectorError> {
    loop {
        match receiver.try_recv() {
            Ok(read) => out.push(map_protocol_read(read, program, request_id, None)?),
            Err(TryRecvError::Empty) => return Ok(()),
            Err(TryRecvError::Disconnected) => {
                return Err(CollectorError::ReaderStopped {
                    program: program.to_owned(),
                });
            }
        }
    }
}

pub(crate) fn wait_for_jsonrpc_response(
    receiver: &mpsc::Receiver<ProtocolRead>,
    pending_messages: &mut VecDeque<Value>,
    program: &str,
    request_id: u64,
    response_timeout: Duration,
    stderr: Option<&StderrCapture>,
) -> Result<Value, CollectorError> {
    let deadline = Instant::now() + response_timeout;
    loop {
        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            return Err(CollectorError::Timeout {
                program: program.to_owned(),
                timeout_ms: response_timeout.as_millis(),
            });
        }
        let message = recv_protocol_message(receiver, program, request_id, remaining, stderr)?;
        if message.get("method").is_some()
            || message.get("id").and_then(Value::as_u64) != Some(request_id)
        {
            pending_messages.push_back(message);
            continue;
        }
        if let Some(error) = message.get("error") {
            return Err(CollectorError::Protocol {
                program: program.to_owned(),
                code: error
                    .get("code")
                    .map(Value::to_string)
                    .unwrap_or_else(|| "unknown".into()),
                message: sanitize_protocol_message(
                    error
                        .get("message")
                        .and_then(Value::as_str)
                        .unwrap_or("error"),
                ),
            });
        }
        return Ok(message.get("result").cloned().unwrap_or(Value::Null));
    }
}

#[cfg(test)]
mod tests {
    use std::io::{self, Cursor};

    use serde_json::json;

    use super::*;

    #[test]
    fn append_bounded_utf8_respects_char_boundaries_and_byte_cap() {
        let mut buf = String::new();
        // Each '中' is 3 bytes in UTF-8.
        append_bounded_utf8(&mut buf, "中中中", 7);
        assert_eq!(buf, "中中");
        assert_eq!(buf.len(), 6);

        // Only 1 byte remains, so another 3-byte char must not be partially copied,
        // while a 1-byte ASCII char still fits.
        append_bounded_utf8(&mut buf, "中", 7);
        assert_eq!(buf, "中中");
        append_bounded_utf8(&mut buf, "ab", 7);
        assert_eq!(buf, "中中a");
        assert_eq!(buf.len(), 7);
    }

    #[test]
    fn stderr_capture_bounds_raw_bytes_redacts_paths_and_caps_512_chars() {
        // Test 8192-byte raw cap on multi-byte UTF-8 input.
        let mut multi_chunk = "中".repeat(3000); // 9000 bytes > 8192
        multi_chunk.push_str("tail");
        let mut capture = StderrCapture::spawn(Cursor::new(multi_chunk.into_bytes()));
        capture.join();
        {
            let guard = capture.buf.lock().unwrap();
            assert!(guard.len() <= MAX_STDERR_CAPTURE_BYTES);
            assert_eq!(guard.len(), 8190); // largest multiple of 3 <= 8192
        }
        assert_eq!(capture.last_stderr().chars().count(), MAX_LAST_STDERR_CHARS);

        // Test path redaction and trimming.
        let mut redacted = StderrCapture::spawn(Cursor::new(
            b"  failed reading /Users/alice/secret/project/file.rs on startup  \n".to_vec(),
        ));
        redacted.join();
        let output = redacted.last_stderr();
        assert!(!output.contains("/Users/alice"));
        assert!(output.contains("[local_path_redacted]"));
        assert!(output.starts_with("failed reading"));
        assert!(output.ends_with("on startup"));

        // Empty / whitespace-only stderr returns empty string.
        let mut empty = StderrCapture::spawn_optional(None::<Cursor<Vec<u8>>>);
        empty.join();
        assert!(empty.last_stderr().is_empty());
    }

    #[test]
    fn read_json_lines_skips_non_object_lines_only_when_enabled() {
        let input = b"banner line\n   \n  {\"ok\":true}\n[1,2,3]\n{\"n\":2}\n";

        let (receiver, handle) = spawn_json_line_reader(Cursor::new(input.to_vec()), true);
        let first = receiver.recv().unwrap();
        let second = receiver.recv().unwrap();
        let eof = receiver.recv().unwrap();
        handle.join().unwrap();

        assert!(matches!(first, ProtocolRead::Message(v) if v == json!({"ok": true})));
        assert!(matches!(second, ProtocolRead::Message(v) if v == json!({"n": 2})));
        assert!(matches!(eof, ProtocolRead::Eof));

        let (strict_rx, strict_handle) = spawn_json_line_reader(Cursor::new(input.to_vec()), false);
        let err = strict_rx.recv().unwrap();
        strict_handle.join().unwrap();
        assert!(matches!(err, ProtocolRead::InvalidJson(_)));
    }

    #[test]
    fn read_json_lines_reports_invalid_json_and_oversized_lines() {
        // Invalid JSON starting with '{' fails even when skip_non_object_lines is true.
        let (rx, handle) =
            spawn_json_line_reader(Cursor::new(b"{not valid json}\n".to_vec()), true);
        assert!(matches!(rx.recv().unwrap(), ProtocolRead::InvalidJson(_)));
        handle.join().unwrap();

        // Oversized line triggers LineTooLarge without buffering unbounded memory.
        struct EndlessBytes;
        impl Read for EndlessBytes {
            fn read(&mut self, buffer: &mut [u8]) -> io::Result<usize> {
                buffer.fill(b'x');
                Ok(buffer.len())
            }
        }
        let (rx_large, handle_large) = spawn_json_line_reader(EndlessBytes, false);
        assert!(matches!(
            rx_large.recv().unwrap(),
            ProtocolRead::LineTooLarge
        ));
        handle_large.join().unwrap();
    }

    #[test]
    fn write_json_line_serializes_with_newline_and_maps_io_errors() {
        let mut out = Vec::new();
        write_json_line(&mut out, "test-prog", &json!({"id": 1, "ok": true})).unwrap();
        assert_eq!(out, b"{\"id\":1,\"ok\":true}\n");

        struct FailFlushWriter;
        impl Write for FailFlushWriter {
            fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
                Ok(buf.len())
            }
            fn flush(&mut self) -> io::Result<()> {
                Err(io::Error::new(io::ErrorKind::BrokenPipe, "pipe closed"))
            }
        }
        let err = write_json_line(&mut FailFlushWriter, "test-prog", &json!({"id": 2}))
            .expect_err("expected io error on flush");
        assert!(matches!(
            err,
            CollectorError::Io { ref program, ref source }
                if program == "test-prog" && source.kind() == io::ErrorKind::BrokenPipe
        ));
    }

    #[test]
    fn map_protocol_read_and_drain_map_errors_and_preserve_pre_eof_messages() {
        assert!(matches!(
            map_protocol_read(ProtocolRead::LineTooLarge, "p", 1, None),
            Err(CollectorError::ProtocolLineTooLarge { program, limit })
                if program == "p" && limit == MAX_PROTOCOL_LINE_BYTES
        ));
        let invalid = serde_json::from_str::<Value>("{").unwrap_err();
        assert!(matches!(
            map_protocol_read(ProtocolRead::InvalidJson(invalid), "p", 1, None),
            Err(CollectorError::InvalidJson { program, .. }) if program == "p"
        ));
        let io_err = io::Error::new(io::ErrorKind::BrokenPipe, "eof");
        assert!(matches!(
            map_protocol_read(ProtocolRead::Io(io_err), "p", 1, None),
            Err(CollectorError::Io { program, source })
                if program == "p" && source.kind() == io::ErrorKind::BrokenPipe
        ));

        let (tx, rx) = mpsc::channel();
        tx.send(ProtocolRead::Message(json!({"n": 1}))).unwrap();
        tx.send(ProtocolRead::Eof).unwrap();
        let mut out = Vec::new();
        let err = drain_protocol_messages(&rx, "p", 7, &mut out).unwrap_err();
        assert_eq!(out, vec![json!({"n": 1})]);
        assert!(matches!(
            err,
            CollectorError::UnexpectedEof { program, request_id } if program == "p" && request_id == 7
        ));

        drop(tx);
        assert!(matches!(
            drain_protocol_messages(&rx, "p", 7, &mut out),
            Err(CollectorError::ReaderStopped { program }) if program == "p"
        ));
    }

    #[test]
    fn recv_protocol_message_enriches_eof_with_redacted_stderr_only_when_non_empty() {
        let mut stderr =
            StderrCapture::spawn(Cursor::new(b"fatal in /Users/alice/secret/app.rs".to_vec()));
        stderr.join();
        let (tx, rx) = mpsc::channel();
        tx.send(ProtocolRead::Eof).unwrap();
        let err = recv_protocol_message(&rx, "acp", 3, Duration::from_secs(1), Some(&stderr))
            .unwrap_err();
        assert!(matches!(
            err,
            CollectorError::Exit { ref program, ref status }
                if program == "acp"
                    && status.contains("[local_path_redacted]")
                    && !status.contains("/Users/alice")
        ));

        let empty_stderr = StderrCapture::empty();
        tx.send(ProtocolRead::Eof).unwrap();
        let err = recv_protocol_message(&rx, "acp", 4, Duration::from_secs(1), Some(&empty_stderr))
            .unwrap_err();
        assert!(matches!(
            err,
            CollectorError::UnexpectedEof { program, request_id }
                if program == "acp" && request_id == 4
        ));
    }

    #[test]
    fn wait_for_jsonrpc_response_buffers_unrelated_sanitizes_errors_and_times_out() {
        let (tx, rx) = mpsc::channel();
        let mut pending = VecDeque::new();
        tx.send(ProtocolRead::Message(
            json!({"method": "notify", "params": {}}),
        ))
        .unwrap();
        tx.send(ProtocolRead::Message(json!({"id": 99, "result": "other"})))
            .unwrap();
        tx.send(ProtocolRead::Message(
            json!({"id": 5, "result": {"ok": true}}),
        ))
        .unwrap();
        let res =
            wait_for_jsonrpc_response(&rx, &mut pending, "p", 5, Duration::from_secs(1), None)
                .unwrap();
        assert_eq!(res, json!({"ok": true}));
        assert_eq!(pending.len(), 2);
        assert_eq!(pending[0]["method"], "notify");
        assert_eq!(pending[1]["id"], 99);

        tx.send(ProtocolRead::Message(json!({"id": 6}))).unwrap();
        assert_eq!(
            wait_for_jsonrpc_response(&rx, &mut pending, "p", 6, Duration::from_secs(1), None)
                .unwrap(),
            Value::Null
        );

        let raw_msg = format!("bad\n\r\x07 {}", "x".repeat(200));
        tx.send(ProtocolRead::Message(json!({
            "id": 7,
            "error": {"code": -32602, "message": raw_msg}
        })))
        .unwrap();
        let proto_err =
            wait_for_jsonrpc_response(&rx, &mut pending, "p", 7, Duration::from_secs(1), None)
                .unwrap_err();
        assert!(matches!(
            proto_err,
            CollectorError::Protocol { ref program, ref code, ref message }
                if program == "p"
                    && code == "-32602"
                    && !message.chars().any(char::is_control)
                    && message.starts_with("bad ")
                    && message.chars().count() <= 160
        ));

        let timeout_err =
            wait_for_jsonrpc_response(&rx, &mut pending, "p", 8, Duration::from_millis(15), None)
                .unwrap_err();
        assert!(matches!(
            timeout_err,
            CollectorError::Timeout { ref program, .. } if program == "p"
        ));
    }
}
