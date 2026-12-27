package com.agentplatform.mobile.ui

import com.agentplatform.mobile.data.AgentPlugin
import com.agentplatform.mobile.data.HostDevice
import com.agentplatform.mobile.data.HostHello
import com.agentplatform.mobile.data.PluginCapabilities
import com.agentplatform.mobile.data.RunnerPluginSnapshot
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class PluginHostGateTest {

    private fun plugin(
        id: String = "acp-demo",
        installed: Boolean = true,
        enabled: Boolean = true,
        runnerId: String? = null,
        capabilities: PluginCapabilities = PluginCapabilities.Default,
    ) =
        AgentPlugin(
            id = id,
            name = "Demo",
            version = "1.0.0",
            description = "Demo",
            category = "agent",
            enabled = enabled,
            installed = installed,
            available = true,
            runtimeStatus = if (enabled) "ready" else "disabled",
            error = null,
            capabilities = capabilities,
            runnerId = runnerId,
        )

    private fun host(
        runnerId: String = "r1",
        online: Boolean = true,
        revoked: Boolean = false,
        pluginsV2: Boolean? = null,
        helloPlugins: List<AgentPlugin> = emptyList(),
    ) =
        HostDevice(
            runnerId = runnerId,
            online = online,
            revoked = revoked,
            hello =
                HostHello(
                    hostGeneration = "g1",
                    deviceName = "PC",
                    provider = "codex",
                    workspaces = emptyList(),
                    candidates = emptyList(),
                    pendingApprovals = 0,
                    pendingQuestions = 0,
                    plugins = helloPlugins,
                ),
            pluginsV2 = pluginsV2,
        )

    @Test
    fun `evaluatePluginHostGate blocks null, revoked, offline, and pluginsV2 false hosts`() {
        val noHost = evaluatePluginHostGate(null, null)
        assertEquals(PluginHostBlockReason.NO_HOST, noHost.blockReason)
        assertFalse(noHost.canRefreshCatalog)
        assertFalse(noHost.canMutatePlugins)
        assertNotNull(noHost.readOnlyNotice)

        val revoked = evaluatePluginHostGate(host(online = true, revoked = true, pluginsV2 = true), null)
        assertEquals(PluginHostBlockReason.REVOKED, revoked.blockReason)
        assertFalse(revoked.canRefreshCatalog)
        assertFalse(revoked.canMutatePlugins)

        val offline = evaluatePluginHostGate(host(online = false, revoked = false, pluginsV2 = true), null)
        assertEquals(PluginHostBlockReason.OFFLINE, offline.blockReason)
        assertFalse(offline.canRefreshCatalog)
        assertFalse(offline.canMutatePlugins)

        val snap = RunnerPluginSnapshot("r1", "PC", true, null, null, listOf(plugin()))
        val unsupported = evaluatePluginHostGate(host(online = true, revoked = false, pluginsV2 = false), snap)
        assertEquals(PluginHostBlockReason.UNSUPPORTED_HOST, unsupported.blockReason)
        assertFalse(unsupported.canRefreshCatalog)
        assertFalse(unsupported.canMutatePlugins)
        assertNotNull(unsupported.readOnlyNotice)
    }

    @Test
    fun `evaluatePluginHostGate supports current main hosts with null pluginsV2 once snapshot or hello plugins exist`() {
        val onlineWithoutSignal = evaluatePluginHostGate(host(online = true, pluginsV2 = null), null)
        assertEquals(PluginHostBlockReason.MISSING_SNAPSHOT, onlineWithoutSignal.blockReason)
        assertTrue(onlineWithoutSignal.canRefreshCatalog)
        assertFalse(onlineWithoutSignal.canMutatePlugins)
        assertNotNull(onlineWithoutSignal.readOnlyNotice)

        val snap = RunnerPluginSnapshot("r1", "PC", true, null, null, emptyList())
        val withSnapshot = evaluatePluginHostGate(host(online = true, pluginsV2 = null), snap)
        assertNull(withSnapshot.blockReason)
        assertNull(withSnapshot.readOnlyNotice)
        assertTrue(withSnapshot.canRefreshCatalog)
        assertTrue(withSnapshot.canMutatePlugins)

        val withHelloPlugins =
            evaluatePluginHostGate(
                host(online = true, pluginsV2 = null, helloPlugins = listOf(plugin())),
                null,
            )
        assertNull(withHelloPlugins.blockReason)
        assertTrue(withHelloPlugins.canMutatePlugins)

        val explicitV2 = evaluatePluginHostGate(host(online = true, pluginsV2 = true), null)
        assertNull(explicitV2.blockReason)
        assertTrue(explicitV2.canRefreshCatalog)
        assertTrue(explicitV2.canMutatePlugins)
    }

    @Test
    fun `evaluatePluginRowGate reflects host gate, install state, and plugin capabilities`() {
        val allowedHost = evaluatePluginHostGate(host(online = true, pluginsV2 = true), null)
        val installedRow =
            evaluatePluginRowGate(
                allowedHost,
                plugin(
                    installed = true,
                    enabled = true,
                    capabilities = PluginCapabilities(discover = true, launch = false, resume = true),
                ),
            )
        assertFalse(installedRow.canInstall)
        assertTrue(installedRow.canToggle)
        assertTrue(installedRow.canUninstall)
        assertTrue(installedRow.canDiscover)
        assertFalse(installedRow.canLaunch)
        assertTrue(installedRow.canResume)

        val uninstalledRow = evaluatePluginRowGate(allowedHost, plugin(installed = false, enabled = false))
        assertTrue(uninstalledRow.canInstall)
        assertFalse(uninstalledRow.canToggle)
        assertFalse(uninstalledRow.canUninstall)
        assertFalse(uninstalledRow.canLaunch)

        val offlineHost = evaluatePluginHostGate(host(online = false, pluginsV2 = true), null)
        val offlineRow = evaluatePluginRowGate(offlineHost, plugin(installed = true, enabled = true))
        assertFalse(offlineRow.canInstall)
        assertFalse(offlineRow.canToggle)
        assertFalse(offlineRow.canUninstall)
        assertFalse(offlineRow.canLaunch)
        assertEquals(PluginHostBlockReason.OFFLINE, offlineRow.blockReason)
    }

    @Test
    fun `settings host resolution prefers manageable host and isolates per-plugin offline host`() {
        val offlineHost = host(runnerId = "r-off", online = false, pluginsV2 = null)
        val unsupportedHost = host(runnerId = "r-legacy", online = true, pluginsV2 = false)
        val onlineHost = host(runnerId = "r-ok", online = true, pluginsV2 = null)
        val runners =
            listOf(
                RunnerPluginSnapshot("r-ok", "Online", true, null, null, listOf(plugin("p-ok", runnerId = "r-ok"))),
                RunnerPluginSnapshot("r-off", "Offline", false, null, null, listOf(plugin("p-off", runnerId = "r-off"))),
            )

        val screenGate = resolveSettingsPluginHostGate(listOf(offlineHost, unsupportedHost, onlineHost), runners)
        assertEquals("r-ok", screenGate.targetRunnerId)
        assertTrue(screenGate.canMutatePlugins)

        val offlinePluginTarget =
            resolvePluginTargetHost(
                plugin = plugin("p-off", runnerId = "r-off"),
                fallbackRunnerId = screenGate.targetRunnerId,
                hosts = listOf(offlineHost, onlineHost),
                pluginRunners = runners,
            )
        assertEquals("r-off", offlinePluginTarget?.runnerId)
        val offlineRowGate =
            evaluatePluginRowGate(
                evaluatePluginHostGate(offlinePluginTarget, runners.first { it.runnerId == "r-off" }),
                plugin("p-off", runnerId = "r-off"),
            )
        assertFalse(offlineRowGate.canToggle)
        assertFalse(offlineRowGate.canUninstall)

        val onlyUnsupported = resolveSettingsPluginHostGate(listOf(offlineHost, unsupportedHost), emptyList())
        assertEquals(PluginHostBlockReason.UNSUPPORTED_HOST, onlyUnsupported.blockReason)
        assertFalse(onlyUnsupported.canRefreshCatalog)
        assertFalse(onlyUnsupported.canMutatePlugins)
    }

    @Test
    fun `resolvePluginTargetHost refuses fallback to online runner B when owned runner A is removed`() {
        val onlineHostB = host(runnerId = "runner-b", online = true, pluginsV2 = true)
        val sameIdPluginOnB = plugin(id = "acp-shared", installed = true, enabled = true, runnerId = "runner-b")
        val runnersWithB =
            listOf(
                RunnerPluginSnapshot("runner-b", "Host B", true, null, null, listOf(sameIdPluginOnB)),
            )

        // Plugin explicitly belongs to removed runner-a; must NOT fall back to online runner-b.
        val pluginOwnedByRemovedA = plugin(id = "acp-shared", installed = true, enabled = true, runnerId = "runner-a")
        val targetForOwnedA =
            resolvePluginTargetHost(
                plugin = pluginOwnedByRemovedA,
                fallbackRunnerId = onlineHostB.runnerId,
                hosts = listOf(onlineHostB),
                pluginRunners = runnersWithB,
            )
        assertNull(targetForOwnedA)
        val hostGateForRemovedA = evaluatePluginHostGate(targetForOwnedA, null)
        assertEquals(PluginHostBlockReason.NO_HOST, hostGateForRemovedA.blockReason)
        assertNull(hostGateForRemovedA.targetRunnerId)
        assertFalse(hostGateForRemovedA.canMutatePlugins)
        val rowGateForRemovedA = evaluatePluginRowGate(hostGateForRemovedA, pluginOwnedByRemovedA)
        assertNull(rowGateForRemovedA.targetRunnerId)
        assertFalse(rowGateForRemovedA.canInstall)
        assertFalse(rowGateForRemovedA.canToggle)
        assertFalse(rowGateForRemovedA.canUninstall)

        // Ownership inferred from stale runner-a snapshot must also return null when runner-a is removed.
        val snapshotOwnedPlugin = plugin(id = "acp-only-a", installed = true, enabled = true, runnerId = null)
        val staleRunners =
            listOf(
                RunnerPluginSnapshot("runner-a", "Host A", false, null, null, listOf(snapshotOwnedPlugin)),
                RunnerPluginSnapshot("runner-b", "Host B", true, null, null, listOf(sameIdPluginOnB)),
            )
        assertNull(
            resolvePluginTargetHost(
                plugin = snapshotOwnedPlugin,
                fallbackRunnerId = onlineHostB.runnerId,
                hosts = listOf(onlineHostB),
                pluginRunners = staleRunners,
            ),
        )

        // Frozen fallbackRunnerId (e.g. pendingUninstall for runner-a) must return null once runner-a disappears.
        assertNull(
            resolvePluginTargetHost(
                plugin = plugin(id = "acp-untagged", installed = true, enabled = true, runnerId = null),
                fallbackRunnerId = "runner-a",
                hosts = listOf(onlineHostB),
                pluginRunners = runnersWithB,
            ),
        )

        // Only unattributed plugins (no plugin.runnerId, no snapshot match, no fallbackRunnerId) pick default host B.
        val unattributedPlugin = plugin(id = "acp-catalog-item", installed = false, enabled = false, runnerId = null)
        val defaultTarget =
            resolvePluginTargetHost(
                plugin = unattributedPlugin,
                fallbackRunnerId = null,
                hosts = listOf(onlineHostB),
                pluginRunners = runnersWithB,
            )
        assertEquals("runner-b", defaultTarget?.runnerId)
    }
}
