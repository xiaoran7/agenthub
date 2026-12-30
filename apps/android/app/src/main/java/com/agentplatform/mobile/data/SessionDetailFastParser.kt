package com.agentplatform.mobile.data

import java.nio.charset.StandardCharsets

/**
 * Byte-level parsers for `SessionDetail`, `RemoteCommandRecord`, `RemoteBinding`,
 * `PendingApproval`, and `PendingQuestion`.
 */
internal object SessionDetailFastParser {

    fun parseSessionDetailBytes(buf: ByteArray, length: Int = buf.size): SessionDetail {
        val r = FastJsonReader(buf, 0, length)
        if (!r.beginObject()) throw FastJsonException("SessionDetail root is not an object")
        var binding: RemoteBinding? = null
        var cursor = 0L
        var resumeTranscript: Long? = null
        var resumeApprovals: Long? = null
        var commands: List<RemoteCommandRecord> = emptyList()
        var provider: String? = null
        var replayEpoch: String? = null
        var embeddedEvents: List<RemoteEvent>? = null
        var eventsStartCursor: Long? = null
        var eventsHasMore = false
        var eventsTruncated = false
        while (r.nextObjectKey()) {
            when {
                r.keyEquals("binding") -> binding = readBindingOrNull(r)
                r.keyEquals("cursor") -> cursor = r.readLong(0L)
                r.keyEquals("resume") -> {
                    if (r.beginObject()) {
                        while (r.nextObjectKey()) {
                            when {
                                r.keyEquals("transcript") -> resumeTranscript = r.readLongOrNull()
                                r.keyEquals("approvals") -> resumeApprovals = r.readLongOrNull()
                                else -> r.skipValue()
                            }
                        }
                    } else r.skipValue()
                }
                r.keyEquals("commands") -> commands = readCommandRecordList(r)
                r.keyEquals("provider") -> provider = r.readNullableNonBlankString()
                r.keyEquals("replay_epoch") -> replayEpoch = r.readNullableNonBlankString()
                r.keyEquals("events") -> {
                    if (r.peek() == '['.code) {
                        embeddedEvents = RemoteEventFastParser.parseEventsArray(r)
                    } else {
                        r.skipValue()
                    }
                }
                r.keyEquals("events_start_cursor") -> eventsStartCursor = r.readLongOrNull()
                r.keyEquals("events_has_more") -> eventsHasMore = r.readBoolean(false)
                r.keyEquals("events_truncated") -> eventsTruncated = r.readBoolean(false)
                else -> r.skipValue()
            }
        }
        return SessionDetail(
            binding = binding,
            cursor = cursor,
            resumeTranscript = resumeTranscript,
            resumeApprovals = resumeApprovals,
            commands = commands,
            provider = provider,
            replayEpoch = replayEpoch,
            embeddedEvents = embeddedEvents,
            eventsStartCursor = eventsStartCursor,
            eventsHasMore = eventsHasMore,
            eventsTruncated = eventsTruncated,
        )
    }

    internal fun readBindingOrNull(r: FastJsonReader): RemoteBinding? {
        if (!r.beginObject()) {
            r.skipValue()
            return null
        }
        var hubSessionId = ""
        var providerSessionId = ""
        var workspacePath = ""
        var hostGeneration = ""
        var controlConnected = false
        var executionState = ExecutionState.UNKNOWN
        var currentTurnId: String? = null
        var title = ""
        while (r.nextObjectKey()) {
            when (r.keyLength()) {
                5 -> if (r.keyEquals("title")) title = r.readNullableNonBlankString().orEmpty() else r.skipValue()
                14 -> when {
                    r.keyEquals("hub_session_id") -> hubSessionId = r.readStringOrEmpty()
                    r.keyEquals("workspace_path") -> workspacePath = r.readStringOrEmpty()
                    else -> r.skipValue()
                }
                15 -> when {
                    r.keyEquals("host_generation") -> hostGeneration = r.readStringOrEmpty()
                    r.keyEquals("execution_state") -> executionState = ExecutionState.fromWire(r.readNullableNonBlankString().orEmpty())
                    r.keyEquals("current_turn_id") -> currentTurnId = r.readNullableNonBlankString()
                    else -> r.skipValue()
                }
                17 -> if (r.keyEquals("control_connected")) controlConnected = r.readBoolean(false) else r.skipValue()
                19 -> if (r.keyEquals("provider_session_id")) providerSessionId = r.readStringOrEmpty() else r.skipValue()
                else -> r.skipValue()
            }
        }
        return RemoteBinding(
            hubSessionId = hubSessionId,
            providerSessionId = providerSessionId,
            workspacePath = workspacePath,
            hostGeneration = hostGeneration,
            controlConnected = controlConnected,
            executionState = executionState,
            currentTurnId = currentTurnId,
            title = title,
        )
    }

    internal fun readApprovalsArray(r: FastJsonReader): List<PendingApproval>? {
        if (r.peek() != '['.code) {
            r.skipValue()
            return null
        }
        return readApprovalsArrayWithRawCount(r).first
    }

    internal fun readApprovalsArrayWithRawCount(r: FastJsonReader): Pair<List<PendingApproval>, Int> {
        if (!r.beginArray()) {
            r.skipValue()
            return emptyList<PendingApproval>() to 0
        }
        var rawCount = 0
        var out: ArrayList<PendingApproval>? = null
        while (r.nextArrayElement()) {
            rawCount++
            readPendingApproval(r)?.let { appr ->
                if (out == null) out = ArrayList(4)
                out!!.add(appr)
            }
        }
        return (out ?: emptyList<PendingApproval>()) to rawCount
    }

    internal fun readPendingApproval(r: FastJsonReader): PendingApproval? {
        if (!r.beginObject()) {
            r.skipValue()
            return null
        }
        var approvalId = ""
        var hubSessionId = ""
        var hostGeneration = ""
        var turnId = ""
        var canApprove = true
        var canDecline = true
        var toolName: String? = null
        var commandPreview: String? = null
        var path: String? = null
        var diff: String? = null
        var description: String? = null
        var riskLevel: String? = null
        while (r.nextObjectKey()) {
            when {
                r.keyEquals("approval_id") -> approvalId = r.readStringOrEmpty()
                r.keyEquals("hub_session_id") -> hubSessionId = r.readStringOrEmpty()
                r.keyEquals("host_generation") -> hostGeneration = r.readStringOrEmpty()
                r.keyEquals("turn_id") -> turnId = r.readStringOrEmpty()
                r.keyEquals("can_approve") -> canApprove = r.readBoolean(true)
                r.keyEquals("can_decline") -> canDecline = r.readBoolean(true)
                r.keyEquals("tool_name") -> toolName = r.readNullableNonBlankString()
                r.keyEquals("command_preview") -> commandPreview = r.readNullableNonBlankString()
                r.keyEquals("path") -> path = r.readNullableNonBlankString()
                r.keyEquals("diff") -> diff = r.readNullableNonBlankString()
                r.keyEquals("description") -> description = r.readNullableNonBlankString()
                r.keyEquals("risk_level") -> riskLevel = r.readNullableNonBlankString()
                else -> r.skipValue()
            }
        }
        return PendingApproval(
            approvalId = approvalId,
            hubSessionId = hubSessionId,
            hostGeneration = hostGeneration,
            turnId = turnId,
            canApprove = canApprove,
            canDecline = canDecline,
            toolName = toolName,
            commandPreview = commandPreview,
            path = path,
            diff = diff,
            description = description,
            riskLevel = riskLevel,
        )
    }

    internal fun readQuestionsArray(r: FastJsonReader): List<PendingQuestion>? {
        if (r.peek() != '['.code) {
            r.skipValue()
            return null
        }
        return readQuestionsArrayWithRawCount(r).first
    }

    internal fun readQuestionsArrayWithRawCount(r: FastJsonReader): Pair<List<PendingQuestion>, Int> {
        if (!r.beginArray()) {
            r.skipValue()
            return emptyList<PendingQuestion>() to 0
        }
        var rawCount = 0
        var out: ArrayList<PendingQuestion>? = null
        while (r.nextArrayElement()) {
            rawCount++
            readPendingQuestion(r)?.let { q ->
                if (out == null) out = ArrayList(4)
                out!!.add(q)
            }
        }
        return (out ?: emptyList<PendingQuestion>()) to rawCount
    }

    internal fun readPendingQuestion(r: FastJsonReader): PendingQuestion? {
        if (!r.beginObject()) {
            r.skipValue()
            return null
        }
        var questionId = ""
        var hubSessionId = ""
        var hostGeneration = ""
        var turnId = ""
        var prompt = ""
        var header: String? = null
        var options: List<QuestionOption> = emptyList()
        var multiSelect = false
        while (r.nextObjectKey()) {
            when {
                r.keyEquals("question_id") -> questionId = r.readStringOrEmpty()
                r.keyEquals("hub_session_id") -> hubSessionId = r.readStringOrEmpty()
                r.keyEquals("host_generation") -> hostGeneration = r.readStringOrEmpty()
                r.keyEquals("turn_id") -> turnId = r.readStringOrEmpty()
                r.keyEquals("prompt") -> prompt = r.readStringOrEmpty()
                r.keyEquals("header") -> header = r.readNullableNonBlankString()
                r.keyEquals("multi_select") -> multiSelect = r.readBoolean(false)
                r.keyEquals("options") -> {
                    if (r.beginArray()) {
                        val opts = ArrayList<QuestionOption>()
                        while (r.nextArrayElement()) {
                            if (!r.beginObject()) {
                                r.skipValue()
                                continue
                            }
                            var lbl = ""
                            var desc: String? = null
                            var prev: String? = null
                            while (r.nextObjectKey()) {
                                when {
                                    r.keyEquals("label") -> lbl = r.readStringOrEmpty()
                                    r.keyEquals("description") -> desc = r.readNullableNonBlankString()
                                    r.keyEquals("preview") -> prev = r.readNullableNonBlankString()
                                    else -> r.skipValue()
                                }
                            }
                            opts.add(QuestionOption(label = lbl, description = desc, preview = prev))
                        }
                        options = opts
                    } else r.skipValue()
                }
                else -> r.skipValue()
            }
        }
        return PendingQuestion(
            questionId = questionId,
            hubSessionId = hubSessionId,
            hostGeneration = hostGeneration,
            turnId = turnId,
            prompt = prompt,
            header = header,
            options = options,
            multiSelect = multiSelect,
        )
    }

    private fun readCommandRecordList(r: FastJsonReader): List<RemoteCommandRecord> {
        if (!r.beginArray()) {
            r.skipValue()
            return emptyList()
        }
        val out = ArrayList<RemoteCommandRecord>()
        while (r.nextArrayElement()) readCommandRecord(r)?.let(out::add)
        return out
    }

    private fun readCommandRecord(r: FastJsonReader): RemoteCommandRecord? {
        r.skipWhitespace()
        val recStart = r.pos
        if (!r.beginObject()) {
            r.skipValue()
            return null
        }
        var cmdSlice = FastJsonReader.EMPTY_SLICE
        var recSlice = FastJsonReader.EMPTY_SLICE
        while (r.nextObjectKey()) {
            when {
                r.keyEquals("command") -> cmdSlice = r.captureValueSlice()
                r.keyEquals("receipt") -> recSlice = r.captureValueSlice()
                else -> r.skipValue()
            }
        }
        val recEnd = r.pos
        val (h1, h2) = FastJsonReader.hashSlicePair(r.buf, recStart, recEnd)

        var action = ""
        var hubSessionId = ""
        var hostGeneration = ""
        var clientCmdId = ""
        var promptText = ""
        var promptImages: List<MessageImageData> = emptyList()
        var mode = ""
        var questionId = ""
        var rawCmdJson: String? = null

        if (cmdSlice != FastJsonReader.EMPTY_SLICE) {
            val cs = FastJsonReader.sliceStart(cmdSlice)
            val ce = FastJsonReader.sliceEnd(cmdSlice)
            if (ce > cs && r.buf[cs].toInt() == '{'.code) {
                rawCmdJson = String(r.buf, cs, ce - cs, StandardCharsets.UTF_8)
                val cr = FastJsonReader(r.buf, cs, ce)
                cr.beginObject()
                while (cr.nextObjectKey()) {
                    when {
                        cr.keyEquals("client_cmd_id") -> clientCmdId = cr.readStringOrEmpty()
                        cr.keyEquals("hub_session_id") -> hubSessionId = cr.readStringOrEmpty()
                        cr.keyEquals("host_generation") -> hostGeneration = cr.readStringOrEmpty()
                        cr.keyEquals("command") -> {
                            if (cr.beginObject()) {
                                var baseText = ""
                                var attLabels: ArrayList<String>? = null
                                var attImages: ArrayList<MessageImageData>? = null
                                var initText = ""
                                var initAttLabels: ArrayList<String>? = null
                                var initAttImages: ArrayList<MessageImageData>? = null
                                while (cr.nextObjectKey()) {
                                    when {
                                        cr.keyEquals("action") -> action = cr.readStringOrEmpty()
                                        cr.keyEquals("text") -> baseText = cr.readNullableNonBlankString().orEmpty()
                                        cr.keyEquals("mode") -> mode = cr.readStringOrEmpty()
                                        cr.keyEquals("question_id") -> questionId = cr.readStringOrEmpty()
                                        cr.keyEquals("attachments") -> {
                                            val pair = readCommandAttachmentsAndImages(cr, attLabels, attImages)
                                            attLabels = pair.first
                                            attImages = pair.second
                                        }
                                        cr.keyEquals("initial_prompt") -> {
                                            if (cr.beginObject()) {
                                                while (cr.nextObjectKey()) {
                                                    when {
                                                        cr.keyEquals("text") -> initText = cr.readNullableNonBlankString().orEmpty()
                                                        cr.keyEquals("attachments") -> {
                                                            val pair = readCommandAttachmentsAndImages(cr, initAttLabels, initAttImages)
                                                            initAttLabels = pair.first
                                                            initAttImages = pair.second
                                                        }
                                                        else -> cr.skipValue()
                                                    }
                                                }
                                            } else cr.skipValue()
                                        }
                                        else -> cr.skipValue()
                                    }
                                }
                                val useInitial =
                                    action == "connect" &&
                                        (initText.isNotEmpty() || !initAttLabels.isNullOrEmpty() || !initAttImages.isNullOrEmpty())
                                val resolvedText = if (useInitial) initText else baseText
                                val resolvedAtts = if (useInitial) initAttLabels else attLabels
                                promptImages = (if (useInitial) initAttImages else attImages) ?: emptyList()
                                promptText =
                                    if (resolvedAtts.isNullOrEmpty()) resolvedText
                                    else {
                                        val suffix = resolvedAtts.joinToString(" ")
                                        if (resolvedText.isNotBlank()) "$resolvedText\n$suffix" else suffix
                                    }
                            } else cr.skipValue()
                        }
                        else -> cr.skipValue()
                    }
                }
            }
        }

        var hasReceipt = false
        var receiptStatus = ""
        var receiptSeq = 0L
        var receiptTurnId = ""
        var receiptCode: String? = null
        var receiptMessage: String? = null
        var receiptError: String? = null
        var rawRecJson: String? = null

        if (recSlice != FastJsonReader.EMPTY_SLICE) {
            val rs = FastJsonReader.sliceStart(recSlice)
            val re = FastJsonReader.sliceEnd(recSlice)
            if (re > rs && r.buf[rs].toInt() == '{'.code) {
                hasReceipt = true
                rawRecJson = String(r.buf, rs, re - rs, StandardCharsets.UTF_8)
                val rr = FastJsonReader(r.buf, rs, re)
                rr.beginObject()
                while (rr.nextObjectKey()) {
                    when {
                        rr.keyEquals("status") -> receiptStatus = rr.readStringOrEmpty()
                        rr.keyEquals("seq") -> receiptSeq = rr.readLong(0L)
                        rr.keyEquals("code") -> receiptCode = rr.readNullableNonBlankString()
                        rr.keyEquals("message") -> receiptMessage = rr.readNullableNonBlankString()
                        rr.keyEquals("error") -> receiptError = rr.readNullableNonBlankString()
                        rr.keyEquals("result") -> {
                            if (rr.beginObject()) {
                                while (rr.nextObjectKey()) {
                                    if (rr.keyEquals("turn") && rr.beginObject()) {
                                        while (rr.nextObjectKey()) {
                                            if (rr.keyEquals("id")) receiptTurnId = rr.readStringOrEmpty()
                                            else rr.skipValue()
                                        }
                                    } else rr.skipValue()
                                }
                            } else rr.skipValue()
                        }
                        else -> rr.skipValue()
                    }
                }
            }
        }

        return RemoteCommandRecord.fromParsed(
            ParsedCommandData(
                action = action,
                hubSessionId = hubSessionId,
                hostGeneration = hostGeneration,
                clientCmdId = clientCmdId,
                promptText = promptText,
                promptImages = promptImages,
                mode = mode,
                questionId = questionId,
                hasReceipt = hasReceipt,
                receiptStatus = receiptStatus,
                receiptSeq = receiptSeq,
                receiptTurnId = receiptTurnId,
                receiptCode = receiptCode,
                receiptMessage = receiptMessage,
                receiptError = receiptError,
                rawCommandJson = rawCmdJson,
                rawReceiptJson = rawRecJson,
                fingerprintHash1 = h1,
                fingerprintHash2 = h2,
                fingerprintLen = recEnd - recStart,
            ),
        )
    }
}
