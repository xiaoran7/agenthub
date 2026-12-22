package com.agentplatform.mobile.data

import java.io.IOException
import java.io.StringReader
import java.net.InetAddress
import java.net.ServerSocket
import java.util.Collections
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicLong
import java.util.concurrent.atomic.AtomicReference
import kotlin.concurrent.thread
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.filterIsInstance
import kotlinx.coroutines.flow.take
import kotlinx.coroutines.flow.toList
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import kotlinx.coroutines.withTimeoutOrNull
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class GatewayStreamHubTest {

    @Test
    fun `GatewayStreamHub shares single underlying stream across foreground and background subscribers and closes on zero refs`() =
        runBlocking {
            withTimeout(10_000) {
                val openCount = AtomicInteger(0)
                val closedLatch = CountDownLatch(1)
                val releaseStream = CountDownLatch(1)
                val sub1Frames = CompletableDeferred<SseFrame>()
                val sub2Frames = CompletableDeferred<SseFrame>()

                val hub =
                    GatewayStreamHubRegistry(
                        ioDispatcher = Dispatchers.Default,
                        backoffMs = { 20L },
                        opener = { _, after, onConnected, onFrame, onOpen, shouldContinue ->
                            openCount.incrementAndGet()
                            onOpen?.invoke {
                                closedLatch.countDown()
                                releaseStream.countDown()
                            }
                            onConnected(true)
                            onFrame(SseFrame(event = "cursor", cursor = if (after == 0L) 25L else after, runnerId = null))
                            while (shouldContinue() && !releaseStream.await(15, TimeUnit.MILLISECONDS)) {
                                if (!sub1Frames.isCompleted || !sub2Frames.isCompleted) {
                                    onFrame(SseFrame(event = "remote", cursor = 26L, runnerId = "r1"))
                                }
                            }
                        },
                    )

                val cfg = AppConfig(gatewayBase = "http://127.0.0.1:8787", developmentUserId = "u1")

                val job1 =
                    launch(Dispatchers.Default) {
                        hub.subscribe(cfg).collect { sig ->
                            if (sig is GatewayStreamSignal.Frame && !sub1Frames.isCompleted) {
                                sub1Frames.complete(sig.frame)
                            }
                        }
                    }
                val job2 =
                    launch(Dispatchers.Default) {
                        hub.subscribe(cfg).collect { sig ->
                            if (sig is GatewayStreamSignal.Frame && !sub2Frames.isCompleted) {
                                sub2Frames.complete(sig.frame)
                            }
                        }
                    }

                assertEquals(26L, sub1Frames.await().cursor)
                assertEquals(26L, sub2Frames.await().cursor)
                assertEquals(1, openCount.get())
                assertEquals(1, hub.activeEntryCount())

                // Cancelling foreground subscriber keeps stream open for background subscriber
                job2.cancel()
                job2.join()
                assertEquals(1, hub.activeEntryCount())
                assertEquals(1L, closedLatch.count)

                // Cancelling last subscriber closes underlying stream and removes hub entry
                job1.cancel()
                job1.join()
                assertEquals(0, hub.activeEntryCount())
                assertTrue(closedLatch.await(3, TimeUnit.SECONDS))
            }
        }

    @Test
    fun `GatewayStreamHub delivers the end of a burst before reconnecting beyond it`() =
        runBlocking {
            val lastCursor = 512L
            val firstDelivered = CountDownLatch(1)
            val lastDelivered = CompletableDeferred<Long>()
            val resumedAfter = CompletableDeferred<Long>()
            val received = mutableListOf<Long>()
            val opens = AtomicInteger()
            val hub =
                GatewayStreamHubRegistry(
                    backoffMs = { 10L },
                    opener = { _, after, onConnected, onFrame, _, _ ->
                        if (opens.incrementAndGet() == 1) {
                            onConnected(true)
                            onFrame(SseFrame(event = "remote", cursor = 1L, runnerId = "r1"))
                            check(firstDelivered.await(3, TimeUnit.SECONDS))
                            for (cursor in 2L..lastCursor) {
                                onFrame(SseFrame(event = "remote", cursor = cursor, runnerId = "r1"))
                            }
                        } else {
                            resumedAfter.complete(after)
                        }
                        onConnected(false)
                    },
                )

            val config = AppConfig(gatewayBase = "http://127.0.0.1:8787", developmentUserId = "u1")
            val subscriber =
                launch {
                    hub.subscribe(config).collect { signal ->
                        if (signal is GatewayStreamSignal.Frame) {
                            val cursor = signal.frame.cursor
                            received += cursor
                            if (cursor == 1L) {
                                firstDelivered.countDown()
                                delay(300L)
                            }
                            if (cursor == lastCursor) lastDelivered.complete(cursor)
                        }
                    }
                }
            try {
                assertEquals(lastCursor, withTimeout(5_000) { resumedAfter.await() })
                assertEquals(lastCursor, withTimeoutOrNull(2_000) { lastDelivered.await() })
                assertEquals((1L..lastCursor).toList(), received)
            } finally {
                subscriber.cancel()
            }
        }

    @Test
    fun `GatewayStreamHub resets cursor to 0 on cursor rollback and HTTP 400`() =
        runBlocking {
            withTimeout(10_000) {
                val seenAfterParams = Collections.synchronizedList(mutableListOf<Long>())
                val allDone = CompletableDeferred<Unit>()

                var call = 0
                val hub =
                    GatewayStreamHubRegistry(
                        ioDispatcher = Dispatchers.Default,
                        backoffMs = { 5L },
                        opener = { _, after, onConnected, onFrame, _, _ ->
                            seenAfterParams.add(after)
                            call += 1
                            when (call) {
                                1 -> {
                                    onConnected(true)
                                    onFrame(SseFrame(event = "cursor", cursor = 50L, runnerId = null))
                                }
                                2 -> {
                                    onConnected(true)
                                    onFrame(SseFrame(event = "cursor", cursor = 3L, runnerId = null))
                                }
                                3 -> {
                                    onConnected(true)
                                    onFrame(SseFrame(event = "remote", cursor = 88L, runnerId = "r1"))
                                }
                                4 -> {
                                    throw GatewayException(400, "invalid_cursor")
                                }
                                else -> {
                                    onConnected(true)
                                    allDone.complete(Unit)
                                }
                            }
                        },
                    )

                val cfg = AppConfig(gatewayBase = "http://127.0.0.1:8788", developmentUserId = "u1")
                val resyncCount = AtomicInteger(0)
                val job =
                    launch(Dispatchers.Default) {
                        hub.subscribe(cfg).collect { sig ->
                            if (sig === GatewayStreamSignal.Resync) resyncCount.incrementAndGet()
                        }
                    }
                allDone.await()
                job.cancel()
                job.join()

                assertEquals(listOf(0L, 50L, 0L, 88L, 0L), seenAfterParams.take(5))
                assertTrue(resyncCount.get() >= 2)
            }
        }

    @Test
    fun `GatewayStreamHub delivers Connected state without race across concurrent and late subscribers`() =
        runBlocking {
            withTimeout(10_000) {
                val releaseStream = CompletableDeferred<Unit>()
                val streamStarted = CompletableDeferred<Unit>()
                val hub =
                    GatewayStreamHubRegistry(
                        ioDispatcher = Dispatchers.Default,
                        backoffMs = { 5L },
                        opener = { _, _, onConnected, _, _, _ ->
                            onConnected(true)
                            streamStarted.complete(Unit)
                            runBlocking { releaseStream.await() }
                        },
                    )
                val cfg = AppConfig(gatewayBase = "http://127.0.0.1:8789", developmentUserId = "u1")
                val firstConnected = CompletableDeferred<Boolean>()
                val firstJob =
                    launch(Dispatchers.Default) {
                        hub.subscribe(cfg).collect { sig ->
                            if (sig is GatewayStreamSignal.Connected && sig.connected && !firstConnected.isCompleted) {
                                firstConnected.complete(true)
                            }
                        }
                    }

                assertTrue(firstConnected.await())
                streamStarted.await()
                assertTrue(hub.isConnected(cfg))
                assertTrue(hub.isAnyConnected())

                val lateConnected = CompletableDeferred<GatewayStreamSignal.Connected>()
                val lateJob =
                    launch(Dispatchers.Default) {
                        hub.subscribe(cfg).collect { sig ->
                            if (sig is GatewayStreamSignal.Connected && sig.connected && !lateConnected.isCompleted) {
                                lateConnected.complete(sig)
                            }
                        }
                    }
                val lateSignal = lateConnected.await()
                assertTrue(lateSignal.connected)
                assertFalse(lateSignal.reconnected)

                releaseStream.complete(Unit)
                lateJob.cancel()
                firstJob.cancel()
                lateJob.join()
                firstJob.join()
                assertFalse(hub.isConnected(cfg))
            }
        }

    @Test
    fun `GatewayStreamHub notifyForegroundOrNetworkChange breaks backoff sleep and recycles open stream`() =
        runBlocking {
            val openAttempts = AtomicInteger(0)
            val secondOpenLatch = CountDownLatch(1)
            val thirdOpenLatch = CountDownLatch(1)
            val closedFirstOpen = CountDownLatch(1)
            val hub =
                GatewayStreamHubRegistry(
                    opener =
                        GatewayStreamOpener { _, _, onConnected, _, onOpen, _ ->
                            when (openAttempts.incrementAndGet()) {
                                1 -> throw RuntimeException("simulated offline drop")
                                2 -> {
                                    val closeGate = CountDownLatch(1)
                                    onOpen?.invoke {
                                        closedFirstOpen.countDown()
                                        closeGate.countDown()
                                    }
                                    onConnected(true)
                                    secondOpenLatch.countDown()
                                    closeGate.await(5, TimeUnit.SECONDS)
                                }
                                else -> {
                                    onConnected(true)
                                    thirdOpenLatch.countDown()
                                    val hold = CountDownLatch(1)
                                    onOpen?.invoke { hold.countDown() }
                                    hold.await(5, TimeUnit.SECONDS)
                                }
                            }
                        },
                    ioDispatcher = Dispatchers.IO,
                    backoffMs = { 60_000L },
                )
            val cfg = AppConfig(gatewayBase = "https://example.test", accessToken = "tok")
            val collectorJob = launch(Dispatchers.Default) { hub.subscribe(cfg).collect {} }
            try {
                var waited = 0
                while (openAttempts.get() < 1 && waited < 40) {
                    Thread.sleep(25)
                    waited += 1
                }
                Thread.sleep(60)
                hub.notifyForegroundOrNetworkChange()
                assertTrue("Expected immediate reconnect breaking 60s backoff", secondOpenLatch.await(3, TimeUnit.SECONDS))

                hub.notifyForegroundOrNetworkChange()
                assertTrue("Expected open stream closer to be invoked", closedFirstOpen.await(3, TimeUnit.SECONDS))
                assertTrue("Expected fresh stream after recycling half-open socket", thirdOpenLatch.await(3, TimeUnit.SECONDS))
            } finally {
                collectorJob.cancel()
            }
        }

    @Test
    fun `GatewayStreamHub notifyForegroundResumed preserves healthy stream and recycles stale or backed-off stream`() =
        runBlocking {
            val fakeClockMs = AtomicLong(1_000L)
            val openAttempts = AtomicInteger(0)
            val secondOpenLatch = CountDownLatch(1)
            val thirdOpenLatch = CountDownLatch(1)
            val closedSecondOpen = CountDownLatch(1)
            val hub =
                GatewayStreamHubRegistry(
                    opener =
                        GatewayStreamOpener { _, _, onConnected, _, onOpen, _ ->
                            when (openAttempts.incrementAndGet()) {
                                1 -> throw RuntimeException("simulated offline drop")
                                2 -> {
                                    val closeGate = CountDownLatch(1)
                                    onOpen?.invoke {
                                        closedSecondOpen.countDown()
                                        closeGate.countDown()
                                    }
                                    onConnected(true)
                                    secondOpenLatch.countDown()
                                    closeGate.await(5, TimeUnit.SECONDS)
                                }
                                else -> {
                                    onConnected(true)
                                    thirdOpenLatch.countDown()
                                    val hold = CountDownLatch(1)
                                    onOpen?.invoke { hold.countDown() }
                                    hold.await(5, TimeUnit.SECONDS)
                                }
                            }
                        },
                    ioDispatcher = Dispatchers.IO,
                    backoffMs = { 60_000L },
                    clockMs = { fakeClockMs.get() },
                )
            val cfg = AppConfig(gatewayBase = "https://example.test", accessToken = "tok")
            val collectorJob = launch(Dispatchers.Default) { hub.subscribe(cfg).collect {} }
            try {
                var waited = 0
                while (openAttempts.get() < 1 && waited < 40) {
                    Thread.sleep(25)
                    waited += 1
                }
                Thread.sleep(60)
                hub.notifyForegroundResumed(staleThresholdMs = 20_000L)
                assertTrue("Expected resume to wake backed-off stream", secondOpenLatch.await(3, TimeUnit.SECONDS))

                fakeClockMs.addAndGet(5_000L)
                hub.notifyForegroundResumed(staleThresholdMs = 20_000L)
                Thread.sleep(80)
                assertEquals("Healthy stream must not be closed on resume", 1L, closedSecondOpen.count)
                assertEquals("Healthy stream must not reconnect on resume", 2, openAttempts.get())

                fakeClockMs.addAndGet(20_000L)
                hub.notifyForegroundResumed(staleThresholdMs = 20_000L)
                assertTrue("Expected stale stream closer to be invoked", closedSecondOpen.await(3, TimeUnit.SECONDS))
                assertTrue("Expected fresh stream after recycling stale socket", thirdOpenLatch.await(3, TimeUnit.SECONDS))
            } finally {
                collectorJob.cancel()
            }
        }

    @Test
    fun `stream hub resumes on fallback after primary starts a stream and closes it`() {
        val loopback = InetAddress.getLoopbackAddress()
        ServerSocket(0, 2, loopback).use { primary ->
            ServerSocket(0, 2, loopback).use { fallback ->
                val fallbackRequest = AtomicReference<String>()
                fun serve(server: ServerSocket, cursor: Long, attempts: Int) = thread(isDaemon = true) {
                    repeat(attempts) {
                        val accepted = runCatching { server.accept() }.getOrNull() ?: return@thread
                        accepted.use { socket ->
                            socket.soTimeout = 3_000
                            val reader = socket.getInputStream().bufferedReader()
                            val request = reader.readLine()
                            if (server === fallback) fallbackRequest.set(request)
                            while (reader.readLine()?.isNotEmpty() == true) Unit
                            val payload = "event: remote\nid: $cursor\ndata: {\"cursor\":$cursor}\n\n"
                            val headers =
                                "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\n" +
                                    "Content-Length: ${payload.length}\r\nConnection: close\r\n\r\n"
                            socket.getOutputStream().write((headers + payload).toByteArray())
                        }
                    }
                }
                serve(primary, cursor = 1, attempts = 2)
                serve(fallback, cursor = 2, attempts = 1)
                val hub = GatewayStreamHubRegistry(backoffMs = { 0L })
                val config =
                    AppConfig(
                        gatewayBase = "http://127.0.0.1:${primary.localPort}",
                        fallbackGatewayBase = "http://127.0.0.1:${fallback.localPort}",
                        accessToken = "fixture",
                    )
                val cursors =
                    runBlocking {
                        withTimeout(5_000) {
                            hub.subscribe(config)
                                .filterIsInstance<GatewayStreamSignal.Frame>()
                                .take(2)
                                .toList()
                                .map { it.frame.cursor }
                        }
                    }
                assertEquals(listOf(1L, 2L), cursors)
                assertEquals("GET /v3/remote/stream?after=1 HTTP/1.1", fallbackRequest.get())
            }
        }
    }

    @Test
    fun `bounded line reader caps oversized lines and drains remainder cleanly`() {
        val oversized = "data: " + "z".repeat(120_000)
        val stream = "$oversized\r\n\r\nevent: remote\nid: 9\ndata: {\"runner_id\":\"r1\"}\r\n\r\n"
        val reader = BoundedLineReader(StringReader(stream), maxChars = 128)

        val first = reader.readLine()
        assertNotNull(first)
        assertEquals(129, first!!.length)
        assertTrue(first.startsWith("data: zzz"))
        assertEquals("", reader.readLine())
        assertEquals("event: remote", reader.readLine())
        assertEquals("id: 9", reader.readLine())
        assertEquals("""data: {"runner_id":"r1"}""", reader.readLine())
        assertEquals("", reader.readLine())
        assertNull(reader.readLine())
    }

    @Test
    fun `streamEvents emits overflowed frame for oversized SSE line and continues to next valid frame`() {
        val huge = "x".repeat(SseLineParser.MAX_SSE_LINE_CHARS + 512)
        val body =
            "id: 10\nevent: remote\ndata: $huge\n\n" +
                "id: 11\nevent: remote\ndata: {\"cursor\":11,\"runner_id\":\"r1\",\"payload\":{\"type\":\"event\",\"event\":{\"kind\":\"turn/started\"}}}\n\n"
        withSingleHttpResponse("HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\n$body") { port ->
            val gw = AgentGateway(AppConfig("http://127.0.0.1:$port", accessToken = "tok"))
            val frames = mutableListOf<SseFrame>()
            runBlocking { gw.streamEvents(after = 9L, onConnected = {}, onFrame = { frames += it }) }

            assertEquals(2, frames.size)
            assertTrue(frames[0].overflowed)
            assertEquals(10L, frames[0].cursor)
            assertFalse(frames[1].overflowed)
            assertEquals(11L, frames[1].cursor)
            assertEquals("turn/started", frames[1].remoteEvent?.eventKind)
        }
    }

    @Test
    fun `streamEvents respects shouldContinue false and rejects non-SSE 200 HTML response`() {
        assertEquals(SseLineParser.MAX_SSE_DATA_CHARS, SseLineParser.MAX_SSE_LINE_CHARS)
        val uncalled = AgentGateway(AppConfig("http://127.0.0.1:1", accessToken = "tok"))
        var connected = false
        val frames = mutableListOf<SseFrame>()
        runBlocking {
            uncalled.streamEvents(
                after = 0L,
                onConnected = { connected = it },
                onFrame = { frames += it },
                shouldContinue = { false },
            )
        }
        assertFalse(connected)
        assertTrue(frames.isEmpty())

        withSingleHttpResponse("HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nConnection: close\r\n\r\n<html>portal</html>") { port ->
            val gw = AgentGateway(AppConfig("http://127.0.0.1:$port", accessToken = "tok"))
            var everConnected = false
            var threw = false
            try {
                runBlocking {
                    gw.streamEvents(
                        after = 0L,
                        onConnected = { if (it) everConnected = true },
                        onFrame = {},
                    )
                }
            } catch (_: IOException) {
                threw = true
            }
            assertTrue(threw)
            assertFalse(everConnected)
        }
    }

    private fun withSingleHttpResponse(rawResponse: String, block: (Int) -> Unit) {
        ServerSocket(0, 1, InetAddress.getByName("127.0.0.1")).use { server ->
            val worker =
                thread(isDaemon = true) {
                    server.accept().use { sock ->
                        val reader = sock.getInputStream().bufferedReader()
                        while (true) {
                            val line = reader.readLine() ?: break
                            if (line.isEmpty()) break
                        }
                        sock.getOutputStream().use { out ->
                            out.write(rawResponse.toByteArray())
                            out.flush()
                        }
                    }
                }
            block(server.localPort)
            worker.join(3_000)
        }
    }
}
