package com.agentplatform.mobile.data

import android.app.Activity
import android.content.ComponentName
import android.content.Context
import android.content.ContextWrapper
import android.content.pm.PackageManager
import android.os.Build
import androidx.compose.ui.graphics.Color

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
)

/**
 * Manages Android `<activity-alias>` launcher icon switching (learned from Kyllene).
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
            ),
            AppIconPreset(
                id = "pure_black",
                label = "纯黑曜石",
                aliasClassName = "com.agentplatform.mobile.MainActivityPureBlack",
                category = AppIconCategory.COLORS,
                primaryColor = Color(0xFF000000),
                secondaryColor = Color(0xFF000000),
            ),
            AppIconPreset(
                id = "snow",
                label = "素雪极简",
                aliasClassName = "com.agentplatform.mobile.MainActivitySnow",
                category = AppIconCategory.COLORS,
                primaryColor = Color(0xFFF5F7F5),
                secondaryColor = Color(0xFFE4ECE6),
            ),
            AppIconPreset(
                id = "azure",
                label = "深海靛蓝",
                aliasClassName = "com.agentplatform.mobile.MainActivityAzure",
                category = AppIconCategory.COLORS,
                primaryColor = Color(0xFF0E1D3D),
                secondaryColor = Color(0xFF1E408A),
            ),
            AppIconPreset(
                id = "violet",
                label = "星云暮紫",
                aliasClassName = "com.agentplatform.mobile.MainActivityViolet",
                category = AppIconCategory.COLORS,
                primaryColor = Color(0xFF1D1135),
                secondaryColor = Color(0xFF4E2B8F),
            ),
            AppIconPreset(
                id = "amber",
                label = "琥珀暖铜",
                aliasClassName = "com.agentplatform.mobile.MainActivityAmber",
                category = AppIconCategory.COLORS,
                primaryColor = Color(0xFF26170B),
                secondaryColor = Color(0xFF6B3F17),
            ),
            AppIconPreset(
                id = "grid",
                label = "工程网格",
                aliasClassName = "com.agentplatform.mobile.MainActivityGrid",
                category = AppIconCategory.PATTERNS,
                primaryColor = Color(0xFF0D1117),
                secondaryColor = Color(0xFF2A3948),
                patternKind = "grid",
            ),
            AppIconPreset(
                id = "orbit",
                label = "星轨光环",
                aliasClassName = "com.agentplatform.mobile.MainActivityOrbit",
                category = AppIconCategory.PATTERNS,
                primaryColor = Color(0xFF0A1226),
                secondaryColor = Color(0xFF3B82F6),
                patternKind = "orbit",
            ),
            AppIconPreset(
                id = "prism",
                label = "棱镜斜光",
                aliasClassName = "com.agentplatform.mobile.MainActivityPrism",
                category = AppIconCategory.PATTERNS,
                primaryColor = Color(0xFF0C1B17),
                secondaryColor = Color(0xFF1B4D3E),
                patternKind = "prism",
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
}
