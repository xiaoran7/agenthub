package com.agentplatform.mobile.ui

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.tween
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkVertically
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.defaultMinSize
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

internal val TOP_LEVEL_DESTINATIONS: Set<String> =
    setOf(DEST_SESSIONS, DEST_ACTIVE, DEST_HOSTS, DEST_USAGE, DEST_SETTINGS)

/**
 * Persistent thumb-zone bottom navigation bar for compact mobile viewports (`< 720.dp`).
 * Automatically hides while the soft keyboard is visible so search fields stay uncluttered.
 */
@Composable
internal fun MobileBottomBar(
    destinations: List<NavigationDestination>,
    current: String,
    onSelect: (String) -> Unit,
    modifier: Modifier = Modifier,
) {
    val density = LocalDensity.current
    val imeVisible = WindowInsets.ime.getBottom(density) > 0
    val haptics = LocalHapticFeedback.current
    val hapticsEnabled = LocalHapticsEnabled.current
    val acrylic = LocalAcrylicGlass.current
    val barColor =
        if (acrylic) acrylicSurfaceColor(OrcaColors.bgPanel, lightAlpha = 0.86f, darkAlpha = 0.78f)
        else OrcaColors.bgPanel

    AnimatedVisibility(
        visible = !imeVisible,
        enter = expandVertically(tween(MotionTokens.Quick), expandFrom = Alignment.Bottom) + fadeIn(tween(MotionTokens.Quick)),
        exit = shrinkVertically(tween(MotionTokens.Quick), shrinkTowards = Alignment.Bottom) + fadeOut(tween(MotionTokens.Quick)),
    ) {
        Surface(
            modifier = modifier.fillMaxWidth(),
            color = barColor,
            contentColor = MaterialTheme.colorScheme.onSurface,
        ) {
            Column(modifier = Modifier.fillMaxWidth().navigationBarsPadding()) {
                HorizontalDivider(
                    thickness = 0.75.dp,
                    color = if (acrylic) acrylicBorderColor() else OrcaColors.borderSubtle,
                )
                Row(
                    modifier =
                        Modifier
                            .fillMaxWidth()
                            .selectableGroup()
                            .padding(horizontal = OrcaSpace.xs, vertical = 4.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    destinations.forEach { destination ->
                        val active = destination.id == current
                        val tint =
                            if (active) OrcaColors.accentBlue
                            else MaterialTheme.colorScheme.onSurfaceVariant
                        val a11yLabel =
                            if (destination.badge > 0) "${destination.label}，${destination.badge} 项待关注"
                            else destination.label
                        val interactionSource = remember(destination.id) { MutableInteractionSource() }
                        Column(
                            modifier =
                                Modifier
                                    .weight(1f)
                                    .heightIn(min = 52.dp)
                                    .clickable(
                                        interactionSource = interactionSource,
                                        indication = null,
                                        role = Role.Tab,
                                        onClick = {
                                            if (!active) {
                                                if (hapticsEnabled) {
                                                    haptics.performHapticFeedback(HapticFeedbackType.TextHandleMove)
                                                }
                                                onSelect(destination.id)
                                            }
                                        },
                                    )
                                    .semantics {
                                        selected = active
                                        contentDescription = a11yLabel
                                    }
                                    .padding(top = 5.dp, bottom = 4.dp),
                            horizontalAlignment = Alignment.CenterHorizontally,
                            verticalArrangement = Arrangement.spacedBy(2.dp),
                        ) {
                            // Keep the badge outside the clipped pill indicator so the pill's
                            // rounded corners never slice the top-right count badge.
                            Box(
                                modifier = Modifier.width(56.dp).height(28.dp),
                                contentAlignment = Alignment.Center,
                            ) {
                                Box(
                                    modifier =
                                        Modifier
                                            .width(48.dp)
                                            .height(28.dp)
                                            .clip(RoundedCornerShape(OrcaRadius.pill))
                                            .background(
                                                if (active) OrcaColors.accentBlue.copy(alpha = 0.14f)
                                                else Color.Transparent,
                                            ),
                                    contentAlignment = Alignment.Center,
                                ) {
                                    BottomNavGlyph(id = destination.id, tint = tint, size = 19.dp)
                                }
                                if (destination.badge > 0) {
                                    CompactCountBadge(
                                        label = formatCompactBadgeCount(destination.badge, cap = 99),
                                        accent =
                                            if (destination.id == DEST_SESSIONS) OrcaColors.accentAmber
                                            else OrcaColors.accentBlue,
                                        borderColor = OrcaColors.bgPanel,
                                        modifier =
                                            Modifier
                                                .align(Alignment.TopEnd)
                                                .offset(x = (-5).dp, y = (-3).dp),
                                    )
                                }
                            }
                            Text(
                                text = destination.label,
                                style =
                                    MaterialTheme.typography.labelSmall.copy(
                                        fontSize = 11.sp,
                                        fontWeight = if (active) FontWeight.SemiBold else FontWeight.Medium,
                                    ),
                                color = tint,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                        }
                    }
                }
            }
        }
    }
}

internal fun formatCompactBadgeCount(count: Int, cap: Int = 99): String =
    when {
        count <= 0 -> ""
        count > cap -> "$cap+"
        else -> "$count"
    }

@Composable
internal fun CompactCountBadge(
    label: String,
    accent: Color,
    borderColor: Color? = null,
    modifier: Modifier = Modifier,
) {
    if (label.isNotEmpty()) {
        Surface(
            modifier = modifier.defaultMinSize(minWidth = 17.dp, minHeight = 17.dp),
            shape = CircleShape,
            color = accent,
            border = borderColor?.let { BorderStroke(1.5.dp, it) },
        ) {
            Box(
                modifier =
                    Modifier.padding(
                        horizontal = if (label.length == 1) 4.dp else 5.5.dp,
                        vertical = 2.dp,
                    ),
                contentAlignment = Alignment.Center,
            ) {
                Text(
                    text = label,
                    style =
                        TextStyle(
                            fontFamily = FontFamily.SansSerif,
                            fontWeight = FontWeight.Bold,
                            fontSize = 9.5.sp,
                            lineHeight = 10.sp,
                            fontFeatureSettings = "tnum",
                        ),
                    color = OrcaColors.onBright,
                    maxLines = 1,
                    softWrap = false,
                )
            }
        }
    }
}

@Composable
private fun BottomNavGlyph(id: String, tint: Color, size: Dp = 19.dp) {
    when (id) {
        DEST_SESSIONS -> OrcaTerminalIcon(tint, size)
        DEST_ACTIVE -> OrcaPulseIcon(tint, size)
        DEST_HOSTS -> OrcaMonitorIcon(tint, size)
        DEST_USAGE -> OrcaUsageIcon(tint, size)
        else -> OrcaSettingsIcon(tint, size)
    }
}

@Composable
internal fun CenteredDestinationBox(
    maxWidth: Dp,
    content: @Composable () -> Unit,
) {
    Box(modifier = Modifier.fillMaxSize(), contentAlignment = Alignment.TopCenter) {
        Box(Modifier.widthIn(max = maxWidth).fillMaxSize()) { content() }
    }
}
