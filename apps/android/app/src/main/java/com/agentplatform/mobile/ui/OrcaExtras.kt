package com.agentplatform.mobile.ui

import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.displayCutout
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.minimumInteractiveComponentSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import java.util.Locale

// =========================================================================
// Shell navigation bars, metrics, flow-wrapping pills & skeleton primitives
// =========================================================================

@Composable
fun StatusPill(
    label: String,
    color: Color,
    modifier: Modifier = Modifier,
) {
    Surface(
        modifier = modifier,
        shape = RoundedCornerShape(OrcaRadius.pill),
        color = color.copy(alpha = 0.14f),
        border = BorderStroke(1.dp, color.copy(alpha = 0.45f)),
    ) {
        Row(
            modifier = Modifier.padding(horizontal = OrcaSpace.sm, vertical = 3.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(OrcaSpace.xs),
        ) {
            OrcaStatusDot(color, 5.dp)
            Text(
                text = label,
                style = OrcaType.mono,
                color = color,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
    }
}

@Composable
fun SkeletonRow(modifier: Modifier = Modifier) {
    val transition = rememberInfiniteTransition(label = "skeleton")
    val shift by
        transition.animateFloat(
            initialValue = -400f,
            targetValue = 800f,
            animationSpec = infiniteRepeatable(tween(1_500), RepeatMode.Restart),
            label = "skeleton-shift",
        )
    Box(
        modifier
            .fillMaxWidth()
            .height(OrcaSpace.touch)
            .clip(RoundedCornerShape(OrcaRadius.button))
            .background(
                Brush.linearGradient(
                    colors =
                        listOf(
                            OrcaColors.skeletonBase,
                            OrcaColors.skeletonHighlight,
                            OrcaColors.skeletonBase,
                        ),
                    start = Offset(shift, 0f),
                    end = Offset(shift + 320f, 0f),
                ),
            ),
    )
}

@Composable
fun SkeletonBlock(height: Dp, modifier: Modifier = Modifier) {
    val transition = rememberInfiniteTransition(label = "skeleton-block")
    val shift by
        transition.animateFloat(
            initialValue = -400f,
            targetValue = 1_200f,
            animationSpec = infiniteRepeatable(tween(1_700), RepeatMode.Restart),
            label = "skeleton-block-shift",
        )
    Box(
        modifier
            .fillMaxWidth()
            .height(height)
            .clip(RoundedCornerShape(OrcaRadius.card))
            .background(
                Brush.linearGradient(
                    colors =
                        listOf(
                            OrcaColors.skeletonBase,
                            OrcaColors.skeletonHighlight,
                            OrcaColors.skeletonBase,
                        ),
                    start = Offset(shift, 0f),
                    end = Offset(shift + 480f, 0f),
                ),
            ),
    )
}

@Composable
fun EmptyPanel(
    title: String,
    body: String,
    modifier: Modifier = Modifier,
    icon: (@Composable () -> Unit)? = null,
    action: (@Composable () -> Unit)? = null,
) {
    Column(
        modifier =
            modifier
                .fillMaxWidth()
                .padding(horizontal = OrcaSpace.xl, vertical = OrcaSpace.xxl),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(OrcaSpace.sm),
    ) {
        icon?.invoke()
        Text(
            text = title,
            style = MaterialTheme.typography.titleSmall,
            color = MaterialTheme.colorScheme.onSurface,
        )
        Text(
            text = body,
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        action?.invoke()
    }
}

data class NavigationDestination(
    val id: String,
    val label: String,
    val badge: Int = 0,
)

/**
 * Adaptive vertical navigation rail for tablets, foldables, and wide landscape
 * viewports (`>= 720.dp`), preserving vertical screen real estate.
 */
@Composable
fun SideNavigationRail(
    destinations: List<NavigationDestination>,
    current: String,
    onSelect: (String) -> Unit,
    modifier: Modifier = Modifier,
) {
    Surface(
        modifier = modifier.fillMaxHeight().width(84.dp),
        color = OrcaColors.bgPanel,
        contentColor = MaterialTheme.colorScheme.onSurface,
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outline),
    ) {
        Column(
            modifier =
                Modifier
                    .fillMaxHeight()
                    .statusBarsPadding()
                    .navigationBarsPadding()
                    .windowInsetsPadding(WindowInsets.displayCutout.only(WindowInsetsSides.Start))
                    .padding(vertical = OrcaSpace.lg, horizontal = OrcaSpace.xs),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(OrcaSpace.sm),
        ) {
            AgentHubBrandMark(size = 30.dp)
            Box(Modifier.height(OrcaSpace.sm))
            destinations.forEach { destination ->
                val active = destination.id == current
                val tint =
                    if (active) OrcaColors.accentBlue
                    else MaterialTheme.colorScheme.onSurfaceVariant
                Surface(
                    onClick = { onSelect(destination.id) },
                    modifier = Modifier.fillMaxWidth().heightIn(min = 54.dp),
                    shape = RoundedCornerShape(OrcaRadius.tile),
                    color = if (active) OrcaColors.accentBlue.copy(alpha = 0.14f) else Color.Transparent,
                ) {
                    Column(
                        modifier = Modifier.padding(vertical = 6.dp, horizontal = 4.dp),
                        horizontalAlignment = Alignment.CenterHorizontally,
                        verticalArrangement = Arrangement.Center,
                    ) {
                        Box(contentAlignment = Alignment.TopEnd) {
                            Box(Modifier.padding(horizontal = 10.dp, vertical = 2.dp)) {
                                NavigationGlyph(id = destination.id, tint = tint)
                            }
                            if (destination.badge > 0) {
                                DestinationBadge(count = destination.badge)
                            }
                        }
                        Text(
                            text = destination.label,
                            style = OrcaType.mono,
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

@Composable
private fun DestinationBadge(count: Int) {
    Surface(
        shape = CircleShape,
        color = OrcaColors.accentAmber,
    ) {
        Text(
            text = if (count > 99) "99+" else "$count",
            style = OrcaType.mono.copy(fontSize = 11.sp, fontWeight = FontWeight.Bold),
            color = OrcaColors.onBright,
            modifier = Modifier.padding(horizontal = 5.dp, vertical = 1.dp),
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
    }
}

@Composable
private fun NavigationGlyph(id: String, tint: Color) {
    when (id) {
        "sessions" -> OrcaTerminalIcon(tint, 19.dp)
        "active" -> OrcaPulseIcon(tint, 19.dp)
        "hosts" -> OrcaMonitorIcon(tint, 19.dp)
        "usage" -> OrcaUsageIcon(tint, 19.dp)
        else -> OrcaSettingsIcon(tint, 19.dp)
    }
}

@Composable
fun OrcaFilterPill(
    label: String,
    active: Boolean,
    onClick: () -> Unit,
    enabled: Boolean = true,
) {
    val colors = MaterialTheme.colorScheme
    val tint = if (active) colors.onPrimary else colors.onSurfaceVariant
    Surface(
        onClick = onClick,
        enabled = enabled,
        modifier = Modifier.minimumInteractiveComponentSize().heightIn(min = 36.dp),
        shape = RoundedCornerShape(OrcaRadius.pill),
        color = if (active) colors.primary else colors.surface,
        border = if (active) null else BorderStroke(1.dp, OrcaColors.borderSubtle),
    ) {
        Box(
            modifier = Modifier.padding(horizontal = OrcaSpace.md, vertical = 6.dp),
            contentAlignment = Alignment.Center,
        ) {
            Text(
                text = label,
                style =
                    MaterialTheme.typography.labelMedium.copy(
                        fontWeight = if (active) FontWeight.SemiBold else FontWeight.Medium,
                    ),
                color = if (enabled) tint else tint.copy(alpha = 0.38f),
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
    }
}

/** Flow-wrapping pill selector so narrow 360dp phones & large fontScale never clip. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun <T> FilterRow(
    options: List<Pair<T, String>>,
    selected: T,
    onSelect: (T) -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
) {
    FlowRow(
        modifier = modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.spacedBy(OrcaSpace.xs),
        verticalArrangement = Arrangement.spacedBy(OrcaSpace.xs),
    ) {
        options.forEach { (value, label) ->
            OrcaFilterPill(
                label = label,
                active = value == selected,
                onClick = { onSelect(value) },
                enabled = enabled,
            )
        }
    }
}

@Composable
fun Modifier.orcaScreenInsets(): Modifier =
    this
        .fillMaxSize()
        .statusBarsPadding()
        .navigationBarsPadding()
        .windowInsetsPadding(WindowInsets.displayCutout.only(WindowInsetsSides.Horizontal))

@Composable
fun OrcaScreenHeader(
    title: String,
    subtitle: String,
    onBack: (() -> Unit)? = null,
    refreshing: Boolean = false,
    refreshEnabled: Boolean = !refreshing,
    refreshLabel: String = "刷新",
    refreshingLabel: String = "刷新中",
    onRefresh: (() -> Unit)? = null,
    modifier: Modifier = Modifier,
) {
    Row(
        modifier = modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.spacedBy(OrcaSpace.md),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Row(
            modifier = Modifier.weight(1f),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(OrcaSpace.sm),
        ) {
            if (onBack != null) {
                MobileRoundButton(label = "返回", onClick = onBack) {
                    OrcaBackChevron(MaterialTheme.colorScheme.onSurface)
                }
            }
            Column(Modifier.weight(1f)) {
                Text(
                    text = title,
                    style = MaterialTheme.typography.headlineMedium,
                    color = MaterialTheme.colorScheme.onBackground,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                Text(
                    text = subtitle,
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
        }
        if (onRefresh != null) {
            MobileRoundButton(
                label = if (refreshing) refreshingLabel else refreshLabel,
                enabled = refreshEnabled,
                onClick = onRefresh,
            ) {
                if (refreshing) {
                    CircularProgressIndicator(
                        modifier = Modifier.size(16.dp),
                        strokeWidth = 2.dp,
                        color = OrcaColors.accentBlue,
                    )
                } else {
                    OrcaRefreshIcon(MaterialTheme.colorScheme.onSurface, 18.dp)
                }
            }
        }
    }
}

internal fun compactTokens(tokens: Long): String =
    when {
        tokens >= 1_000_000 -> {
            val millions = tokens / 1_000_000.0
            if (millions >= 10) "${millions.toLong()}M"
            else String.format(Locale.US, "%.1f", millions) + "M"
        }
        tokens >= 1_000 -> "${tokens / 1_000}k"
        else -> tokens.toString()
    }

@Composable
internal fun ContextCapacityStrip(usage: ContextUsage, modifier: Modifier = Modifier) {
    val window = usage.window
    val fraction =
        if (window != null && window > 0) {
            (usage.used.toFloat() / window.toFloat()).coerceIn(0f, 1f)
        } else {
            0f
        }
    val tint =
        when {
            window == null -> OrcaColors.textMuted
            fraction >= 0.9f -> OrcaColors.accentRed
            fraction >= 0.7f -> OrcaColors.accentAmber
            else -> OrcaColors.accentBlue
        }
    Row(
        modifier = modifier.fillMaxWidth(),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(OrcaSpace.sm),
    ) {
        Text(
            text = "上下文",
            style = OrcaType.mono,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        Box(
            Modifier
                .weight(1f)
                .height(3.dp)
                .clip(RoundedCornerShape(OrcaRadius.pill))
                .background(OrcaColors.borderStrong),
        ) {
            if (window != null) {
                Box(
                    Modifier
                        .fillMaxWidth(fraction)
                        .height(3.dp)
                        .background(tint),
                )
            }
        }
        Text(
            text =
                compactTokens(usage.used) +
                    if (window != null) {
                        " / " + compactTokens(window) + " · " +
                            String.format(Locale.US, "%.0f", fraction * 100f) + "%"
                    } else {
                        " tokens · 容量未上报"
                    },
            style = OrcaType.mono,
            color = if (window != null) tint else MaterialTheme.colorScheme.onSurfaceVariant,
        )
    }
}

