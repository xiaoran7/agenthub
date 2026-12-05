package com.agentplatform.mobile.ui

import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.delay

// =========================================================================
// Transcript rows: UserBubble, AssistantMessage, ToolCard, ToolGroup, Skeleton
// =========================================================================

@Composable
internal fun AgentThinkingSkeleton(
    agentLabel: String,
    statusHint: String? = null,
    interrupting: Boolean = false,
) {
    val transition = rememberInfiniteTransition(label = "shimmer")
    val shimmerTranslate by
        transition.animateFloat(
            initialValue = -1f,
            targetValue = 2f,
            animationSpec =
                infiniteRepeatable(
                    animation = tween(durationMillis = 1800),
                    repeatMode = RepeatMode.Restart,
                ),
            label = "shimmerTranslate",
        )
    val dotAlpha by
        transition.animateFloat(
            initialValue = 0.35f,
            targetValue = 1f,
            animationSpec =
                infiniteRepeatable(
                    animation = tween(durationMillis = 900),
                    repeatMode = RepeatMode.Reverse,
                ),
            label = "dotAlpha",
        )

    Column(
        modifier = Modifier.fillMaxWidth().padding(vertical = OrcaSpace.xs),
        verticalArrangement = Arrangement.spacedBy(OrcaSpace.xxs),
    ) {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(OrcaSpace.xxs),
        ) {
            Box(
                modifier =
                    Modifier
                        .size(6.dp)
                        .clip(CircleShape)
                        .background(OrcaColors.accentGreen.copy(alpha = dotAlpha)),
            )
            Text(
                text = agentLabel.ifBlank { "Agent" },
                style = MaterialTheme.typography.labelSmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
        Surface(
            modifier = Modifier.fillMaxWidth(),
            shape = RoundedCornerShape(OrcaRadius.tile),
            color = OrcaColors.bgPanel,
            border = BorderStroke(1.dp, OrcaColors.borderSubtle),
        ) {
            val shimmerBrush =
                Brush.linearGradient(
                    colors =
                        listOf(
                            OrcaColors.bgPanel,
                            OrcaColors.bgRaised,
                            OrcaColors.bgPanel,
                        ),
                    start = Offset(shimmerTranslate * 600f, 0f),
                    end = Offset((shimmerTranslate + 1f) * 600f, 200f),
                )
            Column(
                modifier =
                    Modifier
                        .fillMaxWidth()
                        .background(shimmerBrush)
                        .padding(OrcaSpace.sm),
                verticalArrangement = Arrangement.spacedBy(OrcaSpace.xs),
            ) {
                val hintAccent =
                    when {
                        interrupting -> OrcaColors.accentRed
                        !statusHint.isNullOrBlank() -> OrcaColors.accentAmber
                        else -> OrcaColors.accentGreen
                    }
                val hintLabel =
                    when {
                        interrupting -> "正在停止当前执行…"
                        !statusHint.isNullOrBlank() ->
                            "连接重试中 · ${formatTurnFailureMessage(statusHint, true)}"
                        else -> "正在思考与处理…"
                    }
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(OrcaSpace.xs),
                ) {
                    Box(
                        modifier =
                            Modifier
                                .size(6.dp)
                                .clip(CircleShape)
                                .background(hintAccent),
                    )
                    Text(
                        text = hintLabel,
                        style =
                            MaterialTheme.typography.labelMedium.copy(
                                fontSize = 12.5.sp,
                                fontWeight = FontWeight.Medium,
                            ),
                        color = hintAccent,
                    )
                }
                Box(
                    modifier =
                        Modifier
                            .fillMaxWidth(0.85f)
                            .height(10.dp)
                            .clip(RoundedCornerShape(5.dp))
                            .background(OrcaColors.borderSubtle.copy(alpha = 0.6f)),
                )
                Box(
                    modifier =
                        Modifier
                            .fillMaxWidth(0.55f)
                            .height(10.dp)
                            .clip(RoundedCornerShape(5.dp))
                            .background(OrcaColors.borderSubtle.copy(alpha = 0.6f)),
                )
            }
        }
    }
}

@Composable
internal fun UserBubble(
    text: String,
    sending: Boolean = false,
    status: UserMessageStatus = if (sending) UserMessageStatus.SENDING else UserMessageStatus.SENT,
    statusDetail: String? = null,
    canSendQueuedNow: Boolean = false,
    canEditQueued: Boolean = false,
    needsResendConfirm: Boolean = false,
    previouslySubmitted: Boolean = false,
    onSendQueuedNow: (() -> Unit)? = null,
    onEditQueued: (() -> Unit)? = null,
    onCancelQueued: (() -> Unit)? = null,
) {
    if (isRedactedPathOnly(text)) return
    val clipboard = LocalClipboardManager.current
    val isLight = LocalAppearance.current.light
    val hasWallpaper = LocalHasWallpaper.current
    val colors = MaterialTheme.colorScheme
    var copied by remember { mutableStateOf(false) }
    var confirmResend by remember(text, status, needsResendConfirm) { mutableStateOf(false) }

    if (confirmResend && canSendQueuedNow && onSendQueuedNow != null) {
        QueuedPromptResendDialog(
            previouslySubmitted = previouslySubmitted,
            onDismissRequest = { confirmResend = false },
            onConfirm = {
                confirmResend = false
                onSendQueuedNow()
            },
        )
    }

    LaunchedEffect(copied) {
        if (copied) {
            delay(1600)
            copied = false
        }
    }

    val acrylic = LocalAcrylicGlass.current
    val bubbleBg =
        when {
            acrylic && isLight -> acrylicSurfaceColor(OrcaColors.bgPanel, lightAlpha = 0.68f, darkAlpha = 0.44f)
            acrylic -> acrylicSurfaceColor(OrcaColors.accentBlue, lightAlpha = 0.68f, darkAlpha = 0.28f)
            hasWallpaper && isLight -> OrcaColors.bgPanel.copy(alpha = 0.92f)
            hasWallpaper -> OrcaColors.bgPanel.copy(alpha = 0.90f)
            isLight -> OrcaColors.bgRaised
            else -> OrcaColors.accentBlue.copy(alpha = 0.14f)
        }
    val bubbleText = OrcaColors.textPrimary
    val bubbleBorder =
        when (status) {
            UserMessageStatus.SENDING -> OrcaColors.accentAmber.copy(alpha = 0.45f)
            UserMessageStatus.QUEUED -> OrcaColors.accentBlue.copy(alpha = 0.35f)
            UserMessageStatus.FAILED -> OrcaColors.accentRed.copy(alpha = 0.45f)
            UserMessageStatus.SENT ->
                when {
                    acrylic -> acrylicBorderColor()
                    isLight -> OrcaColors.accentBlue.copy(alpha = 0.16f)
                    else -> OrcaColors.accentBlue.copy(alpha = 0.28f)
                }
        }

    Column(
        modifier = Modifier.fillMaxWidth().padding(vertical = OrcaSpace.xxs),
        horizontalAlignment = Alignment.End,
    ) {
        Surface(
            modifier =
                Modifier
                    .widthIn(min = 44.dp, max = 520.dp)
                    .clickable {
                        clipboard.setText(AnnotatedString(text))
                        copied = true
                    },
            shape =
                RoundedCornerShape(
                    topStart = 20.dp,
                    topEnd = 20.dp,
                    bottomStart = 20.dp,
                    bottomEnd = 6.dp,
                ),
            color = bubbleBg,
            border = BorderStroke(1.dp, bubbleBorder),
        ) {
            Text(
                text = readableText(text),
                style =
                    MaterialTheme.typography.bodyMedium.copy(
                        fontSize = 15.sp,
                        lineHeight = 22.sp,
                    ),
                color = bubbleText,
                modifier = Modifier.padding(horizontal = 15.dp, vertical = 10.dp),
            )
        }

        val showFooter = status != UserMessageStatus.SENT || copied
        if (showFooter) {
            val statusColor =
                when (status) {
                    UserMessageStatus.SENDING -> OrcaColors.accentAmber
                    UserMessageStatus.QUEUED -> OrcaColors.accentBlue
                    UserMessageStatus.FAILED -> OrcaColors.accentRed
                    UserMessageStatus.SENT -> colors.onSurfaceVariant
                }
            val statusLabel =
                when (status) {
                    UserMessageStatus.SENDING -> statusDetail ?: "发送中…"
                    UserMessageStatus.QUEUED -> statusDetail ?: "排队待发"
                    UserMessageStatus.FAILED -> statusDetail ?: "未发送"
                    UserMessageStatus.SENT -> "已复制"
                }
            Row(
                modifier = Modifier.padding(top = 4.dp, end = 4.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(5.dp),
                ) {
                    if (status != UserMessageStatus.SENT) {
                        Box(
                            modifier =
                                Modifier
                                    .size(5.dp)
                                    .clip(CircleShape)
                                    .background(statusColor),
                        )
                    }
                    Text(
                        text = statusLabel,
                        style =
                            MaterialTheme.typography.labelSmall.copy(
                                fontSize = 11.5.sp,
                                fontWeight = FontWeight.Medium,
                            ),
                        color = statusColor,
                    )
                }
                if (status == UserMessageStatus.QUEUED || status == UserMessageStatus.FAILED) {
                    if (canSendQueuedNow && onSendQueuedNow != null) {
                        val sendLabel = if (status == UserMessageStatus.FAILED) "重试" else "立即发送"
                        InlineBubbleAction(
                            label = sendLabel,
                            color = OrcaColors.accentBlue,
                            onClick = {
                                if (needsResendConfirm) confirmResend = true else onSendQueuedNow()
                            },
                        )
                    }
                    if (canEditQueued && onEditQueued != null) {
                        InlineBubbleAction(
                            label = "编辑",
                            color = colors.onSurfaceVariant,
                            onClick = onEditQueued,
                        )
                    }
                    if (onCancelQueued != null) {
                        InlineBubbleAction(
                            label = if (status == UserMessageStatus.FAILED) "删除" else "撤回",
                            color = colors.onSurfaceVariant,
                            onClick = onCancelQueued,
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun InlineBubbleAction(
    label: String,
    color: androidx.compose.ui.graphics.Color,
    onClick: () -> Unit,
) {
    Text(
        text = label,
        style =
            MaterialTheme.typography.labelSmall.copy(
                fontSize = 11.5.sp,
                fontWeight = FontWeight.Medium,
            ),
        color = color,
        modifier =
            Modifier
                .clip(RoundedCornerShape(6.dp))
                .clickable(role = Role.Button, onClick = onClick)
                .padding(horizontal = 5.dp, vertical = 2.dp),
    )
}

private val THINK_BLOCK =
    Regex(
        "<(?:think|thinking|thought)>([\\s\\S]*?)(?:</(?:think|thinking|thought)>|$)",
        RegexOption.IGNORE_CASE,
    )

/** Extracts all `<think>`/`<thinking>` blocks so multi-block thoughts never leak raw XML. */
internal fun splitThinking(text: String, streaming: Boolean): Triple<String?, String, Boolean> {
    val matches = THINK_BLOCK.findAll(text).toList()
    if (matches.isEmpty()) return Triple(null, text, false)
    val thoughts =
        matches
            .mapNotNull { it.groupValues[1].trim().takeIf { chunk -> chunk.isNotEmpty() } }
            .joinToString("\n\n")
    val last = matches.last()
    val closed =
        last.value.contains("</think", ignoreCase = true) ||
            last.value.contains("</thinking", ignoreCase = true) ||
            last.value.contains("</thought", ignoreCase = true)
    val clean = text.replace(THINK_BLOCK, "").trim()
    return Triple(thoughts.takeIf { it.isNotEmpty() }, clean, streaming && !closed)
}

@Composable
internal fun AssistantMessage(item: TranscriptItem, onExpandThought: () -> Unit) {
    if (isRedactedPathOnly(item.text)) return
    val clipboard = LocalClipboardManager.current
    val hasWallpaper = LocalHasWallpaper.current
    var copied by remember(item.id) { mutableStateOf(false) }
    val (thinking, body, thinkingLive) =
        remember(item.text, item.streaming) { splitThinking(item.text, item.streaming) }

    LaunchedEffect(copied) {
        if (copied) {
            delay(1800)
            copied = false
        }
    }

    val contentBlock: @Composable () -> Unit = {
        Column(
            modifier =
                if (hasWallpaper) Modifier.fillMaxWidth().padding(horizontal = 13.dp, vertical = 10.dp)
                else Modifier.fillMaxWidth(),
            verticalArrangement = Arrangement.spacedBy(OrcaSpace.xs),
        ) {
            if (thinking != null) {
                ThinkingAccordion(thought = thinking, isGenerating = thinkingLive, onExpand = onExpandThought)
            }
            if (body.isNotBlank()) {
                SelectionContainer {
                    RenderMarkdownContent(content = readableText(body))
                }
                if (!item.streaming) {
                    IconButton(
                        onClick = {
                            clipboard.setText(AnnotatedString(body))
                            copied = true
                        },
                        modifier = Modifier.semantics {
                            contentDescription = if (copied) "已复制回复" else "复制回复"
                        },
                    ) {
                        if (copied) OrcaCheckIcon(OrcaColors.accentGreen, 16.dp)
                        else OrcaCopyIcon(MaterialTheme.colorScheme.onSurfaceVariant, 16.dp)
                    }
                }
            }
            if (item.streaming && body.isEmpty() && !thinkingLive) StreamingCaret()
        }
    }
    val acrylic = LocalAcrylicGlass.current
    if (hasWallpaper || acrylic) {
        Surface(
            modifier = Modifier.fillMaxWidth(),
            shape = RoundedCornerShape(16.dp),
            color = if (acrylic) acrylicSurfaceColor(lightAlpha = 0.66f, darkAlpha = 0.54f) else OrcaColors.bgPanel.copy(alpha = 0.88f),
            border = BorderStroke(1.dp, if (acrylic) acrylicBorderColor() else OrcaColors.borderSubtle),
        ) {
            contentBlock()
        }
    } else {
        contentBlock()
    }
}

@Composable
internal fun AssistantCopyActionButton(
    itemId: String,
    copyText: String,
) {
    val clipboard = LocalClipboardManager.current
    var copied by remember(itemId) { mutableStateOf(false) }
    LaunchedEffect(copied) {
        if (copied) {
            delay(1800)
            copied = false
        }
    }
    IconButton(
        onClick = {
            clipboard.setText(AnnotatedString(copyText))
            copied = true
        },
        modifier = Modifier.semantics {
            contentDescription = if (copied) "已复制回复" else "复制回复"
        },
    ) {
        if (copied) OrcaCheckIcon(OrcaColors.accentGreen, 16.dp)
        else OrcaCopyIcon(MaterialTheme.colorScheme.onSurfaceVariant, 16.dp)
    }
}

@Composable
internal fun AssistantFlattenedSlot(
    isFirstInMessage: Boolean,
    isLastInMessage: Boolean,
    content: @Composable () -> Unit,
) {
    val acrylic = LocalAcrylicGlass.current
    if (!LocalHasWallpaper.current && !acrylic) {
        content()
        return
    }
    val topRadius = if (isFirstInMessage) 16.dp else 0.dp
    val bottomRadius = if (isLastInMessage) 16.dp else 0.dp
    Box(
        modifier =
            Modifier
                .fillMaxWidth()
                .clip(
                    RoundedCornerShape(
                        topStart = topRadius,
                        topEnd = topRadius,
                        bottomStart = bottomRadius,
                        bottomEnd = bottomRadius,
                    ),
                )
                .background(if (acrylic) acrylicSurfaceColor(lightAlpha = 0.66f, darkAlpha = 0.54f) else OrcaColors.bgPanel.copy(alpha = 0.88f))
                .padding(
                    start = 13.dp,
                    end = 13.dp,
                    top = if (isFirstInMessage) 10.dp else 2.dp,
                    bottom = if (isLastInMessage) 10.dp else 2.dp,
                ),
    ) {
        content()
    }
}

@Composable
internal fun StreamingCaret() {
    val transition = rememberInfiniteTransition(label = "streaming-caret")
    val alphaState =
        transition.animateFloat(
            initialValue = 0.25f,
            targetValue = 1f,
            animationSpec = infiniteRepeatable(tween(900), RepeatMode.Reverse),
            label = "streaming-caret-alpha",
        )
    Row(
        modifier = Modifier.padding(top = OrcaSpace.xs),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(OrcaSpace.xs),
    ) {
        Box(
            Modifier
                .graphicsLayer { alpha = alphaState.value }
                .size(width = 7.dp, height = 14.dp)
                .background(OrcaColors.accentBlue, RoundedCornerShape(1.dp)),
        )
        Text(
            text = "生成中",
            style = OrcaType.mono,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
    }
}

@Composable
internal fun SystemLine(item: TranscriptItem) {
    val hasWallpaper = LocalHasWallpaper.current
    Row(
        modifier =
            Modifier
                .fillMaxWidth()
                .then(
                    if (hasWallpaper) {
                        Modifier
                            .clip(RoundedCornerShape(10.dp))
                            .background(OrcaColors.bgPanel.copy(alpha = 0.80f))
                            .padding(horizontal = 10.dp, vertical = 6.dp)
                    } else {
                        Modifier
                    },
                ),
        horizontalArrangement = Arrangement.spacedBy(OrcaSpace.xs),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Box(
            Modifier
                .width(2.dp)
                .height(14.dp)
                .background(OrcaColors.accentPurple.copy(alpha = 0.7f)),
        )
        Text(
            text = listOfNotNull(item.title, readableText(item.text)).joinToString(" · "),
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier.weight(1f),
        )
    }
}

@Composable
fun RenderMarkdownContent(content: String) {
    val cache = remember { MarkdownSegmentCache() }
    val segments = remember(content, cache) { cache.update(content) }
    Column(Modifier.fillMaxWidth()) {
        segments.forEachIndexed { index, seg ->
            if (seg.isCodeBlock) {
                key("block-$index-${seg.language}") {
                    CodeBlockSurface(code = seg.text, language = seg.language)
                }
            } else {
                MarkdownProseBlocks(
                    text = seg.text,
                    proseStyle = MaterialTheme.typography.bodyLarge,
                )
            }
        }
    }
}

internal fun readableText(value: String): String =
    value.replace("[local_path_redacted]", "（本机路径已隐藏）")
