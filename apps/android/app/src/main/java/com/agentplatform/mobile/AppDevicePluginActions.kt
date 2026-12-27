package com.agentplatform.mobile

import com.agentplatform.mobile.data.AgentPlugin
import com.agentplatform.mobile.data.DeviceBinding
import com.agentplatform.mobile.data.GatewayException
import com.agentplatform.mobile.data.RunnerPluginSnapshot
import java.util.concurrent.ConcurrentHashMap
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

private val readyHelloRefreshJobs = ConcurrentHashMap<String, Job>()
private val readyHelloTriggeredAtMs = ConcurrentHashMap<String, Long>()

/**
 * Throttled `/hello` hot-refresh triggered by SSE `ready` frames so newly
 * started desktop sessions, titles, and desktop `executionState` land within
 * ~0-1.5s instead of waiting for the 30s background TTL, without storming the
 * gateway when bursts arrive while an earlier fetch is still in flight.
 */
internal fun AppController.scheduleReadyHelloRefresh(
    runnerId: String,
    minIntervalMs: Long = 1_500L,
) {
    if (runnerId.isBlank() || gateway == null) return
    val epoch = currentSessionEpoch()
    val jobKey = "${System.identityHashCode(this)}:$epoch:$runnerId"
    val now = System.currentTimeMillis()
    val lastMark = maxOf(lastHelloFetchedAtMs(runnerId), readyHelloTriggeredAtMs[jobKey] ?: 0L)
    val elapsed = now - lastMark
    if (elapsed >= minIntervalMs) {
        readyHelloTriggeredAtMs[jobKey] = now
        readyHelloRefreshJobs.remove(jobKey)?.cancel()
        invalidateRunnerHelloCache(runnerId)
        refreshRunnerHelloAsync(runnerId, force = true)
        return
    }
    if (readyHelloRefreshJobs[jobKey]?.isActive == true) return
    val waitMs = (minIntervalMs - elapsed).coerceAtLeast(100L)
    var scheduledJob: Job? = null
    scheduledJob =
        controllerScope.launch(start = CoroutineStart.LAZY) {
            try {
                delay(waitMs)
                if (epoch != currentSessionEpoch()) return@launch
                readyHelloTriggeredAtMs[jobKey] = System.currentTimeMillis()
                invalidateRunnerHelloCache(runnerId)
                loadRunnerHello(runnerId, force = true)
            } finally {
                scheduledJob?.let { readyHelloRefreshJobs.remove(jobKey, it) }
            }
        }
    readyHelloRefreshJobs[jobKey] = scheduledJob
    scheduledJob.start()
}

/** Plugin lifecycle and device binding / revocation helpers on [AppController]. */
internal suspend fun executePerformPluginAction(
    runnerId: String,
    action: String,
    pluginId: String? = null,
    enabled: Boolean? = null,
    registryUrl: String? = null,
    hasGateway: Boolean,
    currentSessionEpoch: () -> Long,
    currentState: () -> AppUiState,
    invokeGateway: suspend (
        runnerId: String,
        action: String,
        pluginId: String?,
        enabled: Boolean?,
        registryUrl: String?,
    ) -> List<AgentPlugin>,
    onPluginsUpdated: (List<AgentPlugin>, List<RunnerPluginSnapshot>) -> Unit,
    onReloadCatalog: suspend () -> Unit,
    onResult: (Result<List<AgentPlugin>>) -> Unit = {},
) {
    if (!hasGateway) {
        onResult(Result.failure(GatewayException(0, "not_configured")))
        return
    }
    val epoch = currentSessionEpoch()
    val res = runCatching { invokeGateway(runnerId, action, pluginId, enabled, registryUrl) }
    if (res.exceptionOrNull() is CancellationException || epoch != currentSessionEpoch()) {
        onResult(Result.failure(CancellationException("session_changed")))
        return
    }
    res.onSuccess { list ->
        val (nextRunners, mergedPlugins) = mergeRunnerPluginActionState(currentState(), runnerId, list)
        onPluginsUpdated(mergedPlugins, nextRunners)
        onReloadCatalog()
    }
    if (epoch != currentSessionEpoch()) {
        onResult(Result.failure(CancellationException("session_changed")))
        return
    }
    onResult(res)
}

internal suspend fun executeTogglePlugin(
    pluginId: String,
    enabled: Boolean,
    hasGateway: Boolean,
    currentSessionEpoch: () -> Long,
    currentState: () -> AppUiState,
    invokeGateway: suspend (pluginId: String, enabled: Boolean) -> AgentPlugin?,
    onPluginsUpdated: (List<AgentPlugin>, List<RunnerPluginSnapshot>) -> Unit,
    onResult: (Result<List<AgentPlugin>>) -> Unit = {},
) {
    if (!hasGateway) {
        onResult(Result.failure(GatewayException(0, "not_configured")))
        return
    }
    val epoch = currentSessionEpoch()
    val raw = runCatching { invokeGateway(pluginId, enabled) }
    if (raw.exceptionOrNull() is CancellationException || epoch != currentSessionEpoch()) {
        onResult(Result.failure(CancellationException("session_changed")))
        return
    }
    val res = raw.map { plugin -> mergeToggledPluginList(currentState().plugins.orEmpty(), pluginId, enabled, plugin) }
    res.onSuccess { list ->
        val nextRunners = syncToggledPluginRunners(currentState().pluginRunners, pluginId, enabled, list)
        onPluginsUpdated(list, nextRunners)
    }
    onResult(res)
}

internal fun AppController.reloadPluginsAsync(force: Boolean = true) {
    controllerScope.launch { loadPlugins(force = force) }
}

fun AppController.performPluginAction(
    runnerId: String,
    action: String,
    pluginId: String? = null,
    enabled: Boolean? = null,
    registryUrl: String? = null,
    onResult: (Result<List<AgentPlugin>>) -> Unit = {},
) {
    val gw = gateway
    if (gw == null) {
        onResult(Result.failure(GatewayException(0, "not_configured")))
        return
    }
    controllerScope.launch {
        executePerformPluginAction(
            runnerId = runnerId,
            action = action,
            pluginId = pluginId,
            enabled = enabled,
            registryUrl = registryUrl,
            hasGateway = true,
            currentSessionEpoch = { currentSessionEpoch() },
            currentState = { state },
            invokeGateway = { targetRunner, targetAction, targetPluginId, targetEnabled, targetRegistryUrl ->
                withContext(Dispatchers.IO) {
                    gw.performPluginAction(
                        runnerId = targetRunner,
                        action = targetAction,
                        pluginId = targetPluginId,
                        enabled = targetEnabled,
                        registryUrl = targetRegistryUrl,
                    )
                }
            },
            onPluginsUpdated = { mergedPlugins, nextRunners ->
                bumpPluginsFetched(mergedPlugins, nextRunners)
            },
            onReloadCatalog = { loadPlugins(force = true) },
            onResult = onResult,
        )
    }
}

fun AppController.togglePlugin(
    pluginId: String,
    enabled: Boolean,
    onResult: (Result<List<AgentPlugin>>) -> Unit = {},
) {
    val gw = gateway
    if (gw == null) {
        onResult(Result.failure(GatewayException(0, "not_configured")))
        return
    }
    controllerScope.launch {
        executeTogglePlugin(
            pluginId = pluginId,
            enabled = enabled,
            hasGateway = true,
            currentSessionEpoch = { currentSessionEpoch() },
            currentState = { state },
            invokeGateway = { targetPluginId, targetEnabled ->
                withContext(Dispatchers.IO) { gw.togglePlugin(targetPluginId, targetEnabled) }
            },
            onPluginsUpdated = { list, nextRunners ->
                bumpPluginsFetched(list, nextRunners)
            },
            onResult = onResult,
        )
    }
}

fun AppController.createBindingCode(onResult: (Result<DeviceBinding>) -> Unit) {
    val gw = gateway
    if (gw == null) {
        onResult(Result.failure(GatewayException(0, "not_configured")))
        return
    }
    val epoch = currentSessionEpoch()
    controllerScope.launch {
        val res = runCatching { withContext(Dispatchers.IO) { gw.createDeviceBinding() } }
        if (res.exceptionOrNull() is CancellationException || epoch != currentSessionEpoch()) {
            onResult(Result.failure(CancellationException("session_changed")))
            return@launch
        }
        onResult(res)
    }
}

fun AppController.revokeHostDevice(runnerId: String, onResult: (Result<Unit>) -> Unit) {
    val gw = gateway
    if (gw == null) {
        onResult(Result.failure(GatewayException(0, "not_configured")))
        return
    }
    val epoch = currentSessionEpoch()
    controllerScope.launch {
        val res = runCatching { withContext(Dispatchers.IO) { gw.revokeDevice(runnerId) } }
        if (res.exceptionOrNull() is CancellationException || epoch != currentSessionEpoch()) {
            onResult(Result.failure(CancellationException("session_changed")))
            return@launch
        }
        res.onSuccess {
            invalidateRunnerHelloCache(runnerId)
            refresh()
        }
        onResult(res)
    }
}
