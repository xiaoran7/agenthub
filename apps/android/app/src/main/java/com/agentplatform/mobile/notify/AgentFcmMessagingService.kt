package com.agentplatform.mobile.notify

import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage

/**
 * Receives high-priority data-only FCM messages from AgentHub Gateway and posts
 * interactive notifications without requiring any persistent foreground service.
 */
class AgentFcmMessagingService : FirebaseMessagingService() {
    override fun onNewToken(token: String) {
        super.onNewToken(token)
        FcmPushManager.onTokenRefreshed(applicationContext, token)
    }

    override fun onMessageReceived(message: RemoteMessage) {
        super.onMessageReceived(message)
        if (message.data.isNotEmpty()) {
            FcmPushManager.handleIncomingData(applicationContext, message.data)
        }
    }
}
