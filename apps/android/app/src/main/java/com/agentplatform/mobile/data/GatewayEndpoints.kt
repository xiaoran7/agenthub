package com.agentplatform.mobile.data

import java.net.URI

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
