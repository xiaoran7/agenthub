package com.agentplatform.mobile.notify

import android.app.KeyguardManager
import android.content.Context
import android.os.PowerManager
import com.agentplatform.mobile.AgentHubApplication
import com.agentplatform.mobile.data.AppConfig
import com.agentplatform.mobile.data.ExecutionState
import com.agentplatform.mobile.data.ParsedRemotePayload
import com.agentplatform.mobile.data.PendingApproval
import com.agentplatform.mobile.data.RemoteEvent
import com.agentplatform.mobile.data.Snapshot
import com.agentplatform.mobile.data.optNullableString
import com.agentplatform.mobile.data.optStringOrEmpty
import com.agentplatform.mobile.ui.workspaceLabel
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.asSharedFlow
import org.json.JSONObject

enum class InAppAlertKind {
    APPROVAL,
    QUESTION,
    REPLY,
    ERROR,
}

data class InAppAlert(
    val id: String,
    val sessionKey: String,
    val title: String,
    val body: String,
    val kind: InAppAlertKind,
)

/**
 * Deduplicating notification router observing both Gateway snapshots and live
 * SSE frames. Suppresses alerts for the session already open in foreground,
 * honors quiet hours, cancels resolved alerts, and invokes OS NotificationManager
 * Binder IPC outside the monitor lock.
 */
class SessionNotificationMonitor(private val context: Context) {
    private val prefsStore: NotificationPrefsStore
        get() = (context.applicationContext as? AgentHubApplication)?.notificationPrefsStore
            ?: NotificationPrefsStore(context.applicationContext)

    private val lock = Any()
    private val dispatchLock = Any()
    private val seenIds = LinkedHashSet<String>()
    private val resolvedApprovalIds = LinkedHashSet<String>()
    private val lastStates = HashMap<String, ExecutionState>()
    private val sessionTitles = HashMap<String, String>()
    private val primedQuestionRunners = HashSet<String>()
    private val recentDoneAtMs = HashMap<String, Long>()
    private val recentErrorAtMs = HashMap<String, Long>()
    private val turnTracker = SessionTurnTrackingState()
    private var primedSnapshot = false
    private var sessionGeneration = 0L

    private val _inAppAlerts = MutableSharedFlow<InAppAlert>(extraBufferCapacity = 16)
    val inAppAlerts: SharedFlow<InAppAlert> = _inAppAlerts.asSharedFlow()

    fun reset() {
        synchronized(dispatchLock) {
            synchronized(lock) {
                sessionGeneration += 1
                seenIds.clear()
                resolvedApprovalIds.clear()
                lastStates.clear()
                sessionTitles.clear()
                primedQuestionRunners.clear()
                recentDoneAtMs.clear()
                recentErrorAtMs.clear()
                turnTracker.clearAll()
                primedSnapshot = false
            }
            NotificationDedupRegistry.clear()
            AgentNotifications.clearSessionNotifications(context)
        }
    }

    fun onSnapshot(snapshot: Snapshot) = onSnapshot(snapshot, sourceConfig = null)

    internal fun onSnapshot(snapshot: Snapshot, sourceConfig: AppConfig?) {
        val settings = prefsStore.load()
        val pendingEffects = mutableListOf<() -> Unit>()
        val nowMs = System.currentTimeMillis()

        val generation = synchronized(lock) {
            if (!isCurrentConfig(sourceConfig)) return
            for (session in snapshot.sessions) {
                val label = session.binding.title.ifBlank { workspaceLabel(session.binding.workspacePath) }.trim()
                if (label.isNotEmpty()) sessionTitles[session.key] = label
            }
            if (!primedSnapshot) {
                primedSnapshot = true
                for (session in snapshot.sessions) {
                    lastStates[session.key] = session.binding.executionState
                }
                for (host in snapshot.hosts) {
                    val questions = host.hello?.pendingQuestionsList
                    if (questions != null) {
                        primedQuestionRunners.add(host.runnerId)
                        questions.forEach { markSeenLocked("q:${it.questionId}") }
                    }
                }
            }

            // 1. Newly appeared approvals & questions (foreground + background monitor)
            for (host in snapshot.hosts) {
                if (host.revoked || !host.online) continue
                for (appr in host.hello?.pendingApprovalsList.orEmpty()) {
                    scheduleApprovalLocked(pendingEffects, settings, host.runnerId, appr)
                }
                val questions = host.hello?.pendingQuestionsList.orEmpty()
                if (host.hello != null && primedQuestionRunners.add(host.runnerId)) {
                    // First full /hello hydration for this runner: prime existing questions without flooding.
                    questions.forEach { markSeenLocked("q:${it.questionId}") }
                } else {
                    for (q in questions) {
                        val key = "q:${q.questionId}"
                        if (!markSeenLocked(key)) continue
                        val sessionKey = "${host.runnerId}/${q.hubSessionId}"
                        val title = q.header?.takeIf { it.isNotBlank() } ?: "Agent 等待你的回答"
                        val body = q.prompt
                        scheduleDispatchLocked(
                            pendingEffects = pendingEffects,
                            settings = settings,
                            enabled = settings.notifyApprovals,
                            sessionKey = sessionKey,
                            kind = InAppAlertKind.QUESTION,
                            alertId = key,
                            title = title,
                            body = body,
                            postOs = {
                                AgentNotifications.postQuestion(
                                    context = context,
                                    runnerId = host.runnerId,
                                    hubSessionId = q.hubSessionId,
                                    questionId = q.questionId,
                                    title = title,
                                    body = body,
                                )
                            },
                        )
                    }
                }
            }

            // 2. RUNNING -> IDLE/COMPLETED/ERROR transitions (foreground + background monitor)
            for (session in snapshot.sessions) {
                val prev = lastStates[session.key]
                val curr = session.binding.executionState
                if (curr != ExecutionState.UNKNOWN) {
                    lastStates[session.key] = curr
                }
                if (prev == ExecutionState.RUNNING &&
                    (curr == ExecutionState.IDLE || curr == ExecutionState.COMPLETED)
                ) {
                    if (turnTracker.hasActiveBgTools(session.key)) {
                        lastStates[session.key] = ExecutionState.RUNNING
                        continue
                    }
                    if (!shouldNotifyRecentLocked(recentDoneAtMs, session.key, nowMs, DONE_COOLDOWN_MS)) {
                        continue
                    }
                    val title = session.binding.title.ifBlank { workspaceLabel(session.binding.workspacePath) }.ifBlank { "会话" }
                    val key = "done:${session.key}:${nowMs / DONE_COOLDOWN_MS}"
                    if (markSeenLocked(key)) {
                        val preview = turnTracker.consumeReplyPreview(session.key, null)
                        val bannerBody = formatCompletionNotificationBody(preview, "本轮任务已执行完成，点击查看结果。")
                        val osBody = formatCompletionNotificationBody(preview, "本轮任务已执行完成，点击查看结果或直接回复。")
                        scheduleDispatchLocked(
                            pendingEffects = pendingEffects,
                            settings = settings,
                            enabled = settings.notifyReplies,
                            sessionKey = session.key,
                            kind = InAppAlertKind.REPLY,
                            alertId = key,
                            title = "$title 已完成",
                            body = bannerBody,
                            postOs = {
                                AgentNotifications.postReply(
                                    context = context,
                                    runnerId = session.runnerId,
                                    hubSessionId = session.binding.hubSessionId,
                                    hostGeneration = session.binding.hostGeneration,
                                    title = "$title 已完成",
                                    body = osBody,
                                    allowQuickReply = session.binding.controlConnected,
                                )
                            },
                        )
                    }
                } else if (prev != ExecutionState.ERROR && curr == ExecutionState.ERROR) {
                    if (!shouldNotifyRecentLocked(recentErrorAtMs, session.key, nowMs, ERROR_COOLDOWN_MS)) {
                        continue
                    }
                    val title = session.binding.title.ifBlank { workspaceLabel(session.binding.workspacePath) }.ifBlank { "会话" }
                    val key = "err:${session.key}:${nowMs / ERROR_COOLDOWN_MS}"
                    if (markSeenLocked(key)) {
                        scheduleDispatchLocked(
                            pendingEffects = pendingEffects,
                            settings = settings,
                            enabled = settings.notifyErrors,
                            sessionKey = session.key,
                            kind = InAppAlertKind.ERROR,
                            alertId = key,
                            title = "$title 执行异常",
                            body = "Agent 执行遇到错误，请点开查看详情。",
                            postOs = {
                                AgentNotifications.postError(
                                    context = context,
                                    sessionKey = session.key,
                                    title = "$title 执行异常",
                                    body = "Agent 执行遇到错误，请点开查看详情。",
                                )
                            },
                        )
                    }
                }
            }
            sessionGeneration
        }

        dispatchEffects(generation, pendingEffects, sourceConfig)
    }

    internal fun onRemoteEvent(event: RemoteEvent, sourceConfig: AppConfig) {
        val parsed = event.parsed
        if (parsed is ParsedRemotePayload.TokenUsage) {
            return
        }
        if (parsed is ParsedRemotePayload.Delta) {
            val hubId = parsed.eventHubSessionId.orEmpty()
            if (hubId.isNotBlank()) {
                synchronized(lock) {
                    if (isCurrentConfig(sourceConfig)) {
                        val sessionKey = "${event.runnerId}/$hubId"
                        lastStates[sessionKey] = ExecutionState.RUNNING
                        if (parsed.eventKind == "item/agentMessage/delta") {
                            turnTracker.appendStreamingReply(sessionKey, event.cursor, parsed.delta)
                        }
                    }
                }
            }
            return
        }
        if (parsed is ParsedRemotePayload.HistorySnapshot) {
            val hubId = parsed.eventHubSessionId.orEmpty()
            if (hubId.isNotBlank()) {
                synchronized(lock) {
                    if (isCurrentConfig(sourceConfig)) {
                        val sessionKey = "${event.runnerId}/$hubId"
                        if (turnTracker.trackSnapshotBgTasks(sessionKey, parsed.items)) {
                            lastStates[sessionKey] = ExecutionState.RUNNING
                        }
                    }
                }
            }
            return
        }
        if (parsed is ParsedRemotePayload.ItemLifecycle) {
            val hubId = parsed.eventHubSessionId.orEmpty()
            if (hubId.isNotBlank()) {
                synchronized(lock) {
                    if (isCurrentConfig(sourceConfig)) {
                        val sessionKey = "${event.runnerId}/$hubId"
                        parsed.binding?.let { b ->
                            val label = b.title.ifBlank { workspaceLabel(b.workspacePath) }.trim()
                            if (label.isNotEmpty()) sessionTitles[sessionKey] = label
                            if (b.executionState == ExecutionState.RUNNING) {
                                lastStates[sessionKey] = ExecutionState.RUNNING
                            }
                        }
                        if (turnTracker.trackLifecycleItem(sessionKey, parsed)) {
                            lastStates[sessionKey] = ExecutionState.RUNNING
                        }
                    }
                }
            }
            return
        }
        val settings = prefsStore.load()
        val pendingEffects = mutableListOf<() -> Unit>()
        val nowMs = System.currentTimeMillis()
        val generation = synchronized(lock) {
            if (!isCurrentConfig(sourceConfig)) return
            if (event.payloadType == "host_lost") {
                val key = "host_lost:${event.runnerId}:${event.cursor}"
                if (markSeenLocked(key)) {
                    scheduleDispatchLocked(
                        pendingEffects = pendingEffects,
                        settings = settings,
                        enabled = settings.notifyErrors,
                        sessionKey = "",
                        kind = InAppAlertKind.ERROR,
                        alertId = key,
                        title = "电脑端连接已中断",
                        body = "Runner 宿主进程异常退出或失联，请检查电脑端状态。",
                        postOs = {
                            AgentNotifications.postError(
                                context = context,
                                sessionKey = null,
                                title = "电脑端连接已中断",
                                body = "Runner 宿主进程异常退出或失联，请检查电脑端状态。",
                            )
                        },
                    )
                }
                // Fall through to execute effects outside lock.
            } else if (event.payloadType == "ready") {
                val sessions = event.payload.optJSONArray("sessions")
                if (sessions != null) {
                    for (i in 0 until sessions.length()) {
                        val s = sessions.optJSONObject(i) ?: continue
                        val hubId = s.optStringOrEmpty("hub_session_id")
                        if (hubId.isBlank()) continue
                        val sessionKey = "${event.runnerId}/$hubId"
                        val title =
                            s.optStringOrEmpty("title")
                                .ifBlank { workspaceLabel(s.optStringOrEmpty("workspace_path")) }
                                .trim()
                        if (title.isNotEmpty()) sessionTitles[sessionKey] = title
                        val curr = ExecutionState.fromWire(s.optStringOrEmpty("execution_state"))
                        recordStateTransitionLocked(
                            pendingEffects = pendingEffects,
                            settings = settings,
                            runnerId = event.runnerId,
                            hubSessionId = hubId,
                            hostGeneration = s.optStringOrEmpty("host_generation").ifBlank { event.payload.optStringOrEmpty("host_generation") },
                            controlConnected = s.optBoolean("control_connected", false),
                            nextState = curr,
                            nowMs = nowMs,
                        )
                    }
                }
            } else if (event.payloadType == "receipt") {
                val receipt = event.receipt ?: return
                val result = receipt.optJSONObject("result") ?: return
                if (receipt.optStringOrEmpty("status") == "accepted") {
                    if (result.optBoolean("response_sent")) {
                        resolveApprovalLocked(pendingEffects, result.optStringOrEmpty("approval_id"))
                        val qId = result.optStringOrEmpty("question_id")
                        if (qId.isNotBlank()) pendingEffects.add { AgentNotifications.cancelQuestion(context, qId) }
                    }
                    result.optJSONObject("binding")?.let { binding ->
                        val hubId = binding.optStringOrEmpty("hub_session_id")
                            .ifBlank { receipt.optStringOrEmpty("hub_session_id") }
                        if (hubId.isNotBlank()) {
                            updateTitleFromBindingLocked("${event.runnerId}/$hubId", binding)
                            val nextState = ExecutionState.fromWire(binding.optStringOrEmpty("execution_state"))
                            recordStateTransitionLocked(
                                pendingEffects = pendingEffects,
                                settings = settings,
                                runnerId = event.runnerId,
                                hubSessionId = hubId,
                                hostGeneration = binding.optStringOrEmpty("host_generation"),
                                controlConnected = binding.optBoolean("control_connected", false),
                                nextState = nextState,
                                nowMs = nowMs,
                            )
                        }
                    }
                }
            } else {
                val ev = event.event ?: return
                when (ev.optStringOrEmpty("kind")) {
                    "approval_requested" -> {
                        val approval = ev.optJSONObject("approval")?.let(PendingApproval::parse) ?: return
                        scheduleApprovalLocked(pendingEffects, settings, event.runnerId, approval)
                    }
                    "approval_resolved" -> {
                        val id = ev.optStringOrEmpty("approval_id")
                            .ifBlank { ev.optJSONObject("approval")?.optStringOrEmpty("approval_id").orEmpty() }
                        resolveApprovalLocked(pendingEffects, id)
                    }
                }
                val hubId = ev.optStringOrEmpty("hub_session_id")
                val sessionKey = "${event.runnerId}/$hubId"
                val hostGen = ev.optStringOrEmpty("host_generation")
                val controlConnected = ev.optJSONObject("binding")?.optBoolean("control_connected", false) ?: false

                if (hubId.isNotBlank()) when (ev.optStringOrEmpty("kind")) {
                    "question_requested" -> {
                        val q = ev.optJSONObject("question") ?: return
                        val qId = q.optStringOrEmpty("question_id").ifBlank { ev.optStringOrEmpty("question_id") }
                        if (qId.isBlank() || !markSeenLocked("q:$qId")) return
                        val title = q.optNullableString("header") ?: "Agent 等待你的回答"
                        val body = sanitizeNotificationText(q.optNullableString("prompt") ?: "请打开会话回答 Agent 的问题")
                        scheduleDispatchLocked(
                            pendingEffects = pendingEffects,
                            settings = settings,
                            enabled = settings.notifyApprovals,
                            sessionKey = sessionKey,
                            kind = InAppAlertKind.QUESTION,
                            alertId = "q:$qId",
                            title = title,
                            body = body,
                            postOs = {
                                AgentNotifications.postQuestion(
                                    context = context,
                                    runnerId = event.runnerId,
                                    hubSessionId = hubId,
                                    questionId = qId,
                                    title = title,
                                    body = body,
                                )
                            },
                        )
                    }
                    "question_resolved" -> {
                        val qId =
                            ev.optStringOrEmpty("question_id")
                                .ifBlank { ev.optJSONObject("question")?.optStringOrEmpty("question_id").orEmpty() }
                        if (qId.isNotBlank()) {
                            pendingEffects.add { AgentNotifications.cancelQuestion(context, qId) }
                        }
                    }
                    "session_bound" -> {
                        ev.optJSONObject("binding")?.let { binding ->
                            updateTitleFromBindingLocked(sessionKey, binding)
                            val nextState = ExecutionState.fromWire(binding.optStringOrEmpty("execution_state"))
                            recordStateTransitionLocked(
                                pendingEffects = pendingEffects,
                                settings = settings,
                                runnerId = event.runnerId,
                                hubSessionId = hubId,
                                hostGeneration = hostGen.ifBlank { binding.optStringOrEmpty("host_generation") },
                                controlConnected = controlConnected,
                                nextState = nextState,
                                nowMs = nowMs,
                            )
                        }
                    }
                    "turn/started" -> {
                        ev.optJSONObject("binding")?.let { updateTitleFromBindingLocked(sessionKey, it) }
                        turnTracker.onTurnStarted(sessionKey)
                        lastStates[sessionKey] = ExecutionState.RUNNING
                    }
                    "thread/status/changed" -> {
                        val binding = ev.optJSONObject("binding")
                        val title =
                            binding?.optStringOrEmpty("title").orEmpty()
                                .ifBlank { workspaceLabel(binding?.optStringOrEmpty("workspace_path").orEmpty()) }
                                .trim()
                        if (title.isNotEmpty()) sessionTitles[sessionKey] = title
                        val nextState = extractThreadStatusState(ev)
                        val activeTurn = binding?.optStringOrEmpty("current_turn_id").orEmpty()
                        // Codex emits a transient status=idle during MCP boot while current_turn_id is still set.
                        if (!(nextState == ExecutionState.IDLE && activeTurn.isNotBlank())) {
                            recordStateTransitionLocked(
                                pendingEffects = pendingEffects,
                                settings = settings,
                                runnerId = event.runnerId,
                                hubSessionId = hubId,
                                hostGeneration = hostGen.ifBlank { binding?.optStringOrEmpty("host_generation").orEmpty() },
                                controlConnected = controlConnected,
                                nextState = nextState,
                                nowMs = nowMs,
                            )
                        }
                    }
                    "turn/completed" -> {
                        val turn = ev.optJSONObject("raw")?.optJSONObject("params")?.optJSONObject("turn")
                        val turnId = turn?.optStringOrEmpty("id").orEmpty()
                        val status = extractTurnStatus(turn)
                        val turnError = extractTurnErrorMessage(turn)
                        if (status == "interrupted" || status == "cancelled" || status == "canceled") {
                            lastStates[sessionKey] = ExecutionState.IDLE
                            return
                        }
                        val failed = status == "failed" || status == "error" || !turnError.isNullOrBlank()
                        lastStates[sessionKey] = if (failed) ExecutionState.ERROR else ExecutionState.IDLE
                        if (failed) {
                            if (!shouldNotifyRecentLocked(recentErrorAtMs, sessionKey, nowMs, ERROR_COOLDOWN_MS)) {
                                return
                            }
                            val key = "turn_err:$sessionKey:${turnId.ifBlank { event.cursor.toString() }}"
                            if (!markSeenLocked(key)) return
                            val body = turnError ?: "本轮任务执行失败，请打开会话查看详情。"
                            scheduleDispatchLocked(
                                pendingEffects = pendingEffects,
                                settings = settings,
                                enabled = settings.notifyErrors,
                                sessionKey = sessionKey,
                                kind = InAppAlertKind.ERROR,
                                alertId = key,
                                title = "Agent 执行失败",
                                body = body,
                                postOs = {
                                    AgentNotifications.postError(
                                        context = context,
                                        sessionKey = sessionKey,
                                        title = "Agent 执行失败",
                                        body = body,
                                    )
                                },
                            )
                        } else {
                            if (turnTracker.hasActiveBgTools(sessionKey)) {
                                lastStates[sessionKey] = ExecutionState.RUNNING
                                return
                            }
                            if (!shouldNotifyRecentLocked(recentDoneAtMs, sessionKey, nowMs, DONE_COOLDOWN_MS)) {
                                return
                            }
                            val key = "turn_done:$sessionKey:${turnId.ifBlank { event.cursor.toString() }}"
                            if (!markSeenLocked(key)) return
                            ev.optJSONObject("binding")?.let { updateTitleFromBindingLocked(sessionKey, it) }
                            val sessionLabel = sessionTitles[sessionKey]?.takeIf { it.isNotBlank() }
                            val doneTitle = if (sessionLabel != null) "$sessionLabel 已完成" else "Agent 回复已完成"
                            val preview = turnTracker.consumeReplyPreview(sessionKey, turn?.optNullableString("output"))
                            val bannerBody = formatCompletionNotificationBody(preview, "本轮任务已结束，点击查看完整输出。")
                            val osBody = formatCompletionNotificationBody(preview, "本轮任务已结束，点击查看完整输出或快速回复。")
                            scheduleDispatchLocked(
                                pendingEffects = pendingEffects,
                                settings = settings,
                                enabled = settings.notifyReplies,
                                sessionKey = sessionKey,
                                kind = InAppAlertKind.REPLY,
                                alertId = key,
                                title = doneTitle,
                                body = bannerBody,
                                postOs = {
                                    AgentNotifications.postReply(
                                        context = context,
                                        runnerId = event.runnerId,
                                        hubSessionId = hubId,
                                        hostGeneration = hostGen,
                                        title = doneTitle,
                                        body = osBody,
                                        allowQuickReply = controlConnected,
                                    )
                                },
                            )
                        }
                    }
                    "error" -> {
                        val params = ev.optJSONObject("raw")?.optJSONObject("params")
                        if (params?.optBoolean("willRetry", false) == true ||
                            params?.optBoolean("will_retry", false) == true
                        ) {
                            return
                        }
                        if (!shouldNotifyRecentLocked(recentErrorAtMs, sessionKey, nowMs, ERROR_COOLDOWN_MS)) {
                            return
                        }
                        val key = "ev_err:$sessionKey:${event.cursor}"
                        if (!markSeenLocked(key)) return
                        val msg = sanitizeNotificationText(extractErrorMessage(params) ?: "执行过程中出现错误")
                        scheduleDispatchLocked(
                            pendingEffects = pendingEffects,
                            settings = settings,
                            enabled = settings.notifyErrors,
                            sessionKey = sessionKey,
                            kind = InAppAlertKind.ERROR,
                            alertId = key,
                            title = "Agent 执行出错",
                            body = msg,
                            postOs = {
                                AgentNotifications.postError(
                                    context = context,
                                    sessionKey = sessionKey,
                                    title = "Agent 执行出错",
                                    body = msg,
                                )
                            },
                        )
                    }
                }
            }
            sessionGeneration
        }

        dispatchEffects(generation, pendingEffects, sourceConfig)
    }

    private fun isCurrentConfig(sourceConfig: AppConfig?): Boolean {
        if (sourceConfig == null) return true
        val app = context.applicationContext as? AgentHubApplication ?: return true
        return app.secureConfigStore.load()?.normalized() == sourceConfig.normalized()
    }

    private fun scheduleApprovalLocked(
        effects: MutableList<() -> Unit>,
        settings: NotificationSettings,
        runnerId: String,
        approval: PendingApproval,
    ) {
        if (runnerId.isBlank() || approval.hubSessionId.isBlank() || approval.hostGeneration.isBlank() ||
            approval.approvalId.isBlank() || !markSeenLocked("appr:${approval.approvalId}")
        ) return
        val title = approval.toolName?.takeIf { it.isNotBlank() }?.let { "等待授权 · $it" } ?: "等待授权放行"
        val body = sanitizeNotificationText(approval.summary)
        scheduleDispatchLocked(
            pendingEffects = effects,
            settings = settings,
            enabled = settings.notifyApprovals,
            sessionKey = "$runnerId/${approval.hubSessionId}",
            kind = InAppAlertKind.APPROVAL,
            alertId = "appr:${approval.approvalId}",
            title = title,
            body = body,
            postOs = {
                if (synchronized(lock) { approval.approvalId !in resolvedApprovalIds }) {
                    AgentNotifications.postApproval(
                        context = context,
                        runnerId = runnerId,
                        hubSessionId = approval.hubSessionId,
                        hostGeneration = approval.hostGeneration,
                        approvalId = approval.approvalId,
                        title = title,
                        body = body,
                        canApprove = approval.canApprove,
                        canDecline = approval.canDecline,
                        riskLevel = approval.riskLevel,
                        hasDiff = !approval.diff.isNullOrBlank(),
                    )
                }
            },
        )
    }

    private fun recordStateTransitionLocked(
        pendingEffects: MutableList<() -> Unit>,
        settings: NotificationSettings,
        runnerId: String,
        hubSessionId: String,
        hostGeneration: String,
        controlConnected: Boolean,
        nextState: ExecutionState,
        nowMs: Long,
    ) {
        if (nextState == ExecutionState.UNKNOWN) return
        val sessionKey = "$runnerId/$hubSessionId"
        val prev = lastStates[sessionKey]
        lastStates[sessionKey] = nextState
        val label = sessionTitles[sessionKey]?.takeIf { it.isNotBlank() } ?: "会话"
        if (prev == ExecutionState.RUNNING &&
            (nextState == ExecutionState.IDLE || nextState == ExecutionState.COMPLETED)
        ) {
            if (turnTracker.hasActiveBgTools(sessionKey)) {
                lastStates[sessionKey] = ExecutionState.RUNNING
                return
            }
            if (!shouldNotifyRecentLocked(recentDoneAtMs, sessionKey, nowMs, DONE_COOLDOWN_MS)) return
            val key = "done:$sessionKey:${nowMs / DONE_COOLDOWN_MS}"
            if (!markSeenLocked(key)) return
            val title = "$label 已完成"
            val preview = turnTracker.consumeReplyPreview(sessionKey, null)
            val bannerBody = formatCompletionNotificationBody(preview, "本轮任务已执行完成，点击查看结果。")
            val osBody = formatCompletionNotificationBody(preview, "本轮任务已执行完成，点击查看结果或直接回复。")
            scheduleDispatchLocked(
                pendingEffects = pendingEffects,
                settings = settings,
                enabled = settings.notifyReplies,
                sessionKey = sessionKey,
                kind = InAppAlertKind.REPLY,
                alertId = key,
                title = title,
                body = bannerBody,
                postOs = {
                    AgentNotifications.postReply(
                        context = context,
                        runnerId = runnerId,
                        hubSessionId = hubSessionId,
                        hostGeneration = hostGeneration,
                        title = title,
                        body = osBody,
                        allowQuickReply = controlConnected,
                    )
                },
            )
        } else if (prev != ExecutionState.ERROR && nextState == ExecutionState.ERROR) {
            if (!shouldNotifyRecentLocked(recentErrorAtMs, sessionKey, nowMs, ERROR_COOLDOWN_MS)) return
            val key = "err:$sessionKey:${nowMs / ERROR_COOLDOWN_MS}"
            if (!markSeenLocked(key)) return
            val title = "$label 执行异常"
            scheduleDispatchLocked(
                pendingEffects = pendingEffects,
                settings = settings,
                enabled = settings.notifyErrors,
                sessionKey = sessionKey,
                kind = InAppAlertKind.ERROR,
                alertId = key,
                title = title,
                body = "Agent 执行遇到错误，请点开查看详情。",
                postOs = {
                    AgentNotifications.postError(
                        context = context,
                        sessionKey = sessionKey,
                        title = title,
                        body = "Agent 执行遇到错误，请点开查看详情。",
                    )
                },
            )
        }
    }

    private fun updateTitleFromBindingLocked(sessionKey: String, binding: JSONObject) {
        val title =
            binding.optStringOrEmpty("title")
                .ifBlank { workspaceLabel(binding.optStringOrEmpty("workspace_path")) }
                .trim()
        if (title.isNotEmpty()) sessionTitles[sessionKey] = title
    }

    private fun resolveApprovalLocked(effects: MutableList<() -> Unit>, id: String) {
        if (id.isBlank()) return
        rememberLocked(resolvedApprovalIds, id)
        markSeenLocked("appr:$id")
        effects.add { AgentNotifications.cancelApproval(context, id) }
    }

    private fun dispatchEffects(generation: Long, effects: List<() -> Unit>, sourceConfig: AppConfig?) {
        if (effects.isEmpty()) return
        synchronized(dispatchLock) {
            if (generation == sessionGeneration && isCurrentConfig(sourceConfig)) effects.forEach { it() }
        }
    }

    private fun scheduleDispatchLocked(
        pendingEffects: MutableList<() -> Unit>,
        settings: NotificationSettings,
        enabled: Boolean,
        sessionKey: String,
        kind: InAppAlertKind,
        alertId: String,
        title: String,
        body: String,
        postOs: () -> Unit,
    ) {
        if (!enabled) return
        if (settings.isQuietNow()) return

        pendingEffects.add {
            val foreground = AppVisibility.visible.value &&
                context.getSystemService(PowerManager::class.java)?.isInteractive != false &&
                context.getSystemService(KeyguardManager::class.java)?.isKeyguardLocked != true
            if (!foreground) {
                postOs()
            } else if (settings.inAppBanner && !AppVisibility.isViewingSession(sessionKey)) {
                _inAppAlerts.tryEmit(InAppAlert(alertId, sessionKey, title, toPlainNotificationText(body, 140), kind))
            }
        }
    }

    private fun shouldNotifyRecentLocked(
        table: MutableMap<String, Long>,
        key: String,
        nowMs: Long,
        cooldownMs: Long,
    ): Boolean {
        val last = table[key]
        if (last != null && nowMs - last < cooldownMs) return false
        table[key] = nowMs
        if (table.size > MAX_COOLDOWN_ENTRIES) {
            val cutoff = nowMs - cooldownMs * 4
            table.entries.removeAll { it.value < cutoff }
        }
        return true
    }

    private fun markSeenLocked(id: String): Boolean =
        rememberLocked(seenIds, id) && NotificationDedupRegistry.markIfNew(id)

    private fun rememberLocked(ids: LinkedHashSet<String>, id: String): Boolean {
        if (!ids.add(id)) return false
        if (ids.size > MAX_SEEN) {
            ids.remove(ids.first())
        }
        return true
    }

    companion object {
        private const val MAX_SEEN = 512
        private const val MAX_COOLDOWN_ENTRIES = 128
        private const val DONE_COOLDOWN_MS = 8_000L
        private const val ERROR_COOLDOWN_MS = 10_000L

        internal fun extractThreadStatusState(ev: JSONObject?): ExecutionState =
            extractThreadStatusStateFromEvent(ev)

        internal fun extractTurnStatus(turn: JSONObject?): String =
            extractTurnStatusFromObj(turn)

        internal fun extractTurnErrorMessage(turn: JSONObject?): String? =
            extractErrorMessageFromObj(turn)

        internal fun extractErrorMessage(container: JSONObject?): String? =
            extractErrorMessageFromObj(container)

        internal fun sanitizeNotificationText(raw: String): String =
            sanitizeNotificationTextValue(raw)
    }
}
