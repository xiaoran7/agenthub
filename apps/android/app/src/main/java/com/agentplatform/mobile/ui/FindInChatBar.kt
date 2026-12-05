package com.agentplatform.mobile.ui

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.unit.dp

/** Pure search helper finding transcript block indices matching [query]. */
internal fun findMatchingBlockIndices(
    blocks: List<ConversationBlock>,
    query: String,
): List<Int> {
    val needle = query.trim()
    if (needle.isEmpty()) return emptyList()
    val result = ArrayList<Int>()
    blocks.forEachIndexed { idx, block ->
        val matched =
            when (block) {
                is ConversationBlock.Single -> itemMatches(block.item, needle)
                is ConversationBlock.Activity -> block.items.any { itemMatches(it, needle) }
            }
        if (matched) result.add(idx)
    }
    return result
}

private fun itemMatches(item: TranscriptItem, needle: String): Boolean =
    item.text.contains(needle, ignoreCase = true) ||
        (item.title?.contains(needle, ignoreCase = true) == true) ||
        (item.command?.contains(needle, ignoreCase = true) == true) ||
        (item.output?.contains(needle, ignoreCase = true) == true) ||
        (item.description?.contains(needle, ignoreCase = true) == true)

/**
 * Compact in-conversation search strip (ported from Kyllene's FindInChatBar)
 * with match counter and prev/next jump controls.
 */
@Composable
internal fun FindInChatBar(
    query: String,
    onQueryChange: (String) -> Unit,
    matchCount: Int,
    currentMatch: Int,
    onPrev: () -> Unit,
    onNext: () -> Unit,
    onClose: () -> Unit,
    modifier: Modifier = Modifier,
) {
    BackHandler(enabled = true) { onClose() }
    val focusRequester = remember { FocusRequester() }
    LaunchedEffect(Unit) { focusRequester.requestFocus() }

    Surface(
        modifier = modifier.fillMaxWidth().padding(horizontal = OrcaSpace.md, vertical = OrcaSpace.xs),
        shape = RoundedCornerShape(14.dp),
        color = OrcaColors.bgPanel,
        border = BorderStroke(1.dp, OrcaColors.borderStrong),
        shadowElevation = 2.dp,
    ) {
        Row(
            modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 8.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Box(modifier = Modifier.weight(1f)) {
                if (query.isEmpty()) {
                    Text(
                        text = "在当前会话中查找…",
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.7f),
                    )
                }
                BasicTextField(
                    value = query,
                    onValueChange = onQueryChange,
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth().focusRequester(focusRequester),
                    textStyle =
                        MaterialTheme.typography.bodyMedium.copy(
                            color = MaterialTheme.colorScheme.onSurface,
                        ),
                    cursorBrush = SolidColor(OrcaColors.accentBlue),
                    keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
                    keyboardActions = KeyboardActions(onSearch = { if (matchCount > 0) onNext() }),
                )
            }
            if (query.isNotBlank()) {
                Text(
                    text = if (matchCount == 0) "0/0" else "${currentMatch + 1}/$matchCount",
                    style = OrcaType.mono,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                FindNavChip(label = "↑", description = "上一处", enabled = matchCount > 0, onClick = onPrev)
                FindNavChip(label = "↓", description = "下一处", enabled = matchCount > 0, onClick = onNext)
            }
            Text(
                text = "关闭",
                style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.Medium),
                color = OrcaColors.accentBlue,
                modifier =
                    Modifier
                        .clip(RoundedCornerShape(8.dp))
                        .clickable(onClick = onClose)
                        .padding(horizontal = 6.dp, vertical = 4.dp),
            )
        }
    }
}

@Composable
private fun FindNavChip(
    label: String,
    description: String,
    enabled: Boolean,
    onClick: () -> Unit,
) {
    Surface(
        onClick = onClick,
        enabled = enabled,
        modifier = Modifier.semantics { contentDescription = description },
        shape = RoundedCornerShape(8.dp),
        color = OrcaColors.bgRaised,
        border = BorderStroke(1.dp, OrcaColors.borderSubtle),
    ) {
        Text(
            text = label,
            style = MaterialTheme.typography.labelSmall,
            color =
                if (enabled) MaterialTheme.colorScheme.onSurface
                else MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.4f),
            modifier = Modifier.padding(horizontal = 9.dp, vertical = 5.dp),
        )
    }
}
