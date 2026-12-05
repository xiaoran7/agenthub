package com.agentplatform.mobile.ui

import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.luminance
import com.agentplatform.mobile.data.AgentPlugin
import com.agentplatform.mobile.data.AppIconManager
import com.agentplatform.mobile.data.AppearanceTheme
import com.agentplatform.mobile.data.AvailableAgent
import com.agentplatform.mobile.data.ChatWallpaperPreset
import com.agentplatform.mobile.data.DiscoveryCandidate
import com.agentplatform.mobile.data.EngineKind
import com.agentplatform.mobile.data.ExecutionState
import com.agentplatform.mobile.data.FolderPath
import com.agentplatform.mobile.data.HostDevice
import com.agentplatform.mobile.data.HostHello
import com.agentplatform.mobile.data.RemoteBinding
import com.agentplatform.mobile.data.RemoteDirListing
import com.agentplatform.mobile.data.RemoteMkdirResult
import com.agentplatform.mobile.data.RemoteSelectWorkspaceResult
import com.agentplatform.mobile.data.RemoteSessionRow
import com.agentplatform.mobile.data.TextSize
import com.agentplatform.mobile.data.WallpaperBlur
import com.agentplatform.mobile.data.WallpaperStore
import com.agentplatform.mobile.data.WallpaperStrength
import com.agentplatform.mobile.data.describeFsError
import com.agentplatform.mobile.data.isProviderKnown
import com.agentplatform.mobile.notify.AgentNotifications
import com.agentplatform.mobile.notify.SessionNotificationMonitor
import com.agentplatform.mobile.notify.formatMinuteOfDay
import com.agentplatform.mobile.notify.inQuietWindow
import com.agentplatform.mobile.notify.toPlainNotificationText
import com.agentplatform.mobile.notify.validateNtfyServer
import com.agentplatform.mobile.notify.validateNtfyToken
import com.agentplatform.mobile.notify.validateNtfyTopic
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class AgentHubUpgradeFeaturesTest {
    private fun contrastRatio(fg: Color, bg: Color): Double {
        val l1 = maxOf(fg.luminance().toDouble(), bg.luminance().toDouble())
        val l2 = minOf(fg.luminance().toDouble(), bg.luminance().toDouble())
        return (l1 + 0.05) / (l2 + 0.05)
    }

    // ----------------------------------------------------------------- Issue 1 & 2

    @Test
    fun `PendingSessionMeta preserves real metadata and readOnly flag without hardcoding Codex or Desktop`() {
        val host =
            HostDevice(
                runnerId = "runner-1",
                online = true,
                revoked = false,
                hello =
                    HostHello.Empty.copy(
                        hostGeneration = "gen-42",
                        workspaces = listOf("ws-Desktop-1111"),
                    ),
            )
        val meta =
            PendingSessionMeta(
                runnerId = "runner-1",
                hubSessionId = "hub-9",
                providerSessionId = "claude_abc123",
                workspacePath = "ws-AgentHub-2222",
                providerWire = "claude_code",
                title = "Fix layout symmetry",
                readOnly = true,
            )
        val row = meta.toPlaceholderRow(host)
        assertEquals("claude_code", row.provider)
        assertEquals("ws-AgentHub-2222", row.binding.workspacePath)
        assertEquals("Fix layout symmetry", row.binding.title)
        assertFalse(row.binding.controlConnected)
    }

    @Test
    fun `isProviderKnown rejects blank or opaque placeholders and accepts real providers`() {
        assertFalse(isProviderKnown("", null))
        assertFalse(isProviderKnown("opaque-id-123", null))
        assertTrue(isProviderKnown("", "claude_code"))
        assertTrue(isProviderKnown("", "plugin:opencode"))
        assertTrue(isProviderKnown("claude_9f2a10", null))
        assertTrue(isProviderKnown("0196a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b", null))
    }

    @Test
    fun `isNonResumableConnectRejection detects external non-resumable codes only on connect`() {
        assertTrue(
            isNonResumableConnectRejection(
                RejectedCommandOutcome(
                    newIds = setOf("c1"),
                    errorMessage = "err",
                    prunedPromptText = null,
                    latestAction = "connect",
                    latestCode = "external_session_not_resumable",
                ),
            ),
        )
        assertTrue(
            isNonResumableConnectRejection(
                RejectedCommandOutcome(
                    newIds = setOf("c2"),
                    errorMessage = "err",
                    prunedPromptText = null,
                    latestAction = "connect",
                    latestCode = "native_writer_busy",
                ),
            ),
        )
        assertFalse(
            isNonResumableConnectRejection(
                RejectedCommandOutcome(
                    newIds = setOf("c3"),
                    errorMessage = "err",
                    prunedPromptText = null,
                    latestAction = "send_prompt",
                    latestCode = "external_session_not_resumable",
                ),
            ),
        )
    }

    // ----------------------------------------------------------------- Issue 3

    @Test
    fun `resolveAvailableAgents dynamically renders only probed launchable agents and plugins`() {
        val host =
            HostDevice(
                runnerId = "runner-1",
                online = true,
                revoked = false,
                hello =
                    HostHello.Empty.copy(
                        hostGeneration = "gen-1",
                        availableAgents =
                            listOf(
                                AvailableAgent("codex", "Codex", "native", available = true, launchable = true),
                                AvailableAgent("claude_code", "Claude Code", "native", available = false, launchable = false, reason = "not_installed"),
                                AvailableAgent("antigravity", "Antigravity", "native", available = true, launchable = false, reason = "daemon_offline"),
                                AvailableAgent("plugin:opencode", "OpenCode", "plugin", available = true, launchable = true),
                            ),
                    ),
            )
        val options = EngineKind.resolveAvailableAgents(host, plugins = emptyList())
        assertEquals(listOf("codex", "plugin:opencode"), options.map { it.wire })
        assertEquals(listOf("Codex", "OpenCode"), options.map { it.label })
    }

    @Test
    fun `resolveAvailableAgents falls back to defaults plus enabled plugins on legacy runners`() {
        val legacyHost =
            HostDevice(
                runnerId = "runner-legacy",
                online = true,
                revoked = false,
                hello = HostHello.Empty.copy(hostGeneration = "gen-1"),
            )
        val plugin =
            AgentPlugin(
                id = "opencode",
                name = "OpenCode",
                version = "1.0.0",
                description = "",
                category = "agent",
                enabled = true,
                installed = true,
                available = true,
                runtimeStatus = "ready",
                error = null,
            )
        val options = EngineKind.resolveAvailableAgents(legacyHost, plugins = listOf(plugin))
        assertTrue(options.any { it.wire == "codex" })
        assertTrue(options.any { it.wire == "claude_code" })
        assertTrue(options.any { it.wire == "opencode" })
    }

    @Test
    fun `FolderPath normalizes Windows and Unix paths and validates folder names`() {
        assertEquals("C:/", FolderPath.normalize("C:\\"))
        assertEquals("D:/Workspace/Project", FolderPath.normalize("D:\\Workspace\\Project\\"))
        assertEquals("/", FolderPath.normalize("/"))
        assertEquals("~/Projects/app", FolderPath.shortDisplay("C:\\Users\\demo\\Projects\\app", "C:\\Users\\demo"))
        assertEquals("~", FolderPath.shortDisplay("/home/dev/", "/home/dev"))

        assertNull(FolderPath.validateNewFolderName("new-feature_01"))
        assertNull(FolderPath.validateNewFolderName("项目目录"))
        assertNotNull(FolderPath.validateNewFolderName(""))
        assertNotNull(FolderPath.validateNewFolderName(".."))
        assertNotNull(FolderPath.validateNewFolderName("bad/name"))
        assertNotNull(FolderPath.validateNewFolderName("bad*name"))
    }

    @Test
    fun `Remote FS wire responses parse cleanly`() {
        val listing =
            RemoteDirListing.parse(
                JSONObject(
                    """
                    {
                      "ok": true,
                      "current_path": "D:/Workspace",
                      "display_path": "D:/Workspace",
                      "parent_path": "D:/",
                      "home_path": "C:/Users/demo",
                      "roots": ["C:/", "D:/"],
                      "entries": [{"name": "Project", "path": "D:/Workspace/Project", "has_children": true}],
                      "has_more": false
                    }
                    """.trimIndent(),
                ),
            )
        assertTrue(listing.ok)
        assertEquals(listOf("C:/", "D:/"), listing.roots)
        assertEquals("Project", listing.entries.single().name)

        val mkdir = RemoteMkdirResult.parse(JSONObject("""{"ok":true,"created_path":"D:/Workspace/demo"}"""))
        assertTrue(mkdir.ok)
        assertEquals("D:/Workspace/demo", mkdir.createdPath)

        val sel =
            RemoteSelectWorkspaceResult.parse(
                JSONObject("""{"ok":true,"workspace_id":"ws-demo-1234","label":"D:/Workspace/demo","display_path":"D:/Workspace/demo"}"""),
            )
        assertTrue(sel.ok)
        assertEquals("ws-demo-1234", sel.workspaceId)
    }

    // ----------------------------------------------------------------- Issue 4

    @Test
    fun `buildHostSessionPreviews ranks live and recent sessions first and never shows unknown status`() {
        val now = 1_700_000_000_000L
        val host =
            HostDevice(
                runnerId = "r1",
                online = true,
                revoked = false,
                hello =
                    HostHello.Empty.copy(
                        hostGeneration = "g1",
                        deviceName = "dev-workstation",
                        candidates =
                            listOf(
                                DiscoveryCandidate(
                                    providerSessionId = "01a20db7-old",
                                    workspacePath = "ws-Old-1111",
                                    title = "Very old task",
                                    provider = "codex",
                                    model = null,
                                    totalTokens = null,
                                    lastActivityAtMs = now - 86_400_000L * 5,
                                    resumable = true,
                                ),
                                DiscoveryCandidate(
                                    providerSessionId = "zz-fresh",
                                    workspacePath = "ws-Fresh-2222",
                                    title = "Fresh coding task",
                                    provider = "claude_code",
                                    model = null,
                                    totalTokens = null,
                                    lastActivityAtMs = now - 120_000L,
                                    resumable = true,
                                ),
                                DiscoveryCandidate(
                                    providerSessionId = "ag-readonly",
                                    workspacePath = "ws-AG-3333",
                                    title = "Antigravity external",
                                    provider = "antigravity",
                                    model = null,
                                    totalTokens = null,
                                    lastActivityAtMs = now - 60_000L,
                                    resumable = false,
                                ),
                            ),
                    ),
            )
        val sessions =
            listOf(
                RemoteSessionRow(
                    runnerId = "r1",
                    online = true,
                    provider = "codex",
                    binding =
                        RemoteBinding(
                            hubSessionId = "hub-stale",
                            providerSessionId = "01a20db7-old",
                            workspacePath = "ws-Old-1111",
                            hostGeneration = "g1",
                            controlConnected = false,
                            executionState = ExecutionState.UNKNOWN,
                            currentTurnId = null,
                            title = "Very old task",
                        ),
                ),
                RemoteSessionRow(
                    runnerId = "r1",
                    online = true,
                    provider = "claude_code",
                    binding =
                        RemoteBinding(
                            hubSessionId = "hub-live",
                            providerSessionId = "claude_live",
                            workspacePath = "ws-Live-4444",
                            hostGeneration = "g1",
                            controlConnected = true,
                            executionState = ExecutionState.AWAITING_PERMISSION,
                            currentTurnId = "t1",
                            title = "Needs approval now",
                        ),
                ),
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

    // ----------------------------------------------------------------- Issue 5 (Kyllene)

    @Test
    fun `OLED pure black mode keeps true black canvas and WCAG AA contrast across all dark themes`() {
        val darkThemes = listOf(AppearanceTheme.FOREST_DARK, AppearanceTheme.GRAPHITE, AppearanceTheme.MIDNIGHT)
        for (theme in darkThemes) {
            val oled = theme.resolvedPalette(systemDark = true, pureBlack = true)
            assertEquals(Color(0xFF000000), oled.bgBase)
            assertTrue(
                "textPrimary on bgBase contrast failed for ${theme.wire}",
                contrastRatio(oled.textPrimary, oled.bgBase) >= 4.5,
            )
            assertTrue(
                "textSecondary on bgPanel contrast failed for ${theme.wire}",
                contrastRatio(oled.textSecondary, oled.bgPanel) >= 4.5,
            )
        }
        val light = AppearanceTheme.MINT_LIGHT.resolvedPalette(systemDark = false, pureBlack = true)
        assertEquals(AppearanceTheme.MINT_LIGHT.palette.bgBase, light.bgBase)
    }

    @Test
    fun `TextSize, Wallpaper enums, and glowFits pixel guard behave as designed`() {
        val scales = TextSize.entries.map { it.scale }
        assertEquals(scales.sorted(), scales)
        assertEquals(TextSize.LARGE, TextSize.fromWire("large"))
        assertEquals(ChatWallpaperPreset.AURORA_FOREST, ChatWallpaperPreset.fromWire("aurora_forest"))
        assertEquals(WallpaperStrength.STRONG, WallpaperStrength.fromWire("strong"))
        assertEquals(WallpaperBlur.HEAVY, WallpaperBlur.fromWire("heavy"))

        assertTrue(glowFits(400f, 180f, 24f))
        assertFalse(glowFits(0f, 100f, 10f))
        assertFalse(glowFits(4000f, 3000f, 50f))
    }

    @Test
    fun `Notification quiet hours and plain-text sanitization handle edge cases`() {
        assertTrue(inQuietWindow(22 * 60, 7 * 60, 22 * 60))
        assertTrue(inQuietWindow(22 * 60, 7 * 60, 23 * 60 + 45))
        assertTrue(inQuietWindow(22 * 60, 7 * 60, 3 * 60))
        assertFalse(inQuietWindow(22 * 60, 7 * 60, 7 * 60))
        assertFalse(inQuietWindow(22 * 60, 7 * 60, 14 * 60))
        assertTrue(inQuietWindow(9 * 60, 17 * 60, 12 * 60))
        assertFalse(inQuietWindow(9 * 60, 17 * 60, 20 * 60))
        assertFalse(inQuietWindow(10 * 60, 10 * 60, 10 * 60))

        assertEquals("07:05", formatMinuteOfDay(7 * 60 + 5))
        assertEquals("22:00", formatMinuteOfDay(22 * 60))

        val plain =
            toPlainNotificationText(
                "<thinking>secret chain</thinking>\n**Done!** See [report](https://example.com) and ```kt\nprintln(1)\n```",
            )
        assertFalse(plain.contains("secret chain"))
        assertTrue(plain.contains("Done!"))
        assertTrue(plain.contains("report"))
        assertTrue(plain.contains("[代码片段]"))
    }

    @Test
    fun `AppIconManager presets have unique ids and aliases with MainActivity default`() {
        val presets = AppIconManager.presets
        assertEquals(9, presets.size)
        assertEquals(presets.size, presets.map { it.id }.toSet().size)
        assertEquals(presets.size, presets.map { it.aliasClassName }.toSet().size)
        assertEquals("default", presets.first().id)
        assertEquals("com.agentplatform.mobile.MainActivity", presets.first().aliasClassName)
    }

    @Test
    fun `findMatchingBlockIndices searches prose and grouped tool outputs case-insensitively`() {
        val blocks =
            listOf(
                ConversationBlock.Single(TranscriptItem(id = "1", kind = TranscriptKind.USER, text = "Check Gradle build")),
                ConversationBlock.Activity(
                    listOf(
                        TranscriptItem(id = "2", kind = TranscriptKind.TOOL, command = "./gradlew testDebugUnitTest", output = "BUILD SUCCESSFUL"),
                    ),
                ),
                ConversationBlock.Single(TranscriptItem(id = "3", kind = TranscriptKind.ASSISTANT, text = "All tests passed.")),
            )
        assertEquals(listOf(0, 1), findMatchingBlockIndices(blocks, "gradle"))
        assertEquals(listOf(1), findMatchingBlockIndices(blocks, "successful"))
        assertEquals(emptyList<Int>(), findMatchingBlockIndices(blocks, "   "))
    }

    // ----------------------------------------------------------------- Security & Hardening Regressions

    @Test
    fun `PendingSessionMeta defaults controlConnected to false for preview and honors explicit takeover`() {
        val host = HostDevice(runnerId = "r1", online = true, revoked = false, hello = HostHello.Empty)
        val previewRow =
            PendingSessionMeta(
                runnerId = "r1",
                hubSessionId = "h1",
                readOnly = false,
                controlConnected = false,
            ).toPlaceholderRow(host)
        assertFalse(previewRow.binding.controlConnected)

        val liveRow =
            PendingSessionMeta(
                runnerId = "r1",
                hubSessionId = "h2",
                readOnly = false,
                controlConnected = true,
            ).toPlaceholderRow(host)
        assertTrue(liveRow.binding.controlConnected)
    }

    @Test
    fun `WallpaperStore computeInSampleSize scales high-res bitmaps safely without OOM`() {
        assertEquals(1, WallpaperStore.computeInSampleSize(1200, 800, 2560))
        assertEquals(1, WallpaperStore.computeInSampleSize(2560, 1440, 2560))
        assertEquals(2, WallpaperStore.computeInSampleSize(5120, 3840, 2560))
        assertEquals(4, WallpaperStore.computeInSampleSize(10240, 7680, 2560))
        assertEquals(1, WallpaperStore.computeInSampleSize(0, 0, 2560))
    }

    @Test
    fun `AgentNotifications notificationIdFor stays above reserved foreground and test IDs`() {
        val ids =
            listOf("", "approval:a1", "question:q1", "reply:r1", "error:e1", "ntfy:n1", "\u0000\uFFFF")
                .map { AgentNotifications.notificationIdFor(it) }
        for (id in ids) {
            assertTrue("id=$id must be >= 10000", id >= AgentNotifications.DYNAMIC_ID_BASE)
            assertFalse(id == AgentNotifications.FOREGROUND_NOTIFICATION_ID)
            assertFalse(id == AgentNotifications.TEST_NOTIFICATION_ID)
            assertFalse(id == 0)
        }
    }

    @Test
    fun `FolderPath edge cases reject Windows reserved names, trailing dots, control chars, and double slashes`() {
        assertEquals("C:/", FolderPath.normalize("C://"))
        assertEquals("C:/Projects/App", FolderPath.normalize("C:\\\\Projects///App///"))
        assertEquals("~", FolderPath.shortDisplay("/", "/"))
        assertEquals("~/etc", FolderPath.shortDisplay("/etc", "/"))
        assertEquals("C:/", FolderPath.shortDisplay("C:/", "D:/Home"))

        assertNotNull(FolderPath.validateNewFolderName("CON"))
        assertNotNull(FolderPath.validateNewFolderName("nul.txt"))
        assertNotNull(FolderPath.validateNewFolderName("folder."))
        assertNotNull(FolderPath.validateNewFolderName("bad\u0007name"))
        assertEquals("目录不存在或已被移动", describeFsError("path_not_found", "fallback"))
        assertEquals("fallback", describeFsError(null, "fallback"))
    }

    @Test
    fun `ntfy validators block non-HTTPS, credentials-in-URL, CRLF header injection, and bad topics`() {
        assertNull(validateNtfyServer("https://ntfy.sh"))
        assertNull(validateNtfyServer("https://push.example.com:8443/sub"))
        assertNotNull(validateNtfyServer("http://ntfy.sh"))
        assertNotNull(validateNtfyServer("https://user:pass@ntfy.sh"))
        assertNotNull(validateNtfyServer("https://ntfy.sh?foo=bar"))
        assertNotNull(validateNtfyServer("https://ntfy.sh\r\nX-Injected: 1"))

        assertNull(validateNtfyTopic("my-agenthub_alerts-1"))
        assertNotNull(validateNtfyTopic(""))
        assertNotNull(validateNtfyTopic("bad/topic"))
        assertNotNull(validateNtfyTopic("bad?topic"))

        assertNull(validateNtfyToken(""))
        assertNull(validateNtfyToken("tk_secret_12345"))
        assertNotNull(validateNtfyToken("tk_bad\r\nAuthorization: evil"))
    }

    @Test
    fun `SessionNotificationMonitor parses string and object turn status and error payloads`() {
        assertEquals("failed", SessionNotificationMonitor.extractTurnStatus(JSONObject("""{"status":"Failed"}""")))
        assertEquals(
            "failed",
            SessionNotificationMonitor.extractTurnStatus(JSONObject("""{"status":{"type":"failed"}}""")),
        )
        assertEquals(
            "rate limit exceeded",
            SessionNotificationMonitor.extractErrorMessage(JSONObject("""{"error":"rate limit exceeded"}""")),
        )
        assertEquals(
            "quota_exhausted",
            SessionNotificationMonitor.extractErrorMessage(JSONObject("""{"error":{"code":"quota_exhausted"}}""")),
        )
        assertEquals(
            "Upstream 502",
            SessionNotificationMonitor.extractErrorMessage(JSONObject("""{"error":{"message":"Upstream 502","code":"502"}}""")),
        )
    }

    @Test
    fun `SessionNotificationMonitor parses thread status changes and uses v2 high-importance reply channel`() {
        assertEquals("agenthub_replies_v2", AgentNotifications.CHANNEL_REPLIES)
        assertEquals(
            ExecutionState.RUNNING,
            SessionNotificationMonitor.extractThreadStatusState(
                JSONObject("""{"binding":{"execution_state":"running"}}"""),
            ),
        )
        assertEquals(
            ExecutionState.IDLE,
            SessionNotificationMonitor.extractThreadStatusState(
                JSONObject("""{"binding":{"execution_state":"idle"}}"""),
            ),
        )
        assertEquals(
            ExecutionState.ERROR,
            SessionNotificationMonitor.extractThreadStatusState(
                JSONObject("""{"raw":{"params":{"status":{"type":"failed"}}}}"""),
            ),
        )
    }
}
