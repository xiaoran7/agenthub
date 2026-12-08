package com.agentplatform.mobile.ui

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.tween
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkVertically
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp

internal data class TurnDiffFileEntry(
    val path: String,
    val displayName: String,
    val parentHint: String,
    val added: Int,
    val removed: Int,
    val diffs: List<String>,
)

internal data class TurnDiffSummary(
    val files: List<TurnDiffFileEntry>,
    val totalAdded: Int,
    val totalRemoved: Int,
)

private val DIFF_PLUS_PATH = Regex("""^\+\+\+\s+(?:b/)?(.+)$""")
private val DIFF_PATCH_FILE = Regex("""^\*\*\*\s+(?:Update|Add|Delete)\s+File:\s+(.+)$""")

internal fun extractDiffTargetPath(formatted: FormattedToolActivity, diff: String): String {
    formatted.params.firstOrNull { it.label == "文件路径" || it.label == "目标文件" }
        ?.value?.trim()?.takeIf { it.isNotEmpty() && !it.contains("[local_path_redacted]") }
        ?.let { return it }
    for (line in diff.lineSequence().take(24)) {
        val trimmed = line.trim()
        DIFF_PATCH_FILE.matchEntire(trimmed)?.groupValues?.getOrNull(1)?.trim()
            ?.takeIf { it.isNotEmpty() && it != "/dev/null" }
            ?.let { return it }
        DIFF_PLUS_PATH.matchEntire(trimmed)?.groupValues?.getOrNull(1)?.trim()
            ?.takeIf { it.isNotEmpty() && it != "/dev/null" }
            ?.let { return it }
    }
    formatted.subtitle?.trim()
        ?.takeIf {
            it.isNotEmpty() &&
                !it.contains("[local_path_redacted]") &&
                !it.startsWith("---") &&
                !it.startsWith("+++") &&
                !it.startsWith("@@") &&
                !it.startsWith("***") &&
                (it.contains('/') || it.contains('\\') || it.contains('.'))
        }
        ?.let { return it }
    return formatted.title.ifBlank { "文件变更" }
}

private fun splitFileDisplay(rawPath: String): Pair<String, String> {
    val norm = rawPath.replace('\\', '/').trimEnd('/')
    val idx = norm.lastIndexOf('/')
    if (idx < 0) return norm to ""
    val name = norm.substring(idx + 1).ifBlank { norm }
    val parent = norm.substring(0, idx)
    val shortParent =
        parent.split('/').filter { it.isNotBlank() }.takeLast(2).joinToString("/")
    return name to shortParent
}

/**
 * Aggregates all file-edit diff payloads within a tool activity group into a
 * per-file rollup matching Orca's TurnDiffRollup semantics.
 */
internal fun buildTurnDiffRollup(items: List<TranscriptItem>): TurnDiffSummary? {
    val byPath = LinkedHashMap<String, MutableList<Pair<String, Pair<Int, Int>>>>()
    for (item in items) {
        if (item.kind != TranscriptKind.TOOL) continue
        val formatted = formatToolActivity(item)
        val rawDiff = formatted.diff ?: continue
        val normalized = normalizeDiffText(rawDiff).trim()
        if (normalized.isEmpty()) continue
        val stats = formatted.diffStats ?: computeDiffLineCountsSimple(normalized)
        val path = extractDiffTargetPath(formatted, normalized)
        byPath.getOrPut(path) { ArrayList(2) }.add(normalized to stats)
    }
    if (byPath.isEmpty()) return null
    var totalAdded = 0
    var totalRemoved = 0
    val files =
        byPath.entries.map { (path, edits) ->
            val added = edits.sumOf { it.second.first }
            val removed = edits.sumOf { it.second.second }
            totalAdded += added
            totalRemoved += removed
            val (name, parent) = splitFileDisplay(path)
            TurnDiffFileEntry(
                path = path,
                displayName = name,
                parentHint = parent,
                added = added,
                removed = removed,
                diffs = edits.map { it.first },
            )
        }
    return TurnDiffSummary(files = files, totalAdded = totalAdded, totalRemoved = totalRemoved)
}

private fun computeDiffLineCountsSimple(diff: String): Pair<Int, Int> {
    var added = 0
    var removed = 0
    for (line in diff.lineSequence()) {
        when {
            line.startsWith("+") && !line.startsWith("+++") -> added += 1
            line.startsWith("-") && !line.startsWith("---") -> removed += 1
        }
    }
    return added to removed
}

/**
 * Compact natural-language summary of a tool group ("读取 3 个文件 · 修改 2 个文件 · 执行 1 条命令")
 * modeled on Orca's `nativeChatToolRunSentence`.
 */
internal fun summarizeActivitySentence(items: List<TranscriptItem>): String {
    val tools = items.filter { it.kind == TranscriptKind.TOOL }
    if (tools.isEmpty()) {
        val thinkingLive = items.any { it.kind == TranscriptKind.ASSISTANT && it.streaming }
        return if (thinkingLive) "正在思考…" else "思考摘要"
    }
    var reads = 0
    var edits = 0
    var commands = 0
    var searches = 0
    var webs = 0
    var subagents = 0
    var other = 0
    var running = 0
    var failed = 0
    for (item in tools) {
        if (item.state == ToolState.RUNNING) running += 1
        if (item.state == ToolState.FAILED) failed += 1
        when (formatToolActivity(item).category) {
            ToolCategory.FILE_READ -> reads += 1
            ToolCategory.FILE_EDIT -> edits += 1
            ToolCategory.COMMAND -> commands += 1
            ToolCategory.SEARCH -> searches += 1
            ToolCategory.WEB -> webs += 1
            ToolCategory.SUBAGENT -> subagents += 1
            ToolCategory.FOCUS, ToolCategory.MCP, ToolCategory.OTHER -> other += 1
        }
    }
    val parts = ArrayList<String>(4)
    if (reads > 0) parts.add("读取 $reads 个文件")
    if (edits > 0) parts.add("修改 $edits 处文件")
    if (commands > 0) parts.add("执行 $commands 条命令")
    if (searches > 0) parts.add("搜索 $searches 次")
    if (webs > 0) parts.add("联网检索 $webs 次")
    if (subagents > 0) parts.add("子代理 $subagents 次")
    if (other > 0 && parts.size < 3) parts.add("$other 项操作")
    val head =
        if (parts.isEmpty()) "执行了 ${tools.size} 项操作"
        else parts.take(3).joinToString(" · ")
    return buildString {
        append(head)
        if (running > 0) append(" · 进行中")
        if (failed > 0) append(" · $failed 项失败")
    }
}

@Composable
internal fun TurnDiffRollupBar(
    summary: TurnDiffSummary,
    onOpen: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val colors = MaterialTheme.colorScheme
    Surface(
        onClick = onOpen,
        modifier = modifier.fillMaxWidth().padding(top = 4.dp),
        shape = RoundedCornerShape(12.dp),
        color = OrcaColors.bgRaised.copy(alpha = 0.50f),
        border = BorderStroke(1.dp, OrcaColors.borderSubtle),
    ) {
        Row(
            modifier = Modifier.fillMaxWidth().heightIn(min = 40.dp).padding(horizontal = 12.dp, vertical = 7.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Text(
                text = "修改了 ${summary.files.size} 个文件",
                modifier = Modifier.weight(1f),
                style = MaterialTheme.typography.bodySmall.copy(fontWeight = FontWeight.Medium),
                color = colors.onSurface,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            if (summary.totalAdded > 0) {
                Text(
                    text = "+${summary.totalAdded}",
                    style = OrcaType.mono.copy(fontWeight = FontWeight.SemiBold),
                    color = OrcaColors.accentGreen,
                )
            }
            if (summary.totalRemoved > 0) {
                Text(
                    text = "-${summary.totalRemoved}",
                    style = OrcaType.mono.copy(fontWeight = FontWeight.SemiBold),
                    color = OrcaColors.accentRed,
                )
            }
            OrcaChevronRight(colors.onSurfaceVariant, 13.dp)
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun TurnDiffSheet(
    summary: TurnDiffSummary,
    onDismiss: () -> Unit,
) {
    val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)
    val colors = MaterialTheme.colorScheme
    ModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = sheetState,
        containerColor = colors.surface,
        shape = RoundedCornerShape(topStart = 28.dp, topEnd = 28.dp),
    ) {
        Column(
            modifier =
                Modifier
                    .fillMaxWidth()
                    .navigationBarsPadding()
                    .padding(bottom = OrcaSpace.md),
        ) {
            Row(
                modifier = Modifier.fillMaxWidth().padding(horizontal = OrcaSpace.lg, vertical = OrcaSpace.xs),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Column(modifier = Modifier.weight(1f)) {
                    Text(
                        text = "本轮文件变更",
                        style = MaterialTheme.typography.titleMedium.copy(fontWeight = FontWeight.SemiBold),
                        color = colors.onSurface,
                    )
                    Text(
                        text = "共 ${summary.files.size} 个文件 · +${summary.totalAdded} / -${summary.totalRemoved}",
                        style = MaterialTheme.typography.bodySmall,
                        color = colors.onSurfaceVariant,
                    )
                }
            }
            LazyColumn(
                modifier = Modifier.fillMaxWidth().heightIn(max = 520.dp),
                contentPadding = PaddingValues(horizontal = OrcaSpace.lg, vertical = OrcaSpace.sm),
                verticalArrangement = Arrangement.spacedBy(OrcaSpace.sm),
            ) {
                items(summary.files, key = { it.path }) { file ->
                    TurnDiffFileCard(file = file, initiallyExpanded = summary.files.size == 1)
                }
                item(key = "turn-diff-bottom-pad") { Spacer(Modifier.height(OrcaSpace.md)) }
            }
        }
    }
}

@Composable
private fun TurnDiffFileCard(
    file: TurnDiffFileEntry,
    initiallyExpanded: Boolean,
) {
    var expanded by rememberSaveable(file.path) { mutableStateOf(initiallyExpanded) }
    val colors = MaterialTheme.colorScheme
    Surface(
        modifier = Modifier.fillMaxWidth(),
        shape = RoundedCornerShape(OrcaRadius.card),
        color = OrcaColors.bgPanel,
        border = BorderStroke(1.dp, OrcaColors.borderSubtle),
    ) {
        Column(modifier = Modifier.fillMaxWidth()) {
            Row(
                modifier =
                    Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(OrcaRadius.card))
                        .clickable(role = Role.Button) { expanded = !expanded }
                        .padding(horizontal = 12.dp, vertical = 10.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                    Text(
                        text = file.displayName,
                        style = MaterialTheme.typography.bodyMedium.copy(fontWeight = FontWeight.SemiBold),
                        color = colors.onSurface,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                    if (file.parentHint.isNotEmpty()) {
                        Text(
                            text = file.parentHint,
                            style = OrcaType.mono,
                            color = colors.onSurfaceVariant,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                }
                if (file.added > 0) {
                    Text(
                        text = "+${file.added}",
                        style = OrcaType.mono.copy(fontWeight = FontWeight.SemiBold),
                        color = OrcaColors.accentGreen,
                    )
                }
                if (file.removed > 0) {
                    Text(
                        text = "-${file.removed}",
                        style = OrcaType.mono.copy(fontWeight = FontWeight.SemiBold),
                        color = OrcaColors.accentRed,
                    )
                }
                OrcaChevronDown(tint = colors.onSurfaceVariant, size = 13.dp, expanded = expanded)
            }
            AnimatedVisibility(
                visible = expanded,
                enter = expandVertically(tween(MotionTokens.Quick)) + fadeIn(tween(MotionTokens.Quick)),
                exit = shrinkVertically(tween(MotionTokens.Quick)) + fadeOut(tween(MotionTokens.Quick)),
            ) {
                Column(
                    modifier = Modifier.fillMaxWidth().padding(start = 10.dp, end = 10.dp, bottom = 10.dp),
                    verticalArrangement = Arrangement.spacedBy(OrcaSpace.xs),
                ) {
                    file.diffs.forEach { diff ->
                        DiffPreview(diff)
                    }
                }
            }
        }
    }
}
