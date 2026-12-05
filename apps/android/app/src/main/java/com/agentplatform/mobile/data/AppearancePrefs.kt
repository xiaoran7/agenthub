package com.agentplatform.mobile.data

/** App-wide text scale multipliers applied via `LocalDensity.fontScale`. */
enum class TextSize(
    val wire: String,
    val label: String,
    val scale: Float,
) {
    SMALL("small", "偏小", 0.90f),
    DEFAULT("default", "默认", 1.00f),
    LARGE("large", "偏大", 1.15f),
    LARGEST("largest", "特大", 1.30f),
    ;

    companion object {
        fun fromWire(value: String): TextSize =
            entries.firstOrNull { it.wire == value } ?: DEFAULT
    }
}

/** Chat conversation background presets (static + animated) plus custom gallery media. */
enum class ChatWallpaperPreset(
    val wire: String,
    val label: String,
    val blurb: String,
    val animated: Boolean = false,
) {
    NONE("none", "默认纯色", "跟随当前主题底色，专注无干扰"),
    AURORA_FOREST("aurora_forest", "森雾极光", "柔和翠绿与微光渐变"),
    MIDNIGHT_NEBULA("midnight_nebula", "深空星云", "深邃靛蓝与静谧紫雾"),
    WARM_PAPER("warm_paper", "暖砂纸韵", "温润暖杏与淡金光感"),
    OCEAN_MIST("ocean_mist", "海盐晨雾", "清透青蓝与柔和天光"),
    FLOWING_AURORA("flowing_aurora", "流光极光", "动态呼吸极光缓缓流转", animated = true),
    FLOATING_BOKEH("floating_bokeh", "微光星尘", "柔和光斑轻盈浮游动效", animated = true),
    CUSTOM_PHOTO("custom_photo", "相册/动态背景", "导入照片、GIF 动图或短视频作为对话背景"),
    ;

    companion object {
        fun fromWire(value: String): ChatWallpaperPreset =
            entries.firstOrNull { it.wire == value } ?: NONE
    }
}

/** Media type of an imported custom wallpaper file stored in private storage. */
enum class CustomWallpaperKind(
    val wire: String,
    val label: String,
) {
    IMAGE("image", "静态图片"),
    ANIMATED_IMAGE("animated", "动图背景"),
    VIDEO("video", "动态视频"),
    ;

    companion object {
        fun fromWire(value: String): CustomWallpaperKind =
            entries.firstOrNull { it.wire == value } ?: IMAGE
    }
}

/** Veil opacity controlling wallpaper visibility vs. WCAG text contrast. */
enum class WallpaperStrength(
    val wire: String,
    val label: String,
    val veilAlpha: Float,
) {
    FAINT("faint", "柔和", 0.86f),
    MEDIUM("medium", "适中", 0.72f),
    STRONG("strong", "清晰", 0.54f),
    ;

    companion object {
        fun fromWire(value: String): WallpaperStrength =
            entries.firstOrNull { it.wire == value } ?: MEDIUM
    }
}

/** Optional soft blur applied behind chat content (API 31+ native RenderEffect). */
enum class WallpaperBlur(
    val wire: String,
    val label: String,
    val radiusDp: Float,
) {
    NONE("none", "清晰", 0f),
    SOFT("soft", "轻柔", 10f),
    HEAVY("heavy", "朦胧", 22f),
    ;

    companion object {
        fun fromWire(value: String): WallpaperBlur =
            entries.firstOrNull { it.wire == value } ?: NONE
    }
}

/** Full persisted appearance & chat display preferences (learned from Kyllene). */
data class AppearancePreferences(
    val theme: AppearanceTheme = AppearanceTheme.SYSTEM,
    val pureBlack: Boolean = false,
    val acrylicGlass: Boolean = false,
    val textSize: TextSize = TextSize.DEFAULT,
    val glowEnabled: Boolean = true,
    val wallpaperPreset: ChatWallpaperPreset = ChatWallpaperPreset.NONE,
    val wallpaperKind: CustomWallpaperKind = CustomWallpaperKind.IMAGE,
    val wallpaperStrength: WallpaperStrength = WallpaperStrength.MEDIUM,
    val wallpaperBlur: WallpaperBlur = WallpaperBlur.NONE,
    val wallpaperVersion: Long = 0L,
    val avatarVersion: Long = 0L,
    val iconId: String = "default",
    val showToolActivity: Boolean = true,
    val wrapCodeLines: Boolean = false,
    val keepScreenOnWhileRunning: Boolean = true,
    val hapticsEnabled: Boolean = true,
)
