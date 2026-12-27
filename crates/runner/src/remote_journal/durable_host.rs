use super::*;

pub struct DurableHost<T: NativeTransport> {
    pub host: NativeSessionHost<T>,
    pub journal: RemoteJournal,
}

impl<T: NativeTransport> DurableHost<T> {
    pub fn new(mut host: NativeSessionHost<T>, mut journal: RemoteJournal) -> Result<Self> {
        host.restore_detached(journal.bindings()?);
        let mirror_hashes = journal.load_mirror_snapshot_hashes()?;
        if !mirror_hashes.is_empty() {
            host.seed_restored_mirror_hashes(mirror_hashes);
        }
        let detached = host.sessions();
        if !detached.is_empty() {
            let tx = journal.connection.transaction()?;
            for binding in &detached {
                persist_binding(&tx, binding)?;
            }
            tx.commit()?;
        }
        Ok(Self { host, journal })
    }

    pub fn snapshot(&self) -> Result<JournalSnapshot> {
        let mut snapshot = self.journal.snapshot()?;
        snapshot.sessions = self.host.sessions();
        snapshot.pending_approvals = self.host.pending_approvals();
        snapshot.pending_questions = self.host.pending_questions();
        Ok(snapshot)
    }

    pub fn events_after(&self, after_cursor: i64, limit: usize) -> Result<EventsAfter> {
        let mut result = self.journal.events_after(after_cursor, limit)?;
        if let EventsAfter::SnapshotRequired { snapshot } = &mut result {
            snapshot.sessions = self.host.sessions();
            snapshot.pending_approvals = self.host.pending_approvals();
            snapshot.pending_questions = self.host.pending_questions();
        }
        Ok(result)
    }

    fn host_lost_payload(&self, code: &str) -> Value {
        json!({
            "type": "host_lost",
            "code": code,
            "host_generation": self.host.generation(),
        })
    }

    pub fn handle_inbound_command(
        &mut self,
        seq: i64,
        command: RemoteCommand,
    ) -> Result<CommandReceipt> {
        match self.journal.begin_inbound_command(seq, &command)? {
            BeginInboundCommand::AlreadyCompleted(receipt) => Ok(receipt),
            BeginInboundCommand::CompleteExisting(receipt) => {
                self.journal
                    .finish_recovered_inbound_command(seq, &receipt)?;
                Ok(receipt)
            }
            BeginInboundCommand::New => {
                let hub_id = command.hub_session_id.clone();
                let was_alive = self.host.is_alive();
                let receipt = self.host.handle_command(command);
                if was_alive && !self.host.is_alive() {
                    let code = receipt.code.as_deref().unwrap_or("native_host_lost");
                    let payload = self.host_lost_payload(code);
                    let sessions = self.host.sessions();
                    let batch = [BatchedAppend {
                        local: &payload,
                        remote: Some(&payload),
                        remote_json: None,
                        bindings: &[],
                    }];
                    self.journal
                        .finish_inbound_command_with_events(seq, &receipt, &sessions, &batch)?;
                } else {
                    let affected: Vec<SessionBinding> =
                        self.host.session_binding(&hub_id).into_iter().collect();
                    self.journal
                        .finish_inbound_command(seq, &receipt, &affected)?;
                }
                Ok(receipt)
            }
        }
    }

    /// Executes an inbound command and immediately drains newly emitted host
    /// events (`turn/started`, `item/completed` `userMessage`, `history/snapshot`)
    /// into the **same** SQLite transaction so sending a prompt pays only one
    /// commit instead of two and persists only the affected session binding.
    pub fn handle_inbound_command_and_poll(
        &mut self,
        seq: i64,
        command: RemoteCommand,
        remote_enabled: bool,
    ) -> Result<CommandReceipt> {
        match self.journal.begin_inbound_command(seq, &command)? {
            BeginInboundCommand::AlreadyCompleted(receipt) => Ok(receipt),
            BeginInboundCommand::CompleteExisting(receipt) => {
                self.journal
                    .finish_recovered_inbound_command(seq, &receipt)?;
                Ok(receipt)
            }
            BeginInboundCommand::New => {
                let hub_id = command.hub_session_id.clone();
                let was_alive = self.host.is_alive();
                let receipt = self.host.handle_command(command);
                let mut host_lost_code = (was_alive && !self.host.is_alive()).then(|| {
                    receipt
                        .code
                        .as_deref()
                        .unwrap_or("native_host_lost")
                        .to_owned()
                });
                let polled = match self.host.poll() {
                    Ok(events) => events,
                    Err(error) => {
                        if host_lost_code.is_none() {
                            host_lost_code = Some(error.code);
                        }
                        Vec::new()
                    }
                };
                let affected: Vec<SessionBinding> = if host_lost_code.is_some() {
                    self.host.sessions()
                } else {
                    self.host.session_binding(&hub_id).into_iter().collect()
                };
                if polled.is_empty() && host_lost_code.is_none() {
                    self.journal
                        .finish_inbound_command(seq, &receipt, &affected)?;
                } else {
                    let capacity = polled.len() + usize::from(host_lost_code.is_some());
                    let mut local_payloads = Vec::with_capacity(capacity);
                    let mut remote_payloads = Vec::with_capacity(capacity);
                    let mut binding_refs = Vec::with_capacity(capacity);
                    for event in &polled {
                        let bindings: Vec<SessionBinding> = event.binding.iter().cloned().collect();
                        local_payloads.push(json!({"type":"event","event":event}));
                        remote_payloads.push(if remote_enabled {
                            Some(projected_remote_event_with_json(event)?)
                        } else {
                            None
                        });
                        binding_refs.push(bindings);
                    }
                    if let Some(code) = host_lost_code.as_deref() {
                        let payload = self.host_lost_payload(code);
                        let remote = if remote_enabled {
                            let encoded = serde_json::to_string(&payload)?;
                            Some((payload.clone(), encoded))
                        } else {
                            None
                        };
                        local_payloads.push(payload);
                        remote_payloads.push(remote);
                        binding_refs.push(Vec::new());
                    }
                    let batch: Vec<BatchedAppend<'_>> = local_payloads
                        .iter()
                        .zip(remote_payloads.iter())
                        .zip(binding_refs.iter())
                        .map(|((local, remote), bindings)| BatchedAppend {
                            local,
                            remote: remote.as_ref().map(|(val, _)| val),
                            remote_json: remote.as_ref().map(|(_, json)| json.as_str()),
                            bindings,
                        })
                        .collect();
                    self.journal
                        .finish_inbound_command_with_events(seq, &receipt, &affected, &batch)?;
                }
                Ok(receipt)
            }
        }
    }

    pub fn handle_local_command(
        &mut self,
        command: RemoteCommand,
        remote_enabled: bool,
    ) -> Result<CommandReceipt> {
        match self.journal.begin_command(&command)? {
            BeginCommand::Existing(receipt) => {
                self.journal
                    .append_local(&json!({"type":"receipt","receipt":receipt}), &[])?;
                Ok(receipt)
            }
            BeginCommand::New => {
                let hub_id = command.hub_session_id.clone();
                let was_alive = self.host.is_alive();
                let receipt = self.host.handle_command(command);
                if was_alive && !self.host.is_alive() {
                    let code = receipt.code.as_deref().unwrap_or("native_host_lost");
                    let payload = self.host_lost_payload(code);
                    let sessions = self.host.sessions();
                    let batch = [BatchedAppend {
                        local: &payload,
                        remote: remote_enabled.then_some(&payload),
                        remote_json: None,
                        bindings: &[],
                    }];
                    self.journal
                        .finish_local_command_with_events(&receipt, &sessions, &batch)?;
                } else {
                    let affected: Vec<SessionBinding> =
                        self.host.session_binding(&hub_id).into_iter().collect();
                    self.journal.finish_local_command(&receipt, &affected)?;
                }
                Ok(receipt)
            }
        }
    }

    pub fn poll(&mut self, remote_enabled: bool) -> Result<Vec<crate::remote_host::HostEvent>> {
        match self.host.poll() {
            Ok(events) => {
                if events.is_empty() {
                    return Ok(events);
                }
                // One transaction for the whole tick: per-event commits would
                // fsync once per drained event under `synchronous=FULL`.
                let mut local_payloads = Vec::with_capacity(events.len());
                let mut remote_payloads = Vec::with_capacity(events.len());
                let mut binding_refs = Vec::with_capacity(events.len());
                for event in &events {
                    let bindings: Vec<SessionBinding> = event.binding.iter().cloned().collect();
                    local_payloads.push(json!({"type":"event","event":event}));
                    remote_payloads.push(if remote_enabled {
                        Some(projected_remote_event_with_json(event)?)
                    } else {
                        None
                    });
                    binding_refs.push(bindings);
                }
                let batch: Vec<BatchedAppend<'_>> = local_payloads
                    .iter()
                    .zip(remote_payloads.iter())
                    .zip(binding_refs.iter())
                    .map(|((local, remote), bindings)| BatchedAppend {
                        local,
                        remote: remote.as_ref().map(|(val, _)| val),
                        remote_json: remote.as_ref().map(|(_, json)| json.as_str()),
                        bindings,
                    })
                    .collect();
                self.journal.append_batch(&batch)?;
                Ok(events)
            }
            Err(error) => {
                let payload = self.host_lost_payload(&error.code);
                if remote_enabled {
                    self.journal.append(&payload, &self.host.sessions())?;
                } else {
                    self.journal.append_local(&payload, &self.host.sessions())?;
                }
                Err(JournalError::HostLost(error.code))
            }
        }
    }
}
