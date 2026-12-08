package com.agentplatform.mobile.ui

import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.agentplatform.mobile.data.ExecutionState
import org.json.JSONArray
import org.json.JSONObject

internal enum class PlanStepStatus {
    COMPLETED,
    IN_PROGRESS,
    PENDING,
    FAILED,
    SKIPPED,
}

internal data class PlanStepEntry(
    val title: String,
    val status: PlanStepStatus,
)

internal fun normalizePlanStepStatus(raw: String?): PlanStepStatus =
    when (raw?.trim()?.lowercase()) {
        "done", "completed" -> PlanStepStatus.COMPLETED
        "in_progress", "inprogress", "running" -> PlanStepStatus.IN_PROGRESS
        "failed", "error" -> PlanStepStatus.FAILED
        "skipped" -> PlanStepStatus.SKIPPED
        else -> PlanStepStatus.PENDING
    }

internal fun looksLikeBackgroundTaskOutput(raw: String?): Boolean {
    if (raw.isNullOrBlank()) return false
    return raw.contains("Tool is running as a background task", ignoreCase = true) ||
        raw.contains("Command running in background", ignoreCase = true) ||
        raw.contains("running in the background", ignoreCase = true) ||
        raw.contains("Async agent launched", ignoreCase = true) ||
        (raw.contains("Process running with session ID ", ignoreCase = true) &&
            !raw.contains("Process exited with code ", ignoreCase = true))
}

internal fun formatElapsedCompact(seconds: Long): String {
    val s = seconds.coerceAtLeast(0L)
    return when {
        s < 60L -> "${s}s"
        s < 3600L -> "${s / 60L}m ${s % 60L}s"
        else -> "${s / 3600L}h ${(s % 3600L) / 60L}m"
    }
}

private fun basenameOf(path: String): String {
    val clean = path.trim().trim('"', '\'').trimEnd('/', '\\')
    val idx = clean.lastIndexOfAny(charArrayOf('/', '\\'))
    return if (idx >= 0 && idx + 1 < clean.length) clean.substring(idx + 1) else clean
}

private fun isRedactedPlaceholder(raw: String?): Boolean {
    val t = raw?.trim().orEmpty()
    return t.isEmpty() ||
        t.equals("[local_path_redacted]", ignoreCase = true) ||
        t == "（本机路径已隐藏）" ||
        t == "(本机路径已隐藏)" ||
        t.contains("[local_path_redacted]", ignoreCase = true)
}

private fun sanitizeArg(raw: String?): String? = raw?.trim()?.takeUnless(::isRedactedPlaceholder)

private fun softenLeadingWord(text: String): String {
    val trimmed = text.trim()
    if (trimmed.length >= 2 && trimmed[0].isUpperCase() && trimmed[1].isLowerCase()) {
        return trimmed[0].lowercaseChar() + trimmed.substring(1)
    }
    return trimmed
}

private fun compactInlinePhrase(raw: String, maxChars: Int = 52): String {
    val oneLine = raw.lineSequence().map { it.trim() }.firstOrNull { it.isNotEmpty() }.orEmpty()
    val collapsed = oneLine.replace(Regex("\\s+"), " ")
    return if (collapsed.length > maxChars) collapsed.take(maxChars - 1).trimEnd() + "…" else collapsed
}

private fun extractJsonStringArg(raw: String?, keys: List<String>): String? {
    if (raw.isNullOrBlank()) return null
    val s = raw.indexOf('{')
    val e = raw.lastIndexOf('}')
    if (s < 0 || e <= s) return null
    val obj = runCatching { JSONObject(raw.substring(s, e + 1)) }.getOrNull() ?: return null
    for (k in keys) {
        val v = obj.optString(k, "").trim().trim('"')
        if (v.isNotEmpty()) return v
    }
    return null
}

private fun extractDiffFileName(raw: String?): String? {
    if (raw.isNullOrBlank()) return null
    for (line in raw.lineSequence()) {
        val t = line.trim()
        when {
            t.startsWith("+++ b/") -> return basenameOf(t.removePrefix("+++ b/"))
            t.startsWith("+++ ") && t != "+++ /dev/null" -> return basenameOf(t.removePrefix("+++ "))
            t.startsWith("*** Update File: ") -> return basenameOf(t.removePrefix("*** Update File: "))
            t.startsWith("*** Add File: ") -> return basenameOf(t.removePrefix("*** Add File: "))
        }
    }
    return null
}

/**
 * Formats a live or running tool item from any agent (Antigravity, Claude Code, Codex, ACP)
 * into a concise desktop-style action phrase, e.g.:
 * - `Running locate agenthub remote.db path`
 * - `Editing inspect_db_session.py`
 * - `Reading Motion.kt`
 * - `Searching routeLayerRank`
 */
internal fun formatToolActionPhrase(item: TranscriptItem): String? {
    if (item.kind != TranscriptKind.TOOL) return null
    val rawTitle = item.title?.trim().orEmpty()
    val colonIdx = rawTitle.indexOf(':')
    val headName = (if (colonIdx > 0) rawTitle.substring(0, colonIdx) else rawTitle).trim()
    val inlineArg = if (colonIdx > 0) rawTitle.substring(colonIdx + 1).trim() else ""
    val toolKey = headName.lowercase()
    val desc = sanitizeArg(item.description)
    val cmd = item.command?.trim()?.takeIf { it.isNotEmpty() }
    val cleanInlineArg = sanitizeArg(inlineArg)

    if (toolKey == "update_focus") {
        val focus = desc ?: cleanInlineArg ?: sanitizeArg(extractJsonStringArg(cmd ?: item.text, listOf("focus")))
        return focus?.let { compactInlinePhrase(it) }
    }
    if (toolKey in setOf("update_steps", "todowrite", "todo_write", "update_plan") || rawTitle.contains("更新执行步骤")) {
        return "Updating steps"
    }
    if (toolKey in setOf("edit_file", "write_file", "edit", "write", "multiedit", "notebookedit", "replace_file_content", "multi_replace_file_content", "apply_patch") ||
        rawTitle.startsWith("文件修改")
    ) {
        val fromTitle = sanitizeArg(rawTitle.substringAfter("·", ""))
        val file =
            fromTitle
                ?: sanitizeArg(extractDiffFileName(cmd))
                ?: sanitizeArg(extractJsonStringArg(cmd, listOf("Path", "TargetFile", "file_path", "path", "notebook_path")))?.let(::basenameOf)?.takeUnless(::isRedactedPlaceholder)
                ?: desc?.let(::basenameOf)?.takeUnless(::isRedactedPlaceholder)
                ?: cleanInlineArg?.let(::basenameOf)?.takeUnless(::isRedactedPlaceholder)
        return if (!file.isNullOrBlank()) "Editing ${compactInlinePhrase(file, 40)}" else "Editing files"
    }
    if (toolKey in setOf("read_file", "view_file", "read", "view_file_outline", "view_code_item")) {
        val file =
            sanitizeArg(extractJsonStringArg(cmd, listOf("Path", "AbsolutePath", "file_path", "path")))?.let(::basenameOf)?.takeUnless(::isRedactedPlaceholder)
                ?: desc?.let(::basenameOf)?.takeUnless(::isRedactedPlaceholder)
                ?: cleanInlineArg?.let(::basenameOf)?.takeUnless(::isRedactedPlaceholder)
        return if (!file.isNullOrBlank()) "Reading ${compactInlinePhrase(file, 40)}" else "Reading files"
    }
    if (toolKey in setOf("grep_search", "find_by_name", "grep", "glob", "list_dir", "search_web", "websearch", "search")) {
        val q =
            desc
                ?: sanitizeArg(extractJsonStringArg(cmd, listOf("query", "Query", "pattern", "Pattern", "SearchDirectory")))
                ?: cleanInlineArg
        return if (!q.isNullOrBlank()) "Searching ${compactInlinePhrase(q, 42)}" else "Searching"
    }
    if (toolKey in setOf("read_url_content", "webfetch", "fetch")) {
        val url = desc ?: sanitizeArg(extractJsonStringArg(cmd, listOf("url", "Url"))) ?: cleanInlineArg
        return if (!url.isNullOrBlank()) "Fetching ${compactInlinePhrase(url, 42)}" else "Fetching page"
    }
    if (toolKey in setOf("invoke_subagent", "agent", "task")) {
        val target = desc ?: sanitizeArg(extractJsonStringArg(cmd, listOf("Role", "description", "prompt"))) ?: cleanInlineArg
        return if (!target.isNullOrBlank()) "Running ${compactInlinePhrase(softenLeadingWord(target), 46)}" else "Running subagent"
    }
    if (toolKey in setOf("run_command", "bash", "bashtool", "shell", "exec_command", "terminal", "powershell") ||
        rawTitle == "命令执行"
    ) {
        val summary =
            desc
                ?: sanitizeArg(extractJsonStringArg(cmd, listOf("toolSummary", "description")))
                ?: cleanInlineArg
                ?: sanitizeArg(cmd)
        if (!summary.isNullOrBlank()) {
            return "Running ${compactInlinePhrase(softenLeadingWord(summary), 48)}"
        }
        return "Running command"
    }
    val fallback = desc ?: cleanInlineArg ?: sanitizeArg(headName)?.takeIf { it != "工具调用" }
    return fallback?.let { "Running ${compactInlinePhrase(softenLeadingWord(it), 48)}" }
}

internal fun parsePlanStepsFromToolItem(item: TranscriptItem): List<PlanStepEntry> {
    if (item.kind != TranscriptKind.TOOL) return emptyList()
    val rawTitle = item.title?.trim()?.lowercase().orEmpty()
    val isStepTool =
        rawTitle.startsWith("update_steps") ||
            rawTitle.startsWith("todowrite") ||
            rawTitle.startsWith("todo_write") ||
            rawTitle.startsWith("update_plan") ||
            rawTitle.contains("更新执行步骤") ||
            rawTitle.contains("待办")
    val candidate = item.command?.trim().orEmpty().ifBlank { item.text.trim() }
    if (!isStepTool && !candidate.contains("\"steps\"") && !candidate.contains("\"todos\"") && !candidate.contains("\"plan\"")) {
        return emptyList()
    }
    val jsonStart = candidate.indexOf('{')
    val jsonEnd = candidate.lastIndexOf('}')
    if (jsonStart < 0 || jsonEnd <= jsonStart) return emptyList()
    val obj = runCatching { JSONObject(candidate.substring(jsonStart, jsonEnd + 1)) }.getOrNull() ?: return emptyList()
    val rawArray: JSONArray? =
        listOf("steps", "todos", "plan").firstNotNullOfOrNull { key ->
            val direct = obj.optJSONArray(key)
            if (direct != null) {
                direct
            } else {
                val asStr = obj.optString(key, "").trim()
                if (asStr.startsWith("[")) runCatching { JSONArray(asStr) }.getOrNull() else null
            }
        }
    if (rawArray == null || rawArray.length() == 0) return emptyList()
    val out = ArrayList<PlanStepEntry>(rawArray.length())
    for (i in 0 until rawArray.length()) {
        val entry = rawArray.optJSONObject(i) ?: continue
        val title =
            entry.optString("title", "")
                .ifBlank { entry.optString("step", "") }
                .ifBlank { entry.optString("content", "") }
                .trim()
        if (title.isEmpty()) continue
        out.add(PlanStepEntry(title = title, status = normalizePlanStepStatus(entry.optString("status", "pending"))))
    }
    return out
}

internal fun extractLivePlanSteps(
    blocks: List<ConversationBlock>,
    eventSteps: List<PlanStepEntry>,
    turnLive: Boolean,
): List<PlanStepEntry> {
    var parsedFromTools: List<PlanStepEntry> = emptyList()
    val lastUserIdx =
        blocks.indexOfLast { it is ConversationBlock.Single && it.item.kind == TranscriptKind.USER }
    val scanStart = if (lastUserIdx >= 0) lastUserIdx + 1 else 0
    for (i in scanStart until blocks.size) {
        when (val block = blocks[i]) {
            is ConversationBlock.Activity -> {
                for (item in block.items) {
                    val parsed = parsePlanStepsFromToolItem(item)
                    if (parsed.isNotEmpty()) parsedFromTools = parsed
                }
            }
            is ConversationBlock.Single -> {
                val parsed = parsePlanStepsFromToolItem(block.item)
                if (parsed.isNotEmpty()) parsedFromTools = parsed
            }
        }
    }
    val resolved = if (eventSteps.isNotEmpty()) eventSteps else parsedFromTools
    if (resolved.isEmpty()) return emptyList()
    val hasActiveStep = resolved.any { it.status == PlanStepStatus.IN_PROGRESS || it.status == PlanStepStatus.PENDING }
    return if (turnLive || hasActiveStep) resolved else emptyList()
}

internal fun extractRunningBackgroundTasks(blocks: List<ConversationBlock>): List<TranscriptItem> {
    val tasks = ArrayList<TranscriptItem>(2)
    fun consider(item: TranscriptItem) {
        if (item.kind == TranscriptKind.TOOL &&
            item.state == ToolState.RUNNING &&
            (item.background || looksLikeBackgroundTaskOutput(item.output ?: item.text))
        ) {
            tasks.add(item)
        }
    }
    for (block in blocks) {
        when (block) {
            is ConversationBlock.Activity -> block.items.forEach(::consider)
            is ConversationBlock.Single -> consider(block.item)
        }
    }
    return tasks
}

internal fun collectCurrentTurnTools(blocks: List<ConversationBlock>): List<TranscriptItem> {
    val lastUserIdx =
        blocks.indexOfLast { it is ConversationBlock.Single && it.item.kind == TranscriptKind.USER }
    val scanStart = if (lastUserIdx >= 0) lastUserIdx + 1 else 0
    val tools = ArrayList<TranscriptItem>(8)
    for (i in scanStart until blocks.size) {
        when (val block = blocks[i]) {
            is ConversationBlock.Activity -> block.items.filterTo(tools) { it.kind == TranscriptKind.TOOL }
            is ConversationBlock.Single -> if (block.item.kind == TranscriptKind.TOOL) tools.add(block.item)
        }
    }
    return tools
}

internal fun resolveLiveTurnStatusText(
    interrupting: Boolean,
    statusHint: String?,
    hasRunningTool: Boolean,
    hasActivitySinceUser: Boolean,
): String =
    when {
        interrupting -> "Stopping…"
        !statusHint.isNullOrBlank() -> "Reconnecting…"
        hasRunningTool || hasActivitySinceUser -> "Working"
        else -> "Thinking"
    }

internal fun resolveLiveActivityLabel(
    blocks: List<ConversationBlock>,
    interrupting: Boolean,
    statusHint: String?,
    hasActivitySinceUser: Boolean,
): String {
    if (interrupting) return "Stopping…"
    if (!statusHint.isNullOrBlank()) return "Reconnecting…"
    val turnTools = collectCurrentTurnTools(blocks)
    val runningFg =
        turnTools.lastOrNull {
            it.state == ToolState.RUNNING &&
                !it.background &&
                !looksLikeBackgroundTaskOutput(it.output ?: it.text)
        }
    if (runningFg != null) {
        formatToolActionPhrase(runningFg)?.let { return it }
    }
    val latestFocus =
        turnTools.lastOrNull { it.title?.trim()?.lowercase()?.startsWith("update_focus") == true }
    if (latestFocus != null) {
        formatToolActionPhrase(latestFocus)?.let { return it }
    }
    return resolveLiveTurnStatusText(
        interrupting = false,
        statusHint = null,
        hasRunningTool = turnTools.any { it.state == ToolState.RUNNING },
        hasActivitySinceUser = hasActivitySinceUser || turnTools.isNotEmpty(),
    )
}

/**
 * True while the newest user prompt is still being delivered to the Runner
 * (local optimistic bubble or unreceipted `pending:` command with no server
 * execution yet). Prevents showing premature "Working 3s" timers before send completes.
 */
internal fun isAwaitingPromptDelivery(
    state: ExecutionState,
    hasPendingOptimistic: Boolean,
    blocks: List<ConversationBlock>,
): Boolean {
    if (state == ExecutionState.RUNNING) return false
    if (hasPendingOptimistic) return true
    val lastBlock = blocks.lastOrNull() as? ConversationBlock.Single ?: return false
    return lastBlock.item.kind == TranscriptKind.USER && lastBlock.item.id.startsWith("pending:")
}

/**
 * Isolates current-turn tool/activity scanning from the previous turn while an
 * optimistic prompt has not yet landed in server-backed [activityBlocks].
 */
internal fun resolveCurrentTurnScopeBlocks(
    activityBlocks: List<ConversationBlock>,
    hasPendingOptimistic: Boolean,
): List<ConversationBlock> = if (hasPendingOptimistic) emptyList() else activityBlocks

/**
 * Computes linear-gradient start/end X coordinates scaled to the actual rendered
 * text width so the shimmer sweep crosses 100% of short and long labels alike.
 */
internal fun computeShimmerGradientBounds(
    textWidthPx: Float,
    progress: Float,
    minBandHalfPx: Float,
    maxBandHalfPx: Float,
): Pair<Float, Float> {
    val safeMin = minBandHalfPx.coerceAtLeast(1f)
    val safeMax = maxBandHalfPx.coerceAtLeast(safeMin)
    val effectiveWidth = maxOf(textWidthPx, safeMin * 2f)
    val bandHalf = (effectiveWidth * 0.28f).coerceIn(safeMin, safeMax)
    val t = progress.coerceIn(0f, 1f)
    val centerPx = -bandHalf + t * (effectiveWidth + bandHalf * 2f)
    return (centerPx - bandHalf) to (centerPx + bandHalf)
}

/**
 * Bare inline text with a subtle horizontal Text Shimmer highlight sweep
 * scaled to the measured text width.
 * Follows ui-design Rule 15: no wrapper card, no border, no bouncing dots, no floating window.
 */
@Composable
internal fun TextShimmerLabel(
    text: String,
    modifier: Modifier = Modifier,
    style: TextStyle = MaterialTheme.typography.bodyMedium.copy(fontSize = 14.sp, fontWeight = FontWeight.Medium),
    baseColor: Color = MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.68f),
    highlightColor: Color = MaterialTheme.colorScheme.onSurface,
) {
    val density = LocalDensity.current
    val minBandHalfPx = with(density) { 36.dp.toPx() }
    val maxBandHalfPx = with(density) { 96.dp.toPx() }
    val fallbackWidthPx = with(density) { 140.dp.toPx() }
    var measuredWidthPx by remember { mutableFloatStateOf(0f) }
    val transition = rememberInfiniteTransition(label = "text_shimmer")
    val progress by
        transition.animateFloat(
            initialValue = 0f,
            targetValue = 1f,
            animationSpec =
                infiniteRepeatable(
                    animation = tween(durationMillis = 1650, easing = LinearEasing),
                    repeatMode = RepeatMode.Restart,
                ),
            label = "shimmer_sweep",
        )
    val (startX, endX) =
        computeShimmerGradientBounds(
            textWidthPx = if (measuredWidthPx > 0f) measuredWidthPx else fallbackWidthPx,
            progress = progress,
            minBandHalfPx = minBandHalfPx,
            maxBandHalfPx = maxBandHalfPx,
        )
    val brush =
        Brush.linearGradient(
            colors = listOf(baseColor, baseColor, highlightColor, baseColor, baseColor),
            start = Offset(startX, 0f),
            end = Offset(endX, 0f),
        )
    Text(
        text = text,
        style = style.copy(brush = brush),
        maxLines = 1,
        overflow = TextOverflow.Ellipsis,
        modifier = modifier.onSizeChanged { if (it.width > 0) measuredWidthPx = it.width.toFloat() },
    )
}

@Composable
internal fun LiveTurnStatusRow(
    label: String,
    elapsedText: String? = null,
    interrupting: Boolean = false,
    retrying: Boolean = false,
    shimmer: Boolean = true,
    onClick: (() -> Unit)? = null,
    modifier: Modifier = Modifier,
) {
    val baseTint =
        when {
            interrupting -> OrcaColors.accentRed.copy(alpha = 0.72f)
            retrying -> OrcaColors.accentAmber.copy(alpha = 0.78f)
            else -> MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.64f)
        }
    val highlightTint =
        when {
            interrupting -> OrcaColors.accentRed
            retrying -> OrcaColors.accentAmber
            else -> MaterialTheme.colorScheme.onSurface
        }
    val mutedInk = MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.68f)
    val labelStyle = MaterialTheme.typography.bodyMedium.copy(fontSize = 14.sp, fontWeight = FontWeight.Medium)
    Row(
        modifier =
            modifier
                .clip(RoundedCornerShape(8.dp))
                .then(
                    if (onClick != null) Modifier.clickable(role = Role.Button, onClick = onClick)
                    else Modifier,
                )
                .padding(vertical = 5.dp, horizontal = 2.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        if (shimmer) {
            TextShimmerLabel(
                text = label,
                style = labelStyle,
                baseColor = baseTint,
                highlightColor = highlightTint,
                modifier = Modifier.weight(1f, fill = false),
            )
        } else {
            Text(
                text = label,
                style = labelStyle,
                color = baseTint,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f, fill = false),
            )
        }
        if (!elapsedText.isNullOrBlank()) {
            Text(
                text = elapsedText,
                style =
                    MaterialTheme.typography.bodySmall.copy(
                        fontSize = 13.sp,
                        fontFeatureSettings = "tnum",
                    ),
                color = mutedInk,
                maxLines = 1,
                softWrap = false,
            )
        }
        if (onClick != null) {
            Text(
                text = "›",
                style = MaterialTheme.typography.bodySmall.copy(fontSize = 14.sp),
                color = mutedInk,
                maxLines = 1,
            )
        }
    }
}

@Composable
internal fun LivePlanChecklist(
    steps: List<PlanStepEntry>,
    modifier: Modifier = Modifier,
) {
    if (steps.isNotEmpty()) {
        val transition = rememberInfiniteTransition(label = "plan_step_pulse")
        val pulseAlpha by
            transition.animateFloat(
                initialValue = 0.35f,
                targetValue = 1f,
                animationSpec =
                    infiniteRepeatable(
                        animation = tween(durationMillis = 760, easing = LinearEasing),
                        repeatMode = RepeatMode.Reverse,
                    ),
                label = "plan_pulse_alpha",
            )
        val primaryInk = MaterialTheme.colorScheme.onSurface
        val mutedInk = MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.72f)
        Surface(
            modifier = modifier.fillMaxWidth(),
            shape = RoundedCornerShape(12.dp),
            color = Color.Transparent,
            border = BorderStroke(0.75.dp, OrcaColors.borderSubtle),
        ) {
            Column(
                modifier = Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 10.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                steps.forEach { step ->
                    val isCurrent = step.status == PlanStepStatus.IN_PROGRESS
                    val tint =
                        when (step.status) {
                            PlanStepStatus.IN_PROGRESS -> primaryInk
                            PlanStepStatus.FAILED -> OrcaColors.accentRed
                            else -> mutedInk
                        }
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        PlanStepGlyph(
                            status = step.status,
                            tint = tint,
                            pulseAlpha = pulseAlpha,
                        )
                        Text(
                            text = step.title,
                            style =
                                MaterialTheme.typography.bodySmall.copy(
                                    fontSize = 13.sp,
                                    fontWeight = if (isCurrent) FontWeight.Medium else FontWeight.Normal,
                                    textDecoration =
                                        if (step.status == PlanStepStatus.SKIPPED) TextDecoration.LineThrough
                                        else TextDecoration.None,
                                ),
                            color = tint,
                            maxLines = 2,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun PlanStepGlyph(
    status: PlanStepStatus,
    tint: Color,
    pulseAlpha: Float,
) {
    Canvas(modifier = Modifier.size(14.dp)) {
        val stroke = 1.35.dp.toPx()
        val r = size.minDimension * 0.42f
        val cx = size.width / 2f
        val cy = size.height / 2f
        when (status) {
            PlanStepStatus.COMPLETED -> {
                drawCircle(color = tint, radius = r, center = Offset(cx, cy), style = Stroke(width = stroke))
                val check =
                    androidx.compose.ui.graphics.Path().apply {
                        moveTo(cx - r * 0.42f, cy + r * 0.02f)
                        lineTo(cx - r * 0.10f, cy + r * 0.34f)
                        lineTo(cx + r * 0.44f, cy - r * 0.30f)
                    }
                drawPath(
                    path = check,
                    color = tint,
                    style = Stroke(width = stroke, cap = StrokeCap.Round, join = StrokeJoin.Round),
                )
            }
            PlanStepStatus.IN_PROGRESS -> {
                val dotR = 1.35.dp.toPx()
                val dx = 2.4.dp.toPx()
                val dy = 2.4.dp.toPx()
                drawCircle(color = tint.copy(alpha = pulseAlpha), radius = dotR, center = Offset(cx - dx, cy - dy))
                drawCircle(color = tint.copy(alpha = 1.35f - pulseAlpha), radius = dotR, center = Offset(cx + dx, cy - dy))
                drawCircle(color = tint.copy(alpha = 1.35f - pulseAlpha), radius = dotR, center = Offset(cx - dx, cy + dy))
                drawCircle(color = tint.copy(alpha = pulseAlpha), radius = dotR, center = Offset(cx + dx, cy + dy))
            }
            PlanStepStatus.FAILED -> {
                val d = r * 0.55f
                drawLine(color = tint, start = Offset(cx - d, cy - d), end = Offset(cx + d, cy + d), strokeWidth = stroke, cap = StrokeCap.Round)
                drawLine(color = tint, start = Offset(cx + d, cy - d), end = Offset(cx - d, cy + d), strokeWidth = stroke, cap = StrokeCap.Round)
            }
            PlanStepStatus.SKIPPED -> {
                drawLine(color = tint, start = Offset(cx - r * 0.55f, cy), end = Offset(cx + r * 0.55f, cy), strokeWidth = stroke, cap = StrokeCap.Round)
            }
            PlanStepStatus.PENDING -> {
                drawCircle(color = tint, radius = r, center = Offset(cx, cy), style = Stroke(width = stroke))
            }
        }
    }
}

internal fun formatBackgroundTasksLabel(
    tasks: List<TranscriptItem>,
    prefixBackground: Boolean = false,
): String {
    val raw =
        if (tasks.size == 1) {
            formatToolActionPhrase(tasks[0]) ?: "1 task running"
        } else {
            "${tasks.size} tasks running"
        }
    return if (prefixBackground) "后台 · $raw" else raw
}

@Composable
internal fun RunningBackgroundTasksStrip(
    tasks: List<TranscriptItem>,
    elapsedText: String? = null,
    prefixBackground: Boolean = false,
    onOpenTasks: () -> Unit,
    modifier: Modifier = Modifier,
) {
    if (tasks.isNotEmpty()) {
        LiveTurnStatusRow(
            label = formatBackgroundTasksLabel(tasks, prefixBackground = prefixBackground),
            elapsedText = elapsedText,
            onClick = onOpenTasks,
            modifier = modifier,
        )
    }
}
