package com.agentplatform.mobile.ui

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.agentplatform.mobile.data.ComposerMode
import com.agentplatform.mobile.data.QueuedPromptDraft
import com.agentplatform.mobile.data.RemoteCommandRecord
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.mapNotNull
import kotlinx.coroutines.withTimeoutOrNull

internal data class DeclineFeedbackRecoveryState(
    val text: String,
    val reason: String,
)

internal sealed interface DeclineFeedbackPlacement {
    data class Queue(val draft: QueuedPromptDraft) : DeclineFeedbackPlacement

    data class Recover(val state: DeclineFeedbackRecoveryState) : DeclineFeedbackPlacement
}

private const val DEFAULT_DECLINE_ERROR = "拒绝请求未送达，已保留你的意见，可点击重试。"

private val INTERNAL_TOKEN_PATTERN =
    Regex(
        """\b(?:cmd|client_cmd_id|host_generation|gen[_-]?[a-z0-9-]+|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|HTTP\s*\d{3}|ERR_[A-Z0-9_]+|ECONN[A-Z]+)\b""",
        RegexOption.IGNORE_CASE,
    )
private val RAW_CODE_ONLY_PATTERN = Regex("""^[a-z0-9_.:-]+$""")

internal fun sanitizeDeclineFeedbackError(raw: String?): String {
    val clean = raw?.trim().orEmpty()
    if (clean.isEmpty()) return DEFAULT_DECLINE_ERROR
    if (INTERNAL_TOKEN_PATTERN.containsMatchIn(clean) || RAW_CODE_ONLY_PATTERN.matches(clean)) {
        return DEFAULT_DECLINE_ERROR
    }
    return clean
}

/**
 * Decides where to place formatted decline feedback after `resolve_approval`
 * succeeds. Never silently drops feedback and never overwrites an existing
 * composer draft.
 */
internal fun resolveDeclineFeedbackPlacement(
    existingQueue: QueuedPromptDraft?,
    followUp: String,
    generation: String,
): DeclineFeedbackPlacement {
    val clean = followUp.trim()
    if (existingQueue?.submission != null) {
        return DeclineFeedbackPlacement.Recover(
            DeclineFeedbackRecoveryState(
                text = clean,
                reason = "上一条消息正在发送，拒绝意见已保留，可重试加入队列、复制或追加到输入框。",
            ),
        )
    }
    if (generation.isBlank()) {
        return DeclineFeedbackPlacement.Recover(
            DeclineFeedbackRecoveryState(
                text = clean,
                reason = "当前连接尚未就绪，拒绝意见已保留，可重试加入队列、复制或追加到输入框。",
            ),
        )
    }
    if (existingQueue != null && existingQueue.hostGeneration.isNotBlank() && existingQueue.hostGeneration != generation) {
        return DeclineFeedbackPlacement.Recover(
            DeclineFeedbackRecoveryState(
                text = clean,
                reason = "会话连接已更新，拒绝意见已保留，可重试加入队列、复制或追加到输入框。",
            ),
        )
    }
    val merged = mergeQueuedPrompt(existingQueue, clean, emptyList(), isDeclineFeedback = true)
    if (merged == null || merged === existingQueue) {
        return DeclineFeedbackPlacement.Recover(
            DeclineFeedbackRecoveryState(
                text = clean,
                reason = "待发队列暂无法合并，拒绝意见已保留，可重试加入队列、复制或追加到输入框。",
            ),
        )
    }
    return DeclineFeedbackPlacement.Queue(
        merged.copy(hostGeneration = generation, isDeclineFeedback = true),
    )
}

internal suspend fun awaitDeclineReceipt(commands: Flow<List<RemoteCommandRecord>>, id: String): Boolean =
    withTimeoutOrNull(30_000L) {
        commands.mapNotNull { rows ->
            rows.firstOrNull { it.clientCmdId == id && it.hasReceipt }?.receiptStatus
        }.first() == "accepted"
    } == true

internal fun submitDeclineApprovalWithFeedback(
    approvalId: String,
    toolName: String?,
    approvalHostGeneration: String,
    feedbackWords: String,
    sending: Boolean,
    submittingApprovalIds: Set<String>,
    onUpdateSubmitting: (Set<String>) -> Unit,
    dispatchDecline: (
        action: org.json.JSONObject,
        targetGeneration: String,
        onQueued: () -> Unit,
        onFailure: (Throwable) -> Unit,
    ) -> Unit,
    placeFollowUp: (followUp: String, onDone: () -> Unit) -> Unit,
    describeError: (Throwable) -> String,
    onResult: (Boolean, String?) -> Unit,
) {
    if (sending || approvalId in submittingApprovalIds) {
        onResult(false, "正在处理上一条审批，请稍候。")
        return
    }
    val nextSubmitting = submittingApprovalIds + approvalId
    onUpdateSubmitting(nextSubmitting)
    dispatchDecline(
        resolveApprovalCommand(approvalId, false),
        approvalHostGeneration,
        {
            onUpdateSubmitting(nextSubmitting - approvalId)
            val followUp = formatDeclineFeedbackPrompt(toolName, feedbackWords)
            placeFollowUp(followUp) { onResult(true, null) }
        },
        { failure ->
            onUpdateSubmitting(nextSubmitting - approvalId)
            onResult(false, sanitizeDeclineFeedbackError(describeError(failure)))
        },
    )
}

internal fun applyDeclineFeedbackPlacement(
    promptQueue: RemotePromptQueue,
    followUp: String,
    generation: String,
    onRecover: (DeclineFeedbackRecoveryState) -> Unit,
    onPlaced: () -> Unit,
) {
    when (val placement = resolveDeclineFeedbackPlacement(promptQueue.current, followUp, generation)) {
        is DeclineFeedbackPlacement.Queue -> {
            promptQueue.replace(
                next = placement.draft,
                onFailure = { err ->
                    onRecover(
                        DeclineFeedbackRecoveryState(
                            text = followUp.trim(),
                            reason = sanitizeDeclineFeedbackError(err),
                        ),
                    )
                },
                afterSave = onPlaced,
            )
        }
        is DeclineFeedbackPlacement.Recover -> {
            onRecover(placement.state)
        }
    }
}

internal fun appendDeclineFeedbackToDraft(existingDraft: String, feedback: String): String {
    val clean = feedback.trim()
    if (clean.isEmpty()) return existingDraft
    return if (existingDraft.isBlank()) clean else "${existingDraft.trimEnd()}\n\n$clean"
}

/**
 * Returns a clean status message when a queued decline-feedback entry cannot
 * auto-dispatch (disconnected, lost control, reset generation, or rejected prompt).
 */
internal fun resolveDeclineQueueBannerNotice(
    queued: QueuedPromptDraft?,
    mode: ComposerMode,
    queueRecoveryGeneration: String?,
    failedQueueIds: Set<String>,
): String? {
    if (queued == null || !queued.isDeclineFeedback || queued.submission != null) return null
    return when {
        queueRecoveryGeneration != null ->
            "会话连接已重置，拒绝意见已保留，确认后可一键发送或编辑。"
        queued.clientCmdId in failedQueueIds ->
            "跟进意见发送未成功，已保留完整内容，可一键重试或编辑。"
        mode == ComposerMode.TAKE_CONTROL ->
            "当前未持有会话控制权，已保留拒绝意见，可一键接管并发送或编辑。"
        mode == ComposerMode.BLOCKED ->
            "连接暂不可用，已保留拒绝意见，恢复连接后可一键发送或编辑。"
        else -> null
    }
}

@Composable
internal fun ApprovalFeedbackForm(
    feedbackText: String,
    feedbackError: String?,
    enabled: Boolean,
    submitting: Boolean,
    onFeedbackTextChange: (String) -> Unit,
    onCancel: () -> Unit,
    onSubmit: () -> Unit,
) {
    val interactive = enabled && !submitting
    OutlinedTextField(
        value = feedbackText,
        onValueChange = onFeedbackTextChange,
        enabled = interactive,
        singleLine = true,
        modifier = Modifier.fillMaxWidth(),
        placeholder = {
            Text(
                text = "说明拒绝原因或改用其他做法…",
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.7f),
            )
        },
        textStyle = MaterialTheme.typography.bodySmall.copy(color = MaterialTheme.colorScheme.onSurface),
        shape = RoundedCornerShape(OrcaRadius.input),
        colors =
            OutlinedTextFieldDefaults.colors(
                focusedContainerColor = MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.4f),
                unfocusedContainerColor = Color.Transparent,
                focusedBorderColor = OrcaColors.accentAmber,
                unfocusedBorderColor = MaterialTheme.colorScheme.outline,
            ),
    )
    if (!feedbackError.isNullOrBlank()) {
        Text(
            text = feedbackError,
            style = MaterialTheme.typography.bodySmall.copy(fontSize = 12.sp, lineHeight = 16.sp),
            color = OrcaColors.accentRed,
        )
    }
    Row(horizontalArrangement = Arrangement.spacedBy(OrcaSpace.sm)) {
        OrcaSecondaryButton(
            label = "取消",
            modifier = Modifier.weight(1f),
            enabled = !submitting,
            onClick = onCancel,
        )
        OrcaPrimaryButton(
            label =
                when {
                    submitting -> "提交中…"
                    !feedbackError.isNullOrBlank() -> "重试发送"
                    else -> "拒绝并发送"
                },
            modifier = Modifier.weight(1f),
            enabled = interactive && feedbackText.isNotBlank(),
            onClick = onSubmit,
        )
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun DeclineFeedbackRecoveryBanner(
    recovery: DeclineFeedbackRecoveryState?,
    queuedPrompt: QueuedPromptDraft?,
    queuedNotice: String?,
    canSendQueuedNow: Boolean,
    onRetryQueue: () -> Unit,
    onAppendToDraft: () -> Unit,
    onDismissRecovery: () -> Unit,
    onSendQueuedNow: (QueuedPromptDraft) -> Unit,
    onEditQueue: (QueuedPromptDraft) -> Unit,
    onCancelQueue: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val clipboard = LocalClipboardManager.current
    if (recovery != null) {
        Surface(
            modifier = modifier.fillMaxWidth().padding(horizontal = OrcaSpace.md, vertical = 4.dp),
            shape = RoundedCornerShape(14.dp),
            color = OrcaColors.accentAmber.copy(alpha = 0.10f),
            border = BorderStroke(1.dp, OrcaColors.accentAmber.copy(alpha = 0.40f)),
        ) {
            Column(
                modifier = Modifier.padding(horizontal = 12.dp, vertical = 10.dp),
                verticalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text(
                        text = "拒绝意见已保留",
                        style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.SemiBold),
                        color = OrcaColors.accentAmber,
                    )
                    OrcaCompactBannerAction(
                        label = "关闭",
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        onClick = onDismissRecovery,
                    )
                }
                Text(
                    text = recovery.reason,
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                Text(
                    text = recovery.text,
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurface,
                )
                FlowRow(
                    horizontalArrangement = Arrangement.spacedBy(OrcaSpace.sm),
                    verticalArrangement = Arrangement.spacedBy(OrcaSpace.xs),
                ) {
                    OrcaCompactBannerAction(
                        label = "重试加入队列",
                        color = OrcaColors.accentAmber,
                        onClick = onRetryQueue,
                    )
                    OrcaCompactBannerAction(
                        label = "复制",
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        onClick = { clipboard.setText(AnnotatedString(recovery.text)) },
                    )
                    OrcaCompactBannerAction(
                        label = "追加到输入框",
                        color = OrcaColors.accentBlue,
                        onClick = onAppendToDraft,
                    )
                }
            }
        }
        return
    }

    if (queuedPrompt != null && !queuedNotice.isNullOrBlank()) {
        Surface(
            modifier = modifier.fillMaxWidth().padding(horizontal = OrcaSpace.md, vertical = 4.dp),
            shape = RoundedCornerShape(14.dp),
            color = OrcaColors.accentRed.copy(alpha = 0.08f),
            border = BorderStroke(1.dp, OrcaColors.accentRed.copy(alpha = 0.34f)),
        ) {
            Column(
                modifier = Modifier.padding(horizontal = 12.dp, vertical = 10.dp),
                verticalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text(
                        text = "拒绝意见 · 待发送",
                        style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.SemiBold),
                        color = OrcaColors.accentRed,
                    )
                    OrcaCompactBannerAction(
                        label = "取消",
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        onClick = onCancelQueue,
                    )
                }
                Text(
                    text = queuedNotice,
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                Text(
                    text = queuedPrompt.text,
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurface,
                )
                FlowRow(
                    horizontalArrangement = Arrangement.spacedBy(OrcaSpace.sm),
                    verticalArrangement = Arrangement.spacedBy(OrcaSpace.xs),
                ) {
                    if (canSendQueuedNow) {
                        OrcaCompactBannerAction(
                            label = "立即发送",
                            color = OrcaColors.accentBlue,
                            onClick = { onSendQueuedNow(queuedPrompt) },
                        )
                    }
                    OrcaCompactBannerAction(
                        label = "编辑",
                        color = MaterialTheme.colorScheme.onSurface,
                        onClick = { onEditQueue(queuedPrompt) },
                    )
                    OrcaCompactBannerAction(
                        label = "复制",
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        onClick = { clipboard.setText(AnnotatedString(queuedPrompt.text)) },
                    )
                }
            }
        }
    }
}
