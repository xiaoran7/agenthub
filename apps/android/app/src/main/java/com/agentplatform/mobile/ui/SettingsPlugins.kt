package com.agentplatform.mobile.ui

import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import com.agentplatform.mobile.AppController
import com.agentplatform.mobile.data.AgentPlugin
import com.agentplatform.mobile.data.HostDevice
import com.agentplatform.mobile.data.describeGatewayError
import com.agentplatform.mobile.performPluginAction
import com.agentplatform.mobile.reloadPluginsAsync
import com.agentplatform.mobile.data.RunnerPluginSnapshot

internal const val OFFLINE_PLUGIN_ACTION_ERROR = "当前没有在线的电脑 Runner，无法执行插件操作。"

internal data class PendingPluginInstall(
    val plugin: AgentPlugin,
    val runnerId: String,
)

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

internal fun selectablePluginHosts(hosts: List<HostDevice>): List<HostDevice> =
    hosts.filter { !it.revoked }

internal fun resolveSelectedPluginHost(
    hosts: List<HostDevice>,
    preferredRunnerId: String?,
): HostDevice? {
    val visible = selectablePluginHosts(hosts)
    if (visible.isEmpty()) return null
    val normalized = preferredRunnerId?.trim()?.takeIf { it.isNotEmpty() }
    if (normalized != null) {
        visible.firstOrNull { it.runnerId == normalized }?.let { return it }
    }
    return visible.firstOrNull { it.online } ?: visible.first()
}

internal fun resolveRunnerPlugins(
    runnerId: String?,
    pluginRunners: List<RunnerPluginSnapshot>,
    host: HostDevice?,
): List<AgentPlugin> {
    val normalized = runnerId?.trim()?.takeIf { it.isNotEmpty() } ?: return emptyList()
    val snapshot = pluginRunners.firstOrNull { it.runnerId == normalized }
    if (snapshot != null) {
        return snapshot.plugins
    }
    return host?.takeIf { it.runnerId == normalized }?.hello?.plugins.orEmpty()
}

internal fun interface PluginActionDispatcher {
    fun performPluginAction(
        runnerId: String,
        action: String,
        pluginId: String?,
        enabled: Boolean?,
        registryUrl: String?,
        onResult: (Result<List<AgentPlugin>>) -> Unit,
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
    var pendingInstall by mutableStateOf<PendingPluginInstall?>(null)
        private set
    var pendingUninstall by mutableStateOf<PendingPluginUninstall?>(null)
        private set

    var activeRunnerId: String? = null
        private set
    private var activeRunnerOnline: Boolean = true
    private var requestGeneration: Long = 0L

    fun invalidate() {
        requestGeneration += 1L
        pendingAction = null
        pendingInstall = null
        pendingUninstall = null
        error = null
    }

    fun syncRunner(runnerId: String?, online: Boolean) {
        if (runnerId != activeRunnerId) {
            activeRunnerId = runnerId
            activeRunnerOnline = online
            invalidate()
            return
        }
        val wasOnline = activeRunnerOnline
        activeRunnerOnline = online
        if (wasOnline && !online) {
            invalidate()
        } else if (!wasOnline && online) {
            error = null
            dispatcher.loadPlugins(force = true)
        }
    }

    fun requestInstall(
        plugin: AgentPlugin,
        runnerId: String?,
        runnerOnline: Boolean = true,
    ) {
        if (runnerId.isNullOrBlank() || !isRunnerOnline(runnerId, runnerOnline)) {
            pendingInstall = null
            error = OFFLINE_PLUGIN_ACTION_ERROR
            return
        }
        pendingInstall = PendingPluginInstall(plugin = plugin, runnerId = runnerId)
    }

    fun dismissInstall() {
        pendingInstall = null
    }

    fun confirmInstall(runnerOnline: Boolean = true) {
        val target = pendingInstall ?: return
        pendingInstall = null
        run(
            action = "install",
            runnerId = target.runnerId,
            plugin = target.plugin,
            runnerOnline = runnerOnline,
        )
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
        if (runnerId.isNullOrBlank() || !isRunnerOnline(runnerId, runnerOnline)) {
            pendingAction = null
            error = OFFLINE_PLUGIN_ACTION_ERROR
            return
        }
        val generation = ++requestGeneration
        pendingAction = plugin?.id ?: action
        error = null
        val onResult: (Result<List<AgentPlugin>>) -> Unit = { result ->
            if (generation == requestGeneration) {
                pendingAction = null
                result.onFailure { error = describeGatewayError(it) }
            }
        }
        dispatcher.performPluginAction(runnerId, action, plugin?.id, enabled, null, onResult)
    }

    private fun isRunnerOnline(runnerId: String?, runnerOnline: Boolean): Boolean {
        if (!runnerOnline) return false
        return activeRunnerId == null || (runnerId == activeRunnerId && activeRunnerOnline)
    }
}

@Composable
internal fun rememberWorkstationPluginActions(
    controller: AppController,
    runnerId: String?,
): SettingsPluginActions {
    val normalized = runnerId?.trim()?.takeIf { it.isNotEmpty() }
    val actions =
        remember(controller, normalized) {
            SettingsPluginActions(controller).apply {
                syncRunner(normalized, online = true)
            }
        }
    DisposableEffect(actions) {
        onDispose { actions.invalidate() }
    }
    return actions
}
