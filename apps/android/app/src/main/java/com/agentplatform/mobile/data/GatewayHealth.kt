package com.agentplatform.mobile.data

import java.io.ByteArrayOutputStream
import java.io.InputStream
import java.net.HttpURLConnection
import java.net.URI
import java.nio.charset.StandardCharsets

private const val MAX_HEALTH_BODY_BYTES = 8 * 1024

enum class EndpointProbeState {
    REACHABLE,
    DEGRADED,
    UNREACHABLE,
}

data class EndpointProbeResult(
    val label: String,
    val baseUrl: String,
    val state: EndpointProbeState,
    val httpStatus: Int? = null,
    val latencyMs: Long? = null,
    val detail: String,
)

data class GatewayProbeResult(
    val checkedAtMs: Long,
    val activeBase: String?,
    val credentialLabel: String,
    val authOk: Boolean,
    val authDetail: String,
    val onlineHosts: Int,
    val totalHosts: Int,
    val endpoints: List<EndpointProbeResult>,
)

fun probeGatewayHealth(
    config: AppConfig?,
    snapshot: Snapshot,
    activeBase: String? = null,
): GatewayProbeResult {
    val now = System.currentTimeMillis()
    val visibleHosts = snapshot.hosts.count { !it.revoked }
    val onlineHosts = snapshot.hosts.count { !it.revoked && it.online }
    if (config == null) {
        return GatewayProbeResult(
            checkedAtMs = now,
            activeBase = null,
            credentialLabel = "未配置",
            authOk = false,
            authDetail = "尚未配置 Gateway 地址",
            onlineHosts = onlineHosts,
            totalHosts = visibleHosts,
            endpoints = emptyList(),
        )
    }
    val normalized = config.normalized()
    val credLabel =
        when {
            normalized.sessionCookie.isNotBlank() -> "账号会话"
            normalized.accessToken.isNotBlank() -> "访问令牌"
            normalized.developmentUserId.isNotBlank() -> "本机开发身份"
            else -> "未登录"
        }
    val allCandidates = normalized.candidateGatewayBases()
    val compatible = filterCompatibleGatewayBases(normalized).toSet()
    val endpointResults =
        allCandidates.mapIndexed { idx, base ->
            val label = if (idx == 0) "主路径" else "备用路径"
            if (base !in compatible) {
                EndpointProbeResult(
                    label = label,
                    baseUrl = base,
                    state = EndpointProbeState.DEGRADED,
                    detail = "仅 HTTPS 路径会携带安全会话 Cookie，该 HTTP 备选已自动跳过",
                )
            } else {
                probeSingleEndpoint(label, base)
            }
        }
    val (authOk, authDetail) =
        runCatching {
            val gw = AgentGateway(normalized)
            val account = gw.account()
            val who = account.displayName.ifBlank { account.email }.ifBlank { "已登录" }
            true to "会话有效 · $who"
        }.getOrElse { err ->
            false to describeGatewayError(err)
        }
    return GatewayProbeResult(
        checkedAtMs = now,
        activeBase = activeBase ?: compatible.firstOrNull() ?: allCandidates.firstOrNull(),
        credentialLabel = credLabel,
        authOk = authOk,
        authDetail = authDetail,
        onlineHosts = onlineHosts,
        totalHosts = visibleHosts,
        endpoints = endpointResults,
    )
}

private fun readBoundedText(stream: InputStream?, maxBytes: Int): String {
    if (stream == null) return ""
    return stream.use { input ->
        val out = ByteArrayOutputStream()
        val buf = ByteArray(2048)
        var total = 0
        while (total < maxBytes) {
            val toRead = minOf(buf.size, maxBytes - total)
            val n = input.read(buf, 0, toRead)
            if (n < 0) break
            out.write(buf, 0, n)
            total += n
        }
        String(out.toByteArray(), StandardCharsets.UTF_8)
    }
}

private fun probeSingleEndpoint(label: String, base: String): EndpointProbeResult {
    val started = System.nanoTime()
    val uri = runCatching { URI("$base/health") }.getOrNull()
        ?: return EndpointProbeResult(
            label = label,
            baseUrl = base,
            state = EndpointProbeState.UNREACHABLE,
            detail = "地址格式无效",
        )
    var conn: HttpURLConnection? = null
    return try {
        conn = (uri.toURL().openConnection() as HttpURLConnection).apply {
            requestMethod = "GET"
            instanceFollowRedirects = false
            connectTimeout = 6_000
            readTimeout = 6_000
            setRequestProperty("Accept", "application/json")
            setRequestProperty("Connection", "close")
        }
        val status = conn.responseCode
        val elapsedMs = ((System.nanoTime() - started) / 1_000_000L).coerceAtLeast(1L)
        val body =
            runCatching {
                val stream = if (status in 200..299) conn.inputStream else conn.errorStream
                readBoundedText(stream, MAX_HEALTH_BODY_BYTES)
            }.getOrDefault("")
        when {
            status in 200..299 ->
                EndpointProbeResult(
                    label = label,
                    baseUrl = base,
                    state = EndpointProbeState.REACHABLE,
                    httpStatus = status,
                    latencyMs = elapsedMs,
                    detail = "连通正常 · ${elapsedMs} ms",
                )
            status in 500..599 ->
                EndpointProbeResult(
                    label = label,
                    baseUrl = base,
                    state = EndpointProbeState.DEGRADED,
                    httpStatus = status,
                    latencyMs = elapsedMs,
                    detail = "网关上游异常 (HTTP $status)",
                )
            else ->
                EndpointProbeResult(
                    label = label,
                    baseUrl = base,
                    state = EndpointProbeState.DEGRADED,
                    httpStatus = status,
                    latencyMs = elapsedMs,
                    detail = if (body.isNotBlank()) "HTTP $status" else "响应异常 (HTTP $status)",
                )
        }
    } catch (err: Exception) {
        val elapsedMs = ((System.nanoTime() - started) / 1_000_000L).coerceAtLeast(1L)
        EndpointProbeResult(
            label = label,
            baseUrl = base,
            state = EndpointProbeState.UNREACHABLE,
            latencyMs = elapsedMs,
            detail = describeGatewayError(err),
        )
    } finally {
        runCatching { conn?.disconnect() }
    }
}
