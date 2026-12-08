package com.agentplatform.mobile.ui

import com.agentplatform.mobile.data.MessageImageData
import com.agentplatform.mobile.data.ParsedRemotePayload
import com.agentplatform.mobile.data.RemoteEvent
import com.agentplatform.mobile.data.imageListFingerprint
import com.agentplatform.mobile.data.objects
import com.agentplatform.mobile.data.optNullableString
import com.agentplatform.mobile.data.optStringOrEmpty
import com.agentplatform.mobile.data.paramsOf
import com.agentplatform.mobile.data.parseMessageImagesJson
import com.agentplatform.mobile.data.stripRedundantDehydratedImageLabels
import org.json.JSONObject

internal const val TOOL_RESULT_MARKER = "\n\n〔结果〕\n"

internal fun looksLikeStructuredToolInput(value: String): Boolean {
    val trimmed = value.trim()
    if (trimmed.startsWith("--- ") || trimmed.startsWith("@@") || trimmed.contains("\n@@ ")) {
        return true
    }
    return trimmed.startsWith("{") &&
        trimmed.endsWith("}") &&
        (
            trimmed.contains("\"old_string\"") ||
                trimmed.contains("\"new_string\"") ||
                trimmed.contains("\"questions\"")
            )
}

internal fun splitHistoricalToolValue(value: String): Pair<String?, String?> {
    val idx = value.indexOf(TOOL_RESULT_MARKER)
    if (idx >= 0) {
        val head = value.substring(0, idx).trim().ifBlank { null }
        val tail = value.substring(idx + TOOL_RESULT_MARKER.length).ifBlank { null }
        return head to tail
    }
    if (looksLikeStructuredToolInput(value)) {
        return value to null
    }
    return null to value.ifBlank { null }
}

internal fun extractFileChangeDetails(item: JSONObject): Pair<String, String?> {
    val directPath = item.optStringOrEmpty("path").trim()
    val changes = item.optJSONArray("changes")?.objects().orEmpty()
    val firstChangePath = changes.firstOrNull()?.optStringOrEmpty("path")?.trim().orEmpty()
    val primaryPath = directPath.ifBlank { firstChangePath }
    val label =
        if (primaryPath.isNotBlank()) "文件修改 · ${fileName(primaryPath)}"
        else toolLabel(null, item.optStringOrEmpty("name").ifBlank { null }).ifBlank { "文件修改" }

    val directDiff = item.optStringOrEmpty("diff").ifBlank { item.optStringOrEmpty("patch") }
    if (directDiff.isNotBlank()) return label to directDiff

    if (changes.isNotEmpty()) {
        val chunks = mutableListOf<String>()
        for (change in changes) {
            val rawDiff = change.optStringOrEmpty("diff").ifBlank { change.optStringOrEmpty("patch") }
            if (rawDiff.isBlank()) continue
            val changePath = change.optStringOrEmpty("path").trim().ifBlank { primaryPath }
            if (rawDiff.startsWith("--- ") || changePath.isBlank()) {
                chunks += rawDiff
            } else if (rawDiff.startsWith("@@")) {
                chunks += "--- a/$changePath\n+++ b/$changePath\n$rawDiff"
            } else {
                chunks += rawDiff
            }
        }
        if (chunks.isNotEmpty()) return label to chunks.joinToString("\n")
    }

    val fallbackInput = item.optStringOrEmpty("input").ifBlank { null }
    return label.ifBlank { "文件修改" } to fallbackInput
}

internal fun reasoningText(item: JSONObject): String {
    val direct = item.optStringOrEmpty("text").trim()
    if (direct.isNotEmpty()) return direct
    val summary = item.optJSONArray("summary")
    if (summary != null && summary.length() > 0) {
        val joined =
            (0 until summary.length())
                .mapNotNull { summary.optJSONObject(it)?.optStringOrEmpty("text")?.trim() }
                .filter { it.isNotEmpty() }
                .joinToString("\n")
        if (joined.isNotEmpty()) return joined
    }
    val content = item.optJSONArray("content")
    if (content != null && content.length() > 0) {
        return (0 until content.length())
            .mapNotNull { content.optJSONObject(it)?.optStringOrEmpty("text")?.trim() }
            .filter { it.isNotEmpty() }
            .joinToString("\n")
    }
    return ""
}

private fun scopedEventId(rawEventId: String, scopeTurnId: String?): String =
    if (
        scopeTurnId != null &&
        (
            rawEventId == "claude_msg" ||
                rawEventId == "claude_thinking" ||
                rawEventId == "antigravity_msg" ||
                rawEventId == "antigravity_reason"
            )
    ) {
        "$scopeTurnId:$rawEventId"
    } else {
        rawEventId
    }

internal fun foldEventsRange(
    fold: TranscriptFoldState,
    events: List<RemoteEvent>,
    startIndex: Int,
) {
    for (index in startIndex until events.size) {
        val envelope = events[index]
        fold.recordEnvelopeMeta(envelope)
        val parsed = envelope.parsed
        if (parsed != null) {
            foldParsedPayload(fold, parsed)
            continue
        }
        foldLegacyJsonEvent(fold, envelope)
    }
}

private fun foldParsedPayload(fold: TranscriptFoldState, parsed: ParsedRemotePayload) {
    when (parsed) {
        is ParsedRemotePayload.TurnStarted -> {
            if (parsed.eventTurnId != null) fold.seenTurnIds.add(parsed.eventTurnId)
            val turn = parsed.turnId
            if (turn.isNotEmpty()) fold.seenTurnIds.add(turn)
            fold.liveTurnId = turn.ifEmpty { null }
            fold.prompts[turn]?.let { prompt ->
                fold.promptedTurnIds.add(turn)
                val id = "user:$turn"
                val pos = fold.positions[id]
                val imgs = fold.promptImages[turn].orEmpty()
                if (pos == null) {
                    fold.put(TranscriptItem(id = id, kind = TranscriptKind.USER, text = prompt, images = imgs))
                } else {
                    val existing = fold.items[pos]
                    if (existing.streaming || (existing.images.isEmpty() && imgs.isNotEmpty())) {
                        fold.put(existing.copy(streaming = false, images = existing.images.ifEmpty { imgs }))
                    }
                }
            }
        }
        is ParsedRemotePayload.TurnCompleted -> {
            if (parsed.turnId != null) fold.seenTurnIds.add(parsed.turnId)
            fold.liveTurnId = null
            fold.closeOpenThinking()
            fold.completeRunningTools()
        }
        is ParsedRemotePayload.PlanUpdated -> {
            fold.planSteps.clear()
            parsed.steps.forEach { s ->
                fold.planSteps.add(PlanStepEntry(title = s.step, status = normalizePlanStepStatus(s.status)))
            }
        }
        is ParsedRemotePayload.Delta -> {
            if (parsed.eventTurnId != null) fold.seenTurnIds.add(parsed.eventTurnId)
            val scopeTurn = parsed.eventTurnId ?: parsed.bindingCurrentTurnId ?: fold.liveTurnId
            val eventId = scopedEventId(parsed.itemId, scopeTurn)
            if (eventId.isEmpty() || parsed.delta.isEmpty()) return
            applyDelta(fold, parsed.eventKind, eventId, parsed.delta, parsed.eventTurnId)
        }
        is ParsedRemotePayload.ItemLifecycle -> {
            if (parsed.eventTurnId != null) fold.seenTurnIds.add(parsed.eventTurnId)
            val item = parsed.item ?: return
            val scopeTurn = parsed.eventTurnId ?: parsed.bindingCurrentTurnId ?: fold.liveTurnId
            val eventId = scopedEventId(parsed.itemId, scopeTurn)
            if (eventId.isEmpty()) return
            val completed = parsed.eventKind == "item/completed"
            when (item.type) {
                "userMessage" -> {
                    val text = item.text
                    val imgs = item.images
                    val existingPos = fold.positions[eventId]
                    if (existingPos != null) {
                        val existing = fold.items[existingPos]
                        if (imgs.isNotEmpty() && existing.images.isEmpty()) {
                            fold.put(existing.copy(text = stripRedundantDehydratedImageLabels(existing.text, imgs), images = imgs))
                        }
                        return
                    }
                    if (text.isBlank() && imgs.isEmpty()) return
                    if (isDuplicateUserMessage(fold, text, parsed.eventTurnId, imgs)) return
                    val cleanText = if (imgs.isNotEmpty()) stripRedundantDehydratedImageLabels(text, imgs) else text
                    fold.put(TranscriptItem(id = eventId, kind = TranscriptKind.USER, text = cleanText, images = imgs))
                }
                "agentMessage" -> {
                    val existing = fold.byId(eventId)
                    if (existing != null && existing.kind != TranscriptKind.ASSISTANT) return
                    val text = item.text
                    val call = bareToolCall(text)
                    if (call != null) {
                        fold.put(
                            TranscriptItem(
                                id = eventId,
                                kind = TranscriptKind.TOOL,
                                title = "命令执行",
                                command = call.optStringOrEmpty("command"),
                                description = call.optStringOrEmpty("description"),
                                state = if (completed) ToolState.COMPLETED else ToolState.RUNNING,
                                turnId = parsed.eventTurnId,
                                text = if (completed) "工具执行已完成" else "工具执行中…",
                            ),
                        )
                        return
                    }
                    if (text.isBlank() && existing == null) return
                    fold.put(
                        if (existing == null) TranscriptItem(id = eventId, kind = TranscriptKind.ASSISTANT, text = text)
                        else existing.copy(text = text.ifBlank { existing.text }, streaming = !completed, history = false),
                    )
                }
                "reasoning", "thinking" -> {
                    val failure = item.failureReason
                    val existing = fold.byId(eventId)
                    val prevInner =
                        existing?.text
                            ?.removePrefix("<think>")
                            ?.removePrefix("<thinking>")
                            ?.removeSuffix("</think>")
                            ?.removeSuffix("</thinking>")
                            .orEmpty()
                    val text = failure.ifBlank { item.text.ifBlank { prevInner } }
                    if (text.isBlank()) return
                    val formatted =
                        when {
                            failure.isNotBlank() -> text
                            completed -> "<think>$text</think>"
                            else -> "<think>$text"
                        }
                    fold.put(TranscriptItem(id = eventId, kind = TranscriptKind.ASSISTANT, text = formatted, streaming = !completed, history = false))
                }
                "commandExecution" -> {
                    val command = item.command
                    val output = item.output
                    val toolNameLabel = if (command.isBlank()) item.toolName.trim() else ""
                    val explicitBgFalse = item.backgroundExplicit == false
                    val isFailed = item.status.equals("failed", ignoreCase = true)
                    val isBgLaunch =
                        !explicitBgFalse &&
                            !isFailed &&
                            (
                                item.backgroundExplicit == true ||
                                    (!completed && item.background) ||
                                    looksLikeBackgroundTaskOutput(output)
                                )
                    val effectiveCompleted = completed && !isBgLaunch
                    val toolState = if (isBgLaunch) ToolState.RUNNING else itemState(item.status, effectiveCompleted)
                    val existing = fold.byId(eventId)
                    if (existing != null) {
                        fold.put(
                            existing.copy(
                                title = if (command.isNotBlank()) "命令执行" else existing.title,
                                command = command.ifBlank { existing.command },
                                output = output.ifBlank { existing.output },
                                description = item.description.ifBlank { existing.description.orEmpty() }.ifBlank { null },
                                state = toolState,
                                text = if (effectiveCompleted) "工具执行已完成" else existing.text,
                                background = isBgLaunch || (!effectiveCompleted && existing.background),
                            ),
                        )
                        return
                    }
                    if (!fold.mergeRunningCommand(eventId, command, output, toolState, effectiveCompleted)) {
                        fold.put(
                            TranscriptItem(
                                id = eventId,
                                kind = TranscriptKind.TOOL,
                                title = toolNameLabel.ifBlank { "命令执行" },
                                command = command.ifBlank { null },
                                output = output.ifBlank { null },
                                description = item.description.ifBlank { null },
                                state = toolState,
                                turnId = parsed.eventTurnId,
                                text = if (effectiveCompleted) "工具执行已完成" else "工具执行中…",
                                background = isBgLaunch,
                            ),
                        )
                    }
                }
                "toolCall", "functionCall", "mcpToolCall", "customToolCall", "tool" -> {
                    val existing = fold.byId(eventId)
                    val cmd = item.command.ifBlank { existing?.command.orEmpty() }.ifBlank { null }
                    val out = item.output.ifBlank { existing?.output.orEmpty() }.ifBlank { null }
                    val explicitBgFalse = item.backgroundExplicit == false
                    val isFailed = item.status.equals("failed", ignoreCase = true)
                    val isBgLaunch =
                        !explicitBgFalse &&
                            !isFailed &&
                            (
                                item.backgroundExplicit == true ||
                                    (!completed && (item.background || existing?.background == true)) ||
                                    looksLikeBackgroundTaskOutput(item.output)
                                )
                    val effectiveCompleted = completed && !isBgLaunch
                    val toolState = if (isBgLaunch) ToolState.RUNNING else itemState(item.status, effectiveCompleted)
                    fold.put(
                        TranscriptItem(
                            id = eventId,
                            kind = TranscriptKind.TOOL,
                            title = toolLabel(item.server, item.name),
                            command = cmd,
                            output = out,
                            description = item.description.ifBlank { existing?.description.orEmpty() }.ifBlank { null },
                            state = toolState,
                            turnId = parsed.eventTurnId,
                            text = if (effectiveCompleted) "工具执行已完成" else "工具执行中…",
                            background = isBgLaunch,
                        ),
                    )
                }
                "fileChange", "fileChangeStart" -> {
                    val existing = fold.byId(eventId)
                    val out = item.output.ifBlank { existing?.output.orEmpty() }.ifBlank { null }
                    fold.put(
                        TranscriptItem(
                            id = eventId,
                            kind = TranscriptKind.TOOL,
                            title = item.fileChangeLabel ?: "文件修改",
                            command = item.fileChangeDiff ?: existing?.command,
                            output = out,
                            state = itemState(item.status, completed),
                            turnId = parsed.eventTurnId,
                        ),
                    )
                }
            }
        }
        else -> Unit
    }
}

private fun applyDelta(
    fold: TranscriptFoldState,
    kind: String,
    eventId: String,
    delta: String,
    eventTurnId: String?,
) {
    when (kind) {
        "item/reasoning/delta", "item/reasoning/textDelta", "item/reasoning/summaryTextDelta" -> {
            val existing = fold.byIdRaw(eventId)
            if (existing == null) {
                fold.put(TranscriptItem(id = eventId, kind = TranscriptKind.ASSISTANT, text = "<think>$delta", streaming = true))
            } else if (existing.kind == TranscriptKind.ASSISTANT) {
                fold.appendReasoningDelta(eventId, delta)
            }
        }
        "item/agentMessage/delta" -> {
            val existing = fold.byIdRaw(eventId)
            if (existing == null) {
                val call = bareToolCall(delta)
                if (call != null) {
                    fold.put(
                        TranscriptItem(
                            id = eventId,
                            kind = TranscriptKind.TOOL,
                            title = "命令执行",
                            command = call.optStringOrEmpty("command"),
                            description = call.optStringOrEmpty("description"),
                            state = ToolState.RUNNING,
                            turnId = eventTurnId,
                            text = "工具执行中…",
                        ),
                    )
                    return
                }
                fold.put(TranscriptItem(id = eventId, kind = TranscriptKind.ASSISTANT, text = delta))
            } else if (existing.kind == TranscriptKind.ASSISTANT) {
                fold.appendTextDelta(eventId, delta)
            }
        }
        "item/commandExecution/outputDelta" -> {
            val existing = fold.byIdRaw(eventId)
            if (existing == null) {
                fold.put(
                    TranscriptItem(
                        id = eventId,
                        kind = TranscriptKind.TOOL,
                        title = "命令执行",
                        output = delta,
                        state = ToolState.RUNNING,
                        turnId = eventTurnId,
                        text = "工具执行中…",
                    ),
                )
            } else if (existing.kind == TranscriptKind.TOOL) {
                fold.appendOutputDelta(eventId, delta)
            }
        }
        "item/fileChange/outputDelta" -> {
            val existing = fold.byIdRaw(eventId)
            if (existing == null) {
                fold.put(
                    TranscriptItem(
                        id = eventId,
                        kind = TranscriptKind.TOOL,
                        title = "文件修改",
                        output = delta,
                        state = ToolState.RUNNING,
                        turnId = eventTurnId,
                        text = "工具执行中…",
                    ),
                )
            } else if (existing.kind == TranscriptKind.TOOL) {
                fold.appendOutputDelta(eventId, delta)
            }
        }
    }
}

private fun isDuplicateUserMessage(
    fold: TranscriptFoldState,
    text: String,
    eventTurnId: String?,
    incomingImages: List<MessageImageData> = emptyList(),
): Boolean {
    val effectiveTurnId = eventTurnId ?: fold.liveTurnId
    if (effectiveTurnId != null && effectiveTurnId in fold.promptedTurnIds) {
        if (incomingImages.isNotEmpty()) {
            val pos = fold.positions["user:$effectiveTurnId"]
            if (pos != null && fold.items[pos].images.isEmpty()) {
                val existing = fold.items[pos]
                fold.put(
                    existing.copy(
                        text = stripRedundantDehydratedImageLabels(existing.text, incomingImages),
                        images = incomingImages,
                    ),
                )
            }
        }
        return true
    }
    val lastUserIdx = fold.lastUserIdx
    if (lastUserIdx < 0 || fold.lastAssistantIdx > lastUserIdx) return false
    val lastUser = fold.items[lastUserIdx]
    if (!lastUser.id.startsWith("user:") && !lastUser.id.startsWith("pending:")) return false
    val trimmed = text.trim()
    val textMatch = trimmed.isNotEmpty() && lastUser.text.trim() == trimmed
    val dehydratedBackfillMatch =
        incomingImages.isNotEmpty() &&
            lastUser.images.isEmpty() &&
            stripRedundantDehydratedImageLabels(lastUser.text, incomingImages).trim() ==
            stripRedundantDehydratedImageLabels(text, incomingImages).trim()
    val sameImageOnly =
        trimmed.isEmpty() &&
            lastUser.text.trim().isEmpty() &&
            incomingImages.isNotEmpty() &&
            imageListFingerprint(lastUser.images) == imageListFingerprint(incomingImages)
    val dup = textMatch || dehydratedBackfillMatch || sameImageOnly
    if (dup && incomingImages.isNotEmpty() && lastUser.images.isEmpty()) {
        fold.put(
            lastUser.copy(
                text = stripRedundantDehydratedImageLabels(lastUser.text, incomingImages),
                images = incomingImages,
            ),
        )
    }
    return dup
}

private fun foldLegacyJsonEvent(fold: TranscriptFoldState, envelope: RemoteEvent) {
    if (envelope.event == null) return
    val kind = envelope.eventKind
    val params = envelope.paramsOf() ?: return
    val item = params.optJSONObject("item")
    val eventTurnId = extractEventTurnId(params)
    if (eventTurnId != null) fold.seenTurnIds.add(eventTurnId)
    val rawEventId = params.optNullableString("itemId") ?: item?.optNullableString("id").orEmpty()
    val scopeTurnId =
        eventTurnId
            ?: envelope.event?.optJSONObject("binding")?.optNullableString("current_turn_id")
            ?: fold.liveTurnId
    val eventId = scopedEventId(rawEventId, scopeTurnId)

    when (kind) {
        "turn/started" -> {
            val turn = params.optJSONObject("turn")?.optStringOrEmpty("id").orEmpty()
            if (turn.isNotEmpty()) fold.seenTurnIds.add(turn)
            fold.liveTurnId = turn.ifEmpty { null }
            fold.prompts[turn]?.let { prompt ->
                fold.promptedTurnIds.add(turn)
                val id = "user:$turn"
                val pos = fold.positions[id]
                val imgs = fold.promptImages[turn].orEmpty()
                if (pos == null) {
                    fold.put(TranscriptItem(id = id, kind = TranscriptKind.USER, text = prompt, images = imgs))
                } else {
                    val existing = fold.items[pos]
                    if (existing.streaming || (existing.images.isEmpty() && imgs.isNotEmpty())) {
                        fold.put(existing.copy(streaming = false, images = existing.images.ifEmpty { imgs }))
                    }
                }
            }
        }
        "turn/completed" -> {
            fold.liveTurnId = null
            fold.closeOpenThinking()
            fold.completeRunningTools()
        }
        "item/reasoning/delta", "item/reasoning/textDelta", "item/reasoning/summaryTextDelta" -> {
            if (eventId.isEmpty()) return
            val delta = params.optStringOrEmpty("delta").ifEmpty { params.optStringOrEmpty("text") }
            if (delta.isNotEmpty()) applyDelta(fold, kind, eventId, delta, eventTurnId)
        }
        "item/agentMessage/delta", "item/commandExecution/outputDelta", "item/fileChange/outputDelta" -> {
            if (eventId.isEmpty()) return
            val delta = params.optStringOrEmpty("delta")
            if (delta.isNotEmpty()) applyDelta(fold, kind, eventId, delta, eventTurnId)
        }
        "item/started", "item/completed" -> {
            if (eventId.isEmpty() || item == null) return
            val completed = kind == "item/completed"
            when (item.optStringOrEmpty("type")) {
                "userMessage" -> {
                    val text = textOf(item)
                    val imgs = parseMessageImagesJson(item.optJSONArray("images"))
                    val existingPos = fold.positions[eventId]
                    if (existingPos != null) {
                        val existing = fold.items[existingPos]
                        if (imgs.isNotEmpty() && existing.images.isEmpty()) {
                            fold.put(existing.copy(text = stripRedundantDehydratedImageLabels(existing.text, imgs), images = imgs))
                        }
                        return
                    }
                    if (text.isBlank() && imgs.isEmpty()) return
                    if (isDuplicateUserMessage(fold, text, eventTurnId, imgs)) return
                    val cleanText = if (imgs.isNotEmpty()) stripRedundantDehydratedImageLabels(text, imgs) else text
                    fold.put(TranscriptItem(id = eventId, kind = TranscriptKind.USER, text = cleanText, images = imgs))
                }
                "agentMessage" -> {
                    val existing = fold.byId(eventId)
                    if (existing != null && existing.kind != TranscriptKind.ASSISTANT) return
                    val text = item.optStringOrEmpty("text")
                    val call = bareToolCall(text)
                    if (call != null) {
                        fold.put(
                            TranscriptItem(
                                id = eventId,
                                kind = TranscriptKind.TOOL,
                                title = "命令执行",
                                command = call.optStringOrEmpty("command"),
                                description = call.optStringOrEmpty("description"),
                                state = if (completed) ToolState.COMPLETED else ToolState.RUNNING,
                                turnId = eventTurnId,
                                text = if (completed) "工具执行已完成" else "工具执行中…",
                            ),
                        )
                        return
                    }
                    if (text.isBlank() && existing == null) return
                    fold.put(
                        if (existing == null) TranscriptItem(id = eventId, kind = TranscriptKind.ASSISTANT, text = text)
                        else existing.copy(text = text.ifBlank { existing.text }, streaming = !completed, history = false),
                    )
                }
                "reasoning", "thinking" -> {
                    val failure = item.optStringOrEmpty("failureReason")
                    val existing = fold.byId(eventId)
                    val prevInner =
                        existing?.text
                            ?.removePrefix("<think>")
                            ?.removePrefix("<thinking>")
                            ?.removeSuffix("</think>")
                            ?.removeSuffix("</thinking>")
                            .orEmpty()
                    val text = failure.ifBlank { reasoningText(item).ifBlank { prevInner } }
                    if (text.isBlank()) return
                    val formatted =
                        when {
                            failure.isNotBlank() -> text
                            completed -> "<think>$text</think>"
                            else -> "<think>$text"
                        }
                    fold.put(TranscriptItem(id = eventId, kind = TranscriptKind.ASSISTANT, text = formatted, streaming = !completed, history = false))
                }
                "commandExecution" -> {
                    val command =
                        item.optNullableString("command")
                            ?: item.optNullableString("commandLine")
                            ?: item.optJSONObject("input")?.optNullableString("command")
                            ?: ""
                    val output =
                        item.optNullableString("aggregatedOutput")
                            ?: item.optNullableString("output")
                            ?: item.optNullableString("stdout")
                            ?: ""
                    val toolNameLabel = if (command.isBlank()) item.optStringOrEmpty("toolName").trim() else ""
                    val explicitBgFalse = item.has("background") && !item.optBoolean("background", false)
                    val isFailed = item.optStringOrEmpty("status").equals("failed", ignoreCase = true)
                    val isBgLaunch =
                        !explicitBgFalse &&
                            !isFailed &&
                            (item.optBoolean("background", false) || looksLikeBackgroundTaskOutput(output))
                    val effectiveCompleted = completed && !isBgLaunch
                    val toolState = if (isBgLaunch) ToolState.RUNNING else itemState(item, effectiveCompleted)
                    val existing = fold.byId(eventId)
                    if (existing != null) {
                        fold.put(
                            existing.copy(
                                title = if (command.isNotBlank()) "命令执行" else existing.title,
                                command = command.ifBlank { existing.command },
                                output = output.ifBlank { existing.output },
                                state = toolState,
                                text = if (effectiveCompleted) "工具执行已完成" else existing.text,
                                background = isBgLaunch || (!effectiveCompleted && existing.background),
                            ),
                        )
                        return
                    }
                    if (!fold.mergeRunningCommand(eventId, command, output, toolState, effectiveCompleted)) {
                        fold.put(
                            TranscriptItem(
                                id = eventId,
                                kind = TranscriptKind.TOOL,
                                title = toolNameLabel.ifBlank { "命令执行" },
                                command = command.ifBlank { null },
                                output = output.ifBlank { null },
                                state = toolState,
                                turnId = eventTurnId,
                                text = if (effectiveCompleted) "工具执行已完成" else "工具执行中…",
                                background = isBgLaunch,
                            ),
                        )
                    }
                }
                "toolCall", "functionCall", "mcpToolCall", "customToolCall", "tool" -> {
                    val existing = fold.byId(eventId)
                    val cmd = item.optStringOrEmpty("input").ifBlank { item.optStringOrEmpty("arguments").ifBlank { existing?.command.orEmpty() } }.ifBlank { null }
                    val freshOut = item.optStringOrEmpty("output")
                    val out = freshOut.ifBlank { existing?.output.orEmpty() }.ifBlank { null }
                    val explicitBgFalse = item.has("background") && !item.optBoolean("background", false)
                    val isFailed = item.optStringOrEmpty("status").equals("failed", ignoreCase = true)
                    val isBgLaunch =
                        !explicitBgFalse &&
                            !isFailed &&
                            (
                                item.optBoolean("background", false) ||
                                    (!completed && existing?.background == true) ||
                                    looksLikeBackgroundTaskOutput(freshOut)
                                )
                    val effectiveCompleted = completed && !isBgLaunch
                    val toolState = if (isBgLaunch) ToolState.RUNNING else itemState(item, effectiveCompleted)
                    fold.put(
                        TranscriptItem(
                            id = eventId,
                            kind = TranscriptKind.TOOL,
                            title = toolLabel(
                                item.optStringOrEmpty("server").ifBlank { null },
                                item.optStringOrEmpty("tool").ifBlank { item.optStringOrEmpty("name") }.ifBlank { item.optStringOrEmpty("toolName") }.ifBlank { null },
                            ),
                            command = cmd,
                            output = out,
                            state = toolState,
                            turnId = eventTurnId,
                            text = if (effectiveCompleted) "工具执行已完成" else "工具执行中…",
                            background = isBgLaunch,
                        ),
                    )
                }
                "fileChange", "fileChangeStart" -> {
                    val existing = fold.byId(eventId)
                    val (label, diff) = extractFileChangeDetails(item)
                    val out = item.optStringOrEmpty("output").ifBlank { existing?.output.orEmpty() }.ifBlank { null }
                    fold.put(
                        TranscriptItem(
                            id = eventId,
                            kind = TranscriptKind.TOOL,
                            title = label,
                            command = diff ?: existing?.command,
                            output = out,
                            state = itemState(item, completed),
                            turnId = eventTurnId,
                        ),
                    )
                }
            }
        }
    }
}
