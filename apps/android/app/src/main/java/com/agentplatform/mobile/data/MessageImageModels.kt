package com.agentplatform.mobile.data

import androidx.compose.runtime.Immutable
import org.json.JSONArray
import org.json.JSONObject

/**
 * Bounded inline image preview carried on wire `history/snapshot` items,
 * live `item/completed` `userMessage` items, and `send_prompt` attachments.
 */
@Immutable
data class MessageImageData(
    val mediaType: String,
    val data: String,
    val name: String? = null,
)

internal const val MAX_MESSAGE_IMAGES = 6
internal const val MAX_CLIENT_IMAGE_B64_CHARS = 6 * 1024 * 1024

private val ALLOWED_RASTER_IMAGE_MIMES =
    setOf(
        "image/png",
        "image/jpeg",
        "image/jpg",
        "image/webp",
        "image/gif",
        "image/bmp",
        "image/heic",
        "image/heif",
        "image/avif",
    )

internal fun isValidMessageImageMediaType(mediaType: String): Boolean {
    if (mediaType.length < 7 || mediaType.length > 64) return false
    return mediaType.lowercase() in ALLOWED_RASTER_IMAGE_MIMES
}

internal fun isValidBase64ImageData(data: String, maxLen: Int = MAX_CLIENT_IMAGE_B64_CHARS): Boolean {
    val n = data.length
    if (n == 0 || n > maxLen || (n and 3) != 0) return false
    var pad = 0
    for (i in 0 until n) {
        val c = data[i]
        if (c == '=') {
            if (i < n - 2) return false
            pad++
        } else {
            if (pad > 0) return false
            val ok = (c in 'A'..'Z') || (c in 'a'..'z') || (c in '0'..'9') || c == '+' || c == '/'
            if (!ok) return false
        }
    }
    return pad <= 2
}

/**
 * Zero-DOM byte-level decoder for `"images": [{media_type, data, name?}]`
 * arrays inside `history/snapshot` and `userMessage` items.
 */
internal fun readMessageImagesArray(r: FastJsonReader): List<MessageImageData> {
    if (!r.beginArray()) {
        r.skipValue()
        return emptyList()
    }
    var out: ArrayList<MessageImageData>? = null
    while (r.nextArrayElement()) {
        if ((out?.size ?: 0) >= MAX_MESSAGE_IMAGES) {
            r.skipValue()
            continue
        }
        if (!r.beginObject()) {
            r.skipValue()
            continue
        }
        var mediaType = ""
        var dataSlice = FastJsonReader.EMPTY_SLICE
        var name: String? = null
        while (r.nextObjectKey()) {
            when {
                r.keyEquals("media_type") || r.keyEquals("mimeType") -> {
                    val v = r.readStringOrEmpty().trim()
                    if (mediaType.isEmpty()) mediaType = v
                }
                r.keyEquals("data") -> dataSlice = r.captureValueSlice()
                r.keyEquals("name") -> name = r.readNullableNonBlankString()?.trim()?.takeIf { it.isNotEmpty() }
                else -> r.skipValue()
            }
        }
        if (
            isValidMessageImageMediaType(mediaType) &&
            dataSlice != FastJsonReader.EMPTY_SLICE &&
            r.sliceLength(dataSlice) <= MAX_CLIENT_IMAGE_B64_CHARS + 16
        ) {
            val data = r.decodeStringSlice(dataSlice).trim()
            if (isValidBase64ImageData(data)) {
                if (out == null) out = ArrayList(2)
                out.add(MessageImageData(mediaType = mediaType.lowercase(), data = data, name = name))
            }
        }
    }
    return out ?: emptyList()
}

internal fun parseMessageImagesJson(arr: JSONArray?): List<MessageImageData> {
    if (arr == null || arr.length() == 0) return emptyList()
    var out: ArrayList<MessageImageData>? = null
    for (i in 0 until arr.length()) {
        if ((out?.size ?: 0) >= MAX_MESSAGE_IMAGES) break
        val obj = arr.optJSONObject(i) ?: continue
        val mime = obj.optStringOrEmpty("media_type").trim().ifEmpty { obj.optStringOrEmpty("mimeType").trim() }
        val data = obj.optStringOrEmpty("data").trim()
        if (!isValidMessageImageMediaType(mime) || !isValidBase64ImageData(data)) continue
        val name = obj.optNullableString("name")?.trim()?.takeIf { it.isNotEmpty() }
        if (out == null) out = ArrayList(2)
        out.add(MessageImageData(mediaType = mime.lowercase(), data = data, name = name))
    }
    return out ?: emptyList()
}

/**
 * Splits `attachments` into inline visual image previews and `[附件: name]`
 * text labels for non-image attachments.
 */
internal fun extractAttachmentImagesAndLabels(
    attachments: List<RemoteAttachment>,
): Pair<List<MessageImageData>, List<String>> {
    if (attachments.isEmpty()) return emptyList<MessageImageData>() to emptyList()
    var images: ArrayList<MessageImageData>? = null
    var labels: ArrayList<String>? = null
    for (att in attachments) {
        val mime = att.mediaType.trim()
        val data = att.data.trim()
        val isImg =
            att.encoding == "base64" &&
                isValidMessageImageMediaType(mime) &&
                isValidBase64ImageData(data) &&
                (images?.size ?: 0) < MAX_MESSAGE_IMAGES
        if (isImg) {
            if (images == null) images = ArrayList(2)
            images.add(
                MessageImageData(
                    mediaType = mime.lowercase(),
                    data = data,
                    name = att.name.trim().takeIf { it.isNotEmpty() },
                ),
            )
        } else {
            val cleanName = att.name.trim()
            if (cleanName.isNotEmpty()) {
                if (labels == null) labels = ArrayList(2)
                labels.add("[附件: $cleanName]")
            }
        }
    }
    return (images ?: emptyList<MessageImageData>()) to (labels ?: emptyList())
}

internal fun formatPromptTextWithNonImageAttachments(
    baseText: String,
    attachments: List<RemoteAttachment>,
): Pair<String, List<MessageImageData>> {
    val (images, nonImageLabels) = extractAttachmentImagesAndLabels(attachments)
    val resolvedText =
        if (nonImageLabels.isEmpty()) {
            baseText
        } else {
            val suffix = nonImageLabels.joinToString(" ")
            if (baseText.isNotBlank()) "$baseText\n$suffix" else suffix
        }
    return resolvedText to images
}

/**
 * Zero-DOM attachment reader for `SessionDetailFastParser`: defers decoding
 * `data` until raster MIME + base64 encoding are confirmed so non-image payloads
 * never allocate Strings on the heap.
 */
internal fun readCommandAttachmentsAndImages(
    r: FastJsonReader,
    existingLabels: ArrayList<String>?,
    existingImages: ArrayList<MessageImageData>?,
): Pair<ArrayList<String>?, ArrayList<MessageImageData>?> {
    var labels = existingLabels
    var images = existingImages
    if (r.beginArray()) {
        while (r.nextArrayElement()) {
            if (!r.beginObject()) {
                r.skipValue()
                continue
            }
            var name: String? = null
            var mediaType = ""
            var encoding = ""
            var dataSlice = FastJsonReader.EMPTY_SLICE
            while (r.nextObjectKey()) {
                when {
                    r.keyEquals("name") -> name = r.readNullableNonBlankString()?.trim()?.takeIf { it.isNotEmpty() }
                    r.keyEquals("media_type") -> mediaType = r.readStringOrEmpty().trim()
                    r.keyEquals("encoding") -> encoding = r.readStringOrEmpty().trim()
                    r.keyEquals("data") -> dataSlice = r.captureValueSlice()
                    else -> r.skipValue()
                }
            }
            val candidateImg =
                encoding == "base64" &&
                    isValidMessageImageMediaType(mediaType) &&
                    (images?.size ?: 0) < MAX_MESSAGE_IMAGES &&
                    dataSlice != FastJsonReader.EMPTY_SLICE &&
                    r.sliceLength(dataSlice) <= MAX_CLIENT_IMAGE_B64_CHARS + 16
            val decodedData = if (candidateImg) r.decodeStringSlice(dataSlice).trim() else ""
            if (candidateImg && isValidBase64ImageData(decodedData)) {
                if (images == null) images = ArrayList(2)
                images.add(MessageImageData(mediaType = mediaType.lowercase(), data = decodedData, name = name))
            } else if (name != null) {
                if (labels == null) labels = ArrayList(2)
                labels.add("[附件: $name]")
            }
        }
    } else {
        r.skipValue()
    }
    return labels to images
}

internal fun extractCommandPromptTextAndImagesJson(commandObj: JSONObject?): Pair<String, List<MessageImageData>> {
    if (commandObj == null) return "" to emptyList()
    val payloadObj =
        if (commandObj.optStringOrEmpty("action") == "connect") {
            commandObj.optJSONObject("initial_prompt") ?: return "" to emptyList()
        } else {
            commandObj
        }
    val base = payloadObj.optNullableString("text").orEmpty()
    val atts = payloadObj.optJSONArray("attachments")?.objects().orEmpty()
    if (atts.isEmpty()) return base to emptyList()
    var images: ArrayList<MessageImageData>? = null
    var labels: ArrayList<String>? = null
    for (att in atts) {
        val name = att.optNullableString("name")?.trim()?.takeIf { it.isNotEmpty() }
        val mime = att.optStringOrEmpty("media_type").trim()
        val encoding = att.optStringOrEmpty("encoding").trim()
        val data = att.optStringOrEmpty("data").trim()
        val isImg =
            encoding == "base64" &&
                isValidMessageImageMediaType(mime) &&
                isValidBase64ImageData(data) &&
                (images?.size ?: 0) < MAX_MESSAGE_IMAGES
        if (isImg) {
            if (images == null) images = ArrayList(2)
            images.add(MessageImageData(mediaType = mime.lowercase(), data = data, name = name))
        } else if (name != null) {
            if (labels == null) labels = ArrayList(2)
            labels.add("[附件: $name]")
        }
    }
    val text =
        if (labels.isNullOrEmpty()) base
        else {
            val suffix = labels.joinToString(" ")
            if (base.isNotBlank()) "$base\n$suffix" else suffix
        }
    return text to (images ?: emptyList())
}

internal fun imageListFingerprint(images: List<MessageImageData>): String {
    if (images.isEmpty()) return ""
    return buildString {
        for (i in images.indices) {
            if (i > 0) append('|')
            val img = images[i]
            val d = img.data
            val len = d.length
            val head = if (len <= 16) d else d.substring(0, 16)
            val mid = if (len > 48) d.substring(len / 2, (len / 2) + 12) else ""
            val tail = if (len > 16) d.substring(len - 12) else ""
            append(img.mediaType).append(':').append(len).append(':').append(head).append(':').append(mid).append(':').append(tail)
        }
    }
}

internal fun userMessageMatchKey(text: String, images: List<MessageImageData>): String {
    val trimmed = text.trim()
    val imgKey = imageListFingerprint(images)
    if (trimmed.isEmpty() && imgKey.isEmpty()) return ""
    return if (imgKey.isNotEmpty()) "$trimmed\u0000img:$imgKey" else trimmed
}

internal fun stripRedundantDehydratedImageLabels(
    text: String,
    images: List<MessageImageData>,
): String {
    if (text.isEmpty() || images.isEmpty()) return text
    val imgNames = images.mapNotNull { it.name?.trim()?.takeIf(String::isNotEmpty) }.toSet()
    if (imgNames.isEmpty()) return text
    val out = ArrayList<String>()
    for (line in text.split('\n')) {
        var cleaned = line
        for (name in imgNames) {
            val token = "[附件: $name]"
            if (cleaned.contains(token)) cleaned = cleaned.replace(token, " ").trim()
        }
        if (cleaned.startsWith("请查看附件：")) {
            val rest =
                cleaned.removePrefix("请查看附件：")
                    .split('、')
                    .map(String::trim)
                    .filter { it.isNotEmpty() && it !in imgNames }
            cleaned = if (rest.isNotEmpty()) "请查看附件：${rest.joinToString("、")}" else ""
        }
        if (cleaned.isNotEmpty()) out.add(cleaned)
    }
    return out.joinToString("\n").trim()
}
