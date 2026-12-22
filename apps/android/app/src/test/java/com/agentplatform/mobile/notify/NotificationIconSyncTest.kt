package com.agentplatform.mobile.notify

import com.agentplatform.mobile.R
import com.agentplatform.mobile.data.AppIconManager
import com.agentplatform.mobile.data.ExecutionState
import com.agentplatform.mobile.data.ParsedEventItem
import com.agentplatform.mobile.data.ParsedRemotePayload
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class NotificationIconSyncTest {
    @Test
    fun `every app icon preset binds a unique launcher background drawable and opaque notification accent`() {
        val presets = AppIconManager.presets
        assertEquals(9, presets.size)
        assertEquals(presets.size, presets.map { it.id }.toSet().size)
        assertEquals(presets.size, presets.map { it.aliasClassName }.toSet().size)
        assertEquals("default", presets.first().id)
        assertEquals("com.agentplatform.mobile.MainActivity", presets.first().aliasClassName)
        val backgrounds = presets.map { it.backgroundDrawableRes }.toSet()
        val accents = presets.map { it.notificationColorArgb }.toSet()
        assertEquals(presets.size, backgrounds.size)
        assertEquals(presets.size, accents.size)
        for (preset in presets) {
            assertNotEquals(0, preset.backgroundDrawableRes)
            val alpha = (preset.notificationColorArgb ushr 24) and 0xFF
            assertEquals("preset ${preset.id} accent must be opaque", 0xFF, alpha)
        }
    }

    @Test
    fun `notification icon appearance uses clean standard layout without conversation shortcut or right-side largeIcon`() {
        for (preset in AppIconManager.presets) {
            val appearance = AgentNotifications.iconAppearanceFor(preset.id)
            assertEquals(preset.id, appearance.presetId)
            assertEquals(R.drawable.ic_notification_agenthub, appearance.smallIconRes)
            assertEquals(preset.backgroundDrawableRes, appearance.backgroundDrawableRes)
            assertEquals(preset.notificationColorArgb, appearance.accentColorArgb)
            assertFalse("preset ${preset.id} must not use conversation shortcut", appearance.usesConversationShortcut)
            assertFalse("preset ${preset.id} must never set right-side largeIcon", appearance.setsRightSideLargeIcon)
        }

        val fallback = AgentNotifications.iconAppearanceFor("nonexistent_preset")
        val defaultPreset = AppIconManager.presetById("default")
        assertEquals("default", fallback.presetId)
        assertEquals(defaultPreset.backgroundDrawableRes, fallback.backgroundDrawableRes)
        assertEquals(defaultPreset.notificationColorArgb, fallback.accentColorArgb)
        assertFalse(fallback.usesConversationShortcut)
        assertFalse(fallback.setsRightSideLargeIcon)
    }

    @Test
    fun `legacy conversation shortcut ids are detected for cleanup without touching user shortcuts`() {
        assertTrue(AgentNotifications.isLegacyConversationShortcutId("ah_conv_guardian_snow"))
        assertTrue(AgentNotifications.isLegacyConversationShortcutId("ah_conv_reply_1a2b3c4d_default"))
        assertFalse(AgentNotifications.isLegacyConversationShortcutId("unmanaged_user_shortcut"))
        assertFalse(AgentNotifications.isLegacyConversationShortcutId(""))
    }

    @Test
    fun `monitor service republishes foreground notification when icon changes even if status text is unchanged`() {
        assertFalse(
            AgentMonitorService.shouldRepublishForegroundNotification(
                lastText = "已连接 Gateway，随时推送审批与完成通知",
                nextText = "已连接 Gateway，随时推送审批与完成通知",
                lastIconId = "default",
                nextIconId = "default",
            ),
        )
        assertTrue(
            AgentMonitorService.shouldRepublishForegroundNotification(
                lastText = "已连接 Gateway，随时推送审批与完成通知",
                nextText = "已连接 Gateway，随时推送审批与完成通知",
                lastIconId = "default",
                nextIconId = "snow",
            ),
        )
        assertTrue(
            AgentMonitorService.shouldRepublishForegroundNotification(
                lastText = "正在连接 Gateway…",
                nextText = "已连接 Gateway，随时推送审批与完成通知",
                lastIconId = "snow",
                nextIconId = "snow",
            ),
        )
        assertTrue(
            AgentMonitorService.shouldRepublishForegroundNotification(
                lastText = "已连接 Gateway，随时推送审批与完成通知",
                nextText = "已连接 Gateway，随时推送审批与完成通知",
                lastIconId = "snow",
                nextIconId = "snow",
                forceRefresh = true,
            ),
        )
    }

    @Test
    fun `deferred app icon resolver preserves pending icon on launch and detects alias mismatch`() {
        assertEquals(
            "azure",
            AppIconManager.resolveIconIdOnLaunch(
                storedIconId = "azure",
                activeAliasId = "default",
                pendingLauncherIconId = "azure",
            ),
        )
        assertEquals(
            "violet",
            AppIconManager.resolveIconIdOnLaunch(
                storedIconId = "default",
                activeAliasId = "violet",
                pendingLauncherIconId = null,
            ),
        )
        assertTrue(AppIconManager.shouldApplyDeferredLauncherIcon("default", "azure"))
        assertFalse(AppIconManager.shouldApplyDeferredLauncherIcon("azure", "azure"))
        assertFalse(AppIconManager.shouldApplyDeferredLauncherIcon("default", null))
    }

    @Test
    fun `SessionTurnTrackingState clears stale bg tools on new turn or process exit and deduplicates reply previews`() {
        val tracker = SessionTurnTrackingState()
        val key = "r1/h1"

        val bgLaunch =
            ParsedRemotePayload.ItemLifecycle(
                eventKind = "item/completed",
                hostGeneration = "g1",
                eventHubSessionId = "h1",
                binding = null,
                bindingCurrentTurnId = "t1",
                eventTurnId = "t1",
                itemId = "call-1",
                item =
                    ParsedEventItem(
                        type = "commandExecution",
                        id = "call-1",
                        text = "",
                        status = "completed",
                        failureReason = "",
                        command = "npm run dev",
                        output = "Process running with session ID 42",
                        toolName = "exec_command",
                        server = null,
                        name = null,
                        fileChangeLabel = null,
                        fileChangeDiff = null,
                        background = true,
                        backgroundExplicit = true,
                    ),
            )
        assertTrue(tracker.trackLifecycleItem(key, bgLaunch))
        assertTrue(tracker.hasActiveBgTools(key))

        val bgExit =
            bgLaunch.copy(
                itemId = "call-2",
                item =
                    bgLaunch.item!!.copy(
                        id = "call-2",
                        output = "Process exited with code 0",
                        background = false,
                        backgroundExplicit = false,
                    ),
            )
        assertFalse(tracker.trackLifecycleItem(key, bgExit))
        assertFalse(tracker.hasActiveBgTools(key))

        assertTrue(tracker.trackLifecycleItem(key, bgLaunch))
        assertTrue(tracker.hasActiveBgTools(key))
        tracker.onTurnStarted(key)
        assertFalse(tracker.hasActiveBgTools(key))

        tracker.appendStreamingReply(key, 10L, "已完成")
        tracker.appendStreamingReply(key, 10L, "已完成")
        tracker.appendStreamingReply(key, 11L, "修复，见 [local_path_redacted]")
        val streamBody = formatCompletionNotificationBody(tracker.consumeReplyPreview(key, null), "fallback")
        assertEquals("已完成修复，见 （本机路径已隐藏）", streamBody)

        val completedMsg =
            bgLaunch.copy(
                itemId = "msg-1",
                item =
                    bgLaunch.item!!.copy(
                        type = "agentMessage",
                        id = "msg-1",
                        text = "<thinking>internal</thinking>**380 项测试全部通过**",
                        output = "",
                        background = false,
                        backgroundExplicit = null,
                    ),
            )
        tracker.trackLifecycleItem(key, completedMsg)
        val msgBody = formatCompletionNotificationBody(tracker.consumeReplyPreview(key, null), "fallback")
        assertEquals("380 项测试全部通过", msgBody)
        assertEquals("fallback", formatCompletionNotificationBody(tracker.consumeReplyPreview(key, null), "fallback"))
    }

    @Test
    fun `NotificationActionReceiver quickReplyClientCmdId is deterministic within 2-minute bucket`() {
        val t0 = 1_700_000_040_000L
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
            NotificationActionReceiver.quickReplyClientCmdId("r1", "hub1", "gen1", "继续执行", nowEpochMs = t0 + 120_000L)
        assertNotEquals(id1, nextWindowId)

        val differentTextId =
            NotificationActionReceiver.quickReplyClientCmdId("r1", "hub1", "gen1", "先暂停", nowEpochMs = t0)
        assertNotEquals(id1, differentTextId)
    }

    @Test
    fun `monitor notification text reflects gateway and ntfy states without false reconnect`() {
        assertEquals(
            "正在连接 Gateway…",
            AgentNotifications.formatMonitorNotificationText(
                AgentNotifications.MonitorNotificationState(gatewayEnabled = true, gatewayConnected = false, gatewayEverConnected = false),
            ),
        )
        assertEquals(
            "已连接 Gateway，随时推送审批与完成通知",
            AgentNotifications.formatMonitorNotificationText(
                AgentNotifications.MonitorNotificationState(gatewayEnabled = true, gatewayConnected = true, gatewayEverConnected = true),
            ),
        )
        assertEquals(
            "正在重新连接 Gateway…",
            AgentNotifications.formatMonitorNotificationText(
                AgentNotifications.MonitorNotificationState(gatewayEnabled = true, gatewayConnected = false, gatewayEverConnected = true),
            ),
        )
        assertEquals(
            "已连接 ntfy 推送通道，等待远端消息",
            AgentNotifications.formatMonitorNotificationText(
                AgentNotifications.MonitorNotificationState(gatewayEnabled = false, gatewayConnected = false, ntfyEnabled = true, ntfyConnected = true, ntfyEverConnected = true),
            ),
        )
        assertEquals(
            "已连接 Gateway 与 ntfy，随时推送审批与完成通知",
            AgentNotifications.formatMonitorNotificationText(
                AgentNotifications.MonitorNotificationState(gatewayEnabled = true, gatewayConnected = true, gatewayEverConnected = true, ntfyEnabled = true, ntfyConnected = true, ntfyEverConnected = true),
            ),
        )

        val base = NotificationSettings(ntfyEnabled = true, ntfyServer = "https://ntfy.sh/", ntfyTopic = "demo")
        val same = base.copy(ntfyServer = "https://ntfy.sh")
        val diff = base.copy(ntfyTopic = "demo2")
        assertEquals(AgentMonitorService.fingerprintNtfy(base), AgentMonitorService.fingerprintNtfy(same))
        assertNotEquals(AgentMonitorService.fingerprintNtfy(base), AgentMonitorService.fingerprintNtfy(diff))
    }

    @Test
    fun `quiet hours, plain-text sanitization, and dynamic notification IDs handle edge cases`() {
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
    fun `SessionNotificationMonitor parses string and object turn status, errors, and thread states`() {
        assertEquals("failed", SessionNotificationMonitor.extractTurnStatus(JSONObject("""{"status":"Failed"}""")))
        assertEquals("failed", SessionNotificationMonitor.extractTurnStatus(JSONObject("""{"status":{"type":"failed"}}""")))
        assertEquals("rate limit exceeded", SessionNotificationMonitor.extractErrorMessage(JSONObject("""{"error":"rate limit exceeded"}""")))
        assertEquals("quota_exhausted", SessionNotificationMonitor.extractErrorMessage(JSONObject("""{"error":{"code":"quota_exhausted"}}""")))
        assertEquals("Upstream 502", SessionNotificationMonitor.extractErrorMessage(JSONObject("""{"error":{"message":"Upstream 502","code":"502"}}""")))

        assertEquals(ExecutionState.RUNNING, SessionNotificationMonitor.extractThreadStatusState(JSONObject("""{"binding":{"execution_state":"running"}}""")))
        assertEquals(ExecutionState.IDLE, SessionNotificationMonitor.extractThreadStatusState(JSONObject("""{"binding":{"execution_state":"idle"}}""")))
        assertEquals(ExecutionState.ERROR, SessionNotificationMonitor.extractThreadStatusState(JSONObject("""{"raw":{"params":{"status":{"type":"failed"}}}}""")))
    }
}
