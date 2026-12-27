package com.agentplatform.mobile.ui

import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.snapshotFlow
import com.agentplatform.mobile.AppController
import com.agentplatform.mobile.data.ComposerMode
import com.agentplatform.mobile.data.ConnectMode
import com.agentplatform.mobile.data.DraftStore
import com.agentplatform.mobile.data.QueuedPromptDraft
import com.agentplatform.mobile.data.GatewayException
import com.agentplatform.mobile.data.HostDevice
import com.agentplatform.mobile.data.RemoteBinding
import com.agentplatform.mobile.data.RemoteCommandRecord
import com.agentplatform.mobile.data.SandboxMode
import com.agentplatform.mobile.data.connectCommand
import com.agentplatform.mobile.data.describeGatewayError
import com.agentplatform.mobile.data.optStringOrEmpty
import java.util.UUID
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.Dispatchers
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.coroutines.withContext
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch

internal suspend fun openNotificationSession(
    controller: AppController,
    key: String,
    refresh: Channel<Unit>,
    navigationCurrent: () -> Boolean,
    open: () -> Unit,
) {
    if (controller.state.snapshot.sessions.none { it.key == key }) {
        val previousUpdate = controller.state.lastUpdatedAt
        refresh.trySend(Unit)
        withTimeoutOrNull(12_000L) {
            snapshotFlow {
                val st = controller.state
                val nextUpdate = st.lastUpdatedAt
                !navigationCurrent() ||
                    (nextUpdate != null && nextUpdate != previousUpdate) ||
                    (!st.loading && st.error != null)
            }.first { it }
        }
    }
    if (!navigationCurrent()) return
    if (controller.state.snapshot.sessions.any { it.key == key }) {
        open()
    } else {
        controller.reportError("找不到通知对应的会话。")
    }
}

internal fun dispatchQuickResumeWithFallback(
    controller: AppController,
    scope: CoroutineScope,
    host: HostDevice,
    entry: TreeEntry.Candidate,
    hubId: String,
    connectMode: ConnectMode,
    canUniversalPreview: Boolean,
    meta: PendingSessionMeta,
    launchEpoch: Long,
    currentEpoch: () -> Long,
    openedImmediately: Boolean = false,
    onClearResuming: () -> Unit,
    onApplyOpen: (PendingSessionMeta) -> Unit,
    onFallbackDraft: (ResumeDraft) -> Unit,
) {
    controller.dispatch(
        runnerId = host.runnerId,
        hubSessionId = hubId,
        hostGeneration = host.hostGeneration.ifBlank { null },
        action =
            connectCommand(
                mode = connectMode,
                workspacePath = entry.workspaceId,
                providerSessionId = entry.providerSessionId,
                sandbox = SandboxMode.READ_ONLY,
            ),
    ) { result ->
        result
            .onSuccess {
                onClearResuming()
                if (!shouldApplyAsyncNavigation(launchEpoch, currentEpoch())) {
                    scope.launch { controller.refresh() }
                    return@onSuccess
                }
                if (!openedImmediately) {
                    onApplyOpen(meta)
                }
                scope.launch { controller.refresh() }
            }
            .onFailure { failure ->
                val code = (failure as? GatewayException)?.code.orEmpty()
                if (connectMode == ConnectMode.RESUME &&
                    canUniversalPreview &&
                    code in NON_RESUMABLE_CONNECT_CODES
                ) {
                    controller.dispatch(
                        runnerId = host.runnerId,
                        hubSessionId = hubId,
                        hostGeneration = host.hostGeneration.ifBlank { null },
                        action =
                            connectCommand(
                                mode = ConnectMode.PREVIEW,
                                workspacePath = entry.workspaceId,
                                providerSessionId = entry.providerSessionId,
                                sandbox = SandboxMode.READ_ONLY,
                            ),
                    ) { previewRes ->
                        onClearResuming()
                        previewRes
                            .onSuccess {
                                if (!shouldApplyAsyncNavigation(launchEpoch, currentEpoch())) {
                                    scope.launch { controller.refresh() }
                                    return@onSuccess
                                }
                                onApplyOpen(meta.copy(readOnly = true, controlConnected = false))
                                scope.launch { controller.refresh() }
                            }
                            .onFailure { controller.reportError(describeGatewayError(it)) }
                    }
                } else {
                    onClearResuming()
                    if (shouldApplyAsyncNavigation(launchEpoch, currentEpoch()) && entry.resumable) {
                        onFallbackDraft(
                            ResumeDraft(
                                runnerId = entry.runnerId,
                                workspaceId = entry.workspaceId,
                                providerSessionId = entry.providerSessionId,
                            ),
                        )
                    }
                    if (failure !is CancellationException) controller.reportError(describeGatewayError(failure))
                }
            }
    }
}

@Composable
internal fun RemoteTakeoverLifecycleEffect(
    commands: List<RemoteCommandRecord>,
    takeoverCommandId: String?,
    takeoverGeneration: String?,
    hostOnline: Boolean,
    generation: String,
    connected: Boolean,
    onResetTakeover: () -> Unit,
    onTimeoutError: (String) -> Unit,
) {
    LaunchedEffect(commands, takeoverCommandId) {
        val id = takeoverCommandId ?: return@LaunchedEffect
        commands.firstOrNull { it.command.optStringOrEmpty("client_cmd_id") == id }?.receipt ?: return@LaunchedEffect
        onResetTakeover()
    }
    LaunchedEffect(takeoverCommandId, hostOnline, generation, connected) {
        val id = takeoverCommandId ?: return@LaunchedEffect
        val sameGeneration = takeoverGeneration == null || generation == takeoverGeneration
        if (hostOnline && connected && sameGeneration) {
            onResetTakeover()
            return@LaunchedEffect
        }
        if (!hostOnline || !sameGeneration) {
            onResetTakeover()
            return@LaunchedEffect
        }
        delay(30_000L)
        if (takeoverCommandId == id) {
            onResetTakeover()
            onTimeoutError("接管会话超时，请重试。")
        }
    }
}

@Composable
internal fun RemoteAutoPreviewEffect(
    seeded: Boolean,
    hostOnline: Boolean,
    generation: String,
    canPreviewSession: Boolean,
    codexSession: Boolean,
    isReadOnlyExternal: Boolean,
    canReconnect: Boolean,
    liveBinding: RemoteBinding,
    isHistoryEmpty: () -> Boolean,
    commands: List<RemoteCommandRecord>,
    runnerId: String,
    hubId: String,
    previewAttemptKey: String,
    onUpdatePreviewAttemptKey: (String) -> Unit,
    controller: AppController,
    wakeChannel: Channel<Unit>,
) {
    LaunchedEffect(
        seeded,
        hostOnline,
        generation,
        canPreviewSession,
        codexSession,
        isReadOnlyExternal,
        canReconnect,
        liveBinding.controlConnected,
        liveBinding.providerSessionId,
        liveBinding.workspacePath,
    ) {
        val attemptKey = "$hubId|$generation"
        if (seeded &&
            hostOnline &&
            generation.isNotBlank() &&
            !liveBinding.controlConnected &&
            canPreviewSession &&
            liveBinding.providerSessionId.isNotBlank() &&
            liveBinding.workspacePath.isNotBlank() &&
            isHistoryEmpty() &&
            previewAttemptKey != attemptKey &&
            commands.none { it.commandMode == "preview" }
        ) {
            onUpdatePreviewAttemptKey(attemptKey)
            controller.dispatch(
                runnerId = runnerId,
                hubSessionId = hubId,
                hostGeneration = generation,
                action = connectCommand(ConnectMode.PREVIEW, liveBinding.workspacePath, liveBinding.providerSessionId),
            ) { wakeChannel.trySend(Unit) }
        }
    }
}

@Composable
internal fun RemoteFindEffects(
    findQuery: String,
    findMatches: List<Int>,
    findMatchIndex: Int,
    onUpdateFindMatchIndex: (Int) -> Unit,
    transcriptScroll: RemoteTranscriptScroll,
) {
    LaunchedEffect(findMatches.size) {
        onUpdateFindMatchIndex(if (findMatches.isEmpty()) 0 else findMatchIndex.coerceIn(0, findMatches.lastIndex))
    }
    LaunchedEffect(findQuery) {
        if (findQuery.isNotBlank() && findMatches.isNotEmpty()) {
            onUpdateFindMatchIndex(0)
            transcriptScroll.pauseFollowing()
            transcriptScroll.listState.animateScrollToItem(findMatches[0])
        }
    }
}

@Composable
internal fun RemoteQueuedAutoDispatchEffect(
    mode: ComposerMode,
    sending: Boolean,
    queuedPrompt: QueuedPromptDraft?,
    generation: String,
    turnFailure: TurnFailure?,
    manualInterruptPending: Boolean,
    wasBusy: Boolean,
    failedQueueIds: Set<String> = emptySet(),
    onUpdateWasBusy: (Boolean) -> Unit,
    onClearManualInterrupt: () -> Unit,
    onConsumeAndDispatch: (QueuedPromptDraft) -> Unit,
) {
    val launchAttempted = remember(queuedPrompt?.clientCmdId) { mutableStateOf(false) }
    LaunchedEffect(mode, sending, queuedPrompt, generation, turnFailure, manualInterruptPending, failedQueueIds) {
        if (mode == ComposerMode.BUSY) {
            onUpdateWasBusy(true)
            return@LaunchedEffect
        }
        if (queuedPrompt?.sendWhenConnected == true && queuedPrompt.hostGeneration == generation &&
            (mode == ComposerMode.READY || mode == ComposerMode.TAKE_CONTROL) && !sending && !launchAttempted.value
        ) {
            launchAttempted.value = true
            onConsumeAndDispatch(queuedPrompt)
            return@LaunchedEffect
        }
        if (queuedPrompt != null && queuedPrompt.submission == null &&
            queuedPrompt.hostGeneration == generation &&
            shouldAutoDispatchQueue(
                wasBusy = wasBusy,
                mode = mode,
                sending = sending,
                manualInterruptPending = manualInterruptPending,
                hasTurnFailure = turnFailure != null && !turnFailure.retrying,
                isDeclineFeedback = queuedPrompt.isDeclineFeedback,
                hasFailedPreviously = queuedPrompt.clientCmdId in failedQueueIds,
            )
        ) {
            onUpdateWasBusy(false)
            onConsumeAndDispatch(queuedPrompt)
        } else if (mode == ComposerMode.READY && !sending) {
            onUpdateWasBusy(false)
            if (manualInterruptPending) onClearManualInterrupt()
        }
    }
}

@Composable
internal fun RemoteQueueReceiptEffect(
    queuedPrompt: QueuedPromptDraft?,
    commands: List<RemoteCommandRecord>,
    onAccepted: (String) -> Unit,
    onRejected: (QueuedPromptDraft, String) -> Unit,
) {
    LaunchedEffect(queuedPrompt?.clientCmdId, queuedPrompt?.submission, commands) {
        val staged = queuedPrompt?.takeIf { it.submission != null } ?: return@LaunchedEffect
        val receipt =
            commands.firstOrNull { it.command.optStringOrEmpty("client_cmd_id") == staged.clientCmdId }?.receipt
        when (receipt?.optStringOrEmpty("status")) {
            "accepted" -> onAccepted(staged.clientCmdId)
            "rejected" -> onRejected(staged, UUID.randomUUID().toString())
            else -> Unit
        }
    }
}

@Composable
internal fun RemoteInterruptResetEffect(
    turnLive: Boolean,
    waiting: Boolean,
    interruptPending: Boolean,
    onClearInterrupt: () -> Unit,
) {
    LaunchedEffect(turnLive, waiting, interruptPending) {
        if (!turnLive && !waiting && interruptPending) {
            onClearInterrupt()
        }
    }
    LaunchedEffect(interruptPending) {
        if (interruptPending) {
            delay(12_000L)
            onClearInterrupt()
        }
    }
}

@Composable
internal fun RemoteDraftPersistEffect(
    sessionKey: String,
    draft: String,
    persistedDraft: String,
    draftStore: DraftStore?,
    onPersisted: (String) -> Unit,
) {
    LaunchedEffect(sessionKey, draft) {
        if (draft == persistedDraft) return@LaunchedEffect
        delay(300L)
        val snapshot = draft
        withContext(Dispatchers.IO) { draftStore?.set(sessionKey, snapshot) }
        onPersisted(snapshot)
    }
}

@Composable
internal fun rememberRemoteFindRowMatches(
    showFindBar: Boolean,
    findQuery: String,
    baseBlocks: List<ConversationBlock>,
    baseFlat: FlattenedTranscript,
    pendingPrompts: List<OptimisticPrompt>,
): List<Int> {
    if (!showFindBar || findQuery.isBlank()) return emptyList()
    val curBlocks =
        if (pendingPrompts.isEmpty()) baseBlocks
        else baseBlocks + pendingPrompts.map { ConversationBlock.Single(it.toTranscriptItem()) }
    val curFlat = appendPendingPromptsToFlattened(baseFlat, pendingPrompts)
    return remember(curBlocks, curFlat, findQuery) {
        findMatchingBlockIndices(curBlocks, findQuery).map { curFlat.rowIndexForBlock(it) }
    }
}

@Composable
internal fun PendingSessionRecoveryBox(
    loading: Boolean,
    error: String?,
    onRetry: () -> Unit,
    onBack: () -> Unit,
) {
    Box(
        modifier = Modifier.fillMaxSize().padding(OrcaSpace.xl),
        contentAlignment = Alignment.Center,
    ) {
        if (!loading && error != null) {
            OrcaCard(modifier = Modifier.widthIn(max = 380.dp)) {
                Column(
                    modifier = Modifier.padding(OrcaSpace.lg),
                    verticalArrangement = Arrangement.spacedBy(OrcaSpace.md),
                ) {
                    Text(
                        text = "暂时无法打开会话",
                        style = MaterialTheme.typography.titleMedium,
                        color = MaterialTheme.colorScheme.onSurface,
                    )
                    Text(
                        text = error,
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                    Row(horizontalArrangement = Arrangement.spacedBy(OrcaSpace.sm)) {
                        OrcaSecondaryButton(label = "返回列表", modifier = Modifier.weight(1f), onClick = onBack)
                        OrcaPrimaryButton(label = "重试", modifier = Modifier.weight(1f), onClick = onRetry)
                    }
                }
            }
        } else {
            Column(
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.spacedBy(OrcaSpace.md),
            ) {
                CircularProgressIndicator(
                    modifier = Modifier.size(28.dp),
                    strokeWidth = 2.5.dp,
                    color = OrcaColors.accentBlue,
                )
                Text(
                    text = "正在同步会话状态…",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                OrcaTextAction(label = "返回会话列表", onClick = onBack)
            }
        }
    }
}
