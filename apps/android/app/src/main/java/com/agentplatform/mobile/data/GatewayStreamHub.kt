package com.agentplatform.mobile.data

import java.io.Reader
import java.util.concurrent.atomic.AtomicReference
import kotlin.coroutines.EmptyCoroutineContext
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.channelFlow
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull

/**
 * Signals broadcast by [GatewayStreamHub] to foreground ([com.agentplatform.mobile.ui.RemoteScreen])
 * and background ([com.agentplatform.mobile.notify.AgentMonitorService]) subscribers.
 */
sealed interface GatewayStreamSignal {
    data class Connected(
        val connected: Boolean,
        val reconnected: Boolean = false,
    ) : GatewayStreamSignal

    data class Cursor(
        val cursor: Long,
        val rollback: Boolean = false,
    ) : GatewayStreamSignal

    data class Frame(
        val frame: SseFrame,
    ) : GatewayStreamSignal

    data object Resync : GatewayStreamSignal

    data class AuthFailure(
        val status: Int,
        val error: GatewayException,
    ) : GatewayStreamSignal
}

internal fun interface GatewayStreamOpener {
    suspend fun streamEvents(
        config: AppConfig,
        after: Long,
        onConnected: suspend (Boolean) -> Unit,
        onFrame: suspend (SseFrame) -> Unit,
        onOpen: ((() -> Unit) -> Unit)?,
        shouldContinue: () -> Boolean,
    )
}

internal data class StreamConfigKey(
    val gatewayBase: String,
    val accessToken: String,
    val sessionCookie: String,
    val developmentUserId: String,
    val fallbackGatewayBase: String = "",
) {
    companion object {
        fun of(config: AppConfig): StreamConfigKey {
            val norm = config.normalized()
            return StreamConfigKey(
                gatewayBase = norm.gatewayBase,
                accessToken = norm.accessToken,
                sessionCookie = norm.sessionCookie,
                developmentUserId = norm.developmentUserId,
                fallbackGatewayBase = norm.fallbackGatewayBase,
            )
        }
    }
}

/**
 * Reference-counted `/v3/remote/stream` SSE multiplexer modeled after Web
 * `followContentStream`: maintains at most one underlying HTTP stream per
 * `(gatewayBase + credentials)` tuple across the entire Android process.
 */
internal const val DEFAULT_FOREGROUND_STALE_MS = 20_000L

internal open class GatewayStreamHubRegistry(
    private val opener: GatewayStreamOpener? = null,
    private val ioDispatcher: CoroutineDispatcher = Dispatchers.IO,
    private val backoffMs: (Int) -> Long = { attempt ->
        minOf(1_000L shl minOf((attempt - 1).coerceAtLeast(0), 4), 15_000L)
    },
    private val clockMs: () -> Long = { System.nanoTime() / 1_000_000L },
) {
    private val lock = Any()
    private val hubScope = CoroutineScope(SupervisorJob() + ioDispatcher)
    private val entries = HashMap<StreamConfigKey, HubEntry>()

    private data class StreamConnectionState(
        val connected: Boolean = false,
        val connectGeneration: Long = 0L,
    )

    private class HubEntry(
        val key: StreamConfigKey,
        val config: AppConfig,
        var afterCursor: Long,
    ) {
        var refCount: Int = 0
        var closed: Boolean = false
        var runnerJob: Job? = null
        val closer = AtomicReference<(() -> Unit)?>(null)
        val wakeupChannel = Channel<Unit>(Channel.CONFLATED)
        @Volatile var forceReviveRequested: Boolean = false
        @Volatile var lastActivityAtMs: Long = Long.MIN_VALUE
        val connectionState = MutableStateFlow(StreamConnectionState())
        val signals = MutableSharedFlow<GatewayStreamSignal>(extraBufferCapacity = 256)
    }

    internal fun activeEntryCount(): Int = synchronized(lock) { entries.size }

    /**
     * Immediately wakes parked backoff timers and recycles potentially half-open
     * SSE sockets after Android background resume or Wi-Fi / cellular / VPN handoffs.
     */
    fun notifyForegroundOrNetworkChange() {
        reviveEntries(forceRecycle = true, staleThresholdMs = 0L)
    }

    /**
     * Smart foreground revival: keeps a live SSE stream intact when it received
     * frames or server heartbeats recently, while immediately breaking backoff
     * sleep or recycling stale/half-open sockets after Android Doze or freeze.
     */
    fun notifyForegroundResumed(staleThresholdMs: Long = DEFAULT_FOREGROUND_STALE_MS) {
        reviveEntries(forceRecycle = false, staleThresholdMs = staleThresholdMs)
    }

    private fun reviveEntries(forceRecycle: Boolean, staleThresholdMs: Long) {
        val now = clockMs()
        val closers = ArrayList<() -> Unit>()
        synchronized(lock) {
            for (entry in entries.values) {
                if (entry.closed || entry.refCount <= 0) continue
                if (!forceRecycle) {
                    val connected = entry.connectionState.value.connected
                    val lastActivity = entry.lastActivityAtMs
                    val healthy =
                        connected &&
                            lastActivity != Long.MIN_VALUE &&
                            (now - lastActivity) < staleThresholdMs
                    if (healthy) continue
                }
                entry.forceReviveRequested = true
                entry.wakeupChannel.trySend(Unit)
                entry.closer.getAndSet(null)?.let { closers.add(it) }
            }
        }
        if (closers.isNotEmpty()) {
            ioDispatcher.dispatch(
                EmptyCoroutineContext,
                Runnable { closers.forEach { fn -> runCatching { fn() } } },
            )
        }
    }

    fun isConnected(config: AppConfig): Boolean {
        val normalized = config.normalized()
        if (normalized.gatewayError() != null) return false
        val key = StreamConfigKey.of(normalized)
        return synchronized(lock) {
            entries[key]?.takeIf { !it.closed }?.connectionState?.value?.connected == true
        }
    }

    fun isAnyConnected(): Boolean =
        synchronized(lock) {
            entries.values.any { !it.closed && it.connectionState.value.connected }
        }

    private fun ensureRunnerStarted(entry: HubEntry) {
        synchronized(lock) {
            if (!entry.closed && entry.refCount > 0 && entry.runnerJob == null) {
                entry.runnerJob = launchEntryLoop(entry)
            }
        }
    }

    fun subscribe(
        config: AppConfig,
        startAfterHint: Long = 0L,
    ): Flow<GatewayStreamSignal> = channelFlow {
        val normalized = config.normalized()
        val err = normalized.gatewayError()
        require(err == null) { err ?: "invalid gateway base" }
        val key = StreamConfigKey.of(normalized)

        val entry =
            synchronized(lock) {
                val existing = entries[key]?.takeIf { !it.closed }
                val target =
                    if (existing != null) {
                        existing
                    } else {
                        HubEntry(
                            key = key,
                            config = normalized,
                            afterCursor = startAfterHint.coerceAtLeast(0L),
                        ).also { created ->
                            entries[key] = created
                        }
                    }
                target.refCount += 1
                target
            }

        try {
            coroutineScope {
                val stateJob =
                    launch(start = CoroutineStart.UNDISPATCHED) {
                        var hasSeenConnected = false
                        var lastEmittedConnected: Boolean? = null
                        var lastEmittedGen = 0L
                        entry.connectionState.collect { st ->
                            if (st.connected) {
                                if (lastEmittedConnected != true || st.connectGeneration != lastEmittedGen) {
                                    val reconnected = hasSeenConnected
                                    hasSeenConnected = true
                                    lastEmittedConnected = true
                                    lastEmittedGen = st.connectGeneration
                                    send(
                                        GatewayStreamSignal.Connected(
                                            connected = true,
                                            reconnected = reconnected,
                                        ),
                                    )
                                }
                            } else if (lastEmittedConnected != false) {
                                lastEmittedConnected = false
                                send(
                                    GatewayStreamSignal.Connected(
                                        connected = false,
                                        reconnected = false,
                                    ),
                                )
                            }
                        }
                    }
                val signalJob =
                    launch(start = CoroutineStart.UNDISPATCHED) {
                        entry.signals.collect { signal ->
                            send(signal)
                        }
                    }
                ensureRunnerStarted(entry)
                signalJob.join()
                stateJob.cancel()
            }
        } finally {
            var closeFn: (() -> Unit)? = null
            var jobToCancel: Job? = null
            synchronized(lock) {
                entry.refCount -= 1
                if (entry.refCount <= 0 && !entry.closed) {
                    entry.closed = true
                    if (entries[key] === entry) {
                        entries.remove(key)
                    }
                    closeFn = entry.closer.getAndSet(null)
                    jobToCancel = entry.runnerJob
                    entry.runnerJob = null
                }
            }
            jobToCancel?.cancel()
            if (closeFn != null) {
                ioDispatcher.dispatch(
                    EmptyCoroutineContext,
                    Runnable { runCatching { closeFn.invoke() } },
                )
            }
        }
    }

    private fun isEntryClosed(entry: HubEntry): Boolean =
        synchronized(lock) { entry.closed || entry.refCount <= 0 }

    private fun currentAfter(entry: HubEntry): Long =
        synchronized(lock) { entry.afterCursor }

    private fun launchEntryLoop(entry: HubEntry): Job =
        hubScope.launch {
            val streamOpener = opener ?: run {
                val gateway = AgentGateway(entry.config)
                GatewayStreamOpener { _, after, onConnected, onFrame, onOpen, shouldContinue ->
                    gateway.streamEvents(
                        after = after,
                        onConnected = onConnected,
                        onFrame = onFrame,
                        onOpen = onOpen,
                        shouldContinue = shouldContinue,
                        onActivity = { entry.lastActivityAtMs = clockMs() },
                    )
                }
            }
            var hasConnectedOnce = false
            var attempt = 0
            while (isActive && !isEntryClosed(entry)) {
                var skipBackoffOnce = false
                var connectedAtMs = 0L
                try {
                    streamOpener.streamEvents(
                        config = entry.config,
                        after = currentAfter(entry),
                        onOpen = { closeFn ->
                            entry.closer.set(closeFn)
                            if (!isActive || isEntryClosed(entry)) {
                                entry.closer.getAndSet(null)?.let { fn ->
                                    runCatching { fn() }
                                }
                            }
                        },
                        shouldContinue = { isActive && !isEntryClosed(entry) },
                        onConnected = { streamUp ->
                            if (streamUp) {
                                entry.lastActivityAtMs = clockMs()
                                connectedAtMs = System.currentTimeMillis()
                                val isReconnect = hasConnectedOnce
                                hasConnectedOnce = true
                                attempt = 0
                                val nextGen = entry.connectionState.value.connectGeneration + 1L
                                entry.connectionState.value =
                                    StreamConnectionState(connected = true, connectGeneration = nextGen)
                                if (isReconnect) {
                                    entry.signals.emit(GatewayStreamSignal.Resync)
                                }
                            } else {
                                val cur = entry.connectionState.value
                                if (cur.connected) {
                                    entry.connectionState.value = cur.copy(connected = false)
                                }
                            }
                        },
                        onFrame = { frame ->
                            entry.lastActivityAtMs = clockMs()
                            attempt = 0
                            if (frame.event == "cursor") {
                                var rollback = false
                                synchronized(lock) {
                                    if (entry.afterCursor == 0L) {
                                        entry.afterCursor = frame.cursor
                                    } else if (frame.cursor < entry.afterCursor) {
                                        entry.afterCursor = 0L
                                        rollback = true
                                    }
                                }
                                entry.signals.emit(
                                    GatewayStreamSignal.Cursor(
                                        cursor = frame.cursor,
                                        rollback = rollback,
                                    ),
                                )
                                if (rollback) {
                                    entry.signals.emit(GatewayStreamSignal.Resync)
                                }
                                return@streamEvents
                            }
                            entry.signals.emit(GatewayStreamSignal.Frame(frame))
                            var rollback = false
                            synchronized(lock) {
                                if (frame.cursor > 0L) {
                                    if (entry.afterCursor > 0L && frame.cursor < entry.afterCursor) {
                                        entry.afterCursor = frame.cursor
                                        rollback = true
                                    } else if (frame.cursor > entry.afterCursor) {
                                        entry.afterCursor = frame.cursor
                                    }
                                }
                            }
                            if (rollback) {
                                entry.signals.emit(GatewayStreamSignal.Resync)
                            }
                        },
                    )
                } catch (cancel: CancellationException) {
                    throw cancel
                } catch (err: GatewayException) {
                    when (err.status) {
                        400 -> {
                            synchronized(lock) {
                                val hadCursor = entry.afterCursor > 0L
                                entry.afterCursor = 0L
                                if (hadCursor) skipBackoffOnce = true
                            }
                            attempt = 0
                            entry.signals.emit(GatewayStreamSignal.Resync)
                        }
                        401, 403 -> {
                            entry.signals.emit(GatewayStreamSignal.AuthFailure(err.status, err))
                        }
                    }
                } catch (_: Throwable) {
                    // Retry with bounded backoff below while at least one subscriber remains active.
                } finally {
                    val cur = entry.connectionState.value
                    if (cur.connected) {
                        entry.connectionState.value = cur.copy(connected = false)
                    }
                    entry.closer.getAndSet(null)?.let { fn ->
                        runCatching { fn() }
                    }
                }

                if (!isActive || isEntryClosed(entry)) break
                if (entry.forceReviveRequested) {
                    entry.forceReviveRequested = false
                    attempt = 0
                    continue
                }
                if (skipBackoffOnce) continue
                if (connectedAtMs > 0L && System.currentTimeMillis() - connectedAtMs >= 10_000L) {
                    attempt = 0
                }
                attempt += 1
                val waitMs = backoffMs(attempt)
                if (waitMs > 0L) {
                    withTimeoutOrNull(waitMs) { entry.wakeupChannel.receive() }
                }
                if (entry.forceReviveRequested) {
                    entry.forceReviveRequested = false
                    attempt = 0
                }
            }
        }
}

internal object GatewayStreamHub : GatewayStreamHubRegistry()

/**
 * Bounded line reader for SSE streams that accumulates at most `maxChars + 1`
 * characters per line and drains any oversized remainder until newline/EOF
 * without allocating unbounded memory.
 */
internal class BoundedLineReader(
    private val reader: Reader,
    private val maxChars: Int = SseLineParser.MAX_SSE_LINE_CHARS,
) {
    private val buf = CharArray(8192)
    private var pos = 0
    private var limit = 0
    private var skipLf = false

    fun readLine(): String? {
        var sb: StringBuilder? = null
        var sawAnyChar = false
        val cap = maxChars + 1
        while (true) {
            if (pos >= limit) {
                val n = reader.read(buf, 0, buf.size)
                if (n <= 0) {
                    return if (sawAnyChar) sb?.toString().orEmpty() else null
                }
                pos = 0
                limit = n
            }
            if (skipLf) {
                skipLf = false
                if (buf[pos] == '\n') {
                    pos++
                    continue
                }
            }
            val start = pos
            var p = start
            val lim = limit
            while (p < lim) {
                val c = buf[p]
                if (c == '\n' || c == '\r') break
                p++
            }
            if (p > start) sawAnyChar = true
            if (p < lim) {
                sawAnyChar = true
                val term = buf[p]
                pos = p + 1
                if (term == '\r') skipLf = true
                val chunkLen = p - start
                if (sb == null) {
                    val take = minOf(chunkLen, cap)
                    return if (take == 0) "" else String(buf, start, take)
                }
                val rem = cap - sb.length
                if (rem > 0 && chunkLen > 0) sb.append(buf, start, minOf(chunkLen, rem))
                return sb.toString()
            }
            val chunkLen = lim - start
            pos = lim
            if (sb == null) {
                sb = StringBuilder(minOf(chunkLen + 128, cap))
            }
            val rem = cap - sb.length
            if (rem > 0 && chunkLen > 0) sb.append(buf, start, minOf(chunkLen, rem))
        }
    }
}

