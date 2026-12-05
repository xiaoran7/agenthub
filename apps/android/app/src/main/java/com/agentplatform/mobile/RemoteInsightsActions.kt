package com.agentplatform.mobile

import com.agentplatform.mobile.data.GatewayException
import com.agentplatform.mobile.data.RemoteRunnerCapabilitiesResponse
import com.agentplatform.mobile.data.RemoteRunnerUsageResponse
import com.agentplatform.mobile.data.RemoteUsageSummaryResponse
import com.agentplatform.mobile.data.UsagePeriod
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

private val usageIndexRetryDelaysMs = listOf(1_000L, 2_000L, 4_000L, 8_000L) + List(23) { 15_000L }
internal const val USAGE_SUMMARY_TTL_MS = 60_000L

private suspend fun <T> awaitUsageIndex(
    force: Boolean,
    onIndexing: () -> Unit,
    isIndexing: (T) -> Boolean = { false },
    fetch: (Boolean) -> T,
): T {
    var refresh = force
    for (waitMs in usageIndexRetryDelaysMs) {
        try {
            val response = withContext(Dispatchers.IO) { fetch(refresh) }
            if (!isIndexing(response)) return response
        } catch (error: GatewayException) {
            if (error.code != "usage_indexing") throw error
        }
        refresh = false
        onIndexing()
        delay(waitMs)
    }
    return withContext(Dispatchers.IO) { fetch(refresh) }
}

/**
 * Only block on the indexing retry loop when NO runner returned usable totals yet.
 * If at least one runner has data, render immediately instead of stalling the screen.
 */
internal fun shouldWaitForSummaryIndex(summary: RemoteUsageSummaryResponse): Boolean =
    summary.runners.none { it.usage != null } &&
        summary.runners.any { it.online && it.staleReason == "usage_indexing" }

/** Synthesizes a single-runner usage snapshot from the preloaded summary cache when available. */
fun AppController.cachedRunnerUsage(
    runnerId: String,
    period: UsagePeriod,
): RemoteRunnerUsageResponse? {
    val summary = state.usageSummaryByPeriod[period] ?: return null
    val item = summary.runners.firstOrNull { it.runner == runnerId } ?: return null
    val usage = item.usage ?: return null
    return RemoteRunnerUsageResponse(
        runner = item.runner,
        period = summary.period,
        stale = item.stale,
        staleReason = item.staleReason,
        cachedAt = item.cachedAt,
        usage = usage,
    )
}

fun AppController.isUsageSummaryFresh(period: UsagePeriod): Boolean {
    if (state.usageSummaryByPeriod[period] == null) return false
    val fetchedAt = usageSummaryFetchedAt(period)
    return fetchedAt > 0L && System.currentTimeMillis() - fetchedAt < USAGE_SUMMARY_TTL_MS
}

/**
 * Silently warms the default usage summary periods in the background right after
 * sign-in and snapshot hydration so switching to the Usage screen renders instantly.
 */
fun AppController.preloadUsageSummaryAsync(
    periods: List<UsagePeriod> = listOf(UsagePeriod.DAYS_7, UsagePeriod.TODAY),
    force: Boolean = false,
) {
    val gw = gateway ?: return
    if (!state.signedIn) return
    val epoch = currentSessionEpoch()
    val targets =
        periods.filter { period ->
            (force || !isUsageSummaryFresh(period)) && !isUsagePeriodInFlight(period)
        }
    if (targets.isEmpty()) return
    targets.forEach { markUsagePeriodInFlight(it, true) }
    updateUsagePreloading(true)
    controllerScope.launch {
        try {
            for (period in targets) {
                if (epoch != currentSessionEpoch()) return@launch
                val res = runCatching { withContext(Dispatchers.IO) { gw.fetchUsageSummary(period, force) } }
                if (epoch != currentSessionEpoch()) return@launch
                res.onSuccess { summary ->
                    // Do not cache an empty all-indexing shell; keep previous usable snapshot if any.
                    if (!shouldWaitForSummaryIndex(summary)) {
                        storeUsageSummary(period, summary, epoch)
                    }
                }
            }
        } finally {
            if (epoch == currentSessionEpoch()) {
                targets.forEach { markUsagePeriodInFlight(it, false) }
                updateUsagePreloading(hasAnyUsagePeriodInFlight())
            }
        }
    }
}

/** On-demand runner usage and capabilities RPC helpers on [AppController]. */
suspend fun AppController.fetchUsageSummary(
    period: UsagePeriod,
    force: Boolean = false,
    onIndexing: () -> Unit = {},
): Result<RemoteUsageSummaryResponse> =
    withContext(Dispatchers.Main.immediate) {
        val gw = gateway ?: return@withContext Result.failure(GatewayException(0, "not_configured"))
        val epoch = currentSessionEpoch()
        try {
            val summary =
                awaitUsageIndex(
                    force,
                    onIndexing,
                    isIndexing = ::shouldWaitForSummaryIndex,
                ) { refresh -> gw.fetchUsageSummary(period, refresh) }
            if (epoch == currentSessionEpoch()) {
                storeUsageSummary(period, summary, epoch)
            }
            Result.success(summary)
        } catch (cancel: CancellationException) {
            throw cancel
        } catch (err: Throwable) {
            Result.failure(err)
        }
    }

suspend fun AppController.fetchRunnerUsage(
    runnerId: String,
    period: UsagePeriod,
    force: Boolean = false,
    onIndexing: () -> Unit = {},
): Result<RemoteRunnerUsageResponse> =
    withContext(Dispatchers.Main.immediate) {
        val gw = gateway ?: return@withContext Result.failure(GatewayException(0, "not_configured"))
        try {
            Result.success(awaitUsageIndex(force, onIndexing) { refresh -> gw.fetchRunnerUsage(runnerId, period, refresh) })
        } catch (cancel: CancellationException) {
            throw cancel
        } catch (err: Throwable) {
            Result.failure(err)
        }
    }

suspend fun AppController.fetchRunnerCapabilities(
    runnerId: String,
    force: Boolean = false,
): Result<RemoteRunnerCapabilitiesResponse> =
    withContext(Dispatchers.Main.immediate) {
        val gw = gateway ?: return@withContext Result.failure(GatewayException(0, "not_configured"))
        try {
            Result.success(withContext(Dispatchers.IO) { gw.fetchRunnerCapabilities(runnerId, force) })
        } catch (cancel: CancellationException) {
            throw cancel
        } catch (err: Throwable) {
            Result.failure(err)
        }
    }
