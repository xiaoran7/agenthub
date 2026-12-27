package com.agentplatform.mobile.ui

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.agentplatform.mobile.AppController
import com.agentplatform.mobile.data.AgentPlugin
import com.agentplatform.mobile.data.HostDevice
import com.agentplatform.mobile.data.describeGatewayError
import com.agentplatform.mobile.performPluginAction
import com.agentplatform.mobile.reloadPluginsAsync
import com.agentplatform.mobile.togglePlugin

internal const val OFFLINE_PLUGIN_ACTION_ERROR = "当前没有在线的电脑 Runner，无法执行插件操作。"

internal data class PendingPluginUninstall(
    val plugin: AgentPlugin,
    val runnerId: String,
)

internal data class SettingsPluginRunnerState(
    val onlineRunnerIds: Set<String>,
    val onlineRunnerId: String?,
    val activeRunnerId: String?,
    val activeRunnerOnline: Boolean,
) {
    fun resolveRunnerId(plugin: AgentPlugin): String? = plugin.runnerId ?: onlineRunnerId

    fun isRunnerOnline(runnerId: String?): Boolean = runnerId != null && runnerId in onlineRunnerIds
}

internal fun resolveSettingsPluginRunnerState(hosts: List<HostDevice>): SettingsPluginRunnerState {
    val visibleHosts = hosts.filterNot { it.revoked }
    val onlineRunnerIds = visibleHosts.filter { it.online }.mapTo(linkedSetOf()) { it.runnerId }
    val onlineRunnerId = visibleHosts.firstOrNull { it.online }?.runnerId
    val activeRunnerId = onlineRunnerId ?: visibleHosts.firstOrNull()?.runnerId
    return SettingsPluginRunnerState(
        onlineRunnerIds = onlineRunnerIds,
        onlineRunnerId = onlineRunnerId,
        activeRunnerId = activeRunnerId,
        activeRunnerOnline = activeRunnerId != null && activeRunnerId in onlineRunnerIds,
    )
}

internal interface PluginActionDispatcher {
    fun performPluginAction(
        runnerId: String,
        action: String,
        pluginId: String? = null,
        enabled: Boolean? = null,
        registryUrl: String? = null,
        onResult: (Result<List<AgentPlugin>>) -> Unit = {},
    )

    fun togglePlugin(
        pluginId: String,
        enabled: Boolean,
        onResult: (Result<List<AgentPlugin>>) -> Unit = {},
    )

    fun loadPlugins(force: Boolean = false) {}
}

private class AppControllerPluginActionDispatcher(
    private val controller: AppController,
) : PluginActionDispatcher {
    override fun performPluginAction(
        runnerId: String,
        action: String,
        pluginId: String?,
        enabled: Boolean?,
        registryUrl: String?,
        onResult: (Result<List<AgentPlugin>>) -> Unit,
    ) {
        controller.performPluginAction(
            runnerId = runnerId,
            action = action,
            pluginId = pluginId,
            enabled = enabled,
            registryUrl = registryUrl,
            onResult = onResult,
        )
    }

    override fun togglePlugin(
        pluginId: String,
        enabled: Boolean,
        onResult: (Result<List<AgentPlugin>>) -> Unit,
    ) {
        controller.togglePlugin(pluginId, enabled, onResult)
    }

    override fun loadPlugins(force: Boolean) {
        controller.reloadPluginsAsync(force = force)
    }
}

internal class SettingsPluginActions(
    private val dispatcher: PluginActionDispatcher,
) {
    constructor(controller: AppController) : this(AppControllerPluginActionDispatcher(controller))

    var pendingAction by mutableStateOf<String?>(null)
        private set
    var error by mutableStateOf<String?>(null)
        private set
    var pendingUninstall by mutableStateOf<PendingPluginUninstall?>(null)
        private set

    private var activeRunnerId: String? = null
    private var activeRunnerOnline: Boolean = true
    private var requestGeneration: Long = 0L

    fun syncRunner(runnerId: String?, online: Boolean) {
        if (runnerId != activeRunnerId) {
            activeRunnerId = runnerId
            activeRunnerOnline = online
            requestGeneration += 1L
            pendingAction = null
            error = null
            pendingUninstall = null
            return
        }
        val wasOnline = activeRunnerOnline
        activeRunnerOnline = online
        if (wasOnline && !online) {
            pendingUninstall = null
        } else if (!wasOnline && online) {
            error = null
            dispatcher.loadPlugins(force = true)
        }
    }

    fun requestUninstall(
        plugin: AgentPlugin,
        runnerId: String?,
        runnerOnline: Boolean = true,
    ) {
        if (runnerId.isNullOrBlank() || !isRunnerOnline(runnerId, runnerOnline)) {
            pendingUninstall = null
            error = OFFLINE_PLUGIN_ACTION_ERROR
            return
        }
        pendingUninstall = PendingPluginUninstall(plugin = plugin, runnerId = runnerId)
    }

    fun dismissUninstall() {
        pendingUninstall = null
    }

    fun confirmUninstall(runnerOnline: Boolean = true) {
        val target = pendingUninstall ?: return
        pendingUninstall = null
        run(
            action = "uninstall",
            runnerId = target.runnerId,
            plugin = target.plugin,
            runnerOnline = runnerOnline,
        )
    }

    fun clearError() {
        error = null
    }

    fun run(
        action: String,
        runnerId: String?,
        plugin: AgentPlugin? = null,
        enabled: Boolean? = null,
        runnerOnline: Boolean = true,
    ) {
        if (!isRunnerOnline(runnerId, runnerOnline)) {
            pendingAction = null
            error = OFFLINE_PLUGIN_ACTION_ERROR
            return
        }
        val generation = ++requestGeneration
        val scopedRunnerId = runnerId
        pendingAction = plugin?.id ?: action
        error = null
        val onResult: (Result<List<AgentPlugin>>) -> Unit = { result ->
            if (generation == requestGeneration && (activeRunnerId == null || scopedRunnerId == null || scopedRunnerId == activeRunnerId)) {
                pendingAction = null
                result.onFailure { error = describeGatewayError(it) }
            }
        }
        if (runnerId != null) {
            dispatcher.performPluginAction(
                runnerId = runnerId,
                action = action,
                pluginId = plugin?.id,
                enabled = enabled,
                onResult = onResult,
            )
        } else if (plugin != null && enabled != null) {
            dispatcher.togglePlugin(plugin.id, enabled, onResult)
        } else {
            pendingAction = null
            error = OFFLINE_PLUGIN_ACTION_ERROR
        }
    }

    private fun isRunnerOnline(runnerId: String?, runnerOnline: Boolean): Boolean {
        if (!runnerOnline) return false
        if (activeRunnerId != null && (runnerId == null || runnerId == activeRunnerId)) {
            return activeRunnerOnline
        }
        return true
    }
}
