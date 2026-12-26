package com.agentplatform.mobile.ui

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.agentplatform.mobile.data.AgentPlugin
import com.agentplatform.mobile.data.PendingApproval
import com.agentplatform.mobile.data.Snapshot
import com.agentplatform.mobile.data.requiresFullReview
import java.time.LocalDate
import java.time.ZoneId

internal data class SwitcherSummary(
    val allAttention: List<AttentionItem>,
    val otherAttention: List<AttentionItem>,
    val badgeCount: Int,
)

internal fun computeSwitcherSummary(
    snapshot: Snapshot,
    plugins: List<AgentPlugin>,
    runnerId: String,
    hubId: String,
    currentProviderSessionId: String = "",
): SwitcherSummary {
    val all = buildAttentionQueue(snapshot, plugins)
    val other = all.filterNot { it.entry.runnerId == runnerId && it.entry.hubSessionId == hubId }
    val subIndex = buildSubagentIndex(snapshot)
    val family = resolveSessionFamily(snapshot, runnerId, currentProviderSessionId)
    val otherRunning =
        snapshot.sessions.count { row ->
            row.online &&
                row.binding.executionState.busy &&
                !(row.runnerId == runnerId && row.binding.hubSessionId == hubId) &&
                !isKnownSubagentSession(subIndex, row.runnerId, row.binding.providerSessionId)
        }
    val subagentBadge =
        when {
            family == null -> 0
            family.runningCount > 0 -> family.runningCount
            else -> family.subagents.size
        }
    val badge =
        when {
            other.isNotEmpty() -> other.size
            otherRunning > 0 -> otherRunning
            else -> subagentBadge
        }
    return SwitcherSummary(
        allAttention = all,
        otherAttention = other,
        badgeCount = badge,
    )
}

internal data class QuickSwitcherSections(
    val attention: List<AttentionItem>,
    val running: List<WorkingSessionItem>,
    val recent: List<SessionFeedEntry>,
) {
    val totalCount: Int
        get() = attention.size + running.size + recent.size
}

/**
 * Pure prioritization builder for the in-session quick switcher:
 * 1. Attention items (waiting for approval/input across all devices)
 * 2. Active working / held sessions
 * 3. Most recent non-duplicate sessions across devices
 */
internal fun buildQuickSwitcherSections(
    snapshot: Snapshot,
    attention: List<AttentionItem>,
    plugins: List<AgentPlugin> = emptyList(),
    maxRecent: Int = 10,
    today: LocalDate = LocalDate.now(),
    zone: ZoneId = ZoneId.systemDefault(),
): QuickSwitcherSections {
    val overview = buildActiveSessionsOverview(snapshot, attention, plugins)
    val seenKeys = HashSet<String>(attention.size + overview.running.size + overview.held.size + maxRecent)
    val orderedAttention =
        attention.filter { item ->
            seenKeys.add("${item.entry.runnerId}/${item.entry.hubSessionId}")
        }
    val activeWork =
        (overview.running + overview.held).filter { item ->
            seenKeys.add(entryKeyOf(item.entry))
        }
    val tree = buildSessionTree(snapshot, null, plugins)
    val groups =
        buildSessionFeed(
            devices = tree,
            selectedRunnerId = null,
            query = "",
            onlineOnly = false,
            grouping = SessionFeedGrouping.DATE,
            today = today,
            zone = zone,
        )
    val recent = ArrayList<SessionFeedEntry>(maxRecent)
    outer@ for (group in groups) {
        for (row in group.entries) {
            if (recent.size >= maxRecent) break@outer
            val key = entryKeyOf(row.entry)
            if (seenKeys.add(key)) {
                recent.add(row)
            }
        }
    }
    return QuickSwitcherSections(
        attention = orderedAttention,
        running = activeWork,
        recent = recent,
    )
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun QuickSessionSwitcherSheet(
    snapshot: Snapshot,
    attention: List<AttentionItem>,
    plugins: List<AgentPlugin>,
    currentSessionKey: String,
    currentRunnerId: String = currentSessionKey.substringBefore('/', ""),
    currentProviderSessionId: String = "",
    resolvingApprovalId: String?,
    onSelectSession: (String) -> Unit,
    onOpenCandidate: ((TreeEntry.Candidate) -> Unit)?,
    onResolveApproval: ((TreeEntry.Active, PendingApproval, Boolean) -> Unit)?,
    onLaunchNew: ((String) -> Unit)?,
    onDismiss: () -> Unit,
) {
    val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)
    val sections =
        remember(snapshot, attention, plugins) {
            buildQuickSwitcherSections(snapshot, attention, plugins)
        }
    val family =
        remember(snapshot, currentRunnerId, currentProviderSessionId) {
            resolveSessionFamily(snapshot, currentRunnerId, currentProviderSessionId)
        }
    val currentHostOnline = remember(snapshot, currentRunnerId) { snapshot.host(currentRunnerId)?.online == true }
    val hosts = remember(snapshot.hosts) { snapshot.hosts.filterNot { it.revoked } }
    val showDevice = hosts.size > 1
    val onlineHost = remember(hosts) { hosts.firstOrNull { it.online } }
    val colors = MaterialTheme.colorScheme

    ModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = sheetState,
        containerColor = colors.surface,
        shape = RoundedCornerShape(topStart = 28.dp, topEnd = 28.dp),
    ) {
        Column(
            modifier =
                Modifier
                    .fillMaxWidth()
                    .navigationBarsPadding()
                    .padding(bottom = OrcaSpace.md),
        ) {
            Row(
                modifier =
                    Modifier
                        .fillMaxWidth()
                        .padding(horizontal = OrcaSpace.lg, vertical = OrcaSpace.xs),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween,
            ) {
                Column(modifier = Modifier.weight(1f)) {
                    Text(
                        text = "切换会话",
                        style = MaterialTheme.typography.titleMedium.copy(fontWeight = FontWeight.SemiBold),
                        color = colors.onSurface,
                    )
                    val summary =
                        buildList {
                            if (family != null) add("${family.subagents.size} 个子代理")
                            if (sections.attention.isNotEmpty()) add("${sections.attention.size} 待处理")
                            if (sections.running.isNotEmpty()) add("${sections.running.size} 运行中")
                            if (isEmpty()) add("共 ${sections.totalCount} 个会话")
                        }.joinToString(" · ")
                    Text(
                        text = summary,
                        style = MaterialTheme.typography.bodySmall,
                        color = colors.onSurfaceVariant,
                    )
                }
                if (onlineHost != null && onLaunchNew != null) {
                    Surface(
                        onClick = {
                            onDismiss()
                            onLaunchNew(onlineHost.runnerId)
                        },
                        shape = RoundedCornerShape(OrcaRadius.pill),
                        color = colors.primary,
                    ) {
                        Row(
                            modifier = Modifier.padding(horizontal = 12.dp, vertical = 7.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(5.dp),
                        ) {
                            OrcaPlusIcon(colors.onPrimary, 14.dp)
                            Text(
                                text = "新任务",
                                style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.SemiBold),
                                color = colors.onPrimary,
                            )
                        }
                    }
                }
            }

            if (sections.totalCount == 0 && family == null) {
                Box(
                    modifier = Modifier.fillMaxWidth().padding(horizontal = OrcaSpace.lg, vertical = OrcaSpace.xxl),
                    contentAlignment = Alignment.Center,
                ) {
                    Text(
                        text = "暂无可切换的会话",
                        style = MaterialTheme.typography.bodyMedium,
                        color = colors.onSurfaceVariant,
                    )
                }
            } else {
                LazyColumn(
                    modifier = Modifier.fillMaxWidth().heightIn(max = 460.dp),
                    contentPadding = PaddingValues(vertical = OrcaSpace.xs),
                ) {
                    if (family != null) {
                        item(key = "switcher-heading-subagents") {
                            val label =
                                if (family.runningCount > 0) {
                                    "本会话 · 子代理 (${family.subagents.size} · ${family.runningCount} 运行中)"
                                } else {
                                    "本会话 · 子代理 (${family.subagents.size})"
                                }
                            SwitcherSectionHeading(label)
                        }
                        item(key = "sw-parent:${family.runnerId}/${family.parentProviderSessionId}") {
                            val parentTitle = sanitizeSessionTitle(family.parentTitle).ifBlank { "主会话" }
                            val wsLabel = workspaceLabel(family.parentWorkspacePath)
                            SwitcherParentSessionRow(
                                title = parentTitle,
                                subtitle = listOfNotNull("主会话", wsLabel.takeIf { it.isNotBlank() }).joinToString(" · "),
                                isCurrent = !family.isViewingSubagent,
                                onClick = {
                                    onDismiss()
                                    if (family.isViewingSubagent) {
                                        val fallback = parentToCandidateEntry(family, snapshot, plugins)
                                        openSubagentOrParent(snapshot, family.runnerId, family.parentProviderSessionId, fallback, onSelectSession, onOpenCandidate)
                                    }
                                },
                            )
                        }
                        items(
                            family.subagents,
                            key = { "sw-sub:${it.runnerId}/${it.previewSessionId}" },
                        ) { link ->
                            val isCurrentSub =
                                family.isViewingSubagent && family.activeSubagent?.previewSessionId == link.previewSessionId
                            val existingSub =
                                snapshot.sessions.any {
                                    it.runnerId == link.runnerId && it.binding.providerSessionId == link.previewSessionId
                                }
                            SwitcherSubagentRow(
                                link = link,
                                isCurrent = isCurrentSub,
                                enabled = existingSub || (currentHostOnline && onOpenCandidate != null),
                                onClick = {
                                    onDismiss()
                                    if (!isCurrentSub) {
                                        val cand = subagentToCandidateEntry(link, snapshot, plugins)
                                        openSubagentOrParent(snapshot, link.runnerId, link.previewSessionId, cand, onSelectSession, onOpenCandidate)
                                    }
                                },
                            )
                        }
                    }

                    if (sections.attention.isNotEmpty()) {
                        item(key = "switcher-heading-attention") {
                            SwitcherSectionHeading("待你处理 · ${sections.attention.size}")
                        }
                        items(
                            sections.attention,
                            key = { "sw-att:${it.entry.runnerId}/${it.entry.hubSessionId}" },
                        ) { item ->
                            val key = "${item.entry.runnerId}/${item.entry.hubSessionId}"
                            val isCurrent = key == currentSessionKey
                            AttentionQueueCard(
                                item = item,
                                resolving = resolvingApprovalId != null && resolvingApprovalId == item.approval?.approvalId,
                                onOpen = {
                                    onDismiss()
                                    if (!isCurrent) onSelectSession(key)
                                },
                                onApprove =
                                    if (onResolveApproval != null) {
                                        item.approval?.takeIf { it.canApprove && !it.requiresFullReview() }?.let { approval ->
                                            { onResolveApproval(item.entry, approval, true) }
                                        }
                                    } else {
                                        null
                                    },
                                onDecline =
                                    if (onResolveApproval != null) {
                                        item.approval?.takeIf { it.canDecline }?.let { approval ->
                                            { onResolveApproval(item.entry, approval, false) }
                                        }
                                    } else {
                                        null
                                    },
                                modifier = Modifier.padding(horizontal = OrcaSpace.lg, vertical = 4.dp),
                            )
                        }
                    }

                    if (sections.running.isNotEmpty()) {
                        item(key = "switcher-heading-running") {
                            SwitcherSectionHeading("正在进行 · ${sections.running.size}")
                        }
                        items(
                            sections.running,
                            key = { "sw-run:${entryKeyOf(it.entry)}" },
                        ) { item ->
                            val key = entryKeyOf(item.entry)
                            val isCurrent = key == currentSessionKey
                            val dotColor =
                                when (item.kind) {
                                    WorkingSessionKind.RUNNING -> OrcaColors.accentBlue
                                    WorkingSessionKind.DESKTOP_RUNNING -> OrcaColors.accentAmber
                                    WorkingSessionKind.HELD -> OrcaColors.accentGreen
                                }
                            SwitcherSessionRow(
                                entry = item.entry,
                                statusLabel = item.stateLabel.ifBlank { "进行中" },
                                statusColor = dotColor,
                                workspaceLabel = item.workspaceDisplay,
                                showDevice = showDevice,
                                isCurrent = isCurrent,
                                onClick = {
                                    onDismiss()
                                    if (!isCurrent) {
                                        when (val e = item.entry) {
                                            is TreeEntry.Active -> onSelectSession(entryKeyOf(e))
                                            is TreeEntry.Candidate -> onOpenCandidate?.invoke(e)
                                        }
                                    }
                                },
                            )
                        }
                    }

                    if (sections.recent.isNotEmpty()) {
                        item(key = "switcher-heading-recent") {
                            SwitcherSectionHeading("最近会话")
                        }
                        items(
                            sections.recent,
                            key = { "sw-rec:${entryKeyOf(it.entry)}" },
                        ) { row ->
                            val key = entryKeyOf(row.entry)
                            val isCurrent = key == currentSessionKey
                            val dotColor =
                                when {
                                    !row.online -> colors.onSurfaceVariant
                                    row.entry is TreeEntry.Active && row.entry.controlConnected ->
                                        stateColorOf(row.entry.executionState)
                                    else -> colors.onSurfaceVariant
                                }
                            SwitcherSessionRow(
                                entry = row.entry,
                                statusLabel = row.status,
                                statusColor = dotColor,
                                workspaceLabel = row.workspaceName,
                                showDevice = showDevice,
                                isCurrent = isCurrent,
                                enabled = row.entry is TreeEntry.Active || (row.online && onOpenCandidate != null),
                                onClick = {
                                    onDismiss()
                                    if (!isCurrent) {
                                        when (val e = row.entry) {
                                            is TreeEntry.Active -> onSelectSession(entryKeyOf(e))
                                            is TreeEntry.Candidate -> onOpenCandidate?.invoke(e)
                                        }
                                    }
                                },
                            )
                        }
                    }
                    item(key = "switcher-bottom-pad") { Spacer(Modifier.height(OrcaSpace.sm)) }
                }
            }
        }
    }
}

@Composable
private fun SwitcherSectionHeading(label: String) {
    Text(
        text = label,
        modifier =
            Modifier
                .semantics { heading() }
                .padding(start = OrcaSpace.lg, end = OrcaSpace.lg, top = 12.dp, bottom = 4.dp),
        style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.SemiBold),
        color = MaterialTheme.colorScheme.onSurfaceVariant,
    )
}

@Composable
private fun SwitcherSessionRow(
    entry: TreeEntry,
    statusLabel: String,
    statusColor: androidx.compose.ui.graphics.Color,
    workspaceLabel: String,
    showDevice: Boolean,
    isCurrent: Boolean,
    enabled: Boolean = true,
    onClick: () -> Unit,
) {
    val colors = MaterialTheme.colorScheme
    val subtitle =
        listOfNotNull(
            statusLabel.takeIf { it.isNotBlank() },
            workspaceLabel.takeIf { it.isNotBlank() },
            entry.deviceNameLabel.takeIf { showDevice && it.isNotBlank() },
        ).joinToString(" · ")
    Surface(
        modifier =
            Modifier
                .fillMaxWidth()
                .padding(horizontal = OrcaSpace.md, vertical = 2.dp),
        shape = RoundedCornerShape(OrcaRadius.tile),
        color = if (isCurrent) OrcaColors.accentBlue.copy(alpha = 0.10f) else androidx.compose.ui.graphics.Color.Transparent,
        border = if (isCurrent) BorderStroke(1.dp, OrcaColors.accentBlue.copy(alpha = 0.30f)) else null,
    ) {
        Row(
            modifier =
                Modifier
                    .fillMaxWidth()
                    .heightIn(min = 56.dp)
                    .clickable(enabled = enabled, role = Role.Button, onClick = onClick)
                    .padding(horizontal = OrcaSpace.sm, vertical = 8.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            AgentBrandBadge(
                engine = entry.provider,
                reportedProvider = entry.agentLabel,
                tileSize = 32.dp,
                iconSize = 18.dp,
            )
            Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Text(
                    text = entry.title,
                    style = MaterialTheme.typography.bodyMedium.copy(fontWeight = FontWeight.Medium),
                    color = colors.onSurface,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    OrcaStatusDot(statusColor, 5.dp)
                    Text(
                        text = subtitle,
                        style = MaterialTheme.typography.labelSmall,
                        color = colors.onSurfaceVariant,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
            }
            if (isCurrent) {
                Surface(
                    shape = RoundedCornerShape(OrcaRadius.pill),
                    color = OrcaColors.accentBlue.copy(alpha = 0.14f),
                ) {
                    Text(
                        text = "当前",
                        style = MaterialTheme.typography.labelSmall.copy(fontWeight = FontWeight.SemiBold),
                        color = OrcaColors.accentBlue,
                        modifier = Modifier.padding(horizontal = 8.dp, vertical = 3.dp),
                    )
                }
            } else if (enabled) {
                OrcaChevronRight(colors.onSurfaceVariant, 14.dp)
            }
        }
    }
}

@Composable
internal fun RemoteSessionSwitcherButton(
    badgeCount: Int,
    hasAttention: Boolean,
    onClick: () -> Unit,
) {
    val ink = MaterialTheme.colorScheme.onSurface
    Box(contentAlignment = Alignment.TopEnd) {
        ChatRoundAction(
            label = if (badgeCount > 0) "切换会话（$badgeCount 项活跃）" else "切换会话",
            onClick = onClick,
        ) {
            Canvas(Modifier.size(16.dp)) {
                val stroke = 1.6.dp.toPx()
                drawRoundRect(
                    color = ink,
                    topLeft = Offset(size.width * 0.14f, size.height * 0.16f),
                    size = Size(size.width * 0.54f, size.height * 0.54f),
                    cornerRadius = CornerRadius(2.5.dp.toPx()),
                    style = Stroke(width = stroke),
                )
                drawRoundRect(
                    color = ink,
                    topLeft = Offset(size.width * 0.34f, size.height * 0.34f),
                    size = Size(size.width * 0.52f, size.height * 0.52f),
                    cornerRadius = CornerRadius(2.5.dp.toPx()),
                    style = Stroke(width = stroke),
                )
            }
        }
        if (badgeCount > 0) {
            CompactCountBadge(
                label = formatCompactBadgeCount(badgeCount, cap = 9),
                accent = if (hasAttention) OrcaColors.accentAmber else OrcaColors.accentBlue,
                borderColor = if (LocalHasWallpaper.current) null else MaterialTheme.colorScheme.background,
                modifier = Modifier.padding(top = 1.dp, end = 1.dp),
            )
        }
    }
}
