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
import com.agentplatform.mobile.data.RunnerPluginSnapshot
import com.agentplatform.mobile.data.describeGatewayError
import com.agentplatform.mobile.performPluginAction

internal typealias PluginActionExecutor = (
    runnerId: String,
    action: String,
    pluginId: String?,
    enabled: Boolean?,
    onResult: (Result<List<AgentPlugin>>) -> Unit,
) -> Unit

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

internal class SettingsPluginActions(
    private val executeAction: PluginActionExecutor,
) {
    constructor(controller: AppController) : this(
        executeAction = { runnerId, action, pluginId, enabled, onResult ->
            controller.performPluginAction(
                runnerId = runnerId,
                action = action,
                pluginId = pluginId,
                enabled = enabled,
                onResult = onResult,
            )
        },
    )

    var activeRunnerId by mutableStateOf<String?>(null)
        private set
    var pendingAction by mutableStateOf<String?>(null)
        private set
    var error by mutableStateOf<String?>(null)
        private set
    var pendingUninstall by mutableStateOf<AgentPlugin?>(null)
        private set

    private var generation: Long = 0L

    fun bindRunner(runnerId: String?) {
        val normalized = runnerId?.trim()?.takeIf { it.isNotEmpty() }
        if (activeRunnerId == normalized) return
        generation += 1L
        activeRunnerId = normalized
        pendingAction = null
        error = null
        pendingUninstall = null
    }

    fun invalidate() {
        generation += 1L
        pendingAction = null
        error = null
        pendingUninstall = null
    }

    fun requestUninstall(
        plugin: AgentPlugin,
        runnerId: String?,
        online: Boolean,
    ) {
        val normalized = runnerId?.trim()?.takeIf { it.isNotEmpty() } ?: return
        if (normalized != activeRunnerId || !online || pendingAction != null) return
        pendingUninstall = plugin
    }

    fun dismissUninstall() {
        pendingUninstall = null
    }

    fun confirmUninstall(online: Boolean) {
        val targetPlugin = pendingUninstall ?: return
        val targetRunner = activeRunnerId
        pendingUninstall = null
        run(
            action = "uninstall",
            runnerId = targetRunner,
            plugin = targetPlugin,
            online = online,
        )
    }

    fun run(
        action: String,
        runnerId: String?,
        plugin: AgentPlugin? = null,
        enabled: Boolean? = null,
        online: Boolean = true,
    ) {
        val normalizedRunner = runnerId?.trim()?.takeIf { it.isNotEmpty() }
        if (normalizedRunner == null) {
            pendingAction = null
            error = "请先选择一台电脑后再执行插件操作。"
            return
        }
        if (normalizedRunner != activeRunnerId) {
            bindRunner(normalizedRunner)
        }
        if (!online) {
            pendingAction = null
            error = "当前电脑离线，无法执行插件操作。"
            return
        }
        val requestGen = generation + 1L
        generation = requestGen
        pendingAction = plugin?.id ?: action
        error = null
        executeAction(normalizedRunner, action, plugin?.id, enabled) { result ->
            if (generation != requestGen || activeRunnerId != normalizedRunner) {
                return@executeAction
            }
            pendingAction = null
            result.onFailure { error = describeGatewayError(it) }
        }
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
                bindRunner(normalized)
            }
        }
    DisposableEffect(actions) {
        onDispose { actions.invalidate() }
    }
    return actions
}

