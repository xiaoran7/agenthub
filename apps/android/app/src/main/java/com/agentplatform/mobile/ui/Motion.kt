package com.agentplatform.mobile.ui

import androidx.compose.animation.ContentTransform
import androidx.compose.animation.SizeTransform
import androidx.compose.animation.core.CubicBezierEasing
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInHorizontally
import androidx.compose.animation.slideOutHorizontally

object MotionTokens {
    const val Quick = 150
    const val Standard = 240

    /** Emphasized duration for full-screen push/pop navigation transitions. */
    const val Emphasized = 280

    /** Smooth iOS/Material decelerating curve for screen pushes and pops. */
    val StandardEasing = CubicBezierEasing(0.22f, 1.0f, 0.36f, 1.0f)
    val ExitEasing = CubicBezierEasing(0.4f, 0.0f, 1.0f, 1.0f)
}

internal enum class RouteTransitionDirection {
    /** Entering a deeper screen: incoming slides in from right, previous shifts left. */
    FORWARD,

    /** Returning to a parent screen: current slides out to right, parent enters from left. */
    BACKWARD,

    /** Lateral or auth state change: gentle crossfade with no misleading horizontal slide. */
    CROSSFADE,
}

/**
 * Total ordering for all screens:
 * - Top-level bottom bar tabs follow their exact left-to-right visual order:
 *     sessions (0) < active (1) < hosts (2) < usage (3) < settings (4)
 * - Hierarchical detail/flow screens sit above every top-level tab:
 *     host_detail (5) < launch (6) < session (7)
 */
internal fun routeLayerRank(route: String): Int =
    when (route) {
        DEST_SESSIONS -> 0
        DEST_ACTIVE -> 1
        DEST_HOSTS -> 2
        DEST_USAGE -> 3
        DEST_SETTINGS -> 4
        "host_detail" -> 5
        "launch" -> 6
        "session" -> 7
        else -> -1
    }

internal fun routeTransitionDirection(
    from: String,
    to: String,
    useSideRail: Boolean = false,
): RouteTransitionDirection {
    if (from == to) return RouteTransitionDirection.CROSSFADE
    if (from == "gate" || to == "gate") return RouteTransitionDirection.CROSSFADE
    if (useSideRail && from in TOP_LEVEL_DESTINATIONS && to in TOP_LEVEL_DESTINATIONS) {
        return RouteTransitionDirection.CROSSFADE
    }
    val fromRank = routeLayerRank(from)
    val toRank = routeLayerRank(to)
    return when {
        fromRank < 0 || toRank < 0 -> RouteTransitionDirection.CROSSFADE
        toRank > fromRank -> RouteTransitionDirection.FORWARD
        toRank < fromRank -> RouteTransitionDirection.BACKWARD
        else -> RouteTransitionDirection.CROSSFADE
    }
}

internal fun screenTransitionSpec(
    from: String,
    to: String,
    useSideRail: Boolean,
): ContentTransform {
    val direction = routeTransitionDirection(from, to, useSideRail)
    val targetZ = routeLayerRank(to).coerceAtLeast(0).toFloat()
    val isTopLevelSibling = !useSideRail && from in TOP_LEVEL_DESTINATIONS && to in TOP_LEVEL_DESTINATIONS
    if (isTopLevelSibling && (direction == RouteTransitionDirection.FORWARD || direction == RouteTransitionDirection.BACKWARD)) {
        // Symmetric Shared-Axis-X glide matching bottom-tab physical order:
        // tapping a tab to the right enters from right & exits left; tapping left reverses symmetrically.
        val sign = if (direction == RouteTransitionDirection.FORWARD) 1 else -1
        val tabSlideSpec = tween<androidx.compose.ui.unit.IntOffset>(MotionTokens.Standard, easing = MotionTokens.StandardEasing)
        val enter =
            slideInHorizontally(tabSlideSpec) { fullWidth -> sign * (fullWidth * 0.22f).toInt() } +
                fadeIn(tween(MotionTokens.Standard, easing = MotionTokens.StandardEasing))
        val exit =
            slideOutHorizontally(tabSlideSpec) { fullWidth -> -sign * (fullWidth * 0.22f).toInt() } +
                fadeOut(tween(MotionTokens.Quick, easing = MotionTokens.ExitEasing))
        return ContentTransform(
            targetContentEnter = enter,
            initialContentExit = exit,
            targetContentZIndex = targetZ,
            sizeTransform = SizeTransform(clip = false),
        )
    }
    val enterSpec = tween<androidx.compose.ui.unit.IntOffset>(MotionTokens.Emphasized, easing = MotionTokens.StandardEasing)
    val exitSpec = tween<androidx.compose.ui.unit.IntOffset>(MotionTokens.Emphasized, easing = MotionTokens.StandardEasing)
    return when (direction) {
        RouteTransitionDirection.FORWARD -> {
            val enter =
                slideInHorizontally(enterSpec) { fullWidth -> (fullWidth * 0.92f).toInt() } +
                    fadeIn(tween(MotionTokens.Quick, easing = MotionTokens.StandardEasing))
            val exit =
                slideOutHorizontally(exitSpec) { fullWidth -> -(fullWidth * 0.24f).toInt() } +
                    fadeOut(tween(MotionTokens.Standard, easing = MotionTokens.ExitEasing), targetAlpha = 0.85f)
            ContentTransform(
                targetContentEnter = enter,
                initialContentExit = exit,
                targetContentZIndex = targetZ,
                sizeTransform = SizeTransform(clip = false),
            )
        }
        RouteTransitionDirection.BACKWARD -> {
            val enter =
                slideInHorizontally(enterSpec) { fullWidth -> -(fullWidth * 0.24f).toInt() } +
                    fadeIn(tween(MotionTokens.Standard, easing = MotionTokens.StandardEasing), initialAlpha = 0.85f)
            val exit =
                slideOutHorizontally(exitSpec) { fullWidth -> (fullWidth * 0.95f).toInt() } +
                    fadeOut(tween(MotionTokens.Emphasized, easing = MotionTokens.ExitEasing))
            ContentTransform(
                targetContentEnter = enter,
                initialContentExit = exit,
                targetContentZIndex = targetZ,
                sizeTransform = SizeTransform(clip = false),
            )
        }
        RouteTransitionDirection.CROSSFADE -> {
            ContentTransform(
                targetContentEnter = fadeIn(tween(MotionTokens.Standard)),
                initialContentExit = fadeOut(tween(MotionTokens.Quick)),
                targetContentZIndex = targetZ,
                sizeTransform = SizeTransform(clip = false),
            )
        }
    }
}
