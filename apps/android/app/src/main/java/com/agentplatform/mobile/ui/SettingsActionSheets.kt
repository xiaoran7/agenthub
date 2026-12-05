package com.agentplatform.mobile.ui

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.RadioButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.agentplatform.mobile.AppController
import com.agentplatform.mobile.data.AppearanceTheme
import com.agentplatform.mobile.data.EndpointProbeState
import com.agentplatform.mobile.data.GatewayProbeResult
import kotlinx.coroutines.launch

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun ConnectionStatusSheet(
    controller: AppController,
    onEditGateway: () -> Unit,
    onDismiss: () -> Unit,
) {
    val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)
    val scope = rememberCoroutineScope()
    var probeTrigger by remember { mutableIntStateOf(0) }
    var checking by remember { mutableStateOf(true) }
    var result by remember { mutableStateOf<GatewayProbeResult?>(null) }

    LaunchedEffect(probeTrigger) {
        checking = true
        result = controller.probeConnectionStatus()
        checking = false
    }

    ModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = sheetState,
        containerColor = OrcaColors.bgPanel,
        shape = RoundedCornerShape(topStart = 24.dp, topEnd = 24.dp),
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .verticalScroll(rememberScrollState())
                .navigationBarsPadding()
                .padding(horizontal = 20.dp)
                .padding(bottom = 24.dp),
            verticalArrangement = Arrangement.spacedBy(OrcaSpace.md),
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween,
            ) {
                Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                    Text(
                        text = "网关与连接诊断",
                        style = MaterialTheme.typography.titleLarge,
                        color = MaterialTheme.colorScheme.onSurface,
                        modifier = Modifier.semantics { heading() },
                    )
                    Text(
                        text = "实时探测主/备用 Gateway 延迟、鉴权状态与在线设备",
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
                if (checking) {
                    CircularProgressIndicator(
                        modifier = Modifier.size(20.dp),
                        strokeWidth = 2.dp,
                        color = OrcaColors.accentBlue,
                    )
                }
            }

            val probe = result
            if (probe == null && checking) {
                OrcaListGroup {
                    OrcaRow(
                        title = "正在探测 Gateway 连通性…",
                        subtitle = controller.state.config?.gatewayBase ?: "未配置地址",
                    )
                }
            } else if (probe != null) {
                val allReachable =
                    probe.endpoints.isNotEmpty() &&
                        probe.endpoints.all { it.state == EndpointProbeState.REACHABLE } &&
                        probe.authOk
                val anyReachable = probe.endpoints.any { it.state == EndpointProbeState.REACHABLE }
                val summaryColor =
                    when {
                        allReachable -> OrcaColors.accentGreen
                        anyReachable -> OrcaColors.accentAmber
                        else -> OrcaColors.accentRed
                    }
                val summaryLabel =
                    when {
                        allReachable -> "连接正常"
                        anyReachable && !probe.authOk -> "网络可达，但鉴权异常"
                        anyReachable -> "部分路径降级"
                        else -> "无法连接 Gateway"
                    }

                Surface(
                    modifier = Modifier.fillMaxWidth(),
                    shape = RoundedCornerShape(OrcaRadius.card),
                    color = summaryColor.copy(alpha = 0.12f),
                    border = BorderStroke(1.dp, summaryColor.copy(alpha = 0.35f)),
                ) {
                    Row(
                        modifier = Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 12.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                        Box(Modifier.size(10.dp).background(summaryColor, CircleShape))
                        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                            Text(
                                text = summaryLabel,
                                style = MaterialTheme.typography.titleSmall.copy(fontWeight = FontWeight.SemiBold),
                                color = MaterialTheme.colorScheme.onSurface,
                            )
                            Text(
                                text = "${probe.authDetail} · 电脑 ${probe.onlineHosts}/${probe.totalHosts} 在线",
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                                maxLines = 2,
                                overflow = TextOverflow.Ellipsis,
                            )
                        }
                    }
                }

                OrcaListGroup {
                    if (probe.endpoints.isEmpty()) {
                        OrcaRow(title = "未配置 Gateway 地址", subtitle = "请先前往连接设置填写服务端地址")
                    } else {
                        probe.endpoints.forEachIndexed { idx, ep ->
                            if (idx > 0) OrcaRowDivider()
                            val dotColor =
                                when (ep.state) {
                                    EndpointProbeState.REACHABLE -> OrcaColors.accentGreen
                                    EndpointProbeState.DEGRADED -> OrcaColors.accentAmber
                                    EndpointProbeState.UNREACHABLE -> OrcaColors.accentRed
                                }
                            val tag =
                                when (ep.state) {
                                    EndpointProbeState.REACHABLE -> "${ep.latencyMs ?: 0} ms"
                                    EndpointProbeState.DEGRADED -> "HTTP ${ep.httpStatus ?: "ERR"}"
                                    EndpointProbeState.UNREACHABLE -> "不可达"
                                }
                            OrcaRow(
                                title = ep.label,
                                subtitle = ep.baseUrl,
                                meta = ep.detail,
                                statusColor = dotColor,
                                statusText = tag,
                            )
                        }
                    }
                }
            }

            OrcaListGroup {
                OrcaRow(
                    title = if (checking) "正在重新探测…" else "重新检测连通性",
                    titleColor = OrcaColors.accentBlue,
                    leading = { OrcaRefreshIcon(OrcaColors.accentBlue, 18.dp) },
                    enabled = !checking,
                    onClick = { probeTrigger += 1 },
                )
                OrcaRowDivider()
                OrcaRow(
                    title = "刷新会话与设备状态",
                    leading = { OrcaMonitorIcon(MaterialTheme.colorScheme.onSurface, 18.dp) },
                    onClick = {
                        scope.launch {
                            controller.refresh()
                            probeTrigger += 1
                        }
                    },
                )
                OrcaRowDivider()
                OrcaRow(
                    title = "修改 Gateway 地址",
                    leading = { OrcaTerminalIcon(MaterialTheme.colorScheme.onSurface, 18.dp) },
                    trailing = { OrcaChevronRight(MaterialTheme.colorScheme.onSurfaceVariant) },
                    onClick = {
                        onDismiss()
                        onEditGateway()
                    },
                )
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun LogoutConfirmSheet(
    accountLabel: String?,
    onConfirm: () -> Unit,
    onDismiss: () -> Unit,
) {
    val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)
    ModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = sheetState,
        containerColor = OrcaColors.bgPanel,
        shape = RoundedCornerShape(topStart = 24.dp, topEnd = 24.dp),
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .navigationBarsPadding()
                .padding(horizontal = 20.dp)
                .padding(bottom = 24.dp),
            verticalArrangement = Arrangement.spacedBy(OrcaSpace.md),
        ) {
            Text(
                text = "退出当前账号？",
                style = MaterialTheme.typography.titleLarge,
                color = MaterialTheme.colorScheme.onSurface,
                modifier = Modifier.semantics { heading() },
            )
            Text(
                text =
                    if (!accountLabel.isNullOrBlank()) {
                        "将清除本机保存的 $accountLabel 登录凭据；电脑端正在运行的任务不会中断。"
                    } else {
                        "将清除本机保存的登录凭据；电脑端正在运行的任务不会中断。"
                    },
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            Surface(
                onClick = onConfirm,
                modifier = Modifier.fillMaxWidth().heightIn(min = OrcaSpace.touch),
                shape = RoundedCornerShape(OrcaRadius.button),
                color = MaterialTheme.colorScheme.error,
            ) {
                Box(
                    modifier = Modifier.fillMaxWidth().padding(vertical = 14.dp),
                    contentAlignment = Alignment.Center,
                ) {
                    Text(
                        text = "确认退出登录",
                        style = MaterialTheme.typography.labelLarge.copy(fontWeight = FontWeight.SemiBold),
                        color = MaterialTheme.colorScheme.onError,
                    )
                }
            }
            OrcaSecondaryButton(
                label = "取消",
                modifier = Modifier.fillMaxWidth(),
                onClick = onDismiss,
            )
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun SettingsThemePicker(
    appearance: AppearanceTheme,
    onSelect: (AppearanceTheme) -> Unit,
    onDismiss: () -> Unit,
) {
    val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)
    val scope = rememberCoroutineScope()
    ModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = sheetState,
        containerColor = MaterialTheme.colorScheme.surface,
        shape = RoundedCornerShape(topStart = 24.dp, topEnd = 24.dp),
    ) {
        Text(
            text = "主题配色",
            style = MaterialTheme.typography.titleLarge,
            modifier = Modifier.padding(start = 24.dp, end = 24.dp, bottom = 8.dp).semantics { heading() },
        )
        LazyColumn(
            modifier = Modifier.fillMaxWidth().weight(1f, fill = false).selectableGroup(),
            contentPadding = PaddingValues(start = 16.dp, end = 16.dp, bottom = 20.dp),
        ) {
            items(AppearanceTheme.entries.size, key = { AppearanceTheme.entries[it].wire }) { index ->
                val theme = AppearanceTheme.entries[index]
                val selected = theme == appearance
                Row(
                    modifier =
                        Modifier
                            .fillMaxWidth()
                            .heightIn(min = 60.dp)
                            .clip(RoundedCornerShape(12.dp))
                            .selectable(
                                selected = selected,
                                role = Role.RadioButton,
                                onClick = {
                                    scope.launch {
                                        runCatching { sheetState.hide() }
                                        onSelect(theme)
                                    }
                                },
                            )
                            .padding(horizontal = 8.dp, vertical = 8.dp),
                    horizontalArrangement = Arrangement.spacedBy(12.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    AppearanceSwatch(theme)
                    Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                        Text(theme.label, style = MaterialTheme.typography.bodyLarge)
                        Text(
                            theme.blurb,
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                    RadioButton(selected = selected, onClick = null)
                }
            }
        }
    }
}

@Composable
internal fun AppearanceSwatch(theme: AppearanceTheme) {
    val leftColor =
        if (theme == AppearanceTheme.SYSTEM) AppearanceTheme.MINT_LIGHT.palette.bgBase
        else theme.palette.bgBase
    val rightColor =
        if (theme == AppearanceTheme.SYSTEM) AppearanceTheme.FOREST_DARK.palette.bgBase
        else theme.palette.accentBlue
    val borderColor = MaterialTheme.colorScheme.outline
    androidx.compose.foundation.Canvas(modifier = Modifier.size(20.dp)) {
        val stroke = 1.2.dp.toPx()
        drawArc(
            color = leftColor,
            startAngle = 90f,
            sweepAngle = 180f,
            useCenter = true,
        )
        drawArc(
            color = rightColor,
            startAngle = -90f,
            sweepAngle = 180f,
            useCenter = true,
        )
        drawCircle(
            color = borderColor,
            radius = (size.minDimension - stroke) / 2f,
            style = androidx.compose.ui.graphics.drawscope.Stroke(width = stroke),
        )
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun UninstallPluginConfirmSheet(
    pluginLabel: String,
    onConfirm: () -> Unit,
    onDismiss: () -> Unit,
) {
    val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)
    ModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = sheetState,
        containerColor = OrcaColors.bgPanel,
        shape = RoundedCornerShape(topStart = 24.dp, topEnd = 24.dp),
    ) {
        Column(
            modifier =
                Modifier
                    .fillMaxWidth()
                    .navigationBarsPadding()
                    .padding(horizontal = 20.dp)
                    .padding(bottom = 24.dp),
            verticalArrangement = Arrangement.spacedBy(OrcaSpace.md),
        ) {
            Text(
                text = "卸载插件「$pluginLabel」？",
                style = MaterialTheme.typography.titleLarge,
                color = MaterialTheme.colorScheme.onSurface,
                modifier = Modifier.semantics { heading() },
            )
            Text(
                text = "卸载后将从电脑 Runner 移除该扩展，随时可在插件列表中重新安装。",
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            Surface(
                onClick = onConfirm,
                modifier = Modifier.fillMaxWidth().heightIn(min = OrcaSpace.touch),
                shape = RoundedCornerShape(OrcaRadius.button),
                color = MaterialTheme.colorScheme.error,
            ) {
                Box(
                    modifier = Modifier.fillMaxWidth().padding(vertical = 14.dp),
                    contentAlignment = Alignment.Center,
                ) {
                    Text(
                        text = "确认卸载",
                        style = MaterialTheme.typography.labelLarge.copy(fontWeight = FontWeight.SemiBold),
                        color = MaterialTheme.colorScheme.onError,
                    )
                }
            }
            OrcaSecondaryButton(
                label = "取消",
                modifier = Modifier.fillMaxWidth(),
                onClick = onDismiss,
            )
        }
    }
}
