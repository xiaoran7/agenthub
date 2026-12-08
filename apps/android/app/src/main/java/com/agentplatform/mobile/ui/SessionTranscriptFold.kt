package com.agentplatform.mobile.ui

import com.agentplatform.mobile.data.MessageImageData
import com.agentplatform.mobile.data.ParsedRemotePayload
import com.agentplatform.mobile.data.RemoteEvent
import com.agentplatform.mobile.data.optStringOrEmpty

internal class TranscriptFoldState(
    val prompts: LinkedHashMap<String, String>,
    val promptImages: Map<String, List<MessageImageData>> = emptyMap(),
) {
    val items = ArrayList<TranscriptItem>(64)
    val positions = HashMap<String, Int>(64)
    val runningToolIds = LinkedHashSet<String>()
    val runningToolByCmd = HashMap<String, String>()
    private val toolIdOccurrences = HashMap<String, Int>()
    val seenTurnIds = HashSet<String>()
    val promptedTurnIds = HashSet<String>()
    val trailingPromptIds = ArrayList<String>()
    var liveTurnId: String? = null
    val planSteps = ArrayList<PlanStepEntry>(8)

    // O(1) streaming delta buffers & tracking indices
    private val textBuffers = HashMap<String, StringBuilder>(4)
    private val outputBuffers = HashMap<String, StringBuilder>(4)
    private val bufferHasAngle = HashMap<String, Boolean>(4)
    private val bufferLastFlushed = HashMap<String, String>(4)
    private val dirtyTextIds = HashSet<String>(4)
    private val dirtyOutputIds = HashSet<String>(4)
    private val openThinkingIds = HashSet<String>(4)
    internal val receiptCursorByClientId = HashMap<String, Long>(8)
    internal var lastTurnEndCursor: Long = -1L
    internal var latestHostGeneration: String = ""
    internal var lastUserIdx: Int = -1
    internal var lastAssistantIdx: Int = -1
    internal var dirtyFromIndex: Int = Int.MAX_VALUE

    private fun markDirty(index: Int) {
        if (index < dirtyFromIndex) dirtyFromIndex = index
    }

    fun resetDirty() {
        dirtyFromIndex = Int.MAX_VALUE
    }

    fun recordEnvelopeMeta(envelope: RemoteEvent) {
        val gen = envelope.hostGeneration
        if (gen.isNotEmpty()) latestHostGeneration = gen
        val parsed = envelope.parsed
        if (parsed != null) {
            when (parsed) {
                is ParsedRemotePayload.Receipt ->
                    if (parsed.clientCmdId.isNotEmpty()) receiptCursorByClientId[parsed.clientCmdId] = envelope.cursor
                is ParsedRemotePayload.TurnCompleted -> lastTurnEndCursor = envelope.cursor
                is ParsedRemotePayload.OtherEvent ->
                    if (parsed.eventKind == "turn/failed") lastTurnEndCursor = envelope.cursor
                else -> Unit
            }
            return
        }
        when (envelope.payloadType) {
            "receipt" -> {
                val cid = envelope.receipt?.optStringOrEmpty("client_cmd_id").orEmpty()
                if (cid.isNotEmpty()) receiptCursorByClientId[cid] = envelope.cursor
            }
            "event" -> {
                val k = envelope.eventKind
                if (k == "turn/completed" || k == "turn/failed") lastTurnEndCursor = envelope.cursor
            }
        }
    }

    fun flushItemBuffers(id: String) {
        val pos = positions[id] ?: return
        val wasDirtyText = dirtyTextIds.remove(id)
        val wasDirtyOut = dirtyOutputIds.remove(id)
        val tb = textBuffers.remove(id)
        val ob = outputBuffers.remove(id)
        val hasAngle = bufferHasAngle.remove(id) ?: true
        val prevFlushed = bufferLastFlushed.remove(id)
        if (!wasDirtyText && !wasDirtyOut) return
        val cur = items[pos]
        val nextText = if (wasDirtyText && tb != null) tb.toString() else cur.text
        items[pos] =
            cur.copy(
                text = nextText,
                output = if (wasDirtyOut && ob != null) ob.toString() else cur.output,
            ).also {
                if (wasDirtyText) {
                    it.fastNoAngle = !hasAngle
                    it.fastAppendedFrom = prevFlushed
                }
            }
        markDirty(pos)
    }

    fun flushAllBuffers() {
        if (dirtyTextIds.isEmpty() && dirtyOutputIds.isEmpty()) return
        if (dirtyTextIds.isNotEmpty()) {
            for (id in dirtyTextIds) {
                val sb = textBuffers[id] ?: continue
                val pos = positions[id] ?: continue
                val cur = items[pos]
                val nextText = sb.toString()
                val hasAngle = bufferHasAngle[id] ?: true
                val prevFlushed = bufferLastFlushed[id]
                val updated = cur.copy(text = nextText).also {
                    it.fastNoAngle = !hasAngle
                    it.fastAppendedFrom = prevFlushed
                }
                items[pos] = updated
                bufferLastFlushed[id] = nextText
                markDirty(pos)
            }
            dirtyTextIds.clear()
        }
        if (dirtyOutputIds.isNotEmpty()) {
            for (id in dirtyOutputIds) {
                val sb = outputBuffers[id] ?: continue
                val pos = positions[id] ?: continue
                val cur = items[pos]
                items[pos] = cur.copy(output = sb.toString())
                markDirty(pos)
            }
            dirtyOutputIds.clear()
        }
    }

    fun appendTextDelta(id: String, delta: String) {
        val pos = positions[id] ?: return
        val cur = items[pos]
        if (cur.kind != TranscriptKind.ASSISTANT) return
        var sb = textBuffers[id]
        if (sb == null) {
            if (textBuffers.size >= 4) {
                textBuffers.keys.retainAll(dirtyTextIds)
                bufferHasAngle.keys.retainAll(textBuffers.keys)
                bufferLastFlushed.keys.retainAll(textBuffers.keys)
            }
            sb = StringBuilder(cur.text.length + delta.length + 128).append(cur.text)
            textBuffers[id] = sb
            bufferHasAngle[id] = if (cur.fastNoAngle) false else cur.text.indexOf('<') >= 0
            bufferLastFlushed[id] = cur.text
        }
        sb.append(delta)
        if (bufferHasAngle[id] == false && delta.indexOf('<') >= 0) {
            bufferHasAngle[id] = true
        }
        dirtyTextIds.add(id)
        if (cur.history) {
            items[pos] = cur.copy(history = false)
        }
        markDirty(pos)
    }

    fun appendReasoningDelta(id: String, delta: String) {
        val pos = positions[id] ?: return
        val cur = items[pos]
        if (cur.kind != TranscriptKind.ASSISTANT) return
        var sb = textBuffers[id]
        if (sb == null) {
            if (textBuffers.size >= 4) {
                textBuffers.keys.retainAll(dirtyTextIds)
                bufferHasAngle.keys.retainAll(textBuffers.keys)
                bufferLastFlushed.keys.retainAll(textBuffers.keys)
            }
            sb = StringBuilder(cur.text.length + delta.length + 128).append(cur.text)
            textBuffers[id] = sb
        }
        bufferHasAngle[id] = true
        bufferLastFlushed.remove(id)
        val len = sb.length
        when {
            endsWithAscii(sb, "</think>") -> {
                sb.setLength(len - 8)
                sb.append(delta)
            }
            endsWithAscii(sb, "</thinking>") -> {
                sb.setLength(len - 11)
                sb.append(delta)
            }
            id !in openThinkingIds && !containsIgnoreCaseAscii(sb, "<think") -> {
                val old = sb.toString()
                sb.setLength(0)
                sb.append("<think>").append(delta).append("</think>\n\n").append(old)
            }
            else -> sb.append(delta)
        }
        openThinkingIds.add(id)
        dirtyTextIds.add(id)
        if (!cur.streaming || cur.history) {
            items[pos] = cur.copy(streaming = true, history = false)
        }
        markDirty(pos)
    }

    fun appendOutputDelta(id: String, delta: String) {
        val pos = positions[id] ?: return
        val cur = items[pos]
        if (cur.kind != TranscriptKind.TOOL) return
        var sb = outputBuffers[id]
        if (sb == null) {
            if (outputBuffers.size >= 4) outputBuffers.keys.retainAll(dirtyOutputIds)
            val base = cur.output.orEmpty()
            sb = StringBuilder(base.length + delta.length + 128).append(base)
            outputBuffers[id] = sb
        }
        sb.append(delta)
        dirtyOutputIds.add(id)
        markDirty(pos)
    }

    fun put(item: TranscriptItem) {
        textBuffers.remove(item.id)
        outputBuffers.remove(item.id)
        bufferHasAngle.remove(item.id)
        bufferLastFlushed.remove(item.id)
        dirtyTextIds.remove(item.id)
        dirtyOutputIds.remove(item.id)
        val position = positions[item.id]
        val finalPos: Int
        if (position == null || position >= items.size) {
            finalPos = items.size
            positions[item.id] = finalPos
            items.add(if (item.kind == TranscriptKind.TOOL) withNewToolDisplayKey(item) else item)
        } else {
            finalPos = position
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
        markDirty(finalPos)
        if (item.kind == TranscriptKind.USER && finalPos > lastUserIdx) lastUserIdx = finalPos
        if (item.kind == TranscriptKind.ASSISTANT) {
            if (finalPos > lastAssistantIdx) lastAssistantIdx = finalPos
            if (hasOpenThinkTag(item.text)) openThinkingIds.add(item.id) else openThinkingIds.remove(item.id)
        } else {
            openThinkingIds.remove(item.id)
        }
        if (item.kind == TranscriptKind.TOOL) {
            if (item.state == ToolState.RUNNING) {
                runningToolIds.add(item.id)
                if (!item.command.isNullOrBlank()) runningToolByCmd[item.command] = item.id
            } else {
                runningToolIds.remove(item.id)
                item.command?.let { cmd ->
                    if (runningToolByCmd[cmd] == item.id) runningToolByCmd.remove(cmd)
                }
            }
        }
    }

    private fun withNewToolDisplayKey(item: TranscriptItem): TranscriptItem {
        val occurrence = (toolIdOccurrences[item.id] ?: 0) + 1
        toolIdOccurrences[item.id] = occurrence
        return item.copy(displayKey = "tool:$occurrence:${item.id}")
    }

    fun stripTrailingPrompts() {
        if (trailingPromptIds.isEmpty()) return
        // Fast O(1) tail-pop path: trailing prompts are appended at the end of items
        var allTail = true
        for (i in trailingPromptIds.lastIndex downTo 0) {
            val id = trailingPromptIds[i]
            val pos = positions[id]
            if (pos != null && pos == items.lastIndex) {
                items.removeAt(pos)
                positions.remove(id)
                markDirty(pos)
            } else if (pos != null) {
                allTail = false
                break
            }
        }
        if (allTail) {
            trailingPromptIds.clear()
            recomputeLastRoleIndicesIfNeeded()
            return
        }
        val toRemove = trailingPromptIds.toHashSet()
        trailingPromptIds.clear()
        val retained = items.filterNot { it.id in toRemove }
        if (retained.size == items.size) return
        items.clear()
        positions.clear()
        lastUserIdx = -1
        lastAssistantIdx = -1
        retained.forEachIndexed { idx, row ->
            positions[row.id] = idx
            items.add(row)
            if (row.kind == TranscriptKind.USER) lastUserIdx = idx
            else if (row.kind == TranscriptKind.ASSISTANT) lastAssistantIdx = idx
        }
        markDirty(0)
    }

    private fun recomputeLastRoleIndicesIfNeeded() {
        if (lastUserIdx >= items.size) {
            lastUserIdx = -1
            for (i in items.lastIndex downTo 0) {
                if (items[i].kind == TranscriptKind.USER) {
                    lastUserIdx = i
                    break
                }
            }
        }
        if (lastAssistantIdx >= items.size) {
            lastAssistantIdx = -1
            for (i in items.lastIndex downTo 0) {
                if (items[i].kind == TranscriptKind.ASSISTANT) {
                    lastAssistantIdx = i
                    break
                }
            }
        }
    }

    fun byId(id: String): TranscriptItem? {
        val pos = positions[id] ?: return null
        if (textBuffers.containsKey(id) || outputBuffers.containsKey(id)) flushItemBuffers(id)
        return items[pos]
    }

    fun byIdRaw(id: String): TranscriptItem? = positions[id]?.let(items::get)

    fun closeOpenThinking() {
        if (openThinkingIds.isEmpty()) return
        for (id in openThinkingIds) {
            flushItemBuffers(id)
            val idx = positions[id] ?: continue
            val row = items[idx]
            if (row.kind != TranscriptKind.ASSISTANT) continue
            val hasOpenThink =
                row.text.contains("<think>", ignoreCase = true) && !row.text.contains("</think>", ignoreCase = true)
            val hasOpenThinking =
                row.text.contains("<thinking>", ignoreCase = true) && !row.text.contains("</thinking>", ignoreCase = true)
            if (hasOpenThink) {
                items[idx] = row.copy(text = "${row.text}</think>", streaming = false)
                markDirty(idx)
            } else if (hasOpenThinking) {
                items[idx] = row.copy(text = "${row.text}</thinking>", streaming = false)
                markDirty(idx)
            }
        }
        openThinkingIds.clear()
    }

    fun completeRunningTools() {
        if (runningToolIds.isEmpty()) return
        val keptBackground = ArrayList<String>(2)
        for (toolId in runningToolIds) {
            flushItemBuffers(toolId)
            val pos = positions[toolId] ?: continue
            val row = items[pos]
            if (row.kind == TranscriptKind.TOOL && row.state == ToolState.RUNNING) {
                if (row.background || looksLikeBackgroundTaskOutput(row.output ?: row.text)) {
                    keptBackground.add(toolId)
                } else {
                    items[pos] = row.copy(state = ToolState.COMPLETED, text = "工具执行已完成")
                    markDirty(pos)
                }
            }
        }
        runningToolIds.clear()
        runningToolIds.addAll(keptBackground)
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
            if (command.isNotBlank()) runningToolByCmd[command]
            else runningToolIds.lastOrNull { id -> positions[id]?.let { items[it].command != null } == true }
        val pos = matchedId?.let(positions::get) ?: return false
        flushItemBuffers(matchedId)
        val previous = items[pos]
        if (previous.kind != TranscriptKind.TOOL || previous.state != ToolState.RUNNING || previous.command == null) {
            return false
        }
        runningToolIds.remove(previous.id)
        if (runningToolByCmd[previous.command] == previous.id) runningToolByCmd.remove(previous.command)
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
        markDirty(pos)
        if (updated.state == ToolState.RUNNING) {
            runningToolIds.add(eventId)
            if (!updated.command.isNullOrBlank()) runningToolByCmd[updated.command] = eventId
        }
        return true
    }

    private companion object {
        fun endsWithAscii(sb: StringBuilder, suffix: String): Boolean {
            val sl = suffix.length
            if (sb.length < sl) return false
            val base = sb.length - sl
            for (i in 0 until sl) if (sb[base + i] != suffix[i]) return false
            return true
        }

        fun containsIgnoreCaseAscii(sb: StringBuilder, needle: String): Boolean {
            val nl = needle.length
            val max = sb.length - nl
            if (max < 0) return false
            val firstLower = needle[0]
            val firstUpper = firstLower.uppercaseChar()
            for (i in 0..max) {
                val c = sb[i]
                if (c != firstLower && c != firstUpper) continue
                var ok = true
                for (j in 1 until nl) {
                    if (sb[i + j].lowercaseChar() != needle[j]) {
                        ok = false
                        break
                    }
                }
                if (ok) return true
            }
            return false
        }

        fun hasOpenThinkTag(text: String): Boolean {
            var p = text.indexOf('<')
            if (p < 0) return false
            var openThink = false
            var closeThink = false
            var openThinking = false
            var closeThinking = false
            val n = text.length
            while (p >= 0 && p + 6 < n) {
                if (text[p + 1] == '/') {
                    if (!closeThink && p + 8 <= n && text.regionMatches(p, "</think>", 0, 8, ignoreCase = true)) {
                        closeThink = true
                    } else if (!closeThinking && p + 11 <= n && text.regionMatches(p, "</thinking>", 0, 11, ignoreCase = true)) {
                        closeThinking = true
                    }
                } else {
                    if (!openThink && p + 7 <= n && text.regionMatches(p, "<think>", 0, 7, ignoreCase = true)) {
                        openThink = true
                    } else if (!openThinking && p + 10 <= n && text.regionMatches(p, "<thinking>", 0, 10, ignoreCase = true)) {
                        openThinking = true
                    }
                }
                p = text.indexOf('<', p + 1)
            }
            return (openThink && !closeThink) || (openThinking && !closeThinking)
        }
    }
}

/**
 * Prefix-reusing incremental grouper so streaming deltas that only touch the tail
 * item reuse all preceding [ConversationBlock] objects in O(1).
 */
internal class IncrementalTranscriptGrouper {
    private var prevItems: List<TranscriptItem> = emptyList()
    private var prevBlocks: List<ConversationBlock> = emptyList()
    private var blockItemStarts: IntArray = IntArray(0)

    fun group(items: List<TranscriptItem>): List<ConversationBlock> {
        if (items.isEmpty()) {
            prevItems = emptyList()
            prevBlocks = emptyList()
            blockItemStarts = IntArray(0)
            return emptyList()
        }
        if (items === prevItems) return prevBlocks
        val commonPrefix = findIdentityPrefix(prevItems, items)
        if (commonPrefix == prevItems.size && commonPrefix == items.size) return prevBlocks

        // Find the last block that started strictly before commonPrefix and is not an open tail
        // activity that could absorb new items at commonPrefix.
        var keepBlocks = 0
        if (prevBlocks.isNotEmpty() && commonPrefix > 0) {
            var b = prevBlocks.size - 1
            while (b >= 0 && blockItemStarts[b] >= commonPrefix) b--
            // Step back one more if the boundary block is Activity (an appended item may join it)
            if (b >= 0 && prevBlocks[b] is ConversationBlock.Activity) b--
            keepBlocks = (b + 1).coerceAtLeast(0)
        }

        val recomputeFromItem =
            if (keepBlocks > 0 && keepBlocks < blockItemStarts.size) blockItemStarts[keepBlocks]
            else if (keepBlocks > 0) commonPrefix
            else 0

        // Fast path: only the final non-thinking non-tool item changed (99%+ of streaming deltas)
        if (recomputeFromItem == items.lastIndex && keepBlocks == prevBlocks.size - 1 && prevBlocks.size == blockItemStarts.size) {
            val tail = items[recomputeFromItem]
            if (tail.kind != TranscriptKind.TOOL && (!isRedactedPathOnly(tail.text) || tail.images.isNotEmpty()) && (tail.kind != TranscriptKind.ASSISTANT || tail.fastNoAngle || tail.text.indexOf('<') < 0)) {
                val blocks = ArrayList(prevBlocks)
                blocks[keepBlocks] = ConversationBlock.Single(tail)
                prevItems = items
                prevBlocks = blocks
                return blocks
            }
        }

        val blocks = ArrayList<ConversationBlock>(keepBlocks + (items.size - recomputeFromItem).coerceAtLeast(4))
        val starts = IntArray(keepBlocks + (items.size - recomputeFromItem) + 4)
        var startsLen = 0
        for (i in 0 until keepBlocks) {
            blocks.add(prevBlocks[i])
            starts[startsLen++] = blockItemStarts[i]
        }

        val activity = ArrayList<TranscriptItem>(8)
        var activityTurn: String? = null
        var activityStartItem = -1

        fun ensureCapacity(cap: Int): IntArray = starts

        var startsArr = starts
        fun recordBlock(block: ConversationBlock, itemStart: Int) {
            if (startsLen >= startsArr.size) {
                startsArr = startsArr.copyOf(startsArr.size * 2)
            }
            startsArr[startsLen++] = itemStart
            blocks.add(block)
        }

        fun flush() {
            if (activity.isEmpty()) return
            recordBlock(ConversationBlock.Activity(ArrayList(activity)), activityStartItem)
            activity.clear()
            activityTurn = null
            activityStartItem = -1
        }

        fun addActivity(item: TranscriptItem, itemIdx: Int) {
            val turn = item.turnId
            if (turn != null && activityTurn != null && turn != activityTurn) flush()
            if (activity.isEmpty()) activityStartItem = itemIdx
            if (turn != null) activityTurn = turn
            activity.add(item)
        }

        for (i in recomputeFromItem until items.size) {
            val item = items[i]
            if (item.kind == TranscriptKind.TOOL) {
                addActivity(item, i)
                continue
            }
            if (isRedactedPathOnly(item.text) && item.images.isEmpty()) continue

            if (item.kind == TranscriptKind.ASSISTANT && !item.fastNoAngle && item.text.indexOf('<') >= 0) {
                val (thinking, body, thinkingLive) = splitThinking(item.text, item.streaming)
                if (thinking != null) {
                    addActivity(item.copy(text = thinking, streaming = thinkingLive, images = emptyList()), i)
                    val bodyRedactedOrBlank = body.isBlank() || isRedactedPathOnly(body)
                    if (!bodyRedactedOrBlank || item.images.isNotEmpty()) {
                        flush()
                        recordBlock(
                            ConversationBlock.Single(
                                item.copy(
                                    text = if (bodyRedactedOrBlank) "" else body,
                                    displayKey = "body:${item.displayKey}",
                                ),
                            ),
                            i,
                        )
                    }
                    continue
                }
            }
            flush()
            recordBlock(ConversationBlock.Single(item), i)
        }
        flush()

        prevItems = items
        prevBlocks = blocks
        blockItemStarts = if (startsLen == startsArr.size) startsArr else startsArr.copyOf(startsLen)
        return blocks
    }

    private fun findIdentityPrefix(a: List<TranscriptItem>, b: List<TranscriptItem>): Int {
        val lim = minOf(a.size, b.size)
        var i = 0
        while (i < lim && a[i] === b[i]) i++
        return i
    }
}

internal fun hasOpenMarkdownFence(text: String): Boolean {
    var openChar = '\u0000'
    var openLen = 0
    val n = text.length
    var i = 0
    while (i < n) {
        val lineStart = i
        var lineEnd = text.indexOf('\n', lineStart)
        if (lineEnd < 0) lineEnd = n
        i = lineEnd + 1
        var e = lineEnd
        if (e > lineStart && text[e - 1] == '\r') e--
        var p = lineStart
        var spaces = 0
        while (p < e && text[p] == ' ' && spaces < 3) {
            p++
            spaces++
        }
        if (p < e) {
            val ch = text[p]
            if (ch == '`' || ch == '~') {
                var run = 1
                while (p + run < e && text[p + run] == ch) run++
                if (run >= 3) {
                    val restStart = p + run
                    if (openChar == '\u0000') {
                        var hasBacktickInRest = false
                        if (ch == '`') {
                            for (k in restStart until e) {
                                if (text[k] == '`') {
                                    hasBacktickInRest = true
                                    break
                                }
                            }
                        }
                        if (!hasBacktickInRest) {
                            openChar = ch
                            openLen = run
                        }
                    } else if (ch == openChar && run >= openLen) {
                        var restBlank = true
                        for (k in restStart until e) {
                            if (!text[k].isWhitespace()) {
                                restBlank = false
                                break
                            }
                        }
                        if (restBlank) {
                            openChar = '\u0000'
                            openLen = 0
                        }
                    }
                }
            }
        }
    }
    return openChar != '\u0000'
}
