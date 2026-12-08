package com.agentplatform.mobile.ui

import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.BaselineShift
import androidx.compose.ui.unit.sp

/**
 * Lightweight zero-dependency LaTeX math renderer for Jetpack Compose [AnnotatedString].
 *
 * Converts common LaTeX inline (`$...$`, `\(...\)`) and display (`$$...$$`, `\[...\]`)
 * expressions into clean typographic math spans with Unicode operators, Greek letters,
 * fractions, roots, and native Compose superscripts/subscripts while rejecting currency
 * literals (`$100`, `\$50`, `$10 and $20`).
 */
private val LATEX_SYMBOLS: Map<String, String> = mapOf(
    "alpha" to "α", "beta" to "β", "gamma" to "γ", "delta" to "δ",
    "epsilon" to "ϵ", "varepsilon" to "ε", "zeta" to "ζ", "eta" to "η",
    "theta" to "θ", "vartheta" to "ϑ", "iota" to "ι", "kappa" to "κ",
    "lambda" to "λ", "mu" to "μ", "nu" to "ν", "xi" to "ξ",
    "pi" to "π", "varpi" to "ϖ", "rho" to "ρ", "varrho" to "ϱ",
    "sigma" to "σ", "varsigma" to "ς", "tau" to "τ", "upsilon" to "υ",
    "phi" to "ϕ", "varphi" to "φ", "chi" to "χ", "psi" to "ψ", "omega" to "ω",
    "Gamma" to "Γ", "Delta" to "Δ", "Theta" to "Θ", "Lambda" to "Λ",
    "Xi" to "Ξ", "Pi" to "Π", "Sigma" to "Σ", "Upsilon" to "Υ",
    "Phi" to "Φ", "Psi" to "Ψ", "Omega" to "Ω",
    "times" to "×", "cdot" to "·", "div" to "÷", "pm" to "±", "mp" to "∓",
    "ast" to "∗", "star" to "⋆", "circ" to "∘", "bullet" to "•",
    "oplus" to "⊕", "otimes" to "⊗", "odot" to "⊙",
    "le" to "≤", "leq" to "≤", "leqslant" to "≤",
    "ge" to "≥", "geq" to "≥", "geqslant" to "≥",
    "ne" to "≠", "neq" to "≠", "approx" to "≈", "equiv" to "≡",
    "sim" to "∼", "simeq" to "≃", "cong" to "≅", "propto" to "∝",
    "ll" to "≪", "gg" to "≫", "prec" to "≺", "succ" to "≻",
    "infty" to "∞", "partial" to "∂", "nabla" to "∇", "hbar" to "ℏ", "ell" to "ℓ",
    "sum" to "∑", "prod" to "∏", "coprod" to "∐", "int" to "∫", "iint" to "∬",
    "iiint" to "∭", "oint" to "∮",
    "in" to "∈", "notin" to "∉", "ni" to "∋", "subset" to "⊂", "subseteq" to "⊆",
    "supset" to "⊃", "supseteq" to "⊇", "cup" to "∪", "cap" to "∩",
    "bigcup" to "⋃", "bigcap" to "⋂", "setminus" to "∖",
    "emptyset" to "∅", "varnothing" to "∅",
    "forall" to "∀", "exists" to "∃", "nexists" to "∄",
    "neg" to "¬", "lnot" to "¬", "land" to "∧", "wedge" to "∧", "lor" to "∨", "vee" to "∨",
    "to" to "→", "rightarrow" to "→", "leftarrow" to "←", "gets" to "←",
    "leftrightarrow" to "↔", "Rightarrow" to "⇒", "implies" to "⇒",
    "Leftarrow" to "⇐", "Leftrightarrow" to "⇔", "iff" to "⇔",
    "mapsto" to "↦", "uparrow" to "↑", "downarrow" to "↓",
    "dots" to "…", "ldots" to "…", "cdots" to "⋯", "vdots" to "⋮", "ddots" to "⋱",
    "perp" to "⊥", "parallel" to "∥", "angle" to "∠", "triangle" to "△",
    "degree" to "°", "prime" to "′", "dagger" to "†", "ddagger" to "‡",
    "lfloor" to "⌊", "rfloor" to "⌋", "lceil" to "⌈", "rceil" to "⌉",
    "langle" to "⟨", "rangle" to "⟩", "mid" to "∣", "Vert" to "‖",
    "quad" to "  ", "qquad" to "    ",
)

private val UPRIGHT_MATH_FUNCTIONS: Set<String> = setOf(
    "log", "ln", "lg", "exp", "sin", "cos", "tan", "cot", "sec", "csc",
    "arcsin", "arccos", "arctan", "sinh", "cosh", "tanh",
    "lim", "limsup", "liminf", "sup", "inf", "max", "min",
    "arg", "argmax", "argmin", "det", "dim", "gcd", "lcm", "Pr", "deg", "ker", "rank",
    "mod", "bmod", "pmod", "Re", "Im",
)

private val BLACKBOARD_CHARS: Map<Char, String> = mapOf(
    'R' to "ℝ", 'N' to "ℕ", 'Z' to "ℤ", 'Q' to "ℚ", 'C' to "ℂ", 'E' to "𝔼", 'P' to "ℙ", 'F' to "𝔽",
)

private val STRIPPED_SIZING_CMDS: Set<String> = setOf(
    "left", "right", "big", "Big", "bigg", "Bigg",
    "bigl", "bigr", "Bigl", "Bigr", "biggl", "biggr", "Biggl", "Biggr",
    "displaystyle", "textstyle", "scriptstyle", "limits", "nolimits",
)

private val SPACED_BINARY_CMDS: Set<String> = setOf(
    "times", "cdot", "div", "pm", "mp", "le", "leq", "leqslant",
    "ge", "geq", "geqslant", "ne", "neq", "approx", "equiv", "sim",
    "simeq", "cong", "propto", "in", "notin", "subset", "subseteq",
    "supset", "supseteq", "cup", "cap", "land", "wedge", "lor", "vee",
    "to", "rightarrow", "leftarrow", "gets", "leftrightarrow",
    "Rightarrow", "implies", "Leftarrow", "Leftrightarrow", "iff", "mapsto",
    "oplus", "otimes", "ll", "gg", "mid",
)

/**
 * Finds the matching closing `$` for inline math starting at [from] (the index
 * right after the opening `$`), rejecting currency literals like `$100` or `$5 to $10`.
 */
internal fun findClosingInlineMathDollar(text: String, from: Int, end: Int): Int {
    if (from >= end) return -1
    // Opening `$` cannot be followed by whitespace or another `$`
    val first = text[from]
    if (first.isWhitespace() || first == '$') return -1
    var i = from
    while (i < end) {
        val ch = text[i]
        if (ch == '\\') {
            i += 2
            continue
        }
        if (ch == '`') return -1
        if (ch == '\n') {
            // Do not span blank lines (paragraph breaks)
            if (i + 1 < end && text[i + 1] == '\n') return -1
        }
        if (ch == '$') {
            // Closing `$` cannot be preceded by whitespace and cannot be followed by a digit (`$100 and $200`)
            if (i > from && !text[i - 1].isWhitespace() && !(i + 1 < end && text[i + 1].isDigit())) {
                val inner = text.substring(from, i)
                if (looksLikeInlineMath(inner)) return i
            }
            return -1
        }
        i++
    }
    return -1
}

private fun looksLikeInlineMath(inner: String): Boolean {
    if (inner.isBlank()) return false
    // Reject currency literals like `$10 和 $20` or `$5 to $10` that start with digits followed by prose
    if (inner[0].isDigit()) {
        var j = 0
        while (j < inner.length && (inner[j].isDigit() || inner[j] == '.' || inner[j] == ',')) j++
        if (j < inner.length && inner[j].isWhitespace()) {
            val rest = inner.substring(j).trimStart()
            if (rest.isEmpty() || (rest[0] !in "\\^_=+-*/<>()[]{}")) return false
        }
    }
    return true
}

/** Finds closing `\)` for `\(...\)` inline math starting right after `\(`. */
internal fun findClosingParenMath(text: String, from: Int, end: Int): Int {
    var i = from
    while (i + 1 < end) {
        if (text[i] == '\\' && text[i + 1] == ')') return i
        if (text[i] == '\\') {
            i += 2
            continue
        }
        if (text[i] == '\n' && i + 1 < end && text[i + 1] == '\n') return -1
        i++
    }
    return -1
}

/** Finds closing `$$` inline on the same paragraph starting right after opening `$$`. */
internal fun findClosingDoubleDollar(text: String, from: Int, end: Int): Int {
    var i = from
    while (i + 1 < end) {
        if (text[i] == '\\') {
            i += 2
            continue
        }
        if (text[i] == '$' && text[i + 1] == '$') return i
        i++
    }
    return -1
}

internal fun renderLatexMathToAnnotatedString(
    latex: String,
    mathColor: Color = Color.Unspecified,
    displayMode: Boolean = false,
): AnnotatedString = buildAnnotatedString {
    appendLatexMath(latex, mathColor = mathColor, displayMode = displayMode)
}

internal fun AnnotatedString.Builder.appendLatexMath(
    latex: String,
    mathColor: Color = Color.Unspecified,
    displayMode: Boolean = false,
    scriptLevel: Int = 0,
) {
    val baseStyle =
        SpanStyle(
            fontFamily = FontFamily.Serif,
            color = mathColor,
            fontSize = if (displayMode && scriptLevel == 0) 16.5.sp else androidx.compose.ui.unit.TextUnit.Unspecified,
        )
    val emitter = MathEmitter(this)
    pushStyle(baseStyle)
    emitter.renderMathSlice(latex.trim(), mathColor = mathColor, scriptLevel = scriptLevel)
    pop()
}

private class MathEmitter(private val out: AnnotatedString.Builder) {
    private var lastChar: Char? = if (out.length > 0) out.toAnnotatedString().text.lastOrNull() else null

    private fun emit(ch: Char) {
        out.append(ch)
        lastChar = ch
    }

    private fun emit(text: String) {
        if (text.isEmpty()) return
        out.append(text)
        lastChar = text[text.length - 1]
    }

    private fun ensureLeadingSpace() {
        val last = lastChar
        if (last != null && !last.isWhitespace() && last !in "([{") {
            emit(' ')
        }
    }

    fun renderMathSlice(
        src: String,
        mathColor: Color,
        scriptLevel: Int,
    ) {
        val n = src.length
        var i = 0
        while (i < n) {
            val ch = src[i]
            when {
                ch.isWhitespace() -> {
                    while (i < n && src[i].isWhitespace()) i++
                    val last = lastChar
                    if (last != null && i < n && !last.isWhitespace() && last !in "([{") {
                        val next = src[i]
                        if (next !in ")]},.;:!?^_") emit(' ')
                    }
                }
                ch == '{' -> {
                    val (group, nextIdx) = readBracedOrAtom(src, i)
                    renderMathSlice(group, mathColor, scriptLevel)
                    i = nextIdx
                }
                ch == '^' || ch == '_' -> {
                    val isSup = ch == '^'
                    i++
                    while (i < n && src[i].isWhitespace()) i++
                    if (i < n) {
                        val (arg, nextIdx) = readBracedOrAtom(src, i)
                        val shift = if (isSup) BaselineShift.Superscript else BaselineShift.Subscript
                        val size = if (scriptLevel == 0) 11.sp else 9.5.sp
                        out.pushStyle(SpanStyle(baselineShift = shift, fontSize = size))
                        renderMathSlice(arg, mathColor, scriptLevel + 1)
                        out.pop()
                        i = nextIdx
                    }
                }
                ch == '\\' -> {
                    if (i + 1 >= n) {
                        i++
                        continue
                    }
                    val next = src[i + 1]
                    if (!next.isLetter()) {
                        when (next) {
                            ',', ':', ';', ' ' -> emit(' ')
                            '!' -> Unit
                            '\\' -> emit('\n')
                            '|' -> emit('‖')
                            '{', '}', '$', '%', '_', '&', '#' -> emit(next)
                            else -> emit(next)
                        }
                        i += 2
                        continue
                    }
                    var j = i + 1
                    while (j < n && src[j].isLetter()) j++
                    val cmd = src.substring(i + 1, j)
                    i = j
                    when {
                        cmd in STRIPPED_SIZING_CMDS -> Unit
                        cmd == "frac" || cmd == "dfrac" || cmd == "tfrac" -> {
                            while (i < n && src[i].isWhitespace()) i++
                            val (num, afterNum) = readBracedOrAtom(src, i)
                            i = afterNum
                            while (i < n && src[i].isWhitespace()) i++
                            val (den, afterDen) = readBracedOrAtom(src, i)
                            i = afterDen
                            val wrapNum = needsParens(num)
                            val wrapDen = needsParens(den)
                            if (wrapNum) emit('(')
                            renderMathSlice(num, mathColor, scriptLevel)
                            if (wrapNum) emit(')')
                            emit(" / ")
                            if (wrapDen) emit('(')
                            renderMathSlice(den, mathColor, scriptLevel)
                            if (wrapDen) emit(')')
                        }
                        cmd == "sqrt" -> {
                            while (i < n && src[i].isWhitespace()) i++
                            if (i < n && src[i] == '[') {
                                val closeBr = src.indexOf(']', i + 1)
                                if (closeBr > i) {
                                    val rootIdx = src.substring(i + 1, closeBr)
                                    out.pushStyle(SpanStyle(baselineShift = BaselineShift.Superscript, fontSize = 10.sp))
                                    emit(rootIdx)
                                    out.pop()
                                    i = closeBr + 1
                                    while (i < n && src[i].isWhitespace()) i++
                                }
                            }
                            val (arg, nextIdx) = readBracedOrAtom(src, i)
                            i = nextIdx
                            emit('√')
                            if (arg.length > 1) {
                                emit('(')
                                renderMathSlice(arg, mathColor, scriptLevel)
                                emit(')')
                            } else {
                                renderMathSlice(arg, mathColor, scriptLevel)
                            }
                        }
                        cmd == "text" || cmd == "textrm" || cmd == "mathrm" || cmd == "operatorname" -> {
                            while (i < n && src[i].isWhitespace()) i++
                            val (arg, nextIdx) = readBracedOrAtom(src, i)
                            i = nextIdx
                            out.pushStyle(SpanStyle(fontStyle = FontStyle.Normal))
                            emit(arg)
                            out.pop()
                        }
                        cmd == "mathbf" || cmd == "boldsymbol" || cmd == "textbf" -> {
                            while (i < n && src[i].isWhitespace()) i++
                            val (arg, nextIdx) = readBracedOrAtom(src, i)
                            i = nextIdx
                            out.pushStyle(SpanStyle(fontWeight = FontWeight.Bold, fontStyle = FontStyle.Normal))
                            renderMathSlice(arg, mathColor, scriptLevel)
                            out.pop()
                        }
                        cmd == "mathbb" -> {
                            while (i < n && src[i].isWhitespace()) i++
                            val (arg, nextIdx) = readBracedOrAtom(src, i)
                            i = nextIdx
                            for (c in arg) emit(BLACKBOARD_CHARS[c] ?: c.toString())
                        }
                        cmd == "bar" || cmd == "overline" -> {
                            while (i < n && src[i].isWhitespace()) i++
                            val (arg, nextIdx) = readBracedOrAtom(src, i)
                            i = nextIdx
                            renderMathSlice(arg, mathColor, scriptLevel)
                            emit('\u0304')
                        }
                        cmd == "hat" -> {
                            while (i < n && src[i].isWhitespace()) i++
                            val (arg, nextIdx) = readBracedOrAtom(src, i)
                            i = nextIdx
                            renderMathSlice(arg, mathColor, scriptLevel)
                            emit('\u0302')
                        }
                        cmd in UPRIGHT_MATH_FUNCTIONS -> {
                            out.pushStyle(SpanStyle(fontStyle = FontStyle.Normal))
                            emit(cmd)
                            out.pop()
                        }
                        LATEX_SYMBOLS.containsKey(cmd) -> {
                            val sym = LATEX_SYMBOLS.getValue(cmd)
                            if (cmd in SPACED_BINARY_CMDS) {
                                ensureLeadingSpace()
                                emit(sym)
                                emit(' ')
                            } else {
                                emit(sym)
                            }
                        }
                        else -> emit(cmd)
                    }
                }
                ch == '-' -> {
                    val prev = lastChar
                    val unary = prev == null || prev in "([{=+-×÷<>,;:" || prev.isWhitespace()
                    if (unary) emit('−')
                    else {
                        ensureLeadingSpace()
                        emit("− ")
                    }
                    i++
                }
                ch == '+' || ch == '=' || ch == '<' || ch == '>' -> {
                    val nextEq = i + 1 < n && src[i + 1] == '='
                    ensureLeadingSpace()
                    if (nextEq && ch == '<') {
                        emit("≤ ")
                        i += 2
                    } else if (nextEq && ch == '>') {
                        emit("≥ ")
                        i += 2
                    } else {
                        emit(ch)
                        emit(' ')
                        i++
                    }
                }
                ch.isLetter() -> {
                    var j = i + 1
                    while (j < n && src[j].isLetter()) j++
                    val run = src.substring(i, j)
                    out.pushStyle(SpanStyle(fontStyle = FontStyle.Italic))
                    emit(run)
                    out.pop()
                    i = j
                }
                else -> {
                    emit(ch)
                    i++
                }
            }
        }
    }
}

private fun needsParens(expr: String): Boolean {
    val t = expr.trim()
    return t.length > 1 && t.any { it in "+- " || it == '\\' }
}

private fun readBracedOrAtom(src: String, start: Int): Pair<String, Int> {
    val n = src.length
    if (start >= n) return "" to start
    if (src[start] == '{') {
        var depth = 1
        var i = start + 1
        while (i < n && depth > 0) {
            if (src[i] == '\\') {
                i += 2
                continue
            }
            if (src[i] == '{') depth++
            else if (src[i] == '}') depth--
            i++
        }
        val contentEnd = if (depth == 0) i - 1 else n
        return src.substring(start + 1, contentEnd) to i
    }
    if (src[start] == '\\') {
        var j = start + 1
        while (j < n && src[j].isLetter()) j++
        if (j == start + 1 && j < n) j++
        return src.substring(start, j) to j
    }
    return src.substring(start, start + 1) to (start + 1)
}

internal fun isMathFenceStart(text: String, ts: Int, te: Int): Boolean {
    if (te - ts < 2) return false
    return (text[ts] == '$' && text[ts + 1] == '$') || (text[ts] == '\\' && text[ts + 1] == '[')
}

internal fun parseMathDisplayBlockAt(
    text: String,
    startIdx: Int,
    lineCount: Int,
    trimStarts: IntArray,
    trimEnds: IntArray,
    out: MutableList<MarkdownDisplayBlock>,
): Int {
    val ts = trimStarts[startIdx]
    val te = trimEnds[startIdx]
    val isDollar = te - ts >= 2 && text[ts] == '$' && text[ts + 1] == '$'
    val isBracket = !isDollar && te - ts >= 2 && text[ts] == '\\' && text[ts + 1] == '['
    if (!isDollar && !isBracket) return startIdx
    val closeDelim = if (isDollar) "$$" else "\\]"
    if (te - ts > 4 && text.regionMatches(te - 2, closeDelim, 0, 2)) {
        val inner = text.substring(ts + 2, te - 2).trim()
        if (inner.isNotEmpty()) {
            out.add(MarkdownDisplayBlock.MathBlock(inner))
            return startIdx + 1
        }
    }
    val sb = StringBuilder()
    val firstTail = text.substring(ts + 2, te).trim()
    if (firstTail.isNotEmpty()) sb.append(firstTail)
    var i = startIdx + 1
    while (i < lineCount) {
        val lts = trimStarts[i]
        val lte = trimEnds[i]
        if (lte - lts >= 2 && text.regionMatches(lte - 2, closeDelim, 0, 2)) {
            val head = text.substring(lts, lte - 2).trim()
            if (head.isNotEmpty()) {
                if (sb.isNotEmpty()) sb.append('\n')
                sb.append(head)
            }
            val body = sb.toString().trim()
            if (body.isNotEmpty()) {
                out.add(MarkdownDisplayBlock.MathBlock(body))
                return i + 1
            }
            return startIdx
        }
        val lineSlice = text.substring(lts, lte)
        if (sb.isNotEmpty()) sb.append('\n')
        sb.append(lineSlice)
        i++
    }
    return startIdx
}
