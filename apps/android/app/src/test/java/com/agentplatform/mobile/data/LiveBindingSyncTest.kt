package com.agentplatform.mobile.data

import com.agentplatform.mobile.ui.OptimisticPrompt
import com.agentplatform.mobile.ui.TranscriptItem
import com.agentplatform.mobile.ui.TranscriptKind
import com.agentplatform.mobile.ui.filterPendingOptimisticPrompts
import java.nio.charset.StandardCharsets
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
}
