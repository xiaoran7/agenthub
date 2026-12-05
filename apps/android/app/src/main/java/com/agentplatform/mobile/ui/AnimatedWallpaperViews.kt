package com.agentplatform.mobile.ui

import android.graphics.BitmapFactory
import android.graphics.ImageDecoder
import android.graphics.Matrix
import android.graphics.SurfaceTexture
import android.graphics.drawable.AnimatedImageDrawable
import android.graphics.drawable.Drawable
import android.media.MediaPlayer
import android.os.Build
import android.view.Surface
import android.view.TextureView
import android.widget.ImageView
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.viewinterop.AndroidView
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import com.agentplatform.mobile.data.ChatWallpaperPreset
import java.io.File
import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.sin

/**
 * Pure Compose 60fps slow-drift dynamic wallpaper presets (no external assets,
 * low visual noise so chat text remains effortless to read).
 */
@Composable
internal fun AnimatedPresetWallpaperCanvas(
    preset: ChatWallpaperPreset,
    isLight: Boolean,
    modifier: Modifier = Modifier,
) {
    val transition = rememberInfiniteTransition(label = "dynamic_wallpaper")
    val phase by
        transition.animateFloat(
            initialValue = 0f,
            targetValue = (2.0 * PI).toFloat(),
            animationSpec =
                infiniteRepeatable(
                    animation = tween(durationMillis = 16_000, easing = LinearEasing),
                    repeatMode = RepeatMode.Restart,
                ),
            label = "wallpaper_phase",
        )

    when (preset) {
        ChatWallpaperPreset.FLOWING_AURORA -> {
            val base = if (isLight) Color(0xFFE4F4EE) else Color(0xFF071619)
            val c1 = if (isLight) Color(0xFF7CD4B2) else Color(0xFF1F7A63)
            val c2 = if (isLight) Color(0xFF8AB8F2) else Color(0xFF28559A)
            val c3 = if (isLight) Color(0xFFC2A8F0) else Color(0xFF6341A8)
            Canvas(modifier = modifier.fillMaxSize().background(base)) {
                val w = size.width
                val h = size.height
                val dx1 = cos(phase) * w * 0.14f
                val dy1 = sin(phase) * h * 0.10f
                val dx2 = sin(phase * 0.8f) * w * 0.16f
                val dy2 = cos(phase * 0.8f) * h * 0.12f
                val dx3 = cos(phase + 2.1f) * w * 0.12f
                val dy3 = sin(phase + 1.4f) * h * 0.11f

                drawRect(
                    brush =
                        Brush.radialGradient(
                            colors = listOf(c1.copy(alpha = if (isLight) 0.56f else 0.44f), Color.Transparent),
                            center = Offset(w * 0.24f + dx1, h * 0.24f + dy1),
                            radius = size.maxDimension * 0.72f,
                        ),
                )
                drawRect(
                    brush =
                        Brush.radialGradient(
                            colors = listOf(c2.copy(alpha = if (isLight) 0.50f else 0.40f), Color.Transparent),
                            center = Offset(w * 0.78f + dx2, h * 0.50f + dy2),
                            radius = size.maxDimension * 0.70f,
                        ),
                )
                drawRect(
                    brush =
                        Brush.radialGradient(
                            colors = listOf(c3.copy(alpha = if (isLight) 0.38f else 0.34f), Color.Transparent),
                            center = Offset(w * 0.35f + dx3, h * 0.84f + dy3),
                            radius = size.maxDimension * 0.65f,
                        ),
                )
            }
        }
        else -> {
            // FLOATING_BOKEH: gentle translucent bokeh orbs drifting calmly.
            val base = if (isLight) Color(0xFFEDF2F8) else Color(0xFF0A0F1D)
            val orbs =
                remember(isLight) {
                    if (isLight) {
                        listOf(
                            Color(0xFF9AC8F2),
                            Color(0xFF9CE0C2),
                            Color(0xFFEBC5A8),
                            Color(0xFFC5B4F0),
                            Color(0xFF92D6DE),
                        )
                    } else {
                        listOf(
                            Color(0xFF2D6CA8),
                            Color(0xFF23826B),
                            Color(0xFF8C5A3C),
                            Color(0xFF5D48A8),
                            Color(0xFF2B7A8C),
                        )
                    }
                }
            Canvas(modifier = modifier.fillMaxSize().background(base)) {
                val w = size.width
                val h = size.height
                val specs =
                    listOf(
                        Triple(0.20f, 0.22f, 0.36f),
                        Triple(0.80f, 0.26f, 0.32f),
                        Triple(0.50f, 0.56f, 0.42f),
                        Triple(0.22f, 0.82f, 0.34f),
                        Triple(0.82f, 0.80f, 0.30f),
                    )
                specs.forEachIndexed { idx, (bx, by, radiusFrac) ->
                    val offset = idx * 1.25f
                    val cx = w * bx + cos(phase + offset) * w * 0.08f
                    val cy = h * by + sin(phase + offset * 0.9f) * h * 0.07f
                    val color = orbs[idx % orbs.size]
                    drawCircle(
                        brush =
                            Brush.radialGradient(
                                colors = listOf(color.copy(alpha = if (isLight) 0.46f else 0.38f), Color.Transparent),
                                center = Offset(cx, cy),
                                radius = size.minDimension * radiusFrac,
                            ),
                        radius = size.minDimension * radiusFrac,
                        center = Offset(cx, cy),
                    )
                }
            }
        }
    }
}

/**
 * Native GIF / Animated WebP wallpaper player using Android 9+ ImageDecoder
 * (`AnimatedImageDrawable`) with lifecycle-aware pause/resume.
 */
@Composable
internal fun AnimatedDrawableWallpaper(
    file: File,
    version: Long,
    modifier: Modifier = Modifier,
) {
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    val decodedDrawable by
        produceState<Drawable?>(initialValue = null, file.absolutePath, version) {
            value =
                withContext(Dispatchers.IO) {
                    if (!file.isFile || file.length() <= 0L) return@withContext null
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                        runCatching {
                            val src = ImageDecoder.createSource(file)
                            ImageDecoder.decodeDrawable(src) { decoder, info, _ ->
                                val maxEdge = 1600
                                val w = info.size.width
                                val h = info.size.height
                                if (w > maxEdge || h > maxEdge) {
                                    val scale = maxEdge.toFloat() / maxOf(w, h).toFloat()
                                    decoder.setTargetSize(
                                        (w * scale).toInt().coerceAtLeast(1),
                                        (h * scale).toInt().coerceAtLeast(1),
                                    )
                                }
                            }
                        }.getOrNull()
                    } else {
                        null
                    }
                }
        }
    val fallbackBitmap by
        produceState<android.graphics.Bitmap?>(initialValue = null, file.absolutePath, version, decodedDrawable) {
            value =
                if (decodedDrawable == null && Build.VERSION.SDK_INT < Build.VERSION_CODES.P) {
                    withContext(Dispatchers.IO) {
                        runCatching { BitmapFactory.decodeFile(file.absolutePath) }.getOrNull()
                    }
                } else {
                    null
                }
        }

    DisposableEffect(lifecycle, decodedDrawable) {
        val drawable = decodedDrawable
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P && drawable is AnimatedImageDrawable) {
            drawable.repeatCount = AnimatedImageDrawable.REPEAT_INFINITE
            drawable.start()
        }
        val observer =
            LifecycleEventObserver { _, event ->
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P && drawable is AnimatedImageDrawable) {
                    when (event) {
                        Lifecycle.Event.ON_RESUME -> drawable.start()
                        Lifecycle.Event.ON_PAUSE -> drawable.stop()
                        else -> Unit
                    }
                }
            }
        lifecycle.addObserver(observer)
        onDispose {
            lifecycle.removeObserver(observer)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P && drawable is AnimatedImageDrawable) {
                drawable.stop()
            }
        }
    }

    key(file.absolutePath, version) {
        AndroidView(
            modifier = modifier.fillMaxSize(),
            factory = { ctx ->
                ImageView(ctx).apply {
                    scaleType = ImageView.ScaleType.CENTER_CROP
                    importantForAccessibility = ImageView.IMPORTANT_FOR_ACCESSIBILITY_NO
                }
            },
            update = { imageView ->
                when {
                    decodedDrawable != null -> {
                        if (imageView.drawable !== decodedDrawable) {
                            imageView.setImageDrawable(decodedDrawable)
                        }
                    }
                    fallbackBitmap != null -> imageView.setImageBitmap(fallbackBitmap)
                }
            },
        )
    }
}

/**
 * Native muted looping video wallpaper player via TextureView + MediaPlayer.
 * Uses TextureView (not SurfaceView) so Compose blur & frosted glass overlays
 * composite seamlessly on top with zero Z-order flicker.
 */
@Composable
internal fun LoopingVideoWallpaper(
    file: File,
    version: Long,
    modifier: Modifier = Modifier,
) {
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    val playerState = remember(file.absolutePath, version) { VideoWallpaperController(file) }

    DisposableEffect(lifecycle, playerState) {
        val observer =
            LifecycleEventObserver { _, event ->
                when (event) {
                    Lifecycle.Event.ON_RESUME -> playerState.resume()
                    Lifecycle.Event.ON_PAUSE -> playerState.pause()
                    else -> Unit
                }
            }
        lifecycle.addObserver(observer)
        onDispose {
            lifecycle.removeObserver(observer)
            playerState.release()
        }
    }

    key(file.absolutePath, version) {
        AndroidView(
            modifier = modifier.fillMaxSize(),
            factory = { ctx ->
                TextureView(ctx).apply {
                    isOpaque = false
                    importantForAccessibility = TextureView.IMPORTANT_FOR_ACCESSIBILITY_NO
                    surfaceTextureListener =
                        object : TextureView.SurfaceTextureListener {
                            override fun onSurfaceTextureAvailable(surface: SurfaceTexture, width: Int, height: Int) {
                                playerState.attach(this@apply, surface, width, height)
                            }

                            override fun onSurfaceTextureSizeChanged(surface: SurfaceTexture, width: Int, height: Int) {
                                playerState.updateViewport(this@apply, width, height)
                            }

                            override fun onSurfaceTextureDestroyed(surface: SurfaceTexture): Boolean {
                                playerState.release()
                                return true
                            }

                            override fun onSurfaceTextureUpdated(surface: SurfaceTexture) = Unit
                        }
                }
            },
        )
    }
}

private class VideoWallpaperController(private val file: File) {
    private var mediaPlayer: MediaPlayer? = null
    private var surface: Surface? = null
    private var prepared = false
    private var pausedByLifecycle = false
    private var videoW = 0
    private var videoH = 0

    fun attach(view: TextureView, surfaceTexture: SurfaceTexture, width: Int, height: Int) {
        release()
        if (!file.isFile || file.length() <= 0L) return
        val outSurface = Surface(surfaceTexture)
        surface = outSurface
        val mp = MediaPlayer()
        mediaPlayer = mp
        runCatching {
            mp.setDataSource(file.absolutePath)
            mp.setSurface(outSurface)
            mp.isLooping = true
            mp.setVolume(0f, 0f)
            mp.setOnVideoSizeChangedListener { _, vw, vh ->
                videoW = vw
                videoH = vh
                applyCenterCrop(view, width, height)
            }
            mp.setOnPreparedListener { player ->
                prepared = true
                videoW = player.videoWidth
                videoH = player.videoHeight
                applyCenterCrop(view, view.width.takeIf { it > 0 } ?: width, view.height.takeIf { it > 0 } ?: height)
                if (!pausedByLifecycle) {
                    runCatching { player.start() }
                }
            }
            mp.setOnErrorListener { _, _, _ -> true }
            mp.prepareAsync()
        }.onFailure {
            release()
        }
    }

    fun updateViewport(view: TextureView, width: Int, height: Int) {
        applyCenterCrop(view, width, height)
    }

    fun pause() {
        pausedByLifecycle = true
        val mp = mediaPlayer ?: return
        if (prepared) runCatching { if (mp.isPlaying) mp.pause() }
    }

    fun resume() {
        pausedByLifecycle = false
        val mp = mediaPlayer ?: return
        if (prepared) runCatching { if (!mp.isPlaying) mp.start() }
    }

    fun release() {
        prepared = false
        mediaPlayer?.let { mp ->
            runCatching { if (mp.isPlaying) mp.stop() }
            runCatching { mp.reset() }
            runCatching { mp.release() }
        }
        mediaPlayer = null
        surface?.let { s -> runCatching { s.release() } }
        surface = null
    }

    private fun applyCenterCrop(view: TextureView, viewWidth: Int, viewHeight: Int) {
        if (viewWidth <= 0 || viewHeight <= 0 || videoW <= 0 || videoH <= 0) return
        val viewRatio = viewWidth.toFloat() / viewHeight.toFloat()
        val videoRatio = videoW.toFloat() / videoH.toFloat()
        val scaleX: Float
        val scaleY: Float
        if (videoRatio > viewRatio) {
            scaleX = videoRatio / viewRatio
            scaleY = 1f
        } else {
            scaleX = 1f
            scaleY = viewRatio / videoRatio
        }
        val matrix = Matrix()
        matrix.setScale(scaleX, scaleY, viewWidth / 2f, viewHeight / 2f)
        view.post { view.setTransform(matrix) }
    }
}
