package com.agentplatform.mobile.ui

import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.animation.core.tween
import androidx.compose.foundation.gestures.animateScrollBy
import androidx.compose.foundation.lazy.LazyListLayoutInfo
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.MutableIntState
import androidx.compose.runtime.MutableState
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.input.nestedscroll.NestedScrollConnection
import androidx.compose.ui.input.nestedscroll.NestedScrollSource
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.Velocity
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

internal enum class TranscriptScrollMode {
    FOLLOW_BOTTOM,
    PROMPT_ANCHORED,
    PAUSED,
}

internal data class AndroidViewportStageMetrics(
    val viewportHeightPx: Int,
    val anchorTopPx: Int,
    val restCushionPx: Int,
    val stageHeightPx: Int,
)

internal object ChatViewportStageMath {
    const val REST_CUSHION_DP: Int = 68
    const val MIN_ANCHOR_TOP_DP: Int = 48
    const val MAX_ANCHOR_TOP_DP: Int = 136
    const val COMPACT_ANCHOR_TOP_DP: Int = 20
    const val ESTIMATED_NEW_PROMPT_DP: Int = 72
    const val ANCHOR_GLIDE_MS: Int = 340

    fun computeMetrics(viewportHeightPx: Int, density: Float): AndroidViewportStageMetrics {
        val safeDensity = if (density.isFinite() && density > 0f) density else 1f
        val safeViewport = max(0, viewportHeightPx)
        val restCushionPx = (REST_CUSHION_DP * safeDensity).roundToInt().coerceAtLeast(1)
        val minAnchorPx = (MIN_ANCHOR_TOP_DP * safeDensity).roundToInt()
        val maxAnchorPx = (MAX_ANCHOR_TOP_DP * safeDensity).roundToInt()
        if (safeViewport <= 0) {
            return AndroidViewportStageMetrics(
                viewportHeightPx = 0,
                anchorTopPx = minAnchorPx,
                restCushionPx = restCushionPx,
                stageHeightPx = restCushionPx,
            )
        }
        val anchorTopPx = (safeViewport * 0.20f).roundToInt().coerceIn(minAnchorPx, maxAnchorPx)
        val stageHeightPx = (safeViewport - anchorTopPx).coerceAtLeast(restCushionPx)
        return AndroidViewportStageMetrics(
            viewportHeightPx = safeViewport,
            anchorTopPx = anchorTopPx,
            restCushionPx = restCushionPx,
            stageHeightPx = stageHeightPx,
        )
    }

    fun computeEffectiveAnchorTopPx(
        metrics: AndroidViewportStageMetrics,
        promptHeightPx: Int,
        density: Float,
    ): Int {
        if (metrics.viewportHeightPx <= 0) return metrics.anchorTopPx
        val safeDensity = if (density.isFinite() && density > 0f) density else 1f
        val compactMin = (COMPACT_ANCHOR_TOP_DP * safeDensity).roundToInt()
        val safePrompt = max(0, promptHeightPx)
        return if (safePrompt > metrics.viewportHeightPx * 0.28f) {
            min(metrics.anchorTopPx, max(compactMin, (metrics.viewportHeightPx * 0.08f).roundToInt()))
        } else {
            metrics.anchorTopPx
        }
    }

    fun computeDynamicSpacerPx(
        stageActive: Boolean,
        metrics: AndroidViewportStageMetrics,
        measuredTurnContentPx: Int?,
        promptAheadOfViewport: Boolean,
        promptHeightPx: Int,
        density: Float,
    ): Int {
        if (!stageActive || metrics.viewportHeightPx <= 0) {
            return metrics.restCushionPx
        }
        val safeDensity = if (density.isFinite() && density > 0f) density else 1f
        if (promptAheadOfViewport) {
            val estPromptPx = (ESTIMATED_NEW_PROMPT_DP * safeDensity).roundToInt()
            return (metrics.stageHeightPx - estPromptPx).coerceAtLeast(metrics.restCushionPx)
        }
        if (measuredTurnContentPx == null) {
            return metrics.restCushionPx
        }
        val effectiveAnchor = computeEffectiveAnchorTopPx(metrics, promptHeightPx, safeDensity)
        val effectiveStage = (metrics.viewportHeightPx - effectiveAnchor).coerceAtLeast(metrics.restCushionPx)
        return (effectiveStage - max(0, measuredTurnContentPx)).coerceAtLeast(metrics.restCushionPx)
    }

    fun computePromptAnchorScrollDeltaPx(
        anchorItemOffsetPx: Int,
        promptHeightPx: Int,
        metrics: AndroidViewportStageMetrics,
        density: Float,
    ): Int {
        if (metrics.viewportHeightPx <= 0) return 0
        val safePrompt = max(0, promptHeightPx)
        if (safePrompt > metrics.viewportHeightPx * 0.72f) {
            val targetBottom = (metrics.viewportHeightPx * 0.35f).roundToInt()
            val promptBottom = anchorItemOffsetPx + safePrompt
            return (promptBottom - targetBottom).coerceAtLeast(0)
        }
        val effectiveAnchor = computeEffectiveAnchorTopPx(metrics, safePrompt, density)
        val delta = anchorItemOffsetPx - effectiveAnchor
        return if (delta > 8) delta else 0
    }
}

@Composable
internal fun rememberRemoteTranscriptScroll(
    sessionKey: String = "",
    initialItemIndex: Int = 0,
): RemoteTranscriptScroll {
    val density = LocalDensity.current.density
    val listState =
        rememberSaveable(sessionKey, saver = LazyListState.Saver) {
            LazyListState(firstVisibleItemIndex = initialItemIndex.coerceAtLeast(0))
        }
    val mode = remember(sessionKey) { mutableStateOf(TranscriptScrollMode.FOLLOW_BOTTOM) }
    val stageActive = remember(sessionKey) { mutableStateOf(false) }
    val anchorGeneration = remember(sessionKey) { mutableIntStateOf(0) }
    val jumpGeneration = remember(sessionKey) { mutableIntStateOf(0) }
    val programmatic = remember(sessionKey) { mutableStateOf(false) }
    return remember(listState, mode, stageActive, anchorGeneration, jumpGeneration, programmatic, density) {
        RemoteTranscriptScroll(listState, mode, stageActive, anchorGeneration, jumpGeneration, programmatic, density)
    }
}

@Stable
internal class RemoteTranscriptScroll(
    val listState: LazyListState,
    private val modeState: MutableState<TranscriptScrollMode>,
    private val stageActiveState: MutableState<Boolean>,
    private val anchorGenerationState: MutableIntState,
    private val jumpGenerationState: MutableIntState,
    private val programmaticState: MutableState<Boolean>,
    private val density: Float = 1f,
) : NestedScrollConnection {
    val mode: TranscriptScrollMode
        get() = modeState.value

    val stageActive: Boolean
        get() = stageActiveState.value

    val anchorGeneration: Int
        get() = anchorGenerationState.intValue

    val jumpGeneration: Int
        get() = jumpGenerationState.intValue

    val isProgrammaticScroll: Boolean
        get() = programmaticState.value

    val shouldFollowLayout: Boolean
        get() =
            modeState.value == TranscriptScrollMode.FOLLOW_BOTTOM &&
                !programmaticState.value &&
                !listState.isScrollInProgress &&
                listState.canScrollForward

    private fun isAtLatestContent(info: LazyListLayoutInfo): Boolean {
        val lastContentIndex = info.totalItemsCount - 2
        if (lastContentIndex < 0) return true
        val lastVisible = info.visibleItemsInfo.lastOrNull() ?: return true
        if (lastVisible.index > lastContentIndex) return true
        if (lastVisible.index < lastContentIndex) return false
        val slopPx = (12f * density.coerceAtLeast(1f)).roundToInt()
        return lastVisible.offset + lastVisible.size <= info.viewportEndOffset + slopPx
    }

    val canJumpToLatest: Boolean
        get() {
            if (modeState.value == TranscriptScrollMode.FOLLOW_BOTTOM ||
                programmaticState.value ||
                !listState.canScrollForward
            ) {
                return false
            }
            return !isAtLatestContent(listState.layoutInfo)
        }

    fun pauseFollowing() {
        modeState.value = TranscriptScrollMode.PAUSED
    }

    fun followLatest() {
        modeState.value = TranscriptScrollMode.FOLLOW_BOTTOM
    }

    fun requestJumpToLatest() {
        modeState.value = TranscriptScrollMode.FOLLOW_BOTTOM
        jumpGenerationState.intValue += 1
    }

    fun anchorNewPrompt() {
        modeState.value = TranscriptScrollMode.PROMPT_ANCHORED
        stageActiveState.value = true
        anchorGenerationState.intValue += 1
    }

    fun clearTurnStage() {
        stageActiveState.value = false
    }

    internal fun setProgrammaticScrolling(active: Boolean) {
        programmaticState.value = active
    }

    override fun onPreScroll(available: Offset, source: NestedScrollSource): Offset {
        if (source == NestedScrollSource.UserInput) {
            if (programmaticState.value) programmaticState.value = false
            if (available.y > 0f && listState.canScrollBackward) {
                pauseFollowing()
            }
        }
        return Offset.Zero
    }

    override fun onPostScroll(consumed: Offset, available: Offset, source: NestedScrollSource): Offset {
        if (source == NestedScrollSource.UserInput && (consumed.y < 0f || available.y < 0f)) {
            if (modeState.value == TranscriptScrollMode.PAUSED &&
                (!listState.canScrollForward || isAtLatestContent(listState.layoutInfo))
            ) {
                followLatest()
            } else if (
                modeState.value == TranscriptScrollMode.PROMPT_ANCHORED &&
                !listState.canScrollForward &&
                consumed.y < -12f
            ) {
                followLatest()
            }
        }
        return Offset.Zero
    }

    override suspend fun onPostFling(consumed: Velocity, available: Velocity): Velocity {
        if (consumed.y < 0f) {
            if (modeState.value == TranscriptScrollMode.PAUSED &&
                (!listState.canScrollForward || isAtLatestContent(listState.layoutInfo))
            ) {
                followLatest()
            } else if (
                modeState.value == TranscriptScrollMode.PROMPT_ANCHORED &&
                !listState.canScrollForward &&
                consumed.y < -120f
            ) {
                followLatest()
            }
        }
        return Velocity.Zero
    }
}

internal fun computeMeasuredTurnSpacerPx(
    layoutInfo: LazyListLayoutInfo,
    stageActive: Boolean,
    lastUserRowIndex: Int,
    metrics: AndroidViewportStageMetrics,
    density: Float,
): Int {
    if (!stageActive || lastUserRowIndex < 0 || metrics.viewportHeightPx <= 0) {
        return metrics.restCushionPx
    }
    val totalItems = layoutInfo.totalItemsCount
    val spacerIndex = totalItems - 1
    if (spacerIndex <= lastUserRowIndex) {
        return ChatViewportStageMath.computeDynamicSpacerPx(
            stageActive = true,
            metrics = metrics,
            measuredTurnContentPx = null,
            promptAheadOfViewport = true,
            promptHeightPx = 0,
            density = density,
        )
    }
    val visible = layoutInfo.visibleItemsInfo
    if (visible.isEmpty()) {
        return ChatViewportStageMath.computeDynamicSpacerPx(
            stageActive = true,
            metrics = metrics,
            measuredTurnContentPx = null,
            promptAheadOfViewport = true,
            promptHeightPx = 0,
            density = density,
        )
    }
    val lastVisibleIndex = visible.last().index
    val firstVisibleIndex = visible.first().index
    if (lastUserRowIndex > lastVisibleIndex) {
        return ChatViewportStageMath.computeDynamicSpacerPx(
            stageActive = true,
            metrics = metrics,
            measuredTurnContentPx = null,
            promptAheadOfViewport = true,
            promptHeightPx = 0,
            density = density,
        )
    }
    if (lastUserRowIndex < firstVisibleIndex) {
        // User bubble already scrolled off-screen above -> turn exceeds a full viewport.
        return metrics.restCushionPx
    }
    val anchorInfo = visible.firstOrNull { it.index == lastUserRowIndex } ?: return metrics.restCushionPx
    val lastContentIndex = spacerIndex - 1
    val lastContentInfo = visible.firstOrNull { it.index == lastContentIndex }
    val measuredTurnHeightPx =
        if (lastContentInfo != null) {
            (lastContentInfo.offset + lastContentInfo.size) - anchorInfo.offset
        } else {
            // Last content row has already pushed below the viewport fold.
            null
        }
    return ChatViewportStageMath.computeDynamicSpacerPx(
        stageActive = true,
        metrics = metrics,
        measuredTurnContentPx = measuredTurnHeightPx,
        promptAheadOfViewport = false,
        promptHeightPx = anchorInfo.size,
        density = density,
    )
}

@Composable
internal fun RemoteTranscriptScrollEffects(
    scroll: RemoteTranscriptScroll,
    pendingPromptIds: List<String>,
    lastUserRowIndex: Int,
    userRowCount: Int,
    metrics: AndroidViewportStageMetrics,
    density: Float,
    dynamicSpacerPx: Int,
) {
    val listState = scroll.listState
    val latestAnchorRowIndex by rememberUpdatedState(lastUserRowIndex)
    val latestMetrics by rememberUpdatedState(metrics)
    val latestDynamicSpacerPx by rememberUpdatedState(dynamicSpacerPx)
    var seenPendingIds by remember(scroll) { mutableStateOf<Set<String>>(emptySet()) }
    var stageAnchorUserCount by remember(scroll) { mutableIntStateOf(-1) }

    // Detect newly submitted optimistic prompts and arm the ChatGPT-style live turn stage.
    LaunchedEffect(scroll, pendingPromptIds, userRowCount) {
        val newest = pendingPromptIds.lastOrNull()
        if (newest != null && newest !in seenPendingIds) {
            seenPendingIds = seenPendingIds + pendingPromptIds
            stageAnchorUserCount = userRowCount
            scroll.anchorNewPrompt()
        } else if (pendingPromptIds.isEmpty() && scroll.stageActive && userRowCount < stageAnchorUserCount) {
            // Optimistic prompt rolled back on send failure -> restore compact resting cushion.
            scroll.clearTurnStage()
        }
    }

    // 1. Follow-bottom / initial settled load: instant snap to end including full resting cushion.
    LaunchedEffect(scroll, metrics.restCushionPx) {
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
                listState.requestScrollToItem(state.first - 1, scrollOffset = metrics.restCushionPx)
            }
        }
    }

    // 2. Prompt-send smooth upward glide: moves the newly sent user bubble up to ~20%
    // from top so ~80% of the viewport opens below it for calm streaming output.
    val anchorGen = scroll.anchorGeneration
    LaunchedEffect(scroll, anchorGen) {
        if (anchorGen <= 0) return@LaunchedEffect
        scroll.setProgrammaticScrolling(true)
        try {
            // Wait two frames so the newly appended UserRow + expanded stage Spacer are measured.
            withFrameNanos { }
            withFrameNanos { }
            val targetIdx = latestAnchorRowIndex
            if (targetIdx < 0) return@LaunchedEffect
            val curMetrics = latestMetrics
            val info = listState.layoutInfo
            val anchorInfo = info.visibleItemsInfo.firstOrNull { it.index == targetIdx }
            if (anchorInfo != null) {
                val deltaPx =
                    ChatViewportStageMath.computePromptAnchorScrollDeltaPx(
                        anchorItemOffsetPx = anchorInfo.offset,
                        promptHeightPx = anchorInfo.size,
                        metrics = curMetrics,
                        density = density,
                    )
                if (deltaPx > 0) {
                    listState.animateScrollBy(
                        value = deltaPx.toFloat(),
                        animationSpec =
                            tween(
                                durationMillis = ChatViewportStageMath.ANCHOR_GLIDE_MS,
                                easing = FastOutSlowInEasing,
                            ),
                    )
                }
            } else if (info.totalItemsCount > 0) {
                listState.animateScrollToItem(
                    index = info.totalItemsCount - 1,
                    scrollOffset = latestDynamicSpacerPx.coerceAtLeast(curMetrics.restCushionPx),
                )
            }
        } finally {
            scroll.setProgrammaticScrolling(false)
        }
    }

    // 3. Explicit "回到最新 ↓" tap: smooth glide to bottom and re-engage FOLLOW_BOTTOM.
    val jumpGen = scroll.jumpGeneration
    LaunchedEffect(scroll, jumpGen) {
        if (jumpGen <= 0) return@LaunchedEffect
        val total = listState.layoutInfo.totalItemsCount
        if (total <= 0) return@LaunchedEffect
        scroll.setProgrammaticScrolling(true)
        try {
            listState.animateScrollToItem(
                index = total - 1,
                scrollOffset = dynamicSpacerPx.coerceAtLeast(metrics.restCushionPx),
            )
        } finally {
            scroll.setProgrammaticScrolling(false)
        }
    }
}
