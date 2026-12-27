package com.agentplatform.mobile.data

import java.io.ByteArrayOutputStream
import java.io.IOException
import java.io.InputStream
import java.nio.charset.StandardCharsets
import org.json.JSONObject

/** Exception thrown when a wire JSON payload is syntactically invalid. */
internal class FastJsonException(message: String) : IOException(message)

/** Exposes backing `buf` without an extra `toByteArray()` full-buffer copy. */
internal class DirectByteArrayOutputStream(initialCapacity: Int = 8192) :
    ByteArrayOutputStream(initialCapacity) {
    fun rawBuffer(): ByteArray = buf
}

/**
 * Reads an [InputStream] into one raw byte buffer capped at [maxBytes]
 * without extra copies or upfront UTF-16 `String` decoding.
 */
internal fun readCappedBytes(
    stream: InputStream?,
    maxBytes: Int,
    contentLengthHint: Int = -1,
): DirectByteArrayOutputStream {
    val initialCap =
        if (contentLengthHint in 1..maxBytes) contentLengthHint.coerceAtMost(2 * 1024 * 1024)
        else 16 * 1024
    val out = DirectByteArrayOutputStream(initialCap)
    if (stream == null) return out
    stream.use { input ->
        val chunk = ByteArray(32 * 1024)
        var total = 0
        while (true) {
            val n = input.read(chunk)
            if (n < 0) break
            total += n
            if (total > maxBytes) throw GatewayException(413, "response_too_large")
            out.write(chunk, 0, n)
        }
    }
    return out
}

/**
 * Zero-DOM UTF-8 byte-array JSON scanner & typed reader.
 *
 * - Zero `org.json.JSONObject` / `HashMap` / `ArrayList` intermediate trees.
 * - Zero-allocation ASCII field key matching (`keyEquals`).
 * - Lookup-table single-pass `skipValue()` for unused subtrees.
 * - Direct `ISO_8859_1` copy for pure 7-bit ASCII strings and single-pass inline
 *   UTF-8 + escape decoding into a reusable `CharArray` for escaped/CJK strings.
 */
internal class FastJsonReader(
    val buf: ByteArray,
    startOffset: Int = 0,
    val end: Int = buf.size,
) {
    var pos: Int = startOffset
    var keyStart: Int = 0
        private set
    var keyEnd: Int = 0
        private set
    var keyHasEscape: Boolean = false
        private set

    private var charScratch: CharArray? = null

    fun keyLength(): Int = keyEnd - keyStart

    fun skipWhitespace() {
        val b = buf
        var p = pos
        val e = end
        while (p < e) {
            val c = b[p].toInt()
            if (c > ' '.code || (c != ' '.code && c != '\n'.code && c != '\r'.code && c != '\t'.code)) break
            p++
        }
        pos = p
    }

    fun peek(): Int {
        skipWhitespace()
        return if (pos < end) buf[pos].toInt() and 0xff else -1
    }

    fun beginObject(): Boolean {
        skipWhitespace()
        if (pos >= end || buf[pos].toInt() != '{'.code) return false
        pos++
        return true
    }

    fun beginArray(): Boolean {
        skipWhitespace()
        if (pos >= end || buf[pos].toInt() != '['.code) return false
        pos++
        return true
    }

    fun nextObjectKey(): Boolean {
        val b = buf
        val e = end
        var p = pos
        while (p < e) {
            val c = b[p].toInt()
            if (c > ' '.code || (c != ' '.code && c != '\n'.code && c != '\r'.code && c != '\t'.code)) break
            p++
        }
        if (p >= e) throw FastJsonException("Unexpected EOF inside object")
        val first = b[p].toInt()
        if (first == '}'.code) {
            pos = p + 1
            return false
        }
        if (first == ','.code) {
            p++
            while (p < e) {
                val c = b[p].toInt()
                if (c > ' '.code || (c != ' '.code && c != '\n'.code && c != '\r'.code && c != '\t'.code)) break
                p++
            }
            if (p >= e) throw FastJsonException("Unexpected EOF after ','")
        }
        if (b[p].toInt() != '"'.code) throw FastJsonException("Expected key '\"' at $p")
        p++
        val ks = p
        var esc = false
        while (p < e) {
            val c = b[p].toInt()
            if (c == '"'.code) break
            if (c == '\\'.code) {
                esc = true
                p += 2
                continue
            }
            p++
        }
        if (p >= e) throw FastJsonException("Unterminated key string at $ks")
        keyStart = ks
        keyEnd = p
        keyHasEscape = esc
        p++
        while (p < e) {
            val c = b[p].toInt()
            if (c > ' '.code || (c != ' '.code && c != '\n'.code && c != '\r'.code && c != '\t'.code)) break
            p++
        }
        if (p >= e || b[p].toInt() != ':'.code) throw FastJsonException("Expected ':' after key at $p")
        pos = p + 1
        return true
    }

    fun keyEquals(expected: String): Boolean {
        if (keyHasEscape) return readCurrentKeyString() == expected
        val len = expected.length
        val ks = keyStart
        if (keyEnd - ks != len) return false
        val b = buf
        for (i in 0 until len) {
            if ((b[ks + i].toInt() and 0xff) != expected[i].code) return false
        }
        return true
    }

    fun readCurrentKeyString(): String =
        if (!keyHasEscape) decodeUnescapedSlice(keyStart, keyEnd)
        else decodeEscapedString(keyStart, keyEnd)

    fun nextArrayElement(): Boolean {
        val b = buf
        val e = end
        var p = pos
        while (p < e) {
            val c = b[p].toInt()
            if (c > ' '.code || (c != ' '.code && c != '\n'.code && c != '\r'.code && c != '\t'.code)) break
            p++
        }
        if (p >= e) throw FastJsonException("Unexpected EOF inside array")
        val first = b[p].toInt()
        if (first == ']'.code) {
            pos = p + 1
            return false
        }
        if (first == ','.code) {
            p++
            while (p < e) {
                val c = b[p].toInt()
                if (c > ' '.code || (c != ' '.code && c != '\n'.code && c != '\r'.code && c != '\t'.code)) break
                p++
            }
            if (p >= e) throw FastJsonException("Unexpected EOF after ',' in array")
        }
        pos = p
        return true
    }

    fun readNull(): Boolean {
        skipWhitespace()
        val p = pos
        if (p + 4 <= end &&
            buf[p] == 'n'.code.toByte() &&
            buf[p + 1] == 'u'.code.toByte() &&
            buf[p + 2] == 'l'.code.toByte() &&
            buf[p + 3] == 'l'.code.toByte()
        ) {
            pos = p + 4
            return true
        }
        return false
    }

    fun readStringOrNull(): String? {
        skipWhitespace()
        val p = pos
        if (p >= end) throw FastJsonException("Unexpected EOF reading string")
        val c = buf[p].toInt()
        if (c == '"'.code) return readQuotedString(null)
        if (c == 'n'.code && readNull()) return null
        val slice = captureValueSlice()
        return decodeUnescapedSlice(sliceStart(slice), sliceEnd(slice))
    }

    /** Reuses [cached] without allocation if the unescaped ASCII bytes match. */
    fun readStringCached(cached: String?): String {
        skipWhitespace()
        val p = pos
        if (p >= end) throw FastJsonException("Unexpected EOF reading string")
        val c = buf[p].toInt()
        if (c == '"'.code) return readQuotedString(cached)
        if (c == 'n'.code && readNull()) return ""
        val slice = captureValueSlice()
        return decodeUnescapedSlice(sliceStart(slice), sliceEnd(slice))
    }

    fun readStringOrEmpty(): String = readStringOrNull() ?: ""

    fun readNullableNonBlankString(): String? = readStringOrNull()?.takeIf { it.isNotBlank() }

    private fun readQuotedString(cached: String?): String {
        val b = buf
        val e = end
        var p = pos + 1
        val start = p
        var hasEsc = false
        var nonAscii = 0
        while (p < e) {
            val c = b[p].toInt()
            if (c == '"'.code) break
            if (c == '\\'.code) {
                hasEsc = true
                p += 2
                continue
            }
            nonAscii = nonAscii or c
            p++
        }
        if (p >= e) throw FastJsonException("Unterminated string at $start")
        pos = p + 1
        val len = p - start
        if (len == 0) return ""
        if (!hasEsc) {
            if (nonAscii >= 0) {
                if (cached != null && cached.length == len && matchesAscii(b, start, cached)) {
                    return cached
                }
                return String(b, start, len, StandardCharsets.ISO_8859_1)
            }
            return decodeUtf8Direct(start, p)
        }
        return decodeEscapedString(start, p)
    }

    private fun decodeUnescapedSlice(start: Int, stop: Int): String {
        val len = stop - start
        if (len <= 0) return ""
        val b = buf
        var nonAscii = 0
        for (i in start until stop) nonAscii = nonAscii or b[i].toInt()
        return if (nonAscii >= 0) String(b, start, len, StandardCharsets.ISO_8859_1)
        else decodeUtf8Direct(start, stop)
    }

    private fun matchesAscii(b: ByteArray, start: Int, expected: String): Boolean {
        for (i in 0 until expected.length) {
            val byteVal = b[start + i].toInt()
            if (byteVal < 0 || byteVal != expected[i].code) return false
        }
        return true
    }

    private fun ensureScratch(minCap: Int): CharArray {
        val existing = charScratch
        if (existing != null && existing.size >= minCap) return existing
        val next = CharArray(maxOf(minCap, if (existing != null) existing.size * 2 else 512))
        charScratch = next
        return next
    }

    private fun decodeUtf8Direct(start: Int, stop: Int): String {
        val b = buf
        var out = ensureScratch(stop - start)
        var outPos = 0
        var p = start
        while (p < stop) {
            val b0 = b[p++].toInt()
            if (b0 >= 0) {
                out[outPos++] = b0.toChar()
            } else if ((b0 and 0xE0) == 0xC0 && p < stop) {
                val b1 = b[p++].toInt()
                out[outPos++] = (((b0 and 0x1F) shl 6) or (b1 and 0x3F)).toChar()
            } else if ((b0 and 0xF0) == 0xE0 && p + 1 < stop) {
                val b1 = b[p++].toInt()
                val b2 = b[p++].toInt()
                out[outPos++] = (((b0 and 0x0F) shl 12) or ((b1 and 0x3F) shl 6) or (b2 and 0x3F)).toChar()
            } else if ((b0 and 0xF8) == 0xF0 && p + 2 < stop) {
                val b1 = b[p++].toInt()
                val b2 = b[p++].toInt()
                val b3 = b[p++].toInt()
                val cp = ((b0 and 0x07) shl 18) or ((b1 and 0x3F) shl 12) or ((b2 and 0x3F) shl 6) or (b3 and 0x3F)
                val u = cp - 0x10000
                if (outPos + 2 > out.size) {
                    out = out.copyOf(out.size * 2)
                    charScratch = out
                }
                out[outPos++] = (0xD800 + (u ushr 10)).toChar()
                out[outPos++] = (0xDC00 + (u and 0x3FF)).toChar()
            } else {
                out[outPos++] = '\uFFFD'
            }
        }
        val res = String(out, 0, outPos)
        if (out.size > 65536) charScratch = null
        return res
    }

    private fun decodeEscapedString(start: Int, stop: Int): String {
        val b = buf
        var out = ensureScratch(stop - start)
        var outPos = 0
        var p = start
        while (p < stop) {
            val b0 = b[p++].toInt()
            if (b0 >= 0) {
                if (b0 != '\\'.code) {
                    out[outPos++] = b0.toChar()
                } else {
                    if (p >= stop) throw FastJsonException("Dangling backslash at $p")
                    val esc = b[p++].toInt()
                    out[outPos++] =
                        when (esc) {
                            '"'.code -> '"'
                            '\\'.code -> '\\'
                            '/'.code -> '/'
                            'b'.code -> '\b'
                            'f'.code -> '\u000C'
                            'n'.code -> '\n'
                            'r'.code -> '\r'
                            't'.code -> '\t'
                            'u'.code -> {
                                if (p + 4 > stop) throw FastJsonException("Invalid unicode escape at $p")
                                val cu =
                                    (hexDigit(b[p]) shl 12) or
                                        (hexDigit(b[p + 1]) shl 8) or
                                        (hexDigit(b[p + 2]) shl 4) or
                                        hexDigit(b[p + 3])
                                p += 4
                                cu.toChar()
                            }
                            else -> esc.toChar()
                        }
                }
            } else if ((b0 and 0xE0) == 0xC0 && p < stop) {
                val b1 = b[p++].toInt()
                out[outPos++] = (((b0 and 0x1F) shl 6) or (b1 and 0x3F)).toChar()
            } else if ((b0 and 0xF0) == 0xE0 && p + 1 < stop) {
                val b1 = b[p++].toInt()
                val b2 = b[p++].toInt()
                out[outPos++] = (((b0 and 0x0F) shl 12) or ((b1 and 0x3F) shl 6) or (b2 and 0x3F)).toChar()
            } else if ((b0 and 0xF8) == 0xF0 && p + 2 < stop) {
                val b1 = b[p++].toInt()
                val b2 = b[p++].toInt()
                val b3 = b[p++].toInt()
                val cp = ((b0 and 0x07) shl 18) or ((b1 and 0x3F) shl 12) or ((b2 and 0x3F) shl 6) or (b3 and 0x3F)
                val u = cp - 0x10000
                if (outPos + 2 > out.size) {
                    out = out.copyOf(out.size * 2)
                    charScratch = out
                }
                out[outPos++] = (0xD800 + (u ushr 10)).toChar()
                out[outPos++] = (0xDC00 + (u and 0x3FF)).toChar()
            } else {
                out[outPos++] = '\uFFFD'
            }
        }
        val res = String(out, 0, outPos)
        if (out.size > 65536) charScratch = null
        return res
    }

    fun readLongOrNull(): Long? {
        skipWhitespace()
        val p0 = pos
        if (p0 >= end) return null
        val first = buf[p0].toInt()
        if (first == 'n'.code && readNull()) return null
        if (first == '"'.code) {
            val s = readQuotedString(null)
            return s.toLongOrNull() ?: s.toDoubleOrNull()?.toLong()
        }
        var p = p0
        var neg = false
        if (first == '-'.code) {
            neg = true
            p++
        }
        if (p >= end) {
            skipValue()
            return null
        }
        var acc = 0L
        var digits = 0
        val b = buf
        val e = end
        while (p < e) {
            val d = b[p].toInt() - '0'.code
            if (d in 0..9) {
                acc = acc * 10L + d
                digits++
                p++
            } else break
        }
        if (digits == 0) {
            skipValue()
            return null
        }
        if (p < e) {
            val ch = b[p].toInt()
            if (ch == '.'.code || ch == 'e'.code || ch == 'E'.code) {
                while (p < e) {
                    val c = b[p].toInt()
                    if (c <= ' '.code || c == ','.code || c == '}'.code || c == ']'.code) break
                    p++
                }
                val numStr = String(b, p0, p - p0, StandardCharsets.ISO_8859_1)
                pos = p
                return numStr.toDoubleOrNull()?.toLong()
            }
        }
        pos = p
        return if (neg) -acc else acc
    }

    fun readLong(default: Long = 0L): Long = readLongOrNull() ?: default

    fun readNullableBoolean(): Boolean? {
        skipWhitespace()
        val p = pos
        if (p >= end) return null
        val c = buf[p].toInt()
        if (c == 't'.code && p + 4 <= end &&
            buf[p + 1] == 'r'.code.toByte() &&
            buf[p + 2] == 'u'.code.toByte() &&
            buf[p + 3] == 'e'.code.toByte()
        ) {
            pos = p + 4
            return true
        }
        if (c == 'f'.code && p + 5 <= end &&
            buf[p + 1] == 'a'.code.toByte() &&
            buf[p + 2] == 'l'.code.toByte() &&
            buf[p + 3] == 's'.code.toByte() &&
            buf[p + 4] == 'e'.code.toByte()
        ) {
            pos = p + 5
            return false
        }
        if (c == 'n'.code && readNull()) return null
        skipValue()
        return null
    }

    fun readBoolean(default: Boolean = false): Boolean {
        skipWhitespace()
        val p = pos
        if (p >= end) return default
        val c = buf[p].toInt()
        if (c == 't'.code && p + 4 <= end &&
            buf[p + 1] == 'r'.code.toByte() &&
            buf[p + 2] == 'u'.code.toByte() &&
            buf[p + 3] == 'e'.code.toByte()
        ) {
            pos = p + 4
            return true
        }
        if (c == 'f'.code && p + 5 <= end &&
            buf[p + 1] == 'a'.code.toByte() &&
            buf[p + 2] == 'l'.code.toByte() &&
            buf[p + 3] == 's'.code.toByte() &&
            buf[p + 4] == 'e'.code.toByte()
        ) {
            pos = p + 5
            return false
        }
        if (c == 'n'.code && readNull()) return default
        if (c == '"'.code) {
            val s = readQuotedString(null)
            return when {
                s.equals("true", ignoreCase = true) -> true
                s.equals("false", ignoreCase = true) -> false
                else -> default
            }
        }
        skipValue()
        return default
    }

    fun skipValue() {
        val b = buf
        val e = end
        var p = pos
        while (p < e) {
            val c = b[p].toInt()
            if (c > ' '.code || (c != ' '.code && c != '\n'.code && c != '\r'.code && c != '\t'.code)) break
            p++
        }
        if (p >= e) throw FastJsonException("Unexpected EOF in skipValue")
        when (b[p].toInt()) {
            '"'.code -> {
                p++
                while (p < e) {
                    val c = b[p++].toInt()
                    if (c == '"'.code) {
                        pos = p
                        return
                    }
                    if (c == '\\'.code) p++
                }
                throw FastJsonException("Unterminated string in skipValue")
            }
            '{'.code, '['.code -> {
                val clsTable = SKIP_CLASS
                var depth = 1
                p++
                while (p < e && depth > 0) {
                    val cls = clsTable[b[p++].toInt() and 0xff].toInt()
                    if (cls == 0) continue
                    if (cls == 1) {
                        while (p < e) {
                            val sc = b[p++].toInt()
                            if (sc == '"'.code) break
                            if (sc == '\\'.code) p++
                        }
                    } else if (cls == 2) {
                        depth++
                    } else {
                        depth--
                    }
                }
                if (depth != 0) throw FastJsonException("Unterminated container in skipValue")
                pos = p
            }
            else -> {
                while (p < e) {
                    val c = b[p].toInt()
                    if (c <= ' '.code || c == ','.code || c == '}'.code || c == ']'.code) break
                    p++
                }
                pos = p
            }
        }
    }

    fun captureValueSlice(): Long {
        skipWhitespace()
        val s = pos
        skipValue()
        return packSlice(s, pos)
    }

    /** Returns `[start, end)` if current value is a non-empty array, else [EMPTY_SLICE]. */
    fun captureNonEmptyArraySlice(): Long {
        skipWhitespace()
        val start = pos
        if (start >= end || buf[start].toInt() != '['.code) {
            skipValue()
            return EMPTY_SLICE
        }
        var p = start + 1
        while (p < end) {
            val c = buf[p].toInt()
            if (c > ' '.code || (c != ' '.code && c != '\n'.code && c != '\r'.code && c != '\t'.code)) break
            p++
        }
        val nonEmpty = p < end && buf[p].toInt() != ']'.code
        skipValue()
        return if (nonEmpty) packSlice(start, pos) else EMPTY_SLICE
    }

    fun readStringList(): List<String> {
        if (!beginArray()) {
            skipValue()
            return emptyList()
        }
        val result = ArrayList<String>()
        while (nextArrayElement()) {
            val v = readStringOrNull()
            if (!v.isNullOrEmpty()) result.add(v)
        }
        return result
    }

    fun readStringMap(): Map<String, String> {
        if (!beginObject()) {
            skipValue()
            return emptyMap()
        }
        val result = LinkedHashMap<String, String>()
        while (nextObjectKey()) {
            val k = readCurrentKeyString()
            val v = readStringOrNull()?.trim().orEmpty()
            if (k.isNotBlank() && v.isNotEmpty()) result[k] = v
        }
        return result
    }

    fun sliceToJsonObject(slice: Long): JSONObject? {
        if (slice == EMPTY_SLICE) return null
        val s = sliceStart(slice)
        val e = sliceEnd(slice)
        if (e <= s || buf[s].toInt() != '{'.code) return null
        return JSONObject(String(buf, s, e - s, StandardCharsets.UTF_8))
    }

    fun sliceLength(slice: Long): Int =
        if (slice == EMPTY_SLICE) 0 else (sliceEnd(slice) - sliceStart(slice)).coerceAtLeast(0)

    fun decodeStringSlice(slice: Long): String {
        if (slice == EMPTY_SLICE) return ""
        val s = sliceStart(slice)
        val e = sliceEnd(slice)
        if (e <= s) return ""
        return FastJsonReader(buf, s, e).readStringOrEmpty()
    }

    companion object {
        const val EMPTY_SLICE: Long = -1L

        private val SKIP_CLASS = ByteArray(256).apply {
            this['"'.code] = 1
            this['{'.code] = 2
            this['['.code] = 2
            this['}'.code] = 3
            this[']'.code] = 3
        }

        fun packSlice(start: Int, end: Int): Long =
            (start.toLong() shl 32) or (end.toLong() and 0xffffffffL)

        fun sliceStart(slice: Long): Int = (slice ushr 32).toInt()

        fun sliceEnd(slice: Long): Int = slice.toInt()

        fun hashSlicePair(buf: ByteArray, start: Int, end: Int): Pair<Long, Long> {
            var h1 = -3750763034362895579L
            var h2 = 0x9e3779b97f4a7c15uL.toLong()
            for (i in start until end) {
                val v = buf[i].toLong() and 0xffL
                h1 = (h1 xor v) * 1099511628211L
                h2 = (h2 * 31L) xor (v + 0x517cc1b727220a95L)
            }
            return h1 to h2
        }

        private fun hexDigit(b: Byte): Int {
            val c = b.toInt()
            return when {
                c in '0'.code..'9'.code -> c - '0'.code
                c in 'a'.code..'f'.code -> c - 'a'.code + 10
                c in 'A'.code..'F'.code -> c - 'A'.code + 10
                else -> throw FastJsonException("Invalid hex digit '${c.toChar()}'")
            }
        }
    }
}
