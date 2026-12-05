package com.agentplatform.mobile.ui

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.DrawerState
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalDrawerSheet
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.RectangleShape
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.agentplatform.mobile.data.AccountView

@Composable
internal fun MobileNavigationSheet(
    drawerState: DrawerState,
    width: Dp,
    current: String,
    waitingCount: Int,
    workingCount: Int = 0,
    deviceCount: Int,
    account: AccountView?,
    onSelect: (String) -> Unit,
) {
    val colors = MaterialTheme.colorScheme
    ModalDrawerSheet(
        drawerState = drawerState,
        modifier = Modifier.width(width).fillMaxHeight(),
        drawerShape = RectangleShape,
        drawerContainerColor = colors.background,
        drawerContentColor = colors.onBackground,
        drawerTonalElevation = 0.dp,
    ) {
        Column(Modifier.fillMaxWidth().fillMaxHeight().padding(horizontal = OrcaSpace.lg)) {
            Row(
                modifier = Modifier.padding(top = OrcaSpace.lg, bottom = OrcaSpace.xl, start = OrcaSpace.sm),
                horizontalArrangement = Arrangement.spacedBy(OrcaSpace.md),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                AgentHubBrandMark(size = 28.dp)
                Text("AgentHub", style = MaterialTheme.typography.headlineMedium)
            }
            Column(
                modifier = Modifier.weight(1f).verticalScroll(rememberScrollState()),
            ) {
                OrcaRow(
                    title = "会话",
                    modifier = Modifier.semantics { selected = current == DEST_SESSIONS },
                    leading = { OrcaQueueIcon(colors.onSurface, 22.dp) },
                    trailing = {
                        if (waitingCount > 0) {
                            Text(
                                "${waitingCount} 项待处理",
                                style = MaterialTheme.typography.bodySmall,
                                color = colors.primary,
                            )
                        }
                    },
                    onClick = { onSelect(DEST_SESSIONS) },
                )
                OrcaRowDivider(startInset = 0.dp)
                OrcaRow(
                    title = "正在工作",
                    modifier = Modifier.semantics { selected = current == DEST_ACTIVE },
                    leading = { OrcaPulseIcon(colors.onSurface, 22.dp) },
                    trailing = {
                        if (workingCount > 0) {
                            Row(
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(6.dp),
                            ) {
                                OrcaStatusDot(
                                    if (waitingCount > 0) OrcaColors.accentAmber else OrcaColors.accentBlue,
                                    6.dp,
                                )
                                Text(
                                    "$workingCount 个进行中",
                                    style = MaterialTheme.typography.bodySmall,
                                    color = if (waitingCount > 0) OrcaColors.accentAmber else colors.primary,
                                )
                            }
                        }
                    },
                    onClick = { onSelect(DEST_ACTIVE) },
                )
                OrcaRowDivider(startInset = 0.dp)
                OrcaRow(
                    title = "电脑管理",
                    modifier = Modifier.semantics { selected = current == DEST_HOSTS },
                    leading = { OrcaMonitorIcon(colors.onSurface, 22.dp) },
                    trailing = {
                        Text(
                            "$deviceCount 台",
                            style = MaterialTheme.typography.bodySmall,
                            color = colors.onSurfaceVariant,
                        )
                    },
                    onClick = { onSelect(DEST_HOSTS) },
                )
                OrcaRowDivider(startInset = 0.dp)
                OrcaRow(
                    title = "用量统计",
                    modifier = Modifier.semantics { selected = current == DEST_USAGE },
                    leading = { OrcaUsageIcon(colors.onSurface, 22.dp) },
                    onClick = { onSelect(DEST_USAGE) },
                )
            }
            OrcaRowDivider(startInset = 0.dp)
            MobileNavigationAccount(account) { onSelect(DEST_SETTINGS) }
        }
    }
}

@Composable
private fun MobileNavigationAccount(account: AccountView?, onSettings: () -> Unit) {
    val displayName = account?.displayName.orEmpty().ifBlank { account?.email.orEmpty() }
    val colors = MaterialTheme.colorScheme
    Row(
        modifier = Modifier.fillMaxWidth().padding(vertical = OrcaSpace.lg),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(OrcaSpace.md),
    ) {
        UserAvatarCircle(
            identity = displayName,
            size = 40.dp,
            contentDesc = "账户设置",
            onClick = onSettings,
        )
        Column(Modifier.weight(1f)) {
            Text(
                displayName.ifBlank { "账户设置" },
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                style = MaterialTheme.typography.titleMedium,
            )
            account?.workspaceName?.takeIf { it.isNotBlank() }?.let { workspace ->
                Text(
                    workspace,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    style = MaterialTheme.typography.bodySmall,
                    color = colors.onSurfaceVariant,
                )
            }
        }
        Surface(
            onClick = onSettings,
            modifier = Modifier.size(40.dp).semantics { contentDescription = "设置" },
            shape = CircleShape,
            color = Color.Transparent,
        ) {
            Box(contentAlignment = Alignment.Center) {
                OrcaSettingsIcon(colors.onSurfaceVariant, 22.dp)
            }
        }
    }
}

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
