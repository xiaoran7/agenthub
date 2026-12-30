package com.agentplatform.mobile.data

import com.agentplatform.mobile.ui.IncrementalTranscriptFold
import com.agentplatform.mobile.ui.IncrementalTranscriptGrouper
import com.agentplatform.mobile.ui.SessionFeedGrouping
import com.agentplatform.mobile.ui.SessionSignalFold
import com.agentplatform.mobile.ui.TranscriptFlattenCache
import com.agentplatform.mobile.ui.analyzeSessionSignals
import com.agentplatform.mobile.ui.buildAttentionQueue
import com.agentplatform.mobile.ui.buildSessionFeed
import com.agentplatform.mobile.ui.buildSessionTree
import com.agentplatform.mobile.ui.buildTranscript
import com.agentplatform.mobile.ui.evaluateRejectedCommands
import com.agentplatform.mobile.ui.groupTranscript
import com.agentplatform.mobile.ui.sanitizeSessionTitle
import java.nio.charset.StandardCharsets
import java.time.LocalDate
import java.time.ZoneId
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

class SessionFastParserTest {

    @Test
    fun `FastJsonReader decodes escapes, CJK UTF-8, surrogate pairs, numbers, and rejects malformed JSON`() {
        val raw =
            """{"s":"hello\n\"world\"\\\/\b\f\r\t\u4e2d\u6587 🚀 日本語","neg":-42,"flt":123.9,"strNum":"789","t":true,"f":false,"n":null,"nested":{"a":[1,{"b":"skip\\\""}]}}"""
        val bytes = raw.toByteArray(StandardCharsets.UTF_8)
        val r = FastJsonReader(bytes)
        assertTrue(r.beginObject())
        var s = ""
        var neg = 0L
        var flt = 0L
        var strNum = 0L
        var t = false
        var f = true
        var nVal: String? = "non-null"
        while (r.nextObjectKey()) {
            when {
                r.keyEquals("s") -> s = r.readStringOrEmpty()
                r.keyEquals("neg") -> neg = r.readLong(0L)
                r.keyEquals("flt") -> flt = r.readLong(0L)
                r.keyEquals("strNum") -> strNum = r.readLong(0L)
                r.keyEquals("t") -> t = r.readBoolean(false)
                r.keyEquals("f") -> f = r.readBoolean(true)
                r.keyEquals("n") -> nVal = r.readStringOrNull()
                else -> r.skipValue()
            }
        }
        assertEquals("hello\n\"world\"\\/\b\u000C\r\t中文 🚀 日本語", s)
        assertEquals(-42L, neg)
        assertEquals(123L, flt)
        assertEquals(789L, strNum)
        assertTrue(t)
        assertFalse(f)
        assertEquals(null, nVal)

        try {
            val bad = FastJsonReader("""{"a":"unterminated""".toByteArray(StandardCharsets.UTF_8))
            bad.beginObject()
            bad.nextObjectKey()
            bad.readStringOrEmpty()
            fail("Expected FastJsonException on malformed JSON")
        } catch (_: FastJsonException) {
            // expected
        }
    }

    @Test
    fun `fast HostDevice and SessionDetail parsers match legacy JSONObject parsers exactly`() {
        val hostJson =
            JSONObject()
                .put("runner_id", "runner-eq")
                .put("online", true)
                .put("revoked", false)
                .put("codex_session_control", true)
                .put("universal_preview", true)
                .put(
                    "hello",
                    JSONObject()
                        .put("host_generation", "gen-9")
                        .put("device_name", "Workstation")
                        .put("provider", "codex")
                        .put("workspaces", JSONArray().put("ws-D___Code___app-0123456789abcdef"))
                        .put("workspace_labels", JSONObject().put("ws-D___Code___app-0123456789abcdef", "D:/Code/app"))
                        .put(
                            "discovery",
                            JSONObject().put(
                                "candidates",
                                JSONArray().put(
                                    JSONObject()
                                        .put("provider_session_id", "01960000-0000-7000-8000-000000000001")
                                        .put("workspace_path", "ws-D___Code___app-0123456789abcdef")
                                        .put("title", "<command-name>/plan</command-name> # 检查 [文档](https://a.b) `fast`")
                                        .put("provider", "codex")
                                        .put("model", "gpt-5.4")
                                        .put("total_tokens", 12345L)
                                        .put("last_activity_at_ms", 1_760_000_000_000L)
                                        .put("resumable", true)
                                        .put("execution_state", "running")
                                        .put("context_window_tokens", 200_000L)
                                        .put("context_used_tokens", 40_000L),
                                ),
                            ),
                        )
                        .put(
                            "models",
                            JSONObject().put(
                                "agents",
                                JSONObject().put(
                                    "codex",
                                    JSONArray().put(
                                        JSONObject()
                                            .put("id", "gpt-5.4")
                                            .put("displayName", "GPT-5.4")
                                            .put("description", "unused metadata"),
                                    ),
                                ),
                            ),
                        ),
                )
        val hostBytes = hostJson.toString().toByteArray(StandardCharsets.UTF_8)
        assertEquals(HostDevice.parse(hostJson), SessionWireFastParser.parseHostDeviceBytes(hostBytes))

        val detailJson =
            JSONObject()
                .put(
                    "binding",
                    JSONObject()
                        .put("hub_session_id", "hub-1")
                        .put("provider_session_id", "01960000-0000-7000-8000-000000000001")
                        .put("workspace_path", "ws-D___Code___app-0123456789abcdef")
                        .put("host_generation", "gen-9")
                        .put("control_connected", true)
                        .put("execution_state", "running")
                        .put("current_turn_id", "t-1")
                        .put("title", "会话"),
                )
                .put("cursor", 500L)
                .put("resume", JSONObject().put("transcript", 400L).put("approvals", 450L))
                .put("provider", "codex")
                .put("replay_epoch", "ep-1")
                .put(
                    "commands",
                    JSONArray().put(
                        JSONObject()
                            .put(
                                "command",
                                JSONObject()
                                    .put("client_cmd_id", "cid-1")
                                    .put("hub_session_id", "hub-1")
                                    .put("host_generation", "gen-9")
                                    .put("command", JSONObject().put("action", "send_prompt").put("text", "你好")),
                            )
                            .put(
                                "receipt",
                                JSONObject()
                                    .put("status", "accepted")
                                    .put("seq", 7L)
                                    .put("result", JSONObject().put("turn", JSONObject().put("id", "t-1"))),
                            ),
                    ),
                )
        val detailBytes = detailJson.toString().toByteArray(StandardCharsets.UTF_8)
        val legDetail = SessionDetail.parse(detailJson)
        val fastDetail = SessionDetailFastParser.parseSessionDetailBytes(detailBytes)
        assertEquals(legDetail.binding, fastDetail.binding)
        assertEquals(legDetail.cursor, fastDetail.cursor)
        assertEquals(legDetail.resumeAfter, fastDetail.resumeAfter)
        assertEquals(legDetail.replayEpoch, fastDetail.replayEpoch)
        assertEquals(legDetail.commands.size, fastDetail.commands.size)
        assertEquals(legDetail.commands[0].action, fastDetail.commands[0].action)
        assertEquals("cid-1", fastDetail.commands[0].clientCmdId)
        assertEquals("accepted", fastDetail.commands[0].receiptStatus)
        assertEquals("t-1", fastDetail.commands[0].receiptTurnId)
        assertEquals(fastDetail.commands[0], SessionDetailFastParser.parseSessionDetailBytes(detailBytes).commands[0])
        assertNotEquals(fastDetail.commands[0], RemoteCommandRecord(JSONObject().put("client_cmd_id", "other"), null))
        assertEquals(null, fastDetail.embeddedEvents)
        assertEquals(null, fastDetail.eventsStartCursor)
        assertFalse(fastDetail.eventsHasMore)
        assertFalse(fastDetail.eventsTruncated)

        val embeddedEvent =
            JSONObject()
                .put("cursor", 499L)
                .put("runner_id", "runner-eq")
                .put(
                    "payload",
                    JSONObject()
                        .put("type", "event")
                        .put(
                            "event",
                            JSONObject()
                                .put("hub_session_id", "hub-1")
                                .put("host_generation", "gen-9")
                                .put("kind", "item/completed")
                                .put(
                                    "raw",
                                    JSONObject().put(
                                        "params",
                                        JSONObject().put(
                                            "item",
                                            JSONObject()
                                                .put("id", "m-499")
                                                .put("type", "agentMessage")
                                                .put("text", "embedded reply"),
                                        ),
                                    ),
                                ),
                        ),
                )
        val detailWithEventsJson =
            JSONObject(detailJson.toString())
                .put("events", JSONArray().put(embeddedEvent))
                .put("events_start_cursor", 399L)
                .put("events_has_more", true)
                .put("events_truncated", true)
        val withEventsBytes = detailWithEventsJson.toString().toByteArray(StandardCharsets.UTF_8)
        val legWithEvents = SessionDetail.parse(detailWithEventsJson)
        val fastWithEvents = SessionDetailFastParser.parseSessionDetailBytes(withEventsBytes)
        assertEquals(399L, fastWithEvents.eventsStartCursor)
        assertEquals(legWithEvents.eventsStartCursor, fastWithEvents.eventsStartCursor)
        assertTrue(fastWithEvents.eventsHasMore)
        assertTrue(fastWithEvents.eventsTruncated)
        assertEquals(1, fastWithEvents.embeddedEvents?.size)
        assertEquals(499L, fastWithEvents.embeddedEvents?.first()?.cursor)
        assertEquals(legWithEvents.embeddedEvents?.size, fastWithEvents.embeddedEvents?.size)
    }

    @Test
    fun `tail fast scanner preserves earlier pending approvals, questions, and rejects chat-embedded snapshot text`() {
        val padding = "x".repeat(40_000)
        val approvalFrame =
            """{"cursor":10,"runner_id":"r1","payload":{"type":"event","event":{"kind":"approval_requested","host_generation":"g1","hub_session_id":"h1","approval":{"approval_id":"ap-1","hub_session_id":"h1","kind":"command","summary":"Allow rm?"}}}}"""
        val bigReadyFrame =
            """{"cursor":11,"runner_id":"r1","payload":{"host_generation":"g1","sessions":[{"title":"$padding"}],"type":"ready","pending_approvals":[]}}"""
        val realSnapFrame =
            """{"cursor":12,"runner_id":"r1","payload":{"type":"event","event":{"kind":"history/snapshot","host_generation":"g1","hub_session_id":"h1","raw":{"params":{"items":[{"kind":"message","role":"user","text":"hello"}]}}}}}"""
        val fakeSnapInChat =
            """{"cursor":13,"runner_id":"r1","payload":{"type":"event","event":{"kind":"item/agentMessage/delta","host_generation":"g1","hub_session_id":"h1","raw":{"params":{"turnId":"t1","itemId":"m1","delta":"literal \"history/snapshot\" inside message"}}}}}"""

        // Case 1: Approval BEFORE snapshot in >64 KiB page -> Wu-Manber prefix guard MUST preserve ap-1
        val bytesWithApproval =
            """{"events":[$bigReadyFrame,$bigReadyFrame,$approvalFrame,$realSnapFrame,$fakeSnapInChat]}"""
                .toByteArray(StandardCharsets.UTF_8)
        assertTrue(bytesWithApproval.size > 64 * 1024)
        val parsed = RemoteEventFastParser.parseEventsPageBytes(bytesWithApproval)
        val signals = analyzeSessionSignals(parsed.events, "h1")
        assertEquals(1, signals.approvals.size)
        assertEquals("ap-1", signals.approvals[0].approvalId)
        val transcript = buildTranscript(parsed.events, emptyList(), "h1", live = true, activeTurnId = "t1", hostGeneration = "g1")
        assertEquals(2, transcript.size)
        assertTrue(transcript[1].text.contains("history/snapshot"))

        // Case 2: Non-empty pending_approvals inside a ready frame -> must NEVER be skipped by BMH
        val readyWithAppr =
            """{"cursor":20,"runner_id":"r1","payload":{"host_generation":"g1","sessions":[{"title":"$padding"}],"type":"ready","pending_approvals":[{"approval_id":"ap-ready","hub_session_id":"h1","kind":"command","summary":"Run?"}]}}"""
        val bytesReadyAppr =
            """{"events":[$realSnapFrame,$readyWithAppr,$readyWithAppr]}""".toByteArray(StandardCharsets.UTF_8)
        val parsed2 = RemoteEventFastParser.parseEventsPageBytes(bytesReadyAppr)
        val sig2 = analyzeSessionSignals(parsed2.events, "h1")
        assertEquals(1, sig2.approvals.size)
        assertEquals("ap-ready", sig2.approvals[0].approvalId)
    }

    @Test
    fun `pinned-head EventWindow trim keeps incremental fold, grouper, flatten, and signals exact`() {
        val snapBytes =
            """{"events":[{"cursor":1,"runner_id":"r1","payload":{"type":"event","event":{"kind":"history/snapshot","host_generation":"g1","hub_session_id":"h1","raw":{"params":{"items":[{"kind":"message","role":"user","text":"Q1"},{"kind":"message","role":"assistant","text":"A1"}]}}}}}]}"""
                .toByteArray(StandardCharsets.UTF_8)
        val snapEv = RemoteEventFastParser.parseEventsPageBytes(snapBytes).events[0]
        val window = EventWindow(capacity = 8)
        window.append(listOf(snapEv))
        val fold = IncrementalTranscriptFold()
        val grouper = IncrementalTranscriptGrouper()
        val flatten = TranscriptFlattenCache()
        val signals = SessionSignalFold("h1")

        for (c in 2L..20L) {
            val raw = """{"cursor":$c,"runner_id":"r1","payload":{"type":"event","event":{"kind":"item/agentMessage/delta","host_generation":"g1","hub_session_id":"h1","raw":{"params":{"turnId":"t1","itemId":"live-1","delta":"chunk-$c `code` "}}}}}"""
            val ev = RemoteEventFastParser.parseSseFrameJson(raw, "remote", c)?.second
            assertNotNull(ev)
            window.append(listOf(ev!!))
            val curEvents = window.snapshot()
            assertEquals(1L, curEvents[0].cursor) // pinned snapshot stays at index 0
            val incItems = fold.update(curEvents, emptyList(), "h1", true, "t1", "g1")
            val incBlocks = grouper.group(incItems)
            val incFlat = flatten.flatten(incBlocks)
            val incSig = signals.update(curEvents, null)

            // Compare against full non-incremental rebuild of the SAME accumulated items
            assertEquals(groupTranscript(incItems), incBlocks)
            assertEquals(TranscriptFlattenCache().flatten(incBlocks).rows, incFlat.rows)
            assertEquals(analyzeSessionSignals(curEvents, "h1"), incSig)
        }
        val finalItems = fold.update(window.snapshot(), emptyList(), "h1", true, "t1", "g1")
        assertTrue(finalItems.last().text.contains("chunk-2 `code` "))
        assertTrue(finalItems.last().text.contains("chunk-20 `code` "))
    }

    @Test
    fun `zero-regex sanitizeSessionTitle and fast SessionFeed preserve exact behavior`() {
        assertEquals(
            "优化会话 文档 fast",
            sanitizeSessionTitle("<command-name>/compact</command-name> ###  优化会话  [文档](https://example.com) `fast` "),
        )
        assertEquals("/compact", sanitizeSessionTitle("<command-name>/compact</command-name>"))
        assertEquals(
            "修复移动端底部抽屉",
            sanitizeSessionTitle("<command-message>compact</command-message><command-name>/compact</command-name>  # `修复移动端底部抽屉` "),
        )
        assertEquals(
            "/compact",
            sanitizeSessionTitle("<command-message>compact</command-message><command-name>/compact</command-name><command-args></command-args>"),
        )
        assertEquals(
            "修复子代理折叠",
            sanitizeSessionTitle("<USER_SETTINGS_CHANGE>Model: Carbon</USER_SETTINGS_CHANGE><environment_context>cwd</environment_context>修复子代理折叠"),
        )
        assertEquals("普通中文标题 #1", sanitizeSessionTitle("普通中文标题 #1"))
        assertEquals("a b", sanitizeSessionTitle("a\u3000\t\nb"))

        val snap =
            Snapshot(
                cursor = 1L,
                hosts = listOf(HostDevice("r1", online = true, revoked = false, hello = null)),
                sessions = listOf(
                    RemoteSessionRow(
                        runnerId = "r1",
                        online = true,
                        binding = RemoteBinding(
                            hubSessionId = "h1",
                            providerSessionId = "01960000-0000-7000-8000-000000000001",
                            workspacePath = "ws-D___Code___app-0123456789abcdef",
                            hostGeneration = "g1",
                            controlConnected = true,
                            executionState = ExecutionState.AWAITING_PERMISSION,
                            currentTurnId = null,
                            title = "审批中",
                        ),
                        provider = "codex",
                    ),
                ),
            )
        val tree = buildSessionTree(snap)
        val att = buildAttentionQueue(snap)
        assertEquals(1, att.size)
        val feed = buildSessionFeed(tree, null, "", false, SessionFeedGrouping.DATE, LocalDate.of(2026, 12, 5), ZoneId.of("Asia/Shanghai"))
        assertEquals(1, feed.size)
        assertEquals("今天", feed[0].label)
    }

    @Test
    fun `SessionDetailFastParser and transcript handle atomic connect initial_prompt cleanly`() {
        val rawUnreceipted =
            """
            {
              "binding": {
                "hub_session_id": "h-new",
                "provider_session_id": "",
                "workspace_path": "/tmp/ws",
                "host_generation": "g1",
                "control_connected": true,
                "execution_state": "running",
                "current_turn_id": "turn-1"
              },
              "commands": [
                {
                  "command": {
                    "client_cmd_id": "cmd-launch-1",
                    "hub_session_id": "h-new",
                    "host_generation": "g1",
                    "command": {
                      "action": "connect",
                      "mode": "new",
                      "initial_prompt": {
                        "text": "帮我检查性能瓶颈",
                        "attachments": [
                          { "name": "trace.png", "kind": "image" }
                        ]
                      }
                    }
                  },
                  "receipt": null
                }
              ],
              "cursor": 5
            }
            """.trimIndent()
        val unreceiptedDetail = SessionDetailFastParser.parseSessionDetailBytes(rawUnreceipted.toByteArray(Charsets.UTF_8))
        assertEquals(1, unreceiptedDetail.commands.size)
        assertEquals("connect", unreceiptedDetail.commands[0].action)
        assertEquals("帮我检查性能瓶颈\n[附件: trace.png]", unreceiptedDetail.commands[0].parsedData?.promptText)

        // Stage 1: Before runner receipts the atomic connect, transcript renders pending:<clientCmdId> immediately.
        val pendingItems =
            buildTranscript(
                events = emptyList(),
                commands = unreceiptedDetail.commands,
                hubSessionId = "h-new",
                live = true,
                activeTurnId = "turn-1",
                hostGeneration = "g1",
            )
        assertEquals(1, pendingItems.size)
        assertEquals("pending:cmd-launch-1", pendingItems[0].id)
        assertEquals("帮我检查性能瓶颈\n[附件: trace.png]", pendingItems[0].text)

        // Stage 2: Once runner accepts connect with turn.id == activeTurnId (even before events arrive), renders user:<turnId> with zero flicker.
        val rawAccepted =
            rawUnreceipted.replace(
                """"receipt": null""",
                """"receipt": { "status": "accepted", "seq": 1, "result": { "turn": { "id": "turn-1" } } }""",
            )
        val acceptedDetail = SessionDetailFastParser.parseSessionDetailBytes(rawAccepted.toByteArray(Charsets.UTF_8))
        val acceptedItems =
            buildTranscript(
                events = emptyList(),
                commands = acceptedDetail.commands,
                hubSessionId = "h-new",
                live = true,
                activeTurnId = "turn-1",
                hostGeneration = "g1",
            )
        assertEquals(1, acceptedItems.size)
        assertEquals("user:turn-1", acceptedItems[0].id)
        assertEquals("帮我检查性能瓶颈\n[附件: trace.png]", acceptedItems[0].text)

        // Stage 3: Once runner echoes userMessage, pending/accepted bubble settles without duplicate user bubbles.
        val rawEvent =
            """{"cursor":6,"runner_id":"r1","payload":{"type":"event","event":{"hub_session_id":"h-new","host_generation":"g1","seq":1,"kind":"item/completed","raw":{"params":{"turnId":"turn-1","item":{"type":"userMessage","id":"u1","content":[{"type":"text","text":"帮我检查性能瓶颈"}]}}}}}}"""
        val echoed = RemoteEventFastParser.parseSseFrameJson(rawEvent, "remote", 6L)?.second
        assertNotNull(echoed)
        val afterEcho =
            buildTranscript(
                events = listOf(echoed!!),
                commands = acceptedDetail.commands,
                hubSessionId = "h-new",
                live = true,
                activeTurnId = "turn-1",
                hostGeneration = "g1",
            )
        assertEquals(1, afterEcho.size)
        assertEquals("u1", afterEcho[0].id)

        // Stage 4: Rejected atomic connect command surfaces pruned prompt ref for optimistic rollback.
        val rawRejected =
            rawUnreceipted.replace(
                """"receipt": null""",
                """"receipt": { "status": "rejected", "seq": 1, "code": "workspace_not_found", "message": "missing" }""",
            )
        val rejectedDetail = SessionDetailFastParser.parseSessionDetailBytes(rawRejected.toByteArray(Charsets.UTF_8))
        val outcome = evaluateRejectedCommands(rejectedDetail.commands, emptySet(), announceErrors = true)
        assertEquals(1, outcome.prunedPrompts.size)
        assertEquals("cmd-launch-1", outcome.prunedPrompts[0].clientCmdId)
        assertEquals("帮我检查性能瓶颈\n[附件: trace.png]", outcome.prunedPrompts[0].text)
    }

    @Test
    fun `tailFastScanner handles long binding before snapshot and fast parser decodes has_more`() {
        val pad = "w".repeat(620)
        val body = "x".repeat(70_000)
        val json =
            """{"events":[{"cursor":10,"runner_id":"r1","payload":{"type":"event","event":{"hub_session_id":"h1","kind":"item/completed","raw":{"params":{"item":{"id":"u1","type":"userMessage","text":"old"}}}}}},{"cursor":20,"runner_id":"r1","payload":{"type":"event","event":{"hub_session_id":"h1","host_generation":"gen-1","binding":{"hub_session_id":"h1","provider_session_id":"p1","workspace_path":"/$pad","host_generation":"gen-1","control_connected":true,"execution_state":"idle","current_turn_id":null,"title":"t"},"kind":"history/snapshot","raw":{"params":{"items":[{"id":"a1","type":"agentMessage","text":"$body"}]}}}}}]}"""
        val bytes = json.toByteArray(Charsets.UTF_8)
        val tail = RemoteEventTailFastScanner.tryParseTail(bytes, bytes.size)
        assertNotNull(tail)
        assertEquals(1, tail!!.events.size)
        assertEquals(20L, tail.events[0].cursor)
        assertFalse(tail.mayHaveMore)

        val hasMoreBytes = """{"events":[],"has_more":true}""".toByteArray(Charsets.UTF_8)
        val page = RemoteEventFastParser.parseEventsPageBytes(hasMoreBytes, hasMoreBytes.size)
        assertTrue(page.mayHaveMore)
        assertFalse(page.truncated)
    }

    @Test
    fun `fast parsers decode images on history snapshot, userMessage, and send_prompt attachments`() {
        val tinyPngB64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="
        val snapFrameJson =
            """{"cursor":10,"runner_id":"r1","payload":{"type":"event","event":{"hub_session_id":"h1","host_generation":"g1","seq":1,"kind":"history/snapshot","raw":{"params":{"items":[{"kind":"message","role":"user","text":"","images":[{"media_type":"image/png","data":"$tinyPngB64","name":"shot.png"}]}]}}}}}"""
        val snapEvent = RemoteEventFastParser.parseSseFrameJson(snapFrameJson, "remote", 10L)?.second
        assertNotNull(snapEvent)

        val liveUserJson =
            """{"cursor":11,"runner_id":"r1","payload":{"type":"event","event":{"hub_session_id":"h1","host_generation":"g1","seq":2,"kind":"item/completed","raw":{"params":{"turnId":"t2","item":{"type":"userMessage","id":"u2","content":[{"type":"text","text":"看看这张图"}],"images":[{"media_type":"image/png","data":"$tinyPngB64","name":"img2.png"}]}}}}}}"""
        val liveUserEvent = RemoteEventFastParser.parseSseFrameJson(liveUserJson, "remote", 11L)?.second
        assertNotNull(liveUserEvent)

        val transcript = buildTranscript(listOf(snapEvent!!, liveUserEvent!!), emptyList(), "h1", live = false)
        assertEquals(2, transcript.size)
        assertEquals("", transcript[0].text)
        assertEquals(listOf(MessageImageData("image/png", tinyPngB64, "shot.png")), transcript[0].images)
        assertEquals("看看这张图", transcript[1].text)
        assertEquals(listOf(MessageImageData("image/png", tinyPngB64, "img2.png")), transcript[1].images)

        val detailJson =
            """{"cursor":12,"commands":[{"command":{"client_cmd_id":"c1","hub_session_id":"h1","host_generation":"g1","command":{"action":"send_prompt","text":"排查下","attachments":[{"name":"pic.png","media_type":"image/png","encoding":"base64","data":"$tinyPngB64"},{"name":"notes.txt","media_type":"text/plain","encoding":"utf-8","data":"hello"}]}},"receipt":null}]}"""
        val detail = SessionDetailFastParser.parseSessionDetailBytes(detailJson.toByteArray(Charsets.UTF_8))
        assertEquals(1, detail.commands.size)
        assertEquals("排查下\n[附件: notes.txt]", detail.commands[0].parsedData?.promptText)
        assertEquals(listOf(MessageImageData("image/png", tinyPngB64, "pic.png")), detail.commands[0].parsedData?.promptImages)
    }
}
