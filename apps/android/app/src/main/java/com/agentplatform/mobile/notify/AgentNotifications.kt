package com.agentplatform.mobile.notify

import android.Manifest
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.app.RemoteInput
import androidx.core.content.ContextCompat
import androidx.core.content.pm.ShortcutManagerCompat
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean
import com.agentplatform.mobile.AgentHubActivity
import com.agentplatform.mobile.AgentHubApplication
import com.agentplatform.mobile.R
import com.agentplatform.mobile.data.AppConfig
import com.agentplatform.mobile.data.AppIconManager
import com.agentplatform.mobile.data.ApprovalNotificationPrimaryAction
import com.agentplatform.mobile.data.SecureConfigStore
import com.agentplatform.mobile.data.buildApprovalNotificationPlan

private typealias ActiveNotificationFactory = (presetId: String, silentUpdate: Boolean) -> Notification

/**
 * Central Android notification manager for AgentHub:
 * 4 dedicated channels, clean standard notifications (no Conversation Shortcut
 * circle-cropping or duplicate right-side largeIcon), authenticated lockscreen-safe
 * Approve/Decline & quick-reply actions, redacted VISIBILITY_PRIVATE previews,
 * collision-free IDs, and live in-shade accent refresh.
 */
object AgentNotifications {
    private const val LEGACY_CHANNEL_CONNECTION = "agenthub_connection"
    const val CHANNEL_CONNECTION = "agenthub_connection_v2"
    private const val LEGACY_CHANNEL_REQUESTS = "agenthub_requests"
    const val CHANNEL_REQUESTS = "agenthub_requests_v3"
    private const val LEGACY_CHANNEL_REPLIES = "agenthub_replies"
    private const val LEGACY_CHANNEL_REPLIES_V2 = "agenthub_replies_v2"
    const val CHANNEL_REPLIES = "agenthub_replies_v3"
    private const val LEGACY_CHANNEL_ERRORS = "agenthub_errors"
    const val CHANNEL_ERRORS = "agenthub_errors_v3"

    const val EXTRA_OPEN_SESSION_KEY = "open_session_key"
    const val EXTRA_DEEP_LINK_TOKEN = "deep_link_token"
    const val ACTION_APPROVAL_DECISION = "com.agentplatform.mobile.ACTION_APPROVAL_DECISION"
    const val ACTION_QUICK_REPLY = "com.agentplatform.mobile.ACTION_QUICK_REPLY"
    const val KEY_QUICK_REPLY_TEXT = "quick_reply_text"

    const val EXTRA_RUNNER_ID = "runner_id"
    const val EXTRA_HUB_SESSION_ID = "hub_session_id"
    const val EXTRA_HOST_GENERATION = "host_generation"
    const val EXTRA_APPROVAL_ID = "approval_id"
    const val EXTRA_APPROVED = "approved"
    const val EXTRA_NOTIFICATION_ID = "notification_id"

    const val FOREGROUND_NOTIFICATION_ID = 1001
    const val TEST_NOTIFICATION_ID = 9001
    internal const val DYNAMIC_ID_BASE = 10_000
    internal const val DYNAMIC_ID_SPAN = 1_000_000
    private const val MAX_TRACKED_ACTIVE = 24
    internal const val LEGACY_CONVERSATION_SHORTCUT_PREFIX = "ah_conv_"

    private val legacyShortcutsCleaned = AtomicBoolean(false)
    private val shortcutCleanupExecutor = Executors.newSingleThreadExecutor { r -> Thread(r, "ah-shortcut-clean").apply { isDaemon = true } }
    private val activeLock = Any()
    private val activeFactories =
        object : LinkedHashMap<Int, ActiveNotificationFactory>(MAX_TRACKED_ACTIVE, 0.75f, true) {
            override fun removeEldestEntry(eldest: MutableMap.MutableEntry<Int, ActiveNotificationFactory>?): Boolean =
                size > MAX_TRACKED_ACTIVE
        }

    internal fun notificationIdFor(tag: String): Int =
        DYNAMIC_ID_BASE + ((tag.hashCode() and 0x7FFFFFFF) % DYNAMIC_ID_SPAN)

    internal fun approvalNotificationId(approvalId: String): Int =
        notificationIdFor("approval:$approvalId")

    internal fun questionNotificationId(questionId: String): Int =
        notificationIdFor("question:$questionId")

    internal fun trustedSessionKey(context: Context, intent: Intent?, config: AppConfig?): String? {
        if (intent == null || config == null || intent.component?.className != AgentHubActivity::class.java.name) return null
        val key = runCatching { intent.getStringExtra(EXTRA_OPEN_SESSION_KEY) }.getOrNull() ?: return null
        val token = runCatching { intent.getStringExtra(EXTRA_DEEP_LINK_TOKEN) }.getOrNull() ?: return null
        return key.takeIf { token.length == 44 && NotificationSessionLink.verify(context, config, key, token) }
    }

    fun ensureChannels(context: Context) {
        val manager = context.getSystemService(NotificationManager::class.java) ?: return
        val alertSoundUri = NotificationChannelDiagnostics.defaultAlertSoundUri()
        val alertAudioAttrs = NotificationChannelDiagnostics.defaultAlertAudioAttributes()
        fun NotificationChannel.configureHeadsUpAlert(desc: String) {
            description = desc
            setSound(alertSoundUri, alertAudioAttrs)
            enableVibration(true)
            vibrationPattern = NotificationChannelDiagnostics.ALERT_VIBRATION_PATTERN
            enableLights(true)
            setShowBadge(true)
        }
        val channels =
            listOf(
                NotificationChannel(CHANNEL_CONNECTION, "后台实时监听", NotificationManager.IMPORTANCE_LOW).apply {
                    description = "保持与 AgentHub Gateway 的长连接，静默显示后台连接状态"
                    setSound(null, null)
                    enableVibration(false)
                    setShowBadge(false)
                },
                NotificationChannel(CHANNEL_REQUESTS, "审批与提问横幅提醒", NotificationManager.IMPORTANCE_HIGH).apply {
                    configureHeadsUpAlert("当电脑端 Agent 等待授权放行或等待你回答时弹出横幅并响铃")
                },
                NotificationChannel(CHANNEL_REPLIES, "任务完成与回复横幅", NotificationManager.IMPORTANCE_HIGH).apply {
                    configureHeadsUpAlert("当 Agent 完成一轮任务并给出回复时弹出横幅并响铃")
                },
                NotificationChannel(CHANNEL_ERRORS, "执行异常与断线横幅", NotificationManager.IMPORTANCE_HIGH).apply {
                    configureHeadsUpAlert("当 Agent 任务出错或电脑端连接中断时弹出横幅并响铃")
                },
            )
        manager.createNotificationChannels(channels)
        runCatching { manager.deleteNotificationChannel(LEGACY_CHANNEL_CONNECTION) }
        runCatching { manager.deleteNotificationChannel(LEGACY_CHANNEL_REQUESTS) }
        runCatching { manager.deleteNotificationChannel(LEGACY_CHANNEL_REPLIES) }
        runCatching { manager.deleteNotificationChannel(LEGACY_CHANNEL_REPLIES_V2) }
        runCatching { manager.deleteNotificationChannel(LEGACY_CHANNEL_ERRORS) }
        clearLegacyConversationShortcuts(context)
    }

    fun channelHeadsUpReady(context: Context): Boolean {
        if (!hasNotificationPermission(context)) return false
        if (!NotificationManagerCompat.from(context).areNotificationsEnabled()) return false
        ensureChannels(context)
        val manager = context.getSystemService(NotificationManager::class.java) ?: return true
        return listOf(CHANNEL_REQUESTS, CHANNEL_REPLIES, CHANNEL_ERRORS).all { id ->
            val ch = manager.getNotificationChannel(id)
            ch == null || NotificationChannelDiagnostics.evaluateAlertChannelHeadsUpAndSoundReady(
                importance = ch.importance,
                hasSound = ch.sound != null,
            )
        }
    }

    fun hasNotificationPermission(context: Context): Boolean {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) return true
        return ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) ==
            PackageManager.PERMISSION_GRANTED
    }

    data class MonitorNotificationState(
        val gatewayEnabled: Boolean,
        val gatewayConnected: Boolean,
        val gatewayEverConnected: Boolean = false,
        val ntfyEnabled: Boolean = false,
        val ntfyConnected: Boolean = false,
        val ntfyEverConnected: Boolean = false,
    )

    internal fun formatMonitorNotificationText(state: MonitorNotificationState): String =
        when {
            state.gatewayEnabled && state.ntfyEnabled ->
                when {
                    state.gatewayConnected && state.ntfyConnected -> "已连接 Gateway 与 ntfy，随时推送审批与完成通知"
                    state.gatewayConnected ->
                        if (state.ntfyEverConnected) "已连接 Gateway · ntfy 重连中" else "已连接 Gateway · 正在连接 ntfy"
                    state.ntfyConnected ->
                        if (state.gatewayEverConnected) "已连接 ntfy · Gateway 重连中" else "已连接 ntfy · 正在连接 Gateway"
                    state.gatewayEverConnected -> "正在重新连接 Gateway…"
                    else -> "正在连接 Gateway…"
                }
            state.gatewayEnabled ->
                when {
                    state.gatewayConnected -> "已连接 Gateway，随时推送审批与完成通知"
                    state.gatewayEverConnected -> "正在重新连接 Gateway…"
                    else -> "正在连接 Gateway…"
                }
            state.ntfyEnabled ->
                when {
                    state.ntfyConnected -> "已连接 ntfy 推送通道，等待远端消息"
                    state.ntfyEverConnected -> "正在重新连接 ntfy 推送通道…"
                    else -> "正在连接 ntfy 推送通道…"
                }
            else -> "正在初始化后台实时监听…"
        }

    internal fun iconAppearanceFor(presetId: String): NotificationIconAppearance =
        NotificationIconRenderer.appearanceFor(presetId)

    internal fun isLegacyConversationShortcutId(id: String): Boolean =
        id.startsWith(LEGACY_CONVERSATION_SHORTCUT_PREFIX)

    /**
     * Removes legacy `ah_conv_*` dynamic/long-lived shortcuts published by earlier
     * versions so Android/OEM SystemUI cleanly reverts all notifications to standard
     * rounded-square app icon layout without circle-cropped avatars or corner badges.
     */
    fun clearLegacyConversationShortcuts(context: Context, force: Boolean = false) {
        if (!force && legacyShortcutsCleaned.get()) return
        val appCtx = context.applicationContext
        runCatching {
            shortcutCleanupExecutor.execute {
                val existing =
                    runCatching {
                        ShortcutManagerCompat.getShortcuts(
                            appCtx,
                            ShortcutManagerCompat.FLAG_MATCH_DYNAMIC or ShortcutManagerCompat.FLAG_MATCH_CACHED,
                        )
                    }.getOrElse {
                        runCatching { ShortcutManagerCompat.getDynamicShortcuts(appCtx) }.getOrDefault(emptyList())
                    }
                val legacyIds = existing.map { it.id }.filter(::isLegacyConversationShortcutId).distinct()
                if (legacyIds.isNotEmpty()) {
                    runCatching { ShortcutManagerCompat.removeDynamicShortcuts(appCtx, legacyIds) }
                    runCatching { ShortcutManagerCompat.removeLongLivedShortcuts(appCtx, legacyIds) }
                }
                legacyShortcutsCleaned.set(true)
            }
        }
    }

    /** Clean standard notification builder (never sets `largeIcon` or `MessagingStyle`). */
    private fun plainBaseBuilder(context: Context, channelId: String, iconPresetId: String? = null): NotificationCompat.Builder {
        val preset = AppIconManager.resolveActivePreset(context, iconPresetId)
        return NotificationCompat.Builder(context, channelId)
            .setSmallIcon(R.drawable.ic_notification_agenthub)
            .setColor(preset.notificationColorArgb)
    }

    private fun standardAlertBuilder(
        context: Context,
        channelId: String,
        title: String,
        body: String,
        iconPresetId: String? = null,
    ): NotificationCompat.Builder {
        val safeTitle = title.trim().ifBlank { "AgentHub" }
        val safeBody = body.trim().ifBlank { safeTitle }
        return plainBaseBuilder(context, channelId, iconPresetId)
            .setContentTitle(safeTitle)
            .setContentText(safeBody)
            .setStyle(
                NotificationCompat.BigTextStyle()
                    .setBigContentTitle(safeTitle)
                    .bigText(safeBody),
            )
    }

    private fun NotificationCompat.Builder.applyAlertBehavior(timestampMs: Long, silentUpdate: Boolean): NotificationCompat.Builder =
        setPriority(if (silentUpdate) NotificationCompat.PRIORITY_LOW else NotificationCompat.PRIORITY_MAX)
            .setDefaults(if (silentUpdate) 0 else NotificationCompat.DEFAULT_ALL)
            .setWhen(timestampMs)
            .setShowWhen(true)
            .setOnlyAlertOnce(silentUpdate)
            .setSilent(silentUpdate)

    private fun buildPrivateAlertBuilder(
        context: Context,
        channelId: String,
        category: String,
        title: String,
        body: String,
        openIntent: PendingIntent,
        publicTitle: String,
        publicBody: String,
        includeUnlockAction: Boolean,
        presetId: String,
        postedAtMs: Long,
        silentUpdate: Boolean,
    ): NotificationCompat.Builder =
        standardAlertBuilder(
            context = context,
            channelId = channelId,
            title = title,
            body = body,
            iconPresetId = presetId,
        )
            .setCategory(category)
            .applyAlertBehavior(postedAtMs, silentUpdate)
            .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
            .setPublicVersion(
                redactedPublicNotification(
                    context = context,
                    channelId = channelId,
                    publicTitle = publicTitle,
                    publicBody = publicBody,
                    openAfterUnlock = openIntent,
                    includeUnlockAction = includeUnlockAction,
                    iconPresetId = presetId,
                ),
            )
            .setAutoCancel(true)
            .setContentIntent(openIntent)

    fun connectionNotification(context: Context, connected: Boolean): Notification =
        connectionNotification(
            context,
            formatMonitorNotificationText(
                MonitorNotificationState(
                    gatewayEnabled = true,
                    gatewayConnected = connected,
                    gatewayEverConnected = !connected,
                ),
            ),
        )

    fun connectionNotification(
        context: Context,
        statusText: String,
        iconPresetId: String? = null,
    ): Notification {
        ensureChannels(context)
        val openIntent = openSessionPendingIntent(context, null, "fg_conn", FOREGROUND_NOTIFICATION_ID)
        return plainBaseBuilder(context, CHANNEL_CONNECTION, iconPresetId)
            .setContentTitle("AgentHub 实时守护中")
            .setContentText(statusText)
            .setCategory(NotificationCompat.CATEGORY_SERVICE)
            .setOngoing(true)
            .setSilent(true)
            .setOnlyAlertOnce(true)
            .setShowWhen(false)
            .setContentIntent(openIntent)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .build()
    }

    private fun redactedPublicNotification(
        context: Context,
        channelId: String,
        publicTitle: String,
        publicBody: String,
        openAfterUnlock: PendingIntent? = null,
        includeUnlockAction: Boolean = openAfterUnlock != null,
        iconPresetId: String? = null,
    ): Notification =
        plainBaseBuilder(context, channelId, iconPresetId)
            .setContentTitle(publicTitle)
            .setContentText(publicBody)
            .apply {
                if (openAfterUnlock != null) {
                    setContentIntent(openAfterUnlock)
                    if (includeUnlockAction) {
                        addAction(
                            NotificationCompat.Action.Builder(0, "解锁后处理", openAfterUnlock)
                                .setAuthenticationRequired(true)
                                .build(),
                        )
                    }
                }
            }
            .build()

    fun postApproval(
        context: Context,
        runnerId: String,
        hubSessionId: String,
        hostGeneration: String,
        approvalId: String,
        title: String,
        body: String,
        canApprove: Boolean = true,
        canDecline: Boolean = true,
        riskLevel: String? = null,
        hasDiff: Boolean = false,
    ) {
        if (!hasNotificationPermission(context)) return
        ensureChannels(context)
        val sessionKey = "$runnerId/$hubSessionId"
        val tag = "approval:$approvalId"
        val notifId = approvalNotificationId(approvalId)
        val plan = buildApprovalNotificationPlan(title, canApprove, canDecline, riskLevel, hasDiff)
        val cleanBody = toPlainNotificationText(body)
        val postedAtMs = System.currentTimeMillis()
        val openSession = openSessionPendingIntent(context, sessionKey, tag, notifId)

        postAndTrack(context, notifId) { presetId, silentUpdate ->
            val builder =
                buildPrivateAlertBuilder(
                    context = context,
                    channelId = CHANNEL_REQUESTS,
                    category = NotificationCompat.CATEGORY_MESSAGE,
                    title = plan.title,
                    body = cleanBody,
                    openIntent = openSession,
                    publicTitle = "AgentHub 等待授权",
                    publicBody = "解锁设备后查看或处理电脑端授权请求",
                    includeUnlockAction = true,
                    presetId = presetId,
                    postedAtMs = postedAtMs,
                    silentUpdate = silentUpdate,
                )
            when (plan.primaryAction) {
                ApprovalNotificationPrimaryAction.INLINE_APPROVE -> {
                    builder.addAction(
                        NotificationCompat.Action.Builder(
                            0,
                            "批准放行",
                            approvalActionIntent(context, runnerId, hubSessionId, hostGeneration, approvalId, true, notifId, notifId * 2 + 1),
                        )
                            .setAuthenticationRequired(true)
                            .build(),
                    )
                }
                ApprovalNotificationPrimaryAction.REVIEW_IN_SESSION -> {
                    builder.addAction(
                        NotificationCompat.Action.Builder(0, "查看详情", openSession)
                            .setAuthenticationRequired(true)
                            .build(),
                    )
                }
                ApprovalNotificationPrimaryAction.NONE -> Unit
            }
            if (plan.showDeclineAction) {
                builder.addAction(
                    NotificationCompat.Action.Builder(
                        0,
                        "拒绝",
                        approvalActionIntent(context, runnerId, hubSessionId, hostGeneration, approvalId, false, notifId, notifId * 2 + 2),
                    )
                        .setAuthenticationRequired(true)
                        .build(),
                )
            }
            builder.build()
        }
    }

    fun postQuestion(
        context: Context,
        runnerId: String,
        hubSessionId: String,
        questionId: String,
        title: String,
        body: String,
    ) {
        if (!hasNotificationPermission(context)) return
        ensureChannels(context)
        val sessionKey = "$runnerId/$hubSessionId"
        val tag = "question:$questionId"
        val notifId = questionNotificationId(questionId)
        val cleanTitle = title.ifBlank { "Agent 等待你的回答" }
        val cleanBody = toPlainNotificationText(body.ifBlank { "Agent 等待你的回复" })
        val postedAtMs = System.currentTimeMillis()
        val openSession = openSessionPendingIntent(context, sessionKey, tag, notifId)

        postAndTrack(context, notifId) { presetId, silentUpdate ->
            buildPrivateAlertBuilder(
                context = context,
                channelId = CHANNEL_REQUESTS,
                category = NotificationCompat.CATEGORY_MESSAGE,
                title = cleanTitle,
                body = cleanBody,
                openIntent = openSession,
                publicTitle = "AgentHub 等待你的回答",
                publicBody = "解锁设备后查看问题",
                includeUnlockAction = true,
                presetId = presetId,
                postedAtMs = postedAtMs,
                silentUpdate = silentUpdate,
            ).build()
        }
    }

    fun postReply(
        context: Context,
        runnerId: String,
        hubSessionId: String,
        hostGeneration: String,
        title: String,
        body: String,
        allowQuickReply: Boolean = true,
    ) {
        if (!hasNotificationPermission(context)) return
        ensureChannels(context)
        val sessionKey = "$runnerId/$hubSessionId"
        val tag = "reply:$sessionKey"
        val notifId = notificationIdFor(tag)
        val cleanTitle = title.ifBlank { "任务已完成" }
        val cleanBody = toPlainNotificationText(body.ifBlank { "Agent 已完成本轮回复" })
        val postedAtMs = System.currentTimeMillis()
        val openSession = openSessionPendingIntent(context, sessionKey, tag, notifId)

        postAndTrack(context, notifId) { presetId, silentUpdate ->
            val builder =
                buildPrivateAlertBuilder(
                    context = context,
                    channelId = CHANNEL_REPLIES,
                    category = NotificationCompat.CATEGORY_MESSAGE,
                    title = cleanTitle,
                    body = cleanBody,
                    openIntent = openSession,
                    publicTitle = "AgentHub 任务已完成",
                    publicBody = "解锁设备后查看回复详情",
                    includeUnlockAction = false,
                    presetId = presetId,
                    postedAtMs = postedAtMs,
                    silentUpdate = silentUpdate,
                )
            if (allowQuickReply && runnerId.isNotBlank() && hubSessionId.isNotBlank() && hostGeneration.isNotBlank()) {
                val remoteInput = RemoteInput.Builder(KEY_QUICK_REPLY_TEXT).setLabel("直接回复指令…").build()
                val replyIntent =
                    Intent(context, NotificationActionReceiver::class.java).apply {
                        action = ACTION_QUICK_REPLY
                        data = Uri.parse("agenthub://notif/reply/${Uri.encode(sessionKey)}")
                        putExtra(EXTRA_RUNNER_ID, runnerId)
                        putExtra(EXTRA_HUB_SESSION_ID, hubSessionId)
                        putExtra(EXTRA_HOST_GENERATION, hostGeneration)
                        putExtra(EXTRA_NOTIFICATION_ID, notifId)
                    }
                val flags =
                    PendingIntent.FLAG_UPDATE_CURRENT or
                        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) PendingIntent.FLAG_MUTABLE else 0
                val pendingReply = PendingIntent.getBroadcast(context, notifId * 2 + 3, replyIntent, flags)
                builder.addAction(
                    NotificationCompat.Action.Builder(0, "快速回复", pendingReply)
                        .addRemoteInput(remoteInput)
                        .setAllowGeneratedReplies(false)
                        .setAuthenticationRequired(true)
                        .build(),
                )
            }
            builder.build()
        }
    }

    fun postExternalPush(
        context: Context,
        messageId: String,
        title: String,
        body: String,
    ) {
        if (!hasNotificationPermission(context)) return
        ensureChannels(context)
        val tag = "ntfy:${messageId.ifBlank { System.nanoTime().toString() }}"
        val notifId = notificationIdFor(tag)
        val cleanTitle = title.ifBlank { "AgentHub 远端推送" }
        val cleanBody = toPlainNotificationText(body)
        val postedAtMs = System.currentTimeMillis()
        val openSession = openSessionPendingIntent(context, null, tag, notifId)

        postAndTrack(context, notifId) { presetId, silentUpdate ->
            buildPrivateAlertBuilder(
                context = context,
                channelId = CHANNEL_REPLIES,
                category = NotificationCompat.CATEGORY_MESSAGE,
                title = cleanTitle,
                body = cleanBody,
                openIntent = openSession,
                publicTitle = "AgentHub 远端推送",
                publicBody = "解锁设备后查看推送内容",
                includeUnlockAction = false,
                presetId = presetId,
                postedAtMs = postedAtMs,
                silentUpdate = silentUpdate,
            ).build()
        }
    }

    fun postError(
        context: Context,
        sessionKey: String?,
        title: String,
        body: String,
    ) {
        if (!hasNotificationPermission(context)) return
        ensureChannels(context)
        val tag = "error:${sessionKey ?: title}"
        val notifId = notificationIdFor(tag)
        val cleanTitle = title.ifBlank { "执行异常" }
        val cleanBody = toPlainNotificationText(body)
        val postedAtMs = System.currentTimeMillis()
        val openSession = openSessionPendingIntent(context, sessionKey, tag, notifId)

        postAndTrack(context, notifId) { presetId, silentUpdate ->
            buildPrivateAlertBuilder(
                context = context,
                channelId = CHANNEL_ERRORS,
                category = NotificationCompat.CATEGORY_MESSAGE,
                title = cleanTitle,
                body = cleanBody,
                openIntent = openSession,
                publicTitle = "AgentHub 执行异常",
                publicBody = "解锁设备后查看错误详情",
                includeUnlockAction = false,
                presetId = presetId,
                postedAtMs = postedAtMs,
                silentUpdate = silentUpdate,
            ).build()
        }
    }

    fun sendTestNotification(context: Context): Boolean {
        if (!hasNotificationPermission(context)) return false
        ensureChannels(context)
        val postedAtMs = System.currentTimeMillis()
        val openIntent = openSessionPendingIntent(context, null, "test", TEST_NOTIFICATION_ID)
        return postAndTrack(context, TEST_NOTIFICATION_ID) { presetId, silentUpdate ->
            standardAlertBuilder(
                context = context,
                channelId = CHANNEL_REPLIES,
                title = "AgentHub 通知测试成功",
                body = "横幅提醒、审批放行与快速回复通道均已就绪。",
                iconPresetId = presetId,
            )
                .setCategory(NotificationCompat.CATEGORY_MESSAGE)
                .applyAlertBehavior(postedAtMs, silentUpdate)
                .setAutoCancel(true)
                .setContentIntent(openIntent)
                .build()
        }
    }

    /**
     * Cleans any legacy conversation shortcuts, refreshes the foreground monitor
     * notification, and silently re-posts visible shade alerts with the active
     * accent color.
     */
    fun refreshActiveNotifications(context: Context, iconPresetId: String? = null) {
        val appCtx = context.applicationContext
        val preset = AppIconManager.resolveActivePreset(appCtx, iconPresetId)
        clearLegacyConversationShortcuts(appCtx)
        AgentMonitorService.refreshNotificationIcon(appCtx, preset.id)

        if (!hasNotificationPermission(appCtx)) return
        val activeIds =
            runCatching {
                appCtx.getSystemService(NotificationManager::class.java)
                    ?.activeNotifications
                    ?.map { it.id }
                    ?.toSet()
            }.getOrNull() ?: return

        val toRefresh =
            synchronized(activeLock) {
                activeFactories.keys.retainAll(activeIds)
                activeFactories.entries
                    .filter { it.key != FOREGROUND_NOTIFICATION_ID }
                    .map { it.key to it.value }
            }
        for ((notifId, factory) in toRefresh) {
            val rebuilt = runCatching { factory(preset.id, true) }.getOrNull() ?: continue
            notifySafely(appCtx, notifId, rebuilt)
        }
    }

    private fun postAndTrack(
        context: Context,
        notificationId: Int,
        factory: ActiveNotificationFactory,
    ): Boolean {
        val activePresetId = AppIconManager.resolveActivePreset(context).id
        val notification = factory(activePresetId, false)
        val posted = notifySafely(context, notificationId, notification)
        if (posted) {
            synchronized(activeLock) {
                activeFactories[notificationId] = factory
            }
            NotificationChannelDiagnostics.playFallbackSoundIfChannelMuted(context, notification.channelId)
        }
        return posted
    }

    private fun notifySafely(context: Context, notificationId: Int, notification: Notification): Boolean {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
            ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) !=
            PackageManager.PERMISSION_GRANTED
        ) {
            return false
        }
        return try {
            NotificationManagerCompat.from(context).notify(notificationId, notification)
            true
        } catch (_: SecurityException) {
            false
        } catch (_: Throwable) {
            false
        }
    }

    fun cancel(context: Context, notificationId: Int) {
        if (notificationId <= 0) return
        synchronized(activeLock) {
            activeFactories.remove(notificationId)
        }
        runCatching { NotificationManagerCompat.from(context).cancel(notificationId) }
    }

    internal fun clearSessionNotifications(context: Context) {
        NotificationSessionLink.reset(context)
        synchronized(activeLock) {
            activeFactories.keys.removeAll { it in DYNAMIC_ID_BASE until (DYNAMIC_ID_BASE + DYNAMIC_ID_SPAN) }
        }
        val manager = context.getSystemService(NotificationManager::class.java) ?: return
        manager.activeNotifications
            .filter { it.id in DYNAMIC_ID_BASE until (DYNAMIC_ID_BASE + DYNAMIC_ID_SPAN) }
            .forEach { manager.cancel(it.id) }
    }

    fun cancelApproval(context: Context, approvalId: String) {
        if (approvalId.isBlank()) return
        cancel(context, approvalNotificationId(approvalId))
    }

    fun cancelQuestion(context: Context, questionId: String) {
        if (questionId.isBlank()) return
        cancel(context, questionNotificationId(questionId))
    }

    private fun buildOpenSessionIntent(
        context: Context,
        sessionKey: String?,
        tag: String,
    ): Intent =
        Intent(context, AgentHubActivity::class.java).apply {
            action = Intent.ACTION_VIEW
            data = Uri.parse("agenthub://notif/open/${Uri.encode(tag)}")
            addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP)
            if (!sessionKey.isNullOrBlank()) {
                val cfg = (context.applicationContext as? AgentHubApplication)?.secureConfigStore?.load() ?: SecureConfigStore(context.applicationContext).load()
                val token = cfg?.let { NotificationSessionLink.sign(context, it, sessionKey) }
                if (token != null) {
                    putExtra(EXTRA_OPEN_SESSION_KEY, sessionKey)
                    putExtra(EXTRA_DEEP_LINK_TOKEN, token)
                }
            }
        }

    private fun openSessionPendingIntent(
        context: Context,
        sessionKey: String?,
        tag: String,
        requestCode: Int,
    ): PendingIntent =
        PendingIntent.getActivity(
            context,
            requestCode,
            buildOpenSessionIntent(context, sessionKey, tag),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )

    private fun approvalActionIntent(
        context: Context,
        runnerId: String,
        hubSessionId: String,
        hostGeneration: String,
        approvalId: String,
        approved: Boolean,
        notificationId: Int,
        requestCode: Int,
    ): PendingIntent {
        val intent =
            Intent(context, NotificationActionReceiver::class.java).apply {
                action = ACTION_APPROVAL_DECISION
                data = Uri.parse("agenthub://notif/approval/${Uri.encode(approvalId)}/$approved")
                putExtra(EXTRA_RUNNER_ID, runnerId)
                putExtra(EXTRA_HUB_SESSION_ID, hubSessionId)
                putExtra(EXTRA_HOST_GENERATION, hostGeneration)
                putExtra(EXTRA_APPROVAL_ID, approvalId)
                putExtra(EXTRA_APPROVED, approved)
                putExtra(EXTRA_NOTIFICATION_ID, notificationId)
            }
        return PendingIntent.getBroadcast(
            context,
            requestCode,
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
    }
}
