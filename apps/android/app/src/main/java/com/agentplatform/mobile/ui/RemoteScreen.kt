package com.agentplatform.mobile.ui

import android.net.Uri
import androidx.activity.compose.BackHandler
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalHapticFeedback
import com.agentplatform.mobile.AppController
import com.agentplatform.mobile.data.AgentGateway
import com.agentplatform.mobile.data.ComposerMode
import com.agentplatform.mobile.data.ConnectMode
import com.agentplatform.mobile.data.EffortLevel
import com.agentplatform.mobile.data.EventWindow
import com.agentplatform.mobile.data.ExecutionState
import com.agentplatform.mobile.data.ModelCatalog
import com.agentplatform.mobile.data.PermissionMode
import com.agentplatform.mobile.data.QueuedPromptDraft
import com.agentplatform.mobile.data.RemoteAttachment
import com.agentplatform.mobile.data.RemoteBinding
import com.agentplatform.mobile.data.RemoteCommandRecord
import com.agentplatform.mobile.data.RemoteEvent
import com.agentplatform.mobile.data.RemoteSessionRow
import com.agentplatform.mobile.data.SandboxMode
import com.agentplatform.mobile.data.SessionPhase
import com.agentplatform.mobile.data.connectCommand
import com.agentplatform.mobile.data.detachSessionCommand
import com.agentplatform.mobile.data.releaseControlCommand
import com.agentplatform.mobile.data.describeGatewayError
import com.agentplatform.mobile.data.formatPromptTextWithNonImageAttachments
import com.agentplatform.mobile.data.isExternalReadOnlySession
import com.agentplatform.mobile.data.shouldClearReadOnlyFallback
import com.agentplatform.mobile.data.displayEngineLabel
import com.agentplatform.mobile.data.engineOfSession
import com.agentplatform.mobile.data.isCodexThreadId
import com.agentplatform.mobile.data.isProviderKnown
import com.agentplatform.mobile.data.matchCatalogModel
import com.agentplatform.mobile.data.modelsForEngine
import com.agentplatform.mobile.data.optStringOrEmpty
import com.agentplatform.mobile.data.sendPromptCommand
import java.util.UUID
import java.util.concurrent.atomic.AtomicLong
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.launch
import org.json.JSONObject

// =========================================================================
// Remote session screen: live SSE + cursor stream, queueing, & reconnect
// =========================================================================

@Composable
internal fun RemoteScreen(
    gateway: AgentGateway,
    controller: AppController,
    session: RemoteSessionRow,
    hostGeneration: String,
    onBack: () -> Unit,
    onSwitchSession: (String) -> Unit = {},
    onOpenCandidate: ((TreeEntry.Candidate) -> Unit)? = null,
    onResolveInlineApproval: ((TreeEntry.Active, com.agentplatform.mobile.data.PendingApproval, Boolean) -> Unit)? = null,
    resolvingApprovalId: String? = null,
    onLaunchNew: ((String) -> Unit)? = null,
    pendingReadOnly: Boolean = false,
    seedTurn: TurnSeed? = null,
    onSeedConsumed: () -> Unit = {},
) {
    BackHandler(enabled = true) { onBack() }

    val scope = rememberCoroutineScope()
    val context = LocalContext.current
    val haptics = LocalHapticFeedback.current
    val hapticsEnabled = LocalHapticsEnabled.current
    val binding = session.binding
    val hubId = binding.hubSessionId
    val runnerId = session.runnerId
    val sessionKey = "$runnerId/$hubId"

    val prefs = controller.state.appearancePrefs
    val boot = rememberSessionBootstrap(controller, gateway, runnerId, hubId, prefs.showToolActivity)
    val window = boot.window
    val syncDetailCursorRef = remember(gateway, runnerId, hubId) { AtomicLong(boot.initialDetailCursor) }
    val wakeChannel = remember(gateway, runnerId, hubId) { Channel<Unit>(Channel.CONFLATED) }
    val eventsFlow = remember(gateway, runnerId, hubId) { MutableStateFlow(boot.initialEvents) }
    val commandsFlow = remember(gateway, runnerId, hubId) { MutableStateFlow(boot.initialCommands) }
    var commands by remember(gateway, runnerId, hubId) { mutableStateOf(boot.initialCommands) }
    var seeded by remember(gateway, runnerId, hubId) { mutableStateOf(boot.initiallySeeded) }
    var seedError by remember(gateway, runnerId, hubId) { mutableStateOf("") }; var actionError by remember(gateway, runnerId, hubId) { mutableStateOf("") }
    var sending by remember(gateway, runnerId, hubId) { mutableStateOf(false) }; var reconnecting by remember(gateway, runnerId, hubId) { mutableStateOf(false) }
    var takeoverCommandId by remember(gateway, runnerId, hubId) { mutableStateOf<String?>(null) }; var takeoverGeneration by remember(gateway, runnerId, hubId) { mutableStateOf<String?>(null) }
    var autoReconnectKey by remember(gateway, runnerId, hubId) { mutableStateOf("") }; var attaching by remember(gateway, runnerId, hubId) { mutableStateOf(false) }
    var submittingQuestionIds by remember(gateway, runnerId, hubId) { mutableStateOf(emptySet<String>()) }; var submittingApprovalIds by remember(gateway, runnerId, hubId) { mutableStateOf(emptySet<String>()) }
    var declineFeedbackRecovery by remember(gateway, runnerId, hubId) { mutableStateOf<DeclineFeedbackRecoveryState?>(null) }
    var draft by rememberSaveable(runnerId, hubId) {
        mutableStateOf(controller.draftStore?.get(sessionKey).orEmpty())
    }
    val matchingSeed = seedTurn?.forSession(sessionKey)
    val initialPromptKey = controller.initialPromptKey(sessionKey)
    val promptQueue = rememberRemotePromptQueue(initialPromptKey, controller.draftStore) { actionError = it }
    val queuedPrompt = promptQueue.current
    var handledRejectedCommandIds by remember(runnerId, hubId) { mutableStateOf(emptySet<String>()) }; var failedQueueIds by remember(runnerId, hubId) { mutableStateOf(emptySet<String>()) }
    var manualInterruptPending by remember(gateway, runnerId, hubId) { mutableStateOf(false) }; var wasBusy by remember(gateway, runnerId, hubId) { mutableStateOf(false) }
    var optimisticPrompts by remember(runnerId, hubId) {
        mutableStateOf(initialOptimisticPromptsForLaunch(matchingSeed, hubId, boot.initiallySeeded))
    }
    var dismissedFailure by remember(gateway, runnerId, hubId) { mutableStateOf<String?>(null) }
    var showUsage by remember { mutableStateOf(false) }; var showSettingsSheet by remember { mutableStateOf(false) }
    var showQuickKeys by remember { mutableStateOf(false) }; var showFindBar by remember(runnerId, hubId) { mutableStateOf(false) }
    var findQuery by remember(runnerId, hubId) { mutableStateOf("") }; var findMatchIndex by remember(runnerId, hubId) { mutableIntStateOf(0) }

    var effort by rememberSaveable(runnerId, hubId) { mutableStateOf(matchingSeed?.effort ?: EffortLevel.DEFAULT) }
    var model by rememberSaveable(runnerId, hubId) { mutableStateOf(matchingSeed?.model.orEmpty()) }
    var modelExplicitlyCleared by remember(gateway, runnerId, hubId) { mutableStateOf(false) }
    var permissionMode by rememberSaveable(runnerId, hubId) { mutableStateOf(matchingSeed?.permissionMode ?: PermissionMode.DEFAULT) }
    var permissionModeTouched by rememberSaveable(runnerId, hubId) { mutableStateOf(matchingSeed?.permissionTouched == true) }
    var attachments by remember(gateway, runnerId, hubId) { mutableStateOf(emptyList<RemoteAttachment>()) }; var attachmentNotice by remember(gateway, runnerId, hubId) { mutableStateOf<String?>(null) }
    var detailBinding by remember(gateway, runnerId, hubId) { mutableStateOf(boot.initialDetailBinding) }; var detailProvider by remember(gateway, runnerId, hubId) { mutableStateOf(boot.initialDetailProvider) }
    var detailBindingUpdatedAtMs by remember(gateway, runnerId, hubId) { mutableStateOf(boot.initialDetailFetchedAtMs) }
    var readOnlyFallback by remember(gateway, runnerId, hubId) { mutableStateOf(pendingReadOnly) }; var previewAttemptKey by remember(gateway, runnerId, hubId) { mutableStateOf("") }
    var persistedDraft by remember(sessionKey) { mutableStateOf(draft) }
    val transcriptScroll = rememberRemoteTranscriptScroll(sessionKey, boot.initialScrollIndex)

    fun clearDraftAndAttachments() {
        draft = ""
        persistedDraft = ""
        attachments = emptyList()
        scope.launch(Dispatchers.IO) { controller.draftStore?.clear(sessionKey) }
    }

    RemoteDraftPersistEffect(sessionKey, draft, persistedDraft, controller.draftStore) { persistedDraft = it }

    RemoteQueueReceiptEffect(
        queuedPrompt = queuedPrompt,
        commands = commands,
        onAccepted = { cid ->
            failedQueueIds = failedQueueIds - cid
            promptQueue.replace(null)
        },
        onRejected = { staged, nextId ->
            failedQueueIds = failedQueueIds - staged.clientCmdId + nextId
            promptQueue.replace(staged.copy(clientCmdId = nextId, submission = null, sendWhenConnected = false))
        },
    )
    LaunchedEffect(matchingSeed) { if (matchingSeed != null) onSeedConsumed() }

    val publishedSession = controller.state.snapshot.session(runnerId, hubId)
    val current = publishedSession ?: session
    val generation = hostGeneration.ifBlank { current.binding.hostGeneration }
    val queueRecoveryGeneration =
        generation.takeIf { it.isNotBlank() && queuedPrompt != null && queuedPrompt.hostGeneration != it }
    val authoritativeDetailBinding = detailBinding?.takeIf { it.hostGeneration == generation }
    val snapshotUpdatedAtMs = controller.state.lastUpdatedAt?.toEpochMilli() ?: 0L
    val liveBinding =
        if (authoritativeDetailBinding != null && (publishedSession == null || detailBindingUpdatedAtMs >= snapshotUpdatedAtMs)) {
            authoritativeDetailBinding
        } else current.binding
    LaunchedEffect(publishedSession?.binding) {
        val sb = publishedSession?.binding ?: return@LaunchedEffect; val db = detailBinding ?: return@LaunchedEffect
        if (sb.hostGeneration != db.hostGeneration || sb.controlConnected != db.controlConnected || sb.executionState != db.executionState || sb.currentTurnId != db.currentTurnId) wakeChannel.trySend(Unit)
    }
    val commandBinding = publishedCommandBinding(generation, authoritativeDetailBinding, publishedSession?.binding)
    val state = liveBinding.executionState
    val effectiveControlConnected =
        commandBinding?.controlConnected == true &&
            !(readOnlyFallback && authoritativeDetailBinding?.controlConnected != true)
    val render = SessionPhase.of(current.online, effectiveControlConnected, state)
    val host = controller.state.snapshot.host(runnerId)
    val codexSession = host?.codexSessionControl == true && isCodexThreadId(liveBinding.providerSessionId)
    val canPreviewSession = current.online && (host?.universalPreview == true || codexSession)
    val releasingControl = current.online && state == ExecutionState.RELEASING_CONTROL
    val candidate =
        remember(host?.hello?.candidates, liveBinding.providerSessionId) {
            host?.hello?.candidates?.firstOrNull { it.providerSessionId == liveBinding.providerSessionId }
        }
    val subagentNav = rememberSubagentNavigator(controller.state.snapshot, controller.state.plugins.orEmpty(), runnerId, liveBinding.providerSessionId, sanitizeSessionTitle(liveBinding.title), liveBinding.workspacePath, current.provider ?: detailProvider ?: candidate?.provider, onSwitchSession, onOpenCandidate)
    val isReadOnlyExternal = subagentNav.family?.isViewingSubagent == true || isExternalReadOnlySession(effectiveControlConnected, readOnlyFallback, state, candidate)
    LaunchedEffect(authoritativeDetailBinding, candidate?.resumable, state) {
        if (shouldClearReadOnlyFallback(readOnlyFallback, authoritativeDetailBinding, state, candidate)) {
            readOnlyFallback = false
        }
    }
    val canTakeControl =
        commandBinding != null && current.online && !render.connected && !releasingControl && !isReadOnlyExternal
    val mode = if (canTakeControl) ComposerMode.TAKE_CONTROL else render.composer
    val composerSending = sending || takeoverCommandId != null || promptQueue.updating
    val latestMode by rememberUpdatedState(mode)
    val latestState by rememberUpdatedState(state)
    val latestSeeded by rememberUpdatedState(seeded)
    val latestCanPreview by rememberUpdatedState(canPreviewSession)
    val latestLiveBinding by rememberUpdatedState(liveBinding)
    val latestGeneration by rememberUpdatedState(generation)

    val hostPlugins = mergeHostPlugins(host?.hello?.plugins, controller.state.plugins.orEmpty())
    val reportedProvider = current.provider ?: detailProvider ?: candidate?.provider
    val providerKnown = isProviderKnown(liveBinding.providerSessionId, reportedProvider, hostPlugins)
    val engine = engineOfSession(liveBinding.providerSessionId, reportedProvider, hostPlugins)
    val runtimeLabel = displayEngineLabel(engine, liveBinding.providerSessionId, reportedProvider, hostPlugins)
    val modelOptions =
        remember(host?.models, engine, reportedProvider, liveBinding.providerSessionId) {
            modelsForEngine(
                catalog = host?.models ?: ModelCatalog.Empty,
                engine = engine,
                reportedProvider = reportedProvider,
                providerSessionId = liveBinding.providerSessionId,
            )
        }
    val initialModel = matchCatalogModel(modelOptions, candidate?.model)
    LaunchedEffect(initialModel?.id) {
        if (model.isEmpty() && !modelExplicitlyCleared) model = initialModel?.id.orEmpty()
    }
    LaunchedEffect(runnerId, gateway) { controller.loadRunnerHello(runnerId, force = false) }

    var showSwitcherSheet by remember(sessionKey) { mutableStateOf(false) }
    var recentlyInterrupted by remember(sessionKey) { mutableStateOf(false) }
    val switcher = remember(controller.state.snapshot, controller.state.plugins, runnerId, hubId, liveBinding.providerSessionId) {
        computeSwitcherSummary(controller.state.snapshot, controller.state.plugins.orEmpty(), runnerId, hubId, liveBinding.providerSessionId)
    }
    val otherAttention = switcher.otherAttention

    // Seed + follow with continuous SSE streaming even while backgrounded so
    // switching apps never pauses or drops in-flight assistant tokens.
    LaunchedEffect(gateway, runnerId, hubId) {
        runRemoteSessionStream(
            gateway = gateway, runnerId = runnerId, hubId = hubId, window = window, wakeChannel = wakeChannel,
            initiallySeeded = seeded, initialDetailCursor = syncDetailCursorRef.get(), initialDetailBinding = boot.initialDetailBinding,
            onDetailCursorUpdated = { syncDetailCursorRef.set(it) },
            currentFallbackBusy = { (detailBinding?.executionState ?: latestState).busy },
            currentCommands = { commands },
            onCommandsUpdated = { nextCommands ->
                commands = nextCommands; commandsFlow.value = nextCommands
                val outcome = evaluateRejectedCommands(nextCommands, handledRejectedCommandIds, announceErrors = latestSeeded)
                if (outcome.newIds.isNotEmpty()) handledRejectedCommandIds += outcome.newIds
                if (isNonResumableConnectRejection(outcome) && !readOnlyFallback) {
                    readOnlyFallback = true; actionError = ""
                    val curBinding = latestLiveBinding
                    if (latestCanPreview && curBinding.providerSessionId.isNotBlank() && curBinding.workspacePath.isNotBlank()) {
                        controller.dispatch(
                            runnerId = runnerId, hubSessionId = hubId, hostGeneration = latestGeneration.ifBlank { null },
                            action = connectCommand(ConnectMode.PREVIEW, curBinding.workspacePath, curBinding.providerSessionId),
                        ) { wakeChannel.trySend(Unit) }
                    }
                } else if (outcome.errorMessage != null) {
                    actionError = outcome.errorMessage
                }
                if (outcome.prunedPrompts.isNotEmpty() && optimisticPrompts.isNotEmpty()) {
                    optimisticPrompts = pruneRejectedOptimisticPrompts(optimisticPrompts, outcome)
                }
                if (outcome.newIds.isNotEmpty() && submittingQuestionIds.isNotEmpty()) {
                    val failedQIds = extractFailedQuestionIds(nextCommands)
                    if (failedQIds.isNotEmpty()) submittingQuestionIds = submittingQuestionIds - failedQIds
                }
            },
            onDetailBindingUpdated = { detailBinding = it; detailBindingUpdatedAtMs = if (it != null) System.currentTimeMillis() else 0L },
            onDetailProviderUpdated = { detailProvider = it },
            onEventsUpdated = { eventsFlow.value = it },
            onSeeded = { seeded = true },
            onSeedError = { seedError = it },
            onAuthExpired = { controller.handleSuspectedAuthExpired() },
        )
    }

    val live = current.online && (state == ExecutionState.RUNNING || optimisticPrompts.isNotEmpty() || takeoverCommandId != null)
    val transcriptHolder =
        rememberIsolatedTranscriptState(
            gateway = gateway,
            runnerId = runnerId,
            hubId = hubId,
            eventsFlow = eventsFlow,
            commandsFlow = commandsFlow,
            live = live,
            activeTurnId = liveBinding.currentTurnId,
            hostGeneration = generation,
            candidate = candidate,
            showToolActivity = prefs.showToolActivity,
            hasOptimisticPrompts = optimisticPrompts.isNotEmpty(),
            initialPrecomputed = boot.precomputed,
        )
    RemoteSessionPreloadSyncEffect(
        controller, current, window, commands, detailBinding, detailProvider, seeded,
        syncDetailCursorRef, transcriptHolder, prefs.showToolActivity, live, liveBinding.currentTurnId, generation,
    )
    val liveBlocksState = transcriptHolder.liveBlocksState
    val liveFlattenedState = transcriptHolder.liveFlattenedState
    val userRowCount = transcriptHolder.userRowCount
    val signals = transcriptHolder.signals
    val pendingPrompts =
        rememberPendingOptimisticPrompts(
            optimisticPrompts = optimisticPrompts,
            baseConversation = transcriptHolder.baseConvForOptimistic,
            commands = commands,
            seeded = seeded,
            onUpdateOptimisticPrompts = { optimisticPrompts = it },
        )

    val approvals = signals.approvals
    val questions = signals.questions
    val turnFailure = signals.turnFailure
    val turnLive =
        state == ExecutionState.RUNNING || pendingPrompts.isNotEmpty() || takeoverCommandId != null || transcriptHolder.hasStreamingUserPrompt
    val hasAnyUser = transcriptHolder.baseLastUserIdx >= 0 || pendingPrompts.isNotEmpty()
    val answeredSincePrompt = pendingPrompts.isEmpty() && transcriptHolder.baseAnsweredSincePrompt
    val isWaitingFirstAssistant =
        turnLive && hasAnyUser && !answeredSincePrompt && approvals.isEmpty() && questions.isEmpty()
    val usage = signals.usage

    RemoteInterruptResetEffect(
        turnLive = turnLive,
        waiting = state.waiting,
        interruptPending = manualInterruptPending,
        onClearInterrupt = { manualInterruptPending = false },
    )
    KeepScreenOnWhileRunning(active = prefs.keepScreenOnWhileRunning && turnLive)

    val findRowMatches =
        rememberRemoteFindRowMatches(showFindBar, findQuery, liveBlocksState.value, liveFlattenedState.value, pendingPrompts)
    RemoteFindEffects(
        findQuery = findQuery,
        findMatches = findRowMatches,
        findMatchIndex = findMatchIndex,
        onUpdateFindMatchIndex = { findMatchIndex = it },
        transcriptScroll = transcriptScroll,
    )

    fun send(
        action: JSONObject,
        targetGeneration: String = generation,
        onClientCmdId: ((String) -> Unit)? = null,
        onFailure: ((Throwable) -> Unit)? = null,
        onQueued: ((String) -> Unit)? = null,
        fixedClientCmdId: String? = null,
    ) {
        if (sending) {
            onFailure?.invoke(IllegalStateException("busy"))
            return
        }
        sending = true
        actionError = ""
        controller.dispatch(
            runnerId = runnerId,
            hubSessionId = hubId,
            hostGeneration = targetGeneration.ifBlank { null },
            action = action,
            onClientCmdId = onClientCmdId,
            fixedClientCmdId = fixedClientCmdId,
        ) { result ->
            sending = false
            result
                .onSuccess {
                    onQueued?.invoke(it.clientCmdId)
                    wakeChannel.trySend(Unit)
                }
                .onFailure {
                    if (onFailure != null) onFailure(it) else actionError = describeGatewayError(it)
                }
        }
    }

    fun promptCommand(text: String, picked: List<RemoteAttachment>, acquireControl: Boolean = false) =
        sendPromptCommand(text, effort, model, permissionMode, picked, permissionModeTouched, acquireControl)

    fun dispatchPromptPayload(queued: QueuedPromptDraft): Boolean {
        val action = queued.submission ?: return false
        val acquireControl = action.optBoolean("acquire_control")
        if (latestMode != ComposerMode.READY && !(acquireControl && latestMode == ComposerMode.TAKE_CONTROL)) return false
        if (sending || takeoverCommandId != null || queued.hostGeneration != latestGeneration) return false
        if (hapticsEnabled) haptics.performHapticFeedback(HapticFeedbackType.TextHandleMove)
        manualInterruptPending = false; recentlyInterrupted = false
        val optId = "optimistic-${queued.clientCmdId}"
        val neededUserRows = nextOptimisticPromptNeeded(pendingPrompts.map { it.neededUserRows }, userRowCount)
        val (optText, optImages) = formatPromptTextWithNonImageAttachments(action.optStringOrEmpty("text"), queued.attachments)
        optimisticPrompts =
            optimisticPrompts.filterNot { it.id == optId } +
                OptimisticPrompt(optId, optText, neededUserRows, clientCmdId = queued.clientCmdId, createdUnseeded = !seeded, images = optImages)
        fun trackTakeover(id: String) {
            if (acquireControl) {
                takeoverCommandId = id
                takeoverGeneration = queued.hostGeneration
            }
        }
        send(
            action = action,
            targetGeneration = queued.hostGeneration,
            fixedClientCmdId = queued.clientCmdId,
            onQueued = ::trackTakeover,
            onFailure = { failure ->
                scope.launch {
                    handlePromptSendFailure(
                        failure = failure,
                        gateway = gateway,
                        controller = controller,
                        runnerId = runnerId,
                        hubId = hubId,
                        mintedClientCmdId = queued.clientCmdId,
                        wakeChannel = wakeChannel,
                        onAcceptedOnServer = { cid ->
                            trackTakeover(cid)
                            actionError = ""
                        },
                        onRollbackAndShowError = { errMsg ->
                            optimisticPrompts = optimisticPrompts.filterNot { it.id == optId }
                            val currentQ = promptQueue.current
                            if (currentQ != null && currentQ.clientCmdId == queued.clientCmdId && currentQ.submission != null) {
                                val nextId = UUID.randomUUID().toString()
                                failedQueueIds = failedQueueIds - queued.clientCmdId + nextId
                                promptQueue.replace(
                                    currentQ.copy(clientCmdId = nextId, submission = null, sendWhenConnected = false),
                                )
                            }
                            actionError = errMsg
                        },
                    )
                }
            },
        )
        return true
    }

    fun stageComposerPrompt(text: String, picked: List<RemoteAttachment>, clearComposer: Boolean) {
        if (text.isBlank() && picked.isEmpty()) return
        if ((latestMode != ComposerMode.READY && !canTakeControl) || composerSending) return
        if (promptQueue.current != null) {
            actionError = "请先处理当前待发消息。"
            return
        }
        val epoch = controller.currentSessionEpoch()
        val staged = QueuedPromptDraft(
            text = text,
            attachments = picked,
            hostGeneration = generation,
            submission = promptCommand(text, picked, canTakeControl),
        )
        promptQueue.replace(staged) {
            if (epoch != controller.currentSessionEpoch()) return@replace
            if (clearComposer && draft == text && attachments == picked) clearDraftAndAttachments()
            if (!dispatchPromptPayload(staged)) {
                promptQueue.replace(staged.copy(submission = null, sendWhenConnected = false))
                if (latestMode == ComposerMode.BLOCKED) actionError = "当前会话暂不可发送，消息已保留为待发送。"
            }
        }
    }

    fun sendQueuedPrompt(queued: QueuedPromptDraft, confirmedGeneration: String? = null) {
        if ((mode != ComposerMode.READY && !canTakeControl) || composerSending ||
            queued.clientCmdId != promptQueue.current?.clientCmdId
        ) return
        val generationChanged = queued.hostGeneration != generation
        if (generationChanged && (confirmedGeneration != generation || commandBinding == null || !seeded)) return
        val previousSubmission = queued.submission
        if (!generationChanged && previousSubmission != null && canTakeControl && !previousSubmission.optBoolean("acquire_control")) {
            actionError = "请先接管会话，再重试此消息。"
            return
        }
        val epoch = controller.currentSessionEpoch()
        val action = previousSubmission ?: promptCommand(queued.text, queued.attachments, canTakeControl)
        val prepared = if (generationChanged) {
            val priorCmd = commands.firstOrNull { it.clientCmdId == queued.clientCmdId }
            if (priorCmd?.hasReceipt == true && priorCmd.receiptStatus == "accepted") return
            queued.copy(
                hostGeneration = generation,
                clientCmdId = UUID.randomUUID().toString(),
                submission = JSONObject(action, action.keys().asSequence().toList().toTypedArray())
                    .put("acquire_control", canTakeControl),
                sendWhenConnected = false,
            )
        } else {
            queued.copy(submission = action)
        }
        failedQueueIds = failedQueueIds - queued.clientCmdId - prepared.clientCmdId
        promptQueue.replace(prepared) {
            if (epoch == controller.currentSessionEpoch() && !dispatchPromptPayload(prepared)) {
                promptQueue.replace(prepared.copy(submission = null, sendWhenConnected = false))
            }
        }
    }

    RemoteTakeoverLifecycleEffect(
        commands = commands,
        takeoverCommandId = takeoverCommandId,
        takeoverGeneration = takeoverGeneration,
        hostOnline = current.online,
        generation = generation,
        connected = render.connected,
        onResetTakeover = {
            takeoverCommandId = null
            takeoverGeneration = null
        },
        onTimeoutError = { actionError = it },
    )

    LaunchedEffect(questions) {
        if (submittingQuestionIds.isNotEmpty()) {
            val activeIds = questions.mapTo(HashSet()) { it.questionId }
            submittingQuestionIds = submittingQuestionIds.filterTo(HashSet()) { it in activeIds }
        }
    }

    RemoteQueuedAutoDispatchEffect(
        mode = mode,
        sending = composerSending,
        queuedPrompt = queuedPrompt,
        generation = generation,
        turnFailure = turnFailure,
        manualInterruptPending = manualInterruptPending,
        wasBusy = wasBusy,
        failedQueueIds = failedQueueIds,
        onUpdateWasBusy = { wasBusy = it },
        onClearManualInterrupt = { manualInterruptPending = false },
        onConsumeAndDispatch = { sendQueuedPrompt(it) },
    )

    val canReconnect =
        current.online && !liveBinding.controlConnected && !releasingControl &&
            !isReadOnlyExternal && liveBinding.providerSessionId.isNotBlank() && liveBinding.workspacePath.isNotBlank()

    val reconnectNow: () -> Unit = {
        if (canReconnect && !reconnecting) {
            reconnecting = true
            actionError = ""
            controller.dispatch(
                runnerId = runnerId,
                hubSessionId = hubId,
                hostGeneration = generation.ifBlank { null },
                action = connectCommand(
                    mode = if (codexSession) ConnectMode.TAKE_CONTROL else ConnectMode.RESUME,
                    workspacePath = liveBinding.workspacePath,
                    providerSessionId = liveBinding.providerSessionId,
                    model = model,
                    permissionMode = permissionMode,
                    sandbox = if (permissionMode == PermissionMode.PLAN) SandboxMode.READ_ONLY else SandboxMode.WORKSPACE_WRITE,
                ),
            ) { res ->
                reconnecting = false
                res.onSuccess { scope.launch { controller.refresh() }; wakeChannel.trySend(Unit) }
                    .onFailure { actionError = describeGatewayError(it) }
            }
        }
    }

    LaunchedEffect(seeded, canReconnect, codexSession, generation, reconnecting) {
        val key = "$hubId|$generation"
        if (shouldAutoReconnectSession(seeded, canReconnect, codexSession, reconnecting, autoReconnectKey, key)) {
            autoReconnectKey = key
            reconnectNow()
        }
    }

    RemoteAutoPreviewEffect(
        seeded = seeded,
        hostOnline = current.online,
        generation = generation,
        canPreviewSession = canPreviewSession,
        codexSession = codexSession,
        isReadOnlyExternal = isReadOnlyExternal,
        canReconnect = canReconnect,
        liveBinding = liveBinding,
        isHistoryEmpty = { eventsFlow.value.isEmpty() },
        commands = commands,
        runnerId = runnerId,
        hubId = hubId,
        previewAttemptKey = previewAttemptKey,
        onUpdatePreviewAttemptKey = { previewAttemptKey = it },
        controller = controller,
        wakeChannel = wakeChannel,
    )

    fun attachPicked(uris: List<Uri>) {
        if (uris.isEmpty() || attaching) return
        attaching = true
        scope.launch {
            try {
                val outcome = mergePickedAttachments(context, uris, attachments)
                attachments = outcome.attachments
                attachmentNotice = outcome.notice
            } finally {
                attaching = false
            }
        }
    }

    val titleText =
        sanitizeSessionTitle(liveBinding.title)
            .ifBlank { sanitizeSessionTitle(candidate?.title) }
            .ifBlank { workspaceLabel(liveBinding.workspacePath) }
            .ifBlank { "会话" }

    androidx.compose.runtime.CompositionLocalProvider(LocalSubagentNavigator provides subagentNav) {
    RemoteSessionLayout(
        prefs = prefs,
        turnLive = turnLive,
        waiting = state.waiting,
        titleText = titleText,
        deviceTitle = deviceLabel(runnerId, host?.hello?.deviceName),
        runtimeLabel = runtimeLabel,
        engine = engine,
        reportedProvider = reportedProvider,
        providerKnown = providerKnown,
        readOnlyExternal = isReadOnlyExternal,
        codexSession = codexSession,
        hostOnline = current.online,
        controlConnected = effectiveControlConnected,
        state = state,
        render = render,
        mode = mode,
        composerSending = composerSending,
        sending = sending,
        interrupting = manualInterruptPending,
        reconnecting = reconnecting,
        takeoverActive = takeoverCommandId != null,
        releasingControl = releasingControl,
        canReconnect = canReconnect,
        canRelease = codexSession && render.connected && !turnLive && !state.waiting && liveBinding.currentTurnId == null,
        canReleaseInMenu = current.online && render.connected && !releasingControl && !turnLive && !state.waiting && liveBinding.currentTurnId == null && (codexSession || host?.sessionRelease == true),
        canDetach = current.online && host?.sessionRelease == true && !releasingControl && !turnLive && !state.waiting && liveBinding.currentTurnId == null,
        sessionIdDisplay = liveBinding.providerSessionId.ifBlank { hubId },
        usage = usage,
        showUsage = showUsage,
        showQuickKeys = showQuickKeys,
        showFindBar = showFindBar,
        findQuery = findQuery,
        findMatchCount = findRowMatches.size,
        findMatchIndex = findMatchIndex,
        otherAttention = otherAttention,
        bannerError = actionError.ifBlank { seedError },
        turnFailure = turnFailure,
        dismissedFailure = dismissedFailure,
        approvals = approvals,
        questions = questions,
        submittingApprovalIds = submittingApprovalIds,
        submittingQuestionIds = submittingQuestionIds,
        seeded = seeded,
        seedError = seedError,
        transcriptScroll = transcriptScroll,
        blocksState = liveBlocksState, activityBlocksState = transcriptHolder.baseBlocksState,
        flattenedState = liveFlattenedState,
        pendingPrompts = pendingPrompts, isWaitingFirstAssistant = isWaitingFirstAssistant,
        activeTurnKey = liveBinding.currentTurnId ?: "u:$userRowCount",
        eventPlanSteps = transcriptHolder.latestPlanSteps,
        queuedPrompt = queuedPrompt,
        failedQueueIds = failedQueueIds,
        queuedBubble = buildInlineQueuedBubble(queuedPrompt, queueRecoveryGeneration, failedQueueIds, mode),
        queueRecoveryGeneration = queueRecoveryGeneration,
        declineFeedbackRecovery = declineFeedbackRecovery,
        attachments = attachments,
        attachmentNotice = attachmentNotice,
        draft = draft,
        effort = effort,
        modelOptions = modelOptions,
        model = model,
        modelSwitchable = !isReadOnlyExternal && current.online,
        permissionMode = permissionMode,
        showSettingsSheet = showSettingsSheet,
        switcherBadgeCount = switcher.badgeCount,
        switcherHasAttention = otherAttention.isNotEmpty(),
        onOpenSwitcher = { showSwitcherSheet = true },
        onRetryConnection = { scope.launch { controller.refresh() }; if (canReconnect) reconnectNow() },
        showContinueChip = shouldShowContinueChip(
            turnLive, state.waiting, current.online, isReadOnlyExternal,
            turnFailure != null && !turnFailure.retrying, recentlyInterrupted,
            draft.isBlank() && attachments.isEmpty(), queuedPrompt != null,
        ),
        onContinueInterrupted = { stageComposerPrompt("继续", emptyList(), clearComposer = false) },
        onDeclineApprovalWithFeedback = { approval, words, onResult ->
            if (hapticsEnabled) haptics.performHapticFeedback(HapticFeedbackType.LongPress)
            submitDeclineApprovalWithFeedback(
                approvalId = approval.approvalId, toolName = approval.toolName, approvalHostGeneration = approval.hostGeneration,
                feedbackWords = words, sending = sending, submittingApprovalIds = submittingApprovalIds,
                onUpdateSubmitting = { ids ->
                    val id = approval.approvalId
                    submittingApprovalIds = if (id in ids) submittingApprovalIds + id else submittingApprovalIds - id
                },
                dispatchDecline = { act, gen, ok, fail ->
                    send(act, targetGeneration = gen, onQueued = { id ->
                        scope.launch {
                            if (awaitDeclineReceipt(commandsFlow, id)) ok() else fail(IllegalStateException("decline_unconfirmed"))
                        }
                    }, onFailure = fail)
                },
                placeFollowUp = { followUp, done -> applyDeclineFeedbackPlacement(promptQueue, followUp, latestGeneration, { declineFeedbackRecovery = it; done() }, done) },
                describeError = ::describeGatewayError, onResult = onResult,
            )
        },
        onRetryDeclineFeedbackQueue = { declineFeedbackRecovery?.let { rec -> applyDeclineFeedbackPlacement(promptQueue, rec.text, latestGeneration, { declineFeedbackRecovery = it }) { if (declineFeedbackRecovery == rec) declineFeedbackRecovery = null } } },
        onAppendDeclineFeedbackToDraft = { declineFeedbackRecovery?.let { rec -> draft = appendDeclineFeedbackToDraft(draft, rec.text); declineFeedbackRecovery = null } },
        onDismissDeclineFeedbackRecovery = { declineFeedbackRecovery = null },
        onBack = onBack,
        onSwitchSession = onSwitchSession,
        onToggleUsage = { showUsage = !showUsage },
        onToggleQuickKeys = { showQuickKeys = !showQuickKeys },
        onOpenFind = { showFindBar = true },
        onFindQueryChange = { findQuery = it; findMatchIndex = 0 },
        onFindPrev = { if (findRowMatches.isNotEmpty()) { findMatchIndex = (findMatchIndex - 1 + findRowMatches.size) % findRowMatches.size; transcriptScroll.pauseFollowing(); scope.launch { transcriptScroll.listState.animateScrollToItem(findRowMatches[findMatchIndex]) } } },
        onFindNext = { if (findRowMatches.isNotEmpty()) { findMatchIndex = (findMatchIndex + 1) % findRowMatches.size; transcriptScroll.pauseFollowing(); scope.launch { transcriptScroll.listState.animateScrollToItem(findRowMatches[findMatchIndex]) } } },
        onCloseFind = { showFindBar = false; findQuery = ""; findMatchIndex = 0 },
        onOpenSettings = { showSettingsSheet = true },
        onAcquire = reconnectNow,
        onRelease = {
            autoReconnectKey = "$hubId|$generation"
            send(releaseControlCommand())
        },
        onDetach = {
            autoReconnectKey = "$hubId|$generation"
            send(
                action = detachSessionCommand(),
                onQueued = {
                    scope.launch { controller.refresh() }
                    onBack()
                },
            )
        },
        onDismissError = { actionError = ""; seedError = "" },
        onDismissFailure = { dismissedFailure = it },
        onResolveApproval = { approval, approved ->
            if (!sending && approval.approvalId !in submittingApprovalIds) {
                if (hapticsEnabled) haptics.performHapticFeedback(HapticFeedbackType.LongPress)
                submittingApprovalIds = submittingApprovalIds + approval.approvalId
                send(resolveApprovalCommand(approval.approvalId, approved), targetGeneration = approval.hostGeneration, onQueued = { submittingApprovalIds = submittingApprovalIds - approval.approvalId }, onFailure = { submittingApprovalIds = submittingApprovalIds - approval.approvalId; actionError = describeGatewayError(it) })
            }
        },
        onAnswerQuestion = { question, answer ->
            if (!sending && question.questionId !in submittingQuestionIds) {
                submittingQuestionIds = submittingQuestionIds + question.questionId
                send(answerQuestionCommand(question.questionId, answer), targetGeneration = question.hostGeneration, onFailure = {
                    submittingQuestionIds = submittingQuestionIds - question.questionId; actionError = describeGatewayError(it)
                })
            }
        },
        onEditQueue = { currentQueue ->
            if (!composerSending && currentQueue.submission == null) {
                failedQueueIds = failedQueueIds - currentQueue.clientCmdId
                promptQueue.replace(null) {
                    draft = if (draft.isBlank()) currentQueue.text else "${currentQueue.text}\n\n$draft"
                    val merged = mergeAttachmentsWithinBudget(currentQueue.attachments, attachments)
                    attachments = merged.attachments
                    if (merged.droppedCount > 0) attachmentNotice = "有 ${merged.droppedCount} 个附件超出总大小或数量上限，未合并"
                }
            }
        },
        onCancelQueue = {
            if (!composerSending) {
                queuedPrompt?.let { failedQueueIds = failedQueueIds - it.clientCmdId }
                promptQueue.replace(null)
            }
        },
        onSendQueueNow = { sendQueuedPrompt(it, queueRecoveryGeneration) },
        onRemoveAttachment = { attachments = attachments - it },
        onDraftChange = { draft = it },
        onEffortChange = { effort = it },
        onSend = { stageComposerPrompt(draft, attachments, clearComposer = true) },
        onQueue = {
            val prev = queuedPrompt
            if (prev?.submission != null || (prev != null && prev.hostGeneration != generation)) {
                actionError = "请先处理当前待发消息。"
            } else if (generation.isNotBlank()) {
                val text = draft; val picked = attachments
                val totalBefore = prev?.attachments.orEmpty().size + picked.size
                val next = mergeQueuedPrompt(prev, text, picked)
                if (next != null && next !== prev) {
                    val dropped = totalBefore - next.attachments.size
                    promptQueue.replace(next.copy(hostGeneration = generation)) {
                        if (draft == text && attachments == picked) clearDraftAndAttachments()
                        if (dropped > 0) attachmentNotice = "有 $dropped 个附件超出总大小或数量上限，未加入队列"
                    }
                }
            }
        },
        onAttach = { attachPicked(it) },
        onAttachmentError = { attachmentNotice = it },
        onInterrupt = {
            manualInterruptPending = true; recentlyInterrupted = true
            send(JSONObject().put("action", "interrupt"), onFailure = { manualInterruptPending = false; recentlyInterrupted = false; actionError = describeGatewayError(it) })
        },
        onKey = {},
        onMacro = { macro -> if (mode == ComposerMode.READY || canTakeControl) stageComposerPrompt(macro, emptyList(), clearComposer = false) else draft = macro },
        onModelChange = { next -> model = next; modelExplicitlyCleared = next.isEmpty() },
        onPermissionModeChange = { next -> permissionMode = next; permissionModeTouched = true },
        onRefreshModels = { scope.launch { controller.loadRunnerHello(runnerId, force = true) } },
        onDismissSettings = { showSettingsSheet = false },
    )
    }
    if (showSwitcherSheet) {
        QuickSessionSwitcherSheet(
            snapshot = controller.state.snapshot, attention = switcher.allAttention, plugins = controller.state.plugins.orEmpty(),
            currentSessionKey = sessionKey, currentRunnerId = runnerId, currentProviderSessionId = liveBinding.providerSessionId, resolvingApprovalId = resolvingApprovalId, onSelectSession = onSwitchSession,
            onOpenCandidate = onOpenCandidate, onResolveApproval = onResolveInlineApproval, onLaunchNew = onLaunchNew,
            onDismiss = { showSwitcherSheet = false },
        )
    }
}
