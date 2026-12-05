package com.agentplatform.mobile.notify

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import com.agentplatform.mobile.AgentHubApplication
import com.agentplatform.mobile.data.SecureConfigStore
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull

/** Restarts the background monitor service after device reboot or app upgrade. */
class RestartReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val action = intent.action ?: return
        if (action != Intent.ACTION_BOOT_COMPLETED && action != Intent.ACTION_MY_PACKAGE_REPLACED) {
            return
        }
        val settings = NotificationPrefsStore(context).load()
        if (!AgentMonitorService.wantRunning(settings)) return

        val pending = goAsync()
        CoroutineScope(Dispatchers.IO).launch {
            try {
                val hasConfig =
                    withTimeoutOrNull(4_000L) {
                        val store =
                            (context.applicationContext as? AgentHubApplication)?.secureConfigStore
                                ?: SecureConfigStore(context.applicationContext)
                        store.load() != null
                    } == true
                if (hasConfig && (action == Intent.ACTION_BOOT_COMPLETED || AppVisibility.visible.value)) {
                    AgentMonitorService.sync(
                        context.applicationContext,
                        settings,
                        allowFromBackground = action == Intent.ACTION_BOOT_COMPLETED,
                    )
                }
            } finally {
                pending.finish()
            }
        }
    }
}
