package com.agentplatform.mobile.ui

import androidx.compose.foundation.background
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
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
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
import androidx.compose.ui.draw.clip
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.agentplatform.mobile.AppController
import com.agentplatform.mobile.data.Snapshot
import com.agentplatform.mobile.data.UsagePeriod
import com.agentplatform.mobile.data.describeGatewayError
import com.agentplatform.mobile.data.formatCompactTokens
import com.agentplatform.mobile.data.formatUsd
import com.agentplatform.mobile.data.staleReasonLabel
import com.agentplatform.mobile.fetchUsageSummary
import com.agentplatform.mobile.isUsageSummaryFresh
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch

@Composable
fun UsageOverviewScreen(
    controller: AppController,
    snapshot: Snapshot,
    onOpenHostDetail: (String) -> Unit,
    onBack: (() -> Unit)? = null,
) {
    val scope = rememberCoroutineScope()
    var period by rememberSaveable { mutableStateOf(UsagePeriod.DAYS_7) }
    var selectedRunnerId by rememberSaveable { mutableStateOf<String?>(null) }
    var metric by rememberSaveable { mutableStateOf(UsageMetric.COST) }
    val summaryByPeriod = controller.state.usageSummaryByPeriod
    var usageJob by remember { mutableStateOf<Job?>(null) }
    var loading by remember { mutableStateOf(false) }
    var indexing by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }

    val activeHosts = remember(snapshot.hosts) { snapshot.hosts.filterNot { it.revoked } }
    val summary = summaryByPeriod[period]

    fun load(targetPeriod: UsagePeriod, force: Boolean) {
        usageJob?.cancel()
        usageJob = scope.launch {
            loading = true
            indexing = false
            error = null
            val res = controller.fetchUsageSummary(targetPeriod, force) { indexing = true }
            res.onFailure { error = describeGatewayError(it) }
            loading = false
            indexing = false
        }
    }

    LaunchedEffect(period) {
        if (!controller.isUsageSummaryFresh(period)) {
            load(targetPeriod = period, force = false)
        } else {
            usageJob?.cancel()
            loading = false
            indexing = false
        }
    }

    val onlineRunnerIds =
        remember(activeHosts) {
            activeHosts.filter { it.online }.mapTo(LinkedHashSet()) { it.runnerId }
        }
    var prevOnlineRunnerIds by remember { mutableStateOf(onlineRunnerIds) }
    LaunchedEffect(onlineRunnerIds) {
        val newlyOnline = onlineRunnerIds - prevOnlineRunnerIds
        prevOnlineRunnerIds = onlineRunnerIds
        if (newlyOnline.isNotEmpty()) {
            error = null
            load(targetPeriod = period, force = false)
        }
    }

    val selectedRunnerItem =
        remember(summary, selectedRunnerId) {
            selectedRunnerId?.let { id -> summary?.runners?.firstOrNull { it.runner == id } }
        }
    val hasAnySummaryUsage =
        remember(summary) {
            summary?.runners?.any { it.usage != null } == true
        }
    val displayedDigest =
        if (selectedRunnerId == null) {
            if (hasAnySummaryUsage) summary?.aggregate else null
        } else {
            selectedRunnerItem?.usage
        }
    val staleFlag =
        if (selectedRunnerId == null) {
            hasAnySummaryUsage && summary?.runners?.any { it.stale } == true
        } else {
            selectedRunnerItem?.stale == true && selectedRunnerItem.usage != null
        }
    val staleReason =
        if (selectedRunnerId == null) summary?.runners?.firstOrNull { it.stale && it.usage != null }?.staleReason
        else selectedRunnerItem?.staleReason
    val cachedAt =
        if (selectedRunnerId == null) summary?.runners?.firstOrNull { !it.cachedAt.isNullOrBlank() }?.cachedAt
        else selectedRunnerItem?.cachedAt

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
                            text = "用量统计",
                            style = MaterialTheme.typography.headlineMedium,
                            color = MaterialTheme.colorScheme.onBackground,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                        Text(
                            text = "汇总各电脑的 Token 与费用",
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                }
                val syncing = loading || (controller.state.usagePreloading && summary == null)
                MobileRoundButton(
                    label = if (syncing) "同步中" else "刷新用量",
                    enabled = !loading,
                    onClick = { load(targetPeriod = period, force = true) },
                ) {
                    if (syncing) {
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

        if (activeHosts.isNotEmpty()) {
            item(key = "runner_filter") {
                LazyRow(
                    horizontalArrangement = Arrangement.spacedBy(OrcaSpace.xs),
                ) {
                    item(key = "all") {
                        OrcaFilterPill(
                            label = "全部汇总 (${activeHosts.size})",
                            active = selectedRunnerId == null,
                            onClick = { selectedRunnerId = null },
                        )
                    }
                    items(activeHosts, key = { it.runnerId }) { host ->
                        OrcaFilterPill(
                            label = deviceLabel(host.runnerId, host.hello?.deviceName),
                            active = selectedRunnerId == host.runnerId,
                            onClick = { selectedRunnerId = host.runnerId },
                        )
                    }
                }
            }
        }

        item(key = "period") {
            UsagePeriodSegmentedBar(
                selected = period,
                onSelect = { period = it },
            )
        }

        if (selectedRunnerId != null) {
            item(key = "open_host_console") {
                OrcaCard(onClick = { onOpenHostDetail(selectedRunnerId!!) }) {
                    Row(
                        modifier = Modifier.fillMaxWidth().padding(OrcaSpace.md),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Column(Modifier.weight(1f)) {
                            Text(
                                text = "打开该电脑控制台",
                                style = MaterialTheme.typography.titleMedium,
                                color = OrcaColors.accentBlue,
                            )
                            Text(
                                text = "查看本机 MCP 服务、Skills、Hooks 与 ACP 插件",
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                        }
                        OrcaChevronRight(OrcaColors.accentBlue)
                    }
                }
            }
        }

        if (staleFlag) {
            item(key = "stale") {
                StaleCacheBanner(staleReason = staleReason, cachedAt = cachedAt)
            }
        }
        error?.let { err ->
            item(key = "err") { OrcaInlineError(err) }
        }

        if (indexing) {
            item(key = "indexing") {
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
        if (loading && !indexing && displayedDigest == null) {
            item(key = "loading") {
                OrcaCard {
                    Text(
                        text = "正在汇总各电脑用量数据…",
                        style = MaterialTheme.typography.bodyMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        modifier = Modifier.padding(OrcaSpace.lg),
                    )
                }
            }
        } else if (displayedDigest != null) {
            item(key = "kpi") { UsageKpiGrid(displayedDigest) }

            val runnerRows = summary?.runners.orEmpty()
            if (selectedRunnerId == null && runnerRows.isNotEmpty()) {
                item(key = "runner_shares") {
                    val shareMetric =
                        if (metric == UsageMetric.COST && displayedDigest.cost <= 0.0) UsageMetric.TOKENS else metric
                    val totalMetric =
                        usageMetricValue(displayedDigest.cost, displayedDigest.tokens, displayedDigest.calls, shareMetric)
                            .coerceAtLeast(1e-6)
                    OrcaCard {
                        Column(
                            modifier = Modifier.padding(OrcaSpace.md),
                            verticalArrangement = Arrangement.spacedBy(OrcaSpace.sm),
                        ) {
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.SpaceBetween,
                            ) {
                                Text("各电脑消耗分布", style = MaterialTheme.typography.titleMedium, color = MaterialTheme.colorScheme.onSurface)
                                Text("点按进入单机", style = OrcaType.mono, color = MaterialTheme.colorScheme.onSurfaceVariant)
                            }
                            runnerRows
                                .sortedByDescending {
                                    val u = it.usage
                                    if (u == null) -1.0 else usageMetricValue(u.cost, u.tokens, u.calls, shareMetric)
                                }
                                .forEach { item ->
                                    val u = item.usage
                                    val rowMetric =
                                        if (u == null) 0.0 else usageMetricValue(u.cost, u.tokens, u.calls, shareMetric)
                                    val frac =
                                        if (rowMetric > 0.0) {
                                            (rowMetric / totalMetric).toFloat().coerceIn(0.04f, 1f)
                                        } else {
                                            0f
                                        }
                                    val label =
                                        item.deviceName
                                            ?: deviceLabel(item.runner, snapshot.host(item.runner)?.hello?.deviceName)
                                    OrcaCard(onClick = { onOpenHostDetail(item.runner) }) {
                                        Column(
                                            modifier = Modifier.padding(OrcaSpace.sm),
                                            verticalArrangement = Arrangement.spacedBy(5.dp),
                                        ) {
                                            Row(
                                                modifier = Modifier.fillMaxWidth(),
                                                horizontalArrangement = Arrangement.SpaceBetween,
                                                verticalAlignment = Alignment.CenterVertically,
                                            ) {
                                                Row(
                                                    modifier = Modifier.weight(1f),
                                                    verticalAlignment = Alignment.CenterVertically,
                                                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                                                ) {
                                                    OrcaStatusDot(if (item.online) OrcaColors.accentGreen else OrcaColors.textMuted)
                                                    Text(
                                                        text = label,
                                                        style = MaterialTheme.typography.bodyMedium.copy(fontWeight = FontWeight.Medium),
                                                        color = MaterialTheme.colorScheme.onSurface,
                                                        maxLines = 1,
                                                        overflow = TextOverflow.Ellipsis,
                                                    )
                                                }
                                                Text(
                                                    text =
                                                        if (u != null) formatUsageMetricPair(u.cost, u.tokens, u.calls, shareMetric)
                                                        else staleReasonLabel(item.staleReason),
                                                    style = OrcaType.mono,
                                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                                )
                                            }
                                            if (frac > 0f) {
                                                Box(
                                                    modifier =
                                                        Modifier
                                                            .fillMaxWidth()
                                                            .height(4.dp)
                                                            .clip(RoundedCornerShape(OrcaRadius.pill))
                                                            .background(MaterialTheme.colorScheme.surfaceVariant),
                                                ) {
                                                    Box(
                                                        modifier =
                                                            Modifier
                                                                .fillMaxWidth(frac)
                                                                .height(4.dp)
                                                                .background(OrcaColors.accentBlue),
                                                    )
                                                }
                                            }
                                        }
                                    }
                                }
                        }
                    }
                }
            }

            item(key = "trend") { UsageTrendChartCard(displayedDigest, metric = metric, onMetricChange = { metric = it }) }
            item(key = "models") { UsageRankCard("模型消耗排行", displayedDigest.byModel, displayedDigest.cost, metric = metric) }
            item(key = "agents") { UsageRankCard("智能体分布", displayedDigest.byAgent, displayedDigest.cost, metric = metric) }
            item(key = "heat") { UsageHeatmapCard(displayedDigest) }

        } else if (!loading && error == null) {
            item(key = "empty") {
                val offlineRunners = summary?.runners.orEmpty()
                OrcaCard {
                    Column(
                        modifier = Modifier.fillMaxWidth().padding(OrcaSpace.lg),
                        verticalArrangement = Arrangement.spacedBy(OrcaSpace.sm),
                    ) {
                        val isSingleOffline = selectedRunnerItem != null && !selectedRunnerItem.online
                        val isAllOffline = selectedRunnerId == null && offlineRunners.isNotEmpty() && offlineRunners.none { it.online }
                        Text(
                            text =
                                when {
                                    isSingleOffline || isAllOffline -> "电脑未连接"
                                    selectedRunnerItem != null -> "暂无用量数据"
                                    else -> "等待电脑端连接"
                                },
                            style = MaterialTheme.typography.titleMedium,
                            color = MaterialTheme.colorScheme.onSurface,
                        )
                        Text(
                            text =
                                when {
                                    isSingleOffline ->
                                        "当前设备处于「${staleReasonLabel(selectedRunnerItem?.staleReason)}」且暂无历史缓存，启动电脑端 AgentHub Runner 后将自动同步用量。"
                                    isAllOffline ->
                                        "当前没有在线电脑且暂无历史缓存快照，启动电脑端 AgentHub Runner 后即可自动加载用量。"
                                    selectedRunnerItem != null ->
                                        "这台电脑暂无可用用量数据（${staleReasonLabel(selectedRunnerItem.staleReason)}）。"
                                    else ->
                                        "暂无用量数据，绑定并连接电脑端 Runner 后即可同步。"
                                },
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                        if (selectedRunnerId == null && offlineRunners.isNotEmpty()) {
                            offlineRunners.forEach { item ->
                                val label =
                                    item.deviceName
                                        ?: deviceLabel(item.runner, snapshot.host(item.runner)?.hello?.deviceName)
                                Row(
                                    modifier = Modifier.fillMaxWidth().padding(top = 2.dp),
                                    horizontalArrangement = Arrangement.SpaceBetween,
                                    verticalAlignment = Alignment.CenterVertically,
                                ) {
                                    Row(
                                        verticalAlignment = Alignment.CenterVertically,
                                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                                    ) {
                                        OrcaStatusDot(if (item.online) OrcaColors.accentGreen else OrcaColors.textMuted)
                                        Text(
                                            text = label,
                                            style = MaterialTheme.typography.bodyMedium,
                                            color = MaterialTheme.colorScheme.onSurface,
                                        )
                                    }
                                    Text(
                                        text = if (item.online) "在线 · 暂无数据" else staleReasonLabel(item.staleReason),
                                        style = OrcaType.mono,
                                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                                    )
                                }
                            }
                        }
                        OrcaSecondaryButton(
                            label = if (loading) "正在检测连接…" else "重新检测连接",
                            enabled = !loading,
                            fillWidth = false,
                            onClick = { load(targetPeriod = period, force = true) },
                        )
                    }
                }
            }
        }
    }
}
