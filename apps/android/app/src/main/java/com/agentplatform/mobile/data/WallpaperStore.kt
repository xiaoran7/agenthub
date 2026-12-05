package com.agentplatform.mobile.data

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Matrix
import android.media.ExifInterface
import android.net.Uri
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import java.io.File
import java.io.FileOutputStream

data class ImportedWallpaper(
    val version: Long,
    val kind: CustomWallpaperKind,
)

data class StoredWallpaper(
    val file: File,
    val kind: CustomWallpaperKind,
)

/**
 * Stores a custom chat background locally in app private storage:
 *  - static image (`chat_wallpaper.jpg`, EXIF-upright, <= 2560px)
 *  - animated GIF / animated WebP (`chat_wallpaper_anim.gif` / `.webp`, <= 20 MiB)
 *  - looping background video (`chat_wallpaper.mp4`, <= 40 MiB)
 */
class WallpaperStore(private val context: Context) {
    private val imageFile: File get() = File(context.filesDir, IMAGE_FILE_NAME)
    private val gifFile: File get() = File(context.filesDir, ANIM_GIF_FILE_NAME)
    private val webpFile: File get() = File(context.filesDir, ANIM_WEBP_FILE_NAME)
    private val videoFile: File get() = File(context.filesDir, VIDEO_FILE_NAME)

    fun currentMedia(): StoredWallpaper? =
        synchronized(storeLock) {
            when {
                videoFile.isFile && videoFile.length() > 0L -> StoredWallpaper(videoFile, CustomWallpaperKind.VIDEO)
                gifFile.isFile && gifFile.length() > 0L -> StoredWallpaper(gifFile, CustomWallpaperKind.ANIMATED_IMAGE)
                webpFile.isFile && webpFile.length() > 0L -> StoredWallpaper(webpFile, CustomWallpaperKind.ANIMATED_IMAGE)
                imageFile.isFile && imageFile.length() > 0L -> StoredWallpaper(imageFile, CustomWallpaperKind.IMAGE)
                else -> null
            }
        }

    fun exists(): Boolean = currentMedia() != null

    fun loadBitmap(maxEdgePx: Int = MAX_EDGE_PX): Bitmap? =
        synchronized(storeLock) {
            val file = imageFile
            if (!file.isFile || file.length() <= 0L) return null
            runCatching {
                val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
                BitmapFactory.decodeFile(file.absolutePath, bounds)
                if (bounds.outWidth <= 0 || bounds.outHeight <= 0) return@runCatching null
                val sample = computeInSampleSize(bounds.outWidth, bounds.outHeight, maxEdgePx)
                val opts = BitmapFactory.Options().apply { inSampleSize = sample }
                BitmapFactory.decodeFile(file.absolutePath, opts)
            }.getOrNull()
        }

    fun loadImageBitmap(version: Long, maxEdgePx: Int = MAX_EDGE_PX): ImageBitmap? {
        synchronized(cacheLock) {
            if (cachedVersion == version && cachedImage != null) {
                return cachedImage
            }
        }
        val bmp = loadBitmap(maxEdgePx) ?: return null
        val image = bmp.asImageBitmap()
        synchronized(cacheLock) {
            cachedVersion = version
            cachedImage = image
        }
        return image
    }

    fun importFromUri(uri: Uri): Result<Long> =
        importMediaFromUri(uri).map { it.version }

    fun importMediaFromUri(uri: Uri): Result<ImportedWallpaper> =
        runCatching {
            val resolver = context.contentResolver
            val mime = resolver.getType(uri)?.lowercase()
            val header =
                resolver.openInputStream(uri)?.use { stream ->
                    val buf = ByteArray(HEADER_PEEK_BYTES)
                    val read = stream.read(buf)
                    if (read > 0) buf.copyOf(read) else ByteArray(0)
                } ?: error("无法读取所选背景文件")

            when (val kind = classifyMediaKind(mime, header)) {
                CustomWallpaperKind.VIDEO -> {
                    copyRawMedia(uri, videoFile, MAX_VIDEO_BYTES, "视频文件过大，请选择 40MB 以内的短视频")
                    ImportedWallpaper(System.currentTimeMillis(), kind)
                }
                CustomWallpaperKind.ANIMATED_IMAGE -> {
                    val target = if (mime == "image/webp" || isWebpHeader(header)) webpFile else gifFile
                    copyRawMedia(uri, target, MAX_ANIMATED_IMAGE_BYTES, "动图文件过大，请选择 20MB 以内的动图")
                    ImportedWallpaper(System.currentTimeMillis(), kind)
                }
                CustomWallpaperKind.IMAGE -> {
                    importStaticImage(uri)
                    ImportedWallpaper(System.currentTimeMillis(), kind)
                }
            }
        }

    private fun copyRawMedia(uri: Uri, destination: File, maxBytes: Long, tooLargeMsg: String) {
        val resolver = context.contentResolver
        val part = File(context.filesDir, "${destination.name}.part")
        try {
            var total = 0L
            val input = resolver.openInputStream(uri) ?: error("无法读取所选媒体文件")
            input.use { src ->
                FileOutputStream(part).use { out ->
                    val buffer = ByteArray(16 * 1024)
                    while (true) {
                        val n = src.read(buffer)
                        if (n <= 0) break
                        total += n
                        require(total <= maxBytes) { tooLargeMsg }
                        out.write(buffer, 0, n)
                    }
                    out.flush()
                }
            }
            require(total > 0L) { "所选文件为空" }
            synchronized(storeLock) {
                deleteAllMediaUnlocked()
                if (!part.renameTo(destination)) {
                    part.copyTo(destination, overwrite = true)
                    part.delete()
                }
            }
            invalidateCache()
        } catch (err: Throwable) {
            runCatching { part.delete() }
            throw err
        }
    }

    private fun importStaticImage(uri: Uri) {
        val resolver = context.contentResolver
        val orientation =
            resolver.openInputStream(uri)?.use { stream ->
                runCatching {
                    ExifInterface(stream).getAttributeInt(
                        ExifInterface.TAG_ORIENTATION,
                        ExifInterface.ORIENTATION_NORMAL,
                    )
                }.getOrDefault(ExifInterface.ORIENTATION_NORMAL)
            } ?: ExifInterface.ORIENTATION_NORMAL

        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        val boundsStream = resolver.openInputStream(uri) ?: error("无法读取所选图片")
        boundsStream.use { BitmapFactory.decodeStream(it, null, bounds) }
        require(bounds.outWidth > 0 && bounds.outHeight > 0) { "不支持的图片格式" }

        val sampleSize = computeInSampleSize(bounds.outWidth, bounds.outHeight, MAX_EDGE_PX)
        val decodeOpts = BitmapFactory.Options().apply { inSampleSize = sampleSize }
        val decodeStream = resolver.openInputStream(uri) ?: error("无法读取所选图片")
        val decoded = decodeStream.use { BitmapFactory.decodeStream(it, null, decodeOpts) } ?: error("图片解码失败")

        var transformed: Bitmap? = null
        val part = File(context.filesDir, "$IMAGE_FILE_NAME.part")
        try {
            transformed = transformSinglePass(decoded, orientation, MAX_EDGE_PX)
            val toWrite = transformed
            synchronized(storeLock) {
                FileOutputStream(part).use { out ->
                    require(toWrite.compress(Bitmap.CompressFormat.JPEG, JPEG_QUALITY, out)) { "图片保存失败" }
                    out.flush()
                }
                deleteAllMediaUnlocked()
                if (!part.renameTo(imageFile)) {
                    part.copyTo(imageFile, overwrite = true)
                    part.delete()
                }
            }
            invalidateCache()
        } catch (err: Throwable) {
            runCatching { part.delete() }
            throw err
        } finally {
            if (transformed != null && transformed !== decoded && !transformed.isRecycled) transformed.recycle()
            if (!decoded.isRecycled) decoded.recycle()
        }
    }

    fun clear() {
        synchronized(storeLock) {
            deleteAllMediaUnlocked()
            for (name in listOf(IMAGE_FILE_NAME, ANIM_GIF_FILE_NAME, ANIM_WEBP_FILE_NAME, VIDEO_FILE_NAME)) {
                runCatching { File(context.filesDir, "$name.part").delete() }
            }
        }
        invalidateCache()
    }

    private fun deleteAllMediaUnlocked() {
        runCatching { imageFile.delete() }
        runCatching { gifFile.delete() }
        runCatching { webpFile.delete() }
        runCatching { videoFile.delete() }
    }

    private fun transformSinglePass(bitmap: Bitmap, orientation: Int, maxEdge: Int): Bitmap {
        val longest = maxOf(bitmap.width, bitmap.height)
        val needsScale = longest > maxEdge
        val matrix = Matrix()
        var hasTransform = false
        when (orientation) {
            ExifInterface.ORIENTATION_ROTATE_90 -> { matrix.postRotate(90f); hasTransform = true }
            ExifInterface.ORIENTATION_ROTATE_180 -> { matrix.postRotate(180f); hasTransform = true }
            ExifInterface.ORIENTATION_ROTATE_270 -> { matrix.postRotate(270f); hasTransform = true }
            ExifInterface.ORIENTATION_FLIP_HORIZONTAL -> { matrix.postScale(-1f, 1f); hasTransform = true }
            ExifInterface.ORIENTATION_FLIP_VERTICAL -> { matrix.postScale(1f, -1f); hasTransform = true }
            ExifInterface.ORIENTATION_TRANSPOSE -> { matrix.postRotate(90f); matrix.postScale(-1f, 1f); hasTransform = true }
            ExifInterface.ORIENTATION_TRANSVERSE -> { matrix.postRotate(270f); matrix.postScale(-1f, 1f); hasTransform = true }
        }
        if (needsScale) {
            val ratio = maxEdge.toFloat() / longest.toFloat()
            matrix.postScale(ratio, ratio)
            hasTransform = true
        }
        if (!hasTransform) return bitmap
        return Bitmap.createBitmap(bitmap, 0, 0, bitmap.width, bitmap.height, matrix, true)
    }

    companion object {
        private const val IMAGE_FILE_NAME = "chat_wallpaper.jpg"
        private const val ANIM_GIF_FILE_NAME = "chat_wallpaper_anim.gif"
        private const val ANIM_WEBP_FILE_NAME = "chat_wallpaper_anim.webp"
        private const val VIDEO_FILE_NAME = "chat_wallpaper.mp4"
        private const val MAX_EDGE_PX = 2560
        private const val JPEG_QUALITY = 90
        private const val HEADER_PEEK_BYTES = 128
        private const val MAX_ANIMATED_IMAGE_BYTES = 20L * 1024L * 1024L
        private const val MAX_VIDEO_BYTES = 40L * 1024L * 1024L

        private val storeLock = Any()
        private val cacheLock = Any()
        private var cachedVersion: Long = Long.MIN_VALUE
        private var cachedImage: ImageBitmap? = null

        internal fun computeInSampleSize(width: Int, height: Int, maxEdge: Int): Int {
            if (width <= 0 || height <= 0 || maxEdge <= 0) return 1
            var sampleSize = 1
            val longest = maxOf(width, height)
            while (longest / (sampleSize * 2) >= maxEdge) {
                sampleSize *= 2
            }
            return sampleSize
        }

        internal fun isGifHeader(bytes: ByteArray): Boolean =
            bytes.size >= 6 &&
                bytes[0] == 'G'.code.toByte() &&
                bytes[1] == 'I'.code.toByte() &&
                bytes[2] == 'F'.code.toByte() &&
                bytes[3] == '8'.code.toByte()

        internal fun isWebpHeader(bytes: ByteArray): Boolean =
            bytes.size >= 12 &&
                bytes[0] == 'R'.code.toByte() &&
                bytes[1] == 'I'.code.toByte() &&
                bytes[2] == 'F'.code.toByte() &&
                bytes[3] == 'F'.code.toByte() &&
                bytes[8] == 'W'.code.toByte() &&
                bytes[9] == 'E'.code.toByte() &&
                bytes[10] == 'B'.code.toByte() &&
                bytes[11] == 'P'.code.toByte()

        internal fun isAnimatedWebpHeader(bytes: ByteArray): Boolean {
            if (!isWebpHeader(bytes)) return false
            // VP8X animation bit (0x02 at byte 20) or explicit ANIM chunk inside header window.
            if (bytes.size > 20 &&
                bytes[12] == 'V'.code.toByte() &&
                bytes[13] == 'P'.code.toByte() &&
                bytes[14] == '8'.code.toByte() &&
                bytes[15] == 'X'.code.toByte() &&
                (bytes[20].toInt() and 0x02) != 0
            ) {
                return true
            }
            for (i in 12..(bytes.size - 4)) {
                if (bytes[i] == 'A'.code.toByte() &&
                    bytes[i + 1] == 'N'.code.toByte() &&
                    bytes[i + 2] == 'I'.code.toByte() &&
                    bytes[i + 3] == 'M'.code.toByte()
                ) {
                    return true
                }
            }
            return false
        }

        internal fun classifyMediaKind(mime: String?, header: ByteArray): CustomWallpaperKind {
            val normalizedMime = mime?.lowercase().orEmpty()
            if (normalizedMime.startsWith("video/")) return CustomWallpaperKind.VIDEO
            if (normalizedMime == "image/gif" || isGifHeader(header)) return CustomWallpaperKind.ANIMATED_IMAGE
            if (isAnimatedWebpHeader(header)) return CustomWallpaperKind.ANIMATED_IMAGE
            return CustomWallpaperKind.IMAGE
        }

        private fun invalidateCache() {
            synchronized(cacheLock) {
                cachedVersion = Long.MIN_VALUE
                cachedImage = null
            }
        }
    }
}
