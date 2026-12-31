package com.agentplatform.mobile.ui

import com.agentplatform.mobile.data.AgentPlugin
import com.agentplatform.mobile.data.GatewayException
import com.agentplatform.mobile.data.HostDevice
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.assertNotNull
import org.junit.Test

class SettingsPluginsTest {
    private data class CapturedAction(
        val runnerId: String,
        val action: String,
        val pluginId: String?,
        val enabled: Boolean?,
        val registryUrl: String?,
        val onResult: (Result<List<AgentPlugin>>) -> Unit,
    )

    private class FakePluginActionDispatcher : PluginActionDispatcher {
        val actions = mutableListOf<CapturedAction>()
        val loadPluginsCalls = mutableListOf<Boolean>()

        override fun performPluginAction(
            runnerId: String,
            action: String,
            pluginId: String?,
            enabled: Boolean?,
            registryUrl: String?,
            onResult: (Result<List<AgentPlugin>>) -> Unit,
        ) {
            actions += CapturedAction(runnerId, action, pluginId, enabled, registryUrl, onResult)
        }

        override fun loadPlugins(force: Boolean) {
            loadPluginsCalls += force
        }
    }

    private fun samplePlugin(
        id: String = "gemini-cli",
        enabled: Boolean = true,
        installed: Boolean = true,
    ) = AgentPlugin(
        id = id,
        name = id,
        displayName = "Gemini CLI",
        version = "1.2.0",
        description = "ACP adapter",
        category = "acp",
        enabled = enabled,
        installed = installed,
        installedVersion = if (installed) "1.2.0" else null,
        available = true,
        runtimeStatus = if (installed) "ready" else "not_installed",
        error = null,
    )

    @Test
    fun `switching workstation isolates pending action, error, and uninstall sheet`() {
        val dispatcher = FakePluginActionDispatcher()
        val actions = SettingsPluginActions(dispatcher)
        val plugin = samplePlugin()

        actions.syncRunner("host-a", online = true)
        actions.requestUninstall(plugin, "host-a", runnerOnline = true)
        assertEquals(PendingPluginUninstall(plugin, "host-a"), actions.pendingUninstall)

        actions.run("install", "host-a", plugin)
        assertEquals(plugin.id, actions.pendingAction)
        assertEquals(1, dispatcher.actions.size)

        actions.syncRunner("host-b", online = true)
        assertNull(actions.pendingAction)
        assertNull(actions.error)
        assertNull(actions.pendingUninstall)
    }

    @Test
    fun `stale Host A callback is ignored after switching to Host B`() {
        val dispatcher = FakePluginActionDispatcher()
        val actions = SettingsPluginActions(dispatcher)
        val pluginA = samplePlugin("plugin-a")
        val pluginB = samplePlugin("plugin-b")

        actions.syncRunner("host-a", online = true)
        actions.run("install", "host-a", pluginA)
        val hostACallback = dispatcher.actions.single().onResult

        actions.syncRunner("host-b", online = true)
        actions.run("toggle", "host-b", pluginB, enabled = false)
        assertEquals("plugin-b", actions.pendingAction)

        // Late failure from Host A must not clear Host B's pendingAction or set an error.
        hostACallback(Result.failure(GatewayException(403, "plugin_permission_denied")))
        assertEquals("plugin-b", actions.pendingAction)
        assertNull(actions.error)

        // Host B's own completion clears pendingAction cleanly.
        dispatcher.actions[1].onResult(Result.success(listOf(pluginB.copy(enabled = false))))
        assertNull(actions.pendingAction)
        assertNull(actions.error)
    }

    @Test
    fun `offline action gating blocks dispatch and surfaces offline error`() {
        val dispatcher = FakePluginActionDispatcher()
        val actions = SettingsPluginActions(dispatcher)
        val plugin = samplePlugin()

        actions.syncRunner("host-a", online = false)
        actions.run("install", "host-a", plugin)
        assertTrue(dispatcher.actions.isEmpty())
        assertNull(actions.pendingAction)
        assertEquals(OFFLINE_PLUGIN_ACTION_ERROR, actions.error)

        // Explicit runnerOnline = false also gates actions even without prior syncRunner.
        val unscoped = SettingsPluginActions(dispatcher)
        unscoped.run("refresh_catalog", "host-b", runnerOnline = false)
        assertTrue(dispatcher.actions.isEmpty())
        assertEquals(OFFLINE_PLUGIN_ACTION_ERROR, unscoped.error)

        // Null runnerId for non-toggle actions also sets offline error without dispatch.
        unscoped.run("install", null, plugin)
        assertTrue(dispatcher.actions.isEmpty())
        assertEquals(OFFLINE_PLUGIN_ACTION_ERROR, unscoped.error)
    }

    @Test
    fun `disconnect dismisses pending uninstall sheet and blocks confirm`() {
        val dispatcher = FakePluginActionDispatcher()
        val actions = SettingsPluginActions(dispatcher)
        val plugin = samplePlugin()

        actions.syncRunner("host-a", online = true)
        actions.requestUninstall(plugin, "host-a", runnerOnline = true)
        assertEquals(PendingPluginUninstall(plugin, "host-a"), actions.pendingUninstall)

        // Going offline dismisses the pending uninstall confirmation sheet.
        actions.syncRunner("host-a", online = false)
        assertNull(actions.pendingUninstall)

        // Confirming after dismissal is a no-op; requesting uninstall while offline is blocked.
        actions.confirmUninstall(runnerOnline = false)
        assertTrue(dispatcher.actions.isEmpty())

        actions.requestUninstall(plugin, "host-a", runnerOnline = false)
        assertNull(actions.pendingUninstall)
        assertEquals(OFFLINE_PLUGIN_ACTION_ERROR, actions.error)
    }

    @Test
    fun `reconnect clears prior error and triggers forced plugin catalog reload`() {
        val dispatcher = FakePluginActionDispatcher()
        val actions = SettingsPluginActions(dispatcher)
        val plugin = samplePlugin()

        actions.syncRunner("host-a", online = false)
        actions.run("install", "host-a", plugin)
        assertEquals(OFFLINE_PLUGIN_ACTION_ERROR, actions.error)
        assertTrue(dispatcher.loadPluginsCalls.isEmpty())

        // Redundant offline sync does not reload or clear error.
        actions.syncRunner("host-a", online = false)
        assertEquals(OFFLINE_PLUGIN_ACTION_ERROR, actions.error)
        assertTrue(dispatcher.loadPluginsCalls.isEmpty())

        // Reconnect clears error and forces catalog reload.
        actions.syncRunner("host-a", online = true)
        assertNull(actions.error)
        assertEquals(listOf(true), dispatcher.loadPluginsCalls)

        // Redundant online sync does not trigger extra reloads.
        actions.syncRunner("host-a", online = true)
        assertEquals(listOf(true), dispatcher.loadPluginsCalls)
    }

    @Test
    fun `plugin_permission_denied surfaces actionable permission error text`() {
        val dispatcher = FakePluginActionDispatcher()
        val actions = SettingsPluginActions(dispatcher)
        val plugin = samplePlugin()

        actions.syncRunner("host-a", online = true)
        actions.run("uninstall", "host-a", plugin)
        assertEquals(plugin.id, actions.pendingAction)

        dispatcher.actions.single().onResult(
            Result.failure(GatewayException(403, "plugin_permission_denied")),
        )
        assertNull(actions.pendingAction)
        assertEquals("当前账号没有执行该操作的权限。", actions.error)
    }

    @Test
    fun `confirmUninstall blocks dispatch and surfaces offline error when runner is already offline`() {
        val dispatcher = FakePluginActionDispatcher()
        val actions = SettingsPluginActions(dispatcher)
        val plugin = samplePlugin()

        actions.syncRunner("host-a", online = true)
        actions.requestUninstall(plugin, "host-a", runnerOnline = true)
        assertEquals(PendingPluginUninstall(plugin, "host-a"), actions.pendingUninstall)

        // Runner goes offline right as the user confirms uninstall (before syncRunner dismisses sheet).
        actions.confirmUninstall(runnerOnline = false)
        assertNull(actions.pendingUninstall)
        assertNull(actions.pendingAction)
        assertTrue(dispatcher.actions.isEmpty())
        assertEquals(OFFLINE_PLUGIN_ACTION_ERROR, actions.error)
    }

    @Test
    fun `confirmUninstall dispatches uninstall for frozen target when runner is online`() {
        val dispatcher = FakePluginActionDispatcher()
        val actions = SettingsPluginActions(dispatcher)
        val plugin = samplePlugin("grok-cli")

        actions.syncRunner("host-a", online = true)
        actions.requestUninstall(plugin, "host-a", runnerOnline = true)
        actions.confirmUninstall(runnerOnline = true)

        assertNull(actions.pendingUninstall)
        assertEquals("grok-cli", actions.pendingAction)
        assertEquals(1, dispatcher.actions.size)
        assertEquals("host-a", dispatcher.actions[0].runnerId)
        assertEquals("uninstall", dispatcher.actions[0].action)
        assertEquals("grok-cli", dispatcher.actions[0].pluginId)

        dispatcher.actions[0].onResult(Result.success(emptyList()))
        assertNull(actions.pendingAction)
        assertNull(actions.error)
    }

    @Test
    fun `resolveSettingsPluginRunnerState tracks online, offline, and revoked hosts for settings confirm gating`() {
        val dispatcher = FakePluginActionDispatcher()
        val actions = SettingsPluginActions(dispatcher)
        val pluginOnHostB = samplePlugin("plugin-b").copy(runnerId = "host-b")

        val initialState =
            resolveSettingsPluginRunnerState(
                listOf(
                    HostDevice(runnerId = "revoked-host", online = true, revoked = true, hello = null),
                    HostDevice(runnerId = "host-a", online = true, revoked = false, hello = null),
                    HostDevice(runnerId = "host-b", online = true, revoked = false, hello = null),
                ),
            )
        assertEquals("host-a", initialState.activeRunnerId)
        assertTrue(initialState.activeRunnerOnline)
        assertEquals("host-b", initialState.resolveRunnerId(pluginOnHostB))
        assertTrue(initialState.isRunnerOnline("host-b"))
        assertFalse(initialState.isRunnerOnline("revoked-host"))

        actions.syncRunner(initialState.activeRunnerId, initialState.activeRunnerOnline)
        actions.requestUninstall(pluginOnHostB, "host-b", runnerOnline = true)
        assertNull(actions.pendingUninstall)
        actions.syncRunner("host-b", online = true)
        actions.requestUninstall(
            plugin = pluginOnHostB,
            runnerId = initialState.resolveRunnerId(pluginOnHostB),
            runnerOnline = initialState.isRunnerOnline("host-b"),
        )
        assertEquals(PendingPluginUninstall(pluginOnHostB, "host-b"), actions.pendingUninstall)

        // Host B goes offline while Host A stays online; confirming uninstall must be gated offline.
        val hostBOfflineState =
            resolveSettingsPluginRunnerState(
                listOf(
                    HostDevice(runnerId = "host-a", online = true, revoked = false, hello = null),
                    HostDevice(runnerId = "host-b", online = false, revoked = false, hello = null),
                ),
            )
        assertFalse(hostBOfflineState.isRunnerOnline("host-b"))
        actions.confirmUninstall(runnerOnline = hostBOfflineState.isRunnerOnline("host-b"))
        assertNull(actions.pendingUninstall)
        assertTrue(dispatcher.actions.isEmpty())
        assertEquals(OFFLINE_PLUGIN_ACTION_ERROR, actions.error)

        // When all hosts go offline, activeRunnerId remains non-null with activeRunnerOnline = false.
        val allOfflineState =
            resolveSettingsPluginRunnerState(
                listOf(HostDevice(runnerId = "host-a", online = false, revoked = false, hello = null)),
            )
        assertNull(allOfflineState.onlineRunnerId)
        assertEquals("host-a", allOfflineState.activeRunnerId)
        assertFalse(allOfflineState.activeRunnerOnline)
    }

    @Test
    fun `toggle without runnerId is rejected`() {
        val dispatcher = FakePluginActionDispatcher()
        val actions = SettingsPluginActions(dispatcher)
        val plugin = samplePlugin("codex", enabled = true)

        actions.run("toggle", runnerId = null, plugin = plugin, enabled = false)
        assertNull(actions.pendingAction)
        assertTrue(dispatcher.actions.isEmpty())
        assertNotNull(actions.error)
    }

    @Test
    fun `partitionPlugins separates installed and available catalog plugins`() {
        val installedA = samplePlugin("installed-a", installed = true, enabled = true)
        val installedDisabled = samplePlugin("installed-b", installed = true, enabled = false)
        val catalogC = samplePlugin("catalog-c", installed = false, enabled = false)

        val sections = partitionPlugins(listOf(installedA, catalogC, installedDisabled))
        assertEquals(listOf("installed-a", "installed-b"), sections.installed.map { it.id })
        assertEquals(listOf("catalog-c"), sections.available.map { it.id })
    }

    @Test
    fun `countPluginsByCategory and filterPlugins match category, label, description, id, and aliases`() {
        val agentPlugin =
            samplePlugin("gemini-cli", installed = true).copy(
                displayName = "Gemini CLI",
                description = "Google coding assistant",
                category = "acp",
                aliases = listOf("gem"),
            )
        val gatewayPlugin =
            samplePlugin("magpie-gw", installed = true).copy(
                displayName = "Magpie 网关",
                description = "Model router proxy",
                category = "gateway",
            )
        val toolPlugin =
            samplePlugin("mcp-search", installed = false).copy(
                displayName = "Web Search",
                description = "Fetch web docs",
                category = "tool",
            )
        val all = listOf(agentPlugin, gatewayPlugin, toolPlugin)

        val counts = countPluginsByCategory(all)
        assertEquals(3, counts[PluginCategoryFilter.ALL])
        assertEquals(1, counts[PluginCategoryFilter.AGENT])
        assertEquals(1, counts[PluginCategoryFilter.GATEWAY])
        assertEquals(1, counts[PluginCategoryFilter.TOOL])

        assertEquals(listOf("magpie-gw"), filterPlugins(all, "", PluginCategoryFilter.GATEWAY).map { it.id })
        assertEquals(listOf("mcp-search"), filterPlugins(all, "docs", PluginCategoryFilter.ALL).map { it.id })
        assertEquals(listOf("gemini-cli"), filterPlugins(all, "gem", PluginCategoryFilter.AGENT).map { it.id })
        assertEquals(listOf("magpie-gw"), filterPlugins(all, "网关", PluginCategoryFilter.ALL).map { it.id })
        assertTrue(filterPlugins(all, "docs", PluginCategoryFilter.GATEWAY).isEmpty())
    }

    @Test
    fun `run forwards trimmed registryUrl and records receipts for set_registry and plugin actions`() {
        val dispatcher = FakePluginActionDispatcher()
        val actions = SettingsPluginActions(dispatcher)
        val plugin = samplePlugin("demo-plugin", installed = false, enabled = false)

        actions.syncRunner("host-a", online = true)
        actions.run(
            action = "set_registry",
            runnerId = "host-a",
            runnerOnline = true,
            registryUrl = "  https://plugins.example.com/registry.json  ",
        )
        assertEquals("set_registry", actions.pendingAction)
        assertEquals("https://plugins.example.com/registry.json", dispatcher.actions[0].registryUrl)
        dispatcher.actions[0].onResult(Result.success(listOf(plugin)))
        assertNull(actions.pendingAction)
        assertEquals("set_registry", actions.receipt?.action)
        assertNull(actions.receipt?.pluginId)
        assertTrue(actions.receipt?.message?.contains("自定义插件仓库") == true)

        // Resetting registry forwards null and records official default receipt.
        actions.run(action = "set_registry", runnerId = "host-a", runnerOnline = true, registryUrl = "   ")
        assertNull(dispatcher.actions[1].registryUrl)
        dispatcher.actions[1].onResult(Result.success(listOf(plugin)))
        assertEquals("set_registry", actions.receipt?.action)
        assertTrue(actions.receipt?.message?.contains("默认官方插件仓库") == true)

        // Installing a plugin records a plugin-scoped success receipt.
        actions.run(action = "install", runnerId = "host-a", plugin = plugin, runnerOnline = true)
        dispatcher.actions[2].onResult(Result.success(listOf(plugin.copy(installed = true))))
        assertEquals("demo-plugin", actions.receipt?.pluginId)
        assertEquals("install", actions.receipt?.action)
        assertTrue(actions.receipt?.message?.contains("Gemini CLI") == true)
    }

    @Test
    fun `per-plugin errors are tracked per plugin, cleared on retry or switch, and isolated from stale callbacks`() {
        val dispatcher = FakePluginActionDispatcher()
        val actions = SettingsPluginActions(dispatcher)
        val pluginA = samplePlugin("plugin-a", installed = false)
        val pluginB = samplePlugin("plugin-b", installed = true)

        actions.syncRunner("host-a", online = true)
        actions.run("install", "host-a", pluginA)
        dispatcher.actions[0].onResult(Result.failure(GatewayException(403, "plugin_permission_denied")))

        assertEquals("当前账号没有执行该操作的权限。", actions.pluginErrors["plugin-a"])
        assertEquals("plugin-a", actions.lastErrorPluginId)
        assertEquals("install", actions.lastErrorAction)
        assertNull(actions.receipt)

        // Running another plugin keeps plugin-a's error until plugin-a is retried or dismissed.
        actions.run("toggle", "host-a", pluginB, enabled = false)
        dispatcher.actions[1].onResult(Result.success(listOf(pluginB.copy(enabled = false))))
        assertEquals("当前账号没有执行该操作的权限。", actions.pluginErrors["plugin-a"])
        assertEquals("plugin-b", actions.receipt?.pluginId)

        // Clearing plugin-a error removes it from pluginErrors.
        actions.clearPluginError("plugin-a")
        assertFalse("plugin-a" in actions.pluginErrors)

        // Switching workstation clears both pluginErrors and receipt.
        actions.run("install", "host-a", pluginA)
        dispatcher.actions[2].onResult(Result.failure(GatewayException(502, "runner_offline")))
        assertTrue("plugin-a" in actions.pluginErrors)
        actions.syncRunner("host-b", online = true)
        assertTrue(actions.pluginErrors.isEmpty())
        assertNull(actions.receipt)
        assertNull(actions.lastErrorPluginId)
    }

    @Test
    fun `dismissing top error banner for filtered-out plugin clears inline error after filter is reset`() {
        val dispatcher = FakePluginActionDispatcher()
        val actions = SettingsPluginActions(dispatcher)
        val alpha = samplePlugin("alpha", installed = false).copy(displayName = "Alpha")
        val beta = samplePlugin("beta", installed = true).copy(displayName = "Beta")
        val allPlugins = listOf(alpha, beta)
        val expectedError = "当前账号没有执行该操作的权限。"

        actions.syncRunner("host-a", online = true)
        actions.run("install", "host-a", alpha)
        dispatcher.actions[0].onResult(Result.failure(GatewayException(403, "plugin_permission_denied")))

        // Unfiltered: Alpha is visible, so the error stays inline on Alpha's card rather than the top banner.
        assertNull(resolvePluginTopErrorBanner(actions, allPlugins))
        assertEquals(expectedError, actions.pluginErrors["alpha"])

        // Filter to Beta: Alpha is hidden, so the top banner surfaces Alpha's error.
        val filteredToBeta = filterPlugins(allPlugins, "Beta", PluginCategoryFilter.ALL)
        assertEquals(listOf("beta"), filteredToBeta.map { it.id })
        val topBanner = resolvePluginTopErrorBanner(actions, filteredToBeta)
        assertEquals(PluginTopErrorBanner(message = expectedError, pluginId = "alpha"), topBanner)

        // Dismiss the top banner: clears both the global top error and Alpha's inline error.
        actions.dismissTopError(topBanner?.pluginId)
        assertNull(actions.error)
        assertNull(actions.lastErrorPluginId)
        assertNull(resolvePluginTopErrorBanner(actions, filteredToBeta))
        assertFalse("alpha" in actions.pluginErrors)

        // Clearing search brings Alpha back without resurfacing the dismissed error.
        val unfilteredAgain = filterPlugins(allPlugins, "", PluginCategoryFilter.ALL)
        assertEquals(listOf("alpha", "beta"), unfilteredAgain.map { it.id })
        assertNull(actions.pluginErrors["alpha"])
        assertNull(resolvePluginTopErrorBanner(actions, unfilteredAgain))
    }

    @Test
    fun `dismissing global top error banner clears global error while keeping unrelated plugin inline error`() {
        val dispatcher = FakePluginActionDispatcher()
        val actions = SettingsPluginActions(dispatcher)
        val alpha = samplePlugin("alpha", installed = false).copy(displayName = "Alpha")
        val allPlugins = listOf(alpha)
        val alphaError = "当前账号没有执行该操作的权限。"
        val refreshError = "电脑 Runner 离线，恢复连线后可继续。"

        actions.syncRunner("host-a", online = true)
        actions.run("install", "host-a", alpha)
        dispatcher.actions[0].onResult(Result.failure(GatewayException(403, "plugin_permission_denied")))
        assertEquals(alphaError, actions.pluginErrors["alpha"])

        // Global catalog refresh failure sets a global error (pluginId == null) without clearing Alpha's inline error.
        actions.run("refresh_catalog", "host-a")
        dispatcher.actions[1].onResult(Result.failure(GatewayException(502, "runner_offline")))

        val topBanner = resolvePluginTopErrorBanner(actions, allPlugins)
        assertEquals(PluginTopErrorBanner(message = refreshError, pluginId = null), topBanner)

        // Dismissing the global top banner clears only the global error and leaves Alpha's inline error intact.
        actions.dismissTopError(topBanner?.pluginId)
        assertNull(actions.error)
        assertNull(actions.lastErrorAction)
        assertNull(resolvePluginTopErrorBanner(actions, allPlugins))
        assertEquals(alphaError, actions.pluginErrors["alpha"])
    }

    @Test
    fun `requestInstall followed by dismissInstall clears pending sheet without dispatch`() {
        val dispatcher = FakePluginActionDispatcher()
        val actions = SettingsPluginActions(dispatcher)
        val plugin = samplePlugin("grok-cli", enabled = false, installed = false)

        actions.syncRunner("host-a", online = true)
        actions.requestInstall(plugin, "host-a", runnerOnline = true)
        assertEquals(PendingPluginInstall(plugin, "host-a"), actions.pendingInstall)

        actions.dismissInstall()
        assertNull(actions.pendingInstall)
        assertNull(actions.pendingAction)
        assertNull(actions.error)
        assertTrue(dispatcher.actions.isEmpty())
    }

    @Test
    fun `confirmInstall dispatches install for frozen target when runner is online`() {
        val dispatcher = FakePluginActionDispatcher()
        val actions = SettingsPluginActions(dispatcher)
        val plugin = samplePlugin("grok-cli", enabled = false, installed = false)

        actions.syncRunner("host-a", online = true)
        actions.requestInstall(plugin, "host-a", runnerOnline = true)
        actions.confirmInstall(runnerOnline = true)

        assertNull(actions.pendingInstall)
        assertEquals("grok-cli", actions.pendingAction)
        assertEquals(1, dispatcher.actions.size)
        assertEquals("host-a", dispatcher.actions[0].runnerId)
        assertEquals("install", dispatcher.actions[0].action)
        assertEquals("grok-cli", dispatcher.actions[0].pluginId)
        assertNull(dispatcher.actions[0].enabled)

        dispatcher.actions[0].onResult(Result.success(listOf(plugin.copy(installed = true, enabled = false))))
        assertNull(actions.pendingAction)
        assertNull(actions.error)
    }

    @Test
    fun `requestInstall and confirmInstall reject offline runner with offline error`() {
        val dispatcher = FakePluginActionDispatcher()
        val actions = SettingsPluginActions(dispatcher)
        val plugin = samplePlugin("grok-cli", enabled = false, installed = false)

        actions.syncRunner("host-a", online = false)
        actions.requestInstall(plugin, "host-a", runnerOnline = false)
        assertNull(actions.pendingInstall)
        assertTrue(dispatcher.actions.isEmpty())
        assertEquals(OFFLINE_PLUGIN_ACTION_ERROR, actions.error)

        actions.syncRunner("host-a", online = true)
        actions.requestInstall(plugin, "host-a", runnerOnline = true)
        assertEquals(PendingPluginInstall(plugin, "host-a"), actions.pendingInstall)

        // Runner goes offline right as the user confirms install (before syncRunner dismisses sheet).
        actions.confirmInstall(runnerOnline = false)
        assertNull(actions.pendingInstall)
        assertNull(actions.pendingAction)
        assertTrue(dispatcher.actions.isEmpty())
        assertEquals(OFFLINE_PLUGIN_ACTION_ERROR, actions.error)
    }

    @Test
    fun `runner switch and disconnect invalidate pendingInstall sheet`() {
        val dispatcher = FakePluginActionDispatcher()
        val actions = SettingsPluginActions(dispatcher)
        val plugin = samplePlugin("grok-cli", enabled = false, installed = false)

        actions.syncRunner("host-a", online = true)
        actions.requestInstall(plugin, "host-a", runnerOnline = true)
        assertEquals(PendingPluginInstall(plugin, "host-a"), actions.pendingInstall)

        // Switching runner dismisses stale install sheet.
        actions.syncRunner("host-b", online = true)
        assertNull(actions.pendingInstall)
        actions.confirmInstall(runnerOnline = true)
        assertTrue(dispatcher.actions.isEmpty())

        // Disconnecting active runner also dismisses pending install sheet.
        actions.requestInstall(plugin, "host-b", runnerOnline = true)
        assertEquals(PendingPluginInstall(plugin, "host-b"), actions.pendingInstall)
        actions.syncRunner("host-b", online = false)
        assertNull(actions.pendingInstall)
        actions.confirmInstall(runnerOnline = false)
        assertTrue(dispatcher.actions.isEmpty())
    }

    @Test
    fun `requestInstall blocks incompatible runnerVersion with upgrade hint and never opens confirm sheet`() {
        val dispatcher = FakePluginActionDispatcher()
        val actions = SettingsPluginActions(dispatcher)
        val plugin =
            samplePlugin("grok-cli", enabled = false, installed = false)
                .copy(minRunnerVersion = "v2.9.0")

        actions.syncRunner("host-a", online = true)
        actions.requestInstall(plugin, "host-a", runnerOnline = true, runnerVersion = "2.8.81")
        assertNull(actions.pendingInstall)
        assertTrue(dispatcher.actions.isEmpty())
        assertEquals("grok-cli", actions.lastErrorPluginId)
        assertEquals("install", actions.lastErrorAction)
        assertTrue(actions.error?.contains("v2.8.81") == true)
        assertTrue(actions.error?.contains("v2.9.0") == true)
        assertEquals(actions.error, actions.pluginErrors["grok-cli"])

        // Prerelease below release is also blocked before opening InstallPluginConfirmSheet.
        actions.requestInstall(plugin, "host-a", runnerOnline = true, runnerVersion = "2.9.0-rc.1")
        assertNull(actions.pendingInstall)
        assertTrue(actions.error?.contains("v2.9.0-rc.1") == true)
        assertTrue(actions.error?.contains("v2.9.0") == true)

        // Exact match opens confirm sheet normally.
        actions.requestInstall(plugin, "host-a", runnerOnline = true, runnerVersion = "2.9.0")
        assertEquals(PendingPluginInstall(plugin, "host-a"), actions.pendingInstall)

        // Unknown/missing runnerVersion stays non-blocking so Runner remains authoritative.
        actions.dismissInstall()
        actions.requestInstall(plugin, "host-a", runnerOnline = true, runnerVersion = null)
        assertEquals(PendingPluginInstall(plugin, "host-a"), actions.pendingInstall)
    }
}
