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
    fun `mergeToggledPluginList replaces existing, appends missing, and falls back when null`() {
        val existing = listOf(
            plugin("codex", enabled = true),
            plugin("gemini", enabled = false),
        )

        val replaced = mergeToggledPluginList(
            currentPlugins = existing,
            pluginId = "codex",
            enabled = false,
            plugin = plugin("codex", enabled = false),
        )
        assertEquals(2, replaced.size)
        assertFalse(replaced.first { it.id == "codex" }.enabled)

        val appended = mergeToggledPluginList(
            currentPlugins = existing,
            pluginId = "grok",
            enabled = true,
            plugin = plugin("grok", enabled = true),
        )
        assertEquals(listOf("codex", "gemini", "grok"), appended.map { it.id })

        val fallback = mergeToggledPluginList(
            currentPlugins = existing,
            pluginId = "gemini",
            enabled = true,
            plugin = null,
        )
        assertTrue(fallback.first { it.id == "gemini" }.enabled)
        assertTrue(fallback.first { it.id == "codex" }.enabled)
    }

    @Test
    fun `syncToggledPluginRunners propagates updated plugin across runners with fallback`() {
        val runners = listOf(
            RunnerPluginSnapshot(
                runnerId = "host-a",
                deviceName = "A",
                online = true,
                registryUrl = null,
                updatedAt = null,
                plugins = listOf(plugin("codex", enabled = true), plugin("gemini", enabled = false)),
            ),
            RunnerPluginSnapshot(
                runnerId = "host-b",
                deviceName = "B",
                online = false,
                registryUrl = null,
                updatedAt = null,
                plugins = listOf(plugin("codex", enabled = true)),
            ),
        )

        val updatedList = listOf(plugin("codex", enabled = false))
        val synced = syncToggledPluginRunners(runners, "codex", enabled = false, updatedList = updatedList)
        assertFalse(synced[0].plugins.first { it.id == "codex" }.enabled)
        assertFalse(synced[1].plugins.first { it.id == "codex" }.enabled)

        // Fallback branch when updatedList does not contain the toggled plugin id.
        val fallbackSynced = syncToggledPluginRunners(runners, "gemini", enabled = true, updatedList = emptyList())
        assertTrue(fallbackSynced[0].plugins.first { it.id == "gemini" }.enabled)
        assertTrue(fallbackSynced[0].plugins.first { it.id == "codex" }.enabled)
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
    fun `executeTogglePlugin handles not_configured, success merge, and session epoch cancellation`() = runBlocking {
        // 1. not_configured
        var noGwResult: Result<List<AgentPlugin>>? = null
        executeTogglePlugin(
            pluginId = "codex",
            enabled = false,
            hasGateway = false,
            currentSessionEpoch = { 1L },
            currentState = { AppUiState() },
            invokeGateway = { _, _ -> null },
            onPluginsUpdated = { _, _ -> },
            onResult = { noGwResult = it },
        )
        val noGwErr = noGwResult?.exceptionOrNull() as? GatewayException
        assertEquals("not_configured", noGwErr?.code)

        // 2. happy path merges list and syncs runners
        val initial = AppUiState(
            plugins = listOf(plugin("codex", enabled = true)),
            pluginRunners = listOf(
                RunnerPluginSnapshot("host-a", "A", true, null, null, listOf(plugin("codex", enabled = true))),
            ),
        )
        var syncedRunners: List<RunnerPluginSnapshot>? = null
        var okResult: Result<List<AgentPlugin>>? = null
        executeTogglePlugin(
            pluginId = "codex",
            enabled = false,
            hasGateway = true,
            currentSessionEpoch = { 5L },
            currentState = { initial },
            invokeGateway = { _, _ -> plugin("codex", enabled = false) },
            onPluginsUpdated = { _, runners -> syncedRunners = runners },
            onResult = { okResult = it },
        )
        assertEquals(false, okResult?.getOrNull()?.single()?.enabled)
        assertEquals(false, syncedRunners?.single()?.plugins?.single()?.enabled)

        // 3. session epoch change aborts before updating state
        var epoch = 5L
        var updated = false
        var cancelResult: Result<List<AgentPlugin>>? = null
        executeTogglePlugin(
            pluginId = "codex",
            enabled = true,
            hasGateway = true,
            currentSessionEpoch = { epoch },
            currentState = { initial },
            invokeGateway = { _, _ ->
                epoch = 6L
                plugin("codex", enabled = true)
            },
            onPluginsUpdated = { _, _ -> updated = true },
            onResult = { cancelResult = it },
        )
        assertFalse(updated)
        assertTrue(cancelResult?.exceptionOrNull() is CancellationException)
    }
}
