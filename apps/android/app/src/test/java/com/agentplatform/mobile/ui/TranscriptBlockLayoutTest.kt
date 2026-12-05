package com.agentplatform.mobile.ui

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test

class TranscriptBlockLayoutTest {
    @Test
    fun `long consecutive prose lines split into deterministic 16-line chunks`() {
        val text = (1..40).joinToString("\n") { "Line $it content" }
        val blocks = parseMarkdownDisplayBlocks(text)
        assertEquals(3, blocks.size)
        val c0 = blocks[0] as MarkdownDisplayBlock.ProseChunk
        val c1 = blocks[1] as MarkdownDisplayBlock.ProseChunk
        val c2 = blocks[2] as MarkdownDisplayBlock.ProseChunk
        assertFalse(c0.continuedInParagraph)
        assertTrue(c1.continuedInParagraph)
        assertTrue(c2.continuedInParagraph)
        assertEquals(16, c0.text.lines().size)
        assertEquals(16, c1.text.lines().size)
        assertEquals(8, c2.text.lines().size)
    }

    @Test
    fun `flattening preserves prefix keys and layout across streaming growth and completion`() {
        val cache = TranscriptFlattenCache()
        val prefix = (1..12).joinToString("\n\n") { "Paragraph $it" }
        val user = ConversationBlock.Single(TranscriptItem("u1", TranscriptKind.USER, text = "Hello"))

        val stream1 =
            cache.flatten(
                listOf(
                    user,
                    ConversationBlock.Single(
                        TranscriptItem("a1", TranscriptKind.ASSISTANT, text = "$prefix\n\nTail one", streaming = true),
                    ),
                ),
            )
        val stream2 =
            cache.flatten(
                listOf(
                    user,
                    ConversationBlock.Single(
                        TranscriptItem(
                            "a1",
                            TranscriptKind.ASSISTANT,
                            text = "$prefix\n\nTail one\n\nTail two",
                            streaming = true,
                        ),
                    ),
                ),
            )
        val finished =
            cache.flatten(
                listOf(
                    user,
                    ConversationBlock.Single(
                        TranscriptItem(
                            "a1",
                            TranscriptKind.ASSISTANT,
                            text = "$prefix\n\nFinal tail",
                            streaming = false,
                        ),
                    ),
                ),
            )

        // User + first 12 paragraphs keep identical keys, spacing, and block values.
        for (idx in 0..12) {
            assertEquals(stream1.rows[idx].key, stream2.rows[idx].key)
            assertEquals(stream1.rows[idx].key, finished.rows[idx].key)
            assertEquals(stream1.rows[idx].topSpacingDp, finished.rows[idx].topSpacingDp)
        }
        // SelectionContainer is omitted while actively streaming, enabled upon completion.
        assertFalse((stream2.rows[1] as TranscriptRow.AssistantBlockRow).selectable)
        assertFalse((stream2.rows.last() as TranscriptRow.AssistantBlockRow).selectable)
        // Completion appends copy action only after all body blocks, and enables selection on all blocks.
        assertTrue(finished.rows.last() is TranscriptRow.AssistantCopyRow)
        assertTrue((finished.rows[1] as TranscriptRow.AssistantBlockRow).selectable)
        assertTrue((finished.rows[finished.rows.lastIndex - 1] as TranscriptRow.AssistantBlockRow).selectable)
    }

    @Test
    fun `blockStartRowIndex maps find matches accurately past multi-row assistant messages`() {
        val cache = TranscriptFlattenCache()
        val blocks =
            listOf(
                ConversationBlock.Single(TranscriptItem("u1", TranscriptKind.USER, text = "first")),
                ConversationBlock.Single(
                    TranscriptItem("a1", TranscriptKind.ASSISTANT, text = "Para 1\n\nPara 2\n\nPara 3", streaming = false),
                ),
                ConversationBlock.Single(TranscriptItem("u2", TranscriptKind.USER, text = "needle target")),
            )
        val flattened = cache.flatten(blocks)
        val matches = findMatchingBlockIndices(blocks, "needle")
        assertEquals(listOf(2), matches)
        val targetRowIdx = flattened.rowIndexForBlock(matches[0])
        val targetRow = flattened.rows[targetRowIdx] as TranscriptRow.UserRow
        assertEquals("needle target", targetRow.text)
    }

    @Test
    fun `cache reuses parsed display blocks for unchanged messages`() {
        val cache = TranscriptFlattenCache()
        val firstMsg = ConversationBlock.Single(TranscriptItem("a1", TranscriptKind.ASSISTANT, text = "Stable **bold**"))
        val secondGrowing = ConversationBlock.Single(TranscriptItem("a2", TranscriptKind.ASSISTANT, text = "Part 1", streaming = true))
        val f1 = cache.flatten(listOf(firstMsg, secondGrowing))
        val f2 =
            cache.flatten(
                listOf(
                    firstMsg,
                    ConversationBlock.Single(TranscriptItem("a2", TranscriptKind.ASSISTANT, text = "Part 1 and 2", streaming = true)),
                ),
            )
        val b1 = (f1.rows[0] as TranscriptRow.AssistantBlockRow).block
        val b2 = (f2.rows[0] as TranscriptRow.AssistantBlockRow).block
        assertSame(b1, b2)
    }
}
