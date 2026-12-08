package com.agentplatform.mobile.data

import java.nio.charset.StandardCharsets
import java.security.MessageDigest
import java.util.UUID

// =========================================================================
// Session logic that does not need Android
//
// Two pieces of behaviour decide whether the phone is trustworthy, and both
// are pure functions so they are pinned by unit tests:
//
//   * EventWindow — which frames a reader still holds. Dropping too much
//     loses the seeded history; keeping too much makes a long session slow.
//   * CommandLedger — the idempotency keys. A retry after a dropped response
//     must replay the same key or the Agent runs the action twice.
// =========================================================================

/**
 * The bounded window of frames one open session keeps.
 *
 * Trimming is not a plain `takeLast`: the transcript is built from the newest
 * `history/snapshot` inside the window, so dropping that frame would silently
 * turn a resumed conversation into a partial one. Two rules keep both halves
 * of that promise:
 *
 *   * the newest non-empty `history/snapshot` and everything after it always
 *     survive;
 *   * the approval/question frames before it survive too, because they are the
 *     only other thing that is not superseded replay — a `ready` frame is the
 *     authoritative reset point for pending approvals, and an outstanding
 *     request older than the snapshot would otherwise vanish from the cards
 *     while the turn stays blocked.
 *
 * The hard cap still applies to everything else, so a long session cannot grow
 * the window without bound.
 */
class EventWindow(private val capacity: Int = 1_200) {
    private val events = ArrayDeque<RemoteEvent>()
    private var lastSnapshotIndex: Int = -1
    internal var replayEpoch: String? = null

    /** Highest cursor this window has consumed. */
    var cursor: Long = 0L
        private set

    val size: Int
        get() = events.size

    fun snapshot(): List<RemoteEvent> =
        if (events.isEmpty()) emptyList()
        else java.util.Arrays.asList(*events.toTypedArray())

    /**
     * Appends a page of frames.
     *
     * Frames at or below the consumed cursor are a replay (the Gateway may
     * re-send after a reconnect) and are ignored. Returns true when the window
     * actually changed, so an idle poll costs no recomposition.
     */
    fun append(batch: List<RemoteEvent>): Boolean {
        if (batch.isEmpty()) return false
        var changed = false
        var addedSnapshot = false
        for (event in batch) {
            if (event.cursor <= cursor) continue
            val idx = events.size
            events.addLast(event)
            if (event.hasNonEmptyHistorySnapshot) {
                lastSnapshotIndex = idx
                addedSnapshot = true
            }
            cursor = event.cursor
            changed = true
        }
        if (!changed) return false
        if (addedSnapshot && lastSnapshotIndex > 64) {
            trimSuperseded()
        }
        trim()
        return true
    }

    /** Seeds the window from the resume point, replacing whatever was held. */
    fun reset(initialCursor: Long, batch: List<RemoteEvent>) {
        events.clear()
        lastSnapshotIndex = -1
        cursor = initialCursor
        append(batch)
    }

    /** Restores a preloaded or previously cached window snapshot without re-fetching from cursor 0. */
    fun restore(savedCursor: Long, savedReplayEpoch: String?, savedEvents: List<RemoteEvent>) {
        events.clear()
        lastSnapshotIndex = -1
        cursor = 0L
        if (savedEvents.isNotEmpty()) {
            append(savedEvents)
        }
        if (savedCursor > cursor) {
            cursor = savedCursor
        }
        replayEpoch = savedReplayEpoch
    }

    fun clear() {
        events.clear()
        lastSnapshotIndex = -1
        cursor = 0L
        replayEpoch = null
    }

    /**
     * Drops superseded frames before the newest non-empty `history/snapshot`
     * without waiting for the hard capacity ceiling, keeping state-carrying
     * frames (`ready`, `host_lost`, `models`, `receipt`, approvals/questions).
     */
    private fun trimSuperseded() {
        val snapshot = lastSnapshotIndex
        if (events.size <= 64 || snapshot <= 64) return
        var lastReady = -1
        var lastHostLost = -1
        var lastModels = -1
        var lastReceipt = -1
        for (index in 0 until snapshot) {
            when (events[index].payloadType) {
                "ready" -> lastReady = index
                "host_lost" -> lastHostLost = index
                "models" -> lastModels = index
                "receipt" -> lastReceipt = index
            }
        }
        val retained = ArrayList<RemoteEvent>(events.size - snapshot + 12)
        for (index in 0 until snapshot) {
            val event = events[index]
            val type = event.payloadType
            val keepReplaceable =
                (type == "ready" && index == lastReady) ||
                    (type == "host_lost" && index == lastHostLost) ||
                    (type == "models" && index == lastModels) ||
                    (type == "receipt" && index == lastReceipt)
            val keepEvent = type == "event" && (isApprovalKind(event.eventKind) || isTurnRetentionKind(event.eventKind))
            if (keepReplaceable || keepEvent) {
                retained.add(event)
            }
        }
        val newSnapshotIndex = retained.size
        for (index in snapshot until events.size) {
            retained.add(events[index])
        }
        if (retained.size < events.size) {
            events.clear()
            events.addAll(retained)
            lastSnapshotIndex = newSnapshotIndex
        }
    }

    private fun trim() {
        val overflow = events.size - capacity
        if (overflow <= 0) return
        // Fast O(1) sliding eviction when overflow is small (e.g. +1 SSE delta):
        // remove the oldest non-pinned frame near the head without copying the whole deque.
        if (overflow <= 16) {
            var remaining = overflow
            while (remaining > 0) {
                var evictIdx = -1
                val scanLimit = minOf(events.size, 32)
                for (i in 0 until scanLimit) {
                    if (!pinned(events[i], i == lastSnapshotIndex)) {
                        evictIdx = i
                        break
                    }
                }
                if (evictIdx < 0) break
                events.removeAt(evictIdx)
                if (lastSnapshotIndex > evictIdx) lastSnapshotIndex--
                else if (lastSnapshotIndex == evictIdx) lastSnapshotIndex = -1
                remaining--
            }
            if (events.size <= capacity) return
        }
        val keep = BooleanArray(events.size)
        val snapshot = lastSnapshotIndex
        var pinnedKept = 0
        for (index in events.indices.reversed()) {
            if (!pinned(events[index], index == snapshot)) continue
            if (pinnedKept >= capacity) continue
            keep[index] = true
            pinnedKept++
        }
        var budget = capacity - pinnedKept
        for (index in events.indices.reversed()) {
            if (budget <= 0) break
            if (keep[index]) continue
            keep[index] = true
            budget--
        }
        var kept = 0
        for (flag in keep) if (flag) kept++
        if (kept == events.size) return
        val retained = ArrayList<RemoteEvent>(kept)
        var newSnapIdx = -1
        for (index in events.indices) {
            if (keep[index]) {
                if (index == snapshot) newSnapIdx = retained.size
                retained.add(events[index])
            }
        }
        events.clear()
        events.addAll(retained)
        lastSnapshotIndex = newSnapIdx
    }

    private fun pinned(event: RemoteEvent, isNewestSnapshot: Boolean): Boolean {
        if (isNewestSnapshot) return true
        if (event.payloadType != "event") return false
        return isApprovalKind(event.eventKind)
    }

    private fun isApprovalKind(kind: String): Boolean =
        kind == "approval_requested" || kind == "approval_resolved" ||
            kind == "question_requested" || kind == "question_resolved"

    private fun isTurnRetentionKind(kind: String): Boolean =
        kind == "turn/started" || kind == "turn/completed" || kind == "error"

    private companion object {
        val APPROVAL_KINDS =
            setOf("approval_requested", "approval_resolved", "question_requested", "question_resolved")
        val TURN_RETENTION_KINDS = setOf("turn/started", "turn/completed", "error")
        val REPLACEABLE_PAYLOAD_TYPES = setOf("ready", "host_lost", "models", "receipt")
    }
}

/** `params` of an `event` frame; kept here so the window stays self-contained. */
internal fun RemoteEvent.paramsOf(): org.json.JSONObject? =
    event?.optJSONObject("raw")?.optJSONObject("params")

/**
 * Idempotency keys for commands.
 *
 * The Gateway persists `client_cmd_id` and replays the original receipt for a
 * repeat of the same key. Two rules follow:
 *
 *   * a retry of the *same* action in the *same* session reuses the key, and a
 *     different action gets a new one;
 *   * a refusal that means "this will never be accepted" clears the key, so a
 *     deliberate second attempt is not swallowed as a duplicate of a failed
 *     one.
 *
 * The key is scoped by runner and hub session because the ledger outlives one
 * screen: `{"action":"interrupt"}` is byte-identical in every session, and
 * reusing the key across sessions would make the Gateway replay another
 * session's receipt instead of running the command.
 */
class CommandLedger(private val maxEntries: Int = MAX_ENTRIES) {
    private val keys =
        object : LinkedHashMap<String, String>(16, 0.75f, true) {
            override fun removeEldestEntry(eldest: MutableMap.MutableEntry<String, String>?): Boolean =
                size > maxEntries
        }

    private fun key(scope: String, action: String, payload: String): String {
        val digest = MessageDigest.getInstance("SHA-256")
        digest.update(scope.toByteArray(StandardCharsets.UTF_8))
        digest.update(0)
        digest.update(action.toByteArray(StandardCharsets.UTF_8))
        digest.update(0)
        digest.update(payload.toByteArray(StandardCharsets.UTF_8))
        val bytes = digest.digest()
        val hex = StringBuilder(bytes.size * 2)
        for (b in bytes) {
            val v = b.toInt() and 0xff
            hex.append(HEX_CHARS[v ushr 4])
            hex.append(HEX_CHARS[v and 0x0f])
        }
        return hex.toString()
    }

    fun computeHash(scope: String, action: String, payload: String): String =
        key(scope, action, payload)

    /** Key for this exact action in this session, minting one on first use. */
    @Synchronized
    fun keyForHash(hash: String): String =
        keys.getOrPut(hash) { UUID.randomUUID().toString() }

    /** Key for this exact action in this session, minting one on first use. */
    @Synchronized
    fun keyFor(scope: String, action: String, payload: String): String =
        keyForHash(key(scope, action, payload))

    /** The Gateway accepted (or rejected) it, so the key has served its purpose. */
    @Synchronized
    fun forgetHash(hash: String) {
        keys.remove(hash)
    }

    @Synchronized
    fun forgetClientCmdId(clientCmdId: String) {
        if (clientCmdId.isBlank()) return
        val iter = keys.entries.iterator()
        while (iter.hasNext()) {
            if (iter.next().value == clientCmdId) iter.remove()
        }
    }

    /** The Gateway accepted (or rejected) it, so the key has served its purpose. */
    @Synchronized
    fun forget(scope: String, action: String, payload: String) {
        forgetHash(key(scope, action, payload))
    }

    /**
     * A permanent refusal: retrying the same key would replay the refusal.
     *
     * Only the codes the Gateway uses for a decision about *this command* count
     * as permanent. The Gateway answers 400 for some retryable states too
     * (`runner_offline`, `session_control_lost`, `host_generation_mismatch`,
     * `runner_backpressure`), while 408/429/5xx are transient, so a blanket 4xx
     * rule would mint a fresh key on a retry and let the same action run twice.
     */
    fun forgetHashIfPermanent(hash: String, status: Int, code: String = "") {
        if (isPermanentCommandFailure(status, code)) {
            forgetHash(hash)
        }
    }

    fun forgetIfPermanent(
        scope: String,
        action: String,
        payload: String,
        status: Int,
        code: String = "",
    ) {
        if (isPermanentCommandFailure(status, code)) {
            forget(scope, action, payload)
        }
    }

    val size: Int
        @Synchronized get() = keys.size

    companion object {
        private const val MAX_ENTRIES = 512
        private const val HEX_CHARS = "0123456789abcdef"

        internal val PERMANENT_400_CODES =
            setOf(
                "invalid_field",
                "invalid_request",
                "invalid_command_identity",
                "invalid_prompt",
                "invalid_model",
                "invalid_permission_mode",
                "invalid_effort",
                "command_id_conflict",
                "body_too_large",
                "payload_too_large",
                "host_generation_required",
                "workspace_required",
                "workspace_unknown",
                "workspace_revoked",
                "workspace_not_ready",
                "workspace_not_authorized",
                "workspace_unavailable",
                "workspace_limit_exceeded",
                "create_cannot_set_native_id",
                "native_id_required",
                "native_id_mismatch",
                "native_session_already_bound",
                "resume_workspace_mismatch",
                "attach_not_supported",
                "external_session_not_resumable",
                "slash_not_supported",
                "approval_session_mismatch",
                "approval_type_not_supported",
                "approval_decision_not_available",
                "question_session_mismatch",
                "session_already_bound",
                "session_not_bound",
                "session_not_started",
                "plugin_disabled",
                "plugin_not_found",
                "runner_upgrade_required",
                "deepseek_harness_runtime_not_implemented",
            )

        internal fun isPermanentCommandFailure(status: Int, code: String = ""): Boolean {
            if (status == 401 || status == 403 || status == 404 || status == 409 || status == 413) {
                return true
            }
            if (code == "command_id_conflict" || code == "body_too_large" || code == "payload_too_large") {
                return true
            }
            return status == 400 && code in PERMANENT_400_CODES
        }
    }
}

/** `hub_session_id` prefix is fixed, so a fresh hub id needs no round trip. */
fun newHubSessionId(): String = UUID.randomUUID().toString()

/**
 * What the send button should do for a given session state.
 *
 * Kept as data rather than inline conditions so the composer, the hint text
 * and the tests all read the same rule: a prompt may only be sent when the
 * Host is online, the control channel is up and the Agent is not mid-turn.
 */
enum class ComposerMode {
    /** No usable control channel: the box explains why. */
    BLOCKED,

    /** Connected but mid-turn: stop first, or wait. */
    BUSY,

    /** Ready for a prompt. */
    READY,
    /** An explicit send can acquire an idle Codex session. */
    TAKE_CONTROL,
    ;

    companion object {
        fun of(hostOnline: Boolean, controlConnected: Boolean, state: ExecutionState): ComposerMode =
            when {
                !hostOnline || !controlConnected -> BLOCKED
                state.busy || state.waiting -> BUSY
                else -> READY
            }
    }
}

/**
 * The one reading of "what can this screen do right now".
 *
 * The composer, its hint, the stop button, the empty state and the approval
 * cards all used to translate `(online, controlConnected, execution_state)`
 * on their own, which is how they drifted: `awaiting_permission` was told to
 * "wait for the agent to finish" even though the agent is waiting on the
 * person, and the approval cards stayed enabled for a host the Gateway had
 * already reported offline.
 *
 * [connected] is the gate every write goes through. [composer] is only about
 * typing a prompt. [waitingOnPerson] names the third behaviour — the turn is
 * blocked on an approval or a question, which the rail above the transcript
 * owns, not the composer.
 */
data class SessionPhase(
    val connected: Boolean,
    val composer: ComposerMode,
    val waitingOnPerson: Boolean,
    /** A turn is running or blocked, so the stop button means something. */
    val stoppable: Boolean,
    val hint: String,
) {
    companion object {
        fun of(hostOnline: Boolean, controlConnected: Boolean, state: ExecutionState): SessionPhase {
            val connected = hostOnline && controlConnected
            val waiting =
                state == ExecutionState.AWAITING_PERMISSION || state == ExecutionState.AWAITING_INPUT
            val composer =
                when {
                    !connected -> ComposerMode.BLOCKED
                    state.busy || waiting -> ComposerMode.BUSY
                    else -> ComposerMode.READY
                }
            val hint =
                when {
                    !hostOnline -> "电脑当前离线，恢复连线后可继续发送。"
                    !controlConnected -> "会话待续接，恢复连接后可继续发送。"
                    waiting -> "处理上方请求，或先输入下一条加入待发队列…"
                    state.busy -> "Agent 执行中，输入指令点“排队”加入待发…"
                    else -> "输入指令，或点上方常用指令…"
                }
            return SessionPhase(
                connected = connected,
                composer = composer,
                waitingOnPerson = waiting,
                stoppable = connected && !state.settled,
                hint = hint,
            )
        }
    }
}
