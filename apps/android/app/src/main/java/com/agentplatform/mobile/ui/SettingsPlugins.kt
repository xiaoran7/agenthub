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

internal const val OFFICIAL_PLUGIN_REGISTRY_URL =
    "https://raw.githubusercontent.com/xiaoran7/agenthub-plugins/main/registry.json"

internal enum class PluginCategoryFilter(val label: String) {
    ALL("全部"),
    AGENT("智能体"),
    GATEWAY("网关"),
    TOOL("工具"),
}

internal data class PluginCatalogSections(
    val installed: List<AgentPlugin>,
    val available: List<AgentPlugin>,
)

internal data class PluginActionReceipt(
    val message: String,
    val pluginId: String? = null,
    val action: String,
)

internal data class PluginTopErrorBanner(
    val message: String,
    val pluginId: String?,
)

internal fun resolvePluginTopErrorBanner(
    actions: SettingsPluginActions,
    visiblePlugins: List<AgentPlugin>,
): PluginTopErrorBanner? {
    val message = actions.error ?: return null
    if (actions.lastErrorAction == "set_registry") return null
    val errorPluginId = actions.lastErrorPluginId
    if (errorPluginId != null && visiblePlugins.any { it.id == errorPluginId }) {
        return null
    }
    return PluginTopErrorBanner(message = message, pluginId = errorPluginId)
}

internal fun normalizePluginCategory(category: String?): PluginCategoryFilter =
    when (category?.trim()?.lowercase()) {
        "gateway" -> PluginCategoryFilter.GATEWAY
        "tool" -> PluginCategoryFilter.TOOL
        else -> PluginCategoryFilter.AGENT
    }

internal fun pluginCategoryLabel(category: String?): String =
    normalizePluginCategory(category).label

internal fun countPluginsByCategory(plugins: List<AgentPlugin>): Map<PluginCategoryFilter, Int> {
    var agent = 0
    var gateway = 0
    var tool = 0
    for (plugin in plugins) {
        when (normalizePluginCategory(plugin.category)) {
            PluginCategoryFilter.GATEWAY -> gateway += 1
            PluginCategoryFilter.TOOL -> tool += 1
            else -> agent += 1
        }
    }
    return mapOf(
        PluginCategoryFilter.ALL to plugins.size,
        PluginCategoryFilter.AGENT to agent,
        PluginCategoryFilter.GATEWAY to gateway,
        PluginCategoryFilter.TOOL to tool,
    )
}

internal fun filterPlugins(
    plugins: List<AgentPlugin>,
    query: String,
    category: PluginCategoryFilter,
): List<AgentPlugin> {
    val needle = query.trim().lowercase()
    return plugins.filter { plugin ->
        val normalizedCategory = normalizePluginCategory(plugin.category)
        if (category != PluginCategoryFilter.ALL && normalizedCategory != category) {
            return@filter false
        }
        if (needle.isEmpty()) return@filter true
        val haystack =
            buildString {
                append(plugin.label)
                append(' ')
                append(plugin.name)
                append(' ')
                plugin.displayName?.let { append(it).append(' ') }
                append(plugin.id)
                append(' ')
                append(plugin.description)
                append(' ')
                append(plugin.category)
                append(' ')
                append(normalizedCategory.label)
                for (alias in plugin.aliases) {
                    append(' ')
                    append(alias)
                }
            }.lowercase()
        needle in haystack
    }
}

internal fun partitionPlugins(plugins: List<AgentPlugin>): PluginCatalogSections {
    val installed = ArrayList<AgentPlugin>()
    val available = ArrayList<AgentPlugin>()
    for (plugin in plugins) {
        if (plugin.installed) installed.add(plugin) else available.add(plugin)
    }
    return PluginCatalogSections(installed = installed, available = available)
}

internal fun buildPluginActionSuccessMessage(
    action: String,
    plugin: AgentPlugin?,
    enabled: Boolean?,
    registryUrl: String?,
): String {
    val targetLabel = plugin?.label?.takeIf { it.isNotBlank() } ?: plugin?.id
    return when (action) {
        "install" -> if (targetLabel != null) "已安装插件 $targetLabel。" else "插件安装完成。"
        "toggle" ->
            if (enabled == true) {
                if (targetLabel != null) "已启用插件 $targetLabel。" else "插件已启用。"
            } else {
                if (targetLabel != null) "已停用插件 $targetLabel。" else "插件已停用。"
            }
        "uninstall" -> if (targetLabel != null) "已卸载插件 $targetLabel。" else "插件已卸载。"
        "refresh_catalog" -> "插件目录已刷新。"
        "set_registry" ->
            if (!registryUrl.isNullOrBlank()) "已更新自定义插件仓库地址并刷新目录。"
            else "已恢复默认官方插件仓库地址并刷新目录。"
        else -> "插件操作已完成。"
    }
}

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
    var lastErrorPluginId by mutableStateOf<String?>(null)
        private set
    var lastErrorAction by mutableStateOf<String?>(null)
        private set
    var pluginErrors by mutableStateOf<Map<String, String>>(emptyMap())
        private set
    var receipt by mutableStateOf<PluginActionReceipt?>(null)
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
        lastErrorPluginId = null
        lastErrorAction = null
        pluginErrors = emptyMap()
        receipt = null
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
            lastErrorPluginId = null
            lastErrorAction = null
            pluginErrors = emptyMap()
            receipt = null
            dispatcher.loadPlugins(force = true)
        }
    }

    fun requestInstall(
        plugin: AgentPlugin,
        runnerId: String?,
        runnerOnline: Boolean = true,
        runnerVersion: String? = null,
    ) {
        if (runnerId.isNullOrBlank() || !isRunnerOnline(runnerId, runnerOnline)) {
            pendingInstall = null
            error = OFFLINE_PLUGIN_ACTION_ERROR
            lastErrorPluginId = plugin.id
            lastErrorAction = "install"
            pluginErrors = pluginErrors + (plugin.id to OFFLINE_PLUGIN_ACTION_ERROR)
            receipt = null
            return
        }
        val compatibility = evaluatePluginCompatibility(runnerVersion, plugin.minRunnerVersion)
        if (compatibility.status == PluginCompatibilityStatus.INCOMPATIBLE) {
            val message = compatibility.upgradeHint ?: compatibility.badgeLabel
            pendingInstall = null
            error = message
            lastErrorPluginId = plugin.id
            lastErrorAction = "install"
            pluginErrors = pluginErrors + (plugin.id to message)
            receipt = null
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
            lastErrorPluginId = plugin.id
            lastErrorAction = "uninstall"
            pluginErrors = pluginErrors + (plugin.id to OFFLINE_PLUGIN_ACTION_ERROR)
            receipt = null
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
        lastErrorPluginId = null
        lastErrorAction = null
    }

    fun clearPluginError(pluginId: String) {
        if (pluginId in pluginErrors) {
            pluginErrors = pluginErrors - pluginId
        }
        if (lastErrorPluginId == pluginId) {
            error = null
            lastErrorPluginId = null
            lastErrorAction = null
        }
    }

    fun dismissTopError(pluginId: String?) {
        if (pluginId != null) {
            clearPluginError(pluginId)
        } else {
            clearError()
        }
    }

    fun clearReceipt() {
        receipt = null
    }

    fun run(
        action: String,
        runnerId: String?,
        plugin: AgentPlugin? = null,
        enabled: Boolean? = null,
        runnerOnline: Boolean = true,
        registryUrl: String? = null,
    ) {
        if (runnerId.isNullOrBlank() || !isRunnerOnline(runnerId, runnerOnline)) {
            pendingAction = null
            error = OFFLINE_PLUGIN_ACTION_ERROR
            lastErrorPluginId = plugin?.id
            lastErrorAction = action
            if (plugin != null) {
                pluginErrors = pluginErrors + (plugin.id to OFFLINE_PLUGIN_ACTION_ERROR)
            }
            receipt = null
            return
        }
        val normalizedRegistryUrl = registryUrl?.trim()?.takeIf { it.isNotEmpty() }
        val generation = ++requestGeneration
        pendingAction = plugin?.id ?: action
        error = null
        lastErrorPluginId = null
        lastErrorAction = null
        receipt = null
        if (plugin != null && plugin.id in pluginErrors) {
            pluginErrors = pluginErrors - plugin.id
        }
        val onResult: (Result<List<AgentPlugin>>) -> Unit = { result ->
            if (generation == requestGeneration) {
                pendingAction = null
                result
                    .onSuccess {
                        if (plugin != null && plugin.id in pluginErrors) {
                            pluginErrors = pluginErrors - plugin.id
                        }
                        receipt =
                            PluginActionReceipt(
                                message =
                                    buildPluginActionSuccessMessage(
                                        action = action,
                                        plugin = plugin,
                                        enabled = enabled,
                                        registryUrl = normalizedRegistryUrl,
                                    ),
                                pluginId = plugin?.id,
                                action = action,
                            )
                    }
                    .onFailure { throwable ->
                        val message = describeGatewayError(throwable)
                        error = message
                        lastErrorPluginId = plugin?.id
                        lastErrorAction = action
                        if (plugin != null) {
                            pluginErrors = pluginErrors + (plugin.id to message)
                        }
                    }
            }
        }
        dispatcher.performPluginAction(runnerId, action, plugin?.id, enabled, normalizedRegistryUrl, onResult)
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
