package com.agentplatform.mobile.data

import android.content.Context

/**
 * Persists user appearance, typography, glow, wallpaper, icon, and chat display
 * preferences in plain `SharedPreferences` (non-secret, survives Keystore wipes).
 */
class AppearanceStore(context: Context) {
    private val preferences = context.getSharedPreferences(STORE_NAME, Context.MODE_PRIVATE)

    fun load(): AppearanceTheme =
        AppearanceTheme.fromWire(preferences.getString(KEY_THEME, AppearanceTheme.SYSTEM.wire).orEmpty())

    fun save(theme: AppearanceTheme) {
        preferences.edit().putString(KEY_THEME, theme.wire).apply()
    }

    fun loadPreferences(): AppearancePreferences =
        AppearancePreferences(
            theme = load(),
            pureBlack = preferences.getBoolean(KEY_PURE_BLACK, false),
            acrylicGlass = preferences.getBoolean(KEY_ACRYLIC_GLASS, false),
            textSize = TextSize.fromWire(preferences.getString(KEY_TEXT_SIZE, TextSize.DEFAULT.wire).orEmpty()),
            glowEnabled = preferences.getBoolean(KEY_GLOW, true),
            wallpaperPreset =
                ChatWallpaperPreset.fromWire(
                    preferences.getString(KEY_WALLPAPER_PRESET, ChatWallpaperPreset.NONE.wire).orEmpty(),
                ),
            wallpaperKind =
                CustomWallpaperKind.fromWire(
                    preferences.getString(KEY_WALLPAPER_KIND, CustomWallpaperKind.IMAGE.wire).orEmpty(),
                ),
            wallpaperStrength =
                WallpaperStrength.fromWire(
                    preferences.getString(KEY_WALLPAPER_STRENGTH, WallpaperStrength.MEDIUM.wire).orEmpty(),
                ),
            wallpaperBlur =
                WallpaperBlur.fromWire(
                    preferences.getString(KEY_WALLPAPER_BLUR, WallpaperBlur.NONE.wire).orEmpty(),
                ),
            wallpaperVersion = preferences.getLong(KEY_WALLPAPER_VERSION, 0L),
            avatarVersion = preferences.getLong(KEY_AVATAR_VERSION, 0L),
            iconId = preferences.getString(KEY_ICON_ID, "default").orEmpty().ifBlank { "default" },
            showToolActivity = preferences.getBoolean(KEY_SHOW_TOOLS, true),
            wrapCodeLines = preferences.getBoolean(KEY_WRAP_CODE, false),
            keepScreenOnWhileRunning = preferences.getBoolean(KEY_KEEP_SCREEN_ON, true),
            hapticsEnabled = preferences.getBoolean(KEY_HAPTICS, true),
        )

    fun savePreferences(prefs: AppearancePreferences) {
        preferences.edit()
            .putString(KEY_THEME, prefs.theme.wire)
            .putBoolean(KEY_PURE_BLACK, prefs.pureBlack)
            .putBoolean(KEY_ACRYLIC_GLASS, prefs.acrylicGlass)
            .putString(KEY_TEXT_SIZE, prefs.textSize.wire)
            .putBoolean(KEY_GLOW, prefs.glowEnabled)
            .putString(KEY_WALLPAPER_PRESET, prefs.wallpaperPreset.wire)
            .putString(KEY_WALLPAPER_KIND, prefs.wallpaperKind.wire)
            .putString(KEY_WALLPAPER_STRENGTH, prefs.wallpaperStrength.wire)
            .putString(KEY_WALLPAPER_BLUR, prefs.wallpaperBlur.wire)
            .putLong(KEY_WALLPAPER_VERSION, prefs.wallpaperVersion)
            .putLong(KEY_AVATAR_VERSION, prefs.avatarVersion)
            .putString(KEY_ICON_ID, prefs.iconId)
            .putBoolean(KEY_SHOW_TOOLS, prefs.showToolActivity)
            .putBoolean(KEY_WRAP_CODE, prefs.wrapCodeLines)
            .putBoolean(KEY_KEEP_SCREEN_ON, prefs.keepScreenOnWhileRunning)
            .putBoolean(KEY_HAPTICS, prefs.hapticsEnabled)
            .apply()
    }

    private companion object {
        const val STORE_NAME = "agent_platform_appearance"
        const val KEY_THEME = "appearance"
        const val KEY_PURE_BLACK = "pure_black"
        const val KEY_ACRYLIC_GLASS = "acrylic_glass"
        const val KEY_TEXT_SIZE = "text_size"
        const val KEY_GLOW = "glow_enabled"
        const val KEY_WALLPAPER_PRESET = "wallpaper_preset"
        const val KEY_WALLPAPER_KIND = "wallpaper_kind"
        const val KEY_WALLPAPER_STRENGTH = "wallpaper_strength"
        const val KEY_WALLPAPER_BLUR = "wallpaper_blur"
        const val KEY_WALLPAPER_VERSION = "wallpaper_version"
        const val KEY_AVATAR_VERSION = "avatar_version"
        const val KEY_ICON_ID = "app_icon_id"
        const val KEY_SHOW_TOOLS = "show_tool_activity"
        const val KEY_WRAP_CODE = "wrap_code_lines"
        const val KEY_KEEP_SCREEN_ON = "keep_screen_on"
        const val KEY_HAPTICS = "haptics_enabled"
    }
}
