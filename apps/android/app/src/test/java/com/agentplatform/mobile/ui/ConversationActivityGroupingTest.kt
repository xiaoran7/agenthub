package com.agentplatform.mobile.ui

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ConversationActivityGroupingTest {
    @Test
    fun alternatingActivitiesStayInOrderAndHistorySummaryJoinsBeforeItsReply() {
        val items =
            listOf(
                TranscriptItem("thought-first", TranscriptKind.ASSISTANT, "<think>Plan</think>"),
                TranscriptItem("tool-first", TranscriptKind.TOOL, command = "rg first"),
                TranscriptItem("thought-next", TranscriptKind.ASSISTANT, "<thinking>Check</thinking>"),
                TranscriptItem("tool-next", TranscriptKind.TOOL, output = "matches"),
                TranscriptItem("history", TranscriptKind.ASSISTANT, "<think>Verify</think>\n\nDone", history = true),
                TranscriptItem("user", TranscriptKind.USER, "Continue"),
            )

        val blocks = groupTranscript(items)
        assertEquals(3, blocks.size)
        val activity = blocks[0] as ConversationBlock.Activity
        assertEquals(items.take(5).map { it.id }, activity.items.map { it.id })
        assertEquals(listOf("Plan", "Check", "Verify"), activity.items.filter { it.kind == TranscriptKind.ASSISTANT }.map { it.text })
        assertEquals("matches", activity.items[3].output)
        assertEquals("Done", (blocks[1] as ConversationBlock.Single).item.text)
        assertEquals(items.last(), (blocks[2] as ConversationBlock.Single).item)
        assertEquals(blocks.size, blocks.map { it.displayKey }.distinct().size)
        assertEquals(listOf(0), findMatchingBlockIndices(blocks, "matches"))
    }

    @Test
    fun liveReasoningUpdatesKeepActivityKeyAndHiddenToolsLeaveSummariesSearchable() {
        val tool = TranscriptItem("tool", TranscriptKind.TOOL, output = "hidden output", state = ToolState.RUNNING)
        val live = TranscriptItem("thought", TranscriptKind.ASSISTANT, "<think>Working", streaming = true)
        val done = live.copy(text = "<think>Working complete</think>", streaming = false)
        val firstBlocks = groupTranscript(listOf(tool, live))
        val updatedBlocks = groupTranscript(listOf(tool.copy(state = ToolState.COMPLETED), done))
        val firstActivity = firstBlocks.single() as ConversationBlock.Activity
        val updatedActivity = updatedBlocks.single() as ConversationBlock.Activity

        assertTrue(firstActivity.items.last().streaming)
        assertFalse(updatedActivity.items.last().streaming)
        assertEquals(firstActivity.displayKey, updatedActivity.displayKey)

        val hidden = hideToolActivity(updatedBlocks)
        assertEquals(listOf(done.copy(text = "Working complete")), (hidden.single() as ConversationBlock.Activity).items)
        assertEquals(listOf(0), findMatchingBlockIndices(hidden, "working"))
        assertTrue(findMatchingBlockIndices(hidden, "hidden output").isEmpty())
        assertTrue(hideToolActivity(groupTranscript(listOf(tool))).isEmpty())
    }

    @Test
    fun proseStatusAndKnownTurnChangesEndActivity() {
        val blocks =
            groupTranscript(
                listOf(
                    TranscriptItem("tool-first", TranscriptKind.TOOL, turnId = "first"),
                    TranscriptItem("tool-next", TranscriptKind.TOOL, turnId = "next"),
                    TranscriptItem("reply", TranscriptKind.ASSISTANT, "Progress update"),
                    TranscriptItem("thought", TranscriptKind.ASSISTANT, "<thought>Plan</thought>"),
                    TranscriptItem("status", TranscriptKind.SYSTEM, "Recovered"),
                    TranscriptItem("tool-later", TranscriptKind.TOOL),
                ),
            )
        assertEquals(
            listOf("item:tool-first", "item:tool-next", "item:reply", "item:thought", "item:status", "item:tool-later"),
            blocks.map { it.displayKey },
        )
    }

    @Test
    fun `splitThinking extracts multiple closed and unclosed streaming thought blocks`() {
        val (thought, body, live) =
            splitThinking("<think>第一段</think>正文内容<thinking>第二段未闭合", streaming = true)
        assertEquals("第一段\n\n第二段未闭合", thought)
        assertEquals("正文内容", body)
        assertTrue(live)
    }
}
