package com.agentplatform.mobile.ui

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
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
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.agentplatform.mobile.data.EngineKind
import com.agentplatform.mobile.data.ExecutionState
import kotlinx.coroutines.delay

@Composable
internal fun RemoteSessionTopBar(
    titleText: String,
    deviceTitle: String,
    runtimeLabel: String,
    engine: EngineKind = EngineKind.CODEX,
    reportedProvider: String? = null,
    providerKnown: Boolean = true,
    readOnly: Boolean = false,
    hostOnline: Boolean,
    controlConnected: Boolean,
    reconnecting: Boolean = false,
    state: ExecutionState,
    hasRunningBackgroundTasks: Boolean = false,
    actionsEnabled: Boolean,
    sessionIdDisplay: String,
    hasUsage: Boolean,
    showUsage: Boolean,
    showQuickKeys: Boolean,
    onBack: () -> Unit,
    onToggleUsage: () -> Unit,
    onToggleQuickKeys: () -> Unit,
    onOpenFind: (() -> Unit)? = null,
    canReleaseControl: Boolean = false,
    codexSession: Boolean = false,
    onReleaseControl: (() -> Unit)? = null,
    canDetachSession: Boolean = false,
    onDetachSession: (() -> Unit)? = null,
    switcherBadgeCount: Int = 0,
    switcherHasAttention: Boolean = false,
    onOpenSwitcher: (() -> Unit)? = null,
    onRetryConnection: (() -> Unit)? = null,
    onOpenSettings: () -> Unit,
) {
    val clipboard = LocalClipboardManager.current
    var menuOpen by remember { mutableStateOf(false) }
    var confirmDetach by remember { mutableStateOf(false) }
    var copiedHeaderId by remember(sessionIdDisplay) { mutableStateOf(false) }
    val colors = MaterialTheme.colorScheme
    val displayRuntime = if (providerKnown) runtimeLabel else "连接中…"
    val effectiveRunning = state == ExecutionState.RUNNING || hasRunningBackgroundTasks
    val stateLabel = when {
        !hostOnline -> "设备离线"
        effectiveRunning -> ExecutionState.RUNNING.label
        readOnly -> "只读模式"
        !controlConnected && reconnecting -> "续接中…"
        !controlConnected -> "待续接"
        else -> state.label
    }
    val indicatorColor = when {
        !hostOnline -> colors.onSurfaceVariant
        effectiveRunning -> stateColorOf(ExecutionState.RUNNING)
        readOnly -> OrcaColors.accentBlue
        !controlConnected && reconnecting -> colors.primary
        !controlConnected -> colors.onSurfaceVariant
        else -> stateColorOf(state)
    }

    LaunchedEffect(copiedHeaderId) {
        if (copiedHeaderId) {
            delay(1800)
            copiedHeaderId = false
        }
    }

    val hasWallpaper = LocalHasWallpaper.current
    val acrylic = LocalAcrylicGlass.current
    Row(
        modifier =
            Modifier
                .fillMaxWidth()
                .then(
                    when {
                        acrylic -> Modifier.background(acrylicSurfaceColor(lightAlpha = 0.62f, darkAlpha = 0.48f))
                        hasWallpaper -> Modifier.background(OrcaColors.bgPanel.copy(alpha = 0.78f))
                        else -> Modifier
                    },
                )
                .padding(horizontal = OrcaSpace.md, vertical = OrcaSpace.xs),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(OrcaSpace.xs),
    ) {
        ChatRoundAction(label = "返回会话列表", onClick = onBack) {
            OrcaBackChevron(colors.onSurface, 17.dp)
        }
        Column(
            modifier = Modifier.weight(1f),
            verticalArrangement = Arrangement.spacedBy(2.dp),
        ) {
            Text(
                text = titleText,
                style = MaterialTheme.typography.titleMedium.copy(fontWeight = FontWeight.SemiBold),
                color = colors.onSurface,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            val showRetrySubtitle = (!hostOnline || (!controlConnected && !readOnly && !reconnecting)) && onRetryConnection != null
            val subtitleText =
                when {
                    !hostOnline && onRetryConnection != null -> "$deviceTitle · 离线 · 点此重连"
                    !hostOnline -> "$deviceTitle · 离线"
                    reconnecting -> "$deviceTitle · 正在重连…"
                    else -> "$deviceTitle · $displayRuntime"
                }
            Row(
                modifier =
                    Modifier
                        .then(
                            if (showRetrySubtitle) {
                                Modifier.clip(RoundedCornerShape(6.dp)).clickable(onClick = onRetryConnection!!)
                            } else {
                                Modifier
                            },
                        )
                        .semantics { contentDescription = "$deviceTitle · $displayRuntime · $stateLabel" },
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                if (providerKnown) {
                    AgentBrandIcon(
                        engine = engine,
                        reportedProvider = reportedProvider ?: runtimeLabel,
                        size = 13.dp,
                    )
                }
                Text(
                    text = subtitleText,
                    modifier = Modifier.weight(1f, fill = false),
                    style = MaterialTheme.typography.bodySmall,
                    color = if (!hostOnline) OrcaColors.accentAmber else colors.onSurfaceVariant,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                when {
                    hostOnline && effectiveRunning -> TextShimmerLabel(
                        text = if (readOnly) "· 电脑端运行中" else "· 正在工作",
                        style = MaterialTheme.typography.bodySmall.copy(fontWeight = FontWeight.Medium),
                        baseColor = colors.primary.copy(alpha = 0.72f),
                        highlightColor = colors.onSurface,
                    )
                    hostOnline && state.waiting -> Text(
                        text = "· ${state.label}",
                        style = MaterialTheme.typography.bodySmall.copy(fontWeight = FontWeight.Medium),
                        color = OrcaColors.accentAmber,
                        maxLines = 1,
                    )
                    else -> OrcaStatusDot(indicatorColor, 5.5.dp)
                }
            }
        }
        if (onOpenSwitcher != null) {
            RemoteSessionSwitcherButton(
                badgeCount = switcherBadgeCount,
                hasAttention = switcherHasAttention,
                onClick = onOpenSwitcher,
            )
        }
        Box {
            ChatRoundAction(label = "会话操作", onClick = { menuOpen = true }) {
                Canvas(Modifier.size(16.dp)) {
                    for (position in listOf(0.2f, 0.5f, 0.8f)) {
                        drawCircle(colors.onSurface, radius = 1.5.dp.toPx(), center = Offset(size.width * position, center.y))
                    }
                }
            }
            DropdownMenu(
                expanded = menuOpen,
                onDismissRequest = { menuOpen = false },
            ) {
                if (onOpenFind != null) {
                    DropdownMenuItem(
                        text = { Text("在会话中查找") },
                        onClick = {
                            menuOpen = false
                            onOpenFind()
                        },
                    )
                }
                DropdownMenuItem(
                    text = { Text(if (copiedHeaderId) "已复制会话 ID" else "复制会话 ID") },
                    onClick = {
                        clipboard.setText(AnnotatedString(sessionIdDisplay))
                        copiedHeaderId = true
                        menuOpen = false
                    },
                )
                if (hasUsage) {
                    DropdownMenuItem(
                        text = { Text(if (showUsage) "隐藏上下文用量" else "显示上下文用量") },
                        onClick = {
                            menuOpen = false
                            onToggleUsage()
                        },
                    )
                }
                DropdownMenuItem(
                    text = { Text(if (showQuickKeys) "隐藏快捷键" else "显示快捷键") },
                    enabled = actionsEnabled || showQuickKeys,
                    onClick = {
                        menuOpen = false
                        onToggleQuickKeys()
                    },
                )
                if (canReleaseControl && onReleaseControl != null) {
                    DropdownMenuItem(
                        text = { Text(if (codexSession) "归还控制" else "释放控制") },
                        onClick = {
                            menuOpen = false
                            onReleaseControl()
                        },
                    )
                }
                if (canDetachSession && onDetachSession != null) {
                    DropdownMenuItem(
                        text = { Text("退出托管") },
                        onClick = {
                            menuOpen = false
                            confirmDetach = true
                        },
                    )
                }
                DropdownMenuItem(
                    text = { Text("会话设置") },
                    onClick = {
                        menuOpen = false
                        onOpenSettings()
                    },
                )
            }
        }
    }
    if (confirmDetach && canDetachSession && onDetachSession != null) {
        DetachSessionConfirmDialog(
            onConfirm = {
                confirmDetach = false
                onDetachSession()
            },
            onDismiss = { confirmDetach = false },
        )
    }
}

@Composable
internal fun ChatRoundAction(
    label: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    content: @Composable () -> Unit,
) {
    val acrylic = LocalAcrylicGlass.current
    Box(
        modifier = modifier.size(44.dp),
        contentAlignment = Alignment.Center,
    ) {
        Surface(
            onClick = onClick,
            modifier = Modifier.size(36.dp).semantics { contentDescription = label },
            shape = CircleShape,
            color = if (acrylic) acrylicSurfaceColor(lightAlpha = 0.70f, darkAlpha = 0.56f) else MaterialTheme.colorScheme.surface,
            border = BorderStroke(1.dp, if (acrylic) acrylicBorderColor() else OrcaColors.borderSubtle),
            shadowElevation = 0.dp,
        ) {
            Box(contentAlignment = Alignment.Center) { content() }
        }
    }
}
