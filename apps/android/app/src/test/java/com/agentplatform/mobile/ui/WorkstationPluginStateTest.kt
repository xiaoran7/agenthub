package com.agentplatform.mobile.ui

import com.agentplatform.mobile.AppUiState
import com.agentplatform.mobile.data.AgentPlugin
import com.agentplatform.mobile.data.GatewayException
import com.agentplatform.mobile.data.HostDevice
import com.agentplatform.mobile.data.HostHello
import com.agentplatform.mobile.data.RunnerPluginSnapshot
import com.agentplatform.mobile.data.Snapshot
import com.agentplatform.mobile.mergeRunnerPluginActionState
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class WorkstationPluginStateTest {
    private fun testPlugin(
        id: String,
        enabled: Boolean = true,
        installed: Boolean = true,
        runnerId: String? = null,
    ) = AgentPlugin(
        id = id,
        name = id,
        displayName = id.uppercase(),
        version = "1.0.0",
        description = "Plugin $id",
        category = "agent",
        enabled = enabled,
        installed = installed,
        installedVersion = if (installed) "1.0.0" else null,
        available = true,
        runtimeStatus = if (installed && enabled) "ready" else "disabled",
        error = null,
        runnerId = runnerId,
    )

    private fun testHost(
        runnerId: String,
        deviceName: String? = null,
        online: Boolean = true,
        revoked: Boolean = false,
        helloPlugins: List<AgentPlugin> = emptyList(),
    ) = HostDevice(
        runnerId = runnerId,
        online = online,
        revoked = revoked,
        hello =
            HostHello.Empty.copy(
                hostGeneration = "gen-1",
                deviceName = deviceName,
                plugins = helloPlugins,
            ),
    )

    private fun testRunnerSnapshot(
        runnerId: String,
        plugins: List<AgentPlugin>,
        online: Boolean = true,
    ) = RunnerPluginSnapshot(
        runnerId = runnerId,
        deviceName = "Host-$runnerId",
        online = online,
        registryUrl = null,
        updatedAt = null,
        plugins = plugins,
    )

    @Test
    fun `resolveSelectedPluginHost defaults to first online non-revoked host and preserves explicit selection`() {
        val revokedOnline = testHost("r-revoked", online = true, revoked = true)
        val offlineA = testHost("r-a", deviceName = "Workstation A", online = false)
        val onlineB = testHost("r-b", deviceName = "Workstation B", online = true)
        val onlineC = testHost("r-c", deviceName = "Workstation C", online = true)
        val hosts = listOf(revokedOnline, offlineA, onlineB, onlineC)

        assertEquals(listOf("r-a", "r-b", "r-c"), selectablePluginHosts(hosts).map { it.runnerId })
        assertEquals("r-b", resolveSelectedPluginHost(hosts, preferredRunnerId = null)?.runnerId)
        assertEquals("r-a", resolveSelectedPluginHost(hosts, preferredRunnerId = "r-a")?.runnerId)
        assertEquals("r-c", resolveSelectedPluginHost(hosts, preferredRunnerId = "r-c")?.runnerId)
        assertEquals("r-b", resolveSelectedPluginHost(hosts, preferredRunnerId = "r-revoked")?.runnerId)
        assertEquals("r-b", resolveSelectedPluginHost(hosts, preferredRunnerId = "r-missing")?.runnerId)
    }

    @Test
    fun `resolveSelectedPluginHost falls back to first offline non-revoked host when none are online`() {
        val hosts =
            listOf(
                testHost("r-revoked", online = true, revoked = true),
                testHost("r-offline-1", online = false),
                testHost("r-offline-2", online = false),
            )

        assertEquals("r-offline-1", resolveSelectedPluginHost(hosts, preferredRunnerId = null)?.runnerId)
        assertNull(resolveSelectedPluginHost(listOf(testHost("r-revoked", online = true, revoked = true)), null))
    }

    @Test
    fun `resolveRunnerPlugins isolates plugins per runner and never falls back to other runners`() {
        val pluginA = testPlugin("alpha", runnerId = "r-a")
        val pluginHelloB = testPlugin("beta-hello", runnerId = "r-b")
        val hostA = testHost("r-a", helloPlugins = listOf(pluginA))
        val hostB = testHost("r-b", helloPlugins = listOf(pluginHelloB))
        val hostEmpty = testHost("r-empty", helloPlugins = emptyList())

        val runners =
            listOf(
                testRunnerSnapshot("r-a", listOf(pluginA)),
                testRunnerSnapshot("r-empty", emptyList()),
            )

        assertEquals(listOf("alpha"), resolveRunnerPlugins("r-a", runners, hostA).map { it.id })
        assertEquals(emptyList<AgentPlugin>(), resolveRunnerPlugins("r-empty", runners, hostEmpty))
        assertEquals(listOf("beta-hello"), resolveRunnerPlugins("r-b", runners, hostB).map { it.id })
        assertEquals(emptyList<AgentPlugin>(), resolveRunnerPlugins("r-unknown", runners, hostA))
        assertEquals(emptyList<AgentPlugin>(), resolveRunnerPlugins(null, runners, hostA))
    }

    @Test
    fun `resolveRunnerPlugins treats explicit empty runner snapshot as authoritative over stale hello plugins`() {
        val staleHelloPlugin = testPlugin("stale-plugin", runnerId = "r-a")
        val hostA = testHost("r-a", helloPlugins = listOf(staleHelloPlugin))
        val runners = listOf(testRunnerSnapshot("r-a", emptyList()))

        assertTrue(resolveRunnerPlugins("r-a", runners, hostA).isEmpty())
    }

    @Test
    fun `SettingsPluginActions drops stale callbacks after switching hosts`() {
        val callbacks = mutableListOf<Pair<String, (Result<List<AgentPlugin>>) -> Unit>>()
        val actions =
            SettingsPluginActions { runnerId, _, _, _, _, onResult ->
                callbacks += runnerId to onResult
            }
        val pluginA = testPlugin("alpha", runnerId = "r-a")

        actions.syncRunner("r-a", online = true)
        actions.run(action = "toggle", runnerId = "r-a", plugin = pluginA, enabled = false, runnerOnline = true)
        assertEquals("alpha", actions.pendingAction)
        assertEquals(1, callbacks.size)

        // Switch to Workstation B before Workstation A finishes.
        actions.syncRunner("r-b", online = true)
        assertEquals("r-b", actions.activeRunnerId)
        assertNull(actions.pendingAction)
        assertNull(actions.error)

        // Late failure callback from Workstation A must be ignored.
        callbacks[0].second(Result.failure(GatewayException(502, "runner_offline")))
        assertEquals("r-b", actions.activeRunnerId)
        assertNull(actions.pendingAction)
        assertNull(actions.error)
    }

    @Test
    fun `SettingsPluginActions drops earlier generation callback on same host and on invalidate`() {
        val callbacks = mutableListOf<(Result<List<AgentPlugin>>) -> Unit>()
        val actions =
            SettingsPluginActions { _, _, _, _, _, onResult ->
                callbacks += onResult
            }
        val plugin1 = testPlugin("p1", runnerId = "r-a")
        val plugin2 = testPlugin("p2", runnerId = "r-a")

        actions.syncRunner("r-a", online = true)
        actions.run(action = "install", runnerId = "r-a", plugin = plugin1, runnerOnline = true)
        actions.run(action = "install", runnerId = "r-a", plugin = plugin2, runnerOnline = true)
        assertEquals("p2", actions.pendingAction)
        assertEquals(2, callbacks.size)

        // Stale first request callback fails; must not clear pendingAction or set error for request 2.
        callbacks[0](Result.failure(GatewayException(500, "old_failure")))
        assertEquals("p2", actions.pendingAction)
        assertNull(actions.error)

        // Current request callback succeeds.
        callbacks[1](Result.success(listOf(plugin2)))
        assertNull(actions.pendingAction)
        assertNull(actions.error)

        // In-flight request invalidated on dispose drops late failure.
        actions.run(action = "refresh_catalog", runnerId = "r-a", runnerOnline = true)
        assertEquals("refresh_catalog", actions.pendingAction)
        actions.invalidate()
        assertNull(actions.pendingAction)
        callbacks[2](Result.failure(GatewayException(503, "late_error")))
        assertNull(actions.error)
    }

    @Test
    fun `SettingsPluginActions clears uninstall sheet on switch and blocks offline or unscoped actions`() {
        var invocations = 0
        val capturedCalls = mutableListOf<Triple<String, String, String?>>()
        val actions =
            SettingsPluginActions { runnerId, action, pluginId, _, _, onResult ->
                invocations += 1
                capturedCalls += Triple(runnerId, action, pluginId)
                onResult(Result.success(emptyList()))
            }
        val pluginA = testPlugin("alpha", runnerId = "r-a")

        // Null runnerId is rejected without invoking executor.
        actions.run(action = "toggle", runnerId = null, plugin = pluginA, enabled = false, runnerOnline = true)
        assertEquals(0, invocations)
        assertNotNull(actions.error)

        // Offline host is rejected without invoking executor.
        actions.syncRunner("r-a", online = true)
        actions.requestUninstall(pluginA, runnerId = "r-a", runnerOnline = false)
        assertNull(actions.pendingUninstall)
        actions.run(action = "toggle", runnerId = "r-a", plugin = pluginA, enabled = false, runnerOnline = false)
        assertEquals(0, invocations)
        assertNotNull(actions.error)

        // Uninstall sheet opens on online host and clears on host switch.
        actions.requestUninstall(pluginA, runnerId = "r-a", runnerOnline = true)
        assertEquals("alpha", actions.pendingUninstall?.plugin?.id)
        actions.syncRunner("r-b", online = true)
        assertNull(actions.pendingUninstall)

        // Confirmed uninstall executes against the bound runner only.
        actions.requestUninstall(pluginA, runnerId = "r-b", runnerOnline = true)
        actions.confirmUninstall(runnerOnline = true)
        assertNull(actions.pendingUninstall)
        assertEquals(listOf(Triple("r-b", "uninstall", "alpha")), capturedCalls)
    }

    @Test
    fun `mergeRunnerPluginActionState updates only target runner snapshot and leaves others untouched`() {
        val pluginAEnabled = testPlugin("shared-plugin", enabled = true, runnerId = "r-a")
        val pluginBEnabled = testPlugin("shared-plugin", enabled = true, runnerId = "r-b")
        val pluginBExtra = testPlugin("only-on-b", enabled = false, runnerId = "r-b")
        val state =
            AppUiState(
                snapshot =
                    Snapshot.Empty.copy(
                        hosts = listOf(testHost("r-a", "Host A"), testHost("r-b", "Host B")),
                    ),
                plugins = listOf(pluginAEnabled, pluginBExtra),
                pluginRunners =
                    listOf(
                        testRunnerSnapshot("r-a", listOf(pluginAEnabled)),
                        testRunnerSnapshot("r-b", listOf(pluginBEnabled, pluginBExtra)),
                    ),
            )

        val updatedA = listOf(pluginAEnabled.copy(enabled = false))
        val (nextRunners, _) = mergeRunnerPluginActionState(state, "r-a", updatedA)

        val snapA = nextRunners.first { it.runnerId == "r-a" }
        val snapB = nextRunners.first { it.runnerId == "r-b" }
        assertEquals(false, snapA.plugins.single().enabled)
        assertEquals(listOf(pluginBEnabled, pluginBExtra), snapB.plugins)
    }

    @Test
    fun `mergeRunnerPluginActionState appends new runner snapshot without modifying existing snapshots`() {
        val pluginA = testPlugin("alpha", enabled = true, runnerId = "r-a")
        val pluginC = testPlugin("gamma", enabled = true, runnerId = "r-c")
        val state =
            AppUiState(
                snapshot =
                    Snapshot.Empty.copy(
                        hosts = listOf(testHost("r-a", "Host A"), testHost("r-c", "Host C")),
                    ),
                pluginRunners = listOf(testRunnerSnapshot("r-a", listOf(pluginA))),
            )

        val (nextRunners, _) = mergeRunnerPluginActionState(state, "r-c", listOf(pluginC))

        assertEquals(listOf("r-a", "r-c"), nextRunners.map { it.runnerId })
        assertEquals(listOf(pluginA), nextRunners.first { it.runnerId == "r-a" }.plugins)
        assertEquals(listOf(pluginC), nextRunners.first { it.runnerId == "r-c" }.plugins)
    }

    @Test
    fun `SettingsPluginActions blocks uninstall request and confirmation when canMutatePlugins is false on online host`() {
        var invocations = 0
        val actions =
            SettingsPluginActions { _, _, _, _, _, onResult ->
                invocations += 1
                onResult(Result.success(emptyList()))
            }
        val pluginA = testPlugin("alpha", runnerId = "r-online")

        // Online host without plugin snapshot or pluginsV2=true has canMutatePlugins = false.
        val onlineHostMissingSnapshot = testHost("r-online", online = true)
        val blockedGate = evaluatePluginHostGate(onlineHostMissingSnapshot, runnerSnapshot = null)
        assertEquals(PluginHostBlockReason.MISSING_SNAPSHOT, blockedGate.blockReason)
        assertEquals(false, blockedGate.canMutatePlugins)

        actions.syncRunner(onlineHostMissingSnapshot.runnerId, onlineHostMissingSnapshot.online)
        actions.requestUninstall(pluginA, onlineHostMissingSnapshot.runnerId, runnerOnline = blockedGate.canMutatePlugins)
        assertNull(actions.pendingUninstall)
        assertNotNull(actions.error)
        assertEquals(0, invocations)

        // When gate initially allows mutation and then flips to unsupported on an online host,
        // confirmUninstall gated by canMutatePlugins must block execution.
        val unsupportedHost = onlineHostMissingSnapshot.copy(pluginsV2 = false)
        val unsupportedGate = evaluatePluginHostGate(unsupportedHost, runnerSnapshot = null)
        assertEquals(PluginHostBlockReason.UNSUPPORTED_HOST, unsupportedGate.blockReason)
        assertEquals(false, unsupportedGate.canMutatePlugins)

        actions.requestUninstall(pluginA, onlineHostMissingSnapshot.runnerId, runnerOnline = true)
        assertEquals("alpha", actions.pendingUninstall?.plugin?.id)
        actions.confirmUninstall(runnerOnline = unsupportedGate.canMutatePlugins)
        assertNull(actions.pendingUninstall)
        assertNotNull(actions.error)
        assertEquals(0, invocations)
    }
}
