package com.agentplatform.mobile.notify

import com.agentplatform.mobile.data.ApprovalNotificationPrimaryAction
import com.agentplatform.mobile.data.buildApprovalNotificationPlan
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

class FcmPushTest {
    @Before
    fun setUp() {
        NotificationDedupRegistry.clear()
    }

    @Test
    fun `FcmMessagePayload parses approval, question, reply, error, cancel, and test messages`() {
        val appr =
            FcmMessagePayload.parse(
                mapOf(
                    "type" to "approval",
                    "runner_id" to "dev-1",
                    "hub_session_id" to "hub-1",
                    "host_generation" to "gen-1",
                    "approval_id" to "appr-42",
                    "title" to "允许执行构建",
                    "body" to "npm test",
                    "can_approve" to "true",
                    "can_decline" to "false",
                ),
            ) as? FcmMessagePayload.Approval
        assertNotNull(appr)
        assertEquals("appr-42", appr!!.approvalId)
        assertTrue(appr.canApprove)
        assertFalse(appr.canDecline)

        val cancel = FcmMessagePayload.parse(mapOf("type" to "cancel_approval", "approval_id" to "appr-42"))
        assertEquals(FcmMessagePayload.CancelApproval("appr-42"), cancel)

        val reply =
            FcmMessagePayload.parse(
                mapOf(
                    "type" to "reply",
                    "event_id" to "ev-1",
                    "runner_id" to "dev-1",
                    "hub_session_id" to "hub-1",
                    "title" to "AgentHub 已完成",
                    "body" to "构建成功",
                    "allow_quick_reply" to "true",
                ),
            ) as? FcmMessagePayload.Reply
        assertNotNull(reply)
        assertTrue(reply!!.allowQuickReply)

        assertNull(FcmMessagePayload.parse(mapOf("type" to "approval", "runner_id" to "dev-1")))
        assertNull(FcmMessagePayload.parse(mapOf("type" to "unknown")))
    }

    @Test
    fun `dispatchParsedPayload honors dedup, active-session suppression, quiet hours, and cancellations`() {
        val settings = NotificationSettings(fcmPushEnabled = true, notifyApprovals = true, notifyReplies = true)
        val posted = mutableListOf<String>()
        val canceled = mutableListOf<String>()

        fun dispatch(
            payload: FcmMessagePayload,
            cfg: NotificationSettings = settings,
            viewing: String? = null,
            quiet: Boolean = false,
        ): Boolean =
            FcmPushManager.dispatchParsedPayload(
                payload = payload,
                settings = cfg,
                isViewingSession = { key -> viewing != null && key == viewing },
                isQuietNow = { quiet },
                markIfNew = { key -> NotificationDedupRegistry.markIfNew(key, nowMs = 1_000L) },
                postApproval = { posted.add("appr:${it.approvalId}") },
                cancelApproval = { canceled.add("appr:$it") },
                postQuestion = { posted.add("q:${it.questionId}") },
                cancelQuestion = { canceled.add("q:$it") },
                postReply = { posted.add("reply:${it.eventId}") },
                postError = { posted.add("err:${it.eventId}") },
                postTest = { posted.add("test:${it.eventId}") },
            )

        val appr =
            FcmMessagePayload.Approval("r1", "h1", "g1", "a1", "审批", "cmd", true, true)
        // Suppressed while actively viewing same session
        assertFalse(dispatch(appr, viewing = "r1/h1"))
        // Suppressed during quiet hours
        assertFalse(dispatch(appr, quiet = true))
        // Delivered normally once, then deduplicated
        assertTrue(dispatch(appr))
        assertFalse(dispatch(appr))
        assertEquals(listOf("appr:a1"), posted)

        // FCM approval payloads omit risk metadata and must fail closed to in-session review.
        val fcmPlan =
            buildApprovalNotificationPlan(
                title = appr.title,
                canApprove = appr.canApprove,
                canDecline = appr.canDecline,
                riskLevel = null,
                hasDiff = false,
            )
        assertEquals(ApprovalNotificationPrimaryAction.REVIEW_IN_SESSION, fcmPlan.primaryAction)
        assertTrue(fcmPlan.showDeclineAction)

        // Cancel always runs even during quiet hours or when disabled
        assertTrue(dispatch(FcmMessagePayload.CancelApproval("a1"), quiet = true))
        assertEquals(listOf("appr:a1"), canceled)

        // Respects category switch
        val reply = FcmMessagePayload.Reply("ev-9", "r1", "h1", "g1", "Done", "ok", false)
        assertFalse(dispatch(reply, cfg = settings.copy(notifyReplies = false)))
        assertTrue(dispatch(reply, cfg = settings))
    }

    @Test
    fun startupPermissionPromptsOnApi33FreshInstallAndRetryUntilPermanentlyDenied() {
        assertFalse(
            shouldAutoRequestNotificationPermission(
                sdkInt = 32,
                hasPermission = false,
                alreadyRequestedThisLaunch = false,
                permanentlyDenied = false,
                shouldShowRationale = false,
            ),
        )
        assertFalse(
            shouldAutoRequestNotificationPermission(
                sdkInt = 36,
                hasPermission = true,
                alreadyRequestedThisLaunch = false,
                permanentlyDenied = false,
                shouldShowRationale = false,
            ),
        )
        assertTrue(
            shouldAutoRequestNotificationPermission(
                sdkInt = 36,
                hasPermission = false,
                alreadyRequestedThisLaunch = false,
                permanentlyDenied = false,
                shouldShowRationale = false,
            ),
        )
        assertFalse(
            shouldAutoRequestNotificationPermission(
                sdkInt = 36,
                hasPermission = false,
                alreadyRequestedThisLaunch = true,
                permanentlyDenied = false,
                shouldShowRationale = true,
            ),
        )
        assertTrue(
            shouldAutoRequestNotificationPermission(
                sdkInt = 36,
                hasPermission = false,
                alreadyRequestedThisLaunch = false,
                permanentlyDenied = false,
                shouldShowRationale = true,
            ),
        )
        assertFalse(
            shouldAutoRequestNotificationPermission(
                sdkInt = 36,
                hasPermission = false,
                alreadyRequestedThisLaunch = false,
                permanentlyDenied = true,
                shouldShowRationale = false,
            ),
        )
        assertTrue(
            shouldAutoRequestNotificationPermission(
                sdkInt = 36,
                hasPermission = false,
                alreadyRequestedThisLaunch = false,
                permanentlyDenied = true,
                shouldShowRationale = true,
            ),
        )
    }

    @Test
    fun fcmZeroBarV2MigrationDisablesLegacyBackgroundAndNtfyChannels() {
        val migrated =
            resolveFcmZeroBarMigration(
                fcmConfigured = true,
                fcmPushEnabled = true,
                migratedV2 = false,
                storedBackgroundMonitor = true,
                storedNtfyEnabled = true,
            )
        assertFalse(migrated.backgroundMonitor)
        assertFalse(migrated.ntfyEnabled)
        assertTrue(migrated.shouldPersistMigration)
        assertFalse(
            AgentMonitorService.wantRunning(
                NotificationSettings(
                    fcmPushEnabled = true,
                    backgroundMonitor = migrated.backgroundMonitor,
                    ntfyEnabled = migrated.ntfyEnabled,
                    ntfyTopic = "my-saved-topic",
                ),
            ),
        )

        val afterUserOptIn =
            resolveFcmZeroBarMigration(
                fcmConfigured = true,
                fcmPushEnabled = true,
                migratedV2 = true,
                storedBackgroundMonitor = false,
                storedNtfyEnabled = true,
            )
        assertFalse(afterUserOptIn.backgroundMonitor)
        assertTrue(afterUserOptIn.ntfyEnabled)
        assertFalse(afterUserOptIn.shouldPersistMigration)

        val nonFcm =
            resolveFcmZeroBarMigration(
                fcmConfigured = false,
                fcmPushEnabled = true,
                migratedV2 = false,
                storedBackgroundMonitor = null,
                storedNtfyEnabled = true,
            )
        assertTrue(nonFcm.backgroundMonitor)
        assertTrue(nonFcm.ntfyEnabled)
        assertFalse(nonFcm.shouldPersistMigration)
    }

    @Test
    fun `alert channels rotate to v3 and diagnostics catch silent downgrade and resolve OEM power targets`() {
        assertEquals("agenthub_requests_v3", AgentNotifications.CHANNEL_REQUESTS)
        assertEquals("agenthub_replies_v3", AgentNotifications.CHANNEL_REPLIES)
        assertEquals("agenthub_errors_v3", AgentNotifications.CHANNEL_ERRORS)
        assertFalse(NotificationChannelDiagnostics.evaluateAlertChannelHeadsUpAndSoundReady(2, true))
        assertFalse(NotificationChannelDiagnostics.evaluateAlertChannelHeadsUpAndSoundReady(3, true))
        assertFalse(NotificationChannelDiagnostics.evaluateAlertChannelHeadsUpAndSoundReady(4, false))
        assertTrue(NotificationChannelDiagnostics.evaluateAlertChannelHeadsUpAndSoundReady(4, true))
        val vivoSpecs = NotificationChannelDiagnostics.buildOemPowerSpecs("vivo", "vivo")
        assertTrue(vivoSpecs.any { it.first == "com.iqoo.powersaving" })
        assertTrue(vivoSpecs.any { it.first == "com.vivo.permissionmanager" })
        val xiaomiSpecs = NotificationChannelDiagnostics.buildOemPowerSpecs("Xiaomi", "Redmi")
        assertTrue(xiaomiSpecs.any { it.first == "com.miui.powerkeeper" })
        assertTrue(NotificationChannelDiagnostics.buildOemPowerSpecs("Google", "Pixel").isEmpty())
    }

    @Test
    fun `proactive startup permission advisor escalates through runtime battery channel and OEM float`() {
        assertTrue(NotificationChannelDiagnostics.isOemRequiringManualFloatGrant("vivo", "vivo"))
        assertFalse(NotificationChannelDiagnostics.isOemRequiringManualFloatGrant("Google", "Pixel"))
        assertEquals(
            StartupProactivePermissionStep.REQUEST_RUNTIME_PERMISSION,
            NotificationChannelDiagnostics.resolveAgentHubProactivePermissionStep(
                sdkInt = 36, alertsWanted = true, hasRuntimePermission = false, notificationsEnabled = false,
                headsUpReady = false, batteryOptimizationIgnored = false, permanentlyDenied = false,
                shouldShowRationale = false, alreadyRequestedRuntimeThisLaunch = false,
                alreadyRequestedBatteryThisLaunch = false, autoBatteryPromptedBefore = false,
                isOemManualFloatRom = true, oemFloatConfirmedV3 = false,
                snoozedNotifThisLaunch = false, snoozedHeadsUpThisLaunch = false,
            ),
        )
        assertEquals(
            StartupProactivePermissionStep.SHEET_ENABLE_NOTIFICATIONS,
            NotificationChannelDiagnostics.resolveAgentHubProactivePermissionStep(
                sdkInt = 36, alertsWanted = true, hasRuntimePermission = false, notificationsEnabled = false,
                headsUpReady = false, batteryOptimizationIgnored = false, permanentlyDenied = true,
                shouldShowRationale = false, alreadyRequestedRuntimeThisLaunch = false,
                alreadyRequestedBatteryThisLaunch = false, autoBatteryPromptedBefore = false,
                isOemManualFloatRom = true, oemFloatConfirmedV3 = false,
                snoozedNotifThisLaunch = false, snoozedHeadsUpThisLaunch = false,
            ),
        )
        assertEquals(
            StartupProactivePermissionStep.REQUEST_BATTERY_EXEMPTION,
            NotificationChannelDiagnostics.resolveAgentHubProactivePermissionStep(
                sdkInt = 36, alertsWanted = true, hasRuntimePermission = true, notificationsEnabled = true,
                headsUpReady = true, batteryOptimizationIgnored = false, permanentlyDenied = false,
                shouldShowRationale = false, alreadyRequestedRuntimeThisLaunch = true,
                alreadyRequestedBatteryThisLaunch = false, autoBatteryPromptedBefore = false,
                isOemManualFloatRom = true, oemFloatConfirmedV3 = false,
                snoozedNotifThisLaunch = false, snoozedHeadsUpThisLaunch = false,
            ),
        )
        assertEquals(
            StartupProactivePermissionStep.SHEET_ENABLE_CHANNEL_HEADS_UP,
            NotificationChannelDiagnostics.resolveAgentHubProactivePermissionStep(
                sdkInt = 36, alertsWanted = true, hasRuntimePermission = true, notificationsEnabled = true,
                headsUpReady = false, batteryOptimizationIgnored = true, permanentlyDenied = false,
                shouldShowRationale = false, alreadyRequestedRuntimeThisLaunch = true,
                alreadyRequestedBatteryThisLaunch = true, autoBatteryPromptedBefore = true,
                isOemManualFloatRom = true, oemFloatConfirmedV3 = false,
                snoozedNotifThisLaunch = false, snoozedHeadsUpThisLaunch = false,
            ),
        )
        assertEquals(
            StartupProactivePermissionStep.SHEET_CONFIRM_OEM_FLOAT,
            NotificationChannelDiagnostics.resolveAgentHubProactivePermissionStep(
                sdkInt = 36, alertsWanted = true, hasRuntimePermission = true, notificationsEnabled = true,
                headsUpReady = true, batteryOptimizationIgnored = true, permanentlyDenied = false,
                shouldShowRationale = false, alreadyRequestedRuntimeThisLaunch = true,
                alreadyRequestedBatteryThisLaunch = true, autoBatteryPromptedBefore = true,
                isOemManualFloatRom = true, oemFloatConfirmedV3 = false,
                snoozedNotifThisLaunch = false, snoozedHeadsUpThisLaunch = false,
            ),
        )
        assertEquals(
            StartupProactivePermissionStep.NONE,
            NotificationChannelDiagnostics.resolveAgentHubProactivePermissionStep(
                sdkInt = 36, alertsWanted = true, hasRuntimePermission = true, notificationsEnabled = true,
                headsUpReady = true, batteryOptimizationIgnored = true, permanentlyDenied = false,
                shouldShowRationale = false, alreadyRequestedRuntimeThisLaunch = true,
                alreadyRequestedBatteryThisLaunch = true, autoBatteryPromptedBefore = true,
                isOemManualFloatRom = true, oemFloatConfirmedV3 = true,
                snoozedNotifThisLaunch = false, snoozedHeadsUpThisLaunch = false,
            ),
        )
    }
}
