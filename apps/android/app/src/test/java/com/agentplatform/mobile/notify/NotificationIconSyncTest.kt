package com.agentplatform.mobile.notify

import com.agentplatform.mobile.R
import com.agentplatform.mobile.data.AppIconManager
import com.agentplatform.mobile.data.ParsedEventItem
import com.agentplatform.mobile.data.ParsedRemotePayload
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class NotificationIconSyncTest {
    @Test
    fun `every app icon preset binds a unique launcher background drawable and opaque notification accent`() {
        val presets = AppIconManager.presets
        assertEquals(9, presets.size)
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
    fun `connection channel uses v2 silent low-importance id`() {
        assertEquals("agenthub_connection_v2", AgentNotifications.CHANNEL_CONNECTION)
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
}
