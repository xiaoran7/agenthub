package com.agentplatform.mobile.data

import com.agentplatform.mobile.ui.OptimisticPrompt
import com.agentplatform.mobile.ui.RejectedCommandOutcome
import com.agentplatform.mobile.ui.TranscriptItem
import com.agentplatform.mobile.ui.TranscriptKind
import com.agentplatform.mobile.ui.TurnSeed
import com.agentplatform.mobile.ui.evaluateRejectedCommands
import com.agentplatform.mobile.ui.filterPendingOptimisticPrompts
import com.agentplatform.mobile.ui.forSession
import com.agentplatform.mobile.ui.isIndeterminateCommandFailure
import com.agentplatform.mobile.ui.isNonResumableConnectRejection
import com.agentplatform.mobile.ui.mergeQueuedPrompt
import com.agentplatform.mobile.ui.pruneRejectedOptimisticPrompts
import com.agentplatform.mobile.ui.publishedCommandBinding
import com.agentplatform.mobile.ui.rebaseUnseededOptimisticPrompts
import com.agentplatform.mobile.ui.shouldApplyAsyncNavigation
import com.agentplatform.mobile.ui.shouldAutoDispatchQueue
import com.agentplatform.mobile.ui.shouldSettleOptimisticPrompt
import java.net.SocketTimeoutException
import java.nio.charset.StandardCharsets
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class LiveBindingSyncTest {

    private fun sampleBinding(
        hubId: String = "hub-new-1",
        state: ExecutionState = ExecutionState.RUNNING,
        connected: Boolean = true,
        turnId: String? = "turn-1",
    ) = RemoteBinding(
        hubSessionId = hubId,
        providerSessionId = "antigravity_sess_1",
        workspacePath = "ws-demo-0123456789abcdef",
        hostGeneration = "gen-1",
        controlConnected = connected,
        executionState = state,
        currentTurnId = turnId,
    )

    @Test
    fun `upsertSnapshotBinding inserts newly started session immediately and updates in place`() {
        val host = HostDevice(runnerId = "runner-1", online = true, revoked = false, hello = null)
        val initial = Snapshot(cursor = 1L, hosts = listOf(host), sessions = emptyList())

        val inserted = upsertSnapshotBinding(initial, "runner-1", sampleBinding())
        assertEquals(1, inserted.sessions.size)
        assertEquals("hub-new-1", inserted.sessions.single().binding.hubSessionId)
        assertEquals(ExecutionState.RUNNING, inserted.sessions.single().binding.executionState)
        assertTrue(inserted.sessions.single().online)

        val settled =
            upsertSnapshotBinding(
                inserted,
                "runner-1",
                sampleBinding(state = ExecutionState.IDLE, turnId = null),
            )
        assertEquals(1, settled.sessions.size)
        assertEquals(ExecutionState.IDLE, settled.sessions.single().binding.executionState)
        assertNull(settled.sessions.single().binding.currentTurnId)
    }

    @Test
    fun `liveBindingOrNull extracts binding from SSE receipt frames and shouldWakeSnapshotRefresh wakes on lifecycle frames`() {
        val receiptEvent =
            RemoteEvent(
                cursor = 42L,
                runnerId = "runner-1",
                payload =
                    JSONObject()
                        .put("type", "receipt")
                        .put(
                            "receipt",
                            JSONObject()
                                .put("client_cmd_id", "cmd-atomic-1")
                                .put("hub_session_id", "hub-new-1")
                                .put("status", "accepted")
                                .put(
                                    "result",
                                    JSONObject()
                                        .put("turn", JSONObject().put("id", "turn-1"))
                                        .put(
                                            "binding",
                                            JSONObject()
                                                .put("hub_session_id", "hub-new-1")
                                                .put("provider_session_id", "antigravity_sess_1")
                                                .put("workspace_path", "ws-demo-0123456789abcdef")
                                                .put("host_generation", "gen-1")
                                                .put("control_connected", true)
                                                .put("execution_state", "running")
                                                .put("current_turn_id", "turn-1"),
                                        ),
                                ),
                        ),
            )
        val extracted = receiptEvent.liveBindingOrNull()
        assertNotNull(extracted)
        assertEquals("hub-new-1", extracted?.hubSessionId)
        assertEquals(ExecutionState.RUNNING, extracted?.executionState)
        assertTrue(shouldWakeSnapshotRefresh(SseFrame(event = "remote", cursor = 42L, runnerId = "runner-1", remoteEvent = receiptEvent)))

        val deltaEvent =
            RemoteEvent(
                cursor = 43L,
                runnerId = "runner-1",
                payload =
                    JSONObject()
                        .put("type", "event")
                        .put("event", JSONObject().put("kind", "item/agentMessage/delta")),
            )
        assertFalse(shouldWakeSnapshotRefresh(SseFrame(event = "remote", cursor = 43L, runnerId = "runner-1", remoteEvent = deltaEvent)))
    }

    @Test
    fun `connectCommand embeds strictly allowlisted initial_prompt and rejects preview or attach`() {
        val rawPrompt =
            sendPromptCommand(
                text = "optimize parser",
                effort = EffortLevel.HIGH,
                model = "claude-opus-4-6",
                permissionMode = PermissionMode.ACCEPT_EDITS,
                acquireControl = true,
            )
        val body =
            connectCommand(
                mode = ConnectMode.CREATE,
                workspacePath = "ws-demo-0123456789abcdef",
                agentType = EngineKind.ANTIGRAVITY,
                initialPrompt = rawPrompt,
            )
        val init = body.getJSONObject("initial_prompt")
        assertEquals("optimize parser", init.getString("text"))
        assertEquals("high", init.getString("effort"))
        assertEquals("claude-opus-4-6", init.getString("model"))
        assertEquals("acceptEdits", init.getString("permission_mode"))
        assertFalse(init.has("action"))
        assertFalse(init.has("acquire_control"))

        var previewRejected = false
        try {
            connectCommand(
                mode = ConnectMode.PREVIEW,
                workspacePath = "ws-demo-0123456789abcdef",
                providerSessionId = "antigravity_sess_1",
                initialPrompt = rawPrompt,
            )
        } catch (_: IllegalArgumentException) {
            previewRejected = true
        }
        assertTrue(previewRejected)
    }

    @Test
    fun `HostDevice JSON and SessionWireFastParser both parse connect_initial_prompt capability`() {
        val snapshotJson =
            """{"cursor":5,"runners":[{"runner_id":"r-1","online":true,"revoked":false,"connect_initial_prompt":true,"universal_preview":true}],"sessions":[]}"""
        val fastParsed =
            SessionWireFastParser.parseSnapshotBytes(snapshotJson.toByteArray(StandardCharsets.UTF_8))
        assertTrue(fastParsed.host("r-1")?.connectInitialPrompt == true)

        val domParsed = Snapshot.parse(JSONObject(snapshotJson))
        assertTrue(domParsed.host("r-1")?.connectInitialPrompt == true)
    }

    @Test
    fun `isExternalReadOnlySession unlocks settled binding even when stale candidate reports non-resumable`() {
        val staleCandidate =
            DiscoveryCandidate(
                providerSessionId = "antigravity_sess_1",
                workspacePath = "ws-demo-0123456789abcdef",
                title = "stale",
                provider = "antigravity",
                model = null,
                totalTokens = null,
                lastActivityAtMs = null,
                resumable = false,
                executionState = ExecutionState.RUNNING,
            )
        assertFalse(
            isExternalReadOnlySession(
                effectiveControlConnected = false,
                readOnlyFallback = false,
                state = ExecutionState.IDLE,
                candidate = staleCandidate,
            ),
        )
        assertTrue(
            isExternalReadOnlySession(
                effectiveControlConnected = false,
                readOnlyFallback = false,
                state = ExecutionState.RUNNING,
                candidate = staleCandidate,
            ),
        )
        assertTrue(
            shouldClearReadOnlyFallback(
                readOnlyFallback = true,
                authoritativeDetailBinding = sampleBinding(state = ExecutionState.IDLE, connected = false, turnId = null),
                state = ExecutionState.IDLE,
                candidate = staleCandidate,
            ),
        )
    }

    @Test
    fun `repeated short prompt like continue is not dropped by earlier live user message with identical text`() {
        val earlierLiveUser =
            TranscriptItem(id = "user:turn-1", kind = TranscriptKind.USER, text = "继续", history = false)
        val earlierReply =
            TranscriptItem(id = "asst:1", kind = TranscriptKind.ASSISTANT, text = "已处理第一段。", history = false)
        val secondPrompt =
            OptimisticPrompt(
                id = "opt-2",
                text = "继续",
                neededUserRows = 2,
                createdAt = 2_000L,
                clientCmdId = "cmd-2",
                createdUnseeded = false,
            )
        val cmd2Record =
            RemoteCommandRecord.parse(
                JSONObject()
                    .put(
                        "command",
                        JSONObject()
                            .put("client_cmd_id", "cmd-2")
                            .put("hub_session_id", "hub-1")
                            .put("command", JSONObject().put("action", "send_prompt").put("text", "继续")),
                    )
                    .put(
                        "receipt",
                        JSONObject()
                            .put("status", "accepted")
                            .put("result", JSONObject().put("turn", JSONObject().put("id", "turn-2"))),
                    ),
            )
        // Before `user:turn-2` renders, earlier live `"继续"` MUST NOT swallow the second optimistic bubble
        val stillVisible =
            filterPendingOptimisticPrompts(
                prompts = listOf(secondPrompt),
                baseConversation = listOf(earlierLiveUser, earlierReply),
                commands = listOf(cmd2Record),
                seeded = true,
            )
        assertEquals(1, stillVisible.size)

        // Once `user:turn-2` renders, it settles cleanly
        val settled =
            filterPendingOptimisticPrompts(
                prompts = listOf(secondPrompt),
                baseConversation =
                    listOf(
                        earlierLiveUser,
                        earlierReply,
                        TranscriptItem(id = "user:turn-2", kind = TranscriptKind.USER, text = "继续", history = false),
                    ),
                commands = listOf(cmd2Record),
                seeded = true,
            )
        assertTrue(settled.isEmpty())
    }

    @Test
    fun `TurnSeed binds strictly to targetSessionKey, navigationEpoch blocks stale switch, and initial prompt waits for published binding`() {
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
    fun `optimistic prompt seeded guard, rebase, and settlement wait for rendered user rows`() {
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

        assertEquals(1, filterPendingOptimisticPrompts(listOf(unseededPrompt), historicalItems, emptyList(), seeded = false).size)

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
        assertEquals(1, filterPendingOptimisticPrompts(listOf(unseededPrompt), historicalItems, listOf(acceptedRecord), seeded = false).size)
        assertTrue(
            filterPendingOptimisticPrompts(
                prompts = listOf(unseededPrompt),
                baseConversation = historicalItems + TranscriptItem(id = "user:turn-1", kind = TranscriptKind.USER, text = "检查状态"),
                commands = listOf(acceptedRecord),
                seeded = false,
            ).isEmpty(),
        )

        val rebased = rebaseUnseededOptimisticPrompts(listOf(unseededPrompt), seededUserRowCount = 2)
        assertEquals(3, rebased.single().neededUserRows)
        assertFalse(rebased.single().createdUnseeded)
        assertEquals(1, filterPendingOptimisticPrompts(rebased, historicalItems, emptyList(), seeded = true).size)
        assertTrue(
            filterPendingOptimisticPrompts(
                rebased,
                historicalItems + TranscriptItem(id = "u-new", kind = TranscriptKind.USER, text = "检查状态"),
                emptyList(),
                seeded = true,
            ).isEmpty(),
        )

        val livePrompt = OptimisticPrompt(id = "opt-live", text = "检查状态", neededUserRows = 3, clientCmdId = "cmd-1")
        assertFalse(shouldSettleOptimisticPrompt(livePrompt, userRowCount = 2, seeded = true, commands = listOf(acceptedRecord), renderedItemIds = emptySet()))
        assertTrue(shouldSettleOptimisticPrompt(livePrompt, userRowCount = 2, seeded = true, commands = listOf(acceptedRecord), renderedItemIds = setOf("user:turn-1")))

        val rejected =
            listOf(
                RemoteCommandRecord.parse(
                    JSONObject()
                        .put("command", JSONObject().put("client_cmd_id", "cmd-1"))
                        .put("receipt", JSONObject().put("status", "rejected")),
                ),
            )
        assertTrue(shouldSettleOptimisticPrompt(livePrompt, userRowCount = 2, seeded = true, commands = rejected, renderedItemIds = emptySet()))
    }

    @Test
    fun `indeterminate command failure classification and active-turn prompt queueing rules hold`() {
        assertTrue(isIndeterminateCommandFailure(SocketTimeoutException("Read timed out")))
        assertTrue(isIndeterminateCommandFailure(GatewayException(502, "gateway_unavailable")))
        assertTrue(isIndeterminateCommandFailure(GatewayException(408, "request_timeout")))
        assertFalse(isIndeterminateCommandFailure(GatewayException(400, "invalid_prompt")))
        assertFalse(isIndeterminateCommandFailure(GatewayException(409, "native_writer_busy")))
        assertFalse(isIndeterminateCommandFailure(GatewayException(0, "not_configured")))

        val att = RemoteAttachment("spec.md", "text/markdown", "# Spec", "utf8")
        val q1 = mergeQueuedPrompt(null, "第一步检查接口", emptyList())
        val q2 = mergeQueuedPrompt(q1, "第二步跑单测", listOf(att))
        assertNotNull(q2)
        assertEquals(2, q2!!.count)
        assertEquals("第一步检查接口\n\n第二步跑单测", q2.text)
        assertEquals(1, q2.attachments.size)

        assertTrue(shouldAutoDispatchQueue(wasBusy = true, mode = ComposerMode.READY, sending = false, manualInterruptPending = false, hasTurnFailure = false))
        assertFalse(shouldAutoDispatchQueue(wasBusy = true, mode = ComposerMode.READY, sending = false, manualInterruptPending = true, hasTurnFailure = false))
        assertFalse(shouldAutoDispatchQueue(wasBusy = true, mode = ComposerMode.READY, sending = false, manualInterruptPending = false, hasTurnFailure = true))
    }

    @Test
    fun `live approval and question events with suppression keep snapshot synchronized`() {
        fun baseSnapshot(runner: String) =
            Snapshot(
                cursor = 0L,
                hosts =
                    listOf(
                        HostDevice(
                            runnerId = runner,
                            online = true,
                            revoked = false,
                            hello =
                                HostHello.Empty.copy(
                                    hostGeneration = "gen-1",
                                    deviceName = "xiaotang",
                                    provider = "codex",
                                    workspaces = listOf("ws-demo-0000000000000001"),
                                ),
                        ),
                    ),
                sessions = emptyList(),
            )

        val runner = "dev_runner_1"
        var snap = baseSnapshot(runner)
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
        val apprReq =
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
        snap = applyLiveApprovalEvent(snap, runner, apprReq)
        assertEquals(1, snap.host(runner)?.hello?.pendingApprovalsList?.size)

        val tracker = ApprovalSuppressionTracker(ttlMs = 10_000L)
        tracker.markResolved(runner, "appr-claude-write-1", nowMs = 1_000L)
        assertEquals(0, tracker.filter(snap, nowMs = 2_000L).host(runner)?.hello?.pendingApprovalsList?.size)

        val apprReceipt =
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
                                .put("result", JSONObject().put("approval_id", "appr-claude-write-1").put("response_sent", true)),
                        ),
            )
        snap = applyLiveApprovalEvent(snap, runner, apprReceipt)
        assertEquals(0, snap.host(runner)?.hello?.pendingApprovalsList?.size)

        val qRunner = "dev_runner_q"
        var qSnap = baseSnapshot(qRunner)
        val qReq =
            RemoteEvent(
                cursor = 20L,
                runnerId = qRunner,
                payload =
                    JSONObject()
                        .put("type", "event")
                        .put(
                            "event",
                            JSONObject()
                                .put("kind", "question_requested")
                                .put("host_generation", "gen-1")
                                .put("hub_session_id", "hub-1")
                                .put(
                                    "question",
                                    JSONObject()
                                        .put("question_id", "q-ask-1")
                                        .put("hub_session_id", "hub-1")
                                        .put("host_generation", "gen-1")
                                        .put("turn_id", "t1")
                                        .put("prompt", "Choose target environment"),
                                ),
                        ),
            )
        qSnap = applyLiveApprovalEvent(qSnap, qRunner, qReq)
        assertEquals(1, qSnap.host(qRunner)?.hello?.pendingQuestions)
        assertEquals("q-ask-1", qSnap.host(qRunner)?.hello?.pendingQuestionsList?.single()?.questionId)

        val qReceipt =
            RemoteEvent(
                cursor = 21L,
                runnerId = qRunner,
                payload =
                    JSONObject()
                        .put("type", "receipt")
                        .put(
                            "receipt",
                            JSONObject()
                                .put("client_cmd_id", "cmd-ans-1")
                                .put("hub_session_id", "hub-1")
                                .put("status", "accepted")
                                .put("result", JSONObject().put("question_id", "q-ask-1").put("response_sent", true)),
                        ),
            )
        qSnap = applyLiveApprovalEvent(qSnap, qRunner, qReceipt)
        assertEquals(0, qSnap.host(qRunner)?.hello?.pendingQuestions)
        assertTrue(qSnap.host(qRunner)?.hello?.pendingQuestionsList.orEmpty().isEmpty())
    }

    @Test
    fun `evaluateRejectedCommands routes error codes, deduplicates seen ids, prunes prompts, and detects non-resumable connect`() {
        val rejected =
            RemoteCommandRecord(
                command =
                    JSONObject()
                        .put("client_cmd_id", "cmd-rej-1")
                        .put("hub_session_id", "hub-1")
                        .put("command", JSONObject().put("action", "send_prompt").put("text", "请帮我检查构建")),
                receipt =
                    JSONObject()
                        .put("status", "rejected")
                        .put("code", "provider_rejected")
                        .put("message", JSONObject.NULL),
            )
        val outcome = evaluateRejectedCommands(listOf(rejected), emptySet(), announceErrors = true)
        assertEquals(describeGatewayError(GatewayException(409, "provider_rejected")), outcome.errorMessage)
        assertEquals("请帮我检查构建", outcome.prunedPromptText)

        val duplicate = evaluateRejectedCommands(listOf(rejected), outcome.newIds, announceErrors = true)
        assertTrue(duplicate.newIds.isEmpty())
        assertNull(duplicate.errorMessage)

        val nonPrompt =
            RemoteCommandRecord(
                command = JSONObject().put("client_cmd_id", "cmd-rej-2").put("command", JSONObject().put("action", "prompt").put("text", "legacy")),
                receipt = JSONObject().put("status", "rejected").put("code", JSONObject.NULL).put("message", JSONObject.NULL),
            )
        val legacyOutcome = evaluateRejectedCommands(listOf(nonPrompt), emptySet(), announceErrors = true)
        assertNull(legacyOutcome.prunedPromptText)
        assertEquals("指令被拒绝: rejected", legacyOutcome.errorMessage)

        val preSeedConnect =
            RemoteCommandRecord(
                command = JSONObject().put("client_cmd_id", "cmd-connect-1").put("command", JSONObject().put("action", "connect").put("mode", "resume")),
                receipt = JSONObject().put("status", "rejected").put("code", "external_session_not_resumable"),
            )
        val preSeedOutcome = evaluateRejectedCommands(listOf(preSeedConnect), emptySet(), announceErrors = false)
        assertNull(preSeedOutcome.errorMessage)
        assertTrue(isNonResumableConnectRejection(preSeedOutcome))
        assertTrue(isNonResumableConnectRejection(RejectedCommandOutcome(setOf("c2"), "err", null, latestAction = "connect", latestCode = "native_writer_busy")))
        assertFalse(isNonResumableConnectRejection(RejectedCommandOutcome(setOf("c3"), "err", null, latestAction = "send_prompt", latestCode = "external_session_not_resumable")))

        val rejBatch =
            listOf(
                RemoteCommandRecord(
                    command =
                        JSONObject()
                            .put("client_cmd_id", "cid-1")
                            .put(
                                "command",
                                JSONObject()
                                    .put("action", "send_prompt")
                                    .put("text", "发给模型")
                                    .put("attachments", JSONArray().put(JSONObject().put("name", "log.txt"))),
                            ),
                    receipt = JSONObject().put("status", "rejected").put("code", "runner_offline"),
                ),
                RemoteCommandRecord(
                    command = JSONObject().put("client_cmd_id", "cid-2").put("command", JSONObject().put("action", "interrupt")),
                    receipt = JSONObject().put("status", "rejected").put("code", "session_not_bound"),
                ),
            )
        val batchOutcome = evaluateRejectedCommands(rejBatch, emptySet(), announceErrors = true)
        assertEquals(setOf("cid-1", "cid-2"), batchOutcome.newIds)
        assertEquals("cid-1", batchOutcome.prunedPrompts.single().clientCmdId)

        val prompts =
            listOf(
                OptimisticPrompt(id = "opt-1", text = "发给模型", neededUserRows = 1, clientCmdId = "cid-1"),
                OptimisticPrompt(id = "opt-2", text = "保留消息", neededUserRows = 2, clientCmdId = "cid-3"),
            )
        assertEquals(listOf("opt-2"), pruneRejectedOptimisticPrompts(prompts, batchOutcome).map { it.id })
    }
}
