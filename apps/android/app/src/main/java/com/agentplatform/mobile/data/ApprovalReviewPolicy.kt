package com.agentplatform.mobile.data

internal fun hasApprovalDiff(diff: String?): Boolean = !diff.isNullOrBlank()

internal fun requiresFullApprovalReview(
    riskLevel: String?,
    hasDiff: Boolean,
    failClosedOnMissingRisk: Boolean = false,
): Boolean {
    val normalizedRisk = riskLevel?.trim()?.lowercase()?.takeIf { it.isNotEmpty() }
    if (normalizedRisk == "high") return true
    if (hasDiff) return true
    if (failClosedOnMissingRisk && normalizedRisk == null) return true
    return false
}

internal fun PendingApproval.requiresFullReview(): Boolean =
    requiresFullApprovalReview(
        riskLevel = riskLevel,
        hasDiff = hasApprovalDiff(diff),
        failClosedOnMissingRisk = false,
    )

internal fun shouldExpandApprovalByDefault(approval: PendingApproval): Boolean =
    approval.requiresFullReview()

internal fun approvalToolBadgeLabel(toolName: String?): String =
    toolName?.trim()?.takeIf { it.isNotEmpty() } ?: "工具"

internal fun approvalRiskBadgeLabel(riskLevel: String?): String =
    when (riskLevel?.trim()?.lowercase()) {
        "high" -> "高风险"
        "medium" -> "中风险"
        else -> "受控"
    }

internal enum class AttentionQueuePrimaryAction {
    INLINE_APPROVE,
    REVIEW_IN_SESSION,
    NONE,
}

internal fun resolveAttentionQueuePrimaryAction(
    approval: PendingApproval?,
    hasInlineApproveHandler: Boolean,
): AttentionQueuePrimaryAction =
    when {
        approval == null -> AttentionQueuePrimaryAction.NONE
        approval.requiresFullReview() -> AttentionQueuePrimaryAction.REVIEW_IN_SESSION
        hasInlineApproveHandler && approval.canApprove -> AttentionQueuePrimaryAction.INLINE_APPROVE
        else -> AttentionQueuePrimaryAction.NONE
    }

internal enum class ApprovalApproveClickOutcome {
    ENTER_CONFIRMATION,
    DISPATCH_APPROVE,
}

internal fun resolveApprovalApproveClick(
    riskLevel: String?,
    confirmingHighRisk: Boolean,
): ApprovalApproveClickOutcome {
    val isHighRisk = riskLevel?.trim()?.lowercase() == "high"
    return if (isHighRisk && !confirmingHighRisk) {
        ApprovalApproveClickOutcome.ENTER_CONFIRMATION
    } else {
        ApprovalApproveClickOutcome.DISPATCH_APPROVE
    }
}

internal enum class ApprovalNotificationPrimaryAction {
    INLINE_APPROVE,
    REVIEW_IN_SESSION,
    NONE,
}

internal data class ApprovalNotificationPlan(
    val title: String,
    val primaryAction: ApprovalNotificationPrimaryAction,
    val showDeclineAction: Boolean,
)

internal fun buildApprovalNotificationPlan(
    title: String,
    canApprove: Boolean,
    canDecline: Boolean,
    riskLevel: String?,
    hasDiff: Boolean,
): ApprovalNotificationPlan {
    val baseTitle = title.ifBlank { "等待审批放行" }
    val normalizedRisk = riskLevel?.trim()?.lowercase()?.takeIf { it.isNotEmpty() }
    val finalTitle =
        if (normalizedRisk == "high" && !baseTitle.contains("高风险")) {
            "高风险 · $baseTitle"
        } else {
            baseTitle
        }
    val requiresReview =
        requiresFullApprovalReview(
            riskLevel = riskLevel,
            hasDiff = hasDiff,
            failClosedOnMissingRisk = true,
        )
    val primaryAction =
        when {
            requiresReview -> ApprovalNotificationPrimaryAction.REVIEW_IN_SESSION
            canApprove -> ApprovalNotificationPrimaryAction.INLINE_APPROVE
            else -> ApprovalNotificationPrimaryAction.NONE
        }
    return ApprovalNotificationPlan(
        title = finalTitle,
        primaryAction = primaryAction,
        showDeclineAction = canDecline,
    )
}
