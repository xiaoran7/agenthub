package com.agentplatform.mobile.ui

import com.agentplatform.mobile.data.ComposerMode
import com.agentplatform.mobile.data.QueuedPromptDraft
import com.agentplatform.mobile.data.RemoteCommandRecord
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.runBlocking
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class DeclineFeedbackSupportTest {
    @Test
    fun `only matching accepted receipt releases feedback`() = runBlocking {
        fun command(id: String, status: String?) =
            RemoteCommandRecord(
                JSONObject().put("client_cmd_id", id),
                status?.let { JSONObject().put("status", it) },
            )
        val pending = listOf(command("other", "accepted"), command("approval", null))
        assertFalse(awaitDeclineReceipt(flowOf(pending, listOf(command("approval", "rejected"))), "approval"))
        assertTrue(awaitDeclineReceipt(flowOf(pending, listOf(command("approval", "accepted"))), "approval"))
    }

    @Test
    fun `resolveDeclineFeedbackPlacement recovers instead of dropping when generation is blank`() {
        val existingDraft = "unrelated prompt already typed in composer"
        val followUp = "已拒绝执行 Bash，请改用只读命令。"

        val placement = resolveDeclineFeedbackPlacement(
            existingQueue = null,
            followUp = followUp,
            generation = "",
        )

        assertTrue(placement is DeclineFeedbackPlacement.Recover)
        val recovery = (placement as DeclineFeedbackPlacement.Recover).state
        assertEquals(followUp, recovery.text)
        assertTrue(recovery.reason.isNotBlank())
        // Appending recovery to draft preserves both existing draft and decline feedback.
        val combined = appendDeclineFeedbackToDraft(existingDraft, recovery.text)
        assertEquals("$existingDraft\n\n$followUp", combined)
    }

    @Test
    fun `resolveDeclineFeedbackPlacement recovers when existing queue is in-flight`() {
        val inFlight = QueuedPromptDraft(
            text = "already sending",
            hostGeneration = "gen-1",
            submission = JSONObject().put("action", "send_prompt"),
        )
        val followUp = "已拒绝执行 Edit，请不要修改配置文件。"

        val placement = resolveDeclineFeedbackPlacement(
            existingQueue = inFlight,
            followUp = followUp,
            generation = "gen-1",
        )

        assertTrue(placement is DeclineFeedbackPlacement.Recover)
        val recovery = (placement as DeclineFeedbackPlacement.Recover).state
        assertEquals(followUp, recovery.text)
        assertFalse(recovery.reason.contains("gen-1"))
    }

    @Test
    fun `resolveDeclineFeedbackPlacement queues with isDeclineFeedback flag when ready`() {
        val followUp = "已拒绝执行 Bash，请使用安全替代方案。"

        val placement = resolveDeclineFeedbackPlacement(
            existingQueue = null,
            followUp = followUp,
            generation = "gen-2",
        )

        assertTrue(placement is DeclineFeedbackPlacement.Queue)
        val queued = (placement as DeclineFeedbackPlacement.Queue).draft
        assertEquals(followUp, queued.text)
        assertEquals("gen-2", queued.hostGeneration)
        assertTrue(queued.isDeclineFeedback)
    }

    @Test
    fun `mergeQueuedPrompt preserves isDeclineFeedback across merges`() {
        val first = mergeQueuedPrompt(null, "first decline", emptyList(), isDeclineFeedback = true)
        assertNotNull(first)
        assertTrue(first!!.isDeclineFeedback)

        val merged = mergeQueuedPrompt(first, "second note", emptyList(), isDeclineFeedback = false)
        assertNotNull(merged)
        assertTrue(merged!!.isDeclineFeedback)
        assertEquals("first decline\n\nsecond note", merged.text)
    }

    @Test
    fun `shouldAutoDispatchQueue dispatches decline feedback after turn failure and when not previously busy`() {
        // Decline feedback auto-dispatches even if session was idle (wasBusy = false)
        assertTrue(
            shouldAutoDispatchQueue(
                wasBusy = false,
                mode = ComposerMode.READY,
                sending = false,
                manualInterruptPending = false,
                hasTurnFailure = false,
                isDeclineFeedback = true,
                hasFailedPreviously = false,
            ),
        )

        // Decline feedback auto-dispatches after declined turn ends in error/failure
        assertTrue(
            shouldAutoDispatchQueue(
                wasBusy = true,
                mode = ComposerMode.READY,
                sending = false,
                manualInterruptPending = false,
                hasTurnFailure = true,
                isDeclineFeedback = true,
                hasFailedPreviously = false,
            ),
        )

        // Normal queued prompt still skips auto-dispatch on turn failure or when not previously busy
        assertFalse(
            shouldAutoDispatchQueue(
                wasBusy = true,
                mode = ComposerMode.READY,
                sending = false,
                manualInterruptPending = false,
                hasTurnFailure = true,
                isDeclineFeedback = false,
            ),
        )
        assertFalse(
            shouldAutoDispatchQueue(
                wasBusy = false,
                mode = ComposerMode.READY,
                sending = false,
                manualInterruptPending = false,
                hasTurnFailure = false,
                isDeclineFeedback = false,
            ),
        )

        // Decline feedback does not auto-loop if its own follow-up prompt already failed/rejected
        assertFalse(
            shouldAutoDispatchQueue(
                wasBusy = true,
                mode = ComposerMode.READY,
                sending = false,
                manualInterruptPending = false,
                hasTurnFailure = false,
                isDeclineFeedback = true,
                hasFailedPreviously = true,
            ),
        )
    }

    @Test
    fun `resolveDeclineQueueBannerNotice surfaces clear recovery hints without leaking internals`() {
        val queued = QueuedPromptDraft(
            text = "已拒绝执行 Bash，请改用只读命令。",
            hostGeneration = "gen-old",
            clientCmdId = "cmd-1234",
            isDeclineFeedback = true,
        )

        val disconnectedNotice = resolveDeclineQueueBannerNotice(
            queued = queued,
            mode = ComposerMode.BLOCKED,
            queueRecoveryGeneration = null,
            failedQueueIds = emptySet(),
        )
        assertNotNull(disconnectedNotice)
        assertFalse(disconnectedNotice!!.contains("gen-old"))
        assertFalse(disconnectedNotice.contains("cmd-1234"))

        val lostControlNotice = resolveDeclineQueueBannerNotice(
            queued = queued,
            mode = ComposerMode.TAKE_CONTROL,
            queueRecoveryGeneration = null,
            failedQueueIds = emptySet(),
        )
        assertNotNull(lostControlNotice)
        assertTrue(lostControlNotice!!.contains("控制权"))

        val rejectedNotice = resolveDeclineQueueBannerNotice(
            queued = queued,
            mode = ComposerMode.READY,
            queueRecoveryGeneration = null,
            failedQueueIds = setOf("cmd-1234"),
        )
        assertNotNull(rejectedNotice)
        assertTrue(rejectedNotice!!.contains("重试"))

        val normalQueue = queued.copy(isDeclineFeedback = false)
        assertNull(
            resolveDeclineQueueBannerNotice(
                queued = normalQueue,
                mode = ComposerMode.BLOCKED,
                queueRecoveryGeneration = null,
                failedQueueIds = emptySet(),
            ),
        )
    }

    @Test
    fun `sanitizeDeclineFeedbackError strips internal ids, generations, and raw error codes`() {
        val fromUuid = sanitizeDeclineFeedbackError("failed cmd 550e8400-e29b-41d4-a716-446655440000")
        assertFalse(fromUuid.contains("550e8400"))

        val fromGen = sanitizeDeclineFeedbackError("stale host_generation gen-99")
        assertFalse(fromGen.contains("gen-99"))

        val fromCode = sanitizeDeclineFeedbackError("session_not_connected")
        assertFalse(fromCode.contains("session_not_connected"))

        val human = sanitizeDeclineFeedbackError("网络连接中断，请稍后重试。")
        assertEquals("网络连接中断，请稍后重试。", human)
    }

    @Test
    fun `submitDeclineApprovalWithFeedback awaits denial acknowledgement and rolls back on failure`() {
        val events = mutableListOf<String>()
        var submitting = emptySet<String>()
        var capturedOnQueued: (() -> Unit)? = null
        var finalResult: Pair<Boolean, String?>? = null

        submitDeclineApprovalWithFeedback(
            approvalId = "appr-1",
            toolName = "Bash",
            approvalHostGeneration = "gen-1",
            feedbackWords = "请使用只读命令",
            sending = false,
            submittingApprovalIds = submitting,
            onUpdateSubmitting = { submitting = it },
            dispatchDecline = { action, targetGen, onQueued, _ ->
                events.add("resolve_approval:${action.getString("approval_id")}:$targetGen")
                capturedOnQueued = onQueued
            },
            placeFollowUp = { followUp, onDone ->
                events.add("place_follow_up:$followUp")
                onDone()
            },
            describeError = { it.message ?: "" },
            onResult = { ok, err -> finalResult = ok to err },
        )

        // While resolve_approval is in flight, follow-up must NOT be placed yet
        assertEquals(listOf("resolve_approval:appr-1:gen-1"), events)
        assertTrue("appr-1" in submitting)
        assertNull(finalResult)

        // Duplicate submission while in flight is rejected cleanly
        var dupResult: Pair<Boolean, String?>? = null
        submitDeclineApprovalWithFeedback(
            approvalId = "appr-1",
            toolName = "Bash",
            approvalHostGeneration = "gen-1",
            feedbackWords = "重复点击",
            sending = false,
            submittingApprovalIds = submitting,
            onUpdateSubmitting = { submitting = it },
            dispatchDecline = { _, _, _, _ -> events.add("unexpected_duplicate") },
            placeFollowUp = { _, _ -> events.add("unexpected_followup") },
            describeError = { it.message ?: "" },
            onResult = { ok, err -> dupResult = ok to err },
        )
        assertEquals(false, dupResult?.first)
        assertEquals(1, events.size)

        // Once resolve_approval is acknowledged, follow-up is placed and callback succeeds
        capturedOnQueued!!.invoke()
        assertFalse("appr-1" in submitting)
        assertEquals(2, events.size)
        assertTrue(events[1].startsWith("place_follow_up:"))
        assertTrue(events[1].contains("请使用只读命令"))
        assertEquals(true to null, finalResult)

        // Failure case rolls back without placing follow-up and sanitizes raw error
        var failedPlaced = false
        var failResult: Pair<Boolean, String?>? = null
        submitDeclineApprovalWithFeedback(
            approvalId = "appr-2",
            toolName = "Bash",
            approvalHostGeneration = "gen-1",
            feedbackWords = "保留这段意见",
            sending = false,
            submittingApprovalIds = submitting,
            onUpdateSubmitting = { submitting = it },
            dispatchDecline = { _, _, _, onFailure ->
                onFailure(IllegalStateException("host_generation gen-1"))
            },
            placeFollowUp = { _, _ -> failedPlaced = true },
            describeError = { it.message ?: "" },
            onResult = { ok, err -> failResult = ok to err },
        )
        assertFalse(failedPlaced)
        assertFalse("appr-2" in submitting)
        assertEquals(false, failResult?.first)
        assertNotNull(failResult?.second)
        assertFalse(failResult!!.second!!.contains("gen-1"))
    }
}
