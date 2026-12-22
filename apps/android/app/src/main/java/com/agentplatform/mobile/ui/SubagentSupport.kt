package com.agentplatform.mobile.ui

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.agentplatform.mobile.data.AgentPlugin
import com.agentplatform.mobile.data.DiscoveryCandidate
import com.agentplatform.mobile.data.DiscoverySubagent
import com.agentplatform.mobile.data.ExecutionState
import com.agentplatform.mobile.data.Snapshot
import com.agentplatform.mobile.data.displayEngineLabel
import com.agentplatform.mobile.data.engineOfSession

internal data class SubagentLink(
    val runnerId: String,
    val parentProviderSessionId: String,
    val parentTitle: String?,
    val parentWorkspacePath: String,
    val parentProvider: String?,
    val subagent: DiscoverySubagent,
    val previewSessionId: String,
    val kind: String,
    val title: String,
    val depth: Int,
    val parentSubagentId: String?,
    val isRunning: Boolean,
    val lastActivityAtMs: Long,
)

internal class SubagentIndex(
    val byParentKey: Map<String, List<SubagentLink>>,
    val bySubagentKey: Map<String, SubagentLink>,
) {
    companion object {
        val Empty = SubagentIndex(emptyMap(), emptyMap())
    }
}

internal data class SessionSubagentFamily(
    val runnerId: String,
    val parentProviderSessionId: String,
    val parentTitle: String?,
    val parentWorkspacePath: String,
    val parentProvider: String?,
    val isViewingSubagent: Boolean,
    val activeSubagent: SubagentLink?,
    val subagents: List<SubagentLink>,
    val runningCount: Int,
)

internal data class SubagentNavigator(
    val family: SessionSubagentFamily? = null,
    val onOpenSubagent: ((SubagentLink) -> Unit)? = null,
    val onOpenParent: (() -> Unit)? = null,
)

internal val LocalSubagentNavigator = compositionLocalOf { SubagentNavigator() }

internal fun subagentPreviewSessionId(
    subagent: DiscoverySubagent,
    parentProviderSessionId: String?,
    parentProvider: String?,
): String {
    val explicit = subagent.providerSessionId?.trim()
    if (!explicit.isNullOrEmpty()) return explicit
    val rawId = subagent.id.trim()
    if (rawId.isEmpty()) return rawId
    val prov = parentProvider?.trim()?.lowercase().orEmpty()
    if (prov == "antigravity" || parentProviderSessionId?.startsWith("antigravity_") == true) {
        return if (rawId.startsWith("antigravity_")) rawId else "antigravity_$rawId"
    }
    if (
        prov == "claude_code" ||
        prov == "claude_desktop" ||
        parentProviderSessionId?.startsWith("claude_") == true
    ) {
        if (rawId.startsWith("claude_sub_")) return rawId
        val parentRaw = parentProviderSessionId.orEmpty().removePrefix("claude_")
        return if (parentRaw.isNotEmpty()) "claude_sub_${parentRaw}__$rawId" else "claude_$rawId"
    }
    return rawId
}

internal fun formatSubagentKind(subagent: DiscoverySubagent): String =
    subagent.kind?.trim()?.takeIf { it.isNotEmpty() } ?: "subagent"

internal fun formatSubagentTitle(subagent: DiscoverySubagent): String {
    val desc = subagent.description?.trim().orEmpty()
    if (desc.isNotEmpty()) return desc
    val kind = formatSubagentKind(subagent)
    if (kind != "subagent") return kind
    return subagent.id.take(12)
}

internal fun buildSubagentIndex(snapshot: Snapshot): SubagentIndex {
    val byParent = HashMap<String, List<SubagentLink>>()
    val bySubagent = HashMap<String, SubagentLink>()
    for (host in snapshot.hosts) {
        if (host.revoked) continue
        val cands = host.hello?.candidates ?: continue
        for (cand in cands) {
            if (cand.subagents.isEmpty()) continue
            val parentKey = "${host.runnerId}/${cand.providerSessionId}"
            val links = ArrayList<SubagentLink>(cand.subagents.size)
            for (sub in cand.subagents) {
                val id = sub.id.trim()
                if (id.isEmpty()) continue
                val previewId = subagentPreviewSessionId(sub, cand.providerSessionId, cand.provider)
                val link =
                    SubagentLink(
                        runnerId = host.runnerId,
                        parentProviderSessionId = cand.providerSessionId,
                        parentTitle = cand.title,
                        parentWorkspacePath = cand.workspacePath,
                        parentProvider = cand.provider,
                        subagent = sub,
                        previewSessionId = previewId,
                        kind = formatSubagentKind(sub),
                        title = formatSubagentTitle(sub),
                        depth = sub.depth.coerceIn(1, 8),
                        parentSubagentId = sub.parent?.trim()?.takeIf { it.isNotEmpty() },
                        isRunning = sub.executionState == ExecutionState.RUNNING,
                        lastActivityAtMs = sub.lastActivityAtMs ?: 0L,
                    )
                links.add(link)
                bySubagent["${host.runnerId}/$previewId"] = link
                bySubagent.putIfAbsent("${host.runnerId}/$id", link)
            }
            if (links.isNotEmpty()) {
                links.sortWith(
                    compareByDescending<SubagentLink> { it.isRunning }
                        .thenByDescending { it.lastActivityAtMs },
                )
                byParent[parentKey] = links
            }
        }
    }
    return if (byParent.isEmpty() && bySubagent.isEmpty()) SubagentIndex.Empty else SubagentIndex(byParent, bySubagent)
}

internal fun isKnownSubagentSession(
    index: SubagentIndex,
    runnerId: String,
    providerSessionId: String,
): Boolean {
    if (providerSessionId.isBlank()) return false
    if (providerSessionId.startsWith("claude_sub_")) return true
    return index.bySubagentKey.containsKey("$runnerId/$providerSessionId")
}

internal fun resolveSessionFamily(
    snapshot: Snapshot,
    runnerId: String,
    currentProviderSessionId: String,
    fallbackParentTitle: String? = null,
    fallbackWorkspacePath: String = "",
    fallbackProvider: String? = null,
): SessionSubagentFamily? {
    if (runnerId.isBlank() || currentProviderSessionId.isBlank()) return null
    val index = buildSubagentIndex(snapshot)
    val selfKey = "$runnerId/$currentProviderSessionId"
    val asSub = index.bySubagentKey[selfKey]
    if (asSub != null) {
        val parentKey = "$runnerId/${asSub.parentProviderSessionId}"
        val siblings = index.byParentKey[parentKey] ?: listOf(asSub)
        return SessionSubagentFamily(
            runnerId = runnerId,
            parentProviderSessionId = asSub.parentProviderSessionId,
            parentTitle = asSub.parentTitle,
            parentWorkspacePath = asSub.parentWorkspacePath,
            parentProvider = asSub.parentProvider,
            isViewingSubagent = true,
            activeSubagent = asSub,
            subagents = siblings,
            runningCount = siblings.count { it.isRunning },
        )
    }
    val children = index.byParentKey[selfKey] ?: return null
    if (children.isEmpty()) return null
    val first = children.first()
    return SessionSubagentFamily(
        runnerId = runnerId,
        parentProviderSessionId = currentProviderSessionId,
        parentTitle = fallbackParentTitle ?: first.parentTitle,
        parentWorkspacePath = fallbackWorkspacePath.ifBlank { first.parentWorkspacePath },
        parentProvider = fallbackProvider ?: first.parentProvider,
        isViewingSubagent = false,
        activeSubagent = null,
        subagents = children,
        runningCount = children.count { it.isRunning },
    )
}

internal fun matchSubagentForTool(
    family: SessionSubagentFamily?,
    item: TranscriptItem,
): SubagentLink? {
    val subs = family?.subagents ?: return null
    if (subs.isEmpty()) return null
    val haystack =
        listOfNotNull(item.title, item.description, item.command, item.output)
            .joinToString(" ")
            .trim()
    if (haystack.isNotEmpty()) {
        val lower = haystack.lowercase()
        for (sub in subs) {
            val rawId = sub.subagent.id.lowercase()
            val previewId = sub.previewSessionId.lowercase()
            if (
                (rawId.length >= 6 && lower.contains(rawId)) ||
                (previewId.length >= 6 && lower.contains(previewId))
            ) {
                return sub
            }
        }
        for (sub in subs) {
            val desc = sub.subagent.description?.trim()?.lowercase().orEmpty()
            if (desc.length >= 4 && lower.contains(desc)) return sub
        }
        for (sub in subs) {
            val kind = sub.kind.trim().lowercase()
            if (kind.length >= 3 && kind != "subagent" && lower.contains(kind)) return sub
        }
    }
    return if (subs.size == 1) subs.first() else null
}

internal fun subagentToCandidateEntry(
    link: SubagentLink,
    snapshot: Snapshot,
    plugins: List<AgentPlugin>,
): TreeEntry.Candidate {
    val host = snapshot.host(link.runnerId)
    val effectivePlugins = mergeHostPlugins(host?.hello?.plugins, plugins)
    val provider = engineOfSession(link.previewSessionId, link.parentProvider, effectivePlugins)
    return TreeEntry.Candidate(
        key = "candidate:${link.runnerId}/${link.previewSessionId}",
        runnerId = link.runnerId,
        providerSessionId = link.previewSessionId,
        workspaceId = link.parentWorkspacePath,
        provider = provider,
        title = link.title,
        lastActivityAtMs = link.lastActivityAtMs.takeIf { it > 0L },
        resumable = false,
        executionState = if (link.isRunning) ExecutionState.RUNNING else ExecutionState.IDLE,
        model = link.subagent.model,
        totalTokens = null,
        deviceNameLabel = deviceLabel(link.runnerId, host?.hello?.deviceName),
        agentLabel = displayEngineLabel(provider, link.previewSessionId, link.parentProvider, effectivePlugins),
    )
}

internal fun parentToCandidateEntry(
    family: SessionSubagentFamily,
    snapshot: Snapshot,
    plugins: List<AgentPlugin>,
): TreeEntry.Candidate {
    val host = snapshot.host(family.runnerId)
    val parentCand: DiscoveryCandidate? =
        host?.hello?.candidates?.firstOrNull {
            it.providerSessionId == family.parentProviderSessionId
        }
    val effectivePlugins = mergeHostPlugins(host?.hello?.plugins, plugins)
    val prov =
        engineOfSession(
            family.parentProviderSessionId,
            parentCand?.provider ?: family.parentProvider,
            effectivePlugins,
        )
    return TreeEntry.Candidate(
        key = "candidate:${family.runnerId}/${family.parentProviderSessionId}",
        runnerId = family.runnerId,
        providerSessionId = family.parentProviderSessionId,
        workspaceId = parentCand?.workspacePath ?: family.parentWorkspacePath,
        provider = prov,
        title = sanitizeSessionTitle(parentCand?.title ?: family.parentTitle).ifBlank { "主会话" },
        lastActivityAtMs = parentCand?.lastActivityAtMs,
        resumable = parentCand?.resumable ?: true,
        executionState = parentCand?.executionState ?: ExecutionState.IDLE,
        model = parentCand?.model,
        totalTokens = parentCand?.totalTokens,
        deviceNameLabel = deviceLabel(family.runnerId, host?.hello?.deviceName),
        agentLabel =
            displayEngineLabel(
                prov,
                family.parentProviderSessionId,
                parentCand?.provider ?: family.parentProvider,
                effectivePlugins,
            ),
    )
}

internal fun openSubagentOrParent(
    snapshot: Snapshot,
    runnerId: String,
    targetProviderSessionId: String,
    fallbackCandidate: TreeEntry.Candidate,
    onSelectSession: (String) -> Unit,
    onOpenCandidate: ((TreeEntry.Candidate) -> Unit)?,
) {
    val existing =
        snapshot.sessions.firstOrNull {
            it.runnerId == runnerId && it.binding.providerSessionId == targetProviderSessionId
        }
    if (existing != null) {
        onSelectSession(existing.key)
    } else {
        onOpenCandidate?.invoke(fallbackCandidate)
    }
}

@Composable
internal fun rememberSubagentNavigator(
    snapshot: Snapshot,
    plugins: List<AgentPlugin>,
    runnerId: String,
    currentProviderSessionId: String,
    currentTitle: String,
    currentWorkspacePath: String,
    currentProvider: String?,
    onSelectSession: (String) -> Unit,
    onOpenCandidate: ((TreeEntry.Candidate) -> Unit)?,
): SubagentNavigator {
    val family =
        remember(snapshot, runnerId, currentProviderSessionId, currentTitle) {
            resolveSessionFamily(
                snapshot = snapshot,
                runnerId = runnerId,
                currentProviderSessionId = currentProviderSessionId,
                fallbackParentTitle = currentTitle,
                fallbackWorkspacePath = currentWorkspacePath,
                fallbackProvider = currentProvider,
            )
        }
    return remember(family, snapshot, plugins, onSelectSession, onOpenCandidate) {
        if (family == null) {
            SubagentNavigator()
        } else {
            SubagentNavigator(
                family = family,
                onOpenSubagent = { link ->
                    val cand = subagentToCandidateEntry(link, snapshot, plugins)
                    openSubagentOrParent(snapshot, link.runnerId, link.previewSessionId, cand, onSelectSession, onOpenCandidate)
                },
                onOpenParent = {
                    val fallback = parentToCandidateEntry(family, snapshot, plugins)
                    openSubagentOrParent(snapshot, family.runnerId, family.parentProviderSessionId, fallback, onSelectSession, onOpenCandidate)
                },
            )
        }
    }
}

@Composable
internal fun SubagentContextBanner(
    family: SessionSubagentFamily,
    onOpenParent: () -> Unit,
    onOpenSwitcher: (() -> Unit)?,
) {
    val active = family.activeSubagent ?: return
    val colors = MaterialTheme.colorScheme
    val parentName = sanitizeSessionTitle(family.parentTitle).ifBlank { "主会话" }
    val statusColor = if (active.isRunning) OrcaColors.accentAmber else OrcaColors.accentGreen
    Surface(
        modifier =
            Modifier
                .fillMaxWidth()
                .padding(horizontal = OrcaSpace.md, vertical = 4.dp),
        shape = RoundedCornerShape(OrcaRadius.tile),
        color = OrcaColors.accentBlue.copy(alpha = 0.08f),
        border = BorderStroke(1.dp, OrcaColors.accentBlue.copy(alpha = 0.24f)),
    ) {
        Row(
            modifier = Modifier.fillMaxWidth().padding(horizontal = 10.dp, vertical = 7.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            OrcaStatusDot(statusColor, 6.dp)
            Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(1.dp)) {
                Text(
                    text = "子代理 · ${active.kind}" + if (active.isRunning) " · 正在工作" else " · 只读预览",
                    style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.SemiBold),
                    color = colors.onSurface,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                Text(
                    text = "来自：$parentName",
                    style = MaterialTheme.typography.labelSmall,
                    color = colors.onSurfaceVariant,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
            if (family.subagents.size > 1 && onOpenSwitcher != null) {
                Surface(
                    onClick = onOpenSwitcher,
                    shape = RoundedCornerShape(OrcaRadius.pill),
                    color = OrcaColors.bgRaised,
                    border = BorderStroke(1.dp, OrcaColors.borderSubtle),
                ) {
                    Text(
                        text = "${family.subagents.size} 个",
                        style = MaterialTheme.typography.labelSmall,
                        color = colors.onSurfaceVariant,
                        modifier = Modifier.padding(horizontal = 8.dp, vertical = 4.dp),
                    )
                }
            }
            Surface(
                onClick = onOpenParent,
                shape = RoundedCornerShape(OrcaRadius.pill),
                color = OrcaColors.accentBlue.copy(alpha = 0.14f),
            ) {
                Text(
                    text = "返回主会话",
                    style = MaterialTheme.typography.labelSmall.copy(fontWeight = FontWeight.SemiBold),
                    color = OrcaColors.accentBlue,
                    modifier = Modifier.padding(horizontal = 9.dp, vertical = 4.dp),
                )
            }
        }
    }
}

@Composable
internal fun SwitcherParentSessionRow(
    title: String,
    subtitle: String,
    isCurrent: Boolean,
    onClick: () -> Unit,
) {
    val colors = MaterialTheme.colorScheme
    Surface(
        modifier =
            Modifier
                .fillMaxWidth()
                .padding(horizontal = OrcaSpace.md, vertical = 2.dp),
        shape = RoundedCornerShape(OrcaRadius.tile),
        color = if (isCurrent) OrcaColors.accentBlue.copy(alpha = 0.10f) else Color.Transparent,
        border = if (isCurrent) BorderStroke(1.dp, OrcaColors.accentBlue.copy(alpha = 0.30f)) else null,
    ) {
        Row(
            modifier =
                Modifier
                    .fillMaxWidth()
                    .heightIn(min = 50.dp)
                    .clickable(role = Role.Button, onClick = onClick)
                    .padding(horizontal = OrcaSpace.sm, vertical = 7.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Box(
                modifier =
                    Modifier
                        .size(28.dp)
                        .clip(RoundedCornerShape(8.dp))
                        .background(OrcaColors.accentBlue.copy(alpha = 0.14f)),
                contentAlignment = Alignment.Center,
            ) {
                Text(
                    text = "主",
                    style = MaterialTheme.typography.labelSmall.copy(fontWeight = FontWeight.Bold),
                    color = OrcaColors.accentBlue,
                )
            }
            Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(1.dp)) {
                Text(
                    text = title,
                    style = MaterialTheme.typography.bodyMedium.copy(fontWeight = FontWeight.SemiBold),
                    color = colors.onSurface,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                Text(
                    text = subtitle,
                    style = MaterialTheme.typography.labelSmall,
                    color = colors.onSurfaceVariant,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
            Surface(
                shape = RoundedCornerShape(OrcaRadius.pill),
                color = if (isCurrent) OrcaColors.accentBlue.copy(alpha = 0.14f) else OrcaColors.bgRaised,
            ) {
                Text(
                    text = if (isCurrent) "当前" else "主会话",
                    style = MaterialTheme.typography.labelSmall.copy(fontWeight = FontWeight.SemiBold),
                    color = if (isCurrent) OrcaColors.accentBlue else colors.onSurfaceVariant,
                    modifier = Modifier.padding(horizontal = 8.dp, vertical = 3.dp),
                )
            }
        }
    }
}

@Composable
internal fun SwitcherSubagentRow(
    link: SubagentLink,
    isCurrent: Boolean,
    enabled: Boolean,
    onClick: () -> Unit,
) {
    val colors = MaterialTheme.colorScheme
    val dotColor = if (link.isRunning) OrcaColors.accentAmber else OrcaColors.accentGreen
    val statusText = if (link.isRunning) "正在工作" else "已完成"
    val startIndent = (OrcaSpace.md.value + (link.depth.coerceAtMost(3) * 10)).dp
    val meta =
        listOfNotNull(
            statusText,
            link.kind.takeIf { it.isNotBlank() && it != "subagent" },
            link.subagent.model?.takeIf { it.isNotBlank() },
        ).joinToString(" · ")
    Surface(
        modifier =
            Modifier
                .fillMaxWidth()
                .padding(start = startIndent, end = OrcaSpace.md, top = 2.dp, bottom = 2.dp),
        shape = RoundedCornerShape(OrcaRadius.tile),
        color = if (isCurrent) OrcaColors.accentBlue.copy(alpha = 0.10f) else OrcaColors.bgRaised.copy(alpha = 0.45f),
        border =
            BorderStroke(
                1.dp,
                if (isCurrent) OrcaColors.accentBlue.copy(alpha = 0.34f) else OrcaColors.borderSubtle.copy(alpha = 0.7f),
            ),
    ) {
        Row(
            modifier =
                Modifier
                    .fillMaxWidth()
                    .heightIn(min = 50.dp)
                    .clickable(enabled = enabled, role = Role.Button, onClick = onClick)
                    .padding(horizontal = OrcaSpace.sm, vertical = 7.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(9.dp),
        ) {
            Box(
                modifier =
                    Modifier
                        .size(28.dp)
                        .clip(RoundedCornerShape(8.dp))
                        .background(dotColor.copy(alpha = 0.12f)),
                contentAlignment = Alignment.Center,
            ) {
                ToolCategoryIcon(category = ToolCategory.SUBAGENT, tint = dotColor, size = 15.dp)
            }
            Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Text(
                    text = link.title,
                    style = MaterialTheme.typography.bodyMedium.copy(fontWeight = FontWeight.Medium),
                    color = colors.onSurface,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    OrcaStatusDot(dotColor, 5.dp)
                    Text(
                        text = meta,
                        style = MaterialTheme.typography.labelSmall.copy(fontSize = 11.sp),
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
