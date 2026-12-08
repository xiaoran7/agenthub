package com.agentplatform.mobile.notify

import androidx.annotation.DrawableRes
import com.agentplatform.mobile.R
import com.agentplatform.mobile.data.AppIconManager

internal data class NotificationIconAppearance(
    val presetId: String,
    @DrawableRes val smallIconRes: Int,
    @DrawableRes val backgroundDrawableRes: Int,
    val accentColorArgb: Int,
    val usesConversationShortcut: Boolean = false,
    val setsRightSideLargeIcon: Boolean = false,
)

/**
 * Resolves the clean standard-notification icon appearance for [AppIconPreset]:
 * monochrome status-bar smallIcon + preset accent tint, without Conversation
 * Shortcut circle-cropping or duplicate right-side largeIcon thumbnails.
 */
internal object NotificationIconRenderer {
    fun appearanceFor(presetId: String): NotificationIconAppearance {
        val preset = AppIconManager.presetById(presetId)
        return NotificationIconAppearance(
            presetId = preset.id,
            smallIconRes = R.drawable.ic_notification_agenthub,
            backgroundDrawableRes = preset.backgroundDrawableRes,
            accentColorArgb = preset.notificationColorArgb,
            usesConversationShortcut = false,
            setsRightSideLargeIcon = false,
        )
    }
}
