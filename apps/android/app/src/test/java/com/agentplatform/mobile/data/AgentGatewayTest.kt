package com.agentplatform.mobile.data

import java.io.ByteArrayInputStream
import java.io.IOException
import java.net.InetAddress
import java.net.ServerSocket
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import kotlinx.coroutines.CancellationException
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Credential-parsing and error-text tests.
 *
 * Both are places where a mistake is invisible in a screenshot: a wrongly
 * parsed cookie just logs the user out on every launch, and a vague error
 * leaves them with nothing to do.
 */
class AgentGatewayTest {
    private val value43 = "A".repeat(43)

    @Test
    fun `gateway rejects public cleartext HTTP but allows HTTPS, localhost, Tailnet and LAN`() {
        assertThrows(IllegalArgumentException::class.java) {
            AgentGateway(AppConfig(gatewayBase = "http://gateway.example.com"))
        }
        AgentGateway(AppConfig(gatewayBase = "https://gateway.example.com"))
        AgentGateway(AppConfig(gatewayBase = "http://127.0.0.1:3101"))
        AgentGateway(AppConfig(gatewayBase = "http://[::1]:3101"))
        AgentGateway(AppConfig(gatewayBase = "http://100.64.10.20:3101"))
        AgentGateway(AppConfig(gatewayBase = "https://host.tailnet.ts.net:3443"))
        AgentGateway(AppConfig(gatewayBase = "http://192.168.1.50:3101"))
        AgentGateway(AppConfig(gatewayBase = "http://workstation.local:3101"))
    }

    @Test
    fun `gateway automatically fails over from unreachable primary to fallback endpoint`() {
        val deadPort = ServerSocket(0, 1, InetAddress.getByName("127.0.0.1")).use { it.localPort }
        ServerSocket(0, 1, InetAddress.getByName("127.0.0.1")).use { fallbackServer ->
            val fallbackPort = fallbackServer.localPort
            val worker =
                Thread {
                    fallbackServer.accept().use { sock ->
                        val reader = sock.getInputStream().bufferedReader()
                        while (true) {
                            val line = reader.readLine() ?: break
                            if (line.isEmpty()) break
                        }
                        val bodyBytes = """{"needs_setup":false}""".toByteArray()
                        val response =
                            "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: ${bodyBytes.size}\r\nConnection: close\r\n\r\n"
                                .toByteArray() + bodyBytes
                        sock.getOutputStream().use { out ->
                            out.write(response)
                            out.flush()
                        }
                    }
                }
            worker.isDaemon = true
            worker.start()

            val gw =
                AgentGateway(
                    AppConfig(
                        gatewayBase = "http://127.0.0.1:$deadPort",
                        fallbackGatewayBase = "http://127.0.0.1:$fallbackPort",
                        accessToken = "tok",
                    ),
                )
            assertEquals(false, gw.needsSetup())
            assertEquals("http://127.0.0.1:$fallbackPort", gw.activeGatewayBase)
            worker.join(3_000)
        }
    }

    @Test
    fun `togglePlugin parses single plugin response envelope`() {
        ServerSocket(0, 1, InetAddress.getByName("127.0.0.1")).use { server ->
            val port = server.localPort
            val worker =
                Thread {
                    server.accept().use { sock ->
                        val reader = sock.getInputStream().bufferedReader()
                        var contentLength = 0
                        while (true) {
                            val line = reader.readLine() ?: break
                            if (line.isEmpty()) break
                            if (line.startsWith("Content-Length:", ignoreCase = true)) {
                                contentLength = line.substringAfter(':').trim().toIntOrNull() ?: 0
                            }
                        }
                        if (contentLength > 0) {
                            val buf = CharArray(contentLength)
                            reader.read(buf, 0, contentLength)
                        }
                        val payload =
                            """{"plugin":{"id":"codex","name":"Codex","version":"1.0","description":"","category":"agent","enabled":false,"runtime_status":"disabled","error":null}}"""
                        val bodyBytes = payload.toByteArray()
                        val response =
                            "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: ${bodyBytes.size}\r\nConnection: close\r\n\r\n"
                                .toByteArray() + bodyBytes
                        sock.getOutputStream().use { out ->
                            out.write(response)
                            out.flush()
                        }
                    }
                }
            worker.isDaemon = true
            worker.start()

            val gw =
                AgentGateway(
                    AppConfig(
                        gatewayBase = "http://127.0.0.1:$port",
                        accessToken = "tok",
                    ),
                )
            val plugin = gw.togglePlugin("codex", false)
            worker.join(3_000)
            assertNotNull(plugin)
            assertEquals("codex", plugin?.id)
            assertEquals(false, plugin?.enabled)
        }
    }

    @Test
    fun `sse line parser enforces line and data caps while accepting valid remote frames`() {
        val parser = SseLineParser()
        assertNull(parser.feedLine("event: remote"))
        assertNull(parser.feedLine("id: 42"))
        assertNull(parser.feedLine("data: " + "x".repeat(SseLineParser.MAX_SSE_LINE_CHARS + 4 * 1024)))
        val lineOverflow = parser.feedLine("")
        assertNotNull(lineOverflow)
        assertEquals(true, lineOverflow?.overflowed)
        assertEquals(42L, lineOverflow?.cursor)
        assertNull(lineOverflow?.remoteEvent)

        assertNull(parser.feedLine("event: remote"))
        assertNull(parser.feedLine("id: 43"))
        repeat(9) {
            assertNull(parser.feedLine("data: " + "y".repeat(60 * 1024)))
        }
        val dataOverflow = parser.feedLine("")
        assertNotNull(dataOverflow)
        assertEquals(true, dataOverflow?.overflowed)
        assertEquals(43L, dataOverflow?.cursor)
        assertNull(dataOverflow?.remoteEvent)

        assertNull(parser.feedLine("event: remote"))
        assertNull(parser.feedLine("id: 44"))
        assertNull(parser.feedLine("""data: {"runner_id":"r-1"}"""))
        val valid = parser.feedLine("")
        assertNotNull(valid)
        assertEquals("remote", valid?.event)
        assertEquals(44L, valid?.cursor)
        assertEquals("r-1", valid?.runnerId)
        assertEquals(false, valid?.overflowed)

        // First-line overflow with no preceding event:/id: headers still emits overflowed frame
        assertNull(parser.feedLine("data: " + "x".repeat(SseLineParser.MAX_SSE_LINE_CHARS + 1)))
        val bareOverflow = parser.feedLine("")
        assertNotNull(bareOverflow)
        assertTrue(bareOverflow!!.overflowed)
        assertNull(bareOverflow.remoteEvent)

        // 300 KiB history/snapshot payload stays under cap without overflowing
        val bigText = "a".repeat(300 * 1024)
        val snapshotPayload =
            """{"cursor":99,"runner_id":"r1","payload":{"type":"event","event":{"hub_session_id":"h1","kind":"history/snapshot","raw":{"params":{"items":[{"type":"agentMessage","id":"m1","text":"$bigText"}]}}}}}"""
        assertNull(parser.feedLine("id: 99"))
        assertNull(parser.feedLine("event: remote"))
        assertNull(parser.feedLine("data: $snapshotPayload"))
        val largeValid = parser.feedLine("")
        assertNotNull(largeValid)
        assertFalse(largeValid!!.overflowed)
        assertEquals(99L, largeValid.cursor)
        assertEquals("r1", largeValid.runnerId)
    }

    // ------------------------------------------------------------ session cookie

    @Test
    fun `both cookie names are accepted`() {
        assertEquals(
            "agent_pulse_session=$value43",
            AgentGateway.sessionCookiePair("agent_pulse_session=$value43; Path=/; HttpOnly"),
        )
        assertEquals(
            "__Host-agent_pulse_session=$value43",
            AgentGateway.sessionCookiePair("__Host-agent_pulse_session=$value43; Secure; Path=/"),
        )
    }

    @Test
    fun `cookie attributes after the first semicolon are dropped`() {
        // Only name=value is replayed; sending the attributes back would be a
        // malformed Cookie header.
        assertEquals(
            "__Host-agent_pulse_session=$value43",
            AgentGateway.sessionCookiePair(
                "__Host-agent_pulse_session=$value43; Max-Age=2592000; Secure; HttpOnly; SameSite=Lax",
            ),
        )
    }

    @Test
    fun `an unrelated cookie is refused`() {
        assertNull(AgentGateway.sessionCookiePair("theme=dark; Path=/"))
        assertNull(AgentGateway.sessionCookiePair("agent_pulse_session_old=$value43; Path=/"))
    }

    @Test
    fun `a malformed value is refused rather than stored`() {
        // A short, padded, or attribute-laden value is not a session token; it
        // would produce an unauthorised request on every later call.
        assertNull(AgentGateway.sessionCookiePair("agent_pulse_session=short; Path=/"))
        assertNull(AgentGateway.sessionCookiePair("agent_pulse_session=${"A".repeat(44)}; Path=/"))
        assertNull(AgentGateway.sessionCookiePair("agent_pulse_session=${"A".repeat(42)}=; Path=/"))
        assertNull(AgentGateway.sessionCookiePair("agent_pulse_session=; Path=/"))
        assertNull(AgentGateway.sessionCookiePair("agent_pulse_session"))
    }

    @Test
    fun `a missing header is not a cookie`() {
        assertNull(AgentGateway.sessionCookiePair(null))
    }

    @Test
    fun `base64url characters are accepted`() {
        val urlSafe = "-_".repeat(10) + "abc" + "Z".repeat(20)
        assertEquals(
            "agent_pulse_session=$urlSafe",
            AgentGateway.sessionCookiePair("agent_pulse_session=$urlSafe; Path=/"),
        )
    }

    // ------------------------------------------------------------- error text

    @Test
    fun `every contract error code has an actionable sentence`() {
        // The interesting ones are states the user can change; none of them may
        // fall through to a bare status number.
        val codes =
            listOf(
                "authentication_required",
                "runner_offline",
                "session_control_lost",
                "host_generation_mismatch",
                "session_not_found",
                "approval_not_pending",
                "runner_backpressure",
                "device_not_found",
                "invalid_cursor",
                "stream_limit",
                "email_verification_required",
                "invalid_credentials",
                "login_rate_limited",
                "forbidden",
                "workspace_permission_denied",
                "plugin_permission_denied",
                "command_id_conflict",
                "body_too_large",
                "payload_too_large",
                "host_generation_required",
                "runner_not_ready",
                "provider_rejected",
                "plugin_not_found",
                "plugin_busy",
                "plugin_action_timeout",
                "plugin_sha256_mismatch",
                "antigravity_not_available",
                "antigravity_session_not_found",
                "control_response_failed",
                "pending_request_not_found",
                "invalid_daemon_request_id",
            )
        for (code in codes) {
            val message = describeGatewayError(GatewayException(400, code))
            assertEquals("missing text for $code", true, message.isNotBlank())
            assertEquals("bare code leaked for $code", false, message.contains(code))
        }
        assertTrue(describeGatewayError(GatewayException(409, "control_response_failed")).contains("桌面端未接受"))
        assertTrue(describeGatewayError(GatewayException(409, "pending_request_not_found")).contains("已失效"))
        assertTrue(describeGatewayError(GatewayException(400, "invalid_daemon_request_id")).contains("已失效"))
    }

    @Test
    fun `an unknown 5xx reads as a temporary outage, an unknown 4xx still names the code`() {
        assertEquals(
            "Gateway 暂时不可用，请稍后重试。",
            describeGatewayError(GatewayException(503, "something_new")),
        )
        assertEquals(
            "Gateway 返回错误（422 something_new）。",
            describeGatewayError(GatewayException(422, "something_new")),
        )
    }

    @Test
    fun `a network failure is described as connectivity, not as a bug`() {
        assertEquals(
            "无法连接 Gateway，请检查地址与网络。",
            describeGatewayError(IOException("connection reset")),
        )
    }

    @Test
    fun `sse line parser decodes remote frames and ignores heartbeats`() {
        val parser = SseLineParser()
        assertNull(parser.feedLine(": heartbeat"))
        assertNull(parser.feedLine(""))
        assertNull(parser.feedLine("id: 42"))
        assertNull(parser.feedLine("event: remote"))
        assertNull(parser.feedLine("""data: {"cursor":42,"runner_id":"runner-x","payload":{}}"""))

        val frame = parser.feedLine("")
        assertEquals(SseFrame(event = "remote", cursor = 42L, runnerId = "runner-x"), frame)
    }

    @Test
    fun `sse line parser decodes full remote event payloads above 4 KiB for zero-poll streaming`() {
        val parser = SseLineParser()
        val bigDelta = "a".repeat(6_000)
        assertNull(parser.feedLine("id: 77"))
        assertNull(parser.feedLine("event: remote"))
        assertNull(
            parser.feedLine(
                """data: {"cursor":77,"runner_id":"runner-fast","payload":{"type":"event","event":{"hub_session_id":"hub-1","kind":"item/agentMessage/delta","raw":{"params":{"delta":"$bigDelta"}}}}}""",
            ),
        )
        val frame = parser.feedLine("")
        assertNotNull(frame)
        assertEquals(77L, frame?.cursor)
        assertEquals("runner-fast", frame?.runnerId)
        assertNotNull(frame?.remoteEvent)
        assertEquals("event", frame?.remoteEvent?.payloadType)
        assertEquals("item/agentMessage/delta", frame?.remoteEvent?.eventKind)
        assertEquals(
            bigDelta,
            frame?.remoteEvent?.event?.optJSONObject("raw")?.optJSONObject("params")?.optString("delta"),
        )
    }

    @Test
    fun `a heartbeat comment is the first line a healthy stream sends`() {
        // `streamEvents` only reports the stream as live once a line arrives,
        // so the Gateway's 10s heartbeat has to come through the parser as a
        // no-op the caller can see. If the parser swallowed it silently the
        // first line would look like a stall, and a healthy socket would be
        // torn down and retried every heartbeat interval.
        val parser = SseLineParser()
        assertNull(parser.feedLine(": heartbeat"))
        assertNull(parser.feedLine("retry: 1000"))
        assertNull(parser.feedLine(""))
    }

    @Test
    fun `sse line parser surfaces server cursor comments without dropping frames`() {
        val parser = SseLineParser()
        val frame = parser.feedLine(": cursor 128")
        assertNotNull(frame)
        assertEquals("cursor", frame?.event)
        assertEquals(128L, frame?.cursor)
        assertNull(parser.feedLine(": cursor not-a-number"))
        assertNull(parser.feedLine(": cursor 0"))
    }

    @Test
    fun `listRemoteDirs allows double-dot query value while still guarding path traversal`() {
        ServerSocket(0, 1, InetAddress.getByName("127.0.0.1")).use { server ->
            val port = server.localPort
            var receivedPath = ""
            val worker =
                Thread {
                    server.accept().use { sock ->
                        val reader = sock.getInputStream().bufferedReader()
                        receivedPath = reader.readLine().orEmpty()
                        while (true) {
                            val line = reader.readLine() ?: break
                            if (line.isEmpty()) break
                        }
                        val payload = """{"ok":true,"current_path":"C:/work/foo..bar","display_path":"C:/work/foo..bar","entries":[]}"""
                        val bodyBytes = payload.toByteArray()
                        val response =
                            "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: ${bodyBytes.size}\r\nConnection: close\r\n\r\n"
                                .toByteArray() + bodyBytes
                        sock.getOutputStream().use { out ->
                            out.write(response)
                            out.flush()
                        }
                    }
                }
            worker.isDaemon = true
            worker.start()

            val gw = AgentGateway(AppConfig(gatewayBase = "http://127.0.0.1:$port", accessToken = "tok"))
            val listing = gw.listRemoteDirs("runner-1", path = "C:/work/foo..bar", prefix = "..")
            worker.join(3_000)
            assertTrue(listing.ok)
            assertEquals("C:/work/foo..bar", listing.currentPath)
            assertTrue(receivedPath.contains("/v3/remote/runners/runner-1/fs/dirs?"))
        }
    }

    @Test
    fun `filterCompatibleGatewayBases skips http fallback when secure cookie is sole credential`() {
        val cookieOnly =
            AppConfig(
                gatewayBase = "https://platform.example.com",
                fallbackGatewayBase = "http://100.64.0.5:3101",
                sessionCookie = "${AgentGateway.SECURE_COOKIE}=${"a".repeat(43)}",
            ).normalized()
        assertEquals(listOf("https://platform.example.com"), filterCompatibleGatewayBases(cookieOnly))

        val httpsFallback =
            cookieOnly.copy(fallbackGatewayBase = "https://backup.example.com").normalized()
        assertEquals(
            listOf("https://platform.example.com", "https://backup.example.com"),
            filterCompatibleGatewayBases(httpsFallback),
        )

        val withBearer = cookieOnly.copy(accessToken = "tok-123").normalized()
        assertEquals(
            listOf("https://platform.example.com", "http://100.64.0.5:3101"),
            filterCompatibleGatewayBases(withBearer),
        )
    }

    @Test
    fun `transient 503 on GET retries once on fresh socket and succeeds`() {
        ServerSocket(0, 2, InetAddress.getByName("127.0.0.1")).use { server ->
            val port = server.localPort
            var calls = 0
            val worker =
                Thread {
                    repeat(2) { idx ->
                        server.accept().use { sock ->
                            calls += 1
                            val reader = sock.getInputStream().bufferedReader()
                            while (true) {
                                val line = reader.readLine() ?: break
                                if (line.isEmpty()) break
                            }
                            val response =
                                if (idx == 0) {
                                    val body = """{"error":"gateway_unreachable"}""".toByteArray()
                                    "HTTP/1.1 503 Service Unavailable\r\nContent-Type: application/json\r\nContent-Length: ${body.size}\r\nConnection: close\r\n\r\n"
                                        .toByteArray() + body
                                } else {
                                    val body = """{"runners":[],"sessions":[]}""".toByteArray()
                                    "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: ${body.size}\r\nConnection: close\r\n\r\n"
                                        .toByteArray() + body
                                }
                            sock.getOutputStream().use { out ->
                                out.write(response)
                                out.flush()
                            }
                        }
                    }
                }
            worker.isDaemon = true
            worker.start()

            val gw = AgentGateway(AppConfig(gatewayBase = "http://127.0.0.1:$port", accessToken = "tok"))
            val snap = gw.fetchSnapshot()
            worker.join(4_000)
            assertEquals(2, calls)
            assertEquals(0, snap.hosts.size)
        }
    }

    @Test
    fun `probeGatewayHealth measures reachability and bounds large health bodies`() {
        ServerSocket(0, 2, InetAddress.getByName("127.0.0.1")).use { server ->
            val port = server.localPort
            val worker =
                Thread {
                    repeat(2) {
                        server.accept().use { sock ->
                            val reader = sock.getInputStream().bufferedReader()
                            val requestLine = reader.readLine().orEmpty()
                            while (true) {
                                val line = reader.readLine() ?: break
                                if (line.isEmpty()) break
                            }
                            val body =
                                if (requestLine.contains("/health")) {
                                    "x".repeat(32 * 1024).toByteArray()
                                } else {
                                    """{"user":{"user_id":"u1","email":"t@example.com","display_name":"Tanner"}}""".toByteArray()
                                }
                            val response =
                                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: ${body.size}\r\nConnection: close\r\n\r\n"
                                    .toByteArray() + body
                            sock.getOutputStream().use { out ->
                                out.write(response)
                                out.flush()
                            }
                        }
                    }
                }
            worker.isDaemon = true
            worker.start()

            val cfg = AppConfig(gatewayBase = "http://127.0.0.1:$port", accessToken = "tok")
            val probe = probeGatewayHealth(cfg, Snapshot.Empty)
            worker.join(4_000)
            assertEquals(1, probe.endpoints.size)
            assertEquals(EndpointProbeState.REACHABLE, probe.endpoints[0].state)
            assertTrue((probe.endpoints[0].latencyMs ?: 0L) >= 1L)
            assertTrue(probe.authOk)
        }
    }

    @Test
    fun `semantic runner 503 and 504 gateway errors do not trigger client retries`() {
        val cases = listOf(
            503 to "runner_offline",
            504 to "insights_action_timeout",
        )
        for ((status, code) in cases) {
            ServerSocket(0, 2, InetAddress.getByName("127.0.0.1")).use { server ->
                val port = server.localPort
                var calls = 0
                val worker =
                    Thread {
                        server.accept().use { sock ->
                            calls += 1
                            val reader = sock.getInputStream().bufferedReader()
                            while (true) {
                                val line = reader.readLine() ?: break
                                if (line.isEmpty()) break
                            }
                            val body = "{\"error\":\"$code\"}".toByteArray()
                            val response =
                                "HTTP/1.1 $status Error\r\nContent-Type: application/json\r\nContent-Length: ${body.size}\r\nConnection: close\r\n\r\n"
                                    .toByteArray() + body
                            sock.getOutputStream().use { out ->
                                out.write(response)
                                out.flush()
                            }
                        }
                    }
                worker.isDaemon = true
                worker.start()

                val gw = AgentGateway(AppConfig(gatewayBase = "http://127.0.0.1:$port", accessToken = "tok"))
                val thrown = assertThrows(GatewayException::class.java) {
                    gw.fetchRunnerUsage("dev_runner_1", UsagePeriod.DAYS_7)
                }
                worker.join(3_000)
                assertEquals(1, calls)
                assertEquals(status, thrown.status)
                assertEquals(code, thrown.code)
            }
        }
    }

    @Test
    fun `sse line parser decodes presence and plugins events with runner id and no remote event`() {
        val parser = SseLineParser()
        assertNull(parser.feedLine("event: presence"))
        assertNull(parser.feedLine("data: {\"runner\":\"dev_abc\",\"online\":true}"))
        val presence = parser.feedLine("")
        assertNotNull(presence)
        assertEquals("presence", presence?.event)
        assertEquals(0L, presence?.cursor)
        assertEquals("dev_abc", presence?.runnerId)
        assertNull(presence?.remoteEvent)

        assertNull(parser.feedLine("event: plugins"))
        assertNull(parser.feedLine("data: {\"runner\":\"dev_xyz\"}"))
        val plugins = parser.feedLine("")
        assertNotNull(plugins)
        assertEquals("plugins", plugins?.event)
        assertEquals("dev_xyz", plugins?.runnerId)
        assertNull(plugins?.remoteEvent)
    }

    @Test
    fun `submitCommand fails fast on blank hostGeneration and readCappedBytes enforces response cap`() {
        val gw = AgentGateway(AppConfig("http://127.0.0.1:1", accessToken = "tok"))
        val errNull =
            assertThrows(GatewayException::class.java) {
                gw.submitCommand("r1", "h1", null, "cmd-1", JSONObject().put("action", "interrupt"))
            }
        assertEquals(400, errNull.status)
        assertEquals("host_generation_required", errNull.code)

        val errBlank =
            assertThrows(GatewayException::class.java) {
                gw.submitCommand("r1", "h1", "   ", "cmd-2", JSONObject().put("action", "interrupt"))
            }
        assertEquals("host_generation_required", errBlank.code)

        val payload = ByteArray(1024) { 'a'.code.toByte() }
        val tooLarge =
            assertThrows(GatewayException::class.java) {
                readCappedBytes(ByteArrayInputStream(payload), maxBytes = 256)
            }
        assertEquals(413, tooLarge.status)
        assertEquals("response_too_large", tooLarge.code)
        assertTrue(describeGatewayError(tooLarge).contains("单页数据过大"))
    }

    @Test
    fun `GatewayEndpointSelector adopts proven fallback base`() {
        val selector =
            GatewayEndpointSelector(
                bases = listOf("https://tailnet.ts.net:3443", "https://platform.example.com"),
                primaryReprobeMs = 60_000L,
                clockMs = { 10_000L },
            )
        assertEquals("https://tailnet.ts.net:3443", selector.activeBase)
        selector.adoptActiveBase("https://platform.example.com")
        assertEquals("https://platform.example.com", selector.activeBase)
        assertEquals(listOf(1, 0), selector.orderedIndices())
    }

    @Test
    fun `fetchEventsPage honors truncated flag, login parses lowercase set-cookie, and logout sends JSON body`() {
        val cookieValue = "B".repeat(43)
        var logoutContentType = ""
        var logoutBody = ""
        ServerSocket(0, 3, InetAddress.getByName("127.0.0.1")).use { server ->
            val port = server.localPort
            val worker =
                Thread {
                    repeat(3) {
                        server.accept().use { sock ->
                            val reader = sock.getInputStream().bufferedReader()
                            val reqLine = reader.readLine().orEmpty()
                            var contentType = ""
                            var contentLength = 0
                            while (true) {
                                val line = reader.readLine() ?: break
                                if (line.isEmpty()) break
                                if (line.startsWith("Content-Type:", ignoreCase = true)) {
                                    contentType = line.substringAfter(':').trim()
                                }
                                if (line.startsWith("Content-Length:", ignoreCase = true)) {
                                    contentLength = line.substringAfter(':').trim().toIntOrNull() ?: 0
                                }
                            }
                            var bodyText = ""
                            if (contentLength > 0) {
                                val chars = CharArray(contentLength)
                                var read = 0
                                while (read < contentLength) {
                                    val n = reader.read(chars, read, contentLength - read)
                                    if (n < 0) break
                                    read += n
                                }
                                bodyText = String(chars, 0, read)
                            }
                            val resp =
                                when {
                                    reqLine.startsWith("GET /v3/remote/events") -> {
                                        val body = """{"events":[],"truncated":true}"""
                                        "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: ${body.toByteArray().size}\r\nConnection: close\r\n\r\n$body"
                                    }
                                    reqLine.contains("/logout") -> {
                                        logoutContentType = contentType
                                        logoutBody = bodyText
                                        "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}"
                                    }
                                    else -> {
                                        val body = """{"user":{"user_id":"u1","email":"t@example.com"}}"""
                                        "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nset-cookie: agent_pulse_session=$cookieValue; Path=/; HttpOnly\r\nContent-Length: ${body.toByteArray().size}\r\nConnection: close\r\n\r\n$body"
                                    }
                                }
                            sock.getOutputStream().use { out ->
                                out.write(resp.toByteArray())
                                out.flush()
                            }
                        }
                    }
                }
            worker.isDaemon = true
            worker.start()

            val gw = AgentGateway(AppConfig("http://127.0.0.1:$port", accessToken = "tok"))
            val page = gw.fetchEventsPage("r1", "h1", after = 50L)
            assertTrue(page.events.isEmpty())
            assertTrue(page.truncated)

            val login = gw.login("t@example.com", "secret")
            assertEquals("agent_pulse_session=$cookieValue", login.sessionCookie)
            assertEquals("u1", login.account.userId)

            val cookieGw = AgentGateway(AppConfig("http://127.0.0.1:$port", sessionCookie = "agent_pulse_session=$cookieValue"))
            cookieGw.logout()
            worker.join(3_000)
            assertTrue("expected json content type, got: $logoutContentType", logoutContentType.startsWith("application/json"))
            assertEquals("{}", logoutBody)
        }
    }

    @Test
    fun `requestCancellation aborts stalled account probe without zombie retry`() {
        ServerSocket(0, 1, InetAddress.getByName("127.0.0.1")).use { server ->
            val port = server.localPort
            val requestCount = AtomicInteger(0)
            val accepted = CountDownLatch(1)
            val worker =
                Thread {
                    runCatching {
                        server.soTimeout = 3_000
                        server.accept().use {
                            requestCount.incrementAndGet()
                            accepted.countDown()
                            Thread.sleep(2_500)
                        }
                    }
                }
            worker.isDaemon = true
            worker.start()

            val gw = AgentGateway(AppConfig("http://127.0.0.1:$port", accessToken = "tok"))
            val cancellation = RequestCancellation()
            var cancelled = false
            val caller =
                Thread {
                    try {
                        gw.account(
                            connectTimeoutMs = 5_000,
                            readTimeoutMs = 5_000,
                            firstAttemptReadTimeoutMs = 5_000,
                            cancellation = cancellation,
                        )
                    } catch (_: CancellationException) {
                        cancelled = true
                    } catch (_: Throwable) {
                        cancelled = cancellation.isCancelled
                    }
                }
            caller.start()
            assertTrue(accepted.await(2, TimeUnit.SECONDS))
            val cancelAt = System.nanoTime()
            cancellation.cancelAsync()
            caller.join(2_000)
            val elapsedMs = (System.nanoTime() - cancelAt) / 1_000_000L
            assertTrue("expected prompt cancel, elapsed=${elapsedMs}ms", elapsedMs < 1_500L)
            assertTrue(cancelled)
            assertEquals(1, requestCount.get())
            worker.join(3_000)
        }
    }

    // --------------------------------------------------------- plugin actions

    private fun withPluginActionServer(
        responses: List<Pair<Int, String>>,
        block: (AgentGateway, List<Pair<String, String>>) -> Unit,
    ) {
        val captured = mutableListOf<Pair<String, String>>()
        ServerSocket(0, responses.size.coerceAtLeast(1), InetAddress.getByName("127.0.0.1")).use { server ->
            val port = server.localPort
            val worker =
                Thread {
                    for ((status, bodyText) in responses) {
                        server.accept().use { sock ->
                            val reader = sock.getInputStream().bufferedReader()
                            val reqLine = reader.readLine().orEmpty()
                            var contentLength = 0
                            while (true) {
                                val line = reader.readLine() ?: break
                                if (line.isEmpty()) break
                                if (line.startsWith("Content-Length:", ignoreCase = true)) {
                                    contentLength = line.substringAfter(':').trim().toIntOrNull() ?: 0
                                }
                            }
                            var reqBody = ""
                            if (contentLength > 0) {
                                val chars = CharArray(contentLength)
                                var read = 0
                                while (read < contentLength) {
                                    val n = reader.read(chars, read, contentLength - read)
                                    if (n < 0) break
                                    read += n
                                }
                                reqBody = String(chars, 0, read)
                            }
                            synchronized(captured) {
                                captured += reqLine to reqBody
                            }
                            val bodyBytes = bodyText.toByteArray()
                            val reason = if (status == 200) "OK" else "Error"
                            val resp =
                                "HTTP/1.1 $status $reason\r\nContent-Type: application/json\r\nContent-Length: ${bodyBytes.size}\r\nConnection: close\r\n\r\n"
                                    .toByteArray() + bodyBytes
                            sock.getOutputStream().use { out ->
                                out.write(resp)
                                out.flush()
                            }
                        }
                    }
                }
            worker.isDaemon = true
            worker.start()

            val gw = AgentGateway(AppConfig(gatewayBase = "http://127.0.0.1:$port", accessToken = "tok"))
            block(gw, captured)
            worker.join(3_000)
        }
    }

    @Test
    fun `performPluginAction verifies enable, disable, install, and uninstall receipts`() {
        val responses =
            listOf(
                200 to """{"ok":true,"plugins":[{"id":"gemini","name":"Gemini","version":"1.2.0","description":"ACP","category":"acp","installed":true,"enabled":true,"available":true,"runtime_status":"ready"}]}""",
                200 to """{"ok":true,"plugins":[{"id":"gemini","name":"Gemini","version":"1.2.0","description":"ACP","category":"acp","installed":true,"enabled":false,"available":true,"runtime_status":"disabled"}]}""",
                200 to """{"ok":true,"plugins":[{"id":"grok","name":"Grok","version":"1.0.0","description":"ACP","category":"acp","installed":true,"enabled":true,"available":true,"runtime_status":"ready"}]}""",
                200 to """{"ok":true,"plugins":[{"id":"grok","name":"Grok","version":"1.0.0","description":"ACP","category":"acp","installed":false,"enabled":false,"available":false,"runtime_status":"not_installed"}]}""",
            )
        withPluginActionServer(responses) { gw, captured ->
            val enabledList = gw.performPluginAction("dev_1", "toggle", pluginId = "gemini", enabled = true)
            assertEquals(1, enabledList.size)
            assertTrue(enabledList[0].enabled)

            val disabledList = gw.performPluginAction("dev_1", "toggle", pluginId = "gemini", enabled = false)
            assertEquals(1, disabledList.size)
            assertFalse(disabledList[0].enabled)

            val installedList = gw.performPluginAction("dev_1", "install", pluginId = "grok")
            assertEquals(1, installedList.size)
            assertTrue(installedList[0].installed)

            val uninstalledList = gw.performPluginAction("dev_1", "uninstall", pluginId = "grok")
            assertEquals(1, uninstalledList.size)
            assertFalse(uninstalledList[0].installed)

            assertEquals(4, captured.size)
            assertTrue(captured[0].first.startsWith("POST /v3/remote/runners/dev_1/plugins/action "))
            val enableBody = JSONObject(captured[0].second)
            assertEquals("toggle", enableBody.getString("action"))
            assertEquals("gemini", enableBody.getString("plugin_id"))
            assertEquals(true, enableBody.getBoolean("enabled"))

            val disableBody = JSONObject(captured[1].second)
            assertEquals("toggle", disableBody.getString("action"))
            assertEquals(false, disableBody.getBoolean("enabled"))

            val installBody = JSONObject(captured[2].second)
            assertEquals("install", installBody.getString("action"))
            assertEquals("grok", installBody.getString("plugin_id"))

            val uninstallBody = JSONObject(captured[3].second)
            assertEquals("uninstall", uninstallBody.getString("action"))
            assertEquals("grok", uninstallBody.getString("plugin_id"))
        }
    }

    @Test
    fun `performPluginAction rejects ok false and missing plugins array with GatewayException`() {
        val responses =
            listOf(
                200 to """{"ok":false,"error":"plugin_busy"}""",
                200 to """{"ok":false}""",
                200 to """{"ok":true}""",
            )
        withPluginActionServer(responses) { gw, _ ->
            val busy = assertThrows(GatewayException::class.java) {
                gw.performPluginAction("dev_1", "install", pluginId = "gemini")
            }
            assertEquals(500, busy.status)
            assertEquals("plugin_busy", busy.code)

            val genericFalse = assertThrows(GatewayException::class.java) {
                gw.performPluginAction("dev_1", "install", pluginId = "gemini")
            }
            assertEquals(500, genericFalse.status)
            assertEquals("remote_request_failed", genericFalse.code)

            val missingPlugins = assertThrows(GatewayException::class.java) {
                gw.performPluginAction("dev_1", "refresh_catalog")
            }
            assertEquals(500, missingPlugins.status)
            assertEquals("invalid_response", missingPlugins.code)
        }
    }

    @Test
    fun `performPluginAction surfaces HTTP 403 plugin_permission_denied and HTTP 503 runner_offline`() {
        val responses =
            listOf(
                403 to """{"error":"plugin_permission_denied"}""",
                503 to """{"error":"runner_offline"}""",
            )
        withPluginActionServer(responses) { gw, captured ->
            val forbidden = assertThrows(GatewayException::class.java) {
                gw.performPluginAction("dev_1", "uninstall", pluginId = "gemini")
            }
            assertEquals(403, forbidden.status)
            assertEquals("plugin_permission_denied", forbidden.code)
            assertEquals("当前账号没有执行该操作的权限。", describeGatewayError(forbidden))

            val offline = assertThrows(GatewayException::class.java) {
                gw.performPluginAction("dev_1", "install", pluginId = "gemini")
            }
            assertEquals(503, offline.status)
            assertEquals("runner_offline", offline.code)
            assertEquals("电脑 Runner 离线，恢复连线后可继续。", describeGatewayError(offline))
            assertEquals(2, captured.size)
        }
    }

    @Test
    fun `describeGatewayError maps plugin_busy, timeout, offline, and sha256 mismatch`() {
        assertEquals(
            "当前电脑正在执行另一项插件操作，请稍后重试。",
            describeGatewayError(GatewayException(409, "plugin_busy")),
        )
        assertEquals(
            "插件操作等待 Runner 响应超时。",
            describeGatewayError(GatewayException(504, "plugin_action_timeout")),
        )
        assertEquals(
            "电脑 Runner 离线，恢复连线后可继续。",
            describeGatewayError(GatewayException(503, "runner_offline")),
        )
        assertEquals(
            "插件文件校验失败，已中止安装。",
            describeGatewayError(GatewayException(422, "plugin_sha256_mismatch")),
        )
    }
}
