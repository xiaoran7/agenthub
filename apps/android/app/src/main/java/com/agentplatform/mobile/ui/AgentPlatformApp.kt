package com.agentplatform.mobile.ui

import androidx.activity.compose.BackHandler
import androidx.compose.animation.AnimatedContent
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.consumeWindowInsets
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.only
import androidx.compose.material3.MaterialTheme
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
import com.agentplatform.mobile.data.liveBindingOrNull
import com.agentplatform.mobile.data.shouldWakeSnapshotRefresh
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
            destination = DEST_SESSIONS
            hostsFromSettings = false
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
    SyncNotificationsAndPermissionEffect(signedIn = ui.signedIn, config = ui.config, settings = ui.notificationSettings)
    val appVisible by AppVisibility.visible.collectAsState()
    LaunchedEffect(appVisible, ui.signedIn, ui.notificationSettings, ui.config == null) {
        if (appVisible && ui.signedIn) {
            AgentMonitorService.sync(appCtx, ui.notificationSettings)
        } else if (ui.config == null) {
            AgentMonitorService.stop(appCtx)
        }
    }

    // Keep the shared SSE connection subscribed across background transitions so
    // switching apps never drops the socket or loses live binding/event updates.
    LaunchedEffect(controller, ui.signedIn, ui.config) {
        val cfg = ui.config?.takeIf { ui.signedIn && it.gatewayError() == null } ?: return@LaunchedEffect
        GatewayStreamHub.subscribe(cfg).collect { signal ->
            when (signal) {
                is GatewayStreamSignal.Frame -> {
                    val rev = signal.frame.remoteEvent
                    rev?.let { notificationMonitor?.onRemoteEvent(it, cfg) }
                    val liveRunnerId = signal.frame.runnerId ?: rev?.runnerId
                    if (rev != null && !liveRunnerId.isNullOrBlank()) {
                        controller.applyLiveRemoteEvent(liveRunnerId, rev, rev.liveBindingOrNull())
                    }
                    if (shouldWakeSnapshotRefresh(signal.frame)) {
                        refreshWake.trySend(Unit)
                    } else if (signal.frame.event == "plugins") {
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
        val openNow = connectMode == ConnectMode.PREVIEW
        controller.clearError()
        if (openNow) {
            resumeDraft = null
            pendingMeta = meta
            openSessionKey = meta.key
        } else {
            resumingCandidateKey = entry.key
        }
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
            openedImmediately = openNow,
            onClearResuming = { resumingCandidateKey = null },
            onApplyOpen = { resolvedMeta ->
                resumeDraft = null
                pendingMeta = resolvedMeta
                openSessionKey = resolvedMeta.key
            },
            onFallbackDraft = { fallback ->
                openSessionKey = null
                pendingMeta = null
                resumeDraft = fallback
            },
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
                        .onSuccess {
                            controller.markApprovalResolvedOptimistically(entry.runnerId, approval.approvalId)
                            scope.launch {
                                controller.refresh()
                                kotlinx.coroutines.delay(900L)
                                controller.refresh()
                            }
                        }
                        .onFailure { err ->
                            if ((err as? com.agentplatform.mobile.data.GatewayException)?.code == "approval_not_pending") {
                                controller.markApprovalResolvedOptimistically(entry.runnerId, approval.approvalId)
                            }
                            if (err !is CancellationException) controller.reportError(describeGatewayError(err))
                        }
                }
            }
        }

    if (!ui.signedIn) {
        Box(
            Modifier.fillMaxSize().background(MaterialTheme.colorScheme.background)
                .ambientHalo(strength = if (ui.appearancePrefs.acrylicGlass) 1.75f else 1f),
        ) { AuthGate(controller) }
    } else {
        key(ui.account?.userId) {
        val sessionScreenState = rememberSaveableStateHolder()
        val targetState =
            when {
                openSessionKey != null -> "session"
                launchHostId != null || resumeDraft != null -> "launch"
                inspectHostId != null -> "host_detail"
                else -> destination
            }

        BoxWithConstraints(
            modifier = Modifier.fillMaxSize().background(MaterialTheme.colorScheme.background),
        ) {
        val useSideRail = maxWidth >= 720.dp
        val showBottomBar = ui.signedIn && !useSideRail && targetState in TOP_LEVEL_DESTINATIONS

        BackHandler(
            enabled =
                ui.signedIn && !useSideRail &&
                    (targetState == DEST_ACTIVE || targetState == DEST_HOSTS || targetState == DEST_USAGE || targetState == DEST_SETTINGS),
            onBack = backFromDestination,
        )

        Column(Modifier.fillMaxSize()) {
            Row(
                Modifier
                    .weight(1f)
                    .fillMaxWidth()
                    .then(
                        if (showBottomBar) {
                            Modifier.consumeWindowInsets(
                                WindowInsets.navigationBars.only(WindowInsetsSides.Bottom),
                            )
                        } else {
                            Modifier
                        },
                    ),
            ) {
                if (useSideRail) SideNavigationRail(destinations = destinations, current = destination, onSelect = selectDestination)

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
                                            onOpenCandidate = quickResumeCandidate,
                                            onResolveInlineApproval = resolveInlineApproval,
                                            resolvingApprovalId = resolvingApprovalId,
                                            onLaunchNew = { targetRunnerId ->
                                                navigationEpoch += 1L
                                                openSessionKey = null
                                                pendingMeta = null
                                                launchHostId = targetRunnerId
                                                controller.clearError()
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
                                            val draftKeyToClear = launchDraftKey(targetHost.runnerId, resumeDraft?.providerSessionId)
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
                                                    .onSuccess { receipt ->
                                                        controller.draftStore?.clear(draftKeyToClear)
                                                        if (!shouldApplyAsyncNavigation(launchEpoch, navigationEpoch)) {
                                                            scope.launch { controller.refresh() }
                                                            return@onSuccess
                                                        }
                                                        launchHostId = null; resumeDraft = null
                                                        seedTurn =
                                                            buildLaunchTurnSeed(
                                                                seed = seed,
                                                                launchedKey = launchedKey,
                                                                command = command,
                                                                firstPrompt = firstPrompt,
                                                                supportsConnectInitialPrompt = targetHost.connectInitialPrompt,
                                                                clientCmdId = receipt.clientCmdId,
                                                            )
                                                        pendingMeta = buildLaunchPendingMeta(targetHost.runnerId, hubId, command)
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
                                                onOpenNavigation = null,
                                                onOpenActive = { selectDestination(DEST_ACTIVE) },
                                            onRefresh = refreshNow,
                                            plugins = ui.plugins.orEmpty(),
                                        )
                                    }
                                }
                            DEST_ACTIVE ->
                                sessionScreenState.SaveableStateProvider(DEST_ACTIVE) {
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
                                        onBack = null,
                                    )
                                }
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
                                    sessionScreenState.SaveableStateProvider(DEST_USAGE) {
                                        UsageOverviewScreen(
                                            controller = controller,
                                            snapshot = ui.snapshot,
                                            onOpenHostDetail = { runnerId -> inspectHostId = runnerId },
                                            onBack = null,
                                        )
                                    }
                                }
                            DEST_HOSTS ->
                                CenteredDestinationBox(920.dp) {
                                    sessionScreenState.SaveableStateProvider(DEST_HOSTS) {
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
                                            onBack = if (!useSideRail && hostsFromSettings) backFromDestination else null,
                                        )
                                    }
                                }
                            else ->
                                CenteredDestinationBox(840.dp) {
                                    sessionScreenState.SaveableStateProvider(DEST_SETTINGS) {
                                        SettingsScreen(
                                            controller = controller,
                                            account = ui.account,
                                            config = ui.config,
                                            appearance = ui.appearance,
                                            onBack = null,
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
            if (showBottomBar) MobileBottomBar(destinations = destinations, current = destination, onSelect = selectDestination)
        }

        InAppAttentionToast(
            alert = activeToast,
            onOpenSession = { targetKey -> navigationEpoch += 1L; launchHostId = null; resumeDraft = null; openSessionKey = targetKey },
            onDismiss = { activeToast = null },
            modifier = Modifier.align(Alignment.TopCenter),
        )
        }
        }
    }
}

// AuthGate and GatewayField live in AuthGateScreen.kt
