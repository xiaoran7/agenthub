package com.agentplatform.mobile.ui

import com.agentplatform.mobile.data.AgentPlugin
import com.agentplatform.mobile.data.AvailableAgent
import com.agentplatform.mobile.data.EngineKind
import com.agentplatform.mobile.data.HostDevice
import com.agentplatform.mobile.data.HostHello
import com.agentplatform.mobile.data.PluginCapabilities
import com.agentplatform.mobile.data.RunnerPluginSnapshot
import com.agentplatform.mobile.data.SessionWireFastParser
import com.agentplatform.mobile.data.mergeHostHello
import java.nio.charset.StandardCharsets
import org.json.JSONObject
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
        minRunnerVersion: String? = null,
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
            minRunnerVersion = minRunnerVersion,
        )

    private fun host(
        runnerId: String = "r1",
        online: Boolean = true,
        revoked: Boolean = false,
        pluginsV2: Boolean? = null,
        helloPlugins: List<AgentPlugin> = emptyList(),
        runnerVersion: String? = null,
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
                    runnerVersion = runnerVersion,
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

    @Test
    fun `PluginCapabilities parse applies category-aware defaults and honors explicit overrides`() {
        // Backward-compatible single-argument parse defaults to agent chat capabilities.
        val legacyDefault = PluginCapabilities.parse(null)
        assertTrue(legacyDefault.discover && legacyDefault.launch && legacyDefault.resume && legacyDefault.models && legacyDefault.history)
        assertFalse(legacyDefault.approvals)

        // Explicit agent category defaults chat capabilities to true and approvals to false.
        val agentOmitted = PluginCapabilities.parse(null, "agent")
        assertTrue(agentOmitted.discover && agentOmitted.launch && agentOmitted.resume && agentOmitted.models && agentOmitted.history)
        assertFalse(agentOmitted.approvals)

        val agentOverride = PluginCapabilities.parse(JSONObject().put("launch", false).put("approvals", true), " Agent ")
        assertTrue(agentOverride.discover)
        assertFalse(agentOverride.launch)
        assertTrue(agentOverride.resume && agentOverride.models && agentOverride.history)
        assertTrue(agentOverride.approvals)

        // Gateway and tool categories default all chat capabilities to false when omitted.
        for (nonAgentCategory in listOf("gateway", "tool", "GATEWAY", " Tool ")) {
            val omitted = PluginCapabilities.parse(null, nonAgentCategory)
            assertFalse(omitted.discover)
            assertFalse(omitted.launch)
            assertFalse(omitted.resume)
            assertFalse(omitted.models)
            assertFalse(omitted.history)
            assertFalse(omitted.approvals)

            val emptyObj = PluginCapabilities.parse(JSONObject(), nonAgentCategory)
            assertFalse(emptyObj.discover)
            assertFalse(emptyObj.launch)
            assertFalse(emptyObj.resume)
            assertFalse(emptyObj.models)
            assertFalse(emptyObj.history)
            assertFalse(emptyObj.approvals)
        }

        // Explicit booleans in JSON still override non-agent category defaults.
        val toolOverride =
            PluginCapabilities.parse(
                JSONObject().put("discover", true).put("launch", true).put("approvals", true),
                "tool",
            )
        assertTrue(toolOverride.discover)
        assertTrue(toolOverride.launch)
        assertFalse(toolOverride.resume)
        assertFalse(toolOverride.models)
        assertFalse(toolOverride.history)
        assertTrue(toolOverride.approvals)

        val gatewayOverride = PluginCapabilities.parse(JSONObject().put("models", true), "gateway")
        assertFalse(gatewayOverride.discover)
        assertFalse(gatewayOverride.launch)
        assertTrue(gatewayOverride.models)
        assertFalse(gatewayOverride.approvals)
    }

    @Test
    fun `AgentPlugin parse and EngineKind launchableAgents exclude gateway and tool plugins even with launch override`() {
        fun parsedPlugin(
            id: String,
            category: String,
            capabilities: JSONObject? = null,
        ): AgentPlugin {
            val json =
                JSONObject()
                    .put("id", id)
                    .put("name", id)
                    .put("category", category)
                    .put("installed", true)
                    .put("enabled", true)
                    .put("available", true)
                    .put("runtimeStatus", "ready")
            if (capabilities != null) {
                json.put("capabilities", capabilities)
            }
            return requireNotNull(AgentPlugin.parse(json))
        }

        val agentDefault = parsedPlugin("acp-agent", "agent")
        val agentNoLaunch = parsedPlugin("acp-no-launch", "agent", JSONObject().put("launch", false))
        val gatewayDefault = parsedPlugin("gw-default", "gateway")
        val gatewayForcedLaunch = parsedPlugin("gw-launch", "gateway", JSONObject().put("launch", true))
        val toolDefault = parsedPlugin("tool-default", "tool")
        val toolForcedLaunch = parsedPlugin("tool-launch", "tool", JSONObject().put("launch", true))

        assertTrue(agentDefault.capabilities.launch)
        assertFalse(agentNoLaunch.capabilities.launch)
        assertFalse(gatewayDefault.capabilities.launch)
        assertTrue(gatewayForcedLaunch.capabilities.launch)
        assertFalse(toolDefault.capabilities.launch)
        assertTrue(toolForcedLaunch.capabilities.launch)
        val gate = evaluatePluginHostGate(host(pluginsV2 = true), null)
        for (nonAgent in listOf(gatewayForcedLaunch, toolForcedLaunch)) {
            val row = evaluatePluginRowGate(gate, nonAgent.copy(capabilities = PluginCapabilities.Default))
            assertTrue(row.canToggle)
            assertFalse(row.canLaunch || row.canResume || row.canDiscover)
        }

        val allPlugins =
            listOf(
                agentDefault,
                agentNoLaunch,
                gatewayDefault,
                gatewayForcedLaunch,
                toolDefault,
                toolForcedLaunch,
            )

        val launchableWires = EngineKind.launchableAgents(allPlugins).map { it.wire }
        assertTrue("acp-agent" in launchableWires)
        assertFalse("acp-no-launch" in launchableWires)
        assertFalse("gw-default" in launchableWires)
        assertFalse("gw-launch" in launchableWires)
        assertFalse("tool-default" in launchableWires)
        assertFalse("tool-launch" in launchableWires)

        // Probed host listing non-agent plugins as launchable must still filter them out.
        val probedHost =
            HostDevice(
                runnerId = "r-probed",
                online = true,
                revoked = false,
                hello =
                    HostHello.Empty.copy(
                        hostGeneration = "g1",
                        availableAgents =
                            listOf(
                                AvailableAgent("codex", "Codex", "native", available = true, launchable = true),
                                AvailableAgent("acp-agent", "ACP Agent", "plugin", available = true, launchable = true),
                                AvailableAgent("tool-launch", "Tool Launch", "plugin", available = true, launchable = true),
                                AvailableAgent("gw-launch", "Gateway Launch", "plugin", available = true, launchable = true),
                            ),
                        plugins = allPlugins,
                    ),
            )
        val resolvedWires = EngineKind.resolveAvailableAgents(probedHost, allPlugins).map { it.wire }
        assertEquals(listOf("codex", "acp-agent"), resolvedWires)
    }

    @Test
    fun `evaluatePluginRowGate blocks incompatible installs, preserves toggle and uninstall, and recomputes on workstation switch`() {
        val olderHost = host(runnerId = "r-old", online = true, pluginsV2 = true, runnerVersion = "2.8.81")
        val prereleaseHost = host(runnerId = "r-rc", online = true, pluginsV2 = true, runnerVersion = "2.9.0-rc.1")
        val compatibleHost = host(runnerId = "r-new", online = true, pluginsV2 = true, runnerVersion = "2.9.0")
        val unknownHost = host(runnerId = "r-unknown", online = true, pluginsV2 = true, runnerVersion = null)

        val catalogPlugin = plugin(id = "acp-v29", installed = false, enabled = false, minRunnerVersion = "v2.9.0")
        val installedPlugin = plugin(id = "acp-v29-installed", installed = true, enabled = true, minRunnerVersion = "2.9.0")

        val oldHostGate = evaluatePluginHostGate(olderHost, null)
        assertEquals("2.8.81", oldHostGate.runnerVersion)
        val oldRow = evaluatePluginRowGate(oldHostGate, catalogPlugin)
        assertFalse(oldRow.canInstall)
        assertEquals(PluginCompatibilityStatus.INCOMPATIBLE, oldRow.compatibility.status)
        assertTrue(oldRow.upgradeHint?.contains("v2.8.81") == true)
        assertTrue(oldRow.upgradeHint?.contains("v2.9.0") == true)

        // Installed plugins still allow toggle and uninstall when host gate permits mutations.
        val oldInstalledRow = evaluatePluginRowGate(oldHostGate, installedPlugin)
        assertFalse(oldInstalledRow.canInstall)
        assertTrue(oldInstalledRow.canToggle)
        assertTrue(oldInstalledRow.canUninstall)

        // Prerelease below release is incompatible.
        val rcRow = evaluatePluginRowGate(evaluatePluginHostGate(prereleaseHost, null), catalogPlugin)
        assertFalse(rcRow.canInstall)
        assertEquals(PluginCompatibilityStatus.INCOMPATIBLE, rcRow.compatibility.status)

        // Switching workstation to a compatible host enables install and clears upgrade hint.
        val newHostGate = evaluatePluginHostGate(compatibleHost, null)
        assertEquals("2.9.0", newHostGate.runnerVersion)
        val newRow = evaluatePluginRowGate(newHostGate, catalogPlugin)
        assertTrue(newRow.canInstall)
        assertEquals(PluginCompatibilityStatus.COMPATIBLE, newRow.compatibility.status)
        assertNull(newRow.upgradeHint)

        // Unknown runner version stays non-blocking so server-side Runner check remains authoritative.
        val unknownRow = evaluatePluginRowGate(evaluatePluginHostGate(unknownHost, null), catalogPlugin)
        assertTrue(unknownRow.canInstall)
        assertEquals(PluginCompatibilityStatus.UNKNOWN, unknownRow.compatibility.status)
        assertNull(unknownRow.upgradeHint)
    }

    @Test
    fun `HostHello, SessionWireFastParser, AgentPlugin, and mergeHostHello parse and preserve version fields`() {
        val hostJson =
            JSONObject()
                .put("runner_id", "runner-ver")
                .put("online", true)
                .put(
                    "hello",
                    JSONObject()
                        .put("host_generation", "gen-1")
                        .put("runner_version", "2.8.81"),
                )
        val domHost = requireNotNull(HostDevice.parse(hostJson))
        val fastHost =
            requireNotNull(
                SessionWireFastParser.parseHostDeviceBytes(
                    hostJson.toString().toByteArray(StandardCharsets.UTF_8),
                ),
            )
        assertEquals("2.8.81", domHost.hello?.runnerVersion)
        assertEquals("2.8.81", fastHost.hello?.runnerVersion)
        assertEquals(domHost, fastHost)

        val camelPlugin =
            requireNotNull(
                AgentPlugin.parse(
                    JSONObject()
                        .put("id", "p-camel")
                        .put("name", "Camel")
                        .put("minRunnerVersion", "2.9.0"),
                ),
            )
        assertEquals("2.9.0", camelPlugin.minRunnerVersion)

        val snakePlugin =
            requireNotNull(
                AgentPlugin.parse(
                    JSONObject()
                        .put("id", "p-snake")
                        .put("name", "Snake")
                        .put("min_runner_version", "v2.9.1"),
                ),
            )
        assertEquals("v2.9.1", snakePlugin.minRunnerVersion)

        // mergeHostHello preserves cachedFull.runnerVersion when fresh omits or blanks it.
        val cached = HostHello.Empty.copy(hostGeneration = "g1", runnerVersion = "2.8.81")
        val freshMissing = HostHello.Empty.copy(hostGeneration = "g2", runnerVersion = null)
        val freshBlank = HostHello.Empty.copy(hostGeneration = "g2", runnerVersion = "   ")
        val freshUpdated = HostHello.Empty.copy(hostGeneration = "g3", runnerVersion = "2.9.0")

        assertEquals("2.8.81", mergeHostHello(freshMissing, cached)?.runnerVersion)
        assertEquals("2.8.81", mergeHostHello(freshBlank, cached)?.runnerVersion)
        assertEquals("2.9.0", mergeHostHello(freshUpdated, cached)?.runnerVersion)
    }
}
