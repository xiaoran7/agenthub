package com.agentplatform.mobile

import com.agentplatform.mobile.data.AppConfig
import com.agentplatform.mobile.data.EffortLevel
import com.agentplatform.mobile.data.ExecutionState
import com.agentplatform.mobile.data.GatewayException
import com.agentplatform.mobile.data.GatewayStreamHubRegistry
import com.agentplatform.mobile.data.GatewayStreamSignal
import com.agentplatform.mobile.data.PermissionMode
import com.agentplatform.mobile.data.RemoteBinding
import com.agentplatform.mobile.data.RemoteCommandRecord
import com.agentplatform.mobile.data.SseFrame
import com.agentplatform.mobile.data.SseLineParser
import com.agentplatform.mobile.notify.AgentMonitorService
import com.agentplatform.mobile.notify.AgentNotifications
import com.agentplatform.mobile.notify.NotificationActionReceiver
import com.agentplatform.mobile.notify.NotificationSettings
import com.agentplatform.mobile.ui.OptimisticPrompt
import com.agentplatform.mobile.ui.TranscriptItem
import com.agentplatform.mobile.ui.TranscriptKind
import com.agentplatform.mobile.ui.TurnSeed
import com.agentplatform.mobile.ui.filterPendingOptimisticPrompts
import com.agentplatform.mobile.ui.forSession
import com.agentplatform.mobile.ui.isIndeterminateCommandFailure
import com.agentplatform.mobile.ui.publishedCommandBinding
import com.agentplatform.mobile.ui.rebaseUnseededOptimisticPrompts
import com.agentplatform.mobile.ui.shouldApplyAsyncNavigation
import java.net.SocketTimeoutException
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import kotlinx.coroutines.withTimeoutOrNull
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class DomainCFixesTest {

    @Test
    fun `H6 TurnSeed forSession binds strictly to targetSessionKey and navigationEpoch blocks stale switch`() {
        val seed =
            TurnSeed(
                targetSessionKey = "runner_1/hub_target",
                effort = EffortLevel.HIGH,
                model = "claude-sonnet-4-6",
                permissionMode = PermissionMode.ACCEPT_EDITS,
                permissionTouched = true,
            )

        assertNotNull(seed.forSession("runner_1/hub_target"))
        assertNull(seed.forSession("runner_1/hub_other"))
        assertNull(seed.forSession("runner_2/hub_target"))

        assertTrue(shouldApplyAsyncNavigation(launchEpoch = 4L, currentEpoch = 4L))
        assertFalse(shouldApplyAsyncNavigation(launchEpoch = 4L, currentEpoch = 5L))
    }

    @Test
    fun `initial prompt waits for a published native binding in the current generation`() {
        val pending =
            RemoteBinding(
                hubSessionId = "hub-new",
                providerSessionId = "",
                workspacePath = "ws-test",
                hostGeneration = "generation-2",
                controlConnected = true,
                executionState = ExecutionState.IDLE,
                currentTurnId = null,
            )
        val published = pending.copy(providerSessionId = "native-new")
        val previous = published.copy(hostGeneration = "generation-1")

        assertNull(publishedCommandBinding("generation-2", null, null))
        assertNull(publishedCommandBinding("generation-2", null, pending))
        assertNull(publishedCommandBinding("generation-2", null, previous))
        assertEquals(published, publishedCommandBinding("generation-2", null, published))
        assertEquals(published, publishedCommandBinding("generation-2", published, previous))
        val released = published.copy(controlConnected = false)
        assertEquals(released, publishedCommandBinding("generation-2", released, published))
    }

    @Test
    fun `M8 optimistic prompt seeded guard prevents historical rows from wiping unseeded bubble`() {
        val unseededPrompt =
            OptimisticPrompt(
                id = "opt-1",
                text = "检查状态",
                neededUserRows = 1,
                createdAt = 1_000L,
                clientCmdId = "cmd-1",
                createdUnseeded = true,
            )
        val historicalItems =
            listOf(
                TranscriptItem(id = "h-1", kind = TranscriptKind.USER, text = "历史提问1"),
                TranscriptItem(id = "h-2", kind = TranscriptKind.ASSISTANT, text = "历史回答1"),
                TranscriptItem(id = "h-3", kind = TranscriptKind.USER, text = "历史提问2"),
            )

        // While seeded == false, historical userRowCount (2 >= 1) MUST NOT wipe out unseededPrompt
        val pendingWhileUnseeded =
            filterPendingOptimisticPrompts(
                prompts = listOf(unseededPrompt),
                baseConversation = historicalItems,
                commands = emptyList(),
                seeded = false,
            )
        assertEquals(1, pendingWhileUnseeded.size)

        // Accepted receipt alone must NOT wipe the optimistic bubble before the user row actually
        // lands in the transcript (otherwise the bubble vanishes during Codex/MCP startup).
        val acceptedRecord =
            RemoteCommandRecord.parse(
                JSONObject()
                    .put(
                        "command",
                        JSONObject()
                            .put("client_cmd_id", "cmd-1")
                            .put("hub_session_id", "hub-1")
                            .put("command", JSONObject().put("action", "send_prompt").put("text", "检查状态")),
                    )
                    .put(
                        "receipt",
                        JSONObject()
                            .put("status", "accepted")
                            .put("result", JSONObject().put("turn", JSONObject().put("id", "turn-1"))),
                    ),
            )
        assertEquals(
            1,
            filterPendingOptimisticPrompts(
                prompts = listOf(unseededPrompt),
                baseConversation = historicalItems,
                commands = listOf(acceptedRecord),
                seeded = false,
            ).size,
        )
        assertTrue(
            filterPendingOptimisticPrompts(
                prompts = listOf(unseededPrompt),
                baseConversation = historicalItems + TranscriptItem(id = "user:turn-1", kind = TranscriptKind.USER, text = "检查状态"),
                commands = listOf(acceptedRecord),
                seeded = false,
            ).isEmpty(),
        )

        // If HTTP command is still in flight when seed finishes with 2 historical user rows, rebase to 3
        val rebased = rebaseUnseededOptimisticPrompts(listOf(unseededPrompt), seededUserRowCount = 2)
        assertEquals(3, rebased.single().neededUserRows)
        assertFalse(rebased.single().createdUnseeded)
        assertEquals(
            1,
            filterPendingOptimisticPrompts(rebased, historicalItems, emptyList(), seeded = true).size,
        )
        assertTrue(
            filterPendingOptimisticPrompts(
                rebased,
                historicalItems + TranscriptItem(id = "u-new", kind = TranscriptKind.USER, text = "检查状态"),
                emptyList(),
                seeded = true,
            ).isEmpty(),
        )
    }

    @Test
    fun `M8 indeterminate command error classification distinguishes timeout and IO from deterministic 4xx`() {
        assertTrue(isIndeterminateCommandFailure(SocketTimeoutException("Read timed out")))
        assertTrue(isIndeterminateCommandFailure(GatewayException(502, "gateway_unavailable")))
        assertTrue(isIndeterminateCommandFailure(GatewayException(408, "request_timeout")))
        assertFalse(isIndeterminateCommandFailure(GatewayException(400, "invalid_prompt")))
        assertFalse(isIndeterminateCommandFailure(GatewayException(409, "native_writer_busy")))
        assertFalse(isIndeterminateCommandFailure(GatewayException(0, "not_configured")))
    }

    @Test
    fun `M9 GatewayStreamHub shares single underlying stream across foreground and background subscribers and closes on zero refs`() =
        runBlocking {
            withTimeout(10_000) {
                val openCount = AtomicInteger(0)
                val closedLatch = CountDownLatch(1)
                val releaseStream = CountDownLatch(1)
                val sub1Frames = CompletableDeferred<SseFrame>()
                val sub2Frames = CompletableDeferred<SseFrame>()

                val hub =
                    GatewayStreamHubRegistry(
                        ioDispatcher = Dispatchers.Default,
                        backoffMs = { 20L },
                        opener = { _, after, onConnected, onFrame, onOpen, shouldContinue ->
                            openCount.incrementAndGet()
                            onOpen?.invoke {
                                closedLatch.countDown()
                                releaseStream.countDown()
                            }
                            onConnected(true)
                            onFrame(SseFrame(event = "cursor", cursor = if (after == 0L) 25L else after, runnerId = null))
                            while (shouldContinue() && !releaseStream.await(15, TimeUnit.MILLISECONDS)) {
                                if (!sub1Frames.isCompleted || !sub2Frames.isCompleted) {
                                    onFrame(SseFrame(event = "remote", cursor = 26L, runnerId = "r1"))
                                }
                            }
                        },
                    )

                val cfg = AppConfig(gatewayBase = "http://127.0.0.1:8787", developmentUserId = "u1")

                val job1 =
                    launch(Dispatchers.Default) {
                        hub.subscribe(cfg).collect { sig ->
                            if (sig is GatewayStreamSignal.Frame && !sub1Frames.isCompleted) {
                                sub1Frames.complete(sig.frame)
                            }
                        }
                    }
                val job2 =
                    launch(Dispatchers.Default) {
                        hub.subscribe(cfg).collect { sig ->
                            if (sig is GatewayStreamSignal.Frame && !sub2Frames.isCompleted) {
                                sub2Frames.complete(sig.frame)
                            }
                        }
                    }

                assertEquals(26L, sub1Frames.await().cursor)
                assertEquals(26L, sub2Frames.await().cursor)
                assertEquals(1, openCount.get())
                assertEquals(1, hub.activeEntryCount())

                // Cancelling foreground subscriber keeps stream open for background subscriber
                job2.cancel()
                job2.join()
                assertEquals(1, hub.activeEntryCount())
                assertEquals(1L, closedLatch.count)

                // Cancelling last subscriber closes underlying stream and removes hub entry
                job1.cancel()
                job1.join()
                assertEquals(0, hub.activeEntryCount())
                assertTrue(closedLatch.await(3, TimeUnit.SECONDS))
            }
        }

    @Test
    fun `GatewayStreamHub delivers the end of a burst before reconnecting beyond it`() =
        runBlocking {
            val lastCursor = 512L
            val firstDelivered = CountDownLatch(1)
            val lastDelivered = CompletableDeferred<Long>()
            val resumedAfter = CompletableDeferred<Long>()
            val received = mutableListOf<Long>()
            val opens = AtomicInteger()
            val hub =
                GatewayStreamHubRegistry(
                    backoffMs = { 10L },
                    opener = { _, after, onConnected, onFrame, _, _ ->
                        if (opens.incrementAndGet() == 1) {
                            onConnected(true)
                            onFrame(SseFrame(event = "remote", cursor = 1L, runnerId = "r1"))
                            check(firstDelivered.await(3, TimeUnit.SECONDS))
                            for (cursor in 2L..lastCursor) {
                                onFrame(SseFrame(event = "remote", cursor = cursor, runnerId = "r1"))
                            }
                        } else {
                            resumedAfter.complete(after)
                        }
                        onConnected(false)
                    },
                )
            val config = AppConfig(gatewayBase = "http://127.0.0.1:8787", developmentUserId = "u1")
            val subscriber =
                launch {
                    hub.subscribe(config).collect { signal ->
                        if (signal is GatewayStreamSignal.Frame) {
                            val cursor = signal.frame.cursor
                            received += cursor
                            if (cursor == 1L) {
                                firstDelivered.countDown()
                                delay(300L)
                            }
                            if (cursor == lastCursor) lastDelivered.complete(cursor)
                        }
                    }
                }
            try {
                assertEquals(lastCursor, withTimeout(5_000) { resumedAfter.await() })
                assertEquals(lastCursor, withTimeoutOrNull(2_000) { lastDelivered.await() })
                assertEquals((1L..lastCursor).toList(), received)
            } finally {
                subscriber.cancel()
            }
        }

    @Test
    fun `M9 GatewayStreamHub resets cursor to 0 on cursor rollback and HTTP 400`() =
        runBlocking {
            withTimeout(10_000) {
                val seenAfterParams = java.util.Collections.synchronizedList(mutableListOf<Long>())
                val allDone = CompletableDeferred<Unit>()
                val parser = SseLineParser()
                assertNull(parser.feedLine(": cursor 0"))
                assertEquals(12L, parser.feedLine(": cursor 12")?.cursor)

                var call = 0
                val hub =
                    GatewayStreamHubRegistry(
                        ioDispatcher = Dispatchers.Default,
                        backoffMs = { 5L },
                        opener = { _, after, onConnected, onFrame, _, _ ->
                            seenAfterParams.add(after)
                            call += 1
                            when (call) {
                                1 -> {
                                    onConnected(true)
                                    onFrame(SseFrame(event = "cursor", cursor = 50L, runnerId = null))
                                }
                                2 -> {
                                    onConnected(true)
                                    onFrame(SseFrame(event = "cursor", cursor = 3L, runnerId = null))
                                }
                                3 -> {
                                    onConnected(true)
                                    onFrame(SseFrame(event = "remote", cursor = 88L, runnerId = "r1"))
                                }
                                4 -> {
                                    throw GatewayException(400, "invalid_cursor")
                                }
                                else -> {
                                    onConnected(true)
                                    allDone.complete(Unit)
                                }
                            }
                        },
                    )

                val cfg = AppConfig(gatewayBase = "http://127.0.0.1:8788", developmentUserId = "u1")
                val resyncCount = AtomicInteger(0)
                val job =
                    launch(Dispatchers.Default) {
                        hub.subscribe(cfg).collect { sig ->
                            if (sig === GatewayStreamSignal.Resync) resyncCount.incrementAndGet()
                        }
                    }
                allDone.await()
                job.cancel()
                job.join()

                assertEquals(listOf(0L, 50L, 0L, 88L, 0L), seenAfterParams.take(5))
                assertTrue(resyncCount.get() >= 2)
            }
        }

    @Test
    fun `L4 NotificationActionReceiver quickReplyClientCmdId is deterministic within 2-minute bucket`() {
        val t0 = 1_700_000_040_000L // inside bucket 14166667
        val id1 =
            NotificationActionReceiver.quickReplyClientCmdId(
                runnerId = "r1",
                hubSessionId = "hub1",
                hostGeneration = "gen1",
                replyText = "  继续执行  ",
                nowEpochMs = t0,
            )
        val id2 =
            NotificationActionReceiver.quickReplyClientCmdId(
                runnerId = "r1",
                hubSessionId = "hub1",
                hostGeneration = "gen1",
                replyText = "继续执行",
                nowEpochMs = t0 + 15_000L,
            )
        assertEquals(id1, id2)
        assertTrue(id1.startsWith("notif-reply-"))

        val nextWindowId =
            NotificationActionReceiver.quickReplyClientCmdId(
                runnerId = "r1",
                hubSessionId = "hub1",
                hostGeneration = "gen1",
                replyText = "继续执行",
                nowEpochMs = t0 + 120_000L,
            )
        assertNotEquals(id1, nextWindowId)

        val differentTextId =
            NotificationActionReceiver.quickReplyClientCmdId(
                runnerId = "r1",
                hubSessionId = "hub1",
                hostGeneration = "gen1",
                replyText = "先暂停",
                nowEpochMs = t0,
            )
        assertNotEquals(id1, differentTextId)
    }

    @Test
    fun `GatewayStreamHub delivers Connected state without race across concurrent and late subscribers`() =
        runBlocking {
            withTimeout(10_000) {
                val releaseStream = CompletableDeferred<Unit>()
                val streamStarted = CompletableDeferred<Unit>()
                val hub =
                    GatewayStreamHubRegistry(
                        ioDispatcher = Dispatchers.Default,
                        backoffMs = { 5L },
                        opener = { _, _, onConnected, _, _, _ ->
                            onConnected(true)
                            streamStarted.complete(Unit)
                            runBlocking { releaseStream.await() }
                        },
                    )
                val cfg = AppConfig(gatewayBase = "http://127.0.0.1:8789", developmentUserId = "u1")
                val firstConnected = CompletableDeferred<Boolean>()
                val firstJob =
                    launch(Dispatchers.Default) {
                        hub.subscribe(cfg).collect { sig ->
                            if (sig is GatewayStreamSignal.Connected && sig.connected && !firstConnected.isCompleted) {
                                firstConnected.complete(true)
                            }
                        }
                    }

                assertTrue(firstConnected.await())
                streamStarted.await()
                assertTrue(hub.isConnected(cfg))
                assertTrue(hub.isAnyConnected())

                val lateConnected = CompletableDeferred<GatewayStreamSignal.Connected>()
                val lateJob =
                    launch(Dispatchers.Default) {
                        hub.subscribe(cfg).collect { sig ->
                            if (sig is GatewayStreamSignal.Connected && sig.connected && !lateConnected.isCompleted) {
                                lateConnected.complete(sig)
                            }
                        }
                    }
                val lateSignal = lateConnected.await()
                assertTrue(lateSignal.connected)
                assertFalse(lateSignal.reconnected)

                releaseStream.complete(Unit)
                lateJob.cancel()
                firstJob.cancel()
                lateJob.join()
                firstJob.join()
                assertFalse(hub.isConnected(cfg))
            }
        }

    @Test
    fun `monitor notification text reflects gateway and ntfy states without false reconnect`() {
        assertEquals(
            "正在连接 Gateway…",
            AgentNotifications.formatMonitorNotificationText(
                AgentNotifications.MonitorNotificationState(
                    gatewayEnabled = true,
                    gatewayConnected = false,
                    gatewayEverConnected = false,
                ),
            ),
        )
        assertEquals(
            "已连接 Gateway，随时推送审批与完成通知",
            AgentNotifications.formatMonitorNotificationText(
                AgentNotifications.MonitorNotificationState(
                    gatewayEnabled = true,
                    gatewayConnected = true,
                    gatewayEverConnected = true,
                ),
            ),
        )
        assertEquals(
            "正在重新连接 Gateway…",
            AgentNotifications.formatMonitorNotificationText(
                AgentNotifications.MonitorNotificationState(
                    gatewayEnabled = true,
                    gatewayConnected = false,
                    gatewayEverConnected = true,
                ),
            ),
        )
        assertEquals(
            "已连接 ntfy 推送通道，等待远端消息",
            AgentNotifications.formatMonitorNotificationText(
                AgentNotifications.MonitorNotificationState(
                    gatewayEnabled = false,
                    gatewayConnected = false,
                    ntfyEnabled = true,
                    ntfyConnected = true,
                    ntfyEverConnected = true,
                ),
            ),
        )
        assertEquals(
            "已连接 Gateway 与 ntfy，随时推送审批与完成通知",
            AgentNotifications.formatMonitorNotificationText(
                AgentNotifications.MonitorNotificationState(
                    gatewayEnabled = true,
                    gatewayConnected = true,
                    gatewayEverConnected = true,
                    ntfyEnabled = true,
                    ntfyConnected = true,
                    ntfyEverConnected = true,
                ),
            ),
        )

        val base = NotificationSettings(ntfyEnabled = true, ntfyServer = "https://ntfy.sh/", ntfyTopic = "demo")
        val same = base.copy(ntfyServer = "https://ntfy.sh")
        val diff = base.copy(ntfyTopic = "demo2")
        assertEquals(AgentMonitorService.fingerprintNtfy(base), AgentMonitorService.fingerprintNtfy(same))
        assertNotEquals(AgentMonitorService.fingerprintNtfy(base), AgentMonitorService.fingerprintNtfy(diff))
    }
}
