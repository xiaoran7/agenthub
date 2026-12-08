package com.agentplatform.mobile.ui

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp

@Composable
internal fun MobileRoundButton(
    label: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    containerColor: Color = MaterialTheme.colorScheme.surface,
    shadowElevation: Dp = 0.dp,
    icon: @Composable () -> Unit,
) {
    val acrylic = LocalAcrylicGlass.current
    val resolvedBg = if (acrylic) acrylicSurfaceColor(containerColor, lightAlpha = 0.72f, darkAlpha = 0.58f) else containerColor
    val resolvedBorder = if (acrylic) acrylicBorderColor() else OrcaColors.borderSubtle
    Box(
        modifier = modifier.size(44.dp),
        contentAlignment = Alignment.Center,
    ) {
        Surface(
            onClick = onClick,
            enabled = enabled,
            modifier = Modifier.size(36.dp).semantics { contentDescription = label },
            shape = CircleShape,
            color = resolvedBg,
            border = BorderStroke(1.dp, resolvedBorder),
            shadowElevation = shadowElevation,
        ) {
            Box(contentAlignment = Alignment.Center) { icon() }
        }
    }
}

@Composable
internal fun MobileHeaderPillButton(
    label: String,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    active: Boolean = false,
    onClick: () -> Unit,
) {
    val colors = MaterialTheme.colorScheme
    Box(
        modifier = modifier.heightIn(min = 44.dp),
        contentAlignment = Alignment.Center,
    ) {
        Surface(
            onClick = onClick,
            enabled = enabled,
            modifier = Modifier.heightIn(min = 36.dp),
            shape = CircleShape,
            color = if (active) colors.primary else colors.surface,
            border = if (active) null else BorderStroke(1.dp, OrcaColors.borderSubtle),
            shadowElevation = 0.dp,
        ) {
            Box(
                modifier = Modifier.padding(horizontal = 14.dp, vertical = 7.dp),
                contentAlignment = Alignment.Center,
            ) {
                Text(
                    text = label,
                    style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.SemiBold),
                    color =
                        when {
                            !enabled -> colors.onSurfaceVariant.copy(alpha = 0.55f)
                            active -> colors.onPrimary
                            else -> colors.onSurface
                        },
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
        }
    }
}
