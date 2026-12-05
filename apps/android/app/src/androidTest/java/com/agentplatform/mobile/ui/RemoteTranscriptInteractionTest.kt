package com.agentplatform.mobile.ui

import android.os.Bundle
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.runtime.State
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.hasScrollAction
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.test.swipe
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test

class RemoteTranscriptInteractionTest {
    @get:Rule
    val compose = createComposeRule()

    @Test
    fun reasoningStaysCollapsedUntilThatBlockIsOpened() {
        val messages = mutableStateOf(listOf(thought("live", "live thought", streaming = true)))
        reportStage("reasoning-start")
        showTranscript(messages)
        reportStage("reasoning-rendered")

        compose.onNodeWithText("思考中…").assertIsDisplayed()
        compose.onNodeWithText("live thought").assertDoesNotExist()
        compose.runOnIdle {
            messages.value = listOf(thought("live", "live thought delta", streaming = true))
        }
        compose.onNodeWithText("live thought delta").assertDoesNotExist()

        compose.onNodeWithText("思考中…").performClick()
        compose.onNodeWithText("live thought delta").assertIsDisplayed()
        compose.runOnIdle {
            messages.value = listOf(
                thought("history", "history thought", streaming = false),
                reply("old-reply", "Earlier answer", streaming = false),
                thought("live", "completed thought", streaming = false),
            )
        }
        compose.onNodeWithText("completed thought").assertIsDisplayed()
        compose.onNodeWithText("history thought").assertDoesNotExist()
        compose.onAllNodes(hasText("思考摘要"))[1].performClick()
        compose.onNodeWithText("completed thought").assertDoesNotExist()
        compose.onAllNodes(hasText("思考摘要"))[0].performClick()
        compose.onNodeWithText("history thought").assertIsDisplayed()
        compose.onNodeWithText("completed thought").assertDoesNotExist()
    }

    @Test
    fun touchingOlderContentPausesStreamingFollowUntilTheReaderReturns() {
        val history = List(18) { index ->
            TranscriptItem("history-$index", TranscriptKind.USER, text = "Previous message $index")
        }
        val longReply = List(36) { "Reply paragraph ${it + 1}" }.joinToString("\n\n")
        val messages = mutableStateOf<List<TranscriptItem>>(emptyList())
        reportStage("scroll-start")
        val listState = showTranscript(messages)
        reportStage("scroll-rendered")
        compose.runOnIdle { messages.value = history }
        compose.onNodeWithText("Previous message 17").assertIsDisplayed()
        assertFalse(compose.runOnIdle { listState.canScrollForward })
        reportStage("history-at-end")

        val transcript = compose.onNode(hasScrollAction())
        compose.runOnIdle {
            messages.value = history + thought("live", "first hidden thought", streaming = true)
        }
        compose.onNodeWithText("思考中…").assertIsDisplayed()
        transcript.performTouchInput {
            swipe(center, Offset(center.x, height * 0.78f), durationMillis = 500)
        }
        compose.onNodeWithText("回到最新 ↓").assertIsDisplayed()
        val thinkingAnchor = compose.runOnIdle { positionOf(listState) }
        reportStage("scrolled-during-thinking")
        compose.runOnIdle {
            messages.value = history + thought("live", "next hidden thought", streaming = true)
        }
        compose.waitForIdle()
        assertEquals(thinkingAnchor, compose.runOnIdle { positionOf(listState) })
        compose.runOnIdle {
            messages.value = history + thought("live", "next hidden thought", streaming = false) +
                reply("body", "$longReply\n\nFirst live tail", streaming = true)
        }
        compose.waitForIdle()
        assertEquals(thinkingAnchor, compose.runOnIdle { positionOf(listState) })
        compose.onNodeWithText("回到最新 ↓").performClick()
        compose.onNodeWithText("First live tail").assertIsDisplayed()
        reportStage("live-tail-visible")
        transcript.performTouchInput {
            swipe(center, Offset(center.x, height * 0.78f), durationMillis = 500)
        }
        compose.onNodeWithText("回到最新 ↓").assertIsDisplayed()
        val anchor = compose.runOnIdle { positionOf(listState) }

        compose.runOnIdle {
            messages.value = history + thought("live", "next hidden thought", streaming = false) +
                reply("body", "$longReply\n\nFirst live tail\n\nAnother live paragraph", streaming = true)
        }
        compose.waitForIdle()
        assertEquals(anchor, compose.runOnIdle { positionOf(listState) })
        reportStage("stream-anchor-stable")
        compose.runOnIdle {
            messages.value = history + thought("live", "finished thought", streaming = false) +
                reply("body", "$longReply\n\nFinal answer marker", streaming = false)
        }
        compose.waitForIdle()
        assertEquals(anchor, compose.runOnIdle { positionOf(listState) })
        reportStage("terminal-anchor-stable")

        compose.onNodeWithText("回到最新 ↓").performClick()
        compose.onNodeWithText("Final answer marker").assertIsDisplayed()
        assertFalse(compose.runOnIdle { listState.canScrollForward })
        compose.runOnIdle {
            messages.value = messages.value + reply("next", "$longReply\n\nNew turn live tail", streaming = true)
        }
        compose.onNodeWithText("New turn live tail").assertIsDisplayed()

        transcript.performTouchInput {
            swipe(center, Offset(center.x, height * 0.74f), durationMillis = 500)
        }
        assertTrue(compose.runOnIdle { listState.canScrollForward })
        transcript.performTouchInput {
            swipe(center, Offset(center.x, height * 0.12f), durationMillis = 500)
        }
        assertFalse(compose.runOnIdle { listState.canScrollForward })
        compose.runOnIdle {
            messages.value = messages.value.dropLast(1) +
                reply("next", "$longReply\n\nNew turn live tail\n\nTail after manual return", streaming = true)
        }
        compose.onNodeWithText("Tail after manual return").assertIsDisplayed()
        assertFalse(compose.runOnIdle { listState.canScrollForward })
        reportStage("manual-return-follows")
    }

    private fun showTranscript(messages: State<List<TranscriptItem>>): LazyListState {
        lateinit var listState: LazyListState
        compose.setContent {
            AgentPlatformTheme {
                Box(Modifier.fillMaxSize()) {
                    val scroll = rememberRemoteTranscriptScroll()
                    listState = scroll.listState
                    val items = messages.value
                    val blocks = remember(items) { groupTranscript(items) }
                    RemoteTranscriptArea(
                        seeded = true,
                        seedError = "",
                        scroll = scroll,
                        blocks = blocks,
                        connected = true,
                        canReconnect = false,
                        onReconnect = {},
                        runtimeLabel = "Codex",
                        isWaitingFirstAssistant = false,
                    )
                }
            }
        }
        return compose.runOnIdle { listState }
    }

    private fun positionOf(listState: LazyListState): Pair<Int, Int> =
        listState.firstVisibleItemIndex to listState.firstVisibleItemScrollOffset

    private fun reportStage(stage: String) {
        InstrumentationRegistry.getInstrumentation().sendStatus(0, Bundle().apply {
            putString("transcript_test_stage", stage)
        })
    }

    private fun thought(id: String, text: String, streaming: Boolean): TranscriptItem =
        TranscriptItem(
            id, TranscriptKind.ASSISTANT,
            text = if (streaming) "<thinking>$text" else "<thinking>$text</thinking>",
            streaming = streaming,
        )

    private fun reply(id: String, text: String, streaming: Boolean): TranscriptItem =
        TranscriptItem(id, TranscriptKind.ASSISTANT, text = text, streaming = streaming)
}
