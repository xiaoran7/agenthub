package com.agentplatform.mobile

import android.Manifest
import android.app.Notification
import android.app.NotificationManager
import android.os.Build
import android.os.SystemClock
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.agentplatform.mobile.notify.AgentNotifications
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class ApprovalNotificationTest {
    @Test
    fun redactedApprovalOpensSessionOnlyAfterAuthentication() {
        assumeTrue(Build.VERSION.SDK_INT >= 33)
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val context = instrumentation.targetContext
        val manager = context.getSystemService(NotificationManager::class.java)
        val approvalId = "agenthub-isolated-notification-action-test"
        val notificationId = AgentNotifications.approvalNotificationId(approvalId)
        instrumentation.uiAutomation.grantRuntimePermission(context.packageName, Manifest.permission.POST_NOTIFICATIONS)
        try {
            AgentNotifications.postApproval(
                context = context,
                runnerId = "runner-fixture",
                hubSessionId = "session-fixture",
                hostGeneration = "generation-fixture",
                approvalId = approvalId,
                title = "Private approval title",
                body = "Private approval body",
            )
            val deadline = SystemClock.elapsedRealtime() + 3000
            var entry = manager.activeNotifications.singleOrNull { it.id == notificationId }
            while (entry == null && SystemClock.elapsedRealtime() < deadline) {
                SystemClock.sleep(50)
                entry = manager.activeNotifications.singleOrNull { it.id == notificationId }
            }
            val posted = requireNotNull(entry).notification
            val redacted = requireNotNull(posted.publicVersion)
            val action = redacted.actions.single()
            assertEquals(Notification.VISIBILITY_PRIVATE, posted.visibility)
            assertTrue(posted.actions.all { it.isAuthenticationRequired })
            assertEquals("AgentHub 等待授权", redacted.extras.getCharSequence(Notification.EXTRA_TITLE).toString())
            assertEquals("解锁后处理", action.title.toString())
            assertTrue(action.isAuthenticationRequired)
            assertNotNull(posted.contentIntent)
            assertEquals(posted.contentIntent, action.actionIntent)
            assertEquals(posted.contentIntent, redacted.contentIntent)
        } finally {
            manager.cancel(notificationId)
        }
    }

    @Test
    fun redactedQuestionReplyAndErrorPreserveUnlockOpenIntent() {
        assumeTrue(Build.VERSION.SDK_INT >= 33)
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val context = instrumentation.targetContext
        val manager = context.getSystemService(NotificationManager::class.java)
        instrumentation.uiAutomation.grantRuntimePermission(context.packageName, Manifest.permission.POST_NOTIFICATIONS)
        val qId = "agenthub-isolated-question-test"
        val qNotifId = AgentNotifications.questionNotificationId(qId)
        val replyNotifId = AgentNotifications.notificationIdFor("reply:runner-fixture/session-fixture")
        val errorNotifId = AgentNotifications.notificationIdFor("error:runner-fixture/session-fixture")
        try {
            AgentNotifications.postQuestion(context, "runner-fixture", "session-fixture", qId, "Private Q", "Secret question")
            AgentNotifications.postReply(context, "runner-fixture", "session-fixture", "gen-1", "Private Reply", "Secret answer")
            AgentNotifications.postError(context, "runner-fixture/session-fixture", "Private Error", "Secret stack")
            val deadline = SystemClock.elapsedRealtime() + 3000
            while (SystemClock.elapsedRealtime() < deadline) {
                val ids = manager.activeNotifications.map { it.id }.toSet()
                if (qNotifId in ids && replyNotifId in ids && errorNotifId in ids) break
                SystemClock.sleep(50)
            }
            val qPosted = requireNotNull(manager.activeNotifications.singleOrNull { it.id == qNotifId }).notification
            val qRedacted = requireNotNull(qPosted.publicVersion)
            assertEquals(Notification.VISIBILITY_PRIVATE, qPosted.visibility)
            assertEquals(qPosted.contentIntent, qRedacted.contentIntent)
            assertEquals("解锁后处理", qRedacted.actions.single().title.toString())
            assertTrue(qRedacted.actions.single().isAuthenticationRequired)

            val rPosted = requireNotNull(manager.activeNotifications.singleOrNull { it.id == replyNotifId }).notification
            val rRedacted = requireNotNull(rPosted.publicVersion)
            assertEquals(Notification.VISIBILITY_PRIVATE, rPosted.visibility)
            assertEquals(rPosted.contentIntent, rRedacted.contentIntent)

            val ePosted = requireNotNull(manager.activeNotifications.singleOrNull { it.id == errorNotifId }).notification
            val eRedacted = requireNotNull(ePosted.publicVersion)
            assertEquals(Notification.VISIBILITY_PRIVATE, ePosted.visibility)
            assertEquals(ePosted.contentIntent, eRedacted.contentIntent)
        } finally {
            manager.cancel(qNotifId)
            manager.cancel(replyNotifId)
            manager.cancel(errorNotifId)
        }
    }
}
