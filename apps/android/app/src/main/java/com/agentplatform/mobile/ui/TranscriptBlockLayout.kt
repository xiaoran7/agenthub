package com.agentplatform.mobile.ui

import androidx.compose.runtime.Immutable
import com.agentplatform.mobile.data.MessageImageData
import com.agentplatform.mobile.data.QueuedPromptDraft

internal const val MAX_PROSE_LINES_PER_CHUNK = 16

@Immutable
internal enum class UserMessageStatus { SENT, SENDING, QUEUED, FAILED }

@Immutable
internal data class InlineQueuedBubble(
    val draft: QueuedPromptDraft,
    val text: String,
    val status: UserMessageStatus,
    val detail: String? = null,
    val images: List<MessageImageData> = emptyList(),
)

/**
 * Immutable display block derived deterministically from Markdown content.
 *
 * Output is strictly independent of `streaming`, guaranteeing stable keys,
 * indices, and heights across streaming deltas and completion transitions.
 */
@Immutable
internal sealed interface MarkdownDisplayBlock {
    @Immutable
    data class Heading(val level: Int, val text: String) : MarkdownDisplayBlock

    @Immutable
    data class Quote(val text: String) : MarkdownDisplayBlock

    @Immutable
    data class Table(val headers: List<String>, val rows: List<List<String>>) : MarkdownDisplayBlock

    @Immutable
    data class Code(val language: String, val code: String, val unclosed: Boolean) : MarkdownDisplayBlock

    @Immutable
    data class MathBlock(val latex: String) : MarkdownDisplayBlock

    @Immutable
    data class ProseChunk(
        val text: String,
        val continuedInParagraph: Boolean = false,
    ) : MarkdownDisplayBlock
}

@Immutable
internal sealed interface TranscriptRow {
    val key: String
    val contentType: String
    val topSpacingDp: Int

    @Immutable
    data class UserRow(
        override val key: String,
        val text: String,
        val sending: Boolean,
        override val topSpacingDp: Int,
        val status: UserMessageStatus = if (sending) UserMessageStatus.SENDING else UserMessageStatus.SENT,
        val statusDetail: String? = null,
        val queuedItem: QueuedPromptDraft? = null,
        val images: List<MessageImageData> = emptyList(),
    ) : TranscriptRow {
        override val contentType: String get() = "USER"
    }

    @Immutable
    data class SystemRow(
        override val key: String,
        val item: TranscriptItem,
        override val topSpacingDp: Int,
    ) : TranscriptRow {
        override val contentType: String get() = "SYSTEM"
    }

    @Immutable
    data class ActivityRow(
        override val key: String,
        val blockKey: String,
        val items: List<TranscriptItem>,
        override val topSpacingDp: Int,
    ) : TranscriptRow {
        override val contentType: String get() = "ACTIVITY"
    }

    @Immutable
    data class AssistantThinkingRow(
        override val key: String,
        val thought: String,
        val isGenerating: Boolean,
        override val topSpacingDp: Int,
        val isFirstInMessage: Boolean,
        val isLastInMessage: Boolean,
    ) : TranscriptRow {
        override val contentType: String get() = "ASSISTANT_THINKING"
    }

    @Immutable
    data class AssistantImagesRow(
        override val key: String,
        val images: List<MessageImageData>,
        override val topSpacingDp: Int,
        val isFirstInMessage: Boolean,
        val isLastInMessage: Boolean,
    ) : TranscriptRow {
        override val contentType: String get() = "ASSISTANT_IMAGES"
    }

    @Immutable
    data class AssistantBlockRow(
        override val key: String,
        val block: MarkdownDisplayBlock,
        val selectable: Boolean,
        override val topSpacingDp: Int,
        val isFirstInMessage: Boolean,
        val isLastInMessage: Boolean,
    ) : TranscriptRow {
        override val contentType: String
            get() = when (block) {
                is MarkdownDisplayBlock.ProseChunk -> "ASSISTANT_PROSE"
                is MarkdownDisplayBlock.Heading -> "ASSISTANT_HEADING"
                is MarkdownDisplayBlock.Quote -> "ASSISTANT_QUOTE"
                is MarkdownDisplayBlock.Table -> "ASSISTANT_TABLE"
                is MarkdownDisplayBlock.Code -> "ASSISTANT_CODE"
                is MarkdownDisplayBlock.MathBlock -> "ASSISTANT_MATH"
            }
    }

    @Immutable
    data class AssistantCopyRow(
        override val key: String,
        val itemId: String,
        val copyText: String,
        override val topSpacingDp: Int,
        val isLastInMessage: Boolean,
    ) : TranscriptRow {
        override val contentType: String get() = "ASSISTANT_COPY"
    }

    @Immutable
    data class AssistantCaretRow(
        override val key: String,
        override val topSpacingDp: Int,
        val isFirstInMessage: Boolean,
        val isLastInMessage: Boolean,
    ) : TranscriptRow {
        override val contentType: String get() = "ASSISTANT_CARET"
    }
}

@Immutable
internal data class FlattenedTranscript(
    val rows: List<TranscriptRow> = emptyList(),
    val blockStartRowIndex: IntArray = IntArray(0),
) {
    fun rowIndexForBlock(blockIndex: Int): Int =
        blockStartRowIndex.getOrElse(blockIndex) { blockIndex.coerceAtMost((rows.size - 1).coerceAtLeast(0)) }
}

internal fun parseMarkdownDisplayBlocks(content: String): List<MarkdownDisplayBlock> {
    val cleaned = stripStandaloneHtmlComments(content)
    if (cleaned.isBlank()) return emptyList()
    val segments = parseMarkdownSegments(cleaned)
    val result = ArrayList<MarkdownDisplayBlock>(segments.size * 2)
    for (i in segments.indices) {
        val seg = segments[i]
        if (seg.isCodeBlock) {
            result.add(MarkdownDisplayBlock.Code(seg.language, seg.text, seg.unclosed))
        } else {
            appendProseDisplayBlocks(seg.text, result)
        }
    }
    return result
}

/**
 * Zero-regex single-pass offset scanner matching `text.lines()` + heading/quote/table/prose rules
 * without allocating a full `List<String>` of lines or invoking `Regex` per line.
 */
private inline fun isFastWs(c: Char): Boolean =
    if (c <= ' ') (c == ' ' || c == '\t' || c == '\n' || c == '\r' || c == '\u000B' || c == '\u000C' || c >= '\u001C')
    else if (c < '\u1680' || c > '\u3000') false
    else (c == '\u3000' || c == '\u1680' || c in '\u2000'..'\u200A' || c == '\u2028' || c == '\u2029' || c == '\u205F')

private fun appendProseDisplayBlocks(
    text: String,
    out: MutableList<MarkdownDisplayBlock>,
) {
    val n = text.length
    var cap = 16
    var starts = IntArray(cap)
    var ends = IntArray(cap)
    var trimStarts = IntArray(cap)
    var trimEnds = IntArray(cap)
    var lineCount = 0

    var pos = 0
    while (pos <= n) {
        val lineStart = pos
        var p = pos
        while (p < n) {
            val ch = text[p]
            if (ch == '\n' || ch == '\r') break
            p++
        }
        val lineEnd = p
        if (p < n) {
            pos = if (text[p] == '\r' && p + 1 < n && text[p + 1] == '\n') p + 2 else p + 1
        } else {
            pos = n + 1
        }
        var ts = lineStart
        while (ts < lineEnd && isFastWs(text[ts])) ts++
        var te = lineEnd
        while (te > ts && isFastWs(text[te - 1])) te--
        if (lineCount == cap) {
            cap *= 2
            starts = starts.copyOf(cap)
            ends = ends.copyOf(cap)
            trimStarts = trimStarts.copyOf(cap)
            trimEnds = trimEnds.copyOf(cap)
        }
        starts[lineCount] = lineStart
        ends[lineCount] = lineEnd
        trimStarts[lineCount] = ts
        trimEnds[lineCount] = te
        lineCount++
    }

    var idx = 0
    while (idx < lineCount) {
        val ts = trimStarts[idx]
        val te = trimEnds[idx]
        if (ts == te) {
            idx++
            continue
        }
        if (
            containsCharInRange(text, ts, te, '|') &&
            idx + 1 < lineCount &&
            isTableSeparatorRange(text, trimStarts[idx + 1], trimEnds[idx + 1])
        ) {
            val headers = splitTableCellsRange(text, ts, te)
            val rows = ArrayList<List<String>>(4)
            idx += 2
            while (idx < lineCount && containsCharInRange(text, trimStarts[idx], trimEnds[idx], '|')) {
                rows.add(splitTableCellsRange(text, trimStarts[idx], trimEnds[idx]))
                idx++
            }
            out.add(MarkdownDisplayBlock.Table(headers = headers, rows = rows))
            continue
        }
        val heading = headingInfoAt(text, ts, te)
        if (heading > 0) {
            val level = heading ushr 24
            val contentStart = heading and 0x00ff_ffff
            val headingText =
                if (level >= 3) text.substring(contentStart, te).trim()
                else text.substring(contentStart, te)
            out.add(MarkdownDisplayBlock.Heading(level = level, text = headingText))
            idx++
            continue
        }
        if (te - ts >= 2 && text[ts] == '>' && text[ts + 1] == ' ') {
            var qs = ts + 2
            while (qs < te && isFastWs(text[qs])) qs++
            out.add(MarkdownDisplayBlock.Quote(text.substring(qs, te)))
            idx++
            continue
        }
        val mathBlockEnd = parseMathDisplayBlockAt(text, idx, lineCount, trimStarts, trimEnds, out)
        if (mathBlockEnd > idx) {
            idx = mathBlockEnd
            continue
        }
        var continued = false
        while (idx < lineCount) {
            if (isProseBreakAt(text, idx, lineCount, trimStarts, trimEnds)) break
            val chunkStart = starts[idx]
            var chunkEnd = ends[idx]
            var hasCr = false
            idx++
            var count = 1
            while (idx < lineCount && count < MAX_PROSE_LINES_PER_CHUNK) {
                if (isProseBreakAt(text, idx, lineCount, trimStarts, trimEnds)) break
                if (starts[idx] - chunkEnd > 1) hasCr = true
                chunkEnd = ends[idx]
                idx++
                count++
            }
            val chunkText =
                if (!hasCr) {
                    text.substring(chunkStart, chunkEnd)
                } else {
                    val sb = StringBuilder(chunkEnd - chunkStart)
                    val firstIdx = idx - count
                    for (k in firstIdx until idx) {
                        if (k > firstIdx) sb.append('\n')
                        sb.append(text, starts[k], ends[k])
                    }
                    sb.toString()
                }
            out.add(MarkdownDisplayBlock.ProseChunk(chunkText, continuedInParagraph = continued))
            continued = true
        }
    }
}

private fun containsCharInRange(text: String, start: Int, end: Int, target: Char): Boolean {
    for (i in start until end) if (text[i] == target) return true
    return false
}

/**
 * Matches `^#{1,4}\s+` on `[ts, te)`. Returns `0` on mismatch, else `(level shl 24) or contentStart`.
 */
private fun headingInfoAt(text: String, ts: Int, te: Int): Int {
    if (ts >= te || text[ts] != '#') return 0
    var p = ts
    while (p < te && text[p] == '#' && p - ts < 5) p++
    val level = p - ts
    if (level !in 1..4 || p >= te || !isFastWs(text[p])) return 0
    while (p < te && isFastWs(text[p])) p++
    return (level shl 24) or p
}

/**
 * Zero-regex matcher equivalent to `^\|?(?:\s*:?-{3,}:?\s*\|)+\s*:?-{3,}:?\s*\|?$`.
 */
internal fun isTableSeparatorRange(text: String, ts: Int, te: Int): Boolean {
    if (te - ts < 7) return false
    var p = ts
    if (text[p] == '|') p++
    var cols = 0
    while (p < te) {
        while (p < te && isFastWs(text[p])) p++
        if (p == te) return cols >= 2 && text[te - 1] == '|'
        if (text[p] == ':') p++
        var dashes = 0
        while (p < te && text[p] == '-') {
            dashes++
            p++
        }
        if (dashes < 3) return false
        if (p < te && text[p] == ':') p++
        while (p < te && isFastWs(text[p])) p++
        cols++
        if (p == te) return cols >= 2
        if (text[p] != '|') return false
        p++
    }
    return cols >= 2
}

private fun isProseBreakAt(
    text: String,
    idx: Int,
    lineCount: Int,
    trimStarts: IntArray,
    trimEnds: IntArray,
): Boolean {
    val ts = trimStarts[idx]
    val te = trimEnds[idx]
    if (ts == te) return true
    if (text[ts] == '#' && headingInfoAt(text, ts, te) > 0) return true
    if (te - ts >= 2 && text[ts] == '>' && text[ts + 1] == ' ') return true
    if (isMathFenceStart(text, ts, te)) return true
    if (
        containsCharInRange(text, ts, te, '|') &&
        idx + 1 < lineCount &&
        isTableSeparatorRange(text, trimStarts[idx + 1], trimEnds[idx + 1])
    ) {
        return true
    }
    return false
}

/**
 * Prefix-reusing flatten cache: unchanged leading [ConversationBlock] items reuse
 * their previously built [TranscriptRow] slice in O(1), and streaming tail deltas
 * incrementally extend prose/code blocks when possible.
 */
internal class TranscriptFlattenCache {
    private data class CachedAssistant(
        val rawText: String,
        val streaming: Boolean,
        val images: List<MessageImageData>,
        val thinking: String?,
        val body: String,
        val thinkingLive: Boolean,
        val displayBlocks: List<MarkdownDisplayBlock>,
        val rows: List<TranscriptRow>,
    )

    private val assistantCache = HashMap<String, CachedAssistant>()
    private var prevBlocks: List<ConversationBlock> = emptyList()
    private var prevFlattened: FlattenedTranscript = FlattenedTranscript()
    private var prevBlockRowEnds: IntArray = IntArray(0)

    fun flatten(blocks: List<ConversationBlock>): FlattenedTranscript {
        if (blocks.isEmpty()) {
            assistantCache.clear()
            prevBlocks = emptyList()
            prevFlattened = FlattenedTranscript()
            prevBlockRowEnds = IntArray(0)
            return FlattenedTranscript()
        }
        if (blocks === prevBlocks) return prevFlattened
        if (assistantCache.size > blocks.size * 2 + 64) {
            val activeKeys = blocks.mapTo(HashSet(blocks.size)) { it.displayKey }
            assistantCache.keys.retainAll(activeKeys)
        }

        // Prefix reuse by reference identity (`===`) — O(1) per unchanged block
        val minSize = minOf(prevBlocks.size, blocks.size)
        var prefixLen = 0
        while (prefixLen < minSize && prevBlocks[prefixLen] === blocks[prefixLen]) prefixLen++
        if (prefixLen == prevBlocks.size && prefixLen == blocks.size) { prevBlocks = blocks; return prevFlattened }
        if (prefixLen > 0 && prevBlocks.size != blocks.size) {
            val edge = blocks[prefixLen - 1] as? ConversationBlock.Single
            if (edge?.item?.kind == TranscriptKind.USER && edge.item.id.startsWith("pending:")) prefixLen--
        }

        val prefixRowCount = if (prefixLen > 0) prevBlockRowEnds[prefixLen - 1] else 0

        // Ultra-fast streaming tail overwrite: only the final assistant block changed and its row count stays 1
        if (
            prefixLen == blocks.size - 1 &&
            blocks.size == prevBlocks.size &&
            prevFlattened.rows.size == prefixRowCount + 1
        ) {
            val tailBlock = blocks[prefixLen]
            if (tailBlock is ConversationBlock.Single && tailBlock.item.kind == TranscriptKind.ASSISTANT) {
                val tailRows = ArrayList<TranscriptRow>(4)
                val topGap = if (prefixRowCount == 0) 0 else 12
                appendAssistantRows(tailBlock.displayKey, tailBlock.item, topGap, tailRows)
                if (tailRows.size == 1) {
                    val copied = ArrayList(prevFlattened.rows)
                    copied[prefixRowCount] = tailRows[0]
                    val result = FlattenedTranscript(rows = copied, blockStartRowIndex = prevFlattened.blockStartRowIndex)
                    prevBlocks = blocks
                    prevFlattened = result
                    return result
                }
            }
        }

        val rows = ArrayList<TranscriptRow>(prefixRowCount + (blocks.size - prefixLen) * 2 + 4)
        val blockStarts = IntArray(blocks.size)
        val blockEnds = IntArray(blocks.size)

        if (prefixLen > 0) {
            if (prefixRowCount > 0) {
                val prevRows = prevFlattened.rows
                for (rIdx in 0 until prefixRowCount) rows.add(prevRows[rIdx])
            }
            prevFlattened.blockStartRowIndex.copyInto(blockStarts, 0, 0, prefixLen)
            prevBlockRowEnds.copyInto(blockEnds, 0, 0, prefixLen)
        }

        for (blockIdx in prefixLen until blocks.size) {
            blockStarts[blockIdx] = rows.size
            val topGap = if (rows.isEmpty()) 0 else 12
            when (val block = blocks[blockIdx]) {
                is ConversationBlock.Activity -> {
                    rows.add(
                        TranscriptRow.ActivityRow(
                            key = block.displayKey,
                            blockKey = block.displayKey,
                            items = block.items,
                            topSpacingDp = topGap,
                        ),
                    )
                }
                is ConversationBlock.Single -> {
                    val item = block.item
                    when (item.kind) {
                        TranscriptKind.USER -> {
                            rows.add(
                                TranscriptRow.UserRow(
                                    key = block.displayKey,
                                    text = item.text,
                                    sending = item.id.startsWith("optimistic-") || (item.id.startsWith("pending:") && blockIdx == blocks.lastIndex),
                                    topSpacingDp = topGap,
                                    images = item.images,
                                ),
                            )
                        }
                        TranscriptKind.SYSTEM -> {
                            rows.add(
                                TranscriptRow.SystemRow(
                                    key = block.displayKey,
                                    item = item,
                                    topSpacingDp = topGap,
                                ),
                            )
                        }
                        TranscriptKind.TOOL -> Unit
                        TranscriptKind.ASSISTANT -> {
                            appendAssistantRows(block.displayKey, item, topGap, rows)
                        }
                    }
                }
            }
            blockEnds[blockIdx] = rows.size
        }
        val result = FlattenedTranscript(rows = rows, blockStartRowIndex = blockStarts)
        prevBlocks = blocks
        prevFlattened = result
        prevBlockRowEnds = blockEnds
        return result
    }

    private fun appendAssistantRows(
        displayKey: String,
        item: TranscriptItem,
        firstTopGap: Int,
        out: MutableList<TranscriptRow>,
    ) {
        if (isRedactedPathOnly(item.text) && item.images.isEmpty()) return
        val cached = assistantCache[displayKey]
        if (
            cached != null &&
            cached.rawText == item.text &&
            cached.streaming == item.streaming &&
            cached.images == item.images &&
            cached.rows.isNotEmpty() &&
            cached.rows[0].topSpacingDp == firstTopGap
        ) {
            out.addAll(cached.rows)
            return
        }

        val parsed =
            if (cached != null && cached.rawText == item.text && cached.streaming == item.streaming && cached.images == item.images) {
                cached
            } else {
                val isKnownDirectAppend =
                    cached != null && item.fastAppendedFrom === cached.rawText
                val fastNoThinkAppend =
                    cached != null &&
                        cached.thinking == null &&
                        !cached.thinkingLive &&
                        (
                            (isKnownDirectAppend && (item.fastNoAngle || item.text.indexOf('<', cached.rawText.length) < 0)) ||
                                (
                                    item.text.length > cached.rawText.length &&
                                        item.text.startsWith(cached.rawText) &&
                                        (item.fastNoAngle || item.text.indexOf('<', cached.rawText.length) < 0)
                                    )
                            )
                val thinking: String?
                val body: String
                val thinkingLive: Boolean
                if (fastNoThinkAppend) {
                    thinking = null; body = item.text; thinkingLive = false
                } else {
                    val split = splitThinking(item.text, item.streaming)
                    thinking = split.first; body = split.second; thinkingLive = split.third
                }
                val knownBodyPrefix =
                    fastNoThinkAppend && cached != null && cached.body === cached.rawText && body === item.text
                val displayBlocks =
                    if (cached != null && !knownBodyPrefix && cached.body == body) {
                        cached.displayBlocks
                    } else if (body.isEmpty() || (!knownBodyPrefix && body.isBlank())) {
                        emptyList()
                    } else {
                        parseMarkdownDisplayBlocksIncremental(cached?.body, cached?.displayBlocks, body, knownBodyPrefix)
                    }
                val builtRows = buildAssistantRowsList(displayKey, item, firstTopGap, thinking, body, thinkingLive, displayBlocks)
                CachedAssistant(item.text, item.streaming, item.images, thinking, body, thinkingLive, displayBlocks, builtRows).also {
                    assistantCache[displayKey] = it
                }
            }
        if (parsed.rows.isNotEmpty() && parsed.rows[0].topSpacingDp == firstTopGap) {
            out.addAll(parsed.rows)
        } else {
            val rebuilt = buildAssistantRowsList(displayKey, item, firstTopGap, parsed.thinking, parsed.body, parsed.thinkingLive, parsed.displayBlocks)
            assistantCache[displayKey] = parsed.copy(rows = rebuilt)
            out.addAll(rebuilt)
        }
    }

    /**
     * When a streaming assistant message appends text at the tail without crossing
     * fence/table/heading/blank-line boundaries, updates only the last [MarkdownDisplayBlock]
     * in O(1) instead of reparsing the entire message.
     */
    private fun parseMarkdownDisplayBlocksIncremental(
        prevBody: String?,
        prevBlocks: List<MarkdownDisplayBlock>?,
        nextBody: String,
        knownPrefixAppend: Boolean = false,
    ): List<MarkdownDisplayBlock> {
        if (
            prevBody != null &&
            prevBlocks != null &&
            prevBlocks.isNotEmpty() &&
            nextBody.length > prevBody.length &&
            (knownPrefixAppend || nextBody.startsWith(prevBody))
        ) {
            val prevLen = prevBody.length
            val nextLen = nextBody.length
            var safeInlineAppend = true
            // Any `<`, trailing `-`, or `>` on the open trailing line (or in the delta) may
            // complete/extend a standalone `<!-- ... -->` sentinel comment across token chunks.
            if (prevLen > 0) {
                val prevLineStart = prevBody.lastIndexOf('\n') + 1
                if (prevBody.indexOf('<', prevLineStart) >= 0 || prevBody[prevLen - 1] == '-' || prevBody[prevLen - 1] == '>') {
                    safeInlineAppend = false
                }
            }
            var i = prevLen
            while (safeInlineAppend && i < nextLen) {
                val c = nextBody[i]
                if (c == '\n' || c == '\r' || c == '|' || c == '<' || c == '>') {
                    safeInlineAppend = false
                    break
                }
                if (c == '[' && i + 21 <= nextLen && nextBody.regionMatches(i, "[local_path_redacted]", 0, 21)) {
                    safeInlineAppend = false; break
                }
                if (c == '`' && i + 2 < nextLen && nextBody[i + 1] == '`' && nextBody[i + 2] == '`') {
                    safeInlineAppend = false; break
                }
                if (c == '~' && i + 2 < nextLen && nextBody[i + 1] == '~' && nextBody[i + 2] == '~') {
                    safeInlineAppend = false; break
                }
                i++
            }
            if (safeInlineAppend && prevLen > 0) {
                val prevLast = prevBody[prevLen - 1]
                val nextFirst = nextBody[prevLen]
                if ((prevLast == '`' && nextFirst == '`') || (prevLast == '~' && nextFirst == '~')) {
                    safeInlineAppend = false
                }
            }
            if (safeInlineAppend) {
                val last = prevBlocks[prevBlocks.lastIndex]
                if (last is MarkdownDisplayBlock.ProseChunk && (prevLen == 0 || (prevBody[prevLen - 1] != '\n' && prevBody[prevLen - 1] != '\r'))) {
                    if (prevBlocks.size == 1 && last.text === prevBody) {
                        return listOf(last.copy(text = nextBody))
                    }
                    val out = ArrayList<MarkdownDisplayBlock>(prevBlocks.size)
                    for (k in 0 until prevBlocks.lastIndex) out.add(prevBlocks[k])
                    out.add(last.copy(text = last.text + nextBody.substring(prevLen)))
                    return out
                }
                if (last is MarkdownDisplayBlock.Code && last.unclosed) {
                    val out = ArrayList<MarkdownDisplayBlock>(prevBlocks.size)
                    for (k in 0 until prevBlocks.lastIndex) out.add(prevBlocks[k])
                    out.add(last.copy(code = last.code + nextBody.substring(prevLen)))
                    return out
                }
            }
        }
        return parseMarkdownDisplayBlocks(readableText(nextBody))
    }

    private fun buildAssistantRowsList(
        displayKey: String,
        item: TranscriptItem,
        firstTopGap: Int,
        thinking: String?,
        body: String,
        thinkingLive: Boolean,
        displayBlocks: List<MarkdownDisplayBlock>,
    ): List<TranscriptRow> {
        val out = ArrayList<TranscriptRow>(displayBlocks.size + 4)
        val hasThinking = thinking != null
        val hasImages = item.images.isNotEmpty()
        val hasBlocks = displayBlocks.isNotEmpty()
        val copyClean = if (!item.streaming) stripStandaloneHtmlComments(body) else body
        val hasCopy = !item.streaming && copyClean.isNotBlank()
        val hasCaret = item.streaming && body.isEmpty() && !hasImages && !thinkingLive
        var emittedInMessage = false

        if (hasThinking) {
            val isLast = !hasImages && !hasBlocks && !hasCopy && !hasCaret
            out.add(TranscriptRow.AssistantThinkingRow("$displayKey:think", thinking!!, thinkingLive, firstTopGap, true, isLast))
            emittedInMessage = true
        }
        if (hasImages) {
            val isFirst = !emittedInMessage
            val isLast = !hasBlocks && !hasCopy && !hasCaret
            out.add(TranscriptRow.AssistantImagesRow("$displayKey:imgs", item.images, if (isFirst) firstTopGap else 6, isFirst, isLast))
            emittedInMessage = true
        }
        for (i in displayBlocks.indices) {
            val block = displayBlocks[i]
            val isFirst = !emittedInMessage
            val isLast = i == displayBlocks.lastIndex && !hasCopy && !hasCaret
            val gap = when {
                isFirst -> firstTopGap
                block is MarkdownDisplayBlock.ProseChunk && block.continuedInParagraph -> 0
                else -> 4
            }
            out.add(TranscriptRow.AssistantBlockRow("$displayKey:b:$i", block, !item.streaming, gap, isFirst, isLast))
            emittedInMessage = true
        }
        if (hasCopy) {
            out.add(TranscriptRow.AssistantCopyRow("$displayKey:copy", item.id, copyClean, if (emittedInMessage) 2 else firstTopGap, !hasCaret))
            emittedInMessage = true
        }
        if (hasCaret) {
            out.add(TranscriptRow.AssistantCaretRow("$displayKey:caret", if (emittedInMessage) 4 else firstTopGap, !emittedInMessage, true))
        }
        return out
    }
}

internal fun isQueuedBubbleAlreadyRendered(
    base: FlattenedTranscript,
    pendingPrompts: List<OptimisticPrompt>,
    queuedBubble: InlineQueuedBubble,
): Boolean {
    val cid = queuedBubble.draft.clientCmdId
    if (cid.isBlank()) return false
    if (pendingPrompts.any { it.clientCmdId == cid }) return true
    val pendingKey = "pending:$cid"
    val itemPendingKey = "item:pending:$cid"
    val itemCidKey = "item:$cid"
    if (base.rows.any { row ->
            row.key == pendingKey || row.key == itemPendingKey || row.key == cid || row.key == itemCidKey
        }
    ) {
        return true
    }
    if (queuedBubble.status == UserMessageStatus.SENDING) {
        val lastUser = base.rows.lastOrNull { it is TranscriptRow.UserRow } as? TranscriptRow.UserRow
        val expectedText = queuedBubble.draft.text.trim()
        if (lastUser != null && lastUser.sending && expectedText.isNotEmpty() && lastUser.text.trim() == expectedText) {
            return true
        }
    }
    return false
}

internal fun appendPendingPromptsToFlattened(
    base: FlattenedTranscript,
    pendingPrompts: List<OptimisticPrompt>,
    inlineQueued: InlineQueuedBubble? = null,
    promptsAccepted: Boolean = false,
): FlattenedTranscript {
    val queuedToAppend = inlineQueued?.takeIf { !isQueuedBubbleAlreadyRendered(base, pendingPrompts, it) }
    if (pendingPrompts.isEmpty() && queuedToAppend == null) return base
    val rows = ArrayList<TranscriptRow>(base.rows.size + pendingPrompts.size + if (queuedToAppend != null) 1 else 0)
    rows.addAll(base.rows)
    val starts = IntArray(base.blockStartRowIndex.size + pendingPrompts.size)
    base.blockStartRowIndex.copyInto(starts)
    val rowStatus = if (promptsAccepted) UserMessageStatus.SENT else UserMessageStatus.SENDING
    for (i in pendingPrompts.indices) {
        val prompt = pendingPrompts[i]
        starts[base.blockStartRowIndex.size + i] = rows.size
        rows.add(
            TranscriptRow.UserRow(
                key = prompt.id,
                text = prompt.text,
                sending = !promptsAccepted,
                topSpacingDp = if (rows.isEmpty()) 0 else 12,
                status = rowStatus,
                images = prompt.images,
            ),
        )
    }
    if (queuedToAppend != null) {
        rows.add(
            TranscriptRow.UserRow(
                key = "queued-${queuedToAppend.draft.clientCmdId}",
                text = queuedToAppend.text,
                sending = queuedToAppend.status == UserMessageStatus.SENDING,
                topSpacingDp = if (rows.isEmpty()) 0 else 12,
                status = queuedToAppend.status,
                statusDetail = queuedToAppend.detail,
                queuedItem = queuedToAppend.draft,
                images = queuedToAppend.images,
            ),
        )
    }
    return FlattenedTranscript(rows = rows, blockStartRowIndex = starts)
}
