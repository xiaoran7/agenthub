package com.agentplatform.mobile.ui

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.tween
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkVertically
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp

/**
 * Single-notice budget above the chat transcript: at most one compact banner
 * appears at a time, prioritized as actionable error > turn failure/retry >
 * pure read-only notice. Control-plane mechanics stay out of the main canvas.
 */
internal sealed interface SessionTopNotice {
    data class Error(val message: String) : SessionTopNotice

    data class TurnIssue(val failure: TurnFailure) : SessionTopNotice

    data class ReadOnly(val label: String) : SessionTopNotice
}

internal fun resolveSessionTopNotice(
    bannerError: String,
    turnFailure: TurnFailure?,
    dismissedFailure: String?,
    turnLive: Boolean,
    seeded: Boolean,
    readOnlyExternal: Boolean,
    canAcquire: Boolean,
    canRelease: Boolean,
    releasingControl: Boolean,
): SessionTopNotice? {
    if (bannerError.isNotBlank()) return SessionTopNotice.Error(bannerError)
    if (
        turnFailure != null &&
        turnFailure.message != dismissedFailure &&
        (!turnFailure.retrying || turnLive)
    ) {
        return SessionTopNotice.TurnIssue(turnFailure)
    }
    if (seeded && readOnlyExternal && !canAcquire && !canRelease && !releasingControl) {
        return SessionTopNotice.ReadOnly("只读查看 · 桌面端正在运行此会话")
    }
    return null
}

internal fun shouldShowContinueChip(
    turnLive: Boolean,
    waiting: Boolean,
    hostOnline: Boolean,
    readOnlyExternal: Boolean,
    hasTurnFailure: Boolean,
    wasInterrupted: Boolean,
    draftEmpty: Boolean,
    hasQueued: Boolean,
): Boolean =
    !turnLive &&
        !waiting &&
        hostOnline &&
        !readOnlyExternal &&
        draftEmpty &&
        !hasQueued &&
        (hasTurnFailure || wasInterrupted)

internal fun formatDeclineFeedbackPrompt(toolName: String?, feedback: String): String {
    val clean = feedback.trim()
    val target = toolName?.trim().orEmpty()
    return if (target.isNotEmpty()) {
        "我拒绝了刚才的 $target 操作，请按以下要求调整：$clean"
    } else {
        "我拒绝了刚才的操作，请按以下要求调整：$clean"
    }
}

@Composable
internal fun SingleSessionTopNoticeSlot(
    notice: SessionTopNotice?,
    onDismissError: () -> Unit,
    onDismissFailure: (String) -> Unit,
) {
    AnimatedVisibility(
        visible = notice != null,
        enter = fadeIn(tween(180)) + expandVertically(tween(200)),
        exit = fadeOut(tween(150)) + shrinkVertically(tween(180)),
    ) {
        when (notice) {
            is SessionTopNotice.Error ->
                OrcaInlineError(
                    message = notice.message,
                    modifier = Modifier.padding(horizontal = OrcaSpace.lg, vertical = OrcaSpace.xs),
                    onDismiss = onDismissError,
                )
            is SessionTopNotice.TurnIssue ->
                TurnFailureCard(
                    failure = notice.failure,
                    onDismiss = { onDismissFailure(notice.failure.message) },
                    modifier = Modifier.padding(horizontal = OrcaSpace.lg, vertical = OrcaSpace.xs),
                )
            is SessionTopNotice.ReadOnly ->
                ReadOnlyNoticeStrip(label = notice.label)
            null -> Unit
        }
    }
}

@Composable
private fun ReadOnlyNoticeStrip(label: String) {
    val colors = MaterialTheme.colorScheme
    val acrylic = LocalAcrylicGlass.current
    Surface(
        modifier =
            Modifier
                .fillMaxWidth()
                .padding(horizontal = OrcaSpace.lg, vertical = 4.dp),
        shape = RoundedCornerShape(12.dp),
        color =
            if (acrylic) acrylicSurfaceColor(lightAlpha = 0.66f, darkAlpha = 0.52f)
            else OrcaColors.accentBlue.copy(alpha = 0.08f),
        border =
            BorderStroke(
                1.dp,
                if (acrylic) acrylicBorderColor() else OrcaColors.accentBlue.copy(alpha = 0.28f),
            ),
    ) {
        Row(
            modifier = Modifier.padding(horizontal = 12.dp, vertical = 7.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            OrcaStatusDot(OrcaColors.accentBlue, 5.5.dp)
            Text(
                text = label,
                style = MaterialTheme.typography.bodySmall,
                color = colors.onSurfaceVariant,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
    }
}

@Composable
internal fun ContinueInterruptedBar(
    visible: Boolean,
    onContinue: () -> Unit,
    modifier: Modifier = Modifier,
) {
    AnimatedVisibility(
        visible = visible,
        enter = fadeIn(tween(160)) + expandVertically(tween(180), expandFrom = Alignment.Bottom),
        exit = fadeOut(tween(140)) + shrinkVertically(tween(160), shrinkTowards = Alignment.Bottom),
    ) {
        Row(
            modifier =
                modifier
                    .fillMaxWidth()
                    .padding(horizontal = OrcaSpace.lg, vertical = 4.dp),
            horizontalArrangement = Arrangement.Start,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Surface(
                onClick = onContinue,
                shape = RoundedCornerShape(OrcaRadius.pill),
                color = OrcaColors.accentBlue.copy(alpha = 0.12f),
                border = BorderStroke(1.dp, OrcaColors.accentBlue.copy(alpha = 0.36f)),
            ) {
                Row(
                    modifier = Modifier.padding(horizontal = 14.dp, vertical = 7.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    OrcaSendIcon(OrcaColors.accentBlue, 13.dp)
                    Text(
                        text = "继续这一步",
                        style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.SemiBold),
                        color = OrcaColors.accentBlue,
                    )
                }
            }
        }
    }
}
