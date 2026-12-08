package com.agentplatform.mobile.ui

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.defaultMinSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.LocalMinimumInteractiveComponentSize
import androidx.compose.material3.minimumInteractiveComponentSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import java.util.Locale

// =========================================================================
// AgentHub shared surface, row, chip & button primitives
// =========================================================================

@Composable
fun OrcaStatusDot(
    color: Color,
    size: Dp = 6.dp,
    modifier: Modifier = Modifier,
) {
    Box(
        modifier
            .size(size)
            .background(color, CircleShape),
    )
}

/**
 * Progressive-disclosure inline `?` help trigger that opens a crisp floating
 * popover beside a label so rows stay clean without parentheticals or subtitle noise.
 */
@Composable
fun OrcaHelpTip(
    text: String,
    modifier: Modifier = Modifier,
) {
    var expanded by remember { mutableStateOf(false) }
    Box(modifier = modifier, contentAlignment = Alignment.Center) {
        Box(
            modifier =
                Modifier
                    .size(32.dp)
                    .clip(CircleShape)
                    .clickable(role = Role.Button) { expanded = true },
            contentAlignment = Alignment.Center,
        ) {
            Box(
                modifier =
                    Modifier
                        .size(17.dp)
                        .clip(CircleShape)
                        .border(
                            width = 1.dp,
                            color = MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.5f),
                            shape = CircleShape,
                        ),
                contentAlignment = Alignment.Center,
            ) {
                Text(
                    text = "?",
                    style =
                        MaterialTheme.typography.labelSmall.copy(
                            fontSize = 11.sp,
                            lineHeight = 11.sp,
                            fontWeight = FontWeight.SemiBold,
                        ),
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        }
        DropdownMenu(
            expanded = expanded,
            onDismissRequest = { expanded = false },
            shape = RoundedCornerShape(14.dp),
            containerColor = OrcaColors.bgPanel,
            tonalElevation = 0.dp,
            shadowElevation = 6.dp,
            border = BorderStroke(1.dp, OrcaColors.borderSubtle),
        ) {
            Text(
                text = text,
                style = MaterialTheme.typography.bodySmall.copy(lineHeight = 19.sp),
                color = MaterialTheme.colorScheme.onSurface,
                modifier =
                    Modifier
                        .widthIn(max = 264.dp)
                        .clickable { expanded = false }
                        .padding(horizontal = 14.dp, vertical = 10.dp),
            )
        }
    }
}

@Composable
fun OrcaSectionHeader(
    title: String,
    modifier: Modifier = Modifier,
    helpText: String? = null,
    trailing: (@Composable () -> Unit)? = null,
) {
    Row(
        modifier =
            modifier
                .fillMaxWidth()
                .padding(start = 2.dp, end = 2.dp, top = OrcaSpace.xl, bottom = OrcaSpace.sm),
        horizontalArrangement = Arrangement.SpaceBetween,
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Row(
            modifier = Modifier.weight(1f, fill = false),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(
                text = title,
                style = OrcaType.section,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            if (!helpText.isNullOrBlank()) {
                OrcaHelpTip(text = helpText)
            }
        }
        trailing?.invoke()
    }
}

@Composable
fun OrcaCard(
    modifier: Modifier = Modifier,
    onClick: (() -> Unit)? = null,
    content: @Composable () -> Unit,
) {
    val acrylic = LocalAcrylicGlass.current
    val shape = RoundedCornerShape(OrcaRadius.card)
    val bg =
        if (acrylic) acrylicSurfaceColor(MaterialTheme.colorScheme.surface, lightAlpha = 0.78f, darkAlpha = 0.66f)
        else MaterialTheme.colorScheme.surface
    val border = BorderStroke(1.dp, if (acrylic) acrylicBorderColor() else MaterialTheme.colorScheme.outline)
    if (onClick != null) {
        Surface(
            onClick = onClick,
            modifier = modifier.fillMaxWidth(),
            shape = shape,
            color = bg,
            border = border,
            content = content,
        )
    } else {
        Surface(
            modifier = modifier.fillMaxWidth(),
            shape = shape,
            color = bg,
            border = border,
            content = content,
        )
    }
}

@Composable
fun OrcaListGroup(
    modifier: Modifier = Modifier,
    content: @Composable ColumnScope.() -> Unit,
) {
    OrcaCard(modifier) {
        Column(content = content)
    }
}

@Composable
fun OrcaRowDivider(startInset: Dp = OrcaSpace.rowH) {
    Spacer(
        Modifier
            .fillMaxWidth()
            .padding(start = startInset)
            .height(1.dp)
            .background(MaterialTheme.colorScheme.outline),
    )
}

@Composable
fun OrcaRow(
    title: String,
    modifier: Modifier = Modifier,
    subtitle: String? = null,
    meta: String? = null,
    statusColor: Color? = null,
    statusText: String? = null,
    titleColor: Color = Color.Unspecified,
    leading: (@Composable () -> Unit)? = null,
    trailing: (@Composable RowScope.() -> Unit)? = null,
    enabled: Boolean = true,
    onClick: (() -> Unit)? = null,
) {
    Row(
        modifier =
            modifier
                .fillMaxWidth()
                .heightIn(min = OrcaSpace.touch)
                .then(
                    if (onClick != null) Modifier.clickable(enabled = enabled, onClick = onClick)
                    else Modifier,
                )
                .padding(horizontal = OrcaSpace.rowH, vertical = OrcaSpace.rowV),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(OrcaSpace.md),
    ) {
        leading?.invoke()
        Column(
            modifier = Modifier.weight(1f),
            verticalArrangement = Arrangement.spacedBy(OrcaSpace.xxs),
        ) {
            Text(
                text = title,
                style = OrcaType.rowTitle,
                color =
                    if (titleColor == Color.Unspecified) MaterialTheme.colorScheme.onSurface
                    else titleColor,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            subtitle?.takeIf { it.isNotBlank() }?.let {
                Text(
                    text = it,
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                )
            }
            if (statusText != null || meta != null) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(OrcaSpace.xs),
                ) {
                    if (statusColor != null) OrcaStatusDot(statusColor, 6.dp)
                    if (statusText != null) {
                        Text(
                            text = statusText,
                            style = MaterialTheme.typography.bodySmall,
                            color = statusColor ?: MaterialTheme.colorScheme.onSurfaceVariant,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                    if (statusText != null && meta != null) OrcaDotSeparator()
                    meta?.takeIf { it.isNotBlank() }?.let {
                        Text(
                            text = it,
                            style = OrcaType.mono,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                }
            }
        }
        trailing?.invoke(this)
    }
}

@Composable
fun OrcaSwitchRow(
    title: String,
    subtitle: String? = null,
    checked: Boolean,
    onCheckedChange: (Boolean) -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    helpText: String? = null,
    statusColor: Color? = null,
    statusText: String? = null,
) {
    Row(
        modifier =
            modifier
                .fillMaxWidth()
                .heightIn(min = OrcaSpace.touch)
                .toggleable(
                    value = checked,
                    enabled = enabled,
                    role = Role.Switch,
                    onValueChange = onCheckedChange,
                )
                .padding(
                    horizontal = OrcaSpace.rowH,
                    vertical = if (subtitle.isNullOrBlank()) 8.dp else OrcaSpace.rowV,
                ),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(OrcaSpace.sm),
    ) {
        Column(
            modifier = Modifier.weight(1f),
            verticalArrangement = Arrangement.spacedBy(OrcaSpace.xxs),
        ) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(
                    text = title,
                    style = OrcaType.rowTitle,
                    color = MaterialTheme.colorScheme.onSurface,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f, fill = false),
                )
                if (!helpText.isNullOrBlank()) {
                    OrcaHelpTip(text = helpText)
                }
            }
            subtitle?.takeIf { it.isNotBlank() }?.let {
                Text(
                    text = it,
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    maxLines = 3,
                    overflow = TextOverflow.Ellipsis,
                )
            }
        }
        if (!statusText.isNullOrBlank()) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(5.dp),
            ) {
                if (statusColor != null) {
                    OrcaStatusDot(statusColor, 6.dp)
                }
                Text(
                    text = statusText,
                    style = MaterialTheme.typography.labelMedium,
                    color = statusColor ?: MaterialTheme.colorScheme.onSurfaceVariant,
                    maxLines = 1,
                    softWrap = false,
                )
            }
        }
        Switch(
            checked = checked,
            onCheckedChange = null,
            enabled = enabled,
        )
    }
}

@Composable
fun OrcaDotSeparator() {
    Text(
        "·",
        style = MaterialTheme.typography.bodySmall,
        color = MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.6f),
    )
}

/** Accessible text action with 48dp minimum interactive touch target. */
@Composable
fun OrcaTextAction(
    label: String,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    color: Color = OrcaColors.accentBlue,
    onClick: () -> Unit,
) {
    Box(
        modifier =
            modifier
                .minimumInteractiveComponentSize()
                .defaultMinSize(minHeight = 36.dp)
                .clip(RoundedCornerShape(OrcaRadius.button))
                .clickable(enabled = enabled, onClick = onClick)
                .padding(horizontal = OrcaSpace.sm, vertical = OrcaSpace.xs),
        contentAlignment = Alignment.Center,
    ) {
        Text(
            text = label,
            style = MaterialTheme.typography.labelMedium,
            fontWeight = FontWeight.SemiBold,
            color =
                if (enabled) color
                else MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.5f),
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
    }
}

@Composable
fun OrcaCompactBannerAction(
    label: String,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    color: Color = OrcaColors.accentBlue,
    onClick: () -> Unit,
) {
    CompositionLocalProvider(LocalMinimumInteractiveComponentSize provides Dp.Unspecified) {
        Box(
            modifier =
                modifier
                    .clip(RoundedCornerShape(8.dp))
                    .clickable(enabled = enabled, role = Role.Button, onClick = onClick)
                    .padding(horizontal = 8.dp, vertical = 4.dp),
            contentAlignment = Alignment.Center,
        ) {
            Text(
                text = label,
                style = MaterialTheme.typography.labelMedium,
                fontWeight = FontWeight.Medium,
                color =
                    if (enabled) color
                    else MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.45f),
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
    }
}

@Composable
fun OrcaPrimaryButton(
    label: String,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    fillWidth: Boolean = true,
    onClick: () -> Unit,
) {
    Surface(
        onClick = onClick,
        modifier = modifier.heightIn(min = OrcaSpace.touch),
        enabled = enabled,
        shape = RoundedCornerShape(OrcaRadius.button),
        color = if (enabled) OrcaColors.surfaceBright else OrcaColors.bgRaised,
    ) {
        Box(
            modifier =
                (if (fillWidth) Modifier.fillMaxWidth() else Modifier)
                    .padding(horizontal = OrcaSpace.md, vertical = OrcaSpace.md),
            contentAlignment = Alignment.Center,
        ) {
            Text(
                text = label,
                style = MaterialTheme.typography.labelLarge,
                fontWeight = FontWeight.Bold,
                color =
                    if (enabled) OrcaColors.onBright
                    else MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.6f),
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
    }
}

@Composable
fun OrcaSecondaryButton(
    label: String,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    fillWidth: Boolean = true,
    onClick: () -> Unit,
) {
    Surface(
        onClick = onClick,
        modifier = modifier.heightIn(min = OrcaSpace.touch),
        enabled = enabled,
        shape = RoundedCornerShape(OrcaRadius.button),
        color = MaterialTheme.colorScheme.surfaceVariant,
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outline),
    ) {
        Box(
            modifier =
                (if (fillWidth) Modifier.fillMaxWidth() else Modifier)
                    .padding(horizontal = OrcaSpace.md, vertical = OrcaSpace.md),
            contentAlignment = Alignment.Center,
        ) {
            Text(
                text = label,
                style = MaterialTheme.typography.labelLarge,
                color =
                    if (enabled) MaterialTheme.colorScheme.onSurface
                    else MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.6f),
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
    }
}

@Composable
fun OrcaIconButton(
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    content: @Composable () -> Unit,
) {
    Surface(
        onClick = onClick,
        modifier = modifier.size(OrcaSize.iconButton),
        enabled = enabled,
        shape = RoundedCornerShape(OrcaRadius.button),
        color = Color.Transparent,
    ) {
        Box(contentAlignment = Alignment.Center) { content() }
    }
}

@Composable
fun OrcaIconTile(
    modifier: Modifier = Modifier,
    size: Dp = OrcaSize.tile,
    content: @Composable BoxScope.() -> Unit,
) {
    Box(
        modifier =
            modifier
                .size(size)
                .background(MaterialTheme.colorScheme.surfaceVariant, RoundedCornerShape(OrcaRadius.tile)),
        contentAlignment = Alignment.Center,
        content = content,
    )
}

@Composable
fun HostStatusTile(
    online: Boolean,
    modifier: Modifier = Modifier,
    size: Dp = OrcaSize.tile,
) {
    val dot = if (online) OrcaColors.accentGreen else OrcaColors.textMuted
    OrcaIconTile(modifier, size) {
        OrcaMonitorIcon(
            tint =
                if (online) MaterialTheme.colorScheme.onSurface
                else MaterialTheme.colorScheme.onSurfaceVariant,
        )
        Box(
            Modifier
                .align(Alignment.BottomEnd)
                .padding(3.dp)
                .size(10.dp)
                .background(MaterialTheme.colorScheme.surfaceVariant, CircleShape)
                .padding(2.dp)
                .background(dot, CircleShape),
        )
    }
}

@Composable
fun OrcaNoticeCard(
    title: String,
    body: String,
    modifier: Modifier = Modifier,
    icon: (@Composable () -> Unit)? = null,
) {
    Column(
        modifier =
            modifier
                .fillMaxWidth()
                .padding(horizontal = OrcaSpace.xl, vertical = OrcaSpace.xl),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(OrcaSpace.sm),
    ) {
        icon?.invoke()
        Text(
            text = title,
            style = MaterialTheme.typography.titleSmall,
            color = MaterialTheme.colorScheme.onSurface,
            textAlign = TextAlign.Center,
        )
        Text(
            text = body,
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            textAlign = TextAlign.Center,
        )
    }
}

@Composable
fun OrcaInlineError(
    message: String,
    modifier: Modifier = Modifier,
    onDismiss: (() -> Unit)? = null,
) {
    Surface(
        modifier = modifier.fillMaxWidth(),
        shape = RoundedCornerShape(14.dp),
        color = OrcaColors.accentRed.copy(alpha = 0.08f),
        border = BorderStroke(1.dp, OrcaColors.accentRed.copy(alpha = 0.34f)),
    ) {
        Row(
            modifier = Modifier.padding(horizontal = 14.dp, vertical = 10.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            OrcaStatusDot(OrcaColors.accentRed, 6.dp)
            Text(
                text = message,
                style = MaterialTheme.typography.bodySmall,
                color = OrcaColors.accentRed,
                modifier = Modifier.weight(1f),
            )
            if (onDismiss != null) {
                OrcaCompactBannerAction(
                    label = "关闭",
                    color = OrcaColors.accentRed,
                    onClick = onDismiss,
                )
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
