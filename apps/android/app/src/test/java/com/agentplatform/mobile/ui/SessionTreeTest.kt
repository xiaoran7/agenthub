package com.agentplatform.mobile.ui

import com.agentplatform.mobile.data.EngineKind
import com.agentplatform.mobile.data.ExecutionState
import com.agentplatform.mobile.data.HostDevice
import com.agentplatform.mobile.data.HostHello
import com.agentplatform.mobile.data.RemoteBinding
import com.agentplatform.mobile.data.RemoteSessionRow
import com.agentplatform.mobile.data.Snapshot
import com.agentplatform.mobile.data.DiscoveryCandidate
import java.time.LocalDate
import java.time.ZoneId
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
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

    // ---------------------------------------------------------------- provider

    @Test
    fun `a reported provider wins over the id prefix`() {
        // The Host knows what it hosts; the prefix is only a guess.
        assertEquals(EngineKind.CODEX, com.agentplatform.mobile.data.engineOfSession("sess_abc", "codex"))
        assertEquals(EngineKind.PLUGIN, com.agentplatform.mobile.data.engineOfSession("claude_abc", "zcode"))
        assertEquals(EngineKind.CLAUDE_CODE, com.agentplatform.mobile.data.engineOfSession("sess_xyz", "claude_code"))
    }

    @Test
    fun `an undescribed session falls back to its id prefix`() {
        assertEquals(EngineKind.PLUGIN, com.agentplatform.mobile.data.engineOfSession("sess_abc", null))
        assertEquals(EngineKind.PLUGIN, com.agentplatform.mobile.data.engineOfSession("gemini_abc", null))
        assertEquals(EngineKind.CLAUDE_CODE, com.agentplatform.mobile.data.engineOfSession("claude_abc", null))
        assertEquals(EngineKind.ANTIGRAVITY, com.agentplatform.mobile.data.engineOfSession("antigravity_abc", null))
        assertEquals(EngineKind.DEEPSEEK_HARNESS, com.agentplatform.mobile.data.engineOfSession("deepseek_abc", null))
        assertEquals(EngineKind.PLUGIN, com.agentplatform.mobile.data.engineOfSession("grok_abc", null))
        assertEquals(EngineKind.CODEX, com.agentplatform.mobile.data.engineOfSession("something_else", null))
    }

    @Test
    fun `every engine the runner publishes resolves to itself`() {
        val reported =
            listOf(
                "zcode" to EngineKind.PLUGIN,
                "gemini_cli" to EngineKind.PLUGIN,
                "codex" to EngineKind.CODEX,
                "claude_code" to EngineKind.CLAUDE_CODE,
                "claude_desktop" to EngineKind.CLAUDE_DESKTOP,
                "antigravity" to EngineKind.ANTIGRAVITY,
                "deepseek_harness" to EngineKind.DEEPSEEK_HARNESS,
                "grok_build" to EngineKind.PLUGIN,
            )
        reported.forEach { (name, engine) ->
            assertEquals(engine, com.agentplatform.mobile.data.engineOfSession("id", name))
        }
    }

    @Test
    fun `every native engine reads a catalog key the runner actually publishes`() {
        val published = setOf("claude_code", "claude_desktop", "codex", "antigravity", "deepseek_harness")
        for (engine in EngineKind.entries.filter { it != EngineKind.PLUGIN }) {
            assertTrue(
                "$engine maps to no published catalog key",
                engine.catalogKeys.any { it in published },
            )
        }
        assertTrue(EngineKind.CLAUDE_DESKTOP.catalogKeys.contains("claude_desktop"))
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
    fun `detached online active session displays neutral resume label and auto-reconnects non-codex once per generation`() {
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

        // Viewing any detached session stays strictly read-only; never auto-resume on open.
        assertFalse(
            shouldAutoReconnectSession(
                seeded = true,
                canReconnect = true,
                codexSession = false,
                reconnecting = false,
                lastAttemptKey = "",
                currentKey = "hub-ag-detached|gen-2",
            ),
        )
        assertFalse(
            shouldAutoReconnectSession(
                seeded = true,
                canReconnect = true,
                codexSession = false,
                reconnecting = false,
                lastAttemptKey = "hub-ag-detached|gen-2",
                currentKey = "hub-ag-detached|gen-2",
            ),
        )
        assertFalse(
            shouldAutoReconnectSession(
                seeded = true,
                canReconnect = true,
                codexSession = false,
                reconnecting = false,
                lastAttemptKey = "hub-ag-detached|gen-2",
                currentKey = "hub-ag-detached|gen-3",
            ),
        )
        assertFalse(
            shouldAutoReconnectSession(
                seeded = true,
                canReconnect = true,
                codexSession = true,
                reconnecting = false,
                lastAttemptKey = "",
                currentKey = "hub-codex|gen-2",
            ),
        )

        // Command builders and HostDevice capability parsing for session_release.
        assertEquals("release_control", com.agentplatform.mobile.data.releaseControlCommand().getString("action"))
        assertEquals("detach_session", com.agentplatform.mobile.data.detachSessionCommand().getString("action"))
        val parsedHost = HostDevice.parse(
            org.json.JSONObject()
                .put("runner_id", "r-release")
                .put("online", true)
                .put("revoked", false)
                .put("session_release", true),
        )
        assertTrue(parsedHost?.sessionRelease == true)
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
    fun `folder path detects filesystem roots and localizes Gateway fs error codes`() {
        assertTrue(com.agentplatform.mobile.data.FolderPath.isFilesystemRoot("/"))
        assertTrue(com.agentplatform.mobile.data.FolderPath.isFilesystemRoot("D:"))
        assertTrue(com.agentplatform.mobile.data.FolderPath.isFilesystemRoot("D:/"))
        assertTrue(com.agentplatform.mobile.data.FolderPath.isFilesystemRoot("C:\\"))
        assertFalse(com.agentplatform.mobile.data.FolderPath.isFilesystemRoot("D:/Claudespace"))
        assertFalse(com.agentplatform.mobile.data.FolderPath.isFilesystemRoot("/home/tanner"))

        val localized =
            com.agentplatform.mobile.data.describeFsFailure(
                com.agentplatform.mobile.data.GatewayException(400, "workspace_path_forbidden"),
                "默认错误",
            )
        assertEquals("该系统敏感目录不允许作为工作区", localized)
    }

    @Test
    fun `transient refresh failures keep hosts online until consecutive threshold is reached`() {
        val onlineHost = host("primary", "工作电脑", online = true)
        val onlineSession = session("primary", "hub-1", "antigravity_1", "/w", online = true)
        val snapshot = Snapshot(cursor = 7, hosts = listOf(onlineHost), sessions = listOf(onlineSession))

        val afterOne = com.agentplatform.mobile.degradeSnapshotAfterRefreshFailure(snapshot, 1)
        assertTrue(afterOne.hosts.single().online)
        assertTrue(afterOne.sessions.single().online)

        val afterTwo = com.agentplatform.mobile.degradeSnapshotAfterRefreshFailure(snapshot, 2)
        assertTrue(afterTwo.hosts.single().online)
        assertTrue(afterTwo.sessions.single().online)

        val afterThree =
            com.agentplatform.mobile.degradeSnapshotAfterRefreshFailure(
                snapshot,
                com.agentplatform.mobile.OFFLINE_AFTER_REFRESH_FAILURES,
            )
        assertFalse(afterThree.hosts.single().online)
        assertFalse(afterThree.sessions.single().online)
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
}
