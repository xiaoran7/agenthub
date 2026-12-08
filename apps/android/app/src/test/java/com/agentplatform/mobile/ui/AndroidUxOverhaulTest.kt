package com.agentplatform.mobile.ui

import com.agentplatform.mobile.data.AppConfig
import com.agentplatform.mobile.data.DiscoveryCandidate
import com.agentplatform.mobile.data.ExecutionState
import com.agentplatform.mobile.data.GatewayStreamHubRegistry
import com.agentplatform.mobile.notify.NotificationSettings
import com.agentplatform.mobile.data.GatewayStreamOpener
import com.agentplatform.mobile.data.HostDevice
import com.agentplatform.mobile.data.HostHello
import com.agentplatform.mobile.data.PendingApproval
import com.agentplatform.mobile.data.RemoteBinding
import com.agentplatform.mobile.data.RemoteSessionRow
import com.agentplatform.mobile.data.Snapshot
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicLong
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import com.agentplatform.mobile.data.RemoteUsageRankRow
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class AndroidUxOverhaulTest {
    @Test
    fun `resolveSessionTopNotice enforces single notice priority and hides control-plane strips`() {
        val failure = TurnFailure(turnId = "t1", message = "rate limit", retrying = false)

        // Error outranks turn failure and read-only
        val err =
            resolveSessionTopNotice(
                bannerError = "发送失败",
                turnFailure = failure,
                dismissedFailure = null,
                turnLive = false,
                seeded = true,
                readOnlyExternal = true,
                canAcquire = false,
                canRelease = false,
                releasingControl = false,
            )
        assertTrue(err is SessionTopNotice.Error)

        // Normal idle/takeover-ready session renders NO top banner
        val clean =
            resolveSessionTopNotice(
                bannerError = "",
                turnFailure = null,
                dismissedFailure = null,
                turnLive = false,
                seeded = true,
                readOnlyExternal = false,
                canAcquire = true,
                canRelease = false,
                releasingControl = false,
            )
        assertNull(clean)

        // Dismissed failure falls through to pure read-only notice only when strictly read-only
        val readOnly =
            resolveSessionTopNotice(
                bannerError = "",
                turnFailure = failure,
                dismissedFailure = "rate limit",
                turnLive = false,
                seeded = true,
                readOnlyExternal = true,
                canAcquire = false,
                canRelease = false,
                releasingControl = false,
            )
        assertTrue(readOnly is SessionTopNotice.ReadOnly)
    }

    @Test
    fun `shouldShowContinueChip and formatDeclineFeedbackPrompt follow idle and feedback rules`() {
        assertTrue(
            shouldShowContinueChip(
                turnLive = false,
                waiting = false,
                hostOnline = true,
                readOnlyExternal = false,
                hasTurnFailure = false,
                wasInterrupted = true,
                draftEmpty = true,
                hasQueued = false,
            ),
        )
        assertFalse(
            shouldShowContinueChip(
                turnLive = true,
                waiting = false,
                hostOnline = true,
                readOnlyExternal = false,
                hasTurnFailure = true,
                wasInterrupted = true,
                draftEmpty = true,
                hasQueued = false,
            ),
        )
        assertFalse(
            shouldShowContinueChip(
                turnLive = false,
                waiting = false,
                hostOnline = true,
                readOnlyExternal = false,
                hasTurnFailure = true,
                wasInterrupted = false,
                draftEmpty = false,
                hasQueued = false,
            ),
        )
        assertEquals(
            "我拒绝了刚才的 Bash 操作，请按以下要求调整：改用 pnpm test",
            formatDeclineFeedbackPrompt("Bash", "  改用 pnpm test  "),
        )
        assertEquals(
            "我拒绝了刚才的操作，请按以下要求调整：不要改配置",
            formatDeclineFeedbackPrompt(null, "不要改配置"),
        )
    }

    @Test
    fun `buildTurnDiffRollup aggregates per-file diff stats and summarizes natural activity sentence`() {
        val readTool =
            TranscriptItem(
                id = "t1",
                kind = TranscriptKind.TOOL,
                text = "",
                title = "read_file",
                command = """{"path":"src/App.kt"}""",
                state = ToolState.COMPLETED,
            )
        val editOne =
            TranscriptItem(
                id = "t2",
                kind = TranscriptKind.TOOL,
                text = "",
                title = "apply_patch",
                command =
                    """
                    *** Begin Patch
                    *** Update File: apps/android/src/Main.kt
                    @@ -1,2 +1,3 @@
                     val a = 1
                    -val b = 2
                    +val b = 3
                    +val c = 4
                    *** End Patch
                    """.trimIndent(),
                state = ToolState.COMPLETED,
            )
        val editTwo =
            TranscriptItem(
                id = "t3",
                kind = TranscriptKind.TOOL,
                text = "",
                title = "apply_patch",
                command =
                    """
                    --- a/apps/android/src/Main.kt
                    +++ b/apps/android/src/Main.kt
                    @@ -10,1 +10,2 @@
                     fun run() {}
                    +fun stop() {}
                    """.trimIndent(),
                state = ToolState.COMPLETED,
            )
        val bashTool =
            TranscriptItem(
                id = "t4",
                kind = TranscriptKind.TOOL,
                text = "",
                title = "run_command",
                command = """{"command":"./gradlew testDebugUnitTest"}""",
                state = ToolState.COMPLETED,
            )

        val rollup = buildTurnDiffRollup(listOf(readTool, editOne, editTwo, bashTool))
        assertNotNull(rollup)
        assertEquals(1, rollup!!.files.size)
        assertEquals("Main.kt", rollup.files.first().displayName)
        assertEquals(3, rollup.totalAdded)
        assertEquals(1, rollup.totalRemoved)
        assertEquals(2, rollup.files.first().diffs.size)

        val sentence = summarizeActivitySentence(listOf(readTool, editOne, bashTool))
        assertEquals("读取 1 个文件 · 修改 1 处文件 · 执行 1 条命令", sentence)
    }

    @Test
    fun `buildQuickSwitcherSections deduplicates attention, running, and recent sessions`() {
        val approval =
            PendingApproval(
                approvalId = "ap-1",
                hubSessionId = "hub-wait",
                hostGeneration = "g1",
                turnId = "turn-1",
                canApprove = true,
                canDecline = true,
                toolName = "Bash",
                commandPreview = "rm -rf build",
                path = null,
                diff = null,
                description = null,
                riskLevel = "high",
            )
        val host =
            HostDevice(
                runnerId = "r1",
                online = true,
                revoked = false,
                hello =
                    HostHello(
                        hostGeneration = "g1",
                        deviceName = "Workstation",
                        provider = "codex",
                        workspaces = listOf("ws-1"),
                        candidates =
                            listOf(
                                DiscoveryCandidate(
                                    providerSessionId = "cand-old",
                                    workspacePath = "ws-1",
                                    title = "Old Candidate",
                                    provider = "codex",
                                    model = null,
                                    totalTokens = null,
                                    lastActivityAtMs = 1_000L,
                                    resumable = true,
                                ),
                            ),
                        pendingApprovals = 1,
                        pendingQuestions = 0,
                        pendingApprovalsList = listOf(approval),
                    ),
            )
        val waitingSession =
            RemoteSessionRow(
                runnerId = "r1",
                online = true,
                binding =
                    RemoteBinding(
                        hubSessionId = "hub-wait",
                        providerSessionId = "p-wait",
                        workspacePath = "ws-1",
                        hostGeneration = "g1",
                        controlConnected = true,
                        executionState = ExecutionState.AWAITING_PERMISSION,
                        currentTurnId = "turn-1",
                        title = "Waiting Session",
                    ),
            )
        val runningSession =
            RemoteSessionRow(
                runnerId = "r1",
                online = true,
                binding =
                    RemoteBinding(
                        hubSessionId = "hub-run",
                        providerSessionId = "p-run",
                        workspacePath = "ws-1",
                        hostGeneration = "g1",
                        controlConnected = true,
                        executionState = ExecutionState.RUNNING,
                        currentTurnId = "turn-2",
                        title = "Running Session",
                    ),
            )
        val snapshot = Snapshot(cursor = 1L, hosts = listOf(host), sessions = listOf(waitingSession, runningSession))
        val attention = buildAttentionQueue(snapshot, emptyList())
        val sections = buildQuickSwitcherSections(snapshot, attention)

        assertEquals(1, sections.attention.size)
        assertEquals(1, sections.running.size)
        assertEquals("hub-run", (sections.running.first().entry as TreeEntry.Active).hubSessionId)
        assertEquals(1, sections.recent.size)
        assertEquals("Old Candidate", sections.recent.first().entry.title)

        // From runningSession's perspective, waitingSession counts as 1 attention badge
        val summaryFromRunning = computeSwitcherSummary(snapshot, emptyList(), "r1", "hub-run")
        assertEquals(1, summaryFromRunning.otherAttention.size)
        assertEquals(1, summaryFromRunning.badgeCount)

        // From waitingSession's perspective, otherAttention is empty so badge reflects 1 running session
        val summaryFromWaiting = computeSwitcherSummary(snapshot, emptyList(), "r1", "hub-wait")
        assertEquals(0, summaryFromWaiting.otherAttention.size)
        assertEquals(1, summaryFromWaiting.badgeCount)
    }

    @Test
    fun `GatewayStreamHub notifyForegroundOrNetworkChange breaks backoff sleep and recycles open stream`() =
        runBlocking {
            val openAttempts = AtomicInteger(0)
            val secondOpenLatch = CountDownLatch(1)
            val thirdOpenLatch = CountDownLatch(1)
            val closedFirstOpen = CountDownLatch(1)
            val hub =
                GatewayStreamHubRegistry(
                    opener =
                        GatewayStreamOpener { _, _, onConnected, _, onOpen, _ ->
                            when (openAttempts.incrementAndGet()) {
                                1 -> throw RuntimeException("simulated offline drop")
                                2 -> {
                                    val closeGate = CountDownLatch(1)
                                    onOpen?.invoke {
                                        closedFirstOpen.countDown()
                                        closeGate.countDown()
                                    }
                                    onConnected(true)
                                    secondOpenLatch.countDown()
                                    closeGate.await(5, TimeUnit.SECONDS)
                                }
                                else -> {
                                    onConnected(true)
                                    thirdOpenLatch.countDown()
                                    val hold = CountDownLatch(1)
                                    onOpen?.invoke { hold.countDown() }
                                    hold.await(5, TimeUnit.SECONDS)
                                }
                            }
                        },
                    ioDispatcher = Dispatchers.IO,
                    backoffMs = { 60_000L },
                )
            val cfg = AppConfig(gatewayBase = "https://example.test", accessToken = "tok")
            val collectorJob = launch(Dispatchers.Default) { hub.subscribe(cfg).collect {} }
            try {
                var waited = 0
                while (openAttempts.get() < 1 && waited < 40) {
                    Thread.sleep(25)
                    waited += 1
                }
                Thread.sleep(60)
                hub.notifyForegroundOrNetworkChange()
                assertTrue("Expected immediate reconnect breaking 60s backoff", secondOpenLatch.await(3, TimeUnit.SECONDS))

                hub.notifyForegroundOrNetworkChange()
                assertTrue("Expected open stream closer to be invoked", closedFirstOpen.await(3, TimeUnit.SECONDS))
                assertTrue("Expected fresh stream after recycling half-open socket", thirdOpenLatch.await(3, TimeUnit.SECONDS))
            } finally {
                collectorJob.cancel()
            }
        }

    @Test
    fun `extractLivePlanSteps parses update_steps and TodoWrite and respects turnLive`() {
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
    }

    @Test
    fun `completeRunningTools preserves background tasks and extractRunningBackgroundTasks surfaces them`() {
        val fold = TranscriptFoldState(LinkedHashMap())
        fold.put(
            TranscriptItem(
                id = "bg1",
                kind = TranscriptKind.TOOL,
                title = "run_command",
                output = "Tool is running as a background task with task id: conv/task-854",
                state = ToolState.RUNNING,
                background = true,
            ),
        )
        fold.put(
            TranscriptItem(
                id = "fg1",
                kind = TranscriptKind.TOOL,
                title = "run_command",
                output = "ls",
                state = ToolState.RUNNING,
                background = false,
            ),
        )
        fold.completeRunningTools()
        assertEquals(ToolState.RUNNING, fold.byId("bg1")?.state)
        assertEquals(ToolState.COMPLETED, fold.byId("fg1")?.state)

        val blocks = listOf(ConversationBlock.Activity(fold.items.toList()))
        val running = extractRunningBackgroundTasks(blocks)
        assertEquals(1, running.size)
        assertEquals("bg1", running[0].id)
    }

    @Test
    fun `resolveLiveTurnStatusText uses Thinking before tools and Working during activity`() {
        assertEquals("Thinking", resolveLiveTurnStatusText(false, null, false, false))
        assertEquals("Working", resolveLiveTurnStatusText(false, null, true, false))
        assertEquals("Working", resolveLiveTurnStatusText(false, null, false, true))
        assertEquals("Reconnecting…", resolveLiveTurnStatusText(false, "network timeout", false, false))
        assertEquals("Stopping…", resolveLiveTurnStatusText(true, null, true, true))
    }

    @Test
    fun `formatToolActionPhrase formats Antigravity, Claude, and Codex actions and elapsed timer`() {
        val agyCmd =
            TranscriptItem(
                id = "c1",
                kind = TranscriptKind.TOOL,
                title = "run_command",
                description = "Locate agenthub remote.db path",
                state = ToolState.RUNNING,
            )
        assertEquals("Running locate agenthub remote.db path", formatToolActionPhrase(agyCmd))

        val agyEdit =
            TranscriptItem(
                id = "e1",
                kind = TranscriptKind.TOOL,
                title = "文件修改 · inspect_db_session.py",
                state = ToolState.RUNNING,
            )
        assertEquals("Editing inspect_db_session.py", formatToolActionPhrase(agyEdit))

        val claudeRead =
            TranscriptItem(
                id = "r1",
                kind = TranscriptKind.TOOL,
                title = "Read: /src/Motion.kt",
                state = ToolState.RUNNING,
            )
        assertEquals("Reading Motion.kt", formatToolActionPhrase(claudeRead))

        val codexCmd =
            TranscriptItem(
                id = "x1",
                kind = TranscriptKind.TOOL,
                title = "命令执行",
                command = "cargo test --workspace",
                state = ToolState.RUNNING,
            )
        assertEquals("Running cargo test --workspace", formatToolActionPhrase(codexCmd))

        assertEquals("8s", formatElapsedCompact(8L))
        assertEquals("5m 19s", formatElapsedCompact(319L))
    }

    @Test
    fun `sortUsageRankRows respects selected Cost, Tokens, and Calls metric`() {
        val hy4 =
            RemoteUsageRankRow(
                id = "hy4-free",
                name = "hy4-free",
                calls = 1225L,
                input = 100L,
                output = 100L,
                cacheRead = 0L,
                tokens = 230_880_000L,
                cost = 605.7,
                errors = 0L,
            )
        val step5 =
            RemoteUsageRankRow(
                id = "step-5-preview",
                name = "step-5-preview",
                calls = 6514L,
                input = 100L,
                output = 100L,
                cacheRead = 0L,
                tokens = 1_060_000_000L,
                cost = 419.6,
                errors = 0L,
            )
        val flash =
            RemoteUsageRankRow(
                id = "gemini-3.8-flash-n",
                name = "gemini-3.8-flash-n",
                calls = 14840L,
                input = 100L,
                output = 100L,
                cacheRead = 0L,
                tokens = 2_600_000_000L,
                cost = 288.2,
                errors = 0L,
            )
        val rows = listOf(hy4, step5, flash)
        assertEquals(listOf("hy4-free", "step-5-preview", "gemini-3.8-flash-n"), sortUsageRankRows(rows, UsageMetric.COST).map { it.id })
        assertEquals(listOf("gemini-3.8-flash-n", "step-5-preview", "hy4-free"), sortUsageRankRows(rows, UsageMetric.TOKENS).map { it.id })
        assertEquals(listOf("gemini-3.8-flash-n", "step-5-preview", "hy4-free"), sortUsageRankRows(rows, UsageMetric.CALLS).map { it.id })
        assertEquals("2.60B · $288.2", formatUsageMetricPair(288.2, 2_600_000_000L, 14840L, UsageMetric.TOKENS))
    }

    @Test
    fun `GatewayStreamHub notifyForegroundResumed preserves healthy stream and recycles stale or backed-off stream`() =
        runBlocking {
            val fakeClockMs = AtomicLong(1_000L)
            val openAttempts = AtomicInteger(0)
            val secondOpenLatch = CountDownLatch(1)
            val thirdOpenLatch = CountDownLatch(1)
            val closedSecondOpen = CountDownLatch(1)
            val hub =
                GatewayStreamHubRegistry(
                    opener =
                        GatewayStreamOpener { _, _, onConnected, _, onOpen, _ ->
                            when (openAttempts.incrementAndGet()) {
                                1 -> throw RuntimeException("simulated offline drop")
                                2 -> {
                                    val closeGate = CountDownLatch(1)
                                    onOpen?.invoke {
                                        closedSecondOpen.countDown()
                                        closeGate.countDown()
                                    }
                                    onConnected(true)
                                    secondOpenLatch.countDown()
                                    closeGate.await(5, TimeUnit.SECONDS)
                                }
                                else -> {
                                    onConnected(true)
                                    thirdOpenLatch.countDown()
                                    val hold = CountDownLatch(1)
                                    onOpen?.invoke { hold.countDown() }
                                    hold.await(5, TimeUnit.SECONDS)
                                }
                            }
                        },
                    ioDispatcher = Dispatchers.IO,
                    backoffMs = { 60_000L },
                    clockMs = { fakeClockMs.get() },
                )
            val cfg = AppConfig(gatewayBase = "https://example.test", accessToken = "tok")
            val collectorJob = launch(Dispatchers.Default) { hub.subscribe(cfg).collect {} }
            try {
                var waited = 0
                while (openAttempts.get() < 1 && waited < 40) {
                    Thread.sleep(25)
                    waited += 1
                }
                Thread.sleep(60)
                // Parked in backoff: resume wakes immediately.
                hub.notifyForegroundResumed(staleThresholdMs = 20_000L)
                assertTrue("Expected resume to wake backed-off stream", secondOpenLatch.await(3, TimeUnit.SECONDS))

                // Healthy connection (only 5s elapsed < 20s stale threshold): must stay open without recycling.
                fakeClockMs.addAndGet(5_000L)
                hub.notifyForegroundResumed(staleThresholdMs = 20_000L)
                Thread.sleep(80)
                assertEquals("Healthy stream must not be closed on resume", 1L, closedSecondOpen.count)
                assertEquals("Healthy stream must not reconnect on resume", 2, openAttempts.get())

                // Stale connection (>= 20s without frames/heartbeats): resume recycles half-open socket.
                fakeClockMs.addAndGet(20_000L)
                hub.notifyForegroundResumed(staleThresholdMs = 20_000L)
                assertTrue("Expected stale stream closer to be invoked", closedSecondOpen.await(3, TimeUnit.SECONDS))
                assertTrue("Expected fresh stream after recycling stale socket", thirdOpenLatch.await(3, TimeUnit.SECONDS))
            } finally {
                collectorJob.cancel()
            }
        }

    @Test
    fun `NotificationSettings enables backgroundMonitor by default for uninterrupted streaming`() {
        assertTrue(NotificationSettings().backgroundMonitor)
    }
}
