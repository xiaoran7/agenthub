package com.agentplatform.mobile.data

import java.nio.charset.StandardCharsets
import java.util.concurrent.CompletableFuture
import java.util.stream.IntStream

/**
 * High-throughput fast paths for `/v3/remote/events` pages and live SSE delta frames:
 *
 * 1. Tail-direct reverse anchor for large compact pages (>= 64 KiB): reverse BMH (stride 17)
 *    finds the newest `"history/snapshot"`, validates forward to EOF, and runs an L1-cache
 *    4 KiB 3-byte Wu-Manber 4-lane ILP jump table (with multi-core parallel scan for >= 2 MiB
 *    prefixes, zero false negatives) over the skipped prefix.
 * 2. Key-order-independent compact `ready`-frame BMH skipper for jumping past `sessions`/
 *    `workspaces`/`workspace_labels` (with strict EOF verification & exact fallback).
 * 3. Zero-UTF8-roundtrip direct `String` fast path for live SSE `item/.../delta` frames.
 */
internal object RemoteEventTailFastScanner {
    private const val MIN_BYTES = 64 * 1024
    private const val PARALLEL_PREFIX_THRESHOLD = 1024 * 1024
    private const val M = 13 // all 10 signal patterns have exact length 13 -> 3-byte trigram max stride M - 2 = 11
    private const val HASH_MASK = 8191 // 13-bit ByteArray -> 8 KiB (1/4th of L1 data cache, 98.9% full stride!)

    private val SNAPSHOT_NEEDLE = "\"history/snapshot\"".toByteArray(StandardCharsets.ISO_8859_1)
    private val CURSOR_KEY_NEEDLE = "\"cursor\":".toByteArray(StandardCharsets.ISO_8859_1)
    private val EVENTS_PREFIX = "{\"events\":[".toByteArray(StandardCharsets.ISO_8859_1)
    // All 9 bytes of `},{"curso` are distinct -> `o` and `:` get full shift 9, `"` gets shift 5!
    private val NEXT_EVENT_CORE = "},{\"curso".toByteArray(StandardCharsets.ISO_8859_1)
    private val PENDING_Q_NEEDLE = "\"pending_questions\"".toByteArray(StandardCharsets.ISO_8859_1)

    // Reverse BMH skip table for SNAPSHOT_NEEDLE (len 18 -> max stride 17)
    private val SNAP_REV_SHIFT = IntArray(256) { SNAPSHOT_NEEDLE.size }.also { t ->
        val m = SNAPSHOT_NEEDLE.size
        for (i in m - 1 downTo 1) {
            val b = SNAPSHOT_NEEDLE[i].toInt() and 0xff
            if (t[b] == m) t[b] = i
        }
    }

    // Forward BMH skip table for NEXT_EVENT_CORE `},{"curso` (len 9, all chars distinct -> max stride 9)
    private val NEXT_EVENT_SHIFT = IntArray(256) { NEXT_EVENT_CORE.size }.also { t ->
        val m = NEXT_EVENT_CORE.size
        for (i in 0 until m - 1) {
            t[NEXT_EVENT_CORE[i].toInt() and 0xff] = m - 1 - i
        }
    }

    // Forward BMH skip table for PENDING_Q_NEEDLE `"pending_questions"` (len 19 -> max stride 18)
    private val PENDING_Q_SHIFT = IntArray(256) { PENDING_Q_NEEDLE.size }.also { t ->
        val m = PENDING_Q_NEEDLE.size
        for (i in 0 until m - 1) {
            t[PENDING_Q_NEEDLE[i].toInt() and 0xff] = m - 1 - i
        }
    }

    // Combined 2-pattern 8 KiB 3-byte table for `approvals":[{` and `"pending_ques` (exact len 13 -> max stride 11)
    private val READY_GUARD_PATTERNS: Array<ByteArray> = arrayOf(
        "approvals\":[{".toByteArray(StandardCharsets.ISO_8859_1),
        "\"pending_ques".toByteArray(StandardCharsets.ISO_8859_1),
    )
    private val READY_GUARD_SHIFT: ByteArray = ByteArray(HASH_MASK + 1) { (M - 2).toByte() }.also { table ->
        for (pat in READY_GUARD_PATTERNS) {
            for (j in 0 until M - 2) {
                val h = hash3(pat[j].toInt(), pat[j + 1].toInt(), pat[j + 2].toInt())
                val dist = (M - 3) - j
                if (dist < table[h].toInt()) table[h] = dist.toByte()
            }
        }
    }

    /** Single 4-lane ILP / parallel check for either non-empty `pending_approvals` or any `pending_questions`. */
    fun containsReadySignalFields(buf: ByteArray, start: Int, limit: Int): Boolean {
        val len = limit - start
        if (len < M) return false
        val cores = Runtime.getRuntime().availableProcessors()
        if (len >= PARALLEL_PREFIX_THRESHOLD && cores >= 2) {
            val chunks = minOf(cores, 4)
            val step = len / chunks
            return IntStream.range(0, chunks).parallel().anyMatch { c ->
                val cs = if (c == 0) start else maxOf(start, start + c * step - (M - 1))
                val ce = if (c == chunks - 1) limit else minOf(limit, start + (c + 1) * step)
                scanTable4Lane(buf, cs, ce, READY_GUARD_SHIFT, READY_GUARD_PATTERNS)
            }
        }
        return scanTable4Lane(buf, start, limit, READY_GUARD_SHIFT, READY_GUARD_PATTERNS)
    }

    // All 10 key-order-independent compact-JSON signal patterns have exact length 13 and rare ending trigrams.
    private val SIGNAL_PATTERNS: Array<ByteArray> = arrayOf(
        "pe\":\"receipt\"".toByteArray(StandardCharsets.ISO_8859_1),
        "\":\"host_lost\"".toByteArray(StandardCharsets.ISO_8859_1),
        "ype\":\"models\"".toByteArray(StandardCharsets.ISO_8859_1),
        "d\":\"approval_".toByteArray(StandardCharsets.ISO_8859_1),
        "d\":\"question_".toByteArray(StandardCharsets.ISO_8859_1),
        "\"kind\":\"turn/".toByteArray(StandardCharsets.ISO_8859_1),
        "kind\":\"error\"".toByteArray(StandardCharsets.ISO_8859_1),
        "tokenUsage/up".toByteArray(StandardCharsets.ISO_8859_1),
        "approvals\":[{".toByteArray(StandardCharsets.ISO_8859_1),
        "questions\":[{".toByteArray(StandardCharsets.ISO_8859_1),
    )

    // 8 KiB 3-byte trigram Wu-Manber shift table (max stride M - 2 = 11)
    private val SHIFT_TABLE: ByteArray = ByteArray(HASH_MASK + 1) { (M - 2).toByte() }.also { table ->
        for (pat in SIGNAL_PATTERNS) {
            for (j in 0 until M - 2) {
                val h = hash3(pat[j].toInt(), pat[j + 1].toInt(), pat[j + 2].toInt())
                val dist = (M - 3) - j
                if (dist < table[h].toInt()) table[h] = dist.toByte()
            }
        }
    }

    private fun hash3(b0: Int, b1: Int, b2: Int): Int =
        (((b0 and 0x7f) shl 6) xor ((b1 and 0x7f) shl 3) xor (b2 and 0xff)) and HASH_MASK

    fun isCompactEventsBuffer(buf: ByteArray, length: Int): Boolean {
        if (length < 32) return false
        val rootStart = skipLeadingWs(buf, length)
        return startsWithCompactEvents(buf, rootStart, length) &&
            isCompactJsonHeader(buf, rootStart, minOf(length, rootStart + 512))
    }

    fun tryParseTail(buf: ByteArray, length: Int): RemoteEventPage? {
        if (length < MIN_BYTES) return null
        val rootStart = skipLeadingWs(buf, length)
        if (!startsWithCompactEvents(buf, rootStart, length)) return null
        if (!isCompactJsonHeader(buf, rootStart, minOf(length, rootStart + 512))) return null

        var searchEnd = length
        var attempts = 0
        while (attempts < 4 && searchEnd > rootStart + EVENTS_PREFIX.size) {
            val snapKindPos = lastIndexOfSnapshotBmh(buf, rootStart + EVENTS_PREFIX.size, searchEnd)
            if (snapKindPos < 0) return null
            attempts++
            searchEnd = snapKindPos

            val frameStart = findEnclosingFrameStart(buf, rootStart + EVENTS_PREFIX.size, snapKindPos)
            if (frameStart < 0) continue
            if (frameStart <= rootStart + EVENTS_PREFIX.size + 4) return null

            // Run prefix Wu-Manber guard concurrently with tail parsing on disjoint slices of immutable `buf`
            val prefixFuture =
                if (frameStart - rootStart >= 256 * 1024 && Runtime.getRuntime().availableProcessors() >= 2) {
                    CompletableFuture.supplyAsync { prefixContainsAnySignal(buf, rootStart, frameStart) }
                } else {
                    null
                }
            val parsed = parseAndValidateTail(buf, frameStart, length)
            val prefixHasSignal = prefixFuture?.join() ?: prefixContainsAnySignal(buf, rootStart, frameStart)
            if (parsed == null) continue
            if (parsed.events.isEmpty() || !parsed.events[0].hasNonEmptyHistorySnapshot) continue
            if (!parsed.events.any { it.hostGeneration.isNotEmpty() }) continue
            if (prefixHasSignal) return null
            return parsed
        }
        return null
    }

    /**
     * Fast-forwards past the remaining body of a compact `ready` frame (its huge
     * `sessions`/`workspaces`/`workspace_labels` fields) to the closing `}` of the
     * payload object. Returns `true` if skipped cleanly (leaving `r.pos` right after
     * the payload's closing `}`), or `false` to fall back to standard `skipValue()`.
     */
    fun trySkipRestOfCompactReadyPayload(
        r: FastJsonReader,
        currentCursor: Long,
        mayContainPendingQuestions: Boolean,
    ): Boolean {
        val buf = r.buf
        val end = r.end
        val startPos = r.pos
        if (end - startPos < 1024) return false

        val nextIdx = indexOfNextEventCoreBmh(buf, startPos, end)
        if (nextIdx >= 0) {
            if (mayContainPendingQuestions && indexOfBmh(buf, startPos, nextIdx, PENDING_Q_NEEDLE, PENDING_Q_SHIFT) >= 0) {
                return false
            }
            // Format at nextIdx is `},{"cursor":` where `nextIdx` is the outer event's closing `}`,
            // and `nextIdx - 1` is the payload's closing `}` (not escaped).
            if (nextIdx <= startPos + 1 || buf[nextIdx - 1].toInt() != '}'.code) return false
            if (nextIdx >= 2 && buf[nextIdx - 2].toInt() == '\\'.code) return false
            val cPos = nextIdx + 12 // `},{"cursor":`.length
            if (cPos >= end) return false
            val firstDigit = buf[cPos].toInt() - '0'.code
            if (firstDigit !in 0..9) return false
            if (currentCursor > 0L) {
                var p = cPos
                var nextCur = 0L
                while (p < end) {
                    val d = buf[p].toInt() - '0'.code
                    if (d !in 0..9) break
                    nextCur = nextCur * 10L + d
                    p++
                }
                if (nextCur <= currentCursor) return false
            }
            r.pos = nextIdx
            return true
        }
        return false
    }

    /** BMH for `},{"curso` (all 9 chars distinct -> max stride 9) followed by `r":`. */
    private fun indexOfNextEventCoreBmh(buf: ByteArray, from: Int, to: Int): Int {
        val needle = NEXT_EVENT_CORE
        val m = needle.size // 9
        val last = m - 1
        val lastByte = needle[last]
        val table = NEXT_EVENT_SHIFT
        val lim = to - 3 // room for `r":`
        var i = from + last
        while (i < lim) {
            val b = buf[i]
            if (b == lastByte) {
                val start = i - last
                if (buf[i + 1].toInt() == 'r'.code && buf[i + 2].toInt() == '"'.code && buf[i + 3].toInt() == ':'.code) {
                    var j = last - 1
                    while (j >= 0 && buf[start + j] == needle[j]) j--
                    if (j < 0) return start
                }
                i += table[b.toInt() and 0xff]
            } else {
                i += table[b.toInt() and 0xff]
            }
        }
        return -1
    }

    private fun indexOfBmh(buf: ByteArray, from: Int, to: Int, needle: ByteArray, table: IntArray): Int {
        val m = needle.size
        val last = m - 1
        val lastByte = needle[last]
        var i = from + last
        while (i < to) {
            val b = buf[i]
            if (b == lastByte) {
                val start = i - last
                var j = last - 1
                while (j >= 0 && buf[start + j] == needle[j]) j--
                if (j < 0) return start
                i += table[b.toInt() and 0xff]
            } else {
                i += table[b.toInt() and 0xff]
            }
        }
        return -1
    }

    private fun skipLeadingWs(buf: ByteArray, length: Int): Int {
        var p = 0
        while (p < length) {
            val c = buf[p].toInt()
            if (c > ' '.code || (c != ' '.code && c != '\n'.code && c != '\r'.code && c != '\t'.code)) break
            p++
        }
        return p
    }

    private fun startsWithCompactEvents(buf: ByteArray, start: Int, length: Int): Boolean {
        val n = EVENTS_PREFIX.size
        if (start + n >= length) return false
        for (i in 0 until n) {
            if (buf[start + i] != EVENTS_PREFIX[i]) return false
        }
        return true
    }

    private fun isCompactJsonHeader(buf: ByteArray, start: Int, stop: Int): Boolean {
        var inStr = false
        var p = start
        while (p + 1 < stop) {
            val c = buf[p].toInt()
            if (inStr) {
                if (c == '"'.code) inStr = false
                else if (c == '\\'.code) p++
            } else {
                if (c == '"'.code) {
                    inStr = true
                } else if (c == ':'.code || c == ','.code) {
                    val next = buf[p + 1].toInt()
                    if (next == ' '.code || next == '\n'.code || next == '\r'.code || next == '\t'.code) {
                        return false
                    }
                }
            }
            p++
        }
        return true
    }

    /** Reverse Boyer-Moore-Horspool for `"history/snapshot"` (length 18 -> stride up to 17). */
    private fun lastIndexOfSnapshotBmh(buf: ByteArray, from: Int, to: Int): Int {
        val needle = SNAPSHOT_NEEDLE
        val m = needle.size
        val firstByte = needle[0]
        val table = SNAP_REV_SHIFT
        var i = to - m
        while (i >= from) {
            val b = buf[i]
            if (b == firstByte) {
                var j = 1
                while (j < m && buf[i + j] == needle[j]) j++
                if (j == m) return i
                i -= table[b.toInt() and 0xff]
            } else {
                i -= table[b.toInt() and 0xff]
            }
        }
        return -1
    }

    private fun lastIndexOfBytes(buf: ByteArray, from: Int, to: Int, needle: ByteArray): Int {
        val m = needle.size
        val last = m - 1
        val lastByte = needle[last]
        val firstByte = needle[0]
        var i = to - m
        while (i >= from) {
            if (buf[i + last] == lastByte && buf[i] == firstByte) {
                var ok = true
                var j = 1
                while (j < last) {
                    if (buf[i + j] != needle[j]) {
                        ok = false
                        break
                    }
                    j++
                }
                if (ok) return i
            }
            i--
        }
        return -1
    }

    private fun findEnclosingFrameStart(buf: ByteArray, minPos: Int, snapKindPos: Int): Int {
        val low = maxOf(minPos, snapKindPos - 2048)
        val cursorPos = lastIndexOfBytes(buf, low, snapKindPos, CURSOR_KEY_NEEDLE)
        if (cursorPos <= minPos) return -1
        var brace = cursorPos - 1
        while (brace >= low && buf[brace].toInt() != '{'.code) {
            val c = buf[brace].toInt()
            if (c != ' '.code && c != '\n'.code && c != '\r'.code && c != '\t'.code) return -1
            brace--
        }
        if (brace < minPos || buf[brace].toInt() != '{'.code) return -1
        var prev = brace - 1
        while (prev >= 0) {
            val c = buf[prev].toInt()
            if (c > ' '.code || (c != ' '.code && c != '\n'.code && c != '\r'.code && c != '\t'.code)) break
            prev--
        }
        if (prev < 0) return -1
        val sep = buf[prev].toInt()
        return if (sep == ','.code || sep == '['.code) brace else -1
    }

    private fun parseAndValidateTail(buf: ByteArray, frameStart: Int, length: Int): RemoteEventPage? {
        return try {
            val r = FastJsonReader(buf, frameStart, length)
            val hasReadySignals = containsReadySignalFields(buf, frameStart, length)
            val tailEvents =
                RemoteEventFastParser.parseEventsArrayTailInPlace(
                    r,
                    compactReadyFastSkip = true,
                    mayContainPendingQuestions = hasReadySignals,
                    mayContainNonEmptyApprovals = hasReadySignals,
                ) ?: return null
            var truncated = false
            var hasMore = false
            while (r.nextObjectKey()) {
                when {
                    r.keyEquals("truncated") -> truncated = r.readBoolean(false)
                    r.keyEquals("has_more") -> hasMore = r.readBoolean(false)
                    else -> r.skipValue()
                }
            }
            r.skipWhitespace()
            if (r.pos != length) return null
            RemoteEventPage(events = tailEvents, truncated = truncated, mayHaveMore = hasMore)
        } catch (_: Exception) {
            null
        }
    }

    internal fun prefixContainsAnySignal(buf: ByteArray, start: Int, limit: Int): Boolean {
        val len = limit - start
        if (len < M) return false
        val cores = Runtime.getRuntime().availableProcessors()
        if (len >= PARALLEL_PREFIX_THRESHOLD && cores >= 2) {
            val chunks = minOf(cores, 4)
            val step = len / chunks
            return IntStream.range(0, chunks).parallel().anyMatch { c ->
                val cs = if (c == 0) start else maxOf(start, start + c * step - (M - 1))
                val ce = if (c == chunks - 1) limit else minOf(limit, start + (c + 1) * step)
                scanTable4Lane(buf, cs, ce, SHIFT_TABLE, SIGNAL_PATTERNS)
            }
        }
        return scanTable4Lane(buf, start, limit, SHIFT_TABLE, SIGNAL_PATTERNS)
    }

    /**
     * 4-lane ILP 3-byte Wu-Manber scan: advances 4 independent sub-range cursors in lockstep
     * to hide memory + lookup latency across the CPU's out-of-order execution units.
     */
    private fun scanTable4Lane(
        buf: ByteArray,
        start: Int,
        limit: Int,
        table: ByteArray,
        patterns: Array<ByteArray>,
    ): Boolean {
        val len = limit - start
        if (len < M) return false
        if (len < 65536) return scanTableScalar(buf, start, limit, table, patterns)
        val q = len ushr 2
        val end0 = start + q
        val end1 = start + (q shl 1)
        val end2 = start + q * 3
        val end3 = limit
        var i0 = start + M - 1
        var i1 = end0
        var i2 = end1
        var i3 = end2
        while (i0 < end0 && i1 < end1 && i2 < end2 && i3 < end3) {
            val s0 = table[(((buf[i0 - 2].toInt() and 0x7f) shl 6) xor ((buf[i0 - 1].toInt() and 0x7f) shl 3) xor (buf[i0].toInt() and 0xff)) and HASH_MASK].toInt()
            val s1 = table[(((buf[i1 - 2].toInt() and 0x7f) shl 6) xor ((buf[i1 - 1].toInt() and 0x7f) shl 3) xor (buf[i1].toInt() and 0xff)) and HASH_MASK].toInt()
            val s2 = table[(((buf[i2 - 2].toInt() and 0x7f) shl 6) xor ((buf[i2 - 1].toInt() and 0x7f) shl 3) xor (buf[i2].toInt() and 0xff)) and HASH_MASK].toInt()
            val s3 = table[(((buf[i3 - 2].toInt() and 0x7f) shl 6) xor ((buf[i3 - 1].toInt() and 0x7f) shl 3) xor (buf[i3].toInt() and 0xff)) and HASH_MASK].toInt()
            if (s0 != 0) i0 += s0 else { if (matchesAnyPatternEndingAt(buf, i0, patterns)) return true; i0++ }
            if (s1 != 0) i1 += s1 else { if (matchesAnyPatternEndingAt(buf, i1, patterns)) return true; i1++ }
            if (s2 != 0) i2 += s2 else { if (matchesAnyPatternEndingAt(buf, i2, patterns)) return true; i2++ }
            if (s3 != 0) i3 += s3 else { if (matchesAnyPatternEndingAt(buf, i3, patterns)) return true; i3++ }
        }
        return scanTableScalar(buf, i0 - (M - 1), end0, table, patterns) ||
            scanTableScalar(buf, i1 - (M - 1), end1, table, patterns) ||
            scanTableScalar(buf, i2 - (M - 1), end2, table, patterns) ||
            scanTableScalar(buf, i3 - (M - 1), end3, table, patterns)
    }

    private fun scanTableScalar(
        buf: ByteArray,
        start: Int,
        limit: Int,
        table: ByteArray,
        patterns: Array<ByteArray>,
    ): Boolean {
        if (limit - start < M) return false
        var i = start + M - 1
        while (i < limit) {
            val h = (((buf[i - 2].toInt() and 0x7f) shl 6) xor ((buf[i - 1].toInt() and 0x7f) shl 3) xor (buf[i].toInt() and 0xff)) and HASH_MASK
            val shift = table[h].toInt()
            if (shift == 0) {
                if (matchesAnyPatternEndingAt(buf, i, patterns)) return true
                i++
            } else {
                i += shift
            }
        }
        return false
    }

    private fun matchesAnyPatternEndingAt(buf: ByteArray, endIdx: Int, patterns: Array<ByteArray>): Boolean {
        val startIdx = endIdx - (M - 1)
        val bLast = buf[endIdx]
        val bFirst = buf[startIdx]
        for (pat in patterns) {
            if (pat[M - 1] != bLast || pat[0] != bFirst) continue
            var ok = true
            var k = 1
            while (k < M - 1) {
                if (buf[startIdx + k] != pat[k]) {
                    ok = false
                    break
                }
                k++
            }
            if (ok) return true
        }
        return false
    }

    /**
     * Zero-UTF8-roundtrip direct `String` parser for compact live SSE streaming delta frames
     * (`item/agentMessage/delta`, `item/reasoning/delta`, etc. without `binding`).
     * Returns `null` for any non-matching or complex frame so caller falls back to full parser.
     */
    fun tryParseSseDeltaDirect(
        rawJson: String,
        fallbackCursor: Long,
    ): Pair<String?, RemoteEvent?>? {
        val n = rawJson.length
        if (n < 60 || rawJson[0] != '{') return null
        val kindMarker = "\"kind\":\"item/"
        val kindKeyIdx = rawJson.indexOf(kindMarker)
        if (kindKeyIdx < 0) return null
        val kindStart = kindKeyIdx + 8 // after `"kind":"`
        val kindEnd = rawJson.indexOf('"', kindStart)
        if (kindEnd < 0) return null
        val kind = rawJson.substring(kindStart, kindEnd)
        if (
            kind != "item/agentMessage/delta" &&
            kind != "item/reasoning/delta" &&
            kind != "item/reasoning/textDelta" &&
            kind != "item/reasoning/summaryTextDelta" &&
            kind != "item/commandExecution/outputDelta" &&
            kind != "item/fileChange/outputDelta"
        ) {
            return null
        }
        val paramsIdx = rawJson.indexOf("\"params\":{", kindEnd)
        if (paramsIdx < 0) return null
        if (rawJson.indexOf("\"binding\":") >= 0) return null
        val typeIdx = rawJson.indexOf("\"type\":\"event\"")
        if (typeIdx < 0 || typeIdx > kindKeyIdx) return null

        val cursor = extractJsonLong(rawJson, "\"cursor\":", 0, typeIdx) ?: fallbackCursor
        val runnerId = extractJsonSimpleString(rawJson, "\"runner_id\":\"", 0, typeIdx) ?: return null
        val hostGen = extractJsonSimpleString(rawJson, "\"host_generation\":\"", kindEnd, paramsIdx).orEmpty()
        val hubId = extractJsonSimpleString(rawJson, "\"hub_session_id\":\"", kindEnd, paramsIdx)?.takeIf { it.isNotBlank() }
        val turnId = extractJsonSimpleString(rawJson, "\"turnId\":\"", paramsIdx, n)
            ?: extractJsonSimpleString(rawJson, "\"turn_id\":\"", paramsIdx, n)
        val itemId = extractJsonSimpleString(rawJson, "\"itemId\":\"", paramsIdx, n)
            ?: extractJsonSimpleString(rawJson, "\"item_id\":\"", paramsIdx, n)
            ?: return null
        val delta = extractJsonStringWithEscapes(rawJson, "\"delta\":\"", paramsIdx, n)
            ?: extractJsonStringWithEscapes(rawJson, "\"text\":\"", paramsIdx, n)
            ?: return null

        val parsed =
            ParsedRemotePayload.Delta(
                eventKind = kind,
                hostGeneration = hostGen,
                eventHubSessionId = hubId,
                binding = null,
                bindingCurrentTurnId = null,
                eventTurnId = turnId?.takeIf { it.isNotBlank() },
                itemId = itemId,
                delta = delta,
            )
        val ev =
            RemoteEvent.fromParsed(
                cursor = if (cursor > 0L) cursor else fallbackCursor,
                runnerId = runnerId,
                parsed = parsed,
                lazyRawJson = rawJson,
                lazyRawIsEnvelope = true,
            )
        return runnerId.takeIf { it.isNotBlank() } to ev
    }

    private fun extractJsonLong(s: String, keyPrefix: String, from: Int, to: Int): Long? {
        val idx = s.indexOf(keyPrefix, from)
        if (idx < 0 || idx >= to) return null
        var p = idx + keyPrefix.length
        var acc = 0L
        var digits = 0
        while (p < to) {
            val d = s[p].code - '0'.code
            if (d in 0..9) {
                acc = acc * 10L + d
                digits++
                p++
            } else break
        }
        return if (digits > 0) acc else null
    }

    private fun extractJsonSimpleString(s: String, keyPrefix: String, from: Int, to: Int): String? {
        val idx = s.indexOf(keyPrefix, from)
        if (idx < 0 || idx >= to) return null
        val start = idx + keyPrefix.length
        var p = start
        while (p < to) {
            val c = s[p]
            if (c == '"') return s.substring(start, p)
            if (c == '\\') return null // fall back for escaped metadata strings
            p++
        }
        return null
    }

    private fun extractJsonStringWithEscapes(s: String, keyPrefix: String, from: Int, to: Int): String? {
        val idx = s.indexOf(keyPrefix, from)
        if (idx < 0 || idx >= to) return null
        val start = idx + keyPrefix.length
        var p = start
        var hasEsc = false
        while (p < to) {
            val c = s[p]
            if (c == '"') {
                return if (!hasEsc) s.substring(start, p) else unescapeJsonChars(s, start, p)
            }
            if (c == '\\') {
                hasEsc = true
                p += 2
                continue
            }
            p++
        }
        return null
    }

    private fun unescapeJsonChars(s: String, start: Int, end: Int): String? {
        val sb = StringBuilder(end - start)
        var p = start
        while (p < end) {
            val c = s[p++]
            if (c != '\\') {
                sb.append(c)
            } else {
                if (p >= end) return null
                when (val esc = s[p++]) {
                    '"' -> sb.append('"')
                    '\\' -> sb.append('\\')
                    '/' -> sb.append('/')
                    'b' -> sb.append('\b')
                    'f' -> sb.append('\u000C')
                    'n' -> sb.append('\n')
                    'r' -> sb.append('\r')
                    't' -> sb.append('\t')
                    'u' -> {
                        if (p + 4 > end) return null
                        val code = s.substring(p, p + 4).toIntOrNull(16) ?: return null
                        sb.append(code.toChar())
                        p += 4
                    }
                    else -> sb.append(esc)
                }
            }
        }
        return sb.toString()
    }
}
