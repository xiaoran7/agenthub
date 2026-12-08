package com.agentplatform.mobile.data

import android.app.Activity
import android.content.ComponentName
import android.content.Context
import android.content.ContextWrapper
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import androidx.annotation.DrawableRes
import androidx.compose.ui.graphics.Color
import com.agentplatform.mobile.R
import com.agentplatform.mobile.notify.AgentNotifications

tailrec fun Context.findActivity(): Activity? =
    when (this) {
        is Activity -> this
        is ContextWrapper -> baseContext.findActivity()
        else -> null
    }

enum class AppIconCategory(val label: String) {
    COLORS("纯色与质感"),
    PATTERNS("几何纹理"),
}

data class AppIconPreset(
    val id: String,
    val label: String,
    val aliasClassName: String,
    val category: AppIconCategory,
    val primaryColor: Color,
    val secondaryColor: Color,
    val patternKind: String = "solid",
    @DrawableRes val backgroundDrawableRes: Int = R.drawable.ic_launcher_bg_default,
    val notificationColorArgb: Int = 0xFF1F6E4E.toInt(),
)

/**
 * Manages Android `<activity-alias>` launcher icon switching (learned from Kyllene)
 * and resolves the active preset for in-app branding and notification icons.
 * Preserves `.MainActivity` as the default enabled alias so upgrading users never
 * lose their existing home-screen shortcut.
 */
object AppIconManager {
    val presets: List<AppIconPreset> =
        listOf(
            AppIconPreset(
                id = "default",
                label = "森墨默认",
                aliasClassName = "com.agentplatform.mobile.MainActivity",
                category = AppIconCategory.COLORS,
                primaryColor = Color(0xFF0F1713),
                secondaryColor = Color(0xFF1A3327),
                backgroundDrawableRes = R.drawable.ic_launcher_bg_default,
                notificationColorArgb = 0xFF1F6E4E.toInt(),
            ),
            AppIconPreset(
                id = "pure_black",
                label = "纯黑曜石",
                aliasClassName = "com.agentplatform.mobile.MainActivityPureBlack",
                category = AppIconCategory.COLORS,
                primaryColor = Color(0xFF000000),
                secondaryColor = Color(0xFF000000),
                backgroundDrawableRes = R.drawable.ic_launcher_bg_pure_black,
                notificationColorArgb = 0xFF171A21.toInt(),
            ),
            AppIconPreset(
                id = "snow",
                label = "素雪极简",
                aliasClassName = "com.agentplatform.mobile.MainActivitySnow",
                category = AppIconCategory.COLORS,
                primaryColor = Color(0xFFF5F7F5),
                secondaryColor = Color(0xFFE4ECE6),
                backgroundDrawableRes = R.drawable.ic_launcher_bg_snow,
                notificationColorArgb = 0xFF64748B.toInt(),
            ),
            AppIconPreset(
                id = "azure",
                label = "深海靛蓝",
                aliasClassName = "com.agentplatform.mobile.MainActivityAzure",
                category = AppIconCategory.COLORS,
                primaryColor = Color(0xFF0E1D3D),
                secondaryColor = Color(0xFF1E408A),
                backgroundDrawableRes = R.drawable.ic_launcher_bg_azure,
                notificationColorArgb = 0xFF1E408A.toInt(),
            ),
            AppIconPreset(
                id = "violet",
                label = "星云暮紫",
                aliasClassName = "com.agentplatform.mobile.MainActivityViolet",
                category = AppIconCategory.COLORS,
                primaryColor = Color(0xFF1D1135),
                secondaryColor = Color(0xFF4E2B8F),
                backgroundDrawableRes = R.drawable.ic_launcher_bg_violet,
                notificationColorArgb = 0xFF5B32A3.toInt(),
            ),
            AppIconPreset(
                id = "amber",
                label = "琥珀暖铜",
                aliasClassName = "com.agentplatform.mobile.MainActivityAmber",
                category = AppIconCategory.COLORS,
                primaryColor = Color(0xFF26170B),
                secondaryColor = Color(0xFF6B3F17),
                backgroundDrawableRes = R.drawable.ic_launcher_bg_amber,
                notificationColorArgb = 0xFFB45309.toInt(),
            ),
            AppIconPreset(
                id = "grid",
                label = "工程网格",
                aliasClassName = "com.agentplatform.mobile.MainActivityGrid",
                category = AppIconCategory.PATTERNS,
                primaryColor = Color(0xFF0D1117),
                secondaryColor = Color(0xFF2A3948),
                patternKind = "grid",
                backgroundDrawableRes = R.drawable.ic_launcher_bg_grid,
                notificationColorArgb = 0xFF334155.toInt(),
            ),
            AppIconPreset(
                id = "orbit",
                label = "星轨光环",
                aliasClassName = "com.agentplatform.mobile.MainActivityOrbit",
                category = AppIconCategory.PATTERNS,
                primaryColor = Color(0xFF0A1226),
                secondaryColor = Color(0xFF3B82F6),
                patternKind = "orbit",
                backgroundDrawableRes = R.drawable.ic_launcher_bg_orbit,
                notificationColorArgb = 0xFF2563EB.toInt(),
            ),
            AppIconPreset(
                id = "prism",
                label = "棱镜斜光",
                aliasClassName = "com.agentplatform.mobile.MainActivityPrism",
                category = AppIconCategory.PATTERNS,
                primaryColor = Color(0xFF0C1B17),
                secondaryColor = Color(0xFF1B4D3E),
                patternKind = "prism",
                backgroundDrawableRes = R.drawable.ic_launcher_bg_prism,
                notificationColorArgb = 0xFF0F766E.toInt(),
            ),
        )

    fun presetById(id: String): AppIconPreset =
        presets.firstOrNull { it.id == id } ?: presets.first()

    fun currentActiveId(context: Context): String {
        val pm = context.packageManager
        val pkg = context.packageName
        for (preset in presets) {
            val state = pm.getComponentEnabledSetting(ComponentName(pkg, preset.aliasClassName))
            if (state == PackageManager.COMPONENT_ENABLED_STATE_ENABLED) {
                return preset.id
            }
        }
        return presets.first().id
    }

    /**
     * Resolves the active icon preset for notifications and background services:
     * prefers an explicit override, then persisted `AppearanceStore` preference,
     * falling back to the enabled launcher `<activity-alias>` when prefs are absent.
     */
    fun resolveActivePreset(
        context: Context,
        explicitPresetId: String? = null,
    ): AppIconPreset {
        val explicit = explicitPresetId?.trim()?.takeIf { it.isNotEmpty() }
        if (explicit != null) return presetById(explicit)

        val stored = AppearanceStore.loadIconId(context)
        if (stored != null) return presetById(stored)

        val activeAliasId = runCatching { currentActiveId(context) }.getOrNull()
        return activeAliasId?.let(::presetById) ?: presets.first()
    }

    /**
     * Switches the active launcher `<activity-alias>` atomically on Android 13+
     * (and enable-before-disable on Android 8–12 so the app is never iconless).
     * Uses `DONT_KILL_APP` without tearing down the current task so Android 14–16
     * background activity launch restrictions are never triggered.
     */
    fun applyIcon(context: Context, presetId: String): Boolean {
        val target = presetById(presetId)
        val pm = context.packageManager
        val pkg = context.packageName
        return runCatching {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                val settings =
                    presets.map { preset ->
                        val newState =
                            if (preset.id == target.id) PackageManager.COMPONENT_ENABLED_STATE_ENABLED
                            else PackageManager.COMPONENT_ENABLED_STATE_DISABLED
                        PackageManager.ComponentEnabledSetting(
                            ComponentName(pkg, preset.aliasClassName),
                            newState,
                            PackageManager.DONT_KILL_APP,
                        )
                    }
                pm.setComponentEnabledSettings(settings)
            } else {
                pm.setComponentEnabledSetting(
                    ComponentName(pkg, target.aliasClassName),
                    PackageManager.COMPONENT_ENABLED_STATE_ENABLED,
                    PackageManager.DONT_KILL_APP,
                )
                for (preset in presets) {
                    if (preset.id != target.id) {
                        pm.setComponentEnabledSetting(
                            ComponentName(pkg, preset.aliasClassName),
                            PackageManager.COMPONENT_ENABLED_STATE_DISABLED,
                            PackageManager.DONT_KILL_APP,
                        )
                    }
                }
            }
            true
        }.getOrDefault(false)
    }

    /**
     * Resolves which icon preset should be kept active in UI/notifications on Activity launch:
     * preserves a user-queued deferred launcher icon instead of reverting to the old alias.
     */
    internal fun resolveIconIdOnLaunch(
        storedIconId: String?,
        activeAliasId: String,
        pendingLauncherIconId: String?,
    ): String {
        val pending = pendingLauncherIconId?.trim()?.takeIf { it.isNotEmpty() }
        if (pending != null) return presetById(pending).id
        val active = activeAliasId.trim().takeIf { it.isNotEmpty() }
        if (active != null) return presetById(active).id
        val stored = storedIconId?.trim()?.takeIf { it.isNotEmpty() }
        return stored?.let { presetById(it).id } ?: presets.first().id
    }

    internal fun shouldApplyDeferredLauncherIcon(
        activeAliasId: String,
        pendingLauncherIconId: String?,
    ): Boolean {
        val pending = pendingLauncherIconId?.trim()?.takeIf { it.isNotEmpty() } ?: return false
        return presetById(pending).id != presetById(activeAliasId).id
    }

    /**
     * Applies any deferred launcher icon change once the user leaves the app to the home screen
     * so switching icons in Settings never causes a sudden foreground crash.
     */
    fun applyPendingIconIfNeeded(context: Context): Boolean {
        val appCtx = context.applicationContext
        val pending = AppearanceStore.loadPendingLauncherIconId(appCtx) ?: return false
        val target = presetById(pending)
        val activeAliasId = runCatching { currentActiveId(appCtx) }.getOrDefault(presets.first().id)
        if (!shouldApplyDeferredLauncherIcon(activeAliasId, target.id)) {
            AppearanceStore.clearPendingLauncherIconSync(appCtx)
            AgentNotifications.refreshActiveNotifications(appCtx, target.id)
            return false
        }
        val applied = applyIcon(appCtx, target.id)
        if (applied) {
            AppearanceStore.clearPendingLauncherIconSync(appCtx)
        }
        AgentNotifications.refreshActiveNotifications(appCtx, target.id)
        return applied
    }

    /**
     * Explicitly switches the desktop `<activity-alias>`, refreshes active
     * notifications, and smoothly relaunches onto the new alias when chosen by
     * the user.
     */
    fun applyIconAndRestart(activity: Activity, presetId: String): Boolean {
        val target = presetById(presetId)
        val appCtx = activity.applicationContext
        val applied = applyIcon(appCtx, target.id)
        AppearanceStore.saveIconSelectionSync(
            context = appCtx,
            iconId = target.id,
            pendingLauncherIconId = if (applied) null else target.id,
        )
        AgentNotifications.refreshActiveNotifications(appCtx, target.id)
        if (applied) {
            runCatching {
                val restart =
                    Intent.makeRestartActivityTask(
                        ComponentName(appCtx.packageName, target.aliasClassName),
                    )
                activity.startActivity(restart)
                activity.finishAffinity()
            }
        }
        return applied
    }
}
