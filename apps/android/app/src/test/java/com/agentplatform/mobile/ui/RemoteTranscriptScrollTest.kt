package com.agentplatform.mobile.ui

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class RemoteTranscriptScrollTest {

    @Test
    fun `settled conversation keeps modest resting cushion when stage is inactive`() {
        val metrics = ChatViewportStageMath.computeMetrics(viewportHeightPx = 1800, density = 3f)
        val spacer =
            ChatViewportStageMath.computeDynamicSpacerPx(
                stageActive = false,
                metrics = metrics,
                measuredTurnContentPx = 240,
                promptAheadOfViewport = false,
                promptHeightPx = 120,
                density = 3f,
            )
        assertEquals(metrics.restCushionPx, spacer)
        assertEquals(ChatViewportStageMath.REST_CUSHION_DP * 3, metrics.restCushionPx)
    }

    @Test
    fun `active prompt stage opens ~80 percent live canvas and absorbs streaming growth cleanly`() {
        val density = 3f
        val viewportPx = 1800
        val metrics = ChatViewportStageMath.computeMetrics(viewportHeightPx = viewportPx, density = density)
        // anchorTop = 20% of 1800 = 360px (within [144px, 408px])
        assertEquals(360, metrics.anchorTopPx)
        assertEquals(1440, metrics.stageHeightPx)

        // Short reply (300px total turn): spacer fills remaining 1140px so scrollHeight stays invariant
        val spacerShort =
            ChatViewportStageMath.computeDynamicSpacerPx(
                stageActive = true,
                metrics = metrics,
                measuredTurnContentPx = 300,
                promptAheadOfViewport = false,
                promptHeightPx = 120,
                density = density,
            )
        assertEquals(1140, spacerShort)

        // Mid-stream growth (+400px -> 700px): spacer shrinks by exact 400px to 740px
        val spacerMid =
            ChatViewportStageMath.computeDynamicSpacerPx(
                stageActive = true,
                metrics = metrics,
                measuredTurnContentPx = 700,
                promptAheadOfViewport = false,
                promptHeightPx = 120,
                density = density,
            )
        assertEquals(740, spacerMid)
        assertEquals(300 + spacerShort, 700 + spacerMid)

        // Long reply overflowing stage (1700px): spacer clamps cleanly at resting cushion
        val spacerLong =
            ChatViewportStageMath.computeDynamicSpacerPx(
                stageActive = true,
                metrics = metrics,
                measuredTurnContentPx = 1700,
                promptAheadOfViewport = false,
                promptHeightPx = 120,
                density = density,
            )
        assertEquals(metrics.restCushionPx, spacerLong)
    }

    @Test
    fun `prompt anchor delta stays zero in short chats and glides prompt up to 20 percent in long chats`() {
        val density = 3f
        val metrics = ChatViewportStageMath.computeMetrics(viewportHeightPx = 1800, density = density)

        // Short/new chat: prompt already sits near top (offset = 48px < 360px) -> no scroll jump
        val shortDelta =
            ChatViewportStageMath.computePromptAnchorScrollDeltaPx(
                anchorItemOffsetPx = 48,
                promptHeightPx = 120,
                metrics = metrics,
                density = density,
            )
        assertEquals(0, shortDelta)

        // Long chat: prompt appears near bottom (offset = 1480px) -> glides up by 1120px to y = 360px
        val longDelta =
            ChatViewportStageMath.computePromptAnchorScrollDeltaPx(
                anchorItemOffsetPx = 1480,
                promptHeightPx = 120,
                metrics = metrics,
                density = density,
            )
        assertEquals(1480 - 360, longDelta)

        // Oversized pasted prompt (>72% viewport): scrolls so prompt tail stays visible near upper third
        val tallDelta =
            ChatViewportStageMath.computePromptAnchorScrollDeltaPx(
                anchorItemOffsetPx = 900,
                promptHeightPx = 1400,
                metrics = metrics,
                density = density,
            )
        assertTrue(tallDelta > 900 - 360)
    }
}
