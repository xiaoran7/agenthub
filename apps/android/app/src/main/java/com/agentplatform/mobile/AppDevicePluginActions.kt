package com.agentplatform.mobile

import com.agentplatform.mobile.data.AgentPlugin
import com.agentplatform.mobile.data.DeviceBinding
import com.agentplatform.mobile.data.GatewayException
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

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
        val res = raw.map { plugin -> mergeToggledPluginList(state.plugins.orEmpty(), pluginId, enabled, plugin) }
        res.onSuccess { list ->
            val nextRunners = syncToggledPluginRunners(state.pluginRunners, pluginId, enabled, list)
            bumpPluginsFetched(list, nextRunners)
        }
        onResult(res)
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
