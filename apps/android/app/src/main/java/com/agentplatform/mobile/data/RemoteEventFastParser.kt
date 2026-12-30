package com.agentplatform.mobile.data

import java.nio.charset.StandardCharsets

/**
 * High-speed two-pass byte-level parser for `/v3/remote/events` pages and single SSE frames.
 *
 * 1. Zero DOM tree: no intermediate `JSONObject`/`JSONArray`/`HashMap` allocation.
 * 2. Byte-level projection: `ready` frames in paginated event logs skip `sessions`,
 *    `workspace_labels`, `workspaces`, `models`, and `discovery` (~99.5% of bytes).
 * 3. Superseded-snapshot skip: when a page contains multiple `history/snapshot` frames,
 *    only the *last* non-empty snapshot has its `items` decoded, and transcript-only
 *    events preceding that snapshot skip decoding `raw` entirely.
 * 4. Zero buffer retention: no returned [RemoteEvent] holds a reference to the HTTP buffer.
 */
internal object RemoteEventFastParser {

    private class PendingDecode(
        val eventIndex: Int,
        val cursor: Long,
        val runnerId: String,
        val hostGeneration: String,
        val hubSessionId: String?,
        val binding: RemoteBinding?,
        val bindingCurrentTurnId: String?,
        val kind: String,
        val rawSlice: Long,
        val isHistorySnapshot: Boolean,
    )

    private class PageScanResult(
        val immediate: ParsedRemotePayload? = null,
        val deferredRawSlice: Long = FastJsonReader.EMPTY_SLICE,
        val isNonEmptyHistorySnapshot: Boolean = false,
        val eventKind: String = "",
        val hostGeneration: String = "",
        val hubSessionId: String? = null,
        val binding: RemoteBinding? = null,
        val bindingCurrentTurnId: String? = null,
    )

    fun parseEventsPageBytes(buf: ByteArray, length: Int = buf.size): RemoteEventPage {
        RemoteEventTailFastScanner.tryParseTail(buf, length)?.let { return it }
        if (length >= 64 * 1024 && RemoteEventTailFastScanner.isCompactEventsBuffer(buf, length)) {
            val fast = try {
                val hasReadySignals = RemoteEventTailFastScanner.containsReadySignalFields(buf, 0, length)
                parseEventsPageForward(
                    buf,
                    length,
                    compactReadyFastSkip = true,
                    mayContainPendingQuestions = hasReadySignals,
                    mayContainNonEmptyApprovals = hasReadySignals,
                    requireExactEof = true,
                )
            } catch (_: Exception) {
                null
            }
            if (fast != null) return fast
        }
        return parseEventsPageForward(
            buf,
            length,
            compactReadyFastSkip = false,
            mayContainPendingQuestions = true,
            mayContainNonEmptyApprovals = true,
            requireExactEof = false,
        )!!
    }

    private fun parseEventsPageForward(
        buf: ByteArray,
        length: Int,
        compactReadyFastSkip: Boolean,
        mayContainPendingQuestions: Boolean,
        mayContainNonEmptyApprovals: Boolean,
        requireExactEof: Boolean,
    ): RemoteEventPage? {
        val r = FastJsonReader(buf, 0, length)
        if (!r.beginObject()) throw FastJsonException("EventsPage root is not an object")
        var events: List<RemoteEvent> = emptyList()
        var truncated = false
        var hasMore = false
        while (r.nextObjectKey()) {
            when {
                r.keyEquals("events") -> events = parseEventsArray(r, compactReadyFastSkip, mayContainPendingQuestions, mayContainNonEmptyApprovals)
                r.keyEquals("truncated") -> truncated = r.readBoolean(false)
                r.keyEquals("has_more") -> hasMore = r.readBoolean(false)
                else -> r.skipValue()
            }
        }
        if (requireExactEof) {
            r.skipWhitespace()
            if (r.pos != length) return null
        }
        return RemoteEventPage(events = events, truncated = truncated, mayHaveMore = hasMore)
    }

    /** Decodes one SSE `data:` JSON string directly without `org.json.JSONObject`. */
    fun parseSseFrameJson(
        rawJson: String,
        eventName: String,
        fallbackCursor: Long,
    ): Pair<String?, RemoteEvent?>? {
        if (eventName == "remote") {
            RemoteEventTailFastScanner.tryParseSseDeltaDirect(rawJson, fallbackCursor)?.let { return it }
        }
        val bytes = rawJson.toByteArray(StandardCharsets.UTF_8)
        return try {
            val r = FastJsonReader(bytes, 0, bytes.size)
            if (!r.beginObject()) return null
            var cursor = 0L
            var runnerId: String? = null
            var runnerAlt: String? = null
            var parsed: ParsedRemotePayload? = null
            while (r.nextObjectKey()) {
                when {
                    r.keyEquals("cursor") -> cursor = r.readLong(0L)
                    r.keyEquals("runner_id") -> runnerId = r.readNullableNonBlankString()
                    r.keyEquals("runner") -> runnerAlt = r.readNullableNonBlankString()
                    r.keyEquals("payload") -> {
                        if (eventName == "remote" && r.peek() == '{'.code) {
                            parsed = parseSinglePayloadImmediate(r, includeReadySessions = true, includeEventBinding = true)
                        } else {
                            r.skipValue()
                        }
                    }
                    else -> r.skipValue()
                }
            }
            val resolvedRunner = runnerId ?: runnerAlt
            if (eventName != "remote" || parsed == null || parsed.payloadType.isEmpty()) {
                return resolvedRunner to null
            }
            val evCursor = if (cursor > 0L) cursor else fallbackCursor
            val lazyEnvelope = if (parsed !is ParsedRemotePayload.HistorySnapshot) rawJson else null
            resolvedRunner to
                RemoteEvent.fromParsed(
                    cursor = evCursor,
                    runnerId = runnerId.orEmpty(),
                    parsed = parsed,
                    lazyRawJson = lazyEnvelope,
                    lazyRawIsEnvelope = lazyEnvelope != null,
                )
        } catch (_: Exception) {
            null
        }
    }

    /**
     * Parses a verified tail of `"events":[ ... ]` starting at the opening `{` of
     * the newest `history/snapshot` frame through the closing `]`, decoding in a single pass.
     */
    internal fun parseEventsArrayTailInPlace(
        r: FastJsonReader,
        compactReadyFastSkip: Boolean = false,
        mayContainPendingQuestions: Boolean = true,
        mayContainNonEmptyApprovals: Boolean = true,
    ): List<RemoteEvent>? {
        val out = ArrayList<RemoteEvent>(128)
        var cachedRunnerId: String? = null
        var cachedHostGen: String? = null
        var cachedHubId: String? = null
        var first = true

        while (true) {
            if (!first) {
                if (!r.nextArrayElement()) break
            } else {
                first = false
            }
            if (!r.beginObject()) return null
            var cursor = 0L
            var runnerId = ""
            var scanRes: PageScanResult? = null
            while (r.nextObjectKey()) {
                when (r.keyLength()) {
                    6 -> if (r.keyEquals("cursor")) cursor = r.readLong(0L) else r.skipValue()
                    7 -> if (r.keyEquals("payload")) {
                        if (r.peek() == '{'.code) {
                            scanRes = scanPayloadForPage(
                                r,
                                cachedHostGen,
                                cachedHubId,
                                deferTranscriptDecode = false,
                                compactReadyFastSkip = compactReadyFastSkip,
                                currentCursor = cursor,
                                mayContainPendingQuestions = mayContainPendingQuestions,
                                mayContainNonEmptyApprovals = mayContainNonEmptyApprovals,
                            )
                        } else {
                            r.skipValue()
                        }
                    } else r.skipValue()
                    9 -> if (r.keyEquals("runner_id")) {
                        runnerId = r.readStringCached(cachedRunnerId)
                        if (runnerId.isNotEmpty()) cachedRunnerId = runnerId
                    } else r.skipValue()
                    else -> r.skipValue()
                }
            }
            val res = scanRes
            val payload = res?.immediate ?: ParsedRemotePayload.OtherPayload("", "")
            if (out.isEmpty()) {
                if (cursor <= 0L || payload !is ParsedRemotePayload.HistorySnapshot || !payload.hasNonEmptyHistorySnapshot) {
                    return null
                }
            }
            if (res != null) {
                if (res.hostGeneration.isNotEmpty()) cachedHostGen = res.hostGeneration
                if (!res.hubSessionId.isNullOrEmpty()) cachedHubId = res.hubSessionId
            }
            out.add(RemoteEvent.fromParsed(cursor, runnerId, payload))
        }
        return out
    }

    internal fun parseEventsArray(
        r: FastJsonReader,
        compactReadyFastSkip: Boolean = false,
        mayContainPendingQuestions: Boolean = true,
        mayContainNonEmptyApprovals: Boolean = true,
    ): List<RemoteEvent> {
        if (!r.beginArray()) {
            r.skipValue()
            return emptyList()
        }
        val out = ArrayList<RemoteEvent>(64)
        var pending: ArrayList<PendingDecode>? = null
        var lastNonEmptySnapIdx = -1
        var lastSnapPendingPos = -1
        var cachedRunnerId: String? = null
        var cachedHostGen: String? = null
        var cachedHubId: String? = null

        while (r.nextArrayElement()) {
            if (!r.beginObject()) {
                r.skipValue()
                continue
            }
            var cursor = 0L
            var runnerId = ""
            var scanRes: PageScanResult? = null
            while (r.nextObjectKey()) {
                when (r.keyLength()) {
                    6 -> if (r.keyEquals("cursor")) cursor = r.readLong(0L) else r.skipValue()
                    7 -> if (r.keyEquals("payload")) {
                        if (r.peek() == '{'.code) {
                            scanRes = scanPayloadForPage(
                                r,
                                cachedHostGen,
                                cachedHubId,
                                deferTranscriptDecode = true,
                                compactReadyFastSkip = compactReadyFastSkip,
                                currentCursor = cursor,
                                mayContainPendingQuestions = mayContainPendingQuestions,
                                mayContainNonEmptyApprovals = mayContainNonEmptyApprovals,
                            )
                        } else {
                            r.skipValue()
                        }
                    } else r.skipValue()
                    9 -> if (r.keyEquals("runner_id")) {
                        runnerId = r.readStringCached(cachedRunnerId)
                        if (runnerId.isNotEmpty()) cachedRunnerId = runnerId
                    } else r.skipValue()
                    else -> r.skipValue()
                }
            }
            val eventIdx = out.size
            val result = scanRes
            if (result == null) {
                out.add(RemoteEvent.fromParsed(cursor, runnerId, ParsedRemotePayload.OtherPayload("", "")))
                continue
            }
            if (result.hostGeneration.isNotEmpty()) cachedHostGen = result.hostGeneration
            if (!result.hubSessionId.isNullOrEmpty()) cachedHubId = result.hubSessionId

            if (result.deferredRawSlice != FastJsonReader.EMPTY_SLICE) {
                val pList = pending ?: ArrayList<PendingDecode>(32).also { pending = it }
                if (result.isNonEmptyHistorySnapshot) {
                    lastNonEmptySnapIdx = eventIdx
                    lastSnapPendingPos = pList.size
                }
                pList.add(
                    PendingDecode(
                        eventIndex = eventIdx,
                        cursor = cursor,
                        runnerId = runnerId,
                        hostGeneration = result.hostGeneration,
                        hubSessionId = result.hubSessionId,
                        binding = result.binding,
                        bindingCurrentTurnId = result.bindingCurrentTurnId,
                        kind = result.eventKind,
                        rawSlice = result.deferredRawSlice,
                        isHistorySnapshot = result.isNonEmptyHistorySnapshot,
                    ),
                )
                out.add(
                    RemoteEvent.fromParsed(
                        cursor = cursor,
                        runnerId = runnerId,
                        parsed =
                            if (result.isNonEmptyHistorySnapshot) {
                                ParsedRemotePayload.HistorySnapshot(result.hostGeneration, result.hubSessionId, result.binding, emptyList(), true)
                            } else {
                                ParsedRemotePayload.OtherEvent(result.eventKind, result.hostGeneration, result.hubSessionId, result.binding)
                            },
                    ),
                )
            } else {
                out.add(RemoteEvent.fromParsed(cursor, runnerId, result.immediate!!))
            }
        }

        // Pass 2: decode ONLY the latest non-empty history/snapshot and transcript events after it
        val pList = pending
        if (pList != null) {
            val startPos = if (lastSnapPendingPos >= 0) lastSnapPendingPos else 0
            for (i in startPos until pList.size) {
                val pd = pList[i]
                if (pd.eventIndex < lastNonEmptySnapIdx) continue
                val sr = FastJsonReader(r.buf, FastJsonReader.sliceStart(pd.rawSlice), FastJsonReader.sliceEnd(pd.rawSlice))
                val decoded =
                    if (pd.isHistorySnapshot) {
                        val items = RemoteEventItemFastParser.parseHistoryItemsArray(sr)
                        ParsedRemotePayload.HistorySnapshot(pd.hostGeneration, pd.hubSessionId, pd.binding, items, items.isNotEmpty())
                    } else {
                        RemoteEventItemFastParser.decodeTranscriptEventFromRaw(
                            sr, pd.kind, pd.hostGeneration, pd.hubSessionId, pd.binding, pd.bindingCurrentTurnId,
                        )
                    }
                out[pd.eventIndex] = RemoteEvent.fromParsed(pd.cursor, pd.runnerId, decoded)
            }
        }
        return out
    }

    private fun scanPayloadForPage(
        r: FastJsonReader,
        cachedHostGen: String?,
        cachedHubId: String?,
        deferTranscriptDecode: Boolean,
        compactReadyFastSkip: Boolean = false,
        currentCursor: Long = 0L,
        mayContainPendingQuestions: Boolean = true,
        mayContainNonEmptyApprovals: Boolean = true,
    ): PageScanResult {
        r.beginObject()
        var type = ""
        var topHostGen = ""
        var approvalsSlice = FastJsonReader.EMPTY_SLICE
        var questionsSlice = FastJsonReader.EMPTY_SLICE
        var eventSlice = FastJsonReader.EMPTY_SLICE
        var inlineEvent: PageScanResult? = null
        var receiptSlice = FastJsonReader.EMPTY_SLICE
        var readyFastSkipped = false

        while (r.nextObjectKey()) {
            when (r.keyLength()) {
                4 -> if (r.keyEquals("type")) type = r.readStringOrEmpty() else r.skipValue()
                5 -> if (r.keyEquals("event")) {
                    if (type == "event" && r.peek() == '{'.code) {
                        inlineEvent = scanEventInPlace(r, topHostGen, cachedHostGen, cachedHubId, deferTranscriptDecode, includeEventBinding = false)
                    } else {
                        eventSlice = r.captureValueSlice()
                    }
                } else r.skipValue()
                7 -> if (r.keyEquals("receipt")) receiptSlice = r.captureValueSlice() else r.skipValue()
                8 -> if (
                    compactReadyFastSkip &&
                    (type.isEmpty() || type == "ready") &&
                    (!mayContainNonEmptyApprovals || approvalsSlice != FastJsonReader.EMPTY_SLICE) &&
                    !mayContainPendingQuestions &&
                    r.keyEquals("sessions") &&
                    RemoteEventTailFastScanner.trySkipRestOfCompactReadyPayload(r, currentCursor, false)
                ) {
                    type = "ready"
                    readyFastSkipped = true
                    break
                } else r.skipValue()
                15 -> if (r.keyEquals("host_generation")) topHostGen = r.readStringCached(cachedHostGen) else r.skipValue()
                17 -> when {
                    r.keyEquals("pending_approvals") -> approvalsSlice = r.captureValueSlice()
                    r.keyEquals("pending_questions") -> questionsSlice = r.captureValueSlice()
                    else -> r.skipValue()
                }
                else -> r.skipValue()
            }
        }
        return when (type) {
            "ready" -> {
                val hostGen = if (readyFastSkipped && topHostGen.isEmpty()) cachedHostGen.orEmpty() else topHostGen
                val approvals =
                    if (readyFastSkipped && approvalsSlice == FastJsonReader.EMPTY_SLICE) emptyList()
                    else readSliceApprovals(r.buf, approvalsSlice)
                val questions = readSliceQuestions(r.buf, questionsSlice)
                PageScanResult(immediate = ParsedRemotePayload.Ready(hostGen, approvals, questions, null), hostGeneration = hostGen)
            }
            "host_lost" -> PageScanResult(immediate = ParsedRemotePayload.HostLost(topHostGen), hostGeneration = topHostGen)
            "receipt" -> {
                val parsed = parseReceiptSlice(r.buf, receiptSlice, topHostGen)
                PageScanResult(immediate = parsed, hostGeneration = parsed.hostGeneration)
            }
            "event" -> when {
                inlineEvent != null -> inlineEvent
                eventSlice == FastJsonReader.EMPTY_SLICE ->
                    PageScanResult(immediate = ParsedRemotePayload.OtherPayload("event", topHostGen), hostGeneration = topHostGen)
                else ->
                    scanEventSlice(r.buf, eventSlice, topHostGen, cachedHostGen, cachedHubId, deferTranscriptDecode = deferTranscriptDecode, includeEventBinding = false)
            }
            else -> PageScanResult(immediate = ParsedRemotePayload.OtherPayload(type, topHostGen), hostGeneration = topHostGen)
        }
    }

    private fun parseSinglePayloadImmediate(
        r: FastJsonReader,
        includeReadySessions: Boolean,
        includeEventBinding: Boolean,
    ): ParsedRemotePayload? {
        if (!r.beginObject()) return null
        var type = ""
        var topHostGen = ""
        var approvalsSlice = FastJsonReader.EMPTY_SLICE
        var questionsSlice = FastJsonReader.EMPTY_SLICE
        var sessionsSlice = FastJsonReader.EMPTY_SLICE
        var eventSlice = FastJsonReader.EMPTY_SLICE
        var receiptSlice = FastJsonReader.EMPTY_SLICE
        while (r.nextObjectKey()) {
            when (r.keyLength()) {
                4 -> if (r.keyEquals("type")) type = r.readStringOrEmpty() else r.skipValue()
                5 -> if (r.keyEquals("event")) eventSlice = r.captureValueSlice() else r.skipValue()
                7 -> if (r.keyEquals("receipt")) receiptSlice = r.captureValueSlice() else r.skipValue()
                8 -> if (includeReadySessions && r.keyEquals("sessions")) sessionsSlice = r.captureValueSlice() else r.skipValue()
                15 -> if (r.keyEquals("host_generation")) topHostGen = r.readStringOrEmpty() else r.skipValue()
                17 -> when {
                    r.keyEquals("pending_approvals") -> approvalsSlice = r.captureValueSlice()
                    r.keyEquals("pending_questions") -> questionsSlice = r.captureValueSlice()
                    else -> r.skipValue()
                }
                else -> r.skipValue()
            }
        }
        return when (type) {
            "ready" -> {
                val sessions =
                    if (includeReadySessions && sessionsSlice != FastJsonReader.EMPTY_SLICE) {
                        RemoteEventItemFastParser.parseReadySessions(FastJsonReader(r.buf, FastJsonReader.sliceStart(sessionsSlice), FastJsonReader.sliceEnd(sessionsSlice)))
                    } else null
                ParsedRemotePayload.Ready(topHostGen, readSliceApprovals(r.buf, approvalsSlice), readSliceQuestions(r.buf, questionsSlice), sessions)
            }
            "host_lost" -> ParsedRemotePayload.HostLost(topHostGen)
            "receipt" -> parseReceiptSlice(r.buf, receiptSlice, topHostGen)
            "event" ->
                if (eventSlice == FastJsonReader.EMPTY_SLICE) ParsedRemotePayload.OtherPayload("event", topHostGen)
                else scanEventSlice(r.buf, eventSlice, topHostGen, null, null, deferTranscriptDecode = false, includeEventBinding = includeEventBinding).immediate
            else -> ParsedRemotePayload.OtherPayload(type, topHostGen)
        }
    }

    private fun readSliceApprovals(buf: ByteArray, slice: Long): List<PendingApproval>? {
        if (slice == FastJsonReader.EMPTY_SLICE) return null
        val s = FastJsonReader.sliceStart(slice)
        val e = FastJsonReader.sliceEnd(slice)
        if (e - s == 2 && buf[s].toInt() == '['.code && buf[s + 1].toInt() == ']'.code) return emptyList()
        return SessionDetailFastParser.readApprovalsArray(FastJsonReader(buf, s, e))
    }

    private fun readSliceQuestions(buf: ByteArray, slice: Long): List<PendingQuestion>? {
        if (slice == FastJsonReader.EMPTY_SLICE) return null
        val s = FastJsonReader.sliceStart(slice)
        val e = FastJsonReader.sliceEnd(slice)
        if (e - s == 2 && buf[s].toInt() == '['.code && buf[s + 1].toInt() == ']'.code) return emptyList()
        return SessionDetailFastParser.readQuestionsArray(FastJsonReader(buf, s, e))
    }

    private fun parseReceiptSlice(buf: ByteArray, receiptSlice: Long, topHostGen: String): ParsedRemotePayload.Receipt {
        if (receiptSlice == FastJsonReader.EMPTY_SLICE) {
            return ParsedRemotePayload.Receipt(topHostGen, "", "", "", false, null, null)
        }
        val r = FastJsonReader(buf, FastJsonReader.sliceStart(receiptSlice), FastJsonReader.sliceEnd(receiptSlice))
        if (!r.beginObject()) return ParsedRemotePayload.Receipt(topHostGen, "", "", "", false, null, null)
        var hubId = ""
        var clientCmdId = ""
        var status = ""
        var responseSent = false
        var approvalId: String? = null
        var questionId: String? = null
        var resultBindingGen = ""
        while (r.nextObjectKey()) {
            when {
                r.keyEquals("hub_session_id") -> hubId = r.readStringOrEmpty()
                r.keyEquals("client_cmd_id") -> clientCmdId = r.readStringOrEmpty()
                r.keyEquals("status") -> status = r.readStringOrEmpty()
                r.keyEquals("result") -> {
                    if (r.beginObject()) {
                        while (r.nextObjectKey()) {
                            when {
                                r.keyEquals("response_sent") -> responseSent = r.readBoolean(false)
                                r.keyEquals("approval_id") -> approvalId = r.readNullableNonBlankString()
                                r.keyEquals("question_id") -> questionId = r.readNullableNonBlankString()
                                r.keyEquals("binding") -> {
                                    if (r.beginObject()) {
                                        while (r.nextObjectKey()) {
                                            if (r.keyEquals("host_generation")) resultBindingGen = r.readStringOrEmpty()
                                            else r.skipValue()
                                        }
                                    } else r.skipValue()
                                }
                                else -> r.skipValue()
                            }
                        }
                    } else r.skipValue()
                }
                else -> r.skipValue()
            }
        }
        return ParsedRemotePayload.Receipt(
            hostGeneration = resultBindingGen.ifBlank { topHostGen },
            hubSessionId = hubId,
            clientCmdId = clientCmdId,
            status = status,
            responseSent = responseSent,
            approvalId = approvalId,
            questionId = questionId,
        )
    }

    private fun scanEventSlice(
        buf: ByteArray,
        eventSlice: Long,
        topHostGen: String,
        cachedHostGen: String?,
        cachedHubId: String?,
        deferTranscriptDecode: Boolean,
        includeEventBinding: Boolean,
    ): PageScanResult {
        val r = FastJsonReader(buf, FastJsonReader.sliceStart(eventSlice), FastJsonReader.sliceEnd(eventSlice))
        return scanEventInPlace(r, topHostGen, cachedHostGen, cachedHubId, deferTranscriptDecode, includeEventBinding)
    }

    private fun scanEventInPlace(
        r: FastJsonReader,
        topHostGen: String,
        cachedHostGen: String?,
        cachedHubId: String?,
        deferTranscriptDecode: Boolean,
        includeEventBinding: Boolean,
    ): PageScanResult {
        val buf = r.buf
        if (!r.beginObject()) {
            r.skipValue()
            return PageScanResult(immediate = ParsedRemotePayload.OtherPayload("event", topHostGen), hostGeneration = topHostGen)
        }
        var kind = ""
        var evHostGen = ""
        var evHubId: String? = null
        var bindingSlice = FastJsonReader.EMPTY_SLICE
        var rawSlice = FastJsonReader.EMPTY_SLICE
        var inlineHistoryItemsSlice = FastJsonReader.EMPTY_SLICE
        var inlineHistoryItems: List<ParsedHistoryItem>? = null
        var approvalSlice = FastJsonReader.EMPTY_SLICE
        var questionSlice = FastJsonReader.EMPTY_SLICE
        var approvalId = ""
        var questionId = ""

        while (r.nextObjectKey()) {
            when (r.keyLength()) {
                3 -> if (r.keyEquals("raw")) {
                    if (kind == "history/snapshot" && r.peek() == '{'.code) {
                        if (deferTranscriptDecode) {
                            inlineHistoryItemsSlice = RemoteEventItemFastParser.findHistoryItemsArrayInPlace(r)
                        } else {
                            inlineHistoryItems = RemoteEventItemFastParser.parseHistoryItemsFromRawInPlace(r)
                        }
                    } else {
                        rawSlice = r.captureValueSlice()
                    }
                } else r.skipValue()
                4 -> if (r.keyEquals("kind")) kind = r.readStringOrEmpty() else r.skipValue()
                7 -> if (r.keyEquals("binding")) bindingSlice = r.captureValueSlice() else r.skipValue()
                8 -> when {
                    r.keyEquals("approval") -> approvalSlice = r.captureValueSlice()
                    r.keyEquals("question") -> questionSlice = r.captureValueSlice()
                    else -> r.skipValue()
                }
                11 -> when {
                    r.keyEquals("approval_id") -> approvalId = r.readStringOrEmpty()
                    r.keyEquals("question_id") -> questionId = r.readStringOrEmpty()
                    else -> r.skipValue()
                }
                14 -> if (r.keyEquals("hub_session_id")) evHubId = r.readStringCached(cachedHubId).takeIf { it.isNotBlank() } else r.skipValue()
                15 -> if (r.keyEquals("host_generation")) evHostGen = r.readStringCached(cachedHostGen) else r.skipValue()
                else -> r.skipValue()
            }
        }

        var fullBinding: RemoteBinding? = null
        var bindingHostGen = ""
        var bindingHub: String? = null
        var bindingTurnId: String? = null
        var bindingExecState = ""

        if (bindingSlice != FastJsonReader.EMPTY_SLICE) {
            val bs = FastJsonReader.sliceStart(bindingSlice)
            val be = FastJsonReader.sliceEnd(bindingSlice)
            if (be > bs && buf[bs].toInt() == '{'.code) {
                if (includeEventBinding) {
                    fullBinding = SessionDetailFastParser.readBindingOrNull(FastJsonReader(buf, bs, be))
                    bindingHostGen = fullBinding?.hostGeneration.orEmpty()
                    bindingHub = fullBinding?.hubSessionId?.takeIf { it.isNotBlank() }
                    bindingTurnId = fullBinding?.currentTurnId
                    bindingExecState = fullBinding?.executionState?.wire.orEmpty()
                } else {
                    val br = FastJsonReader(buf, bs, be)
                    br.beginObject()
                    while (br.nextObjectKey()) {
                        when (br.keyLength()) {
                            14 -> if (br.keyEquals("hub_session_id")) bindingHub = br.readStringCached(cachedHubId).takeIf { it.isNotBlank() } else br.skipValue()
                            15 -> when {
                                br.keyEquals("host_generation") -> bindingHostGen = br.readStringCached(cachedHostGen)
                                br.keyEquals("current_turn_id") -> bindingTurnId = br.readNullableNonBlankString()
                                br.keyEquals("execution_state") -> bindingExecState = br.readNullableNonBlankString().orEmpty()
                                else -> br.skipValue()
                            }
                            else -> br.skipValue()
                        }
                    }
                }
            }
        }

        val resolvedHostGen = evHostGen.ifBlank { bindingHostGen }.ifBlank { topHostGen }
        val resolvedHub = evHubId ?: bindingHub

        return when (kind) {
            "history/snapshot" -> {
                if (inlineHistoryItems != null) {
                    val items = inlineHistoryItems
                    PageScanResult(
                        immediate = ParsedRemotePayload.HistorySnapshot(resolvedHostGen, resolvedHub, fullBinding, items, items.isNotEmpty()),
                        hostGeneration = resolvedHostGen,
                        hubSessionId = resolvedHub,
                    )
                } else {
                    val itemsSlice =
                        if (inlineHistoryItemsSlice != FastJsonReader.EMPTY_SLICE) inlineHistoryItemsSlice
                        else RemoteEventItemFastParser.findHistoryItemsArraySlice(buf, rawSlice)
                    val nonEmpty = itemsSlice != FastJsonReader.EMPTY_SLICE
                    if (nonEmpty && deferTranscriptDecode) {
                        PageScanResult(
                            deferredRawSlice = itemsSlice,
                            isNonEmptyHistorySnapshot = true,
                            eventKind = kind,
                            hostGeneration = resolvedHostGen,
                            hubSessionId = resolvedHub,
                            binding = fullBinding,
                            bindingCurrentTurnId = bindingTurnId,
                        )
                    } else {
                        val items =
                            if (nonEmpty) {
                                RemoteEventItemFastParser.parseHistoryItemsArray(
                                    FastJsonReader(buf, FastJsonReader.sliceStart(itemsSlice), FastJsonReader.sliceEnd(itemsSlice)),
                                )
                            } else emptyList()
                        PageScanResult(
                            immediate = ParsedRemotePayload.HistorySnapshot(resolvedHostGen, resolvedHub, fullBinding, items, items.isNotEmpty()),
                            hostGeneration = resolvedHostGen,
                            hubSessionId = resolvedHub,
                        )
                    }
                }
            }
            "item/agentMessage/delta", "item/reasoning/delta", "item/reasoning/textDelta",
            "item/reasoning/summaryTextDelta", "item/commandExecution/outputDelta",
            "item/fileChange/outputDelta", "item/started", "item/completed",
            -> {
                if (rawSlice == FastJsonReader.EMPTY_SLICE) {
                    PageScanResult(immediate = ParsedRemotePayload.OtherEvent(kind, resolvedHostGen, resolvedHub, fullBinding, bindingHub), hostGeneration = resolvedHostGen, hubSessionId = resolvedHub)
                } else if (deferTranscriptDecode) {
                    PageScanResult(
                        deferredRawSlice = rawSlice,
                        isNonEmptyHistorySnapshot = false,
                        eventKind = kind,
                        hostGeneration = resolvedHostGen,
                        hubSessionId = resolvedHub,
                        binding = fullBinding,
                        bindingCurrentTurnId = bindingTurnId,
                    )
                } else {
                    val sr = FastJsonReader(buf, FastJsonReader.sliceStart(rawSlice), FastJsonReader.sliceEnd(rawSlice))
                    val decoded = RemoteEventItemFastParser.decodeTranscriptEventFromRaw(sr, kind, resolvedHostGen, resolvedHub, fullBinding, bindingTurnId)
                    PageScanResult(immediate = decoded, hostGeneration = resolvedHostGen, hubSessionId = resolvedHub)
                }
            }
            "turn/started" -> PageScanResult(
                immediate = RemoteEventItemFastParser.parseTurnStarted(buf, rawSlice, resolvedHostGen, resolvedHub, fullBinding, bindingHub),
                hostGeneration = resolvedHostGen,
                hubSessionId = resolvedHub,
            )
            "turn/completed" -> PageScanResult(
                immediate = RemoteEventItemFastParser.parseTurnCompleted(buf, rawSlice, resolvedHostGen, resolvedHub, fullBinding, bindingHub, bindingExecState),
                hostGeneration = resolvedHostGen,
                hubSessionId = resolvedHub,
            )
            "turn/plan/updated" -> PageScanResult(
                immediate = RemoteEventItemFastParser.parsePlanUpdated(buf, rawSlice, resolvedHostGen, resolvedHub, fullBinding),
                hostGeneration = resolvedHostGen,
                hubSessionId = resolvedHub,
            )
            "approval_requested" -> PageScanResult(
                immediate = ParsedRemotePayload.ApprovalRequested(
                    resolvedHostGen, resolvedHub, fullBinding,
                    if (approvalSlice != FastJsonReader.EMPTY_SLICE) {
                        SessionDetailFastParser.readPendingApproval(FastJsonReader(buf, FastJsonReader.sliceStart(approvalSlice), FastJsonReader.sliceEnd(approvalSlice)))
                    } else null,
                ),
                hostGeneration = resolvedHostGen,
                hubSessionId = resolvedHub,
            )
            "approval_resolved" -> {
                val resolvedId = approvalId.ifBlank {
                    if (approvalSlice != FastJsonReader.EMPTY_SLICE) {
                        SessionDetailFastParser.readPendingApproval(FastJsonReader(buf, FastJsonReader.sliceStart(approvalSlice), FastJsonReader.sliceEnd(approvalSlice)))?.approvalId.orEmpty()
                    } else ""
                }
                PageScanResult(immediate = ParsedRemotePayload.ApprovalResolved(resolvedHostGen, resolvedHub, resolvedId), hostGeneration = resolvedHostGen, hubSessionId = resolvedHub)
            }
            "question_requested" -> PageScanResult(
                immediate = ParsedRemotePayload.QuestionRequested(
                    resolvedHostGen, resolvedHub, fullBinding,
                    if (questionSlice != FastJsonReader.EMPTY_SLICE) {
                        SessionDetailFastParser.readPendingQuestion(FastJsonReader(buf, FastJsonReader.sliceStart(questionSlice), FastJsonReader.sliceEnd(questionSlice)))
                    } else null,
                ),
                hostGeneration = resolvedHostGen,
                hubSessionId = resolvedHub,
            )
            "question_resolved" -> {
                val resolvedId = questionId.ifBlank {
                    if (questionSlice != FastJsonReader.EMPTY_SLICE) {
                        SessionDetailFastParser.readPendingQuestion(FastJsonReader(buf, FastJsonReader.sliceStart(questionSlice), FastJsonReader.sliceEnd(questionSlice)))?.questionId.orEmpty()
                    } else ""
                }
                PageScanResult(immediate = ParsedRemotePayload.QuestionResolved(resolvedHostGen, resolvedHub, resolvedId), hostGeneration = resolvedHostGen, hubSessionId = resolvedHub)
            }
            "error" -> PageScanResult(
                immediate = RemoteEventItemFastParser.parseErrorEvent(buf, rawSlice, resolvedHostGen, resolvedHub, fullBinding, bindingHub),
                hostGeneration = resolvedHostGen,
                hubSessionId = resolvedHub,
            )
            "thread/tokenUsage/updated" -> PageScanResult(
                immediate = RemoteEventItemFastParser.parseTokenUsageEvent(buf, rawSlice, resolvedHostGen, resolvedHub, fullBinding, bindingHub),
                hostGeneration = resolvedHostGen,
                hubSessionId = resolvedHub,
            )
            else -> PageScanResult(
                immediate = ParsedRemotePayload.OtherEvent(kind, resolvedHostGen, resolvedHub, fullBinding, bindingHub),
                hostGeneration = resolvedHostGen,
                hubSessionId = resolvedHub,
            )
        }
    }
}
