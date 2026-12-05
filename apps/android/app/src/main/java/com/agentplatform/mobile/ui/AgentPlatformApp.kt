package com.agentplatform.mobile.ui

import androidx.activity.compose.BackHandler
import androidx.compose.animation.AnimatedContent
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.material3.DrawerValue
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalNavigationDrawer
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.rememberDrawerState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.saveable.rememberSaveableStateHolder
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.compose.ui.platform.LocalContext
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import com.agentplatform.mobile.AppController
import com.agentplatform.mobile.data.ConnectMode
import com.agentplatform.mobile.data.isCodexThreadId
import com.agentplatform.mobile.data.EngineKind
import com.agentplatform.mobile.data.ExecutionState
import com.agentplatform.mobile.data.GatewayStreamHub
import com.agentplatform.mobile.data.GatewayStreamSignal
import com.agentplatform.mobile.data.PendingApproval
import com.agentplatform.mobile.data.Snapshot
import com.agentplatform.mobile.data.describeGatewayError
import com.agentplatform.mobile.data.newHubSessionId
import com.agentplatform.mobile.data.optNullableString
import com.agentplatform.mobile.data.optStringOrEmpty
import com.agentplatform.mobile.notify.AgentMonitorService
import com.agentplatform.mobile.notify.AppVisibility
import com.agentplatform.mobile.notify.InAppAlert
import com.agentplatform.mobile.notify.SessionNotificationMonitor
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull
import org.json.JSONObject

// =========================================================================
// AgentHub adaptive mobile & tablet shell
// =========================================================================

internal const val DEST_SESSIONS = "sessions"
internal const val DEST_HOSTS = "hosts"
internal const val DEST_USAGE = "usage"
internal const val DEST_SETTINGS = "settings"

@Composable
fun AgentPlatformApp(
    controller: AppController,
    notificationMonitor: SessionNotificationMonitor? = null,
    pendingDeepLinkKey: String? = null,
    onDeepLinkConsumed: () -> Unit = {},
) {
    val ui = controller.state
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    val scope = rememberCoroutineScope()
    val sessionScreenState = key(ui.signedIn, ui.account?.userId) { rememberSaveableStateHolder() }

    var navigationEpoch by rememberSaveable { mutableLongStateOf(0L) }
    var destination by rememberSaveable { mutableStateOf(DEST_SESSIONS) }
    var hostsFromSettings by rememberSaveable { mutableStateOf(false) }
    var openSessionKey by rememberSaveable { mutableStateOf<String?>(null) }
    var launchHostId by rememberSaveable { mutableStateOf<String?>(null) }
    var inspectHostId by rememberSaveable { mutableStateOf<String?>(null) }
    var resumeDraft by rememberSaveable(stateSaver = ResumeDraftSaver) {
        mutableStateOf<ResumeDraft?>(null)
    }
    var providerFilterWire by rememberSaveable { mutableStateOf<String?>(null) }
    var refreshing by remember { mutableStateOf(false) }
    var launching by remember { mutableStateOf(false) }
    var resolvingApprovalId by remember { mutableStateOf<String?>(null) }
    var resumingCandidateKey by remember { mutableStateOf<String?>(null) }
    var seedTurn by remember { mutableStateOf<TurnSeed?>(null) }
    var pendingMeta by remember { mutableStateOf<PendingSessionMeta?>(null) }
    var activeToast by remember { mutableStateOf<InAppAlert?>(null) }
    val refreshWake = remember { Channel<Unit>(Channel.CONFLATED) }

    // Keep foreground active-session tracker synced so we never double-notify.
    DisposableEffect(openSessionKey) {
        AppVisibility.setActiveSession(openSessionKey)
        onDispose { AppVisibility.setActiveSession(null) }
    }

    LaunchedEffect(ui.signedIn, ui.config == null, ui.loggedOut) {
        if (!ui.signedIn && (ui.config == null || ui.loggedOut)) {
            openSessionKey = null
            launchHostId = null
            inspectHostId = null
            resumeDraft = null
            pendingMeta = null
            activeToast = null
            launching = false
            resumingCandidateKey = null
            resolvingApprovalId = null
        }
    }

    LaunchedEffect(notificationMonitor, ui.signedIn, ui.account?.userId) {
        if (!ui.signedIn) return@LaunchedEffect
        notificationMonitor?.inAppAlerts?.collect { alert ->
            activeToast = alert
        }
    }

    val refreshNow: () -> Unit = {
        if (!refreshing) {
            scope.launch {
                refreshing = true
                try {
                    controller.refresh()
                } finally {
                    refreshing = false
                }
            }
        }
    }

    val appCtx = LocalContext.current.applicationContext
    val appVisible by AppVisibility.visible.collectAsState()
    LaunchedEffect(appVisible, ui.signedIn, ui.notificationSettings, ui.config == null) {
        if (appVisible && ui.signedIn) {
            AgentMonitorService.sync(appCtx, ui.notificationSettings)
        } else if (ui.config == null) {
            AgentMonitorService.stop(appCtx)
        }
    }

    LaunchedEffect(controller, lifecycle, ui.signedIn, ui.config) {
        val cfg = ui.config?.takeIf { ui.signedIn && it.gatewayError() == null } ?: return@LaunchedEffect
        lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) {
            GatewayStreamHub.subscribe(cfg).collect { signal ->
                when (signal) {
                    is GatewayStreamSignal.Frame -> {
                        signal.frame.remoteEvent?.let { notificationMonitor?.onRemoteEvent(it, cfg) }
                        val ev = signal.frame.event
                        if (ev == "presence" || signal.frame.remoteEvent?.payloadType == "ready") {
                            refreshWake.trySend(Unit)
                        } else if (ev == "plugins") {
                            scope.launch { controller.loadPlugins(force = true) }
                        }
                    }
                    GatewayStreamSignal.Resync -> refreshWake.trySend(Unit)
                    is GatewayStreamSignal.AuthFailure ->
                        if (signal.status == 401) {
                            controller.handleSuspectedAuthExpired(describeGatewayError(signal.error))
                        }
                    else -> Unit
                }
            }
        }
    }

    LaunchedEffect(controller, lifecycle, ui.signedIn, openSessionKey) {
        if (!ui.signedIn) return@LaunchedEffect
        lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) {
            while (true) {
                refreshing = true
                try {
                    controller.refresh()
                } finally {
                    refreshing = false
                }
                val waiting =
                    controller.state.snapshot.sessions.any {
                        it.online && it.binding.executionState.waiting
                    }
                val watching = openSessionKey != null
                val pollDelayMs =
                    when {
                        watching && waiting -> 15_000L
                        watching -> 20_000L
                        waiting -> 4_000L
                        else -> 8_000L
                    }
                withTimeoutOrNull(pollDelayMs) { refreshWake.receive() }
            }
        }
    }

    val selected =
        openSessionKey?.let { key ->
            ui.snapshot.sessions.firstOrNull { it.key == key }
        }

    LaunchedEffect(selected?.key) {
        if (selected != null && pendingMeta?.key == selected.key) {
            pendingMeta = null
        }
    }

    // Also allow opening a freshly dispatched hubSessionId while the next snapshot poll is in flight.
    val pendingSelected =
        remember(openSessionKey, selected, pendingMeta, ui.snapshot) {
            if (selected != null) {
                selected
            } else {
                val key = openSessionKey ?: return@remember null
                val sep = key.indexOf('/')
                if (sep <= 0) return@remember null
                val rId = key.substring(0, sep)
                val hId = key.substring(sep + 1)
                val host = ui.snapshot.host(rId) ?: return@remember null
                pendingMeta
                    ?.takeIf { it.key == key }
                    ?.toPlaceholderRow(host)
                    ?: PendingSessionMeta(
                        runnerId = rId,
                        hubSessionId = hId,
                        readOnly = false,
                    ).toPlaceholderRow(host)
            }
        }

    val selectDestination: (String) -> Unit = {
        navigationEpoch += 1L
        destination = it
        hostsFromSettings = false
        openSessionKey = null
        launchHostId = null
        inspectHostId = null
        resumeDraft = null
        pendingMeta = null
        controller.clearError()
    }
    LaunchedEffect(pendingDeepLinkKey, ui.signedIn, ui.config) {
        val targetKey = pendingDeepLinkKey ?: return@LaunchedEffect
        if (!ui.signedIn) return@LaunchedEffect
        val epoch = navigationEpoch
        openNotificationSession(controller, targetKey, refreshWake, { epoch == navigationEpoch }) {
            selectDestination(DEST_SESSIONS)
            openSessionKey = targetKey
        }
        onDeepLinkConsumed()
    }

    val backFromDestination: () -> Unit = {
        selectDestination(
            if (destination == DEST_HOSTS && hostsFromSettings) DEST_SETTINGS else DEST_SESSIONS,
        )
    }

    BackHandler(enabled = openSessionKey != null || launchHostId != null || inspectHostId != null || resumeDraft != null) {
        navigationEpoch += 1L
        when {
            openSessionKey != null -> {
                openSessionKey = null
                pendingMeta = null
            }
            launchHostId != null -> launchHostId = null
            inspectHostId != null -> inspectHostId = null
            resumeDraft != null -> resumeDraft = null
        }
    }

    val attention = remember(ui.snapshot, ui.plugins) { buildAttentionQueue(ui.snapshot, ui.plugins.orEmpty()) }
    val activeOverview =
        remember(ui.snapshot, attention, ui.plugins) {
            buildActiveSessionsOverview(ui.snapshot, attention, ui.plugins.orEmpty())
        }
    val destinations =
        remember(attention.size, activeOverview.liveWorkCount) {
            listOf(
                NavigationDestination(DEST_SESSIONS, "会话", badge = attention.size),
                NavigationDestination(DEST_ACTIVE, "工作", badge = activeOverview.liveWorkCount),
                NavigationDestination(DEST_HOSTS, "电脑"),
                NavigationDestination(DEST_USAGE, "用量"),
                NavigationDestination(DEST_SETTINGS, "设置"),
            )
        }

    val quickResumeCandidate: (TreeEntry.Candidate) -> Unit = candidate@{ entry ->
        if (resumingCandidateKey != null) return@candidate
        val host = ui.snapshot.host(entry.runnerId)
        val codex = isCodexThreadId(entry.providerSessionId)
        val canCodexPreview = host?.codexSessionControl == true && codex
        val canUniversalPreview = host?.universalPreview == true || canCodexPreview
        val rawCandidate =
            host?.hello?.candidates?.firstOrNull { it.providerSessionId == entry.providerSessionId }
        val providerWire = rawCandidate?.provider ?: entry.provider.wire
        val existing =
            ui.snapshot.sessions.firstOrNull {
                it.runnerId == entry.runnerId &&
                    it.binding.providerSessionId == entry.providerSessionId
            }
        if (codex && !canCodexPreview) {
            if (existing != null) {
                navigationEpoch += 1L
                resumeDraft = null
                pendingMeta = null
                openSessionKey = existing.key
            } else {
                controller.reportError("请先更新这台电脑上的 AgentHub Runner。")
            }
            return@candidate
        }
        if (existing != null && existing.binding.controlConnected) {
            navigationEpoch += 1L
            controller.clearError()
            resumeDraft = null
            pendingMeta = null
            openSessionKey = existing.key
            return@candidate
        }
        if (host == null || !host.online) {
            if (entry.resumable) {
                resumeDraft =
                    ResumeDraft(
                        runnerId = entry.runnerId,
                        workspaceId = entry.workspaceId,
                        providerSessionId = entry.providerSessionId,
                    )
            } else {
                controller.reportError("电脑当前离线，暂时无法查看该外部会话。")
            }
            return@candidate
        }
        val wantReadOnly =
            !entry.resumable ||
                (rawCandidate?.executionState == ExecutionState.RUNNING && canUniversalPreview)
        if (wantReadOnly && !canUniversalPreview) {
            controller.reportError("请先更新这台电脑上的 AgentHub Runner，以支持只读预览。")
            return@candidate
        }
        val hubId = existing?.binding?.hubSessionId
            ?: entry.providerSessionId.takeIf(::isCodexThreadId) ?: newHubSessionId()
        // Clicking any discovered session defaults to zero-intrusion read-only PREVIEW
        // so viewing never spawns child processes or interrupts active desktop agents.
        val connectMode =
            if (codex || canUniversalPreview) ConnectMode.PREVIEW else ConnectMode.RESUME
        val meta =
            PendingSessionMeta(
                runnerId = host.runnerId,
                hubSessionId = hubId,
                providerSessionId = entry.providerSessionId,
                workspacePath = entry.workspaceId,
                providerWire = providerWire,
                title = entry.title,
                readOnly = wantReadOnly,
                controlConnected = connectMode != ConnectMode.PREVIEW && !wantReadOnly,
            )
        navigationEpoch += 1L
        val launchEpoch = navigationEpoch
        resumingCandidateKey = entry.key
        controller.clearError()
        dispatchQuickResumeWithFallback(
            controller = controller,
            scope = scope,
            host = host,
            entry = entry,
            hubId = hubId,
            connectMode = connectMode,
            canUniversalPreview = canUniversalPreview,
            meta = meta,
            launchEpoch = launchEpoch,
            currentEpoch = { navigationEpoch },
            onClearResuming = { resumingCandidateKey = null },
            onApplyOpen = { resolvedMeta ->
                resumeDraft = null
                pendingMeta = resolvedMeta
                openSessionKey = resolvedMeta.key
            },
            onFallbackDraft = { fallback -> resumeDraft = fallback },
        )
    }

    val resolveInlineApproval: (TreeEntry.Active, PendingApproval, Boolean) -> Unit =
        { entry, approval, approved ->
            if (resolvingApprovalId == null) {
                resolvingApprovalId = approval.approvalId
                controller.dispatch(
                    runnerId = entry.runnerId,
                    hubSessionId = entry.hubSessionId,
                    hostGeneration = approval.hostGeneration.ifBlank { null },
                    action =
                        JSONObject()
                            .put("action", "resolve_approval")
                            .put("approval_id", approval.approvalId)
                            .put("approved", approved),
                ) { res ->
                    resolvingApprovalId = null
                    res
                        .onSuccess { scope.launch { controller.refresh() } }
                        .onFailure { if (it !is CancellationException) controller.reportError(describeGatewayError(it)) }
                }
            }
        }

    val targetState =
        when {
            !ui.signedIn -> "gate"
            openSessionKey != null -> "session"
            launchHostId != null || resumeDraft != null -> "launch"
            inspectHostId != null -> "host_detail"
            else -> destination
        }

    BoxWithConstraints(
        modifier = Modifier.fillMaxSize().background(MaterialTheme.colorScheme.background),
    ) {
        val useSideRail = maxWidth >= 720.dp
        val drawerState = rememberDrawerState(DrawerValue.Closed)
        val openNavigation: (() -> Unit)? =
            if (useSideRail) null else ({ scope.launch { drawerState.open() } })

        BackHandler(
            enabled = ui.signedIn && !useSideRail && drawerState.isOpen,
        ) {
            scope.launch { drawerState.close() }
        }

        BackHandler(
            enabled =
                ui.signedIn && !useSideRail && !drawerState.isOpen &&
                    (targetState == DEST_ACTIVE || targetState == DEST_HOSTS || targetState == DEST_USAGE || targetState == DEST_SETTINGS),
            onBack = backFromDestination,
        )

        val screenContent: @Composable () -> Unit = {
            Row(Modifier.fillMaxSize()) {
                if (useSideRail && ui.signedIn) {
                    SideNavigationRail(
                        destinations = destinations,
                        current = destination,
                        onSelect = selectDestination,
                    )
                }

                Box(
                    Modifier.weight(1f).fillMaxHeight(),
                    contentAlignment = Alignment.TopCenter,
                ) {
                    AnimatedContent(
                        targetState = targetState,
                        transitionSpec = {
                            screenTransitionSpec(
                                from = initialState,
                                to = targetState,
                                useSideRail = useSideRail,
                            )
                        },
                        label = "screen",
                    ) { target ->
                        Box(
                            modifier =
                                Modifier
                                    .fillMaxSize()
                                    .background(MaterialTheme.colorScheme.background)
                                    .then(
                                        if (target != "session" && target != "launch") {
                                            Modifier.ambientHalo(strength = if (ui.appearancePrefs.acrylicGlass) 1.75f else 1f)
                                        } else {
                                            Modifier
                                        },
                                    ),
                        ) {
                            when (target) {
                            "gate" -> AuthGate(controller)
                            "session" -> {
                                val client = controller.gateway
                                val activeRow = pendingSelected
                                if (client != null && activeRow != null) {
                                    key(activeRow.key) {
                                        RemoteScreen(
                                            gateway = client,
                                            controller = controller,
                                            session = activeRow,
                                            hostGeneration =
                                                ui.snapshot
                                                    .host(activeRow.runnerId)
                                                    ?.hostGeneration
                                                    .orEmpty(),
                                            onBack = {
                                                navigationEpoch += 1L
                                                openSessionKey = null
                                                pendingMeta = null
                                            },
                                            onSwitchSession = { nextKey ->
                                                navigationEpoch += 1L
                                                pendingMeta = null
                                                openSessionKey = nextKey
                                            },
                                            pendingReadOnly =
                                                pendingMeta?.takeIf { it.key == activeRow.key }?.readOnly == true,
                                            seedTurn = seedTurn,
                                            onSeedConsumed = {
                                                if (seedTurn?.targetSessionKey == activeRow.key) {
                                                    seedTurn = null
                                                }
                                            },
                                        )
                                    }
                                } else if (ui.lastUpdatedAt == null) {
                                    PendingSessionRecoveryBox(
                                        loading = ui.loading || refreshing,
                                        error = ui.error,
                                        onRetry = refreshNow,
                                        onBack = {
                                            navigationEpoch += 1L
                                            openSessionKey = null
                                            pendingMeta = null
                                        },
                                    )
                                } else {
                                    LaunchedEffect(Unit) {
                                        openSessionKey = null
                                        pendingMeta = null
                                    }
                                }
                            }
                            "launch" -> {
                                val hostId = launchHostId ?: resumeDraft?.runnerId
                                val host = hostId?.let { ui.snapshot.host(it) }
                                val availableHosts = ui.snapshot.hosts.filter { !it.revoked }
                                if (host != null) {
                                    LaunchScreen(
                                        controller = controller,
                                        initialHost = host,
                                        allHosts = availableHosts,
                                        initialEngineWire = providerFilterWire,
                                        submitting = launching,
                                        error = ui.error,
                                        resumeFrom = resumeDraft,
                                        onBack = {
                                            navigationEpoch += 1L
                                            launchHostId = null
                                            resumeDraft = null
                                        },
                                        onLaunch = { targetRunnerId, command, hubId, firstPrompt, seed ->
                                            val targetHost = ui.snapshot.host(targetRunnerId) ?: host
                                            val launchedKey = "${targetHost.runnerId}/$hubId"
                                            navigationEpoch += 1L
                                            val launchEpoch = navigationEpoch
                                            launching = true
                                            controller.dispatchSessionLaunch(
                                                scope = scope,
                                                runnerId = targetHost.runnerId,
                                                hubSessionId = hubId,
                                                hostGeneration = targetHost.hostGeneration.ifBlank { null },
                                                action = command,
                                                firstPrompt = firstPrompt,
                                            ) { result ->
                                                launching = false
                                                result
                                                    .onSuccess {
                                                        if (!shouldApplyAsyncNavigation(launchEpoch, navigationEpoch)) {
                                                            scope.launch { controller.refresh() }
                                                            return@onSuccess
                                                        }
                                                        launchHostId = null
                                                        resumeDraft = null
                                                        seedTurn = seed.copy(targetSessionKey = launchedKey)
                                                        val launchMode = command.optStringOrEmpty("mode")
                                                        pendingMeta =
                                                            PendingSessionMeta(
                                                                runnerId = targetHost.runnerId,
                                                                hubSessionId = hubId,
                                                                providerSessionId = command.optStringOrEmpty("provider_session_id"),
                                                                workspacePath = command.optStringOrEmpty("workspace_path"),
                                                                providerWire = command.optNullableString("agent_type"),
                                                                readOnly = launchMode == "preview",
                                                                controlConnected = launchMode != "preview",
                                                            )
                                                        openSessionKey = launchedKey
                                                        scope.launch { controller.refresh() }
                                                    }
                                                    .onFailure {
                                                        if (it !is CancellationException) {
                                                            controller.reportError(describeGatewayError(it))
                                                        }
                                                    }
                                            }
                                        },
                                    )
                                } else {
                                    LaunchedEffect(Unit) {
                                        launchHostId = null
                                        resumeDraft = null
                                    }
                                }
                            }
                            DEST_SESSIONS ->
                                CenteredDestinationBox(920.dp) {
                                    sessionScreenState.SaveableStateProvider(DEST_SESSIONS) {
                                            SessionsScreen(
                                                snapshot = ui.snapshot,
                                                attention = attention,
                                                enabledPluginIds = ui.enabledPluginIds,
                                                loading = ui.loading && ui.snapshot === Snapshot.Empty,
                                                refreshing = refreshing,
                                                resumingKey = resumingCandidateKey,
                                                resolvingApprovalId = resolvingApprovalId,
                                                error = ui.error,
                                                providerFilter =
                                                    providerFilterWire?.let { EngineKind.fromWire(it) },
                                                onFilterChange = { providerFilterWire = it?.wire },
                                                onOpenEntry = { entry ->
                                                    if (entry is TreeEntry.Active) {
                                                        navigationEpoch += 1L
                                                        controller.clearError()
                                                        openSessionKey = entryKeyOf(entry)
                                                    } else if (entry is TreeEntry.Candidate) {
                                                        quickResumeCandidate(entry)
                                                    }
                                                },
                                                onConfigureResume = { entry ->
                                                    resumeDraft = ResumeDraft(entry.runnerId, entry.workspaceId, entry.providerSessionId)
                                                    controller.clearError()
                                                },
                                                onResolveApproval = resolveInlineApproval,
                                                onLaunchNew = { runnerId -> launchHostId = runnerId; controller.clearError() },
                                                onOpenHost = { selectDestination(DEST_HOSTS) },
                                                onOpenNavigation = openNavigation,
                                                onOpenActive = { selectDestination(DEST_ACTIVE) },
                                            onRefresh = refreshNow,
                                            plugins = ui.plugins.orEmpty(),
                                        )
                                    }
                                }
                            DEST_ACTIVE ->
                                ActiveSessionsDestination(
                                    snapshot = ui.snapshot,
                                    attention = attention,
                                    plugins = ui.plugins.orEmpty(),
                                    refreshing = refreshing,
                                    resumingKey = resumingCandidateKey,
                                    resolvingApprovalId = resolvingApprovalId,
                                    error = ui.error,
                                    onOpenEntry = { entry ->
                                        if (entry is TreeEntry.Active) {
                                            navigationEpoch += 1L; controller.clearError(); openSessionKey = entryKeyOf(entry)
                                        } else if (entry is TreeEntry.Candidate) quickResumeCandidate(entry)
                                    },
                                    onResolveApproval = resolveInlineApproval,
                                    onOpenAllSessions = { selectDestination(DEST_SESSIONS) },
                                    onRefresh = refreshNow,
                                    onBack = if (useSideRail) null else backFromDestination,
                                )
                            "host_detail" -> {
                                val host = inspectHostId?.let { ui.snapshot.host(it) }
                                if (host != null) {
                                    CenteredDestinationBox(920.dp) {
                                        HostDetailScreen(
                                            controller = controller,
                                            host = host,
                                            onBack = { inspectHostId = null },
                                            onLaunch = { runnerId ->
                                                inspectHostId = null
                                                launchHostId = runnerId
                                            },
                                        )
                                    }
                                } else {
                                    LaunchedEffect(Unit) { inspectHostId = null }
                                }
                            }
                            DEST_USAGE ->
                                CenteredDestinationBox(920.dp) {
                                    UsageOverviewScreen(
                                        controller = controller,
                                        snapshot = ui.snapshot,
                                        onOpenHostDetail = { runnerId -> inspectHostId = runnerId },
                                        onBack = if (useSideRail) null else backFromDestination,
                                    )
                                }
                            DEST_HOSTS ->
                                CenteredDestinationBox(920.dp) {
                                    HostsScreen(
                                        controller = controller,
                                        snapshot = ui.snapshot,
                                        loading = ui.loading && ui.snapshot === Snapshot.Empty,
                                        resumingKey = resumingCandidateKey,
                                        error = ui.error,
                                        onOpenSession = { key ->
                                            navigationEpoch += 1L
                                            pendingMeta = null
                                            openSessionKey = key
                                        },
                                        onOpenCandidate = quickResumeCandidate,
                                        onOpenAllSessions = { selectDestination(DEST_SESSIONS) },
                                        onOpenDetail = { runnerId -> inspectHostId = runnerId },
                                        onLaunch = { runnerId -> launchHostId = runnerId },
                                        onRefresh = refreshNow,
                                        onBack = if (useSideRail) null else backFromDestination,
                                    )
                                }
                            else ->
                                CenteredDestinationBox(840.dp) {
                                    SettingsScreen(
                                        controller = controller,
                                        account = ui.account,
                                        config = ui.config,
                                        appearance = ui.appearance,
                                        onBack = if (useSideRail) null else backFromDestination,
                                        onOpenHosts = {
                                            selectDestination(DEST_HOSTS)
                                            hostsFromSettings = true
                                        },
                                    )
                                }
                        }
                        }
                    }
                }
            }
        }

        LaunchedEffect(ui.signedIn) {
            if (!ui.signedIn && drawerState.isOpen) {
                drawerState.close()
            }
        }
        if (useSideRail) {
            screenContent()
        } else {
            val openDestination: (String) -> Unit = {
                selectDestination(it)
                scope.launch { drawerState.close() }
            }
            ModalNavigationDrawer(
                drawerState = drawerState,
                gesturesEnabled = ui.signedIn && drawerState.isOpen,
                scrimColor = MaterialTheme.colorScheme.scrim.copy(alpha = 0.22f),
                drawerContent = {
                    if (ui.signedIn) {
                        MobileNavigationSheet(
                            drawerState = drawerState,
                            width = (maxWidth * 0.85f).coerceAtMost(360.dp),
                            current = destination,
                            waitingCount = attention.size,
                            workingCount = activeOverview.liveWorkCount,
                            deviceCount = ui.snapshot.hosts.count { !it.revoked },
                            account = ui.account,
                            onSelect = openDestination,
                        )
                    }
                },
                content = screenContent,
            )
        }

        InAppAttentionToast(
            alert = activeToast,
            onOpenSession = { targetKey ->
                navigationEpoch += 1L
                launchHostId = null
                resumeDraft = null
                openSessionKey = targetKey
            },
            onDismiss = { activeToast = null },
            modifier = Modifier.align(Alignment.TopCenter),
        )
    }
}
@Composable
private fun CenteredDestinationBox(
    maxWidth: androidx.compose.ui.unit.Dp,
    content: @Composable () -> Unit,
) {
    Box(modifier = Modifier.fillMaxSize(), contentAlignment = Alignment.TopCenter) {
        Box(Modifier.widthIn(max = maxWidth).fillMaxSize()) { content() }
    }
}

// AuthGate, GatewayField, and ScreenHeader live in AuthGateScreen.kt
