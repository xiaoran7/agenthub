package com.agentplatform.mobile

import android.app.Application
import android.os.Build
import com.google.firebase.FirebaseApp
import com.google.firebase.messaging.FirebaseMessaging
import com.agentplatform.mobile.data.AppIconManager
import com.agentplatform.mobile.data.AppearanceStore
import com.agentplatform.mobile.data.DraftStore
import com.agentplatform.mobile.data.SecureConfigStore
import com.agentplatform.mobile.data.ServerAddressStore
import com.agentplatform.mobile.notify.AgentMonitorService
import com.agentplatform.mobile.notify.AgentNotifications
import com.agentplatform.mobile.notify.AppVisibility
import com.agentplatform.mobile.notify.FcmPushManager
import com.agentplatform.mobile.notify.NotificationPrefsStore
import com.agentplatform.mobile.notify.SessionNotificationMonitor

/**
 * Process-scoped owner of the app controller, visibility tracker, notification
 * monitor, credential store, and per-session composer draft store.
 */
class AgentHubApplication : Application() {
    val secureConfigStore: SecureConfigStore by lazy { SecureConfigStore(this) }
    val notificationPrefsStore: NotificationPrefsStore by lazy { NotificationPrefsStore(this) }
    val notificationMonitor: SessionNotificationMonitor by lazy { SessionNotificationMonitor(this) }
    val draftStore: DraftStore by lazy { DraftStore(this) }

    val controller: AppController by lazy {
        AppController(
            configStore = secureConfigStore,
            appearanceStore = AppearanceStore(this),
            serverAddressStore = ServerAddressStore(this),
            notificationPrefsStore = notificationPrefsStore,
            draftStore = draftStore,
            onSnapshotUpdated = { snapshot -> notificationMonitor.onSnapshot(snapshot) },
            onNotificationSettingsChanged = { settings ->
                if (controller.state.signedIn) {
                    AgentMonitorService.sync(this, settings)
                    FcmPushManager.syncRegistration(this, controller.state.config, settings)
                } else {
                    AgentMonitorService.stop(this)
                    FcmPushManager.unregisterCurrentDevice(this, controller.state.config)
                }
            },
            onSessionReset = {
                AgentMonitorService.stop(this)
                FcmPushManager.unregisterCurrentDevice(this, secureConfigStore.load())
                notificationMonitor.reset()
                draftStore.clearAll()
            },
        )
    }

    override fun onCreate() {
        super.onCreate()
        AppVisibility.install(this)
        AppVisibility.setOnEnterBackground { AppIconManager.applyPendingIconIfNeeded(this) }
        AgentNotifications.ensureChannels(this)
        if (BuildConfig.FCM_CONFIGURED && Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            runCatching {
                if (FirebaseApp.getApps(this).isNotEmpty() || FirebaseApp.initializeApp(this) != null) {
                    FirebaseMessaging.getInstance().setNotificationDelegationEnabled(false)
                }
            }
        }
    }
}
