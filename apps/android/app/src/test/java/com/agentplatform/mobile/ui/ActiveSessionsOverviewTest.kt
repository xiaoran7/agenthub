package com.agentplatform.mobile.ui

import com.agentplatform.mobile.data.AccountView
import com.agentplatform.mobile.data.DiscoveryCandidate
import com.agentplatform.mobile.data.ExecutionState
import com.agentplatform.mobile.data.HostDevice
import com.agentplatform.mobile.data.HostHello
import com.agentplatform.mobile.data.PendingApproval
import com.agentplatform.mobile.data.RemoteBinding
import com.agentplatform.mobile.data.RemoteSessionRow
import com.agentplatform.mobile.data.Snapshot
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ActiveSessionsOverviewTest {
    private fun testHost(
        runnerId: String = "r1",
        deviceName: String = "xiaotang",
        online: Boolean = true,
        workspaces: List<String> = listOf("/work/app"),
        candidates: List<DiscoveryCandidate> = emptyList(),
        approvals: List<PendingApproval> = emptyList(),
    ) = HostDevice(
        runnerId = runnerId,
        online = online,
        revoked = false,
        hello =
            HostHello.Empty.copy(
                hostGeneration = "g1",
                deviceName = deviceName,
                provider = "codex",
                workspaces = workspaces,
                candidates = candidates,
                pendingApprovals = approvals.size,
                pendingApprovalsList = approvals,
            ),
    )

    private fun testCandidate(
        providerSessionId: String,
        title: String,
        provider: String = "codex",
        workspace: String = "/work/app",
        lastActivityAtMs: Long? = 100L,
        resumable: Boolean = true,
        state: ExecutionState = ExecutionState.IDLE,
    ) = DiscoveryCandidate(
        providerSessionId = providerSessionId,
        workspacePath = workspace,
        title = title,
        provider = provider,
        model = null,
        totalTokens = null,
        lastActivityAtMs = lastActivityAtMs,
        resumable = resumable,
        executionState = state,
    )

    private fun testSession(
        hubId: String,
        providerSessionId: String,
        state: ExecutionState,
        title: String,
        runnerId: String = "r1",
        online: Boolean = true,
        controlConnected: Boolean = true,
        turnId: String? = null,
        provider: String? = null,
        workspace: String = "/work/app",
    ) = RemoteSessionRow(
        runnerId = runnerId,
        online = online,
        provider = provider,
        binding =
            RemoteBinding(
                hubSessionId = hubId,
                providerSessionId = providerSessionId,
                workspacePath = workspace,
                hostGeneration = "g1",
                controlConnected = controlConnected,
                executionState = state,
                currentTurnId = turnId,
                title = title,
            ),
    )

    private fun testApproval(
        approvalId: String = "ap-1",
        hubSessionId: String = "hub-wait",
        toolName: String = "shell",
        commandPreview: String = "run tests",
    ) = PendingApproval(
        approvalId = approvalId,
        hubSessionId = hubSessionId,
        hostGeneration = "g1",
        turnId = "t1",
        canApprove = true,
        canDecline = true,
        toolName = toolName,
        commandPreview = commandPreview,
        path = null,
        diff = null,
        description = null,
        riskLevel = "medium",
    )

    @Test
    fun `buildActiveSessionsOverview groups waiting running desktop-running and held sessions`() {
        val host =
            testHost(
                approvals = listOf(testApproval()),
                candidates =
                    listOf(
                        testCandidate("codex-desktop-run", "桌面端跑测", lastActivityAtMs = 300L, state = ExecutionState.RUNNING),
                        testCandidate("codex-idle", "空闲会话", lastActivityAtMs = 100L, state = ExecutionState.IDLE),
                    ),
            )
        val snapshot =
            Snapshot(
                cursor = 1L,
                hosts = listOf(host),
                sessions =
                    listOf(
                        testSession("hub-wait", "p-wait", ExecutionState.AWAITING_PERMISSION, "需要授权", turnId = "t1"),
                        testSession("hub-run", "p-run", ExecutionState.RUNNING, "正在修 Bug", turnId = "t2"),
                        testSession("hub-held", "p-held", ExecutionState.IDLE, "已接管会话"),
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
    fun `activeSessionsOverview retains cached work when offline stale`() {
        val workspace = "ws-demo-0000000000000001"
        val host =
            testHost(
                online = false,
                workspaces = listOf(workspace),
                candidates =
                    listOf(
                        testCandidate(
                            providerSessionId = "codex-desk-1",
                            title = "desktop job",
                            workspace = workspace,
                            lastActivityAtMs = 1_000L,
                            resumable = false,
                            state = ExecutionState.RUNNING,
                        ),
                    ),
            )
        val offlineSnapshot =
            Snapshot(
                cursor = 0L,
                hosts = listOf(host),
                sessions =
                    listOf(
                        testSession(
                            hubId = "hub-1",
                            providerSessionId = "claude_real_1",
                            state = ExecutionState.RUNNING,
                            title = "pelican",
                            online = false,
                            turnId = "t1",
                            workspace = workspace,
                        ),
                    ),
            )
        assertEquals(0, buildActiveSessionsOverview(offlineSnapshot, emptyList()).totalCount)
        val staleView = buildActiveSessionsOverview(offlineSnapshot, emptyList(), includeOfflineStale = true)
        assertEquals(2, staleView.running.size)
        assertTrue(staleView.running.all { it.stateLabel.startsWith("离线缓存") })
    }

    @Test
    fun `buildQuickSwitcherSections deduplicates attention, running, and recent sessions`() {
        val host =
            testHost(
                deviceName = "Workstation",
                workspaces = listOf("ws-1"),
                approvals = listOf(testApproval(toolName = "Bash", commandPreview = "rm -rf build")),
                candidates = listOf(testCandidate("cand-old", "Old Candidate", workspace = "ws-1", lastActivityAtMs = 1_000L)),
            )
        val snapshot =
            Snapshot(
                cursor = 1L,
                hosts = listOf(host),
                sessions =
                    listOf(
                        testSession("hub-wait", "p-wait", ExecutionState.AWAITING_PERMISSION, "Waiting Session", turnId = "turn-1", workspace = "ws-1"),
                        testSession("hub-run", "p-run", ExecutionState.RUNNING, "Running Session", turnId = "turn-2", workspace = "ws-1"),
                    ),
            )
        val attention = buildAttentionQueue(snapshot, emptyList())
        val sections = buildQuickSwitcherSections(snapshot, attention)

        assertEquals(1, sections.attention.size)
        assertEquals(1, sections.running.size)
        assertEquals("hub-run", (sections.running.first().entry as TreeEntry.Active).hubSessionId)
        assertEquals(1, sections.recent.size)
        assertEquals("Old Candidate", sections.recent.first().entry.title)

        val summaryFromRunning = computeSwitcherSummary(snapshot, emptyList(), "r1", "hub-run")
        assertEquals(1, summaryFromRunning.otherAttention.size)
        assertEquals(1, summaryFromRunning.badgeCount)

        val summaryFromWaiting = computeSwitcherSummary(snapshot, emptyList(), "r1", "hub-wait")
        assertEquals(0, summaryFromWaiting.otherAttention.size)
        assertEquals(1, summaryFromWaiting.badgeCount)
    }

    @Test
    fun `buildHostSessionPreviews ranks live and recent sessions first and never shows unknown status`() {
        val now = 1_700_000_000_000L
        val host =
            testHost(
                deviceName = "dev-workstation",
                candidates =
                    listOf(
                        testCandidate("01a20db7-old", "Very old task", "codex", "ws-Old-1111", now - 86_400_000L * 5, resumable = true),
                        testCandidate("zz-fresh", "Fresh coding task", "claude_code", "ws-Fresh-2222", now - 120_000L, resumable = true),
                        testCandidate("ag-readonly", "Antigravity external", "antigravity", "ws-AG-3333", now - 60_000L, resumable = false),
                    ),
            )
        val sessions =
            listOf(
                testSession("hub-stale", "01a20db7-old", ExecutionState.UNKNOWN, "Very old task", controlConnected = false, provider = "codex", workspace = "ws-Old-1111"),
                testSession("hub-live", "claude_live", ExecutionState.AWAITING_PERMISSION, "Needs approval now", turnId = "t1", provider = "claude_code", workspace = "ws-Live-4444"),
            )

        val summary = buildHostSessionPreviews(host, sessions, plugins = emptyList(), limit = 5, nowMs = now)
        assertEquals(1, summary.liveCount)
        assertEquals(1, summary.connectedCount)
        assertEquals(4, summary.totalCount)
        assertEquals("Needs approval now", summary.previews.first().title)
        assertEquals("Fresh coding task", summary.previews[1].title)
        assertTrue(summary.previews.none { it.statusLabel == "未知" })
        assertEquals("只读", summary.previews.first { it.providerSessionId == "ag-readonly" }.statusLabel)
        assertEquals("2 分钟前", formatRelativeActivity(now - 120_000L, now))
    }

    @Test
    fun `PendingSessionMeta preserves metadata, readOnly flag, and explicit takeover controlConnected`() {
        val host = testHost(runnerId = "runner-1", workspaces = listOf("ws-Desktop-1111"))
        val readOnlyRow =
            PendingSessionMeta(
                runnerId = "runner-1",
                hubSessionId = "hub-9",
                providerSessionId = "claude_abc123",
                workspacePath = "ws-AgentHub-2222",
                providerWire = "claude_code",
                title = "Fix layout symmetry",
                readOnly = true,
            ).toPlaceholderRow(host)
        assertEquals("claude_code", readOnlyRow.provider)
        assertEquals("ws-AgentHub-2222", readOnlyRow.binding.workspacePath)
        assertEquals("Fix layout symmetry", readOnlyRow.binding.title)
        assertFalse(readOnlyRow.binding.controlConnected)

        val previewRow =
            PendingSessionMeta(
                runnerId = "runner-1",
                hubSessionId = "h1",
                readOnly = false,
                controlConnected = false,
            ).toPlaceholderRow(host)
        assertFalse(previewRow.binding.controlConnected)

        val liveRow =
            PendingSessionMeta(
                runnerId = "runner-1",
                hubSessionId = "h2",
                readOnly = false,
                controlConnected = true,
            ).toPlaceholderRow(host)
        assertTrue(liveRow.binding.controlConnected)
    }

    @Test
    fun `routeTransitionDirection guarantees forward push and backward pop for all paths`() {
        assertEquals(RouteTransitionDirection.FORWARD, routeTransitionDirection(DEST_SESSIONS, DEST_ACTIVE))
        assertEquals(RouteTransitionDirection.FORWARD, routeTransitionDirection(DEST_ACTIVE, DEST_HOSTS))
        assertEquals(RouteTransitionDirection.FORWARD, routeTransitionDirection(DEST_HOSTS, DEST_USAGE))
        assertEquals(RouteTransitionDirection.FORWARD, routeTransitionDirection(DEST_USAGE, DEST_SETTINGS))
        assertEquals(RouteTransitionDirection.FORWARD, routeTransitionDirection(DEST_HOSTS, DEST_SETTINGS))
        assertEquals(RouteTransitionDirection.FORWARD, routeTransitionDirection(DEST_SESSIONS, DEST_SETTINGS))

        assertEquals(RouteTransitionDirection.BACKWARD, routeTransitionDirection(DEST_SETTINGS, DEST_USAGE))
        assertEquals(RouteTransitionDirection.BACKWARD, routeTransitionDirection(DEST_USAGE, DEST_HOSTS))
        assertEquals(RouteTransitionDirection.BACKWARD, routeTransitionDirection(DEST_SETTINGS, DEST_HOSTS))
        assertEquals(RouteTransitionDirection.BACKWARD, routeTransitionDirection(DEST_HOSTS, DEST_ACTIVE))
        assertEquals(RouteTransitionDirection.BACKWARD, routeTransitionDirection(DEST_SETTINGS, DEST_SESSIONS))

        assertEquals(RouteTransitionDirection.FORWARD, routeTransitionDirection(DEST_SESSIONS, "session"))
        assertEquals(RouteTransitionDirection.FORWARD, routeTransitionDirection(DEST_SESSIONS, "launch"))
        assertEquals(RouteTransitionDirection.FORWARD, routeTransitionDirection(DEST_HOSTS, "host_detail"))
        assertEquals(RouteTransitionDirection.FORWARD, routeTransitionDirection("launch", "session"))
        assertEquals(RouteTransitionDirection.FORWARD, routeTransitionDirection(DEST_HOSTS, "launch"))
        assertEquals(RouteTransitionDirection.FORWARD, routeTransitionDirection(DEST_SETTINGS, "session"))

        assertEquals(RouteTransitionDirection.BACKWARD, routeTransitionDirection("session", DEST_SESSIONS))
        assertEquals(RouteTransitionDirection.BACKWARD, routeTransitionDirection("launch", DEST_SESSIONS))
        assertEquals(RouteTransitionDirection.BACKWARD, routeTransitionDirection("host_detail", DEST_HOSTS))
        assertEquals(RouteTransitionDirection.BACKWARD, routeTransitionDirection("launch", DEST_HOSTS))

        assertEquals(
            RouteTransitionDirection.CROSSFADE,
            routeTransitionDirection(DEST_SESSIONS, DEST_SETTINGS, useSideRail = true),
        )
        assertEquals(RouteTransitionDirection.CROSSFADE, routeTransitionDirection("gate", DEST_SESSIONS))
        assertEquals(RouteTransitionDirection.CROSSFADE, routeTransitionDirection(DEST_SESSIONS, "gate"))

        assertTrue(routeLayerRank("session") > routeLayerRank("launch"))
        assertTrue(routeLayerRank("launch") > routeLayerRank("host_detail"))
        assertTrue(routeLayerRank("host_detail") > routeLayerRank(DEST_SETTINGS))
        assertTrue(routeLayerRank(DEST_SETTINGS) > routeLayerRank(DEST_USAGE))
        assertTrue(routeLayerRank(DEST_USAGE) > routeLayerRank(DEST_HOSTS))
        assertTrue(routeLayerRank(DEST_HOSTS) > routeLayerRank(DEST_ACTIVE))
        assertTrue(routeLayerRank(DEST_ACTIVE) > routeLayerRank(DEST_SESSIONS))
    }

    @Test
    fun `settingsAccountDetails omits legacy billing plan labels like free`() {
        val withWorkspace =
            AccountView(
                userId = "u1",
                email = "tanner@example.com",
                displayName = "Tanner",
                workspaceName = "个人工作区",
                plan = "free",
            )
        assertEquals("个人工作区", settingsAccountDetails(withWorkspace))
        assertEquals("", settingsAccountDetails(withWorkspace.copy(workspaceName = null, plan = "pro")))
    }
}
