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

/**
 * Persists a user-chosen profile avatar in app private storage with EXIF
 * upright normalization, square center-crop (<= 512px), atomic file swap, and
 * a version-keyed in-memory decoded cache.
 */
class AvatarStore(private val context: Context) {
    private val targetFile: File
        get() = File(context.filesDir, FILE_NAME)

    fun exists(): Boolean =
        synchronized(storeLock) {
            targetFile.isFile && targetFile.length() > 0L
        }

    fun loadImageBitmap(version: Long): ImageBitmap? {
        synchronized(cacheLock) {
            if (cachedVersion == version && cachedImage != null) {
                return cachedImage
            }
        }
        val bmp =
            synchronized(storeLock) {
                val file = targetFile
                if (!file.isFile || file.length() <= 0L) null
                else runCatching { BitmapFactory.decodeFile(file.absolutePath) }.getOrNull()
            } ?: return null
        val image = bmp.asImageBitmap()
        synchronized(cacheLock) {
            cachedVersion = version
            cachedImage = image
        }
        return image
    }

    fun importFromUri(uri: Uri): Result<Long> =
        runCatching {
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
            val boundsStream = resolver.openInputStream(uri) ?: error("无法读取所选头像")
            boundsStream.use { BitmapFactory.decodeStream(it, null, bounds) }
            require(bounds.outWidth > 0 && bounds.outHeight > 0) { "不支持的图片格式" }

            val sample = WallpaperStore.computeInSampleSize(bounds.outWidth, bounds.outHeight, MAX_EDGE_PX * 2)
            val decodeOpts = BitmapFactory.Options().apply { inSampleSize = sample }
            val decodeStream = resolver.openInputStream(uri) ?: error("无法读取所选头像")
            val decoded = decodeStream.use { BitmapFactory.decodeStream(it, null, decodeOpts) } ?: error("头像解码失败")

            var oriented: Bitmap? = null
            var squared: Bitmap? = null
            val part = File(context.filesDir, "$FILE_NAME.part")
            try {
                oriented = applyExif(decoded, orientation)
                squared = cropAndScaleSquare(oriented, MAX_EDGE_PX)
                val outBmp = squared
                synchronized(storeLock) {
                    FileOutputStream(part).use { out ->
                        require(outBmp.compress(Bitmap.CompressFormat.JPEG, JPEG_QUALITY, out)) { "头像保存失败" }
                        out.flush()
                    }
                    if (!part.renameTo(targetFile)) {
                        part.copyTo(targetFile, overwrite = true)
                        part.delete()
                    }
                }
                invalidateCache()
                System.currentTimeMillis()
            } catch (err: Throwable) {
                runCatching { part.delete() }
                throw err
            } finally {
                if (squared != null && squared !== oriented && squared !== decoded && !squared.isRecycled) squared.recycle()
                if (oriented != null && oriented !== decoded && !oriented.isRecycled) oriented.recycle()
                if (!decoded.isRecycled) decoded.recycle()
            }
        }

    fun clear() {
        synchronized(storeLock) {
            runCatching { targetFile.delete() }
            runCatching { File(context.filesDir, "$FILE_NAME.part").delete() }
        }
        invalidateCache()
    }

    private fun applyExif(bitmap: Bitmap, orientation: Int): Bitmap {
        val matrix = Matrix()
        val transformed =
            when (orientation) {
                ExifInterface.ORIENTATION_ROTATE_90 -> { matrix.postRotate(90f); true }
                ExifInterface.ORIENTATION_ROTATE_180 -> { matrix.postRotate(180f); true }
                ExifInterface.ORIENTATION_ROTATE_270 -> { matrix.postRotate(270f); true }
                ExifInterface.ORIENTATION_FLIP_HORIZONTAL -> { matrix.postScale(-1f, 1f); true }
                ExifInterface.ORIENTATION_FLIP_VERTICAL -> { matrix.postScale(1f, -1f); true }
                ExifInterface.ORIENTATION_TRANSPOSE -> { matrix.postRotate(90f); matrix.postScale(-1f, 1f); true }
                ExifInterface.ORIENTATION_TRANSVERSE -> { matrix.postRotate(270f); matrix.postScale(-1f, 1f); true }
                else -> false
            }
        if (!transformed) return bitmap
        return Bitmap.createBitmap(bitmap, 0, 0, bitmap.width, bitmap.height, matrix, true)
    }

    private fun cropAndScaleSquare(bitmap: Bitmap, targetEdge: Int): Bitmap {
        val side = minOf(bitmap.width, bitmap.height)
        val x = (bitmap.width - side) / 2
        val y = (bitmap.height - side) / 2
        val matrix = Matrix()
        if (side > targetEdge) {
            val scale = targetEdge.toFloat() / side.toFloat()
            matrix.postScale(scale, scale)
        }
        if (x == 0 && y == 0 && side <= targetEdge) return bitmap
        return Bitmap.createBitmap(bitmap, x, y, side, side, matrix, true)
    }

    companion object {
        private const val FILE_NAME = "user_avatar.jpg"
        private const val MAX_EDGE_PX = 512
        private const val JPEG_QUALITY = 92

        private val storeLock = Any()
        private val cacheLock = Any()
        private var cachedVersion: Long = Long.MIN_VALUE
        private var cachedImage: ImageBitmap? = null

        private fun invalidateCache() {
            synchronized(cacheLock) {
                cachedVersion = Long.MIN_VALUE
                cachedImage = null
            }
        }
    }
}
