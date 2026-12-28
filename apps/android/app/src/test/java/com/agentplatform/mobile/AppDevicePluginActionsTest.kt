package com.agentplatform.mobile

import com.agentplatform.mobile.data.AgentPlugin
import com.agentplatform.mobile.data.GatewayException
import com.agentplatform.mobile.data.HostDevice
import com.agentplatform.mobile.data.HostHello
import com.agentplatform.mobile.data.RunnerPluginSnapshot
import com.agentplatform.mobile.data.Snapshot
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test

class AppDevicePluginActionsTest {
    private fun plugin(
        id: String,
        enabled: Boolean = false,
        installed: Boolean = true,
        runnerId: String? = null,
    ) = AgentPlugin(
        id = id,
        name = id,
        displayName = id.uppercase(),
        version = "1.0.0",
        description = "desc",
        category = "acp",
        enabled = enabled,
        installed = installed,
        installedVersion = if (installed) "1.0.0" else null,
        available = installed,
        runtimeStatus = if (installed) "ready" else "not_installed",
        error = null,
        runnerId = runnerId,
    )

    @Test
    fun `mergeRunnerPluginActionState updates existing runner and prefers installed enabled entries`() {
        val hostA = RunnerPluginSnapshot(
            runnerId = "host-a",
            deviceName = "Desk A",
            online = true,
            registryUrl = null,
            updatedAt = null,
            plugins = listOf(plugin("gemini", enabled = false, installed = false)),
        )
        val hostB = RunnerPluginSnapshot(
            runnerId = "host-b",
            deviceName = "Desk B",
            online = true,
            registryUrl = null,
            updatedAt = null,
            plugins = listOf(
                plugin("gemini", enabled = false, installed = true),
                plugin("codex", enabled = true, installed = true),
            ),
        )
        val state = AppUiState(pluginRunners = listOf(hostA, hostB))

        val updatedList = listOf(plugin("gemini", enabled = true, installed = true))
        val (nextRunners, mergedPlugins) = mergeRunnerPluginActionState(state, "host-a", updatedList)

        assertEquals(2, nextRunners.size)
        assertEquals(updatedList, nextRunners[0].plugins)
        assertEquals(hostB.plugins, nextRunners[1].plugins)

        val byId = mergedPlugins.associateBy { it.id }
        assertEquals(setOf("gemini", "codex"), byId.keys)
        assertTrue(byId.getValue("gemini").installed)
        assertTrue(byId.getValue("gemini").enabled)
        assertTrue(byId.getValue("codex").enabled)
    }

    @Test
    fun `mergeRunnerPluginActionState appends new runner snapshot using host metadata`() {
        val host = HostDevice(
            runnerId = "host-new",
            online = true,
            revoked = false,
            hello = HostHello.Empty.copy(deviceName = "Studio Mac"),
        )
        val state = AppUiState(
            snapshot = Snapshot(cursor = 1L, hosts = listOf(host), sessions = emptyList()),
            pluginRunners = emptyList(),
        )
        val incoming = listOf(plugin("gemini", enabled = true, installed = true))

        val (nextRunners, mergedPlugins) = mergeRunnerPluginActionState(state, "host-new", incoming)
        assertEquals(1, nextRunners.size)
        assertEquals("host-new", nextRunners[0].runnerId)
        assertEquals("Studio Mac", nextRunners[0].deviceName)
        assertTrue(nextRunners[0].online)
        assertEquals(incoming, nextRunners[0].plugins)
        assertEquals(incoming, mergedPlugins)
    }

    @Test
    fun `executePerformPluginAction fails with not_configured when gateway is absent`() = runBlocking {
        var gatewayCalled = false
        var captured: Result<List<AgentPlugin>>? = null

        executePerformPluginAction(
            runnerId = "host-a",
            action = "install",
            pluginId = "gemini",
            hasGateway = false,
            currentSessionEpoch = { 1L },
            currentState = { AppUiState() },
            invokeGateway = { _, _, _, _, _ ->
                gatewayCalled = true
                emptyList()
            },
            onPluginsUpdated = { _, _ -> },
            onReloadCatalog = {},
            onResult = { captured = it },
        )

        assertFalse(gatewayCalled)
        val err = captured?.exceptionOrNull() as? GatewayException
        assertNotNull(err)
        assertEquals(0, err?.status)
        assertEquals("not_configured", err?.code)
    }

    @Test
    fun `executePerformPluginAction merges state and reloads catalog on success`() = runBlocking {
        val state = AppUiState()
        val returned = listOf(plugin("gemini", enabled = true, installed = true))
        var updatedPlugins: List<AgentPlugin>? = null
        var updatedRunners: List<RunnerPluginSnapshot>? = null
        var reloadCount = 0
        var captured: Result<List<AgentPlugin>>? = null

        executePerformPluginAction(
            runnerId = "host-a",
            action = "install",
            pluginId = "gemini",
            hasGateway = true,
            currentSessionEpoch = { 3L },
            currentState = { state },
            invokeGateway = { _, _, _, _, _ -> returned },
            onPluginsUpdated = { plugins, runners ->
                updatedPlugins = plugins
                updatedRunners = runners
            },
            onReloadCatalog = { reloadCount += 1 },
            onResult = { captured = it },
        )

        assertEquals(returned, captured?.getOrNull())
        assertEquals(returned, updatedPlugins)
        assertEquals(1, updatedRunners?.size)
        assertEquals("host-a", updatedRunners?.single()?.runnerId)
        assertEquals(1, reloadCount)
    }

    @Test
    fun `executePerformPluginAction cancels without mutating state when session epoch changes`() = runBlocking {
        var epoch = 1L
        var stateUpdated = false
        var reloaded = false
        var captured: Result<List<AgentPlugin>>? = null

        executePerformPluginAction(
            runnerId = "host-a",
            action = "uninstall",
            pluginId = "gemini",
            hasGateway = true,
            currentSessionEpoch = { epoch },
            currentState = { AppUiState() },
            invokeGateway = { _, _, _, _, _ ->
                epoch = 2L
                listOf(plugin("gemini", enabled = false, installed = false))
            },
            onPluginsUpdated = { _, _ -> stateUpdated = true },
            onReloadCatalog = { reloaded = true },
            onResult = { captured = it },
        )

        assertFalse(stateUpdated)
        assertFalse(reloaded)
        assertTrue(captured?.exceptionOrNull() is CancellationException)
    }

    @Test
    fun `executePerformPluginAction reloads catalog on HTTP 400 GatewayException and surfaces original error`() = runBlocking {
        var stateUpdated = false
        var reloadCount = 0
        var captured: Result<List<AgentPlugin>>? = null
        val original = GatewayException(400, "plugin_probe_failed:gemini: rpc timeout")

        executePerformPluginAction(
            runnerId = "host-a",
            action = "install",
            pluginId = "gemini",
            hasGateway = true,
            currentSessionEpoch = { 5L },
            currentState = { AppUiState() },
            invokeGateway = { _, _, _, _, _ -> throw original },
            onPluginsUpdated = { _, _ -> stateUpdated = true },
            onReloadCatalog = { reloadCount += 1 },
            onResult = { captured = it },
        )

        assertFalse(stateUpdated)
        assertEquals(1, reloadCount)
        assertEquals(original, captured?.exceptionOrNull())
    }

    @Test
    fun `executePerformPluginAction swallows reload error on HTTP 400 without masking original GatewayException`() = runBlocking {
        var reloadCount = 0
        var captured: Result<List<AgentPlugin>>? = null
        val original = GatewayException(400, "rollback_restore_backup: permission denied")

        executePerformPluginAction(
            runnerId = "host-a",
            action = "install",
            pluginId = "gemini",
            hasGateway = true,
            currentSessionEpoch = { 5L },
            currentState = { AppUiState() },
            invokeGateway = { _, _, _, _, _ -> throw original },
            onPluginsUpdated = { _, _ -> },
            onReloadCatalog = {
                reloadCount += 1
                throw IllegalStateException("transient reload failure")
            },
            onResult = { captured = it },
        )

        assertEquals(1, reloadCount)
        assertEquals(original, captured?.exceptionOrNull())
    }

    @Test
    fun `executePerformPluginAction skips reload on HTTP 400 when session epoch changes`() = runBlocking {
        var epoch = 1L
        var reloadCount = 0
        var captured: Result<List<AgentPlugin>>? = null

        executePerformPluginAction(
            runnerId = "host-a",
            action = "install",
            pluginId = "gemini",
            hasGateway = true,
            currentSessionEpoch = { epoch },
            currentState = { AppUiState() },
            invokeGateway = { _, _, _, _, _ ->
                epoch = 2L
                throw GatewayException(400, "plugin_probe_failed:gemini: timeout")
            },
            onPluginsUpdated = { _, _ -> },
            onReloadCatalog = { reloadCount += 1 },
            onResult = { captured = it },
        )

        assertEquals(0, reloadCount)
        assertTrue(captured?.exceptionOrNull() is CancellationException)
    }

    @Test
    fun `executePerformPluginAction skips reload on HTTP 403 and 503 GatewayExceptions`() = runBlocking {
        for ((status, code) in listOf(403 to "plugin_permission_denied", 503 to "runner_offline")) {
            var reloadCount = 0
            var captured: Result<List<AgentPlugin>>? = null
            val original = GatewayException(status, code)

            executePerformPluginAction(
                runnerId = "host-a",
                action = "install",
                pluginId = "gemini",
                hasGateway = true,
                currentSessionEpoch = { 7L },
                currentState = { AppUiState() },
                invokeGateway = { _, _, _, _, _ -> throw original },
                onPluginsUpdated = { _, _ -> },
                onReloadCatalog = { reloadCount += 1 },
                onResult = { captured = it },
            )

            assertEquals("Expected no reload for HTTP $status", 0, reloadCount)
            assertEquals(original, captured?.exceptionOrNull())
        }
    }
}
