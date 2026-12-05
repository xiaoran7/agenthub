package com.agentplatform.mobile.ui

import com.agentplatform.mobile.data.RemoteCommandRecord
import com.agentplatform.mobile.data.RemoteEvent
import com.agentplatform.mobile.data.objects
import com.agentplatform.mobile.data.optNullableString
import com.agentplatform.mobile.data.optStringOrEmpty
import com.agentplatform.mobile.data.paramsOf
import org.json.JSONObject

// =========================================================================
// Remote transcript model
//
// Mirrors the conversation builder in `apps/web/src/lib/remote.ts` so the
// phone and the browser console tell the same story from the same events,
// including Codex `userMessage` deduplication against `turn/started` prompts.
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
    /** The row key survives reconciliation from a provisional tool ID to the provider's ID. */
    internal val displayKey: String = "item:$id",
)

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

internal fun toolLabel(server: String?, name: String?): String =
    listOfNotNull(server?.takeIf { it.isNotBlank() }, name?.takeIf { it.isNotBlank() })
        .joinToString(" · ")
        .ifBlank { "工具调用" }

internal fun itemState(item: JSONObject, completed: Boolean): ToolState =
    when {
        item.optStringOrEmpty("status") == "failed" -> ToolState.FAILED
        completed -> ToolState.COMPLETED
        else -> ToolState.RUNNING
    }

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

internal fun formatCommandPromptText(commandObj: JSONObject?): String {
    if (commandObj == null) return ""
    val base = commandObj.optNullableString("text").orEmpty()
    val attLabels =
        commandObj
            .optJSONArray("attachments")
            ?.objects()
            ?.mapNotNull { it.optNullableString("name")?.trim()?.takeIf { name -> name.isNotEmpty() } }
            ?.map { "[附件: $it]" }
            .orEmpty()
    if (attLabels.isEmpty()) return base
    val suffix = attLabels.joinToString(" ")
    return if (base.isNotBlank()) "$base\n$suffix" else suffix
}

internal fun fileName(path: String): String =
    path.substringAfterLast('/').substringAfterLast('\\').ifBlank { path }

internal fun isRedactedPathOnly(value: String): Boolean =
    value.trim() == "[local_path_redacted]"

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
    val blocks = ArrayList<ConversationBlock>(items.size)
    val activity = mutableListOf<TranscriptItem>()
    var activityTurn: String? = null

    fun flush() {
        if (activity.isEmpty()) return
        blocks.add(ConversationBlock.Activity(activity.toList()))
        activity.clear()
        activityTurn = null
    }

    fun addActivity(item: TranscriptItem) {
        val turn = item.turnId
        if (turn != null && activityTurn != null && turn != activityTurn) flush()
        if (turn != null) activityTurn = turn
        activity.add(item)
    }

    for (item in items) {
        if (item.kind == TranscriptKind.TOOL) {
            addActivity(item)
            continue
        }
        if (isRedactedPathOnly(item.text)) continue

        // History can prefix a prose reply with a summary from a separate provider item.
        if (item.kind == TranscriptKind.ASSISTANT && '<' in item.text) {
            val (thinking, body, thinkingLive) = splitThinking(item.text, item.streaming)
            if (thinking != null) {
                addActivity(item.copy(text = thinking, streaming = thinkingLive))
                if (body.isNotBlank() && !isRedactedPathOnly(body)) {
                    flush()
                    blocks.add(
                        ConversationBlock.Single(item.copy(text = body, displayKey = "body:${item.displayKey}")),
                    )
                }
                continue
            }
        }
        flush()
        blocks.add(ConversationBlock.Single(item))
    }
    flush()
    return blocks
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

internal class TranscriptFoldState(
    val prompts: LinkedHashMap<String, String>,
) {
    val items = mutableListOf<TranscriptItem>()
    val positions = HashMap<String, Int>()
    val runningToolIds = LinkedHashSet<String>()
    val runningToolByCmd = HashMap<String, String>()
    private val toolIdOccurrences = HashMap<String, Int>()
    val seenTurnIds = HashSet<String>()
    val promptedTurnIds = HashSet<String>()
    val trailingPromptIds = ArrayList<String>()
    var liveTurnId: String? = null

    fun put(item: TranscriptItem) {
        val position = positions[item.id]
        if (position == null || position >= items.size) {
            positions[item.id] = items.size
            items.add(if (item.kind == TranscriptKind.TOOL) withNewToolDisplayKey(item) else item)
        } else {
            val previous = items[position]
            if (previous.kind == TranscriptKind.TOOL && previous.state == ToolState.RUNNING) {
                runningToolIds.remove(previous.id)
                previous.command?.let { cmd ->
                    if (runningToolByCmd[cmd] == previous.id) runningToolByCmd.remove(cmd)
                }
            }
            items[position] =
                when {
                    item.kind != TranscriptKind.TOOL -> item
                    previous.kind != TranscriptKind.TOOL -> withNewToolDisplayKey(item)
                    item.displayKey == previous.displayKey -> item
                    else -> item.copy(displayKey = previous.displayKey)
                }
        }
        if (item.kind == TranscriptKind.TOOL) {
            if (item.state == ToolState.RUNNING) {
                runningToolIds.add(item.id)
                if (!item.command.isNullOrBlank()) {
                    runningToolByCmd[item.command] = item.id
                }
            } else {
                runningToolIds.remove(item.id)
                item.command?.let { cmd ->
                    if (runningToolByCmd[cmd] == item.id) runningToolByCmd.remove(cmd)
                }
            }
        }
    }

    private fun withNewToolDisplayKey(item: TranscriptItem): TranscriptItem {
        // A provisional ID can reappear after reconciliation frees it in the event index.
        val occurrence = (toolIdOccurrences[item.id] ?: 0) + 1
        toolIdOccurrences[item.id] = occurrence
        return item.copy(displayKey = "tool:$occurrence:${item.id}")
    }

    fun stripTrailingPrompts() {
        if (trailingPromptIds.isEmpty()) return
        val toRemove = trailingPromptIds.toHashSet()
        trailingPromptIds.clear()
        val retained = items.filterNot { it.id in toRemove }
        if (retained.size == items.size) return
        items.clear()
        positions.clear()
        retained.forEachIndexed { idx, row ->
            positions[row.id] = idx
            items.add(row)
        }
    }

    fun byId(id: String): TranscriptItem? = positions[id]?.let(items::get)

    fun closeOpenThinking() {
        for (idx in items.indices) {
            val row = items[idx]
            if (row.kind != TranscriptKind.ASSISTANT) continue
            val hasOpenThink =
                row.text.contains("<think>", ignoreCase = true) &&
                    !row.text.contains("</think>", ignoreCase = true)
            val hasOpenThinking =
                row.text.contains("<thinking>", ignoreCase = true) &&
                    !row.text.contains("</thinking>", ignoreCase = true)
            if (hasOpenThink) {
                items[idx] = row.copy(text = "${row.text}</think>", streaming = false)
            } else if (hasOpenThinking) {
                items[idx] = row.copy(text = "${row.text}</thinking>", streaming = false)
            }
        }
    }

    fun completeRunningTools() {
        if (runningToolIds.isEmpty()) return
        for (toolId in runningToolIds) {
            val pos = positions[toolId] ?: continue
            val row = items[pos]
            if (row.kind == TranscriptKind.TOOL && row.state == ToolState.RUNNING) {
                items[pos] = row.copy(state = ToolState.COMPLETED, text = "工具执行已完成")
            }
        }
        runningToolIds.clear()
        runningToolByCmd.clear()
    }

    fun mergeRunningCommand(
        eventId: String,
        command: String,
        output: String,
        state: ToolState,
        completed: Boolean,
    ): Boolean {
        val matchedId =
            if (command.isNotBlank()) {
                runningToolByCmd[command]
            } else {
                runningToolIds.lastOrNull { id ->
                    positions[id]?.let { items[it].command != null } == true
                }
            }
        val pos = matchedId?.let(positions::get) ?: return false
        val previous = items[pos]
        if (previous.kind != TranscriptKind.TOOL || previous.state != ToolState.RUNNING || previous.command == null) {
            return false
        }
        runningToolIds.remove(previous.id)
        if (runningToolByCmd[previous.command] == previous.id) {
            runningToolByCmd.remove(previous.command)
        }
        positions.remove(previous.id)
        positions[eventId] = pos
        val updated =
            previous.copy(
                id = eventId,
                command = command.ifBlank { previous.command },
                output = output.ifBlank { previous.output },
                state = state,
                text = if (completed) "工具执行已完成" else previous.text,
            )
        items[pos] = updated
        if (updated.state == ToolState.RUNNING) {
            runningToolIds.add(eventId)
            if (!updated.command.isNullOrBlank()) {
                runningToolByCmd[updated.command] = eventId
            }
        }
        return true
    }
}

private fun collectPrompts(
    commands: List<RemoteCommandRecord>,
    hubSessionId: String,
): LinkedHashMap<String, String> {
    val prompts = LinkedHashMap<String, String>()
    for (record in commands) {
        if (record.action != "send_prompt") continue
        if (record.hubSessionId.isNotBlank() && record.hubSessionId != hubSessionId) continue
        val receipt = record.receipt ?: continue
        if (receipt.optStringOrEmpty("status") != "accepted") continue
        val turn = receipt.optJSONObject("result")?.optJSONObject("turn")?.optStringOrEmpty("id").orEmpty()
        val text = formatCommandPromptText(record.command.optJSONObject("command"))
        if (turn.isNotEmpty() && text.isNotBlank()) prompts[turn] = text
    }
    return prompts
}

private fun buildTranscriptState(
    events: List<RemoteEvent>,
    commands: List<RemoteCommandRecord>,
    hubSessionId: String,
    activeTurnId: String? = null,
    hostGeneration: String = "",
): TranscriptFoldState {
    val state = TranscriptFoldState(collectPrompts(commands, hubSessionId))

    val lastHistory =
        events.indexOfLast { envelope ->
            envelope.eventKind == "history/snapshot" &&
                envelope.paramsOf()?.optJSONArray("items")?.let { it.length() > 0 } == true
        }

    if (lastHistory >= 0) {
        val envelope = events[lastHistory]
        val history = envelope.paramsOf()?.optJSONArray("items")?.objects().orEmpty()
        val cursor = envelope.cursor
        val pendingThoughts = mutableListOf<String>()
        var pendingThoughtId = ""

        fun flushThoughts() {
            if (pendingThoughts.isEmpty()) return
            state.put(
                TranscriptItem(
                    id = pendingThoughtId,
                    kind = TranscriptKind.ASSISTANT,
                    text = "<think>${pendingThoughts.joinToString("\n\n")}</think>",
                    history = true,
                ),
            )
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

            if (kind !in setOf("message", "tool", "status")) return@forEachIndexed
            if (text.isBlank() && kind != "tool") return@forEachIndexed

            if (
                kind == "message" &&
                entry.optStringOrEmpty("role") != "user" &&
                pendingThoughts.isNotEmpty() &&
                !text.trimStart().startsWith("<think", ignoreCase = true)
            ) {
                val merged = "<think>${pendingThoughts.joinToString("\n\n")}</think>\n\n$text"
                pendingThoughts.clear()
                pendingThoughtId = ""
                state.put(
                    TranscriptItem(
                        id = id,
                        kind = TranscriptKind.ASSISTANT,
                        text = merged,
                        history = true,
                    ),
                )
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
                        TranscriptItem(
                            id = id,
                            kind = TranscriptKind.TOOL,
                            text = text,
                            title = entry.optNullableString("label") ?: "工具调用",
                            command = cmd,
                            output = out,
                            state = toolState,
                            history = true,
                        )
                    }
                    "status" ->
                        TranscriptItem(
                            id = id,
                            kind = TranscriptKind.SYSTEM,
                            text = text,
                            title = entry.optNullableString("label"),
                            history = true,
                        )
                    else ->
                        TranscriptItem(
                            id = id,
                            kind =
                                if (entry.optStringOrEmpty("role") == "user") TranscriptKind.USER
                                else TranscriptKind.ASSISTANT,
                            text = text,
                            history = true,
                        )
                }
            state.put(item)
        }
        flushThoughts()
    }

    foldEventsRange(state, events, (lastHistory + 1).coerceAtLeast(0))
    appendUnansweredPrompts(state, events, commands, hubSessionId, activeTurnId, hostGeneration)
    return state
}

internal fun optimisticPromptLanded(neededUserRows: Int, userRowCount: Int): Boolean =
    userRowCount >= neededUserRows

internal fun nextOptimisticPromptNeeded(pending: List<Int>, userRowCount: Int): Int {
    val head = userRowCount + 1
    val behindQueue = (pending.lastOrNull() ?: 0) + 1
    return maxOf(head, behindQueue)
}

private fun eventHostGeneration(envelope: RemoteEvent): String =
    envelope.event?.optStringOrEmpty("host_generation").orEmpty().ifBlank {
        envelope.event?.optJSONObject("binding")?.optStringOrEmpty("host_generation").orEmpty()
    }.ifBlank {
        envelope.receipt?.optJSONObject("result")?.optJSONObject("binding")?.optStringOrEmpty("host_generation").orEmpty()
    }.ifBlank {
        envelope.payload.optStringOrEmpty("host_generation")
    }

private fun latestActiveGeneration(events: List<RemoteEvent>, fallback: String): String {
    for (i in events.lastIndex downTo 0) {
        val gen = eventHostGeneration(events[i])
        if (gen.isNotEmpty()) return gen
    }
    return fallback.trim()
}

private fun findReceiptEventIndex(events: List<RemoteEvent>, clientId: String): Int {
    if (clientId.isBlank()) return -1
    for (i in events.lastIndex downTo 0) {
        val env = events[i]
        if (env.payloadType == "receipt" && env.receipt?.optStringOrEmpty("client_cmd_id") == clientId) {
            return i
        }
    }
    return -1
}

private fun hasTurnEndedAfter(events: List<RemoteEvent>, startExclusive: Int): Boolean {
    for (i in (startExclusive + 1) until events.size) {
        val kind = events[i].eventKind
        if (kind == "turn/completed" || kind == "turn/failed") return true
    }
    return false
}

private fun appendUnansweredPrompts(
    fold: TranscriptFoldState,
    events: List<RemoteEvent>,
    commands: List<RemoteCommandRecord>,
    hubSessionId: String,
    activeTurnId: String? = null,
    hostGeneration: String = "",
) {
    val effectiveGeneration = latestActiveGeneration(events, hostGeneration)
    val effectiveActiveTurnId = activeTurnId?.takeIf { it.isNotBlank() } ?: fold.liveTurnId
    val unclaimedLiveUsers = HashMap<String, Int>()
    for (item in fold.items) {
        if (!item.history && item.kind == TranscriptKind.USER && !item.id.startsWith("user:")) {
            val key = item.text.trim()
            if (key.isNotEmpty()) {
                unclaimedLiveUsers[key] = (unclaimedLiveUsers[key] ?: 0) + 1
            }
        }
    }
    for (record in commands) {
        if (record.action != "send_prompt") continue
        if (record.hubSessionId.isNotBlank() && record.hubSessionId != hubSessionId) continue
        val cmdGeneration = record.command.optStringOrEmpty("host_generation")
        if (cmdGeneration.isNotBlank() && effectiveGeneration.isNotBlank() && cmdGeneration != effectiveGeneration) {
            continue
        }
        val receipt = record.receipt
        val acceptedTurnId =
            if (receipt?.optStringOrEmpty("status") == "accepted") {
                receipt.optJSONObject("result")?.optJSONObject("turn")?.optStringOrEmpty("id").orEmpty()
            } else {
                ""
            }
        if (receipt != null && acceptedTurnId.isNotEmpty() && acceptedTurnId in fold.seenTurnIds) {
            if (fold.positions["user:$acceptedTurnId"] == null) {
                val key = formatCommandPromptText(record.command.optJSONObject("command")).trim()
                val cur = unclaimedLiveUsers[key] ?: 0
                if (cur > 0) unclaimedLiveUsers[key] = cur - 1
            }
            continue
        }
        if (receipt != null && acceptedTurnId.isEmpty()) continue
        val clientId = record.command.optStringOrEmpty("client_cmd_id")
        if (receipt != null) {
            // Accepted prompts from earlier runs or already inside history/snapshot must never
            // render as ghost bubbles before history loads or get pinned below newer replies.
            if (events.isEmpty()) continue
            val receiptIdx = findReceiptEventIndex(events, clientId)
            val isLiveAcceptedTurn =
                (effectiveActiveTurnId != null && acceptedTurnId == effectiveActiveTurnId) ||
                    (receiptIdx >= 0 && !hasTurnEndedAfter(events, receiptIdx))
            if (!isLiveAcceptedTurn) continue
        }
        val id =
            if (acceptedTurnId.isNotEmpty()) "user:$acceptedTurnId"
            else if (clientId.isNotBlank()) "pending:$clientId"
            else continue
        if (fold.positions[id] != null) continue
        val text = formatCommandPromptText(record.command.optJSONObject("command"))
        if (text.isBlank()) continue
        val key = text.trim()
        val liveMatches = unclaimedLiveUsers[key] ?: 0
        if (liveMatches > 0) {
            unclaimedLiveUsers[key] = liveMatches - 1
            continue
        }
        fold.put(TranscriptItem(id = id, kind = TranscriptKind.USER, text = text, streaming = true))
        fold.trailingPromptIds.add(id)
    }
}

private const val MEMORY_CITATION_OPEN = "<oai-mem-citation>"
private const val MEMORY_CITATION_CLOSE = "</oai-mem-citation>"
private const val CITATION_ENTRIES_OPEN = "<citation_entries>"
private val memoryCitationBody =
    Regex(
        """<citation_entries>[\s\S]*?</citation_entries>\s*<rollout_ids>[\s\S]*?</rollout_ids>\s*</oai-mem-citation>""",
    )

private val markdownFenceLine = Regex("""^ {0,3}(`{3,}|~{3,})(.*)$""")

private fun hasOpenMarkdownFence(text: String): Boolean {
    var openMarker: String? = null
    for (line in text.lineSequence()) {
        val (marker, rest) = markdownFenceLine.matchEntire(line)?.destructured ?: continue
        val open = openMarker
        if (open == null) {
            if (marker[0] != '`' || '`' !in rest) openMarker = marker
        } else if (marker[0] == open[0] && marker.length >= open.length && rest.isBlank()) {
            openMarker = null
        }
    }
    return openMarker != null
}

private fun visibleAssistantText(text: String, streaming: Boolean): String {
    if (!streaming && !text.contains(MEMORY_CITATION_OPEN)) return text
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

private fun visibleTranscript(items: List<TranscriptItem>, turnActive: Boolean): List<TranscriptItem> =
    items.mapIndexedNotNull { index, item ->
        if (item.kind == TranscriptKind.TOOL) {
            return@mapIndexedNotNull if (!turnActive && item.state == ToolState.RUNNING) {
                item.copy(state = ToolState.COMPLETED, text = "工具执行已完成")
            } else {
                item
            }
        }
        if (item.kind != TranscriptKind.ASSISTANT) return@mapIndexedNotNull item
        val streaming = item.streaming || (turnActive && index == items.lastIndex && !item.history)
        // Keep the original text in the fold so the next delta continues the same message.
        val text = visibleAssistantText(item.text, streaming)
        when {
            text != item.text && text.isBlank() -> null
            text == item.text && streaming == item.streaming -> item
            else -> item.copy(text = text, streaming = streaming)
        }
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
    private var lastCommands: List<RemoteCommandRecord> = emptyList()
    private var lastHubSessionId: String = ""
    private var lastLive: Boolean = false
    private var lastActiveTurnId: String? = null
    private var lastHostGeneration: String = ""
    private var fold: TranscriptFoldState? = null
    private var cachedItems: List<TranscriptItem> = emptyList()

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
        if (
            prevFold != null &&
            lastHubSessionId == hubSessionId &&
            lastCommands == commands &&
            lastEvents.isNotEmpty() &&
            events.size >= lastEvents.size &&
            events.size - lastEvents.size <= INCREMENTAL_EVENT_LIMIT &&
            isPrefixByIdentity(lastEvents, events) &&
            !hasNonEmptySnapshotInRange(events, lastEvents.size)
        ) {
            val promptScopeChanged =
                activeTurnId != lastActiveTurnId || hostGeneration != lastHostGeneration
            if (events.size == lastEvents.size && !promptScopeChanged) {
                if (live == lastLive) return cachedItems
                val result = visibleTranscript(prevFold.items, live || prevFold.liveTurnId != null)
                lastLive = live
                cachedItems = result
                return result
            }
            prevFold.stripTrailingPrompts()
            if (events.size > lastEvents.size) {
                foldEventsRange(prevFold, events, lastEvents.size)
            }
            appendUnansweredPrompts(prevFold, events, commands, hubSessionId, activeTurnId, hostGeneration)
            val result = visibleTranscript(prevFold.items, live || prevFold.liveTurnId != null)
            lastEvents = events
            lastCommands = commands
            lastLive = live
            lastActiveTurnId = activeTurnId
            lastHostGeneration = hostGeneration
            cachedItems = result
            return result
        }

        val fresh = buildTranscriptState(events, commands, hubSessionId, activeTurnId, hostGeneration)
        val result = visibleTranscript(fresh.items, live || fresh.liveTurnId != null)
        fold = fresh
        lastEvents = events
        lastCommands = commands
        lastHubSessionId = hubSessionId
        lastLive = live
        lastActiveTurnId = activeTurnId
        lastHostGeneration = hostGeneration
        cachedItems = result
        return result
    }

    @Synchronized
    fun reset() {
        lastEvents = emptyList()
        lastCommands = emptyList()
        lastHubSessionId = ""
        lastLive = false
        lastActiveTurnId = null
        lastHostGeneration = ""
        fold = null
        cachedItems = emptyList()
    }

    private companion object {
        const val INCREMENTAL_EVENT_LIMIT = 512

        fun isPrefixByIdentity(prefix: List<RemoteEvent>, all: List<RemoteEvent>): Boolean {
            for (i in prefix.indices) {
                if (prefix[i] !== all[i]) return false
            }
            return true
        }

        fun hasNonEmptySnapshotInRange(events: List<RemoteEvent>, startIndex: Int): Boolean {
            for (i in startIndex until events.size) {
                val env = events[i]
                if (
                    env.eventKind == "history/snapshot" &&
                    env.paramsOf()?.optJSONArray("items")?.let { it.length() > 0 } == true
                ) {
                    return true
                }
            }
            return false
        }
    }
}
