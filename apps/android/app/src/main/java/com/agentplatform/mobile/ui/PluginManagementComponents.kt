package com.agentplatform.mobile.ui

import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color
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
    val meta = plugin.error?.takeIf { it.isNotBlank() }
        ?: "${pluginCategoryLabel(plugin.category)} · v${plugin.installedVersion ?: plugin.version}"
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
internal fun PluginActionConfirmHost(
    actions: SettingsPluginActions,
    gate: PluginHostGateState,
    activeRunnerId: String?,
) {
    actions.pendingInstall?.let { target ->
        InstallPluginConfirmSheet(
            pluginLabel = target.plugin.label,
            onConfirm = { actions.confirmInstall(runnerOnline = gate.canMutatePlugins && target.runnerId == activeRunnerId) },
            onDismiss = { actions.dismissInstall() },
        )
    }
    actions.pendingUninstall?.let { target ->
        UninstallPluginConfirmSheet(
            pluginLabel = target.plugin.label,
            onConfirm = { confirmPluginUninstallWithGate(actions, gate, activeRunnerId, target) },
            onDismiss = { actions.dismissUninstall() },
        )
    }
}
