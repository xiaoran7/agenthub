package com.agentplatform.mobile.ui

import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.unit.sp
import java.util.regex.Pattern

data class FormattedSegment(
    val isCodeBlock: Boolean = false,
    val language: String = "",
    val text: String = "",
    val unclosed: Boolean = false,
)

private fun isFenceLangChar(c: Char): Boolean =
    (c in 'a'..'z') || (c in 'A'..'Z') || (c in '0'..'9') || c == '_' || c == '-'

/**
 * Zero-regex single-pass splitter for closed code blocks, trailing streaming
 * (unclosed) code fences, and prose segments.
 */
fun parseMarkdownSegments(content: String): List<FormattedSegment> {
    val firstFence = content.indexOf("```")
    if (firstFence < 0) {
        return if (content.isEmpty()) emptyList() else listOf(FormattedSegment(text = content))
    }
    val n = content.length
    val segments = ArrayList<FormattedSegment>(4)
    var lastIndex = 0
    var searchFrom = firstFence

    while (searchFrom < n) {
        val openIdx = content.indexOf("```", searchFrom)
        if (openIdx < 0) break
        var p = openIdx + 3
        while (p < n && isFenceLangChar(content[p])) p++
        val codeStart =
            when {
                p < n && content[p] == '\n' -> p + 1
                p + 1 < n && content[p] == '\r' && content[p + 1] == '\n' -> p + 2
                else -> -1
            }
        if (codeStart < 0) {
            searchFrom = openIdx + 3
            continue
        }
        val lang = if (p > openIdx + 3) content.substring(openIdx + 3, p) else ""
        val closeIdx = content.indexOf("```", codeStart)
        if (closeIdx >= 0) {
            if (openIdx > lastIndex) {
                segments.add(FormattedSegment(isCodeBlock = false, text = content.substring(lastIndex, openIdx)))
            }
            segments.add(
                FormattedSegment(
                    isCodeBlock = true,
                    language = lang,
                    text = content.substring(codeStart, closeIdx),
                    unclosed = false,
                ),
            )
            lastIndex = closeIdx + 3
            searchFrom = lastIndex
        } else {
            if (openIdx > lastIndex) {
                segments.add(FormattedSegment(isCodeBlock = false, text = content.substring(lastIndex, openIdx)))
            }
            segments.add(
                FormattedSegment(
                    isCodeBlock = true,
                    language = lang,
                    text = content.substring(codeStart),
                    unclosed = true,
                ),
            )
            lastIndex = n
            break
        }
    }

    if (lastIndex < n) {
        segments.add(FormattedSegment(isCodeBlock = false, text = content.substring(lastIndex)))
    }
    return segments
}

class MarkdownSegmentCache {
    private var source: String = ""
    private var segments: List<FormattedSegment> = emptyList()

    fun update(content: String): List<FormattedSegment> {
        if (content == source) return segments
        val appended =
            if (source.isNotEmpty() && content.startsWith(source)) content.substring(source.length)
            else null
        val fenceMayBeSplit =
            appended != null &&
                (
                    (source.endsWith("`") && !source.endsWith("```")) ||
                        appended.startsWith("`") ||
                        source.substringAfterLast('\n').contains("```")
                    )
        segments =
            if (appended != null && !fenceMayBeSplit && !appended.contains("```")) {
                val last = segments.lastOrNull()
                when {
                    last == null -> listOf(FormattedSegment(text = appended))
                    last.isCodeBlock && !last.unclosed ->
                        segments + FormattedSegment(text = appended)
                    else ->
                        segments.dropLast(1) + last.copy(text = last.text + appended)
                }
            } else {
                parseMarkdownSegments(content)
            }
        source = content
        return segments
    }
}

/**
 * Pure inline Markdown parser supporting nested formatting (e.g. bold wrapping
 * inline code `` **`#6004`（你）** ``, italic, strikethrough, multi-backtick code,
 * and links). Unit-testable without a Compose runtime.
 */
internal fun parseInlineMarkdown(
    text: String,
    codeBg: Color,
    codeColor: Color,
    linkColor: Color,
): AnnotatedString {
    if (
        !text.contains('*') &&
        !text.contains('`') &&
        !text.contains('[') &&
        !text.contains("~~") &&
        !text.contains("__") &&
        !text.contains('\\') &&
        !text.contains('$')
    ) {
        return AnnotatedString(text)
    }
    return buildAnnotatedString {
        appendInlineMarkdown(
            text = text,
            start = 0,
            end = text.length,
            codeBg = codeBg,
            codeColor = codeColor,
            linkColor = linkColor,
            depth = 0,
        )
    }
}

private fun AnnotatedString.Builder.appendInlineMarkdown(
    text: String,
    start: Int,
    end: Int,
    codeBg: Color,
    codeColor: Color,
    linkColor: Color,
    depth: Int,
) {
    if (depth > 8) {
        append(text.substring(start, end))
        return
    }
    var i = start
    while (i < end) {
        val ch = text[i]

        // 1a. Inline LaTeX math `\(...\)`
        if (ch == '\\' && i + 1 < end && text[i + 1] == '(') {
            val closeIdx = findClosingParenMath(text, i + 2, end)
            if (closeIdx != -1 && closeIdx > i + 2) {
                appendLatexMath(text.substring(i + 2, closeIdx))
                i = closeIdx + 2
                continue
            }
        }

        // 1b. Escaped markdown punctuation (`\*`, `` \` ``, `\|`, `\[`, `\$`)
        if (ch == '\\' && i + 1 < end && text[i + 1] in "\\`*_{}[]()#+-.!|~$") {
            append(text[i + 1])
            i += 2
            continue
        }

        // 1c. Inline LaTeX math `$$...$$` or `$...$` (rejecting currency literals)
        if (ch == '$') {
            if (i + 1 < end && text[i + 1] == '$') {
                val closeIdx = findClosingDoubleDollar(text, i + 2, end)
                if (closeIdx != -1 && closeIdx > i + 2) {
                    appendLatexMath(text.substring(i + 2, closeIdx))
                    i = closeIdx + 2
                    continue
                }
            } else {
                val closeIdx = findClosingInlineMathDollar(text, i + 1, end)
                if (closeIdx != -1 && closeIdx > i + 1) {
                    appendLatexMath(text.substring(i + 1, closeIdx))
                    i = closeIdx + 1
                    continue
                }
            }
        }

        // 2. Inline code span (`code` or ``code with ` tick``) — never parsed recursively
        if (ch == '`') {
            var ticks = 1
            while (i + ticks < end && text[i + ticks] == '`') ticks++
            val closeIdx = findClosingBackticks(text, i + ticks, end, ticks)
            if (closeIdx != -1) {
                var inner = text.substring(i + ticks, closeIdx)
                if (inner.length >= 2 && inner.startsWith(' ') && inner.endsWith(' ') && inner.any { it != ' ' }) {
                    inner = inner.substring(1, inner.length - 1)
                }
                pushStyle(
                    SpanStyle(
                        fontFamily = FontFamily.Monospace,
                        background = codeBg,
                        color = codeColor,
                        fontSize = 12.5.sp,
                    ),
                )
                append("\u2009$inner\u2009")
                pop()
                i = closeIdx + ticks
                continue
            }
        }

        // 3. Bold (**...** or __...__) with recursive inner parsing
        if ((ch == '*' && i + 1 < end && text[i + 1] == '*') ||
            (ch == '_' && i + 1 < end && text[i + 1] == '_')
        ) {
            val delim = if (ch == '*') "**" else "__"
            val closeIdx = findClosingDelimiter(text, i + 2, end, delim)
            if (closeIdx != -1 && closeIdx > i + 2) {
                pushStyle(SpanStyle(fontWeight = FontWeight.SemiBold))
                appendInlineMarkdown(text, i + 2, closeIdx, codeBg, codeColor, linkColor, depth + 1)
                pop()
                i = closeIdx + 2
                continue
            }
        }

        // 4. Strikethrough (~~...~~) with recursive inner parsing
        if (ch == '~' && i + 1 < end && text[i + 1] == '~') {
            val closeIdx = findClosingDelimiter(text, i + 2, end, "~~")
            if (closeIdx != -1 && closeIdx > i + 2) {
                pushStyle(SpanStyle(textDecoration = TextDecoration.LineThrough))
                appendInlineMarkdown(text, i + 2, closeIdx, codeBg, codeColor, linkColor, depth + 1)
                pop()
                i = closeIdx + 2
                continue
            }
        }

        // 5. Italic (*...*) — avoid matching bullet/math spaces
        if (ch == '*' && i + 1 < end && !text[i + 1].isWhitespace() && text[i + 1] != '*') {
            val closeIdx = findClosingSingleStar(text, i + 1, end)
            if (closeIdx != -1 && closeIdx > i + 1) {
                pushStyle(SpanStyle(fontStyle = FontStyle.Italic))
                appendInlineMarkdown(text, i + 1, closeIdx, codeBg, codeColor, linkColor, depth + 1)
                pop()
                i = closeIdx + 1
                continue
            }
        }

        // 6. Markdown link [label](url) with recursive inner parsing on label
        if (ch == '[') {
            val closeBracket = findClosingLinkBracket(text, i + 1, end)
            if (closeBracket != -1 && closeBracket + 1 < end && text[closeBracket + 1] == '(') {
                val closeParen = findClosingParen(text, closeBracket + 2, end)
                if (closeParen != -1) {
                    pushStyle(
                        SpanStyle(
                            color = linkColor,
                            textDecoration = TextDecoration.Underline,
                            fontWeight = FontWeight.Medium,
                        ),
                    )
                    appendInlineMarkdown(text, i + 1, closeBracket, codeBg, codeColor, linkColor, depth + 1)
                    pop()
                    i = closeParen + 1
                    continue
                }
            }
        }

        append(ch)
        i++
    }
}

private fun findClosingBackticks(text: String, from: Int, end: Int, count: Int): Int {
    var i = from
    while (i < end) {
        if (text[i] == '`') {
            var run = 1
            while (i + run < end && text[i + run] == '`') run++
            if (run == count) return i
            i += run
            continue
        }
        i++
    }
    return -1
}

private fun findClosingDelimiter(text: String, from: Int, end: Int, delim: String): Int {
    var i = from
    while (i <= end - delim.length) {
        if (text[i] == '\\') {
            i += 2
            continue
        }
        if (text[i] == '`') {
            var ticks = 1
            while (i + ticks < end && text[i + ticks] == '`') ticks++
            val closeCode = findClosingBackticks(text, i + ticks, end, ticks)
            if (closeCode != -1) {
                i = closeCode + ticks
                continue
            }
        }
        if (text.regionMatches(i, delim, 0, delim.length)) {
            return i
        }
        i++
    }
    return -1
}

private fun findClosingSingleStar(text: String, from: Int, end: Int): Int {
    var i = from
    while (i < end) {
        if (text[i] == '\\') {
            i += 2
            continue
        }
        if (text[i] == '`') {
            var ticks = 1
            while (i + ticks < end && text[i + ticks] == '`') ticks++
            val closeCode = findClosingBackticks(text, i + ticks, end, ticks)
            if (closeCode != -1) {
                i = closeCode + ticks
                continue
            }
        }
        if (text[i] == '*' && (i + 1 >= end || text[i + 1] != '*') && !text[i - 1].isWhitespace()) {
            return i
        }
        i++
    }
    return -1
}

private fun findClosingLinkBracket(text: String, from: Int, end: Int): Int {
    var i = from
    var nested = 0
    while (i < end) {
        if (text[i] == '\\') {
            i += 2
            continue
        }
        if (text[i] == '`') {
            var ticks = 1
            while (i + ticks < end && text[i + ticks] == '`') ticks++
            val closeCode = findClosingBackticks(text, i + ticks, end, ticks)
            if (closeCode != -1) {
                i = closeCode + ticks
                continue
            }
        }
        if (text[i] == '[') nested++
        else if (text[i] == ']') {
            if (nested == 0) return i
            nested--
        }
        i++
    }
    return -1
}

private fun findClosingParen(text: String, from: Int, end: Int): Int {
    var i = from
    var nested = 0
    while (i < end) {
        if (text[i] == '\\') {
            i += 2
            continue
        }
        if (text[i] == '(') nested++
        else if (text[i] == ')') {
            if (nested == 0) return i
            nested--
        }
        i++
    }
    return -1
}

/**
 * Splits a Markdown table row into cells while preserving escaped pipes (`\|`)
 * and pipes inside inline backtick code spans (`` `a | b` ``).
 */
internal fun splitTableCells(row: String): List<String> = splitTableCellsRange(row, 0, row.length)

internal fun splitTableCellsRange(text: String, rawStart: Int, rawEnd: Int): List<String> {
    var s = rawStart
    var e = rawEnd
    while (s < e && (text[s] == ' ' || text[s] == '\t')) s++
    while (e > s && (text[e - 1] == ' ' || text[e - 1] == '\t')) e--
    if (s < e && text[s] == '|') s++
    if (e > s && text[e - 1] == '|' && !(e - 2 >= s && text[e - 2] == '\\')) e--

    // Fast path: 98% of table rows have no escaped pipe (`\|`) and no backtick code spans
    var hasSpecial = false
    for (k in s until e) {
        val c = text[k]
        if (c == '\\' || c == '`') {
            hasSpecial = true
            break
        }
    }
    if (!hasSpecial) {
        val cells = ArrayList<String>(6)
        var cellStart = s
        var i = s
        while (i <= e) {
            if (i == e || text[i] == '|') {
                var cs = cellStart
                var ce = i
                while (cs < ce && (text[cs] == ' ' || text[cs] == '\t')) cs++
                while (ce > cs && (text[ce - 1] == ' ' || text[ce - 1] == '\t')) ce--
                cells.add(if (cs == ce) "" else text.substring(cs, ce))
                cellStart = i + 1
            }
            i++
        }
        return cells
    }

    val sub = text.substring(s, e)
    val cells = ArrayList<String>(6)
    val buf = StringBuilder(e - s)
    return splitTableCellsSlow(sub, cells, buf)
}

private fun splitTableCellsSlow(s: String, cells: MutableList<String>, buf: StringBuilder): List<String> {
    var i = 0
    var codeTicks = 0
    while (i < s.length) {
        val ch = s[i]
        if (ch == '\\' && i + 1 < s.length && s[i + 1] == '|') {
            buf.append('|')
            i += 2
            continue
        }
        if (ch == '`') {
            var run = 1
            while (i + run < s.length && s[i + run] == '`') run++
            if (codeTicks == 0) codeTicks = run
            else if (codeTicks == run) codeTicks = 0
            repeat(run) { buf.append('`') }
            i += run
            continue
        }
        if (ch == '|' && codeTicks == 0) {
            cells.add(buf.toString().trim())
            buf.setLength(0)
            i++
            continue
        }
        buf.append(ch)
        i++
    }
    cells.add(buf.toString().trim())
    return cells
}
