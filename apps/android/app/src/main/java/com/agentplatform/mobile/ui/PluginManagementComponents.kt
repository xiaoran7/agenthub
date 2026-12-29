package com.agentplatform.mobile.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.dp
import com.agentplatform.mobile.data.AgentPlugin

internal enum class PluginStatusTone {
    MUTED,
    INFO,
    WARNING,
    POSITIVE,
}

internal data class PluginRowPresentation(
    val statusText: String,
    val statusTone: PluginStatusTone,
    val meta: String,
)

internal fun resolvePluginRowPresentation(plugin: AgentPlugin): PluginRowPresentation {
    val (statusText, statusTone) =
        when {
            !plugin.installed -> "未安装" to PluginStatusTone.MUTED
            !plugin.enabled -> "已停用" to PluginStatusTone.MUTED
            plugin.runtimeStatus == "downloading" -> "正在下载" to PluginStatusTone.INFO
            plugin.runtimeStatus == "error" || !plugin.error.isNullOrBlank() -> "异常" to PluginStatusTone.WARNING
            !plugin.available -> "缺少底层 CLI" to PluginStatusTone.WARNING
            else -> "已启用" to PluginStatusTone.POSITIVE
        }
    val meta = plugin.error?.takeIf { it.isNotBlank() } ?: "v${plugin.installedVersion ?: plugin.version}"
    return PluginRowPresentation(
        statusText = statusText,
        statusTone = statusTone,
        meta = meta,
    )
}

@Composable
internal fun PluginStatusTone.toColor(): Color =
    when (this) {
        PluginStatusTone.MUTED -> OrcaColors.textMuted
        PluginStatusTone.INFO -> OrcaColors.accentBlue
        PluginStatusTone.WARNING -> OrcaColors.accentAmber
        PluginStatusTone.POSITIVE -> OrcaColors.accentGreen
    }

internal fun dispatchPluginCatalogRefresh(
    actions: SettingsPluginActions,
    runnerId: String?,
    gate: PluginHostGateState,
) {
    actions.run(
        action = "refresh_catalog",
        runnerId = runnerId,
        runnerOnline = gate.canRefreshCatalog,
    )
}

internal fun dispatchPluginUninstallRequest(
    actions: SettingsPluginActions,
    plugin: AgentPlugin,
    runnerId: String?,
    gate: PluginHostGateState,
) {
    actions.requestUninstall(
        plugin = plugin,
        runnerId = runnerId,
        runnerOnline = gate.canMutatePlugins,
    )
}

internal fun confirmPluginUninstallWithGate(
    actions: SettingsPluginActions,
    gate: PluginHostGateState,
    activeRunnerId: String?,
    target: PendingPluginUninstall,
) {
    actions.confirmUninstall(
        runnerOnline = gate.canMutatePlugins && target.runnerId == activeRunnerId,
    )
}

@Composable
internal fun PluginCatalogRefreshRow(
    idleLabel: String,
    runnerId: String?,
    gate: PluginHostGateState,
    actions: SettingsPluginActions,
) {
    val refreshColor =
        if (gate.canRefreshCatalog) OrcaColors.accentBlue
        else MaterialTheme.colorScheme.onSurfaceVariant
    OrcaRow(
        title =
            if (actions.pendingAction == "refresh_catalog") "正在刷新插件目录…"
            else idleLabel,
        titleColor = refreshColor,
        leading = { OrcaRefreshIcon(refreshColor, 18.dp) },
        enabled = actions.pendingAction == null && gate.canRefreshCatalog,
        onClick = { dispatchPluginCatalogRefresh(actions, runnerId, gate) },
    )
}

@Composable
internal fun PluginManagementRow(
    plugin: AgentPlugin,
    runnerId: String?,
    gate: PluginHostGateState,
    actions: SettingsPluginActions,
) {
    val pendingAction = actions.pendingAction
    val updating = pendingAction == plugin.id
    val rowGate = evaluatePluginRowGate(gate, plugin)
    val presentation = resolvePluginRowPresentation(plugin)

    OrcaRow(
        title = plugin.label,
        subtitle = plugin.description,
        meta = presentation.meta,
        statusColor = presentation.statusTone.toColor(),
        statusText = presentation.statusText,
    )

    Row(
        modifier = Modifier.fillMaxWidth().padding(horizontal = OrcaSpace.rowH, vertical = 4.dp),
        horizontalArrangement = Arrangement.spacedBy(OrcaSpace.xs, Alignment.End),
    ) {
        if (!plugin.installed) {
            OrcaTextAction(
                label = if (updating) "处理中…" else "安装",
                enabled = pendingAction == null && rowGate.canInstall,
            ) {
                actions.run(
                    action = "install",
                    runnerId = runnerId,
                    plugin = plugin,
                    runnerOnline = gate.canMutatePlugins,
                )
            }
        } else {
            OrcaTextAction(
                label = if (updating) "处理中…" else if (plugin.enabled) "停用" else "启用",
                enabled = pendingAction == null && rowGate.canToggle,
            ) {
                actions.run(
                    action = "toggle",
                    runnerId = runnerId,
                    plugin = plugin,
                    enabled = !plugin.enabled,
                    runnerOnline = gate.canMutatePlugins,
                )
            }
            OrcaTextAction(
                label = "卸载",
                enabled = pendingAction == null && rowGate.canUninstall,
                color = MaterialTheme.colorScheme.error,
            ) {
                dispatchPluginUninstallRequest(actions, plugin, runnerId, gate)
            }
        }
    }
}

@Composable
internal fun PluginUninstallConfirmHost(
    actions: SettingsPluginActions,
    gate: PluginHostGateState,
    activeRunnerId: String?,
) {
    actions.pendingUninstall?.let { target ->
        UninstallPluginConfirmSheet(
            pluginLabel = target.plugin.label,
            onConfirm = { confirmPluginUninstallWithGate(actions, gate, activeRunnerId, target) },
            onDismiss = { actions.dismissUninstall() },
        )
    }
}
