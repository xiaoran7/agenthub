package com.agentplatform.mobile.ui

import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.luminance
import com.agentplatform.mobile.data.AppearanceTheme
import com.agentplatform.mobile.data.CustomWallpaperKind
import com.agentplatform.mobile.data.WallpaperBlur
import com.agentplatform.mobile.data.WallpaperStore
import com.agentplatform.mobile.data.WallpaperStrength
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class TurnDiffAndAppearanceTest {
    private fun contrastRatio(fg: Color, bg: Color): Double {
        val l1 = maxOf(fg.luminance().toDouble(), bg.luminance().toDouble())
        val l2 = minOf(fg.luminance().toDouble(), bg.luminance().toDouble())
        return (l1 + 0.05) / (l2 + 0.05)
    }

    @Test
    fun `resolveSessionTopNotice enforces single notice priority and hides control-plane strips`() {
        val failure = TurnFailure(turnId = "t1", message = "rate limit", retrying = false)

        val err =
            resolveSessionTopNotice(
                bannerError = "发送失败",
                turnFailure = failure,
                dismissedFailure = null,
                turnLive = false,
                seeded = true,
                readOnlyExternal = true,
                canAcquire = false,
                canRelease = false,
                releasingControl = false,
            )
        assertTrue(err is SessionTopNotice.Error)

        val clean =
            resolveSessionTopNotice(
                bannerError = "",
                turnFailure = null,
                dismissedFailure = null,
                turnLive = false,
                seeded = true,
                readOnlyExternal = false,
                canAcquire = true,
                canRelease = false,
                releasingControl = false,
            )
        assertNull(clean)

        val readOnly =
            resolveSessionTopNotice(
                bannerError = "",
                turnFailure = failure,
                dismissedFailure = "rate limit",
                turnLive = false,
                seeded = true,
                readOnlyExternal = true,
                canAcquire = false,
                canRelease = false,
                releasingControl = false,
            )
        assertTrue(readOnly is SessionTopNotice.ReadOnly)
    }

    @Test
    fun `shouldShowContinueChip and formatDeclineFeedbackPrompt follow idle and feedback rules`() {
        assertTrue(
            shouldShowContinueChip(
                turnLive = false,
                waiting = false,
                hostOnline = true,
                readOnlyExternal = false,
                hasTurnFailure = false,
                wasInterrupted = true,
                draftEmpty = true,
                hasQueued = false,
            ),
        )
        assertFalse(
            shouldShowContinueChip(
                turnLive = true,
                waiting = false,
                hostOnline = true,
                readOnlyExternal = false,
                hasTurnFailure = true,
                wasInterrupted = true,
                draftEmpty = true,
                hasQueued = false,
            ),
        )
        assertFalse(
            shouldShowContinueChip(
                turnLive = false,
                waiting = false,
                hostOnline = true,
                readOnlyExternal = false,
                hasTurnFailure = true,
                wasInterrupted = false,
                draftEmpty = false,
                hasQueued = false,
            ),
        )
        assertEquals(
            "我拒绝了刚才的 Bash 操作，请按以下要求调整：改用 pnpm test",
            formatDeclineFeedbackPrompt("Bash", "  改用 pnpm test  "),
        )
        assertEquals(
            "我拒绝了刚才的操作，请按以下要求调整：不要改配置",
            formatDeclineFeedbackPrompt(null, "不要改配置"),
        )
    }

    @Test
    fun `buildTurnDiffRollup aggregates per-file diff stats and summarizes natural activity sentence`() {
        val readTool =
            TranscriptItem(
                id = "t1",
                kind = TranscriptKind.TOOL,
                text = "",
                title = "read_file",
                command = """{"path":"src/App.kt"}""",
                state = ToolState.COMPLETED,
            )
        val editOne =
            TranscriptItem(
                id = "t2",
                kind = TranscriptKind.TOOL,
                text = "",
                title = "apply_patch",
                command =
                    """
                    *** Begin Patch
                    *** Update File: apps/android/src/Main.kt
                    @@ -1,2 +1,3 @@
                     val a = 1
                    -val b = 2
                    +val b = 3
                    +val c = 4
                    *** End Patch
                    """.trimIndent(),
                state = ToolState.COMPLETED,
            )
        val editTwo =
            TranscriptItem(
                id = "t3",
                kind = TranscriptKind.TOOL,
                text = "",
                title = "apply_patch",
                command =
                    """
                    --- a/apps/android/src/Main.kt
                    +++ b/apps/android/src/Main.kt
                    @@ -10,1 +10,2 @@
                     fun run() {}
                    +fun stop() {}
                    """.trimIndent(),
                state = ToolState.COMPLETED,
            )
        val bashTool =
            TranscriptItem(
                id = "t4",
                kind = TranscriptKind.TOOL,
                text = "",
                title = "run_command",
                command = """{"command":"./gradlew testDebugUnitTest"}""",
                state = ToolState.COMPLETED,
            )

        val rollup = buildTurnDiffRollup(listOf(readTool, editOne, editTwo, bashTool))
        assertNotNull(rollup)
        assertEquals(1, rollup!!.files.size)
        assertEquals("Main.kt", rollup.files.first().displayName)
        assertEquals(3, rollup.totalAdded)
        assertEquals(1, rollup.totalRemoved)
        assertEquals(2, rollup.files.first().diffs.size)

        val sentence = summarizeActivitySentence(listOf(readTool, editOne, bashTool))
        assertEquals("读取 1 个文件 · 修改 1 处文件 · 执行 1 条命令", sentence)
    }

    @Test
    fun `normalizeDiffText handles structured edit JSON, json nulls, pure additions, and pure deletions`() {
        val structured = normalizeDiffText("""{"old_string":"val x = 1","new_string":"val x = 2"}""")
        assertTrue(structured.contains("- val x = 1"))
        assertTrue(structured.contains("+ val x = 2"))

        val withNulls =
            normalizeDiffText(
                JSONObject()
                    .put("old_string", JSONObject.NULL)
                    .put("new_string", "val y = 2")
                    .toString(),
            )
        assertFalse(withNulls.contains("null"))
        assertTrue(withNulls.contains("+ val y = 2"))

        val pureAdd =
            normalizeDiffText(
                JSONObject()
                    .put("old_string", "")
                    .put("new_string", "val a = 1\nval b = 2")
                    .toString(),
            )
        assertEquals("+ val a = 1\n+ val b = 2", pureAdd)

        val pureDelete =
            normalizeDiffText(
                JSONObject()
                    .put("old_string", "val old = 0")
                    .put("new_string", "")
                    .toString(),
            )
        assertEquals("- val old = 0", pureDelete)
    }

    @Test
    fun `formatToolActivity extracts update_focus summary and skips PowerShell here-string opener`() {
        val focusItem =
            TranscriptItem(
                id = "t1",
                kind = TranscriptKind.TOOL,
                title = "update_focus",
                command = "{\n  \"focus\": \"Sampling recent Cangjie-Examples PRs to compare conventions\"\n}",
                output = "OK",
                state = ToolState.COMPLETED,
            )
        val formattedFocus = formatToolActivity(focusItem)
        assertEquals(ToolCategory.FOCUS, formattedFocus.category)
        assertEquals("更新当前焦点", formattedFocus.title)
        assertEquals("Sampling recent Cangjie-Examples PRs to compare conventions", formattedFocus.subtitle)
        assertTrue(formattedFocus.outputIsTrivialOk)
        assertEquals(1, formattedFocus.params.size)
        assertEquals("当前焦点", formattedFocus.params.first().label)

        val psItem =
            TranscriptItem(
                id = "t2",
                kind = TranscriptKind.TOOL,
                title = "run_command: @'…",
                command = "@'\ngh pr list --limit 8\n'@",
                output = "#6004 ...",
                state = ToolState.COMPLETED,
            )
        val formattedPs = formatToolActivity(psItem)
        assertEquals(ToolCategory.COMMAND, formattedPs.category)
        assertEquals("运行命令", formattedPs.title)
        assertEquals("gh pr list --limit 8", formattedPs.subtitle)
        assertFalse(formattedPs.subtitle.orEmpty().startsWith("@'"))
    }

    @Test
    fun `OLED pure black mode keeps true black canvas, WCAG AA contrast, and glowFits bounds`() {
        val darkThemes = listOf(AppearanceTheme.FOREST_DARK, AppearanceTheme.GRAPHITE, AppearanceTheme.MIDNIGHT)
        for (theme in darkThemes) {
            val oled = theme.resolvedPalette(systemDark = true, pureBlack = true)
            assertEquals(Color(0xFF000000), oled.bgBase)
            assertTrue(
                "textPrimary on bgBase contrast failed for ${theme.wire}",
                contrastRatio(oled.textPrimary, oled.bgBase) >= 4.5,
            )
            assertTrue(
                "textSecondary on bgPanel contrast failed for ${theme.wire}",
                contrastRatio(oled.textSecondary, oled.bgPanel) >= 4.5,
            )
        }
        val light = AppearanceTheme.MINT_LIGHT.resolvedPalette(systemDark = false, pureBlack = true)
        assertEquals(AppearanceTheme.MINT_LIGHT.palette.bgBase, light.bgBase)

        assertTrue(glowFits(400f, 180f, 24f))
        assertFalse(glowFits(0f, 100f, 10f))
        assertFalse(glowFits(4000f, 3000f, 50f))
    }

    @Test
    fun `WallpaperStore classifies media headers, scales bitmaps safely, and computes acrylic glass blur and veil`() {
        assertEquals(1, WallpaperStore.computeInSampleSize(1200, 800, 2560))
        assertEquals(1, WallpaperStore.computeInSampleSize(2560, 1440, 2560))
        assertEquals(2, WallpaperStore.computeInSampleSize(5120, 3840, 2560))
        assertEquals(4, WallpaperStore.computeInSampleSize(10240, 7680, 2560))
        assertEquals(1, WallpaperStore.computeInSampleSize(0, 0, 2560))

        val gifHeader = "GIF89a\u0001\u0000".toByteArray(Charsets.US_ASCII)
        val animWebpHeader =
            ByteArray(24).apply {
                "RIFF\u0000\u0000\u0000\u0000WEBPVP8X".toByteArray(Charsets.US_ASCII).copyInto(this)
                this[20] = 0x02
            }
        val staticWebpHeader =
            ByteArray(24).apply {
                "RIFF\u0000\u0000\u0000\u0000WEBPVP8 ".toByteArray(Charsets.US_ASCII).copyInto(this)
            }
        val jpegHeader = byteArrayOf(0xFF.toByte(), 0xD8.toByte(), 0xFF.toByte(), 0xE0.toByte())

        assertEquals(CustomWallpaperKind.VIDEO, WallpaperStore.classifyMediaKind("video/mp4", ByteArray(0)))
        assertEquals(CustomWallpaperKind.ANIMATED_IMAGE, WallpaperStore.classifyMediaKind("image/gif", gifHeader))
        assertEquals(CustomWallpaperKind.ANIMATED_IMAGE, WallpaperStore.classifyMediaKind(null, gifHeader))
        assertEquals(CustomWallpaperKind.ANIMATED_IMAGE, WallpaperStore.classifyMediaKind("image/webp", animWebpHeader))
        assertEquals(CustomWallpaperKind.IMAGE, WallpaperStore.classifyMediaKind("image/webp", staticWebpHeader))
        assertEquals(CustomWallpaperKind.IMAGE, WallpaperStore.classifyMediaKind("image/jpeg", jpegHeader))

        assertEquals(0f, effectiveWallpaperBlurDp(WallpaperBlur.NONE, acrylicGlass = false), 0.01f)
        assertEquals(12f, effectiveWallpaperBlurDp(WallpaperBlur.NONE, acrylicGlass = true), 0.01f)
        assertEquals(22f, effectiveWallpaperBlurDp(WallpaperBlur.HEAVY, acrylicGlass = true), 0.01f)

        val standardVeil = effectiveWallpaperVeilAlpha(WallpaperStrength.MEDIUM, acrylicGlass = false, sdkInt = 34)
        val acrylicVeil = effectiveWallpaperVeilAlpha(WallpaperStrength.MEDIUM, acrylicGlass = true, sdkInt = 34)
        assertTrue(acrylicVeil < standardVeil)
        assertTrue(acrylicVeil >= 0.24f)
    }
}
