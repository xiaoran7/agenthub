package com.agentplatform.mobile.ui

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.agentplatform.mobile.AppController
import com.agentplatform.mobile.performPluginAction
import com.agentplatform.mobile.togglePlugin
import com.agentplatform.mobile.data.AgentPlugin
import com.agentplatform.mobile.data.describeGatewayError

internal class SettingsPluginActions(private val controller: AppController) {
    var pendingAction by mutableStateOf<String?>(null)
        private set
    var error by mutableStateOf<String?>(null)
        private set

    fun clearError() {
        error = null
    }

    fun run(
        action: String,
        runnerId: String?,
        plugin: AgentPlugin? = null,
        enabled: Boolean? = null,
    ) {
        pendingAction = plugin?.id ?: action
        error = null
        val onResult: (Result<List<AgentPlugin>>) -> Unit = { result ->
            pendingAction = null
            result.onFailure { error = describeGatewayError(it) }
        }
        if (runnerId != null) {
            controller.performPluginAction(
                runnerId = runnerId,
                action = action,
                pluginId = plugin?.id,
                enabled = enabled,
                onResult = onResult,
            )
        } else if (plugin != null && enabled != null) {
            controller.togglePlugin(plugin.id, enabled, onResult)
        } else {
            pendingAction = null
            error = "当前没有在线的电脑 Runner，无法执行插件操作。"
        }
    }
}
