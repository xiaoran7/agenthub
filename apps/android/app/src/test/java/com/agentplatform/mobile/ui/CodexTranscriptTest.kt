package com.agentplatform.mobile.ui

import com.agentplatform.mobile.data.RemoteEvent
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Test

class CodexTranscriptTest {
    private val citation =
        listOf(
            "<oai-mem-citation>",
            "<citation_entries>",
            "MEMORY.md:1-2|note=[example]",
            "</citation_entries>",
            "<rollout_ids>",
            "</rollout_ids>",
            "</oai-mem-citation>",
        ).joinToString("\n")

    @Test
    fun hidesHistoricalCitationSuffixOnlyFromAssistantMessages() {
        fun message(role: String, text: String): JSONObject =
            JSONObject().put("kind", "message").put("role", role).put("text", text)

        val fencedExample = "```xml\n$citation\n```"
        val openFence = "````xml\n```\n$citation"
        val openTildeFence = "  ~~~xml\n$citation"
        val history =
            JSONArray()
                .put(message("user", citation))
                .put(message("assistant", "已完成。\n\n$citation"))
                .put(message("assistant", citation))
                .put(message("assistant", fencedExample))
                .put(message("assistant", openFence))
                .put(message("assistant", openTildeFence))
                .put(message("assistant", "$fencedExample\n\n$citation"))
                .put(message("assistant", "$citation\n普通正文"))
        val items = buildTranscript(
            listOf(event(1, "history/snapshot", JSONObject().put("items", history))),
            emptyList(),
            "memory-history",
        )
        assertEquals(
            listOf(citation, "已完成。", fencedExample, openFence, openTildeFence, fencedExample, "$citation\n普通正文"),
            items.map { it.text },
        )
    }

    @Test
    fun hidesSplitCitationDeltasWithoutChangingTheIncrementalFold() {
        val turn = JSONObject().put("turn", JSONObject().put("id", "t1"))
        val prefix = listOf(event(1, "turn/started", turn))
        val deltas = listOf("已完成。\n\n<", "oa", "i-mem", citation.removePrefix("<oai-mem"))
            .mapIndexed { index, part -> delta(index.toLong() + 2, part) }
        val finish = event(6, "turn/completed", turn)
        val fold = IncrementalTranscriptFold()
        for (count in 1..deltas.size) {
            val visible = fold.update(prefix + deltas.take(count), emptyList(), "memory-live", true)
            assertEquals("已完成。", visible.last().text)
        }
        assertEquals("已完成。", fold.update(prefix + deltas + finish, emptyList(), "memory-live", false).last().text)
    }

    @Test
    fun retainsPartialTagsInsideFencesAndRestoresOrdinaryMarkup() {
        val turn = JSONObject().put("turn", JSONObject().put("id", "t1"))
        val prefix = listOf(event(1, "turn/started", turn))
        val fenced = prefix + delta(2, "```xml\n<oa")
        val plain = prefix + delta(2, "Example\n<")
        val fold = IncrementalTranscriptFold()

        assertEquals("```xml\n<oa", fold.update(fenced, emptyList(), "fenced", true).last().text)
        assertEquals("Example", fold.update(plain, emptyList(), "plain", true).last().text)
        assertEquals("Example\n<ordinary>", fold.update(plain + delta(3, "ordinary>"), emptyList(), "plain", true).last().text)
    }

    private fun delta(cursor: Long, text: String): RemoteEvent =
        event(cursor, "item/agentMessage/delta", JSONObject().put("itemId", "m1").put("delta", text))

    private fun event(cursor: Long, kind: String, params: JSONObject): RemoteEvent =
        RemoteEvent(
            cursor,
            "runner-test",
            JSONObject()
                .put("type", "event")
                .put("event", JSONObject().put("kind", kind).put("raw", JSONObject().put("params", params))),
        )
}
