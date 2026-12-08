package com.agentplatform.mobile.ui

import com.agentplatform.mobile.data.DiscoveryCandidate
import com.agentplatform.mobile.data.ParsedRemotePayload
import com.agentplatform.mobile.data.PendingApproval
import com.agentplatform.mobile.data.PendingQuestion
import com.agentplatform.mobile.data.RemoteEvent
import com.agentplatform.mobile.data.objects
import com.agentplatform.mobile.data.optNullableString
import com.agentplatform.mobile.data.optStringOrEmpty
import com.agentplatform.mobile.data.paramsOf
import org.json.JSONObject

// =========================================================================
// Session side-signals
//
// Extracts turn failure, context window usage, pending approvals, and pending
// questions from the session event stream with zero-DOM parsed fast paths
// and trim-resilient O(log N + Δ) incremental folding.
// =========================================================================

private fun extractErrorMessage(container: JSONObject?): String? {
    val raw = container?.opt("error") ?: return null
    if (raw === JSONObject.NULL) return null
    return when (raw) {
        is String -> raw.trim().takeIf { it.isNotEmpty() }
        is JSONObject -> raw.optNullableString("message")?.trim()?.takeIf { it.isNotEmpty() }
        else -> null
    }
}

private fun applyFailureOnTurnCompletedValues(
    current: TurnFailure?,
    completedTurnId: String?,
    turnStatus: String?,
    execState: String,
    turnErrMsg: String?,
): TurnFailure? {
    if (turnErrMsg != null) {
        return TurnFailure(turnId = completedTurnId ?: current?.turnId, message = turnErrMsg, retrying = false)
    }
    if (turnStatus == "failed" || turnStatus == "error" || execState == "error") {
        return current?.copy(retrying = false)
            ?: TurnFailure(
                turnId = completedTurnId,
                message = "执行异常中断，未返回具体原因。",
                retrying = false,
            )
    }
    if (
        current != null &&
        !current.retrying &&
        (completedTurnId == null || current.turnId == null || completedTurnId == current.turnId)
    ) {
        return current
    }
    return null
}

private fun applyFailureOnTurnCompleted(
    current: TurnFailure?,
    event: JSONObject,
    params: JSONObject?,
): TurnFailure? {
    val turnObj = params?.optJSONObject("turn")
    val completedTurnId = turnObj?.optNullableString("id") ?: params?.optNullableString("turnId")
    val turnStatus = turnObj?.optNullableString("status") ?: params?.optNullableString("status")
    val execState = event.optJSONObject("binding")?.optNullableString("execution_state").orEmpty()
    val turnErrMsg = extractErrorMessage(turnObj) ?: extractErrorMessage(params)
    return applyFailureOnTurnCompletedValues(current, completedTurnId, turnStatus, execState, turnErrMsg)
}

private fun positiveLong(obj: JSONObject?, vararg keys: String): Long? {
    if (obj == null) return null
    for (key in keys) {
        val v = obj.optLong(key, 0L)
        if (v > 0L) return v
    }
    return null
}

private fun parseReportedTokenUsage(
    params: JSONObject?,
    candidate: DiscoveryCandidate?,
): ContextUsage? {
    if (params == null) return null
    val usage =
        params.optJSONObject("tokenUsage")
            ?: params.optJSONObject("token_usage")
            ?: params.optJSONObject("usage")
    val info = params.optJSONObject("info") ?: params.optJSONObject("turn")
    val last =
        usage?.optJSONObject("last")
            ?: usage?.optJSONObject("last_token_usage")
            ?: info?.optJSONObject("last_token_usage")
            ?: info?.optJSONObject("usage")
    val values = last ?: usage
    val used =
        positiveLong(
            values,
            "used",
            "context_used_tokens",
            "contextUsedTokens",
            "input_tokens",
            "inputTokens",
            "total_tokens",
            "totalTokens",
        ) ?: positiveLong(usage, "used") ?: return null
    val window =
        positiveLong(
            usage,
            "window",
            "modelContextWindow",
            "model_context_window",
            "contextWindowTokens",
            "context_window_tokens",
        ) ?: positiveLong(values, "window")
            ?: positiveLong(info, "model_context_window", "context_window_tokens")
            ?: positiveLong(params, "model_context_window", "context_window_tokens")
            ?: candidate?.inferredContextWindow?.takeIf { it > 0L }
    return ContextUsage(used = used, window = window)
}

private fun fallbackCandidateUsage(candidate: DiscoveryCandidate?): ContextUsage? {
    if (candidate == null) return null
    val fallbackWindow = candidate.inferredContextWindow
    val measured = candidate.contextUsedTokens
    val used =
        if (measured != null && measured > 0) {
            measured
        } else {
            val cumulative = candidate.promptTokens ?: candidate.totalTokens
            if (cumulative == null || cumulative <= 0) return null
            val calls = (candidate.requestCount ?: 1L).coerceAtLeast(1L)
            val perCall = cumulative / calls
            if (fallbackWindow > 0) minOf(perCall, fallbackWindow) else perCall
        }
    if (used <= 0) return null
    return ContextUsage(used = used, window = fallbackWindow.takeIf { it > 0 })
}

fun latestTurnFailure(events: List<RemoteEvent>, hubSessionId: String): TurnFailure? =
    SessionSignalFold(hubSessionId).update(events, null).turnFailure

fun latestContextUsage(
    events: List<RemoteEvent>,
    hubSessionId: String,
    candidate: DiscoveryCandidate? = null,
): ContextUsage? = SessionSignalFold(hubSessionId).update(events, candidate).usage

fun pendingApprovals(events: List<RemoteEvent>, hubSessionId: String): List<PendingApproval> =
    SessionSignalFold(hubSessionId).update(events, null).approvals

fun pendingQuestions(events: List<RemoteEvent>, hubSessionId: String): List<PendingQuestion> =
    SessionSignalFold(hubSessionId).update(events, null).questions

data class SessionSignals(
    val approvals: List<PendingApproval>,
    val questions: List<PendingQuestion>,
    val turnFailure: TurnFailure?,
    val usage: ContextUsage?,
)

fun analyzeSessionSignals(
    events: List<RemoteEvent>,
    hubSessionId: String,
    candidate: DiscoveryCandidate? = null,
): SessionSignals = SessionSignalFold(hubSessionId).update(events, candidate)

internal class SessionSignalFold(private val hubSessionId: String) {
    private val approvals = LinkedHashMap<String, PendingApproval>()
    private val questions = LinkedHashMap<String, PendingQuestion>()
    private var failure: TurnFailure? = null
    private var usage: ContextUsage? = null
    private var previous = emptyList<RemoteEvent>()
    private var lastTailRef: RemoteEvent? = null
    private var lastProcessedCursor: Long = 0L
    private var lastCandidate: DiscoveryCandidate? = null
    private var cachedSignals: SessionSignals? = null

    @Synchronized
    fun update(events: List<RemoteEvent>, candidate: DiscoveryCandidate? = null): SessionSignals {
        val start = findIncrementalStart(events)
        var dirty = false
        if (start < 0) {
            approvals.clear()
            questions.clear()
            failure = null
            usage = null
            dirty = true
            for (index in events.indices) {
                if (applyEvent(events[index])) dirty = true
            }
        } else {
            for (index in start until events.size) {
                if (applyEvent(events[index])) dirty = true
            }
        }
        previous = events
        lastTailRef = events.lastOrNull()
        lastProcessedCursor = events.lastOrNull()?.cursor ?: 0L
        val existing = cachedSignals
        if (!dirty && existing != null && candidate == lastCandidate) {
            return existing
        }
        lastCandidate = candidate
        val measured = usage
        val context =
            measured?.let {
                val inferred = candidate?.inferredContextWindow?.takeIf { window -> window > 0 }
                if (it.window == null && inferred != null) it.copy(window = inferred) else it
            } ?: fallbackCandidateUsage(candidate)
        val result = SessionSignals(
            approvals = if (approvals.isEmpty()) emptyList() else approvals.values.toList(),
            questions = if (questions.isEmpty()) emptyList() else questions.values.toList(),
            turnFailure = failure,
            usage = context,
        )
        cachedSignals = result
        return result
    }

    private fun findIncrementalStart(events: List<RemoteEvent>): Int {
        if (previous.isEmpty()) return if (events.isEmpty()) 0 else -1
        if (events.isEmpty()) return -1
        if (events === previous) return events.size
        val tail = lastTailRef ?: return -1
        val prevSize = previous.size
        if (events.size >= prevSize && events[prevSize - 1] === tail && events[0] === previous[0]) {
            return prevSize
        }
        if (lastProcessedCursor <= 0L) return -1
        if (events[events.lastIndex].cursor < lastProcessedCursor) return -1
        var lo = 0
        var hi = events.size
        while (lo < hi) {
            val mid = (lo + hi) ushr 1
            if (events[mid].cursor <= lastProcessedCursor) lo = mid + 1 else hi = mid
        }
        if (lo <= 0 || events[lo - 1] !== tail) return -1
        val dropped = prevSize - lo
        if (dropped <= 0 || dropped >= prevSize) return -1
        if (events[0] === previous[dropped]) {
            for (i in 0 until dropped) {
                if (isSignalRelevant(previous[i])) return -1
            }
            return lo
        }
        // EventWindow pins newest snapshot / approvals near index 0 and evicts right after them.
        if (events[0] === previous[0] && lo >= 2 && events[lo - 2] === previous[prevSize - 2]) {
            var p = 1
            while (p < lo && events[p] === previous[p]) p++
            if (p < lo && p + dropped < prevSize && events[p] === previous[p + dropped]) {
                for (i in p until p + dropped) {
                    if (isSignalRelevant(previous[i])) return -1
                }
                return lo
            }
        }
        return -1
    }

    private fun isSignalRelevant(envelope: RemoteEvent): Boolean {
        val parsed = envelope.parsed
        if (parsed != null) {
            return when (parsed) {
                is ParsedRemotePayload.Delta,
                is ParsedRemotePayload.ItemLifecycle,
                is ParsedRemotePayload.HistorySnapshot,
                is ParsedRemotePayload.PlanUpdated,
                is ParsedRemotePayload.OtherEvent,
                is ParsedRemotePayload.OtherPayload,
                -> false
                else -> true
            }
        }
        return when (envelope.payloadType) {
            "ready", "host_lost", "receipt" -> true
            "event" -> when (envelope.eventKind) {
                "approval_requested",
                "approval_resolved",
                "question_requested",
                "question_resolved",
                "turn/started",
                "turn/completed",
                "error",
                "thread/tokenUsage/updated",
                -> true
                else -> false
            }
            else -> false
        }
    }

    private fun applyEvent(envelope: RemoteEvent): Boolean {
        val parsed = envelope.parsed
        if (parsed != null) return applyParsed(parsed)
        return applyLegacyJson(envelope)
    }

    private fun applyParsed(parsed: ParsedRemotePayload): Boolean {
        when (parsed) {
            is ParsedRemotePayload.Delta,
            is ParsedRemotePayload.ItemLifecycle,
            is ParsedRemotePayload.HistorySnapshot,
            is ParsedRemotePayload.PlanUpdated,
            is ParsedRemotePayload.OtherEvent,
            is ParsedRemotePayload.OtherPayload,
            -> return false
            is ParsedRemotePayload.Ready -> {
                var changed = false
                val repAppr = parsed.approvals
                if (repAppr != null) {
                    if (approvals.isNotEmpty() || repAppr.isNotEmpty()) {
                        approvals.clear()
                        for (a in repAppr) {
                            if (a.hubSessionId == hubSessionId) approvals[a.approvalId] = a
                        }
                        changed = true
                    }
                }
                val repQ = parsed.questions
                if (repQ != null) {
                    if (questions.isNotEmpty() || repQ.isNotEmpty()) {
                        questions.clear()
                        for (q in repQ) {
                            if (q.hubSessionId == hubSessionId) questions[q.questionId] = q
                        }
                        changed = true
                    }
                }
                return changed
            }
            is ParsedRemotePayload.HostLost -> {
                val changed = approvals.isNotEmpty() || questions.isNotEmpty()
                approvals.clear()
                questions.clear()
                return changed
            }
            is ParsedRemotePayload.Receipt -> {
                if (parsed.status == "accepted" && parsed.responseSent) {
                    var changed = false
                    parsed.approvalId?.let { if (approvals.remove(it) != null) changed = true }
                    parsed.questionId?.let { if (questions.remove(it) != null) changed = true }
                    return changed
                }
                return false
            }
            is ParsedRemotePayload.ApprovalRequested -> {
                val a = parsed.approval ?: return false
                if (a.hubSessionId != hubSessionId) return false
                approvals[a.approvalId] = a
                return true
            }
            is ParsedRemotePayload.ApprovalResolved -> {
                if (parsed.approvalId.isEmpty()) return false
                return approvals.remove(parsed.approvalId) != null
            }
            is ParsedRemotePayload.QuestionRequested -> {
                val q = parsed.question ?: return false
                if (q.hubSessionId != hubSessionId) return false
                questions[q.questionId] = q
                return true
            }
            is ParsedRemotePayload.QuestionResolved -> {
                if (parsed.questionId.isEmpty()) return false
                return questions.remove(parsed.questionId) != null
            }
            is ParsedRemotePayload.TurnStarted -> {
                val bHub = parsed.bindingHubSessionId
                if (bHub == null || bHub == hubSessionId) {
                    val had = failure != null
                    failure = null
                    return had
                }
                return false
            }
            is ParsedRemotePayload.TurnCompleted -> {
                var changed = false
                val bHub = parsed.bindingHubSessionId
                if (bHub == hubSessionId && (approvals.isNotEmpty() || questions.isNotEmpty())) {
                    approvals.clear()
                    questions.clear()
                    changed = true
                }
                if (bHub == null || bHub == hubSessionId) {
                    val next = applyFailureOnTurnCompletedValues(failure, parsed.turnId, parsed.turnStatus, parsed.execState, parsed.errorMessage)
                    if (next != failure) {
                        failure = next
                        changed = true
                    }
                }
                return changed
            }
            is ParsedRemotePayload.ErrorEvent -> {
                val bHub = parsed.bindingHubSessionId
                if (bHub == null || bHub == hubSessionId) {
                    val msg = parsed.message ?: return false
                    failure = TurnFailure(turnId = parsed.turnId, message = msg, retrying = parsed.retrying)
                    return true
                }
                return false
            }
            is ParsedRemotePayload.TokenUsage -> {
                val bHub = parsed.bindingHubSessionId
                if (bHub == null || bHub == hubSessionId) {
                    usage = ContextUsage(used = parsed.used, window = parsed.window)
                    return true
                }
                return false
            }
        }
    }

    private fun applyLegacyJson(envelope: RemoteEvent): Boolean {
        val type = envelope.payloadType
        when (type) {
            "ready" -> {
                val payload = envelope.payload
                var changed = false
                val reportedApprovals = payload.optJSONArray("pending_approvals")
                if (reportedApprovals != null) {
                    if (approvals.isNotEmpty() || reportedApprovals.length() > 0) {
                        approvals.clear()
                        for (i in 0 until reportedApprovals.length()) {
                            val obj = reportedApprovals.optJSONObject(i) ?: continue
                            val a = PendingApproval.parse(obj)
                            if (a.hubSessionId == hubSessionId) approvals[a.approvalId] = a
                        }
                        changed = true
                    }
                }
                val reportedQuestions = payload.optJSONArray("pending_questions")
                if (reportedQuestions != null) {
                    if (questions.isNotEmpty() || reportedQuestions.length() > 0) {
                        questions.clear()
                        for (i in 0 until reportedQuestions.length()) {
                            val obj = reportedQuestions.optJSONObject(i) ?: continue
                            val q = PendingQuestion.parse(obj)
                            if (q.hubSessionId == hubSessionId) questions[q.questionId] = q
                        }
                        changed = true
                    }
                }
                return changed
            }
            "host_lost" -> {
                val changed = approvals.isNotEmpty() || questions.isNotEmpty()
                approvals.clear()
                questions.clear()
                return changed
            }
            "receipt" -> {
                val receipt = envelope.receipt ?: return false
                if (receipt.optStringOrEmpty("status") == "accepted") {
                    val res = receipt.optJSONObject("result")
                    if (res?.optBoolean("response_sent", false) == true) {
                        var changed = false
                        res.optNullableString("approval_id")?.let { if (approvals.remove(it) != null) changed = true }
                        res.optNullableString("question_id")?.let { if (questions.remove(it) != null) changed = true }
                        return changed
                    }
                }
                return false
            }
            "event" -> {
                val kind = envelope.eventKind
                when (kind) {
                    "approval_requested",
                    "approval_resolved",
                    "question_requested",
                    "question_resolved",
                    "turn/started",
                    "turn/completed",
                    "error",
                    "thread/tokenUsage/updated",
                    -> Unit
                    else -> return false
                }
                val event = envelope.event ?: return false
                val bindingObj = event.optJSONObject("binding")
                val bindingHubExact = bindingObj?.optStringOrEmpty("hub_session_id")
                val bindingHubNullable = bindingObj?.optNullableString("hub_session_id")
                val matchesHubOrGlobal = bindingHubNullable == null || bindingHubNullable == hubSessionId

                when (kind) {
                    "approval_requested" -> {
                        val a = event.optJSONObject("approval")?.let(PendingApproval::parse) ?: return false
                        if (a.hubSessionId != hubSessionId) return false
                        approvals[a.approvalId] = a
                        return true
                    }
                    "approval_resolved" -> {
                        val id = event.optStringOrEmpty("approval_id")
                        return id.isNotEmpty() && approvals.remove(id) != null
                    }
                    "question_requested" -> {
                        val q = event.optJSONObject("question")?.let(PendingQuestion::parse) ?: return false
                        if (q.hubSessionId != hubSessionId) return false
                        questions[q.questionId] = q
                        return true
                    }
                    "question_resolved" -> {
                        val id = event.optStringOrEmpty("question_id")
                        return id.isNotEmpty() && questions.remove(id) != null
                    }
                    "turn/started" -> {
                        if (matchesHubOrGlobal) {
                            val had = failure != null
                            failure = null
                            return had
                        }
                    }
                    "turn/completed" -> {
                        var changed = false
                        if (bindingHubExact == hubSessionId && (approvals.isNotEmpty() || questions.isNotEmpty())) {
                            approvals.clear()
                            questions.clear()
                            changed = true
                        }
                        if (matchesHubOrGlobal) {
                            val next = applyFailureOnTurnCompleted(failure, event, envelope.paramsOf())
                            if (next != failure) {
                                failure = next
                                changed = true
                            }
                        }
                        return changed
                    }
                    "error" -> if (matchesHubOrGlobal) {
                        val params = envelope.paramsOf() ?: return false
                        val message = extractErrorMessage(params) ?: return false
                        failure = TurnFailure(
                            turnId = params.optNullableString("turnId"),
                            message = message,
                            retrying = params.optBoolean("willRetry", false),
                        )
                        return true
                    }
                    "thread/tokenUsage/updated" -> if (matchesHubOrGlobal) {
                        parseReportedTokenUsage(envelope.paramsOf(), null)?.let { parsed ->
                            usage = parsed
                            return true
                        }
                    }
                }
            }
        }
        return false
    }
}
