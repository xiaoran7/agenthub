package com.agentplatform.mobile.ui

import com.agentplatform.mobile.data.DiscoveryCandidate
import com.agentplatform.mobile.data.RemoteEvent
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class SessionSignalsTest {
    private fun envelope(
        kind: String,
        params: JSONObject,
        cursor: Number = 1,
        binding: JSONObject? = null,
    ): RemoteEvent =
        RemoteEvent.parse(
            JSONObject()
                .put("cursor", cursor)
                .put("runner_id", "runner-a")
                .put(
                    "payload",
                    JSONObject()
                        .put("type", "event")
                        .put(
                            "event",
                            JSONObject()
                                .put("kind", kind)
                                .apply { if (binding != null) put("binding", binding) }
                                .put("raw", JSONObject().put("params", params)),
                        ),
                ),
        )

    private fun ready(approvals: JSONArray, questions: JSONArray? = null, cursor: Number = 1): RemoteEvent =
        RemoteEvent.parse(
            JSONObject()
                .put("cursor", cursor)
                .put(
                    "payload",
                    JSONObject()
                        .put("type", "ready")
                        .put("pending_approvals", approvals)
                        .apply { if (questions != null) put("pending_questions", questions) },
                ),
        )

    private fun approvalRequested(
        approvalId: String,
        hubSessionId: String = "hub-one",
        cursor: Number = 1,
        extra: JSONObject.() -> Unit = {},
    ): RemoteEvent =
        RemoteEvent.parse(
            JSONObject()
                .put("cursor", cursor)
                .put(
                    "payload",
                    JSONObject()
                        .put("type", "event")
                        .put(
                            "event",
                            JSONObject()
                                .put("kind", "approval_requested")
                                .put(
                                    "approval",
                                    JSONObject()
                                        .put("approval_id", approvalId)
                                        .put("hub_session_id", hubSessionId)
                                        .apply(extra),
                                ),
                        ),
                ),
        )

    private fun questionRequested(
        questionId: String,
        hubSessionId: String = "hub-one",
        prompt: String = "继续？",
        cursor: Number = 1,
    ): RemoteEvent =
        RemoteEvent.parse(
            JSONObject()
                .put("cursor", cursor)
                .put(
                    "payload",
                    JSONObject()
                        .put("type", "event")
                        .put(
                            "event",
                            JSONObject()
                                .put("kind", "question_requested")
                                .put(
                                    "question",
                                    JSONObject()
                                        .put("question_id", questionId)
                                        .put("hub_session_id", hubSessionId)
                                        .put("prompt", prompt),
                                ),
                        ),
                ),
        )

    private fun receiptFrame(result: JSONObject, cursor: Number = 2): RemoteEvent =
        RemoteEvent.parse(
            JSONObject()
                .put("cursor", cursor)
                .put(
                    "payload",
                    JSONObject()
                        .put("type", "receipt")
                        .put("receipt", JSONObject().put("status", "accepted").put("result", result)),
                ),
        )

    private fun usageFrame(hub: String, used: Long, window: Long?, cursor: Number = 1): RemoteEvent {
        val tokenUsage = JSONObject().put("used", used)
        if (window != null) tokenUsage.put("window", window)
        return envelope(
            kind = "thread/tokenUsage/updated",
            params = JSONObject().put("tokenUsage", tokenUsage),
            cursor = cursor,
            binding = JSONObject().put("hub_session_id", hub),
        )
    }

    @Test
    fun `approval and question state is scoped to the open session`() {
        val mine = JSONObject().put("approval_id", "approval-a").put("hub_session_id", "hub-one")
        val other = JSONObject().put("approval_id", "approval-b").put("hub_session_id", "hub-two")
        val frame = ready(JSONArray().put(mine).put(other))

        assertEquals(listOf("approval-a"), pendingApprovals(listOf(frame), "hub-one").map { it.approvalId })
        assertEquals(listOf("approval-b"), pendingApprovals(listOf(frame), "hub-two").map { it.approvalId })
    }

    @Test
    fun `an empty ready frame clears approvals resolved on another device`() {
        val approval = approvalRequested("approval-a")
        assertEquals(1, pendingApprovals(listOf(approval), "hub-one").size)
        assertEquals(0, pendingApprovals(listOf(approval, ready(JSONArray(), cursor = 2)), "hub-one").size)
    }

    @Test
    fun `an accepted receipt retires its approval`() {
        val requested = approvalRequested("approval-a")
        val accepted = receiptFrame(JSONObject().put("approval_id", "approval-a").put("response_sent", true))
        assertEquals(0, pendingApprovals(listOf(requested, accepted), "hub-one").size)
    }

    @Test
    fun `a loose approval_resolved event also retires the approval`() {
        val requested = approvalRequested("approval-a")
        val resolved =
            RemoteEvent.parse(
                JSONObject()
                    .put("cursor", 2)
                    .put(
                        "payload",
                        JSONObject()
                            .put("type", "event")
                            .put(
                                "event",
                                JSONObject()
                                    .put("kind", "approval_resolved")
                                    .put("approval_id", "approval-a"),
                            ),
                    ),
            )
        assertEquals(0, pendingApprovals(listOf(requested, resolved), "hub-one").size)
    }

    @Test
    fun `questions are tracked separately from approvals`() {
        val question =
            JSONObject()
                .put("question_id", "q-1")
                .put("hub_session_id", "hub-one")
                .put("prompt", "用哪个分支？")
                .put("options", JSONArray().put(JSONObject().put("label", "main")))
        val frame = ready(JSONArray(), JSONArray().put(question))

        assertEquals(1, pendingQuestions(listOf(frame), "hub-one").size)
        assertEquals(0, pendingApprovals(listOf(frame), "hub-one").size)
        assertEquals("用哪个分支？", pendingQuestions(listOf(frame), "hub-one").single().prompt)
        assertEquals(0, pendingQuestions(listOf(frame), "hub-two").size)
    }

    @Test
    fun `receipt without response_sent true does not dismiss pending approvals or questions`() {
        val apprReq = approvalRequested("ap-1", "hub-1", cursor = 1)
        val qReq = questionRequested("q-1", "hub-1", cursor = 2)
        val notSent =
            receiptFrame(
                JSONObject()
                    .put("approval_id", "ap-1")
                    .put("question_id", "q-1")
                    .put("response_sent", false),
                cursor = 3,
            )
        val beforeSent = listOf(apprReq, qReq, notSent)
        assertEquals(1, pendingApprovals(beforeSent, "hub-1").size)
        assertEquals(1, pendingQuestions(beforeSent, "hub-1").size)
        val sigBefore = analyzeSessionSignals(beforeSent, "hub-1")
        assertEquals(1, sigBefore.approvals.size)
        assertEquals(1, sigBefore.questions.size)

        val sent =
            receiptFrame(
                JSONObject()
                    .put("approval_id", "ap-1")
                    .put("question_id", "q-1")
                    .put("response_sent", true),
                cursor = 4,
            )
        val afterSent = beforeSent + sent
        assertTrue(pendingApprovals(afterSent, "hub-1").isEmpty())
        assertTrue(pendingQuestions(afterSent, "hub-1").isEmpty())
        val sigAfter = analyzeSessionSignals(afterSent, "hub-1")
        assertTrue(sigAfter.approvals.isEmpty())
        assertTrue(sigAfter.questions.isEmpty())
    }

    @Test
    fun `a failed turn keeps the provider reason and clears on the next turn`() {
        val failure =
            envelope(
                "error",
                JSONObject()
                    .put("turnId", "turn-9")
                    .put("error", JSONObject().put("message", "usage limit reached")),
            )
        val startedTurn = envelope("turn/started", JSONObject().put("turn", JSONObject().put("id", "turn-10")))

        val reported = latestTurnFailure(listOf(failure), "hub-one")
        assertEquals("usage limit reached", reported?.message)
        assertFalse(reported?.retrying ?: true)
        assertNull(latestTurnFailure(listOf(failure, startedTurn), "hub-one"))
    }

    @Test
    fun `a retrying error is marked as retrying, not as the final outcome`() {
        val retrying =
            envelope(
                "error",
                JSONObject()
                    .put("willRetry", true)
                    .put("error", JSONObject().put("message", "rate limited")),
            )
        assertTrue(latestTurnFailure(listOf(retrying), "hub-one")?.retrying == true)
    }

    @Test
    fun `turn completion and error signals support both string and object error payloads`() {
        val stringTurnError =
            envelope(
                kind = "turn/completed",
                params =
                    JSONObject().put(
                        "turn",
                        JSONObject()
                            .put("id", "t-1")
                            .put("status", "failed")
                            .put("error", "context window exceeded"),
                    ),
                cursor = 1L,
            )
        val f1 = latestTurnFailure(listOf(stringTurnError), "hub-1")
        assertEquals("context window exceeded", f1?.message)
        assertEquals(f1, analyzeSessionSignals(listOf(stringTurnError), "hub-1").turnFailure)

        val objectTurnError =
            envelope(
                kind = "turn/completed",
                params =
                    JSONObject().put(
                        "turn",
                        JSONObject()
                            .put("id", "t-2")
                            .put("status", "failed")
                            .put("error", JSONObject().put("message", "upstream 502")),
                    ),
                cursor = 2L,
            )
        assertEquals("upstream 502", latestTurnFailure(listOf(objectTurnError), "hub-1")?.message)

        val stringParamsError =
            envelope(
                kind = "error",
                params = JSONObject().put("turnId", JSONObject.NULL).put("error", "plain error text"),
                cursor = 3L,
            )
        val f3 = latestTurnFailure(listOf(stringParamsError), "hub-1")
        assertEquals("plain error text", f3?.message)
        assertNull(f3?.turnId)
        assertEquals(f3, analyzeSessionSignals(listOf(stringParamsError), "hub-1").turnFailure)
    }

    @Test
    fun `turn_completed preserves earlier error banner until next turn_started and receipt clears question`() {
        val errEvent =
            envelope(
                kind = "error",
                params =
                    JSONObject()
                        .put("turnId", "turn-1")
                        .put("error", JSONObject().put("message", "API quota exceeded")),
                cursor = 1,
                binding = JSONObject().put("hub_session_id", "hub-1"),
            )
        val turnDone =
            envelope(
                kind = "turn/completed",
                params = JSONObject().put("turn", JSONObject().put("id", "turn-1").put("status", "failed")),
                cursor = 2,
                binding = JSONObject().put("hub_session_id", "hub-1").put("execution_state", "error"),
            )
        val signals = analyzeSessionSignals(listOf(errEvent, turnDone), "hub-1")
        assertEquals("API quota exceeded", signals.turnFailure?.message)
        assertEquals(latestTurnFailure(listOf(errEvent, turnDone), "hub-1"), signals.turnFailure)

        val qRequested = questionRequested("q-99", "hub-1", prompt = "继续吗？", cursor = 3)
        val qReceipt = receiptFrame(JSONObject().put("question_id", "q-99").put("response_sent", true), cursor = 4)
        assertTrue(pendingQuestions(listOf(qRequested, qReceipt), "hub-1").isEmpty())
    }

    @Test
    fun `context usage keeps the newest report, supports nested codex tokenUsage, and stays scoped`() {
        val scoped = usageFrame("hub-one", used = 42_000, window = 200_000, cursor = 1)
        val other = usageFrame("hub-two", used = 900_000, window = 1_000_000, cursor = 2)
        val newest = usageFrame("hub-one", used = 51_000, window = 200_000, cursor = 3)

        assertEquals(ContextUsage(42_000, 200_000), latestContextUsage(listOf(scoped, other), "hub-one"))
        assertEquals(ContextUsage(51_000, 200_000), latestContextUsage(listOf(scoped, other, newest), "hub-one"))
        assertNull(latestContextUsage(listOf(scoped), "hub-three"))

        val codexUsage =
            envelope(
                kind = "thread/tokenUsage/updated",
                params =
                    JSONObject().put(
                        "tokenUsage",
                        JSONObject()
                            .put("last", JSONObject().put("totalTokens", 52_300L))
                            .put("modelContextWindow", 400_000L),
                    ),
                cursor = 4,
            )
        val parsed = latestContextUsage(listOf(codexUsage), "hub-codex")
        assertNotNull(parsed)
        assertEquals(52_300L, parsed?.used)
        assertEquals(400_000L, parsed?.window)
    }

    @Test
    fun `a usage report without a window still reports what was used`() {
        assertEquals(
            ContextUsage(12_345, null),
            latestContextUsage(listOf(usageFrame("hub-one", used = 12_345, window = null)), "hub-one"),
        )
    }

    @Test
    fun `a session with no usage frame falls back to what discovery measured`() {
        val candidate =
            DiscoveryCandidate(
                providerSessionId = "claude_abc",
                workspacePath = "/w/one",
                title = null,
                provider = "claude_code",
                model = "claude-sonnet-5",
                totalTokens = null,
                lastActivityAtMs = null,
                resumable = true,
                contextWindowTokens = 200_000,
                contextUsedTokens = 61_000,
            )
        assertEquals(ContextUsage(61_000, 200_000), latestContextUsage(emptyList(), "hub-one", candidate))
    }

    @Test
    fun `the discovery fallback infers a window when the host measured none`() {
        val candidate =
            DiscoveryCandidate(
                providerSessionId = "gemini_abc",
                workspacePath = "/w/one",
                title = null,
                provider = "gemini_cli",
                model = "gemini-3.8-flash",
                totalTokens = null,
                lastActivityAtMs = null,
                resumable = true,
            )
        assertEquals(
            ContextUsage(4_000, 1_000_000),
            latestContextUsage(emptyList(), "hub-one", candidate.copy(promptTokens = 4_000)),
        )
    }

    @Test
    fun `a live usage report wins over the discovery fallback`() {
        val candidate =
            DiscoveryCandidate(
                providerSessionId = "claude_abc",
                workspacePath = "/w/one",
                title = null,
                provider = "claude_code",
                model = "claude-sonnet-5",
                totalTokens = null,
                lastActivityAtMs = null,
                resumable = true,
                contextWindowTokens = 200_000,
                contextUsedTokens = 61_000,
            )
        val live = usageFrame("hub-one", used = 5_000, window = 200_000)
        assertEquals(ContextUsage(5_000, 200_000), latestContextUsage(listOf(live), "hub-one", candidate))
    }

    @Test
    fun `missing token counts or absent discovery record yield no context ring`() {
        val candidate =
            DiscoveryCandidate(
                providerSessionId = "claude_abc",
                workspacePath = "/w/one",
                title = null,
                provider = "claude_code",
                model = "claude-sonnet-5",
                totalTokens = null,
                lastActivityAtMs = null,
                resumable = true,
            )
        assertNull(latestContextUsage(emptyList(), "hub-one", candidate))
        assertNull(latestContextUsage(emptyList(), "hub-one", null))
    }

    @Test
    fun `analyzeSessionSignals matches individual signal extractors in one pass`() {
        val appr =
            approvalRequested("appr-1", "hub-one", cursor = 1) {
                put("host_generation", "g1")
                put("turn_id", "t1")
            }
        val usage = usageFrame("hub-one", used = 9_000, window = 200_000, cursor = 2)
        val events = listOf(appr, usage)

        val signals = analyzeSessionSignals(events, "hub-one")
        assertEquals(pendingApprovals(events, "hub-one"), signals.approvals)
        assertEquals(pendingQuestions(events, "hub-one"), signals.questions)
        assertEquals(latestTurnFailure(events, "hub-one"), signals.turnFailure)
        assertEquals(latestContextUsage(events, "hub-one"), signals.usage)
    }

    @Test
    fun `signal fold applies deltas and resets on a replaced event window`() {
        val initial = usageFrame("hub-one", used = 9_000, window = 200_000, cursor = 1)
        val otherSession = usageFrame("hub-two", used = 4_000, window = 50_000, cursor = 2)
        val replacement = usageFrame("hub-one", used = 1_000, window = 25_000, cursor = 1)
        val fold = SessionSignalFold("hub-one")

        assertEquals(ContextUsage(9_000, 200_000), fold.update(listOf(initial)).usage)
        assertEquals(ContextUsage(9_000, 200_000), fold.update(listOf(initial, otherSession)).usage)
        assertEquals(ContextUsage(1_000, 25_000), fold.update(listOf(replacement, otherSession)).usage)
        assertNull(fold.update(listOf(otherSession)).usage)
    }
}
