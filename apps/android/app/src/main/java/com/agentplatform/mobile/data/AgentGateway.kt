package com.agentplatform.mobile.data

import java.io.BufferedReader
import java.io.EOFException
import java.io.IOException
import java.net.ConnectException
import java.net.ProtocolException
import java.net.SocketException
import java.net.SocketTimeoutException
import java.io.InputStreamReader
import java.net.HttpURLConnection
import java.net.URI
import java.net.URLEncoder
import java.nio.charset.StandardCharsets
import java.util.zip.GZIPInputStream
import kotlinx.coroutines.CancellationException
import org.json.JSONArray
import org.json.JSONException
import org.json.JSONObject

/** A Gateway / account refusal, carrying the machine-readable reason. */
class GatewayException(
    val status: Int,
    val code: String,
) : IOException("Gateway request failed: $status $code")

/**
 * The one HTTP client the phone has.
 *
 * Every call goes through [execute] so identity, timeouts, redirect refusal
 * and error decoding cannot drift between endpoints. Credentials are attached
 * per request shape: bearer token and account cookie are sent as-is, while the
 * development header is only ever added for a loopback host — the Gateway
 * refuses development auth on anything else, and sending it to a remote host
 * would leak a user-chosen identifier to a production endpoint.
 */
class AgentGateway(
    config: AppConfig,
) {
    /** Trimmed once and checked for safe transport scheme before use. */
    private val normalized =
        config.normalized().also { cfg ->
            val err = cfg.gatewayError()
            require(err == null) { err ?: "invalid gateway base" }
        }

    private val endpoints =
        GatewayEndpointSelector(filterCompatibleGatewayBases(normalized))
    private var streamReplayEpoch: String? = null

    internal val appConfig: AppConfig
        get() = normalized

    internal val activeGatewayBase: String
        get() = endpoints.activeBase

    internal fun copyActiveEndpointTo(target: AgentGateway) {
        target.endpoints.adoptActiveBase(endpoints.activeBase)
    }

    // ---------------------------------------------------------------- remote

    fun fetchSnapshot(cancellation: RequestCancellation? = null): Snapshot =
        getFast(
            path = "/v3/remote/sessions",
            connectTimeoutMs = 10_000,
            readTimeoutMs = 20_000,
            firstAttemptReadTimeoutMs = 12_000,
            cancellation = cancellation,
        ) { buf, len ->
            if (len == 0) Snapshot.Empty else SessionWireFastParser.parseSnapshotBytes(buf, len)
        }

    fun fetchSession(
        runnerId: String,
        hubId: String,
        includeEvents: Boolean = false,
        after: Long? = null,
        replayEpoch: String? = null,
        limit: Int? = null,
        cancellation: RequestCancellation? = null,
    ): SessionDetail {
        val base = "/v3/remote/sessions/${encode(runnerId)}/${encode(hubId)}"
        val path =
            if (!includeEvents) base
            else {
                val params = buildList {
                    add("include_events=1")
                    if (after != null && after > 0L) add("after=$after")
                    if (!replayEpoch.isNullOrBlank()) add("epoch=${encode(replayEpoch)}")
                    if (limit != null) add("limit=${limit.coerceIn(1, 1000)}")
                }
                "$base?${params.joinToString("&")}"
            }
        return getFast(
            path = path,
            connectTimeoutMs = 10_000,
            readTimeoutMs = if (includeEvents) 25_000 else 15_000,
            firstAttemptReadTimeoutMs = if (includeEvents) 15_000 else 10_000,
            cancellation = cancellation,
        ) { buf, len ->
            if (len == 0) SessionDetail(null, 0L, null, null, emptyList())
            else SessionDetailFastParser.parseSessionDetailBytes(buf, len)
        }
    }

    fun fetchRunnerHello(
        runnerId: String,
        cancellation: RequestCancellation? = null,
    ): HostDevice? =
        runCatching {
            getFast(
                path = "/v3/remote/runners/${encode(runnerId)}/hello",
                connectTimeoutMs = 10_000,
                readTimeoutMs = 20_000,
                cancellation = cancellation,
            ) { buf, len ->
                if (len == 0) null else SessionWireFastParser.parseHostDeviceBytes(buf, len)
            }
        }.getOrNull()

    fun fetchPluginsResponse(): RemotePluginsResponse =
        RemotePluginsResponse.parse(getJson("/v3/remote/plugins"))

    fun fetchUsageSummary(period: UsagePeriod, force: Boolean = false): RemoteUsageSummaryResponse {
        val qs = if (force) "period=${period.wire}&force=1" else "period=${period.wire}"
        return RemoteUsageSummaryResponse.parse(getJson("/v3/remote/usage/summary?$qs"))
    }

    fun fetchRunnerUsage(
        runnerId: String,
        period: UsagePeriod,
        force: Boolean = false,
    ): RemoteRunnerUsageResponse {
        val qs = if (force) "period=${period.wire}&force=1" else "period=${period.wire}"
        return RemoteRunnerUsageResponse.parse(
            getJson("/v3/remote/runners/${encode(runnerId)}/usage?$qs"),
        )
    }

    fun fetchRunnerCapabilities(
        runnerId: String,
        force: Boolean = false,
    ): RemoteRunnerCapabilitiesResponse {
        val suffix = if (force) "?force=1" else ""
        return RemoteRunnerCapabilitiesResponse.parse(
            getJson("/v3/remote/runners/${encode(runnerId)}/capabilities$suffix"),
        )
    }

    fun togglePlugin(pluginId: String, enabled: Boolean): AgentPlugin {
        val reply =
            postJson(
                "/v3/remote/plugins/${encode(pluginId)}/toggle",
                JSONObject().put("enabled", enabled),
            )
        return parseTogglePluginReceipt(reply, pluginId)
    }

    fun performPluginAction(
        runnerId: String,
        action: String,
        pluginId: String? = null,
        enabled: Boolean? = null,
        registryUrl: String? = null,
    ): List<AgentPlugin> {
        val body = JSONObject().put("action", action)
        if (!pluginId.isNullOrBlank()) body.put("plugin_id", pluginId)
        if (enabled != null) body.put("enabled", enabled)
        if (!registryUrl.isNullOrBlank()) body.put("registry_url", registryUrl)
        val reply =
            postJson(
                "/v3/remote/runners/${encode(runnerId)}/plugins/action",
                body,
            )
        return parsePluginActionReceipt(reply)
    }

    fun createDeviceBinding(): DeviceBinding =
        DeviceBinding.parse(postJson("/v1/device-bindings", JSONObject()))
            ?: throw GatewayException(500, "invalid_response")

    fun revokeDevice(deviceId: String) {
        execute("/v1/devices/${encode(deviceId)}", "DELETE", null, Credentials.All)
    }

    fun listRemoteDirs(
        runnerId: String,
        path: String? = null,
        prefix: String? = null,
    ): RemoteDirListing {
        val params = buildList {
            if (!path.isNullOrBlank()) add("path=${encode(path)}")
            if (!prefix.isNullOrBlank()) add("prefix=${encode(prefix)}")
        }
        val query = if (params.isEmpty()) "" else "?${params.joinToString("&")}"
        return RemoteDirListing.parse(
            getJson("/v3/remote/runners/${encode(runnerId)}/fs/dirs$query"),
        )
    }

    fun mkdirRemoteDir(
        runnerId: String,
        path: String,
        name: String,
    ): RemoteMkdirResult =
        RemoteMkdirResult.parse(
            postJson(
                "/v3/remote/runners/${encode(runnerId)}/fs/mkdir",
                JSONObject().put("path", path).put("name", name),
            ),
        )

    fun selectRemoteDir(
        runnerId: String,
        path: String,
    ): RemoteSelectWorkspaceResult =
        RemoteSelectWorkspaceResult.parse(
            postJson(
                "/v3/remote/runners/${encode(runnerId)}/fs/select",
                JSONObject().put("path", path),
            ),
        )

    /**
     * Reads the session's event log after `after`.
     *
     * A long session may answer with a full page; the caller keeps pulling
     * until a short page arrives, which is how a reopened conversation is
     * seeded without betting on one arbitrary limit.
     */
    fun fetchEventsPage(
        runnerId: String,
        hubId: String,
        after: Long,
        limit: Int = 256,
        replayEpoch: String? = null,
        cancellation: RequestCancellation? = null,
    ): RemoteEventPage =
        getFast(
            path = "/v3/remote/events?runner=${encode(runnerId)}&hub=${encode(hubId)}" +
                "&after=$after&limit=${limit.coerceIn(1, 1000)}" + replayEpochQuery(replayEpoch),
            connectTimeoutMs = 10_000,
            readTimeoutMs = 25_000,
            cancellation = cancellation,
        ) { buf, len ->
            if (len == 0) RemoteEventPage(emptyList(), false)
            else RemoteEventFastParser.parseEventsPageBytes(buf, len)
        }

    /**
     * Submits one command.
     *
     * `clientCmdId` is the idempotency key: the Gateway persists it before
     * answering 202, so a retry after a dropped response returns the original
     * receipt instead of running the action twice. A caller must reuse the id
     * for a retry of the same action and mint a new one for a new action.
     */
    fun submitCommand(
        runnerId: String,
        hubSessionId: String,
        hostGeneration: String?,
        clientCmdId: String,
        command: JSONObject,
        connectTimeoutMs: Int = 10_000,
        readTimeoutMs: Int = 25_000,
    ): CommandReceipt {
        val generation = hostGeneration?.trim().orEmpty()
        if (generation.isEmpty()) {
            throw GatewayException(400, "host_generation_required")
        }
        val body =
            JSONObject()
                .put("client_cmd_id", clientCmdId)
                .put("hub_session_id", hubSessionId)
                .put("host_generation", generation)
                .put("command", command)
        val reply =
            execute(
                path = "/v3/remote/runners/${encode(runnerId)}/commands",
                method = "POST",
                body = body,
                credentials = Credentials.All,
                connectTimeoutMs = connectTimeoutMs,
                readTimeoutMs = readTimeoutMs,
            ).body
        return CommandReceipt(
            status = reply.optNullableString("status") ?: "queued",
            seq = reply.optLong("seq", 0),
            clientCmdId = reply.optNullableString("client_cmd_id") ?: clientCmdId,
        )
    }

    // --------------------------------------------------------------- account

    fun account(
        connectTimeoutMs: Int = 6_000,
        readTimeoutMs: Int = 10_000,
        firstAttemptReadTimeoutMs: Int = 5_500,
        cancellation: RequestCancellation? = null,
    ): AccountView =
        AccountView.parse(
            execute(
                path = "/v1/auth/me",
                method = "GET",
                body = null,
                credentials = Credentials.All,
                connectTimeoutMs = connectTimeoutMs,
                readTimeoutMs = readTimeoutMs,
                firstAttemptReadTimeoutMs = firstAttemptReadTimeoutMs,
                cancellation = cancellation,
            ).body,
        )

    fun needsSetup(): Boolean = getJson("/v1/auth/status").optBoolean("needs_setup")

    /**
     * Signs in and returns the account together with the session cookie the
     * Gateway set.
     *
     * Android has no browser cookie jar, so the `Set-Cookie` header is parsed
     * here and persisted by the caller. Only the `name=value` pair is kept:
     * attributes such as `Secure`/`Max-Age` are the browser's business, and
     * the expiry is already enforced server-side.
     */
    fun login(
        email: String,
        password: String,
        cancellation: RequestCancellation? = null,
    ): LoginResult {
        val response =
            execute(
                path = "/v1/auth/login",
                method = "POST",
                body = JSONObject().put("email", email).put("password", password),
                credentials = Credentials.None,
                connectTimeoutMs = 10_000,
                readTimeoutMs = 15_000,
                cancellation = cancellation,
            )
        val cookie =
            response.setCookies
                .mapNotNull(::sessionCookiePair)
                .firstOrNull()
                ?: throw GatewayException(response.status, "session_cookie_missing")
        return LoginResult(account = AccountView.parse(response.body), sessionCookie = cookie)
    }

    fun logout(): Unit {
        // A 401 here means the session was already gone, which is the same
        // outcome as a successful logout. Pass an empty JSON body so Android
        // sends `application/json` instead of form-urlencoded (which Fastify rejects with 415).
        runCatching {
            execute(
                path = "/v1/auth/logout",
                method = "POST",
                body = JSONObject(),
                credentials = Credentials.All,
                connectTimeoutMs = 5_000,
                readTimeoutMs = 5_000,
            )
        }
    }

    /**
     * Opens the `/v3/remote/stream?after=<after>` SSE feed and delivers each
     * parsed frame to [onFrame]. Calls [onOpen] with an immediate disconnect
     * handle so callers can tear down the blocking socket on coroutine cancel.
     */
    suspend fun streamEvents(
        after: Long,
        onConnected: suspend (Boolean) -> Unit,
        onFrame: suspend (SseFrame) -> Unit,
        onOpen: ((() -> Unit) -> Unit)? = null,
        shouldContinue: () -> Boolean = { true },
        onActivity: (() -> Unit)? = null,
    ) {
        if (!shouldContinue()) return
        val normalized = normalized
        val query = if (after > 0) "?after=$after" + replayEpochQuery(streamReplayEpoch) else ""
        val order = endpoints.orderedIndices()
        var lastError: IOException? = null
        for ((pos, baseIdx) in order.withIndex()) {
            if (!shouldContinue()) return
            val base = endpoints.candidateAt(baseIdx)
            val hasMore = pos < order.lastIndex
            val uri = URI("$base/v3/remote/stream$query")
            val connection = uri.toURL().openConnection() as HttpURLConnection
            onOpen?.invoke { runCatching { connection.disconnect() } }
            var receivedAnyLine = false
            try {
                if (!shouldContinue()) return
                connection.requestMethod = "GET"
                connection.instanceFollowRedirects = false
                connection.connectTimeout = endpoints.connectTimeoutFor(base, 15_000, hasMore)
                connection.readTimeout = 30_000
                connection.setRequestProperty("Accept", "text/event-stream")
                connection.setRequestProperty("Accept-Encoding", "identity")
                connection.setRequestProperty("Cache-Control", "no-store")
                attachCredentials(connection, uri, normalized)
                if (!shouldContinue()) return
                val status = connection.responseCode
                if (!shouldContinue()) return
                if (status !in 200..299) {
                    val errText = readCappedText(connection.errorStream, MAX_ERROR_BYTES)
                    val code = errorCode(errText, status)
                    if (code == "cursor_epoch_changed") streamReplayEpoch = null
                    throw GatewayException(status, code)
                }
                val contentType = connection.contentType?.lowercase().orEmpty()
                if (contentType.isNotEmpty() && !contentType.contains("text/event-stream")) {
                    throw IOException("unexpected_stream_content_type")
                }
                streamReplayEpoch = connection.getHeaderField("x-agenthub-replay-epoch")
                val parser = SseLineParser()
                BufferedReader(InputStreamReader(connection.inputStream, StandardCharsets.UTF_8), 8 * 1024).use { reader ->
                    val boundedReader = BoundedLineReader(reader, SseLineParser.MAX_SSE_LINE_CHARS)
                    var firstLine = true
                    while (shouldContinue()) {
                        val line = boundedReader.readLine() ?: break
                        if (!shouldContinue()) break
                        onActivity?.invoke()
                        if (firstLine) {
                            firstLine = false
                            receivedAnyLine = true
                            endpoints.recordSuccess(baseIdx)
                            onConnected(true)
                        }
                        parser.feedLine(line)?.let { frame -> onFrame(frame) }
                    }
                }
                if (!receivedAnyLine && hasMore && shouldContinue()) {
                    lastError = IOException("stream_closed_before_first_line")
                    continue
                }
                return
            } catch (failure: GatewayException) {
                if (isRetryableGatewayFailure(failure) && !receivedAnyLine && hasMore && shouldContinue()) {
                    lastError = failure
                    continue
                }
                throw failure
            } catch (failure: IOException) {
                lastError = failure
                if (receivedAnyLine || !hasMore || !shouldContinue()) {
                    throw failure
                }
            } finally {
                try {
                    if (receivedAnyLine && shouldContinue()) endpoints.recordStreamDisconnect(baseIdx)
                    onConnected(false)
                } finally {
                    connection.disconnect()
                }
            }
        }
        if (lastError != null) throw lastError
    }

    private fun replayEpochQuery(epoch: String?): String = epoch?.let { "&epoch=${encode(it)}" }.orEmpty()

    // ----------------------------------------------------------------- lower

    private enum class Credentials {
        /** No identity header at all: only the login endpoint. */
        None,

        /** Everything this configuration can prove, including the dev header. */
        All,
    }

    private class Response<T>(
        val status: Int,
        val body: T,
        val setCookies: List<String>,
    )

    private fun getJson(path: String): JSONObject = execute(path, "GET", null, Credentials.All).body

    private fun <T> getFast(
        path: String,
        connectTimeoutMs: Int = 15_000,
        readTimeoutMs: Int = 25_000,
        firstAttemptReadTimeoutMs: Int? = null,
        cancellation: RequestCancellation? = null,
        decoder: (ByteArray, Int) -> T,
    ): T =
        executeParsed(
            path = path,
            method = "GET",
            body = null,
            credentials = Credentials.All,
            connectTimeoutMs = connectTimeoutMs,
            readTimeoutMs = readTimeoutMs,
            firstAttemptReadTimeoutMs = firstAttemptReadTimeoutMs,
            cancellation = cancellation,
            decoder = decoder,
        ).body

    private fun postJson(path: String, body: JSONObject): JSONObject =
        execute(path, "POST", body, Credentials.All).body

    internal fun postJsonInternal(path: String, body: JSONObject): JSONObject = postJson(path, body)

    private fun execute(
        path: String,
        method: String,
        body: JSONObject?,
        credentials: Credentials,
        connectTimeoutMs: Int = 15_000,
        readTimeoutMs: Int = 25_000,
        firstAttemptReadTimeoutMs: Int? = null,
        cancellation: RequestCancellation? = null,
    ): Response<JSONObject> =
        executeParsed(
            path = path,
            method = method,
            body = body,
            credentials = credentials,
            connectTimeoutMs = connectTimeoutMs,
            readTimeoutMs = readTimeoutMs,
            firstAttemptReadTimeoutMs = firstAttemptReadTimeoutMs,
            cancellation = cancellation,
        ) { buf, len ->
            val text = if (len == 0) "" else String(buf, 0, len, StandardCharsets.UTF_8)
            if (text.isBlank()) JSONObject() else JSONObject(text)
        }

    private fun <T> executeParsed(
        path: String,
        method: String,
        body: JSONObject?,
        credentials: Credentials,
        connectTimeoutMs: Int = 15_000,
        readTimeoutMs: Int = 25_000,
        firstAttemptReadTimeoutMs: Int? = null,
        cancellation: RequestCancellation? = null,
        decoder: (ByteArray, Int) -> T,
    ): Response<T> {
        val pathOnly = path.substringBefore('?')
        require(pathOnly.startsWith("/") && !pathOnly.contains("..") && !path.contains('#')) {
            "unsafe request path"
        }
        val order = endpoints.orderedIndices()
        val retryable =
            method.equals("GET", ignoreCase = true) ||
                body?.has("client_cmd_id") == true ||
                body?.has("idempotency_key") == true
        var lastError: IOException? = null
        for ((pos, baseIdx) in order.withIndex()) {
            if (cancellation?.isCancelled == true) throw CancellationException("request_cancelled")
            val base = endpoints.candidateAt(baseIdx)
            val hasMore = pos < order.lastIndex
            val stepConnectTimeout = endpoints.connectTimeoutFor(base, connectTimeoutMs, hasMore)
            val maxAttempts = if (retryable) 2 else 1
            for (attempt in 0 until maxAttempts) {
                if (cancellation?.isCancelled == true) throw CancellationException("request_cancelled")
                val attemptReadTimeout =
                    if (attempt == 0 && firstAttemptReadTimeoutMs != null) firstAttemptReadTimeoutMs
                    else readTimeoutMs
                try {
                    val response =
                        executeSingle(
                            base = base,
                            path = path,
                            method = method,
                            body = body,
                            credentials = credentials,
                            connectTimeoutMs = stepConnectTimeout,
                            readTimeoutMs = attemptReadTimeout,
                            forceFreshSocket = attempt > 0,
                            cancellation = cancellation,
                            decoder = decoder,
                        )
                    endpoints.recordSuccess(baseIdx)
                    return response
                } catch (cancel: CancellationException) {
                    throw cancel
                } catch (failure: GatewayException) {
                    if (cancellation?.isCancelled == true) throw CancellationException("request_cancelled")
                    if (!isRetryableGatewayFailure(failure)) {
                        throw failure
                    }
                    lastError = failure
                    if (attempt + 1 < maxAttempts && !hasMore) {
                        sleepCancelable(350L, cancellation)
                        continue
                    }
                    if (!hasMore) throw failure
                    break
                } catch (failure: IOException) {
                    if (cancellation?.isCancelled == true) throw CancellationException("request_cancelled")
                    lastError = failure
                    val shouldRetrySameEndpoint =
                        attempt + 1 < maxAttempts && (!hasMore || isStaleSocketReset(failure))
                    if (shouldRetrySameEndpoint) {
                        sleepCancelable(350L, cancellation)
                        continue
                    }
                    if (!hasMore) throw failure
                    break
                }
            }
        }
        throw lastError ?: IOException("gateway_unreachable")
    }

    private fun sleepCancelable(delayMs: Long, cancellation: RequestCancellation?) {
        if (cancellation == null) {
            runCatching { Thread.sleep(delayMs) }
            return
        }
        val deadline = System.nanoTime() + delayMs * 1_000_000L
        while (System.nanoTime() < deadline) {
            if (cancellation.isCancelled) throw CancellationException("request_cancelled")
            runCatching { Thread.sleep(50L) }
        }
        if (cancellation.isCancelled) throw CancellationException("request_cancelled")
    }

    private fun <T> executeSingle(
        base: String,
        path: String,
        method: String,
        body: JSONObject?,
        credentials: Credentials,
        connectTimeoutMs: Int,
        readTimeoutMs: Int,
        forceFreshSocket: Boolean = false,
        cancellation: RequestCancellation? = null,
        decoder: (ByteArray, Int) -> T,
    ): Response<T> {
        if (cancellation?.isCancelled == true) throw CancellationException("request_cancelled")
        val normalized = normalized
        val uri = URI(base + path)
        val connection = uri.toURL().openConnection() as HttpURLConnection
        cancellation?.bind { connection.disconnect() }
        return try {
            if (cancellation?.isCancelled == true) throw CancellationException("request_cancelled")
            connection.requestMethod = method
            connection.instanceFollowRedirects = false
            connection.connectTimeout = connectTimeoutMs
            connection.readTimeout = readTimeoutMs
            connection.setRequestProperty("Accept", "application/json")
            connection.setRequestProperty("Accept-Encoding", "gzip")
            if (forceFreshSocket) {
                connection.setRequestProperty("Connection", "close")
            }
            if (credentials == Credentials.All) attachCredentials(connection, uri, normalized)

            if (body != null) {
                connection.doOutput = true
                connection.setRequestProperty("Content-Type", "application/json; charset=utf-8")
                connection.outputStream.use {
                    it.write(body.toString().toByteArray(StandardCharsets.UTF_8))
                }
            }
            val status = connection.responseCode
            if (cancellation?.isCancelled == true) throw CancellationException("request_cancelled")
            val rawStream = if (status in 200..299) connection.inputStream else connection.errorStream
            val stream =
                if (
                    rawStream != null &&
                    connection.contentEncoding?.equals("gzip", ignoreCase = true) == true
                ) {
                    GZIPInputStream(rawStream)
                } else {
                    rawStream
                }
            val contentLenHint =
                if (connection.contentEncoding?.equals("gzip", ignoreCase = true) == true) -1
                else connection.contentLength
            val rawBytes = readCappedBytes(stream, MAX_RESPONSE_BYTES, contentLenHint)
            if (status !in 200..299) {
                val errText = String(rawBytes.rawBuffer(), 0, rawBytes.size(), StandardCharsets.UTF_8)
                throw GatewayException(status, errorCode(errText, status))
            }
            val parsed =
                try {
                    decoder(rawBytes.rawBuffer(), rawBytes.size())
                } catch (_: JSONException) {
                    throw GatewayException(status, "invalid_response")
                } catch (_: FastJsonException) {
                    throw GatewayException(status, "invalid_response")
                }
            val setCookies =
                connection.headerFields.entries
                    .filter { (key, _) -> key != null && key.equals("Set-Cookie", ignoreCase = true) }
                    .flatMap { it.value.orEmpty() }
            Response(status, parsed, setCookies)
        } catch (failure: Throwable) {
            // Tear down only a connection that will not be reused. Calling
            // `disconnect()` after a completed read drops the socket instead of
            // returning it to the pool, so every poll paid a fresh TCP+TLS
            // handshake.
            connection.disconnect()
            if (cancellation?.isCancelled == true) throw CancellationException("request_cancelled")
            throw failure
        } finally {
            cancellation?.unbind()
        }
    }

    private fun readCappedText(stream: java.io.InputStream?, maxBytes: Int): String {
        if (stream == null) return ""
        return stream.use { input ->
            val out = java.io.ByteArrayOutputStream()
            val buf = ByteArray(16 * 1024)
            var total = 0
            while (true) {
                val n = input.read(buf)
                if (n < 0) break
                total += n
                if (total > maxBytes) {
                    throw GatewayException(413, "invalid_response")
                }
                out.write(buf, 0, n)
            }
            String(out.toByteArray(), StandardCharsets.UTF_8)
        }
    }

    private fun attachCredentials(
        connection: HttpURLConnection,
        uri: URI,
        normalized: AppConfig,
    ) {
        if (normalized.sessionCookie.isNotBlank()) {
            val secureCookie = normalized.sessionCookie.startsWith(SECURE_COOKIE)
            if (!secureCookie || uri.scheme?.equals("https", ignoreCase = true) == true) {
                connection.setRequestProperty("Cookie", normalized.sessionCookie)
            }
        }
        if (normalized.accessToken.isNotBlank()) {
            connection.setRequestProperty("Authorization", "Bearer ${normalized.accessToken}")
        }
        val host = uri.host?.lowercase()
        val loopback = AppConfig.isLoopbackUriHost(host)
        if (loopback && normalized.developmentUserId.isNotBlank()) {
            connection.setRequestProperty("x-user-id", normalized.developmentUserId)
        }
    }

    private fun errorCode(text: String, status: Int): String {
        // The Gateway answers `{"error": code}`; `code` is accepted too so a
        // proxy that rewrites the envelope still yields a usable reason. The
        // fallback parses the body, not a fresh object — reading an empty one
        // always returned "" and made this branch unreachable.
        val parsed = runCatching { JSONObject(text) }.getOrNull()
        val code =
            parsed?.optNullableString("error")
                ?: parsed?.optNullableString("code").orEmpty()
        if (code.isNotBlank()) return code
        return when (status) {
            401 -> "authentication_required"
            403 -> "forbidden"
            404 -> "not_found"
            413 -> "body_too_large"
            in 500..599 -> "gateway_unavailable"
            else -> "http_$status"
        }
    }

    private fun encode(value: String): String =
        URLEncoder.encode(value, "UTF-8")
            .replace("+", "%20")
            .replace("%7E", "~")

    companion object {
        private const val MAX_RESPONSE_BYTES = 16 * 1024 * 1024
        private const val MAX_ERROR_BYTES = 256 * 1024
        /**
         * Extracts the `name=value` pair from one `Set-Cookie` value.
         *
         * Both the local and the `__Host-` prefixed cookie name are accepted,
         * because the Gateway picks the name by whether it thinks the
         * connection is secure.
         */
        fun sessionCookiePair(setCookie: String?): String? {
            if (setCookie == null) return null
            val pair = setCookie.substringBefore(';').trim()
            val name = pair.substringBefore('=', "").trim()
            if (name != LOCAL_COOKIE && name != SECURE_COOKIE) return null
            val value = pair.substringAfter('=', "").trim()
            if (!value.matches(Regex("[A-Za-z0-9_-]{43}"))) return null
            return pair
        }

        const val LOCAL_COOKIE = "agent_pulse_session"
        const val SECURE_COOKIE = "__Host-agent_pulse_session"
    }
}
