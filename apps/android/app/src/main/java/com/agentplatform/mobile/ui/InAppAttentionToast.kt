package com.agentplatform.mobile.ui

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutVertically
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectVerticalDragGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.agentplatform.mobile.notify.InAppAlert
import com.agentplatform.mobile.notify.InAppAlertKind
import kotlinx.coroutines.delay

/**
 * Floating top in-app attention banner shown while the app is foregrounded
 * for approvals, replies, and errors happening in other sessions.
 */
@Composable
internal fun InAppAttentionToast(
    alert: InAppAlert?,
    onOpenSession: (String) -> Unit,
    onDismiss: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val haptics = LocalHapticFeedback.current
    val hapticsEnabled = LocalHapticsEnabled.current
    val dismissThresholdPx = with(LocalDensity.current) { -24.dp.toPx() }
    var lastAlert by remember { mutableStateOf<InAppAlert?>(null) }
    if (alert != null) {
        lastAlert = alert
    }

    LaunchedEffect(alert?.id) {
        if (alert == null) return@LaunchedEffect
        if (hapticsEnabled) {
            haptics.performHapticFeedback(HapticFeedbackType.LongPress)
        }
        delay(6_000L)
        onDismiss()
    }

    AnimatedVisibility(
        visible = alert != null,
        modifier = modifier.statusBarsPadding().padding(horizontal = OrcaSpace.md, vertical = OrcaSpace.xs),
        enter = slideInVertically(tween(MotionTokens.Standard)) { -it } + fadeIn(tween(MotionTokens.Quick)),
        exit = slideOutVertically(tween(MotionTokens.Quick)) { -it } + fadeOut(tween(MotionTokens.Quick)),
    ) {
        val current = lastAlert ?: return@AnimatedVisibility
        val accent =
            when (current.kind) {
                InAppAlertKind.APPROVAL, InAppAlertKind.QUESTION -> OrcaColors.accentAmber
                InAppAlertKind.REPLY -> OrcaColors.accentGreen
                InAppAlertKind.ERROR -> OrcaColors.accentRed
            }
        Surface(
            onClick = {
                onDismiss()
                if (current.sessionKey.isNotBlank()) {
                    onOpenSession(current.sessionKey)
                }
            },
            modifier =
                Modifier
                    .widthIn(max = 560.dp)
                    .fillMaxWidth()
                    .pointerInput(current.id) {
                        var totalDrag = 0f
                        detectVerticalDragGestures(
                            onDragStart = { totalDrag = 0f },
                            onVerticalDrag = { _, dragAmount ->
                                totalDrag += dragAmount
                                if (totalDrag <= dismissThresholdPx) {
                                    onDismiss()
                                }
                            },
                        )
                    }
                    .accentGlow(accent, alpha = 0.22f, radius = 16.dp, cornerRadius = 16.dp),
            shape = RoundedCornerShape(16.dp),
            color = OrcaColors.bgPanel,
            border = BorderStroke(1.dp, accent.copy(alpha = 0.55f)),
            shadowElevation = 6.dp,
        ) {
            Row(
                modifier = Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 11.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                OrcaStatusDot(accent, 8.dp)
                Column(
                    modifier = Modifier.weight(1f),
                    verticalArrangement = Arrangement.spacedBy(2.dp),
                ) {
                    Text(
                        text = current.title,
                        style = MaterialTheme.typography.titleSmall.copy(fontWeight = FontWeight.SemiBold),
                        color = MaterialTheme.colorScheme.onSurface,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                    if (current.body.isNotBlank()) {
                        Text(
                            text = current.body,
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            maxLines = 2,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                }
                if (current.sessionKey.isNotBlank()) {
                    Text(
                        text = "查看",
                        style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.SemiBold),
                        color = accent,
                    )
                }
                Text(
                    text = "忽略",
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier =
                        Modifier
                            .clickable(onClick = onDismiss)
                            .padding(horizontal = 4.dp, vertical = 4.dp),
                )
            }
        }
    }
}
