package com.agentplatform.mobile.ui

import com.agentplatform.mobile.data.MessageImageData
import com.agentplatform.mobile.data.ParsedRemotePayload
import com.agentplatform.mobile.data.RemoteCommandRecord
import com.agentplatform.mobile.data.RemoteEvent
import com.agentplatform.mobile.data.extractCommandPromptTextAndImagesJson
import com.agentplatform.mobile.data.objects
import com.agentplatform.mobile.data.optNullableString
import com.agentplatform.mobile.data.optStringOrEmpty
import com.agentplatform.mobile.data.paramsOf
import com.agentplatform.mobile.data.parseMessageImagesJson
import com.agentplatform.mobile.data.userMessageMatchKey
import org.json.JSONObject

// =========================================================================
// Remote transcript model
//
// Mirrors `apps/web/src/lib/remote.ts` with zero-DOM fast paths, O(1)
// StringBuilder delta accumulation, trim-resilient incremental folding,
// and incremental block grouping.
// =========================================================================

enum class TranscriptKind { USER, ASSISTANT, TOOL, SYSTEM }

enum class ToolState { RUNNING, COMPLETED, FAILED }

data class TranscriptItem(
    val id: String,
    val kind: TranscriptKind,
    val text: String = "",
    val title: String? = null,
    val command: String? = null,
    val output: String? = null,
    val description: String? = null,
    val state: ToolState? = null,
    val turnId: String? = null,
    /** True while this is the live tail of an assistant turn. */
    val streaming: Boolean = false,
    /** True when the item came from the bounded history snapshot. */
    val history: Boolean = false,
    /** True when this tool launched a long-running background task that outlives its turn. */
    val background: Boolean = false,
    /** Bounded inline images attached to a user or assistant message. */
    val images: List<MessageImageData> = emptyList(),
    /** The row key survives reconciliation from a provisional tool ID to the provider's ID. */
    internal val displayKey: String = "item:$id",
) {
    /** Non-equality internal hints eliminating repeated O(K) `<` and `startsWith` scans while streaming. */
    @JvmField internal var fastNoAngle: Boolean = false
    @JvmField internal var fastAppendedFrom: String? = null
}

/** One failed turn, with the reason the Runner was allowed to forward. */
data class TurnFailure(val turnId: String?, val message: String, val retrying: Boolean)

/** Context window fill, as reported by the provider after a turn. */
data class ContextUsage(val used: Long, val window: Long?)

internal fun bareToolCall(text: String): JSONObject? {
    val trimmed = text.trim()
    if (!trimmed.startsWith("{\"command\":") || !trimmed.contains("\"description\"")) return null
    return try {
        JSONObject(trimmed).takeIf { it.opt("command") is String }
    } catch (_: Exception) {
        null
    }
}

internal fun toolLabel(server: String?, name: String?): String {
    val s = server?.takeIf { it.isNotBlank() }
    val n = name?.takeIf { it.isNotBlank() }
    return when {
        s != null && n != null -> "$s · $n"
        s != null -> s
        n != null -> n
        else -> "工具调用"
    }
}

internal fun itemState(status: String, completed: Boolean): ToolState =
    when {
        status == "failed" -> ToolState.FAILED
        completed -> ToolState.COMPLETED
        else -> ToolState.RUNNING
    }

internal fun itemState(item: JSONObject, completed: Boolean): ToolState =
    itemState(item.optStringOrEmpty("status"), completed)

internal fun textOf(item: JSONObject): String =
    item.optStringOrEmpty("text").ifBlank {
        item.optJSONArray("content")
            ?.objects()
            ?.filter { it.optStringOrEmpty("type") == "text" }
            ?.joinToString("\n") { it.optStringOrEmpty("text") }
            .orEmpty()
    }

internal fun extractEventTurnId(params: JSONObject): String? =
    params.optNullableString("turnId")
        ?: params.optJSONObject("turn")?.optNullableString("id")
        ?: params.optNullableString("turn_id")

internal fun formatCommandPromptText(commandObj: JSONObject?): String =
    extractCommandPromptTextAndImagesJson(commandObj).first

internal fun commandPromptTextOf(record: RemoteCommandRecord): String =
    record.parsedData?.promptText ?: formatCommandPromptText(record.command.optJSONObject("command"))

internal fun commandPromptImagesOf(record: RemoteCommandRecord): List<MessageImageData> =
    record.parsedData?.promptImages ?: extractCommandPromptTextAndImagesJson(record.command.optJSONObject("command")).second

internal fun isPromptCarryingCommand(record: RemoteCommandRecord): Boolean =
    record.action == "send_prompt" ||
        (record.action == "connect" && (commandPromptTextOf(record).isNotBlank() || commandPromptImagesOf(record).isNotEmpty()))

internal fun fileName(path: String): String =
    path.substringAfterLast('/').substringAfterLast('\\').ifBlank { path }

internal fun isRedactedPathOnly(value: String): Boolean {
    val len = value.length
    if (len < 21) return false
    var s = 0
    var e = len
    while (s < e && value[s] <= ' ') s++
    while (e > s && value[e - 1] <= ' ') e--
    if (e - s != 21) return false
    return value.regionMatches(s, "[local_path_redacted]", 0, 21)
}

internal sealed interface ConversationBlock {
    val displayKey: String

    data class Single(val item: TranscriptItem) : ConversationBlock {
        override val displayKey: String get() = item.displayKey
    }

    /** Assistant summaries and tools in the order they occurred between messages. */
    data class Activity(val items: List<TranscriptItem>) : ConversationBlock {
        override val displayKey: String get() = items.first().displayKey
    }
}

internal fun groupTranscript(items: List<TranscriptItem>): List<ConversationBlock> {
    if (items.isEmpty()) return emptyList()
    val blocks = ArrayList<ConversationBlock>(items.size)
    appendGroupedItems(items, 0, blocks, ArrayList(8), null)
    return blocks
}

private fun appendGroupedItems(
    items: List<TranscriptItem>,
    startIndex: Int,
    blocks: ArrayList<ConversationBlock>,
    activity: ArrayList<TranscriptItem>,
    initialActivityTurn: String?,
) {
    var activityTurn = initialActivityTurn

    fun flush() {
        if (activity.isEmpty()) return
        blocks.add(ConversationBlock.Activity(ArrayList(activity)))
        activity.clear()
        activityTurn = null
    }

    fun addActivity(item: TranscriptItem) {
        val turn = item.turnId
        if (turn != null && activityTurn != null && turn != activityTurn) flush()
        if (turn != null) activityTurn = turn
        activity.add(item)
    }

    for (i in startIndex until items.size) {
        val item = items[i]
        if (item.kind == TranscriptKind.TOOL) {
            addActivity(item)
            continue
        }
        if (isRedactedPathOnly(item.text) && item.images.isEmpty()) continue

        if (item.kind == TranscriptKind.ASSISTANT && item.text.indexOf('<') >= 0) {
            val (thinking, body, thinkingLive) = splitThinking(item.text, item.streaming)
            if (thinking != null) {
                addActivity(item.copy(text = thinking, streaming = thinkingLive, images = emptyList()))
                val bodyRedactedOrBlank = body.isBlank() || isRedactedPathOnly(body)
                if (!bodyRedactedOrBlank || item.images.isNotEmpty()) {
                    flush()
                    blocks.add(
                        ConversationBlock.Single(
                            item.copy(
                                text = if (bodyRedactedOrBlank) "" else body,
                                displayKey = "body:${item.displayKey}",
                            ),
                        ),
                    )
                }
                continue
            }
        }
        flush()
        blocks.add(ConversationBlock.Single(item))
    }
    flush()
}

internal fun hideToolActivity(blocks: List<ConversationBlock>): List<ConversationBlock> =
    blocks.mapNotNull { block ->
        when (block) {
            is ConversationBlock.Single -> block
            is ConversationBlock.Activity ->
                block.items
                    .filter { it.kind != TranscriptKind.TOOL }
                    .takeIf { it.isNotEmpty() }
                    ?.let { block.copy(items = it) }
        }
    }

// TranscriptFoldState & IncrementalTranscriptGrouper live in SessionTranscriptFold.kt

private fun collectPrompts(
    commands: List<RemoteCommandRecord>,
    hubSessionId: String,
): Pair<LinkedHashMap<String, String>, HashMap<String, List<MessageImageData>>> {
    val prompts = LinkedHashMap<String, String>()
    val images = HashMap<String, List<MessageImageData>>()
    for (record in commands) {
        if (!isPromptCarryingCommand(record)) continue
        if (record.hubSessionId.isNotBlank() && record.hubSessionId != hubSessionId) continue
        if (!record.hasReceipt) continue
        if (record.receiptStatus != "accepted") continue
        val turn = record.receiptTurnId
        val text = commandPromptTextOf(record)
        val imgs = commandPromptImagesOf(record)
        if (turn.isNotEmpty() && (text.isNotBlank() || imgs.isNotEmpty())) {
            prompts[turn] = text
            if (imgs.isNotEmpty()) images[turn] = imgs
        }
    }
    return prompts to images
}

private fun buildTranscriptState(
    events: List<RemoteEvent>,
    commands: List<RemoteCommandRecord>,
    hubSessionId: String,
    activeTurnId: String? = null,
    hostGeneration: String = "",
): TranscriptFoldState {
    val (prompts, promptImages) = collectPrompts(commands, hubSessionId)
    val state = TranscriptFoldState(prompts, promptImages)

    var lastHistory = -1
    for (i in events.lastIndex downTo 0) {
        if (events[i].hasNonEmptyHistorySnapshot) {
            lastHistory = i
            break
        }
    }

    // Track envelope metadata up to lastHistory for O(1) prompt reconciliation
    val metaEnd = if (lastHistory >= 0) lastHistory else 0
    for (i in 0..minOf(metaEnd, events.lastIndex)) {
        state.recordEnvelopeMeta(events[i])
    }

    if (lastHistory >= 0) {
        val envelope = events[lastHistory]
        val cursor = envelope.cursor
        val parsedSnap = envelope.parsed as? ParsedRemotePayload.HistorySnapshot
        if (parsedSnap != null) {
            seedHistoryFromParsed(state, cursor, parsedSnap.items)
        } else {
            val history = envelope.paramsOf()?.optJSONArray("items")?.objects().orEmpty()
            seedHistoryFromJson(state, cursor, history)
        }
    }

    foldEventsRange(state, events, (lastHistory + 1).coerceAtLeast(0))
    state.flushAllBuffers()
    appendUnansweredPrompts(state, events, commands, hubSessionId, activeTurnId, hostGeneration)
    return state
}

private fun startsWithThinkTagFast(text: String): Boolean {
    val n = text.length
    var s = 0
    while (s < n && text[s] <= ' ') s++
    return s + 6 <= n && text[s] == '<' && text.regionMatches(s, "<think", 0, 6, ignoreCase = true)
}

private fun seedHistoryFromParsed(
    state: TranscriptFoldState,
    cursor: Long,
    items: List<com.agentplatform.mobile.data.ParsedHistoryItem>,
) {
    val pendingThoughts = ArrayList<String>(4)
    var pendingThoughtId = ""

    fun flushThoughts() {
        if (pendingThoughts.isEmpty()) return
        val joined = if (pendingThoughts.size == 1) pendingThoughts[0] else pendingThoughts.joinToString("\n\n")
        state.put(TranscriptItem(id = pendingThoughtId, kind = TranscriptKind.ASSISTANT, text = "<think>$joined</think>", history = true))
        pendingThoughts.clear()
        pendingThoughtId = ""
    }

    for (index in items.indices) {
        val entry = items[index]
        val kind = entry.kind
        val text = entry.text
        val id = "history-$cursor-$index"

        if (kind == "thinking") {
            val trimmed = text.trim()
            if (trimmed.isNotEmpty()) {
                if (pendingThoughts.isEmpty()) pendingThoughtId = id
                pendingThoughts.add(trimmed)
            }
            continue
        }
        if (kind != "message" && kind != "tool" && kind != "status") continue
        if (text.isBlank() && entry.images.isEmpty() && kind != "tool") continue

        if (kind == "message" && entry.role != "user" && pendingThoughts.isNotEmpty() && !startsWithThinkTagFast(text)) {
            val joined = if (pendingThoughts.size == 1) pendingThoughts[0] else pendingThoughts.joinToString("\n\n")
            pendingThoughts.clear()
            pendingThoughtId = ""
            state.put(TranscriptItem(id = id, kind = TranscriptKind.ASSISTANT, text = "<think>$joined</think>\n\n$text", history = true, images = entry.images))
            continue
        }
        flushThoughts()

        val toolState =
            when (entry.status) {
                "running", "pending" -> ToolState.RUNNING
                "failed" -> ToolState.FAILED
                else -> ToolState.COMPLETED
            }
        val item =
            when (kind) {
                "tool" -> {
                    val (cmd, out) = splitHistoricalToolValue(text)
                    val isBg = entry.background || (toolState == ToolState.RUNNING && looksLikeBackgroundTaskOutput(out ?: text))
                    TranscriptItem(id = id, kind = TranscriptKind.TOOL, text = text, title = entry.label ?: "工具调用", command = cmd, output = out, state = toolState, history = true, background = isBg)
                }
                "status" -> TranscriptItem(id = id, kind = TranscriptKind.SYSTEM, text = text, title = entry.label, history = true)
                else -> TranscriptItem(id = id, kind = if (entry.role == "user") TranscriptKind.USER else TranscriptKind.ASSISTANT, text = text, history = true, images = entry.images)
            }
        state.put(item)
    }
    flushThoughts()
}

private fun seedHistoryFromJson(
    state: TranscriptFoldState,
    cursor: Long,
    history: List<JSONObject>,
) {
    val pendingThoughts = ArrayList<String>(4)
    var pendingThoughtId = ""

    fun flushThoughts() {
        if (pendingThoughts.isEmpty()) return
        state.put(TranscriptItem(id = pendingThoughtId, kind = TranscriptKind.ASSISTANT, text = "<think>${pendingThoughts.joinToString("\n\n")}</think>", history = true))
        pendingThoughts.clear()
        pendingThoughtId = ""
    }

    history.forEachIndexed { index, entry ->
        val kind = entry.optNullableString("kind").orEmpty()
        val text = entry.optNullableString("text") ?: entry.optNullableString("content").orEmpty()
        val id = "history-$cursor-$index"

        if (kind == "thinking") {
            val trimmed = text.trim()
            if (trimmed.isNotEmpty()) {
                if (pendingThoughts.isEmpty()) pendingThoughtId = id
                pendingThoughts += trimmed
            }
            return@forEachIndexed
        }
        val images = parseMessageImagesJson(entry.optJSONArray("images"))
        if (kind != "message" && kind != "tool" && kind != "status") return@forEachIndexed
        if (text.isBlank() && images.isEmpty() && kind != "tool") return@forEachIndexed

        if (kind == "message" && entry.optStringOrEmpty("role") != "user" && pendingThoughts.isNotEmpty() && !text.trimStart().startsWith("<think", ignoreCase = true)) {
            val merged = "<think>${pendingThoughts.joinToString("\n\n")}</think>\n\n$text"
            pendingThoughts.clear()
            pendingThoughtId = ""
            state.put(TranscriptItem(id = id, kind = TranscriptKind.ASSISTANT, text = merged, history = true, images = images))
            return@forEachIndexed
        }
        flushThoughts()

        val toolState =
            when (entry.optStringOrEmpty("status")) {
                "running", "pending" -> ToolState.RUNNING
                "failed" -> ToolState.FAILED
                else -> ToolState.COMPLETED
            }
        val item =
            when (kind) {
                "tool" -> {
                    val (cmd, out) = splitHistoricalToolValue(text)
                    val isBg = entry.optBoolean("background", false) || (toolState == ToolState.RUNNING && looksLikeBackgroundTaskOutput(out ?: text))
                    TranscriptItem(id = id, kind = TranscriptKind.TOOL, text = text, title = entry.optNullableString("label") ?: "工具调用", command = cmd, output = out, state = toolState, history = true, background = isBg)
                }
                "status" -> TranscriptItem(id = id, kind = TranscriptKind.SYSTEM, text = text, title = entry.optNullableString("label"), history = true)
                else -> TranscriptItem(id = id, kind = if (entry.optStringOrEmpty("role") == "user") TranscriptKind.USER else TranscriptKind.ASSISTANT, text = text, history = true, images = images)
            }
        state.put(item)
    }
    flushThoughts()
}

internal fun optimisticPromptLanded(neededUserRows: Int, userRowCount: Int): Boolean =
    userRowCount >= neededUserRows

internal fun nextOptimisticPromptNeeded(pending: List<Int>, userRowCount: Int): Int {
    val head = userRowCount + 1
    val behindQueue = (pending.lastOrNull() ?: 0) + 1
    return maxOf(head, behindQueue)
}

private fun appendUnansweredPrompts(
    fold: TranscriptFoldState,
    events: List<RemoteEvent>,
    commands: List<RemoteCommandRecord>,
    hubSessionId: String,
    activeTurnId: String? = null,
    hostGeneration: String = "",
) {
    if (commands.isEmpty()) return
    val effectiveGeneration = fold.latestHostGeneration.ifEmpty { hostGeneration.trim() }
    val effectiveActiveTurnId = activeTurnId?.takeIf { it.isNotBlank() } ?: fold.liveTurnId
    val unclaimedLiveUsers = HashMap<String, Int>()
    for (item in fold.items) {
        if (!item.history && item.kind == TranscriptKind.USER && !item.id.startsWith("user:")) {
            val key = userMessageMatchKey(item.text, item.images)
            if (key.isNotEmpty()) unclaimedLiveUsers[key] = (unclaimedLiveUsers[key] ?: 0) + 1
        }
    }
    for (record in commands) {
        if (!isPromptCarryingCommand(record)) continue
        if (record.hubSessionId.isNotBlank() && record.hubSessionId != hubSessionId) continue
        val cmdGeneration = record.hostGeneration
        if (cmdGeneration.isNotBlank() && effectiveGeneration.isNotBlank() && cmdGeneration != effectiveGeneration) continue
        val hasRec = record.hasReceipt
        val acceptedTurnId = if (hasRec && record.receiptStatus == "accepted") record.receiptTurnId else ""
        if (hasRec && acceptedTurnId.isNotEmpty() && acceptedTurnId in fold.seenTurnIds) {
            if (fold.positions["user:$acceptedTurnId"] == null) {
                val key = userMessageMatchKey(commandPromptTextOf(record), commandPromptImagesOf(record))
                val cur = if (key.isNotEmpty()) unclaimedLiveUsers[key] ?: 0 else 0
                if (cur > 0) unclaimedLiveUsers[key] = cur - 1
            }
            continue
        }
        if (hasRec && acceptedTurnId.isEmpty()) continue
        val clientId = record.clientCmdId
        if (hasRec) {
            val matchesActiveTurn = effectiveActiveTurnId != null && acceptedTurnId == effectiveActiveTurnId
            if (events.isEmpty() && !matchesActiveTurn) continue
            val receiptCursor = if (clientId.isNotBlank()) fold.receiptCursorByClientId[clientId] else null
            val isLiveAcceptedTurn =
                matchesActiveTurn ||
                    (receiptCursor != null && fold.lastTurnEndCursor <= receiptCursor)
            if (!isLiveAcceptedTurn) continue
        }
        val id =
            if (acceptedTurnId.isNotEmpty()) "user:$acceptedTurnId"
            else if (clientId.isNotBlank()) "pending:$clientId"
            else continue
        if (fold.positions[id] != null) continue
        val text = commandPromptTextOf(record)
        val imgs = commandPromptImagesOf(record)
        if (text.isBlank() && imgs.isEmpty()) continue
        val key = userMessageMatchKey(text, imgs)
        val liveMatches = if (key.isNotEmpty()) unclaimedLiveUsers[key] ?: 0 else 0
        if (liveMatches > 0) {
            unclaimedLiveUsers[key] = liveMatches - 1
            continue
        }
        fold.put(TranscriptItem(id = id, kind = TranscriptKind.USER, text = text, streaming = true, images = imgs))
        fold.trailingPromptIds.add(id)
    }
}

private const val MEMORY_CITATION_OPEN = "<oai-mem-citation>"
private const val MEMORY_CITATION_CLOSE = "</oai-mem-citation>"
private const val CITATION_ENTRIES_OPEN = "<citation_entries>"
private val memoryCitationBody =
    Regex("""<citation_entries>[\s\S]*?</citation_entries>\s*<rollout_ids>[\s\S]*?</rollout_ids>\s*</oai-mem-citation>""")

private fun visibleAssistantText(text: String, streaming: Boolean): String {
    if (text.indexOf('<') < 0) return text
    if (!streaming && text.indexOf(MEMORY_CITATION_OPEN) < 0) return text
    if (streaming && text.indexOf(MEMORY_CITATION_OPEN) < 0) {
        val lastNl = text.lastIndexOf('\n')
        val lineStart = lastNl + 1
        if (lineStart >= text.length || text[lineStart] != '<') return text
    }
    val trimmed = text.trimEnd()
    val start = trimmed.lastIndexOf(MEMORY_CITATION_OPEN)
    if (start == 0 || (start > 0 && trimmed[start - 1] == '\n')) {
        val body = trimmed.substring(start + MEMORY_CITATION_OPEN.length).trimStart()
        val incomplete =
            !body.contains(MEMORY_CITATION_CLOSE) &&
                (body.startsWith(CITATION_ENTRIES_OPEN) || (streaming && CITATION_ENTRIES_OPEN.startsWith(body)))
        if (memoryCitationBody.matches(body) || incomplete) {
            val prefix = trimmed.substring(0, start)
            return if (hasOpenMarkdownFence(prefix)) text else prefix.trimEnd()
        }
    }
    if (streaming) {
        val lineStart = trimmed.lastIndexOf('\n') + 1
        val lastLine = trimmed.substring(lineStart)
        if (lastLine.isNotEmpty() && MEMORY_CITATION_OPEN.startsWith(lastLine)) {
            val prefix = trimmed.substring(0, lineStart)
            return if (hasOpenMarkdownFence(prefix)) text else prefix.trimEnd()
        }
    }
    return text
}

private fun mapVisibleItem(item: TranscriptItem, isLast: Boolean, turnActive: Boolean): TranscriptItem? {
    if (item.kind == TranscriptKind.TOOL) {
        return if (
            !turnActive &&
            item.state == ToolState.RUNNING &&
            !item.background &&
            !looksLikeBackgroundTaskOutput(item.output ?: item.text)
        ) {
            item.copy(state = ToolState.COMPLETED, text = "工具执行已完成")
        } else item
    }
    if (item.kind != TranscriptKind.ASSISTANT) return item
    val streaming = item.streaming || (turnActive && isLast && !item.history)
    val text = if (item.fastNoAngle) item.text else visibleAssistantText(item.text, streaming)
    return when {
        text != item.text && text.isBlank() && item.images.isEmpty() -> null
        text == item.text && streaming == item.streaming -> item
        else -> item.copy(text = text, streaming = streaming).also { copied ->
            if (text === item.text) {
                copied.fastNoAngle = item.fastNoAngle
                copied.fastAppendedFrom = item.fastAppendedFrom
            }
        }
    }
}

private fun visibleTranscript(items: List<TranscriptItem>, turnActive: Boolean): List<TranscriptItem> {
    val lastIdx = items.lastIndex
    val out = ArrayList<TranscriptItem>(items.size)
    for (i in items.indices) {
        mapVisibleItem(items[i], i == lastIdx, turnActive)?.let(out::add)
    }
    return out
}

fun buildTranscript(
    events: List<RemoteEvent>,
    commands: List<RemoteCommandRecord>,
    hubSessionId: String,
    live: Boolean = false,
    activeTurnId: String? = null,
    hostGeneration: String = "",
): List<TranscriptItem> {
    val state = buildTranscriptState(events, commands, hubSessionId, activeTurnId, hostGeneration)
    val turnActive = live || state.liveTurnId != null
    return visibleTranscript(state.items, turnActive)
}

class IncrementalTranscriptFold {
    private var lastEvents: List<RemoteEvent> = emptyList()
    private var lastTailRef: RemoteEvent? = null
    private var lastProcessedCursor: Long = 0L
    private var lastCommands: List<RemoteCommandRecord> = emptyList()
    private var lastHubSessionId: String = ""
    private var lastLive: Boolean = false
    private var lastTurnActive: Boolean = false
    private var lastActiveTurnId: String? = null
    private var lastHostGeneration: String = ""
    private var fold: TranscriptFoldState? = null
    private var cachedVisibleBySource: ArrayList<TranscriptItem?> = ArrayList()
    private var cachedItems: List<TranscriptItem> = emptyList()

    internal val latestPlanSteps: List<PlanStepEntry>
        @Synchronized get() = fold?.planSteps?.toList().orEmpty()

    @Synchronized
    fun update(
        events: List<RemoteEvent>,
        commands: List<RemoteCommandRecord>,
        hubSessionId: String,
        live: Boolean,
        activeTurnId: String? = null,
        hostGeneration: String = "",
    ): List<TranscriptItem> {
        val prevFold = fold
        if (prevFold != null && lastHubSessionId == hubSessionId && lastCommands == commands) {
            val firstNewIdx = findIncrementalStart(events)
            if (firstNewIdx >= 0 &&
                events.size - firstNewIdx <= INCREMENTAL_EVENT_LIMIT &&
                !hasNonEmptySnapshotInRange(events, firstNewIdx)
            ) {
                val promptScopeChanged =
                    activeTurnId != lastActiveTurnId || hostGeneration != lastHostGeneration
                if (firstNewIdx == events.size && !promptScopeChanged) {
                    if (live == lastLive) return cachedItems
                    val nextTurnActive = live || prevFold.liveTurnId != null
                    val result = rebuildOrPatchVisible(prevFold, nextTurnActive, 0, fullRebuild = nextTurnActive != lastTurnActive)
                    lastLive = live
                    lastTurnActive = nextTurnActive
                    cachedItems = result
                    return result
                }
                val prevSourceSize = prevFold.items.size
                prevFold.resetDirty()
                prevFold.stripTrailingPrompts()
                if (firstNewIdx < events.size) {
                    foldEventsRange(prevFold, events, firstNewIdx)
                    prevFold.flushAllBuffers()
                }
                appendUnansweredPrompts(prevFold, events, commands, hubSessionId, activeTurnId, hostGeneration)
                val nextTurnActive = live || prevFold.liveTurnId != null
                val dirtyStart = minOf(prevFold.dirtyFromIndex, (prevSourceSize - 1).coerceAtLeast(0))
                val result = rebuildOrPatchVisible(
                    prevFold,
                    nextTurnActive,
                    dirtyStart,
                    fullRebuild = nextTurnActive != lastTurnActive,
                )
                lastEvents = events
                lastTailRef = events.lastOrNull()
                lastProcessedCursor = events.lastOrNull()?.cursor ?: 0L
                lastCommands = commands
                lastLive = live
                lastTurnActive = nextTurnActive
                lastActiveTurnId = activeTurnId
                lastHostGeneration = hostGeneration
                cachedItems = result
                return result
            }
        }

        val fresh = buildTranscriptState(events, commands, hubSessionId, activeTurnId, hostGeneration)
        val nextTurnActive = live || fresh.liveTurnId != null
        val result = rebuildOrPatchVisible(fresh, nextTurnActive, 0, fullRebuild = true)
        fold = fresh
        lastEvents = events
        lastTailRef = events.lastOrNull()
        lastProcessedCursor = events.lastOrNull()?.cursor ?: 0L
        lastCommands = commands
        lastHubSessionId = hubSessionId
        lastLive = live
        lastTurnActive = nextTurnActive
        lastActiveTurnId = activeTurnId
        lastHostGeneration = hostGeneration
        cachedItems = result
        return result
    }

    private fun findIncrementalStart(events: List<RemoteEvent>): Int {
        if (lastEvents.isEmpty() || events.isEmpty()) return -1
        val tail = lastTailRef ?: return -1
        // Fast path 1: exact same reference or pure append without trimming
        if (events === lastEvents) return events.size
        val lastSize = lastEvents.size
        if (events.size >= lastSize && events[lastSize - 1] === tail && events[0] === lastEvents[0]) {
            return lastSize
        }
        // Fast path 2: trim-resilient cursor binary search (handles EventWindow head eviction in O(log N))
        if (lastProcessedCursor <= 0L) return -1
        val lastCur = events[events.lastIndex].cursor
        if (lastCur < lastProcessedCursor) return -1
        // Binary search for first index with cursor > lastProcessedCursor
        var lo = 0
        var hi = events.size
        while (lo < hi) {
            val mid = (lo + hi) ushr 1
            if (events[mid].cursor <= lastProcessedCursor) lo = mid + 1 else hi = mid
        }
        val firstNew = lo
        if (firstNew <= 0 || events[firstNew - 1] !== tail) return -1
        val dropped = lastSize - firstNew
        if (dropped <= 0 || dropped >= lastSize || firstNew >= events.size) return -1
        if (events[0] === lastEvents[dropped]) return firstNew
        // EventWindow pins the newest snapshot (and pending approvals) near index 0 and evicts right after them.
        if (events[0] === lastEvents[0] && firstNew >= 2 && events[firstNew - 2] === lastEvents[lastSize - 2]) {
            var p = 1
            while (p < firstNew && events[p] === lastEvents[p]) p++
            if (p < firstNew && p + dropped < lastSize && events[p] === lastEvents[p + dropped]) {
                return firstNew
            }
        }
        return -1
    }

    private fun rebuildOrPatchVisible(
        state: TranscriptFoldState,
        turnActive: Boolean,
        dirtyFrom: Int,
        fullRebuild: Boolean,
    ): List<TranscriptItem> {
        val src = state.items
        val lastIdx = src.lastIndex
        if (fullRebuild || dirtyFrom <= 0 || cachedVisibleBySource.size > src.size) {
            val mapped = ArrayList<TranscriptItem?>(src.size)
            val out = ArrayList<TranscriptItem>(src.size)
            for (i in src.indices) {
                val m = mapVisibleItem(src[i], i == lastIdx, turnActive)
                mapped.add(m)
                if (m != null) out.add(m)
            }
            cachedVisibleBySource = mapped
            return out
        }
        val start = minOf(dirtyFrom, cachedVisibleBySource.size)
        if (start == lastIdx && cachedVisibleBySource.size == src.size && cachedItems.size == src.size) {
            val m = mapVisibleItem(src[lastIdx], true, turnActive)
            if (m != null) {
                cachedVisibleBySource[lastIdx] = m
                return ArrayList(cachedItems).also { it[lastIdx] = m }
            }
        }
        for (i in start until src.size) {
            val m = mapVisibleItem(src[i], i == lastIdx, turnActive)
            if (i < cachedVisibleBySource.size) cachedVisibleBySource[i] = m
            else cachedVisibleBySource.add(m)
        }
        val out = ArrayList<TranscriptItem>(src.size)
        for (i in cachedVisibleBySource.indices) {
            cachedVisibleBySource[i]?.let(out::add)
        }
        return out
    }

    @Synchronized
    fun reset() {
        lastEvents = emptyList()
        lastTailRef = null
        lastProcessedCursor = 0L
        lastCommands = emptyList()
        lastHubSessionId = ""
        lastLive = false
        lastTurnActive = false
        lastActiveTurnId = null
        lastHostGeneration = ""
        fold = null
        cachedVisibleBySource = ArrayList()
        cachedItems = emptyList()
    }

    private companion object {
        const val INCREMENTAL_EVENT_LIMIT = 512

        fun hasNonEmptySnapshotInRange(events: List<RemoteEvent>, startIndex: Int): Boolean {
            for (i in startIndex until events.size) {
                if (events[i].hasNonEmptyHistorySnapshot) return true
            }
            return false
        }
    }
}
