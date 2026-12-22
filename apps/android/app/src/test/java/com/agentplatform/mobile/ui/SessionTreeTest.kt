package com.agentplatform.mobile.ui

import com.agentplatform.mobile.data.AgentPlugin
import com.agentplatform.mobile.data.DiscoveryCandidate
import com.agentplatform.mobile.data.EngineKind
import com.agentplatform.mobile.data.ExecutionState
import com.agentplatform.mobile.data.HostDevice
import com.agentplatform.mobile.data.HostHello
import com.agentplatform.mobile.data.PendingApproval
import com.agentplatform.mobile.data.RemoteBinding
import com.agentplatform.mobile.data.RemoteSessionRow
import com.agentplatform.mobile.data.Snapshot
import java.time.LocalDate
import java.time.ZoneId
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Session-tree tests.
 *
 * The tree is what makes the phone usable with more than one machine: it is a
 * strict partition (no session shown twice) and its ordering is what puts the
 * session that needs attention above the one that is merely recent.
 */
class SessionTreeTest {
    // ----------------------------------------------------------------- helpers

    private fun session(
        runnerId: String,
        hubId: String,
        providerSessionId: String,
        workspace: String,
        state: ExecutionState = ExecutionState.IDLE,
        online: Boolean = true,
        controlConnected: Boolean = true,
    ) = RemoteSessionRow(
        runnerId = runnerId,
        online = online,
        binding =
            RemoteBinding(
                hubSessionId = hubId,
                providerSessionId = providerSessionId,
                workspacePath = workspace,
                hostGeneration = "gen-1",
                controlConnected = controlConnected,
                executionState = state,
                currentTurnId = null,
            ),
    )

    private fun host(
        runnerId: String,
        deviceName: String? = null,
        online: Boolean = true,
        workspaces: List<String> = listOf("/code/agenthub"),
        candidates: List<DiscoveryCandidate> = emptyList(),
    ) = HostDevice(
        runnerId = runnerId,
        online = online,
        revoked = false,
        hello =
            HostHello(
                hostGeneration = "gen-1",
                deviceName = deviceName,
                provider = null,
                workspaces = workspaces,
                candidates = candidates,
                pendingApprovals = 0,
                pendingQuestions = 0,
            ),
    )

    private fun candidate(
        providerSessionId: String,
        provider: String,
        workspace: String = "/code/agenthub",
        title: String? = null,
        activity: Long? = null,
    ) = DiscoveryCandidate(
        providerSessionId = providerSessionId,
        workspacePath = workspace,
        title = title,
        provider = provider,
        model = null,
        totalTokens = null,
        lastActivityAtMs = activity,
        resumable = true,
    )

    private fun flatten(devices: List<DeviceGroup>): List<TreeEntry> =
        devices.flatMap { device -> device.agents.flatMap { agent -> agent.workspaces.flatMap { it.entries } } }

    // ---------------------------------------------------------------- labelling

    @Test
    fun `a workspace slug is shown instead of the ws token`() {
        assertEquals("agenthub", workspaceLabel("ws-agenthub-0123456789abcdef"))
        assertEquals("my project", workspaceLabel("ws-my project-0123456789abcdef"))
        // A real path keeps only its last segment.
        assertEquals("agenthub", workspaceLabel("/home/tanner/code/agenthub"))
        assertEquals("agenthub", workspaceLabel("C:\\code\\agenthub"))
        assertEquals("ClaudeSpace", workspaceLabel("ws-D___ClaudeSpace-0123456789abcdef"))
        assertEquals("agenthub", workspaceLabel("ws-home___tanner___Project___agenthub-fedcba9876543210"))
        assertEquals("本地目录 · abcd", workspaceLabel("ws-__-abcd1234567890ef"))
        assertEquals("本地目录 · 9876", workspaceLabel("ws-____-9876543210fedcba"))
        assertEquals("agenthub", workspaceLabel("\\\\?\\D:\\ClaudeSpace\\agenthub\\"))
    }

    @Test
    fun `a device shows its own name and only falls back to its id`() {
        assertEquals("工作本", deviceLabel("runner-abcdef123", "工作本"))
        assertEquals("工作本", deviceLabel("runner-abcdef123", "  工作本  "))
        // No name reported: the tail of the id is enough to tell two machines
        // apart without printing a key-shaped identifier in full.
        assertEquals("电脑 · def123", deviceLabel("runner-abcdef123", null))
        assertEquals("电脑 · def123", deviceLabel("runner-abcdef123", "   "))
    }

    // --------------------------------------------------------------------- tree

    @Test
    fun `the tree groups device then agent then workspace and counts every level`() {
        val snapshot =
            Snapshot(
                cursor = 0,
                hosts =
                    listOf(
                        host("runner-a", "工作本", workspaces = listOf("/code/agenthub", "/code/blog")),
                        host("runner-b", "客厅机"),
                    ),
                sessions =
                    listOf(
                        session("runner-a", "hub-1", "sess_a", "/code/agenthub"),
                        session("runner-a", "hub-2", "sess_b", "/code/blog"),
                        session("runner-b", "hub-3", "sess_c", "/code/agenthub"),
                    ),
            )

        val byLabel = buildSessionTree(snapshot).associateBy { it.label }

        assertEquals(setOf("工作本", "客厅机"), byLabel.keys)
        assertEquals(2, byLabel.getValue("工作本").count)
        assertEquals(1, byLabel.getValue("客厅机").count)
        // Two workspaces under one agent on the first machine, one session each.
        val workspaces = byLabel.getValue("工作本").agents.single().workspaces
        assertEquals(setOf("/code/agenthub", "/code/blog"), workspaces.map { it.id }.toSet())
        assertTrue(workspaces.all { it.entries.size == 1 })
    }

    @Test
    fun `an online device outranks an offline one whatever the order of the payload`() {
        val online = host("runner-a", "在线机")
        val offline = host("runner-b", "离线机", online = false)
        val sessions =
            listOf(
                session("runner-a", "hub-1", "sess_a", "/w", online = true),
                session("runner-b", "hub-2", "sess_b", "/w", online = false),
            )

        assertEquals(
            listOf("在线机", "离线机"),
            buildSessionTree(Snapshot(0, listOf(offline, online), sessions)).map { it.label },
        )
        assertEquals(
            listOf("在线机", "离线机"),
            buildSessionTree(Snapshot(0, listOf(online, offline), sessions)).map { it.label },
        )
    }

    @Test
    fun `a discovered conversation already under control is never listed twice`() {
        val snapshot =
            Snapshot(
                cursor = 0,
                hosts =
                    listOf(
                        host(
                            "runner-a",
                            candidates = listOf(candidate("sess_a", "zcode", title = "修登录")),
                        ),
                    ),
                sessions = listOf(session("runner-a", "hub-1", "sess_a", "/code/agenthub")),
            )

        val entries = flatten(buildSessionTree(snapshot))

        assertEquals(1, entries.size)
        assertTrue(entries.single() is TreeEntry.Active)
        // The discovery title still names the controllable row.
        assertEquals("修登录", entries.single().title)
    }

    @Test
    fun `a discovered conversation without a live session becomes a resumable stub`() {
        val snapshot =
            Snapshot(
                cursor = 0,
                hosts = listOf(host("runner-a", candidates = listOf(candidate("sess_old", "codex", title = "旧会话")))),
                sessions = emptyList(),
            )

        val entry = flatten(buildSessionTree(snapshot)).single()

        assertTrue(entry is TreeEntry.Candidate)
        assertEquals("旧会话", entry.title)
        assertEquals(EngineKind.CODEX, entry.provider)
        assertTrue((entry as TreeEntry.Candidate).resumable)
    }

    @Test
    fun `an empty host still appears so a session can be launched from it`() {
        val snapshot = Snapshot(cursor = 0, hosts = listOf(host("runner-a", "工作本")), sessions = emptyList())

        val device = buildSessionTree(snapshot).single()

        assertEquals("工作本", device.label)
        assertTrue(device.agents.isEmpty())
        assertEquals(0, device.count)
    }

    @Test
    fun `a revoked host and the sessions it held are left out`() {
        val revoked =
            HostDevice(runnerId = "runner-a", online = true, revoked = true, hello = host("runner-a").hello)
        val snapshot =
            Snapshot(
                cursor = 0,
                hosts = listOf(revoked, host("runner-b")),
                sessions =
                    listOf(
                        session("runner-a", "hub-1", "sess_a", "/code/agenthub"),
                        session("runner-b", "hub-2", "sess_b", "/code/agenthub"),
                    ),
            )

        val devices = buildSessionTree(snapshot)

        // The Gateway may still echo the revoked machine's sessions; offering
        // them would mean offering control of a device this account lost.
        assertEquals(listOf("runner-b"), devices.map { it.runnerId })
        assertEquals(listOf("hub-2"), flatten(devices).map { (it as TreeEntry.Active).hubSessionId })
    }

    @Test
    fun `a provider filter narrows the tree without dropping the other provider`() {
        // `sess_*` resolves to ZCode, so the live session is filed there too.
        val snapshot =
            Snapshot(
                cursor = 0,
                hosts =
                    listOf(
                        host(
                            "runner-a",
                            candidates =
                                listOf(
                                    candidate("sess_z", "zcode", title = "Z"),
                                    candidate("codex_one", "codex", title = "C"),
                                ),
                        ),
                    ),
                sessions = listOf(session("runner-a", "hub-1", "sess_live", "/code/agenthub")),
            )

        assertEquals(3, flatten(buildSessionTree(snapshot)).size)
        assertEquals(
            setOf("Z", "新会话"),
            flatten(buildSessionTree(snapshot, EngineKind.PLUGIN)).map { it.title }.toSet(),
        )
        assertEquals(
            listOf("C"),
            flatten(buildSessionTree(snapshot, EngineKind.CODEX)).map { it.title },
        )
    }

    // ---------------------------------------------------------------- ordering

    @Test
    fun `a controllable session outranks an online-only one, which outranks history`() {
        val controlled =
            session("runner-a", "hub-1", "sess_a", "/w", controlConnected = true, online = true)
                .let { it.copy(binding = it.binding) }
        val onlineOnly = session("runner-a", "hub-2", "sess_b", "/w", controlConnected = false, online = true)
        val offline = session("runner-a", "hub-3", "sess_c", "/w", controlConnected = false, online = false)

        assertTrue(
            entryActivity(activeEntry(controlled)) >
                entryActivity(activeEntry(onlineOnly)),
        )
        assertTrue(
            entryActivity(activeEntry(onlineOnly)) >
                entryActivity(activeEntry(offline)),
        )
        // Real timestamps still order sessions inside one tier.
        assertTrue(
            entryActivity(activeEntry(controlled).copy(lastActivityAtMs = 2_000)) >
                entryActivity(activeEntry(controlled).copy(lastActivityAtMs = 1_000)),
        )
    }

    private fun activeEntry(row: RemoteSessionRow) =
        TreeEntry.Active(
            key = row.key,
            runnerId = row.runnerId,
            providerSessionId = row.binding.providerSessionId,
            workspaceId = row.binding.workspacePath,
            provider = EngineKind.PLUGIN,
            title = "会话",
            lastActivityAtMs = null,
            hubSessionId = row.binding.hubSessionId,
            online = row.online,
            controlConnected = row.binding.controlConnected,
            executionState = row.binding.executionState,
        )

    @Test
    fun `workspaces are ordered by their most recent session`() {
        val snapshot =
            Snapshot(
                cursor = 0,
                hosts =
                    listOf(
                        host(
                            "runner-a",
                            workspaces = listOf("/w/old", "/w/new"),
                            candidates =
                                listOf(
                                    candidate("sess_old", "zcode", workspace = "/w/old", activity = 1_000),
                                    candidate("sess_new", "zcode", workspace = "/w/new", activity = 9_000),
                                ),
                        ),
                    ),
                sessions = emptyList(),
            )

        val workspaces = buildSessionTree(snapshot).single().agents.single().workspaces

        assertEquals(listOf("/w/new", "/w/old"), workspaces.map { it.id })
    }

    @Test
    fun `entry keys address an active session by runner and hub`() {
        val active = session("runner-a", "hub-1", "sess_a", "/w")
        assertEquals(
            "runner-a/hub-1",
            entryKeyOf(
                TreeEntry.Active(
                    key = active.key,
                    runnerId = "runner-a",
                    providerSessionId = "sess_a",
                    workspaceId = "/w",
                    provider = EngineKind.PLUGIN,
                    title = "会话",
                    lastActivityAtMs = null,
                    hubSessionId = "hub-1",
                    online = true,
                    controlConnected = true,
                    executionState = ExecutionState.IDLE,
                ),
            ),
        )
        // A candidate has no hub session yet; its own key is what the launch
        // screen resumes from.
        assertEquals(
            "runner-a/sess_a",
            entryKeyOf(
                TreeEntry.Candidate(
                    key = "runner-a/sess_a",
                    runnerId = "runner-a",
                    providerSessionId = "sess_a",
                    workspaceId = "/w",
                    provider = EngineKind.PLUGIN,
                    title = "会话",
                    lastActivityAtMs = null,
                    resumable = true,
                ),
            ),
        )
    }

    @Test
    fun `offline active sessions stay visible until the online filter is enabled`() {
        val now = LocalDate.of(2026, 11, 24)
        val zone = ZoneId.of("Asia/Shanghai")
        val recent = "0198a8fd-5db7-7d00-a001-000000000001"
        val previous = "0198a8fd-5db7-7d00-a001-000000000002"
        val recentWorkspace = "/code/agenthub"
        val previousWorkspace = "/code/history"
        val snapshot = Snapshot(
            cursor = 1,
            hosts = listOf(
                host("primary", "工作电脑", candidates = listOf(
                    candidate(
                        recent, "codex", recentWorkspace, "当前任务",
                        now.atStartOfDay(zone).plusHours(1).toInstant().toEpochMilli(),
                    ),
                )),
                host("secondary", "离线电脑", online = false, candidates = listOf(
                    candidate(
                        previous, "codex", previousWorkspace, "已有任务",
                        now.minusDays(1).atStartOfDay(zone).toInstant().toEpochMilli(),
                    ),
                )),
            ),
            sessions = listOf(
                session("primary", "current", recent, recentWorkspace),
                session("secondary", "previous", previous, previousWorkspace, online = false),
            ),
        )
        val tree = buildSessionTree(snapshot)
        val dates = buildSessionFeed(tree, null, "", false, SessionFeedGrouping.DATE, now, zone)
        assertEquals(listOf("今天", "昨天"), dates.map { it.label })
        assertTrue(dates.last().entries.single().entry is TreeEntry.Active)
        assertFalse(dates.last().entries.single().online)

        val onlineDates = buildSessionFeed(tree, null, "", true, SessionFeedGrouping.DATE, now, zone)
        assertEquals(listOf("今天"), onlineDates.map { it.label })

        val workspaces = buildSessionFeed(tree, "secondary", "已有", false, SessionFeedGrouping.WORKSPACE, now, zone)
        assertEquals(listOf("history"), workspaces.map { it.label })

        val statuses = buildSessionFeed(tree, null, "", false, SessionFeedGrouping.STATUS, now, zone)
        assertEquals(listOf("空闲", "电脑离线"), statuses.map { it.label })
    }

    @Test
    fun `detached online active session displays neutral resume label`() {
        val zone = ZoneId.of("UTC")
        val now = LocalDate.of(2026, 11, 26)
        val agId = "antigravity_4cb9387f-bf80-4ca8-ab06-15137d342eb3"
        val workspace = "/workspace/demo"
        val detachedSession = session(
            runnerId = "primary",
            hubId = "hub-ag-detached",
            providerSessionId = agId,
            workspace = workspace,
            state = ExecutionState.UNKNOWN,
            online = true,
            controlConnected = false,
        )
        val snapshot = Snapshot(
            cursor = 0L,
            hosts = listOf(
                host(
                    "primary",
                    "主力机",
                    online = true,
                    candidates = listOf(
                        candidate(
                            agId,
                            "antigravity",
                            workspace,
                            "路由器排查",
                            now.atStartOfDay(zone).plusHours(2).toInstant().toEpochMilli(),
                        ),
                    ),
                ),
            ),
            sessions = listOf(detachedSession),
        )
        val feed = buildSessionFeed(buildSessionTree(snapshot), null, "", false, SessionFeedGrouping.STATUS, now, zone)
        assertEquals(listOf("待续接"), feed.map { it.label })
    }

    @Test
    fun `newly created and running active sessions appear at top of today instead of unknown date`() {
        val today = LocalDate.of(2026, 11, 28)
        val zone = ZoneId.of("Asia/Shanghai")
        val oldMs = today.minusDays(3).atStartOfDay(zone).plusHours(10).toInstant().toEpochMilli()
        val snapshot =
            Snapshot(
                cursor = 1,
                hosts =
                    listOf(
                        host(
                            "primary",
                            "工作电脑",
                            candidates = listOf(candidate("codex_old", "codex", "/w", "旧候选", oldMs)),
                        ),
                    ),
                sessions =
                    listOf(
                        session(
                            runnerId = "primary",
                            hubId = "hub-fresh",
                            providerSessionId = "antigravity_new",
                            workspace = "/w",
                            state = ExecutionState.RUNNING,
                            online = true,
                            controlConnected = true,
                        ),
                    ),
            )
        val feed = buildSessionFeed(buildSessionTree(snapshot), null, "", false, SessionFeedGrouping.DATE, today, zone)
        assertEquals(listOf("今天", "11月25日"), feed.map { it.label })
        val topEntry = feed.first().entries.single().entry as TreeEntry.Active
        assertEquals("hub-fresh", topEntry.hubSessionId)
    }

    @Test
    fun `desktop running candidate preserves executionState, shows live label, and floats to today`() {
        val runningCandidate =
            DiscoveryCandidate(
                providerSessionId = "ag_desk_live",
                workspacePath = "/code/agenthub",
                title = "桌面正在执行",
                provider = "antigravity",
                resumable = true,
                model = null,
                totalTokens = null,
                executionState = ExecutionState.RUNNING,
                lastActivityAtMs = 1_700_000_000_000L, // old timestamp
            )
        val idleCandidate =
            DiscoveryCandidate(
                providerSessionId = "ag_idle_new",
                workspacePath = "/code/agenthub",
                title = "今天空闲历史",
                provider = "antigravity",
                resumable = true,
                model = null,
                totalTokens = null,
                executionState = ExecutionState.IDLE,
                lastActivityAtMs = LocalDate.of(2026, 12, 7).atStartOfDay(ZoneId.of("UTC")).toInstant().toEpochMilli() + 60_000L,
            )
        val snapshot =
            Snapshot(
                cursor = 12,
                hosts = listOf(host("runner-a", "工作站", candidates = listOf(idleCandidate, runningCandidate))),
                sessions = emptyList(),
            )

        val devices = buildSessionTree(snapshot)
        val feed =
            buildSessionFeed(
                devices = devices,
                selectedRunnerId = null,
                query = "",
                onlineOnly = false,
                grouping = SessionFeedGrouping.DATE,
                today = LocalDate.of(2026, 12, 7),
                zone = ZoneId.of("UTC"),
            )

        assertEquals("今天", feed.first().label)
        val firstRow = feed.first().entries.first()
        assertEquals("桌面端运行中", firstRow.status)
        assertEquals("ag_desk_live", firstRow.entry.providerSessionId)
        assertEquals(ExecutionState.RUNNING, (firstRow.entry as TreeEntry.Candidate).executionState)
    }

    @Test
    fun `buildAttentionQueue ignores providerFilter and pairs pending approvals`() {
        val approval =
            PendingApproval.parse(
                JSONObject()
                    .put("approval_id", "ap-1")
                    .put("hub_session_id", "hub-antigravity")
                    .put("host_generation", "g1")
                    .put("command_preview", "npm publish"),
            )
        val h =
            HostDevice(
                runnerId = "r-1",
                online = true,
                revoked = false,
                hello =
                    HostHello.Empty.copy(
                        hostGeneration = "g1",
                        deviceName = "Studio-Mac",
                        provider = "antigravity",
                        workspaces = listOf("/repo"),
                        pendingApprovals = 1,
                        pendingApprovalsList = listOf(approval),
                    ),
            )
        val row =
            RemoteSessionRow(
                runnerId = "r-1",
                online = true,
                binding =
                    RemoteBinding(
                        hubSessionId = "hub-antigravity",
                        providerSessionId = "antigravity_77",
                        workspacePath = "/repo",
                        hostGeneration = "g1",
                        controlConnected = true,
                        executionState = ExecutionState.AWAITING_PERMISSION,
                        currentTurnId = "t-1",
                        title = "<command-name>/deploy</command-name> 发布检查",
                    ),
            )
        val queue = buildAttentionQueue(Snapshot(1, listOf(h), listOf(row)))
        assertEquals(1, queue.size)
        assertEquals("发布检查", queue.single().entry.title)
        assertEquals("Studio-Mac", queue.single().entry.deviceNameLabel)
        assertEquals("Antigravity", queue.single().entry.agentLabel)
        assertEquals("npm publish", queue.single().approval?.summary)
    }

    @Test
    fun `buildSessionTree respects top-level provider and assigns unique keys across duplicates with plugins`() {
        val topProviderRow =
            RemoteSessionRow(
                runnerId = "r-1",
                online = true,
                binding =
                    RemoteBinding(
                        hubSessionId = "hub-1",
                        providerSessionId = "opaque-id-123",
                        workspacePath = "/repo",
                        hostGeneration = "gen-1",
                        controlConnected = true,
                        executionState = ExecutionState.IDLE,
                        currentTurnId = null,
                        title = "AGY 任务",
                    ),
                provider = "antigravity",
            )
        val singleEntries = flattenTree(buildSessionTree(Snapshot(1, listOf(host("r-1", "Mac", workspaces = listOf("/repo"))), listOf(topProviderRow))))
        assertEquals(EngineKind.ANTIGRAVITY, singleEntries.single().provider)
        assertEquals("Antigravity", singleEntries.single().agentLabel)

        val customPlugin =
            AgentPlugin(
                id = "my_acp",
                name = "My ACP",
                displayName = "My ACP",
                version = "1.0.0",
                description = "",
                category = "agent",
                enabled = true,
                installed = true,
                available = true,
                runtimeStatus = "ready",
                error = null,
                sessionPrefix = "myacp_",
            )
        val candDup1 = DiscoveryCandidate("cand-1", "/repo", "历史任务", null, null, null, 100L, true)
        val candDup2 = DiscoveryCandidate("cand-1", "/repo", "重复历史任务", null, null, null, 200L, true)
        val h =
            HostDevice(
                runnerId = "r-1",
                online = true,
                revoked = false,
                hello = HostHello.Empty.copy(hostGeneration = "gen-1", deviceName = "Mac", workspaces = listOf("/repo"), candidates = listOf(candDup1, candDup2), plugins = listOf(customPlugin)),
            )
        val row1 = session("r-1", "hub-1", "myacp_shared", "/repo")
        val row2 = session("r-1", "hub-2", "myacp_shared", "/repo")
        val entries = flattenTree(buildSessionTree(Snapshot(1, listOf(h), listOf(row1, row1, row2))))
        assertEquals(3, entries.size)
        val keys = entries.map { it.key }
        assertEquals(keys.size, keys.distinct().size)
        assertTrue("active:r-1/hub-1" in keys && "active:r-1/hub-2" in keys && "candidate:r-1/cand-1" in keys)
        val actives = entries.filterIsInstance<TreeEntry.Active>()
        assertEquals(2, actives.size)
        assertNotEquals(actives[0].key, actives[1].key)
        assertTrue(actives.all { it.provider == EngineKind.PLUGIN && it.agentLabel == "My ACP" })
    }

    @Test
    fun `workspaceChoiceSubtitle, workspaceDisplayPath, and buildWorkspaceSheetChoices hide ws hashes and sort active first`() {
        val id = "ws-Desktop-ef85f944822e11f9"
        val withLabel = workspaceChoiceSubtitle(id, mapOf(id to "~/Desktop"), "xiaotang", 4, duplicated = false)
        assertEquals("xiaotang · ~/Desktop", withLabel)
        assertFalse(withLabel.contains("ef85f944822e11f9"))

        val legacy = workspaceChoiceSubtitle(id, emptyMap(), "xiaotang", 3, duplicated = false)
        assertEquals("xiaotang · 3 个历史会话", legacy)
        assertFalse(legacy.contains("ws-Desktop"))

        assertEquals("xiaotang · 已授权目录 · #ef85", workspaceChoiceSubtitle(id, emptyMap(), "xiaotang", 0, duplicated = true))
        assertEquals("D: ClaudeSpace/Project/blog", workspaceDisplayPath("ws-D___ClaudeSpace___Project___blog-0123456789abcdef"))
        assertNull(workspaceDisplayPath(id))

        val hello =
            HostHello.parse(
                JSONObject(
                    """{"host_generation":"gen-1","device_name":"xiaotang","workspaces":["ws-Desktop-ef85f944822e11f9","ws-Agent-Nexus-c3fb77078ae87450"],"workspace_labels":{"ws-Desktop-ef85f944822e11f9":"~/Desktop","ws-Agent-Nexus-c3fb77078ae87450":"D: ClaudeSpace/Project/Agent-Nexus"},"discovery":{"candidates":[{"provider_session_id":"antigravity_1","workspace_path":"ws-Agent-Nexus-c3fb77078ae87450","title":"Recent task","last_activity_at_ms":2000}]}}""",
                ),
            )
        assertNotNull(hello)
        assertEquals("~/Desktop", hello!!.workspaceLabels["ws-Desktop-ef85f944822e11f9"])
        val choices = buildWorkspaceSheetChoices(HostDevice("r1", online = true, revoked = false, hello = hello), emptyList())
        assertEquals(2, choices.size)
        assertEquals("Agent-Nexus", choices[0].title)
        assertEquals("xiaotang · D: ClaudeSpace/Project/Agent-Nexus", choices[0].subtitle)
        assertEquals("1 会话", choices[0].badge)
        assertEquals("Desktop", choices[1].title)
        assertEquals("xiaotang · ~/Desktop", choices[1].subtitle)
    }
}
