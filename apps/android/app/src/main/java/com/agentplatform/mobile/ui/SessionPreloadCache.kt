package com.agentplatform.mobile.ui

import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import java.util.concurrent.atomic.AtomicLong
import com.agentplatform.mobile.AppController
import com.agentplatform.mobile.data.AgentGateway
import com.agentplatform.mobile.data.DiscoveryCandidate
import com.agentplatform.mobile.data.EventWindow
import com.agentplatform.mobile.data.ExecutionState
import com.agentplatform.mobile.data.GatewayException
import com.agentplatform.mobile.data.RemoteBinding
import com.agentplatform.mobile.data.RemoteCommandRecord
import com.agentplatform.mobile.data.RemoteEvent
import com.agentplatform.mobile.data.RemoteSessionRow
import com.agentplatform.mobile.data.SessionDetail
import com.agentplatform.mobile.data.Snapshot
import com.agentplatform.mobile.data.withCancellableGatewayCall
import java.util.LinkedHashMap
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withPermit
import kotlinx.coroutines.withContext
import kotlinx.coroutines.yield

// =========================================================================
// Recent-session background preloader & first-frame transcript cache
//
// Warms the 10 most recent bound sessions (ordered by activity timestamp)
// in the background so opening a session on mobile renders on frame 0 with
// zero skeleton flash, zero initial scroll jump, and incremental HTTP sync.
// =========================================================================

internal const val SESSION_PRELOAD_LIMIT = 10
internal const val SESSION_PRELOAD_CACHE_CAPACITY = 16
internal const val SESSION_PRELOAD_TTL_MS = 45_000L
internal const val SESSION_PRELOAD_CONCURRENCY = 1
internal const val SESSION_PRELOAD_DEBOUNCE_MS = 280L

internal data class SessionPreloadFingerprint(
    val executionState: ExecutionState,
    val currentTurnId: String?,
    val hostGeneration: String,
    val controlConnected: Boolean,
    val lastActivityAtMs: Long?,
)

internal data class PrecomputedTranscript(
    val parsed: ParsedTranscriptState,
    val userRowCount: Int,
    val baseLastUserIdx: Int,
    val baseAnsweredSincePrompt: Boolean,
    val hasStreamingUserPrompt: Boolean,
    val showToolActivity: Boolean,
    val live: Boolean,
    val activeTurnId: String?,
    val hostGeneration: String,
    val eventsRef: List<RemoteEvent>,
    val commandsRef: List<RemoteCommandRecord>,
) {
    fun adaptForToolActivity(targetShowToolActivity: Boolean): PrecomputedTranscript {
        if (targetShowToolActivity == showToolActivity) return this
        val visibleBase =
            if (targetShowToolActivity) parsed.baseBlocks else hideToolActivity(parsed.baseBlocks)
        val flattenedBase = TranscriptFlattenCache().flatten(visibleBase)
        return copy(
            parsed = parsed.copy(visibleBaseBlocks = visibleBase, flattenedBase = flattenedBase),
            showToolActivity = targetShowToolActivity,
        )
    }
}

internal data class PreloadedSessionEntry(
    val sessionKey: String,
    val runnerId: String,
    val hubId: String,
    val detail: SessionDetail,
    val events: List<RemoteEvent>,
    val windowCursor: Long,
    val replayEpoch: String?,
    val lastDetailCursor: Long,
    val fingerprint: SessionPreloadFingerprint?,
    val precomputed: PrecomputedTranscript?,
    val fetchedAtMs: Long,
)

internal data class SessionBootstrapState(
    val window: EventWindow,
    val initialEvents: List<RemoteEvent>,
    val initialCommands: List<RemoteCommandRecord>,
    val initialDetailBinding: RemoteBinding?,
    val initialDetailProvider: String?,
    val initiallySeeded: Boolean,
    val initialDetailCursor: Long,
    val precomputed: PrecomputedTranscript?,
    val initialScrollIndex: Int,
    val initialDetailFetchedAtMs: Long = 0L,
)

internal fun buildSessionPreloadFingerprint(
    session: RemoteSessionRow,
    candidate: DiscoveryCandidate?,
): SessionPreloadFingerprint =
    SessionPreloadFingerprint(
        executionState = session.binding.executionState,
        currentTurnId = session.binding.currentTurnId,
        hostGeneration = session.binding.hostGeneration,
        controlConnected = session.binding.controlConnected,
        lastActivityAtMs = candidate?.lastActivityAtMs,
    )

private fun fallbackRecencyTier(session: RemoteSessionRow): Int {
    if (!session.online) return 1
    if (!session.binding.controlConnected) return 2
    val st = session.binding.executionState
    return if (st.busy || st.waiting) 4 else 3
}

/**
 * Picks up to [limit] bound sessions ordered by recency (newest timestamp first).
 * Live running/waiting sessions are boosted to [nowMs] so they are never starved
 * when discovery timestamps lag behind live SSE updates.
 */
internal fun selectRecentPreloadSessions(
    snapshot: Snapshot,
    limit: Int = SESSION_PRELOAD_LIMIT,
    nowMs: Long = System.currentTimeMillis(),
): List<RemoteSessionRow> {
    if (limit <= 0 || snapshot.sessions.isEmpty()) return emptyList()
    val revokedRunners = HashSet<String>()
    val candidatesByPair = HashMap<String, DiscoveryCandidate>(snapshot.sessions.size * 2)
    for (host in snapshot.hosts) {
        if (host.revoked) {
            revokedRunners.add(host.runnerId)
            continue
        }
        val candidates = host.hello?.candidates ?: continue
        for (cand in candidates) {
            candidatesByPair["${host.runnerId}/${cand.providerSessionId}"] = cand
        }
    }
    data class Ranked(
        val session: RemoteSessionRow,
        val recencyMs: Long,
        val tier: Int,
    )
    val ranked = ArrayList<Ranked>(snapshot.sessions.size)
    for (session in snapshot.sessions) {
        if (session.runnerId in revokedRunners) continue
        val cand = candidatesByPair["${session.runnerId}/${session.binding.providerSessionId}"]
        val rawStamp = cand?.lastActivityAtMs?.takeIf { it > 0L } ?: 0L
        val st = session.binding.executionState
        val isLiveWork = session.online && session.binding.controlConnected && (st.busy || st.waiting)
        val effectiveStamp = if (isLiveWork) maxOf(rawStamp, nowMs) else rawStamp
        ranked.add(Ranked(session, effectiveStamp, fallbackRecencyTier(session)))
    }
    ranked.sortWith { a, b ->
        var cmp = b.recencyMs.compareTo(a.recencyMs)
        if (cmp != 0) return@sortWith cmp
        cmp = b.tier.compareTo(a.tier)
        if (cmp != 0) return@sortWith cmp
        a.session.key.compareTo(b.session.key)
    }
    val count = minOf(limit, ranked.size)
    val out = ArrayList<RemoteSessionRow>(count)
    for (i in 0 until count) out.add(ranked[i].session)
    return out
}

internal fun computePrecomputedTranscript(
    events: List<RemoteEvent>,
    commands: List<RemoteCommandRecord>,
    hubId: String,
    live: Boolean,
    activeTurnId: String?,
    hostGeneration: String,
    candidate: DiscoveryCandidate?,
    showToolActivity: Boolean,
): PrecomputedTranscript {
    val fold = IncrementalTranscriptFold()
    val grouper = IncrementalTranscriptGrouper()
    val signalFold = SessionSignalFold(hubId)
    val flattenCache = TranscriptFlattenCache()
    val baseItems = fold.update(events, commands, hubId, live, activeTurnId, hostGeneration)
    val baseBlocks = grouper.group(baseItems)
    val visibleBase = if (showToolActivity) baseBlocks else hideToolActivity(baseBlocks)
    val flattenedBase = flattenCache.flatten(visibleBase)
    val nextSignals = signalFold.update(events, candidate)
    var userCount = 0
    var lastUser = -1
    var lastAssistant = -1
    var streamingUser = false
    for (idx in baseItems.indices) {
        val it = baseItems[idx]
        if (it.kind == TranscriptKind.USER) {
            userCount++
            lastUser = idx
            if (it.streaming) streamingUser = true
        } else if (it.kind == TranscriptKind.ASSISTANT) {
            lastAssistant = idx
        }
    }
    val answered = lastUser >= 0 && lastAssistant > lastUser
    return PrecomputedTranscript(
        parsed = ParsedTranscriptState(
            baseConversation = baseItems,
            baseBlocks = baseBlocks,
            visibleBaseBlocks = visibleBase,
            flattenedBase = flattenedBase,
            signals = nextSignals,
            planSteps = fold.latestPlanSteps,
        ),
        userRowCount = userCount,
        baseLastUserIdx = lastUser,
        baseAnsweredSincePrompt = answered,
        hasStreamingUserPrompt = streamingUser,
        showToolActivity = showToolActivity,
        live = live,
        activeTurnId = activeTurnId,
        hostGeneration = hostGeneration,
        eventsRef = events,
        commandsRef = commands,
    )
}

internal class SessionPreloadStore(
    private val capacity: Int = SESSION_PRELOAD_CACHE_CAPACITY,
    private val ttlMs: Long = SESSION_PRELOAD_TTL_MS,
) {
    private val lock = Any()
    private val cache = LinkedHashMap<String, PreloadedSessionEntry>(capacity + 8, 0.75f, true)
    private val inFlight = HashSet<String>()
    @Volatile
    private var activeSessionKey: String? = null
    @Volatile
    private var foregroundUnseeded: Boolean = false
    private val concurrencyGate = Semaphore(SESSION_PRELOAD_CONCURRENCY)
    private var debounceJob: Job? = null
    private val activeJobs = HashSet<Job>()

    fun get(sessionKey: String): PreloadedSessionEntry? =
        synchronized(lock) { cache[sessionKey] }

    fun size(): Int = synchronized(lock) { cache.size }

    fun put(entry: PreloadedSessionEntry, fromBackground: Boolean = false) {
        synchronized(lock) {
            val existing = cache[entry.sessionKey]
            if (fromBackground && existing != null) {
                val sameEpoch = existing.replayEpoch == entry.replayEpoch
                if (sameEpoch && existing.lastDetailCursor > entry.lastDetailCursor) return
                if (entry.sessionKey == activeSessionKey && existing.fetchedAtMs > entry.fetchedAtMs) return
            }
            cache[entry.sessionKey] = entry
            evictIfNeededLocked()
        }
    }

    private fun evictIfNeededLocked() {
        if (cache.size <= capacity) return
        val iter = cache.entries.iterator()
        while (cache.size > capacity && iter.hasNext()) {
            val oldest = iter.next()
            if (oldest.key == activeSessionKey) continue
            iter.remove()
        }
    }

    fun isFresh(
        sessionKey: String,
        fingerprint: SessionPreloadFingerprint?,
        nowMs: Long = System.currentTimeMillis(),
    ): Boolean =
        synchronized(lock) {
            val existing = cache[sessionKey] ?: return false
            if (nowMs - existing.fetchedAtMs >= ttlMs) return false
            if (fingerprint != null && existing.fingerprint != null && existing.fingerprint != fingerprint) {
                return false
            }
            true
        }

    fun tryMarkInFlight(sessionKey: String): Boolean =
        synchronized(lock) {
            if (sessionKey in inFlight) false
            else {
                inFlight.add(sessionKey)
                true
            }
        }

    fun unmarkInFlight(sessionKey: String) {
        synchronized(lock) { inFlight.remove(sessionKey) }
    }

    fun setActiveSession(sessionKey: String?, seeded: Boolean) {
        activeSessionKey = sessionKey
        val unseeded = sessionKey != null && !seeded
        foregroundUnseeded = unseeded
        if (unseeded) {
            cancelBackgroundJobs()
        }
    }

    fun isActiveSession(sessionKey: String): Boolean = activeSessionKey == sessionKey

    fun isForegroundBusy(): Boolean = foregroundUnseeded

    fun permitGate(): Semaphore = concurrencyGate

    fun cancelBackgroundJobs() {
        val toCancel: List<Job>
        synchronized(lock) {
            toCancel = buildList {
                debounceJob?.let { add(it) }
                addAll(activeJobs)
            }
            debounceJob = null
            activeJobs.clear()
        }
        toCancel.forEach { it.cancel() }
    }

    fun replaceDebounceJob(next: Job) {
        val toCancel: List<Job>
        synchronized(lock) {
            toCancel = buildList {
                debounceJob?.let { add(it) }
                addAll(activeJobs)
            }
            activeJobs.clear()
            debounceJob = next
        }
        toCancel.forEach { it.cancel() }
    }

    fun trackJob(job: Job) {
        synchronized(lock) { activeJobs.add(job) }
        job.invokeOnCompletion {
            synchronized(lock) { activeJobs.remove(job) }
        }
    }

    fun clear() {
        val toCancel: List<Job>
        synchronized(lock) {
            toCancel = buildList {
                debounceJob?.let { add(it) }
                addAll(activeJobs)
            }
            debounceJob = null
            activeJobs.clear()
            cache.clear()
            inFlight.clear()
            activeSessionKey = null
            foregroundUnseeded = false
        }
        toCancel.forEach { it.cancel() }
    }
}

internal suspend fun preloadSingleSession(
    gateway: AgentGateway,
    store: SessionPreloadStore,
    session: RemoteSessionRow,
    hostGeneration: String,
    candidate: DiscoveryCandidate?,
    showToolActivity: Boolean,
    nowMs: Long = System.currentTimeMillis(),
): Boolean {
    val runnerId = session.runnerId
    val hubId = session.binding.hubSessionId
    val sessionKey = session.key
    val existing = store.get(sessionKey)
    val detail = withCancellableGatewayCall { gateway.fetchSession(runnerId, hubId, cancellation = it) }
    val resolvedBinding = detail.binding ?: session.binding
    val fingerprint = buildSessionPreloadFingerprint(session.copy(binding = resolvedBinding), candidate)

    val window = EventWindow()
    if (existing != null &&
        existing.replayEpoch == detail.replayEpoch &&
        existing.lastDetailCursor == detail.cursor &&
        existing.windowCursor > 0L
    ) {
        window.restore(existing.windowCursor, existing.replayEpoch, existing.events)
        val needRecompute =
            existing.precomputed == null ||
                existing.precomputed.showToolActivity != showToolActivity ||
                existing.detail.commands != detail.commands
        val precomputed =
            if (!needRecompute) {
                existing.precomputed
            } else {
                withContext(Dispatchers.Default) {
                    val live = session.online && resolvedBinding.executionState == ExecutionState.RUNNING
                    computePrecomputedTranscript(
                        events = existing.events,
                        commands = detail.commands,
                        hubId = hubId,
                        live = live,
                        activeTurnId = resolvedBinding.currentTurnId,
                        hostGeneration = resolvedBinding.hostGeneration.ifBlank { hostGeneration },
                        candidate = candidate,
                        showToolActivity = showToolActivity,
                    )
                }
            }
        store.put(
            existing.copy(
                detail = detail,
                fingerprint = fingerprint,
                precomputed = precomputed,
                fetchedAtMs = nowMs,
            ),
            fromBackground = true,
        )
        return true
    }

    val resumeMark = detail.resumeAfter
    if (existing != null &&
        existing.replayEpoch == detail.replayEpoch &&
        detail.cursor > existing.lastDetailCursor &&
        existing.windowCursor > 0L &&
        (resumeMark == null || resumeMark <= existing.windowCursor)
    ) {
        window.restore(existing.windowCursor, existing.replayEpoch, existing.events)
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
            if (page.events.size < usedLimit && !page.mayHaveMore && window.cursor >= detail.cursor) break
        }
        if (truncated) {
            seedResume(gateway, runnerId, hubId, detail, window)
        }
    } else {
        seedResume(gateway, runnerId, hubId, detail, window)
    }

    val eventsSnapshot = window.snapshot()
    val precomputed =
        withContext(Dispatchers.Default) {
            val live = session.online && resolvedBinding.executionState == ExecutionState.RUNNING
            computePrecomputedTranscript(
                events = eventsSnapshot,
                commands = detail.commands,
                hubId = hubId,
                live = live,
                activeTurnId = resolvedBinding.currentTurnId,
                hostGeneration = resolvedBinding.hostGeneration.ifBlank { hostGeneration },
                candidate = candidate,
                showToolActivity = showToolActivity,
            )
        }
    store.put(
        PreloadedSessionEntry(
            sessionKey = sessionKey,
            runnerId = runnerId,
            hubId = hubId,
            detail = detail,
            events = eventsSnapshot,
            windowCursor = window.cursor,
            replayEpoch = window.replayEpoch ?: detail.replayEpoch,
            lastDetailCursor = detail.cursor,
            fingerprint = fingerprint,
            precomputed = precomputed,
            fetchedAtMs = nowMs,
        ),
        fromBackground = true,
    )
    return true
}

/**
 * Schedules background preloading for the 10 most recently active bound sessions
 * so tapping into any of them renders immediately on mobile.
 */
fun AppController.preloadRecentSessionsAsync(force: Boolean = false) {
    val gw = gateway ?: return
    if (!state.signedIn) return
    val snapshot = state.snapshot
    if (snapshot.sessions.isEmpty()) return
    val epoch = currentSessionEpoch()
    val showToolActivity = state.appearancePrefs.showToolActivity
    val targets = selectRecentPreloadSessions(snapshot, SESSION_PRELOAD_LIMIT)
    if (targets.isEmpty()) return

    val debounce =
        controllerScope.launch {
            delay(SESSION_PRELOAD_DEBOUNCE_MS)
            if (epoch != currentSessionEpoch() || sessionPreloadStore.isForegroundBusy()) return@launch
            val latestSnapshot = state.snapshot
            val latestTargets = selectRecentPreloadSessions(latestSnapshot, SESSION_PRELOAD_LIMIT)
            val semaphore = sessionPreloadStore.permitGate()
            var authStopped = false
            for (session in latestTargets) {
                if (authStopped || epoch != currentSessionEpoch() || sessionPreloadStore.isForegroundBusy()) break
                val key = session.key
                if (sessionPreloadStore.isActiveSession(key)) continue
                val host = latestSnapshot.host(session.runnerId)
                val candidate =
                    host?.hello?.candidates?.firstOrNull {
                        it.providerSessionId == session.binding.providerSessionId
                    }
                val fp = buildSessionPreloadFingerprint(session, candidate)
                if (!force && sessionPreloadStore.isFresh(key, fp)) continue
                if (!sessionPreloadStore.tryMarkInFlight(key)) continue
                val taskJob =
                    controllerScope.launch(Dispatchers.Default) {
                        try {
                            semaphore.withPermit {
                                // Never compete for HTTP/2 bandwidth while an uncached foreground session is seeding.
                                if (sessionPreloadStore.isForegroundBusy()) return@withPermit
                                if (authStopped || epoch != currentSessionEpoch()) return@withPermit
                                if (sessionPreloadStore.isActiveSession(key)) return@withPermit
                                yield()
                                preloadSingleSession(
                                    gateway = gw,
                                    store = sessionPreloadStore,
                                    session = session,
                                    hostGeneration = host?.hostGeneration.orEmpty(),
                                    candidate = candidate,
                                    showToolActivity = showToolActivity,
                                )
                            }
                        } catch (cancel: CancellationException) {
                            throw cancel
                        } catch (err: GatewayException) {
                            if (err.status == 401) authStopped = true
                        } catch (_: Exception) {
                            // Best-effort background warmup; never surface preload errors to UI.
                        } finally {
                            sessionPreloadStore.unmarkInFlight(key)
                        }
                    }
                sessionPreloadStore.trackJob(taskJob)
            }
        }
    sessionPreloadStore.replaceDebounceJob(debounce)
}

internal fun AppController.getPreloadedSession(sessionKey: String): PreloadedSessionEntry? =
    sessionPreloadStore.get(sessionKey)

internal fun AppController.setActivePreloadSession(sessionKey: String?, seeded: Boolean = true) {
    sessionPreloadStore.setActiveSession(sessionKey, seeded)
}

internal fun AppController.saveSessionToPreloadCache(
    session: RemoteSessionRow,
    window: EventWindow,
    commands: List<RemoteCommandRecord>,
    detailBinding: RemoteBinding?,
    detailProvider: String?,
    lastDetailCursor: Long,
    transcriptHolder: IsolatedTranscriptHolder,
    showToolActivity: Boolean,
    live: Boolean,
    activeTurnId: String?,
    hostGeneration: String,
) {
    val events = window.snapshot()
    if (events.isEmpty() && lastDetailCursor < 0L) return
    val binding = detailBinding ?: session.binding
    val host = state.snapshot.host(session.runnerId)
    val candidate =
        host?.hello?.candidates?.firstOrNull {
            it.providerSessionId == binding.providerSessionId
        }
    val detail =
        SessionDetail(
            binding = binding,
            cursor = maxOf(lastDetailCursor, window.cursor),
            resumeTranscript = null,
            resumeApprovals = null,
            commands = commands,
            provider = detailProvider ?: session.provider,
            replayEpoch = window.replayEpoch,
        )
    val parsed =
        ParsedTranscriptState(
            baseConversation = transcriptHolder.baseConvForOptimistic,
            baseBlocks = transcriptHolder.baseBlocksState.value,
            visibleBaseBlocks = transcriptHolder.liveBlocksState.value,
            flattenedBase = transcriptHolder.liveFlattenedState.value,
            signals = transcriptHolder.signals,
            planSteps = transcriptHolder.latestPlanSteps,
        )
    val precomputed =
        PrecomputedTranscript(
            parsed = parsed,
            userRowCount = transcriptHolder.userRowCount,
            baseLastUserIdx = transcriptHolder.baseLastUserIdx,
            baseAnsweredSincePrompt = transcriptHolder.baseAnsweredSincePrompt,
            hasStreamingUserPrompt = transcriptHolder.hasStreamingUserPrompt,
            showToolActivity = showToolActivity,
            live = live,
            activeTurnId = activeTurnId,
            hostGeneration = hostGeneration,
            eventsRef = events,
            commandsRef = commands,
        )
    sessionPreloadStore.put(
        PreloadedSessionEntry(
            sessionKey = session.key,
            runnerId = session.runnerId,
            hubId = session.binding.hubSessionId,
            detail = detail,
            events = events,
            windowCursor = window.cursor,
            replayEpoch = window.replayEpoch,
            lastDetailCursor = maxOf(lastDetailCursor, window.cursor),
            fingerprint = buildSessionPreloadFingerprint(session.copy(binding = binding), candidate),
            precomputed = precomputed,
            fetchedAtMs = System.currentTimeMillis(),
        ),
        fromBackground = false,
    )
}

@Composable
internal fun rememberSessionBootstrap(
    controller: AppController,
    gateway: AgentGateway,
    runnerId: String,
    hubId: String,
    showToolActivity: Boolean,
): SessionBootstrapState =
    remember(gateway, runnerId, hubId) {
        val entry = controller.getPreloadedSession("$runnerId/$hubId")
        val window = EventWindow()
        if (entry != null) {
            window.restore(entry.windowCursor, entry.replayEpoch, entry.events)
            val pre = entry.precomputed?.adaptForToolActivity(showToolActivity)
            val rowsCount = pre?.parsed?.flattenedBase?.rows?.size ?: 0
            SessionBootstrapState(
                window = window,
                initialEvents = entry.events,
                initialCommands = entry.detail.commands,
                initialDetailBinding = entry.detail.binding,
                initialDetailProvider = entry.detail.provider,
                initiallySeeded = true,
                initialDetailCursor = entry.lastDetailCursor,
                precomputed = pre,
                initialScrollIndex = (rowsCount - 1).coerceAtLeast(0),
                initialDetailFetchedAtMs = entry.fetchedAtMs,
            )
        } else {
            SessionBootstrapState(
                window = window,
                initialEvents = emptyList(),
                initialCommands = emptyList(),
                initialDetailBinding = null,
                initialDetailProvider = null,
                initiallySeeded = false,
                initialDetailCursor = -1L,
                precomputed = null,
                initialScrollIndex = 0,
            )
        }
    }

@Composable
internal fun RemoteSessionPreloadSyncEffect(
    controller: AppController,
    session: RemoteSessionRow,
    window: EventWindow,
    commands: List<RemoteCommandRecord>,
    detailBinding: RemoteBinding?,
    detailProvider: String?,
    seeded: Boolean,
    lastDetailCursorRef: AtomicLong,
    transcriptHolder: IsolatedTranscriptHolder,
    showToolActivity: Boolean,
    live: Boolean,
    activeTurnId: String?,
    hostGeneration: String,
) {
    val sessionKey = session.key
    val latestSession by rememberUpdatedState(session)
    val latestCommands by rememberUpdatedState(commands)
    val latestDetailBinding by rememberUpdatedState(detailBinding)
    val latestDetailProvider by rememberUpdatedState(detailProvider)
    val latestSeeded by rememberUpdatedState(seeded)
    val latestShowToolActivity by rememberUpdatedState(showToolActivity)
    val latestLive by rememberUpdatedState(live)
    val latestActiveTurnId by rememberUpdatedState(activeTurnId)
    val latestHostGeneration by rememberUpdatedState(hostGeneration)

    LaunchedEffect(sessionKey, seeded) {
        controller.setActivePreloadSession(sessionKey, seeded = seeded)
    }

    DisposableEffect(controller, sessionKey, window, transcriptHolder) {
        controller.setActivePreloadSession(sessionKey, seeded = latestSeeded)
        onDispose {
            if (latestSeeded || window.size > 0) {
                controller.saveSessionToPreloadCache(
                    session = latestSession,
                    window = window,
                    commands = latestCommands,
                    detailBinding = latestDetailBinding,
                    detailProvider = latestDetailProvider,
                    lastDetailCursor = lastDetailCursorRef.get(),
                    transcriptHolder = transcriptHolder,
                    showToolActivity = latestShowToolActivity,
                    live = latestLive,
                    activeTurnId = latestActiveTurnId,
                    hostGeneration = latestHostGeneration,
                )
            }
            if (controller.sessionPreloadStore.isActiveSession(sessionKey)) {
                controller.setActivePreloadSession(null, seeded = true)
            }
        }
    }
}
