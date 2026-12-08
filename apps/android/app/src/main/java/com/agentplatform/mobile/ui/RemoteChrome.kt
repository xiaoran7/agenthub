package com.agentplatform.mobile.ui

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.tween
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkVertically
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutVertically
import androidx.compose.foundation.background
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
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.minimumInteractiveComponentSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.State
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.input.nestedscroll.nestedScroll
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.agentplatform.mobile.data.CatalogModel
import com.agentplatform.mobile.data.ComposerMode
import com.agentplatform.mobile.data.EffortLevel
import com.agentplatform.mobile.data.EngineKind
import com.agentplatform.mobile.data.ExecutionState
import com.agentplatform.mobile.data.MessageImageData
import com.agentplatform.mobile.data.QueuedPromptDraft
import com.agentplatform.mobile.data.RemoteAttachment
import com.agentplatform.mobile.data.SessionPhase

// =========================================================================
// Remote session chrome: bottom dock & transcript list area
// (RemoteSessionTopBar + ChatRoundAction live in RemoteTopBar.kt)
// =========================================================================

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
    Column(modifier = Modifier.fillMaxWidth().padding(bottom = OrcaSpace.sm)) {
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
            readOnlyExternal = readOnlyExternal,
            hint =
                when (mode) {
                    ComposerMode.BLOCKED ->
                        when {
                            !hostOnline -> "电脑离线 · 可先输入草稿…"
                            readOnlyExternal -> "只读查看 · 桌面端正在运行此会话"
                            else -> "正在重连 · 可先输入草稿…"
                        }
                    ComposerMode.BUSY -> "输入下一条消息，完成后自动发送…"
                    ComposerMode.READY, ComposerMode.TAKE_CONTROL -> "输入消息…"
                },
            explicitTakeover = false,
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
    activityBlocksState: State<List<ConversationBlock>>? = null,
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
    executionState: ExecutionState = ExecutionState.UNKNOWN,
    turnLive: Boolean = isWaitingFirstAssistant,
    activeTurnKey: String = "",
    eventPlanSteps: List<PlanStepEntry> = emptyList(),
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
            appendPendingPromptsToFlattened(flattenedState.value, pendingPrompts, preSkeletonQueued, promptsAccepted = executionState == ExecutionState.RUNNING)
        } else {
            remember(blocks, fallbackCache) { fallbackCache.flatten(blocks) }
        }
    val rows = resolvedFlattened.rows
    val visiblePostSkeletonQueued =
        postSkeletonQueued?.takeIf {
            !isQueuedBubbleAlreadyRendered(resolvedFlattened, pendingPrompts, it)
        }
    val hasContent = rows.isNotEmpty() || visiblePostSkeletonQueued != null
    val density = LocalDensity.current
    var viewportHeightPx by remember { mutableIntStateOf(0) }
    val stageMetrics =
        remember(viewportHeightPx, density.density) {
            ChatViewportStageMath.computeMetrics(viewportHeightPx, density.density)
        }
    val lastUserRowIndex =
        remember(rows, hasContent) {
            val idx = rows.indexOfLast { it is TranscriptRow.UserRow }
            if (idx < 0) -1 else if (hasContent) idx else idx + 1
        }
    val dynamicSpacerPx by
        remember(scroll, lastUserRowIndex, stageMetrics, density.density) {
            derivedStateOf {
                computeMeasuredTurnSpacerPx(
                    layoutInfo = listState.layoutInfo,
                    stageActive = scroll.stageActive,
                    lastUserRowIndex = lastUserRowIndex,
                    metrics = stageMetrics,
                    density = density.density,
                )
            }
        }
    val userRowCount = remember(rows) { rows.count { it is TranscriptRow.UserRow } }
    val pendingPromptIds = remember(pendingPrompts) { pendingPrompts.map { it.id } }
    RemoteTranscriptScrollEffects(
        scroll = scroll,
        pendingPromptIds = pendingPromptIds,
        lastUserRowIndex = lastUserRowIndex,
        userRowCount = userRowCount,
        metrics = stageMetrics,
        density = density.density,
        dynamicSpacerPx = dynamicSpacerPx,
    )
    val currentBlocks = blocksState?.value ?: blocks
    val activityBlocks = activityBlocksState?.value ?: currentBlocks
    val awaitingDelivery = isAwaitingPromptDelivery(executionState, pendingPrompts.isNotEmpty(), activityBlocks)
    val effectiveTurnLive = turnLive && !awaitingDelivery
    val effectiveWaitingFirst = isWaitingFirstAssistant && !awaitingDelivery
    val turnScopeBlocks = resolveCurrentTurnScopeBlocks(activityBlocks, pendingPrompts.isNotEmpty())
    val livePlanSteps = remember(turnScopeBlocks, eventPlanSteps, effectiveTurnLive) {
        extractLivePlanSteps(turnScopeBlocks, eventPlanSteps, effectiveTurnLive)
    }
    val runningBgTasks = remember(activityBlocks) { extractRunningBackgroundTasks(activityBlocks) }
    val hasActivitySinceUser = remember(turnScopeBlocks) {
        val lastUserIdx = turnScopeBlocks.indexOfLast { it is ConversationBlock.Single && it.item.kind == TranscriptKind.USER }
        val start = if (lastUserIdx >= 0) lastUserIdx + 1 else 0
        (start until turnScopeBlocks.size).any { turnScopeBlocks[it] is ConversationBlock.Activity }
    }
    val hasStreamingAssistantBody = rows.lastOrNull() is TranscriptRow.AssistantCaretRow
    val turnActive = effectiveTurnLive || effectiveWaitingFirst
    val currentTurnTools = remember(turnScopeBlocks) { collectCurrentTurnTools(turnScopeBlocks) }
    val hasRunningForegroundTool = remember(currentTurnTools) {
        currentTurnTools.any {
            it.state == ToolState.RUNNING && !it.background && !looksLikeBackgroundTaskOutput(it.output ?: it.text)
        }
    }
    val showLiveShimmer = effectiveWaitingFirst || (
        effectiveTurnLive && !hasStreamingAssistantBody &&
            (runningBgTasks.isEmpty() || interrupting || !retryingHint.isNullOrBlank() || hasRunningForegroundTool)
        )
    val liveActionLabel = remember(turnScopeBlocks, interrupting, retryingHint, hasActivitySinceUser) {
        resolveLiveActivityLabel(turnScopeBlocks, interrupting, retryingHint, hasActivitySinceUser)
    }
    var liveStartedAtMs by remember(scroll) { mutableStateOf<Long?>(null) }; var lastLiveTurnKey by remember(scroll) { mutableStateOf(activeTurnKey) }
    var bgStartedAtMs by remember(scroll) { mutableStateOf<Long?>(null) }
    var liveElapsedSec by remember(scroll) { mutableStateOf(0L) }; var bgElapsedSec by remember(scroll) { mutableStateOf(0L) }
    LaunchedEffect(scroll, turnActive, activeTurnKey, runningBgTasks.isNotEmpty()) {
        val now = System.currentTimeMillis()
        if (turnActive) {
            val isProvisionalPromotion =
                lastLiveTurnKey.startsWith("u:") && activeTurnKey.isNotEmpty() && !activeTurnKey.startsWith("u:")
            if (liveStartedAtMs == null || (lastLiveTurnKey != activeTurnKey && !isProvisionalPromotion)) {
                liveStartedAtMs = now
                liveElapsedSec = 0L
            }
            lastLiveTurnKey = activeTurnKey
        } else {
            liveStartedAtMs = null
            liveElapsedSec = 0L
            lastLiveTurnKey = activeTurnKey
        }
        if (runningBgTasks.isNotEmpty()) { if (bgStartedAtMs == null) bgStartedAtMs = now }
        else { bgStartedAtMs = null; bgElapsedSec = 0L }
        while (turnActive || runningBgTasks.isNotEmpty()) {
            val tick = System.currentTimeMillis()
            liveStartedAtMs?.let { liveElapsedSec = ((tick - it) / 1000L).coerceAtLeast(0L) }
            bgStartedAtMs?.let { bgElapsedSec = ((tick - it) / 1000L).coerceAtLeast(0L) }
            kotlinx.coroutines.delay(1000L)
        }
    }

    var activeToolGroup by remember { mutableStateOf<String?>(null) }
    var showBgTasksSheet by remember { mutableStateOf(false) }
    var showTurnToolsSheet by remember { mutableStateOf(false) }
    var assistantLightbox by remember { mutableStateOf<Pair<List<MessageImageData>, Int>?>(null) }
    assistantLightbox?.let { (imgs, idx) ->
        FullscreenImageLightbox(
            images = imgs,
            initialIndex = idx,
            onDismiss = { assistantLightbox = null },
        )
    }
    val activeTools =
        if (activeToolGroup == null) {
            null
        } else {
            val selected = activeToolGroup
            remember(activityBlocks, selected) {
                activityBlocks.filterIsInstance<ConversationBlock.Activity>().firstNotNullOfOrNull { block ->
                    block.items.filter { it.kind == TranscriptKind.TOOL }
                        .takeIf { tools -> tools.any { it.displayKey == selected } }
                }
            }
        }
    if (activeTools != null) {
        ToolActivitySheet(items = activeTools, onDismiss = { activeToolGroup = null })
    } else if (showBgTasksSheet && runningBgTasks.isNotEmpty()) {
        ToolActivitySheet(items = runningBgTasks, onDismiss = { showBgTasksSheet = false })
    } else if (showTurnToolsSheet && currentTurnTools.isNotEmpty()) {
        ToolActivitySheet(items = currentTurnTools, onDismiss = { showTurnToolsSheet = false })
    }
    Box(modifier = modifier.fillMaxWidth().onSizeChanged { viewportHeightPx = it.height }) {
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
                    PaddingValues(start = OrcaSpace.lg, top = OrcaSpace.md, end = OrcaSpace.lg, bottom = 12.dp),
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
                                    images = row.images,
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
                            is TranscriptRow.AssistantImagesRow ->
                                AssistantFlattenedSlot(row.isFirstInMessage, row.isLastInMessage) {
                                    MessageImageStrip(
                                        images = row.images,
                                        alignEnd = false,
                                        onImageClick = { idx -> assistantLightbox = row.images to idx },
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
                if (livePlanSteps.isNotEmpty()) {
                    item(key = "live_plan_checklist") {
                        LivePlanChecklist(
                            steps = livePlanSteps,
                            modifier = Modifier.padding(top = OrcaSpace.md),
                        )
                    }
                }
                if (runningBgTasks.isNotEmpty()) {
                    item(key = "running_bg_tasks") {
                        RunningBackgroundTasksStrip(
                            tasks = runningBgTasks,
                            elapsedText = if (bgElapsedSec >= 1L) formatElapsedCompact(bgElapsedSec) else null,
                            prefixBackground = showLiveShimmer,
                            onOpenTasks = { showBgTasksSheet = true },
                            modifier = Modifier.padding(top = OrcaSpace.sm),
                        )
                    }
                }
                if (showLiveShimmer) {
                    item(key = "agent_thinking_skeleton") {
                        LiveTurnStatusRow(
                            label = liveActionLabel,
                            elapsedText = if (liveElapsedSec >= 1L) formatElapsedCompact(liveElapsedSec) else null,
                            interrupting = interrupting,
                            retrying = !retryingHint.isNullOrBlank(),
                            shimmer = runningBgTasks.isEmpty(),
                            onClick = if (currentTurnTools.isNotEmpty()) ({ showTurnToolsSheet = true }) else null,
                            modifier = Modifier.padding(top = OrcaSpace.sm),
                        )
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
                                images = visiblePostSkeletonQueued.images,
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
                item(key = "transcript-end") { Spacer(Modifier.height(with(density) { dynamicSpacerPx.toDp() })) }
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
                onClick = scroll::requestJumpToLatest,
                modifier = Modifier.minimumInteractiveComponentSize(),
                shape = RoundedCornerShape(OrcaRadius.pill),
                color = OrcaColors.surfaceBright,
                shadowElevation = 3.dp,
            ) {
                Row(
                    modifier = Modifier.padding(horizontal = OrcaSpace.md, vertical = 8.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    if (turnActive) {
                        Box(Modifier.size(7.dp).clip(CircleShape).background(OrcaColors.accentBlue))
                    }
                    Text(
                        text = "回到最新 ↓",
                        style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.SemiBold),
                        color = OrcaColors.onBright,
                    )
                }
            }
        }
    }
}
