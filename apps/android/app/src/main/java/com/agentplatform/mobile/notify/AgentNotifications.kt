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
import com.agentplatform.mobile.AgentHubActivity
import com.agentplatform.mobile.AgentHubApplication
import com.agentplatform.mobile.R
import com.agentplatform.mobile.data.AppConfig

/**
 * Central Android notification manager for AgentHub:
 * 4 dedicated channels, authenticated lockscreen-safe Approve/Decline & quick-reply
 * actions, redacted VISIBILITY_PRIVATE previews, collision-free IDs, and signed
 * internal deep-link tokens.
 */
object AgentNotifications {
    const val CHANNEL_CONNECTION = "agenthub_connection"
    const val CHANNEL_REQUESTS = "agenthub_requests"
    private const val LEGACY_CHANNEL_REPLIES = "agenthub_replies"
    const val CHANNEL_REPLIES = "agenthub_replies_v2"
    const val CHANNEL_ERRORS = "agenthub_errors"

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
        val channels =
            listOf(
                NotificationChannel(
                    CHANNEL_CONNECTION,
                    "后台实时监听",
                    NotificationManager.IMPORTANCE_MIN,
                ).apply {
                    description = "保持与 AgentHub Gateway 的长连接，及时接收电脑端审批与完成通知"
                    setShowBadge(false)
                },
                NotificationChannel(
                    CHANNEL_REQUESTS,
                    "审批与提问请求",
                    NotificationManager.IMPORTANCE_HIGH,
                ).apply {
                    description = "当电脑端 Agent 等待授权放行或等待你回答时立即提醒"
                    enableVibration(true)
                    setShowBadge(true)
                },
                NotificationChannel(
                    CHANNEL_REPLIES,
                    "任务完成与回复",
                    NotificationManager.IMPORTANCE_HIGH,
                ).apply {
                    description = "当 Agent 完成一轮任务并给出回复时弹出横幅提醒"
                    enableVibration(true)
                    setShowBadge(true)
                },
                NotificationChannel(
                    CHANNEL_ERRORS,
                    "执行异常与断线",
                    NotificationManager.IMPORTANCE_HIGH,
                ).apply {
                    description = "当 Agent 任务出错或电脑端连接中断时提醒"
                    enableVibration(true)
                    setShowBadge(true)
                },
            )
        manager.createNotificationChannels(channels)
        runCatching { manager.deleteNotificationChannel(LEGACY_CHANNEL_REPLIES) }
    }

    fun channelHeadsUpReady(context: Context): Boolean {
        if (!hasNotificationPermission(context)) return false
        if (!NotificationManagerCompat.from(context).areNotificationsEnabled()) return false
        ensureChannels(context)
        val manager = context.getSystemService(NotificationManager::class.java) ?: return true
        val req = manager.getNotificationChannel(CHANNEL_REQUESTS)
        val rep = manager.getNotificationChannel(CHANNEL_REPLIES)
        return (req == null || req.importance >= NotificationManager.IMPORTANCE_HIGH) &&
            (rep == null || rep.importance >= NotificationManager.IMPORTANCE_HIGH)
    }

    fun hasNotificationPermission(context: Context): Boolean {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) return true
        return ContextCompat.checkSelfPermission(
            context,
            Manifest.permission.POST_NOTIFICATIONS,
        ) == PackageManager.PERMISSION_GRANTED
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
                    state.gatewayConnected && state.ntfyConnected ->
                        "已连接 Gateway 与 ntfy，随时推送审批与完成通知"
                    state.gatewayConnected ->
                        if (state.ntfyEverConnected) "已连接 Gateway（ntfy 重连中…）"
                        else "已连接 Gateway（正在连接 ntfy…）"
                    state.ntfyConnected ->
                        if (state.gatewayEverConnected) "已连接 ntfy（Gateway 重连中…）"
                        else "已连接 ntfy（正在连接 Gateway…）"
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

    fun connectionNotification(context: Context, statusText: String): Notification {
        ensureChannels(context)
        val openIntent = openSessionPendingIntent(context, null, "fg_conn", FOREGROUND_NOTIFICATION_ID)
        return NotificationCompat.Builder(context, CHANNEL_CONNECTION)
            .setSmallIcon(R.drawable.ic_agent_platform)
            .setContentTitle("AgentHub 实时守护中")
            .setContentText(statusText)
            .setOngoing(true)
            .setSilent(true)
            .setOnlyAlertOnce(true)
            .setShowWhen(false)
            .setContentIntent(openIntent)
            .setPriority(NotificationCompat.PRIORITY_MIN)
            .build()
    }

    private fun redactedPublicNotification(
        context: Context,
        channelId: String,
        publicTitle: String,
        publicBody: String,
        openAfterUnlock: PendingIntent? = null,
        includeUnlockAction: Boolean = openAfterUnlock != null,
    ): Notification =
        NotificationCompat.Builder(context, channelId)
            .setSmallIcon(R.drawable.ic_agent_platform)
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
    ) {
        if (!hasNotificationPermission(context)) return
        ensureChannels(context)
        val sessionKey = "$runnerId/$hubSessionId"
        val notifId = approvalNotificationId(approvalId)
        val cleanBody = toPlainNotificationText(body)
        val openSession = openSessionPendingIntent(context, sessionKey, "approval:$approvalId", notifId)
        val builder =
            NotificationCompat.Builder(context, CHANNEL_REQUESTS)
                .setSmallIcon(R.drawable.ic_agent_platform)
                .setContentTitle(title.ifBlank { "等待审批放行" })
                .setContentText(cleanBody)
                .setStyle(NotificationCompat.BigTextStyle().bigText(cleanBody))
                .setCategory(NotificationCompat.CATEGORY_MESSAGE)
                .setPriority(NotificationCompat.PRIORITY_HIGH)
                .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
                .setPublicVersion(
                    redactedPublicNotification(
                        context,
                        CHANNEL_REQUESTS,
                        "AgentHub 等待授权",
                        "解锁设备后查看或处理电脑端授权请求",
                        openAfterUnlock = openSession,
                    ),
                )
                .setAutoCancel(true)
                .setContentIntent(openSession)

        if (canApprove) {
            val approveAction =
                NotificationCompat.Action.Builder(
                    0,
                    "批准放行",
                    approvalActionIntent(
                        context = context,
                        runnerId = runnerId,
                        hubSessionId = hubSessionId,
                        hostGeneration = hostGeneration,
                        approvalId = approvalId,
                        approved = true,
                        notificationId = notifId,
                        requestCode = notifId * 2 + 1,
                    ),
                )
                    .setAuthenticationRequired(true)
                    .build()
            builder.addAction(approveAction)
        }
        if (canDecline) {
            val declineAction =
                NotificationCompat.Action.Builder(
                    0,
                    "拒绝",
                    approvalActionIntent(
                        context = context,
                        runnerId = runnerId,
                        hubSessionId = hubSessionId,
                        hostGeneration = hostGeneration,
                        approvalId = approvalId,
                        approved = false,
                        notificationId = notifId,
                        requestCode = notifId * 2 + 2,
                    ),
                )
                    .setAuthenticationRequired(true)
                    .build()
            builder.addAction(declineAction)
        }
        notifySafely(context, notifId, builder.build())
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
        val notifId = questionNotificationId(questionId)
        val cleanBody = toPlainNotificationText(body.ifBlank { "Agent 等待你的回复" })
        val openSession = openSessionPendingIntent(context, sessionKey, "question:$questionId", notifId)
        val notification =
            NotificationCompat.Builder(context, CHANNEL_REQUESTS)
                .setSmallIcon(R.drawable.ic_agent_platform)
                .setContentTitle(title.ifBlank { "Agent 等待你的回答" })
                .setContentText(cleanBody)
                .setStyle(NotificationCompat.BigTextStyle().bigText(cleanBody))
                .setCategory(NotificationCompat.CATEGORY_MESSAGE)
                .setPriority(NotificationCompat.PRIORITY_HIGH)
                .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
                .setPublicVersion(
                    redactedPublicNotification(
                        context,
                        CHANNEL_REQUESTS,
                        "AgentHub 等待你的回答",
                        "解锁设备后查看问题",
                        openAfterUnlock = openSession,
                        includeUnlockAction = true,
                    ),
                )
                .setAutoCancel(true)
                .setContentIntent(openSession)
                .build()
        notifySafely(context, notifId, notification)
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
        val notifId = notificationIdFor("reply:$sessionKey")
        val cleanBody = toPlainNotificationText(body.ifBlank { "Agent 已完成本轮回复" })
        val openSession = openSessionPendingIntent(context, sessionKey, "reply:$sessionKey", notifId)
        val builder =
            NotificationCompat.Builder(context, CHANNEL_REPLIES)
                .setSmallIcon(R.drawable.ic_agent_platform)
                .setContentTitle(title.ifBlank { "任务已完成" })
                .setContentText(cleanBody)
                .setStyle(NotificationCompat.BigTextStyle().bigText(cleanBody))
                .setCategory(NotificationCompat.CATEGORY_MESSAGE)
                .setPriority(NotificationCompat.PRIORITY_HIGH)
                .setDefaults(NotificationCompat.DEFAULT_ALL)
                .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
                .setPublicVersion(
                    redactedPublicNotification(
                        context,
                        CHANNEL_REPLIES,
                        "AgentHub 任务已完成",
                        "解锁设备后查看回复详情",
                        openAfterUnlock = openSession,
                        includeUnlockAction = false,
                    ),
                )
                .setAutoCancel(true)
                .setContentIntent(openSession)

        if (allowQuickReply && runnerId.isNotBlank() && hubSessionId.isNotBlank() && hostGeneration.isNotBlank()) {
            val remoteInput =
                RemoteInput.Builder(KEY_QUICK_REPLY_TEXT)
                    .setLabel("直接回复指令…")
                    .build()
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
            val pendingReply =
                PendingIntent.getBroadcast(context, notifId * 2 + 3, replyIntent, flags)
            val action =
                NotificationCompat.Action.Builder(0, "快速回复", pendingReply)
                    .addRemoteInput(remoteInput)
                    .setAllowGeneratedReplies(false)
                    .setAuthenticationRequired(true)
                    .build()
            builder.addAction(action)
        }
        notifySafely(context, notifId, builder.build())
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
        val cleanBody = toPlainNotificationText(body)
        val openSession = openSessionPendingIntent(context, null, tag, notifId)
        val notification =
            NotificationCompat.Builder(context, CHANNEL_REPLIES)
                .setSmallIcon(R.drawable.ic_agent_platform)
                .setContentTitle(title.ifBlank { "AgentHub 远端推送" })
                .setContentText(cleanBody)
                .setStyle(NotificationCompat.BigTextStyle().bigText(cleanBody))
                .setCategory(NotificationCompat.CATEGORY_MESSAGE)
                .setPriority(NotificationCompat.PRIORITY_HIGH)
                .setDefaults(NotificationCompat.DEFAULT_ALL)
                .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
                .setPublicVersion(
                    redactedPublicNotification(
                        context,
                        CHANNEL_REPLIES,
                        "AgentHub 远端推送",
                        "解锁设备后查看推送内容",
                        openAfterUnlock = openSession,
                        includeUnlockAction = false,
                    ),
                )
                .setAutoCancel(true)
                .setContentIntent(openSession)
                .build()
        notifySafely(context, notifId, notification)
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
        val cleanBody = toPlainNotificationText(body)
        val openSession = openSessionPendingIntent(context, sessionKey, tag, notifId)
        val notification =
            NotificationCompat.Builder(context, CHANNEL_ERRORS)
                .setSmallIcon(R.drawable.ic_agent_platform)
                .setContentTitle(title.ifBlank { "执行异常" })
                .setContentText(cleanBody)
                .setStyle(NotificationCompat.BigTextStyle().bigText(cleanBody))
                .setCategory(NotificationCompat.CATEGORY_ERROR)
                .setPriority(NotificationCompat.PRIORITY_HIGH)
                .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
                .setPublicVersion(
                    redactedPublicNotification(
                        context,
                        CHANNEL_ERRORS,
                        "AgentHub 执行异常",
                        "解锁设备后查看错误详情",
                        openAfterUnlock = openSession,
                        includeUnlockAction = false,
                    ),
                )
                .setAutoCancel(true)
                .setContentIntent(openSession)
                .build()
        notifySafely(context, notifId, notification)
    }

    fun sendTestNotification(context: Context): Boolean {
        if (!hasNotificationPermission(context)) return false
        ensureChannels(context)
        val notification =
            NotificationCompat.Builder(context, CHANNEL_REPLIES)
                .setSmallIcon(R.drawable.ic_agent_platform)
                .setContentTitle("AgentHub 通知测试成功")
                .setContentText("横幅提醒、审批放行与快速回复通道均已就绪。")
                .setCategory(NotificationCompat.CATEGORY_MESSAGE)
                .setPriority(NotificationCompat.PRIORITY_HIGH)
                .setDefaults(NotificationCompat.DEFAULT_ALL)
                .setAutoCancel(true)
                .setContentIntent(openSessionPendingIntent(context, null, "test", TEST_NOTIFICATION_ID))
                .build()
        return notifySafely(context, TEST_NOTIFICATION_ID, notification)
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
        runCatching { NotificationManagerCompat.from(context).cancel(notificationId) }
    }

    internal fun clearSessionNotifications(context: Context) {
        NotificationSessionLink.reset(context)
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

    private fun openSessionPendingIntent(
        context: Context,
        sessionKey: String?,
        tag: String,
        requestCode: Int,
    ): PendingIntent {
        val intent =
            Intent(context, AgentHubActivity::class.java).apply {
                data = Uri.parse("agenthub://notif/open/${Uri.encode(tag)}")
                addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP)
                if (!sessionKey.isNullOrBlank()) {
                    val cfg = (context.applicationContext as? AgentHubApplication)?.controller?.state?.config
                    val token = cfg?.let { NotificationSessionLink.sign(context, it, sessionKey) }
                    if (token != null) {
                        putExtra(EXTRA_OPEN_SESSION_KEY, sessionKey)
                        putExtra(EXTRA_DEEP_LINK_TOKEN, token)
                    }
                }
            }
        return PendingIntent.getActivity(
            context,
            requestCode,
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
    }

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
