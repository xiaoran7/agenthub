package com.agentplatform.mobile.ui

import com.agentplatform.mobile.AppUiState
import com.agentplatform.mobile.data.AppConfig
import com.agentplatform.mobile.data.ApprovalSuppressionTracker
import com.agentplatform.mobile.data.DiscoveryCandidate
import com.agentplatform.mobile.data.EngineKind
import com.agentplatform.mobile.data.ExecutionState
import com.agentplatform.mobile.data.GatewayException
import com.agentplatform.mobile.data.HostDevice
import com.agentplatform.mobile.data.HostHello
import com.agentplatform.mobile.data.PendingApproval
import com.agentplatform.mobile.data.QueuedPromptDraft
import com.agentplatform.mobile.data.RemoteBinding
import com.agentplatform.mobile.data.RemoteEvent
import com.agentplatform.mobile.data.RemoteEventFastParser
import com.agentplatform.mobile.data.RemoteSessionRow
import com.agentplatform.mobile.data.Snapshot
import com.agentplatform.mobile.data.applyLiveApprovalEvent
import com.agentplatform.mobile.data.describeGatewayError
import com.agentplatform.mobile.data.readCappedBytes
import com.agentplatform.mobile.notify.SessionNotificationMonitor
import java.io.ByteArrayInputStream
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class QaFullRemediationTest {
    @Test
    fun readCappedBytesThrowsResponseTooLargeWithActionableCopy() {
        val payload = ByteArray(1024) { 'a'.code.toByte() }
        val err =
            runCatching { readCappedBytes(ByteArrayInputStream(payload), maxBytes = 256) }
                .exceptionOrNull() as GatewayException
        assertEquals(413, err.status)
        assertEquals("response_too_large", err.code)
        assertTrue(describeGatewayError(err).contains("单页数据过大"))
    }

    @Test
    fun fastParserDecodesServerHasMoreIntoMayHaveMore() {
        val raw = """{"events":[],"has_more":true}""".toByteArray(Charsets.UTF_8)
        val page = RemoteEventFastParser.parseEventsPageBytes(raw, raw.size)
        assertTrue(page.mayHaveMore)
        assertFalse(page.truncated)
    }

    @Test
    fun liveApprovalEventsAndSuppressionKeepSnapshotSynchronized() {
        val runner = "dev_runner_1"
        val host =
            HostDevice(
                runnerId = runner,
                online = true,
                revoked = false,
                hello =
                    HostHello(
                        hostGeneration = "gen-1",
                        deviceName = "xiaotang",
                        provider = "codex",
                        workspaces = listOf("ws-demo-0000000000000001"),
                        candidates = emptyList(),
                        pendingApprovals = 0,
                        pendingQuestions = 0,
                    ),
            )
        var snapshot = Snapshot(cursor = 0L, hosts = listOf(host), sessions = emptyList())
        val apprJson =
            JSONObject()
                .put("approval_id", "appr-claude-write-1")
                .put("hub_session_id", "hub-1")
                .put("host_generation", "gen-1")
                .put("turn_id", "t1")
                .put("can_approve", true)
                .put("can_decline", true)
                .put("tool_name", "Write")
                .put("path", "[local_path_redacted]")

        val reqEv =
            RemoteEvent(
                cursor = 10L,
                runnerId = runner,
                payload =
                    JSONObject()
                        .put("type", "event")
                        .put(
                            "event",
                            JSONObject()
                                .put("kind", "approval_requested")
                                .put("host_generation", "gen-1")
                                .put("hub_session_id", "hub-1")
                                .put("approval_id", "appr-claude-write-1")
                                .put("approval", apprJson),
                        ),
            )
        snapshot = applyLiveApprovalEvent(snapshot, runner, reqEv)
        assertEquals(1, snapshot.host(runner)?.hello?.pendingApprovalsList?.size)

        // Suppression filters out stale refresh snapshots carrying the already-approved id
        val tracker = ApprovalSuppressionTracker(ttlMs = 10_000L)
        tracker.markResolved(runner, "appr-claude-write-1", nowMs = 1_000L)
        val filtered = tracker.filter(snapshot, nowMs = 2_000L)
        assertEquals(0, filtered.host(runner)?.hello?.pendingApprovalsList?.size)

        // Receipt clears it permanently from snapshot
        val receiptEv =
            RemoteEvent(
                cursor = 11L,
                runnerId = runner,
                payload =
                    JSONObject()
                        .put("type", "receipt")
                        .put(
                            "receipt",
                            JSONObject()
                                .put("client_cmd_id", "cmd-1")
                                .put("hub_session_id", "hub-1")
                                .put("status", "accepted")
                                .put(
                                    "result",
                                    JSONObject()
                                        .put("approval_id", "appr-claude-write-1")
                                        .put("response_sent", true),
                                ),
                        ),
            )
        snapshot = applyLiveApprovalEvent(snapshot, runner, receiptEv)
        assertEquals(0, snapshot.host(runner)?.hello?.pendingApprovalsList?.size)
    }

    @Test
    fun queuedBubbleDeduplicatesAgainstItemPrefixedPendingUserRow() {
        val draft =
            QueuedPromptDraft(
                text = "draw a pelican riding a bicycle",
                hostGeneration = "gen-1",
                clientCmdId = "cmd-retry-1",
                submission = JSONObject().put("action", "send_prompt"),
            )
        val bubble =
            InlineQueuedBubble(
                draft = draft,
                text = draft.text,
                status = UserMessageStatus.SENDING,
                detail = "发送中…",
            )
        val baseWithItemPending =
            FlattenedTranscript(
                rows =
                    listOf(
                        TranscriptRow.UserRow(
                            key = "item:pending:cmd-retry-1",
                            text = draft.text,
                            sending = true,
                            topSpacingDp = 0,
                        ),
                    ),
                blockStartRowIndex = intArrayOf(0),
            )
        assertTrue(isQueuedBubbleAlreadyRendered(baseWithItemPending, emptyList(), bubble))
        val flattened = appendPendingPromptsToFlattened(baseWithItemPending, emptyList(), bubble)
        assertEquals(1, flattened.rows.size)
    }

    @Test
    fun claudeCodeLabelAndNotificationRedactionAreConsistent() {
        assertEquals("Claude Code", EngineKind.CLAUDE_CODE.label)
        assertEquals(
            "Write （本机路径已隐藏）",
            SessionNotificationMonitor.sanitizeNotificationText("Write [local_path_redacted]"),
        )
    }

    @Test
    fun launchDraftKeySeparatesNewAndResumeDraftsPerRunner() {
        assertEquals("__launch__/r1", launchDraftKey("r1"))
        assertEquals("__launch_resume__/r1/claude_abc", launchDraftKey("r1", "claude_abc"))
    }

    @Test
    fun activeSessionsOverviewRetainsCachedWorkWhenOfflineStale() {
        val binding =
            RemoteBinding(
                hubSessionId = "hub-1",
                providerSessionId = "claude_real_1",
                workspacePath = "ws-demo-0000000000000001",
                hostGeneration = "gen-1",
                controlConnected = true,
                executionState = ExecutionState.RUNNING,
                currentTurnId = "t1",
                title = "pelican",
            )
        val candidate =
            DiscoveryCandidate(
                providerSessionId = "codex-desk-1",
                workspacePath = "ws-demo-0000000000000001",
                title = "desktop job",
                lastActivityAtMs = 1_000L,
                resumable = false,
                model = null,
                totalTokens = null,
                provider = "codex",
                executionState = ExecutionState.RUNNING,
            )
        val offlineSnapshot =
            Snapshot(
                cursor = 0L,
                hosts =
                    listOf(
                        HostDevice(
                            runnerId = "r1",
                            online = false,
                            revoked = false,
                            hello =
                                HostHello(
                                    hostGeneration = "gen-1",
                                    deviceName = "xiaotang",
                                    provider = "codex",
                                    workspaces = listOf("ws-demo-0000000000000001"),
                                    candidates = listOf(candidate),
                                    pendingApprovals = 0,
                                    pendingQuestions = 0,
                                ),
                        ),
                    ),
                sessions = listOf(RemoteSessionRow(runnerId = "r1", online = false, binding = binding)),
            )
        // Default online view hides offline sessions
        assertEquals(0, buildActiveSessionsOverview(offlineSnapshot, emptyList()).totalCount)
        // Offline stale view preserves cached running work with clear labels
        val staleView = buildActiveSessionsOverview(offlineSnapshot, emptyList(), includeOfflineStale = true)
        assertEquals(2, staleView.running.size)
        assertTrue(staleView.running.all { it.stateLabel.startsWith("离线缓存") })
    }

    @Test
    fun coldStartWithSavedCredentialStartsInRestoringSessionState() {
        val cfg = AppConfig(gatewayBase = "https://platform.tannerlab.xyz", sessionCookie = "sid=abc")
        val initial = AppUiState(config = cfg, authenticating = cfg.hasCredential)
        assertTrue(initial.restoringSession)
    }

    @Test
    fun liveQuestionEventsAndReceiptClearPendingQuestionsInJsonFallback() {
        val runner = "dev_runner_q"
        val host =
            HostDevice(
                runnerId = runner,
                online = true,
                revoked = false,
                hello =
                    HostHello(
                        hostGeneration = "gen-1",
                        deviceName = "xiaotang",
                        provider = "codex",
                        workspaces = listOf("ws-demo-0000000000000001"),
                        candidates = emptyList(),
                        pendingApprovals = 0,
                        pendingQuestions = 0,
                    ),
            )
        var snapshot = Snapshot(cursor = 0L, hosts = listOf(host), sessions = emptyList())
        val qJson =
            JSONObject()
                .put("question_id", "q-ask-1")
                .put("hub_session_id", "hub-1")
                .put("host_generation", "gen-1")
                .put("turn_id", "t1")
                .put("prompt", "Choose target environment")

        val reqEv =
            RemoteEvent(
                cursor = 20L,
                runnerId = runner,
                payload =
                    JSONObject()
                        .put("type", "event")
                        .put(
                            "event",
                            JSONObject()
                                .put("kind", "question_requested")
                                .put("host_generation", "gen-1")
                                .put("hub_session_id", "hub-1")
                                .put("question", qJson),
                        ),
            )
        snapshot = applyLiveApprovalEvent(snapshot, runner, reqEv)
        assertEquals(1, snapshot.host(runner)?.hello?.pendingQuestions)
        assertEquals("q-ask-1", snapshot.host(runner)?.hello?.pendingQuestionsList?.single()?.questionId)

        val receiptEv =
            RemoteEvent(
                cursor = 21L,
                runnerId = runner,
                payload =
                    JSONObject()
                        .put("type", "receipt")
                        .put(
                            "receipt",
                            JSONObject()
                                .put("client_cmd_id", "cmd-ans-1")
                                .put("hub_session_id", "hub-1")
                                .put("status", "accepted")
                                .put(
                                    "result",
                                    JSONObject()
                                        .put("question_id", "q-ask-1")
                                        .put("response_sent", true),
                                ),
                        ),
            )
        snapshot = applyLiveApprovalEvent(snapshot, runner, receiptEv)
        assertEquals(0, snapshot.host(runner)?.hello?.pendingQuestions)
        assertTrue(snapshot.host(runner)?.hello?.pendingQuestionsList.orEmpty().isEmpty())
    }
}
