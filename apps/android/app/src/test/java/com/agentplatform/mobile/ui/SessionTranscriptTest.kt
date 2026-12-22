package com.agentplatform.mobile.ui

import com.agentplatform.mobile.data.MessageImageData
import com.agentplatform.mobile.data.RemoteCommandRecord
import com.agentplatform.mobile.data.RemoteEvent
import com.agentplatform.mobile.data.RemoteEventFastParser
import com.agentplatform.mobile.data.SessionDetailFastParser
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Transcript contract tests. Every case mirrors a scenario the browser console
 * (`apps/web/test/remote.test.ts`) already covers, so a regression on either
 * client shows up in both test suites.
 */
class SessionTranscriptTest {
    private fun envelope(
        kind: String,
        params: JSONObject,
        cursor: Number = 1,
        generation: String? = null,
        hubSessionId: String? = null,
    ): RemoteEvent =
        RemoteEvent.parse(
            JSONObject()
                .put("cursor", cursor)
                .put("runner_id", "runner-a")
                .put(
                    "payload",
                    JSONObject()
                        .put("type", "event")
                        .put(
                            "event",
                            JSONObject()
                                .put("kind", kind)
                                .apply {
                                    if (generation != null) put("host_generation", generation)
                                    if (hubSessionId != null) put("hub_session_id", hubSessionId)
                                }
                                .put("raw", JSONObject().put("method", kind).put("params", params)),
                        ),
                ),
        )

    private fun delta(itemId: String, text: String, cursor: Number = 1) =
        envelope(
            "item/agentMessage/delta",
            JSONObject().put("itemId", itemId).put("delta", text),
            cursor,
        )

    private fun completed(item: JSONObject, cursor: Number = 1) =
        envelope("item/completed", JSONObject().put("item", item), cursor)

    private fun started(item: JSONObject, cursor: Number = 1) =
        envelope("item/started", JSONObject().put("item", item), cursor)

    private fun history(items: JSONArray, cursor: Number = 2, generation: String? = null, hubSessionId: String? = null) =
        envelope("history/snapshot", JSONObject().put("items", items), cursor, generation = generation, hubSessionId = hubSessionId)

    /** Mirrors `RemoteCommandRecord`: `{ command: RemoteCommand, receipt }`. */
    private fun promptCommand(
        turn: String,
        text: String,
        clientId: String = "cmd-$turn",
        generation: String = "generation-one",
        hubId: String = "hub-one",
    ): RemoteCommandRecord =
        RemoteCommandRecord.parse(
            JSONObject()
                .put(
                    "command",
                    JSONObject()
                        .put("client_cmd_id", clientId)
                        .put("hub_session_id", hubId)
                        .put("host_generation", generation)
                        .put(
                            "command",
                            JSONObject()
                                .put("action", "send_prompt")
                                .put("text", text),
                        ),
                )
                .put(
                    "receipt",
                    JSONObject()
                        .put("client_cmd_id", clientId)
                        .put("status", "accepted")
                        .put(
                            "result",
                            JSONObject().put("turn", JSONObject().put("id", turn)),
                        ),
                ),
        )

    @Test
    fun `final agent message replaces deltas instead of duplicating the answer`() {
        val items =
            buildTranscript(
                listOf(
                    delta("msg-1", "你"),
                    delta("msg-1", "好"),
                    completed(JSONObject().put("id", "msg-1").put("type", "agentMessage").put("text", "你好")),
                ),
                emptyList(),
                "hub-one",
                live = true,
            )

        assertEquals(1, items.size)
        assertEquals("你好", items[0].text)
        assertEquals(TranscriptKind.ASSISTANT, items[0].kind)
        assertTrue(items[0].streaming)
    }

    @Test
    fun `turn completion stops the streaming caret`() {
        val events =
            listOf(
                envelope("turn/started", JSONObject().put("turn", JSONObject().put("id", "turn-one"))),
                delta("msg-1", "完成"),
                envelope("turn/completed", JSONObject().put("turn", JSONObject().put("id", "turn-one"))),
            )
        val items = buildTranscript(events, emptyList(), "hub-one", live = false)

        assertFalse(items.single { it.kind == TranscriptKind.ASSISTANT }.streaming)
    }

    @Test
    fun `history snapshot seeds a resumed session and drops stale replay`() {
        val stale = completed(JSONObject().put("id", "old").put("type", "agentMessage").put("text", "stale"))
        val snapshot =
            history(
                JSONArray()
                    .put(JSONObject().put("role", "user").put("kind", "message").put("text", "开始"))
                    .put(JSONObject().put("role", "assistant").put("kind", "message").put("text", "已完成"))
                    .put(
                        JSONObject()
                            .put("role", "assistant")
                            .put("kind", "tool")
                            .put("label", "Read")
                            .put("text", "读取结果")
                            .put("status", "completed"),
                    ),
                cursor = 2,
            )
        val live =
            completed(JSONObject().put("id", "new").put("type", "agentMessage").put("text", "继续执行"), cursor = 3)

        val items = buildTranscript(listOf(stale, snapshot, live), emptyList(), "hub-one")

        assertEquals(listOf("开始", "已完成", "读取结果", "继续执行"), items.map { it.text })
        assertEquals(TranscriptKind.USER, items[0].kind)
        assertEquals("Read", items[2].title)
        assertEquals(ToolState.COMPLETED, items[2].state)
    }

    @Test
    fun `a bare tool JSON delta retains its display key when the real event arrives`() {
        val call = """{"command":"cargo test","description":"Run tests"}"""
        val provisional = delta("tool-1", call)
        for (completedId in listOf("tool-1", "command-1")) {
            val done =
                completed(
                    JSONObject()
                        .put("id", completedId)
                        .put("type", "commandExecution")
                        .put("command", "cargo test")
                        .put("output", "ok")
                        .put("status", "completed"),
                    cursor = 2,
                )
            val fold = IncrementalTranscriptFold()
            val opened = fold.update(listOf(provisional), emptyList(), "hub-one", live = true).single()
            val events = listOf(provisional, done)
            val items = fold.update(events, emptyList(), "hub-one", live = false)
            val tool = items.single()
            assertEquals(buildTranscript(events, emptyList(), "hub-one"), items)
            assertEquals(completedId, tool.id)
            assertEquals(opened.displayKey, tool.displayKey)
            assertEquals(TranscriptKind.TOOL, tool.kind)
            assertEquals("cargo test", tool.command)
            assertEquals("ok", tool.output)
            assertEquals(ToolState.COMPLETED, tool.state)
            if (completedId != "tool-1") {
                val reused = events + delta("tool-1", call, cursor = 3)
                val revised = fold.update(reused, emptyList(), "hub-one", live = true)
                assertEquals(buildTranscript(reused, emptyList(), "hub-one", live = true), revised)
                assertEquals(2, revised.map { it.displayKey }.distinct().size)
            }
        }
    }

    @Test
    fun `started and completed executions are one row, never a stuck running duplicate`() {
        val running =
            started(
                JSONObject()
                    .put("id", "cmd-one")
                    .put("type", "commandExecution")
                    .put("command", "npm test"),
            )
        val done =
            completed(
                JSONObject()
                    .put("id", "cmd-one")
                    .put("type", "commandExecution")
                    .put("command", "npm test")
                    .put("status", "failed")
                    .put("exitCode", 1),
                cursor = 2,
            )

        val items = buildTranscript(listOf(running, done), emptyList(), "hub-one")

        assertEquals(1, items.size)
        assertEquals(ToolState.FAILED, items.single().state)
    }

    @Test
    fun `a turn ending settles any running tool marker`() {
        // Claude emits a generic activity marker but never a completion item.
        val events =
            listOf(
                started(JSONObject().put("id", "claude_tool").put("type", "commandExecution")),
                envelope("turn/completed", JSONObject().put("turn", JSONObject().put("id", "turn-one"))),
            )

        val items = buildTranscript(events, emptyList(), "hub-one")

        assertEquals(ToolState.COMPLETED, items.single().state)
    }

    @Test
    fun `tool calls carry server and tool in the label`() {
        val row =
            completed(
                JSONObject()
                    .put("id", "tool-call")
                    .put("type", "toolCall")
                    .put("server", "mcp")
                    .put("tool", "fetch")
                    .put("status", "completed"),
            )

        val items = buildTranscript(listOf(row), emptyList(), "hub-one")

        assertEquals("mcp · fetch", items.single().title)
        assertEquals(ToolState.COMPLETED, items.single().state)
    }

    @Test
    fun `a prompt receipt names the turn that produced the answer`() {
        val events =
            listOf(
                envelope("turn/started", JSONObject().put("turn", JSONObject().put("id", "turn-7"))),
                completed(JSONObject().put("id", "msg-1").put("type", "agentMessage").put("text", "done")),
            )
        val commands = listOf(promptCommand("turn-7", "修一下登录"))

        val items = buildTranscript(events, commands, "hub-one")

        assertEquals(2, items.size)
        assertEquals(TranscriptKind.USER, items[0].kind)
        assertEquals("修一下登录", items[0].text)
        assertEquals(TranscriptKind.ASSISTANT, items[1].kind)
    }

    @Test
    fun `incremental fold matches full buildTranscript across delta appends and snapshots`() {
        val fold = IncrementalTranscriptFold()
        val snap =
            history(
                JSONArray()
                    .put(JSONObject().put("role", "user").put("kind", "message").put("text", "你好"))
                    .put(JSONObject().put("role", "assistant").put("kind", "message").put("text", "请说")),
                cursor = 1,
            )
        val e1 = delta("msg-2", "正在", cursor = 2)
        val e2 = delta("msg-2", "处理", cursor = 3)
        val e3 = completed(JSONObject().put("id", "msg-2").put("type", "agentMessage").put("text", "正在处理"), cursor = 4)

        val step1 = fold.update(listOf(snap, e1), emptyList(), "hub-one", live = true)
        assertEquals(buildTranscript(listOf(snap, e1), emptyList(), "hub-one", live = true), step1)

        val step2 = fold.update(listOf(snap, e1, e2), emptyList(), "hub-one", live = true)
        assertEquals(buildTranscript(listOf(snap, e1, e2), emptyList(), "hub-one", live = true), step2)

        val step3 = fold.update(listOf(snap, e1, e2, e3), emptyList(), "hub-one", live = false)
        assertEquals(buildTranscript(listOf(snap, e1, e2, e3), emptyList(), "hub-one", live = false), step3)

        // New snapshot supersedes earlier buffer
        val snap2 =
            history(
                JSONArray().put(JSONObject().put("role", "user").put("kind", "message").put("text", "下一轮")),
                cursor = 5,
            )
        val step4 = fold.update(listOf(snap, e1, e2, e3, snap2), emptyList(), "hub-one", live = false)
        assertEquals(buildTranscript(listOf(snap, e1, e2, e3, snap2), emptyList(), "hub-one", live = false), step4)
    }

    @Test
    fun `groupTranscript filters isolated redacted path bubbles`() {
        val items =
            listOf(
                TranscriptItem(id = "u1", kind = TranscriptKind.USER, text = "查看目录"),
                TranscriptItem(id = "a1", kind = TranscriptKind.ASSISTANT, text = "[local_path_redacted]"),
                TranscriptItem(id = "a2", kind = TranscriptKind.ASSISTANT, text = "已完成"),
            )
        val blocks = groupTranscript(items)
        assertEquals(2, blocks.size)
        assertEquals(listOf("u1", "a2"), blocks.map { (it as ConversationBlock.Single).item.id })
    }

    // ---------------------------------------------------------------------
    // A repeated prompt is confirmed by count, never by text
    // ---------------------------------------------------------------------

    @Test
    fun `a repeated prompt is confirmed strictly by row count threshold, never by earlier text`() {
        assertFalse(optimisticPromptLanded(neededUserRows = 3, userRowCount = 2))
        assertTrue(optimisticPromptLanded(neededUserRows = 3, userRowCount = 3))
        assertFalse(optimisticPromptLanded(neededUserRows = 5, userRowCount = 4))
        assertTrue(optimisticPromptLanded(neededUserRows = 5, userRowCount = 5))
        assertTrue(optimisticPromptLanded(neededUserRows = 5, userRowCount = 9))
        assertTrue(optimisticPromptLanded(neededUserRows = 0, userRowCount = 0))
    }

    @Test
    fun `two prompts sent in the same frame get distinct thresholds`() {
        // Both sends read the same on-screen count, so only the queue term can
        // keep them apart: sharing a threshold would let one landed row confirm
        // both, which is the same "one row, two bubbles gone" defect.
        val first = nextOptimisticPromptNeeded(pending = emptyList(), userRowCount = 1)
        val second = nextOptimisticPromptNeeded(pending = listOf(first), userRowCount = 1)
        assertEquals(2, first)
        assertEquals(3, second)

        // One landed row retires the first bubble and only the first.
        assertTrue(optimisticPromptLanded(first, userRowCount = 2))
        assertFalse(optimisticPromptLanded(second, userRowCount = 2))
        assertTrue(optimisticPromptLanded(second, userRowCount = 3))
    }

    @Test
    fun `a prompt queued behind another does not jump ahead of it`() {
        // The transcript already had one user row when the first prompt was
        // sent and no new row has landed since; a second send must still wait
        // its turn even though the on-screen count now exceeds the first
        // threshold.
        val first = nextOptimisticPromptNeeded(pending = emptyList(), userRowCount = 1)
        val second = nextOptimisticPromptNeeded(pending = listOf(first), userRowCount = 3)
        assertEquals(2, first)
        assertEquals(4, second)
    }

    // ---------------------------------------------------------------------
    // Dispatched-but-unanswered prompts and the identity handover
    // ---------------------------------------------------------------------

    private fun unansweredPrompt(clientId: String, text: String): RemoteCommandRecord =
        RemoteCommandRecord.parse(
            JSONObject()
                .put(
                    "command",
                    JSONObject()
                        .put("client_cmd_id", clientId)
                        .put("hub_session_id", "hub-one")
                        .put("host_generation", "generation-one")
                        .put(
                            "command",
                            JSONObject()
                                .put("action", "send_prompt")
                                .put("text", text),
                        ),
                )
                .put("receipt", JSONObject.NULL),
        )

    @Test
    fun `a dispatched prompt shows before its turn opens`() {
        val items =
            buildTranscript(
                emptyList(),
                listOf(unansweredPrompt("cmd-1", "你好")),
                "hub-one",
            )

        assertEquals(1, items.size)
        assertEquals(TranscriptKind.USER, items.first().kind)
        assertEquals("你好", items.first().text)
    }

    @Test
    fun `the answered prompt appears once the receipt names its turn`() {
        // The dispatcher's row exists only while the receipt is missing, and
        // the answered row exists only once it arrives — both keyed off the
        // same record, so a prompt is never drawn twice.
        val turnStarted =
            envelope(
                "turn/started",
                JSONObject().put("turn", JSONObject().put("id", "turn-9")),
                cursor = 3,
            )

        val pendingOnly =
            buildTranscript(
                listOf(turnStarted),
                listOf(unansweredPrompt("cmd-1", "你好")),
                "hub-one",
            )
        assertEquals(1, pendingOnly.size)
        assertEquals("pending:cmd-1", pendingOnly.first().id)

        val answered =
            buildTranscript(
                listOf(turnStarted),
                listOf(promptCommand("turn-9", "你好")),
                "hub-one",
            )
        assertEquals(1, answered.size)
        assertEquals("你好", answered.first().text)
        assertEquals("user:turn-9", answered.first().id)
    }

    @Test
    fun `unanswered prompt does not duplicate a live userMessage already arrived via SSE`() {
        val liveUser =
            completed(
                JSONObject()
                    .put("id", "item-u1")
                    .put("type", "userMessage")
                    .put("text", "你好"),
                cursor = 1,
            )
        val items =
            buildTranscript(
                listOf(liveUser),
                listOf(unansweredPrompt("cmd-1", "你好")),
                "hub-one",
                live = true,
            )

        assertEquals(1, items.count { it.kind == TranscriptKind.USER })
        assertEquals("你好", items.single().text)
    }

    @Test
    fun `antigravity multi-turn deltas with bare itemId stay in separate bubbles`() {
        val events =
            listOf(
                envelope("turn/started", JSONObject().put("turn", JSONObject().put("id", "turn-1")), cursor = 1),
                delta("antigravity_msg", "第一轮回复", cursor = 2),
                envelope("turn/completed", JSONObject().put("turn", JSONObject().put("id", "turn-1")), cursor = 3),
                envelope("turn/started", JSONObject().put("turn", JSONObject().put("id", "turn-2")), cursor = 4),
                delta("antigravity_msg", "第二轮回复", cursor = 5),
                envelope("turn/completed", JSONObject().put("turn", JSONObject().put("id", "turn-2")), cursor = 6),
            )
        val assistants =
            buildTranscript(events, emptyList(), "hub-one").filter { it.kind == TranscriptKind.ASSISTANT }
        assertEquals(listOf("第一轮回复", "第二轮回复"), assistants.map { it.text })
    }

    @Test
    fun `unseeded optimistic prompt settles when live userMessage already arrived`() {
        val liveUser = TranscriptItem(id = "item-u1", kind = TranscriptKind.USER, text = "检查状态", history = false)
        val prompt =
            OptimisticPrompt(
                id = "opt-1",
                text = "检查状态",
                neededUserRows = 1,
                clientCmdId = "cmd-1",
                createdUnseeded = true,
            )
        val pending =
            filterPendingOptimisticPrompts(
                prompts = listOf(prompt),
                baseConversation = listOf(liveUser),
                commands = listOf(unansweredPrompt("cmd-1", "检查状态")),
                seeded = false,
            )
        assertTrue(pending.isEmpty())
        assertEquals(1, countAlreadyLandedUnseededLiveMatches(listOf(prompt), listOf(liveUser)))
    }

    @Test
    fun `running tool card settles to completed once session is no longer active`() {
        val events =
            listOf(
                envelope(
                    "item/started",
                    JSONObject().put(
                        "item",
                        JSONObject()
                            .put("id", "agy_tool_1_1")
                            .put("type", "commandExecution")
                            .put("name", "run_command")
                            .put("status", "running"),
                    ),
                    cursor = 1,
                ),
            )
        val whileLive = buildTranscript(events, emptyList(), "hub-one", live = true)
        assertEquals(ToolState.RUNNING, whileLive.single { it.kind == TranscriptKind.TOOL }.state)

        val onceIdle = buildTranscript(events, emptyList(), "hub-one", live = false)
        assertEquals(ToolState.COMPLETED, onceIdle.single { it.kind == TranscriptKind.TOOL }.state)
    }

    @Test
    fun `codex native userMessage is deduplicated against turn_started command prompt`() {
        val cmd = promptCommand("turn-42", "检查移动端布局", clientId = "cmd-codex-1", generation = "gen-1", hubId = "hub-1")
        val events =
            listOf(
                envelope("turn/started", JSONObject().put("turn", JSONObject().put("id", "turn-42")), cursor = 1),
                envelope(
                    "item/completed",
                    JSONObject().put("turnId", "turn-42").put("item", JSONObject().put("id", "item-user-42").put("type", "userMessage").put("text", "检查移动端布局")),
                    cursor = 2,
                ),
                envelope(
                    "item/completed",
                    JSONObject().put("turnId", "turn-42").put("item", JSONObject().put("id", "item-agent-42").put("type", "agentMessage").put("text", "布局正常")),
                    cursor = 3,
                ),
            )
        val userRows = buildTranscript(events, listOf(cmd), "hub-1").filter { it.kind == TranscriptKind.USER }
        assertEquals(1, userRows.size)
        assertEquals("检查移动端布局", userRows.single().text)
    }

    @Test
    fun `history snapshot preserves thinking blocks and splits tool result markers and diffs`() {
        val itemsArray =
            JSONArray()
                .put(JSONObject().put("role", "user").put("kind", "message").put("text", "完善反重力"))
                .put(JSONObject().put("role", "assistant").put("kind", "thinking").put("text", "先分析 ConnectRPC 协议。"))
                .put(
                    JSONObject()
                        .put("role", "assistant")
                        .put("kind", "tool")
                        .put("label", "edit_file · daemon.rs")
                        .put("text", "--- a/daemon.rs\n+++ b/daemon.rs\n@@ -1 +1 @@\n-old\n+new\n\n〔结果〕\nEdited file.")
                        .put("status", "completed"),
                )
                .put(JSONObject().put("role", "assistant").put("kind", "thinking").put("text", "协议验证通过。"))
                .put(JSONObject().put("role", "assistant").put("kind", "message").put("text", "已完成改造。"))

        val transcript = buildTranscript(listOf(history(itemsArray, cursor = 10)), emptyList(), "hub-agy")
        assertEquals(4, transcript.size)
        assertEquals("<think>先分析 ConnectRPC 协议。</think>", transcript[1].text)
        assertEquals("edit_file · daemon.rs", transcript[2].title)
        assertEquals("--- a/daemon.rs\n+++ b/daemon.rs\n@@ -1 +1 @@\n-old\n+new", transcript[2].command)
        assertEquals("Edited file.", transcript[2].output)
        assertEquals("<think>协议验证通过。</think>\n\n已完成改造。", transcript[3].text)
    }

    @Test
    fun `live codex reasoning deltas, command output deltas, and fileChange changes fold cleanly`() {
        val events =
            listOf(
                envelope("turn/started", JSONObject().put("turn", JSONObject().put("id", "t1")), cursor = 1),
                envelope("item/reasoning/summaryTextDelta", JSONObject().put("itemId", "r1").put("delta", "分析 "), cursor = 2),
                envelope("item/reasoning/summaryTextDelta", JSONObject().put("itemId", "r1").put("delta", "SQLite"), cursor = 3),
                started(JSONObject().put("id", "c1").put("type", "commandExecution").put("command", "cargo test"), cursor = 4),
                envelope("item/commandExecution/outputDelta", JSONObject().put("itemId", "c1").put("delta", "ok\n"), cursor = 5),
                completed(
                    JSONObject()
                        .put("id", "f1")
                        .put("type", "fileChange")
                        .put("status", "completed")
                        .put("changes", JSONArray().put(JSONObject().put("path", "src/codex.rs").put("diff", "@@ -1,1 +1,2 @@\n use std;\n+use serde;"))),
                    cursor = 6,
                ),
                envelope("turn/completed", JSONObject().put("turn", JSONObject().put("id", "t1").put("status", "completed")), cursor = 7),
            )
        val transcript = buildTranscript(events, emptyList(), "hub-codex")
        assertEquals(3, transcript.size)
        assertEquals("<think>分析 SQLite</think>", transcript[0].text)
        assertEquals("ok\n", transcript[1].output)
        assertEquals(ToolState.COMPLETED, transcript[1].state)
        assertEquals("文件修改 · codex.rs", transcript[2].title)
        assertTrue(transcript[2].command.orEmpty().startsWith("--- a/src/codex.rs"))
    }

    @Test
    fun `buildTranscript ignores prior-generation accepted prompts and renders current-generation streaming prompt`() {
        val oldCommands =
            listOf(
                promptCommand("turn-old-1", "你好", clientId = "cmd-old-1", generation = "gen-1", hubId = "hub-1"),
                promptCommand("turn-old-2", "你好", clientId = "cmd-old-2", generation = "gen-1", hubId = "hub-1"),
            )
        assertTrue(buildTranscript(emptyList(), oldCommands, "hub-1", hostGeneration = "gen-2").isEmpty())

        val snapshot =
            history(
                JSONArray()
                    .put(JSONObject().put("kind", "message").put("role", "user").put("text", "你好"))
                    .put(JSONObject().put("kind", "message").put("role", "assistant").put("text", "昨天回复")),
                cursor = 10,
                generation = "gen-2",
                hubSessionId = "hub-1",
            )
        val events =
            listOf(
                snapshot,
                envelope("turn/started", JSONObject().put("turn", JSONObject().put("id", "turn-new")), cursor = 11, generation = "gen-2", hubSessionId = "hub-1"),
                envelope("item/completed", JSONObject().put("item", JSONObject().put("id", "u-new").put("type", "userMessage").put("text", "你好")), cursor = 12, generation = "gen-2", hubSessionId = "hub-1"),
                envelope("item/completed", JSONObject().put("item", JSONObject().put("id", "a-new").put("type", "agentMessage").put("text", "今天回复")), cursor = 13, generation = "gen-2", hubSessionId = "hub-1"),
                envelope("turn/completed", JSONObject().put("turn", JSONObject().put("id", "turn-new")), cursor = 14, generation = "gen-2", hubSessionId = "hub-1"),
            )
        val items =
            buildTranscript(
                events,
                oldCommands + promptCommand("turn-new", "你好", clientId = "cmd-new", generation = "gen-2", hubId = "hub-1"),
                "hub-1",
                hostGeneration = "gen-2",
            )
        assertEquals(TranscriptKind.ASSISTANT, items.last().kind)
        assertEquals("今天回复", items.last().text)
        assertEquals(2, items.count { it.kind == TranscriptKind.USER })

        val receiptEv =
            RemoteEvent(
                cursor = 20,
                runnerId = "r1",
                payload =
                    JSONObject()
                        .put("type", "receipt")
                        .put(
                            "receipt",
                            JSONObject()
                                .put("client_cmd_id", "cmd-live")
                                .put("status", "accepted")
                                .put(
                                    "result",
                                    JSONObject()
                                        .put("binding", JSONObject().put("host_generation", "gen-2"))
                                        .put("turn", JSONObject().put("id", "turn-live")),
                                ),
                        ),
            )
        val liveSnap =
            history(
                JSONArray().put(JSONObject().put("kind", "message").put("role", "assistant").put("text", "历史回复")),
                cursor = 21,
                generation = "gen-2",
                hubSessionId = "hub-1",
            )
        val liveItems =
            buildTranscript(
                listOf(receiptEv, liveSnap),
                listOf(promptCommand("turn-live", "你好", clientId = "cmd-live", generation = "gen-2", hubId = "hub-1")),
                "hub-1",
                live = true,
                hostGeneration = "gen-2",
            )
        assertEquals(2, liveItems.size)
        assertEquals("user:turn-live", liveItems.last().id)
        assertEquals("你好", liveItems.last().text)
        assertTrue(liveItems.last().streaming)
    }

    @Test
    fun `bare claude_msg and claude_thinking are turn-scoped across multiple turns`() {
        val events =
            listOf(
                envelope("turn/started", JSONObject().put("turn", JSONObject().put("id", "turn-1")), cursor = 1),
                envelope("item/reasoning/delta", JSONObject().put("itemId", "claude_thinking").put("delta", "思考一"), cursor = 2),
                delta("claude_msg", "回答一", cursor = 3),
                envelope("turn/completed", JSONObject().put("turn", JSONObject().put("id", "turn-1")), cursor = 4),
                envelope("turn/started", JSONObject().put("turn", JSONObject().put("id", "turn-2")), cursor = 5),
                envelope("item/reasoning/delta", JSONObject().put("itemId", "claude_thinking").put("delta", "思考二"), cursor = 6),
                delta("claude_msg", "回答二", cursor = 7),
                envelope("turn/completed", JSONObject().put("turn", JSONObject().put("id", "turn-2")), cursor = 8),
            )
        val full = buildTranscript(events, emptyList(), "hub-1")
        assertEquals(listOf("turn-1:claude_thinking", "turn-1:claude_msg", "turn-2:claude_thinking", "turn-2:claude_msg"), full.map { it.id })
        assertEquals("回答一", full[1].text)
        assertEquals("回答二", full[3].text)

        val fold = IncrementalTranscriptFold()
        var last = emptyList<TranscriptItem>()
        for (i in 1..events.size) {
            last = fold.update(events.take(i), emptyList(), "hub-1", live = i < events.size)
        }
        assertEquals(full, last)
    }

    @Test
    fun `commandExecution nested input command and explicit json nulls in snapshots and events are handled cleanly`() {
        val nestedCmd =
            completed(
                JSONObject()
                    .put("id", "cmd-input-1")
                    .put("type", "commandExecution")
                    .put("input", JSONObject().put("command", "git status --short"))
                    .put("status", "completed"),
                cursor = 1,
            )
        assertEquals("git status --short", buildTranscript(listOf(nestedCmd), emptyList(), "hub-1").single().command)

        val nullSnap =
            history(
                JSONArray().put(
                    JSONObject()
                        .put("kind", "message")
                        .put("role", "assistant")
                        .put("text", JSONObject.NULL)
                        .put("content", "真实正文")
                        .put("label", JSONObject.NULL),
                ),
                cursor = 2,
            )
        assertEquals("真实正文", buildTranscript(listOf(nullSnap), emptyList(), "hub-1").single().text)

        val nullEvents =
            listOf(
                completed(
                    JSONObject()
                        .put("id", "r-1")
                        .put("type", "reasoning")
                        .put("failureReason", JSONObject.NULL)
                        .put("text", "真实思考内容"),
                    cursor = 1,
                ),
                completed(
                    JSONObject()
                        .put("id", "fc-1")
                        .put("type", "fileChange")
                        .put("path", JSONObject.NULL)
                        .put("diff", JSONObject.NULL)
                        .put("patch", "@@ -1 +1 @@\n-old\n+new")
                        .put("output", JSONObject.NULL)
                        .put("status", JSONObject.NULL),
                    cursor = 2,
                ),
            )
        val parsedNulls = buildTranscript(nullEvents, emptyList(), "hub-1")
        assertEquals("<think>真实思考内容</think>", parsedNulls[0].text)
        assertFalse(parsedNulls[0].text.contains("null"))
        assertEquals("@@ -1 +1 @@\n-old\n+new", parsedNulls[1].command)
        assertNull(parsedNulls[1].output)
        assertEquals(ToolState.COMPLETED, parsedNulls[1].state)

        val nullStatusCmd =
            RemoteCommandRecord(
                command = JSONObject().put("client_cmd_id", "cmd-null-status").put("command", JSONObject().put("action", "send_prompt").put("text", "hi")),
                receipt = JSONObject().put("status", JSONObject.NULL),
            )
        val outcome = evaluateRejectedCommands(listOf(nullStatusCmd), emptySet(), announceErrors = true)
        assertTrue(outcome.newIds.isEmpty())
        assertNull(outcome.errorMessage)
    }

    @Test
    fun `dehydrated send_prompt command backfills images from live userMessage and strips duplicate tag`() {
        val tinyPngB64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="
        val detailJson =
            """{"cursor":30,"commands":[{"command":{"client_cmd_id":"c1","hub_session_id":"h1","host_generation":"g1","command":{"action":"send_prompt","text":"看这张图","attachments":[{"name":"photo.png","media_type":"image/png","encoding":"base64","data":""}]}},"receipt":{"status":"accepted","result":{"turn":{"id":"t1"}}}}]}"""
        val detail = SessionDetailFastParser.parseSessionDetailBytes(detailJson.toByteArray(Charsets.UTF_8))
        val turnStarted =
            RemoteEventFastParser.parseSseFrameJson(
                """{"cursor":31,"runner_id":"r1","payload":{"type":"event","event":{"hub_session_id":"h1","host_generation":"g1","seq":1,"kind":"turn/started","raw":{"params":{"turn":{"id":"t1"}}}}}}""",
                "remote",
                31L,
            )?.second!!
        val userMsg =
            RemoteEventFastParser.parseSseFrameJson(
                """{"cursor":32,"runner_id":"r1","payload":{"type":"event","event":{"hub_session_id":"h1","host_generation":"g1","seq":2,"kind":"item/completed","raw":{"params":{"turnId":"t1","item":{"type":"userMessage","id":"u1","text":"看这张图","images":[{"media_type":"image/png","data":"$tinyPngB64","name":"photo.png"}]}}}}}}""",
                "remote",
                32L,
            )?.second!!
        val transcript = buildTranscript(listOf(turnStarted, userMsg), detail.commands, "h1")
        assertEquals(1, transcript.size)
        assertEquals("看这张图", transcript[0].text)
        assertEquals(listOf(MessageImageData("image/png", tinyPngB64, "photo.png")), transcript[0].images)
    }
}
