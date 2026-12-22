package com.agentplatform.mobile.notify

import android.content.Context
import com.agentplatform.mobile.AgentHubApplication
import com.agentplatform.mobile.BuildConfig
import com.agentplatform.mobile.data.SecureConfigStore
import java.net.URI
import java.util.Calendar
import java.util.Locale

/** Persisted notification & quiet-hours preferences (learned from Kyllene). */
data class NotificationSettings(
    val notifyApprovals: Boolean = true,
    val notifyReplies: Boolean = true,
    val notifyErrors: Boolean = true,
    val inAppBanner: Boolean = true,
    val fcmPushEnabled: Boolean = true,
    val backgroundMonitor: Boolean = !BuildConfig.FCM_CONFIGURED,
    val quietHoursEnabled: Boolean = false,
    val quietFromMinute: Int = 22 * 60,
    val quietUntilMinute: Int = 7 * 60,
    val ntfyEnabled: Boolean = false,
    val ntfyServer: String = "https://ntfy.sh",
    val ntfyTopic: String = "",
    val ntfyToken: String = "",
) {
    fun isQuietNow(currentMinuteOfDay: Int = currentLocalMinuteOfDay()): Boolean =
        quietHoursEnabled && inQuietWindow(quietFromMinute, quietUntilMinute, currentMinuteOfDay)
}

/**
 * Pure midnight-safe quiet-window predicate (JVM unit-testable).
 * Returns true if [currentMinute] falls within `[fromMinute, untilMinute)`.
 */
fun inQuietWindow(fromMinute: Int, untilMinute: Int, currentMinute: Int): Boolean {
    val from = fromMinute.mod(1440)
    val until = untilMinute.mod(1440)
    val now = currentMinute.mod(1440)
    if (from == until) return false
    return if (from < until) {
        now in from until until
    } else {
        now >= from || now < until
    }
}

fun formatMinuteOfDay(minute: Int): String {
    val norm = minute.mod(1440)
    val h = norm / 60
    val m = norm % 60
    return String.format(Locale.US, "%02d:%02d", h, m)
}

fun currentLocalMinuteOfDay(): Int {
    val cal = Calendar.getInstance()
    return cal.get(Calendar.HOUR_OF_DAY) * 60 + cal.get(Calendar.MINUTE)
}

/** Validates an HTTPS ntfy server base URL, returning an error message or null if valid. */
fun validateNtfyServer(raw: String): String? {
    val trimmed = raw.trim()
    if (trimmed.isEmpty()) return "请填写 ntfy 服务器地址"
    if (trimmed.any { it.isISOControl() || it.isWhitespace() }) return "服务器地址不能包含空格或控制字符"
    val uri = runCatching { URI(trimmed) }.getOrNull() ?: return "服务器地址格式无效"
    if (!uri.scheme.equals("https", ignoreCase = true)) return "仅支持 https:// 安全连接"
    if (uri.host.isNullOrBlank()) return "服务器地址缺少有效域名"
    if (!uri.userInfo.isNullOrEmpty() || uri.query != null || uri.fragment != null) {
        return "服务器地址不能包含账号信息、查询参数或锚点"
    }
    return null
}

/** Validates an ntfy topic name, returning an error message or null if valid. */
fun validateNtfyTopic(raw: String): String? {
    val trimmed = raw.trim()
    if (trimmed.isEmpty()) return "请填写订阅 Topic"
    if (trimmed.length > 128) return "Topic 长度不能超过 128 个字符"
    if (trimmed.any { it.isISOControl() || it.isWhitespace() || it == '/' || it == '?' || it == '#' }) {
        return "Topic 不能包含空格、斜杠或控制字符"
    }
    return null
}

/** Validates an optional ntfy access token (blocks CRLF header injection). */
fun validateNtfyToken(raw: String): String? {
    val trimmed = raw.trim()
    if (trimmed.isEmpty()) return null
    if (trimmed.length > 512) return "Token 长度过长"
    if (trimmed.any { it.isISOControl() || it == '\r' || it == '\n' }) {
        return "Token 不能包含换行或控制字符"
    }
    return null
}

private val THINK_TAG_RE = Regex("<(?:think|thinking|thought)>[\\s\\S]*?(?:</(?:think|thinking|thought)>|$)", RegexOption.IGNORE_CASE)
private val FENCED_CODE_RE = Regex("```[a-zA-Z0-9_-]*\\s*[\\s\\S]*?```")
private val INLINE_CODE_RE = Regex("`([^`]+)`")
private val MD_LINK_RE = Regex("\\[([^\\]]+)]\\([^)]*\\)")
private val MD_EMPHASIS_RE = Regex("[*_~#>]")
private val WHITESPACE_RE = Regex("\\s+")

/** Strips Markdown syntax and thinking blocks into crisp notification text. */
fun toPlainNotificationText(raw: String, maxChars: Int = 240): String {
    val cleaned =
        raw
            .replace(THINK_TAG_RE, " ")
            .replace(FENCED_CODE_RE, " [代码片段] ")
            .replace(MD_LINK_RE, "$1")
            .replace(INLINE_CODE_RE, "$1")
            .replace(MD_EMPHASIS_RE, "")
            .replace(WHITESPACE_RE, " ")
            .trim()
    if (cleaned.length <= maxChars) return cleaned
    return cleaned.take(maxChars - 1).trimEnd() + "…"
}

/**
 * Determines whether the app should automatically request Android 13+
 * `POST_NOTIFICATIONS` on cold startup (before or after sign-in).
 */
internal fun shouldAutoRequestNotificationPermission(
    sdkInt: Int,
    hasPermission: Boolean,
    alreadyRequestedThisLaunch: Boolean,
    permanentlyDenied: Boolean,
    shouldShowRationale: Boolean,
): Boolean {
    if (sdkInt < 33 || hasPermission || alreadyRequestedThisLaunch) return false
    if (permanentlyDenied && !shouldShowRationale) return false
    return true
}

internal data class FcmZeroBarMigrationResult(
    val backgroundMonitor: Boolean,
    val ntfyEnabled: Boolean,
    val shouldPersistMigration: Boolean,
)

/**
 * Pure one-time migration that disables legacy foreground-service channels
 * (`backgroundMonitor` and `ntfyEnabled`) when upgrading onto an FCM-enabled build
 * while preserving saved ntfy server/topic/token credentials if the user re-enables them.
 */
internal fun resolveFcmZeroBarMigration(
    fcmConfigured: Boolean,
    fcmPushEnabled: Boolean,
    migratedV2: Boolean,
    storedBackgroundMonitor: Boolean?,
    storedNtfyEnabled: Boolean,
): FcmZeroBarMigrationResult {
    if (fcmConfigured && fcmPushEnabled && !migratedV2) {
        return FcmZeroBarMigrationResult(
            backgroundMonitor = false,
            ntfyEnabled = false,
            shouldPersistMigration = true,
        )
    }
    return FcmZeroBarMigrationResult(
        backgroundMonitor = storedBackgroundMonitor ?: !fcmConfigured,
        ntfyEnabled = storedNtfyEnabled,
        shouldPersistMigration = false,
    )
}

class NotificationPrefsStore(context: Context) {
    private val appCtx = context.applicationContext
    private val prefs = appCtx.getSharedPreferences(STORE_NAME, Context.MODE_PRIVATE)
    private val secureStore: SecureConfigStore
        get() = (appCtx as? AgentHubApplication)?.secureConfigStore ?: SecureConfigStore(appCtx)

    fun load(): NotificationSettings {
        // Migrate any legacy plaintext ntfy_token into AndroidKeyStore-backed storage once.
        val legacyPlain = prefs.getString(KEY_NTFY_TOKEN, null)
        val token =
            if (!legacyPlain.isNullOrBlank()) {
                secureStore.saveAuxiliarySecret(AUX_NTFY_TOKEN, legacyPlain.trim())
                prefs.edit().remove(KEY_NTFY_TOKEN).apply()
                legacyPlain.trim()
            } else {
                if (legacyPlain != null) {
                    prefs.edit().remove(KEY_NTFY_TOKEN).apply()
                }
                secureStore.loadAuxiliarySecret(AUX_NTFY_TOKEN)
            }
        val fcmEnabled = prefs.getBoolean(KEY_FCM_ENABLED, true)
        val migration =
            resolveFcmZeroBarMigration(
                fcmConfigured = BuildConfig.FCM_CONFIGURED,
                fcmPushEnabled = fcmEnabled,
                migratedV2 = prefs.getBoolean(KEY_FCM_ZERO_BAR_V2, false),
                storedBackgroundMonitor =
                    if (prefs.contains(KEY_BG_MONITOR)) prefs.getBoolean(KEY_BG_MONITOR, false) else null,
                storedNtfyEnabled = prefs.getBoolean(KEY_NTFY_ENABLED, false),
            )
        if (migration.shouldPersistMigration) {
            prefs.edit()
                .putBoolean(KEY_BG_MONITOR, migration.backgroundMonitor)
                .putBoolean(KEY_NTFY_ENABLED, migration.ntfyEnabled)
                .putBoolean(KEY_FCM_BG_MIGRATED, true)
                .putBoolean(KEY_FCM_ZERO_BAR_V2, true)
                .apply()
        }
        return NotificationSettings(
            notifyApprovals = prefs.getBoolean(KEY_APPROVALS, true),
            notifyReplies = prefs.getBoolean(KEY_REPLIES, true),
            notifyErrors = prefs.getBoolean(KEY_ERRORS, true),
            inAppBanner = prefs.getBoolean(KEY_IN_APP_BANNER, true),
            fcmPushEnabled = fcmEnabled,
            backgroundMonitor = migration.backgroundMonitor,
            quietHoursEnabled = prefs.getBoolean(KEY_QUIET_ENABLED, false),
            quietFromMinute = prefs.getInt(KEY_QUIET_FROM, 22 * 60),
            quietUntilMinute = prefs.getInt(KEY_QUIET_UNTIL, 7 * 60),
            ntfyEnabled = migration.ntfyEnabled,
            ntfyServer = prefs.getString(KEY_NTFY_SERVER, "https://ntfy.sh").orEmpty().ifBlank { "https://ntfy.sh" },
            ntfyTopic = prefs.getString(KEY_NTFY_TOPIC, "").orEmpty(),
            ntfyToken = token,
        )
    }

    fun save(settings: NotificationSettings) {
        val cleanToken = settings.ntfyToken.trim()
        if (cleanToken.isEmpty()) {
            secureStore.clearAuxiliarySecret(AUX_NTFY_TOKEN)
        } else {
            secureStore.saveAuxiliarySecret(AUX_NTFY_TOKEN, cleanToken)
        }
        prefs.edit()
            .putBoolean(KEY_APPROVALS, settings.notifyApprovals)
            .putBoolean(KEY_REPLIES, settings.notifyReplies)
            .putBoolean(KEY_ERRORS, settings.notifyErrors)
            .putBoolean(KEY_IN_APP_BANNER, settings.inAppBanner)
            .putBoolean(KEY_FCM_ENABLED, settings.fcmPushEnabled)
            .putBoolean(KEY_BG_MONITOR, settings.backgroundMonitor)
            .apply {
                if (BuildConfig.FCM_CONFIGURED) {
                    putBoolean(KEY_FCM_BG_MIGRATED, true)
                    putBoolean(KEY_FCM_ZERO_BAR_V2, true)
                }
            }
            .putBoolean(KEY_QUIET_ENABLED, settings.quietHoursEnabled)
            .putInt(KEY_QUIET_FROM, settings.quietFromMinute)
            .putInt(KEY_QUIET_UNTIL, settings.quietUntilMinute)
            .putBoolean(KEY_NTFY_ENABLED, settings.ntfyEnabled)
            .putString(KEY_NTFY_SERVER, settings.ntfyServer.trim())
            .putString(KEY_NTFY_TOPIC, settings.ntfyTopic.trim())
            .remove(KEY_NTFY_TOKEN)
            .apply()
    }

    fun hasPromptedNotificationPermission(): Boolean =
        prefs.getBoolean(KEY_PERMISSION_PROMPTED, false)

    fun markNotificationPermissionPrompted() {
        prefs.edit().putBoolean(KEY_PERMISSION_PROMPTED, true).apply()
    }

    fun isNotificationPermissionPermanentlyDenied(): Boolean =
        prefs.getBoolean(KEY_PERMISSION_PERMANENTLY_DENIED, false)

    fun setNotificationPermissionPermanentlyDenied(denied: Boolean) {
        prefs.edit().putBoolean(KEY_PERMISSION_PERMANENTLY_DENIED, denied).apply()
    }

    fun hasAutoPromptedBatteryOptimization(): Boolean =
        prefs.getBoolean(KEY_AUTO_BATTERY_PROMPTED_V1, false)

    fun markAutoPromptedBatteryOptimization() {
        prefs.edit().putBoolean(KEY_AUTO_BATTERY_PROMPTED_V1, true).apply()
    }

    fun isOemFloatConfirmedV3(): Boolean =
        prefs.getBoolean(KEY_OEM_FLOAT_CONFIRMED_V3, false)

    fun setOemFloatConfirmedV3(confirmed: Boolean) {
        prefs.edit().putBoolean(KEY_OEM_FLOAT_CONFIRMED_V3, confirmed).apply()
    }

    private companion object {
        const val STORE_NAME = "agent_platform_notifications"
        const val KEY_PERMISSION_PROMPTED = "notification_permission_prompted"
        const val KEY_PERMISSION_PERMANENTLY_DENIED = "notification_permission_permanently_denied"
        const val KEY_AUTO_BATTERY_PROMPTED_V1 = "auto_battery_prompted_v1"
        const val KEY_OEM_FLOAT_CONFIRMED_V3 = "oem_float_confirmed_v3"
        const val AUX_NTFY_TOKEN = "ntfy_token"
        const val KEY_APPROVALS = "notify_approvals"
        const val KEY_REPLIES = "notify_replies"
        const val KEY_ERRORS = "notify_errors"
        const val KEY_IN_APP_BANNER = "in_app_banner"
        const val KEY_FCM_ENABLED = "fcm_push_enabled"
        const val KEY_FCM_BG_MIGRATED = "fcm_bg_monitor_migrated"
        const val KEY_FCM_ZERO_BAR_V2 = "fcm_zero_bar_migrated_v2"
        const val KEY_BG_MONITOR = "background_monitor"
        const val KEY_QUIET_ENABLED = "quiet_hours_enabled"
        const val KEY_QUIET_FROM = "quiet_from_minute"
        const val KEY_QUIET_UNTIL = "quiet_until_minute"
        const val KEY_NTFY_ENABLED = "ntfy_enabled"
        const val KEY_NTFY_SERVER = "ntfy_server"
        const val KEY_NTFY_TOPIC = "ntfy_topic"
        const val KEY_NTFY_TOKEN = "ntfy_token"
    }
}
