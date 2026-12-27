package com.agentplatform.mobile.notify

import android.content.Context
import android.os.Build
import com.agentplatform.mobile.AgentHubApplication
import com.agentplatform.mobile.BuildConfig
import com.agentplatform.mobile.data.AgentGateway
import com.agentplatform.mobile.data.AppConfig
import com.google.firebase.FirebaseApp
import com.google.firebase.messaging.FirebaseMessaging
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONObject

/**
 * Shared short-TTL deduplication cache between live SSE ([SessionNotificationMonitor])
 * and background FCM pushes ([AgentFcmMessagingService]) so the same approval,
 * question, or turn completion never fires two notifications.
 */
internal object NotificationDedupRegistry {
    private const val MAX_ENTRIES = 512
    private const val ENTRY_TTL_MS = 5 * 60_000L
    private val lock = Any()
    private val seen = LinkedHashMap<String, Long>(MAX_ENTRIES, 0.75f, true)

    fun markIfNew(key: String, nowMs: Long = System.currentTimeMillis()): Boolean {
        val clean = key.trim()
        if (clean.isEmpty()) return true
        synchronized(lock) {
            val prev = seen[clean]
            if (prev != null && nowMs - prev < ENTRY_TTL_MS) {
                return false
            }
            seen[clean] = nowMs
            if (seen.size > MAX_ENTRIES) {
                val iter = seen.entries.iterator()
                while (seen.size > MAX_ENTRIES && iter.hasNext()) {
                    iter.next()
                    iter.remove()
                }
            }
            return true
        }
    }

    fun clear() {
        synchronized(lock) { seen.clear() }
    }
}

internal sealed interface FcmMessagePayload {
    val dedupKey: String?

    data class Approval(
        val runnerId: String,
        val hubSessionId: String,
        val hostGeneration: String,
        val approvalId: String,
        val title: String,
        val body: String,
        val canApprove: Boolean,
        val canDecline: Boolean,
    ) : FcmMessagePayload {
        override val dedupKey: String = "appr:$approvalId"
    }

    data class CancelApproval(val approvalId: String) : FcmMessagePayload {
        override val dedupKey: String? = null
    }

    data class Question(
        val runnerId: String,
        val hubSessionId: String,
        val questionId: String,
        val title: String,
        val body: String,
    ) : FcmMessagePayload {
        override val dedupKey: String = "q:$questionId"
    }

    data class CancelQuestion(val questionId: String) : FcmMessagePayload {
        override val dedupKey: String? = null
    }

    data class Reply(
        val eventId: String,
        val runnerId: String,
        val hubSessionId: String,
        val hostGeneration: String,
        val title: String,
        val body: String,
        val allowQuickReply: Boolean,
    ) : FcmMessagePayload {
        override val dedupKey: String = "fcm_reply:${eventId.ifBlank { "$runnerId/$hubSessionId" }}"
    }

    data class Error(
        val eventId: String,
        val sessionKey: String?,
        val title: String,
        val body: String,
    ) : FcmMessagePayload {
        override val dedupKey: String = "fcm_err:${eventId.ifBlank { sessionKey.orEmpty() }}"
    }

    data class TestPush(val eventId: String, val title: String, val body: String) : FcmMessagePayload {
        override val dedupKey: String? = eventId.takeIf { it.isNotBlank() }?.let { "fcm_test:$it" }
    }

    companion object {
        fun parse(data: Map<String, String>): FcmMessagePayload? {
            val type = data["type"]?.trim()?.lowercase().orEmpty()
            val runnerId = data["runner_id"]?.trim().orEmpty()
            val hubId = data["hub_session_id"]?.trim().orEmpty()
            val hostGen = data["host_generation"]?.trim().orEmpty()
            val eventId = data["event_id"]?.trim().orEmpty()
            val title = data["title"]?.trim().orEmpty()
            val body = data["body"]?.trim().orEmpty()
            return when (type) {
                "approval" -> {
                    val approvalId = data["approval_id"]?.trim().orEmpty()
                    if (approvalId.isEmpty() || runnerId.isEmpty() || hubId.isEmpty()) return null
                    Approval(
                        runnerId = runnerId,
                        hubSessionId = hubId,
                        hostGeneration = hostGen,
                        approvalId = approvalId,
                        title = title.ifBlank { "等待审批放行" },
                        body = body.ifBlank { "电脑端 Agent 等待授权放行" },
                        canApprove = data["can_approve"] != "false",
                        canDecline = data["can_decline"] != "false",
                    )
                }
                "cancel_approval" ->
                    data["approval_id"]?.trim()?.takeIf { it.isNotEmpty() }?.let(::CancelApproval)
                "question" -> {
                    val qId = data["question_id"]?.trim().orEmpty()
                    if (qId.isEmpty() || runnerId.isEmpty() || hubId.isEmpty()) return null
                    Question(
                        runnerId = runnerId,
                        hubSessionId = hubId,
                        questionId = qId,
                        title = title.ifBlank { "Agent 等待你的回答" },
                        body = body.ifBlank { "请打开会话回答 Agent 的问题" },
                    )
                }
                "cancel_question" ->
                    data["question_id"]?.trim()?.takeIf { it.isNotEmpty() }?.let(::CancelQuestion)
                "reply" -> {
                    if (runnerId.isEmpty() || hubId.isEmpty()) return null
                    Reply(
                        eventId = eventId,
                        runnerId = runnerId,
                        hubSessionId = hubId,
                        hostGeneration = hostGen,
                        title = title.ifBlank { "Agent 回复已完成" },
                        body = body.ifBlank { "本轮任务已结束，点击查看完整输出。" },
                        allowQuickReply = data["allow_quick_reply"] == "true",
                    )
                }
                "error" -> {
                    val sessionKey = if (runnerId.isNotEmpty() && hubId.isNotEmpty()) "$runnerId/$hubId" else null
                    Error(
                        eventId = eventId,
                        sessionKey = sessionKey,
                        title = title.ifBlank { "Agent 执行异常" },
                        body = body.ifBlank { "本轮任务执行出错，请打开会话查看。" },
                    )
                }
                "test" ->
                    TestPush(
                        eventId = eventId,
                        title = title.ifBlank { "AgentHub 系统推送已就绪" },
                        body = body.ifBlank { "后台与锁屏状态均可实时接收提醒。" },
                    )
                else -> null
            }
        }
    }
}

enum class FcmStatus {
    NOT_CONFIGURED,
    DISABLED,
    SYNCING,
    REGISTERED,
    SERVER_DISABLED,
    ERROR,
}

data class FcmUiState(
    val status: FcmStatus = if (BuildConfig.FCM_CONFIGURED) FcmStatus.DISABLED else FcmStatus.NOT_CONFIGURED,
    val detail: String = "",
)

/**
 * Manages Firebase Cloud Messaging token registration, unregister-on-logout,
 * server test pushes, and zero-foreground-service background alert delivery.
 */
object FcmPushManager {
    private const val PREFS_NAME = "agenthub_fcm_state"
    private const val KEY_TOKEN = "last_fcm_token"
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val syncLock = Any()

    @Volatile
    private var lastSyncedFingerprint: String? = null
    @Volatile
    private var lastRegisteredConfig: AppConfig? = null

    private val _state = MutableStateFlow(FcmUiState())
    val state: StateFlow<FcmUiState> = _state.asStateFlow()

    fun syncRegistration(
        context: Context,
        config: AppConfig?,
        settings: NotificationSettings,
        force: Boolean = false,
    ) {
        val appCtx = context.applicationContext
        if (!BuildConfig.FCM_CONFIGURED) {
            _state.value = FcmUiState(FcmStatus.NOT_CONFIGURED, "当前安装包未启用系统推送")
            return
        }
        if (config == null || !settings.fcmPushEnabled) {
            unregisterIfRegistered(appCtx, config ?: lastRegisteredConfig)
            _state.value = FcmUiState(FcmStatus.DISABLED)
            return
        }
        if (!ensureFirebaseInitialized(appCtx)) {
            _state.value = FcmUiState(FcmStatus.NOT_CONFIGURED, "Firebase 初始化失败")
            return
        }
        val fp = "${config.normalized().gatewayBase}|${config.normalized().accessToken}|${config.normalized().sessionCookie}|on"
        if (!force && lastSyncedFingerprint == fp && _state.value.status == FcmStatus.REGISTERED) {
            return
        }
        _state.value = FcmUiState(FcmStatus.SYNCING)
        runCatching {
            FirebaseMessaging.getInstance().token.addOnCompleteListener { task ->
                if (!task.isSuccessful) {
                    _state.value = FcmUiState(FcmStatus.ERROR, "请确认 Google Play 服务可用")
                    return@addOnCompleteListener
                }
                val token = task.result?.trim().orEmpty()
                if (token.length < 20) {
                    _state.value = FcmUiState(FcmStatus.ERROR, "设备推送令牌无效")
                    return@addOnCompleteListener
                }
                saveLocalToken(appCtx, token)
                scope.launch {
                    registerTokenWithGateway(config, token, fp)
                }
            }
        }.onFailure {
            _state.value = FcmUiState(FcmStatus.ERROR, "无法连接系统推送服务")
        }
    }

    fun onTokenRefreshed(context: Context, token: String) {
        val appCtx = context.applicationContext
        val clean = token.trim()
        if (clean.length < 20) return
        saveLocalToken(appCtx, clean)
        val app = appCtx as? AgentHubApplication ?: return
        val settings = app.notificationPrefsStore.load()
        val cfg = app.secureConfigStore.load() ?: return
        if (!BuildConfig.FCM_CONFIGURED || !settings.fcmPushEnabled) return
        val fp = "${cfg.normalized().gatewayBase}|${cfg.normalized().accessToken}|${cfg.normalized().sessionCookie}|on"
        scope.launch {
            registerTokenWithGateway(cfg, clean, fp)
        }
    }

    fun unregisterCurrentDevice(context: Context, config: AppConfig? = null) {
        val appCtx = context.applicationContext
        unregisterIfRegistered(appCtx, config ?: lastRegisteredConfig)
        synchronized(syncLock) {
            lastSyncedFingerprint = null
            lastRegisteredConfig = null
        }
        if (BuildConfig.FCM_CONFIGURED) {
            _state.value = FcmUiState(FcmStatus.DISABLED)
        }
    }

    suspend fun sendTestPush(context: Context, config: AppConfig?): String =
        withContext(Dispatchers.IO) {
            if (!BuildConfig.FCM_CONFIGURED) return@withContext "当前安装包未启用系统推送。"
            if (config == null) return@withContext "请先登录并连接 Gateway。"
            runCatching {
                val res = AgentGateway(config).postJsonInternal("/v3/remote/push/fcm/test", JSONObject())
                val sent = res.optInt("sent", 0)
                val enabled = res.optBoolean("enabled", false)
                when {
                    !enabled -> "服务端尚未启用系统推送。"
                    sent > 0 -> "已发出测试推送，请留意通知栏。"
                    else -> "当前设备尚未注册推送，请重新开启系统推送。"
                }
            }.getOrElse { err ->
                "发送测试推送失败：${err.message ?: "请检查网络或服务端配置"}"
            }
        }

    fun handleIncomingData(context: Context, data: Map<String, String>) {
        val appCtx = context.applicationContext
        val payload = FcmMessagePayload.parse(data) ?: return
        val prefsStore =
            (appCtx as? AgentHubApplication)?.notificationPrefsStore
                ?: NotificationPrefsStore(appCtx)
        val settings = prefsStore.load()
        dispatchParsedPayload(
            payload = payload,
            settings = settings,
            isViewingSession = { key -> AppVisibility.isViewingSession(key) },
            isQuietNow = { settings.isQuietNow() },
            markIfNew = { key -> NotificationDedupRegistry.markIfNew(key) },
            postApproval = { p ->
                AgentNotifications.postApproval(
                    context = appCtx,
                    runnerId = p.runnerId,
                    hubSessionId = p.hubSessionId,
                    hostGeneration = p.hostGeneration,
                    approvalId = p.approvalId,
                    title = p.title,
                    body = p.body,
                    canApprove = p.canApprove,
                    canDecline = p.canDecline,
                    riskLevel = null,
                    hasDiff = false,
                )
            },
            cancelApproval = { id -> AgentNotifications.cancelApproval(appCtx, id) },
            postQuestion = { p ->
                AgentNotifications.postQuestion(
                    context = appCtx,
                    runnerId = p.runnerId,
                    hubSessionId = p.hubSessionId,
                    questionId = p.questionId,
                    title = p.title,
                    body = p.body,
                )
            },
            cancelQuestion = { id -> AgentNotifications.cancelQuestion(appCtx, id) },
            postReply = { p ->
                AgentNotifications.postReply(
                    context = appCtx,
                    runnerId = p.runnerId,
                    hubSessionId = p.hubSessionId,
                    hostGeneration = p.hostGeneration,
                    title = p.title,
                    body = p.body,
                    allowQuickReply = p.allowQuickReply,
                )
            },
            postError = { p ->
                AgentNotifications.postError(
                    context = appCtx,
                    sessionKey = p.sessionKey,
                    title = p.title,
                    body = p.body,
                )
            },
            postTest = { p ->
                AgentNotifications.postExternalPush(
                    context = appCtx,
                    messageId = p.eventId.ifBlank { "fcm_test" },
                    title = p.title,
                    body = p.body,
                )
            },
        )
    }

    internal fun dispatchParsedPayload(
        payload: FcmMessagePayload,
        settings: NotificationSettings,
        isViewingSession: (String?) -> Boolean,
        isQuietNow: () -> Boolean,
        markIfNew: (String) -> Boolean,
        postApproval: (FcmMessagePayload.Approval) -> Unit,
        cancelApproval: (String) -> Unit,
        postQuestion: (FcmMessagePayload.Question) -> Unit,
        cancelQuestion: (String) -> Unit,
        postReply: (FcmMessagePayload.Reply) -> Unit,
        postError: (FcmMessagePayload.Error) -> Unit,
        postTest: (FcmMessagePayload.TestPush) -> Unit,
    ): Boolean {
        when (payload) {
            is FcmMessagePayload.CancelApproval -> {
                cancelApproval(payload.approvalId)
                return true
            }
            is FcmMessagePayload.CancelQuestion -> {
                cancelQuestion(payload.questionId)
                return true
            }
            is FcmMessagePayload.TestPush -> {
                val key = payload.dedupKey
                if (key != null && !markIfNew(key)) return false
                postTest(payload)
                return true
            }
            else -> Unit
        }
        if (!settings.fcmPushEnabled || isQuietNow()) return false
        val sessionKey =
            when (payload) {
                is FcmMessagePayload.Approval -> "${payload.runnerId}/${payload.hubSessionId}"
                is FcmMessagePayload.Question -> "${payload.runnerId}/${payload.hubSessionId}"
                is FcmMessagePayload.Reply -> "${payload.runnerId}/${payload.hubSessionId}"
                is FcmMessagePayload.Error -> payload.sessionKey
                else -> null
            }
        if (isViewingSession(sessionKey)) return false
        val allowed =
            when (payload) {
                is FcmMessagePayload.Approval, is FcmMessagePayload.Question -> settings.notifyApprovals
                is FcmMessagePayload.Reply -> settings.notifyReplies
                is FcmMessagePayload.Error -> settings.notifyErrors
                else -> true
            }
        if (!allowed) return false
        val dedupKey = payload.dedupKey
        if (dedupKey != null && !markIfNew(dedupKey)) return false
        when (payload) {
            is FcmMessagePayload.Approval -> postApproval(payload)
            is FcmMessagePayload.Question -> postQuestion(payload)
            is FcmMessagePayload.Reply -> postReply(payload)
            is FcmMessagePayload.Error -> postError(payload)
            else -> return false
        }
        return true
    }

    private fun registerTokenWithGateway(config: AppConfig, token: String, fp: String) {
        val deviceLabel = "${Build.MANUFACTURER.orEmpty()} ${Build.MODEL.orEmpty()}".trim().take(60)
        runCatching {
            val payload =
                JSONObject()
                    .put("token", token)
                    .put("device_label", deviceLabel)
                    .put("platform", "android")
            val res = AgentGateway(config).postJsonInternal("/v3/remote/push/fcm/register", payload)
            val serverEnabled = res.optBoolean("enabled", false)
            synchronized(syncLock) {
                lastSyncedFingerprint = fp
                lastRegisteredConfig = config
            }
            _state.value =
                if (serverEnabled) {
                    FcmUiState(FcmStatus.REGISTERED, "已就绪")
                } else {
                    FcmUiState(FcmStatus.SERVER_DISABLED, "服务端未配置")
                }
        }.onFailure { err ->
            _state.value = FcmUiState(FcmStatus.ERROR, "注册推送令牌失败：${err.message ?: "网络异常"}")
        }
    }

    private fun unregisterIfRegistered(context: Context, config: AppConfig?) {
        val token = loadLocalToken(context) ?: return
        val targetConfig = config ?: return
        scope.launch {
            runCatching {
                AgentGateway(targetConfig).postJsonInternal(
                    "/v3/remote/push/fcm/unregister",
                    JSONObject().put("token", token),
                )
            }
        }
    }

    private fun ensureFirebaseInitialized(context: Context): Boolean =
        runCatching {
            val ready =
                if (FirebaseApp.getApps(context).isEmpty()) {
                    FirebaseApp.initializeApp(context) != null
                } else {
                    true
                }
            if (ready && Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                runCatching { FirebaseMessaging.getInstance().setNotificationDelegationEnabled(false) }
            }
            ready
        }.getOrDefault(false)

    private fun saveLocalToken(context: Context, token: String) {
        context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            .edit()
            .putString(KEY_TOKEN, token)
            .apply()
    }

    private fun loadLocalToken(context: Context): String? =
        context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            .getString(KEY_TOKEN, null)
            ?.trim()
            ?.takeIf { it.length >= 20 }
}
