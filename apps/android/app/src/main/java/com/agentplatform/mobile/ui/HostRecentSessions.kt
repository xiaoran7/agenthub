package com.agentplatform.mobile.ui

import com.agentplatform.mobile.data.AgentPlugin
import com.agentplatform.mobile.data.DiscoveryCandidate
import com.agentplatform.mobile.data.EngineKind
import com.agentplatform.mobile.data.ExecutionState
import com.agentplatform.mobile.data.HostDevice
import com.agentplatform.mobile.data.RemoteSessionRow
import com.agentplatform.mobile.data.displayEngineLabel
import com.agentplatform.mobile.data.engineOfSession

internal enum class HostPreviewTone {
    WAITING,
    RUNNING,
    CONNECTED,
    ERROR,
    RESUMABLE,
    READ_ONLY,
    OFFLINE,
}

internal data class HostSessionPreview(
    val key: String,
    val hubSessionId: String?,
    val providerSessionId: String,
    val workspaceId: String,
    val title: String,
    val provider: EngineKind,
    val agentLabel: String,
    val statusLabel: String,
    val tone: HostPreviewTone,
    val subtitle: String,
    val lastActivityAtMs: Long,
    val resumable: Boolean,
    val candidateEntry: TreeEntry.Candidate?,
)

internal data class HostSessionsSummary(
    val previews: List<HostSessionPreview>,
    val liveCount: Int,
    val connectedCount: Int,
    val totalCount: Int,
)

internal fun formatRelativeActivity(timestampMs: Long?, nowMs: Long = System.currentTimeMillis()): String {
    val stamp = timestampMs?.takeIf { it > 0L } ?: return ""
    val diffMs = (nowMs - stamp).coerceAtLeast(0L)
    val mins = diffMs / 60_000L
    val hours = diffMs / 3_600_000L
    val days = diffMs / 86_400_000L
    return when {
        mins < 1L -> "刚刚"
        mins < 60L -> "${mins} 分钟前"
        hours < 24L -> "${hours} 小时前"
        days < 30L -> "${days} 天前"
        else -> "${days / 30L} 个月前"
    }
}

/**
 * Merges active bindings and discovered candidates for one [host], ranks them by
 * live urgency and recency (never raw UUID order), and eliminates `未知` status.
 */
internal fun buildHostSessionPreviews(
    host: HostDevice,
    sessions: List<RemoteSessionRow>,
    plugins: List<AgentPlugin>,
    limit: Int = 5,
    nowMs: Long = System.currentTimeMillis(),
): HostSessionsSummary {
    val devName = deviceLabel(host.runnerId, host.hello?.deviceName)
    val discoveryByProviderId =
        host.hello?.candidates.orEmpty().associateBy { it.providerSessionId }
    val seenProviderIds = HashSet<String>()
    val ranked = ArrayList<Pair<Int, HostSessionPreview>>()

    var liveCount = 0
    var connectedCount = 0

    for (session in sessions) {
        if (session.runnerId != host.runnerId) continue
        val binding = session.binding
        if (binding.providerSessionId.isNotBlank()) {
            seenProviderIds.add(binding.providerSessionId)
        }
        val discovered = discoveryByProviderId[binding.providerSessionId]
        val connected = host.online && session.online && binding.controlConnected
        val state = binding.executionState
        if (connected) {
            connectedCount += 1
            if (state.waiting || state.busy) liveCount += 1
        }
        val reported = session.provider ?: discovered?.provider
        val engine = engineOfSession(binding.providerSessionId, reported, plugins)
        val agentLabel = displayEngineLabel(engine, binding.providerSessionId, reported, plugins)
        val wsLabel = workspaceLabel(binding.workspacePath)
        val title =
            sanitizeSessionTitle(binding.title)
                .ifBlank { sanitizeSessionTitle(discovered?.title) }
                .ifBlank { wsLabel }
                .ifBlank { "新会话" }
        val lastMs = discovered?.lastActivityAtMs ?: 0L
        val relative = formatRelativeActivity(lastMs, nowMs)
        val resumable = discovered?.resumable ?: true

        val (priority, statusLabel, tone) =
            when {
                !host.online -> Triple(1, "设备离线", HostPreviewTone.OFFLINE)
                connected && state.waiting -> Triple(5, state.label, HostPreviewTone.WAITING)
                connected && state.busy -> Triple(4, state.label, HostPreviewTone.RUNNING)
                connected && state == ExecutionState.ERROR -> Triple(4, state.label, HostPreviewTone.ERROR)
                connected ->
                    Triple(
                        3,
                        if (state == ExecutionState.UNKNOWN) "已连接" else state.label,
                        HostPreviewTone.CONNECTED,
                    )
                resumable -> Triple(2, "可接管", HostPreviewTone.RESUMABLE)
                else -> Triple(1, "只读", HostPreviewTone.READ_ONLY)
            }
        val subtitle =
            listOfNotNull(
                wsLabel.takeIf { it.isNotBlank() && it != title },
                agentLabel.takeIf { it.isNotBlank() },
                relative.takeIf { it.isNotBlank() },
            ).joinToString(" · ").ifBlank { wsLabel.ifBlank { agentLabel } }

        ranked +=
            priority to
                HostSessionPreview(
                    key = "active:${host.runnerId}/${binding.hubSessionId}",
                    hubSessionId = binding.hubSessionId,
                    providerSessionId = binding.providerSessionId,
                    workspaceId = binding.workspacePath,
                    title = title,
                    provider = engine,
                    agentLabel = agentLabel,
                    statusLabel = statusLabel,
                    tone = tone,
                    subtitle = subtitle,
                    lastActivityAtMs = lastMs,
                    resumable = resumable,
                    candidateEntry = null,
                )
    }

    for (candidate: DiscoveryCandidate in host.hello?.candidates.orEmpty()) {
        if (!seenProviderIds.add(candidate.providerSessionId)) continue
        val engine = engineOfSession(candidate.providerSessionId, candidate.provider, plugins)
        val agentLabel = displayEngineLabel(engine, candidate.providerSessionId, candidate.provider, plugins)
        val wsLabel = workspaceLabel(candidate.workspacePath)
        val title = sanitizeSessionTitle(candidate.title).ifBlank { wsLabel }.ifBlank { "历史会话" }
        val lastMs = candidate.lastActivityAtMs ?: 0L
        val relative = formatRelativeActivity(lastMs, nowMs)
        val (priority, statusLabel, tone) =
            when {
                !host.online -> Triple(0, "离线", HostPreviewTone.OFFLINE)
                candidate.resumable -> Triple(2, "可接管", HostPreviewTone.RESUMABLE)
                else -> Triple(1, "只读", HostPreviewTone.READ_ONLY)
            }
        val subtitle =
            listOfNotNull(
                wsLabel.takeIf { it.isNotBlank() && it != title },
                agentLabel.takeIf { it.isNotBlank() },
                relative.takeIf { it.isNotBlank() },
            ).joinToString(" · ").ifBlank { wsLabel.ifBlank { agentLabel } }

        val treeCandidate =
            TreeEntry.Candidate(
                key = "candidate:${host.runnerId}/${candidate.providerSessionId}",
                runnerId = host.runnerId,
                providerSessionId = candidate.providerSessionId,
                workspaceId = candidate.workspacePath,
                provider = engine,
                title = title,
                lastActivityAtMs = candidate.lastActivityAtMs,
                resumable = candidate.resumable,
                model = candidate.model,
                totalTokens = candidate.totalTokens,
                deviceNameLabel = devName,
                agentLabel = agentLabel,
            )

        ranked +=
            priority to
                HostSessionPreview(
                    key = treeCandidate.key,
                    hubSessionId = null,
                    providerSessionId = candidate.providerSessionId,
                    workspaceId = candidate.workspacePath,
                    title = title,
                    provider = engine,
                    agentLabel = agentLabel,
                    statusLabel = statusLabel,
                    tone = tone,
                    subtitle = subtitle,
                    lastActivityAtMs = lastMs,
                    resumable = candidate.resumable,
                    candidateEntry = treeCandidate,
                )
    }

    val sorted =
        ranked
            .sortedWith(
                compareByDescending<Pair<Int, HostSessionPreview>> { it.first }
                    .thenByDescending { it.second.lastActivityAtMs }
                    .thenBy { it.second.title.lowercase() },
            )
            .map { it.second }

    return HostSessionsSummary(
        previews = sorted.take(limit),
        liveCount = liveCount,
        connectedCount = connectedCount,
        totalCount = sorted.size,
    )
}
