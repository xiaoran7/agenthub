package com.agentplatform.mobile.ui

import com.agentplatform.mobile.data.AgentPlugin
import com.agentplatform.mobile.data.GatewayException
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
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

    private data class CapturedToggle(
        val pluginId: String,
        val enabled: Boolean,
        val onResult: (Result<List<AgentPlugin>>) -> Unit,
    )

    private class FakePluginActionDispatcher : PluginActionDispatcher {
        val actions = mutableListOf<CapturedAction>()
        val toggles = mutableListOf<CapturedToggle>()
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

        override fun togglePlugin(
            pluginId: String,
            enabled: Boolean,
            onResult: (Result<List<AgentPlugin>>) -> Unit,
        ) {
            toggles += CapturedToggle(pluginId, enabled, onResult)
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
        assertTrue(dispatcher.toggles.isEmpty())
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
    fun `toggle fallback without runnerId dispatches togglePlugin`() {
        val dispatcher = FakePluginActionDispatcher()
        val actions = SettingsPluginActions(dispatcher)
        val plugin = samplePlugin("codex", enabled = true)

        actions.run("toggle", runnerId = null, plugin = plugin, enabled = false)
        assertEquals("codex", actions.pendingAction)
        assertEquals(1, dispatcher.toggles.size)
        assertEquals("codex", dispatcher.toggles[0].pluginId)
        assertEquals(false, dispatcher.toggles[0].enabled)

        dispatcher.toggles[0].onResult(Result.success(listOf(plugin.copy(enabled = false))))
        assertNull(actions.pendingAction)
        assertNull(actions.error)
    }
}
