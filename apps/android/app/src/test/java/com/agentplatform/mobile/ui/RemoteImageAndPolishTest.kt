package com.agentplatform.mobile.ui

import com.agentplatform.mobile.data.GatewayException
import com.agentplatform.mobile.data.MessageImageData
import com.agentplatform.mobile.data.RemoteEventFastParser
import com.agentplatform.mobile.data.SessionDetailFastParser
import com.agentplatform.mobile.data.describeGatewayError
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test

class RemoteImageAndPolishTest {

    @Test
    fun `formatToolActionPhrase filters redacted path placeholders and falls back to clean label`() {
        val redactedRead =
            TranscriptItem(
                id = "t1",
                kind = TranscriptKind.TOOL,
                title = "read_file: [local_path_redacted]",
                command = """{"Path":"[local_path_redacted]"}""",
                state = ToolState.RUNNING,
            )
        assertEquals("Reading files", formatToolActionPhrase(redactedRead))

        val descFallbackRead =
            TranscriptItem(
                id = "t2",
                kind = TranscriptKind.TOOL,
                title = "read_file",
                command = """{"Path":"[local_path_redacted]"}""",
                description = "RemoteChrome.kt",
                state = ToolState.RUNNING,
            )
        assertEquals("Reading RemoteChrome.kt", formatToolActionPhrase(descFallbackRead))

        val redactedEdit =
            TranscriptItem(
                id = "t3",
                kind = TranscriptKind.TOOL,
                title = "文件修改 · （本机路径已隐藏）",
                state = ToolState.RUNNING,
            )
        assertEquals("Editing files", formatToolActionPhrase(redactedEdit))
    }

    @Test
    fun `formatBackgroundTasksLabel prefixes background when foreground status is also visible`() {
        val bgTask =
            TranscriptItem(
                id = "bg1",
                kind = TranscriptKind.TOOL,
                title = "search_web",
                description = "agenthub docs",
                state = ToolState.RUNNING,
                background = true,
            )
        assertEquals("Searching agenthub docs", formatBackgroundTasksLabel(listOf(bgTask), prefixBackground = false))
        assertEquals("后台 · Searching agenthub docs", formatBackgroundTasksLabel(listOf(bgTask), prefixBackground = true))
    }

    @Test
    fun `stripStandaloneHtmlComments removes sentinel lines outside code fences only`() {
        val input =
            """
            完成本地提交。
            <!-- GOAL_COMPLETE -->

            ```html
            <!-- keep inside fence -->
            <div>ok</div>
            ```
            """.trimIndent()
        val cleaned = stripStandaloneHtmlComments(input)
        assertTrue(!cleaned.contains("GOAL_COMPLETE"))
        assertTrue(cleaned.contains("<!-- keep inside fence -->"))
        assertTrue(cleaned.contains("完成本地提交。"))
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

        val transcript =
            buildTranscript(
                events = listOf(snapEvent!!, liveUserEvent!!),
                commands = emptyList(),
                hubSessionId = "h1",
                live = false,
            )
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

    @Test
    fun `describeGatewayError maps daemon interaction errors to friendly Chinese copy`() {
        val msg1 = describeGatewayError(GatewayException(409, "control_response_failed"))
        assertTrue(msg1.contains("桌面端未接受"))
        val msg2 = describeGatewayError(GatewayException(409, "pending_request_not_found"))
        assertTrue(msg2.contains("已失效"))
        val msg3 = describeGatewayError(GatewayException(400, "invalid_daemon_request_id"))
        assertTrue(msg3.contains("已失效"))
    }

    @Test
    fun `streaming HTML sentinel comment split across deltas is stripped without poisoning flatten cache`() {
        val cache = TranscriptFlattenCache()
        val chunks = listOf("完成本地提交。\n", "<!-- ", "GOAL_COMPLETE", " --", ">")
        var acc = ""
        var lastRows: List<TranscriptRow> = emptyList()
        for (idx in chunks.indices) {
            val prev = acc
            acc += chunks[idx]
            val item =
                TranscriptItem(
                    id = "a1",
                    kind = TranscriptKind.ASSISTANT,
                    text = acc,
                    streaming = idx < chunks.lastIndex,
                ).also { it.fastAppendedFrom = prev.ifEmpty { null } }
            lastRows = cache.flatten(listOf(ConversationBlock.Single(item))).rows
        }
        val proseTexts =
            lastRows.filterIsInstance<TranscriptRow.AssistantBlockRow>()
                .mapNotNull { (it.block as? MarkdownDisplayBlock.ProseChunk)?.text }
        assertTrue(proseTexts.any { it.contains("完成本地提交。") })
        assertTrue(proseTexts.none { it.contains("GOAL_COMPLETE") })
    }

    @Test
    fun `assistant images flatten into AssistantImagesRow and SVG payloads are rejected`() {
        val tinyPngB64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="
        val svgFrameJson =
            """{"cursor":20,"runner_id":"r1","payload":{"type":"event","event":{"hub_session_id":"h1","host_generation":"g1","seq":1,"kind":"history/snapshot","raw":{"params":{"items":[{"kind":"message","role":"assistant","text":"<think>推理</think>","images":[{"media_type":"image/svg+xml","data":"PHN2Zz48L3N2Zz4=","name":"bad.svg"},{"media_type":"image/png","data":"$tinyPngB64","name":"chart.png"}]}]}}}}}"""
        val ev = RemoteEventFastParser.parseSseFrameJson(svgFrameJson, "remote", 20L)?.second
        assertNotNull(ev)
        val transcript = buildTranscript(listOf(ev!!), emptyList(), "h1")
        assertEquals(1, transcript.size)
        assertEquals(listOf(MessageImageData("image/png", tinyPngB64, "chart.png")), transcript[0].images)

        val blocks = IncrementalTranscriptGrouper().group(transcript)
        val rows = TranscriptFlattenCache().flatten(blocks).rows
        val imgRow = rows.filterIsInstance<TranscriptRow.AssistantImagesRow>().singleOrNull()
        assertNotNull(imgRow)
        assertEquals("chart.png", imgRow!!.images.single().name)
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
