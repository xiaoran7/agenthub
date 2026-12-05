package com.agentplatform.mobile.ui

import androidx.compose.runtime.Immutable
import com.agentplatform.mobile.data.QueuedPromptDraft

internal const val MAX_PROSE_LINES_PER_CHUNK = 16

@Immutable
internal enum class UserMessageStatus {
    SENT,
    SENDING,
    QUEUED,
    FAILED,
}

@Immutable
internal data class InlineQueuedBubble(
    val draft: QueuedPromptDraft,
    val text: String,
    val status: UserMessageStatus,
    val detail: String? = null,
)

private val BLOCK_TABLE_SEPARATOR_REGEX =
    Regex("^\\|?(?:\\s*:?-{3,}:?\\s*\\|)+\\s*:?-{3,}:?\\s*\\|?$")
private val BLOCK_HEADING_PREFIX_REGEX = Regex("^#{1,4}\\s+")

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
    if (content.isBlank()) return emptyList()
    val segments = parseMarkdownSegments(content)
    val result = ArrayList<MarkdownDisplayBlock>(segments.size * 2)
    for (seg in segments) {
        if (seg.isCodeBlock) {
            result.add(MarkdownDisplayBlock.Code(seg.language, seg.text, seg.unclosed))
        } else {
            appendProseDisplayBlocks(seg.text, result)
        }
    }
    return result
}

private fun appendProseDisplayBlocks(
    text: String,
    out: MutableList<MarkdownDisplayBlock>,
) {
    val lines = text.lines()
    var idx = 0
    while (idx < lines.size) {
        val line = lines[idx]
        val trimmed = line.trim()
        if (trimmed.isEmpty()) {
            idx++
            continue
        }
        if (
            trimmed.contains('|') &&
            idx + 1 < lines.size &&
            BLOCK_TABLE_SEPARATOR_REGEX.matches(lines[idx + 1].trim())
        ) {
            val headers = splitTableCells(trimmed)
            val rows = ArrayList<List<String>>()
            idx += 2
            while (idx < lines.size && lines[idx].trim().contains('|')) {
                rows.add(splitTableCells(lines[idx].trim()))
                idx++
            }
            out.add(MarkdownDisplayBlock.Table(headers = headers, rows = rows))
            continue
        }
        if (trimmed.startsWith("#### ") || trimmed.startsWith("### ")) {
            val level = if (trimmed.startsWith("#### ")) 4 else 3
            out.add(
                MarkdownDisplayBlock.Heading(
                    level = level,
                    text = trimmed.replaceFirst(BLOCK_HEADING_PREFIX_REGEX, "").trim(),
                ),
            )
            idx++
            continue
        }
        if (trimmed.startsWith("## ") || trimmed.startsWith("# ")) {
            val level = if (trimmed.startsWith("## ")) 2 else 1
            out.add(
                MarkdownDisplayBlock.Heading(
                    level = level,
                    text = trimmed.replaceFirst(BLOCK_HEADING_PREFIX_REGEX, ""),
                ),
            )
            idx++
            continue
        }
        if (trimmed.startsWith("> ")) {
            out.add(MarkdownDisplayBlock.Quote(trimmed.removePrefix("> ").trim()))
            idx++
            continue
        }
        var continued = false
        while (idx < lines.size) {
            val firstLine = lines[idx]
            val firstTrim = firstLine.trim()
            if (isProseBreakLine(firstTrim, lines, idx)) break
            val buf = StringBuilder(firstLine)
            idx++
            var count = 1
            while (idx < lines.size && count < MAX_PROSE_LINES_PER_CHUNK) {
                val next = lines[idx]
                if (isProseBreakLine(next.trim(), lines, idx)) break
                buf.append('\n').append(next)
                idx++
                count++
            }
            out.add(MarkdownDisplayBlock.ProseChunk(buf.toString(), continuedInParagraph = continued))
            continued = true
        }
    }
}

private fun isProseBreakLine(trimmed: String, lines: List<String>, idx: Int): Boolean =
    trimmed.isEmpty() ||
        BLOCK_HEADING_PREFIX_REGEX.containsMatchIn(trimmed) ||
        trimmed.startsWith("> ") ||
        (
            trimmed.contains('|') &&
                idx + 1 < lines.size &&
                BLOCK_TABLE_SEPARATOR_REGEX.matches(lines[idx + 1].trim())
            )

/**
 * Caches parsed assistant Markdown blocks across streaming updates so unchanged
 * messages reuse existing [MarkdownDisplayBlock] instances in O(1).
 */
internal class TranscriptFlattenCache {
    private data class CachedAssistant(
        val rawText: String,
        val streaming: Boolean,
        val thinking: String?,
        val body: String,
        val thinkingLive: Boolean,
        val displayBlocks: List<MarkdownDisplayBlock>,
    )

    private val assistantCache = HashMap<String, CachedAssistant>()

    fun flatten(blocks: List<ConversationBlock>): FlattenedTranscript {
        if (blocks.isEmpty()) {
            assistantCache.clear()
            return FlattenedTranscript()
        }
        if (assistantCache.size > blocks.size * 2 + 64) {
            val activeKeys = blocks.mapTo(HashSet(blocks.size)) { it.displayKey }
            assistantCache.keys.retainAll(activeKeys)
        }
        val rows = ArrayList<TranscriptRow>(blocks.size * 2)
        val blockStarts = IntArray(blocks.size)
        for (blockIdx in blocks.indices) {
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
                                    sending = item.id.startsWith("optimistic-") || item.id.startsWith("pending:"),
                                    topSpacingDp = topGap,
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
        }
        return FlattenedTranscript(rows = rows, blockStartRowIndex = blockStarts)
    }

    private fun appendAssistantRows(
        displayKey: String,
        item: TranscriptItem,
        firstTopGap: Int,
        out: MutableList<TranscriptRow>,
    ) {
        if (isRedactedPathOnly(item.text)) return
        val cached = assistantCache[displayKey]
        val parsed =
            if (cached != null && cached.rawText == item.text && cached.streaming == item.streaming) {
                cached
            } else {
                val (thinking, body, thinkingLive) = splitThinking(item.text, item.streaming)
                val displayBlocks =
                    if (cached != null && cached.body == body) {
                        cached.displayBlocks
                    } else if (body.isBlank()) {
                        emptyList()
                    } else {
                        parseMarkdownDisplayBlocks(readableText(body))
                    }
                CachedAssistant(item.text, item.streaming, thinking, body, thinkingLive, displayBlocks).also {
                    assistantCache[displayKey] = it
                }
            }

        val hasThinking = parsed.thinking != null
        val hasBlocks = parsed.displayBlocks.isNotEmpty()
        val hasCopy = !item.streaming && parsed.body.isNotBlank()
        val hasCaret = item.streaming && parsed.body.isEmpty() && !parsed.thinkingLive
        var emittedInMessage = false

        if (hasThinking) {
            val isLast = !hasBlocks && !hasCopy && !hasCaret
            out.add(
                TranscriptRow.AssistantThinkingRow(
                    key = "$displayKey:think",
                    thought = parsed.thinking!!,
                    isGenerating = parsed.thinkingLive,
                    topSpacingDp = firstTopGap,
                    isFirstInMessage = true,
                    isLastInMessage = isLast,
                ),
            )
            emittedInMessage = true
        }
        for (i in parsed.displayBlocks.indices) {
            val block = parsed.displayBlocks[i]
            val isFirst = !emittedInMessage
            val isLastBody = i == parsed.displayBlocks.lastIndex
            val isLast = isLastBody && !hasCopy && !hasCaret
            val gap =
                when {
                    isFirst -> firstTopGap
                    block is MarkdownDisplayBlock.ProseChunk && block.continuedInParagraph -> 0
                    else -> 4
                }
            out.add(
                TranscriptRow.AssistantBlockRow(
                    key = "$displayKey:b:$i",
                    block = block,
                    selectable = !item.streaming,
                    topSpacingDp = gap,
                    isFirstInMessage = isFirst,
                    isLastInMessage = isLast,
                ),
            )
            emittedInMessage = true
        }
        if (hasCopy) {
            out.add(
                TranscriptRow.AssistantCopyRow(
                    key = "$displayKey:copy",
                    itemId = item.id,
                    copyText = parsed.body,
                    topSpacingDp = if (emittedInMessage) 2 else firstTopGap,
                    isLastInMessage = !hasCaret,
                ),
            )
            emittedInMessage = true
        }
        if (hasCaret) {
            out.add(
                TranscriptRow.AssistantCaretRow(
                    key = "$displayKey:caret",
                    topSpacingDp = if (emittedInMessage) 4 else firstTopGap,
                    isFirstInMessage = !emittedInMessage,
                    isLastInMessage = true,
                ),
            )
        }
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
    return base.rows.any { row -> row.key == pendingKey || row.key == cid }
}

internal fun appendPendingPromptsToFlattened(
    base: FlattenedTranscript,
    pendingPrompts: List<OptimisticPrompt>,
    inlineQueued: InlineQueuedBubble? = null,
): FlattenedTranscript {
    val queuedToAppend =
        inlineQueued?.takeIf { !isQueuedBubbleAlreadyRendered(base, pendingPrompts, it) }
    if (pendingPrompts.isEmpty() && queuedToAppend == null) return base
    val extra = pendingPrompts.size + if (queuedToAppend != null) 1 else 0
    val rows = ArrayList<TranscriptRow>(base.rows.size + extra)
    rows.addAll(base.rows)
    val starts = IntArray(base.blockStartRowIndex.size + pendingPrompts.size)
    base.blockStartRowIndex.copyInto(starts)
    for (i in pendingPrompts.indices) {
        val prompt = pendingPrompts[i]
        starts[base.blockStartRowIndex.size + i] = rows.size
        rows.add(
            TranscriptRow.UserRow(
                key = prompt.id,
                text = prompt.text,
                sending = true,
                topSpacingDp = if (rows.isEmpty()) 0 else 12,
                status = UserMessageStatus.SENDING,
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
            ),
        )
    }
    return FlattenedTranscript(rows = rows, blockStartRowIndex = starts)
}
