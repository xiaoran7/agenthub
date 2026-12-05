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
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.channelFlow
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch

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
internal open class GatewayStreamHubRegistry(
    private val opener: GatewayStreamOpener? = null,
    private val ioDispatcher: CoroutineDispatcher = Dispatchers.IO,
    private val backoffMs: (Int) -> Long = { attempt ->
        minOf(1_000L shl minOf((attempt - 1).coerceAtLeast(0), 4), 15_000L)
    },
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
        val connectionState = MutableStateFlow(StreamConnectionState())
        val signals = MutableSharedFlow<GatewayStreamSignal>(extraBufferCapacity = 256)
    }

    internal fun activeEntryCount(): Int = synchronized(lock) { entries.size }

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
                    gateway.streamEvents(after, onConnected, onFrame, onOpen, shouldContinue)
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
                if (skipBackoffOnce) continue
                if (connectedAtMs > 0L && System.currentTimeMillis() - connectedAtMs >= 10_000L) {
                    attempt = 0
                }
                attempt += 1
                delay(backoffMs(attempt))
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
    private var skipLf = false

    fun readLine(): String? {
        val sb = StringBuilder()
        var sawAnyChar = false
        val cap = maxChars + 1
        while (true) {
            val ch = reader.read()
            if (ch == -1) {
                return if (sawAnyChar) sb.toString() else null
            }
            if (skipLf) {
                skipLf = false
                if (ch == '\n'.code) continue
            }
            sawAnyChar = true
            if (ch == '\n'.code) {
                return sb.toString()
            }
            if (ch == '\r'.code) {
                skipLf = true
                return sb.toString()
            }
            if (sb.length < cap) {
                sb.append(ch.toChar())
            }
        }
    }
}

