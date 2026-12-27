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
import com.agentplatform.mobile.data.MessageImageData
import com.agentplatform.mobile.data.PermissionMode
import com.agentplatform.mobile.data.QueuedPromptDraft
import com.agentplatform.mobile.data.RemoteAttachment
import com.agentplatform.mobile.data.RemoteBinding
import com.agentplatform.mobile.data.RemoteCommandRecord
import com.agentplatform.mobile.data.describeGatewayError
import com.agentplatform.mobile.data.extractAttachmentImagesAndLabels
import com.agentplatform.mobile.data.extractCommandPromptTextAndImagesJson
import com.agentplatform.mobile.data.optNullableString
import com.agentplatform.mobile.data.optStringOrEmpty
import com.agentplatform.mobile.data.sendPromptCommand
import com.agentplatform.mobile.data.toInitialPromptPayload
import com.agentplatform.mobile.data.userMessageMatchKey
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
    val initialPromptText: String = "",
    val initialPromptImages: List<MessageImageData> = emptyList(),
    val initialClientCmdId: String? = null,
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

    fun replace(
        next: QueuedPromptDraft?,
        onFailure: ((String) -> Unit)? = null,
        afterSave: () -> Unit = {},
    ) {
        if (updating) {
            onFailure?.invoke("待发队列正在更新，请稍后重试。")
            return
        }
        if (key == null || store == null || !loaded) {
            val msg = "待发队列尚未就绪，请重新打开会话。"
            if (onFailure != null) onFailure(msg) else onError(msg)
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
                val msg = (it as? IOException)?.message ?: "无法保存待发队列。"
                if (onFailure != null) onFailure(msg) else onError(msg)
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
    val launchMode = action.optStringOrEmpty("mode")
    val supportsAtomicLaunch = state.snapshot.host(runnerId)?.connectInitialPrompt == true
    if (supportsAtomicLaunch && launchMode != "preview" && launchMode != "attach") {
        val atomicAction =
            JSONObject(action, action.keys().asSequence().toList().toTypedArray())
                .put("initial_prompt", toInitialPromptPayload(firstPrompt))
        dispatch(runnerId, hubSessionId, hostGeneration, atomicAction, onResult = onResult)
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
    acquireControl: Boolean = false,
): JSONObject? {
    val text = prompt.trim()
    if (text.isEmpty() && attachments.isEmpty()) return null
    return sendPromptCommand(
        text = text,
        effort = effort,
        model = model,
        permissionMode = permissionMode,
        attachments = attachments,
        acquireControl = acquireControl,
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
        val matched = commands.firstOrNull { it.clientCmdId == cid }
        if (matched != null) {
            if (matched.hasReceipt) {
                val status = matched.receiptStatus
                val acceptedTurnId = if (status == "accepted") matched.receiptTurnId else ""
                if (acceptedTurnId.isNotEmpty() && "user:$acceptedTurnId" in renderedItemIds) {
                    return true
                }
                if (status.isNotEmpty() && status != "accepted") {
                    return true
                }
            }
            // Only unseeded prompts waiting for a bare live userMessage (without a turn-scoped id)
            // may settle via liveUserTexts, and only once userRowCount satisfies neededUserRows so
            // earlier live turns with identical short text (e.g. "继续") never swallow new prompts.
            val matchKey = userMessageMatchKey(prompt.text, prompt.images)
            if (
                prompt.createdUnseeded &&
                optimisticPromptLanded(prompt.neededUserRows, userRowCount) &&
                matchKey.isNotEmpty() &&
                matchKey in liveUserTexts
            ) {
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
    val unclaimedLiveCounts = HashMap<String, Int>()
    for (item in baseConversation) {
        if (!item.history && item.kind == TranscriptKind.USER && !item.id.startsWith("user:") && !item.id.startsWith("pending:")) {
            val key = userMessageMatchKey(item.text, item.images)
            if (key.isNotEmpty()) unclaimedLiveCounts[key] = (unclaimedLiveCounts[key] ?: 0) + 1
        }
    }
    val userRowCount = baseConversation.count { it.kind == TranscriptKind.USER }
    return prompts.filterNot { prompt ->
        val key = userMessageMatchKey(prompt.text, prompt.images)
        val hasUnclaimedLive = key.isNotEmpty() && (unclaimedLiveCounts[key] ?: 0) > 0
        val settled =
            shouldSettleOptimisticPrompt(
                prompt = prompt,
                userRowCount = userRowCount,
                seeded = seeded,
                commands = commands,
                renderedItemIds = renderedIds,
                liveUserTexts = if (hasUnclaimedLive) setOf(key) else emptySet(),
            )
        if (settled && prompt.createdUnseeded && hasUnclaimedLive) {
            unclaimedLiveCounts[key] = (unclaimedLiveCounts[key] ?: 1) - 1
        }
        settled
    }
}

internal fun countAlreadyLandedUnseededLiveMatches(
    prompts: List<OptimisticPrompt>,
    baseConversation: List<TranscriptItem>,
): Int {
    val liveCounts = HashMap<String, Int>()
    for (item in baseConversation) {
        if (!item.history && item.kind == TranscriptKind.USER) {
            val key = userMessageMatchKey(item.text, item.images)
            if (key.isNotEmpty()) liveCounts[key] = (liveCounts[key] ?: 0) + 1
        }
    }
    var matched = 0
    for (prompt in prompts) {
        if (!prompt.createdUnseeded) continue
        val key = userMessageMatchKey(prompt.text, prompt.images)
        val avail = if (key.isNotEmpty()) liveCounts[key] ?: 0 else 0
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
    val (images, nonImageLabels) = extractAttachmentImagesAndLabels(queued.attachments)
    val preview =
        when {
            nonImageLabels.isEmpty() -> queued.text
            queued.text.isBlank() ->
                "附件：${nonImageLabels.joinToString("、") { it.removePrefix("[附件: ").removeSuffix("]") }}"
            else -> "${queued.text}\n（含 ${nonImageLabels.size} 个附件）"
        }
    return when {
        recoveryGeneration != null ->
            InlineQueuedBubble(
                draft = queued,
                text = preview,
                status = UserMessageStatus.FAILED,
                detail = "未发送 · 连接已重置",
                images = images,
            )
        queued.submission != null ->
            InlineQueuedBubble(
                draft = queued,
                text = preview,
                status = UserMessageStatus.SENDING,
                detail = "发送中…",
                images = images,
            )
        queued.clientCmdId in failedQueueIds || (mode != ComposerMode.BUSY && !queued.sendWhenConnected) ->
            InlineQueuedBubble(
                draft = queued,
                text = preview,
                status = UserMessageStatus.FAILED,
                detail = "未发送",
                images = images,
            )
        else ->
            InlineQueuedBubble(
                draft = queued,
                text = preview,
                status = UserMessageStatus.QUEUED,
                detail = if (queued.count > 1) "排队待发（已合并 ${queued.count} 条）" else "排队待发",
                images = images,
            )
    }
}

internal data class OptimisticPrompt(
    val id: String,
    val text: String,
    val neededUserRows: Int,
    val createdAt: Long = System.currentTimeMillis(),
    val clientCmdId: String? = null,
    val createdUnseeded: Boolean = false,
    val images: List<MessageImageData> = emptyList(),
)

internal const val OPTIMISTIC_PROMPT_TTL_MS = 90_000L

internal fun OptimisticPrompt.toTranscriptItem() =
    TranscriptItem(id = id, kind = TranscriptKind.USER, text = text, images = images)

internal data class RejectedPromptRef(
    val clientCmdId: String?,
    val text: String,
)

internal data class RejectedCommandOutcome(
    val newIds: Set<String>,
    val errorMessage: String?,
    val prunedPromptText: String?,
    val prunedPrompts: List<RejectedPromptRef> = emptyList(),
    val latestCode: String? = null,
    val latestAction: String? = null,
)

internal fun pruneRejectedOptimisticPrompts(
    prompts: List<OptimisticPrompt>,
    outcome: RejectedCommandOutcome,
): List<OptimisticPrompt> {
    if (prompts.isEmpty() || outcome.prunedPrompts.isEmpty()) return prompts
    val remaining = prompts.toMutableList()
    for (ref in outcome.prunedPrompts) {
        val idxById =
            ref.clientCmdId?.takeIf { it.isNotBlank() }?.let { cid ->
                remaining.indexOfFirst { it.clientCmdId == cid }
            } ?: -1
        val idx =
            if (idxById >= 0) {
                idxById
            } else if (ref.text.isNotBlank()) {
                remaining.indexOfLast {
                    it.text == ref.text || ref.text.startsWith("${it.text}\n[附件: ")
                }
            } else {
                -1
            }
        if (idx >= 0) remaining.removeAt(idx)
    }
    return remaining
}

internal fun evaluateRejectedCommands(
    commands: List<RemoteCommandRecord>,
    handledIds: Set<String>,
    announceErrors: Boolean,
): RejectedCommandOutcome {
    val rejected =
        commands.filter { cmd ->
            val status = if (cmd.hasReceipt) cmd.receiptStatus else ""
            status.isNotEmpty() && status != "accepted"
        }
    if (rejected.isEmpty()) return RejectedCommandOutcome(emptySet(), null, null)
    val unseen = mutableListOf<RemoteCommandRecord>()
    val newIds = mutableSetOf<String>()
    for ((index, cmd) in rejected.withIndex()) {
        val id = cmd.clientCmdId.ifBlank {
            val seqVal = if (cmd.hasReceipt && cmd.receiptSeqOrDefault > 0L) cmd.receiptSeqOrDefault else index.toLong()
            "seq:$seqVal"
        }
        if (id !in handledIds) {
            newIds += id
            unseen += cmd
        }
    }
    if (!announceErrors || unseen.isEmpty()) {
        val latest = unseen.lastOrNull()
        return RejectedCommandOutcome(
            newIds = newIds,
            errorMessage = null,
            prunedPromptText = null,
            latestCode = latest?.receiptCode,
            latestAction = latest?.action,
        )
    }
    val latest = unseen.last()
    val code = latest.receiptCode
    val reason =
        latest.receiptMessage
            ?: latest.receiptError
            ?: latest.receiptStatus
    val message =
        if (code != null) {
            describeGatewayError(GatewayException(409, code))
        } else if (reason.isNotBlank()) {
            "指令被拒绝: $reason"
        } else {
            "指令被拒绝"
        }
    val prunedPrompts =
        unseen.mapNotNull { cmd ->
            if (!isPromptCarryingCommand(cmd)) return@mapNotNull null
            val cid = cmd.clientCmdId.takeIf { it.isNotBlank() }
            val text = commandPromptTextOf(cmd)
            if (cid == null && text.isBlank()) null else RejectedPromptRef(cid, text)
        }
    val promptText =
        if (isPromptCarryingCommand(latest)) {
            commandPromptTextOf(latest).takeIf { it.isNotBlank() }
        } else {
            prunedPrompts.lastOrNull()?.text?.takeIf { it.isNotBlank() }
        }
    return RejectedCommandOutcome(
        newIds = newIds,
        errorMessage = message,
        prunedPromptText = promptText,
        prunedPrompts = prunedPrompts,
        latestCode = code,
        latestAction = latest.action,
    )
}

internal fun buildLaunchTurnSeed(
    seed: TurnSeed,
    launchedKey: String,
    command: JSONObject,
    firstPrompt: JSONObject?,
    supportsConnectInitialPrompt: Boolean,
    clientCmdId: String,
): TurnSeed {
    val launchMode = command.optStringOrEmpty("mode")
    val (atomicInitialPromptText, atomicInitialPromptImages) =
        if (firstPrompt != null && supportsConnectInitialPrompt && launchMode != "preview" && launchMode != "attach") {
            extractCommandPromptTextAndImagesJson(firstPrompt)
        } else {
            "" to emptyList()
        }
    val hasInitial = atomicInitialPromptText.isNotBlank() || atomicInitialPromptImages.isNotEmpty()
    return seed.copy(
        targetSessionKey = launchedKey,
        initialPromptText = atomicInitialPromptText,
        initialPromptImages = atomicInitialPromptImages,
        initialClientCmdId = clientCmdId.takeIf { hasInitial && it.isNotBlank() },
    )
}

internal fun buildLaunchPendingMeta(
    runnerId: String,
    hubSessionId: String,
    command: JSONObject,
): PendingSessionMeta {
    val launchMode = command.optStringOrEmpty("mode")
    return PendingSessionMeta(
        runnerId = runnerId,
        hubSessionId = hubSessionId,
        providerSessionId = command.optStringOrEmpty("provider_session_id"),
        workspacePath = command.optStringOrEmpty("workspace_path"),
        providerWire = command.optNullableString("agent_type"),
        readOnly = launchMode == "preview",
        controlConnected = launchMode != "preview",
    )
}

internal fun initialOptimisticPromptsForLaunch(
    seed: TurnSeed?,
    hubId: String,
    initiallySeeded: Boolean,
): List<OptimisticPrompt> {
    val initText = seed?.initialPromptText?.trim().orEmpty()
    val initImages = seed?.initialPromptImages.orEmpty()
    if (initText.isEmpty() && initImages.isEmpty()) return emptyList()
    val cid = seed?.initialClientCmdId?.takeIf { it.isNotBlank() }
    return listOf(
        OptimisticPrompt(
            id = cid?.let { "optimistic-$it" } ?: "optimistic-launch-$hubId",
            text = initText,
            neededUserRows = 1,
            createdUnseeded = !initiallySeeded,
            clientCmdId = cid,
            images = initImages,
        ),
    )
}
