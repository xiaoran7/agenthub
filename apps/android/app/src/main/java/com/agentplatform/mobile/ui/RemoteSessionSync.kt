package com.agentplatform.mobile.ui

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.net.Uri
import java.io.ByteArrayOutputStream
import java.util.Base64
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.State
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import com.agentplatform.mobile.data.AgentGateway
import com.agentplatform.mobile.data.AttachmentReader
import com.agentplatform.mobile.data.AttachmentResult
import com.agentplatform.mobile.data.EventWindow
import com.agentplatform.mobile.data.GatewayException
import com.agentplatform.mobile.data.GatewayStreamHub
import com.agentplatform.mobile.data.GatewayStreamSignal
import com.agentplatform.mobile.data.RemoteBinding
import com.agentplatform.mobile.data.RemoteAttachment
import com.agentplatform.mobile.data.RemoteCommandRecord
import com.agentplatform.mobile.data.RemoteEvent
import com.agentplatform.mobile.data.DiscoveryCandidate
import com.agentplatform.mobile.data.SessionDetail
import com.agentplatform.mobile.data.describeGatewayError
import com.agentplatform.mobile.data.liveBindingOrNull
import com.agentplatform.mobile.data.optNullableString
import com.agentplatform.mobile.data.optStringOrEmpty
import com.agentplatform.mobile.data.summarizeAttachmentResults
import com.agentplatform.mobile.data.withCancellableGatewayCall
import com.agentplatform.mobile.notify.AppVisibility
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicLong

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.conflate
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull

// =========================================================================
// Session SSE + cursor synchronization & off-main-thread SAF attachment I/O
// =========================================================================

private sealed interface SessionSyncSignal {
    data class DirectEvent(val event: RemoteEvent) : SessionSyncSignal
    data object Reconcile : SessionSyncSignal
}

internal suspend fun runRemoteSessionStream(
    gateway: AgentGateway,
    runnerId: String,
    hubId: String,
    window: EventWindow,
    wakeChannel: Channel<Unit>,
    initiallySeeded: Boolean,
    initialDetailCursor: Long = -1L,
    initialDetailBinding: RemoteBinding? = null,
    onDetailCursorUpdated: (Long) -> Unit = {},
    currentFallbackBusy: () -> Boolean,
    currentCommands: () -> List<RemoteCommandRecord>,
    onCommandsUpdated: (List<RemoteCommandRecord>) -> Unit,
    onDetailBindingUpdated: (RemoteBinding?) -> Unit,
    onDetailProviderUpdated: (String?) -> Unit = {},
    onEventsUpdated: (List<RemoteEvent>) -> Unit,
    onSeeded: () -> Unit,
    onSeedError: (String) -> Unit,
    onAuthExpired: () -> Unit = {},
    isAppVisible: () -> Boolean = { AppVisibility.visible.value },
) = withContext(Dispatchers.Default) {
    coroutineScope {
    var seededOnce = initiallySeeded
    var failures = 0
    var lastDetailCursor = initialDetailCursor
    var allowOverlapThrough = window.cursor
    var lastDeliveredBinding: RemoteBinding? = initialDetailBinding
    val sseLive = AtomicBoolean(false)
    val reconcilePending = AtomicBoolean(false)
    val gapDetected = AtomicBoolean(false)
    val gapVersion = AtomicLong(0L)
    val signals = Channel<SessionSyncSignal>(capacity = 256)
    var sseJob: Job? = null

    suspend fun onMain(block: () -> Unit) {
        withContext(Dispatchers.Main.immediate) { block() }
    }

    suspend fun deliverBinding(binding: RemoteBinding?, forceTimestampRefresh: Boolean = false) {
        if (forceTimestampRefresh || binding != lastDeliveredBinding) {
            lastDeliveredBinding = binding
            onMain { onDetailBindingUpdated(binding) }
        }
    }

    fun requestReconcile() {
        reconcilePending.set(true)
        signals.trySend(SessionSyncSignal.Reconcile)
    }

    fun markGapDetected() {
        gapDetected.set(true)
        gapVersion.incrementAndGet()
        requestReconcile()
    }

    val wakeBridgeJob =
        launch {
            for (ignored in wakeChannel) {
                requestReconcile()
            }
        }

    val visibilityWakeJob =
        launch {
            var wasVisible = AppVisibility.visible.value
            AppVisibility.visible.collect { visible ->
                if (!wasVisible && visible) requestReconcile()
                wasVisible = visible
            }
        }

    fun CoroutineScope.ensureSseStarted(startAfter: Long) {
        if (sseJob != null) return
        sseJob =
            launch {
                try {
                    GatewayStreamHub.subscribe(
                        config = gateway.appConfig,
                        startAfterHint = startAfter,
                    ).collect { signal ->
                        when (signal) {
                            is GatewayStreamSignal.Connected -> {
                                sseLive.set(signal.connected)
                                if (signal.reconnected) requestReconcile()
                            }
                            is GatewayStreamSignal.Cursor -> {
                                if (signal.rollback) markGapDetected()
                            }
                            GatewayStreamSignal.Resync -> markGapDetected()
                            is GatewayStreamSignal.AuthFailure -> {
                                if (signal.status == 401) {
                                    onMain { onAuthExpired() }
                                    return@collect
                                }
                                if (signal.status == 403) {
                                    onMain { onSeedError(describeGatewayError(signal.error)) }
                                }
                            }
                            is GatewayStreamSignal.Frame -> {
                                val frame = signal.frame
                                if (frame.overflowed) {
                                    markGapDetected()
                                    return@collect
                                }
                                if (frame.event != "remote") return@collect
                                if (frame.runnerId != null && frame.runnerId != runnerId) {
                                    return@collect
                                }
                                val ev = frame.remoteEvent
                                if (ev != null && ev.payloadType == "event") {
                                    val evHub = ev.eventHubSessionId
                                    if (evHub.isNotEmpty() && evHub != hubId) return@collect
                                    if (ev.eventKind == "history/snapshot_updated") {
                                        ev.liveBindingOrNull()?.let { deliverBinding(it) }
                                        requestReconcile()
                                        return@collect
                                    }
                                    if (gapDetected.get()) {
                                        requestReconcile()
                                        return@collect
                                    }
                                    if (ev.cursor > 0L) {
                                        if (signals.trySend(SessionSyncSignal.DirectEvent(ev)).isSuccess) {
                                            if (ev.eventKind == "turn/completed") {
                                                requestReconcile()
                                            }
                                            return@collect
                                        }
                                        markGapDetected()
                                        return@collect
                                    }
                                } else if (ev != null && ev.payloadType == "receipt") {
                                    val rHub = ev.receiptHubSessionId
                                    if (rHub.isNotEmpty() && rHub != hubId) return@collect
                                    ev.liveBindingOrNull()?.let { deliverBinding(it) }
                                }
                                requestReconcile()
                            }
                        }
                    }
                } finally {
                    sseLive.set(false)
                }
            }
    }

    var shouldReconcileHttp = true
    try {
        // Always subscribe to the shared SSE stream before the initial HTTP seed
        // so brand-new session receipts and early streaming deltas are never missed
        // while `fetchSession` / `seedResume` are in flight.
        ensureSseStarted(window.cursor)
        while (true) {
            var activity = false
            if (shouldReconcileHttp || !seededOnce) {
                val gapTokenBeforeReconcile = gapVersion.get()
                val hadGapBeforeReconcile = gapDetected.get()
                try {
                    if (!seededOnce) {
                        val detail =
                            withCancellableGatewayCall { gateway.fetchSession(runnerId, hubId, cancellation = it) }
                        onMain { onCommandsUpdated(detail.commands) }
                        deliverBinding(detail.binding, forceTimestampRefresh = true)
                        if (!detail.provider.isNullOrBlank()) onMain { onDetailProviderUpdated(detail.provider) }
                        lastDetailCursor = detail.cursor; onDetailCursorUpdated(lastDetailCursor)
                        seedResume(gateway, runnerId, hubId, detail, window) { progressive ->
                            onEventsUpdated(progressive)
                        }
                        allowOverlapThrough = maxOf(allowOverlapThrough, window.cursor)
                        seededOnce = true
                        if (gapVersion.get() == gapTokenBeforeReconcile) {
                            gapDetected.set(false)
                        }
                        onMain {
                            onSeeded()
                            onSeedError("")
                        }
                        activity = true
                    } else {
                        val detail =
                            withCancellableGatewayCall { gateway.fetchSession(runnerId, hubId, cancellation = it) }
                        if (detail.commands != currentCommands()) {
                            onMain { onCommandsUpdated(detail.commands) }
                            activity = true
                        }
                        deliverBinding(detail.binding, forceTimestampRefresh = true)
                        if (!detail.provider.isNullOrBlank()) onMain { onDetailProviderUpdated(detail.provider) }

                        val resumeMark = detail.resumeAfter
                        if (detail.replayEpoch != window.replayEpoch ||
                            detail.cursor < lastDetailCursor ||
                            (resumeMark != null && resumeMark > window.cursor)
                        ) {
                            seedResume(gateway, runnerId, hubId, detail, window) { progressive ->
                                onEventsUpdated(progressive)
                            }
                            allowOverlapThrough = window.cursor
                            lastDetailCursor = detail.cursor; onDetailCursorUpdated(lastDetailCursor)
                            activity = true
                        } else if (detail.cursor > lastDetailCursor || window.cursor == 0L || hadGapBeforeReconcile) {
                            var truncated = false
                            var pageLimit = 1000
                            while (true) {
                                val before = window.cursor
                                val (page, usedLimit) =
                                    fetchEventsPageAdaptive(
                                        gateway = gateway,
                                        runnerId = runnerId,
                                        hubId = hubId,
                                        after = before,
                                        initialLimit = pageLimit,
                                        replayEpoch = detail.replayEpoch,
                                    )
                                pageLimit = usedLimit
                                if (page.truncated) {
                                    truncated = true
                                    break
                                }
                                if (!window.append(page.events) || window.cursor <= before) break
                                onEventsUpdated(window.snapshot())
                                activity = false
                                if (page.events.size < usedLimit && !page.mayHaveMore && window.cursor >= detail.cursor) break
                            }
                            if (truncated) {
                                val freshDetail =
                                    withCancellableGatewayCall { gateway.fetchSession(runnerId, hubId, cancellation = it) }
                                if (freshDetail.commands != currentCommands()) {
                                    onMain { onCommandsUpdated(freshDetail.commands) }
                                }
                                deliverBinding(freshDetail.binding, forceTimestampRefresh = true)
                                seedResume(gateway, runnerId, hubId, freshDetail, window) { progressive ->
                                    onEventsUpdated(progressive)
                                }
                                allowOverlapThrough = window.cursor
                                lastDetailCursor = freshDetail.cursor; onDetailCursorUpdated(lastDetailCursor)
                                activity = true
                            } else {
                                allowOverlapThrough = maxOf(allowOverlapThrough, window.cursor)
                                lastDetailCursor = detail.cursor; onDetailCursorUpdated(lastDetailCursor)
                            }
                        }
                        if (hadGapBeforeReconcile && gapVersion.get() == gapTokenBeforeReconcile) {
                            gapDetected.set(false)
                        }
                    }
                    failures = 0
                    onMain { onSeedError("") }
                } catch (cancel: CancellationException) {
                    throw cancel
                } catch (failure: Exception) {
                    if (failure is GatewayException && failure.status == 401) {
                        onMain { onAuthExpired() }
                        break
                    }
                    if (failure is GatewayException && failure.status == 403) {
                        failures += 1
                        onMain { onSeedError(describeGatewayError(failure)) }
                    } else if (failure is GatewayException &&
                        failure.code in setOf("invalid_cursor", "cursor_epoch_changed")
                    ) {
                        window.clear()
                        lastDetailCursor = -1L
                        seededOnce = false
                        failures += 1
                        if (failures == 1) continue
                    } else {
                        failures += 1
                        if (!seededOnce || failures >= 2) onMain { onSeedError(describeGatewayError(failure)) }
                    }
                }
                if (activity) onEventsUpdated(window.snapshot())
            }

            val busy = currentFallbackBusy()
            val hasPendingCommand = currentCommands().any { !it.hasReceipt }
            val appVisible = isAppVisible()
            val baseWaitMs =
                when {
                    !seededOnce -> 1_500L
                    hasPendingCommand && sseLive.get() -> 1_500L
                    hasPendingCommand -> 300L
                    sseLive.get() && !appVisible -> 60_000L
                    sseLive.get() -> 15_000L
                    busy -> 300L
                    else -> 2_500L
                }
            val waitMs =
                if (failures > 0) {
                    maxOf(baseWaitMs, minOf(1_500L shl minOf(failures - 1, 4), 15_000L))
                } else {
                    baseWaitMs
                }
            var reconcileNeeded = reconcilePending.getAndSet(false)
            val directBatch = ArrayList<RemoteEvent>()
            val firstSignal =
                if (reconcileNeeded) {
                    signals.tryReceive().getOrNull()
                } else {
                    withTimeoutOrNull(waitMs) { signals.receive() }
                }
            if (firstSignal == null && !reconcileNeeded) {
                shouldReconcileHttp = true
                continue
            }
            if (firstSignal is SessionSyncSignal.DirectEvent) {
                directBatch.add(firstSignal.event)
            } else if (firstSignal is SessionSyncSignal.Reconcile) {
                reconcileNeeded = true
            }
            while (true) {
                val next = signals.tryReceive().getOrNull() ?: break
                when (next) {
                    is SessionSyncSignal.DirectEvent -> directBatch.add(next.event)
                    SessionSyncSignal.Reconcile -> reconcileNeeded = true
                }
            }
            if (reconcilePending.getAndSet(false)) {
                reconcileNeeded = true
            }
            if (seededOnce && directBatch.isNotEmpty()) {
                if (gapDetected.get()) {
                    reconcileNeeded = true
                } else {
                    // Ignore harmless overlap with events already fetched during the
                    // just-completed HTTP seed/reconcile; only flag genuine post-seed rewinds.
                    if (directBatch.any { it.cursor <= window.cursor && it.cursor > allowOverlapThrough }) {
                        reconcileNeeded = true
                    }
                    if (window.append(directBatch)) {
                        if (window.cursor > lastDetailCursor) {
                            lastDetailCursor = window.cursor; onDetailCursorUpdated(lastDetailCursor)
                        }
                        onEventsUpdated(window.snapshot())
                    }
                    val latestBinding =
                        directBatch.asReversed().firstNotNullOfOrNull { it.liveBindingOrNull() }
                    if (latestBinding != null) {
                        deliverBinding(latestBinding)
                    }
                }
            } else if (!seededOnce && directBatch.isNotEmpty()) {
                val snapIdx = directBatch.indexOfLast { it.hasNonEmptyHistorySnapshot }
                if (snapIdx >= 0) {
                    val snapBatch = directBatch.subList(snapIdx, directBatch.size)
                    if (window.append(snapBatch)) {
                        if (window.cursor > lastDetailCursor) {
                            lastDetailCursor = window.cursor; onDetailCursorUpdated(lastDetailCursor)
                        }
                        onEventsUpdated(window.snapshot())
                    }
                    snapBatch.asReversed().firstNotNullOfOrNull { it.liveBindingOrNull() }?.let { deliverBinding(it) }
                }
                reconcileNeeded = true
            }
            shouldReconcileHttp = reconcileNeeded
        }
    } finally {
        sseJob?.cancel()
        wakeBridgeJob.cancel()
        visibilityWakeJob.cancel()
        signals.close()
    }
    }
}

internal suspend fun seedResume(
    gateway: AgentGateway,
    runnerId: String,
    hubId: String,
    detail: SessionDetail,
    window: EventWindow,
    onProgress: (List<RemoteEvent>) -> Unit = {},
) = withContext(Dispatchers.IO) {
    val mark = detail.resumeAfter
    val start = (mark ?: 0L).let { if (it > 0) it - 1 else 0L }
    window.reset(initialCursor = start, batch = emptyList())
    var pageLimit = 1000
    while (true) {
        var before = window.cursor
        var fetched =
            fetchEventsPageAdaptive(
                gateway = gateway,
                runnerId = runnerId,
                hubId = hubId,
                after = before,
                initialLimit = pageLimit,
                replayEpoch = detail.replayEpoch,
            )
        var page = fetched.first
        pageLimit = fetched.second
        if (page.truncated && before > 0L) {
            window.reset(initialCursor = 0L, batch = emptyList())
            before = 0L
            fetched =
                fetchEventsPageAdaptive(
                    gateway = gateway,
                    runnerId = runnerId,
                    hubId = hubId,
                    after = 0L,
                    initialLimit = pageLimit,
                    replayEpoch = detail.replayEpoch,
                )
            page = fetched.first
            pageLimit = fetched.second
        }
        if (!window.append(page.events) || window.cursor <= before) break
        val snapshot = window.snapshot()
        withContext(Dispatchers.Main.immediate) {
            onProgress(snapshot)
        }
        if (page.events.size < pageLimit && !page.mayHaveMore && window.cursor >= detail.cursor) break
    }
    window.replayEpoch = detail.replayEpoch
}

internal suspend fun fetchEventsPageAdaptive(
    gateway: AgentGateway,
    runnerId: String,
    hubId: String,
    after: Long,
    initialLimit: Int = 1000,
    replayEpoch: String? = null,
): Pair<com.agentplatform.mobile.data.RemoteEventPage, Int> {
    var limit = initialLimit.coerceIn(1, 1000)
    while (true) {
        try {
            val page =
                withCancellableGatewayCall { cancel ->
                    gateway.fetchEventsPage(
                        runnerId = runnerId,
                        hubId = hubId,
                        after = after,
                        limit = limit,
                        replayEpoch = replayEpoch,
                        cancellation = cancel,
                    )
                }
            return page to limit
        } catch (err: GatewayException) {
            val tooLarge = err.status == 413 || err.code == "response_too_large"
            if (!tooLarge || limit <= 1) throw err
            limit = (limit / 4).coerceAtLeast(1)
        }
    }
}

internal fun RemoteAttachment.estimatedDecodedBytes(): Long =
    if (encoding == "base64") {
        (data.length.toLong() * 3L) / 4L
    } else {
        data.toByteArray(Charsets.UTF_8).size.toLong()
    }

private const val IMAGE_COMPRESS_SOFT_MAX_BYTES = 180 * 1024

private fun compressOversizedImageAttachment(att: RemoteAttachment): RemoteAttachment {
    if (att.encoding != "base64") return att
    val mime = att.mediaType.trim().lowercase()
    if (mime != "image/jpeg" && mime != "image/jpg" && mime != "image/png" && mime != "image/webp") return att
    if (att.estimatedDecodedBytes() <= IMAGE_COMPRESS_SOFT_MAX_BYTES) return att
    val rawBytes = runCatching { Base64.getDecoder().decode(att.data) }.getOrNull() ?: return att
    if (rawBytes.size <= IMAGE_COMPRESS_SOFT_MAX_BYTES) return att
    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    BitmapFactory.decodeByteArray(rawBytes, 0, rawBytes.size, bounds)
    if (bounds.outWidth <= 0 || bounds.outHeight <= 0) return att
    val longest = maxOf(bounds.outWidth, bounds.outHeight)
    var sample = 1
    while (longest / sample > 1440) sample *= 2
    val decoded =
        runCatching {
            BitmapFactory.decodeByteArray(rawBytes, 0, rawBytes.size, BitmapFactory.Options().apply { inSampleSize = sample })
        }.getOrNull() ?: return att
    try {
        for ((maxEdge, quality) in listOf(1440 to 82, 1080 to 70, 800 to 62)) {
            val scale = minOf(1f, maxEdge.toFloat() / maxOf(decoded.width, decoded.height, 1).toFloat())
            val scaled =
                if (scale < 0.99f) {
                    Bitmap.createScaledBitmap(
                        decoded,
                        (decoded.width * scale).toInt().coerceAtLeast(1),
                        (decoded.height * scale).toInt().coerceAtLeast(1),
                        true,
                    )
                } else {
                    decoded
                }
            try {
                val out = ByteArrayOutputStream()
                if (!scaled.compress(Bitmap.CompressFormat.JPEG, quality, out)) continue
                val bytes = out.toByteArray()
                if (bytes.isNotEmpty() && (bytes.size <= IMAGE_COMPRESS_SOFT_MAX_BYTES || maxEdge == 800)) {
                    if (bytes.size >= rawBytes.size) return att
                    return att.copy(
                        mediaType = "image/jpeg",
                        data = Base64.getEncoder().encodeToString(bytes),
                    )
                }
            } finally {
                if (scaled !== decoded) scaled.recycle()
            }
        }
    } finally {
        decoded.recycle()
    }
    return att
}

internal suspend fun readPickedAttachments(
    context: Context,
    uris: List<Uri>,
    existingCount: Int,
    existingAttachments: List<RemoteAttachment> = emptyList(),
): Pair<List<RemoteAttachment>, String?> {
    val room = AttachmentReader.MAX_ATTACHMENTS - existingCount
    if (room <= 0) {
        return emptyList<RemoteAttachment>() to "最多附带 ${AttachmentReader.MAX_ATTACHMENTS} 个文件"
    }
    val overflow = (uris.size - room).coerceAtLeast(0)
    var usedBytes = existingAttachments.sumOf { it.estimatedDecodedBytes() }
    var usedWireBytes = existingAttachments.sumOf { it.estimatedWireBytes() }
    val results =
        withContext(Dispatchers.IO) {
            uris.take(room).map { uri ->
                var displayName = ""
                runCatching {
                    val name = context.queryDisplayName(uri).orEmpty()
                    displayName = name
                    val type = context.contentResolver.getType(uri).orEmpty()
                    val size = context.querySize(uri) ?: 0L
                    if (size > 0L && usedBytes + size > AttachmentReader.MAX_TOTAL_BYTES) {
                        return@runCatching AttachmentResult.Rejected(
                            "${name.ifBlank { "文件" }} 会使总附件超出 7MB 上限",
                        )
                    }
                    val stream =
                        context.contentResolver.openInputStream(uri)
                            ?: return@runCatching AttachmentResult.Rejected("附件读取失败")
                    stream.use { input ->
                        val parsed =
                            AttachmentReader.read(
                                displayName = name,
                                mediaType = type,
                                declaredSize = size,
                                stream = input,
                            )
                        if (parsed is AttachmentResult.Ready) {
                            val optimized = compressOversizedImageAttachment(parsed.attachment)
                            val itemBytes = optimized.estimatedDecodedBytes()
                            val itemWireBytes = optimized.estimatedWireBytes()
                            if (
                                usedBytes + itemBytes > AttachmentReader.MAX_TOTAL_BYTES ||
                                usedWireBytes + itemWireBytes > MAX_ATTACHMENT_WIRE_BYTES
                            ) {
                                AttachmentResult.Rejected(
                                    "${optimized.name} 会使总附件超出 7MB 上限",
                                )
                            } else {
                                usedBytes += itemBytes
                                usedWireBytes += itemWireBytes
                                AttachmentResult.Ready(optimized)
                            }
                        } else {
                            parsed
                        }
                    }
                }.getOrElse {
                    AttachmentResult.Rejected("读取附件 ${displayName.ifBlank { "未命名文件" }} 失败")
                }
            }
        }
    val ready = results.filterIsInstance<AttachmentResult.Ready>().map { it.attachment }
    val summary = summarizeAttachmentResults(results)
    val notice =
        when {
            overflow > 0 && summary != null -> "$summary；另有 $overflow 个超出上限未加入"
            overflow > 0 -> "有 $overflow 个文件超出 ${AttachmentReader.MAX_ATTACHMENTS} 个上限，未加入"
            else -> summary
        }
    return ready to notice
}

internal data class ParsedTranscriptState(
    val baseConversation: List<TranscriptItem> = emptyList(),
    val baseBlocks: List<ConversationBlock> = emptyList(),
    val visibleBaseBlocks: List<ConversationBlock> = emptyList(),
    val flattenedBase: FlattenedTranscript = FlattenedTranscript(),
    val signals: SessionSignals = SessionSignals(emptyList(), emptyList(), null, null),
    val planSteps: List<PlanStepEntry> = emptyList(),
)

@Stable
internal class IsolatedTranscriptHolder(
    val liveBlocksState: State<List<ConversationBlock>>,
    val baseBlocksState: State<List<ConversationBlock>>,
    val liveFlattenedState: State<FlattenedTranscript>,
    val signals: SessionSignals,
    val userRowCount: Int,
    val baseLastUserIdx: Int,
    val baseAnsweredSincePrompt: Boolean,
    val hasStreamingUserPrompt: Boolean,
    val baseConvForOptimistic: List<TranscriptItem>,
    val latestPlanSteps: List<PlanStepEntry> = emptyList(),
)

@Composable
internal fun rememberIsolatedTranscriptState(
    gateway: AgentGateway,
    runnerId: String,
    hubId: String,
    eventsFlow: StateFlow<List<RemoteEvent>>,
    commandsFlow: StateFlow<List<RemoteCommandRecord>>,
    live: Boolean,
    activeTurnId: String?,
    hostGeneration: String,
    candidate: DiscoveryCandidate?,
    showToolActivity: Boolean,
    hasOptimisticPrompts: Boolean,
    initialPrecomputed: PrecomputedTranscript? = null,
): IsolatedTranscriptHolder {
    val transcriptFold = remember(gateway, runnerId, hubId) { IncrementalTranscriptFold() }
    val transcriptGrouper = remember(gateway, runnerId, hubId) { IncrementalTranscriptGrouper() }
    val signalFold = remember(gateway, runnerId, hubId) { SessionSignalFold(hubId) }
    val flattenCache = remember(gateway, runnerId, hubId) { TranscriptFlattenCache() }
    val liveBlocksState = remember(gateway, runnerId, hubId) { mutableStateOf(initialPrecomputed?.parsed?.visibleBaseBlocks ?: emptyList()) }; val baseBlocksState = remember(gateway, runnerId, hubId) { mutableStateOf(initialPrecomputed?.parsed?.baseBlocks ?: emptyList()) }
    val liveFlattenedState = remember(gateway, runnerId, hubId) { mutableStateOf(initialPrecomputed?.parsed?.flattenedBase ?: FlattenedTranscript()) }
    var signals by remember(gateway, runnerId, hubId) { mutableStateOf(initialPrecomputed?.parsed?.signals ?: SessionSignals(emptyList(), emptyList(), null, null)) }
    var userRowCount by remember(gateway, runnerId, hubId) { mutableIntStateOf(initialPrecomputed?.userRowCount ?: 0) }; var baseLastUserIdx by remember(gateway, runnerId, hubId) { mutableIntStateOf(initialPrecomputed?.baseLastUserIdx ?: -1) }
    var baseAnsweredSincePrompt by remember(gateway, runnerId, hubId) { mutableStateOf(initialPrecomputed?.baseAnsweredSincePrompt ?: false) }; var hasStreamingUserPrompt by remember(gateway, runnerId, hubId) { mutableStateOf(initialPrecomputed?.hasStreamingUserPrompt ?: false) }
    var baseConvForOptimistic by remember(gateway, runnerId, hubId) { mutableStateOf(initialPrecomputed?.parsed?.baseConversation ?: emptyList()) }
    var latestPlanSteps by remember(gateway, runnerId, hubId) { mutableStateOf(initialPrecomputed?.parsed?.planSteps ?: emptyList()) }
    val latestHasOptimistic by rememberUpdatedState(hasOptimisticPrompts)
    val skippedInitial = remember(gateway, runnerId, hubId) { AtomicBoolean(false) }

    LaunchedEffect(transcriptFold, flattenCache, live, activeTurnId, hostGeneration, candidate, showToolActivity) {
        combine(eventsFlow, commandsFlow) { frames, records -> frames to records }
            .conflate()
            .collect { (frames, records) ->
                if (initialPrecomputed != null && !skippedInitial.get() &&
                    frames === initialPrecomputed.eventsRef && records === initialPrecomputed.commandsRef &&
                    showToolActivity == initialPrecomputed.showToolActivity && live == initialPrecomputed.live &&
                    activeTurnId == initialPrecomputed.activeTurnId && hostGeneration == initialPrecomputed.hostGeneration
                ) { skippedInitial.set(true); return@collect }
                skippedInitial.set(true)
                val result = withContext(Dispatchers.Default) {
                    val baseItems = transcriptFold.update(frames, records, hubId, live, activeTurnId, hostGeneration)
                    val baseBlocks = transcriptGrouper.group(baseItems)
                    val visibleBase = if (showToolActivity) baseBlocks else hideToolActivity(baseBlocks)
                    val flattenedBase = flattenCache.flatten(visibleBase)
                    val nextSignals = signalFold.update(frames, candidate)
                    var nextUserCount = 0
                    var nextLastUser = -1
                    var nextLastAssistant = -1
                    var nextStreamingUser = false
                    for (idx in baseItems.indices) {
                        val it = baseItems[idx]
                        if (it.kind == TranscriptKind.USER) {
                            nextUserCount++
                            nextLastUser = idx
                            if (it.streaming) nextStreamingUser = true
                        } else if (it.kind == TranscriptKind.ASSISTANT) {
                            nextLastAssistant = idx
                        }
                    }
                    val nextAnswered = nextLastUser >= 0 && nextLastAssistant > nextLastUser
                    Triple(
                        ParsedTranscriptState(baseItems, baseBlocks, visibleBase, flattenedBase, nextSignals, transcriptFold.latestPlanSteps),
                        nextUserCount to nextLastUser,
                        nextAnswered to nextStreamingUser,
                    )
                }
                val (parsedNext, counts, flags) = result
                val (nextUserCount, nextLastUser) = counts
                val (nextAnswered, nextStreamingUser) = flags
                liveBlocksState.value = parsedNext.visibleBaseBlocks
                baseBlocksState.value = parsedNext.baseBlocks
                liveFlattenedState.value = parsedNext.flattenedBase
                if (parsedNext.signals != signals) signals = parsedNext.signals
                if (nextUserCount != userRowCount) userRowCount = nextUserCount
                if (nextLastUser != baseLastUserIdx) baseLastUserIdx = nextLastUser
                if (nextAnswered != baseAnsweredSincePrompt) baseAnsweredSincePrompt = nextAnswered
                if (nextStreamingUser != hasStreamingUserPrompt) hasStreamingUserPrompt = nextStreamingUser
                if (parsedNext.planSteps != latestPlanSteps) latestPlanSteps = parsedNext.planSteps
                if (latestHasOptimistic || nextUserCount != baseConvForOptimistic.count { it.kind == TranscriptKind.USER }) {
                    baseConvForOptimistic = parsedNext.baseConversation
                }
            }
    }
    return IsolatedTranscriptHolder(
        liveBlocksState = liveBlocksState,
        baseBlocksState = baseBlocksState,
        liveFlattenedState = liveFlattenedState,
        signals = signals,
        userRowCount = userRowCount,
        baseLastUserIdx = baseLastUserIdx,
        baseAnsweredSincePrompt = baseAnsweredSincePrompt,
        hasStreamingUserPrompt = hasStreamingUserPrompt,
        baseConvForOptimistic = baseConvForOptimistic,
        latestPlanSteps = latestPlanSteps,
    )
}

/**
 * Viewing a detached session must stay strictly read-only (`ConnectMode.PREVIEW`)
 * for every agent (Codex, Antigravity, Claude Code, ACP/plugins) so inspecting a
 * conversation never triggers `thread/resume`, spawns child servers, or interferes
 * with desktop sessions. Control is acquired lazily only when the user explicitly
 * sends a prompt (`acquire_control = true`) or taps reconnect.
 */
@Suppress("UNUSED_PARAMETER")
internal fun shouldAutoReconnectSession(
    seeded: Boolean,
    canReconnect: Boolean,
    codexSession: Boolean,
    reconnecting: Boolean,
    lastAttemptKey: String,
    currentKey: String,
): Boolean = false
