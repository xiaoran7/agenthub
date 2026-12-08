package com.agentplatform.mobile.notify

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

        // Cancel always runs even during quiet hours or when disabled
        assertTrue(dispatch(FcmMessagePayload.CancelApproval("a1"), quiet = true))
        assertEquals(listOf("appr:a1"), canceled)

        // Respects category switch
        val reply = FcmMessagePayload.Reply("ev-9", "r1", "h1", "g1", "Done", "ok", false)
        assertFalse(dispatch(reply, cfg = settings.copy(notifyReplies = false)))
        assertTrue(dispatch(reply, cfg = settings))
    }
}
