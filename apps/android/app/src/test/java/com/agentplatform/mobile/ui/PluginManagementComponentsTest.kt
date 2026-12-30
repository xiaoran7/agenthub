package com.agentplatform.mobile.ui

import com.agentplatform.mobile.data.AgentPlugin
import com.agentplatform.mobile.data.HostDevice
import com.agentplatform.mobile.data.HostHello
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class PluginManagementComponentsTest {
    private fun plugin(
        id: String = "acp-demo",
        version: String = "1.0.0",
        installed: Boolean = true,
        installedVersion: String? = "1.0.0",
        enabled: Boolean = true,
        available: Boolean = true,
        runtimeStatus: String? = "ready",
        error: String? = null,
    ) =
        AgentPlugin(
            id = id,
            name = "Demo",
            displayName = "Demo Plugin",
            version = version,
            description = "Demo description",
            category = "agent",
            enabled = enabled,
            installed = installed,
            installedVersion = installedVersion,
            available = available,
            runtimeStatus = runtimeStatus,
            error = error,
        )

    private fun host(
        runnerId: String = "runner-1",
        online: Boolean = true,
        revoked: Boolean = false,
        pluginsV2: Boolean? = null,
    ) =
        HostDevice(
            runnerId = runnerId,
            online = online,
            revoked = revoked,
            hello =
                HostHello.Empty.copy(
                    hostGeneration = "gen-1",
                    deviceName = "Workstation",
                ),
            pluginsV2 = pluginsV2,
        )

    @Test
    fun `resolvePluginRowPresentation covers all six status branches in priority order`() {
        val notInstalled =
            resolvePluginRowPresentation(
                plugin(installed = false, enabled = true, runtimeStatus = "downloading", error = "boom"),
            )
        assertEquals("未安装", notInstalled.statusText)
        assertEquals(PluginStatusTone.MUTED, notInstalled.statusTone)

        val disabled =
            resolvePluginRowPresentation(
                plugin(installed = true, enabled = false, runtimeStatus = "error", available = false, error = "boom"),
            )
        assertEquals("已停用", disabled.statusText)
        assertEquals(PluginStatusTone.MUTED, disabled.statusTone)

        val downloading =
            resolvePluginRowPresentation(
                plugin(installed = true, enabled = true, runtimeStatus = "downloading", available = false, error = "retrying"),
            )
        assertEquals("正在下载", downloading.statusText)
        assertEquals(PluginStatusTone.INFO, downloading.statusTone)

        val runtimeError =
            resolvePluginRowPresentation(
                plugin(installed = true, enabled = true, runtimeStatus = "error", available = false, error = null),
            )
        assertEquals("异常", runtimeError.statusText)
        assertEquals(PluginStatusTone.WARNING, runtimeError.statusTone)

        val errorMessageOnly =
            resolvePluginRowPresentation(
                plugin(installed = true, enabled = true, runtimeStatus = "ready", available = false, error = "probe failed"),
            )
        assertEquals("异常", errorMessageOnly.statusText)
        assertEquals(PluginStatusTone.WARNING, errorMessageOnly.statusTone)

        val missingCli =
            resolvePluginRowPresentation(
                plugin(installed = true, enabled = true, runtimeStatus = "ready", available = false, error = "   "),
            )
        assertEquals("缺少底层 CLI", missingCli.statusText)
        assertEquals(PluginStatusTone.WARNING, missingCli.statusTone)

        val ready =
            resolvePluginRowPresentation(
                plugin(installed = true, enabled = true, runtimeStatus = "ready", available = true, error = null),
            )
        assertEquals("已启用", ready.statusText)
        assertEquals(PluginStatusTone.POSITIVE, ready.statusTone)
    }

    @Test
    fun `resolvePluginRowPresentation enforces metadata fallback priority`() {
        val withError =
            resolvePluginRowPresentation(
                plugin(version = "2.0.0", installedVersion = "1.5.0", error = "CLI exited with code 1"),
            )
        assertEquals("CLI exited with code 1", withError.meta)

        val withBlankErrorAndInstalledVersion =
            resolvePluginRowPresentation(
                plugin(version = "2.0.0", installedVersion = "1.5.0", error = "   "),
            )
        assertEquals("智能体 · v1.5.0", withBlankErrorAndInstalledVersion.meta)

        val withNullInstalledVersion =
            resolvePluginRowPresentation(
                plugin(version = "2.0.0", installedVersion = null, error = null),
            )
        assertEquals("智能体 · v2.0.0", withNullInstalledVersion.meta)
    }

    @Test
    fun `gate-aligned refresh and uninstall helpers follow PluginHostGateState on online hosts`() {
        val dispatched = mutableListOf<Triple<String, String, String?>>()
        val actions =
            SettingsPluginActions { runnerId, action, pluginId, _, _, onResult ->
                dispatched += Triple(runnerId, action, pluginId)
                onResult(Result.success(emptyList()))
            }
        val sample = plugin("acp-demo")

        // Online host with pluginsV2 = false: both refresh and uninstall must be blocked.
        val unsupportedHost = host(runnerId = "runner-1", online = true, pluginsV2 = false)
        val unsupportedGate = evaluatePluginHostGate(unsupportedHost, runnerSnapshot = null)
        actions.syncRunner(unsupportedHost.runnerId, unsupportedHost.online)

        dispatchPluginCatalogRefresh(actions, unsupportedHost.runnerId, unsupportedGate)
        assertTrue(dispatched.isEmpty())
        assertEquals(OFFLINE_PLUGIN_ACTION_ERROR, actions.error)

        dispatchPluginUninstallRequest(actions, sample, unsupportedHost.runnerId, unsupportedGate)
        assertNull(actions.pendingUninstall)
        assertEquals(OFFLINE_PLUGIN_ACTION_ERROR, actions.error)
        assertTrue(dispatched.isEmpty())

        // Online host missing snapshot: refresh is allowed, uninstall request is blocked.
        val missingSnapshotHost = host(runnerId = "runner-1", online = true, pluginsV2 = null)
        val missingSnapshotGate = evaluatePluginHostGate(missingSnapshotHost, runnerSnapshot = null)
        actions.clearError()

        dispatchPluginCatalogRefresh(actions, missingSnapshotHost.runnerId, missingSnapshotGate)
        assertEquals(listOf(Triple("runner-1", "refresh_catalog", null)), dispatched)
        assertNull(actions.error)

        dispatchPluginUninstallRequest(actions, sample, missingSnapshotHost.runnerId, missingSnapshotGate)
        assertNull(actions.pendingUninstall)
        assertEquals(OFFLINE_PLUGIN_ACTION_ERROR, actions.error)
        assertEquals(1, dispatched.size)
    }

    @Test
    fun `confirmPluginUninstallWithGate requires canMutatePlugins and matching activeRunnerId`() {
        val dispatched = mutableListOf<Triple<String, String, String?>>()
        val actions =
            SettingsPluginActions { runnerId, action, pluginId, _, _, onResult ->
                dispatched += Triple(runnerId, action, pluginId)
                onResult(Result.success(emptyList()))
            }
        val sample = plugin("acp-demo")
        val healthyGate = evaluatePluginHostGate(host(runnerId = "runner-a", online = true, pluginsV2 = true), null)

        actions.syncRunner("runner-a", online = true)
        dispatchPluginUninstallRequest(actions, sample, "runner-a", healthyGate)
        val target = requireNotNull(actions.pendingUninstall)

        // Mismatched activeRunnerId blocks confirmation even when gate allows mutations.
        confirmPluginUninstallWithGate(
            actions = actions,
            gate = healthyGate,
            activeRunnerId = "runner-b",
            target = target,
        )
        assertNull(actions.pendingUninstall)
        assertTrue(dispatched.isEmpty())
        assertNotNull(actions.error)

        // Blocked gate on matching runner also prevents confirmation.
        val blockedGate = evaluatePluginHostGate(host(runnerId = "runner-a", online = true, pluginsV2 = false), null)
        dispatchPluginUninstallRequest(actions, sample, "runner-a", healthyGate)
        val targetForBlocked = requireNotNull(actions.pendingUninstall)
        confirmPluginUninstallWithGate(
            actions = actions,
            gate = blockedGate,
            activeRunnerId = "runner-a",
            target = targetForBlocked,
        )
        assertNull(actions.pendingUninstall)
        assertTrue(dispatched.isEmpty())
        assertNotNull(actions.error)

        // Matching runnerId with canMutatePlugins = true dispatches uninstall.
        dispatchPluginUninstallRequest(actions, sample, "runner-a", healthyGate)
        val targetForSuccess = requireNotNull(actions.pendingUninstall)
        confirmPluginUninstallWithGate(
            actions = actions,
            gate = healthyGate,
            activeRunnerId = "runner-a",
            target = targetForSuccess,
        )
        assertNull(actions.pendingUninstall)
        assertNull(actions.error)
        assertEquals(listOf(Triple("runner-a", "uninstall", "acp-demo")), dispatched)
    }
}
