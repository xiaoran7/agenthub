package com.agentplatform.mobile.ui

import androidx.compose.ui.graphics.Color
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The markdown splitter runs on every streaming delta, so it must produce the
 * same segments whether it parses the whole message or extends the previous
 * result. These tests pin that equivalence.
 */
class MarkdownSegmentTest {
    @Test
    fun `plain text is a single segment without touching the fence pattern`() {
        val segments = parseMarkdownSegments("第一行\n第二行")

        assertEquals(1, segments.size)
        assertFalse(segments[0].isCodeBlock)
        assertEquals("第一行\n第二行", segments[0].text)
    }

    @Test
    fun `a closed fence splits text and code`() {
        val segments = parseMarkdownSegments("看这里：\n```kotlin\nval x = 1\n```\n结束")

        assertEquals(3, segments.size)
        assertFalse(segments[0].isCodeBlock)
        assertTrue(segments[1].isCodeBlock)
        assertEquals("kotlin", segments[1].language)
        assertEquals("val x = 1\n", segments[1].text)
        assertEquals("\n结束", segments[2].text)
    }

    @Test
    fun `appending a plain delta extends the previous segment`() {
        val cache = MarkdownSegmentCache()
        val first = cache.update("正在检查")
        val second = cache.update("正在检查文件")

        assertEquals(1, second.size)
        assertEquals("正在检查文件", second[0].text)
        assertEquals("正在检查", first[0].text)
    }

    @Test
    fun `a fence split across deltas is still recognised`() {
        val cache = MarkdownSegmentCache()
        cache.update("结果：\n``")
        cache.update("结果：\n```python\nprint(1)\n```")

        val segments = cache.update("结果：\n```python\nprint(1)\n```\n完成")
        assertEquals(3, segments.size)
        assertTrue(segments[1].isCodeBlock)
        assertEquals("python", segments[1].language)
        assertEquals("\n完成", segments[2].text)
    }

    @Test
    fun `text after an open code block starts a new plain segment`() {
        val cache = MarkdownSegmentCache()
        cache.update("```sh\necho 1\n```")
        val full = "```sh\necho 1\n```\n解释"
        val segments = cache.update(full)

        assertEquals(2, segments.size)
        assertEquals("解释", segments[1].text.trim())
        // The whole point of the incremental path: it must agree with a full
        // parse, otherwise it is a rendering bug waiting to happen.
        assertEquals(parseMarkdownSegments(full), segments)
    }

    @Test
    fun `a rewritten message falls back to a full parse`() {
        val cache = MarkdownSegmentCache()
        cache.update("草稿答案")
        val segments = cache.update("最终答案 `inline`")

        assertEquals(1, segments.size)
        assertEquals("最终答案 `inline`", segments[0].text)
    }

    @Test
    fun `multiple deltas after a closed code block extend incrementally`() {
        val cache = MarkdownSegmentCache()
        cache.update("前置文本\n```ts\nconst a = 1\n```")
        val step1 = cache.update("前置文本\n```ts\nconst a = 1\n```\n第一段解释")
        val step2 = cache.update("前置文本\n```ts\nconst a = 1\n```\n第一段解释，继续补充")

        assertEquals(3, step1.size)
        assertEquals(3, step2.size)
        assertFalse(step2[0].isCodeBlock)
        assertTrue(step2[1].isCodeBlock)
        assertFalse(step2[2].isCodeBlock)
        assertEquals("\n第一段解释，继续补充", step2[2].text)
        assertEquals(parseMarkdownSegments("前置文本\n```ts\nconst a = 1\n```\n第一段解释，继续补充"), step2)
    }

    @Test
    fun `streaming unclosed code fences and split language tags parse incrementally`() {
        val cache1 = MarkdownSegmentCache()
        val s1 = cache1.update("说明：\n```kotlin\nval a = 1")
        val s2 = cache1.update("说明：\n```kotlin\nval a = 1\nval b = 2")
        assertEquals(2, s1.size)
        assertTrue(s1[1].isCodeBlock)
        assertTrue(s1[1].unclosed)
        assertEquals(parseMarkdownSegments("说明：\n```kotlin\nval a = 1\nval b = 2"), s2)

        val cache2 = MarkdownSegmentCache()
        val split1 = cache2.update("如下：\n```kot")
        assertEquals(1, split1.size)
        assertFalse(split1[0].isCodeBlock)
        val full = "如下：\n```kotlin\nval x = 1"
        val split2 = cache2.update(full)
        assertEquals(parseMarkdownSegments(full), split2)
        assertEquals(2, split2.size)
        assertTrue(split2[1].isCodeBlock)
        assertEquals("kotlin", split2[1].language)
        assertTrue(split2[1].unclosed)
    }

    @Test
    fun `inline markdown, table cells, and standalone HTML comments handle nested syntax and fences`() {
        val rendered =
            parseInlineMarkdown(
                text = "**`#6004`（你）**  **`1.0.0`**  `dingyu2006` (`瑜`)",
                codeBg = Color.LightGray,
                codeColor = Color.Blue,
                linkColor = Color.Blue,
            )
        val plain = rendered.text
        assertFalse("backticks leaked: $plain", plain.contains('`'))
        assertFalse("asterisks leaked: $plain", plain.contains("**"))
        assertTrue(plain.contains("#6004") && plain.contains("（你）") && plain.contains("1.0.0") && plain.contains("dingyu2006") && plain.contains("瑜"))
        assertTrue(rendered.spanStyles.isNotEmpty())

        assertEquals(
            listOf("**`#6004`（你）**", "`a | b`", "foo | bar"),
            splitTableCells("| **`#6004`（你）** | `a | b` | foo \\| bar |"),
        )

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
        assertFalse(cleaned.contains("GOAL_COMPLETE"))
        assertTrue(cleaned.contains("<!-- keep inside fence -->"))
        assertTrue(cleaned.contains("完成本地提交。"))
    }
}
