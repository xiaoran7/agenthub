package com.agentplatform.mobile.notify

import com.agentplatform.mobile.data.ExecutionState
import com.agentplatform.mobile.data.ParsedHistoryItem
import com.agentplatform.mobile.data.ParsedRemotePayload
import com.agentplatform.mobile.data.optNullableString
import com.agentplatform.mobile.data.optStringOrEmpty
import com.agentplatform.mobile.ui.looksLikeBackgroundTaskOutput
import org.json.JSONObject

/**
 * Pure JVM-testable tracker for per-session background tools and latest assistant
 * reply snippets used by [SessionNotificationMonitor] to avoid permanent bg-tool
 * poisoning across turns and populate rich completion notifications.
 */
internal class SessionTurnTrackingState {
    private val activeBgTools = HashMap<String, MutableSet<String>>()
    private val lastAssistantReplies = HashMap<String, String>()
    private val streamingReplyBuffers = HashMap<String, StringBuilder>()
    private val lastDeltaCursors = HashMap<String, Long>()

    fun clearAll() {
        activeBgTools.clear()
        lastAssistantReplies.clear()
        streamingReplyBuffers.clear()
        lastDeltaCursors.clear()
    }

    fun onTurnStarted(sessionKey: String) {
        activeBgTools.remove(sessionKey)
        lastAssistantReplies.remove(sessionKey)
        streamingReplyBuffers.remove(sessionKey)
        lastDeltaCursors.remove(sessionKey)
    }

    fun hasActiveBgTools(sessionKey: String): Boolean =
        activeBgTools[sessionKey]?.isNotEmpty() == true

    fun trackSnapshotBgTasks(
        sessionKey: String,
        items: List<ParsedHistoryItem>,
    ): Boolean {
        val running = HashSet<String>(2)
        for (i in items.indices) {
            val it = items[i]
            if (it.kind == "tool" &&
                (it.status == "running" || it.status == "pending") &&
                (it.background || looksLikeBackgroundTaskOutput(it.text))
            ) {
                running.add("snap:$i:${it.label.orEmpty()}")
            }
        }
        return if (running.isEmpty()) {
            activeBgTools.remove(sessionKey)
            false
        } else {
            activeBgTools[sessionKey] = running
            true
        }
    }

    fun trackLifecycleItem(
        sessionKey: String,
        parsed: ParsedRemotePayload.ItemLifecycle,
    ): Boolean {
        val item = parsed.item ?: return false
        var launchedBg = false
        val key = parsed.itemId.ifBlank { item.id }
        val completed = parsed.eventKind == "item/completed"
        if (key.isNotBlank()) {
            val isFailed = item.status.equals("failed", ignoreCase = true)
            val explicitBgFalse = item.backgroundExplicit == false
            val combinedOutput = item.output.ifBlank { item.text }
            val isBgLaunch =
                !explicitBgFalse &&
                    !isFailed &&
                    (
                        item.backgroundExplicit == true ||
                            (!completed && item.background) ||
                            looksLikeBackgroundTaskOutput(combinedOutput)
                        )
            if (isBgLaunch && (item.status.isBlank() || item.status == "running" || item.status == "pending" || completed)) {
                activeBgTools.getOrPut(sessionKey) { HashSet() }.add(key)
                launchedBg = true
            } else if (completed && item.status != "running") {
                if (combinedOutput.contains("Process exited with code ", ignoreCase = true)) {
                    activeBgTools.remove(sessionKey)
                } else {
                    val set = activeBgTools[sessionKey]
                    if (set != null) {
                        set.remove(key)
                        if (set.isEmpty()) activeBgTools.remove(sessionKey)
                    }
                }
            }
        }
        if (completed) {
            val kind = item.type.lowercase()
            if (kind == "agentmessage" || kind == "assistantmessage" || kind == "assistant") {
                val text = item.text.trim()
                if (text.isNotEmpty()) {
                    lastAssistantReplies[sessionKey] = text.take(MAX_REPLY_PREVIEW_CHARS)
                    streamingReplyBuffers.remove(sessionKey)
                }
            }
        }
        return launchedBg
    }

    fun appendStreamingReply(
        sessionKey: String,
        cursor: Long,
        delta: String,
    ) {
        if (delta.isEmpty()) return
        if (cursor > 0L) {
            val prev = lastDeltaCursors[sessionKey]
            if (prev != null && cursor <= prev) return
            lastDeltaCursors[sessionKey] = cursor
        }
        val sb = streamingReplyBuffers.getOrPut(sessionKey) { StringBuilder(128) }
        if (sb.length < MAX_REPLY_PREVIEW_CHARS) {
            val remaining = MAX_REPLY_PREVIEW_CHARS - sb.length
            sb.append(if (delta.length <= remaining) delta else delta.substring(0, remaining))
        }
    }

    fun consumeReplyPreview(sessionKey: String, explicitOutput: String?): String? {
        val fromExplicit = explicitOutput?.trim()?.takeIf { it.isNotEmpty() }
        val fromCompleted = lastAssistantReplies.remove(sessionKey)?.trim()?.takeIf { it.isNotEmpty() }
        val fromStream = streamingReplyBuffers.remove(sessionKey)?.toString()?.trim()?.takeIf { it.isNotEmpty() }
        lastDeltaCursors.remove(sessionKey)
        return fromExplicit ?: fromCompleted ?: fromStream
    }

    private companion object {
        const val MAX_REPLY_PREVIEW_CHARS = 400
    }
}

internal fun extractThreadStatusStateFromEvent(ev: JSONObject?): ExecutionState {
    if (ev == null) return ExecutionState.UNKNOWN
    val bindingState = ev.optJSONObject("binding")?.optStringOrEmpty("execution_state").orEmpty()
    if (bindingState.isNotBlank()) return ExecutionState.fromWire(bindingState)
    val params = ev.optJSONObject("raw")?.optJSONObject("params")
    val rawStatus =
        params?.optJSONObject("status")?.optStringOrEmpty("type").orEmpty()
            .ifBlank { params?.optStringOrEmpty("status").orEmpty() }
            .lowercase()
    return when (rawStatus) {
        "active", "running", "in_progress", "inprogress" -> ExecutionState.RUNNING
        "idle", "ready" -> ExecutionState.IDLE
        "completed", "done" -> ExecutionState.COMPLETED
        "failed", "error", "systemerror" -> ExecutionState.ERROR
        else -> ExecutionState.fromWire(rawStatus)
    }
}

internal fun extractTurnStatusFromObj(turn: JSONObject?): String {
    if (turn == null) return ""
    val objStatus = turn.optJSONObject("status")?.optStringOrEmpty("type").orEmpty()
    if (objStatus.isNotBlank()) return objStatus.lowercase()
    return turn.optStringOrEmpty("status").lowercase()
}

internal fun extractErrorMessageFromObj(container: JSONObject?): String? {
    if (container == null) return null
    val obj = container.optJSONObject("error")
    if (obj != null) {
        return obj.optNullableString("message") ?: obj.optNullableString("code")
    }
    val raw = container.opt("error")
    return if (raw is String && raw.isNotBlank()) raw.trim() else null
}

internal fun sanitizeNotificationTextValue(raw: String): String =
    if (raw.indexOf("[local_path_redacted]") < 0) raw
    else raw.replace("[local_path_redacted]", "（本机路径已隐藏）")

internal fun formatCompletionNotificationBody(
    replyPreview: String?,
    fallback: String,
    maxChars: Int = 160,
): String {
    val clean = replyPreview?.let { toPlainNotificationText(sanitizeNotificationTextValue(it), maxChars) }.orEmpty()
    return clean.ifBlank { fallback }
}
