package com.agentplatform.mobile

import com.agentplatform.mobile.data.AgentPlugin
import com.agentplatform.mobile.data.DeviceBinding
import com.agentplatform.mobile.data.GatewayException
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
    val epoch = currentSessionEpoch()
    controllerScope.launch {
        val res =
            runCatching {
                withContext(Dispatchers.IO) {
                    gw.performPluginAction(
                        runnerId = runnerId,
                        action = action,
                        pluginId = pluginId,
                        enabled = enabled,
                        registryUrl = registryUrl,
                    )
                }
            }
        if (res.exceptionOrNull() is CancellationException || epoch != currentSessionEpoch()) {
            onResult(Result.failure(CancellationException("session_changed")))
            return@launch
        }
        res.onSuccess { list ->
            val (nextRunners, mergedPlugins) = mergeRunnerPluginActionState(state, runnerId, list)
            bumpPluginsFetched(mergedPlugins, nextRunners)
            loadPlugins(force = true)
        }
        if (epoch != currentSessionEpoch()) {
            onResult(Result.failure(CancellationException("session_changed")))
            return@launch
        }
        onResult(res)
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
    val epoch = currentSessionEpoch()
    controllerScope.launch {
        val raw = runCatching { withContext(Dispatchers.IO) { gw.togglePlugin(pluginId, enabled) } }
        if (raw.exceptionOrNull() is CancellationException || epoch != currentSessionEpoch()) {
            onResult(Result.failure(CancellationException("session_changed")))
            return@launch
        }
        raw.onSuccess { plugin ->
            val list = mergeToggledPluginList(state.plugins.orEmpty(), plugin)
            val nextRunners = syncToggledPluginRunners(state.pluginRunners, plugin)
            bumpPluginsFetched(list, nextRunners)
            onResult(Result.success(list))
        }.onFailure { err ->
            onResult(Result.failure(err))
        }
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
