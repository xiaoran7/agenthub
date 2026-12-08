package com.agentplatform.mobile.data

/**
 * Real-time SSE binding projection and read-only takeover state helpers.
 *
 * Kept pure in `data` so both foreground UI and unit tests share identical
 * invariants without touching the hot-path fast transcript parsers.
 */
private val SNAPSHOT_WAKE_EVENT_KINDS =
    setOf(
        "session_bound",
        "session_control_changed",
        "session_detached",
        "turn/started",
        "turn/completed",
        "approval_requested",
        "approval_resolved",
        "question_requested",
        "question_resolved",
        "unsupported_provider_request",
    )

/**
 * Extracts a [RemoteBinding] from either an `event` frame (`event.binding`)
 * or a `receipt` frame (`receipt.result.binding`).
 */
internal fun RemoteEvent.liveBindingOrNull(): RemoteBinding? =
    eventBinding
        ?: if (payloadType == "receipt") {
            receipt
                ?.optJSONObject("result")
                ?.optJSONObject("binding")
                ?.let(RemoteBinding::parse)
        } else {
            null
        }

/**
 * Upserts [binding] for [runnerId] into [snapshot], inserting newly started
 * sessions at the front so they appear immediately without waiting for HTTP
 * snapshot polling, and updating existing rows in place when live fields move.
 */
internal fun upsertSnapshotBinding(
    snapshot: Snapshot,
    runnerId: String,
    binding: RemoteBinding,
): Snapshot {
    if (runnerId.isBlank() || binding.hubSessionId.isBlank()) return snapshot
    val existing = snapshot.sessions
    val idx =
        existing.indexOfFirst {
            it.runnerId == runnerId && it.binding.hubSessionId == binding.hubSessionId
        }
    if (idx < 0) {
        val online = snapshot.host(runnerId)?.online ?: true
        val inserted =
            RemoteSessionRow(
                runnerId = runnerId,
                online = online,
                binding = binding,
            )
        return snapshot.copy(sessions = listOf(inserted) + existing)
    }
    val prev = existing[idx]
    val prevBinding = prev.binding
    if (prevBinding == binding) return snapshot
    val mergedBinding =
        if (binding.title.isBlank() && prevBinding.title.isNotBlank()) {
            binding.copy(title = prevBinding.title)
        } else {
            binding
        }
    if (mergedBinding == prevBinding) return snapshot
    val updated = existing.toMutableList()
    updated[idx] = prev.copy(binding = mergedBinding)
    return snapshot.copy(sessions = updated)
}

/**
 * Returns whether an SSE [frame] can change the global `/v3/remote/sessions`
 * list so foreground polling wakes immediately on session creation, control
 * changes, receipts, and turn lifecycle transitions while ignoring noisy
 * streaming deltas.
 */
internal fun shouldWakeSnapshotRefresh(frame: SseFrame): Boolean {
    if (frame.event == "presence") return true
    val rev = frame.remoteEvent ?: return false
    return when (rev.payloadType) {
        "ready", "host_lost", "receipt" -> true
        "event" -> rev.liveBindingOrNull() != null || rev.eventKind in SNAPSHOT_WAKE_EVENT_KINDS
        else -> false
    }
}

/**
 * Determines whether an unmanaged external session must remain read-only.
 *
 * Once the authoritative binding has reached a settled state (`idle`,
 * `completed`, `error`, `terminated`), stale discovery metadata
 * (`candidate.resumable == false` / `executionState == RUNNING`) must never
 * keep takeover permanently locked out.
 */
internal fun isExternalReadOnlySession(
    effectiveControlConnected: Boolean,
    readOnlyFallback: Boolean,
    state: ExecutionState,
    candidate: DiscoveryCandidate?,
): Boolean {
    if (effectiveControlConnected) return false
    if (state == ExecutionState.RUNNING) return true
    if (state.settled) return readOnlyFallback
    return readOnlyFallback ||
        candidate?.resumable == false ||
        candidate?.executionState == ExecutionState.RUNNING
}

/**
 * Returns whether a temporary `readOnlyFallback` flag set during a rejected
 * preview/resume should clear now that authoritative binding state settled or
 * acquired control.
 */
internal fun shouldClearReadOnlyFallback(
    readOnlyFallback: Boolean,
    authoritativeDetailBinding: RemoteBinding?,
    state: ExecutionState,
    candidate: DiscoveryCandidate?,
): Boolean {
    if (!readOnlyFallback) return false
    if (authoritativeDetailBinding?.controlConnected == true) return true
    if (authoritativeDetailBinding != null && state.settled) return true
    return candidate?.resumable == true && state != ExecutionState.RUNNING
}


/**
 * Short-lived suppression tracker so an approval that the user just resolved
 * locally never flickers back if an in-flight `/v3/remote/sessions` refresh
 * completes before the Runner's receipt lands on the Gateway.
 */
internal class ApprovalSuppressionTracker(
    private val ttlMs: Long = 10_000L,
) {
    private val suppressed = HashMap<String, Long>()

    @Synchronized
    fun markResolved(runnerId: String, approvalId: String, nowMs: Long = System.currentTimeMillis()) {
        if (runnerId.isBlank() || approvalId.isBlank()) return
        pruneLocked(nowMs)
        suppressed["$runnerId/$approvalId"] = nowMs + ttlMs
    }

    @Synchronized
    fun clear() {
        suppressed.clear()
    }

    @Synchronized
    fun filter(snapshot: Snapshot, nowMs: Long = System.currentTimeMillis()): Snapshot {
        pruneLocked(nowMs)
        if (suppressed.isEmpty()) return snapshot
        var changed = false
        val nextHosts =
            snapshot.hosts.map { host ->
                val hello = host.hello ?: return@map host
                if (hello.pendingApprovalsList.isEmpty()) return@map host
                val filtered =
                    hello.pendingApprovalsList.filterNot { appr ->
                        "${host.runnerId}/${appr.approvalId}" in suppressed
                    }
                if (filtered.size == hello.pendingApprovalsList.size) {
                    host
                } else {
                    changed = true
                    host.copy(
                        hello =
                            hello.copy(
                                pendingApprovals = filtered.size,
                                pendingApprovalsList = filtered,
                            ),
                    )
                }
            }
        return if (changed) snapshot.copy(hosts = nextHosts) else snapshot
    }

    private fun pruneLocked(nowMs: Long) {
        val iter = suppressed.entries.iterator()
        while (iter.hasNext()) {
            if (iter.next().value <= nowMs) iter.remove()
        }
    }
}

private inline fun updateHostHelloInSnapshot(
    snapshot: Snapshot,
    runnerId: String,
    incomingGeneration: String = "",
    transform: (HostHello) -> HostHello?,
): Snapshot {
    if (runnerId.isBlank()) return snapshot
    val idx = snapshot.hosts.indexOfFirst { it.runnerId == runnerId }
    if (idx < 0) return snapshot
    val host = snapshot.hosts[idx]
    val hello = host.hello ?: return snapshot
    if (incomingGeneration.isNotBlank() && hello.hostGeneration.isNotBlank() && hello.hostGeneration != incomingGeneration) {
        return snapshot
    }
    val updatedHello = transform(hello) ?: return snapshot
    if (updatedHello == hello) return snapshot
    val nextHosts = snapshot.hosts.toMutableList()
    nextHosts[idx] = host.copy(hello = updatedHello)
    return snapshot.copy(hosts = nextHosts)
}

internal fun removeSnapshotApproval(
    snapshot: Snapshot,
    runnerId: String,
    approvalId: String,
    hostGeneration: String = "",
): Snapshot {
    if (approvalId.isBlank()) return snapshot
    return updateHostHelloInSnapshot(snapshot, runnerId, hostGeneration) { hello ->
        val next = hello.pendingApprovalsList.filterNot { it.approvalId == approvalId }
        if (next.size == hello.pendingApprovalsList.size) null
        else hello.copy(pendingApprovals = next.size, pendingApprovalsList = next)
    }
}

internal fun removeSnapshotQuestion(
    snapshot: Snapshot,
    runnerId: String,
    questionId: String,
    hostGeneration: String = "",
): Snapshot {
    if (questionId.isBlank()) return snapshot
    return updateHostHelloInSnapshot(snapshot, runnerId, hostGeneration) { hello ->
        val next = hello.pendingQuestionsList.filterNot { it.questionId == questionId }
        if (next.size == hello.pendingQuestionsList.size) null
        else hello.copy(pendingQuestions = next.size, pendingQuestionsList = next)
    }
}

/**
 * Projects live SSE approval/question lifecycle frames directly onto
 * [Snapshot.hosts]'s `hello.pendingApprovalsList` / `pendingQuestionsList`
 * so the "正在工作" queue and inline approval cards stay 0ms-synchronized.
 */
internal fun applyLiveApprovalEvent(
    snapshot: Snapshot,
    runnerId: String,
    event: RemoteEvent,
): Snapshot {
    if (runnerId.isBlank()) return snapshot
    val parsed = event.parsed
    val gen = event.hostGeneration
    when (parsed) {
        is ParsedRemotePayload.ApprovalRequested -> {
            val appr = parsed.approval ?: return snapshot
            if (appr.approvalId.isBlank()) return snapshot
            return updateHostHelloInSnapshot(snapshot, runnerId, gen) { hello ->
                val next = hello.pendingApprovalsList.filterNot { it.approvalId == appr.approvalId } + appr
                hello.copy(pendingApprovals = next.size, pendingApprovalsList = next)
            }
        }
        is ParsedRemotePayload.ApprovalResolved -> {
            return removeSnapshotApproval(snapshot, runnerId, parsed.approvalId, gen)
        }
        is ParsedRemotePayload.QuestionRequested -> {
            val q = parsed.question ?: return snapshot
            if (q.questionId.isBlank()) return snapshot
            return updateHostHelloInSnapshot(snapshot, runnerId, gen) { hello ->
                val next = hello.pendingQuestionsList.filterNot { it.questionId == q.questionId } + q
                hello.copy(pendingQuestions = next.size, pendingQuestionsList = next)
            }
        }
        is ParsedRemotePayload.QuestionResolved -> {
            return removeSnapshotQuestion(snapshot, runnerId, parsed.questionId, gen)
        }
        is ParsedRemotePayload.Receipt -> {
            var cur = snapshot
            val acceptedSent = parsed.status == "accepted" && parsed.responseSent
            if (acceptedSent && !parsed.approvalId.isNullOrBlank()) {
                cur = removeSnapshotApproval(cur, runnerId, parsed.approvalId, gen)
            }
            if (acceptedSent && !parsed.questionId.isNullOrBlank()) {
                cur = removeSnapshotQuestion(cur, runnerId, parsed.questionId, gen)
            }
            return cur
        }
        is ParsedRemotePayload.TurnCompleted -> {
            val hub = parsed.eventHubSessionId?.takeIf { it.isNotBlank() } ?: return snapshot
            if (parsed.binding?.currentTurnId != null) return snapshot
            return clearHubPendingItems(snapshot, runnerId, hub, gen)
        }
        is ParsedRemotePayload.HostLost -> {
            return updateHostHelloInSnapshot(snapshot, runnerId, gen) { hello ->
                if (hello.pendingApprovalsList.isEmpty() && hello.pendingQuestionsList.isEmpty()) null
                else hello.copy(
                    pendingApprovals = 0,
                    pendingQuestions = 0,
                    pendingApprovalsList = emptyList(),
                    pendingQuestionsList = emptyList(),
                )
            }
        }
        is ParsedRemotePayload.Ready -> {
            if (parsed.approvals == null && parsed.questions == null) return snapshot
            return updateHostHelloInSnapshot(snapshot, runnerId, gen) { hello ->
                val nextApprovals = parsed.approvals ?: hello.pendingApprovalsList
                val nextQuestions = parsed.questions ?: hello.pendingQuestionsList
                hello.copy(
                    pendingApprovals = nextApprovals.size,
                    pendingQuestions = nextQuestions.size,
                    pendingApprovalsList = nextApprovals,
                    pendingQuestionsList = nextQuestions,
                )
            }
        }
        else -> {
            // Fallback for non-fast-parsed RemoteEvent constructed from JSONObject (e.g. unit tests)
            return when (event.payloadType) {
                "host_lost" ->
                    updateHostHelloInSnapshot(snapshot, runnerId, gen) { hello ->
                        if (hello.pendingApprovalsList.isEmpty() && hello.pendingQuestionsList.isEmpty()) null
                        else hello.copy(
                            pendingApprovals = 0,
                            pendingQuestions = 0,
                            pendingApprovalsList = emptyList(),
                            pendingQuestionsList = emptyList(),
                        )
                    }
                "event" ->
                    when (event.eventKind) {
                        "approval_requested" -> {
                            val appr = event.event?.optJSONObject("approval")?.let(PendingApproval::parse) ?: return snapshot
                            if (appr.approvalId.isBlank()) return snapshot
                            updateHostHelloInSnapshot(snapshot, runnerId, gen) { hello ->
                                val next = hello.pendingApprovalsList.filterNot { it.approvalId == appr.approvalId } + appr
                                hello.copy(pendingApprovals = next.size, pendingApprovalsList = next)
                            }
                        }
                        "approval_resolved" -> {
                            val aid = event.event?.optStringOrEmpty("approval_id").orEmpty()
                            removeSnapshotApproval(snapshot, runnerId, aid, gen)
                        }
                        "question_requested" -> {
                            val q = event.event?.optJSONObject("question")?.let(PendingQuestion::parse) ?: return snapshot
                            if (q.questionId.isBlank()) return snapshot
                            updateHostHelloInSnapshot(snapshot, runnerId, gen) { hello ->
                                val next = hello.pendingQuestionsList.filterNot { it.questionId == q.questionId } + q
                                hello.copy(pendingQuestions = next.size, pendingQuestionsList = next)
                            }
                        }
                        "question_resolved" -> {
                            val qid = event.event?.optStringOrEmpty("question_id").orEmpty()
                            removeSnapshotQuestion(snapshot, runnerId, qid, gen)
                        }
                        "turn/completed", "session_detached" -> {
                            val hub = event.eventHubSessionId.takeIf { it.isNotBlank() } ?: return snapshot
                            if (event.eventKind == "turn/completed" && event.eventBinding?.currentTurnId != null) return snapshot
                            clearHubPendingItems(snapshot, runnerId, hub, gen)
                        }
                        else -> snapshot
                    }
                "receipt" -> {
                    val rec = event.receipt ?: return snapshot
                    val status = rec.optStringOrEmpty("status")
                    val res = rec.optJSONObject("result")
                    var cur = snapshot
                    if (status == "accepted" && res?.optBoolean("response_sent") == true) {
                        val aid = res.optStringOrEmpty("approval_id")
                        if (aid.isNotBlank()) cur = removeSnapshotApproval(cur, runnerId, aid, gen)
                        val qid = res.optStringOrEmpty("question_id")
                        if (qid.isNotBlank()) cur = removeSnapshotQuestion(cur, runnerId, qid, gen)
                    }
                    cur
                }
                else -> snapshot
            }
        }
    }
}

private fun clearHubPendingItems(
    snapshot: Snapshot,
    runnerId: String,
    hubSessionId: String,
    hostGeneration: String,
): Snapshot =
    updateHostHelloInSnapshot(snapshot, runnerId, hostGeneration) { hello ->
        val nextAppr = hello.pendingApprovalsList.filterNot { it.hubSessionId == hubSessionId }
        val nextQ = hello.pendingQuestionsList.filterNot { it.hubSessionId == hubSessionId }
        if (nextAppr.size == hello.pendingApprovalsList.size && nextQ.size == hello.pendingQuestionsList.size) {
            null
        } else {
            hello.copy(
                pendingApprovals = nextAppr.size,
                pendingQuestions = nextQ.size,
                pendingApprovalsList = nextAppr,
                pendingQuestionsList = nextQ,
            )
        }
    }
