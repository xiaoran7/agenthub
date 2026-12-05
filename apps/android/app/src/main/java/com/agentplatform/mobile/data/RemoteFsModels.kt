package com.agentplatform.mobile.data

import org.json.JSONObject

/** One runtime agent probed on a Runner host (`ready.available_agents`). */
data class AvailableAgent(
    val id: String,
    val label: String,
    val kind: String,
    val available: Boolean,
    val launchable: Boolean,
    val reason: String? = null,
) {
    companion object {
        fun parse(json: JSONObject): AvailableAgent? {
            val id = json.optNullableString("id")?.trim().orEmpty()
            if (id.isEmpty()) return null
            val label = json.optNullableString("label")?.trim().orEmpty().ifEmpty { id }
            val kind = json.optNullableString("kind")?.trim().orEmpty().ifEmpty { "native" }
            return AvailableAgent(
                id = id,
                label = label,
                kind = kind,
                available = json.optBoolean("available", false),
                launchable = json.optBoolean("launchable", false),
                reason = json.optNullableString("reason")?.trim()?.takeIf { it.isNotEmpty() },
            )
        }
    }
}

data class RemoteDirEntry(
    val name: String,
    val path: String,
    val hasChildren: Boolean = true,
) {
    companion object {
        fun parse(json: JSONObject): RemoteDirEntry? {
            val name = json.optNullableString("name")?.trim().orEmpty()
            val path = json.optNullableString("path")?.trim().orEmpty()
            if (name.isEmpty() || path.isEmpty()) return null
            return RemoteDirEntry(
                name = name,
                path = path,
                hasChildren = json.optBoolean("has_children", true),
            )
        }
    }
}

data class RemoteDirListing(
    val ok: Boolean,
    val error: String? = null,
    val currentPath: String = "",
    val displayPath: String = "",
    val parentPath: String? = null,
    val homePath: String? = null,
    val roots: List<String> = emptyList(),
    val entries: List<RemoteDirEntry> = emptyList(),
    val hasMore: Boolean = false,
) {
    companion object {
        fun parse(json: JSONObject): RemoteDirListing =
            RemoteDirListing(
                ok = json.optBoolean("ok", false),
                error = json.optNullableString("error"),
                currentPath = json.optStringOrEmpty("current_path"),
                displayPath = json.optStringOrEmpty("display_path"),
                parentPath = json.optNullableString("parent_path"),
                homePath = json.optNullableString("home_path"),
                roots = json.optJSONArray("roots")?.strings().orEmpty(),
                entries = json.optJSONArray("entries").objects().mapNotNull(RemoteDirEntry::parse),
                hasMore = json.optBoolean("has_more", false),
            )
    }
}

data class RemoteMkdirResult(
    val ok: Boolean,
    val error: String? = null,
    val createdPath: String? = null,
) {
    companion object {
        fun parse(json: JSONObject): RemoteMkdirResult =
            RemoteMkdirResult(
                ok = json.optBoolean("ok", false),
                error = json.optNullableString("error"),
                createdPath = json.optNullableString("created_path"),
            )
    }
}

data class RemoteSelectWorkspaceResult(
    val ok: Boolean,
    val error: String? = null,
    val workspaceId: String = "",
    val label: String = "",
    val displayPath: String = "",
) {
    companion object {
        fun parse(json: JSONObject): RemoteSelectWorkspaceResult =
            RemoteSelectWorkspaceResult(
                ok = json.optBoolean("ok", false),
                error = json.optNullableString("error"),
                workspaceId = json.optStringOrEmpty("workspace_id"),
                label = json.optStringOrEmpty("label"),
                displayPath = json.optStringOrEmpty("display_path"),
            )
    }
}

/** Pure path helpers for the remote folder browser (JVM unit-testable). */
object FolderPath {
    private val INVALID_NAME_CHARS = Regex("[\\\\/\\u0000<>:\"|?*]")
    private val MULTI_SLASH = Regex("/+")
    private val WINDOWS_RESERVED_NAMES =
        setOf(
            "CON", "PRN", "AUX", "NUL",
            "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8", "COM9",
            "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9",
        )

    fun normalize(raw: String): String {
        val cleaned = raw.trim().replace('\\', '/').replace(MULTI_SLASH, "/")
        if (cleaned.isEmpty()) return ""
        if (cleaned == "/") return "/"
        // Preserve Windows drive root like "C:/"
        if (cleaned.length == 2 && cleaned[1] == ':') return "$cleaned/"
        if (cleaned.length == 3 && cleaned[1] == ':' && cleaned[2] == '/') return cleaned
        return cleaned.trimEnd('/')
    }

    fun isFilesystemRoot(path: String): Boolean {
        val norm = normalize(path)
        if (norm.isEmpty()) return false
        if (norm == "/") return true
        return norm.length == 3 && norm[0].isLetter() && norm[1] == ':' && norm[2] == '/'
    }

    fun shortDisplay(path: String, homePath: String?): String {
        val norm = normalize(path)
        val home = homePath?.let(::normalize).orEmpty()
        if (home.isEmpty()) return norm
        if (norm.equals(home, ignoreCase = true)) return "~"
        val prefix = if (home.endsWith("/")) home else "$home/"
        if (norm.startsWith(prefix, ignoreCase = true)) {
            return "~/" + norm.substring(prefix.length)
        }
        return norm
    }

    fun validateNewFolderName(name: String): String? {
        val trimmed = name.trim()
        if (trimmed.isEmpty()) return "请输入文件夹名称"
        if (trimmed.length > 120) return "文件夹名称过长"
        if (trimmed == "." || trimmed == "..") return "不能使用 . 或 .. 作为名称"
        if (trimmed.endsWith('.')) return "文件夹名称不能以句点结尾"
        if (trimmed.any { it.isISOControl() } || INVALID_NAME_CHARS.containsMatchIn(trimmed)) {
            return "名称不能包含控制字符或 / \\ : * ? \" < > |"
        }
        val stem = trimmed.substringBefore('.').uppercase(java.util.Locale.US)
        if (stem in WINDOWS_RESERVED_NAMES) {
            return "名称不能使用系统保留设备名（$stem）"
        }
        return null
    }
}

/** Localizes remote filesystem wire error codes into clear user-facing Chinese messages. */
fun describeFsError(code: String?, fallback: String): String =
    when (code?.trim()) {
        "path_not_found" -> "目录不存在或已被移动"
        "not_a_directory" -> "该路径不是文件夹"
        "permission_denied" -> "电脑端无权限访问该目录"
        "invalid_fs_path" -> "路径格式无效（不支持网络共享路径或非法字符）"
        "workspace_path_forbidden" -> "该系统敏感目录不允许作为工作区"
        "folder_already_exists" -> "同名文件夹已存在"
        "invalid_folder_name" -> "文件夹名称包含非法字符或系统保留名"
        "fs_busy" -> "电脑端正在处理其他目录请求，请稍候重试"
        "fs_action_timeout" -> "读取电脑目录超时，请重试"
        "runner_upgrade_required" -> "请先更新电脑端 AgentHub Runner"
        "connection_replaced" -> "电脑端连接正在重连，请稍候重试"
        "invalid_fs_result" -> "电脑端返回了无效的目录数据，请升级 Runner"
        null, "" -> fallback
        else -> code
    }

/** Formats thrown remote FS errors, preferring localized FS codes over raw Gateway status text. */
fun describeFsFailure(error: Throwable, fallback: String): String {
    val gw = error as? GatewayException
    if (gw != null && gw.code.isNotBlank()) {
        val localized = describeFsError(gw.code, "")
        if (localized.isNotBlank() && localized != gw.code.trim()) return localized
    }
    return describeGatewayError(error).ifBlank { fallback }
}
