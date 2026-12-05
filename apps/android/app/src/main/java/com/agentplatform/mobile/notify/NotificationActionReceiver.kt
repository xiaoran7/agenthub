package com.agentplatform.mobile.notify

import android.app.KeyguardManager
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import androidx.core.app.RemoteInput
import com.agentplatform.mobile.AgentHubApplication
import com.agentplatform.mobile.data.AgentGateway
import com.agentplatform.mobile.data.SecureConfigStore
import com.agentplatform.mobile.data.describeGatewayError
import com.agentplatform.mobile.data.sendPromptCommand
import java.nio.charset.StandardCharsets
import java.security.MessageDigest
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull
import org.json.JSONObject

/**
 * Handles inline Approve/Decline buttons and RemoteInput quick replies straight
 * from the Android notification shade within Android's 10-second goAsync() budget.
 */
class NotificationActionReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val action = intent.action ?: return
        if (action != AgentNotifications.ACTION_APPROVAL_DECISION &&
            action != AgentNotifications.ACTION_QUICK_REPLY
        ) {
            return
        }
        if (context.getSystemService(KeyguardManager::class.java)?.isDeviceLocked == true) return
        val runnerId = intent.getStringExtra(AgentNotifications.EXTRA_RUNNER_ID).orEmpty().trim()
        val hubSessionId = intent.getStringExtra(AgentNotifications.EXTRA_HUB_SESSION_ID).orEmpty().trim()
        val hostGeneration = intent.getStringExtra(AgentNotifications.EXTRA_HOST_GENERATION).orEmpty().trim()
        val notificationId = intent.getIntExtra(AgentNotifications.EXTRA_NOTIFICATION_ID, 0)
        if (runnerId.isBlank() || hubSessionId.isBlank() || hostGeneration.isBlank()) {
            if (action == AgentNotifications.ACTION_QUICK_REPLY) {
                AgentNotifications.cancel(context, notificationId)
            }
            return
        }

        val approvalId = intent.getStringExtra(AgentNotifications.EXTRA_APPROVAL_ID).orEmpty().trim()
        val approved = intent.getBooleanExtra(AgentNotifications.EXTRA_APPROVED, false)
        val replyText =
            if (action == AgentNotifications.ACTION_QUICK_REPLY) {
                RemoteInput.getResultsFromIntent(intent)
                    ?.getCharSequence(AgentNotifications.KEY_QUICK_REPLY_TEXT)
                    ?.toString()
                    ?.trim()
                    .orEmpty()
            } else {
                ""
            }
        if (action == AgentNotifications.ACTION_APPROVAL_DECISION && approvalId.isBlank()) return
        if (action == AgentNotifications.ACTION_QUICK_REPLY && replyText.isBlank()) {
            AgentNotifications.cancel(context, notificationId)
            return
        }

        val appCtx = context.applicationContext
        val pending = goAsync()
        CoroutineScope(Dispatchers.IO).launch {
            try {
                val outcome =
                    withTimeoutOrNull(ACTION_BUDGET_MS) {
                        val store =
                            (appCtx as? AgentHubApplication)?.secureConfigStore
                                ?: SecureConfigStore(appCtx)
                        val cfg = store.load()
                        val gateway = cfg?.let { runCatching { AgentGateway(it) }.getOrNull() }
                        if (gateway == null) {
                            return@withTimeoutOrNull Result.failure<Unit>(IllegalStateException("未登录或配置已失效"))
                        }
                        when (action) {
                            AgentNotifications.ACTION_APPROVAL_DECISION -> {
                                val payload =
                                    JSONObject()
                                        .put("action", "resolve_approval")
                                        .put("approval_id", approvalId)
                                        .put("approved", approved)
                                runCatching {
                                    gateway.submitCommand(
                                        runnerId = runnerId,
                                        hubSessionId = hubSessionId,
                                        hostGeneration = hostGeneration,
                                        clientCmdId =
                                            approvalDecisionClientCmdId(
                                                runnerId = runnerId,
                                                hubSessionId = hubSessionId,
                                                hostGeneration = hostGeneration,
                                                approvalId = approvalId,
                                                approved = approved,
                                            ),
                                        command = payload,
                                        connectTimeoutMs = 3_500,
                                        readTimeoutMs = 4_500,
                                    )
                                    Unit
                                }
                            }
                            AgentNotifications.ACTION_QUICK_REPLY -> {
                                val payload = sendPromptCommand(text = replyText)
                                runCatching {
                                    gateway.submitCommand(
                                        runnerId = runnerId,
                                        hubSessionId = hubSessionId,
                                        hostGeneration = hostGeneration,
                                        clientCmdId =
                                            quickReplyClientCmdId(
                                                runnerId = runnerId,
                                                hubSessionId = hubSessionId,
                                                hostGeneration = hostGeneration,
                                                replyText = replyText,
                                            ),
                                        command = payload,
                                        connectTimeoutMs = 3_500,
                                        readTimeoutMs = 4_500,
                                    )
                                    Unit
                                }
                            }
                            else -> Result.success(Unit)
                        }
                    }

                // Always clear RemoteInput notification spinner regardless of success/failure/timeout.
                if (action == AgentNotifications.ACTION_QUICK_REPLY || outcome?.isSuccess == true) {
                    AgentNotifications.cancel(appCtx, notificationId)
                }

                when {
                    outcome == null -> {
                        AgentNotifications.postError(
                            context = appCtx,
                            sessionKey = "$runnerId/$hubSessionId",
                            title = if (action == AgentNotifications.ACTION_QUICK_REPLY) "快速回复超时" else "审批请求超时",
                            body = "网络响应较慢，请打开应用确认处理状态。",
                        )
                    }
                    outcome.isFailure -> {
                        val err = outcome.exceptionOrNull()
                        val message =
                            if (err != null) describeGatewayError(err) else "请打开应用查看详情"
                        AgentNotifications.postError(
                            context = appCtx,
                            sessionKey = "$runnerId/$hubSessionId",
                            title =
                                when {
                                    action == AgentNotifications.ACTION_QUICK_REPLY -> "快速回复发送失败"
                                    approved -> "批准请求失败"
                                    else -> "拒绝请求失败"
                                },
                            body = message,
                        )
                    }
                }
            } finally {
                pending.finish()
            }
        }
    }

    internal companion object {
        const val ACTION_BUDGET_MS = 7_500L
        const val QUICK_REPLY_BUCKET_MS = 120_000L
        private const val HEX = "0123456789abcdef"

        private fun sha256Prefix(input: String, hexChars: Int = 32): String {
            val bytes = MessageDigest.getInstance("SHA-256").digest(input.toByteArray(StandardCharsets.UTF_8))
            val sb = StringBuilder(bytes.size * 2)
            for (b in bytes) {
                val v = b.toInt() and 0xff
                sb.append(HEX[v ushr 4])
                sb.append(HEX[v and 0x0f])
            }
            return sb.substring(0, hexChars.coerceAtMost(sb.length))
        }

        internal fun quickReplyClientCmdId(
            runnerId: String,
            hubSessionId: String,
            hostGeneration: String,
            replyText: String,
            nowEpochMs: Long = System.currentTimeMillis(),
        ): String {
            val bucket = nowEpochMs / QUICK_REPLY_BUCKET_MS
            val material = "$runnerId\u0000$hubSessionId\u0000$hostGeneration\u0000${replyText.trim()}\u0000$bucket"
            return "notif-reply-${sha256Prefix(material)}"
        }

        internal fun approvalDecisionClientCmdId(
            runnerId: String,
            hubSessionId: String,
            hostGeneration: String,
            approvalId: String,
            approved: Boolean,
        ): String {
            val material = "$runnerId\u0000$hubSessionId\u0000$hostGeneration\u0000$approvalId\u0000$approved"
            return "notif-appr-${sha256Prefix(material)}"
        }
    }
}
