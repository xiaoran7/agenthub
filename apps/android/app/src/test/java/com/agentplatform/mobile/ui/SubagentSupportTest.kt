package com.agentplatform.mobile.ui

import com.agentplatform.mobile.data.DiscoveryCandidate
import com.agentplatform.mobile.data.DiscoverySubagent
import com.agentplatform.mobile.data.ExecutionState
import com.agentplatform.mobile.data.HostDevice
import com.agentplatform.mobile.data.HostHello
import com.agentplatform.mobile.data.RemoteBinding
import com.agentplatform.mobile.data.RemoteSessionRow
import com.agentplatform.mobile.data.Snapshot
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test

class SubagentSupportTest {
    private fun sampleSnapshot(): Snapshot {
        val cand =
            DiscoveryCandidate(
                providerSessionId = "antigravity_root-1",
                workspacePath = "ws-demo",
                title = "Teleagent 体验",
                provider = "antigravity",
                model = "gemini-3",
                totalTokens = 1000L,
                lastActivityAtMs = 5000L,
                resumable = true,
                executionState = ExecutionState.RUNNING,
                subagents =
                    listOf(
                        DiscoverySubagent(
                            id = "sub-done",
                            providerSessionId = "antigravity_sub-done",
                            kind = "research",
                            description = "检查知识库",
                            executionState = ExecutionState.IDLE,
                            lastActivityAtMs = 4000L,
                        ),
                        DiscoverySubagent(
                            id = "sub-live",
                            providerSessionId = "antigravity_sub-live",
                            kind = "browser",
                            description = "浏览后台应用列表",
                            executionState = ExecutionState.RUNNING,
                            lastActivityAtMs = 3000L,
                        ),
                    ),
            )
        val host =
            HostDevice(
                runnerId = "dev_1",
                online = true,
                revoked = false,
                hello =
                    HostHello(
                        hostGeneration = "g1",
                        deviceName = "xiaotang",
                        provider = "antigravity",
                        workspaces = listOf("ws-demo"),
                        candidates = listOf(cand),
                        pendingApprovals = 0,
                        pendingQuestions = 0,
                    ),
            )
        val parentRow =
            RemoteSessionRow(
                runnerId = "dev_1",
                online = true,
                provider = "antigravity",
                binding =
                    RemoteBinding(
                        hubSessionId = "hub-root",
                        providerSessionId = "antigravity_root-1",
                        workspacePath = "ws-demo",
                        hostGeneration = "g1",
                        controlConnected = false,
                        executionState = ExecutionState.RUNNING,
                        currentTurnId = null,
                        title = "Teleagent 体验",
                    ),
            )
        val openedSubRow =
            RemoteSessionRow(
                runnerId = "dev_1",
                online = true,
                provider = "antigravity",
                binding =
                    RemoteBinding(
                        hubSessionId = "hub-sub",
                        providerSessionId = "antigravity_sub-live",
                        workspacePath = "ws-demo",
                        hostGeneration = "g1",
                        controlConnected = false,
                        executionState = ExecutionState.RUNNING,
                        currentTurnId = null,
                        title = "浏览后台应用列表",
                    ),
            )
        return Snapshot(cursor = 1L, hosts = listOf(host), sessions = listOf(parentRow, openedSubRow))
    }

    @Test
    fun resolvesFamilyFromParentAndChildAndFiltersTopLevelTree() {
        val snap = sampleSnapshot()

        val entries = flattenTree(buildSessionTree(snap))
        assertEquals(1, entries.size)
        assertEquals("antigravity_root-1", entries.first().providerSessionId)

        val overview = buildActiveSessionsOverview(snap, emptyList())
        assertEquals(1, overview.running.size)
        assertEquals("antigravity_root-1", overview.running.first().entry.providerSessionId)

        val fromParent = resolveSessionFamily(snap, "dev_1", "antigravity_root-1")
        assertNotNull(fromParent)
        assertFalse(fromParent!!.isViewingSubagent)
        assertEquals(2, fromParent.subagents.size)
        assertEquals(1, fromParent.runningCount)
        assertEquals("antigravity_sub-live", fromParent.subagents.first().previewSessionId)

        val fromChild = resolveSessionFamily(snap, "dev_1", "antigravity_sub-live")
        assertNotNull(fromChild)
        assertTrue(fromChild!!.isViewingSubagent)
        assertEquals("antigravity_root-1", fromChild.parentProviderSessionId)
        assertEquals("browser", fromChild.activeSubagent?.kind)

        val summary = computeSwitcherSummary(snap, emptyList(), "dev_1", "hub-root", "antigravity_root-1")
        assertEquals(1, summary.badgeCount)
    }

    @Test
    fun derivesClaudeSubagentPreviewIdAndMatchesToolCall() {
        val claudeSub = DiscoverySubagent(id = "a1b2c3", kind = "Explore", description = "Find auth guards")
        assertEquals(
            "claude_sub_sess-parent__a1b2c3",
            subagentPreviewSessionId(claudeSub, "claude_sess-parent", "claude_code"),
        )

        val snap = sampleSnapshot()
        val family = resolveSessionFamily(snap, "dev_1", "antigravity_root-1")!!
        val tool =
            TranscriptItem(
                id = "t1",
                kind = TranscriptKind.TOOL,
                title = "invoke_subagent",
                command = """{"Role":"Browser Agent","Prompt":"浏览后台应用列表"}""",
                output = "Launched subagent conversationId=sub-live",
                state = ToolState.RUNNING,
            )
        val matched = matchSubagentForTool(family, tool)
        assertEquals("antigravity_sub-live", matched?.previewSessionId)
    }
}
