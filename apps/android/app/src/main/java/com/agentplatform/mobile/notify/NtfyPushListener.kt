package com.agentplatform.mobile.notify

import android.content.Context
import android.os.SystemClock
import com.agentplatform.mobile.data.BoundedLineReader
import java.io.BufferedReader
import java.io.InputStreamReader
import java.net.HttpURLConnection
import java.net.URI
import java.net.URLEncoder
import java.nio.charset.StandardCharsets
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.withContext
import org.json.JSONObject

/**
 * Optional self-hosted ntfy.sh HTTPS streaming subscriber with bounded line reads,
 * strict URI/header validation, no redirects, and immediate socket teardown on stop/reconfigure.
 */
object NtfyPushListener {
    private const val MAX_LINE_CHARS = 64 * 1024
    private const val HEALTHY_RESET_MS = 10_000L

    suspend fun runLoop(
        context: Context,
        settingsProvider: () -> NotificationSettings,
        onOpen: ((() -> Unit) -> Unit)? = null,
        onConnected: ((Boolean) -> Unit)? = null,
    ) {
        var attempt = 0
        while (true) {
            val settings = settingsProvider()
            val topic = settings.ntfyTopic.trim()
            val server = settings.ntfyServer.trim().trimEnd('/')
            val token = settings.ntfyToken.trim()
            if (!settings.ntfyEnabled ||
                validateNtfyServer(server) != null ||
                validateNtfyTopic(topic) != null ||
                validateNtfyToken(token) != null
            ) {
                onConnected?.invoke(false)
                delay(15_000L)
                continue
            }
            var connectedAtMs = 0L
            try {
                withContext(Dispatchers.IO) {
                    val encodedTopic = URLEncoder.encode(topic, "UTF-8").replace("+", "%20")
                    val uri = URI("$server/$encodedTopic/json")
                    val conn = uri.toURL().openConnection() as HttpURLConnection
                    onOpen?.invoke { runCatching { conn.disconnect() } }
                    try {
                        conn.requestMethod = "GET"
                        conn.instanceFollowRedirects = false
                        conn.connectTimeout = 10_000
                        conn.readTimeout = 70_000
                        if (token.isNotEmpty()) {
                            conn.setRequestProperty("Authorization", "Bearer $token")
                        }
                        if (conn.responseCode in 200..299) {
                            connectedAtMs = SystemClock.elapsedRealtime()
                            onConnected?.invoke(true)
                            BufferedReader(
                                InputStreamReader(conn.inputStream, StandardCharsets.UTF_8),
                                8 * 1024,
                            ).use { reader ->
                                val bounded = BoundedLineReader(reader, MAX_LINE_CHARS)
                                while (isActive) {
                                    val line = bounded.readLine() ?: break
                                    if (line.length > MAX_LINE_CHARS) continue
                                    val live = settingsProvider()
                                    if (!live.ntfyEnabled ||
                                        live.ntfyTopic.trim() != topic ||
                                        live.ntfyServer.trim().trimEnd('/') != server ||
                                        live.ntfyToken.trim() != token
                                    ) {
                                        break
                                    }
                                    handleLine(context, line, live)
                                }
                            }
                        }
                    } finally {
                        onConnected?.invoke(false)
                        onOpen?.invoke {}
                        conn.disconnect()
                    }
                }
            } catch (cancel: CancellationException) {
                throw cancel
            } catch (_: Throwable) {
                // Back off below.
            }
            val stayedHealthy =
                connectedAtMs > 0L && (SystemClock.elapsedRealtime() - connectedAtMs) >= HEALTHY_RESET_MS
            attempt = if (stayedHealthy) 0 else attempt + 1
            val backoff = minOf(2_000L shl minOf(attempt, 4), 60_000L)
            delay(backoff)
        }
    }

    internal fun handleLine(context: Context, line: String, settings: NotificationSettings) {
        if (line.isBlank() || line.length > MAX_LINE_CHARS) return
        val json = runCatching { JSONObject(line) }.getOrNull() ?: return
        if (json.optString("event") != "message") return
        if (settings.isQuietNow()) return
        val title = json.optString("title").ifBlank { "AgentHub 远端推送" }
        val message = json.optString("message").ifBlank { return }
        val msgId = json.optString("id").ifBlank { "${json.optLong("time", 0L)}:${title.hashCode()}" }
        AgentNotifications.postExternalPush(
            context = context,
            messageId = msgId,
            title = title,
            body = message,
        )
    }
}
