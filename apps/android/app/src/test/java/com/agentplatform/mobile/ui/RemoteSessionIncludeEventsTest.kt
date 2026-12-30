package com.agentplatform.mobile.ui

import com.agentplatform.mobile.data.AgentGateway
import com.agentplatform.mobile.data.AppConfig
import com.agentplatform.mobile.data.EventWindow
import com.agentplatform.mobile.data.ExecutionState
import com.agentplatform.mobile.data.RemoteBinding
import com.agentplatform.mobile.data.RemoteSessionRow
import java.net.InetAddress
import java.net.ServerSocket
import java.util.Collections
import java.util.concurrent.atomic.AtomicBoolean
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test

class RemoteSessionIncludeEventsTest {

    private data class StubReply(
        val status: Int = 200,
        val body: String,
    )

    private fun withStubGateway(
        handler: (path: String) -> StubReply,
        block: suspend (gateway: AgentGateway, paths: List<String>) -> Unit,
    ) {
        val paths = Collections.synchronizedList(mutableListOf<String>())
        ServerSocket(0, 8, InetAddress.getByName("127.0.0.1")).use { server ->
            val port = server.localPort
            val running = AtomicBoolean(true)
            val worker =
                Thread {
                    while (running.get()) {
                        val sock =
                            try {
                                server.accept()
                            } catch (_: Exception) {
                                break
                            }
                        sock.use { client ->
                            val reader = client.getInputStream().bufferedReader()
                            val requestLine = reader.readLine() ?: return@use
                            while (true) {
                                val line = reader.readLine() ?: break
                                if (line.isEmpty()) break
                            }
                            val path = requestLine.split(" ").getOrNull(1).orEmpty()
                            paths.add(path)
                            val reply = handler(path)
                            val bodyBytes = reply.body.toByteArray(Charsets.UTF_8)
                            val statusText = if (reply.status == 200) "OK" else "Error"
                            val header =
                                "HTTP/1.1 ${reply.status} $statusText\r\n" +
                                    "Content-Type: application/json; charset=utf-8\r\n" +
                                    "Content-Length: ${bodyBytes.size}\r\n" +
                                    "Connection: close\r\n\r\n"
                            client.getOutputStream().use { out ->
                                out.write(header.toByteArray(Charsets.UTF_8))
                                out.write(bodyBytes)
                                out.flush()
                            }
                        }
                    }
                }
            worker.isDaemon = true
            worker.start()
            try {
                val gw =
                    AgentGateway(
                        AppConfig(
                            gatewayBase = "http://127.0.0.1:$port",
                            accessToken = "tok-test",
                        ),
                    )
                runBlocking { block(gw, paths) }
            } finally {
                running.set(false)
                runCatching { server.close() }
                worker.join(2_000)
            }
        }
    }

    private fun eventJson(cursor: Long, text: String): String =
        """{"cursor":$cursor,"runner_id":"r1","payload":{"type":"event","event":{"hub_session_id":"h1","host_generation":"gen-1","kind":"item/completed","raw":{"params":{"item":{"id":"m-$cursor","type":"agentMessage","text":"$text"}}}}}}"""

    private fun bindingJson(): String =
        """{"hub_session_id":"h1","provider_session_id":"p1","workspace_path":"/work/demo","host_generation":"gen-1","control_connected":true,"execution_state":"idle","current_turn_id":null,"title":"Demo"}"""

    private fun sessionRow(): RemoteSessionRow =
        RemoteSessionRow(
            runnerId = "r1",
            online = true,
            binding =
                RemoteBinding(
                    hubSessionId = "h1",
                    providerSessionId = "p1",
                    workspacePath = "/work/demo",
                    hostGeneration = "gen-1",
                    controlConnected = true,
                    executionState = ExecutionState.IDLE,
                    currentTurnId = null,
                    title = "Demo",
                ),
        )

    @Test
    fun preloadSingleSession_consumesEmbeddedEventsInOneHttpRequest() {
        withStubGateway(
            handler = { path ->
                if (path.startsWith("/v3/remote/sessions/r1/h1")) {
                    StubReply(
                        body =
                            """{"binding":${bindingJson()},"cursor":12,"replay_epoch":"ep-1","resume":{"transcript":null,"approvals":null},"commands":[],"events":[${eventJson(10, "first")},${eventJson(12, "second")}],"events_start_cursor":0,"events_has_more":false,"events_truncated":false}""",
                    )
                } else {
                    StubReply(status = 500, body = """{"error":"unexpected_events_call"}""")
                }
            },
        ) { gw, paths ->
            val store = SessionPreloadStore()
            val ok =
                preloadSingleSession(
                    gateway = gw,
                    store = store,
                    session = sessionRow(),
                    hostGeneration = "gen-1",
                    candidate = null,
                    showToolActivity = true,
                    nowMs = 10_000L,
                )
            assertTrue(ok)
            assertEquals(1, paths.size)
            assertTrue(paths[0].contains("include_events=1"))
            val cached = store.get("r1/h1")
            assertNotNull(cached)
            assertEquals(12L, cached!!.windowCursor)
            assertEquals(2, cached.events.size)
        }
    }

    @Test
    fun seedResume_continuesPagingViaEventsWhenEventsHasMoreIsTrue() {
        withStubGateway(
            handler = { path ->
                when {
                    path.startsWith("/v3/remote/sessions/r1/h1") ->
                        StubReply(
                            body =
                                """{"binding":${bindingJson()},"cursor":20,"replay_epoch":"ep-1","resume":{"transcript":null,"approvals":null},"commands":[],"events":[${eventJson(10, "page-1")}],"events_start_cursor":0,"events_has_more":true,"events_truncated":false}""",
                        )
                    path.startsWith("/v3/remote/events?") ->
                        StubReply(
                            body = """{"events":[${eventJson(20, "page-2")}]}""",
                        )
                    else -> StubReply(status = 404, body = """{"error":"not_found"}""")
                }
            },
        ) { gw, paths ->
            val (detail, usedLimit) = fetchSessionAdaptive(gw, "r1", "h1", initialLimit = 1000)
            val window = EventWindow()
            seedResume(gw, "r1", "h1", detail, window, initialLimit = usedLimit)
            assertEquals(2, paths.size)
            assertTrue(paths[0].startsWith("/v3/remote/sessions/r1/h1?include_events=1"))
            assertTrue(paths[1].contains("after=10"))
            assertEquals(20L, window.cursor)
            assertEquals(2, window.snapshot().size)
        }
    }

    @Test
    fun fetchSessionAdaptive_reducesLimitOn413AndResponseTooLarge() {
        withStubGateway(
            handler = { path ->
                when {
                    path.contains("limit=1000") ->
                        StubReply(status = 413, body = """{"error":"payload_too_large"}""")
                    path.contains("limit=250") ->
                        StubReply(status = 500, body = """{"error":"response_too_large"}""")
                    path.contains("limit=62") ->
                        StubReply(
                            body =
                                """{"binding":${bindingJson()},"cursor":5,"replay_epoch":"ep-1","resume":{"transcript":null,"approvals":null},"commands":[],"events":[${eventJson(5, "ok")}],"events_start_cursor":0,"events_has_more":false,"events_truncated":false}""",
                        )
                    else -> StubReply(status = 400, body = """{"error":"unexpected"}""")
                }
            },
        ) { gw, paths ->
            val (detail, usedLimit) = fetchSessionAdaptive(gw, "r1", "h1", initialLimit = 1000)
            assertEquals(62, usedLimit)
            assertEquals(3, paths.size)
            assertEquals(1, detail.embeddedEvents?.size)
            assertFalse(detail.eventsHasMore)
        }
    }
}
