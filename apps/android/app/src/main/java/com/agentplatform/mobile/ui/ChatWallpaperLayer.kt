package com.agentplatform.mobile.ui

import android.os.Build
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.BlurredEdgeTreatment
import androidx.compose.ui.draw.blur
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.draw.drawWithCache
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import com.agentplatform.mobile.data.ChatWallpaperPreset
import com.agentplatform.mobile.data.CustomWallpaperKind
import com.agentplatform.mobile.data.StoredWallpaper
import com.agentplatform.mobile.data.WallpaperBlur
import com.agentplatform.mobile.data.WallpaperStore
import com.agentplatform.mobile.data.WallpaperStrength
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/**
 * Shared Acrylic frosted-glass material helpers so chat chrome, bubbles,
 * composer, and cards share one luminous translucent language.
 */
@Composable
internal fun acrylicSurfaceColor(
    base: Color = OrcaColors.bgPanel,
    lightAlpha: Float = 0.68f,
    darkAlpha: Float = 0.56f,
): Color = base.copy(alpha = if (LocalAppearance.current.light) lightAlpha else darkAlpha)

@Composable
internal fun acrylicBorderColor(): Color =
    if (LocalAppearance.current.light) {
        Color.White.copy(alpha = 0.62f)
    } else {
        Color.White.copy(alpha = 0.15f)
    }

internal fun effectiveWallpaperBlurDp(blur: WallpaperBlur, acrylicGlass: Boolean): Float =
    if (acrylicGlass) maxOf(blur.radiusDp, 12f) else blur.radiusDp

internal fun effectiveWallpaperVeilAlpha(
    strength: WallpaperStrength,
    acrylicGlass: Boolean,
    sdkInt: Int = Build.VERSION.SDK_INT,
    blur: WallpaperBlur = WallpaperBlur.NONE,
): Float {
    val base =
        if (acrylicGlass) {
            (strength.veilAlpha - 0.18f).coerceIn(0.24f, 0.74f)
        } else {
            strength.veilAlpha
        }
    return if (effectiveWallpaperBlurDp(blur, acrylicGlass) > 0f && sdkInt < Build.VERSION_CODES.S) {
        (base + 0.08f).coerceAtMost(0.92f)
    } else {
        base
    }
}

/**
 * Full-bleed conversation wallpaper layer supporting:
 *  - static gradient presets
 *  - built-in 60fps flowing dynamic presets (FLOWING_AURORA / FLOATING_BOKEH)
 *  - custom gallery photo, animated GIF/WebP, and looping muted video
 *  - Acrylic frosted-glass backdrop blur & translucent readability veil
 */
@Composable
internal fun ChatWallpaperLayer(
    preset: ChatWallpaperPreset,
    strength: WallpaperStrength,
    blur: WallpaperBlur,
    version: Long,
    modifier: Modifier = Modifier,
    acrylicGlass: Boolean = LocalAcrylicGlass.current,
) {
    val isLight = LocalAppearance.current.light
    if (preset == ChatWallpaperPreset.NONE) {
        if (acrylicGlass) {
            AcrylicAmbientCanvas(isLight = isLight, modifier = modifier)
        }
        return
    }
    val context = LocalContext.current
    val store = remember(context) { WallpaperStore(context) }

    val customMedia =
        produceState<StoredWallpaper?>(initialValue = null, preset, version) {
            value =
                if (preset == ChatWallpaperPreset.CUSTOM_PHOTO) {
                    withContext(Dispatchers.IO) { store.currentMedia() }
                } else {
                    null
                }
        }.value

    val customImage =
        produceState<ImageBitmap?>(initialValue = null, preset, version, customMedia?.kind) {
            value =
                if (preset == ChatWallpaperPreset.CUSTOM_PHOTO && customMedia?.kind == CustomWallpaperKind.IMAGE) {
                    withContext(Dispatchers.IO) { store.loadImageBitmap(version) }
                } else {
                    null
                }
        }.value

    val blurDp = effectiveWallpaperBlurDp(blur, acrylicGlass)
    val blurModifier =
        if (blurDp > 0f && Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            Modifier.blur(blurDp.dp, edgeTreatment = BlurredEdgeTreatment.Rectangle)
        } else {
            Modifier
        }

    Box(modifier = modifier.fillMaxSize().clipToBounds()) {
        when {
            preset == ChatWallpaperPreset.CUSTOM_PHOTO && customMedia?.kind == CustomWallpaperKind.VIDEO -> {
                LoopingVideoWallpaper(
                    file = customMedia.file,
                    version = version,
                    modifier = Modifier.fillMaxSize().then(blurModifier),
                )
            }
            preset == ChatWallpaperPreset.CUSTOM_PHOTO && customMedia?.kind == CustomWallpaperKind.ANIMATED_IMAGE -> {
                AnimatedDrawableWallpaper(
                    file = customMedia.file,
                    version = version,
                    modifier = Modifier.fillMaxSize().then(blurModifier),
                )
            }
            preset == ChatWallpaperPreset.CUSTOM_PHOTO && customImage != null -> {
                Image(
                    bitmap = customImage,
                    contentDescription = null,
                    contentScale = ContentScale.Crop,
                    modifier = Modifier.fillMaxSize().then(blurModifier),
                )
            }
            preset.animated -> {
                AnimatedPresetWallpaperCanvas(
                    preset = preset,
                    isLight = isLight,
                    modifier = Modifier.fillMaxSize().then(blurModifier),
                )
            }
            preset != ChatWallpaperPreset.CUSTOM_PHOTO -> {
                PresetWallpaperCanvas(
                    preset = preset,
                    isLight = isLight,
                    modifier = Modifier.fillMaxSize().then(blurModifier),
                )
            }
        }
        val effectiveVeil = effectiveWallpaperVeilAlpha(strength, acrylicGlass, Build.VERSION.SDK_INT, blur)
        Box(
            modifier =
                Modifier
                    .fillMaxSize()
                    .background(MaterialTheme.colorScheme.background.copy(alpha = effectiveVeil)),
        )
        if (acrylicGlass) {
            Box(
                modifier =
                    Modifier
                        .fillMaxSize()
                        .background(
                            Brush.verticalGradient(
                                colors =
                                    if (isLight) {
                                        listOf(Color.White.copy(alpha = 0.20f), Color.White.copy(alpha = 0.06f))
                                    } else {
                                        listOf(Color.White.copy(alpha = 0.05f), Color.Black.copy(alpha = 0.14f))
                                    },
                            ),
                        ),
            )
        }
    }
}

@Composable
private fun AcrylicAmbientCanvas(
    isLight: Boolean,
    modifier: Modifier = Modifier,
) {
    val c1 = if (isLight) Color(0xFFD6EDE2) else Color(0xFF153830)
    val c2 = if (isLight) Color(0xFFDCE7F7) else Color(0xFF1A2844)
    val base = MaterialTheme.colorScheme.background
    Box(
        modifier =
            modifier
                .fillMaxSize()
                .drawWithCache {
                    val b1 =
                        Brush.radialGradient(
                            colors = listOf(c1.copy(alpha = if (isLight) 0.52f else 0.42f), Color.Transparent),
                            center = Offset(size.width * 0.18f, size.height * 0.16f),
                            radius = size.maxDimension * 0.72f,
                        )
                    val b2 =
                        Brush.radialGradient(
                            colors = listOf(c2.copy(alpha = if (isLight) 0.48f else 0.36f), Color.Transparent),
                            center = Offset(size.width * 0.85f, size.height * 0.78f),
                            radius = size.maxDimension * 0.74f,
                        )
                    onDrawBehind {
                        drawRect(base)
                        drawRect(b1)
                        drawRect(b2)
                    }
                },
    )
}

@Composable
internal fun PresetWallpaperCanvas(
    preset: ChatWallpaperPreset,
    isLight: Boolean,
    modifier: Modifier = Modifier,
) {
    val palette =
        when (preset) {
            ChatWallpaperPreset.AURORA_FOREST ->
                if (isLight) Triple(Color(0xFFDFF3E7), Color(0xFF8FD4AE), Color(0xFF4F9D7C))
                else Triple(Color(0xFF071A14), Color(0xFF1D6B4E), Color(0xFF56C28F))
            ChatWallpaperPreset.MIDNIGHT_NEBULA ->
                if (isLight) Triple(Color(0xFFE5EBFA), Color(0xFFAABCF2), Color(0xFF8D7CE6))
                else Triple(Color(0xFF0A1024), Color(0xFF284299), Color(0xFF7B4AC9))
            ChatWallpaperPreset.WARM_PAPER ->
                if (isLight) Triple(Color(0xFFFAF0E1), Color(0xFFF0CCA2), Color(0xFFD89D72))
                else Triple(Color(0xFF1A130C), Color(0xFF5E3F22), Color(0xFFA86A3D))
            ChatWallpaperPreset.OCEAN_MIST ->
                if (isLight) Triple(Color(0xFFE0F2FA), Color(0xFF9AD0EA), Color(0xFF569DC9))
                else Triple(Color(0xFF071722), Color(0xFF1B5B7D), Color(0xFF3E9AC4))
            ChatWallpaperPreset.FLOWING_AURORA ->
                if (isLight) Triple(Color(0xFFE4F4EE), Color(0xFF7CD4B2), Color(0xFF8AB8F2))
                else Triple(Color(0xFF071619), Color(0xFF1F7A63), Color(0xFF28559A))
            ChatWallpaperPreset.FLOATING_BOKEH ->
                if (isLight) Triple(Color(0xFFEDF2F8), Color(0xFF9AC8F2), Color(0xFFC5B4F0))
                else Triple(Color(0xFF0A0F1D), Color(0xFF2D6CA8), Color(0xFF5D48A8))
            ChatWallpaperPreset.NONE, ChatWallpaperPreset.CUSTOM_PHOTO ->
                Triple(Color.Transparent, Color.Transparent, Color.Transparent)
        }
    Box(
        modifier =
            modifier.drawWithCache {
                val topLeft =
                    Brush.radialGradient(
                        colors = listOf(palette.second.copy(alpha = 0.65f), Color.Transparent),
                        center = Offset(size.width * 0.16f, size.height * 0.18f),
                        radius = size.maxDimension * 0.72f,
                    )
                val bottomRight =
                    Brush.radialGradient(
                        colors = listOf(palette.third.copy(alpha = 0.55f), Color.Transparent),
                        center = Offset(size.width * 0.86f, size.height * 0.84f),
                        radius = size.maxDimension * 0.76f,
                    )
                onDrawBehind {
                    drawRect(color = palette.first)
                    drawRect(brush = topLeft)
                    drawRect(brush = bottomRight)
                }
            },
    )
}
