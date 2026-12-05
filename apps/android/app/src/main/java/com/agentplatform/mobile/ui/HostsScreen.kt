package com.agentplatform.mobile.ui

import androidx.compose.foundation.clickable

import android.content.ClipData
import android.content.ClipDescription
import android.content.ClipboardManager
import android.os.Build
import android.os.PersistableBundle
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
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
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.agentplatform.mobile.AppController
import com.agentplatform.mobile.createBindingCode
import com.agentplatform.mobile.revokeHostDevice
import com.agentplatform.mobile.data.AgentPlugin
import com.agentplatform.mobile.data.DeviceBinding
import com.agentplatform.mobile.data.HostDevice
import com.agentplatform.mobile.data.RemoteSessionRow
import com.agentplatform.mobile.data.Snapshot
import com.agentplatform.mobile.data.describeGatewayError
import com.agentplatform.mobile.data.engineOfSession
import kotlinx.coroutines.delay

// =========================================================================
// Hosts fleet management screen: Runner status, pairing codes, & revocation
// =========================================================================

@Composable
fun HostsScreen(
    controller: AppController,
    snapshot: Snapshot,
    loading: Boolean,
    error: String?,
    onOpenSession: (String) -> Unit,
    onOpenCandidate: ((TreeEntry.Candidate) -> Unit)? = null,
    onOpenAllSessions: (() -> Unit)? = null,
    onOpenDetail: ((String) -> Unit)? = null,
    onLaunch: (String) -> Unit,
    onRefresh: () -> Unit,
    onBack: (() -> Unit)? = null,
    resumingKey: String? = null,
) {
    val context = LocalContext.current
    var binding by remember { mutableStateOf<DeviceBinding?>(null) }
    var bindingBusy by remember { mutableStateOf(false) }
    var bindingCopied by remember { mutableStateOf(false) }
    var confirmRevokeId by remember { mutableStateOf<String?>(null) }
    var revokingId by remember { mutableStateOf<String?>(null) }
    val activeHosts = remember(snapshot.hosts) { snapshot.hosts.filterNot { it.revoked }.distinctBy { it.runnerId } }
    val sessionsByRunner = remember(snapshot.sessions) { snapshot.sessions.groupBy { it.runnerId } }

    LaunchedEffect(activeHosts.map { it.runnerId to it.online }) {
        for (host in activeHosts) {
            if (host.online && host.hello?.candidates.isNullOrEmpty()) {
                controller.loadRunnerHello(host.runnerId, force = false)
            }
        }
    }

    LaunchedEffect(bindingCopied) {
        if (bindingCopied) {
            delay(2000)
            bindingCopied = false
        }
    }

    LazyColumn(
        modifier =
            Modifier
                .fillMaxSize()
                .statusBarsPadding()
                .navigationBarsPadding()
                .windowInsetsPadding(WindowInsets.displayCutout.only(WindowInsetsSides.Horizontal)),
        contentPadding = PaddingValues(bottom = OrcaSpace.xl),
    ) {
        item {
            Row(
                modifier =
                    Modifier
                        .fillMaxWidth()
                        .padding(horizontal = OrcaSpace.lg, vertical = OrcaSpace.sm),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                if (onBack != null) {
                    MobileRoundButton(
                        label = "返回",
                        onClick = onBack,
                        modifier = Modifier.padding(end = OrcaSpace.md),
                    ) {
                        OrcaBackChevron(MaterialTheme.colorScheme.onSurface)
                    }
                }
                Column(Modifier.weight(1f)) {
                    Text(
                        text = "电脑",
                        style = MaterialTheme.typography.headlineMedium,
                        color = MaterialTheme.colorScheme.onBackground,
                    )
                    if (onBack == null) {
                        Text(
                            text = "管理已绑定的电脑 Runner，发起任务或生成一次性配对码。",
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            modifier = Modifier.padding(top = OrcaSpace.xxs),
                        )
                    }
                }
                MobileHeaderPillButton(
                    label = if (bindingBusy) "生成中…" else "生成绑定码",
                    enabled = !bindingBusy,
                    modifier = Modifier.padding(start = OrcaSpace.sm),
                ) {
                    bindingBusy = true
                    controller.createBindingCode { res ->
                        bindingBusy = false
                        res
                            .onSuccess { binding = it }
                            .onFailure { controller.reportError(describeGatewayError(it)) }
                    }
                }
            }
        }

        if (binding != null) {
            item {
                OrcaCard(Modifier.padding(horizontal = OrcaSpace.lg, vertical = OrcaSpace.xs)) {
                    Column(
                        Modifier.padding(OrcaSpace.md),
                        verticalArrangement = Arrangement.spacedBy(OrcaSpace.xs),
                    ) {
                        Row(
                            Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Text(
                                text = "一次性设备绑定码（10 分钟内有效）",
                                style = OrcaType.section,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                            OrcaTextAction(if (bindingCopied) "已复制" else "复制") {
                                val code = binding?.bindingCode.orEmpty()
                                val clipboardManager = context.getSystemService(ClipboardManager::class.java)
                                val clip = ClipData.newPlainText("device-binding-code", code)
                                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                                    clip.description.extras =
                                        PersistableBundle().apply {
                                            putBoolean(ClipDescription.EXTRA_IS_SENSITIVE, true)
                                        }
                                }
                                clipboardManager?.setPrimaryClip(clip)
                                bindingCopied = true
                            }
                        }
                        Text(
                            text = binding?.bindingCode.orEmpty(),
                            style = OrcaType.code,
                            color = OrcaColors.accentBlue,
                        )
                    }
                }
            }
        }

        if (error != null) {
            item {
                OrcaInlineError(
                    message = error,
                    modifier = Modifier.padding(horizontal = OrcaSpace.lg, vertical = OrcaSpace.xs),
                )
            }
        }

        if (loading) {
            item {
                Column(
                    Modifier.padding(horizontal = OrcaSpace.lg, vertical = OrcaSpace.md),
                    verticalArrangement = Arrangement.spacedBy(OrcaSpace.sm),
                ) {
                    SkeletonRow()
                    SkeletonRow()
                }
            }
            return@LazyColumn
        }

        if (activeHosts.isEmpty()) {
            item {
                OrcaCard(Modifier.padding(horizontal = OrcaSpace.lg, vertical = OrcaSpace.md)) {
                    EmptyPanel(
                        title = "还没有已接入的电脑",
                        body = "点上方“生成绑定码”，在电脑端 AgentHub Runner 中输入配对码即可上线。",
                        icon = { OrcaMonitorIcon(MaterialTheme.colorScheme.onSurfaceVariant, 22.dp) },
                    )
                }
            }
            return@LazyColumn
        }

        items(activeHosts, key = { "host-" + it.runnerId }) { host ->
            Column(Modifier.padding(horizontal = OrcaSpace.lg, vertical = OrcaSpace.xs)) {
                HostCard(
                    host = host,
                    sessions = sessionsByRunner[host.runnerId].orEmpty(),
                    plugins = mergeHostPlugins(host.hello?.plugins, controller.state.plugins.orEmpty()),
                    resumingKey = resumingKey,
                    confirmingRevoke = confirmRevokeId == host.runnerId,
                    revoking = revokingId == host.runnerId,
                    onOpenDetail = onOpenDetail?.let { cb -> ({ cb(host.runnerId) }) },
                    onLaunch = { onLaunch(host.runnerId) },
                    onOpenSession = { hub -> onOpenSession("${host.runnerId}/$hub") },
                    onOpenCandidate = onOpenCandidate,
                    onOpenAllSessions = onOpenAllSessions,
                    onRefresh = onRefresh,
                    onRevoke = {
                        if (confirmRevokeId == host.runnerId) {
                            confirmRevokeId = null
                            revokingId = host.runnerId
                            controller.revokeHostDevice(host.runnerId) { res ->
                                revokingId = null
                                res.onFailure { controller.reportError(describeGatewayError(it)) }
                            }
                        } else {
                            confirmRevokeId = host.runnerId
                        }
                    },
                )
            }
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun HostCard(
    host: HostDevice,
    sessions: List<RemoteSessionRow>,
    plugins: List<AgentPlugin>,
    resumingKey: String?,
    confirmingRevoke: Boolean,
    revoking: Boolean,
    onOpenDetail: (() -> Unit)?,
    onLaunch: () -> Unit,
    onOpenSession: (String) -> Unit,
    onOpenCandidate: ((TreeEntry.Candidate) -> Unit)?,
    onOpenAllSessions: (() -> Unit)?,
    onRefresh: () -> Unit,
    onRevoke: () -> Unit,
) {
    val summary =
        remember(host, sessions, plugins) {
            buildHostSessionPreviews(host = host, sessions = sessions, plugins = plugins, limit = 5)
        }
    OrcaCard {
        Column {
            Row(
                modifier =
                    Modifier
                        .fillMaxWidth()
                        .then(if (onOpenDetail != null) Modifier.clickable(onClick = onOpenDetail) else Modifier)
                        .padding(horizontal = OrcaSpace.rowH, vertical = OrcaSpace.md),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(OrcaSpace.md),
            ) {
                HostStatusTile(online = host.online)
                Column(Modifier.weight(1f)) {
                    Text(
                        text = deviceLabel(host.runnerId, host.hello?.deviceName),
                        style = MaterialTheme.typography.titleMedium,
                        color = MaterialTheme.colorScheme.onSurface,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                    Text(
                        text =
                            if (host.online) {
                                buildString {
                                    append("${host.workspaces.size} 个工作区")
                                    if (summary.liveCount > 0) {
                                        append(" · ${summary.liveCount} 运行中")
                                    } else if (summary.connectedCount > 0) {
                                        append(" · ${summary.connectedCount} 已接管")
                                    }
                                    if (summary.totalCount > 0) {
                                        append(" · 共 ${summary.totalCount} 会话")
                                    }
                                }
                            } else {
                                "离线 · 等待电脑端恢复连线"
                            },
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                    Text(
                        text = host.runnerId.takeLast(12),
                        style = OrcaType.mono,
                        color = MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.65f),
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(OrcaSpace.xs),
                ) {
                    StatusPill(
                        label = if (host.online) "已连接" else "已断开",
                        color = if (host.online) OrcaColors.accentGreen else OrcaColors.textMuted,
                    )
                    if (onOpenDetail != null) {
                        OrcaChevronRight(
                            MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.65f),
                        )
                    }
                }
            }

            OrcaRowDivider()

            FlowRow(
                modifier =
                    Modifier
                        .fillMaxWidth()
                        .padding(horizontal = OrcaSpace.xs, vertical = 2.dp),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalArrangement = Arrangement.Center,
            ) {
                if (onOpenDetail != null) {
                    OrcaTextAction(
                        label = "用量与能力",
                        onClick = onOpenDetail,
                    )
                }
                OrcaTextAction(
                    label = "发起任务",
                    enabled = host.online,
                    onClick = onLaunch,
                )
                OrcaTextAction(label = "刷新", onClick = onRefresh)
                OrcaTextAction(
                    label =
                        when {
                            revoking -> "撤销中…"
                            confirmingRevoke -> "再点确认撤销"
                            else -> "撤销设备"
                        },
                    enabled = !revoking,
                    onClick = onRevoke,
                )
            }

            if (summary.previews.isNotEmpty()) {
                OrcaRowDivider()
                summary.previews.forEachIndexed { index, preview ->
                    if (index > 0) OrcaRowDivider(startInset = OrcaSpace.rowH + OrcaSize.tile + OrcaSpace.md)
                    val toneColor =
                        when (preview.tone) {
                            HostPreviewTone.WAITING -> OrcaColors.accentAmber
                            HostPreviewTone.RUNNING -> OrcaColors.accentBlue
                            HostPreviewTone.CONNECTED -> OrcaColors.accentGreen
                            HostPreviewTone.ERROR -> OrcaColors.accentRed
                            HostPreviewTone.RESUMABLE -> OrcaColors.accentBlue
                            HostPreviewTone.READ_ONLY -> OrcaColors.textMuted
                            HostPreviewTone.OFFLINE -> OrcaColors.textMuted
                        }
                    val isResumingThis =
                        preview.candidateEntry != null && resumingKey == preview.candidateEntry.key
                    val clickHandler: (() -> Unit)? =
                        when {
                            preview.hubSessionId != null -> ({ onOpenSession(preview.hubSessionId) })
                            preview.candidateEntry != null &&
                                host.online &&
                                onOpenCandidate != null &&
                                resumingKey == null ->
                                ({ onOpenCandidate(preview.candidateEntry) })
                            else -> null
                        }
                    OrcaRow(
                        title = preview.title,
                        subtitle = preview.subtitle,
                        statusColor = toneColor,
                        statusText = if (isResumingThis) "打开中…" else preview.statusLabel,
                        leading = {
                            SessionEntryTile(
                                engine = preview.provider,
                                resumable = preview.resumable,
                                reportedProvider = preview.agentLabel,
                            )
                        },
                        trailing = {
                            if (clickHandler != null) {
                                OrcaChevronRight(
                                    MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.6f),
                                )
                            }
                        },
                        onClick = clickHandler,
                    )
                }
                if (summary.totalCount > summary.previews.size && onOpenAllSessions != null) {
                    OrcaRowDivider()
                    Row(
                        modifier = Modifier.fillMaxWidth().padding(horizontal = OrcaSpace.xs, vertical = 2.dp),
                        horizontalArrangement = Arrangement.Center,
                    ) {
                        OrcaTextAction(
                            label = "查看全部 ${summary.totalCount} 个会话",
                            onClick = onOpenAllSessions,
                        )
                    }
                }
            }
        }
    }
}
