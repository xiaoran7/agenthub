package com.agentplatform.mobile

import com.agentplatform.mobile.data.AccountView
import com.agentplatform.mobile.data.AgentPlugin
import com.agentplatform.mobile.data.AppConfig
import com.agentplatform.mobile.data.AppearancePreferences
import com.agentplatform.mobile.data.AppearanceTheme
import com.agentplatform.mobile.data.RemoteUsageSummaryResponse
import com.agentplatform.mobile.data.RunnerPluginSnapshot
import com.agentplatform.mobile.data.Snapshot
import com.agentplatform.mobile.data.UsagePeriod
import com.agentplatform.mobile.notify.NotificationSettings
import java.time.Instant

/**
 * Everything the app shell needs to render: who is signed in, which Gateway,
 * the fleet snapshot, appearance preferences, and notification settings.
 */
data class AppUiState(
    val config: AppConfig? = null,
    val account: AccountView? = null,
    val snapshot: Snapshot = Snapshot.Empty,
    val plugins: List<AgentPlugin>? = null,
    val pluginRunners: List<RunnerPluginSnapshot> = emptyList(),
    /** First load of the fleet, before any snapshot is available. */
    val loading: Boolean = false,
    /** A sign-in or profile fetch is in flight. */
    val authenticating: Boolean = false,
    val error: String? = null,
    val loggedOut: Boolean = false,
    val lastUpdatedAt: Instant? = null,
    /** Full appearance & chat display preferences; survives a restart. */
    val appearancePrefs: AppearancePreferences = AppearancePreferences(),
    /** Notification, quiet-hours, background monitor & ntfy preferences. */
    val notificationSettings: NotificationSettings = NotificationSettings(),
    /** Preloaded & cached cross-host usage summaries shared across Usage & HostDetail screens. */
    val usageSummaryByPeriod: Map<UsagePeriod, RemoteUsageSummaryResponse> = emptyMap(),
    /** Whether a background usage preload/sync is currently in flight. */
    val usagePreloading: Boolean = false,
) {
    /** Backward-compatible accessor for the active color theme. */
    val appearance: AppearanceTheme
        get() = appearancePrefs.theme

    val signedIn: Boolean
        get() = config != null && account != null

    /** True while verifying a saved credential on cold start (avoid flashing the empty login form). */
    val restoringSession: Boolean
        get() = config != null && account == null && !loggedOut && authenticating && error == null

    val enabledPluginIds: Set<String>
        get() = plugins?.filter(::isChatAgentPlugin)?.mapTo(HashSet()) { it.id }.orEmpty()
}

internal fun isChatAgentPlugin(plugin: AgentPlugin): Boolean =
    plugin.enabled &&
        plugin.installed &&
        plugin.isAgent &&
        (plugin.capabilities.discover || plugin.capabilities.launch)

/**
 * Sanitizes an [AppConfig] update before saving so credentials from one
 * Gateway deployment are never sent cross-origin when switching servers.
 */
internal fun sanitizeDeploymentChange(previous: AppConfig?, incoming: AppConfig): AppConfig {
    val normIncoming = incoming.normalized()
    val normPrev = previous?.normalized() ?: return normIncoming
    if (normPrev.gatewayBase == normIncoming.gatewayBase) return normIncoming
    return normIncoming.copy(
        sessionCookie = if (normIncoming.sessionCookie == normPrev.sessionCookie) "" else normIncoming.sessionCookie,
        accessToken = if (normIncoming.accessToken == normPrev.accessToken) "" else normIncoming.accessToken,
    )
}

internal const val OFFLINE_AFTER_REFRESH_FAILURES = 3

internal fun degradeSnapshotAfterRefreshFailure(
    stale: Snapshot,
    consecutiveFailures: Int,
): Snapshot =
    if (consecutiveFailures < OFFLINE_AFTER_REFRESH_FAILURES) {
        stale
    } else {
        stale.copy(
            hosts = stale.hosts.map { it.copy(online = false) },
            sessions = stale.sessions.map { it.copy(online = false) },
        )
    }
