package com.agentplatform.mobile.ui

import androidx.compose.runtime.ProvidableCompositionLocal
import androidx.compose.runtime.compositionLocalOf
import com.agentplatform.mobile.data.AppearanceTheme
import com.agentplatform.mobile.data.OrcaPalette

/** The resolved appearance theme in force for this subtree. */
val LocalAppearance: ProvidableCompositionLocal<AppearanceTheme> =
    compositionLocalOf { AppearanceTheme.GRAPHITE }

/** The active palette (incorporating OLED Pure Black when enabled on dark themes). */
val LocalPalette: ProvidableCompositionLocal<OrcaPalette> =
    compositionLocalOf { AppearanceTheme.GRAPHITE.palette }

/** Whether ambient halo and colored component glows are enabled. */
val LocalGlow: ProvidableCompositionLocal<Boolean> =
    compositionLocalOf { true }

/** Whether code blocks wrap long lines instead of horizontal scrolling. */
val LocalCodeWrap: ProvidableCompositionLocal<Boolean> =
    compositionLocalOf { false }

/** Whether subtle haptic feedback is enabled on key interactions. */
val LocalHapticsEnabled: ProvidableCompositionLocal<Boolean> =
    compositionLocalOf { true }

/** Current selected app icon preset id so in-app brand marks stay in sync. */
val LocalAppIconId: ProvidableCompositionLocal<String> =
    compositionLocalOf { "default" }

/** Whether a custom chat wallpaper is currently rendered behind the transcript. */
val LocalHasWallpaper: ProvidableCompositionLocal<Boolean> =
    compositionLocalOf { false }

/** Whether translucent frosted acrylic glass surfaces are enabled. */
val LocalAcrylicGlass: ProvidableCompositionLocal<Boolean> =
    compositionLocalOf { false }

/** Version stamp of the user's custom profile avatar (0 when using default initial). */
val LocalAvatarVersion: ProvidableCompositionLocal<Long> =
    compositionLocalOf { 0L }
