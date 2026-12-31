package com.agentplatform.mobile.ui

import com.agentplatform.mobile.data.AgentPlugin
import com.agentplatform.mobile.data.HostDevice
import com.agentplatform.mobile.data.RunnerPluginSnapshot

internal enum class PluginHostBlockReason {
    NO_HOST,
    REVOKED,
    OFFLINE,
    UNSUPPORTED_HOST,
    MISSING_SNAPSHOT,
}

internal data class PluginHostGateState(
    val targetRunnerId: String?,
    val canRefreshCatalog: Boolean,
    val canMutatePlugins: Boolean,
    val blockReason: PluginHostBlockReason?,
    val readOnlyNotice: String?,
    val runnerVersion: String? = null,
)

internal data class PluginRowGateState(
    val targetRunnerId: String?,
    val canInstall: Boolean,
    val canToggle: Boolean,
    val canUninstall: Boolean,
    val canLaunch: Boolean,
    val canResume: Boolean,
    val canDiscover: Boolean,
    val blockReason: PluginHostBlockReason?,
    val compatibility: PluginCompatibilityInfo =
        PluginCompatibilityInfo(
            status = PluginCompatibilityStatus.UNKNOWN,
            badgeLabel = "未声明最低版本",
        ),
    val upgradeHint: String? = compatibility.upgradeHint,
)

/**
 * Computes plugin management availability for a single host from merged host
 * state (`online`, `!revoked`, optional `pluginsV2 != false`) and runner plugin
 * snapshot / `hello.plugins` signals.
 */
internal fun evaluatePluginHostGate(
    host: HostDevice?,
    runnerSnapshot: RunnerPluginSnapshot?,
): PluginHostGateState {
    if (host == null) {
        return PluginHostGateState(
            targetRunnerId = null,
            canRefreshCatalog = false,
            canMutatePlugins = false,
            blockReason = PluginHostBlockReason.NO_HOST,
            readOnlyNotice = "当前没有已连接的电脑，插件管理暂为只读。",
            runnerVersion = null,
        )
    }
    val runnerVersion = host.hello?.runnerVersion
    if (host.revoked) {
        return PluginHostGateState(
            targetRunnerId = host.runnerId,
            canRefreshCatalog = false,
            canMutatePlugins = false,
            blockReason = PluginHostBlockReason.REVOKED,
            readOnlyNotice = "这台电脑已被撤销，插件管理已设为只读。",
            runnerVersion = runnerVersion,
        )
    }
    if (!host.online) {
        return PluginHostGateState(
            targetRunnerId = host.runnerId,
            canRefreshCatalog = false,
            canMutatePlugins = false,
            blockReason = PluginHostBlockReason.OFFLINE,
            readOnlyNotice = "电脑当前离线，插件管理暂为只读，恢复连线后自动同步。",
            runnerVersion = runnerVersion,
        )
    }
    if (host.pluginsV2 == false) {
        return PluginHostGateState(
            targetRunnerId = host.runnerId,
            canRefreshCatalog = false,
            canMutatePlugins = false,
            blockReason = PluginHostBlockReason.UNSUPPORTED_HOST,
            readOnlyNotice = "该电脑的 Runner 暂不支持远程插件管理，当前为只读模式。",
            runnerVersion = runnerVersion,
        )
    }
    val hasPluginSignal =
        host.pluginsV2 == true ||
            runnerSnapshot != null ||
            !host.hello?.plugins.isNullOrEmpty()
    if (!hasPluginSignal) {
        return PluginHostGateState(
            targetRunnerId = host.runnerId,
            canRefreshCatalog = true,
            canMutatePlugins = false,
            blockReason = PluginHostBlockReason.MISSING_SNAPSHOT,
            readOnlyNotice = "尚未同步这台电脑的插件快照，请先刷新插件目录。",
            runnerVersion = runnerVersion,
        )
    }
    return PluginHostGateState(
        targetRunnerId = host.runnerId,
        canRefreshCatalog = true,
        canMutatePlugins = true,
        blockReason = null,
        readOnlyNotice = null,
        runnerVersion = runnerVersion,
    )
}

/**
 * Computes per-plugin action and runtime capability availability from the host
 * gate, SemVer compatibility, and [AgentPlugin.capabilities].
 */
internal fun evaluatePluginRowGate(
    hostGate: PluginHostGateState,
    plugin: AgentPlugin,
): PluginRowGateState {
    val compatibility = evaluatePluginCompatibility(hostGate.runnerVersion, plugin.minRunnerVersion)
    val isIncompatible = compatibility.status == PluginCompatibilityStatus.INCOMPATIBLE
    val canMutate = hostGate.canMutatePlugins && !hostGate.targetRunnerId.isNullOrBlank()
    val active = canMutate && plugin.installed && plugin.enabled && plugin.isAgent
    return PluginRowGateState(
        targetRunnerId = hostGate.targetRunnerId,
        canInstall = canMutate && !plugin.installed && !isIncompatible,
        canToggle = canMutate && plugin.installed,
        canUninstall = canMutate && plugin.installed,
        canLaunch = active && plugin.capabilities.launch,
        canResume = active && plugin.capabilities.resume,
        canDiscover = active && plugin.capabilities.discover,
        blockReason = hostGate.blockReason,
        compatibility = compatibility,
        upgradeHint = compatibility.upgradeHint,
    )
}

/**
 * Selects the best host to drive screen-level catalog refresh and read-only
 * status in Settings, preferring a manageable online host before falling back
 * to unsupported/offline/revoked hosts so the user sees an accurate reason.
 */
internal fun resolveSettingsPluginHostGate(
    hosts: List<HostDevice>,
    pluginRunners: List<RunnerPluginSnapshot>,
): PluginHostGateState {
    val preferred =
        hosts.firstOrNull { it.online && !it.revoked && it.pluginsV2 != false }
            ?: hosts.firstOrNull { it.online && !it.revoked }
            ?: hosts.firstOrNull { !it.revoked }
            ?: hosts.firstOrNull()
    val snapshot = preferred?.let { h -> pluginRunners.firstOrNull { it.runnerId == h.runnerId } }
    return evaluatePluginHostGate(preferred, snapshot)
}

/**
 * Resolves the target [HostDevice] for a specific plugin row in Settings so a
 * plugin owned by an offline, unsupported, or removed host stays read-only
 * even when another host is online. Falls back to the default host only when
 * no runner ownership is specified.
 */
internal fun resolvePluginTargetHost(
    plugin: AgentPlugin,
    fallbackRunnerId: String?,
    hosts: List<HostDevice>,
    pluginRunners: List<RunnerPluginSnapshot>,
): HostDevice? {
    val explicitId =
        plugin.runnerId?.takeIf { it.isNotBlank() }
            ?: pluginRunners
                .firstOrNull { snap -> snap.runnerId.isNotBlank() && snap.plugins.any { it.id == plugin.id } }
                ?.runnerId
            ?: fallbackRunnerId?.takeIf { it.isNotBlank() }
    if (explicitId != null) {
        return hosts.firstOrNull { it.runnerId == explicitId }
    }
    return hosts.firstOrNull { it.online && !it.revoked && it.pluginsV2 != false }
        ?: hosts.firstOrNull { it.online && !it.revoked }
        ?: hosts.firstOrNull { !it.revoked }
        ?: hosts.firstOrNull()
}
