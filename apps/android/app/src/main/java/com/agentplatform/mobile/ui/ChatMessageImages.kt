package com.agentplatform.mobile.ui

import android.graphics.BitmapFactory
import android.util.LruCache
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.gestures.detectTransformGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import com.agentplatform.mobile.data.MessageImageData
import java.util.Base64
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

// =========================================================================
// Chat message inline image thumbnails, fullscreen lightbox, & HTML comment strip
// =========================================================================

private const val IMAGE_CACHE_MAX_KB = 12 * 1024

private val decodedImageCache =
    object : LruCache<String, ImageBitmap>(IMAGE_CACHE_MAX_KB) {
        override fun sizeOf(key: String, value: ImageBitmap): Int {
            val bytes = value.width.toLong() * value.height.toLong() * 4L
            return ((bytes + 1023L) / 1024L).toInt().coerceAtLeast(1)
        }
    }

internal fun clearDecodedImageCache() {
    decodedImageCache.evictAll()
}

private fun imageCacheKey(image: MessageImageData, maxEdgePx: Int): String {
    val d = image.data
    val len = d.length
    val head = if (len <= 24) d else d.substring(0, 24)
    val mid1 = if (len > 96) d.substring(len / 3, (len / 3) + 16) else ""
    val mid2 = if (len > 96) d.substring((len * 2) / 3, ((len * 2) / 3) + 16) else ""
    val tail = if (len <= 24) "" else d.substring(len - 24)
    return "${image.mediaType}:$len:$head:$mid1:$mid2:$tail:$maxEdgePx"
}

private fun decodeSampledImageBitmap(base64Data: String, maxEdgePx: Int): ImageBitmap? {
    val bytes = runCatching { Base64.getMimeDecoder().decode(base64Data) }.getOrNull() ?: return null
    if (bytes.isEmpty()) return null
    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
    if (bounds.outWidth <= 0 || bounds.outHeight <= 0) return null
    var sampleSize = 1
    val longest = maxOf(bounds.outWidth, bounds.outHeight)
    while (longest / sampleSize > maxEdgePx) {
        sampleSize *= 2
    }
    val decodeOpts = BitmapFactory.Options().apply { inSampleSize = sampleSize }
    val bmp = runCatching { BitmapFactory.decodeByteArray(bytes, 0, bytes.size, decodeOpts) }.getOrNull()
    return bmp?.asImageBitmap()
}

private sealed interface DecodedImageState {
    data object Loading : DecodedImageState
    data class Ready(val bitmap: ImageBitmap) : DecodedImageState
    data object Failed : DecodedImageState
}

@Composable
private fun rememberDecodedMessageImage(
    image: MessageImageData,
    maxEdgePx: Int,
): DecodedImageState {
    val key = remember(image, maxEdgePx) { imageCacheKey(image, maxEdgePx) }
    val cached = remember(key) { decodedImageCache.get(key) }
    if (cached != null) return DecodedImageState.Ready(cached)
    val state by produceState<DecodedImageState>(
        initialValue = DecodedImageState.Loading,
        key1 = key,
    ) {
        value = DecodedImageState.Loading
        val decoded =
            withContext(Dispatchers.Default) {
                decodeSampledImageBitmap(image.data, maxEdgePx)
            }
        if (decoded != null) {
            decodedImageCache.put(key, decoded)
            value = DecodedImageState.Ready(decoded)
        } else {
            value = DecodedImageState.Failed
        }
    }
    return state
}

@Composable
internal fun MessageImageStrip(
    images: List<MessageImageData>,
    alignEnd: Boolean,
    onImageClick: (Int) -> Unit,
    modifier: Modifier = Modifier,
) {
    if (images.isEmpty()) return
    val alignment = if (alignEnd) Alignment.End else Alignment.Start
    if (images.size == 1) {
        val img = images[0]
        Box(
            modifier = modifier.fillMaxWidth(),
            contentAlignment = if (alignEnd) Alignment.CenterEnd else Alignment.CenterStart,
        ) {
            MessageImageThumb(
                image = img,
                maxEdgePx = 512,
                modifier =
                    Modifier
                        .widthIn(min = 120.dp, max = 236.dp)
                        .heightIn(min = 92.dp, max = 236.dp),
                cornerRadiusDp = 14,
                onClick = { onImageClick(0) },
            )
        }
        return
    }
    val columns = if (images.size == 2 || images.size == 4) 2 else 3
    val rows = remember(images, columns) { images.chunked(columns) }
    Column(
        modifier = modifier.widthIn(max = if (columns == 2) 232.dp else 296.dp),
        horizontalAlignment = alignment,
        verticalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        var baseIdx = 0
        rows.forEach { rowItems ->
            val rowStart = baseIdx
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(6.dp, if (alignEnd) Alignment.End else Alignment.Start),
            ) {
                if (alignEnd) {
                    repeat(columns - rowItems.size) {
                        Spacer(Modifier.weight(1f))
                    }
                }
                rowItems.forEachIndexed { colIdx, img ->
                    val absoluteIdx = rowStart + colIdx
                    MessageImageThumb(
                        image = img,
                        maxEdgePx = 360,
                        modifier =
                            Modifier
                                .weight(1f)
                                .aspectRatio(1f),
                        cornerRadiusDp = 11,
                        onClick = { onImageClick(absoluteIdx) },
                    )
                }
                if (!alignEnd) {
                    repeat(columns - rowItems.size) {
                        Spacer(Modifier.weight(1f))
                    }
                }
            }
            baseIdx += rowItems.size
        }
    }
}

@Composable
private fun MessageImageThumb(
    image: MessageImageData,
    maxEdgePx: Int,
    modifier: Modifier,
    cornerRadiusDp: Int,
    onClick: () -> Unit,
) {
    val decoded = rememberDecodedMessageImage(image, maxEdgePx)
    val shape = RoundedCornerShape(cornerRadiusDp.dp)
    val label = image.name?.takeIf { it.isNotBlank() } ?: "图片"
    Surface(
        modifier =
            modifier
                .clip(shape)
                .clickable(role = Role.Image, onClick = onClick)
                .semantics { contentDescription = "查看图片：$label" },
        shape = shape,
        color = MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.7f),
        border = BorderStroke(0.75.dp, OrcaColors.borderSubtle),
    ) {
        when (decoded) {
            is DecodedImageState.Ready -> {
                val bmp = decoded.bitmap
                val aspect = (bmp.width.toFloat() / bmp.height.coerceAtLeast(1).toFloat()).coerceIn(0.65f, 1.85f)
                Image(
                    bitmap = bmp,
                    contentDescription = label,
                    contentScale = ContentScale.Crop,
                    modifier =
                        if (maxEdgePx >= 500) Modifier.aspectRatio(aspect, matchHeightConstraintsFirst = false)
                        else Modifier.fillMaxSize(),
                )
            }
            DecodedImageState.Loading -> {
                Box(
                    modifier = Modifier.size(120.dp),
                    contentAlignment = Alignment.Center,
                ) {
                    Text(
                        text = "加载中…",
                        style = MaterialTheme.typography.labelSmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
            }
            DecodedImageState.Failed -> {
                Box(
                    modifier = Modifier.padding(horizontal = 12.dp, vertical = 10.dp),
                    contentAlignment = Alignment.Center,
                ) {
                    Text(
                        text = label,
                        style = MaterialTheme.typography.labelSmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        maxLines = 2,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
            }
        }
    }
}

@Composable
internal fun FullscreenImageLightbox(
    images: List<MessageImageData>,
    initialIndex: Int,
    onDismiss: () -> Unit,
) {
    if (images.isEmpty()) return
    var currentIndex by remember(images, initialIndex) {
        mutableIntStateOf(initialIndex.coerceIn(0, images.lastIndex))
    }
    var scale by remember(currentIndex) { mutableFloatStateOf(1f) }
    var offsetX by remember(currentIndex) { mutableFloatStateOf(0f) }
    var offsetY by remember(currentIndex) { mutableFloatStateOf(0f) }
    var containerSize by remember { mutableStateOf(IntSize.Zero) }
    val active = images[currentIndex]
    val decoded = rememberDecodedMessageImage(active, maxEdgePx = 1920)

    Dialog(
        onDismissRequest = onDismiss,
        properties = DialogProperties(usePlatformDefaultWidth = false),
    ) {
        Box(
            modifier =
                Modifier
                    .fillMaxSize()
                    .background(Color.Black.copy(alpha = 0.94f))
                    .onSizeChanged { containerSize = it }
                    .pointerInput(currentIndex) {
                        detectTapGestures(
                            onTap = { if (scale <= 1.05f) onDismiss() },
                            onDoubleTap = {
                                if (scale > 1.1f) {
                                    scale = 1f
                                    offsetX = 0f
                                    offsetY = 0f
                                } else {
                                    scale = 2.4f
                                }
                            },
                        )
                    }
                    .pointerInput(currentIndex) {
                        detectTransformGestures { _, pan, zoom, _ ->
                            val nextScale = (scale * zoom).coerceIn(1f, 4f)
                            scale = nextScale
                            if (nextScale <= 1.01f) {
                                offsetX = 0f
                                offsetY = 0f
                            } else {
                                val maxX = (containerSize.width * (nextScale - 1f)) / 2f
                                val maxY = (containerSize.height * (nextScale - 1f)) / 2f
                                offsetX = (offsetX + pan.x).coerceIn(-maxX, maxX)
                                offsetY = (offsetY + pan.y).coerceIn(-maxY, maxY)
                            }
                        }
                    },
        ) {
            Box(
                modifier = Modifier.fillMaxSize().padding(16.dp),
                contentAlignment = Alignment.Center,
            ) {
                when (decoded) {
                    is DecodedImageState.Ready -> {
                        Image(
                            bitmap = decoded.bitmap,
                            contentDescription = active.name ?: "图片预览",
                            contentScale = ContentScale.Fit,
                            modifier =
                                Modifier
                                    .fillMaxSize()
                                    .graphicsLayer {
                                        scaleX = scale
                                        scaleY = scale
                                        translationX = offsetX
                                        translationY = offsetY
                                    },
                        )
                    }
                    DecodedImageState.Loading -> {
                        Text(
                            text = "加载原图…",
                            style = MaterialTheme.typography.bodyMedium,
                            color = Color.White.copy(alpha = 0.78f),
                        )
                    }
                    DecodedImageState.Failed -> {
                        Text(
                            text = "无法解析图片",
                            style = MaterialTheme.typography.bodyMedium,
                            color = Color.White.copy(alpha = 0.78f),
                        )
                    }
                }
            }

            Row(
                modifier =
                    Modifier
                        .align(Alignment.TopCenter)
                        .fillMaxWidth()
                        .statusBarsPadding()
                        .padding(horizontal = 16.dp, vertical = 12.dp),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                val caption =
                    buildString {
                        if (images.size > 1) append("${currentIndex + 1} / ${images.size}")
                        active.name?.takeIf { it.isNotBlank() }?.let { n ->
                            if (isNotEmpty()) append(" · ")
                            append(n)
                        }
                    }
                Text(
                    text = caption,
                    style = MaterialTheme.typography.labelMedium,
                    color = Color.White.copy(alpha = 0.86f),
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f),
                )
                Surface(
                    onClick = onDismiss,
                    shape = CircleShape,
                    color = Color.White.copy(alpha = 0.16f),
                ) {
                    Text(
                        text = "关闭",
                        style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.Medium),
                        color = Color.White,
                        modifier = Modifier.padding(horizontal = 14.dp, vertical = 7.dp),
                    )
                }
            }

            if (images.size > 1) {
                Row(
                    modifier =
                        Modifier
                            .align(Alignment.BottomCenter)
                            .navigationBarsPadding()
                            .padding(bottom = 24.dp),
                    horizontalArrangement = Arrangement.spacedBy(12.dp),
                ) {
                    LightboxNavPill(
                        label = "上一张",
                        enabled = currentIndex > 0,
                        onClick = { if (currentIndex > 0) currentIndex-- },
                    )
                    LightboxNavPill(
                        label = "下一张",
                        enabled = currentIndex < images.lastIndex,
                        onClick = { if (currentIndex < images.lastIndex) currentIndex++ },
                    )
                }
            }
        }
    }
}

@Composable
private fun LightboxNavPill(
    label: String,
    enabled: Boolean,
    onClick: () -> Unit,
) {
    Surface(
        onClick = onClick,
        enabled = enabled,
        shape = RoundedCornerShape(OrcaRadius.pill),
        color = Color.White.copy(alpha = if (enabled) 0.18f else 0.08f),
    ) {
        Text(
            text = label,
            style = MaterialTheme.typography.labelMedium.copy(fontSize = 13.sp),
            color = Color.White.copy(alpha = if (enabled) 0.94f else 0.35f),
            modifier = Modifier.padding(horizontal = 16.dp, vertical = 8.dp),
        )
    }
}

/**
 * Strips standalone single- or multi-line HTML sentinel comments (such as `<!-- GOAL_COMPLETE -->`)
 * outside CommonMark fenced and 4-space indented code blocks so internal markers never leak into prose.
 */
internal fun stripStandaloneHtmlComments(raw: String): String {
    if (raw.indexOf("<!--") < 0) return raw
    val lines = raw.split('\n')
    var openChar = '\u0000'
    var openLen = 0
    var inCommentBlock = false
    var changed = false
    val kept = ArrayList<String>(lines.size)
    for (line in lines) {
        val cleanLine = if (line.endsWith('\r')) line.dropLast(1) else line
        if (inCommentBlock) {
            changed = true
            if (cleanLine.trim().endsWith("-->")) inCommentBlock = false
            continue
        }
        var leadSpaces = 0
        while (leadSpaces < cleanLine.length && cleanLine[leadSpaces] == ' ') leadSpaces++
        val withoutLead = cleanLine.substring(leadSpaces)
        val fenceMatch = if (leadSpaces <= 3) matchFenceLine(withoutLead) else null
        if (fenceMatch != null) {
            val (ch, run, rest) = fenceMatch
            if (openChar == '\u0000') {
                if (ch != '`' || rest.indexOf('`') < 0) {
                    openChar = ch
                    openLen = run
                }
            } else if (ch == openChar && run >= openLen && rest.isBlank()) {
                openChar = '\u0000'
                openLen = 0
            }
            kept.add(line)
            continue
        }
        if (openChar != '\u0000' || leadSpaces >= 4) {
            kept.add(line)
            continue
        }
        val trimmed = cleanLine.trim()
        if (
            trimmed.startsWith("<!--") &&
            trimmed.endsWith("-->") &&
            trimmed.length >= 7 &&
            trimmed.indexOf("-->", 4) == trimmed.length - 3
        ) {
            changed = true
            continue
        }
        if (trimmed.startsWith("<!--") && trimmed.indexOf("-->", 4) < 0) {
            inCommentBlock = true
            changed = true
            continue
        }
        kept.add(line)
    }
    return if (!changed) raw else kept.joinToString("\n").trimEnd()
}

private fun matchFenceLine(trimmed: String): Triple<Char, Int, String>? {
    if (trimmed.length < 3) return null
    val ch = trimmed[0]
    if (ch != '`' && ch != '~') return null
    var run = 0
    while (run < trimmed.length && trimmed[run] == ch) run++
    if (run < 3) return null
    return Triple(ch, run, trimmed.substring(run))
}
