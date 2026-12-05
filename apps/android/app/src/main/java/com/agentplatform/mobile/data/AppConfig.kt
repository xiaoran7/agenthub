package com.agentplatform.mobile.data

import java.net.URI

/**
 * Where this phone points and how it proves who it is.
 *
 * Two credential shapes are accepted because the Gateway accepts two: an
 * account session cookie (normal self-hosted deployment) and a bearer access
 * token (single-owner deployment with `AGENT_PLATFORM_ACCESS_TOKEN`). The
 * loopback development header is deliberately the last resort and never
 * leaves a local address.
 */
data class AppConfig(
    val gatewayBase: String,
    val accessToken: String = "",
    val developmentUserId: String = "",
    /** Raw `name=value` pair of the account session cookie. */
    val sessionCookie: String = "",
    /** Optional fallback Gateway URL (e.g. public HTTPS relay when primary is Tailnet/LAN). */
    val fallbackGatewayBase: String = "",
) {
    fun normalized(): AppConfig =
        copy(
            gatewayBase = gatewayBase.trim().trimEnd('/'),
            accessToken = accessToken.trim(),
            developmentUserId = developmentUserId.trim(),
            sessionCookie = sessionCookie.trim(),
            fallbackGatewayBase = fallbackGatewayBase.trim().trimEnd('/'),
        )

    val hasCredential: Boolean
        get() = normalized().let {
            it.accessToken.isNotBlank() || it.sessionCookie.isNotBlank()
        }

    fun candidateGatewayBases(): List<String> =
        normalized().let { cfg ->
            buildList {
                if (cfg.gatewayBase.isNotBlank()) add(cfg.gatewayBase)
                if (cfg.fallbackGatewayBase.isNotBlank() && cfg.fallbackGatewayBase != cfg.gatewayBase) {
                    add(cfg.fallbackGatewayBase)
                }
            }
        }

    fun gatewayError(): String? {
        val normalized = normalized()
        validateGatewayUrl(normalized.gatewayBase)?.let { return it }
        if (normalized.fallbackGatewayBase.isNotBlank()) {
            validateGatewayUrl(normalized.fallbackGatewayBase)?.let { return "备用$it" }
        }
        return null
    }

    fun validationError(): String? {
        val normalized = normalized()
        gatewayError()?.let { return it }
        val host = runCatching { URI(normalized.gatewayBase) }.getOrNull()?.host?.lowercase().orEmpty()
        val loopback = isLoopbackUriHost(host)
        if (!loopback && !hasCredential) {
            return "生产 Gateway 必须登录账号或填写访问令牌"
        }
        if (loopback && !hasCredential && normalized.developmentUserId.isBlank()) {
            return "请登录账号或填写访问令牌；本机开发模式可填写开发用户"
        }
        if (normalized.accessToken.any { it.isISOControl() }) {
            return "访问令牌包含非法控制字符"
        }
        if (normalized.sessionCookie.any { it.isISOControl() || it == '\n' }) {
            return "登录凭据格式无效"
        }
        if (normalized.developmentUserId.length > 128) {
            return "开发用户标识过长"
        }
        if (normalized.developmentUserId.any { it.isISOControl() }) {
            return "开发用户标识包含非法控制字符"
        }
        return null
    }

    companion object {
        private fun validateGatewayUrl(raw: String): String? {
            val uri =
                runCatching { URI(raw) }.getOrNull()
                    ?: return "Gateway 地址格式无效"
            val host = uri.host?.lowercase() ?: return "Gateway 地址缺少主机名"
            val allowCleartext = isLoopbackUriHost(host) || isPrivateOrTailnetUriHost(host)
            val scheme = uri.scheme?.lowercase()
            if (scheme != "https" && !(scheme == "http" && allowCleartext)) {
                return "远程 Gateway 必须使用 HTTPS"
            }
            if (uri.userInfo != null || uri.query != null || uri.fragment != null) {
                return "Gateway 地址不能包含凭据、查询参数或片段"
            }
            return null
        }

        internal fun isLoopbackUriHost(rawHost: String?): Boolean {
            val host = rawHost?.lowercase()?.trim()?.removePrefix("[")?.removeSuffix("]") ?: return false
            return host == "127.0.0.1" || host == "localhost" || host == "::1" || host.endsWith(".localhost")
        }

        internal fun isPrivateOrTailnetUriHost(rawHost: String?): Boolean {
            val host = rawHost?.lowercase()?.trim()?.removePrefix("[")?.removeSuffix("]") ?: return false
            if (host.isEmpty()) return false
            if (isLoopbackUriHost(host)) return true
            if (host.endsWith(".ts.net") || host.endsWith(".local")) return true
            val parts = host.split('.')
            if (parts.size == 4) {
                val octets = parts.map { it.toIntOrNull() }
                if (octets.all { it != null && it in 0..255 }) {
                    val a = octets[0]!!
                    val b = octets[1]!!
                    return a == 10 ||
                        (a == 100 && b in 64..127) || // Tailscale CGNAT 100.64.0.0/10
                        (a == 172 && b in 16..31) ||
                        (a == 192 && b == 168) ||
                        (a == 169 && b == 254)
                }
            }
            if (host.contains(':')) {
                val firstSeg = host.substringBefore(':').toIntOrNull(16)
                if (firstSeg != null) {
                    val isUla = (firstSeg and 0xfe00) == 0xfc00
                    val isLinkLocal = (firstSeg and 0xffc0) == 0xfe80
                    if (isUla || isLinkLocal) return true
                }
            }
            return false
        }

        val LocalDevelopment =
            AppConfig(
                gatewayBase = "http://127.0.0.1:3001",
                accessToken = "",
                developmentUserId = "local-user",
            )
    }
}
