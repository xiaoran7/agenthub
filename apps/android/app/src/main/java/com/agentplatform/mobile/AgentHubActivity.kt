package com.agentplatform.mobile

import android.content.Intent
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
import com.agentplatform.mobile.notify.AgentMonitorService
import com.agentplatform.mobile.notify.AgentNotifications
import com.agentplatform.mobile.ui.AgentPlatformApp
import com.agentplatform.mobile.ui.AgentPlatformTheme

/**
 * Real Activity targeted by all `<activity-alias>` launcher icons (including
 * the default `.MainActivity` alias). Handles authenticated notification
 * deep-links cleanly across cold starts and `singleTask` re-entries.
 */
class AgentHubActivity : ComponentActivity() {
    private var pendingNotification by mutableStateOf<Intent?>(null)

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        if (savedInstanceState == null) {
            extractDeepLink(intent)
        } else {
            pendingNotification = BundleCompat.getParcelable(savedInstanceState, STATE_NOTIFICATION, Intent::class.java)
        }
        val app = application as AgentHubApplication
        val controller = app.controller
        val activeIconId = AppIconManager.currentActiveId(this)
        if (controller.state.appearancePrefs.iconId != activeIconId) {
            controller.updateAppearancePrefs { it.copy(iconId = activeIconId) }
        }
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

    override fun onResume() {
        super.onResume()
        val app = application as AgentHubApplication
        val state = app.controller.state
        if (state.signedIn) {
            AgentMonitorService.sync(this, state.notificationSettings)
        } else if (state.config == null) {
            AgentMonitorService.stop(this)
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
