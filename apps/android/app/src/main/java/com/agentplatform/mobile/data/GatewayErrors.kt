package com.agentplatform.mobile.data

import java.io.IOException
import org.json.JSONObject

/**
 * Turns any failure into one sentence a person can act on.
 *
 * The Gateway's own codes are the interesting ones: they describe a state the
 * user can change (offline host, lost control, expired approval). A bare HTTP
 * status is only a fallback, because "400" tells nobody what to do.
 */
fun describeGatewayError(error: Throwable): String =
    when (error) {
        is GatewayException ->
            when (error.code) {
                "authentication_required" -> "登录已失效，请重新登录。"
                "forbidden", "workspace_permission_denied", "plugin_permission_denied" ->
                    "当前账号没有执行该操作的权限。"
                "device_not_found", "runner_not_found", "device_revoked",
                "device_not_registered", "device_not_owned", "device_key_mismatch",
                -> "这台电脑已被撤销或未注册。"
                "runner_offline" -> "电脑 Runner 离线，恢复连线后可继续。"
                "host_generation_required", "runner_not_ready" -> "电脑端尚未就绪，请稍后重试。"
                "host_lost" -> "这台电脑上的会话进程已退出，请重新连接。"
                "session_control_lost", "host_generation_mismatch" ->
                    "会话待续接，请稍候自动恢复或点立即续接继续。"
                "command_id_conflict" -> "请求编号已使用，请刷新后重试。"
                "body_too_large", "payload_too_large", "FST_ERR_CTP_BODY_TOO_LARGE" ->
                    "发送内容或附件体积超过服务器限制，请精简后重试。"
                "session_not_found", "claude_session_not_found", "acp_session_not_found",
                "antigravity_session_not_found",
                -> "目标会话已不存在或无法恢复。"
                "session_busy_or_unknown" -> "当前会话仍在执行，或状态尚未确认。"
                "previous_execution_unconfirmed" -> "上次请求结果尚未确认，已阻止重复执行。"
                "session_already_bound" -> "该会话已在当前设备上处于连接状态。"
                "session_not_bound" -> "这个会话尚未绑定，请先恢复它。"
                "approval_not_pending", "approval_decision_not_available" -> "该审批已处理或已过期。"
                "approval_session_mismatch", "approval_type_not_supported" -> "该审批请求不可用或属于其他会话。"
                "question_not_pending" -> "该提问已回答或已过期。"
                "question_session_mismatch" -> "该提问属于另一个会话。"
                "control_response_failed" -> "桌面端未接受此次答复，可能已在电脑端处理或状态已变化，请刷新查看。"
                "pending_request_not_found", "invalid_daemon_request_id" -> "该交互请求已失效或已在电脑端处理。"
                "runner_backpressure" -> "电脑端繁忙，请稍后重试。"
                "workspace_not_ready", "workspace_revoked", "workspace_unknown",
                "workspace_not_authorized", "workspace_unavailable",
                -> "该工作区当前不可用或尚未授权。"
                "workspace_required" -> "请先选择一个工作区目录。"
                "workspace_limit_exceeded" -> "工作区目录数量已达上限。"
                "plugin_disabled" -> "对应扩展插件未开启，请先在设置中启用该插件。"
                "plugin_not_found" -> "本机 Runner 上未找到该智能体插件。"
                "plugin_busy" -> "当前电脑正在执行另一项插件操作，请稍后重试。"
                "plugin_action_timeout" -> "插件操作等待 Runner 响应超时。"
                "plugin_request_conflict" -> "插件操作请求冲突，请刷新后重试。"
                "plugin_toggle_failed" -> "切换插件状态失败，请稍后重试。"
                "invalid_plugin_action" -> "不支持该插件操作。"
                "invalid_plugin_id" -> "插件标识无效。"
                "invalid_plugin_registry_url" -> "插件仓库地址无效，请检查后重试。"
                "remote_source_url_unsupported" -> "暂不支持通过远程来源地址安装插件。"
                "fs_action_timeout" -> "读取电脑目录超时，请稍后重试。"
                "insights_action_timeout" -> "读取电脑用量或能力超时，请稍后重试。"
                "insights_permission_denied" -> "当前账号角色无权查看该电脑的用量与能力配置。"
                "insights_busy" -> "电脑端正在汇总用量与能力，请稍候重试。"
                "usage_indexing" -> "电脑正在整理历史用量，请稍后刷新。"
                "invalid_insights_result" -> "电脑端返回的洞察数据格式无效。"
                "invalid_usage_period" -> "不支持的统计周期。"
                "invalid_fs_path", "invalid_fs_prefix" -> "目录路径格式无效。"
                "invalid_folder_name" -> "文件夹名称不合法。"
                "folder_already_exists" -> "该名称的文件夹已存在。"
                "path_not_found", "not_a_directory" -> "目标目录不存在或不可访问。"
                "plugin_sha256_mismatch" -> "插件文件校验失败，已中止安装。"
                "antigravity_not_available" -> "暂未连上电脑上的 Antigravity 服务，请确认桌面端正在运行后重试。"
                "zcode_not_available", "provider_not_available" ->
                    "电脑端未安装或未启动对应智能体 CLI。"
                "provider_rejected" -> "原生 Agent 拒绝了请求，请检查本机登录、版本和配置。"
                "deepseek_harness_runtime_not_implemented" ->
                    "DeepSeek Harness 预留接口尚未接入本地运行时。"
                "runner_upgrade_required" -> "请先更新这台电脑上的 AgentHub Runner。"
                "native_writer_busy" ->
                    "Codex 桌面端或其他应用仍在使用这条会话，请在那里关闭后重试。"
                "explicit_control_required" -> "请主动接管会话后继续。"
                "session_not_started" -> "请先发送一条消息，保存会话后再归还控制。"
                "session_control_releasing" -> "正在归还会话控制，请稍后重试。"
                "external_session_not_resumable", "attach_not_supported" ->
                    "该外部会话暂不支持远程接管。"
                "slash_not_supported" -> "暂不支持这个快捷命令，请使用对应按钮。"
                "invalid_model" -> "所选模型在当前引擎不可用，请切换模型。"
                "invalid_permission_mode" -> "当前引擎不支持该权限模式。"
                "invalid_effort" -> "当前模型不支持该思考强度。"
                "invalid_prompt" -> "发送的内容为空或超出长度限制。"
                "invalid_command_identity" -> "请求编号或会话编号无效，请刷新后重试。"
                "invalid_field", "invalid_request" -> "指令参数不符合契约校验，请检查输入。"
                "native_id_required", "native_id_mismatch", "native_session_already_bound",
                "create_cannot_set_native_id",
                -> "本机会话标识无效或已绑定。"
                "resume_workspace_mismatch" -> "会话的工作目录与所选目录不一致。"
                "thread_list_malformed" -> "本机 Agent 返回的会话列表无法读取。"
                "device_limit_reached" -> "当前工作区绑定设备数已达上限。"
                "binding_code_expired", "binding_code_used", "invalid_binding_code" ->
                    "绑定码已失效，请重新生成。"
                "invalid_cursor" -> "读取游标失效，正在重新同步。"
                "stream_limit" -> "同时打开的会话过多，请稍后重试。"
                "remote_not_enabled" -> "远程连接尚未启用，请检查 Gateway 配置。"
                "not_configured" -> "尚未连接 Gateway，请先登录。"
                "session_cookie_missing" -> "Gateway 未返回登录凭据，请检查部署配置。"
                "response_too_large" -> "会话历史单页数据过大，请重试或稍候同步。"
                "invalid_response" -> "Gateway 返回了无法解析的数据。"
                "gateway_unavailable", "remote_request_failed" -> "Gateway 暂时不可用，请稍后重试。"
                "email_verification_required" -> "请先完成邮箱验证再登录。"
                "email_verification_rate_limited" -> "验证邮件刚刚发送，请稍后再试。"
                "invalid_credentials" -> "邮箱或密码不正确。"
                "login_rate_limited" -> "登录尝试过于频繁，请稍后再试。"
                "invalid_email" -> "邮箱格式无效。"
                "invalid_password" -> "密码不符合要求。"
                else ->
                    translatePluginActionError(error.code)
                        ?: if (error.status in 500..599) "Gateway 暂时不可用，请稍后重试。"
                        else "Gateway 返回错误（${error.status} ${error.code}）。"
            }
        is IOException -> "无法连接 Gateway，请检查地址与网络。"
        else -> "读取数据时发生未知错误。"
    }

data class SseFrame(
    val event: String,
    val cursor: Long,
    val runnerId: String?,
    val remoteEvent: RemoteEvent? = null,
    val overflowed: Boolean = false,
)

/**
 * Line-oriented SSE frame decoder matching the Gateway's `/v3/remote/stream`
 * wire format (`id:`, `event:`, `data:` + blank-line boundary).
 */
internal class SseLineParser {
    private var eventName = "message"
    private var frameId = 0L
    private val dataBuilder = StringBuilder()
    private var hasField = false
    private var overflowed = false

    fun feedLine(line: String): SseFrame? {
        if (line.isEmpty()) {
            val wasOverflow = overflowed
            val hadField = hasField
            val name = eventName
            val id = frameId
            val dataLen = dataBuilder.length
            val rawData = if (!wasOverflow && dataLen > 0 && (name == "remote" || name == "presence" || name == "plugins")) {
                dataBuilder.toString()
            } else {
                null
            }
            eventName = "message"
            frameId = 0L
            dataBuilder.setLength(0)
            if (dataBuilder.capacity() > 64 * 1024) {
                dataBuilder.trimToSize()
            }
            hasField = false
            overflowed = false
            if (wasOverflow) {
                return SseFrame(
                    event = name,
                    cursor = id,
                    runnerId = null,
                    remoteEvent = null,
                    overflowed = true,
                )
            }
            if (!hadField) return null
            val fastParsed = rawData?.let { RemoteEventFastParser.parseSseFrameJson(it, name, id) }
            val runnerId = fastParsed?.first
            val remoteEvent = fastParsed?.second
            return SseFrame(
                event = name,
                cursor = id,
                runnerId = runnerId,
                remoteEvent = remoteEvent,
                overflowed = false,
            )
        }
        if (line.startsWith(':')) {
            val comment = line.substring(1).trim()
            if (comment.startsWith("cursor ")) {
                val parsedCursor = comment.removePrefix("cursor ").trim().toLongOrNull()
                if (parsedCursor != null && parsedCursor > 0L) {
                    return SseFrame(
                        event = "cursor",
                        cursor = parsedCursor,
                        runnerId = null,
                        remoteEvent = null,
                        overflowed = false,
                    )
                }
            }
            return null
        }
        if (line.length > MAX_SSE_LINE_CHARS) {
            overflowed = true
            return null
        }
        val sep = line.indexOf(':')
        val field = if (sep < 0) line else line.substring(0, sep)
        val rawValue = if (sep < 0) "" else line.substring(sep + 1)
        val value = if (rawValue.startsWith(' ')) rawValue.substring(1) else rawValue
        when (field) {
            "event" -> {
                eventName = value
                hasField = true
            }
            "id" -> {
                frameId = value.toLongOrNull() ?: frameId
            }
            "data" -> {
                val added = value.length + if (dataBuilder.isNotEmpty()) 1 else 0
                if (dataBuilder.length + added > MAX_SSE_DATA_CHARS) {
                    overflowed = true
                    dataBuilder.setLength(0)
                } else if (!overflowed) {
                    if (dataBuilder.isNotEmpty()) dataBuilder.append('\n')
                    dataBuilder.append(value)
                }
                hasField = true
            }
        }
        return null
    }

    internal companion object {
        const val MAX_SSE_LINE_CHARS = 512 * 1024
        const val MAX_SSE_DATA_CHARS = 512 * 1024
    }
}
