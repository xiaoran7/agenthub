package com.agentplatform.mobile.ui

import android.content.Context
import android.net.Uri
import android.view.WindowManager
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.tween
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkVertically
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.displayCutout
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.union
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.State
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import kotlinx.coroutines.delay
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import com.agentplatform.mobile.data.AppearancePreferences
import com.agentplatform.mobile.data.CatalogModel
import com.agentplatform.mobile.data.ChatWallpaperPreset
import com.agentplatform.mobile.data.ComposerMode
import com.agentplatform.mobile.data.EffortLevel
import com.agentplatform.mobile.data.EngineKind
import com.agentplatform.mobile.data.ExecutionState
import com.agentplatform.mobile.data.PendingApproval
import com.agentplatform.mobile.data.PendingQuestion
import com.agentplatform.mobile.data.PermissionMode
import com.agentplatform.mobile.data.RemoteAttachment
import com.agentplatform.mobile.data.RemoteCommandRecord
import com.agentplatform.mobile.data.SessionPhase
import com.agentplatform.mobile.data.findActivity
import com.agentplatform.mobile.data.optStringOrEmpty

/** Keeps the phone display awake while a remote Agent turn is actively running. */
@Composable
internal fun KeepScreenOnWhileRunning(active: Boolean) {
    val context = LocalContext.current
    DisposableEffect(context, active) {
        val window = context.findActivity()?.window
        if (active) {
            window?.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        }
        onDispose {
            if (active) {
                window?.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
            }
        }
    }
}

internal val NON_RESUMABLE_CONNECT_CODES =
    setOf("external_session_not_resumable", "attach_not_supported", "native_writer_busy")

internal fun isNonResumableConnectRejection(outcome: RejectedCommandOutcome): Boolean =
    outcome.latestAction == "connect" && outcome.latestCode in NON_RESUMABLE_CONNECT_CODES

internal fun extractFailedQuestionIds(commands: List<RemoteCommandRecord>): Set<String> =
    commands
        .filter { cmd ->
            cmd.action == "answer_question" &&
                cmd.hasReceipt && cmd.receiptStatus.let { s -> s.isNotEmpty() && s != "accepted" }
        }
        .mapNotNull { cmd ->
            cmd.commandQuestionId.takeIf(String::isNotBlank)
        }
        .toSet()

internal data class AttachmentPickOutcome(
    val attachments: List<RemoteAttachment>,
    val notice: String?,
)

internal suspend fun mergePickedAttachments(
    context: Context,
    uris: List<Uri>,
    current: List<RemoteAttachment>,
): AttachmentPickOutcome {
    val (ready, notice) =
        readPickedAttachments(
            context = context,
            uris = uris,
            existingCount = current.size,
            existingAttachments = current,
        )
    if (ready.isEmpty()) {
        return AttachmentPickOutcome(current, notice)
    }
    val merged = mergeAttachmentsWithinBudget(current, ready)
    val finalNotice =
        notice ?: if (merged.droppedCount > 0) "有 ${merged.droppedCount} 个附件超出总大小或数量上限，未加入" else null
    return AttachmentPickOutcome(merged.attachments, finalNotice)
}

/**
 * Pure presentation scaffold for [RemoteScreen]: renders custom wallpaper,
 * ambient halo, find-in-chat bar, chrome, transcript, and bottom composer dock.
 */
@Composable
internal fun RemoteSessionLayout(
    prefs: AppearancePreferences,
    turnLive: Boolean,
    waiting: Boolean,
    titleText: String,
    deviceTitle: String,
    runtimeLabel: String,
    engine: EngineKind,
    reportedProvider: String?,
    providerKnown: Boolean,
    readOnlyExternal: Boolean,
    codexSession: Boolean,
    hostOnline: Boolean,
    controlConnected: Boolean,
    state: ExecutionState,
    render: SessionPhase,
    mode: ComposerMode,
    composerSending: Boolean,
    sending: Boolean,
    interrupting: Boolean = false,
    reconnecting: Boolean,
    takeoverActive: Boolean = false,
    releasingControl: Boolean,
    canReconnect: Boolean,
    canRelease: Boolean,
    canReleaseInMenu: Boolean = canRelease,
    canDetach: Boolean = false,
    sessionIdDisplay: String,
    usage: ContextUsage?,
    showUsage: Boolean,
    showQuickKeys: Boolean,
    showFindBar: Boolean,
    findQuery: String,
    findMatchCount: Int,
    findMatchIndex: Int,
    otherAttention: List<AttentionItem>,
    bannerError: String,
    turnFailure: TurnFailure?,
    dismissedFailure: String?,
    approvals: List<PendingApproval>,
    questions: List<PendingQuestion>,
    submittingApprovalIds: Set<String> = emptySet(),
    submittingQuestionIds: Set<String>,
    seeded: Boolean,
    seedError: String,
    transcriptScroll: RemoteTranscriptScroll,
    blocksState: State<List<ConversationBlock>>,
    activityBlocksState: State<List<ConversationBlock>> = blocksState,
    flattenedState: State<FlattenedTranscript>,
    pendingPrompts: List<OptimisticPrompt>,
    isWaitingFirstAssistant: Boolean,
    activeTurnKey: String = "",
    eventPlanSteps: List<PlanStepEntry> = emptyList(),
    queuedPrompt: QueuedPromptDraft? = null,
    failedQueueIds: Set<String> = emptySet(),
    queuedBubble: InlineQueuedBubble?,
    queueRecoveryGeneration: String?,
    declineFeedbackRecovery: DeclineFeedbackRecoveryState? = null,
    attachments: List<RemoteAttachment>,
    attachmentNotice: String?,
    draft: String,
    effort: EffortLevel,
    modelOptions: List<CatalogModel>,
    model: String,
    modelSwitchable: Boolean = true,
    permissionMode: PermissionMode,
    showSettingsSheet: Boolean,
    switcherBadgeCount: Int = 0,
    switcherHasAttention: Boolean = false,
    onOpenSwitcher: (() -> Unit)? = null,
    onRetryConnection: (() -> Unit)? = null,
    showContinueChip: Boolean = false,
    onContinueInterrupted: () -> Unit = {},
    onDeclineApprovalWithFeedback: ((PendingApproval, String, (Boolean, String?) -> Unit) -> Unit)? = null,
    onRetryDeclineFeedbackQueue: () -> Unit = {},
    onAppendDeclineFeedbackToDraft: () -> Unit = {},
    onDismissDeclineFeedbackRecovery: () -> Unit = {},
    onBack: () -> Unit,
    onSwitchSession: (String) -> Unit,
    onToggleUsage: () -> Unit,
    onToggleQuickKeys: () -> Unit,
    onOpenFind: () -> Unit,
    onFindQueryChange: (String) -> Unit,
    onFindPrev: () -> Unit,
    onFindNext: () -> Unit,
    onCloseFind: () -> Unit,
    onOpenSettings: () -> Unit,
    onAcquire: () -> Unit,
    onRelease: () -> Unit,
    onDetach: () -> Unit = {},
    onDismissError: () -> Unit = {},
    onDismissFailure: (String) -> Unit,
    onResolveApproval: (PendingApproval, Boolean) -> Unit,
    onAnswerQuestion: (PendingQuestion, Any) -> Unit,
    onEditQueue: (QueuedPromptDraft) -> Unit,
    onCancelQueue: () -> Unit,
    onSendQueueNow: (QueuedPromptDraft) -> Unit,
    onRemoveAttachment: (RemoteAttachment) -> Unit,
    onDraftChange: (String) -> Unit,
    onEffortChange: (EffortLevel) -> Unit,
    onSend: () -> Unit,
    onQueue: () -> Unit,
    onAttach: (List<Uri>) -> Unit,
    onAttachmentError: (String) -> Unit,
    onInterrupt: () -> Unit,
    onKey: (String) -> Unit,
    onMacro: (String) -> Unit,
    onModelChange: (String) -> Unit,
    onPermissionModeChange: (PermissionMode) -> Unit,
    onRefreshModels: () -> Unit,
    onDismissSettings: () -> Unit,
) {
    val hasWallpaper = prefs.wallpaperPreset != ChatWallpaperPreset.NONE || prefs.acrylicGlass
    Box(
        modifier =
            Modifier
                .fillMaxSize()
                .background(MaterialTheme.colorScheme.background)
                .then(if (!hasWallpaper) Modifier.ambientHalo() else Modifier),
        contentAlignment = Alignment.TopCenter,
    ) {
        if (hasWallpaper) {
            ChatWallpaperLayer(
                preset = prefs.wallpaperPreset,
                strength = prefs.wallpaperStrength,
                blur = prefs.wallpaperBlur,
                version = prefs.wallpaperVersion,
                acrylicGlass = prefs.acrylicGlass,
                modifier = Modifier.fillMaxSize(),
            )
        }

        CompositionLocalProvider(LocalHasWallpaper provides hasWallpaper) {
            Column(
                modifier =
                    Modifier
                        .widthIn(max = 920.dp)
                        .fillMaxSize()
                        .statusBarsPadding()
                        .windowInsetsPadding(WindowInsets.ime.union(WindowInsets.navigationBars))
                        .windowInsetsPadding(WindowInsets.displayCutout.only(WindowInsetsSides.Horizontal)),
            ) {
                RemoteSessionTopBar(
                    titleText = titleText,
                    deviceTitle = deviceTitle,
                    runtimeLabel = runtimeLabel,
                    engine = engine,
                    reportedProvider = reportedProvider,
                    providerKnown = providerKnown,
                readOnly = readOnlyExternal,
                hostOnline = hostOnline,
                controlConnected = controlConnected,
                reconnecting = reconnecting,
                state = state,
                hasRunningBackgroundTasks = remember(activityBlocksState.value) { extractRunningBackgroundTasks(activityBlocksState.value).isNotEmpty() },
                actionsEnabled = render.connected && !composerSending,
                sessionIdDisplay = sessionIdDisplay,
                hasUsage = usage != null,
                showUsage = showUsage,
                showQuickKeys = showQuickKeys,
                onBack = onBack,
                onToggleUsage = onToggleUsage,
                onToggleQuickKeys = onToggleQuickKeys,
                onOpenFind = onOpenFind,
                canReleaseControl = canReleaseInMenu,
                codexSession = codexSession,
                onReleaseControl = onRelease,
                canDetachSession = canDetach,
                onDetachSession = onDetach,
                switcherBadgeCount = switcherBadgeCount,
                switcherHasAttention = switcherHasAttention,
                onOpenSwitcher = onOpenSwitcher,
                onRetryConnection = onRetryConnection,
                onOpenSettings = onOpenSettings,
            )

            val subNav = LocalSubagentNavigator.current
            if (subNav.family?.isViewingSubagent == true && subNav.onOpenParent != null) {
                SubagentContextBanner(
                    family = subNav.family,
                    onOpenParent = subNav.onOpenParent,
                    onOpenSwitcher = onOpenSwitcher,
                )
            }

            if (showFindBar) {
                FindInChatBar(
                    query = findQuery,
                    onQueryChange = onFindQueryChange,
                    matchCount = findMatchCount,
                    currentMatch = findMatchIndex,
                    onPrev = onFindPrev,
                    onNext = onFindNext,
                    onClose = onCloseFind,
                )
            }

            val topNotice =
                resolveSessionTopNotice(
                    bannerError = bannerError,
                    turnFailure = turnFailure,
                    dismissedFailure = dismissedFailure,
                    turnLive = turnLive,
                    seeded = seeded,
                    readOnlyExternal = readOnlyExternal,
                    canAcquire = canReconnect,
                    canRelease = canRelease,
                    releasingControl = releasingControl,
                )
            SingleSessionTopNoticeSlot(
                notice = topNotice,
                onDismissError = onDismissError,
                onDismissFailure = onDismissFailure,
            )

            AnimatedVisibility(
                visible = showUsage && usage != null,
                enter = fadeIn(tween(180)) + expandVertically(tween(200)),
                exit = fadeOut(tween(150)) + shrinkVertically(tween(180)),
            ) {
                if (usage != null) {
                    ContextCapacityStrip(
                        usage = usage,
                        modifier = Modifier.padding(horizontal = OrcaSpace.lg, vertical = OrcaSpace.xxs),
                    )
                }
            }

            val canSendQueuedNow =
                (mode == ComposerMode.READY || mode == ComposerMode.TAKE_CONTROL) &&
                    !composerSending &&
                    (queueRecoveryGeneration == null || seeded)

            RemoteTranscriptArea(
                modifier = Modifier.weight(1f),
                seeded = seeded,
                seedError = seedError,
                scroll = transcriptScroll,
                blocksState = blocksState,
                activityBlocksState = activityBlocksState,
                flattenedState = flattenedState,
                pendingPrompts = pendingPrompts,
                connected = render.connected,
                canReconnect = canReconnect,
                onReconnect = onAcquire,
                engine = engine,
                reportedProvider = reportedProvider,
                providerKnown = providerKnown,
                readOnlyExternal = readOnlyExternal,
                runtimeLabel = runtimeLabel,
                isWaitingFirstAssistant = isWaitingFirstAssistant,
                executionState = state,
                turnLive = turnLive && approvals.isEmpty() && questions.isEmpty(),
                activeTurnKey = activeTurnKey,
                eventPlanSteps = eventPlanSteps,
                retryingHint =
                    turnFailure?.takeIf { it.retrying && turnLive && it.message == dismissedFailure }?.message,
                interrupting = interrupting,
                queuedBubble = queuedBubble,
                canSendQueuedNow = canSendQueuedNow,
                needsQueueResendConfirm = queueRecoveryGeneration != null,
                onEditQueue = onEditQueue,
                onCancelQueue = onCancelQueue,
                onSendQueueNow = onSendQueueNow,
            )

            RemoteInterventionRail(
                approvals = approvals,
                questions = questions,
                enabled = render.connected && !sending,
                submittingApprovalIds = submittingApprovalIds,
                submittingQuestionIds = submittingQuestionIds,
                onResolveApproval = onResolveApproval,
                onDeclineWithFeedback = onDeclineApprovalWithFeedback,
                onAnswerQuestion = onAnswerQuestion,
            )

            ContinueInterruptedBar(
                visible = showContinueChip && approvals.isEmpty() && questions.isEmpty(),
                onContinue = onContinueInterrupted,
            )

            val declineQueueNotice =
                resolveDeclineQueueBannerNotice(
                    queued = queuedPrompt,
                    mode = mode,
                    queueRecoveryGeneration = queueRecoveryGeneration,
                    failedQueueIds = failedQueueIds,
                )
            DeclineFeedbackRecoveryBanner(
                recovery = declineFeedbackRecovery,
                queuedPrompt = queuedPrompt,
                queuedNotice = declineQueueNotice,
                canSendQueuedNow = canSendQueuedNow,
                onRetryQueue = onRetryDeclineFeedbackQueue,
                onAppendToDraft = onAppendDeclineFeedbackToDraft,
                onDismissRecovery = onDismissDeclineFeedbackRecovery,
                onSendQueuedNow = onSendQueueNow,
                onEditQueue = onEditQueue,
                onCancelQueue = onCancelQueue,
            )

            RemoteBottomConsoleDock(
                render = render,
                mode = mode,
                sending = composerSending,
                canInterrupt = !sending,
                interrupting = interrupting,
                hostOnline = hostOnline,
                readOnlyExternal = readOnlyExternal,
                explicitTakeover = codexSession,
                showQuickKeys = showQuickKeys,
                attachments = attachments,
                onRemoveAttachment = onRemoveAttachment,
                attachmentNotice = attachmentNotice,
                draft = draft,
                onDraftChange = onDraftChange,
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
                onInterrupt = onInterrupt,
                onKey = onKey,
                onMacro = onMacro,
            )

            if (showSettingsSheet) {
                SessionSettingsSheet(
                    modelOptions = modelOptions,
                    model = model,
                    onModelChange = onModelChange,
                    effort = effort,
                    onEffortChange = onEffortChange,
                    permissionMode = permissionMode,
                    onPermissionModeChange = onPermissionModeChange,
                    sessionIdText = sessionIdDisplay,
                    enabled = (render.connected || mode == ComposerMode.TAKE_CONTROL) && !sending,
                    onRefreshModels = onRefreshModels,
                    onDismiss = onDismissSettings,
                )
            }
        }
        }

    }
}

@Composable
internal fun QueuedPromptResendDialog(
    previouslySubmitted: Boolean,
    onDismissRequest: () -> Unit,
    onConfirm: () -> Unit,
) {
    val description = if (previouslySubmitted) {
        "Runner 已重启，上一条消息的发送结果待确认。请先核对会话记录，重发可能让助手再执行一次。"
    } else {
        "Runner 已重启。确认将这条待发消息发送到当前会话。"
    }
    AlertDialog(
        onDismissRequest = onDismissRequest,
        title = { Text(if (previouslySubmitted) "重新发送消息？" else "发送待发消息？") },
        text = { Text(description) },
        dismissButton = { TextButton(onClick = onDismissRequest) { Text("取消") } },
        confirmButton = {
            TextButton(onClick = onConfirm) { Text(if (previouslySubmitted) "确认重发" else "确认发送") }
        },
    )
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun DetachSessionConfirmDialog(
    onConfirm: () -> Unit,
    onDismiss: () -> Unit,
) {
    val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)
    ModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = sheetState,
        containerColor = OrcaColors.bgPanel,
        shape = RoundedCornerShape(topStart = 24.dp, topEnd = 24.dp),
    ) {
        Column(
            modifier =
                Modifier
                    .fillMaxWidth()
                    .navigationBarsPadding()
                    .padding(horizontal = 20.dp)
                    .padding(bottom = 24.dp),
            verticalArrangement = Arrangement.spacedBy(OrcaSpace.md),
        ) {
            Text(
                text = "退出远程托管？",
                style = MaterialTheme.typography.titleLarge,
                color = MaterialTheme.colorScheme.onSurface,
            )
            Text(
                text = "退出远程托管后，本机 CLI 会话历史仍会保留，可随时从历史候选重新接入。",
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            Surface(
                onClick = onConfirm,
                modifier = Modifier.fillMaxWidth().heightIn(min = OrcaSpace.touch),
                shape = RoundedCornerShape(OrcaRadius.button),
                color = OrcaColors.accentRed,
            ) {
                Box(
                    modifier = Modifier.fillMaxWidth().padding(vertical = 14.dp),
                    contentAlignment = Alignment.Center,
                ) {
                    Text(
                        text = "确认退出托管",
                        style = MaterialTheme.typography.labelLarge.copy(fontWeight = FontWeight.SemiBold),
                        color = MaterialTheme.colorScheme.onError,
                    )
                }
            }
            OrcaSecondaryButton(
                label = "取消",
                modifier = Modifier.fillMaxWidth(),
                onClick = onDismiss,
            )
        }
    }
}
