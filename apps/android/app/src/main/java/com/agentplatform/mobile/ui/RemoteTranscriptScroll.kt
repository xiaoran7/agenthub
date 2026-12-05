package com.agentplatform.mobile.ui

import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.MutableState
import androidx.compose.runtime.Stable
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.input.nestedscroll.NestedScrollConnection
import androidx.compose.ui.input.nestedscroll.NestedScrollSource
import androidx.compose.ui.unit.Velocity

@Composable
internal fun rememberRemoteTranscriptScroll(): RemoteTranscriptScroll {
    val listState = rememberLazyListState()
    val following = rememberSaveable { mutableStateOf(true) }
    return remember(listState, following) { RemoteTranscriptScroll(listState, following) }
}

@Stable
internal class RemoteTranscriptScroll(
    val listState: LazyListState,
    private val following: MutableState<Boolean>,
) : NestedScrollConnection {
    val shouldFollowLayout: Boolean
        get() = following.value && !listState.isScrollInProgress && listState.canScrollForward

    val canJumpToLatest: Boolean
        get() = !following.value && listState.canScrollForward

    fun pauseFollowing() {
        following.value = false
    }

    fun followLatest() {
        following.value = true
    }

    override fun onPreScroll(available: Offset, source: NestedScrollSource): Offset {
        if (source == NestedScrollSource.UserInput && available.y > 0f && listState.canScrollBackward) {
            pauseFollowing()
        }
        return Offset.Zero
    }

    override fun onPostScroll(consumed: Offset, available: Offset, source: NestedScrollSource): Offset {
        if (source == NestedScrollSource.UserInput && (consumed.y < 0f || available.y < 0f) &&
            !listState.canScrollForward
        ) {
            followLatest()
        }
        return Offset.Zero
    }

    override suspend fun onPostFling(consumed: Velocity, available: Velocity): Velocity {
        if (consumed.y < 0f && !listState.canScrollForward) followLatest()
        return Velocity.Zero
    }
}
