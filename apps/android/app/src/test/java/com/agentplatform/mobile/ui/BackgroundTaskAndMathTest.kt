package com.agentplatform.mobile.ui

import androidx.compose.ui.graphics.Color
import com.agentplatform.mobile.data.RemoteEvent
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class BackgroundTaskAndMathTest {

    @Test
    fun `inline latex renders complexity and greek symbols without touching currency or code`() {
        val rendered = parseInlineMarkdown(
            text = "把冷扫描拖慢成了 \$O(N \\times 8192)\$，价格 \$10 和 \$20 或 \\\$50，代码 `\$O(1)\$`。",
            codeBg = Color.LightGray,
            codeColor = Color.Blue,
            linkColor = Color.Blue,
        ).text
        assertTrue("expected rendered multiplication symbol: $rendered", rendered.contains("O(N × 8192)"))
        assertFalse("raw latex command must not leak: $rendered", rendered.contains("\\times"))
        assertTrue("currency pair must stay literal: $rendered", rendered.contains("\$10 和 \$20"))
        assertTrue("escaped dollar must unescape to literal $: $rendered", rendered.contains("\$50"))
        assertTrue("inline code must stay literal: $rendered", rendered.contains("\$O(1)\$"))
    }

    @Test
    fun `inline paren math and superscripts render cleanly`() {
        val rendered = parseInlineMarkdown(
            text = "复杂度 \\(\\sum_{i=1}^{n} \\alpha_i \\le \\infty\\) 且 \$2^{10}\$",
            codeBg = Color.LightGray,
            codeColor = Color.Blue,
            linkColor = Color.Blue,
        ).text
        assertTrue("expected sum/alpha/le/infty: $rendered", rendered.contains("∑") && rendered.contains("α") && rendered.contains("≤") && rendered.contains("∞"))
        assertTrue("expected exponent content: $rendered", rendered.contains("210"))
        assertFalse("raw delimiters must not leak: $rendered", rendered.contains("\\(") || rendered.contains("\\sum"))
    }

    @Test
    fun `display math fences parse into MathBlock display blocks`() {
        val blocks = parseMarkdownDisplayBlocks(
            "前文说明\n\n$$\nO(N \\times M) = \\frac{1}{2}\n$$\n\n后文说明",
        )
        assertTrue(blocks.any { it is MarkdownDisplayBlock.MathBlock && it.latex.contains("\\frac{1}{2}") })
        val singleLine = parseMarkdownDisplayBlocks("\\[a^2 + b^2 = c^2\\]")
        assertEquals(1, singleLine.size)
        assertTrue(singleLine[0] is MarkdownDisplayBlock.MathBlock)
    }

    @Test
    fun `background running tool stays RUNNING even when turn is not active`() {
        val historyItems = JSONArray()
            .put(
                JSONObject()
                    .put("kind", "tool")
                    .put("role", "assistant")
                    .put("label", "run_command: Run warm Pass 2 benchmark with VM dump")
                    .put("status", "running")
                    .put("background", true)
                    .put(
                        "text",
                        "powershell bench.ps1\n\n〔结果〕\nTool is running as a background task with task id: conv/task-406",
                    ),
            )
            .put(
                JSONObject()
                    .put("kind", "message")
                    .put("role", "assistant")
                    .put("label", "")
                    .put("status", "completed")
                    .put("text", "热启动压测正在运行（约 60 秒），等待结果。"),
            )
        val snap = RemoteEvent.parse(
            JSONObject()
                .put("cursor", 10L)
                .put("runner_id", "r1")
                .put(
                    "payload",
                    JSONObject()
                        .put("type", "event")
                        .put(
                            "event",
                            JSONObject()
                                .put("kind", "history/snapshot")
                                .put("hub_session_id", "h1")
                                .put("raw", JSONObject().put("params", JSONObject().put("items", historyItems))),
                        ),
                ),
        )
        val items = buildTranscript(
            events = listOf(snap),
            commands = emptyList(),
            hubSessionId = "h1",
            live = false,
        )
        val bgTool = items.first { it.kind == TranscriptKind.TOOL }
        assertEquals(ToolState.RUNNING, bgTool.state)
        assertTrue(bgTool.background)

        val blocks = groupTranscript(items)
        val runningBg = extractRunningBackgroundTasks(blocks)
        assertEquals(1, runningBg.size)
        assertEquals("run_command: Run warm Pass 2 benchmark with VM dump", runningBg[0].title)
    }

    @Test
    fun liveCodexBackgroundCommandItemCompletedStaysRunningUntilClosed() {
        val launch = RemoteEvent.parse(
            JSONObject()
                .put("cursor", 11L)
                .put("runner_id", "r1")
                .put(
                    "payload",
                    JSONObject()
                        .put("type", "event")
                        .put(
                            "event",
                            JSONObject()
                                .put("kind", "item/completed")
                                .put("hub_session_id", "h-cx")
                                .put(
                                    "raw",
                                    JSONObject().put(
                                        "params",
                                        JSONObject()
                                            .put("turnId", "t1")
                                            .put("itemId", "cmd-cx-1")
                                            .put(
                                                "item",
                                                JSONObject()
                                                    .put("id", "cmd-cx-1")
                                                    .put("type", "commandExecution")
                                                    .put("command", "cargo bench")
                                                    .put("status", "completed")
                                                    .put("aggregatedOutput", "Process running with session ID 9001"),
                                            ),
                                    ),
                                ),
                        ),
                ),
        )
        val runningItems = buildTranscript(
            events = listOf(launch),
            commands = emptyList(),
            hubSessionId = "h-cx",
            live = false,
        )
        val bg = runningItems.first { it.id == "cmd-cx-1" }
        assertEquals(ToolState.RUNNING, bg.state)
        assertTrue(bg.background)

        val close = RemoteEvent.parse(
            JSONObject()
                .put("cursor", 12L)
                .put("runner_id", "r1")
                .put(
                    "payload",
                    JSONObject()
                        .put("type", "event")
                        .put(
                            "event",
                            JSONObject()
                                .put("kind", "item/completed")
                                .put("hub_session_id", "h-cx")
                                .put(
                                    "raw",
                                    JSONObject().put(
                                        "params",
                                        JSONObject()
                                            .put("turnId", "t1")
                                            .put("itemId", "cmd-cx-1")
                                            .put(
                                                "item",
                                                JSONObject()
                                                    .put("id", "cmd-cx-1")
                                                    .put("type", "commandExecution")
                                                    .put("status", "completed")
                                                    .put("background", false),
                                            ),
                                    ),
                                ),
                        ),
                ),
        )
        val closedItems = buildTranscript(
            events = listOf(launch, close),
            commands = emptyList(),
            hubSessionId = "h-cx",
            live = false,
        )
        val done = closedItems.first { it.id == "cmd-cx-1" }
        assertEquals(ToolState.COMPLETED, done.state)
        assertFalse(done.background)
    }

    @Test
    fun fastParserRespectsExplicitBackgroundFalseEvenWithBgLaunchOutput() {
        val launchJson =
            """{"cursor":21,"runner_id":"r1","payload":{"type":"event","event":{"kind":"item/started","hub_session_id":"h-fp","raw":{"params":{"turnId":"t1","itemId":"cmd-fp-1","item":{"id":"cmd-fp-1","type":"commandExecution","command":"cargo test","status":"running","background":true,"output":"Process running with session ID 4455"}}}}}}"""
        val closeJson =
            """{"cursor":22,"runner_id":"r1","payload":{"type":"event","event":{"kind":"item/completed","hub_session_id":"h-fp","raw":{"params":{"turnId":"t1","itemId":"cmd-fp-1","item":{"id":"cmd-fp-1","type":"commandExecution","command":"cargo test","status":"completed","background":false,"output":"Process running with session ID 4455"}}}}}}"""
        val launchEv =
            com.agentplatform.mobile.data.RemoteEventFastParser.parseSseFrameJson(
                launchJson,
                "remote",
                21L,
            )!!.second!!
        val closeEv =
            com.agentplatform.mobile.data.RemoteEventFastParser.parseSseFrameJson(
                closeJson,
                "remote",
                22L,
            )!!.second!!
        assertTrue(closeEv.parsed != null)
        val running = buildTranscript(listOf(launchEv), emptyList(), "h-fp", live = false)
        assertEquals(ToolState.RUNNING, running.first { it.id == "cmd-fp-1" }.state)
        val closed = buildTranscript(listOf(launchEv, closeEv), emptyList(), "h-fp", live = false)
        val item = closed.first { it.id == "cmd-fp-1" }
        assertEquals(ToolState.COMPLETED, item.state)
        assertFalse(item.background)
    }

    @Test
    fun `completeRunningTools preserves background tasks and extractRunningBackgroundTasks surfaces them`() {
        val fold = TranscriptFoldState(LinkedHashMap())
        fold.put(
            TranscriptItem(
                id = "bg1",
                kind = TranscriptKind.TOOL,
                title = "run_command",
                output = "Tool is running as a background task with task id: conv/task-854",
                state = ToolState.RUNNING,
                background = true,
            ),
        )
        fold.put(
            TranscriptItem(
                id = "fg1",
                kind = TranscriptKind.TOOL,
                title = "run_command",
                output = "ls",
                state = ToolState.RUNNING,
                background = false,
            ),
        )
        fold.completeRunningTools()
        assertEquals(ToolState.RUNNING, fold.byId("bg1")?.state)
        assertEquals(ToolState.COMPLETED, fold.byId("fg1")?.state)

        val blocks = listOf(ConversationBlock.Activity(fold.items.toList()))
        val running = extractRunningBackgroundTasks(blocks)
        assertEquals(1, running.size)
        assertEquals("bg1", running[0].id)
    }
}
