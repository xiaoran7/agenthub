package com.agentplatform.mobile

import com.agentplatform.mobile.data.AgentPlugin
import com.agentplatform.mobile.data.GatewayException
import com.agentplatform.mobile.data.RunnerPluginSnapshot
import com.agentplatform.mobile.data.RemoteDirListing
import com.agentplatform.mobile.data.RemoteMkdirResult
import com.agentplatform.mobile.data.RemoteSelectWorkspaceResult
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/** Remote filesystem browsing and directory authorization helpers on [AppController]. */
suspend fun AppController.listRemoteDirs(
    runnerId: String,
    path: String? = null,
    prefix: String? = null,
): Result<RemoteDirListing> =
    withContext(Dispatchers.Main.immediate) {
        val gw = gateway ?: return@withContext Result.failure(GatewayException(0, "not_configured"))
        try {
            Result.success(withContext(Dispatchers.IO) { gw.listRemoteDirs(runnerId, path, prefix) })
        } catch (cancel: CancellationException) {
            throw cancel
        } catch (err: Throwable) {
            Result.failure(err)
        }
    }

suspend fun AppController.mkdirRemoteDir(
    runnerId: String,
    path: String,
    name: String,
): Result<RemoteMkdirResult> =
    withContext(Dispatchers.Main.immediate) {
        val gw = gateway ?: return@withContext Result.failure(GatewayException(0, "not_configured"))
        try {
            Result.success(withContext(Dispatchers.IO) { gw.mkdirRemoteDir(runnerId, path, name) })
        } catch (cancel: CancellationException) {
            throw cancel
        } catch (err: Throwable) {
            Result.failure(err)
        }
    }

suspend fun AppController.selectRemoteDir(
    runnerId: String,
    path: String,
): Result<RemoteSelectWorkspaceResult> =
    withContext(Dispatchers.Main.immediate) {
        val gw = gateway ?: return@withContext Result.failure(GatewayException(0, "not_configured"))
        val epoch = currentSessionEpoch()
        val result =
            try {
                Result.success(withContext(Dispatchers.IO) { gw.selectRemoteDir(runnerId, path) })
            } catch (cancel: CancellationException) {
                throw cancel
            } catch (err: Throwable) {
                Result.failure(err)
            }
        result.onSuccess { selected ->
            if (selected.ok && selected.workspaceId.isNotBlank() && epoch == currentSessionEpoch()) {
                val host = state.snapshot.host(runnerId)
                val hello = host?.hello
                if (host != null && hello != null) {
                    val nextWorkspaces =
                        listOf(selected.workspaceId) +
                            hello.workspaces.filterNot { it == selected.workspaceId }
                    val nextLabels =
                        if (selected.label.isNotBlank()) {
                            hello.workspaceLabels + (selected.workspaceId to selected.label)
                        } else {
                            hello.workspaceLabels
                        }
                    updateHostDevice(
                        host.copy(
                            hello = hello.copy(
                                workspaces = nextWorkspaces,
                                workspaceLabels = nextLabels,
                            ),
                        ),
                    )
                }
                refreshRunnerHelloAsync(runnerId, force = true)
            }
        }
        result
    }

internal fun mergeRunnerPluginActionState(
    current: AppUiState,
    runnerId: String,
    list: List<AgentPlugin>,
): Pair<List<RunnerPluginSnapshot>, List<AgentPlugin>> {
    val nextRunners =
        if (current.pluginRunners.any { it.runnerId == runnerId }) {
            current.pluginRunners.map { snap ->
                if (snap.runnerId == runnerId) snap.copy(plugins = list) else snap
            }
        } else {
            current.pluginRunners +
                RunnerPluginSnapshot(
                    runnerId = runnerId,
                    deviceName = current.snapshot.host(runnerId)?.hello?.deviceName,
                    online = current.snapshot.host(runnerId)?.online ?: true,
                    registryUrl = null,
                    updatedAt = null,
                    plugins = list,
                )
        }
    val byId = linkedMapOf<String, AgentPlugin>()
    for (r in nextRunners) {
        for (p in r.plugins) {
            val prev = byId[p.id]
            if (prev == null || (!prev.installed && p.installed) || (!prev.enabled && p.enabled)) {
                byId[p.id] = p
            }
        }
    }
    return nextRunners to byId.values.toList()
}

internal fun mergeToggledPluginList(
    currentPlugins: List<AgentPlugin>,
    pluginId: String,
    enabled: Boolean,
    plugin: AgentPlugin?,
): List<AgentPlugin> =
    if (plugin != null) {
        if (currentPlugins.any { it.id == plugin.id }) {
            currentPlugins.map { if (it.id == plugin.id) plugin else it }
        } else {
            currentPlugins + plugin
        }
    } else {
        currentPlugins.map { if (it.id == pluginId) it.copy(enabled = enabled) else it }
    }

internal fun syncToggledPluginRunners(
    runners: List<RunnerPluginSnapshot>,
    pluginId: String,
    enabled: Boolean,
    updatedList: List<AgentPlugin>,
): List<RunnerPluginSnapshot> {
    val updatedById = updatedList.associateBy { it.id }
    return runners.map { snap ->
        snap.copy(
            plugins =
                snap.plugins.map { existing ->
                    updatedById[existing.id]
                        ?: if (existing.id == pluginId) existing.copy(enabled = enabled) else existing
                },
        )
    }
}
