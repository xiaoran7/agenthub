package com.agentplatform.mobile.ui

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkVertically
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.LocalIndication
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.defaultMinSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.LocalMinimumInteractiveComponentSize
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.agentplatform.mobile.data.AttachmentReader
import com.agentplatform.mobile.data.CatalogModel
import com.agentplatform.mobile.data.ComposerMode
import com.agentplatform.mobile.data.EffortLevel
import com.agentplatform.mobile.data.RemoteAttachment
import com.agentplatform.mobile.data.matchCatalogModel

// =========================================================================
// Composer dock, QueuedPromptBar, SessionSettingsSheet & Accessory keys
// =========================================================================

internal typealias QueuedPromptDraft = com.agentplatform.mobile.data.QueuedPromptDraft

internal const val MAX_ATTACHMENT_WIRE_BYTES = 9L * 1024 * 1024

internal fun RemoteAttachment.estimatedWireBytes(): Long {
    val envelope =
        name.toByteArray(Charsets.UTF_8).size.toLong() +
            mediaType.toByteArray(Charsets.UTF_8).size.toLong() +
            encoding.length.toLong() +
            96L
    if (encoding == "base64") {
        var extra = 0L
        for (ch in data) if (ch == '/') extra += 1L
        return data.length.toLong() + extra + envelope
    }
    var bytes = envelope
    for (ch in data) {
        val code = ch.code
        bytes +=
            when {
                ch == '"' || ch == '\\' || ch == '/' || ch == '\b' || ch == '\u000C' || ch == '\n' || ch == '\r' || ch == '\t' -> 2L
                code < 0x20 -> 6L
                code < 0x80 -> 1L
                code < 0x800 -> 2L
                ch.isHighSurrogate() || ch.isLowSurrogate() -> 2L
                else -> 3L
            }
    }
    return bytes
}

internal data class AttachmentMergeResult(
    val attachments: List<RemoteAttachment>,
    val droppedCount: Int,
)

internal fun mergeAttachmentsWithinBudget(
    existing: List<RemoteAttachment>,
    incoming: List<RemoteAttachment>,
    maxCount: Int = AttachmentReader.MAX_ATTACHMENTS,
    maxDecodedBytes: Long = AttachmentReader.MAX_TOTAL_BYTES,
    maxWireBytes: Long = MAX_ATTACHMENT_WIRE_BYTES,
): AttachmentMergeResult {
    val kept = ArrayList<RemoteAttachment>(minOf(existing.size + incoming.size, maxCount))
    var decodedBytes = 0L
    var wireBytes = 0L
    var dropped = 0
    fun tryAdd(att: RemoteAttachment) {
        if (kept.size >= maxCount) {
            dropped += 1
            return
        }
        val dec = att.estimatedDecodedBytes()
        val wire = att.estimatedWireBytes()
        if (decodedBytes + dec > maxDecodedBytes || wireBytes + wire > maxWireBytes) {
            dropped += 1
            return
        }
        kept.add(att)
        decodedBytes += dec
        wireBytes += wire
    }
    existing.forEach(::tryAdd)
    incoming.forEach(::tryAdd)
    return AttachmentMergeResult(kept, dropped)
}

internal fun mergeQueuedPrompt(
    existing: QueuedPromptDraft?,
    nextText: String,
    nextAttachments: List<RemoteAttachment>,
    isDeclineFeedback: Boolean = false,
): QueuedPromptDraft? {
    val trimmed = nextText.trim()
    if (trimmed.isEmpty() && nextAttachments.isEmpty()) return existing
    if (existing == null) {
        val merged = mergeAttachmentsWithinBudget(emptyList(), nextAttachments)
        if (trimmed.isEmpty() && merged.attachments.isEmpty()) return null
        return QueuedPromptDraft(
            text = trimmed,
            attachments = merged.attachments,
            count = 1,
            isDeclineFeedback = isDeclineFeedback,
        )
    }
    val mergedText =
        when {
            existing.text.isBlank() -> trimmed
            trimmed.isBlank() -> existing.text
            else -> "${existing.text}\n\n$trimmed"
        }
    val merged = mergeAttachmentsWithinBudget(existing.attachments, nextAttachments)
    val addedAnything = trimmed.isNotEmpty() || merged.attachments.size > existing.attachments.size
    if (!addedAnything) return existing
    return QueuedPromptDraft(
        text = mergedText,
        attachments = merged.attachments,
        count = existing.count + 1,
        isDeclineFeedback = existing.isDeclineFeedback || isDeclineFeedback,
    )
}

internal fun shouldAutoDispatchQueue(
    wasBusy: Boolean,
    mode: ComposerMode,
    sending: Boolean,
    manualInterruptPending: Boolean,
    hasTurnFailure: Boolean,
    isDeclineFeedback: Boolean = false,
    hasFailedPreviously: Boolean = false,
): Boolean {
    if (mode != ComposerMode.READY || sending || manualInterruptPending) return false
    if (isDeclineFeedback) return !hasFailedPreviously
    return wasBusy && !hasTurnFailure
}

@Composable
private fun ComposerOptionChip(
    label: String,
    active: Boolean,
    enabled: Boolean,
    contentDesc: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    maxLabelWidth: Dp = 128.dp,
    horizontalPadding: Dp = 10.dp,
) {
    val colors = MaterialTheme.colorScheme
    val bg =
        when {
            !enabled -> colors.surfaceVariant.copy(alpha = 0.72f)
            active -> OrcaColors.accentBlue.copy(alpha = 0.13f)
            else -> OrcaColors.bgRaised
        }
    val border =
        when {
            !enabled -> colors.outlineVariant.copy(alpha = 0.55f)
            active -> OrcaColors.accentBlue.copy(alpha = 0.48f)
            else -> OrcaColors.borderSubtle
        }
    val tint =
        when {
            !enabled -> colors.onSurfaceVariant.copy(alpha = 0.48f)
            active -> OrcaColors.accentBlue
            else -> colors.onSurfaceVariant
        }
    CompositionLocalProvider(LocalMinimumInteractiveComponentSize provides Dp.Unspecified) {
        Surface(
            onClick = onClick,
            enabled = enabled,
            modifier =
                modifier
                    .heightIn(min = 32.dp)
                    .semantics { contentDescription = contentDesc },
            shape = RoundedCornerShape(OrcaRadius.pill),
            color = bg,
            border = BorderStroke(1.dp, border),
        ) {
            Row(
                modifier = Modifier.padding(horizontal = horizontalPadding, vertical = 6.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                Text(
                    text = label,
                    style = MaterialTheme.typography.labelSmall.copy(fontWeight = FontWeight.Medium),
                    color = tint,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.widthIn(max = maxLabelWidth),
                )
                if (enabled) {
                    OrcaChevronDown(tint = tint, size = 8.dp)
                } else {
                    OrcaLockIcon(tint = tint, size = 10.dp)
                }
            }
        }
    }
}

@Composable
private fun ComposerCircleAction(
    label: String,
    enabled: Boolean,
    bgColor: Color,
    borderColor: Color? = null,
    hapticType: HapticFeedbackType? = HapticFeedbackType.TextHandleMove,
    onClick: () -> Unit,
    content: @Composable () -> Unit,
) {
    val haptics = LocalHapticFeedback.current
    val hapticsEnabled = LocalHapticsEnabled.current
    val interactionSource = remember { MutableInteractionSource() }
    val pressed by interactionSource.collectIsPressedAsState()
    val scale by
        animateFloatAsState(
            targetValue = if (pressed && enabled) 0.90f else 1f,
            animationSpec = spring(dampingRatio = Spring.DampingRatioMediumBouncy, stiffness = Spring.StiffnessHigh),
            label = "composer-btn-scale",
        )
    Box(
        modifier =
            Modifier
                .size(40.dp)
                .graphicsLayer {
                    scaleX = scale
                    scaleY = scale
                }
                .clip(CircleShape)
                .clickable(
                    interactionSource = interactionSource,
                    indication = LocalIndication.current,
                    enabled = enabled,
                    role = Role.Button,
                    onClick = {
                        if (hapticsEnabled && hapticType != null) haptics.performHapticFeedback(hapticType)
                        onClick()
                    },
                )
                .semantics { contentDescription = label },
        contentAlignment = Alignment.Center,
    ) {
        Surface(
            modifier = Modifier.size(34.dp),
            shape = CircleShape,
            color = bgColor,
            border = borderColor?.let { BorderStroke(1.dp, it) },
        ) {
            Box(contentAlignment = Alignment.Center) { content() }
        }
    }
}

@Composable
internal fun Composer(
    draft: String,
    onDraftChange: (String) -> Unit,
    mode: ComposerMode,
    hint: String,
    readOnlyExternal: Boolean = false,
    explicitTakeover: Boolean = false,
    sending: Boolean,
    hasAttachments: Boolean,
    modelOptions: List<CatalogModel> = emptyList(),
    model: String = "",
    modelSwitchable: Boolean = true,
    onModelChange: ((String) -> Unit)? = null,
    effort: EffortLevel = EffortLevel.DEFAULT,
    onEffortChange: ((EffortLevel) -> Unit)? = null,
    onSend: () -> Unit,
    onQueue: () -> Unit,
    onAttach: (List<android.net.Uri>) -> Unit,
    onAttachmentError: (String) -> Unit = {},
    stoppable: Boolean,
    canInterrupt: Boolean,
    interrupting: Boolean = false,
    onInterrupt: () -> Unit,
) {
    val canInput = mode != ComposerMode.BLOCKED && !sending
    val canEditDraft = !readOnlyExternal && !sending
    val isQueueMode = mode == ComposerMode.BUSY
    val canSubmit = canInput && (draft.isNotBlank() || hasAttachments)
    val keyboardController = LocalSoftwareKeyboardController.current
    val submit: () -> Unit = {
        if (isQueueMode) onQueue() else onSend()
        keyboardController?.hide()
    }
    val colors = MaterialTheme.colorScheme
    var focused by remember { mutableStateOf(false) }
    var showAttachSheet by remember { mutableStateOf(false) }
    var showModelSheet by remember { mutableStateOf(false) }
    var showEffortSheet by remember { mutableStateOf(false) }
    val attachmentPicker =
        rememberAttachmentPicker(
            onAttach = onAttach,
            onError = onAttachmentError,
        )

    val canPickModel =
        onModelChange != null && canInput && modelSwitchable && modelOptions.isNotEmpty()
    val modelDisplay =
        if (model.isBlank()) "默认模型"
        else matchCatalogModel(modelOptions, model)?.label ?: model

    if (showAttachSheet) {
        AttachmentPickerSheet(
            controller = attachmentPicker,
            onDismiss = { showAttachSheet = false },
        )
    }

    if (showModelSheet && onModelChange != null && modelOptions.isNotEmpty()) {
        val modelChoices =
            listOf(
                LaunchSheetChoice(
                    id = "",
                    title = "默认",
                    subtitle = "跟随电脑端当前默认配置",
                ),
            ) +
                modelOptions.map { item ->
                    LaunchSheetChoice(
                        id = item.id,
                        title = item.label,
                        subtitle = item.id.takeIf { it != item.label },
                    )
                }
        LaunchOptionSheet(
            title = "选择模型",
            headerSubtitle = "下一轮发送立即生效",
            choices = modelChoices,
            selectedId = model,
            onSelect = onModelChange,
            onDismiss = { showModelSheet = false },
        )
    }

    if (showEffortSheet && onEffortChange != null) {
        LaunchOptionSheet(
            title = "思考强度",
            headerSubtitle = "下一轮发送立即生效",
            choices =
                EffortLevel.entries.map { item ->
                    LaunchSheetChoice(
                        id = item.wire,
                        title = item.label,
                        subtitle = effortHint(item),
                    )
                },
            selectedId = effort.wire,
            onSelect = { wire ->
                EffortLevel.fromWire(wire)?.let(onEffortChange)
            },
            onDismiss = { showEffortSheet = false },
        )
    }

    val acrylic = LocalAcrylicGlass.current
    val compactIdle = !focused && draft.isEmpty() && !hasAttachments && !stoppable && !sending
    val composerBg =
        when {
            acrylic && readOnlyExternal -> acrylicSurfaceColor(colors.surfaceVariant, lightAlpha = 0.56f, darkAlpha = 0.46f)
            acrylic -> acrylicSurfaceColor(colors.surface, lightAlpha = 0.72f, darkAlpha = 0.58f)
            readOnlyExternal -> colors.surfaceVariant
            else -> colors.surface
        }
    val composerBorder =
        when {
            focused && canEditDraft -> colors.primary
            acrylic -> acrylicBorderColor()
            else -> colors.outlineVariant
        }
    val actionLabel =
        when {
            sending -> "发送中"
            isQueueMode -> "加入排队发送"
            else -> "发送消息"
        }
    val iconTint =
        if (canSubmit || sending) colors.onPrimary
        else colors.onSurfaceVariant.copy(alpha = 0.42f)
    Surface(
        modifier = Modifier.fillMaxWidth().padding(horizontal = OrcaSpace.md, vertical = 6.dp),
        shape = RoundedCornerShape(if (compactIdle) 24.dp else 22.dp),
        color = composerBg,
        border = BorderStroke(1.dp, composerBorder),
        shadowElevation = if (readOnlyExternal || acrylic) 0.dp else 2.dp,
    ) {
        Column(
            modifier =
                Modifier
                    .fillMaxWidth()
                    .padding(
                        start = if (compactIdle) 6.dp else 12.dp,
                        end = 6.dp,
                        top = if (compactIdle) 4.dp else 8.dp,
                        bottom = if (compactIdle) 4.dp else 6.dp,
                    ),
            verticalArrangement = Arrangement.spacedBy(if (compactIdle) 0.dp else 6.dp),
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                if (compactIdle) {
                    ComposerCircleAction(
                        label = "添加附件",
                        enabled = canInput,
                        bgColor = Color.Transparent,
                        onClick = { showAttachSheet = true },
                    ) {
                        OrcaPlusIcon(
                            tint = if (!canInput) colors.onSurfaceVariant.copy(alpha = 0.42f) else colors.onSurfaceVariant,
                            size = 16.dp,
                        )
                    }
                }
                BasicTextField(
                    value = draft,
                    onValueChange = onDraftChange,
                    modifier =
                        Modifier
                            .weight(1f)
                            .onFocusChanged { focused = it.isFocused },
                    enabled = canEditDraft,
                    textStyle = MaterialTheme.typography.bodyLarge.copy(color = colors.onSurface),
                    cursorBrush = SolidColor(colors.primary),
                    maxLines = 6,
                    keyboardOptions = KeyboardOptions(imeAction = ImeAction.Send),
                    keyboardActions = KeyboardActions(onSend = { if (canSubmit) submit() }),
                    decorationBox = { innerTextField ->
                        Box(
                            modifier =
                                Modifier
                                    .fillMaxWidth()
                                    .defaultMinSize(minHeight = 36.dp)
                                    .padding(horizontal = 2.dp, vertical = 4.dp),
                            contentAlignment = Alignment.CenterStart,
                        ) {
                            if (draft.isEmpty()) {
                                Text(
                                    text = hint.ifBlank { "输入消息…" },
                                    style = MaterialTheme.typography.bodyMedium,
                                    color = colors.onSurfaceVariant,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                )
                            }
                            innerTextField()
                        }
                    },
                )
                if (compactIdle) {
                    ComposerCircleAction(
                        label = actionLabel,
                        enabled = canSubmit,
                        bgColor = if (canSubmit || sending) colors.primary else colors.surfaceVariant,
                        onClick = submit,
                    ) {
                        OrcaSendIcon(tint = iconTint, size = 15.dp)
                    }
                }
            }
            AnimatedVisibility(
                visible = !compactIdle,
                enter = expandVertically(tween(MotionTokens.Quick)) + fadeIn(tween(MotionTokens.Quick)),
                exit = shrinkVertically(tween(MotionTokens.Quick)) + fadeOut(tween(MotionTokens.Quick)),
            ) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(4.dp),
                ) {
                    ComposerCircleAction(
                        label = "添加附件",
                        enabled = canInput,
                        bgColor = if (hasAttachments) OrcaColors.accentBlue.copy(alpha = 0.14f) else OrcaColors.bgRaised,
                        borderColor = if (hasAttachments) OrcaColors.accentBlue.copy(alpha = 0.45f) else OrcaColors.borderSubtle,
                        onClick = { showAttachSheet = true },
                    ) {
                        OrcaPlusIcon(
                            tint =
                                when {
                                    !canInput -> colors.onSurfaceVariant.copy(alpha = 0.42f)
                                    hasAttachments -> OrcaColors.accentBlue
                                    else -> colors.onSurface
                                },
                            size = 16.dp,
                        )
                    }

                    Row(
                        modifier = Modifier.weight(1f).horizontalScroll(rememberScrollState()),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        if (onModelChange != null) {
                            ComposerOptionChip(
                                label = modelDisplay,
                                active = model.isNotBlank(),
                                enabled = canPickModel,
                                contentDesc = if (canPickModel) "选择模型：$modelDisplay" else "模型已锁定：$modelDisplay",
                                onClick = { showModelSheet = true },
                                maxLabelWidth = if (stoppable) 92.dp else 124.dp,
                                horizontalPadding = if (stoppable) 8.dp else 10.dp,
                            )
                        }
                        if (onEffortChange != null) {
                            val activeEffort = effort != EffortLevel.DEFAULT
                            ComposerOptionChip(
                                label = if (activeEffort) effort.label else "思考",
                                active = activeEffort,
                                enabled = canInput,
                                contentDesc = if (canInput) "思考强度：${effort.label}" else "思考强度已锁定",
                                onClick = { showEffortSheet = true },
                                maxLabelWidth = 64.dp,
                                horizontalPadding = if (stoppable) 8.dp else 10.dp,
                            )
                        }
                    }

                    if (stoppable) {
                        val stopEnabled = canInterrupt && !interrupting
                        ComposerCircleAction(
                            label = if (interrupting) "正在停止" else "停止执行",
                            enabled = stopEnabled,
                            bgColor = OrcaColors.accentRed.copy(alpha = if (interrupting) 0.18f else 0.12f),
                            borderColor = OrcaColors.accentRed.copy(alpha = if (interrupting) 0.55f else 0.36f),
                            hapticType = HapticFeedbackType.LongPress,
                            onClick = onInterrupt,
                        ) {
                            if (interrupting) {
                                CircularProgressIndicator(
                                    modifier = Modifier.size(15.dp),
                                    strokeWidth = 1.8.dp,
                                    color = OrcaColors.accentRed,
                                )
                            } else {
                                OrcaStopIcon(OrcaColors.accentRed, 12.dp)
                            }
                        }
                    }

                    ComposerCircleAction(
                        label = actionLabel,
                        enabled = canSubmit,
                        bgColor = if (canSubmit || sending) colors.primary else colors.surfaceVariant,
                        onClick = submit,
                    ) {
                        when {
                            sending ->
                                CircularProgressIndicator(
                                    modifier = Modifier.size(15.dp),
                                    strokeWidth = 1.7.dp,
                                    color = iconTint,
                                )
                            isQueueMode -> OrcaQueueIcon(tint = iconTint, size = 15.dp)
                            else -> OrcaSendIcon(tint = iconTint, size = 15.dp)
                        }
                    }
                }
            }
        }
    }
}
