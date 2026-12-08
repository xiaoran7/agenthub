package com.agentplatform.mobile.ui

import com.agentplatform.mobile.AppUiState
import com.agentplatform.mobile.data.AccountView
import com.agentplatform.mobile.data.AppConfig
import com.agentplatform.mobile.data.ChatWallpaperPreset
import com.agentplatform.mobile.data.CustomWallpaperKind
import com.agentplatform.mobile.data.WallpaperBlur
import com.agentplatform.mobile.data.WallpaperStore
import com.agentplatform.mobile.data.WallpaperStrength
import com.agentplatform.mobile.data.GatewayEndpointSelector
import com.agentplatform.mobile.data.RemoteUsageDigest
import com.agentplatform.mobile.data.RemoteUsageSummaryResponse
import com.agentplatform.mobile.data.RemoteUsageSummaryRunnerItem
import com.agentplatform.mobile.data.UsagePeriod
import com.agentplatform.mobile.shouldWaitForSummaryIndex
import com.agentplatform.mobile.data.ComposerMode
import com.agentplatform.mobile.data.DiscoveryCandidate
import com.agentplatform.mobile.data.ExecutionState
import com.agentplatform.mobile.data.HostDevice
import com.agentplatform.mobile.data.HostHello
import com.agentplatform.mobile.data.PendingApproval
import com.agentplatform.mobile.data.QueuedPromptDraft
import com.agentplatform.mobile.data.RemoteAttachment
import com.agentplatform.mobile.data.RemoteBinding
import com.agentplatform.mobile.data.RemoteCommandRecord
import com.agentplatform.mobile.data.RemoteEvent
import com.agentplatform.mobile.data.RemoteSessionRow
import com.agentplatform.mobile.data.Snapshot
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class RemoteUxPolishTest {
    @Test
    fun `formatTurnFailureMessage localizes common network reconnect prompts cleanly`() {
        assertEquals(
            "网络波动，正在自动重连…",
            formatTurnFailureMessage("Reconnecting... waiting for network", retrying = true),
        )
        assertEquals(
            "正在尝试重新连接（2/5）…",
            formatTurnFailureMessage("Reconnecting 2/5", retrying = true),
        )
        assertEquals(
            "upstream 502",
            formatTurnFailureMessage("upstream 502", retrying = false),
        )
    }

    @Test
    fun `buildInlineQueuedBubble classifies sending queued failed and restart states`() {
        assertNull(buildInlineQueuedBubble(null, null, emptySet(), ComposerMode.READY))

        val sending =
            QueuedPromptDraft(
                text = "你好",
                clientCmdId = "cmd-1",
                submission = JSONObject().put("action", "send_prompt"),
            )
        val sendingBubble = buildInlineQueuedBubble(sending, null, emptySet(), ComposerMode.READY)!!
        assertEquals(UserMessageStatus.SENDING, sendingBubble.status)
        assertEquals("发送中…", sendingBubble.detail)

        val queued =
            QueuedPromptDraft(
                text = "下一条",
                count = 2,
                clientCmdId = "cmd-2",
                attachments = listOf(RemoteAttachment("a.txt", "text/plain", "hi", "utf8")),
            )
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
    fun `appendPendingPromptsToFlattened deduplicates inline queued bubble against optimistic and pending rows`() {
        val baseWithPending =
            FlattenedTranscript(
                rows =
                    listOf(
                        TranscriptRow.UserRow(
                            key = "pending:cmd-1",
                            text = "你好",
                            sending = true,
                            topSpacingDp = 0,
                        ),
                    ),
                blockStartRowIndex = intArrayOf(0),
            )
        val queuedSameAsBase =
            InlineQueuedBubble(
                draft = QueuedPromptDraft(text = "你好", clientCmdId = "cmd-1"),
                text = "你好",
                status = UserMessageStatus.SENDING,
                detail = "发送中…",
            )
        assertEquals(
            1,
            appendPendingPromptsToFlattened(baseWithPending, emptyList(), queuedSameAsBase).rows.size,
        )

        val optimistic =
            listOf(OptimisticPrompt(id = "optimistic-cmd-2", text = "第二条", neededUserRows = 2, clientCmdId = "cmd-2"))
        val queuedSameAsOpt =
            InlineQueuedBubble(
                draft = QueuedPromptDraft(text = "第二条", clientCmdId = "cmd-2"),
                text = "第二条",
                status = UserMessageStatus.SENDING,
                detail = "发送中…",
            )
        val flatWithOpt = appendPendingPromptsToFlattened(FlattenedTranscript(), optimistic, queuedSameAsOpt)
        assertEquals(1, flatWithOpt.rows.size)
        assertEquals("optimistic-cmd-2", flatWithOpt.rows.single().key)

        val distinctFailed =
            InlineQueuedBubble(
                draft = QueuedPromptDraft(text = "重试消息", clientCmdId = "cmd-3"),
                text = "重试消息",
                status = UserMessageStatus.FAILED,
                detail = "未发送",
            )
        val flatWithFailed = appendPendingPromptsToFlattened(FlattenedTranscript(), emptyList(), distinctFailed)
        assertEquals(1, flatWithFailed.rows.size)
        val row = flatWithFailed.rows.single() as TranscriptRow.UserRow
        assertEquals(UserMessageStatus.FAILED, row.status)
        assertEquals("未发送", row.statusDetail)
    }

    @Test
    fun restoringSessionTrueOnlyWhileVerifyingSavedCredential() {
        val cfg = AppConfig(gatewayBase = "https://platform.example.com", sessionCookie = "agent_pulse_session=x")
        val account = AccountView(userId = "u1", email = "a@b.com", displayName = "Tanner", workspaceName = null, plan = "pro")
        assertTrue(AppUiState(config = cfg, account = null, authenticating = true).restoringSession)
        assertFalse(AppUiState(config = cfg, account = null, authenticating = false).restoringSession)
        assertFalse(AppUiState(config = cfg, account = null, authenticating = true, error = "timeout").restoringSession)
        assertFalse(AppUiState(config = cfg, account = null, authenticating = true, loggedOut = true).restoringSession)
        assertFalse(AppUiState(config = cfg, account = account, authenticating = false).restoringSession)
    }

    @Test
    fun gatewayEndpointSelectorAdoptsProvenFallbackBase() {
        val selector =
            GatewayEndpointSelector(
                bases = listOf("https://tailnet.ts.net:3443", "https://platform.example.com"),
                primaryReprobeMs = 60_000L,
                clockMs = { 10_000L },
            )
        assertEquals("https://tailnet.ts.net:3443", selector.activeBase)
        selector.adoptActiveBase("https://platform.example.com")
        assertEquals("https://platform.example.com", selector.activeBase)
        assertEquals(listOf(1, 0), selector.orderedIndices())
    }

    @Test
    fun shouldWaitForSummaryIndexDoesNotBlockWhenOtherRunnerHasData() {
        val emptyDigest =
            RemoteUsageDigest(
                period = UsagePeriod.DAYS_7,
                from = "",
                to = "",
                calls = 0,
                sessions = 0,
                input = 0,
                output = 0,
                cacheRead = 0,
                cacheWrite = 0,
                tokens = 0,
                cost = 0.0,
                errors = 0,
                floorOut = 0,
                floorMs = 0,
                series = emptyList(),
                byModel = emptyList(),
                byAgent = emptyList(),
                heat = emptyList(),
                sessionRows = emptyList(),
            )
        val allIndexing =
            RemoteUsageSummaryResponse(
                period = UsagePeriod.DAYS_7,
                runners =
                    listOf(
                        RemoteUsageSummaryRunnerItem(
                            runner = "r1",
                            deviceName = "PC1",
                            online = true,
                            stale = true,
                            staleReason = "usage_indexing",
                            cachedAt = null,
                            usage = null,
                        ),
                    ),
                aggregate = emptyDigest,
            )
        assertTrue(shouldWaitForSummaryIndex(allIndexing))

        val partialReady =
            allIndexing.copy(
                runners =
                    allIndexing.runners +
                        RemoteUsageSummaryRunnerItem(
                            runner = "r2",
                            deviceName = "PC2",
                            online = true,
                            stale = false,
                            staleReason = null,
                            cachedAt = "2026-12-04T16:00:00Z",
                            usage = emptyDigest.copy(cost = 2.5, tokens = 12_000L),
                        ),
            )
        assertFalse(shouldWaitForSummaryIndex(partialReady))
    }

    @Test
    fun `settingsAccountDetails omits legacy billing plan labels like free`() {
        val withWorkspace = AccountView(
            userId = "u1",
            email = "tanner@example.com",
            displayName = "Tanner",
            workspaceName = "个人工作区",
            plan = "free",
        )
        assertEquals("个人工作区", settingsAccountDetails(withWorkspace))

        val withoutWorkspace = withWorkspace.copy(workspaceName = null, plan = "pro")
        assertEquals("", settingsAccountDetails(withoutWorkspace))
    }

    private fun acceptedPromptRecord(
        clientId: String,
        turnId: String,
        text: String,
        generation: String = "gen-1",
    ): RemoteCommandRecord =
        RemoteCommandRecord.parse(
            JSONObject()
                .put(
                    "command",
                    JSONObject()
                        .put("client_cmd_id", clientId)
                        .put("hub_session_id", "hub-1")
                        .put("host_generation", generation)
                        .put("command", JSONObject().put("action", "send_prompt").put("text", text)),
                )
                .put(
                    "receipt",
                    JSONObject()
                        .put("client_cmd_id", clientId)
                        .put("status", "accepted")
                        .put("result", JSONObject().put("turn", JSONObject().put("id", turnId))),
                ),
        )

    private fun receiptEvent(
        cursor: Long,
        clientId: String,
        turnId: String,
        generation: String,
    ): RemoteEvent =
        RemoteEvent(
            cursor = cursor,
            runnerId = "r1",
            payload =
                JSONObject()
                    .put("type", "receipt")
                    .put(
                        "receipt",
                        JSONObject()
                            .put("client_cmd_id", clientId)
                            .put("status", "accepted")
                            .put(
                                "result",
                                JSONObject()
                                    .put("binding", JSONObject().put("host_generation", generation))
                                    .put("turn", JSONObject().put("id", turnId)),
                            ),
                    ),
        )

    private fun nativeEvent(
        cursor: Long,
        kind: String,
        params: JSONObject,
        generation: String,
    ): RemoteEvent =
        RemoteEvent(
            cursor = cursor,
            runnerId = "r1",
            payload =
                JSONObject()
                    .put("type", "event")
                    .put(
                        "event",
                        JSONObject()
                            .put("hub_session_id", "hub-1")
                            .put("host_generation", generation)
                            .put("kind", kind)
                            .put("raw", JSONObject().put("method", kind).put("params", params)),
                    ),
        )

    @Test
    fun `buildTranscript ignores historical accepted prompts before events load`() {
        val oldCommands =
            listOf(
                acceptedPromptRecord("cmd-old-1", "turn-old-1", "你好", "gen-old"),
                acceptedPromptRecord("cmd-old-2", "turn-old-2", "你好", "gen-old"),
            )
        val items = buildTranscript(emptyList(), oldCommands, "hub-1", hostGeneration = "gen-new")
        assertTrue(items.isEmpty())
    }

    @Test
    fun `buildTranscript never pins prior-generation accepted prompts after newer replies`() {
        val snapshot =
            nativeEvent(
                cursor = 10,
                kind = "history/snapshot",
                params =
                    JSONObject().put(
                        "items",
                        JSONArray()
                            .put(JSONObject().put("kind", "message").put("role", "user").put("text", "你好"))
                            .put(JSONObject().put("kind", "message").put("role", "assistant").put("text", "昨天回复")),
                    ),
                generation = "gen-2",
            )
        val events =
            listOf(
                snapshot,
                nativeEvent(11, "turn/started", JSONObject().put("turn", JSONObject().put("id", "turn-new")), "gen-2"),
                nativeEvent(
                    12,
                    "item/completed",
                    JSONObject().put("item", JSONObject().put("id", "u-new").put("type", "userMessage").put("text", "你好")),
                    "gen-2",
                ),
                nativeEvent(
                    13,
                    "item/completed",
                    JSONObject().put("item", JSONObject().put("id", "a-new").put("type", "agentMessage").put("text", "今天回复")),
                    "gen-2",
                ),
                nativeEvent(14, "turn/completed", JSONObject().put("turn", JSONObject().put("id", "turn-new")), "gen-2"),
            )
        val commands =
            listOf(
                acceptedPromptRecord("cmd-old-1", "turn-old-1", "你好", "gen-1"),
                acceptedPromptRecord("cmd-old-2", "turn-old-2", "你好", "gen-1"),
                acceptedPromptRecord("cmd-new", "turn-new", "你好", "gen-2"),
            )

        val items = buildTranscript(events, commands, "hub-1", hostGeneration = "gen-2")
        assertEquals(TranscriptKind.ASSISTANT, items.last().kind)
        assertEquals("今天回复", items.last().text)
        assertEquals(2, items.count { it.kind == TranscriptKind.USER })
    }

    @Test
    fun `buildTranscript renders live accepted prompt as streaming while waiting for turn start`() {
        val events =
            listOf(
                receiptEvent(cursor = 20, clientId = "cmd-live", turnId = "turn-live", generation = "gen-2"),
                nativeEvent(
                    cursor = 21,
                    kind = "history/snapshot",
                    params =
                        JSONObject().put(
                            "items",
                            JSONArray().put(
                                JSONObject().put("kind", "message").put("role", "assistant").put("text", "历史回复"),
                            ),
                        ),
                    generation = "gen-2",
                ),
            )
        val commands = listOf(acceptedPromptRecord("cmd-live", "turn-live", "你好", "gen-2"))

        val items = buildTranscript(events, commands, "hub-1", live = true, hostGeneration = "gen-2")
        assertEquals(2, items.size)
        assertEquals("user:turn-live", items.last().id)
        assertEquals("你好", items.last().text)
        assertTrue(items.last().streaming)
    }

    @Test
    fun `shouldSettleOptimisticPrompt waits for rendered user row after accepted receipt`() {
        val prompt =
            OptimisticPrompt(
                id = "opt-1",
                text = "你好",
                neededUserRows = 3,
                clientCmdId = "cmd-live",
            )
        val accepted = listOf(acceptedPromptRecord("cmd-live", "turn-live", "你好", "gen-2"))

        assertFalse(
            shouldSettleOptimisticPrompt(
                prompt = prompt,
                userRowCount = 2,
                seeded = true,
                commands = accepted,
                renderedItemIds = emptySet(),
            ),
        )
        assertTrue(
            shouldSettleOptimisticPrompt(
                prompt = prompt,
                userRowCount = 2,
                seeded = true,
                commands = accepted,
                renderedItemIds = setOf("user:turn-live"),
            ),
        )

        val rejected =
            listOf(
                RemoteCommandRecord.parse(
                    JSONObject()
                        .put("command", JSONObject().put("client_cmd_id", "cmd-live"))
                        .put("receipt", JSONObject().put("status", "rejected")),
                ),
            )
        assertTrue(
            shouldSettleOptimisticPrompt(
                prompt = prompt,
                userRowCount = 2,
                seeded = true,
                commands = rejected,
                renderedItemIds = emptySet(),
            ),
        )
    }

    @Test
    fun `buildActiveSessionsOverview groups waiting running desktop-running and held sessions`() {
        val approval =
            PendingApproval(
                approvalId = "ap-1",
                hubSessionId = "hub-wait",
                hostGeneration = "g1",
                turnId = "t1",
                canApprove = true,
                canDecline = true,
                toolName = "shell",
                commandPreview = "run tests",
                path = null,
                diff = null,
                description = null,
                riskLevel = "medium",
            )
        val host1 =
            HostDevice(
                runnerId = "r1",
                online = true,
                revoked = false,
                hello =
                    HostHello.Empty.copy(
                        hostGeneration = "g1",
                        deviceName = "xiaotang",
                        pendingApprovals = 1,
                        pendingApprovalsList = listOf(approval),
                        candidates =
                            listOf(
                                DiscoveryCandidate(
                                    providerSessionId = "codex-desktop-run",
                                    workspacePath = "/work/app",
                                    title = "桌面端跑测",
                                    provider = "codex",
                                    model = null,
                                    totalTokens = null,
                                    lastActivityAtMs = 300L,
                                    resumable = true,
                                    executionState = ExecutionState.RUNNING,
                                ),
                                DiscoveryCandidate(
                                    providerSessionId = "codex-idle",
                                    workspacePath = "/work/app",
                                    title = "空闲会话",
                                    provider = "codex",
                                    model = null,
                                    totalTokens = null,
                                    lastActivityAtMs = 100L,
                                    resumable = true,
                                    executionState = ExecutionState.IDLE,
                                ),
                            ),
                    ),
            )
        val snapshot =
            Snapshot(
                cursor = 1L,
                hosts = listOf(host1),
                sessions =
                    listOf(
                        RemoteSessionRow(
                            runnerId = "r1",
                            online = true,
                            binding =
                                RemoteBinding(
                                    hubSessionId = "hub-wait",
                                    providerSessionId = "p-wait",
                                    workspacePath = "/work/app",
                                    hostGeneration = "g1",
                                    controlConnected = true,
                                    executionState = ExecutionState.AWAITING_PERMISSION,
                                    currentTurnId = "t1",
                                    title = "需要授权",
                                ),
                        ),
                        RemoteSessionRow(
                            runnerId = "r1",
                            online = true,
                            binding =
                                RemoteBinding(
                                    hubSessionId = "hub-run",
                                    providerSessionId = "p-run",
                                    workspacePath = "/work/app",
                                    hostGeneration = "g1",
                                    controlConnected = true,
                                    executionState = ExecutionState.RUNNING,
                                    currentTurnId = "t2",
                                    title = "正在修 Bug",
                                ),
                        ),
                        RemoteSessionRow(
                            runnerId = "r1",
                            online = true,
                            binding =
                                RemoteBinding(
                                    hubSessionId = "hub-held",
                                    providerSessionId = "p-held",
                                    workspacePath = "/work/app",
                                    hostGeneration = "g1",
                                    controlConnected = true,
                                    executionState = ExecutionState.IDLE,
                                    currentTurnId = null,
                                    title = "已接管会话",
                                ),
                        ),
                    ),
            )
        val attention = buildAttentionQueue(snapshot)
        val overview = buildActiveSessionsOverview(snapshot, attention)

        assertEquals(1, overview.waiting.size)
        assertEquals(2, overview.running.size)
        assertEquals(1, overview.held.size)
        assertEquals(3, overview.liveWorkCount)
        assertEquals("1 项待处理 · 2 个正在运行", formatActiveQuickBarSummary(overview))
        assertTrue(overview.running.any { it.kind == WorkingSessionKind.RUNNING && it.entry.title == "正在修 Bug" })
        assertTrue(overview.running.any { it.kind == WorkingSessionKind.DESKTOP_RUNNING && it.entry.title == "桌面端跑测" })
    }

    @Test
    fun `WallpaperStore classifies video, animated gif, animated webp, and static images`() {
        val gifHeader = "GIF89a\u0001\u0000".toByteArray(Charsets.US_ASCII)
        val animWebpHeader =
            ByteArray(24).apply {
                "RIFF\u0000\u0000\u0000\u0000WEBPVP8X".toByteArray(Charsets.US_ASCII).copyInto(this)
                this[20] = 0x02
            }
        val staticWebpHeader =
            ByteArray(24).apply {
                "RIFF\u0000\u0000\u0000\u0000WEBPVP8 ".toByteArray(Charsets.US_ASCII).copyInto(this)
            }
        val jpegHeader = byteArrayOf(0xFF.toByte(), 0xD8.toByte(), 0xFF.toByte(), 0xE0.toByte())

        assertEquals(CustomWallpaperKind.VIDEO, WallpaperStore.classifyMediaKind("video/mp4", ByteArray(0)))
        assertEquals(CustomWallpaperKind.ANIMATED_IMAGE, WallpaperStore.classifyMediaKind("image/gif", gifHeader))
        assertEquals(CustomWallpaperKind.ANIMATED_IMAGE, WallpaperStore.classifyMediaKind(null, gifHeader))
        assertEquals(CustomWallpaperKind.ANIMATED_IMAGE, WallpaperStore.classifyMediaKind("image/webp", animWebpHeader))
        assertEquals(CustomWallpaperKind.IMAGE, WallpaperStore.classifyMediaKind("image/webp", staticWebpHeader))
        assertEquals(CustomWallpaperKind.IMAGE, WallpaperStore.classifyMediaKind("image/jpeg", jpegHeader))
    }

    @Test
    fun `acrylic glass applies frosted blur floor and lighter readability veil`() {
        assertEquals(0f, effectiveWallpaperBlurDp(WallpaperBlur.NONE, acrylicGlass = false), 0.01f)
        assertEquals(12f, effectiveWallpaperBlurDp(WallpaperBlur.NONE, acrylicGlass = true), 0.01f)
        assertEquals(22f, effectiveWallpaperBlurDp(WallpaperBlur.HEAVY, acrylicGlass = true), 0.01f)

        val standardVeil = effectiveWallpaperVeilAlpha(WallpaperStrength.MEDIUM, acrylicGlass = false, sdkInt = 34)
        val acrylicVeil = effectiveWallpaperVeilAlpha(WallpaperStrength.MEDIUM, acrylicGlass = true, sdkInt = 34)
        assertTrue(acrylicVeil < standardVeil)
        assertTrue(acrylicVeil >= 0.24f)

        assertTrue(ChatWallpaperPreset.FLOWING_AURORA.animated)
        assertTrue(ChatWallpaperPreset.FLOATING_BOKEH.animated)
        assertFalse(ChatWallpaperPreset.AURORA_FOREST.animated)
        assertEquals(ChatWallpaperPreset.FLOWING_AURORA, ChatWallpaperPreset.fromWire("flowing_aurora"))
        assertEquals(CustomWallpaperKind.VIDEO, CustomWallpaperKind.fromWire("video"))
    }
}
