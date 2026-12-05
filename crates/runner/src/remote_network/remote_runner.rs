use super::*;

/// How long a provider may take to answer one request.
///
/// The remote Host answers `thread/list` from the provider's own app-server,
/// which reads its state database and, on a busy machine, can take well over
/// three seconds. A short timeout turned a slow-but-healthy provider into a
/// hard failure that left the console with no sessions at all, so the budget
/// matches the collector default the local console already uses.
const PROVIDER_RESPONSE_TIMEOUT: Duration = Duration::from_secs(30);

/// How often the Runner re-reads the provider's session list and republishes
/// it to the Gateway.
///
/// The `ready` frame is the only channel that carries discovered sessions, so
/// a discovery failure — or a session created after the last one — stayed
/// invisible in the web console for the life of the process.
const DISCOVERY_REFRESH_INTERVAL: Duration = Duration::from_secs(60);

/// The shortest gap between two discovery republishes that a scan change can
/// ask for. The snapshot is the whole session list, so a store that grows on
/// every tick must not turn the stream into a broadcast.
const DISCOVERY_CHANGE_FLOOR: Duration = Duration::from_secs(5);

/// Refresh device labels and engine capabilities independently of catalog scans.
const READY_METADATA_REFRESH_INTERVAL: Duration = Duration::from_secs(5);

pub fn run(
    binary: PathBuf,
    workspaces: Vec<PathBuf>,
    database: PathBuf,
    identity: DeviceIdentity,
    server: String,
) -> Result<()> {
    let control = Arc::new(RemoteControl::default());
    let signal = control.clone();
    ctrlc::set_handler(move || signal.stopped.store(true, Ordering::Release))?;
    run_with_control(binary, workspaces, database, identity, server, control)
}

/// Embeddable Host; the owning application controls shutdown without installing
/// a second process-wide signal handler. Network connectivity is factual only.
pub fn run_with_control(
    binary: PathBuf,
    workspaces: Vec<PathBuf>,
    database: PathBuf,
    identity: DeviceIdentity,
    server: String,
    control: Arc<RemoteControl>,
) -> Result<()> {
    run_with_local_control(
        binary,
        workspaces,
        database,
        identity,
        Some(server),
        control,
        None,
        &crate::device_name::DeviceNameSource::default(),
    )
}

const MAX_PENDING_CONTROL_FRAMES: usize = 128;

fn enqueue_control_frame(
    control_tx: &SyncSender<NetworkSend>,
    pending_control: &mut std::collections::VecDeque<NetworkSend>,
    frame: NetworkSend,
) {
    if pending_control.is_empty() {
        match control_tx.try_send(frame) {
            Ok(()) => return,
            Err(mpsc::TrySendError::Full(unsent)) => {
                pending_control.push_back(unsent);
                return;
            }
            Err(mpsc::TrySendError::Disconnected(_)) => return,
        }
    }
    if pending_control.len() >= MAX_PENDING_CONTROL_FRAMES {
        pending_control.pop_front();
    }
    pending_control.push_back(frame);
}

fn flush_pending_control(
    control_tx: &SyncSender<NetworkSend>,
    pending_control: &mut std::collections::VecDeque<NetworkSend>,
) -> bool {
    let mut sent = false;
    while let Some(frame) = pending_control.pop_front() {
        match control_tx.try_send(frame) {
            Ok(()) => sent = true,
            Err(mpsc::TrySendError::Full(unsent)) => {
                pending_control.push_front(unsent);
                break;
            }
            Err(mpsc::TrySendError::Disconnected(_)) => {
                pending_control.clear();
                break;
            }
        }
    }
    sent
}

pub fn run_with_local_control(
    binary: PathBuf,
    workspaces: Vec<PathBuf>,
    database: PathBuf,
    identity: DeviceIdentity,
    server: Option<String>,
    control: Arc<RemoteControl>,
    local_channel: Option<LocalHostChannel>,
    device_name: &crate::device_name::DeviceNameSource,
) -> Result<()> {
    run_with_local_control_and_endpoints(
        binary,
        workspaces,
        database,
        identity,
        server,
        Vec::new(),
        Vec::new(),
        control,
        local_channel,
        device_name,
    )
}

#[allow(clippy::too_many_arguments)]
pub fn run_with_local_control_and_endpoints(
    binary: PathBuf,
    workspaces: Vec<PathBuf>,
    database: PathBuf,
    identity: DeviceIdentity,
    server: Option<String>,
    preferred_servers: Vec<String>,
    fallback_servers: Vec<String>,
    control: Arc<RemoteControl>,
    local_channel: Option<LocalHostChannel>,
    device_name: &crate::device_name::DeviceNameSource,
) -> Result<()> {
    let _cleanup = StopOnExit(control.clone());
    if control.stopped.load(Ordering::Acquire) {
        return Ok(());
    }
    let (url, bound_server) = match server {
        Some(ref s) if !s.trim().is_empty() && s != "local://agenthub" => {
            let validated = validate_server(s)?;
            (Some(validated.clone()), validated)
        }
        _ => (None, "local://agenthub".to_owned()),
    };
    let mut journal = RemoteJournal::open(database)?;
    journal.bind_identity(identity.device_id(), &bound_server)?;
    let mut effective_workspaces = workspaces.clone();
    if effective_workspaces.is_empty() {
        if let Ok(cwd) = std::env::current_dir() {
            effective_workspaces.push(cwd);
        }
    }
    if let Ok(persisted) = journal.load_authorized_workspaces() {
        for path in persisted {
            if effective_workspaces.len() >= 256 {
                break;
            }
            if !effective_workspaces.contains(&path) {
                effective_workspaces.push(path);
            }
        }
    }
    // Start the interactive Codex child and initial catalog/session discovery
    // asynchronously so the remote WebSocket connects within ~1 s of launch
    // instead of blocking up to ~10-30 s on cold provider/disk probes.
    let native = crate::remote_host::MultiProviderTransport::with_async_codex(
        binary.clone(),
        PROVIDER_RESPONSE_TIMEOUT,
    );
    let mut host = NativeSessionHost::new(native, effective_workspaces)
        .map_err(|error| anyhow::anyhow!(error.code))?;
    host.set_managed_process_idle_timeout(
        std::env::var("AGENTHUB_MANAGED_PROCESS_IDLE_SECONDS")
            .ok()
            .as_deref(),
    );
    let mut durable = DurableHost::new(host, journal)?;
    let mut catalog = CatalogWorker::new(Some(binary.clone()), durable.host.workspaces().to_vec());
    let mut cached_models: Option<Value> = None;
    let mut cached_discovery: Option<Value> = None;
    // The last discovery actually published to the Gateway. Starting at `None`
    // guarantees the first background `CatalogWorker` result immediately
    // publishes the full models + discovery + workspace_labels snapshot.
    let mut published_discovery: Option<[u8; 32]> = None;
    let mut published_structural: Option<[u8; 32]> = None;
    let mut published_models: Option<[u8; 32]> = None;
    let mut published_agents: Option<[u8; 32]> = None;
    let mut last_ready_publish = Instant::now();
    // The label last published in the `ready` frame, so a rename is detected
    // even when the session list is unchanged.
    let mut published_device_name = device_name.resolve();
    let mut last_discovery_refresh = Instant::now();
    // The scan version this loop last republished for. The scan pass bumps it
    // when a store changed, which is what turns the 60 s floor below into
    // "as soon as there is something new".
    let mut published_scan_version = crate::live::version();
    let mut last_metadata_refresh = Instant::now();
    if url.is_some() {
        let ready_payload = remote_ready_payload(
            &durable,
            Some(&binary),
            cached_models.as_ref(),
            cached_discovery.as_ref(),
            device_name,
        );
        published_agents = ready_payload
            .get("available_agents")
            .map(crate::collectors::json_sha256);
        durable.journal.enqueue_remote(&ready_payload)?;
    }
    control.ready.store(true, Ordering::Release);
    let command_seq = Arc::new(AtomicI64::new(durable.journal.received_command_seq()?));
    let (events_tx, events) = mpsc::sync_channel(1024);
    let (mut control_tx, control_rx) = mpsc::sync_channel(64);
    let (mut send_tx, send_rx) = mpsc::sync_channel(64);
    let mut pending_control = std::collections::VecDeque::<NetworkSend>::new();
    let host_generation = durable.host.generation().to_owned();
    let remote_generation = Arc::new(AtomicU64::new(u64::from(url.is_some())));
    let worker_stop = control.clone();
    let worker_seq = command_seq.clone();
    let mut current_server = url.clone();
    let mut refresh_requested = url.is_some();
    if let Some(target_url) = url {
        let events_tx_clone = events_tx.clone();
        let worker_remote_generation = remote_generation.clone();
        let worker_preferred = preferred_servers.clone();
        let worker_fallbacks = fallback_servers.clone();
        thread::spawn(move || {
            network_loop(
                NetworkLoopContext {
                    url: target_url,
                    preferred_urls: worker_preferred,
                    fallback_urls: worker_fallbacks,
                    identity,
                    host_generation,
                    command_seq: worker_seq,
                    control: worker_stop,
                    remote_generation: worker_remote_generation,
                    expected_generation: 1,
                },
                events_tx_clone,
                control_rx,
                send_rx,
            )
        });
    }
    let mut active = None;
    let mut offered = 0;
    let mut idle_ticks: u32 = 0;
    let mut pending_net: Vec<NetworkEvent> = Vec::new();
    let (plugin_tx, plugin_rx) = mpsc::channel::<PluginCommandTaskResult>();
    let plugin_pool = PluginWorkerPool::start(plugin_tx);
    let (fs_tx, fs_rx) = mpsc::channel::<FsCommandTaskResult>();
    let fs_pool = FsWorkerPool::start(fs_tx);
    let (insights_tx, insights_rx) = mpsc::channel::<InsightsCommandTaskResult>();
    let insights_pool = InsightsWorkerPool::start(insights_tx, Some(binary.clone()));
    let mut published_plugin_gen = crate::plugins::state_generation();
    while !control.stopped.load(Ordering::Acquire) {
        let polled_events = match durable.poll(current_server.is_some()) {
            Ok(events) => events,
            Err(error) => {
                if !durable.host.is_alive() {
                    control.stopped.store(true, Ordering::Release);
                    bail!("native_host_lost");
                }
                bail!(error);
            }
        };
        if !durable.host.is_alive() {
            control.stopped.store(true, Ordering::Release);
            bail!("native_host_lost");
        }
        // Broadcast events to local listeners if registered
        if !polled_events.is_empty()
            && let Some(ref local) = local_channel
            && let Ok(mut listeners) = local.listeners.lock()
        {
            listeners.retain(|_, listener| {
                let mut alive = true;
                for event in &polled_events {
                    if listener.try_send(event.clone()).is_err() {
                        alive = false;
                        break;
                    }
                }
                alive
            });
        }
        // Drain local commands
        if let Some(ref local) = local_channel {
            for _ in 0..32 {
                match local.receiver.try_recv() {
                    Ok(LocalHostCommand::Execute {
                        command,
                        respond_to,
                    }) => {
                        let changes_catalog = matches!(
                            &command.command,
                            crate::remote_host::RemoteAction::Connect { .. }
                                | crate::remote_host::RemoteAction::SetArchived { .. }
                                | crate::remote_host::RemoteAction::DetachSession
                        );
                        let result = durable
                            .handle_local_command(command)
                            .map_err(|err| err.to_string());
                        if changes_catalog
                            && result
                                .as_ref()
                                .is_ok_and(|receipt| receipt.status == "accepted")
                            && current_server.is_some()
                        {
                            let ready = remote_ready_payload(
                                &durable,
                                Some(&binary),
                                cached_models.as_ref(),
                                cached_discovery.as_ref(),
                                device_name,
                            );
                            if let Err(err) = durable.journal.enqueue_remote(&ready) {
                                eprintln!(
                                    "[Runner] Failed to enqueue ready payload after local command: {err}"
                                );
                                published_discovery = None;
                                published_structural = None;
                            }
                            refresh_requested = true;
                        }
                        let _ = respond_to.send(result);
                    }
                    Ok(LocalHostCommand::QuerySessions { respond_to }) => {
                        let _ = respond_to.send(durable.host.sessions());
                    }
                    Ok(LocalHostCommand::QuerySnapshot { respond_to }) => {
                        let _ =
                            respond_to.send(durable.snapshot().map_err(|error| error.to_string()));
                    }
                    Ok(LocalHostCommand::QueryEvents {
                        after_cursor,
                        limit,
                        respond_to,
                    }) => {
                        let result = durable
                            .events_after(after_cursor, limit)
                            .map_err(|error| error.to_string());
                        let _ = respond_to.send(result);
                    }
                    Ok(LocalHostCommand::QueryWorkspaces { respond_to }) => {
                        let _ = respond_to.send(durable.host.workspaces().to_vec());
                    }
                    Ok(LocalHostCommand::AuthorizeWorkspace {
                        workspace,
                        respond_to,
                    }) => {
                        let result = durable
                            .host
                            .authorize_workspace(workspace)
                            .map_err(|e| e.code);
                        if let Ok(ref authorized) = result
                            && let Err(err) = durable.journal.save_authorized_workspace(authorized)
                        {
                            eprintln!("[Runner] Failed to persist authorized workspace: {err}");
                        }
                        if result.is_ok() && current_server.is_some() {
                            let ready = remote_ready_payload(
                                &durable,
                                Some(&binary),
                                cached_models.as_ref(),
                                cached_discovery.as_ref(),
                                device_name,
                            );
                            if let Err(error) = durable.journal.enqueue_remote(&ready) {
                                let _ = respond_to.send(Err(error.to_string()));
                                continue;
                            }
                            refresh_requested = true;
                        }
                        let _ = respond_to.send(result);
                    }
                    Ok(LocalHostCommand::QueryGeneration { respond_to }) => {
                        let _ = respond_to.send(durable.host.generation().to_string());
                    }
                    Ok(LocalHostCommand::QueryModels { respond_to }) => {
                        catalog.query(CatalogQuery::Models, respond_to);
                    }
                    Ok(LocalHostCommand::Discover { respond_to }) => {
                        catalog.query(CatalogQuery::Discovery, respond_to);
                    }
                    Ok(LocalHostCommand::SetRemoteEnabled {
                        server_url,
                        identity: remote_identity,
                        respond_to,
                    }) => {
                        let res = (|| -> Result<bool> {
                            let validated = match server_url {
                                Some(server_url) => Some(validate_server(&server_url)?),
                                None => None,
                            };
                            let next_generation =
                                remote_generation.fetch_add(1, Ordering::SeqCst) + 1;
                            control.connected.store(false, Ordering::Release);
                            active = None;
                            offered = 0;
                            let Some(validated) = validated else {
                                current_server = None;
                                if let Err(err) = durable.journal.unbind_server() {
                                    eprintln!("[Runner] Failed to unbind journal server: {err}");
                                }
                                return Ok(false);
                            };
                            durable.journal.rebind_device_and_server(
                                remote_identity.device_id(),
                                &validated,
                            )?;
                            command_seq.store(0, Ordering::Release);
                            refresh_requested = true;
                            let ready_payload = remote_ready_payload(
                                &durable,
                                Some(&binary),
                                cached_models.as_ref(),
                                cached_discovery.as_ref(),
                                device_name,
                            );
                            durable.journal.enqueue_remote(&ready_payload)?;
                            current_server = Some(validated.clone());
                            let (new_control_tx, new_control_rx) = mpsc::sync_channel(64);
                            let (new_send_tx, new_send_rx) = mpsc::sync_channel(64);
                            control_tx = new_control_tx;
                            send_tx = new_send_tx;
                            pending_control.clear();
                            let events_tx_clone = events_tx.clone();
                            let worker_stop = control.clone();
                            let worker_seq = command_seq.clone();
                            let worker_remote_generation = remote_generation.clone();
                            let host_generation = durable.host.generation().to_owned();
                            let worker_preferred = preferred_servers.clone();
                            let worker_fallbacks = fallback_servers.clone();
                            thread::spawn(move || {
                                network_loop(
                                    NetworkLoopContext {
                                        url: validated,
                                        preferred_urls: worker_preferred,
                                        fallback_urls: worker_fallbacks,
                                        identity: remote_identity,
                                        host_generation,
                                        command_seq: worker_seq,
                                        control: worker_stop,
                                        remote_generation: worker_remote_generation,
                                        expected_generation: next_generation,
                                    },
                                    events_tx_clone,
                                    new_control_rx,
                                    new_send_rx,
                                )
                            });
                            Ok(true)
                        })();
                        let _ = respond_to.send(res.map_err(|e| e.to_string()));
                    }
                    Ok(LocalHostCommand::QueryStatus { respond_to }) => {
                        let _ = respond_to.send((
                            durable.host.generation().to_string(),
                            durable.host.workspaces().to_vec(),
                            current_server.is_some(),
                            control.connected.load(Ordering::Acquire),
                        ));
                    }
                    Err(mpsc::TryRecvError::Empty) => break,
                    Err(mpsc::TryRecvError::Disconnected) => break,
                }
            }
        }
        // Bound network work each tick and coalesce monotonic ACKs before hitting SQLite.
        let mut raw_net = std::mem::take(&mut pending_net);
        let remaining = 128usize.saturating_sub(raw_net.len());
        raw_net.extend(events.try_iter().take(remaining));
        let net_batch = coalesce_network_events(raw_net);
        let had_net = !net_batch.is_empty();
        for event in net_batch {
            let mut queue_control = |frame: NetworkSend| {
                enqueue_control_frame(&control_tx, &mut pending_control, frame);
            };
            handle_network_event_inner(
                event,
                remote_generation.load(Ordering::SeqCst),
                &mut durable,
                &control,
                &mut active,
                &mut offered,
                &mut queue_control,
                &command_seq,
                Some(&binary),
                cached_models.as_ref(),
                cached_discovery.as_ref(),
                device_name,
                Some(&plugin_pool),
                Some(&fs_pool),
                Some(&insights_pool),
            )?;
        }
        let mut sent_plugin_any = flush_pending_control(&control_tx, &mut pending_control);
        while let Ok(res) = plugin_rx.try_recv() {
            if active == Some(res.epoch) {
                enqueue_control_frame(
                    &control_tx,
                    &mut pending_control,
                    NetworkSend::Control(res.epoch, res.frame),
                );
                sent_plugin_any = true;
            }
        }
        while let Ok(res) = insights_rx.try_recv() {
            if active == Some(res.epoch) {
                enqueue_control_frame(
                    &control_tx,
                    &mut pending_control,
                    NetworkSend::InsightsResponse(res.epoch, res.frame),
                );
                sent_plugin_any = true;
            }
        }
        while let Ok(res) = fs_rx.try_recv() {
            if active != Some(res.epoch) {
                continue;
            }
            if let Some(canonical) = res.authorize_path {
                let (payload, authorized) =
                    finalize_select_workspace(&mut durable, &res.request_id, canonical);
                if authorized && current_server.is_some() {
                    let ready = remote_ready_payload(
                        &durable,
                        Some(&binary),
                        cached_models.as_ref(),
                        cached_discovery.as_ref(),
                        device_name,
                    );
                    if let Err(err) = durable.journal.enqueue_remote(&ready) {
                        eprintln!(
                            "[Runner] Failed to enqueue ready payload after workspace select: {err}"
                        );
                        refresh_requested = true;
                        published_discovery = None;
                        published_structural = None;
                    }
                }
                enqueue_control_frame(
                    &control_tx,
                    &mut pending_control,
                    NetworkSend::FsResponse(res.epoch, payload),
                );
                sent_plugin_any = true;
            } else if let Some(frame) = res.frame {
                enqueue_control_frame(
                    &control_tx,
                    &mut pending_control,
                    NetworkSend::FsResponse(res.epoch, frame),
                );
                sent_plugin_any = true;
            }
        }
        let current_plugin_gen = crate::plugins::state_generation();
        if current_plugin_gen != published_plugin_gen {
            published_plugin_gen = current_plugin_gen;
            refresh_requested = true;
            if current_server.is_some() {
                let ready_payload = remote_ready_payload(
                    &durable,
                    Some(&binary),
                    cached_models.as_ref(),
                    cached_discovery.as_ref(),
                    device_name,
                );
                published_agents = ready_payload
                    .get("available_agents")
                    .map(crate::collectors::json_sha256);
                durable.journal.enqueue_remote(&ready_payload)?;
            }
            if let Some(epoch) = active {
                let (plugins, reg_url) = crate::plugins::list_local_plugins_view_cached();
                let frame = build_plugin_state_frame(None, &reg_url, &plugins, true, None);
                enqueue_control_frame(
                    &control_tx,
                    &mut pending_control,
                    NetworkSend::Control(epoch, frame),
                );
                sent_plugin_any = true;
            }
        }
        // Re-read the provider's session list and republish it. The `ready`
        // frame is the only channel that carries discovered sessions, so a
        // startup discovery that failed — or a session created since the last
        // refresh — otherwise stayed invisible in the web console for the life
        // of the process. The republish is skipped when nothing changed, so
        // the outbox does not grow on every tick.
        // A scan pass that found a new session asks for the republish right
        // away, instead of leaving it to the 60 s floor. A store that changes
        // on every pass (a live transcript) is still bounded by the shorter
        // discovery floor below, so a busy session cannot push a full
        // snapshot to the Gateway once per tick.
        let scan_advanced = crate::live::version() != published_scan_version;
        let due = if scan_advanced {
            last_discovery_refresh.elapsed() >= DISCOVERY_CHANGE_FLOOR
        } else {
            last_discovery_refresh.elapsed() >= DISCOVERY_REFRESH_INTERVAL
        };
        if current_server.is_some() && (due || refresh_requested) && catalog.request() {
            refresh_requested = false;
            last_discovery_refresh = Instant::now();
            published_scan_version = crate::live::version();
        }
        let catalog_updated = if let Some(snapshot) = catalog.take_result() {
            if let Ok(discovery) = &snapshot.discovery {
                discovery.apply(&mut durable.host);
            }
            catalog.reply(&snapshot);
            if let Ok(models) = snapshot.models {
                cached_models = Some(models);
            }
            if let Ok(discovery) = snapshot.discovery {
                cached_discovery = sanitize_remote_discovery(Some(discovery.raw));
            }
            true
        } else {
            false
        };
        let metadata_due = last_metadata_refresh.elapsed() >= READY_METADATA_REFRESH_INTERVAL;
        if current_server.is_some() && (catalog_updated || metadata_due) {
            last_metadata_refresh = Instant::now();
            let current_name = device_name.resolve();
            let (plugins_view, _) = crate::plugins::list_local_plugins_view_cached();
            let next_agents = Value::Array(probe_available_agents(Some(&binary), &plugins_view));
            let decision = evaluate_ready_publish(
                cached_models.as_ref(),
                cached_discovery.as_ref(),
                Some(&next_agents),
                &published_models,
                &published_discovery,
                &published_structural,
                &published_agents,
                last_ready_publish,
            );
            if decision.publish || current_name != published_device_name {
                published_device_name = current_name;
                let ready_payload = remote_ready_payload(
                    &durable,
                    Some(&binary),
                    cached_models.as_ref(),
                    cached_discovery.as_ref(),
                    device_name,
                );
                published_models = decision.next_models_hash;
                published_discovery = decision.next_discovery_hash;
                published_structural = decision.next_structural_hash;
                published_agents = ready_payload
                    .get("available_agents")
                    .map(crate::collectors::json_sha256);
                last_ready_publish = Instant::now();
                durable.journal.enqueue_remote(&ready_payload)?;
            }
        }
        sent_plugin_any |= flush_pending_control(&control_tx, &mut pending_control);
        let mut sent_any = false;
        if let Some(epoch) = active {
            let pending = durable.journal.pending(offered, OUTBOUND_DRAIN_LIMIT)?;
            for (seq, payload) in pending {
                if send_tx
                    .try_send(NetworkSend::Data(epoch, seq, payload))
                    .is_err()
                {
                    break;
                }
                offered = seq;
                sent_any = true;
            }
        }
        let pause = if !polled_events.is_empty() || had_net || sent_any || sent_plugin_any {
            idle_ticks = 0;
            Duration::from_millis(2)
        } else {
            idle_ticks = idle_ticks.saturating_add(1);
            if idle_ticks < 8 {
                Duration::from_millis(12)
            } else {
                Duration::from_millis(25)
            }
        };
        if let Ok(first) = events.recv_timeout(pause) {
            pending_net.push(first);
        }
    }
    Ok(())
}
