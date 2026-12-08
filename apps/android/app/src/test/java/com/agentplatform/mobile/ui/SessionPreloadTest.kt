package com.agentplatform.mobile.ui

import com.agentplatform.mobile.data.DiscoveryCandidate
import com.agentplatform.mobile.data.EventWindow
import com.agentplatform.mobile.data.ExecutionState
import com.agentplatform.mobile.data.HostDevice
import com.agentplatform.mobile.data.HostHello
import com.agentplatform.mobile.data.RemoteBinding
import com.agentplatform.mobile.data.RemoteEvent
import com.agentplatform.mobile.data.RemoteSessionRow
import com.agentplatform.mobile.data.SessionDetail
import com.agentplatform.mobile.data.Snapshot
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class SessionPreloadTest {
    private fun session(
        runnerId: String,
        hubId: String,
        providerSessionId: String,
        state: ExecutionState = ExecutionState.IDLE,
        online: Boolean = true,
        controlConnected: Boolean = true,
        turnId: String? = null,
    ) = RemoteSessionRow(
        runnerId = runnerId,
        online = online,
        binding =
            RemoteBinding(
                hubSessionId = hubId,
                providerSessionId = providerSessionId,
                workspacePath = "/work/demo",
                hostGeneration = "gen-1",
                controlConnected = controlConnected,
                executionState = state,
                currentTurnId = turnId,
                title = "Session $hubId",
            ),
    )

    private fun candidate(
        providerSessionId: String,
        lastActivityAtMs: Long?,
    ) = DiscoveryCandidate(
        providerSessionId = providerSessionId,
        workspacePath = "/work/demo",
        title = "Title $providerSessionId",
        provider = "codex",
        model = null,
        totalTokens = null,
        lastActivityAtMs = lastActivityAtMs,
        resumable = true,
    )

    private fun host(
        runnerId: String,
        candidates: List<DiscoveryCandidate>,
        revoked: Boolean = false,
        online: Boolean = true,
    ) = HostDevice(
        runnerId = runnerId,
        online = online,
        revoked = revoked,
        hello =
            HostHello(
                hostGeneration = "gen-1",
                deviceName = runnerId,
                provider = null,
                workspaces = emptyList(),
                candidates = candidates,
                pendingApprovals = 0,
                pendingQuestions = 0,
            ),
    )

    @Test
    fun selectRecentPreloadSessions_picksTop10ByRecencyAndExcludesRevoked() {
        val sessions = mutableListOf<RemoteSessionRow>()
        val candidates = mutableListOf<DiscoveryCandidate>()
        for (i in 1..15) {
            val hub = "hub-${i.toString().padStart(2, '0')}"
            val prov = "prov-$i"
            sessions += session("r1", hub, prov)
            candidates += candidate(prov, lastActivityAtMs = i * 1_000L)
        }
        // Add a revoked runner session with huge timestamp that must be excluded
        sessions += session("r-revoked", "hub-revoked", "prov-revoked")
        val snapshot =
            Snapshot(
                cursor = 100L,
                hosts =
                    listOf(
                        host("r1", candidates),
                        host("r-revoked", listOf(candidate("prov-revoked", 9_999_999L)), revoked = true),
                    ),
                sessions = sessions,
            )

        val picked = selectRecentPreloadSessions(snapshot, limit = SESSION_PRELOAD_LIMIT, nowMs = 50_000L)
        assertEquals(10, picked.size)
        assertEquals(
            (15 downTo 6).map { "hub-${it.toString().padStart(2, '0')}" },
            picked.map { it.binding.hubSessionId },
        )
    }

    @Test
    fun selectRecentPreloadSessions_boostsLiveRunningSessionOverStaleTimestamp() {
        val sessions = mutableListOf<RemoteSessionRow>()
        val candidates = mutableListOf<DiscoveryCandidate>()
        for (i in 1..12) {
            val hub = "hub-$i"
            val prov = "prov-$i"
            val state = if (i == 1) ExecutionState.RUNNING else ExecutionState.IDLE
            sessions += session("r1", hub, prov, state = state, online = true, controlConnected = true)
            candidates += candidate(prov, lastActivityAtMs = i * 1_000L)
        }
        val snapshot = Snapshot(cursor = 10L, hosts = listOf(host("r1", candidates)), sessions = sessions)

        val picked = selectRecentPreloadSessions(snapshot, limit = 10, nowMs = 99_000L)
        assertEquals(10, picked.size)
        assertEquals("hub-1", picked.first().binding.hubSessionId)
    }

    @Test
    fun eventWindowRestore_preservesCursorEpochAndDeduplicatesReplay() {
        val ev1 = RemoteEvent.parse(
            org.json.JSONObject(
                """{"cursor":10,"runner_id":"r1","payload":{"type":"event","event":{"hub_session_id":"h1","kind":"item/completed","raw":{"params":{"item":{"id":"u1","type":"userMessage","content":[{"type":"text","text":"hi"}]}}}}}}""",
            ),
        )!!
        val ev2 = RemoteEvent.parse(
            org.json.JSONObject(
                """{"cursor":15,"runner_id":"r1","payload":{"type":"event","event":{"hub_session_id":"h1","kind":"item/completed","raw":{"params":{"item":{"id":"a1","type":"agentMessage","text":"hello"}}}}}}""",
            ),
        )!!
        val window = EventWindow()
        window.restore(savedCursor = 20L, savedReplayEpoch = "ep-1", savedEvents = listOf(ev1, ev2))
        assertEquals(20L, window.cursor)
        assertEquals("ep-1", window.replayEpoch)
        assertEquals(2, window.size)
        assertFalse(window.append(listOf(ev1, ev2)))
        assertEquals(2, window.size)
    }

    @Test
    fun preloadStore_evictsLruProtectsActiveAndChecksFreshness() {
        val store = SessionPreloadStore(capacity = 2, ttlMs = 10_000L)
        fun entry(key: String, cursor: Long, fetchedAt: Long, state: ExecutionState = ExecutionState.IDLE) =
            PreloadedSessionEntry(
                sessionKey = key,
                runnerId = "r1",
                hubId = key.substringAfter('/'),
                detail = SessionDetail(null, cursor, null, null, emptyList(), null, "ep-1"),
                events = emptyList(),
                windowCursor = cursor,
                replayEpoch = "ep-1",
                lastDetailCursor = cursor,
                fingerprint = SessionPreloadFingerprint(state, null, "gen-1", true, 1_000L),
                precomputed = null,
                fetchedAtMs = fetchedAt,
            )

        store.setActiveSession("r1/a", seeded = true)
        store.put(entry("r1/a", 10L, 1_000L))
        store.put(entry("r1/b", 10L, 1_000L))
        store.put(entry("r1/c", 10L, 1_000L))

        // Active session r1/a must survive LRU eviction; r1/b is evicted instead.
        assertNotNull(store.get("r1/a"))
        assertNull(store.get("r1/b"))
        assertNotNull(store.get("r1/c"))

        // Background stale cursor must not overwrite fresher foreground cursor in same epoch.
        store.put(entry("r1/c", 50L, 2_000L), fromBackground = false)
        store.put(entry("r1/c", 20L, 3_000L), fromBackground = true)
        assertEquals(50L, store.get("r1/c")?.lastDetailCursor)

        // Freshness check respects TTL and fingerprint changes.
        val sameFp = SessionPreloadFingerprint(ExecutionState.IDLE, null, "gen-1", true, 1_000L)
        val changedFp = SessionPreloadFingerprint(ExecutionState.RUNNING, "t1", "gen-1", true, 1_000L)
        assertTrue(store.isFresh("r1/c", sameFp, nowMs = 5_000L))
        assertFalse(store.isFresh("r1/c", changedFp, nowMs = 5_000L))
        assertFalse(store.isFresh("r1/c", sameFp, nowMs = 20_000L))

        store.setActiveSession("r1/new", seeded = false)
        assertTrue(store.isForegroundBusy())
        store.setActiveSession("r1/new", seeded = true)
        assertFalse(store.isForegroundBusy())

        store.clear()
        assertEquals(0, store.size())
    }

    @Test
    fun computePrecomputedTranscript_buildsReadyRowsForFrameZeroRender() {
        val userEv = RemoteEvent.parse(
            org.json.JSONObject(
                """{"cursor":1,"runner_id":"r1","payload":{"type":"event","event":{"hub_session_id":"h1","kind":"item/completed","raw":{"params":{"item":{"id":"u1","type":"userMessage","content":[{"type":"text","text":"explain caching"}]}}}}}}""",
            ),
        )!!
        val assistantEv = RemoteEvent.parse(
            org.json.JSONObject(
                """{"cursor":2,"runner_id":"r1","payload":{"type":"event","event":{"hub_session_id":"h1","kind":"item/completed","raw":{"params":{"item":{"id":"a1","type":"agentMessage","text":"Preload the 10 most recent sessions."}}}}}}""",
            ),
        )!!

        val pre = computePrecomputedTranscript(
            events = listOf(userEv, assistantEv),
            commands = emptyList(),
            hubId = "h1",
            live = false,
            activeTurnId = null,
            hostGeneration = "gen-1",
            candidate = null,
            showToolActivity = true,
        )
        assertEquals(1, pre.userRowCount)
        assertEquals(0, pre.baseLastUserIdx)
        assertTrue(pre.baseAnsweredSincePrompt)
        assertTrue(pre.parsed.flattenedBase.rows.isNotEmpty())

        val hiddenTools = pre.adaptForToolActivity(false)
        assertFalse(hiddenTools.showToolActivity)
        assertEquals(pre.parsed.flattenedBase.rows.size, hiddenTools.parsed.flattenedBase.rows.size)
    }

    @Test
    fun preloadStore_unseededForegroundCancelsActiveBackgroundJobs() {
        val store = SessionPreloadStore()
        val job = kotlinx.coroutines.Job()
        val debounce = kotlinx.coroutines.Job()
        store.replaceDebounceJob(debounce)
        store.trackJob(job)
        assertTrue(job.isActive)
        assertTrue(debounce.isActive)

        store.setActiveSession("r1/h-open", seeded = false)
        assertTrue(store.isForegroundBusy())
        assertTrue(job.isCancelled)
        assertTrue(debounce.isCancelled)
    }
}
