package com.agentplatform.mobile

import android.content.Intent
import android.net.ConnectivityManager
import android.net.Network
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.core.os.BundleCompat
import com.agentplatform.mobile.data.AppIconManager
import com.agentplatform.mobile.data.AppearanceStore
import com.agentplatform.mobile.data.GatewayStreamHub
import com.agentplatform.mobile.notify.AgentMonitorService
import com.agentplatform.mobile.notify.AgentNotifications
import com.agentplatform.mobile.notify.FcmPushManager
import com.agentplatform.mobile.ui.AgentPlatformApp
import com.agentplatform.mobile.ui.AgentPlatformTheme

/**
 * Real Activity targeted by all `<activity-alias>` launcher icons (including
 * the default `.MainActivity` alias). Handles authenticated notification
 * deep-links cleanly across cold starts and `singleTask` re-entries.
 */
class AgentHubActivity : ComponentActivity() {
    private var pendingNotification by mutableStateOf<Intent?>(null)
    private var hasPaused = false
    private var lastNetworkHandle: Long? = null
    private var networkCallback: ConnectivityManager.NetworkCallback? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        registerNetworkRevival()
        enableEdgeToEdge()
        if (savedInstanceState == null) {
            extractDeepLink(intent)
        } else {
            pendingNotification = BundleCompat.getParcelable(savedInstanceState, STATE_NOTIFICATION, Intent::class.java)
        }
        val app = application as AgentHubApplication
        val controller = app.controller
        val activeAliasId = AppIconManager.currentActiveId(this)
        val pendingIconId = AppearanceStore.loadPendingLauncherIconId(this)
        if (pendingIconId != null && AppIconManager.presetById(pendingIconId).id == activeAliasId) {
            AppearanceStore.clearPendingLauncherIconSync(this)
        }
        val resolvedIconId =
            AppIconManager.resolveIconIdOnLaunch(
                storedIconId = controller.state.appearancePrefs.iconId,
                activeAliasId = activeAliasId,
                pendingLauncherIconId = pendingIconId,
            )
        if (controller.state.appearancePrefs.iconId != resolvedIconId) {
            controller.updateAppearancePrefs { it.copy(iconId = resolvedIconId) }
        }
        AgentNotifications.clearLegacyConversationShortcuts(this)
        setContent {
            val config = controller.state.config
            val notification = pendingNotification
            val target = remember(notification, config) {
                AgentNotifications.trustedSessionKey(this, notification, config)
            }
            AgentPlatformTheme(preferences = controller.state.appearancePrefs) {
                AgentPlatformApp(
                    controller = controller,
                    notificationMonitor = app.notificationMonitor,
                    pendingDeepLinkKey = target,
                    onDeepLinkConsumed = { pendingNotification = null },
                )
            }
        }
    }

    override fun onPause() {
        hasPaused = true
        super.onPause()
    }

    override fun onResume() {
        super.onResume()
        val app = application as AgentHubApplication
        val state = app.controller.state
        if (state.signedIn) {
            AgentMonitorService.sync(this, state.notificationSettings)
            FcmPushManager.syncRegistration(this, state.config, state.notificationSettings)
            if (hasPaused) {
                hasPaused = false
                GatewayStreamHub.notifyForegroundResumed()
            }
        } else if (state.config == null) {
            AgentMonitorService.stop(this)
        }
    }

    override fun onDestroy() {
        networkCallback?.let { cb ->
            runCatching {
                getSystemService(ConnectivityManager::class.java)?.unregisterNetworkCallback(cb)
            }
        }
        networkCallback = null
        super.onDestroy()
    }

    private fun registerNetworkRevival() {
        val cm = getSystemService(ConnectivityManager::class.java) ?: return
        val cb =
            object : ConnectivityManager.NetworkCallback() {
                override fun onAvailable(network: Network) {
                    val handle = network.networkHandle
                    val previous = lastNetworkHandle
                    lastNetworkHandle = handle
                    if (previous != null && previous != handle) {
                        val app = application as AgentHubApplication
                        val state = app.controller.state
                        if (state.signedIn) {
                            GatewayStreamHub.notifyForegroundOrNetworkChange()
                            FcmPushManager.syncRegistration(applicationContext, state.config, state.notificationSettings)
                        }
                    }
                }
            }
        if (runCatching { cm.registerDefaultNetworkCallback(cb) }.isSuccess) {
            networkCallback = cb
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        extractDeepLink(intent)
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        pendingNotification?.let { outState.putParcelable(STATE_NOTIFICATION, it) }
    }

    private fun extractDeepLink(intent: Intent) {
        val config = (application as AgentHubApplication).controller.state.config
        if (AgentNotifications.trustedSessionKey(this, intent, config) == null) return
        pendingNotification = Intent(intent)
        intent.removeExtra(AgentNotifications.EXTRA_OPEN_SESSION_KEY)
        intent.removeExtra(AgentNotifications.EXTRA_DEEP_LINK_TOKEN)
    }

    private companion object {
        const val STATE_NOTIFICATION = "pending_session_notification"
    }
}
