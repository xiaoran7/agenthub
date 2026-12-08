package com.agentplatform.mobile.ui

import com.agentplatform.mobile.data.ExecutionState
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class LiveTurnStatusAndShimmerTest {
    @Test
    fun isAwaitingPromptDelivery_blocksPrematureWorkingBeforeRunnerAccepts() {
        val prevUser = ConversationBlock.Single(TranscriptItem(id = "u1", kind = TranscriptKind.USER, text = "turn 1"))
        val prevTools =
            ConversationBlock.Activity(
                listOf(
                    TranscriptItem(
                        id = "t1",
                        kind = TranscriptKind.TOOL,
                        title = "run_command",
                        text = "done",
                        state = ToolState.COMPLETED,
                    ),
                ),
            )
        val prevReply = ConversationBlock.Single(TranscriptItem(id = "a1", kind = TranscriptKind.ASSISTANT, text = "ok"))
        val prevBlocks = listOf(prevUser, prevTools, prevReply)

        // Optimistic prompt still sending & server not RUNNING -> awaiting delivery (no Working timer yet)
        assertTrue(isAwaitingPromptDelivery(ExecutionState.IDLE, hasPendingOptimistic = true, blocks = prevBlocks))

        // Trailing unreceipted pending: prompt & server not RUNNING -> awaiting delivery
        val pendingBlock =
            ConversationBlock.Single(TranscriptItem(id = "pending:cmd-1", kind = TranscriptKind.USER, text = "go"))
        assertTrue(isAwaitingPromptDelivery(ExecutionState.IDLE, hasPendingOptimistic = false, blocks = prevBlocks + pendingBlock))

        // Once server reports RUNNING, prompt is accepted -> allow live status
        assertFalse(isAwaitingPromptDelivery(ExecutionState.RUNNING, hasPendingOptimistic = true, blocks = prevBlocks))

        // If activity already arrived after pending:, delivery is no longer awaiting
        val activityAfterPending =
            ConversationBlock.Activity(
                listOf(TranscriptItem(id = "t2", kind = TranscriptKind.TOOL, title = "read_file", text = "", state = ToolState.RUNNING)),
            )
        assertFalse(
            isAwaitingPromptDelivery(
                ExecutionState.IDLE,
                hasPendingOptimistic = false,
                blocks = prevBlocks + pendingBlock + activityAfterPending,
            ),
        )
    }

    @Test
    fun resolveCurrentTurnScopeBlocks_preventsPreviousTurnToolsLeakingIntoNewPromptWorkingLabel() {
        val prevUser = ConversationBlock.Single(TranscriptItem(id = "u1", kind = TranscriptKind.USER, text = "turn 1"))
        val prevTools =
            ConversationBlock.Activity(
                listOf(
                    TranscriptItem(
                        id = "t1",
                        kind = TranscriptKind.TOOL,
                        title = "run_command",
                        description = "Build release APK",
                        text = "done",
                        state = ToolState.COMPLETED,
                    ),
                ),
            )
        val prevReply = ConversationBlock.Single(TranscriptItem(id = "a1", kind = TranscriptKind.ASSISTANT, text = "done"))
        val blocks = listOf(prevUser, prevTools, prevReply)

        // While optimistic prompt hasn't landed in activityBlocks, scope must be empty -> "Thinking" & 0 tools
        val scoped = resolveCurrentTurnScopeBlocks(blocks, hasPendingOptimistic = true)
        assertTrue(scoped.isEmpty())
        assertTrue(collectCurrentTurnTools(scoped).isEmpty())
        assertEquals("Thinking", resolveLiveActivityLabel(scoped, interrupting = false, statusHint = null, hasActivitySinceUser = false))

        // Without pending optimistic prompt, normal turn scanning still works
        assertEquals(1, collectCurrentTurnTools(resolveCurrentTurnScopeBlocks(blocks, hasPendingOptimistic = false)).size)
    }

    @Test
    fun appendPendingPromptsToFlattened_clearsSendingStatusOnceAcceptedByRunningServer() {
        val base = FlattenedTranscript()
        val pending = listOf(OptimisticPrompt(id = "optimistic-1", text = "deploy now", neededUserRows = 1))

        val whileSending = appendPendingPromptsToFlattened(base, pending, promptsAccepted = false)
        val sendingRow = whileSending.rows.single() as TranscriptRow.UserRow
        assertTrue(sendingRow.sending)
        assertEquals(UserMessageStatus.SENDING, sendingRow.status)

        val onceRunning = appendPendingPromptsToFlattened(base, pending, promptsAccepted = true)
        val acceptedRow = onceRunning.rows.single() as TranscriptRow.UserRow
        assertFalse(acceptedRow.sending)
        assertEquals(UserMessageStatus.SENT, acceptedRow.status)
    }

    @Test
    fun transcriptFlattenCache_clearsSendingOnPendingPromptOnceActivityFollows() {
        val pendingUser =
            ConversationBlock.Single(TranscriptItem(id = "pending:cmd-9", kind = TranscriptKind.USER, text = "run"))
        val cache = TranscriptFlattenCache()

        // Trailing pending prompt -> sending = true
        val onlyPending = cache.flatten(listOf(pendingUser))
        assertTrue((onlyPending.rows.single() as TranscriptRow.UserRow).sending)

        // Activity arrives after pending prompt -> sending = false
        val activity =
            ConversationBlock.Activity(
                listOf(TranscriptItem(id = "tool-1", kind = TranscriptKind.TOOL, title = "run_command", text = "", state = ToolState.RUNNING)),
            )
        val withActivity = cache.flatten(listOf(pendingUser, activity))
        assertFalse((withActivity.rows.first() as TranscriptRow.UserRow).sending)
    }

    @Test
    fun computeShimmerGradientBounds_sweepsFullWidthForShortAndLongLabels() {
        val minBand = 108f // 36dp @ 3x
        val maxBand = 288f // 96dp @ 3x

        for (widthPx in listOf(160f, 480f, 960f)) {
            val (start0, end0) = computeShimmerGradientBounds(widthPx, progress = 0f, minBandHalfPx = minBand, maxBandHalfPx = maxBand)
            val (startMid, endMid) = computeShimmerGradientBounds(widthPx, progress = 0.5f, minBandHalfPx = minBand, maxBandHalfPx = maxBand)
            val (start1, end1) = computeShimmerGradientBounds(widthPx, progress = 1f, minBandHalfPx = minBand, maxBandHalfPx = maxBand)

            val center0 = (start0 + end0) / 2f
            val centerMid = (startMid + endMid) / 2f
            val center1 = (start1 + end1) / 2f

            assertTrue("start sweep should enter from left of 0 for width=$widthPx", center0 < 0f)
            assertEquals(maxOf(widthPx, minBand * 2f) / 2f, centerMid, 0.5f)
            assertTrue("end sweep must pass completely beyond trailing edge for width=$widthPx", center1 > widthPx)
        }
    }
}
