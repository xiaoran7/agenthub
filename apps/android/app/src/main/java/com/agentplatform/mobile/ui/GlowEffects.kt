package com.agentplatform.mobile.ui

import android.graphics.BlurMaskFilter
import android.graphics.Paint
import androidx.compose.ui.Modifier
import androidx.compose.ui.composed
import androidx.compose.ui.draw.drawWithCache
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.drawscope.drawIntoCanvas
import androidx.compose.ui.graphics.nativeCanvas
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp

/**
 * Hardware-accelerated BlurMaskFilter offscreen-layer pixel cap (~32 MB RGBA).
 * Matches Kyllene's HWUI safety guard so huge scrolled surfaces never OOM.
 */
internal const val MAX_GLOW_PIXELS: Long = 8_000_000L

internal fun glowFits(width: Float, height: Float, pad: Float): Boolean {
    if (width <= 0f || height <= 0f || pad < 0f) return false
    val w = (width + pad * 2f).toLong()
    val h = (height + pad * 2f).toLong()
    return w > 0L && h > 0L && w <= MAX_GLOW_PIXELS / h
}

/** Soft top-left ambient halo behind screen surfaces (zero per-frame allocations). */
internal fun Modifier.ambientHalo(
    tint: Color? = null,
    strength: Float = 1f,
): Modifier = composed {
    if (!LocalGlow.current) return@composed this
    val isLight = LocalAppearance.current.light
    val color = tint ?: OrcaColors.accentBlue
    val peakAlpha = (if (isLight) 0.07f else 0.12f) * strength
    drawWithCache {
        val brush =
            if (size.minDimension <= 0f) {
                null
            } else {
                val radius = size.maxDimension * 0.72f
                val center = Offset(size.width * 0.14f, size.height * 0.05f)
                Brush.radialGradient(
                    colorStops =
                        arrayOf(
                            0f to color.copy(alpha = peakAlpha),
                            0.55f to color.copy(alpha = peakAlpha * 0.30f),
                            1f to Color.Transparent,
                        ),
                    center = center,
                    radius = radius,
                )
            }
        onDrawBehind {
            if (brush != null) drawRect(brush = brush)
        }
    }
}

/** Colored diffuse component glow using cached native BlurMaskFilter with HWUI cap. */
internal fun Modifier.accentGlow(
    color: Color,
    alpha: Float = 0.28f,
    radius: Dp = 18.dp,
    cornerRadius: Dp = 18.dp,
): Modifier = composed {
    if (!LocalGlow.current || LocalAppearance.current.light || alpha <= 0f) return@composed this
    drawWithCache {
        val blurPx = radius.toPx()
        val fits = blurPx >= 1f && glowFits(size.width, size.height, blurPx)
        val cornerPx = cornerRadius.toPx()
        val paint =
            if (fits) {
                Paint(Paint.ANTI_ALIAS_FLAG).apply {
                    this.color = color.copy(alpha = alpha).toArgb()
                    maskFilter = BlurMaskFilter(blurPx, BlurMaskFilter.Blur.NORMAL)
                }
            } else {
                null
            }
        onDrawBehind {
            if (paint != null) {
                drawIntoCanvas { canvas ->
                    canvas.nativeCanvas.drawRoundRect(
                        0f,
                        0f,
                        size.width,
                        size.height,
                        cornerPx,
                        cornerPx,
                        paint,
                    )
                }
            }
        }
    }
}
