package com.agentplatform.mobile.notify

import android.app.NotificationManager
import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.media.AudioAttributes
import android.media.AudioManager
import android.media.RingtoneManager
import android.media.ToneGenerator
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.os.SystemClock
import android.provider.Settings

internal enum class StartupProactivePermissionStep {
    NONE,
    REQUEST_RUNTIME_PERMISSION,
    REQUEST_BATTERY_EXEMPTION,
    SHEET_ENABLE_NOTIFICATIONS,
    SHEET_ENABLE_CHANNEL_HEADS_UP,
    SHEET_CONFIRM_OEM_FLOAT,
}

/**
 * Shared sound, channel health, acoustic fallback, and OEM power/banner settings
 * helpers for AgentHub Android notifications.
 *
 * Author: Tanner
 */
internal object NotificationChannelDiagnostics {
    val ALERT_VIBRATION_PATTERN = longArrayOf(0L, 180L, 80L, 180L)
    private const val FALLBACK_TONE_COOLDOWN_MS = 1_500L

    @Volatile
    private var lastFallbackToneAtMs: Long = 0L

    fun defaultAlertSoundUri(): Uri =
        RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION)
            ?: Settings.System.DEFAULT_NOTIFICATION_URI

    fun defaultAlertAudioAttributes(): AudioAttributes =
        AudioAttributes.Builder()
            .setUsage(AudioAttributes.USAGE_NOTIFICATION)
            .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
            .build()

    private val OEM_MANUAL_FLOAT_BRANDS = listOf(
        "vivo", "iqoo", "xiaomi", "redmi", "poco", "oppo", "oneplus", "realme", "huawei", "honor",
    )

    internal fun evaluateAlertChannelHeadsUpAndSoundReady(
        importance: Int,
        hasSound: Boolean,
    ): Boolean = importance >= NotificationManager.IMPORTANCE_HIGH && hasSound

    internal fun isOemRequiringManualFloatGrant(
        manufacturer: String? = Build.MANUFACTURER,
        brand: String? = Build.BRAND,
    ): Boolean {
        val tags = listOfNotNull(manufacturer, brand)
        return tags.any { raw ->
            OEM_MANUAL_FLOAT_BRANDS.any { needle -> raw.contains(needle, ignoreCase = true) }
        }
    }

    internal fun resolveAgentHubProactivePermissionStep(
        sdkInt: Int,
        alertsWanted: Boolean,
        hasRuntimePermission: Boolean,
        notificationsEnabled: Boolean,
        headsUpReady: Boolean,
        batteryOptimizationIgnored: Boolean,
        permanentlyDenied: Boolean,
        shouldShowRationale: Boolean,
        alreadyRequestedRuntimeThisLaunch: Boolean,
        alreadyRequestedBatteryThisLaunch: Boolean,
        autoBatteryPromptedBefore: Boolean,
        isOemManualFloatRom: Boolean,
        oemFloatConfirmedV3: Boolean,
        snoozedNotifThisLaunch: Boolean,
        snoozedHeadsUpThisLaunch: Boolean,
    ): StartupProactivePermissionStep {
        if (!alertsWanted) return StartupProactivePermissionStep.NONE
        if (!hasRuntimePermission &&
            sdkInt >= 33 &&
            (!permanentlyDenied || shouldShowRationale) &&
            !alreadyRequestedRuntimeThisLaunch
        ) {
            return StartupProactivePermissionStep.REQUEST_RUNTIME_PERMISSION
        }
        if (!notificationsEnabled) {
            return if (snoozedNotifThisLaunch) StartupProactivePermissionStep.NONE
            else StartupProactivePermissionStep.SHEET_ENABLE_NOTIFICATIONS
        }
        if (!batteryOptimizationIgnored && !alreadyRequestedBatteryThisLaunch && !autoBatteryPromptedBefore) {
            return StartupProactivePermissionStep.REQUEST_BATTERY_EXEMPTION
        }
        if (!headsUpReady) {
            return if (snoozedHeadsUpThisLaunch) StartupProactivePermissionStep.NONE
            else StartupProactivePermissionStep.SHEET_ENABLE_CHANNEL_HEADS_UP
        }
        if (isOemManualFloatRom && !oemFloatConfirmedV3) {
            return if (snoozedHeadsUpThisLaunch) StartupProactivePermissionStep.NONE
            else StartupProactivePermissionStep.SHEET_CONFIRM_OEM_FLOAT
        }
        return StartupProactivePermissionStep.NONE
    }

    fun isIgnoringBatteryOptimizations(context: Context): Boolean = runCatching {
        val pm = context.applicationContext.getSystemService(PowerManager::class.java)
        pm?.isIgnoringBatteryOptimizations(context.packageName) == true
    }.getOrDefault(false)

    fun requestIgnoreBatteryOptimizations(context: Context): Boolean {
        val appCtx = context.applicationContext
        val pkgUri = Uri.fromParts("package", appCtx.packageName, null)
        val direct = Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, pkgUri)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        if (tryStartActivity(appCtx, direct)) return true
        val listIntent = Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        if (tryStartActivity(appCtx, listIntent)) return true
        return tryStartActivity(appCtx, appDetailsIntent(appCtx.packageName))
    }

    fun openAppNotificationSettings(context: Context): Boolean {
        val appCtx = context.applicationContext
        AgentNotifications.ensureChannels(appCtx)
        val appNotifIntent = Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).apply {
            putExtra(Settings.EXTRA_APP_PACKAGE, appCtx.packageName)
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        if (tryStartActivity(appCtx, appNotifIntent)) return true
        return tryStartActivity(appCtx, appDetailsIntent(appCtx.packageName))
    }

    fun playFallbackSoundIfChannelMuted(context: Context, channelId: String?) {
        if (channelId.isNullOrBlank() || channelId == AgentNotifications.CHANNEL_CONNECTION) return
        val appCtx = context.applicationContext
        runCatching {
            val mgr = appCtx.getSystemService(NotificationManager::class.java) ?: return
            val ch = mgr.getNotificationChannel(channelId) ?: return
            if (ch.importance == NotificationManager.IMPORTANCE_NONE) return
            if (evaluateAlertChannelHeadsUpAndSoundReady(ch.importance, ch.sound != null)) return
            if (mgr.currentInterruptionFilter != NotificationManager.INTERRUPTION_FILTER_ALL) return
            val am = appCtx.getSystemService(AudioManager::class.java) ?: return
            if (am.ringerMode != AudioManager.RINGER_MODE_NORMAL) return
            if (am.getStreamVolume(AudioManager.STREAM_NOTIFICATION) <= 0) return
            val now = SystemClock.elapsedRealtime()
            if (now - lastFallbackToneAtMs < FALLBACK_TONE_COOLDOWN_MS) return
            lastFallbackToneAtMs = now
            val played = runCatching {
                val ringtone = RingtoneManager.getRingtone(appCtx, defaultAlertSoundUri()) ?: return@runCatching false
                ringtone.audioAttributes = defaultAlertAudioAttributes()
                ringtone.play()
                true
            }.getOrDefault(false)
            if (!played) {
                val tg = ToneGenerator(AudioManager.STREAM_NOTIFICATION, 80)
                tg.startTone(ToneGenerator.TONE_PROP_BEEP, 180)
                Handler(Looper.getMainLooper()).postDelayed({ runCatching { tg.release() } }, 300L)
            }
        }
    }

    fun openAlertChannelOrAppSettings(context: Context): Boolean {
        val appCtx = context.applicationContext
        AgentNotifications.ensureChannels(appCtx)
        val mgr = appCtx.getSystemService(NotificationManager::class.java)
        val degradedChannelId =
            if (mgr != null) {
                listOf(
                    AgentNotifications.CHANNEL_REQUESTS,
                    AgentNotifications.CHANNEL_REPLIES,
                    AgentNotifications.CHANNEL_ERRORS,
                ).firstOrNull { id ->
                    val ch = mgr.getNotificationChannel(id)
                    ch != null && !evaluateAlertChannelHeadsUpAndSoundReady(ch.importance, ch.sound != null)
                }
            } else {
                null
            }
        if (degradedChannelId != null) {
            val channelIntent = Intent(Settings.ACTION_CHANNEL_NOTIFICATION_SETTINGS).apply {
                putExtra(Settings.EXTRA_APP_PACKAGE, appCtx.packageName)
                putExtra(Settings.EXTRA_CHANNEL_ID, degradedChannelId)
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            if (tryStartActivity(appCtx, channelIntent)) return true
        }
        val appNotifIntent = Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).apply {
            putExtra(Settings.EXTRA_APP_PACKAGE, appCtx.packageName)
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        if (tryStartActivity(appCtx, appNotifIntent)) return true
        return tryStartActivity(appCtx, appDetailsIntent(appCtx.packageName))
    }

    internal fun buildOemPowerSpecs(
        manufacturer: String? = Build.MANUFACTURER,
        brand: String? = Build.BRAND,
    ): List<Pair<String, String>> {
        val tags = listOfNotNull(manufacturer, brand)
        fun hasAny(vararg needles: String): Boolean =
            tags.any { raw -> needles.any { n -> raw.contains(n, ignoreCase = true) } }
        return when {
            hasAny("vivo", "iqoo") -> listOf(
                "com.iqoo.powersaving" to "com.iqoo.powersaving.PowerSavingManagerActivity",
                "com.vivo.abe" to "com.vivo.applicationbehaviorengine.ui.ExcessivePowerManagerActivity",
                "com.iqoo.powersaving" to "com.iqoo.powersaving.fuelgauge.PowerUsageSummaryActivity",
                "com.vivo.permissionmanager" to "com.vivo.permissionmanager.activity.BgStartUpManagerActivity",
                "com.iqoo.secure" to "com.iqoo.secure.ui.phoneoptimize.BgStartUpManager",
            )
            hasAny("xiaomi", "redmi", "poco") -> listOf(
                "com.miui.powerkeeper" to "com.miui.powerkeeper.ui.HiddenAppsConfigActivity",
                "com.miui.securitycenter" to "com.miui.permcenter.autostart.AutoStartManagementActivity",
            )
            hasAny("oppo", "oneplus", "realme") -> listOf(
                "com.oplus.battery" to "com.oplus.powermanager.fuelgaue.PowerUsageModelActivity",
                "com.coloros.oppoguardelf" to "com.coloros.powermanager.fuelgaue.PowerUsageModelActivity",
                "com.coloros.safecenter" to "com.coloros.safecenter.startupapp.StartupAppListActivity",
            )
            hasAny("huawei", "honor") -> listOf(
                "com.huawei.systemmanager" to "com.huawei.systemmanager.startupmgr.ui.StartupNormalAppListActivity",
                "com.hihonor.systemmanager" to "com.hihonor.systemmanager.startupmgr.ui.StartupNormalAppListActivity",
            )
            else -> emptyList()
        }
    }

    fun openOemBackgroundPowerSettings(context: Context): Boolean {
        val appCtx = context.applicationContext
        val pkg = appCtx.packageName
        val pm = appCtx.packageManager
        for ((targetPkg, cls) in buildOemPowerSpecs()) {
            val intent = Intent()
                .setClassName(targetPkg, cls)
                .putExtra("package_name", pkg)
                .apply {
                    if (targetPkg == "com.miui.powerkeeper") putExtra("package_label", "AgentHub")
                }
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            val resolvable = runCatching { pm.resolveActivity(intent, 0) != null }.getOrDefault(true)
            if (resolvable && tryStartActivity(appCtx, intent)) return true
        }
        val ignoreBattery = Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        if (tryStartActivity(appCtx, ignoreBattery)) return true
        return tryStartActivity(appCtx, appDetailsIntent(pkg))
    }

    private fun appDetailsIntent(pkg: String): Intent =
        Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", pkg, null))
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)

    private fun tryStartActivity(context: Context, intent: Intent): Boolean =
        try {
            context.startActivity(intent)
            true
        } catch (_: ActivityNotFoundException) {
            false
        } catch (_: SecurityException) {
            false
        } catch (_: Throwable) {
            false
        }
}
