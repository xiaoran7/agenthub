package com.agentplatform.mobile.data

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ApprovalReviewPolicyTest {
    private fun sampleApproval(
        riskLevel: String? = "low",
        diff: String? = null,
        toolName: String? = "Bash",
        canApprove: Boolean = true,
        canDecline: Boolean = true,
    ): PendingApproval =
        PendingApproval(
            approvalId = "appr-1",
            hubSessionId = "hub-1",
            hostGeneration = "gen-1",
            turnId = "turn-1",
            canApprove = canApprove,
            canDecline = canDecline,
            toolName = toolName,
            commandPreview = "rm -rf /tmp/test",
            path = null,
            diff = diff,
            description = "Run command",
            riskLevel = riskLevel,
        )

    @Test
    fun `requiresFullReview gates high-risk, diff-bearing, and missing-risk push approvals`() {
        assertTrue(sampleApproval(riskLevel = "high", diff = null).requiresFullReview())
        assertTrue(sampleApproval(riskLevel = "low", diff = "@@ -1 +1 @@\n-a\n+b").requiresFullReview())
        assertFalse(sampleApproval(riskLevel = "low", diff = "   ").requiresFullReview())
        assertFalse(sampleApproval(riskLevel = "medium", diff = null).requiresFullReview())

        assertTrue(
            requiresFullApprovalReview(
                riskLevel = null,
                hasDiff = false,
                failClosedOnMissingRisk = true,
            ),
        )
        assertFalse(
            requiresFullApprovalReview(
                riskLevel = "low",
                hasDiff = false,
                failClosedOnMissingRisk = true,
            ),
        )
    }

    @Test
    fun `badge labels keep toolName and risk badge independent`() {
        assertEquals("Bash", approvalToolBadgeLabel("Bash"))
        assertEquals("工具", approvalToolBadgeLabel("  "))
        assertEquals("工具", approvalToolBadgeLabel(null))

        assertEquals("高风险", approvalRiskBadgeLabel("high"))
        assertEquals("中风险", approvalRiskBadgeLabel("medium"))
        assertEquals("受控", approvalRiskBadgeLabel("low"))
        assertEquals("受控", approvalRiskBadgeLabel(null))
    }

    @Test
    fun `AttentionQueueCard primary action routes high-risk and diff approvals to review while keeping low-risk inline approve`() {
        val high = sampleApproval(riskLevel = "high", diff = null)
        val withDiff = sampleApproval(riskLevel = "low", diff = "+added line")
        val low = sampleApproval(riskLevel = "low", diff = null)
        val cannotApproveLow = sampleApproval(riskLevel = "low", diff = null, canApprove = false)

        assertEquals(
            AttentionQueuePrimaryAction.REVIEW_IN_SESSION,
            resolveAttentionQueuePrimaryAction(high, hasInlineApproveHandler = true),
        )
        assertEquals(
            AttentionQueuePrimaryAction.REVIEW_IN_SESSION,
            resolveAttentionQueuePrimaryAction(high, hasInlineApproveHandler = false),
        )
        assertEquals(
            AttentionQueuePrimaryAction.REVIEW_IN_SESSION,
            resolveAttentionQueuePrimaryAction(withDiff, hasInlineApproveHandler = true),
        )
        assertEquals(
            AttentionQueuePrimaryAction.INLINE_APPROVE,
            resolveAttentionQueuePrimaryAction(low, hasInlineApproveHandler = true),
        )
        assertEquals(
            AttentionQueuePrimaryAction.NONE,
            resolveAttentionQueuePrimaryAction(low, hasInlineApproveHandler = false),
        )
        assertEquals(
            AttentionQueuePrimaryAction.NONE,
            resolveAttentionQueuePrimaryAction(cannotApproveLow, hasInlineApproveHandler = true),
        )
        assertEquals(
            AttentionQueuePrimaryAction.NONE,
            resolveAttentionQueuePrimaryAction(null, hasInlineApproveHandler = true),
        )
    }

    @Test
    fun `ApprovalCard expands by default for high-risk or diff and requires two-step confirmation for high-risk`() {
        assertTrue(shouldExpandApprovalByDefault(sampleApproval(riskLevel = "high", diff = null)))
        assertTrue(shouldExpandApprovalByDefault(sampleApproval(riskLevel = "low", diff = "+diff")))
        assertFalse(shouldExpandApprovalByDefault(sampleApproval(riskLevel = "low", diff = null)))
        assertFalse(shouldExpandApprovalByDefault(sampleApproval(riskLevel = "medium", diff = "  ")))

        assertEquals(
            ApprovalApproveClickOutcome.ENTER_CONFIRMATION,
            resolveApprovalApproveClick(riskLevel = "high", confirmingHighRisk = false),
        )
        assertEquals(
            ApprovalApproveClickOutcome.DISPATCH_APPROVE,
            resolveApprovalApproveClick(riskLevel = "high", confirmingHighRisk = true),
        )
        assertEquals(
            ApprovalApproveClickOutcome.DISPATCH_APPROVE,
            resolveApprovalApproveClick(riskLevel = "low", confirmingHighRisk = false),
        )
        assertEquals(
            ApprovalApproveClickOutcome.DISPATCH_APPROVE,
            resolveApprovalApproveClick(riskLevel = "medium", confirmingHighRisk = false),
        )
    }

    @Test
    fun `buildApprovalNotificationPlan flags high-risk titles, fails closed without risk metadata, and preserves low-risk inline approve`() {
        val highPlan =
            buildApprovalNotificationPlan(
                title = "等待授权 · Bash",
                canApprove = true,
                canDecline = true,
                riskLevel = "high",
                hasDiff = false,
            )
        assertEquals("高风险 · 等待授权 · Bash", highPlan.title)
        assertEquals(ApprovalNotificationPrimaryAction.REVIEW_IN_SESSION, highPlan.primaryAction)
        assertTrue(highPlan.showDeclineAction)

        val diffPlan =
            buildApprovalNotificationPlan(
                title = "等待授权 · Edit",
                canApprove = true,
                canDecline = true,
                riskLevel = "low",
                hasDiff = true,
            )
        assertEquals("等待授权 · Edit", diffPlan.title)
        assertEquals(ApprovalNotificationPrimaryAction.REVIEW_IN_SESSION, diffPlan.primaryAction)
        assertTrue(diffPlan.showDeclineAction)

        val missingRiskPlan =
            buildApprovalNotificationPlan(
                title = "等待审批放行",
                canApprove = true,
                canDecline = true,
                riskLevel = null,
                hasDiff = false,
            )
        assertEquals("等待审批放行", missingRiskPlan.title)
        assertEquals(ApprovalNotificationPrimaryAction.REVIEW_IN_SESSION, missingRiskPlan.primaryAction)
        assertTrue(missingRiskPlan.showDeclineAction)

        val lowPlan =
            buildApprovalNotificationPlan(
                title = "等待授权 · Read",
                canApprove = true,
                canDecline = true,
                riskLevel = "low",
                hasDiff = false,
            )
        assertEquals("等待授权 · Read", lowPlan.title)
        assertEquals(ApprovalNotificationPrimaryAction.INLINE_APPROVE, lowPlan.primaryAction)
        assertTrue(lowPlan.showDeclineAction)
    }
}
