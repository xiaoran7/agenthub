package com.agentplatform.mobile.data

import com.agentplatform.mobile.mergeToggledPluginList
import com.agentplatform.mobile.syncToggledPluginRunners
import java.net.InetAddress
import java.net.ServerSocket
import java.nio.charset.StandardCharsets
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class PluginActionReceiptsAndErrorsTest {

    private fun samplePlugin(
        id: String = "acp-demo",
        enabled: Boolean = true,
        installed: Boolean = true,
    ) =
        AgentPlugin(
            id = id,
            name = "Demo",
            version = "1.0.0",
            description = "Demo plugin",
            category = "agent",
            enabled = enabled,
            installed = installed,
            available = true,
            runtimeStatus = if (enabled) "ready" else "disabled",
            error = null,
        )

    private fun withMockGateway(responseJson: String, block: (AgentGateway) -> Unit) {
        ServerSocket(0, 1, InetAddress.getByName("127.0.0.1")).use { server ->
            val port = server.localPort
            val worker =
                Thread {
                    server.accept().use { sock ->
                        val reader = sock.getInputStream().bufferedReader()
                        var contentLength = 0
                        while (true) {
                            val line = reader.readLine() ?: break
                            if (line.isEmpty()) break
                            if (line.startsWith("Content-Length:", ignoreCase = true)) {
                                contentLength = line.substringAfter(':').trim().toIntOrNull() ?: 0
                            }
                        }
                        if (contentLength > 0) {
                            val buf = CharArray(contentLength)
                            reader.read(buf, 0, contentLength)
                        }
                        val bodyBytes = responseJson.toByteArray(StandardCharsets.UTF_8)
                        val response =
                            "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: ${bodyBytes.size}\r\nConnection: close\r\n\r\n"
                                .toByteArray(StandardCharsets.UTF_8) + bodyBytes
                        sock.getOutputStream().use { out ->
                            out.write(response)
                            out.flush()
                        }
                    }
                }
            worker.isDaemon = true
            worker.start()
            val gw =
                AgentGateway(
                    AppConfig(
                        gatewayBase = "http://127.0.0.1:$port",
                        accessToken = "tok",
                    ),
                )
            block(gw)
            worker.join(3_000)
        }
    }

    @Test
    fun `parsePluginActionReceipt requires ok true and explicit plugins array`() {
        val valid =
            parsePluginActionReceipt(
                JSONObject(
                    """{"ok":true,"plugins":[{"id":"acp-demo","name":"Demo","version":"1.0.0","description":"","category":"agent","enabled":true,"installed":true}]}""",
                ),
            )
        assertEquals(1, valid.size)
        assertEquals("acp-demo", valid.first().id)

        assertEquals(emptyList<AgentPlugin>(), parsePluginActionReceipt(JSONObject("""{"ok":true,"plugins":[]}""")))

        val failedWithCode =
            assertThrows(GatewayException::class.java) {
                parsePluginActionReceipt(
                    JSONObject("""{"ok":false,"error":"plugin_sha256_mismatch","plugins":[]}"""),
                )
            }
        assertEquals(400, failedWithCode.status)
        assertEquals("plugin_sha256_mismatch", failedWithCode.code)

        val failedNoCode =
            assertThrows(GatewayException::class.java) {
                parsePluginActionReceipt(JSONObject("""{"ok":false,"plugins":[]}"""))
            }
        assertEquals(400, failedNoCode.status)
        assertEquals("invalid_response", failedNoCode.code)

        val missingOk =
            assertThrows(GatewayException::class.java) {
                parsePluginActionReceipt(JSONObject("""{"plugins":[]}"""))
            }
        assertEquals("invalid_response", missingOk.code)

        val missingPlugins =
            assertThrows(GatewayException::class.java) {
                parsePluginActionReceipt(JSONObject("""{"ok":true}"""))
            }
        assertEquals("invalid_response", missingPlugins.code)

        val nonArrayPlugins =
            assertThrows(GatewayException::class.java) {
                parsePluginActionReceipt(JSONObject("""{"ok":true,"plugins":{}}"""))
            }
        assertEquals("invalid_response", nonArrayPlugins.code)
    }

    @Test
    fun `parseTogglePluginReceipt rejects ok false and missing target plugin`() {
        val fromPluginObj =
            parseTogglePluginReceipt(
                JSONObject("""{"plugin":{"id":"acp-demo","name":"Demo","version":"1.0.0","enabled":false}}"""),
                "acp-demo",
            )
        assertEquals("acp-demo", fromPluginObj.id)
        assertFalse(fromPluginObj.enabled)

        val fromPluginsList =
            parseTogglePluginReceipt(
                JSONObject("""{"plugins":[{"id":"acp-demo","name":"Demo","version":"1.0.0","enabled":true}]}"""),
                "acp-demo",
            )
        assertEquals("acp-demo", fromPluginsList.id)
        assertTrue(fromPluginsList.enabled)

        val okFalse =
            assertThrows(GatewayException::class.java) {
                parseTogglePluginReceipt(
                    JSONObject("""{"ok":false,"error":"plugin_not_found"}"""),
                    "acp-demo",
                )
            }
        assertEquals(400, okFalse.status)
        assertEquals("plugin_not_found", okFalse.code)

        val okFalseDefault =
            assertThrows(GatewayException::class.java) {
                parseTogglePluginReceipt(JSONObject("""{"ok":false}"""), "acp-demo")
            }
        assertEquals("plugin_toggle_failed", okFalseDefault.code)

        val missingTarget =
            assertThrows(GatewayException::class.java) {
                parseTogglePluginReceipt(
                    JSONObject("""{"plugins":[{"id":"other","name":"Other","version":"1.0.0","enabled":true}]}"""),
                    "acp-demo",
                )
            }
        assertEquals("invalid_response", missingTarget.code)

        val mismatchedDirect =
            assertThrows(GatewayException::class.java) {
                parseTogglePluginReceipt(
                    JSONObject("""{"plugin":{"id":"other","name":"Other","version":"1.0.0","enabled":true}}"""),
                    "acp-demo",
                )
            }
        assertEquals("invalid_response", mismatchedDirect.code)
    }

    @Test
    fun `AgentGateway performPluginAction and togglePlugin throw GatewayException on invalid receipts`() {
        withMockGateway("""{"ok":true}""") { gw ->
            val err =
                assertThrows(GatewayException::class.java) {
                    gw.performPluginAction("runner-1", "install", pluginId = "acp-demo")
                }
            assertEquals("invalid_response", err.code)
        }
        withMockGateway("""{"ok":false,"error":"plugin_busy"}""") { gw ->
            val err =
                assertThrows(GatewayException::class.java) {
                    gw.performPluginAction("runner-1", "refresh_catalog")
                }
            assertEquals("plugin_busy", err.code)
        }
        withMockGateway("""{"plugins":[]}""") { gw ->
            val err =
                assertThrows(GatewayException::class.java) {
                    gw.togglePlugin("acp-demo", true)
                }
            assertEquals("invalid_response", err.code)
        }
    }

    @Test
    fun `mergeToggledPluginList and syncToggledPluginRunners commit verified plugin without fabricating`() {
        val initial = listOf(samplePlugin("acp-demo", enabled = true), samplePlugin("other", enabled = false))
        val verified = samplePlugin("acp-demo", enabled = false).copy(version = "1.2.0")

        val merged = mergeToggledPluginList(initial, verified)
        assertEquals(2, merged.size)
        assertEquals("1.2.0", merged[0].version)
        assertFalse(merged[0].enabled)
        assertEquals("other", merged[1].id)

        val appended = mergeToggledPluginList(listOf(samplePlugin("other", enabled = false)), verified)
        assertEquals(2, appended.size)
        assertEquals("acp-demo", appended[1].id)

        val runners =
            listOf(
                RunnerPluginSnapshot("r1", "PC-1", true, null, null, initial),
                RunnerPluginSnapshot("r2", "PC-2", true, null, null, listOf(samplePlugin("other", enabled = true))),
            )
        val synced = syncToggledPluginRunners(runners, verified)
        assertFalse(synced[0].plugins[0].enabled)
        assertEquals("1.2.0", synced[0].plugins[0].version)
        assertTrue(synced[1].plugins[0].enabled)
    }

    @Test
    fun `all seven missing gateway plugin error codes have localized Chinese messages and retryability flags`() {
        val codes =
            listOf(
                "plugin_busy",
                "plugin_request_conflict",
                "plugin_toggle_failed",
                "invalid_plugin_action",
                "invalid_plugin_id",
                "invalid_plugin_registry_url",
                "remote_source_url_unsupported",
            )
        for (code in codes) {
            val msg = describeGatewayError(GatewayException(400, code))
            assertFalse("Expected localized copy for $code, got: $msg", msg.contains(code))
            assertFalse("Expected non-fallback copy for $code, got: $msg", msg.contains("Gateway 返回错误"))
        }

        assertFalse(isRetryableGatewayFailure(GatewayException(503, "plugin_busy")))
        assertFalse(isRetryableGatewayFailure(GatewayException(502, "plugin_request_conflict")))
        assertTrue(isRetryableGatewayFailure(GatewayException(503, "gateway_unavailable")))
    }

    @Test
    fun `optional plugins_v2 parses consistently in SessionWireFastParser and HostDevice parse`() {
        val cases =
            listOf(
                """{"runner_id":"r-omitted","online":true,"revoked":false}""" to null,
                """{"runner_id":"r-null","online":true,"revoked":false,"plugins_v2":null}""" to null,
                """{"runner_id":"r-true","online":true,"revoked":false,"plugins_v2":true}""" to true,
                """{"runner_id":"r-false","online":true,"revoked":false,"plugins_v2":false}""" to false,
                """{"runner_id":"r-bad","online":true,"revoked":false,"plugins_v2":"true"}""" to null,
            )
        for ((raw, expected) in cases) {
            val fast = SessionWireFastParser.parseHostDeviceBytes(raw.toByteArray(StandardCharsets.UTF_8))
            val dom = HostDevice.parse(JSONObject(raw))
            assertEquals("fast mismatch for $raw", expected, fast?.pluginsV2)
            assertEquals("dom mismatch for $raw", expected, dom?.pluginsV2)
        }

        val snapshotRaw =
            """{"cursor":5,"runners":[{"runner_id":"r1","online":true,"revoked":false,"plugins_v2":false},{"runner_id":"r2","online":true,"revoked":false}],"sessions":[]}"""
        val snap = SessionWireFastParser.parseSnapshotBytes(snapshotRaw.toByteArray(StandardCharsets.UTF_8))
        assertEquals(false, snap.host("r1")?.pluginsV2)
        assertNull(snap.host("r2")?.pluginsV2)
    }
}
