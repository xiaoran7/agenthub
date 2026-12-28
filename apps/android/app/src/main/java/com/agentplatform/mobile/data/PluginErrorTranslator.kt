package com.agentplatform.mobile.data

import java.util.Locale

private val REQUIRED_RUNNER_VERSION_REGEX =
    Regex(
        """requires\s*>=\s*v?([0-9]+(?:\.[0-9]+)*(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?)""",
        RegexOption.IGNORE_CASE,
    )

private val CURRENT_RUNNER_VERSION_REGEX =
    Regex(
        """current\s+v?([0-9]+(?:\.[0-9]+)*(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?)""",
        RegexOption.IGNORE_CASE,
    )

private val PLUGIN_ERROR_PREFIX_RULES: List<Pair<List<String>, String>> =
    listOf(
        listOf("invalid_min_runner_version") to
            "插件清单中声明的最低客户端版本格式无效，请联系插件作者或更换版本后重试。",
        listOf("invalid_runner_version") to
            "无法识别目标电脑的客户端版本号，请升级或重新安装客户端后重试。",
        listOf("plugin_probe_failed") to
            "插件启动后的健康检查未通过，已中止操作；请确认目标电脑已安装所需运行环境后重试。",
        listOf("plugin_start_failed") to
            "插件进程启动失败，请确认目标电脑已安装所需运行环境并检查插件配置后重试。",
        listOf("plugin_too_many_files") to
            "插件包含的文件数量超出安全限制，无法安装。",
        listOf("plugin_not_installed") to
            "该插件尚未在目标电脑上安装，请刷新列表后重试。",
        listOf("forbidden_private_plugin_host", "forbidden_private_plugin_ip") to
            "安全策略禁止从本机或内网地址下载插件，请改用受信任的公网 HTTPS 地址。",
        listOf("remote_url_credentials_forbidden") to
            "插件地址不允许包含用户名或密码凭据，请移除地址中的凭据信息后重试。",
        listOf("insecure_plugin_url_scheme") to
            "插件地址必须使用 HTTPS 安全协议，请更换为 HTTPS 地址后重试。",
        listOf("unsupported_plugin_url_scheme") to
            "插件地址使用了不支持的协议，请使用有效的 HTTPS 地址后重试。",
        listOf("remote_url_missing_host") to
            "插件地址缺少有效的主机名，请检查仓库或下载地址后重试。",
        listOf("unresolvable_plugin_host") to
            "无法解析插件仓库或下载地址的域名，请检查网络连接和地址拼写后重试。",
        listOf("forbidden_runtime_command") to
            "插件声明的运行命令被安全策略禁止，无法安装或启动。",
        listOf("forbidden_node_runtime_arg") to
            "插件声明了受限的 Node 运行参数，已被安全策略拦截。",
        listOf("forbidden_plugin_env_key") to
            "插件声明了受限的环境变量配置，已被安全策略拦截。",
        listOf("missing_runtime_command") to
            "插件清单缺少有效的启动命令配置，无法安装或运行。",
        listOf("missing_node_entrypoint", "missing_plugin_entrypoint") to
            "插件缺少启动入口文件，请检查插件包和启动命令后重试。",
        listOf("invalid_node_entrypoint") to
            "插件的 Node 入口文件配置无效（仅支持 .js 或 .mjs 文件），无法安装或运行。",
        listOf("unsafe_plugin_entrypoint_symlink", "unsafe_plugin_entrypoint_escape") to
            "插件入口文件路径不安全（包含符号链接或越界路径），已被安全策略拦截。",
        listOf("unsafe_plugin_file_path", "unsafe_plugin_file_segment") to
            "插件包内包含不安全的文件路径，已中止安装。",
        listOf(
            "untrusted_remote_registry_origin",
            "untrusted_plugin_child_url",
            "forbidden_local_child_url",
        ) to "插件来源地址不受信任，已阻止下载。",
        listOf("local_source_forbidden_for_remote_policy") to
            "当前安全策略不允许通过远程安装本地路径插件。",
        listOf("untrusted_local_source_url") to
            "当前安全策略默认禁止从本机目录直接安装插件；如需本地开发调试，请先设置 AGENTHUB_ALLOW_INSECURE_PLUGIN_REGISTRY=1。",
    )

private val PLUGIN_ERROR_POST_CHECKSUM_PREFIX_RULES: List<Pair<List<String>, String>> =
    listOf(
        listOf(
            "download_exceeded_limit",
            "plugin_total_size_exceeded",
            "local_file_too_large",
        ) to "插件体积超出安全限制，无法安装。",
        listOf(
            "download_http_status",
            "download_failed",
            "download_read_failed",
            "download_too_many_redirects",
            "download_redirect_missing_location",
        ) to "下载插件文件失败，请检查网络连接或仓库地址后重试。",
        listOf(
            "invalid_registry_json",
            "invalid_registry_url",
            "invalid_source_url",
            "invalid_child_url",
            "invalid_remote_url",
        ) to "插件仓库地址或目录清单格式无效，请检查仓库配置后重试。",
        listOf(
            "missing_plugin_manifest",
            "invalid_plugin_manifest",
            "plugin_registry_missing_files",
        ) to "插件包缺少有效清单或必需文件，无法安装。",
        listOf("plugin_not_found", "unknown_plugin") to
            "未在目标电脑或目录中找到该插件，请刷新目录后重试。",
        listOf(
            "backup_existing_plugin",
            "activate_plugin_dir",
            "remove_plugin_dir",
        ) to "更新或移除目标电脑上的插件目录失败，请确认文件未被占用后重试。",
        listOf("unsupported_plugin_action") to
            "目标电脑暂不支持此插件操作，请升级客户端后重试。",
    )

private fun formatRunnerVersionTooOldError(trimmed: String): String {
    val required =
        REQUIRED_RUNNER_VERSION_REGEX.find(trimmed)?.groupValues?.getOrNull(1)
            ?.takeIf { it.isNotEmpty() }
            ?.let { "v$it" }
    val current =
        CURRENT_RUNNER_VERSION_REGEX.find(trimmed)?.groupValues?.getOrNull(1)
            ?.takeIf { it.isNotEmpty() }
            ?.let { "v$it" }
    return when {
        required != null && current != null ->
            "目标电脑客户端版本过低（当前 $current，插件要求 $required 及以上），请升级客户端后重试。"
        required != null ->
            "目标电脑客户端版本过低（插件要求 $required 及以上），请升级客户端后重试。"
        else -> "目标电脑客户端版本过低，请升级客户端后重试。"
    }
}

/**
 * Translates prefixed A2/A3 Runner plugin error strings into actionable Chinese
 * guidance matching the Web catalog (`plugin-lifecycle-helpers.ts`).
 *
 * Returns `null` when [rawCode] is blank or does not match a known plugin error
 * pattern so [describeGatewayError] can fall back to its generic HTTP message.
 */
internal fun translatePluginActionError(rawCode: String): String? {
    val trimmed = rawCode.trim()
    if (trimmed.isEmpty()) return null
    val lower = trimmed.lowercase(Locale.ROOT)
    if (lower.contains("rollback_move_failed_dir") || lower.contains("rollback_restore_backup")) {
        return "插件安装或升级失败，且自动回滚未能完整恢复旧版本；请检查目标电脑上的插件目录文件是否被占用后重试。"
    }
    if (lower.startsWith("runner_version_too_old")) {
        return formatRunnerVersionTooOldError(trimmed)
    }
    for ((prefixes, message) in PLUGIN_ERROR_PREFIX_RULES) {
        if (prefixes.any { lower.startsWith(it) }) {
            return message
        }
    }
    if (lower.contains("sha256") || lower.contains("checksum") || lower.contains("digest")) {
        return "插件文件校验失败（摘要不匹配），已中止安装。"
    }
    for ((prefixes, message) in PLUGIN_ERROR_POST_CHECKSUM_PREFIX_RULES) {
        if (prefixes.any { lower.startsWith(it) }) {
            return message
        }
    }
    return null
}
