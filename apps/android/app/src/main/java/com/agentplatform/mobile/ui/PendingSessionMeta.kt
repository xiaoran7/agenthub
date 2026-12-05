package com.agentplatform.mobile.ui

import com.agentplatform.mobile.data.ExecutionState
import com.agentplatform.mobile.data.HostDevice
import com.agentplatform.mobile.data.RemoteBinding
import com.agentplatform.mobile.data.RemoteSessionRow

/**
 * Carries known metadata for a session just launched or opened before the
 * Gateway snapshot catches up, preventing placeholder UI from hardcoding
 * `Codex`, forging `controlConnected = true` on `PREVIEW`, or hardcoding
 * the host's first workspace.
 */
internal data class PendingSessionMeta(
    val runnerId: String,
    val hubSessionId: String,
    val providerSessionId: String = "",
    val workspacePath: String = "",
    val providerWire: String? = null,
    val title: String = "",
    val readOnly: Boolean = false,
    val controlConnected: Boolean = false,
) {
    val key: String
        get() = "$runnerId/$hubSessionId"

    fun toPlaceholderRow(host: HostDevice): RemoteSessionRow =
        RemoteSessionRow(
            runnerId = runnerId,
            online = host.online,
            provider = providerWire?.takeIf { it.isNotBlank() },
            binding =
                RemoteBinding(
                    hubSessionId = hubSessionId,
                    providerSessionId = providerSessionId,
                    workspacePath = workspacePath,
                    hostGeneration = host.hostGeneration,
                    controlConnected = host.online && controlConnected && !readOnly,
                    executionState = ExecutionState.IDLE,
                    currentTurnId = null,
                    title = title,
                ),
        )
}
