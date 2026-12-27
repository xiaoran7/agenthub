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
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.agentplatform.mobile.data.AgentPlugin
import com.agentplatform.mobile.data.DiscoveryCandidate
import com.agentplatform.mobile.data.ExecutionState
import com.agentplatform.mobile.data.PendingApproval
import com.agentplatform.mobile.data.Snapshot
import com.agentplatform.mobile.data.displayEngineLabel
import com.agentplatform.mobile.data.engineOfSession
import com.agentplatform.mobile.data.requiresFullReview

internal const val DEST_ACTIVE = "active"

internal enum class WorkingSessionKind { RUNNING, DESKTOP_RUNNING, HELD }

internal data class WorkingSessionItem(
    val entry: TreeEntry,
    val kind: WorkingSessionKind,
    val reportedProvider: String? = null,
    val workspaceDisplay: String = "",
    val stateLabel: String = "",
)

internal data class ActiveSessionsOverview(
    val waiting: List<AttentionItem>,
    val running: List<WorkingSessionItem>,
    val held: List<WorkingSessionItem>,
) {
    /** Sessions actively executing or blocked on user input/approval. */
    val liveWorkCount: Int
        get() = waiting.size + running.size

    val totalCount: Int
        get() = waiting.size + running.size + held.size
}

internal fun buildActiveSessionsOverview(
    snapshot: Snapshot,
    attention: List<AttentionItem>,
    plugins: List<AgentPlugin> = emptyList(),
    runnerFilter: String? = null,
    includeOfflineStale: Boolean = false,
): ActiveSessionsOverview {
    val revoked = snapshot.hosts.filter { it.revoked }.mapTo(HashSet()) { it.runnerId }
    val hostMap = snapshot.hosts.associateBy { it.runnerId }
    val discovery = HashMap<String, DiscoveryCandidate>()
    for (host in snapshot.hosts) {
        if (host.revoked) continue
        for (candidate in host.hello?.candidates.orEmpty()) {
            discovery["${host.runnerId}/${candidate.providerSessionId}"] = candidate
        }
    }

    val filteredWaiting =
        attention
            .filter { item ->
                item.entry.runnerId !in revoked &&
                    (runnerFilter == null || item.entry.runnerId == runnerFilter)
            }
            .distinctBy { "${it.entry.runnerId}/${it.entry.hubSessionId}" }

    val waitingSessionKeys =
        filteredWaiting.mapTo(HashSet()) { "${it.entry.runnerId}/${it.entry.hubSessionId}" }
    val subagentIndex = buildSubagentIndex(snapshot)
    val seenProviderKeys = HashSet<String>()
    val running = mutableListOf<WorkingSessionItem>()
    val held = mutableListOf<WorkingSessionItem>()

    for (session in snapshot.sessions) {
        if (session.runnerId in revoked) continue
        if (runnerFilter != null && session.runnerId != runnerFilter) continue
        val binding = session.binding
        if (isKnownSubagentSession(subagentIndex, session.runnerId, binding.providerSessionId)) continue
        if (binding.providerSessionId.isNotBlank()) {
            seenProviderKeys += "${session.runnerId}/${binding.providerSessionId}"
        }
        if (!session.online && !includeOfflineStale) continue
        val sessionKey = "${session.runnerId}/${binding.hubSessionId}"
        if (sessionKey in waitingSessionKeys) continue

        val isRunning = binding.executionState == ExecutionState.RUNNING
        val isHeld = binding.controlConnected && !binding.executionState.waiting && !isRunning
        if (!isRunning && !isHeld) continue

        val host = hostMap[session.runnerId]
        val effectivePlugins = mergeHostPlugins(host?.hello?.plugins, plugins)
        val discovered = discovery["${session.runnerId}/${binding.providerSessionId}"]
        val reportedProvider = session.provider ?: discovered?.provider
        val provider = engineOfSession(binding.providerSessionId, reportedProvider, effectivePlugins)
        val cleanTitle =
            sanitizeSessionTitle(binding.title)
                .ifBlank { sanitizeSessionTitle(discovered?.title) }
                .ifBlank { "新会话" }
        val entry =
            TreeEntry.Active(
                key = "active:$sessionKey",
                runnerId = session.runnerId,
                providerSessionId = binding.providerSessionId,
                workspaceId = binding.workspacePath,
                provider = provider,
                title = cleanTitle,
                lastActivityAtMs = discovered?.lastActivityAtMs,
                hubSessionId = binding.hubSessionId,
                online = session.online,
                controlConnected = binding.controlConnected,
                executionState = binding.executionState,
                deviceNameLabel = deviceLabel(session.runnerId, host?.hello?.deviceName),
                agentLabel = displayEngineLabel(provider, binding.providerSessionId, reportedProvider, effectivePlugins),
            )
        val ws = workspaceLabel(binding.workspacePath)
        if (isRunning) {
            running +=
                WorkingSessionItem(
                    entry = entry,
                    kind = WorkingSessionKind.RUNNING,
                    reportedProvider = reportedProvider,
                    workspaceDisplay = ws,
                    stateLabel = if (session.online) "正在执行" else "离线缓存 · 正在执行",
                )
        } else {
            held +=
                WorkingSessionItem(
                    entry = entry,
                    kind = WorkingSessionKind.HELD,
                    reportedProvider = reportedProvider,
                    workspaceDisplay = ws,
                    stateLabel = if (session.online) "已接管待命" else "离线缓存 · 已接管",
                )
        }
    }

    for (host in snapshot.hosts) {
        if (host.revoked || (!host.online && !includeOfflineStale)) continue
        if (runnerFilter != null && host.runnerId != runnerFilter) continue
        val devName = deviceLabel(host.runnerId, host.hello?.deviceName)
        val effectivePlugins = mergeHostPlugins(host.hello?.plugins, plugins)
        for (candidate in host.hello?.candidates.orEmpty()) {
            if (candidate.executionState != ExecutionState.RUNNING) continue
            val providerKey = "${host.runnerId}/${candidate.providerSessionId}"
            if (!seenProviderKeys.add(providerKey)) continue
            val provider = engineOfSession(candidate.providerSessionId, candidate.provider, effectivePlugins)
            val entry =
                TreeEntry.Candidate(
                    key = "candidate:$providerKey",
                    runnerId = host.runnerId,
                    providerSessionId = candidate.providerSessionId,
                    workspaceId = candidate.workspacePath,
                    provider = provider,
                    title = sanitizeSessionTitle(candidate.title).ifBlank { "新会话" },
                    lastActivityAtMs = candidate.lastActivityAtMs,
                    resumable = candidate.resumable,
                    executionState = candidate.executionState,
                    model = candidate.model,
                    totalTokens = candidate.totalTokens,
                    deviceNameLabel = devName,
                    agentLabel = displayEngineLabel(provider, candidate.providerSessionId, candidate.provider, effectivePlugins),
                )
            running +=
                WorkingSessionItem(
                    entry = entry,
                    kind = WorkingSessionKind.DESKTOP_RUNNING,
                    reportedProvider = candidate.provider,
                    workspaceDisplay = workspaceLabel(candidate.workspacePath),
                    stateLabel = if (host.online) "桌面端运行中" else "离线缓存 · 桌面端运行中",
                )
        }
    }

    running.sortByDescending { it.entry.lastActivityAtMs ?: 0L }
    held.sortByDescending { it.entry.lastActivityAtMs ?: 0L }
    return ActiveSessionsOverview(waiting = filteredWaiting, running = running, held = held)
}

internal fun formatActiveQuickBarSummary(overview: ActiveSessionsOverview): String {
    val parts = mutableListOf<String>()
    if (overview.waiting.isNotEmpty()) parts += "${overview.waiting.size} 项待处理"
    if (overview.running.isNotEmpty()) parts += "${overview.running.size} 个正在运行"
    if (parts.isEmpty() && overview.held.isNotEmpty()) parts += "${overview.held.size} 个已接管待命"
    return parts.joinToString(" · ")
}

@Composable
internal fun ActiveSessionsQuickBar(
    overview: ActiveSessionsOverview,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
) {
    if (overview.totalCount <= 0) return
    val colors = MaterialTheme.colorScheme
    val accent =
        when {
            overview.waiting.isNotEmpty() -> OrcaColors.accentAmber
            overview.running.isNotEmpty() -> OrcaColors.accentBlue
            else -> colors.primary
        }
    val summary = formatActiveQuickBarSummary(overview)
    Surface(
        onClick = onClick,
        modifier = modifier.fillMaxWidth(),
        shape = RoundedCornerShape(14.dp),
        color = accent.copy(alpha = 0.08f),
        border = BorderStroke(1.dp, accent.copy(alpha = 0.30f)),
    ) {
        Row(
            modifier = Modifier.padding(horizontal = 14.dp, vertical = 10.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            OrcaStatusDot(accent, 6.dp)
            if (overview.running.isNotEmpty() && overview.waiting.isEmpty()) {
                TextShimmerLabel(
                    text = summary,
                    modifier = Modifier.weight(1f),
                    style = MaterialTheme.typography.bodyMedium.copy(fontWeight = FontWeight.Medium),
                    baseColor = colors.primary.copy(alpha = 0.74f),
                    highlightColor = colors.onSurface,
                )
            } else {
                Text(
                    text = summary,
                    modifier = Modifier.weight(1f),
                    style = MaterialTheme.typography.bodyMedium.copy(fontWeight = FontWeight.Medium),
                    color = colors.onSurface,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
            Text(
                text = "快速定位",
                style = MaterialTheme.typography.labelSmall.copy(fontWeight = FontWeight.SemiBold),
                color = accent,
            )
            OrcaChevronRight(tint = accent, size = 14.dp)
        }
    }
}

@Composable
internal fun ActiveSessionsDestination(
    snapshot: Snapshot,
    attention: List<AttentionItem>,
    plugins: List<AgentPlugin>,
    refreshing: Boolean,
    resumingKey: String?,
    resolvingApprovalId: String?,
    error: String?,
    onOpenEntry: (TreeEntry) -> Unit,
    onResolveApproval: (TreeEntry.Active, PendingApproval, Boolean) -> Unit,
    onOpenAllSessions: () -> Unit,
    onRefresh: () -> Unit,
    onBack: (() -> Unit)?,
) {
    Box(
        modifier = Modifier.fillMaxSize(),
        contentAlignment = Alignment.TopCenter,
    ) {
        Box(Modifier.widthIn(max = 920.dp).fillMaxSize()) {
            ActiveSessionsScreen(
                snapshot = snapshot,
                attention = attention,
                plugins = plugins,
                refreshing = refreshing,
                resumingKey = resumingKey,
                resolvingApprovalId = resolvingApprovalId,
                error = error,
                onOpenEntry = onOpenEntry,
                onResolveApproval = onResolveApproval,
                onOpenAllSessions = onOpenAllSessions,
                onRefresh = onRefresh,
                onBack = onBack,
            )
        }
    }
}

@Composable
internal fun ActiveSessionsScreen(
    snapshot: Snapshot,
    attention: List<AttentionItem>,
    plugins: List<AgentPlugin>,
    refreshing: Boolean,
    resumingKey: String?,
    resolvingApprovalId: String?,
    error: String?,
    onOpenEntry: (TreeEntry) -> Unit,
    onResolveApproval: (TreeEntry.Active, PendingApproval, Boolean) -> Unit,
    onOpenAllSessions: () -> Unit,
    onRefresh: () -> Unit,
    onBack: (() -> Unit)? = null,
) {
    val activeHosts = remember(snapshot.hosts) { snapshot.hosts.filterNot { it.revoked }.distinctBy { it.runnerId } }
    var selectedRunnerId by rememberSaveable { mutableStateOf<String?>(null) }
    val validRunnerId = selectedRunnerId?.takeIf { id -> activeHosts.any { it.runnerId == id } }
    val offlineStale =
        !error.isNullOrBlank() && activeHosts.isNotEmpty() && activeHosts.none { it.online }
    val overview =
        remember(snapshot, attention, plugins, validRunnerId, offlineStale) {
            buildActiveSessionsOverview(snapshot, attention, plugins, validRunnerId, includeOfflineStale = offlineStale)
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
                            text = "正在工作",
                            style = MaterialTheme.typography.headlineMedium,
                            color = MaterialTheme.colorScheme.onBackground,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                        Text(
                            text = "集中查看正在执行与待处理的会话",
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                }
                MobileRoundButton(
                    label = if (refreshing) "刷新中" else "刷新状态",
                    enabled = !refreshing,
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

        item(key = "summary_strip") {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(OrcaSpace.sm),
            ) {
                ActiveMetricTile(
                    label = "待处理",
                    count = overview.waiting.size,
                    accent = if (overview.waiting.isNotEmpty()) OrcaColors.accentAmber else MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.weight(1f),
                )
                ActiveMetricTile(
                    label = "运行中",
                    count = overview.running.size,
                    accent = if (overview.running.isNotEmpty()) OrcaColors.accentBlue else MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.weight(1f),
                )
                ActiveMetricTile(
                    label = "已接管",
                    count = overview.held.size,
                    accent = if (overview.held.isNotEmpty()) OrcaColors.accentGreen else MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.weight(1f),
                )
            }
        }

        if (activeHosts.size > 1) {
            item(key = "host_filter") {
                LazyRow(
                    modifier = Modifier.fillMaxWidth().selectableGroup(),
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    item(key = "all") {
                        SessionDeviceChip(
                            label = "全部电脑",
                            selected = validRunnerId == null,
                            online = null,
                            onClick = { selectedRunnerId = null },
                        )
                    }
                    items(activeHosts, key = { "host:${it.runnerId}" }) { host ->
                        SessionDeviceChip(
                            label = deviceLabel(host.runnerId, host.hello?.deviceName),
                            selected = validRunnerId == host.runnerId,
                            online = host.online,
                            onClick = { selectedRunnerId = host.runnerId },
                        )
                    }
                }
            }
        }

        if (error != null) {
            item(key = "error") { OrcaInlineError(message = error) }
        }

        if (overview.totalCount == 0) {
            item(key = "empty") {
                OrcaCard {
                    EmptyPanel(
                        title = if (error != null) "暂无法获取实时状态" else "当前没有正在工作的会话",
                        body =
                            if (error != null) "网络连接恢复后会自动同步各电脑上的执行进度与审批请求。"
                            else "各电脑上的 Agent 目前均处于空闲状态。当有任务开始运行或需要授权确认时，会在这里实时显示。",
                        icon = { OrcaPulseIcon(MaterialTheme.colorScheme.onSurfaceVariant, 22.dp) },
                        action = { OrcaSecondaryButton("查看全部会话", onClick = onOpenAllSessions) },
                    )
                }
            }
            return@LazyColumn
        }

        if (overview.waiting.isNotEmpty()) {
            item(key = "heading_waiting") { ActiveSectionHeading("等待你处理 · ${overview.waiting.size}") }
            items(
                overview.waiting,
                key = { "wait:${it.entry.runnerId}/${it.entry.hubSessionId}" },
            ) { item ->
                AttentionQueueCard(
                    item = item,
                    resolving = resolvingApprovalId != null && resolvingApprovalId == item.approval?.approvalId,
                    onOpen = { onOpenEntry(item.entry) },
                    onApprove = item.approval?.takeIf { it.canApprove && !it.requiresFullReview() }
                        ?.let { approval -> { onResolveApproval(item.entry, approval, true) } },
                    onDecline = item.approval?.takeIf { it.canDecline }?.let { approval -> { onResolveApproval(item.entry, approval, false) } },
                )
            }
        }

        if (overview.running.isNotEmpty()) {
            item(key = "heading_running") { ActiveSectionHeading("正在运行 · ${overview.running.size}") }
            items(overview.running, key = { "run:${it.entry.key}" }) { item ->
                WorkingSessionCard(
                    item = item,
                    resuming = resumingKey != null && resumingKey == item.entry.key,
                    onOpen = { onOpenEntry(item.entry) },
                )
            }
        }

        if (overview.held.isNotEmpty()) {
            item(key = "heading_held") { ActiveSectionHeading("已接管待命 · ${overview.held.size}") }
            items(overview.held, key = { "held:${it.entry.key}" }) { item ->
                WorkingSessionCard(
                    item = item,
                    resuming = resumingKey != null && resumingKey == item.entry.key,
                    onOpen = { onOpenEntry(item.entry) },
                )
            }
        }
    }
}

@Composable
private fun ActiveSectionHeading(label: String) {
    Text(
        text = label,
        style = MaterialTheme.typography.labelLarge.copy(fontWeight = FontWeight.SemiBold),
        color = MaterialTheme.colorScheme.onSurfaceVariant,
        modifier = Modifier.padding(top = 4.dp),
    )
}

@Composable
private fun ActiveMetricTile(
    label: String,
    count: Int,
    accent: Color,
    modifier: Modifier = Modifier,
) {
    val colors = MaterialTheme.colorScheme
    Surface(
        modifier = modifier,
        shape = RoundedCornerShape(14.dp),
        color = colors.surface,
        border = BorderStroke(1.dp, OrcaColors.borderSubtle),
    ) {
        Column(
            modifier = Modifier.padding(horizontal = 12.dp, vertical = 10.dp),
            verticalArrangement = Arrangement.spacedBy(2.dp),
        ) {
            Text(
                text = count.toString(),
                style = MaterialTheme.typography.titleLarge.copy(fontWeight = FontWeight.SemiBold),
                color = if (count > 0) accent else colors.onSurface,
            )
            Text(
                text = label,
                style = MaterialTheme.typography.labelSmall,
                color = colors.onSurfaceVariant,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
    }
}

@Composable
private fun WorkingSessionCard(
    item: WorkingSessionItem,
    resuming: Boolean,
    onOpen: () -> Unit,
) {
    val entry = item.entry
    val colors = MaterialTheme.colorScheme
    val accent =
        when (item.kind) {
            WorkingSessionKind.RUNNING -> OrcaColors.accentBlue
            WorkingSessionKind.DESKTOP_RUNNING -> OrcaColors.accentGreen
            WorkingSessionKind.HELD -> colors.onSurfaceVariant
        }
    val meta =
        listOfNotNull(
            entry.deviceNameLabel.takeIf { it.isNotBlank() },
            entry.agentLabel.takeIf { it.isNotBlank() },
            item.workspaceDisplay.takeIf { it.isNotBlank() },
        ).joinToString(" · ")

    Surface(
        onClick = onOpen,
        enabled = !resuming,
        modifier = Modifier.fillMaxWidth(),
        shape = RoundedCornerShape(OrcaRadius.card),
        color = colors.surface,
        border =
            BorderStroke(
                1.dp,
                if (item.kind == WorkingSessionKind.RUNNING) accent.copy(alpha = 0.36f) else OrcaColors.borderSubtle,
            ),
    ) {
        Row(
            modifier = Modifier.padding(horizontal = 14.dp, vertical = 12.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            AgentBrandBadge(
                engine = entry.provider,
                reportedProvider = item.reportedProvider ?: entry.agentLabel,
                tileSize = 36.dp,
                iconSize = 21.dp,
            )
            Column(
                modifier = Modifier.weight(1f),
                verticalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    Text(
                        text = entry.title,
                        modifier = Modifier.weight(1f),
                        style = OrcaType.rowTitle,
                        color = colors.onSurface,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                    if (!resuming && (item.kind == WorkingSessionKind.RUNNING || item.kind == WorkingSessionKind.DESKTOP_RUNNING)) {
                        TextShimmerLabel(
                            text = item.stateLabel,
                            style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.Medium),
                            baseColor = accent.copy(alpha = 0.72f),
                            highlightColor = colors.onSurface,
                        )
                    } else {
                        StatusPill(label = if (resuming) "打开中…" else item.stateLabel, color = accent)
                    }
                }
                if (meta.isNotBlank()) {
                    Text(
                        text = meta,
                        style = MaterialTheme.typography.bodySmall,
                        color = colors.onSurfaceVariant,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
            }
            if (resuming) {
                CircularProgressIndicator(Modifier.size(16.dp), strokeWidth = 2.dp, color = OrcaColors.accentBlue)
            } else {
                OrcaChevronRight(tint = colors.onSurfaceVariant, size = 16.dp)
            }
        }
    }
}
