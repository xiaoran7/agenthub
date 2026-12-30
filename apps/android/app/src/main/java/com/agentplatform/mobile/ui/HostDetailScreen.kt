package com.agentplatform.mobile.ui

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.displayCutout
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.agentplatform.mobile.AppController
import com.agentplatform.mobile.data.HostDevice
import com.agentplatform.mobile.data.RemoteRunnerCapabilitiesResponse
import com.agentplatform.mobile.data.RemoteRunnerUsageResponse
import com.agentplatform.mobile.data.UsagePeriod
import com.agentplatform.mobile.data.describeGatewayError
import com.agentplatform.mobile.fetchRunnerCapabilities
import com.agentplatform.mobile.cachedRunnerUsage
import com.agentplatform.mobile.fetchRunnerUsage
import com.agentplatform.mobile.isUsageSummaryFresh
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch

internal enum class HostDetailTab(val label: String) {
    USAGE("用量统计"),
    PLUGINS("插件与智能体"),
    CAPABILITIES("MCP 与能力"),
}

@Composable
fun HostDetailScreen(
    controller: AppController,
    host: HostDevice,
    onBack: () -> Unit,
    onLaunch: (String) -> Unit,
) {
    val scope = rememberCoroutineScope()
    var tab by rememberSaveable { mutableStateOf(HostDetailTab.USAGE) }
    var period by rememberSaveable { mutableStateOf(UsagePeriod.DAYS_7) }
    var metric by rememberSaveable { mutableStateOf(UsageMetric.COST) }

    var usageByPeriod by remember(host.runnerId) {
        mutableStateOf<Map<UsagePeriod, RemoteRunnerUsageResponse>>(emptyMap())
    }
    var usageJob by remember { mutableStateOf<Job?>(null) }
    var usageLoading by remember(host.runnerId) { mutableStateOf(false) }
    var usageIndexing by remember(host.runnerId) { mutableStateOf(false) }
    var usageError by remember(host.runnerId) { mutableStateOf<String?>(null) }

    var capResp by remember(host.runnerId) { mutableStateOf<RemoteRunnerCapabilitiesResponse?>(null) }
    var capReqSeq by remember(host.runnerId) { mutableStateOf(0L) }
    var capLoading by remember(host.runnerId) { mutableStateOf(false) }
    var capError by remember(host.runnerId) { mutableStateOf<String?>(null) }

    val pluginActions = rememberWorkstationPluginActions(controller, host.runnerId)
    val preloadedUsage = controller.cachedRunnerUsage(host.runnerId, period)
    val usageResp = usageByPeriod[period] ?: preloadedUsage

    val runnerSnapshot =
        remember(controller.state.pluginRunners, host.runnerId) {
            controller.state.pluginRunners.firstOrNull { it.runnerId == host.runnerId }
        }
    val pluginHostGate =
        remember(host, runnerSnapshot) {
            evaluatePluginHostGate(host, runnerSnapshot)
        }

    LaunchedEffect(host.runnerId, host.online, pluginHostGate.canMutatePlugins) {
        pluginActions.syncRunner(host.runnerId, host.online)
        if (!pluginHostGate.canMutatePlugins) {
            pluginActions.dismissInstall()
            pluginActions.dismissUninstall()
        }
    }

    fun loadUsage(targetPeriod: UsagePeriod, force: Boolean) {
        usageJob?.cancel()
        usageJob = scope.launch {
            usageLoading = true
            usageIndexing = false
            usageError = null
            val res = controller.fetchRunnerUsage(host.runnerId, targetPeriod, force) { usageIndexing = true }
            res.onSuccess { usageByPeriod = usageByPeriod + (targetPeriod to it) }
                .onFailure { usageError = describeGatewayError(it) }
            usageLoading = false
            usageIndexing = false
        }
    }

    fun loadCaps(force: Boolean) {
        val seq = capReqSeq + 1L
        capReqSeq = seq
        scope.launch {
            capLoading = true
            capError = null
            val res = controller.fetchRunnerCapabilities(host.runnerId, force)
            if (seq != capReqSeq) return@launch
            res.onSuccess { capResp = it }
                .onFailure { capError = describeGatewayError(it) }
            capLoading = false
        }
    }

    LaunchedEffect(host.runnerId, period, tab) {
        val hasFreshPreload = preloadedUsage != null && controller.isUsageSummaryFresh(period)
        if (tab == HostDetailTab.USAGE && usageByPeriod[period] == null && !hasFreshPreload) {
            loadUsage(targetPeriod = period, force = false)
        } else {
            usageJob?.cancel()
            usageLoading = false
            usageIndexing = false
        }
    }

    LaunchedEffect(host.runnerId, tab) {
        if (tab == HostDetailTab.CAPABILITIES || tab == HostDetailTab.PLUGINS) {
            if (capResp == null) loadCaps(force = false)
            if (tab == HostDetailTab.PLUGINS) controller.loadPlugins(force = false)
        }
    }

    var prevOnline by remember(host.runnerId) { mutableStateOf(host.online) }
    LaunchedEffect(host.runnerId, host.online) {
        val cameOnline = !prevOnline && host.online
        prevOnline = host.online
        if (cameOnline) {
            usageByPeriod = usageByPeriod.filterValues { !it.stale }
            usageError = null
            if (capResp?.stale == true) capResp = null
            capError = null
            pluginActions.clearError()
            when (tab) {
                HostDetailTab.USAGE -> loadUsage(targetPeriod = period, force = false)
                HostDetailTab.CAPABILITIES -> loadCaps(force = false)
                HostDetailTab.PLUGINS -> {
                    loadCaps(force = false)
                    controller.loadPlugins(force = true)
                }
            }
        }
    }

    val runnerPlugins =
        remember(controller.state.pluginRunners, host.hello?.plugins, host.runnerId) {
            resolveRunnerPlugins(host.runnerId, controller.state.pluginRunners, host)
        }

    val nativeAgents =
        remember(capResp, host.hello?.availableAgents) {
            val all = capResp?.agents?.takeIf { it.isNotEmpty() } ?: host.hello?.availableAgents.orEmpty()
            all.filter { it.kind == "native" }
        }

    LazyColumn(
        modifier =
            Modifier
                .fillMaxSize()
                .statusBarsPadding()
                .navigationBarsPadding()
                .windowInsetsPadding(WindowInsets.displayCutout.only(WindowInsetsSides.Horizontal)),
        contentPadding = PaddingValues(start = OrcaSpace.lg, end = OrcaSpace.lg, top = OrcaSpace.sm, bottom = OrcaSpace.xl),
        verticalArrangement = Arrangement.spacedBy(OrcaSpace.md),
    ) {
        item(key = "header") {
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(OrcaSpace.sm),
            ) {
                MobileRoundButton(label = "返回", onClick = onBack) {
                    OrcaBackChevron(MaterialTheme.colorScheme.onSurface)
                }
                Column(Modifier.weight(1f)) {
                    Text(
                        text = deviceLabel(host.runnerId, host.hello?.deviceName),
                        style = MaterialTheme.typography.titleLarge,
                        color = MaterialTheme.colorScheme.onBackground,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                    Text(
                        text = "${host.workspaces.size} 个工作区 · ${host.runnerId.takeLast(8)}",
                        style = OrcaType.mono,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        maxLines = 1,
                    )
                }
                StatusPill(
                    label = if (host.online) "在线" else "离线",
                    color = if (host.online) OrcaColors.accentGreen else OrcaColors.textMuted,
                )
            }
        }

        item(key = "tabs") {
            Surface(
                modifier = Modifier.fillMaxWidth(),
                shape = RoundedCornerShape(OrcaRadius.tile),
                color = MaterialTheme.colorScheme.surface,
                border = BorderStroke(1.dp, MaterialTheme.colorScheme.outline),
            ) {
                Row(
                    modifier = Modifier.fillMaxWidth().padding(3.dp),
                    horizontalArrangement = Arrangement.spacedBy(2.dp),
                ) {
                    HostDetailTab.entries.forEach { item ->
                        val active = item == tab
                        Surface(
                            onClick = { tab = item },
                            modifier = Modifier.weight(1f),
                            shape = RoundedCornerShape(8.dp),
                            color =
                                if (active) OrcaColors.accentBlue.copy(alpha = 0.14f)
                                else MaterialTheme.colorScheme.surface,
                        ) {
                            Box(
                                modifier = Modifier.padding(vertical = 9.dp, horizontal = 4.dp),
                                contentAlignment = Alignment.Center,
                            ) {
                                Text(
                                    text = item.label,
                                    style =
                                        MaterialTheme.typography.labelLarge.copy(
                                            fontWeight = if (active) FontWeight.SemiBold else FontWeight.Medium,
                                        ),
                                    color =
                                        if (active) OrcaColors.accentBlue
                                        else MaterialTheme.colorScheme.onSurfaceVariant,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                )
                            }
                        }
                    }
                }
            }
        }

        when (tab) {
            HostDetailTab.USAGE -> {
                item(key = "usage_controls") {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(OrcaSpace.sm),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        UsagePeriodSegmentedBar(
                            selected = period,
                            onSelect = { period = it },
                            modifier = Modifier.weight(1f),
                        )
                        OrcaSecondaryButton(
                            label = if (usageLoading) "同步中…" else "刷新",
                            enabled = !usageLoading,
                            fillWidth = false,
                            onClick = { loadUsage(targetPeriod = period, force = true) },
                        )
                    }
                }
                if (usageResp?.stale == true) {
                    item(key = "usage_stale") {
                        StaleCacheBanner(usageResp?.staleReason, usageResp?.cachedAt)
                    }
                }
                usageError?.let { err ->
                    item(key = "usage_error") { OrcaInlineError(err) }
                }
                val digest = usageResp?.usage
                if (usageIndexing) {
                    item(key = "usage_indexing") {
                        OrcaCard {
                            Text(
                                text = "电脑正在整理历史用量，完成后会自动显示。",
                                style = MaterialTheme.typography.bodyMedium,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                                modifier = Modifier.padding(OrcaSpace.lg),
                            )
                        }
                    }
                }
                if (usageLoading && !usageIndexing && digest == null) {
                    item(key = "usage_loading") {
                        OrcaCard {
                            Text(
                                text = "正在读取用量统计…",
                                style = MaterialTheme.typography.bodyMedium,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                                modifier = Modifier.padding(OrcaSpace.lg),
                            )
                        }
                    }
                } else if (digest != null) {
                    item(key = "usage_kpi") { UsageKpiGrid(digest) }
                    item(key = "usage_chart") { UsageTrendChartCard(digest, metric = metric, onMetricChange = { metric = it }) }
                    item(key = "usage_models") { UsageRankCard("模型消耗排行", digest.byModel, digest.cost, metric = metric) }
                    item(key = "usage_agents") { UsageRankCard("智能体分布", digest.byAgent, digest.cost, metric = metric) }
                    item(key = "usage_heat") { UsageHeatmapCard(digest) }
                    if (digest.sessionRows.isNotEmpty()) {
                        item(key = "usage_sessions") { UsageTopSessionsCard(digest.sessionRows, metric = metric) }
                    }
                } else if (!usageLoading && usageError == null) {
                    item(key = "usage_empty") {
                        OrcaCard {
                            Column(
                                modifier = Modifier.fillMaxWidth().padding(OrcaSpace.lg),
                                verticalArrangement = Arrangement.spacedBy(OrcaSpace.xs),
                            ) {
                                Text(
                                    text = if (!host.online) "电脑未连接" else "暂无用量数据",
                                    style = MaterialTheme.typography.titleMedium,
                                    color = MaterialTheme.colorScheme.onSurface,
                                )
                                Text(
                                    text =
                                        if (!host.online) "这台电脑当前离线且暂无历史缓存，启动电脑端 Runner 后将自动同步用量。"
                                        else "该统计周期内暂无记录，可点击刷新重新拉取。",
                                    style = MaterialTheme.typography.bodySmall,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                )
                            }
                        }
                    }
                }
            }

            HostDetailTab.PLUGINS -> {
                item(key = "native_agents") {
                    OrcaSectionHeader("原生智能体运行时")
                    OrcaListGroup {
                        if (nativeAgents.isEmpty()) {
                            OrcaRow(title = "暂无本机原生智能体探测记录")
                        } else {
                            nativeAgents.forEachIndexed { idx, agent ->
                                if (idx > 0) OrcaRowDivider()
                                OrcaRow(
                                    title = agent.label,
                                    subtitle = agent.id,
                                    statusColor = if (agent.available) OrcaColors.accentGreen else OrcaColors.textMuted,
                                    statusText = if (agent.available) "已就绪" else "未检测到",
                                )
                            }
                        }
                    }
                }

                item(key = "plugin_refresh") {
                    val refreshColor =
                        if (pluginHostGate.canRefreshCatalog) OrcaColors.accentBlue
                        else MaterialTheme.colorScheme.onSurfaceVariant
                    OrcaListGroup {
                        OrcaRow(
                            title =
                                if (pluginActions.pendingAction == "refresh_catalog") "正在刷新插件目录…"
                                else "刷新本机 ACP 插件目录",
                            titleColor = refreshColor,
                            leading = { OrcaRefreshIcon(refreshColor, 18.dp) },
                            enabled = pluginActions.pendingAction == null && pluginHostGate.canRefreshCatalog,
                            onClick = { pluginActions.run("refresh_catalog", host.runnerId, runnerOnline = host.online) },
                        )
                    }
                }

                pluginHostGate.readOnlyNotice?.let { notice ->
                    item(key = "plugin_readonly_notice") {
                        OrcaCard {
                            Text(
                                text = notice,
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                                modifier = Modifier.fillMaxWidth().padding(horizontal = OrcaSpace.rowH, vertical = OrcaSpace.md),
                            )
                        }
                    }
                }

                pluginActions.error?.let { err ->
                    item(key = "plugin_err") { OrcaInlineError(err) }
                }

                item(key = "plugin_list") {
                    OrcaSectionHeader("ACP 扩展插件 (${runnerPlugins.size})")
                    OrcaListGroup {
                        if (runnerPlugins.isEmpty()) {
                            OrcaRow(
                                title = "暂无扩展插件",
                                subtitle = "连接电脑端 Runner 并刷新目录后可在此直接安装启停",
                            )
                        } else {
                            runnerPlugins.forEachIndexed { idx, plugin ->
                                if (idx > 0) OrcaRowDivider()
                                val updating = pluginActions.pendingAction == plugin.id
                                val rowGate = evaluatePluginRowGate(pluginHostGate, plugin)
                                OrcaRow(
                                    title = plugin.label,
                                    subtitle = plugin.description,
                                    meta = plugin.error?.takeIf { it.isNotBlank() } ?: "v${plugin.installedVersion ?: plugin.version}",
                                    statusColor =
                                        when {
                                            !plugin.installed || !plugin.enabled -> OrcaColors.textMuted
                                            plugin.runtimeStatus == "downloading" -> OrcaColors.accentBlue
                                            plugin.runtimeStatus == "error" || !plugin.available || !plugin.error.isNullOrBlank() ->
                                                OrcaColors.accentAmber
                                            else -> OrcaColors.accentGreen
                                        },
                                    statusText =
                                        when {
                                            !plugin.installed -> "未安装"
                                            !plugin.enabled -> "已停用"
                                            plugin.runtimeStatus == "downloading" -> "正在下载"
                                            plugin.runtimeStatus == "error" || !plugin.error.isNullOrBlank() -> "异常"
                                            !plugin.available -> "缺少底层 CLI"
                                            else -> "已启用"
                                        },
                                )
                                Row(
                                    modifier = Modifier.fillMaxWidth().padding(horizontal = OrcaSpace.rowH, vertical = 4.dp),
                                    horizontalArrangement = Arrangement.spacedBy(OrcaSpace.xs, Alignment.End),
                                ) {
                                    if (!plugin.installed) {
                                        OrcaTextAction(
                                            label = if (updating) "处理中…" else "安装",
                                            enabled = pluginActions.pendingAction == null && rowGate.canInstall,
                                        ) { pluginActions.requestInstall(plugin, host.runnerId, runnerOnline = pluginHostGate.canMutatePlugins) }
                                    } else {
                                        OrcaTextAction(
                                            label = if (updating) "处理中…" else if (plugin.enabled) "停用" else "启用",
                                            enabled = pluginActions.pendingAction == null && rowGate.canToggle,
                                        ) { pluginActions.run("toggle", host.runnerId, plugin, !plugin.enabled, runnerOnline = host.online) }
                                        OrcaTextAction(
                                            label = "卸载",
                                            enabled = pluginActions.pendingAction == null && rowGate.canUninstall,
                                            color = MaterialTheme.colorScheme.error,
                                        ) { pluginActions.requestUninstall(plugin, host.runnerId, runnerOnline = pluginHostGate.canMutatePlugins) }
                                    }
                                }
                            }
                        }
                    }
                }

                if (host.online) {
                    item(key = "quick_launch") {
                        OrcaSecondaryButton(
                            label = "在这台电脑发起新任务",
                            onClick = { onLaunch(host.runnerId) },
                        )
                    }
                }
            }

            HostDetailTab.CAPABILITIES -> {
                item(key = "capabilities_content") {
                    CapabilitiesTabContent(
                        capabilities = capResp?.capabilities,
                        stale = capResp?.stale == true,
                        staleReason = capResp?.staleReason,
                        cachedAt = capResp?.cachedAt,
                        loading = capLoading,
                        error = capError,
                        onRefresh = { loadCaps(force = true) },
                    )
                }
            }
        }
    }

    pluginActions.pendingInstall?.let { target ->
        InstallPluginConfirmSheet(
            pluginLabel = target.plugin.label,
            onConfirm = { pluginActions.confirmInstall(runnerOnline = pluginHostGate.canMutatePlugins) },
            onDismiss = { pluginActions.dismissInstall() },
        )
    }

    pluginActions.pendingUninstall?.let { target ->
        UninstallPluginConfirmSheet(
            pluginLabel = target.plugin.label,
            onConfirm = { pluginActions.confirmUninstall(runnerOnline = pluginHostGate.canMutatePlugins) },
            onDismiss = { pluginActions.dismissUninstall() },
        )
    }
}
