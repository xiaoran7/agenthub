package com.agentplatform.mobile.ui

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.tween
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkVertically
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutVertically
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.minimumInteractiveComponentSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.State
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.input.nestedscroll.nestedScroll
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.agentplatform.mobile.data.CatalogModel
import com.agentplatform.mobile.data.ComposerMode
import com.agentplatform.mobile.data.EffortLevel
import com.agentplatform.mobile.data.EngineKind
import com.agentplatform.mobile.data.ExecutionState
import com.agentplatform.mobile.data.RemoteAttachment
import com.agentplatform.mobile.data.SessionPhase
import kotlinx.coroutines.delay

// =========================================================================
// Remote session chrome: Top header bar, cross-device banners, & bottom dock
// =========================================================================

@Composable
internal fun RemoteSessionTopBar(
    titleText: String,
    deviceTitle: String,
    runtimeLabel: String,
    engine: EngineKind = EngineKind.CODEX,
    reportedProvider: String? = null,
    providerKnown: Boolean = true,
    readOnly: Boolean = false,
    hostOnline: Boolean,
    controlConnected: Boolean,
    reconnecting: Boolean = false,
    state: ExecutionState,
    actionsEnabled: Boolean,
    sessionIdDisplay: String,
    hasUsage: Boolean,
    showUsage: Boolean,
    showQuickKeys: Boolean,
    onBack: () -> Unit,
    onToggleUsage: () -> Unit,
    onToggleQuickKeys: () -> Unit,
    onOpenFind: (() -> Unit)? = null,
    canReleaseControl: Boolean = false,
    codexSession: Boolean = false,
    onReleaseControl: (() -> Unit)? = null,
    canDetachSession: Boolean = false,
    onDetachSession: (() -> Unit)? = null,
    onOpenSettings: () -> Unit,
) {
    val clipboard = LocalClipboardManager.current
    var menuOpen by remember { mutableStateOf(false) }
    var confirmDetach by remember { mutableStateOf(false) }
    var copiedHeaderId by remember(sessionIdDisplay) { mutableStateOf(false) }
    val colors = MaterialTheme.colorScheme
    val displayRuntime = if (providerKnown) runtimeLabel else "连接中…"
    val stateLabel =
        when {
            !hostOnline -> "设备离线"
            readOnly -> "只读模式"
            !controlConnected && reconnecting -> "续接中…"
            !controlConnected -> "待续接"
            else -> state.label
        }
    val indicatorColor =
        when {
            !hostOnline -> colors.onSurfaceVariant
            readOnly -> OrcaColors.accentBlue
            !controlConnected && reconnecting -> colors.primary
            !controlConnected -> colors.onSurfaceVariant
            else -> stateColorOf(state)
        }

    LaunchedEffect(copiedHeaderId) {
        if (copiedHeaderId) {
            delay(1800)
            copiedHeaderId = false
        }
    }

    val hasWallpaper = LocalHasWallpaper.current
    val acrylic = LocalAcrylicGlass.current
    Row(
        modifier =
            Modifier
                .fillMaxWidth()
                .then(
                    when {
                        acrylic -> Modifier.background(acrylicSurfaceColor(lightAlpha = 0.62f, darkAlpha = 0.48f))
                        hasWallpaper -> Modifier.background(OrcaColors.bgPanel.copy(alpha = 0.78f))
                        else -> Modifier
                    },
                )
                .padding(horizontal = OrcaSpace.md, vertical = OrcaSpace.xs),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(OrcaSpace.xs),
    ) {
        ChatRoundAction(label = "返回会话列表", onClick = onBack) {
            OrcaBackChevron(colors.onSurface, 17.dp)
        }
        Column(
            modifier = Modifier.weight(1f),
            verticalArrangement = Arrangement.spacedBy(2.dp),
        ) {
            Text(
                text = titleText,
                style = MaterialTheme.typography.titleMedium.copy(fontWeight = FontWeight.SemiBold),
                color = colors.onSurface,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            Row(
                modifier = Modifier.semantics { contentDescription = "$deviceTitle · $displayRuntime · $stateLabel" },
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                if (providerKnown) {
                    AgentBrandIcon(
                        engine = engine,
                        reportedProvider = reportedProvider ?: runtimeLabel,
                        size = 13.dp,
                    )
                }
                Text(
                    text = "$deviceTitle · $displayRuntime",
                    modifier = Modifier.weight(1f, fill = false),
                    style = MaterialTheme.typography.bodySmall,
                    color = colors.onSurfaceVariant,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                OrcaStatusDot(indicatorColor, 5.5.dp)
            }
        }
        Box {
            ChatRoundAction(label = "会话操作", onClick = { menuOpen = true }) {
                Canvas(Modifier.size(16.dp)) {
                    for (position in listOf(0.2f, 0.5f, 0.8f)) {
                        drawCircle(colors.onSurface, radius = 1.5.dp.toPx(), center = Offset(size.width * position, center.y))
                    }
                }
            }
            DropdownMenu(
                expanded = menuOpen,
                onDismissRequest = { menuOpen = false },
            ) {
                if (onOpenFind != null) {
                    DropdownMenuItem(
                        text = { Text("在会话中查找") },
                        onClick = {
                            menuOpen = false
                            onOpenFind()
                        },
                    )
                }
                DropdownMenuItem(
                    text = { Text(if (copiedHeaderId) "已复制会话 ID" else "复制会话 ID") },
                    onClick = {
                        clipboard.setText(AnnotatedString(sessionIdDisplay))
                        copiedHeaderId = true
                        menuOpen = false
                    },
                )
                if (hasUsage) {
                    DropdownMenuItem(
                        text = { Text(if (showUsage) "隐藏上下文用量" else "显示上下文用量") },
                        onClick = {
                            menuOpen = false
                            onToggleUsage()
                        },
                    )
                }
                DropdownMenuItem(
                    text = { Text(if (showQuickKeys) "隐藏快捷键" else "显示快捷键") },
                    enabled = actionsEnabled || showQuickKeys,
                    onClick = {
                        menuOpen = false
                        onToggleQuickKeys()
                    },
                )
                if (canReleaseControl && onReleaseControl != null) {
                    DropdownMenuItem(
                        text = { Text(if (codexSession) "归还控制" else "释放控制") },
                        onClick = {
                            menuOpen = false
                            onReleaseControl()
                        },
                    )
                }
                if (canDetachSession && onDetachSession != null) {
                    DropdownMenuItem(
                        text = { Text("退出托管") },
                        onClick = {
                            menuOpen = false
                            confirmDetach = true
                        },
                    )
                }
                DropdownMenuItem(
                    text = { Text("会话设置") },
                    onClick = {
                        menuOpen = false
                        onOpenSettings()
                    },
                )
            }
        }
    }
    if (confirmDetach && canDetachSession && onDetachSession != null) {
        DetachSessionConfirmDialog(
            onConfirm = {
                confirmDetach = false
                onDetachSession()
            },
            onDismiss = { confirmDetach = false },
        )
    }
}


@Composable
internal fun ChatRoundAction(
    label: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    content: @Composable () -> Unit,
) {
    val acrylic = LocalAcrylicGlass.current
    Box(
        modifier = modifier.size(44.dp),
        contentAlignment = Alignment.Center,
    ) {
        Surface(
            onClick = onClick,
            modifier = Modifier.size(36.dp).semantics { contentDescription = label },
            shape = CircleShape,
            color = if (acrylic) acrylicSurfaceColor(lightAlpha = 0.70f, darkAlpha = 0.56f) else MaterialTheme.colorScheme.surface,
            border = BorderStroke(1.dp, if (acrylic) acrylicBorderColor() else OrcaColors.borderSubtle),
            shadowElevation = 0.dp,
        ) {
            Box(contentAlignment = Alignment.Center) { content() }
        }
    }
}

@Composable
internal fun SessionControlStrip(
    releasing: Boolean,
    canAcquire: Boolean,
    canRelease: Boolean,
    canDetach: Boolean = false,
    readOnlyExternal: Boolean = false,
    acquiring: Boolean,
    busy: Boolean,
    codexSession: Boolean = true,
    onAcquire: () -> Unit,
    onRelease: () -> Unit,
    onDetach: (() -> Unit)? = null,
) {
    if (!releasing && !canAcquire && !canRelease && !readOnlyExternal) return
    var confirmDetach by remember { mutableStateOf(false) }
    val colors = MaterialTheme.colorScheme
    val isPureReadOnly = readOnlyExternal && !canAcquire && !canRelease
    val useNeutralTone = !codexSession && !releasing && !canRelease && !isPureReadOnly
    val accent =
        when {
            isPureReadOnly -> OrcaColors.accentBlue
            useNeutralTone -> colors.onSurfaceVariant
            else -> OrcaColors.accentAmber
        }
    val status = when {
        releasing -> "正在归还控制…"
        canRelease -> "AgentHub 已接管会话"
        isPureReadOnly -> "只读模式 · 桌面端正在运行此会话"
        useNeutralTone && acquiring -> "正在自动续接会话…"
        useNeutralTone -> "待续接 · 发消息自动继续"
        else -> "当前未接管 · 点右侧按钮接管会话"
    }
    val acrylic = LocalAcrylicGlass.current
    Surface(
        modifier =
            Modifier
                .fillMaxWidth()
                .padding(horizontal = OrcaSpace.lg, vertical = 4.dp),
        shape = RoundedCornerShape(14.dp),
        color =
            when {
                acrylic && useNeutralTone -> acrylicSurfaceColor(lightAlpha = 0.66f, darkAlpha = 0.52f)
                acrylic -> acrylicSurfaceColor(lightAlpha = 0.68f, darkAlpha = 0.54f)
                useNeutralTone -> colors.surfaceVariant.copy(alpha = 0.85f)
                else -> accent.copy(alpha = 0.08f)
            },
        border =
            BorderStroke(
                1.dp,
                when {
                    acrylic && useNeutralTone -> acrylicBorderColor()
                    acrylic -> accent.copy(alpha = 0.42f)
                    useNeutralTone -> colors.outlineVariant
                    else -> accent.copy(alpha = 0.34f)
                },
            ),
    ) {
        Row(
            modifier = Modifier.padding(horizontal = 14.dp, vertical = 9.dp),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Row(
                modifier = Modifier.weight(1f),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                OrcaStatusDot(accent, 5.5.dp)
                Text(
                    text = status,
                    style = MaterialTheme.typography.bodySmall,
                    color = if (useNeutralTone) colors.onSurfaceVariant else colors.onSurface,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(2.dp),
            ) {
                if (!releasing && canDetach && onDetach != null && !canRelease) {
                    OrcaCompactBannerAction(
                        label = "退出托管",
                        color = colors.onSurfaceVariant,
                        enabled = !acquiring && !busy,
                        onClick = { confirmDetach = true },
                    )
                }
                if (!releasing && (canRelease || canAcquire)) {
                    OrcaCompactBannerAction(
                        label = when {
                            canRelease -> if (codexSession) "归还控制" else "释放控制"
                            useNeutralTone && acquiring -> "续接中…"
                            useNeutralTone -> "立即续接"
                            acquiring -> "接管中…"
                            else -> "接管会话"
                        },
                        enabled = !acquiring && !busy,
                        onClick = if (canRelease) onRelease else onAcquire,
                    )
                }
            }
        }
    }
    if (confirmDetach && canDetach && onDetach != null) {
        DetachSessionConfirmDialog(
            onConfirm = {
                confirmDetach = false
                onDetach()
            },
            onDismiss = { confirmDetach = false },
        )
    }
}

@Composable
internal fun RemoteBottomConsoleDock(
    render: SessionPhase,
    mode: ComposerMode,
    sending: Boolean,
    canInterrupt: Boolean,
    interrupting: Boolean = false,
    hostOnline: Boolean,
    readOnlyExternal: Boolean = false,
    explicitTakeover: Boolean = true,
    showQuickKeys: Boolean,
    attachments: List<RemoteAttachment>,
    onRemoveAttachment: (RemoteAttachment) -> Unit,
    attachmentNotice: String?,
    draft: String,
    onDraftChange: (String) -> Unit,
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
    onInterrupt: () -> Unit,
    onKey: (String) -> Unit,
    onMacro: (String) -> Unit,
) {
    Column(modifier = Modifier.fillMaxWidth().padding(bottom = OrcaSpace.xs)) {
        if (!hostOnline) {
            Row(
                modifier = Modifier.padding(horizontal = OrcaSpace.lg, vertical = OrcaSpace.sm),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(OrcaSpace.sm),
            ) {
                val color = MaterialTheme.colorScheme.onSurfaceVariant
                OrcaMonitorIcon(color, 16.dp)
                Text(
                    text = "设备离线，连接恢复后继续同步。",
                    style = MaterialTheme.typography.bodySmall,
                    color = color,
                )
            }
        }

        AttachmentChips(
            attachments = attachments,
            onRemove = onRemoveAttachment,
        )
        attachmentNotice?.let { notice ->
            AttachmentNotice(
                message = notice,
                modifier =
                    Modifier.padding(horizontal = OrcaSpace.md, vertical = OrcaSpace.xxs),
            )
        }

        AnimatedVisibility(
            visible = showQuickKeys,
            enter =
                expandVertically(
                    animationSpec = tween(MotionTokens.Quick),
                    expandFrom = Alignment.Bottom,
                ) + fadeIn(tween(MotionTokens.Quick)),
            exit =
                shrinkVertically(
                    animationSpec = tween(MotionTokens.Quick),
                    shrinkTowards = Alignment.Bottom,
                ) + fadeOut(tween(MotionTokens.Quick)),
        ) {
            TerminalAccessoryBar(
                enabled = render.connected && !sending,
                onKey = onKey,
                onMacro = onMacro,
            )
        }

        Composer(
            draft = draft,
            onDraftChange = onDraftChange,
            mode = mode,
            hint =
                when (mode) {
                    ComposerMode.BLOCKED ->
                        when {
                            !hostOnline -> "设备离线"
                            readOnlyExternal -> "只读模式 · 当前会话仅支持查看"
                            else -> "会话续接中…"
                        }
                    ComposerMode.BUSY -> "输入下一条消息，完成后自动发送…"
                    ComposerMode.READY, ComposerMode.TAKE_CONTROL -> "输入消息…"
                },
            explicitTakeover = explicitTakeover,
            sending = sending,
            hasAttachments = attachments.isNotEmpty(),
            modelOptions = modelOptions,
            model = model,
            modelSwitchable = modelSwitchable,
            onModelChange = onModelChange,
            effort = effort,
            onEffortChange = onEffortChange,
            onSend = onSend,
            onQueue = onQueue,
            onAttach = onAttach,
            onAttachmentError = onAttachmentError,
            stoppable = render.stoppable,
            canInterrupt = canInterrupt,
            interrupting = interrupting,
            onInterrupt = onInterrupt,
        )
    }
}

@Composable
internal fun RemoteTranscriptArea(
    modifier: Modifier = Modifier,
    seeded: Boolean,
    seedError: String,
    scroll: RemoteTranscriptScroll,
    blocks: List<ConversationBlock> = emptyList(),
    blocksState: State<List<ConversationBlock>>? = null,
    flattenedState: State<FlattenedTranscript>? = null,
    pendingPrompts: List<OptimisticPrompt> = emptyList(),
    connected: Boolean,
    canReconnect: Boolean,
    onReconnect: () -> Unit,
    engine: EngineKind = EngineKind.CODEX,
    reportedProvider: String? = null,
    providerKnown: Boolean = true,
    readOnlyExternal: Boolean = false,
    runtimeLabel: String,
    isWaitingFirstAssistant: Boolean,
    retryingHint: String? = null,
    interrupting: Boolean = false,
    queuedBubble: InlineQueuedBubble? = null,
    canSendQueuedNow: Boolean = false,
    needsQueueResendConfirm: Boolean = false,
    onEditQueue: (QueuedPromptDraft) -> Unit = {},
    onCancelQueue: () -> Unit = {},
    onSendQueueNow: (QueuedPromptDraft) -> Unit = {},
) {
    val listState = scroll.listState
    val canJumpToLatest by remember(scroll) { derivedStateOf { scroll.canJumpToLatest } }
    val fallbackCache = remember { TranscriptFlattenCache() }
    val preSkeletonQueued =
        queuedBubble?.takeIf { it.status != UserMessageStatus.QUEUED }
    val postSkeletonQueued =
        queuedBubble?.takeIf { it.status == UserMessageStatus.QUEUED }
    val resolvedFlattened =
        if (flattenedState != null) {
            appendPendingPromptsToFlattened(flattenedState.value, pendingPrompts, preSkeletonQueued)
        } else {
            remember(blocks, fallbackCache) { fallbackCache.flatten(blocks) }
        }
    val rows = resolvedFlattened.rows
    val visiblePostSkeletonQueued =
        postSkeletonQueued?.takeIf {
            !isQueuedBubbleAlreadyRendered(resolvedFlattened, pendingPrompts, it)
        }
    val hasContent = rows.isNotEmpty() || visiblePostSkeletonQueued != null
    LaunchedEffect(scroll) {
        snapshotFlow {
            if (!scroll.shouldFollowLayout) {
                null
            } else {
                val info = listState.layoutInfo
                val last = info.visibleItemsInfo.lastOrNull()
                if (last != null &&
                    last.index == info.totalItemsCount - 1 &&
                    last.offset + last.size <= info.viewportEndOffset
                ) {
                    null
                } else {
                    Triple(info.totalItemsCount, last?.index ?: -1, (last?.offset ?: 0) + (last?.size ?: 0))
                }
            }
        }.collect { state ->
            if (state != null && state.first > 0 && scroll.shouldFollowLayout) {
                listState.requestScrollToItem(state.first - 1)
            }
        }
    }
    var activeToolGroup by remember { mutableStateOf<String?>(null) }
    val activeTools =
        if (activeToolGroup == null) {
            null
        } else {
            val selected = activeToolGroup
            val sourceBlocks = blocksState?.value ?: blocks
            remember(sourceBlocks, selected) {
                sourceBlocks.filterIsInstance<ConversationBlock.Activity>().firstNotNullOfOrNull { block ->
                    block.items.filter { it.kind == TranscriptKind.TOOL }
                        .takeIf { tools -> tools.any { it.displayKey == selected } }
                }
            }
        }
    if (activeTools != null) {
        ToolActivitySheet(items = activeTools, onDismiss = { activeToolGroup = null })
    }
    Box(modifier = modifier.fillMaxWidth()) {
        if (!seeded && !hasContent && seedError.isBlank()) {
            Column(
                modifier =
                    Modifier
                        .fillMaxSize()
                        .padding(horizontal = OrcaSpace.lg, vertical = OrcaSpace.sm),
                verticalArrangement = Arrangement.spacedBy(OrcaSpace.sm),
            ) {
                SkeletonBlock(64.dp)
                SkeletonRow()
                SkeletonBlock(96.dp)
            }
        } else {
            LazyColumn(
                state = listState,
                modifier = Modifier.fillMaxSize().nestedScroll(scroll),
                contentPadding =
                    PaddingValues(start = OrcaSpace.lg, top = OrcaSpace.md, end = OrcaSpace.lg),
                verticalArrangement = Arrangement.Top,
            ) {
                if (!hasContent) {
                    item(key = "session_hero") {
                        SessionHeroCard(
                            connected = connected,
                            canReconnect = canReconnect,
                            onReconnect = onReconnect,
                            engine = engine,
                            reportedProvider = reportedProvider,
                            providerKnown = providerKnown,
                            readOnlyExternal = readOnlyExternal,
                            runtimeLabel = runtimeLabel,
                        )
                    }
                }
                items(
                    rows,
                    key = { it.key },
                    contentType = { it.contentType },
                ) { row ->
                    val topPad = if (row.topSpacingDp > 0) Modifier.padding(top = row.topSpacingDp.dp) else Modifier
                    Box(modifier = Modifier.fillMaxWidth().then(topPad)) {
                        when (row) {
                            is TranscriptRow.UserRow -> {
                                val queuedItem = row.queuedItem
                                UserBubble(
                                    text = row.text,
                                    sending = row.sending,
                                    status = row.status,
                                    statusDetail = row.statusDetail,
                                    canSendQueuedNow = queuedItem != null && canSendQueuedNow,
                                    canEditQueued = queuedItem != null && queuedItem.submission == null,
                                    needsResendConfirm = queuedItem != null && needsQueueResendConfirm,
                                    previouslySubmitted = queuedItem?.submission != null,
                                    onSendQueuedNow = queuedItem?.let { item -> { onSendQueueNow(item) } },
                                    onEditQueued = queuedItem?.let { item -> { onEditQueue(item) } },
                                    onCancelQueued = queuedItem?.let { { onCancelQueue() } },
                                )
                            }
                            is TranscriptRow.SystemRow -> SystemLine(row.item)
                            is TranscriptRow.ActivityRow ->
                                ConversationActivity(
                                    items = row.items,
                                    onOpenTools = { activeToolGroup = row.blockKey },
                                    onExpandThought = scroll::pauseFollowing,
                                )
                            is TranscriptRow.AssistantThinkingRow ->
                                AssistantFlattenedSlot(row.isFirstInMessage, row.isLastInMessage) {
                                    ThinkingAccordion(
                                        thought = row.thought,
                                        isGenerating = row.isGenerating,
                                        onExpand = scroll::pauseFollowing,
                                    )
                                }
                            is TranscriptRow.AssistantBlockRow ->
                                AssistantFlattenedSlot(row.isFirstInMessage, row.isLastInMessage) {
                                    if (row.selectable) {
                                        SelectionContainer {
                                            MarkdownDisplayBlockView(
                                                block = row.block,
                                                proseStyle = MaterialTheme.typography.bodyLarge,
                                            )
                                        }
                                    } else {
                                        MarkdownDisplayBlockView(
                                            block = row.block,
                                            proseStyle = MaterialTheme.typography.bodyLarge,
                                        )
                                    }
                                }
                            is TranscriptRow.AssistantCopyRow ->
                                AssistantFlattenedSlot(isFirstInMessage = false, isLastInMessage = row.isLastInMessage) {
                                    AssistantCopyActionButton(itemId = row.itemId, copyText = row.copyText)
                                }
                            is TranscriptRow.AssistantCaretRow ->
                                AssistantFlattenedSlot(row.isFirstInMessage, row.isLastInMessage) {
                                    StreamingCaret()
                                }
                        }
                    }
                }
                if (isWaitingFirstAssistant) {
                    item(key = "agent_thinking_skeleton") {
                        Box(modifier = Modifier.fillMaxWidth().padding(top = OrcaSpace.md)) {
                            AgentThinkingSkeleton(
                                agentLabel = runtimeLabel,
                                statusHint = retryingHint,
                                interrupting = interrupting,
                            )
                        }
                    }
                }
                if (visiblePostSkeletonQueued != null) {
                    item(key = "queued-${visiblePostSkeletonQueued.draft.clientCmdId}", contentType = "USER") {
                        Box(modifier = Modifier.fillMaxWidth().padding(top = 12.dp)) {
                            UserBubble(
                                text = visiblePostSkeletonQueued.text,
                                sending = false,
                                status = visiblePostSkeletonQueued.status,
                                statusDetail = visiblePostSkeletonQueued.detail,
                                canSendQueuedNow = canSendQueuedNow,
                                canEditQueued = visiblePostSkeletonQueued.draft.submission == null,
                                needsResendConfirm = needsQueueResendConfirm,
                                previouslySubmitted = visiblePostSkeletonQueued.draft.submission != null,
                                onSendQueuedNow = { onSendQueueNow(visiblePostSkeletonQueued.draft) },
                                onEditQueued = { onEditQueue(visiblePostSkeletonQueued.draft) },
                                onCancelQueued = onCancelQueue,
                            )
                        }
                    }
                }
                item(key = "transcript-end") { Spacer(Modifier.height(OrcaSpace.md)) }
            }
        }

        AnimatedVisibility(
            visible = canJumpToLatest && hasContent,
            modifier =
                Modifier
                    .align(Alignment.BottomEnd)
                    .padding(end = OrcaSpace.lg, bottom = OrcaSpace.sm),
            enter =
                fadeIn(tween(MotionTokens.Quick)) +
                    slideInVertically(tween(MotionTokens.Standard)) { it / 2 },
            exit =
                fadeOut(tween(MotionTokens.Quick)) +
                    slideOutVertically(tween(MotionTokens.Quick)) { it / 2 },
        ) {
            Surface(
                onClick = scroll::followLatest,
                modifier = Modifier.minimumInteractiveComponentSize(),
                shape = RoundedCornerShape(OrcaRadius.pill),
                color = OrcaColors.surfaceBright,
                shadowElevation = 3.dp,
            ) {
                Text(
                    text = "回到最新 ↓",
                    style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.SemiBold),
                    color = OrcaColors.onBright,
                    modifier = Modifier.padding(horizontal = OrcaSpace.md, vertical = 8.dp),
                )
            }
        }
    }
}
