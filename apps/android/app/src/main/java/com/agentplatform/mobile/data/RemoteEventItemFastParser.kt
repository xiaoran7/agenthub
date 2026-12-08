package com.agentplatform.mobile.data

import java.nio.charset.StandardCharsets

/**
 * Byte-level decoders for inner event payloads (`history/snapshot` items,
 * `item` deltas and lifecycle items, `turn` lifecycle, `error`, and `tokenUsage`).
 */
internal object RemoteEventItemFastParser {

    fun findHistoryItemsArraySlice(buf: ByteArray, rawSlice: Long): Long {
        if (rawSlice == FastJsonReader.EMPTY_SLICE) return FastJsonReader.EMPTY_SLICE
        val r = FastJsonReader(buf, FastJsonReader.sliceStart(rawSlice), FastJsonReader.sliceEnd(rawSlice))
        return findHistoryItemsArrayInPlace(r)
    }

    fun findHistoryItemsArrayInPlace(r: FastJsonReader): Long {
        if (!r.beginObject()) {
            r.skipValue()
            return FastJsonReader.EMPTY_SLICE
        }
        var found = FastJsonReader.EMPTY_SLICE
        while (r.nextObjectKey()) {
            if (r.keyEquals("params") && r.beginObject()) {
                while (r.nextObjectKey()) {
                    if (r.keyEquals("items")) found = r.captureNonEmptyArraySlice()
                    else r.skipValue()
                }
            } else r.skipValue()
        }
        return found
    }

    fun parseHistoryItemsFromRawInPlace(r: FastJsonReader): List<ParsedHistoryItem> {
        if (!r.beginObject()) {
            r.skipValue()
            return emptyList()
        }
        var items: List<ParsedHistoryItem> = emptyList()
        while (r.nextObjectKey()) {
            if (r.keyEquals("params") && r.beginObject()) {
                while (r.nextObjectKey()) {
                    if (r.keyEquals("items")) items = parseHistoryItemsArray(r)
                    else r.skipValue()
                }
            } else r.skipValue()
        }
        return items
    }

    fun parseHistoryItemsArray(r: FastJsonReader): List<ParsedHistoryItem> {
        if (!r.beginArray()) {
            r.skipValue()
            return emptyList()
        }
        val out = ArrayList<ParsedHistoryItem>(64)
        var lastKind: String? = "message"
        var lastRole: String? = "assistant"
        var lastStatus: String? = "completed"
        var lastLabel: String? = null
        while (r.nextArrayElement()) {
            if (!r.beginObject()) {
                r.skipValue()
                continue
            }
            var kind = ""
            var role = ""
            var text: String? = null
            var content: String? = null
            var label: String? = null; var status = ""; var background = false
            var images: List<MessageImageData> = emptyList()
            while (r.nextObjectKey()) {
                when (r.keyLength()) {
                    4 -> when {
                        r.keyEquals("kind") -> { val k = r.readStringCached(lastKind); if (k.isNotBlank()) { kind = k; lastKind = k } }
                        r.keyEquals("role") -> { role = r.readStringCached(lastRole); if (role.isNotEmpty()) lastRole = role }
                        r.keyEquals("text") -> text = r.readNullableNonBlankString()
                        else -> r.skipValue()
                    }
                    5 -> if (r.keyEquals("label")) { val l = r.readStringCached(lastLabel); if (l.isNotBlank()) { label = l; lastLabel = l } } else r.skipValue()
                    6 -> when {
                        r.keyEquals("status") -> { status = r.readStringCached(lastStatus); if (status.isNotEmpty()) lastStatus = status }
                        r.keyEquals("images") -> images = readMessageImagesArray(r)
                        else -> r.skipValue()
                    }
                    7 -> if (r.keyEquals("content")) content = r.readNullableNonBlankString() else r.skipValue()
                    10 -> if (r.keyEquals("background")) background = r.readBoolean() else r.skipValue()
                    else -> r.skipValue()
                }
            }
            out.add(ParsedHistoryItem(kind = kind, role = role, text = text ?: content.orEmpty(), label = label, status = status, background = background, images = images))
        }
        return out
    }

    private fun extractParamsSlice(r: FastJsonReader): Long {
        if (!r.beginObject()) return FastJsonReader.EMPTY_SLICE
        while (r.nextObjectKey()) {
            if (r.keyEquals("params")) return r.captureValueSlice()
            else r.skipValue()
        }
        return FastJsonReader.EMPTY_SLICE
    }

    fun decodeTranscriptEventFromRaw(
        r: FastJsonReader,
        kind: String,
        hostGeneration: String,
        hubSessionId: String?,
        binding: RemoteBinding?,
        bindingCurrentTurnId: String?,
    ): ParsedRemotePayload {
        if (!r.beginObject()) {
            return ParsedRemotePayload.OtherEvent(kind, hostGeneration, hubSessionId, binding)
        }
        var foundParams = false
        while (r.nextObjectKey()) {
            if (r.keyEquals("params") && r.beginObject()) {
                foundParams = true
                break
            } else {
                r.skipValue()
            }
        }
        if (!foundParams) {
            return ParsedRemotePayload.OtherEvent(kind, hostGeneration, hubSessionId, binding)
        }
        val pr = r
        var turnId: String? = null
        var turnObjId: String? = null
        var turnIdSnake: String? = null
        var itemId = ""
        var delta: String? = null
        var text: String? = null
        var itemSlice = FastJsonReader.EMPTY_SLICE

        while (pr.nextObjectKey()) {
            when (pr.keyLength()) {
                4 -> when {
                    pr.keyEquals("item") -> itemSlice = pr.captureValueSlice()
                    pr.keyEquals("turn") -> {
                        if (pr.beginObject()) {
                            while (pr.nextObjectKey()) {
                                if (pr.keyEquals("id")) turnObjId = pr.readNullableNonBlankString()
                                else pr.skipValue()
                            }
                        } else pr.skipValue()
                    }
                    pr.keyEquals("text") -> text = pr.readStringOrEmpty()
                    else -> pr.skipValue()
                }
                5 -> if (pr.keyEquals("delta")) delta = pr.readStringOrEmpty() else pr.skipValue()
                6 -> when {
                    pr.keyEquals("itemId") -> itemId = pr.readNullableNonBlankString().orEmpty()
                    pr.keyEquals("turnId") -> turnId = pr.readNullableNonBlankString()
                    else -> pr.skipValue()
                }
                7 -> if (pr.keyEquals("turn_id")) turnIdSnake = pr.readNullableNonBlankString() else pr.skipValue()
                else -> pr.skipValue()
            }
        }
        val effectiveTurn = turnId ?: turnObjId ?: turnIdSnake

        if (kind == "item/started" || kind == "item/completed") {
            val parsedItem =
                if (itemSlice != FastJsonReader.EMPTY_SLICE) {
                    parseEventItem(FastJsonReader(r.buf, FastJsonReader.sliceStart(itemSlice), FastJsonReader.sliceEnd(itemSlice)))
                } else null
            return ParsedRemotePayload.ItemLifecycle(
                eventKind = kind,
                hostGeneration = hostGeneration,
                eventHubSessionId = hubSessionId,
                binding = binding,
                bindingCurrentTurnId = bindingCurrentTurnId,
                eventTurnId = effectiveTurn,
                itemId = itemId.ifEmpty { parsedItem?.id.orEmpty() },
                item = parsedItem,
            )
        }

        val resolvedDelta =
            if (kind == "item/reasoning/delta" || kind == "item/reasoning/textDelta" || kind == "item/reasoning/summaryTextDelta") {
                delta?.ifEmpty { text.orEmpty() } ?: text.orEmpty()
            } else delta.orEmpty()
        val resolvedItemId =
            if (itemId.isNotEmpty()) itemId
            else if (itemSlice != FastJsonReader.EMPTY_SLICE) {
                parseEventItemIdOnly(FastJsonReader(r.buf, FastJsonReader.sliceStart(itemSlice), FastJsonReader.sliceEnd(itemSlice)))
            } else ""
        return ParsedRemotePayload.Delta(
            eventKind = kind,
            hostGeneration = hostGeneration,
            eventHubSessionId = hubSessionId,
            binding = binding,
            bindingCurrentTurnId = bindingCurrentTurnId,
            eventTurnId = effectiveTurn,
            itemId = resolvedItemId,
            delta = resolvedDelta,
        )
    }

    private fun parseEventItemIdOnly(r: FastJsonReader): String {
        if (!r.beginObject()) return ""
        var id = ""
        while (r.nextObjectKey()) {
            if (r.keyEquals("id")) id = r.readNullableNonBlankString().orEmpty()
            else r.skipValue()
        }
        return id
    }

    private fun parseEventItem(r: FastJsonReader): ParsedEventItem? {
        if (!r.beginObject()) return null
        var type = ""
        var id = ""
        var directText = ""
        var contentText = ""
        var summaryText = ""
        var status = ""
        var failureReason = ""
        var command: String? = null
        var commandLine: String? = null
        var inputCommand: String? = null
        var inputRaw = ""
        var arguments = ""
        var aggregatedOutput: String? = null
        var output: String? = null
        var stdout: String? = null
        var toolName = ""
        var server: String? = null
        var tool: String? = null
        var name: String? = null
        var directPath = ""
        var directDiff = ""
        var directPatch = ""
        var changesFirstPath = ""
        var changesChunks: ArrayList<Pair<String, String>>? = null
        var description = ""
        var background = false
        var backgroundExplicit: Boolean? = null
        var images: List<MessageImageData> = emptyList()

        while (r.nextObjectKey()) {
            when {
                r.keyEquals("type") -> type = r.readStringOrEmpty()
                r.keyEquals("description") -> description = r.readStringOrEmpty().trim()
                r.keyEquals("background") -> { background = r.readBoolean(); backgroundExplicit = background }
                r.keyEquals("images") -> images = readMessageImagesArray(r)
                r.keyEquals("id") -> id = r.readNullableNonBlankString().orEmpty()
                r.keyEquals("text") -> directText = r.readStringOrEmpty()
                r.keyEquals("content") -> contentText = readContentArrayText(r)
                r.keyEquals("summary") -> summaryText = readTextArrayTrimmed(r)
                r.keyEquals("status") -> status = r.readStringOrEmpty()
                r.keyEquals("failureReason") -> failureReason = r.readStringOrEmpty()
                r.keyEquals("command") -> command = r.readNullableNonBlankString()
                r.keyEquals("commandLine") -> commandLine = r.readNullableNonBlankString()
                r.keyEquals("input") -> {
                    if (r.peek() == '{'.code) {
                        val sl = r.captureValueSlice()
                        val s = FastJsonReader.sliceStart(sl)
                        val e = FastJsonReader.sliceEnd(sl)
                        inputRaw = String(r.buf, s, e - s, StandardCharsets.UTF_8)
                        val ir = FastJsonReader(r.buf, s, e)
                        if (ir.beginObject()) {
                            while (ir.nextObjectKey()) {
                                if (ir.keyEquals("command")) inputCommand = ir.readNullableNonBlankString()
                                else ir.skipValue()
                            }
                        }
                    } else inputRaw = r.readStringOrEmpty()
                }
                r.keyEquals("arguments") -> arguments = r.readStringOrEmpty()
                r.keyEquals("aggregatedOutput") -> aggregatedOutput = r.readNullableNonBlankString()
                r.keyEquals("output") -> output = r.readNullableNonBlankString()
                r.keyEquals("stdout") -> stdout = r.readNullableNonBlankString()
                r.keyEquals("toolName") -> toolName = r.readStringOrEmpty()
                r.keyEquals("server") -> server = r.readNullableNonBlankString()
                r.keyEquals("tool") -> tool = r.readNullableNonBlankString()
                r.keyEquals("name") -> name = r.readNullableNonBlankString()
                r.keyEquals("path") -> directPath = r.readStringOrEmpty().trim()
                r.keyEquals("diff") -> directDiff = r.readStringOrEmpty()
                r.keyEquals("patch") -> directPatch = r.readStringOrEmpty()
                r.keyEquals("changes") -> {
                    if (r.beginArray()) {
                        while (r.nextArrayElement()) {
                            if (!r.beginObject()) {
                                r.skipValue()
                                continue
                            }
                            var cp = ""
                            var cd = ""
                            var cpatch = ""
                            while (r.nextObjectKey()) {
                                when {
                                    r.keyEquals("path") -> cp = r.readStringOrEmpty().trim()
                                    r.keyEquals("diff") -> cd = r.readStringOrEmpty()
                                    r.keyEquals("patch") -> cpatch = r.readStringOrEmpty()
                                    else -> r.skipValue()
                                }
                            }
                            if (changesFirstPath.isEmpty() && cp.isNotEmpty()) changesFirstPath = cp
                            val rawDiff = cd.ifBlank { cpatch }
                            if (rawDiff.isNotBlank()) {
                                if (changesChunks == null) changesChunks = ArrayList(4)
                                changesChunks.add(cp to rawDiff)
                            }
                        }
                    } else r.skipValue()
                }
                else -> r.skipValue()
            }
        }

        val resolvedText =
            when (type) {
                "reasoning", "thinking" -> directText.trim().ifEmpty { summaryText.ifEmpty { contentText } }
                "userMessage" -> directText.ifBlank { contentText }
                else -> directText
            }
        val resolvedCommand =
            when (type) {
                "commandExecution" -> command ?: commandLine ?: inputCommand ?: ""
                else -> inputRaw.ifBlank { arguments }
            }
        val resolvedOutput =
            when (type) {
                "commandExecution" -> aggregatedOutput ?: output ?: stdout ?: ""
                else -> output.orEmpty()
            }
        val resolvedToolName = tool ?: name ?: toolName.takeIf { it.isNotBlank() }

        var fcLabel: String? = null
        var fcDiff: String? = null
        if (type == "fileChange" || type == "fileChangeStart") {
            val primaryPath = directPath.ifBlank { changesFirstPath }
            fcLabel =
                if (primaryPath.isNotBlank()) {
                    val base = primaryPath.substringAfterLast('/').substringAfterLast('\\').ifBlank { primaryPath }
                    "文件修改 · $base"
                } else {
                    name?.takeIf { it.isNotBlank() } ?: "文件修改"
                }
            val dd = directDiff.ifBlank { directPatch }
            fcDiff =
                if (dd.isNotBlank()) dd
                else if (!changesChunks.isNullOrEmpty()) {
                    buildString {
                        for ((idx, pair) in changesChunks.withIndex()) {
                            if (idx > 0) append('\n')
                            val cPath = pair.first.ifBlank { primaryPath }
                            val rawDiff = pair.second
                            if (rawDiff.startsWith("--- ") || cPath.isBlank()) append(rawDiff)
                            else if (rawDiff.startsWith("@@")) append("--- a/").append(cPath).append("\n+++ b/").append(cPath).append('\n').append(rawDiff)
                            else append(rawDiff)
                        }
                    }
                } else inputRaw.ifBlank { null }
        }

        return ParsedEventItem(
            type = type,
            id = id,
            text = resolvedText,
            status = status,
            failureReason = failureReason,
            command = resolvedCommand,
            output = resolvedOutput,
            toolName = toolName,
            server = server,
            name = resolvedToolName,
            fileChangeLabel = fcLabel,
            fileChangeDiff = fcDiff,
            description = description,
            background = background,
            backgroundExplicit = backgroundExplicit,
            images = images,
        )
    }

    fun parsePlanUpdated(
        buf: ByteArray,
        rawSlice: Long,
        hostGen: String,
        hubSessionId: String?,
        binding: RemoteBinding?,
    ): ParsedRemotePayload.PlanUpdated {
        val steps = ArrayList<ParsedPlanStep>(8)
        if (rawSlice != FastJsonReader.EMPTY_SLICE) {
            val sr = FastJsonReader(buf, FastJsonReader.sliceStart(rawSlice), FastJsonReader.sliceEnd(rawSlice))
            val ps = extractParamsSlice(sr)
            if (ps != FastJsonReader.EMPTY_SLICE) {
                val pr = FastJsonReader(buf, FastJsonReader.sliceStart(ps), FastJsonReader.sliceEnd(ps))
                if (pr.beginObject()) {
                    while (pr.nextObjectKey()) {
                        if ((pr.keyEquals("plan") || pr.keyEquals("steps")) && pr.beginArray()) {
                            while (pr.nextArrayElement()) {
                                if (!pr.beginObject()) {
                                    pr.skipValue()
                                    continue
                                }
                                var title = ""
                                var st = "pending"
                                while (pr.nextObjectKey()) {
                                    when {
                                        pr.keyEquals("step") || pr.keyEquals("title") || pr.keyEquals("content") ->
                                            if (title.isEmpty()) title = pr.readStringOrEmpty().trim() else pr.skipValue()
                                        pr.keyEquals("status") -> st = pr.readStringOrEmpty()
                                        else -> pr.skipValue()
                                    }
                                }
                                if (title.isNotEmpty()) steps.add(ParsedPlanStep(title, st))
                            }
                        } else {
                            pr.skipValue()
                        }
                    }
                }
            }
        }
        return ParsedRemotePayload.PlanUpdated(hostGen, hubSessionId, binding, steps)
    }

    private fun readContentArrayText(r: FastJsonReader): String {
        if (!r.beginArray()) {
            r.skipValue()
            return ""
        }
        var sb: StringBuilder? = null
        while (r.nextArrayElement()) {
            if (!r.beginObject()) {
                r.skipValue()
                continue
            }
            var t = ""
            var txt = ""
            while (r.nextObjectKey()) {
                when {
                    r.keyEquals("type") -> t = r.readStringOrEmpty()
                    r.keyEquals("text") -> txt = r.readStringOrEmpty()
                    else -> r.skipValue()
                }
            }
            if (t == "text" || t.isEmpty()) {
                val piece = if (t == "text") txt else txt.trim()
                if (t == "text" || piece.isNotEmpty()) {
                    if (sb == null) sb = StringBuilder(piece)
                    else sb.append('\n').append(piece)
                }
            }
        }
        return sb?.toString().orEmpty()
    }

    private fun readTextArrayTrimmed(r: FastJsonReader): String {
        if (!r.beginArray()) {
            r.skipValue()
            return ""
        }
        var sb: StringBuilder? = null
        while (r.nextArrayElement()) {
            if (!r.beginObject()) {
                r.skipValue()
                continue
            }
            var txt = ""
            while (r.nextObjectKey()) {
                if (r.keyEquals("text")) txt = r.readStringOrEmpty().trim()
                else r.skipValue()
            }
            if (txt.isNotEmpty()) {
                if (sb == null) sb = StringBuilder(txt)
                else sb.append('\n').append(txt)
            }
        }
        return sb?.toString().orEmpty()
    }

    fun parseTurnStarted(
        buf: ByteArray,
        rawSlice: Long,
        hostGen: String,
        hubId: String?,
        binding: RemoteBinding?,
        bindingHub: String?,
    ): ParsedRemotePayload.TurnStarted {
        var turnObjId = ""
        var turnId: String? = null
        var turnIdSnake: String? = null
        if (rawSlice != FastJsonReader.EMPTY_SLICE) {
            val ps = extractParamsSlice(FastJsonReader(buf, FastJsonReader.sliceStart(rawSlice), FastJsonReader.sliceEnd(rawSlice)))
            if (ps != FastJsonReader.EMPTY_SLICE) {
                val pr = FastJsonReader(buf, FastJsonReader.sliceStart(ps), FastJsonReader.sliceEnd(ps))
                if (pr.beginObject()) {
                    while (pr.nextObjectKey()) {
                        when {
                            pr.keyEquals("turn") -> {
                                if (pr.beginObject()) {
                                    while (pr.nextObjectKey()) {
                                        if (pr.keyEquals("id")) turnObjId = pr.readStringOrEmpty()
                                        else pr.skipValue()
                                    }
                                } else pr.skipValue()
                            }
                            pr.keyEquals("turnId") -> turnId = pr.readNullableNonBlankString()
                            pr.keyEquals("turn_id") -> turnIdSnake = pr.readNullableNonBlankString()
                            else -> pr.skipValue()
                        }
                    }
                }
            }
        }
        val eventTurnId = turnId ?: turnObjId.takeIf { it.isNotBlank() } ?: turnIdSnake
        return ParsedRemotePayload.TurnStarted(hostGen, hubId, binding, bindingHub, turnObjId, eventTurnId)
    }

    fun parseTurnCompleted(
        buf: ByteArray,
        rawSlice: Long,
        hostGen: String,
        hubId: String?,
        binding: RemoteBinding?,
        bindingHub: String?,
        execState: String,
    ): ParsedRemotePayload.TurnCompleted {
        var turnObjId: String? = null
        var paramsTurnId: String? = null
        var turnStatus: String? = null
        var paramsStatus: String? = null
        var rawStatusType = ""
        var turnErr: String? = null
        var paramsErr: String? = null
        if (rawSlice != FastJsonReader.EMPTY_SLICE) {
            val ps = extractParamsSlice(FastJsonReader(buf, FastJsonReader.sliceStart(rawSlice), FastJsonReader.sliceEnd(rawSlice)))
            if (ps != FastJsonReader.EMPTY_SLICE) {
                val pr = FastJsonReader(buf, FastJsonReader.sliceStart(ps), FastJsonReader.sliceEnd(ps))
                if (pr.beginObject()) {
                    while (pr.nextObjectKey()) {
                        when {
                            pr.keyEquals("turn") -> {
                                if (pr.beginObject()) {
                                    while (pr.nextObjectKey()) {
                                        when {
                                            pr.keyEquals("id") -> turnObjId = pr.readNullableNonBlankString()
                                            pr.keyEquals("status") -> {
                                                if (pr.peek() == '{'.code && pr.beginObject()) {
                                                    while (pr.nextObjectKey()) {
                                                        if (pr.keyEquals("type")) rawStatusType = pr.readStringOrEmpty()
                                                        else pr.skipValue()
                                                    }
                                                } else turnStatus = pr.readNullableNonBlankString()
                                            }
                                            pr.keyEquals("error") -> turnErr = readErrorValue(pr)
                                            else -> pr.skipValue()
                                        }
                                    }
                                } else pr.skipValue()
                            }
                            pr.keyEquals("turnId") -> paramsTurnId = pr.readNullableNonBlankString()
                            pr.keyEquals("status") -> {
                                if (pr.peek() == '{'.code && pr.beginObject()) {
                                    while (pr.nextObjectKey()) {
                                        if (pr.keyEquals("type") && rawStatusType.isEmpty()) rawStatusType = pr.readStringOrEmpty()
                                        else pr.skipValue()
                                    }
                                } else paramsStatus = pr.readNullableNonBlankString()
                            }
                            pr.keyEquals("error") -> paramsErr = readErrorValue(pr)
                            else -> pr.skipValue()
                        }
                    }
                }
            }
        }
        return ParsedRemotePayload.TurnCompleted(
            hostGeneration = hostGen,
            eventHubSessionId = hubId,
            binding = binding,
            bindingHubSessionId = bindingHub,
            turnId = turnObjId ?: paramsTurnId,
            turnStatus = turnStatus ?: paramsStatus,
            execState = execState,
            errorMessage = turnErr ?: paramsErr,
            rawStatusType = rawStatusType,
        )
    }

    fun parseErrorEvent(
        buf: ByteArray,
        rawSlice: Long,
        hostGen: String,
        hubId: String?,
        binding: RemoteBinding?,
        bindingHub: String?,
    ): ParsedRemotePayload.ErrorEvent {
        var turnId: String? = null
        var msg: String? = null
        var retrying = false
        if (rawSlice != FastJsonReader.EMPTY_SLICE) {
            val ps = extractParamsSlice(FastJsonReader(buf, FastJsonReader.sliceStart(rawSlice), FastJsonReader.sliceEnd(rawSlice)))
            if (ps != FastJsonReader.EMPTY_SLICE) {
                val pr = FastJsonReader(buf, FastJsonReader.sliceStart(ps), FastJsonReader.sliceEnd(ps))
                if (pr.beginObject()) {
                    while (pr.nextObjectKey()) {
                        when {
                            pr.keyEquals("turnId") -> turnId = pr.readNullableNonBlankString()
                            pr.keyEquals("error") -> msg = readErrorValue(pr)
                            pr.keyEquals("willRetry") -> retrying = pr.readBoolean(false)
                            else -> pr.skipValue()
                        }
                    }
                }
            }
        }
        return ParsedRemotePayload.ErrorEvent(hostGen, hubId, binding, bindingHub, turnId, msg, retrying)
    }

    private fun readErrorValue(r: FastJsonReader): String? {
        val c = r.peek()
        if (c == '"'.code) return r.readStringOrNull()?.trim()?.takeIf { it.isNotEmpty() }
        if (c == '{'.code && r.beginObject()) {
            var msg: String? = null
            while (r.nextObjectKey()) {
                if (r.keyEquals("message")) msg = r.readNullableNonBlankString()?.trim()?.takeIf { it.isNotEmpty() }
                else r.skipValue()
            }
            return msg
        }
        r.skipValue()
        return null
    }

    fun parseTokenUsageEvent(
        buf: ByteArray,
        rawSlice: Long,
        hostGen: String,
        hubId: String?,
        binding: RemoteBinding?,
        bindingHub: String?,
    ): ParsedRemotePayload {
        if (rawSlice == FastJsonReader.EMPTY_SLICE) {
            return ParsedRemotePayload.OtherEvent("thread/tokenUsage/updated", hostGen, hubId, binding, bindingHub)
        }
        val ps = extractParamsSlice(FastJsonReader(buf, FastJsonReader.sliceStart(rawSlice), FastJsonReader.sliceEnd(rawSlice)))
        if (ps == FastJsonReader.EMPTY_SLICE) {
            return ParsedRemotePayload.OtherEvent("thread/tokenUsage/updated", hostGen, hubId, binding, bindingHub)
        }
        val pr = FastJsonReader(buf, FastJsonReader.sliceStart(ps), FastJsonReader.sliceEnd(ps))
        if (!pr.beginObject()) {
            return ParsedRemotePayload.OtherEvent("thread/tokenUsage/updated", hostGen, hubId, binding, bindingHub)
        }
        var usageSlice = FastJsonReader.EMPTY_SLICE
        var usageSnakeSlice = FastJsonReader.EMPTY_SLICE
        var usageShortSlice = FastJsonReader.EMPTY_SLICE
        var infoSlice = FastJsonReader.EMPTY_SLICE
        var turnSlice = FastJsonReader.EMPTY_SLICE
        var paramsWindow: Long? = null
        while (pr.nextObjectKey()) {
            when {
                pr.keyEquals("tokenUsage") -> usageSlice = pr.captureValueSlice()
                pr.keyEquals("token_usage") -> usageSnakeSlice = pr.captureValueSlice()
                pr.keyEquals("usage") -> usageShortSlice = pr.captureValueSlice()
                pr.keyEquals("info") -> infoSlice = pr.captureValueSlice()
                pr.keyEquals("turn") -> turnSlice = pr.captureValueSlice()
                pr.keyEquals("model_context_window") -> pr.readLongOrNull()?.takeIf { it > 0L }?.let { if (paramsWindow == null) paramsWindow = it }
                pr.keyEquals("context_window_tokens") -> pr.readLongOrNull()?.takeIf { it > 0L }?.let { if (paramsWindow == null) paramsWindow = it }
                else -> pr.skipValue()
            }
        }
        val uSlice = firstNonEmpty(usageSlice, usageSnakeSlice, usageShortSlice)
        val iSlice = firstNonEmpty(infoSlice, turnSlice)

        var usageLastSlice = FastJsonReader.EMPTY_SLICE
        var usageLastSnakeSlice = FastJsonReader.EMPTY_SLICE
        var usageDirectUsed: Long? = null
        var usageWindow: Long? = null
        if (uSlice != FastJsonReader.EMPTY_SLICE) {
            val ur = FastJsonReader(buf, FastJsonReader.sliceStart(uSlice), FastJsonReader.sliceEnd(uSlice))
            if (ur.beginObject()) {
                while (ur.nextObjectKey()) {
                    when {
                        ur.keyEquals("last") -> usageLastSlice = ur.captureValueSlice()
                        ur.keyEquals("last_token_usage") -> usageLastSnakeSlice = ur.captureValueSlice()
                        ur.keyEquals("used") -> ur.readLongOrNull()?.takeIf { it > 0L }?.let { usageDirectUsed = it }
                        ur.keyEquals("window") || ur.keyEquals("modelContextWindow") ||
                            ur.keyEquals("model_context_window") || ur.keyEquals("contextWindowTokens") ||
                            ur.keyEquals("context_window_tokens") ->
                            ur.readLongOrNull()?.takeIf { it > 0L }?.let { if (usageWindow == null) usageWindow = it }
                        else -> ur.skipValue()
                    }
                }
            }
        }
        var infoLastSlice = FastJsonReader.EMPTY_SLICE
        var infoUsageSlice = FastJsonReader.EMPTY_SLICE
        var infoWindow: Long? = null
        if (iSlice != FastJsonReader.EMPTY_SLICE) {
            val ir = FastJsonReader(buf, FastJsonReader.sliceStart(iSlice), FastJsonReader.sliceEnd(iSlice))
            if (ir.beginObject()) {
                while (ir.nextObjectKey()) {
                    when {
                        ir.keyEquals("last_token_usage") -> infoLastSlice = ir.captureValueSlice()
                        ir.keyEquals("usage") -> infoUsageSlice = ir.captureValueSlice()
                        ir.keyEquals("model_context_window") || ir.keyEquals("context_window_tokens") ->
                            ir.readLongOrNull()?.takeIf { it > 0L }?.let { if (infoWindow == null) infoWindow = it }
                        else -> ir.skipValue()
                    }
                }
            }
        }
        val valuesSlice = firstNonEmpty(usageLastSlice, usageLastSnakeSlice, infoLastSlice, infoUsageSlice, uSlice)
        var valuesUsed: Long? = null
        var valuesWindow: Long? = null
        if (valuesSlice != FastJsonReader.EMPTY_SLICE) {
            val vr = FastJsonReader(buf, FastJsonReader.sliceStart(valuesSlice), FastJsonReader.sliceEnd(valuesSlice))
            if (vr.beginObject()) {
                var u0 = 0L; var u1 = 0L; var u2 = 0L; var u3 = 0L; var u4 = 0L; var u5 = 0L; var u6 = 0L
                while (vr.nextObjectKey()) {
                    when {
                        vr.keyEquals("used") -> u0 = vr.readLong(0L)
                        vr.keyEquals("context_used_tokens") -> u1 = vr.readLong(0L)
                        vr.keyEquals("contextUsedTokens") -> u2 = vr.readLong(0L)
                        vr.keyEquals("input_tokens") -> u3 = vr.readLong(0L)
                        vr.keyEquals("inputTokens") -> u4 = vr.readLong(0L)
                        vr.keyEquals("total_tokens") -> u5 = vr.readLong(0L)
                        vr.keyEquals("totalTokens") -> u6 = vr.readLong(0L)
                        vr.keyEquals("window") -> vr.readLongOrNull()?.takeIf { it > 0L }?.let { valuesWindow = it }
                        else -> vr.skipValue()
                    }
                }
                valuesUsed = listOf(u0, u1, u2, u3, u4, u5, u6).firstOrNull { it > 0L }
            }
        }
        val finalUsed = valuesUsed ?: usageDirectUsed
            ?: return ParsedRemotePayload.OtherEvent("thread/tokenUsage/updated", hostGen, hubId, binding, bindingHub)
        val finalWindow = usageWindow ?: valuesWindow ?: infoWindow ?: paramsWindow
        return ParsedRemotePayload.TokenUsage(hostGen, hubId, binding, bindingHub, finalUsed, finalWindow)
    }

    private fun firstNonEmpty(vararg slices: Long): Long {
        for (s in slices) if (s != FastJsonReader.EMPTY_SLICE) return s
        return FastJsonReader.EMPTY_SLICE
    }

    fun parseReadySessions(r: FastJsonReader): List<ParsedReadySession>? {
        if (!r.beginArray()) {
            r.skipValue()
            return null
        }
        val out = ArrayList<ParsedReadySession>(16)
        while (r.nextArrayElement()) {
            if (!r.beginObject()) {
                r.skipValue()
                continue
            }
            var hubId = ""
            var hostGen = ""
            var ws = ""
            var title = ""
            var control = false
            var state = ExecutionState.UNKNOWN
            while (r.nextObjectKey()) {
                when (r.keyLength()) {
                    5 -> if (r.keyEquals("title")) title = r.readStringOrEmpty() else r.skipValue()
                    14 -> when {
                        r.keyEquals("hub_session_id") -> hubId = r.readStringOrEmpty()
                        r.keyEquals("workspace_path") -> ws = r.readStringOrEmpty()
                        else -> r.skipValue()
                    }
                    15 -> when {
                        r.keyEquals("host_generation") -> hostGen = r.readStringOrEmpty()
                        r.keyEquals("execution_state") -> state = ExecutionState.fromWire(r.readStringOrEmpty())
                        else -> r.skipValue()
                    }
                    17 -> if (r.keyEquals("control_connected")) control = r.readBoolean(false) else r.skipValue()
                    else -> r.skipValue()
                }
            }
            if (hubId.isNotBlank()) out.add(ParsedReadySession(hubId, hostGen, ws, title, control, state))
        }
        return out
    }
}
