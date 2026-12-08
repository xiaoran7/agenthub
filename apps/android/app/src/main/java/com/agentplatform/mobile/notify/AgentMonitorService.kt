package com.agentplatform.mobile.notify

import android.app.ForegroundServiceStartNotAllowedException
import android.app.NotificationManager
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import androidx.core.content.ContextCompat
import com.agentplatform.mobile.AgentHubApplication
import com.agentplatform.mobile.data.AgentGateway
import com.agentplatform.mobile.data.AppConfig
import com.agentplatform.mobile.data.AppIconManager
import com.agentplatform.mobile.data.GatewayStreamHub
import com.agentplatform.mobile.data.GatewayStreamSignal
import com.agentplatform.mobile.data.SecureConfigStore
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicReference
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch

/**
 * Foreground service keeping the shared Gateway `/v3/remote/stream` SSE feed
 * and optional self-hosted ntfy stream alive in the background.
 */
class AgentMonitorService : Service() {
    private val serviceScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val destroyed = AtomicBoolean(false)
    private val activeNtfyCloser = AtomicReference<(() -> Unit)?>(null)
    private val stateLock = Any()

    private var inForeground = false
    private var gatewayEnabled = false
    private var gatewayConnected = false
    private var gatewayEverConnected = false
    private var ntfyEnabled = false
    private var ntfyConnected = false
    private var ntfyEverConnected = false
    private var lastNtfyFingerprint: String? = null
    private var lastRenderedStatusText: String? = null
    private var lastRenderedIconId: String? = null

    private var sseJob: Job? = null
    private var ntfyJob: Job? = null

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val prefsStore =
            (applicationContext as? AgentHubApplication)?.notificationPrefsStore
                ?: NotificationPrefsStore(applicationContext)
        val prefs = prefsStore.load()
        val isSyncOnly = intent?.action == ACTION_SYNC
        val isRefreshIcon = intent?.action == ACTION_REFRESH_ICON
        val requestedIconId = intent?.getStringExtra(EXTRA_ICON_PRESET_ID)?.trim()?.takeIf { it.isNotEmpty() }
        val activeIconId = AppIconManager.resolveActivePreset(applicationContext, requestedIconId).id
        val needForegroundPromote: Boolean
        val initialStatusText: String
        synchronized(stateLock) {
            gatewayEnabled = prefs.backgroundMonitor
            ntfyEnabled = isNtfyActive(prefs)
            if (!gatewayEnabled) {
                gatewayConnected = false
            } else if (!gatewayConnected && GatewayStreamHub.isAnyConnected()) {
                gatewayConnected = true
                gatewayEverConnected = true
            }
            if (!ntfyEnabled) {
                ntfyConnected = false
            }
            needForegroundPromote = !inForeground || (!isSyncOnly && !isRefreshIcon)
            initialStatusText = currentStatusTextLocked()
        }

        val startedFg =
            if (needForegroundPromote) {
                enterForegroundSafely(initialStatusText, activeIconId)
            } else {
                true
            }
        val shouldStopImmediately = synchronized(lifecycleLock) {
            isStarting = false
            if (!startedFg) {
                isRunning = false
                stopRequested = false
                true
            } else if (stopRequested || intent?.action == ACTION_STOP) {
                isRunning = false
                stopRequested = false
                true
            } else {
                isRunning = true
                false
            }
        }
        if (!startedFg) {
            stopSelf()
            return START_NOT_STICKY
        }
        if (shouldStopImmediately) {
            stopForegroundSafely()
            stopSelf()
            return START_NOT_STICKY
        }
        if (!wantRunning(prefs)) {
            markStopped()
            stopForegroundSafely()
            stopSelf()
            return START_NOT_STICKY
        }
        if (!needForegroundPromote) {
            publishStatusNotificationIfChanged(
                explicitIconId = activeIconId,
                forceRefresh = isRefreshIcon,
            )
        }

        if (sseJob?.isActive != true) {
            sseJob = serviceScope.launch { runGatewayStreamLoop() }
        }
        val nextNtfyKey = fingerprintNtfy(prefs)
        val ntfyChanged =
            synchronized(stateLock) {
                val changed = lastNtfyFingerprint != null && lastNtfyFingerprint != nextNtfyKey
                lastNtfyFingerprint = nextNtfyKey
                changed
            }
        if (ntfyJob?.isActive != true) {
            ntfyJob =
                serviceScope.launch {
                    NtfyPushListener.runLoop(
                        context = applicationContext,
                        settingsProvider = { prefsStore.load() },
                        onOpen = { closer -> activeNtfyCloser.set(closer) },
                        onConnected = { up -> updateNtfyState(connected = up) },
                    )
                }
        } else if (ntfyChanged) {
            activeNtfyCloser.getAndSet(null)?.invoke()
        }
        return START_STICKY
    }

    private fun currentStatusTextLocked(): String =
        AgentNotifications.formatMonitorNotificationText(
            AgentNotifications.MonitorNotificationState(
                gatewayEnabled = gatewayEnabled,
                gatewayConnected = gatewayConnected,
                gatewayEverConnected = gatewayEverConnected,
                ntfyEnabled = ntfyEnabled,
                ntfyConnected = ntfyConnected,
                ntfyEverConnected = ntfyEverConnected,
            ),
        )

    private fun enterForegroundSafely(statusText: String, iconPresetId: String): Boolean {
        val notif = AgentNotifications.connectionNotification(this, statusText, iconPresetId)
        return try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
                startForeground(
                    AgentNotifications.FOREGROUND_NOTIFICATION_ID,
                    notif,
                    ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE,
                )
            } else {
                startForeground(AgentNotifications.FOREGROUND_NOTIFICATION_ID, notif)
            }
            synchronized(stateLock) {
                inForeground = true
                lastRenderedStatusText = statusText
                lastRenderedIconId = iconPresetId
            }
            true
        } catch (_: SecurityException) {
            false
        } catch (err: Throwable) {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S &&
                err is ForegroundServiceStartNotAllowedException
            ) {
                false
            } else {
                false
            }
        }
    }

    private fun stopForegroundSafely() {
        synchronized(stateLock) {
            inForeground = false
            lastRenderedStatusText = null
            lastRenderedIconId = null
        }
        runCatching {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
                stopForeground(STOP_FOREGROUND_REMOVE)
            } else {
                @Suppress("DEPRECATION")
                stopForeground(true)
            }
        }
    }

    private fun updateGatewayState(enabled: Boolean, connected: Boolean, ntfyConfigured: Boolean? = null) {
        val nextIconId = AppIconManager.resolveActivePreset(applicationContext).id
        val publish =
            synchronized(stateLock) {
                gatewayEnabled = enabled
                gatewayConnected = enabled && connected
                if (gatewayConnected) {
                    gatewayEverConnected = true
                }
                if (ntfyConfigured != null) {
                    ntfyEnabled = ntfyConfigured
                    if (!ntfyConfigured) ntfyConnected = false
                }
                val nextText = currentStatusTextLocked()
                if (!shouldRepublishForegroundNotification(lastRenderedStatusText, nextText, lastRenderedIconId, nextIconId)) {
                    null
                } else {
                    lastRenderedStatusText = nextText
                    lastRenderedIconId = nextIconId
                    nextText to nextIconId
                }
            }
        if (publish != null) {
            postForegroundNotification(publish.first, publish.second)
        }
    }

    private fun updateNtfyState(connected: Boolean) {
        val nextIconId = AppIconManager.resolveActivePreset(applicationContext).id
        val publish =
            synchronized(stateLock) {
                ntfyConnected = ntfyEnabled && connected
                if (ntfyConnected) {
                    ntfyEverConnected = true
                }
                val nextText = currentStatusTextLocked()
                if (!shouldRepublishForegroundNotification(lastRenderedStatusText, nextText, lastRenderedIconId, nextIconId)) {
                    null
                } else {
                    lastRenderedStatusText = nextText
                    lastRenderedIconId = nextIconId
                    nextText to nextIconId
                }
            }
        if (publish != null) {
            postForegroundNotification(publish.first, publish.second)
        }
    }

    private fun publishStatusNotificationIfChanged(
        explicitIconId: String? = null,
        forceRefresh: Boolean = false,
    ) {
        val nextIconId = AppIconManager.resolveActivePreset(applicationContext, explicitIconId).id
        val publish =
            synchronized(stateLock) {
                val nextText = currentStatusTextLocked()
                if (
                    !shouldRepublishForegroundNotification(
                        lastText = lastRenderedStatusText,
                        nextText = nextText,
                        lastIconId = lastRenderedIconId,
                        nextIconId = nextIconId,
                        forceRefresh = forceRefresh,
                    )
                ) {
                    null
                } else {
                    lastRenderedStatusText = nextText
                    lastRenderedIconId = nextIconId
                    nextText to nextIconId
                }
            }
        if (publish != null) {
            postForegroundNotification(publish.first, publish.second)
        }
    }

    private fun postForegroundNotification(statusText: String, iconPresetId: String) {
        if (destroyed.get()) return
        val mgr = getSystemService(NotificationManager::class.java)
        runCatching {
            mgr?.notify(
                AgentNotifications.FOREGROUND_NOTIFICATION_ID,
                AgentNotifications.connectionNotification(applicationContext, statusText, iconPresetId),
            )
        }
    }

    private suspend fun runGatewayStreamLoop() {
        val app = applicationContext as? AgentHubApplication
        val configStore = app?.secureConfigStore ?: SecureConfigStore(applicationContext)
        val prefsStore = app?.notificationPrefsStore ?: NotificationPrefsStore(applicationContext)
        val monitor = app?.notificationMonitor ?: SessionNotificationMonitor(applicationContext)

        while (serviceScope.isActive && !destroyed.get()) {
            val settings = prefsStore.load()
            val ntfyActive = isNtfyActive(settings)
            if (!wantRunning(settings)) {
                markStopped()
                stopForegroundSafely()
                stopSelf()
                return
            }
            if (!settings.backgroundMonitor) {
                updateGatewayState(enabled = false, connected = false, ntfyConfigured = ntfyActive)
                delay(5_000L)
                continue
            }
            val cfg = configStore.load()
            if (cfg == null || cfg.gatewayError() != null) {
                updateGatewayState(enabled = false, connected = false, ntfyConfigured = ntfyActive)
                if (!ntfyActive) {
                    markStopped()
                    stopForegroundSafely()
                    stopSelf()
                    return
                }
                delay(10_000L)
                continue
            }

            updateGatewayState(
                enabled = true,
                connected = GatewayStreamHub.isConnected(cfg),
                ntfyConfigured = ntfyActive,
            )

            val credentialKey = fingerprintConfig(cfg)
            var unauthorized = false
            try {
                coroutineScope {
                    val gateway = AgentGateway(cfg)
                    var reconcileJob: Job? = null
                    val reconcileApprovals = {
                        if (reconcileJob?.isActive != true) {
                            reconcileJob = launch {
                                val snapshot = try {
                                    gateway.fetchSnapshot()
                                } catch (cancel: CancellationException) {
                                    throw cancel
                                } catch (_: Exception) {
                                    null
                                }
                                if (snapshot != null && isActive) monitor.onSnapshot(snapshot, cfg)
                            }
                        }
                    }
                    val collectJob =
                        launch {
                            GatewayStreamHub.subscribe(cfg).collect { signal ->
                                when (signal) {
                                    is GatewayStreamSignal.Connected -> {
                                        updateGatewayState(enabled = true, connected = signal.connected)
                                        if (signal.connected) reconcileApprovals()
                                    }
                                    is GatewayStreamSignal.Frame ->
                                        signal.frame.remoteEvent?.let { monitor.onRemoteEvent(it, cfg) }
                                    is GatewayStreamSignal.AuthFailure ->
                                        if (signal.status == 401) {
                                            updateGatewayState(enabled = true, connected = false)
                                            unauthorized = true
                                            cancel()
                                        }
                                    GatewayStreamSignal.Resync -> reconcileApprovals()
                                    is GatewayStreamSignal.Cursor -> Unit
                                }
                            }
                        }
                    val watchJob =
                        launch {
                            while (isActive && collectJob.isActive) {
                                delay(3_000L)
                                val curPrefs = prefsStore.load()
                                val curKey = configStore.load()?.let(::fingerprintConfig)
                                if (destroyed.get() ||
                                    !wantRunning(curPrefs) ||
                                    !curPrefs.backgroundMonitor ||
                                    curKey != credentialKey
                                ) {
                                    collectJob.cancel()
                                    break
                                }
                            }
                        }
                    collectJob.join()
                    watchJob.cancel()
                    reconcileJob?.cancel()
                }
            } catch (cancel: CancellationException) {
                if (!serviceScope.isActive || destroyed.get()) throw cancel
            }

            if (unauthorized) {
                markStopped()
                stopForegroundSafely()
                stopSelf()
                return
            }
        }
    }

    override fun onTimeout(startId: Int, fgsType: Int) {
        markStopped()
        stopForegroundSafely()
        stopSelf(startId)
    }

    override fun onDestroy() {
        destroyed.set(true)
        markStopped()
        activeNtfyCloser.getAndSet(null)?.invoke()
        sseJob?.cancel()
        ntfyJob?.cancel()
        serviceScope.cancel()
        stopForegroundSafely()
        AgentNotifications.cancel(applicationContext, AgentNotifications.FOREGROUND_NOTIFICATION_ID)
        super.onDestroy()
    }

    companion object {
        private const val ACTION_STOP = "com.agentplatform.mobile.notify.ACTION_STOP"
        private const val ACTION_SYNC = "com.agentplatform.mobile.notify.ACTION_SYNC"
        private const val ACTION_REFRESH_ICON = "com.agentplatform.mobile.notify.ACTION_REFRESH_ICON"
        private const val EXTRA_ICON_PRESET_ID = "icon_preset_id"
        private val lifecycleLock = Any()

        internal fun shouldRepublishForegroundNotification(
            lastText: String?,
            nextText: String,
            lastIconId: String?,
            nextIconId: String,
            forceRefresh: Boolean = false,
        ): Boolean = forceRefresh || lastText != nextText || lastIconId != nextIconId

        /** Refreshes the ongoing monitor notification icon immediately when the user switches app icons. */
        fun refreshNotificationIcon(context: Context, presetId: String? = null) {
            val appCtx = context.applicationContext
            val active = synchronized(lifecycleLock) { isRunning || isStarting }
            if (!active) return
            runCatching {
                val intent =
                    Intent(appCtx, AgentMonitorService::class.java)
                        .setAction(ACTION_REFRESH_ICON)
                        .apply {
                            val clean = presetId?.trim()?.takeIf { it.isNotEmpty() }
                            if (clean != null) putExtra(EXTRA_ICON_PRESET_ID, clean)
                        }
                appCtx.startService(intent)
            }
        }
        private var isStarting = false
        private var isRunning = false
        private var stopRequested = false

        private fun markStopped() {
            synchronized(lifecycleLock) {
                isStarting = false
                isRunning = false
                stopRequested = false
            }
        }

        internal fun isNtfyActive(settings: NotificationSettings): Boolean =
            settings.ntfyEnabled && settings.ntfyTopic.isNotBlank()

        fun wantRunning(settings: NotificationSettings): Boolean =
            settings.backgroundMonitor || isNtfyActive(settings)

        fun sync(context: Context, settings: NotificationSettings, allowFromBackground: Boolean = false) {
            val appCtx = context.applicationContext
            if (!wantRunning(settings)) {
                stop(appCtx)
                return
            }
            if (!AppVisibility.visible.value && !allowFromBackground) {
                return
            }
            var notifyRunningService = false
            val shouldStart = synchronized(lifecycleLock) {
                stopRequested = false
                when {
                    isRunning -> {
                        notifyRunningService = true
                        false
                    }
                    isStarting -> false
                    else -> {
                        isStarting = true
                        true
                    }
                }
            }
            if (!shouldStart) {
                if (notifyRunningService && AppVisibility.visible.value) {
                    runCatching {
                        appCtx.startService(
                            Intent(appCtx, AgentMonitorService::class.java).setAction(ACTION_SYNC),
                        )
                    }
                }
                return
            }
            val started = runCatching {
                ContextCompat.startForegroundService(appCtx, Intent(appCtx, AgentMonitorService::class.java))
            }.isSuccess
            if (!started) {
                synchronized(lifecycleLock) {
                    isStarting = false
                }
            }
        }

        fun stop(context: Context) {
            val appCtx = context.applicationContext
            val canStopDirectly = synchronized(lifecycleLock) {
                when {
                    isStarting -> {
                        // Never call stopService() before onStartCommand() completes startForeground()!
                        stopRequested = true
                        false
                    }
                    isRunning -> {
                        isRunning = false
                        stopRequested = false
                        true
                    }
                    else -> false
                }
            }
            if (canStopDirectly) {
                runCatching { appCtx.stopService(Intent(appCtx, AgentMonitorService::class.java)) }
            }
        }

        internal fun fingerprintConfig(cfg: AppConfig): String {
            val norm = cfg.normalized()
            return "${norm.gatewayBase}|${norm.fallbackGatewayBase}|${norm.accessToken}|${norm.sessionCookie}|${norm.developmentUserId}"
        }

        internal fun fingerprintNtfy(settings: NotificationSettings): String =
            "${settings.ntfyEnabled}|${settings.ntfyServer.trim().trimEnd('/')}|${settings.ntfyTopic.trim()}|${settings.ntfyToken.trim()}"
    }
}
