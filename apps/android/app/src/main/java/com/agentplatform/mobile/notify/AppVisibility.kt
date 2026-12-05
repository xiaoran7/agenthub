package com.agentplatform.mobile.notify

import android.app.Activity
import android.app.Application
import android.os.Bundle
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow

/**
 * Tracks foreground visibility and the currently open session key so we
 * suppress redundant OS notifications for the conversation already on screen
 * (ported from Kyllene's AppVisibility).
 */
object AppVisibility : Application.ActivityLifecycleCallbacks {
    private var startedCount = 0
    private val _visible = MutableStateFlow(false)
    val visible: StateFlow<Boolean> = _visible.asStateFlow()

    private val _activeSessionKey = MutableStateFlow<String?>(null)
    val activeSessionKey: StateFlow<String?> = _activeSessionKey.asStateFlow()

    fun install(app: Application) {
        app.registerActivityLifecycleCallbacks(this)
    }

    fun setActiveSession(sessionKey: String?) {
        _activeSessionKey.value = sessionKey?.takeIf { it.isNotBlank() }
    }

    fun isViewingSession(sessionKey: String?): Boolean =
        _visible.value && !sessionKey.isNullOrBlank() && _activeSessionKey.value == sessionKey

    override fun onActivityStarted(activity: Activity) {
        startedCount += 1
        _visible.value = startedCount > 0
    }

    override fun onActivityStopped(activity: Activity) {
        startedCount = (startedCount - 1).coerceAtLeast(0)
        _visible.value = startedCount > 0
    }

    override fun onActivityCreated(activity: Activity, savedInstanceState: Bundle?) = Unit
    override fun onActivityResumed(activity: Activity) = Unit
    override fun onActivityPaused(activity: Activity) = Unit
    override fun onActivitySaveInstanceState(activity: Activity, outState: Bundle) = Unit
    override fun onActivityDestroyed(activity: Activity) = Unit
}
