package com.agentplatform.mobile.ui

import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.Saver
import androidx.compose.runtime.saveable.listSaver
import androidx.compose.runtime.setValue
import com.agentplatform.mobile.AppController
import com.agentplatform.mobile.data.AgentGateway
import com.agentplatform.mobile.data.CommandReceipt
import com.agentplatform.mobile.data.ComposerMode
import com.agentplatform.mobile.data.DraftStore
import com.agentplatform.mobile.data.EffortLevel
import com.agentplatform.mobile.data.GatewayException
import com.agentplatform.mobile.data.PermissionMode
import com.agentplatform.mobile.data.QueuedPromptDraft
import com.agentplatform.mobile.data.RemoteAttachment
import com.agentplatform.mobile.data.RemoteBinding
import com.agentplatform.mobile.data.RemoteCommandRecord
import com.agentplatform.mobile.data.describeGatewayError
import com.agentplatform.mobile.data.optNullableString
import com.agentplatform.mobile.data.optStringOrEmpty
import com.agentplatform.mobile.data.sendPromptCommand
import java.io.IOException
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONObject

@Immutable
data class ResumeDraft(
    val runnerId: String,
    val workspaceId: String,
    val providerSessionId: String,
)

internal val ResumeDraftSaver: Saver<ResumeDraft?, Any> =
    listSaver(
        save = { draft ->
            draft?.let { listOf(it.runnerId, it.workspaceId, it.providerSessionId) }.orEmpty()
        },
        restore = { parts ->
            if (parts.size == 3) ResumeDraft(parts[0], parts[1], parts[2]) else null
        },
    )

internal data class TurnSeed(
    val targetSessionKey: String,
    val effort: EffortLevel = EffortLevel.DEFAULT,
    val model: String = "",
    val permissionMode: PermissionMode = PermissionMode.DEFAULT,
    val permissionTouched: Boolean = false,
)

internal fun AppController.initialPromptKey(sessionKey: String): String? {
    val gateway = state.config?.gatewayBase ?: return null
    val account = state.account?.userId?.takeIf(String::isNotBlank) ?: return null
    return "$gateway\n$account\n$sessionKey"
}

@Composable
internal fun rememberRemotePromptQueue(
    key: String?,
    store: DraftStore?,
    onError: (String) -> Unit,
): RemotePromptQueue {
    val scope = rememberCoroutineScope()
    val latestError by rememberUpdatedState(onError)
    val queue = remember(key, store) { RemotePromptQueue(key, store, scope) { latestError(it) } }
    LaunchedEffect(queue) { queue.restore() }
    return queue
}

internal class RemotePromptQueue(
    private val key: String?,
    private val store: DraftStore?,
    private val scope: CoroutineScope,
    private val onError: (String) -> Unit,
) {
    var current by mutableStateOf<QueuedPromptDraft?>(null)
        private set
    var updating by mutableStateOf(false)
        private set
    private var loaded = false

    suspend fun restore() {
        val storageKey = key ?: return
        withContext(Dispatchers.IO) { runCatching { store?.restoreQueuedPrompt(storageKey) } }
            .onSuccess {
                current = it
                loaded = true
            }
            .onFailure { onError("无法读取待发队列。") }
    }

    fun replace(next: QueuedPromptDraft?, afterSave: () -> Unit = {}) {
        if (updating) return
        if (key == null || store == null || !loaded) {
            onError("待发队列尚未就绪，请重新打开会话。")
            return
        }
        val previous = current
        val previousId = previous?.clientCmdId
        current = next
        updating = true
        scope.launch {
            val result =
                try {
                    withContext(Dispatchers.IO) {
                        runCatching {
                            if (next != null) store.saveQueuedPrompt(key, next, previousId)
                            else if (previousId != null) store.clearQueuedPrompt(key, previousId)
                        }
                    }
                } finally {
                    updating = false
                }
            result.onSuccess {
                current = next
                afterSave()
            }.onFailure {
                current = previous
                onError((it as? IOException)?.message ?: "无法保存待发队列。")
            }
        }
    }
}

internal fun AppController.dispatchSessionLaunch(
    scope: CoroutineScope,
    runnerId: String,
    hubSessionId: String,
    hostGeneration: String?,
    action: JSONObject,
    firstPrompt: JSONObject?,
    onResult: (Result<CommandReceipt>) -> Unit,
) {
    if (firstPrompt == null) {
        dispatch(runnerId, hubSessionId, hostGeneration, action, onResult = onResult)
        return
    }
    val key = initialPromptKey("$runnerId/$hubSessionId")
    val epoch = currentSessionEpoch()
    scope.launch {
        val staged = withContext(Dispatchers.IO) {
            runCatching {
                checkNotNull(draftStore).stageInitialPrompt(checkNotNull(key), checkNotNull(hostGeneration), firstPrompt)
            }
        }
        if (epoch != currentSessionEpoch()) {
            onResult(Result.failure(kotlinx.coroutines.CancellationException("session_changed")))
            return@launch
        }
        staged.fold(
            onSuccess = { dispatch(runnerId, hubSessionId, hostGeneration, action, onResult = onResult) },
            onFailure = { onResult(Result.failure(it)) },
        )
    }
}

internal fun firstPromptOf(
    prompt: String,
    effort: EffortLevel,
    model: String,
    permissionMode: PermissionMode,
    attachments: List<RemoteAttachment>,
): JSONObject? {
    val text = prompt.trim()
    if (text.isEmpty() && attachments.isEmpty()) return null
    return sendPromptCommand(
        text = text,
        effort = effort,
        model = model,
        permissionMode = permissionMode,
        attachments = attachments,
    )
}

internal fun TurnSeed.forSession(sessionKey: String): TurnSeed? =
    takeIf { it.targetSessionKey == sessionKey }

internal fun publishedCommandBinding(
    generation: String,
    detail: RemoteBinding?,
    snapshot: RemoteBinding?,
): RemoteBinding? =
    (detail ?: snapshot)?.takeIf {
        generation.isNotBlank() && it.hostGeneration == generation && it.providerSessionId.isNotBlank()
    }

internal fun shouldApplyAsyncNavigation(launchEpoch: Long, currentEpoch: Long): Boolean =
    launchEpoch == currentEpoch

internal fun rebaseUnseededOptimisticPrompts(
    prompts: List<OptimisticPrompt>,
    seededUserRowCount: Int,
): List<OptimisticPrompt> {
    if (prompts.none { it.createdUnseeded }) return prompts
    var offset = 0
    return prompts.map { prompt ->
        if (!prompt.createdUnseeded) {
            prompt
        } else {
            offset += 1
            prompt.copy(
                neededUserRows = maxOf(prompt.neededUserRows, seededUserRowCount + offset),
                createdUnseeded = false,
            )
        }
    }
}

internal fun shouldSettleOptimisticPrompt(
    prompt: OptimisticPrompt,
    userRowCount: Int,
    seeded: Boolean,
    commands: List<RemoteCommandRecord>,
    renderedItemIds: Set<String> = emptySet(),
    liveUserTexts: Set<String> = emptySet(),
): Boolean {
    val cid = prompt.clientCmdId?.takeIf { it.isNotBlank() }
    if (cid != null) {
        if ("pending:$cid" in renderedItemIds || cid in renderedItemIds) {
            return true
        }
        val matched = commands.firstOrNull { it.command.optStringOrEmpty("client_cmd_id") == cid }
        if (matched != null) {
            val receipt = matched.receipt
            val status = receipt?.optStringOrEmpty("status").orEmpty()
            val acceptedTurnId =
                if (status == "accepted") {
                    receipt?.optJSONObject("result")?.optJSONObject("turn")?.optStringOrEmpty("id").orEmpty()
                } else {
                    ""
                }
            if (acceptedTurnId.isNotEmpty() && "user:$acceptedTurnId" in renderedItemIds) {
                return true
            }
            if (status.isNotEmpty() && status != "accepted") {
                return true
            }
            if (prompt.text.trim() in liveUserTexts) {
                return true
            }
        }
    }
    if (!seeded || prompt.createdUnseeded) {
        return false
    }
    return optimisticPromptLanded(prompt.neededUserRows, userRowCount)
}

internal fun filterPendingOptimisticPrompts(
    prompts: List<OptimisticPrompt>,
    baseConversation: List<TranscriptItem>,
    commands: List<RemoteCommandRecord>,
    seeded: Boolean,
): List<OptimisticPrompt> {
    if (prompts.isEmpty()) return emptyList()
    val renderedIds = baseConversation.mapTo(HashSet(baseConversation.size)) { it.id }
    val liveUserTexts =
        baseConversation
            .filter { !it.history && it.kind == TranscriptKind.USER }
            .mapTo(HashSet()) { it.text.trim() }
    val userRowCount = baseConversation.count { it.kind == TranscriptKind.USER }
    return prompts.filterNot { prompt ->
        shouldSettleOptimisticPrompt(
            prompt = prompt,
            userRowCount = userRowCount,
            seeded = seeded,
            commands = commands,
            renderedItemIds = renderedIds,
            liveUserTexts = liveUserTexts,
        )
    }
}

internal fun countAlreadyLandedUnseededLiveMatches(
    prompts: List<OptimisticPrompt>,
    baseConversation: List<TranscriptItem>,
): Int {
    val liveCounts = HashMap<String, Int>()
    for (item in baseConversation) {
        if (!item.history && item.kind == TranscriptKind.USER) {
            val key = item.text.trim()
            if (key.isNotEmpty()) liveCounts[key] = (liveCounts[key] ?: 0) + 1
        }
    }
    var matched = 0
    for (prompt in prompts) {
        if (!prompt.createdUnseeded) continue
        val key = prompt.text.trim()
        val avail = liveCounts[key] ?: 0
        if (avail > 0) {
            liveCounts[key] = avail - 1
            matched += 1
        }
    }
    return matched
}

internal fun pruneOptimisticPromptsTick(
    prompts: List<OptimisticPrompt>,
    baseConversation: List<TranscriptItem>,
    commands: List<RemoteCommandRecord>,
    seeded: Boolean,
    nowEpochMs: Long = System.currentTimeMillis(),
): List<OptimisticPrompt> {
    if (prompts.isEmpty()) return prompts
    val pending = filterPendingOptimisticPrompts(prompts, baseConversation, commands, seeded)
    return pending.filter { nowEpochMs - it.createdAt <= OPTIMISTIC_PROMPT_TTL_MS }
}

internal fun isIndeterminateCommandFailure(error: Throwable): Boolean {
    if (error is CancellationException) return false
    if (error is GatewayException) {
        if (error.status == 0 && error.code == "not_configured") return false
        if (error.status in 400..499 && error.status != 408 && error.status != 429) return false
        return true
    }
    return error is IOException
}

internal sealed interface PromptTimeoutReconcileOutcome {
    data object Accepted : PromptTimeoutReconcileOutcome
    data class Rejected(val code: String) : PromptTimeoutReconcileOutcome
    data object NotFound : PromptTimeoutReconcileOutcome
}

internal suspend fun reconcileIndeterminatePromptCommand(
    gateway: AgentGateway,
    runnerId: String,
    hubId: String,
    clientCmdId: String?,
): PromptTimeoutReconcileOutcome {
    val cid = clientCmdId?.takeIf { it.isNotBlank() } ?: return PromptTimeoutReconcileOutcome.NotFound
    val detail =
        withContext(Dispatchers.IO) {
            runCatching { gateway.fetchSession(runnerId, hubId) }.getOrNull()
        } ?: return PromptTimeoutReconcileOutcome.NotFound
    val matched =
        detail.commands.firstOrNull { it.command.optStringOrEmpty("client_cmd_id") == cid }
            ?: return PromptTimeoutReconcileOutcome.NotFound
    val receipt = matched.receipt ?: return PromptTimeoutReconcileOutcome.Accepted
    val status = receipt.optStringOrEmpty("status")
    return if (status.isEmpty() || status == "accepted") {
        PromptTimeoutReconcileOutcome.Accepted
    } else {
        PromptTimeoutReconcileOutcome.Rejected(
            receipt.optNullableString("code") ?: "remote_request_failed",
        )
    }
}

internal suspend fun handlePromptSendFailure(
    failure: Throwable,
    gateway: AgentGateway,
    controller: AppController,
    runnerId: String,
    hubId: String,
    mintedClientCmdId: String?,
    wakeChannel: Channel<Unit>,
    onAcceptedOnServer: (String) -> Unit = {},
    onRollbackAndShowError: (String) -> Unit,
) {
    if (isIndeterminateCommandFailure(failure)) {
        when (val outcome = reconcileIndeterminatePromptCommand(gateway, runnerId, hubId, mintedClientCmdId)) {
            PromptTimeoutReconcileOutcome.Accepted -> {
                if (mintedClientCmdId != null) {
                    controller.forgetCommandClientId(mintedClientCmdId)
                    onAcceptedOnServer(mintedClientCmdId)
                }
                wakeChannel.trySend(Unit)
                return
            }
            is PromptTimeoutReconcileOutcome.Rejected -> {
                mintedClientCmdId?.let(controller::forgetCommandClientId)
                onRollbackAndShowError(describeGatewayError(GatewayException(409, outcome.code)))
                wakeChannel.trySend(Unit)
                return
            }
            PromptTimeoutReconcileOutcome.NotFound -> Unit
        }
    }
    onRollbackAndShowError(describeGatewayError(failure))
}

@Composable
internal fun rememberPendingOptimisticPrompts(
    optimisticPrompts: List<OptimisticPrompt>,
    baseConversation: List<TranscriptItem>,
    commands: List<RemoteCommandRecord>,
    seeded: Boolean,
    onUpdateOptimisticPrompts: (List<OptimisticPrompt>) -> Unit,
): List<OptimisticPrompt> {
    val latestConversation by rememberUpdatedState(baseConversation)
    val latestCommands by rememberUpdatedState(commands)
    val latestUpdate by rememberUpdatedState(onUpdateOptimisticPrompts)
    val userRowCount = remember(baseConversation) { baseConversation.count { it.kind == TranscriptKind.USER } }
    LaunchedEffect(seeded, userRowCount, optimisticPrompts, baseConversation, commands) {
        if (seeded && optimisticPrompts.any { it.createdUnseeded }) {
            val remaining =
                filterPendingOptimisticPrompts(
                    prompts = optimisticPrompts,
                    baseConversation = baseConversation,
                    commands = commands,
                    seeded = false,
                )
            val alreadyLandedLive = countAlreadyLandedUnseededLiveMatches(remaining, baseConversation)
            val rebaseBase = (userRowCount - alreadyLandedLive).coerceAtLeast(0)
            latestUpdate(rebaseUnseededOptimisticPrompts(remaining, rebaseBase))
        }
    }
    LaunchedEffect(optimisticPrompts, seeded) {
        while (optimisticPrompts.isNotEmpty()) {
            delay(1_000L)
            val kept = pruneOptimisticPromptsTick(optimisticPrompts, latestConversation, latestCommands, seeded)
            if (kept.size != optimisticPrompts.size) latestUpdate(kept)
        }
    }
    return remember(optimisticPrompts, baseConversation, commands, seeded) {
        filterPendingOptimisticPrompts(optimisticPrompts, baseConversation, commands, seeded)
    }
}

internal fun buildInlineQueuedBubble(
    queued: QueuedPromptDraft?,
    recoveryGeneration: String?,
    failedQueueIds: Set<String>,
    mode: ComposerMode,
): InlineQueuedBubble? {
    if (queued == null) return null
    val preview =
        queued.text.ifBlank {
            "附件：${queued.attachments.joinToString("、") { it.name }}"
        } +
            if (queued.text.isNotBlank() && queued.attachments.isNotEmpty()) {
                "\n（含 ${queued.attachments.size} 个附件）"
            } else {
                ""
            }
    return when {
        recoveryGeneration != null ->
            InlineQueuedBubble(
                draft = queued,
                text = preview,
                status = UserMessageStatus.FAILED,
                detail = "未发送 · 连接已重置",
            )
        queued.submission != null ->
            InlineQueuedBubble(
                draft = queued,
                text = preview,
                status = UserMessageStatus.SENDING,
                detail = "发送中…",
            )
        queued.clientCmdId in failedQueueIds || (mode != ComposerMode.BUSY && !queued.sendWhenConnected) ->
            InlineQueuedBubble(
                draft = queued,
                text = preview,
                status = UserMessageStatus.FAILED,
                detail = "未发送",
            )
        else ->
            InlineQueuedBubble(
                draft = queued,
                text = preview,
                status = UserMessageStatus.QUEUED,
                detail = if (queued.count > 1) "排队待发（已合并 ${queued.count} 条）" else "排队待发",
            )
    }
}
