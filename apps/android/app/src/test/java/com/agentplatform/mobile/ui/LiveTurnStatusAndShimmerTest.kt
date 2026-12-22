package com.agentplatform.mobile.ui

import com.agentplatform.mobile.data.ComposerMode
import com.agentplatform.mobile.data.ExecutionState
import com.agentplatform.mobile.data.QueuedPromptDraft
import com.agentplatform.mobile.data.RemoteAttachment
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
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

    @Test
    fun `extractLivePlanSteps and resolveLiveTurnStatusText reflect active turn states`() {
        val tool =
            TranscriptItem(
                id = "t1",
                kind = TranscriptKind.TOOL,
                title = "update_steps",
                command = "{\"steps\":[{\"title\":\"Build APK\",\"status\":\"done\"},{\"title\":\"Install\",\"status\":\"in_progress\"}]}",
                state = ToolState.COMPLETED,
            )
        val blocks =
            listOf(
                ConversationBlock.Single(TranscriptItem(id = "u1", kind = TranscriptKind.USER, text = "go")),
                ConversationBlock.Activity(listOf(tool)),
            )
        val steps = extractLivePlanSteps(blocks, emptyList(), turnLive = false)
        assertEquals(2, steps.size)
        assertEquals(PlanStepStatus.COMPLETED, steps[0].status)
        assertEquals(PlanStepStatus.IN_PROGRESS, steps[1].status)

        assertEquals("Thinking", resolveLiveTurnStatusText(false, null, false, false))
        assertEquals("Working", resolveLiveTurnStatusText(false, null, true, false))
        assertEquals("Working", resolveLiveTurnStatusText(false, null, false, true))
        assertEquals("Reconnecting…", resolveLiveTurnStatusText(false, "network timeout", false, false))
        assertEquals("Stopping…", resolveLiveTurnStatusText(true, null, true, true))
    }

    @Test
    fun `formatToolActionPhrase handles native agents, redacted paths, elapsed timer, and background labels`() {
        val agyCmd = TranscriptItem(id = "c1", kind = TranscriptKind.TOOL, title = "run_command", description = "Locate agenthub remote.db path", state = ToolState.RUNNING)
        assertEquals("Running locate agenthub remote.db path", formatToolActionPhrase(agyCmd))

        val agyEdit = TranscriptItem(id = "e1", kind = TranscriptKind.TOOL, title = "文件修改 · inspect_db_session.py", state = ToolState.RUNNING)
        assertEquals("Editing inspect_db_session.py", formatToolActionPhrase(agyEdit))

        val claudeRead = TranscriptItem(id = "r1", kind = TranscriptKind.TOOL, title = "Read: /src/Motion.kt", state = ToolState.RUNNING)
        assertEquals("Reading Motion.kt", formatToolActionPhrase(claudeRead))

        val codexCmd = TranscriptItem(id = "x1", kind = TranscriptKind.TOOL, title = "命令执行", command = "cargo test --workspace", state = ToolState.RUNNING)
        assertEquals("Running cargo test --workspace", formatToolActionPhrase(codexCmd))

        val redactedRead = TranscriptItem(id = "t1", kind = TranscriptKind.TOOL, title = "read_file: [local_path_redacted]", command = """{"Path":"[local_path_redacted]"}""", state = ToolState.RUNNING)
        assertEquals("Reading files", formatToolActionPhrase(redactedRead))

        val descFallbackRead = TranscriptItem(id = "t2", kind = TranscriptKind.TOOL, title = "read_file", command = """{"Path":"[local_path_redacted]"}""", description = "RemoteChrome.kt", state = ToolState.RUNNING)
        assertEquals("Reading RemoteChrome.kt", formatToolActionPhrase(descFallbackRead))

        val redactedEdit = TranscriptItem(id = "t3", kind = TranscriptKind.TOOL, title = "文件修改 · （本机路径已隐藏）", state = ToolState.RUNNING)
        assertEquals("Editing files", formatToolActionPhrase(redactedEdit))

        assertEquals("8s", formatElapsedCompact(8L))
        assertEquals("5m 19s", formatElapsedCompact(319L))

        val bgTask = TranscriptItem(id = "bg1", kind = TranscriptKind.TOOL, title = "search_web", description = "agenthub docs", state = ToolState.RUNNING, background = true)
        assertEquals("Searching agenthub docs", formatBackgroundTasksLabel(listOf(bgTask), prefixBackground = false))
        assertEquals("后台 · Searching agenthub docs", formatBackgroundTasksLabel(listOf(bgTask), prefixBackground = true))
    }

    @Test
    fun `formatTurnFailureMessage and buildInlineQueuedBubble classify failure, sending, queued, and restart states`() {
        assertEquals("网络波动，正在自动重连…", formatTurnFailureMessage("Reconnecting... waiting for network", retrying = true))
        assertEquals("正在尝试重新连接（2/5）…", formatTurnFailureMessage("Reconnecting 2/5", retrying = true))
        assertEquals("upstream 502", formatTurnFailureMessage("upstream 502", retrying = false))

        assertNull(buildInlineQueuedBubble(null, null, emptySet(), ComposerMode.READY))

        val sending = QueuedPromptDraft(text = "你好", clientCmdId = "cmd-1", submission = JSONObject().put("action", "send_prompt"))
        val sendingBubble = buildInlineQueuedBubble(sending, null, emptySet(), ComposerMode.READY)!!
        assertEquals(UserMessageStatus.SENDING, sendingBubble.status)
        assertEquals("发送中…", sendingBubble.detail)

        val queued = QueuedPromptDraft(text = "下一条", count = 2, clientCmdId = "cmd-2", attachments = listOf(RemoteAttachment("a.txt", "text/plain", "hi", "utf8")))
        val queuedBubble = buildInlineQueuedBubble(queued, null, emptySet(), ComposerMode.BUSY)!!
        assertEquals(UserMessageStatus.QUEUED, queuedBubble.status)
        assertEquals("排队待发（已合并 2 条）", queuedBubble.detail)
        assertTrue(queuedBubble.text.contains("含 1 个附件"))

        val failed = QueuedPromptDraft(text = "你好", clientCmdId = "cmd-3")
        val failedBubble = buildInlineQueuedBubble(failed, null, setOf("cmd-3"), ComposerMode.READY)!!
        assertEquals(UserMessageStatus.FAILED, failedBubble.status)
        assertEquals("未发送", failedBubble.detail)

        val restarted = buildInlineQueuedBubble(sending, "gen-2", emptySet(), ComposerMode.READY)!!
        assertEquals(UserMessageStatus.FAILED, restarted.status)
        assertEquals("未发送 · 连接已重置", restarted.detail)
    }

    @Test
    fun `appendPendingPromptsToFlattened deduplicates inline queued bubbles across pending, item-prefixed, and optimistic rows`() {
        val baseWithPending =
            FlattenedTranscript(
                rows = listOf(TranscriptRow.UserRow(key = "pending:cmd-1", text = "你好", sending = true, topSpacingDp = 0)),
                blockStartRowIndex = intArrayOf(0),
            )
        val queuedSameAsBase = InlineQueuedBubble(QueuedPromptDraft(text = "你好", clientCmdId = "cmd-1"), "你好", UserMessageStatus.SENDING, "发送中…")
        assertEquals(1, appendPendingPromptsToFlattened(baseWithPending, emptyList(), queuedSameAsBase).rows.size)

        val retryDraft = QueuedPromptDraft(text = "draw a pelican riding a bicycle", hostGeneration = "gen-1", clientCmdId = "cmd-retry-1", submission = JSONObject().put("action", "send_prompt"))
        val retryBubble = InlineQueuedBubble(retryDraft, retryDraft.text, UserMessageStatus.SENDING, "发送中…")
        val baseWithItemPending =
            FlattenedTranscript(
                rows = listOf(TranscriptRow.UserRow(key = "item:pending:cmd-retry-1", text = retryDraft.text, sending = true, topSpacingDp = 0)),
                blockStartRowIndex = intArrayOf(0),
            )
        assertTrue(isQueuedBubbleAlreadyRendered(baseWithItemPending, emptyList(), retryBubble))
        assertEquals(1, appendPendingPromptsToFlattened(baseWithItemPending, emptyList(), retryBubble).rows.size)

        val optimistic = listOf(OptimisticPrompt(id = "optimistic-cmd-2", text = "第二条", neededUserRows = 2, clientCmdId = "cmd-2"))
        val queuedSameAsOpt = InlineQueuedBubble(QueuedPromptDraft(text = "第二条", clientCmdId = "cmd-2"), "第二条", UserMessageStatus.SENDING, "发送中…")
        val flatWithOpt = appendPendingPromptsToFlattened(FlattenedTranscript(), optimistic, queuedSameAsOpt)
        assertEquals(1, flatWithOpt.rows.size)
        assertEquals("optimistic-cmd-2", flatWithOpt.rows.single().key)

        val distinctFailed = InlineQueuedBubble(QueuedPromptDraft(text = "重试消息", clientCmdId = "cmd-3"), "重试消息", UserMessageStatus.FAILED, "未发送")
        val flatWithFailed = appendPendingPromptsToFlattened(FlattenedTranscript(), emptyList(), distinctFailed)
        assertEquals(1, flatWithFailed.rows.size)
        val row = flatWithFailed.rows.single() as TranscriptRow.UserRow
        assertEquals(UserMessageStatus.FAILED, row.status)
        assertEquals("未发送", row.statusDetail)
    }
}
