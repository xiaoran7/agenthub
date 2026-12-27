package com.agentplatform.mobile.data

import org.json.JSONObject

/**
 * Strict receipt decoders for Remote v3 plugin mutation endpoints.
 *
 * Keeps [AgentGateway] under the line-limit ceiling while guaranteeing that
 * `ok: false`, missing `plugins` arrays, or missing target plugin entries
 * never report false success to the UI.
 */
internal fun parsePluginActionReceipt(reply: JSONObject): List<AgentPlugin> {
    when (reply.opt("ok")) {
        true -> Unit
        false -> {
            val code =
                reply.optNullableString("error")?.trim()?.takeIf { it.isNotEmpty() }
                    ?: "invalid_response"
            throw GatewayException(400, code)
        }
        else -> throw GatewayException(500, "invalid_response")
    }
    val pluginsArray =
        reply.optJSONArray("plugins") ?: throw GatewayException(500, "invalid_response")
    return pluginsArray.objects().mapNotNull(AgentPlugin::parse)
}

internal fun parseTogglePluginReceipt(reply: JSONObject, pluginId: String): AgentPlugin {
    if (reply.has("ok") && reply.opt("ok") != true) {
        val status = if (reply.opt("ok") == false) 400 else 500
        val code =
            reply.optNullableString("error")?.trim()?.takeIf { it.isNotEmpty() }
                ?: if (status == 400) "plugin_toggle_failed" else "invalid_response"
        throw GatewayException(status, code)
    }
    val direct = reply.optJSONObject("plugin")?.let(AgentPlugin::parse)?.takeIf { it.id == pluginId }
    if (direct != null) return direct
    val fromList =
        reply.optJSONArray("plugins")
            ?.objects()
            ?.mapNotNull(AgentPlugin::parse)
            ?.firstOrNull { it.id == pluginId }
    if (fromList != null) return fromList
    val code =
        reply.optNullableString("error")?.trim()?.takeIf { it.isNotEmpty() }
            ?: "invalid_response"
    throw GatewayException(500, code)
}
