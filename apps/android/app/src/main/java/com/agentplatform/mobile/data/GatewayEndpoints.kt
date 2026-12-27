package com.agentplatform.mobile.data

import java.io.EOFException
import java.io.IOException
import java.net.ConnectException
import java.net.ProtocolException
import java.net.SocketException
import java.net.SocketTimeoutException
import java.net.URI
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicReference
import kotlin.coroutines.EmptyCoroutineContext
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.withContext

/**
 * Cooperative socket cancellation handle for blocking [java.net.HttpURLConnection] calls.
 * Dispatches `disconnect()` on [Dispatchers.IO] so coroutine cancellation on the Main thread
 * immediately tears down stalled sockets without `NetworkOnMainThreadException` or zombie retries.
 */
class RequestCancellation {
    private val cancelled = AtomicBoolean(false)
    private val activeDisconnect = AtomicReference<(() -> Unit)?>(null)

    val isCancelled: Boolean
        get() = cancelled.get()

    fun bind(disconnect: () -> Unit) {
        activeDisconnect.set(disconnect)
        if (cancelled.get()) {
            dispatchDisconnect(activeDisconnect.getAndSet(null))
        }
    }

    fun unbind() {
        activeDisconnect.set(null)
    }

    fun cancelAsync() {
        cancelled.set(true)
        dispatchDisconnect(activeDisconnect.getAndSet(null))
    }

    private fun dispatchDisconnect(fn: (() -> Unit)?) {
        if (fn == null) return
        Dispatchers.IO.dispatch(EmptyCoroutineContext, Runnable { runCatching { fn() } })
    }
}

internal suspend fun <T> withCancellableGatewayCall(
    block: (RequestCancellation) -> T,
): T =
    coroutineScope {
        val token = RequestCancellation()
        val handle =
            coroutineContext[Job]?.invokeOnCompletion { cause ->
                if (cause != null) token.cancelAsync()
            }
        try {
            withContext(Dispatchers.IO) { block(token) }
        } finally {
            handle?.dispose()
        }
    }

/**
 * Manages ordered Gateway endpoints (e.g. Tailnet/LAN primary + public HTTPS
 * relay fallback) with automatic failover on transport errors and periodic
 * primary re-probing so clients recover onto low-latency private links.
 */
internal class GatewayEndpointSelector(
    private val bases: List<String>,
    private val primaryReprobeMs: Long = PRIMARY_REPROBE_MS,
    private val privateConnectTimeoutMs: Int = PRIVATE_FAILOVER_CONNECT_TIMEOUT_MS,
    private val clockMs: () -> Long = System::currentTimeMillis,
) {
    private val lock = Any()

    @Volatile
    private var activeIndex: Int = 0

    @Volatile
    private var failedOverAtMs: Long = 0L

    val activeBase: String
        get() = bases.getOrElse(activeIndex) { bases.first() }

    fun candidateAt(index: Int): String = bases[index]

    fun orderedIndices(): List<Int> {
        if (bases.size <= 1) return listOf(0)
        synchronized(lock) {
            val current = activeIndex.coerceIn(0, bases.lastIndex)
            val start =
                if (current > 0 && clockMs() - failedOverAtMs >= primaryReprobeMs) {
                    0
                } else {
                    current
                }
            return List(bases.size) { offset -> (start + offset) % bases.size }
        }
    }

    fun adoptActiveBase(base: String) {
        if (bases.size <= 1) return
        val idx = bases.indexOfFirst { it.equals(base, ignoreCase = true) }
        if (idx >= 0) recordSuccess(idx)
    }

    fun recordSuccess(index: Int) {
        if (bases.size <= 1) return
        synchronized(lock) {
            activeIndex = index
            if (index == 0) {
                failedOverAtMs = 0L
            } else if (failedOverAtMs == 0L) {
                failedOverAtMs = clockMs()
            }
        }
    }

    fun recordStreamDisconnect(index: Int) {
        if (bases.size <= 1) return
        synchronized(lock) {
            if (activeIndex == index) {
                activeIndex = (index + 1) % bases.size
                failedOverAtMs = if (activeIndex == 0) 0L else clockMs()
            }
        }
    }

    fun connectTimeoutFor(base: String, requestedMs: Int, hasMoreCandidates: Boolean): Int {
        if (!hasMoreCandidates) return requestedMs
        val host = runCatching { URI(base) }.getOrNull()?.host
        return if (AppConfig.isPrivateOrTailnetUriHost(host)) {
            requestedMs.coerceAtMost(privateConnectTimeoutMs)
        } else {
            requestedMs
        }
    }

    companion object {
        const val PRIMARY_REPROBE_MS = 60_000L
        const val PRIVATE_FAILOVER_CONNECT_TIMEOUT_MS = 4_000
    }
}

data class LoginResult(
    val account: AccountView,
    val sessionCookie: String,
)

data class RemoteEventPage(
    val events: List<RemoteEvent>,
    val truncated: Boolean = false,
    val mayHaveMore: Boolean = false,
)

private val NON_RETRYABLE_GATEWAY_CODES =
    setOf(
        "runner_offline",
        "connection_replaced",
        "insights_action_timeout",
        "fs_action_timeout",
        "plugin_action_timeout",
        "plugin_busy",
        "plugin_request_conflict",
        "invalid_fs_result",
        "invalid_insights_result",
    )

private fun isTransientGatewayStatus(status: Int): Boolean =
    status == 502 || status == 503 || status == 504

internal fun isRetryableGatewayFailure(failure: GatewayException): Boolean =
    isTransientGatewayStatus(failure.status) && failure.code !in NON_RETRYABLE_GATEWAY_CODES

internal fun isStaleSocketReset(error: IOException): Boolean =
    when (error) {
        is SocketTimeoutException, is ConnectException -> false
        is EOFException, is ProtocolException, is SocketException -> true
        else -> false
    }

internal fun filterCompatibleGatewayBases(config: AppConfig): List<String> {
    val all = config.candidateGatewayBases()
    val requiresHttpsForCookie =
        config.sessionCookie.startsWith(AgentGateway.SECURE_COOKIE) &&
            config.accessToken.isBlank() &&
            config.developmentUserId.isBlank()
    if (!requiresHttpsForCookie) return all
    val httpsOnly = all.filter { it.startsWith("https://", ignoreCase = true) }
    return httpsOnly.ifEmpty { all }
}
