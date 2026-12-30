package com.agentplatform.mobile.ui

import com.agentplatform.mobile.data.AgentGateway
import com.agentplatform.mobile.data.EventWindow
import com.agentplatform.mobile.data.GatewayException
import com.agentplatform.mobile.data.RemoteEvent
import com.agentplatform.mobile.data.SessionDetail
import com.agentplatform.mobile.data.withCancellableGatewayCall

/**
 * Fetches `/v3/remote/sessions/:runner/:hub?include_events=1` with adaptive
 * page-size fallback on HTTP 413 or `response_too_large`, degrading cleanly to
 * metadata-only fetch if even `limit=1` exceeds the response budget.
 */
internal suspend fun fetchSessionAdaptive(
    gateway: AgentGateway,
    runnerId: String,
    hubId: String,
    after: Long? = null,
    replayEpoch: String? = null,
    initialLimit: Int = 1000,
): Pair<SessionDetail, Int> {
    var limit = initialLimit.coerceIn(1, 1000)
    while (true) {
        try {
            val detail =
                withCancellableGatewayCall { cancel ->
                    gateway.fetchSession(
                        runnerId = runnerId,
                        hubId = hubId,
                        includeEvents = true,
                        after = after,
                        replayEpoch = replayEpoch,
                        limit = limit,
                        cancellation = cancel,
                    )
                }
            return detail to limit
        } catch (err: GatewayException) {
            val tooLarge = err.status == 413 || err.code == "response_too_large"
            if (!tooLarge) throw err
            if (limit <= 1) {
                val fallback =
                    withCancellableGatewayCall { cancel ->
                        gateway.fetchSession(runnerId, hubId, cancellation = cancel)
                    }
                return fallback to 1
            }
            limit = (limit / 4).coerceAtLeast(1)
        }
    }
}

/**
 * Consumes embedded incremental events from [detail] when aligned with
 * `window.cursor`, then continues paging via `/v3/remote/events` only when
 * `eventsHasMore` is true or embedded events are absent.
 *
 * Returns `true` if a paginated response reported `truncated = true`.
 */
internal suspend fun reconcileIncrementalEvents(
    gateway: AgentGateway,
    runnerId: String,
    hubId: String,
    detail: SessionDetail,
    window: EventWindow,
    initialLimit: Int = 1000,
    onProgress: suspend (List<RemoteEvent>) -> Unit = {},
): Boolean {
    var pageLimit = initialLimit.coerceIn(1, 1000)
    val embedded = detail.embeddedEvents
    val canUseEmbedded =
        embedded != null &&
            !detail.eventsTruncated &&
            (detail.eventsStartCursor == null || detail.eventsStartCursor == window.cursor)
    if (canUseEmbedded) {
        val before = window.cursor
        val appended = window.append(embedded!!)
        if (appended) {
            onProgress(window.snapshot())
        }
        if (!detail.eventsHasMore || !appended || window.cursor <= before) {
            return false
        }
    }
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
        if (page.truncated) return true
        if (!window.append(page.events) || window.cursor <= before) break
        onProgress(window.snapshot())
        if (page.events.size < usedLimit && !page.mayHaveMore && window.cursor >= detail.cursor) break
    }
    return false
}
