package com.agentplatform.mobile.ui

import com.agentplatform.mobile.AppUiState
import com.agentplatform.mobile.data.AgentPlugin
import com.agentplatform.mobile.data.EngineKind
import com.agentplatform.mobile.data.HostDevice
import com.agentplatform.mobile.data.HostHello
import com.agentplatform.mobile.data.PluginCapabilities
import com.agentplatform.mobile.isChatAgentPlugin
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test

class SessionFilterEnginesTest {
    private fun testPlugin(
        id: String,
        category: String = "agent",
        enabled: Boolean = true,
        installed: Boolean = true,
        capabilities: PluginCapabilities = PluginCapabilities.parse(null, category),
    ) = AgentPlugin(
        id = id,
        name = id,
        displayName = id.uppercase(),
        version = "1.0.0",
        description = "Plugin $id",
        category = category,
        enabled = enabled,
        installed = installed,
        installedVersion = if (installed) "1.0.0" else null,
        available = true,
        runtimeStatus = if (installed && enabled) "ready" else "disabled",
        error = null,
        capabilities = capabilities,
    )

    private fun testHost(
        runnerId: String = "runner-1",
        helloPlugins: List<AgentPlugin> = emptyList(),
    ) = HostDevice(
        runnerId = runnerId,
        online = true,
        revoked = false,
        hello = HostHello.Empty.copy(hostGeneration = "gen-1", plugins = helloPlugins),
    )

    @Test
    fun `enabledPluginIds excludes tool gateway uninstalled disabled and non-chat agent plugins`() {
        val toolPlugin = testPlugin(id = "magpie", category = "tool", enabled = true, installed = true)
        val gatewayPlugin = testPlugin(id = "feishu_gateway", category = "gateway", enabled = true, installed = true)
        val uninstalledAgent = testPlugin(id = "catalog_agent", category = "agent", enabled = true, installed = false)
        val disabledAgent = testPlugin(id = "disabled_agent", category = "agent", enabled = false, installed = true)
        val nonChatAgent =
            testPlugin(
                id = "non_chat_agent",
                category = "agent",
                enabled = true,
                installed = true,
                capabilities = PluginCapabilities(discover = false, launch = false, resume = false, models = true, history = false),
            )
        val chatAgent = testPlugin(id = "zcode", category = "agent", enabled = true, installed = true)
        val discoverOnlyAgent =
            testPlugin(
                id = "discover_agent",
                category = "agent",
                enabled = true,
                installed = true,
                capabilities = PluginCapabilities(discover = true, launch = false),
            )
        val launchOnlyAgent =
            testPlugin(
                id = "launch_agent",
                category = "agent",
                enabled = true,
                installed = true,
                capabilities = PluginCapabilities(discover = false, launch = true),
            )

        val state =
            AppUiState(
                plugins =
                    listOf(
                        toolPlugin,
                        gatewayPlugin,
                        uninstalledAgent,
                        disabledAgent,
                        nonChatAgent,
                        chatAgent,
                        discoverOnlyAgent,
                        launchOnlyAgent,
                    ),
            )

        assertEquals(setOf("zcode", "discover_agent", "launch_agent"), state.enabledPluginIds)
        assertFalse(isChatAgentPlugin(toolPlugin))
        assertFalse(isChatAgentPlugin(gatewayPlugin))
        assertFalse(isChatAgentPlugin(uninstalledAgent))
        assertFalse(isChatAgentPlugin(disabledAgent))
        assertFalse(isChatAgentPlugin(nonChatAgent))
        assertTrue(isChatAgentPlugin(chatAgent))
    }

    @Test
    fun `enabledPluginIds keeps legacy agent plugins that omit capabilities in JSON`() {
        val legacyAgent =
            AgentPlugin.parse(
                JSONObject(
                    """
                    {
                      "id": "zcode",
                      "name": "ZCode",
                      "category": "agent",
                      "enabled": true,
                      "runtime_status": "ready"
                    }
                    """.trimIndent(),
                ),
            )
        assertNotNull(legacyAgent)
        val state = AppUiState(plugins = listOf(legacyAgent!!))

        assertEquals(setOf("zcode"), state.enabledPluginIds)
    }

    @Test
    fun `resolveSessionFilterEngines hides plugin engine for tool gateway and uninstalled agent plugins`() {
        val toolPlugin = testPlugin(id = "magpie", category = "tool", enabled = true, installed = true)
        val gatewayPlugin = testPlugin(id = "feishu_gateway", category = "gateway", enabled = true, installed = true)
        val uninstalledAgent = testPlugin(id = "catalog_agent", category = "agent", enabled = true, installed = false)
        val state = AppUiState(plugins = listOf(toolPlugin, gatewayPlugin, uninstalledAgent))
        val host = testHost(helloPlugins = listOf(toolPlugin, gatewayPlugin, uninstalledAgent))

        val engines =
            resolveSessionFilterEngines(
                enabledPluginIds = state.enabledPluginIds,
                hosts = listOf(host),
                providerFilter = null,
            )

        assertFalse(EngineKind.PLUGIN in engines)
        assertEquals(EngineKind.entries.filter { it != EngineKind.PLUGIN }, engines)
    }

    @Test
    fun `resolveSessionFilterEngines hides plugin engine when only hello reports non-agent plugins`() {
        val helloOnlyTool = testPlugin(id = "magpie", category = "tool", enabled = true, installed = true)
        val helloOnlyGateway = testPlugin(id = "feishu_gateway", category = "gateway", enabled = true, installed = true)
        val host = testHost(helloPlugins = listOf(helloOnlyTool, helloOnlyGateway))

        val engines =
            resolveSessionFilterEngines(
                enabledPluginIds = emptySet(),
                hosts = listOf(host),
                providerFilter = null,
            )

        assertFalse(EngineKind.PLUGIN in engines)
    }

    @Test
    fun `resolveSessionFilterEngines shows plugin engine for installed enabled chat agent in state or hello`() {
        val chatAgent = testPlugin(id = "zcode", category = "agent", enabled = true, installed = true)

        val fromState =
            resolveSessionFilterEngines(
                enabledPluginIds = AppUiState(plugins = listOf(chatAgent)).enabledPluginIds,
                hosts = listOf(testHost(helloPlugins = emptyList())),
                providerFilter = null,
            )
        assertTrue(EngineKind.PLUGIN in fromState)

        val fromHello =
            resolveSessionFilterEngines(
                enabledPluginIds = emptySet(),
                hosts = listOf(testHost(helloPlugins = listOf(chatAgent))),
                providerFilter = null,
            )
        assertTrue(EngineKind.PLUGIN in fromHello)
    }

    @Test
    fun `resolveSessionFilterEngines preserves plugin engine when providerFilter is already plugin`() {
        val toolPlugin = testPlugin(id = "magpie", category = "tool", enabled = true, installed = true)
        val engines =
            resolveSessionFilterEngines(
                enabledPluginIds = emptySet(),
                hosts = listOf(testHost(helloPlugins = listOf(toolPlugin))),
                providerFilter = EngineKind.PLUGIN,
            )

        assertTrue(EngineKind.PLUGIN in engines)
        assertEquals(EngineKind.entries, engines)
    }
}
