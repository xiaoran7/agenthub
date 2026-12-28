package com.agentplatform.mobile.data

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

    @Test
    fun `describeGatewayError translates runner_version_too_old with required and current versions`() {
        val full =
            describeGatewayError(
                GatewayException(400, "runner_version_too_old: requires >= 2.9.0, current 2.8.80"),
            )
        assertEquals(
            "目标电脑客户端版本过低（当前 v2.8.80，插件要求 v2.9.0 及以上），请升级客户端后重试。",
            full,
        )

        val withVPrefix =
            describeGatewayError(
                GatewayException(400, "runner_version_too_old: requires >= v3.0.0-rc.1, current v2.9.1"),
            )
        assertEquals(
            "目标电脑客户端版本过低（当前 v2.9.1，插件要求 v3.0.0-rc.1 及以上），请升级客户端后重试。",
            withVPrefix,
        )

        val requiredOnly =
            describeGatewayError(
                GatewayException(400, "runner_version_too_old: requires >= 2.9.0"),
            )
        assertEquals(
            "目标电脑客户端版本过低（插件要求 v2.9.0 及以上），请升级客户端后重试。",
            requiredOnly,
        )

        val bare = describeGatewayError(GatewayException(400, "runner_version_too_old"))
        assertEquals("目标电脑客户端版本过低，请升级客户端后重试。", bare)
    }

    @Test
    fun `describeGatewayError translates A2 and A3 plugin error prefixes without leaking raw codes`() {
        val cases =
            listOf(
                "invalid_min_runner_version:not-a-semver" to "最低客户端版本格式无效",
                "invalid_runner_version:dev-build" to "客户端版本号",
                "plugin_probe_failed:demo: rpc timeout" to "健康检查未通过",
                "plugin_start_failed:demo: ENOENT" to "进程启动失败",
                "plugin_too_many_files:256" to "文件数量超出安全限制",
                "plugin_not_installed:demo" to "尚未在目标电脑上安装",
                "forbidden_private_plugin_host" to "本机或内网地址",
                "forbidden_private_plugin_ip" to "本机或内网地址",
                "remote_url_credentials_forbidden" to "用户名或密码凭据",
                "insecure_plugin_url_scheme:http" to "HTTPS",
                "unsupported_plugin_url_scheme:ftp" to "不支持的协议",
                "remote_url_missing_host" to "缺少有效的主机名",
                "unresolvable_plugin_host" to "无法解析",
                "forbidden_runtime_command:bash" to "运行命令被安全策略禁止",
                "forbidden_node_runtime_arg:--eval" to "受限的 Node 运行参数",
                "forbidden_plugin_env_key:NODE_OPTIONS" to "受限的环境变量",
                "missing_runtime_command" to "缺少有效的启动命令",
                "missing_node_entrypoint" to "缺少启动入口文件",
                "missing_plugin_entrypoint:adapter/entry.js" to "缺少启动入口文件",
                "invalid_node_entrypoint:index.py" to "Node 入口文件配置无效",
                "unsafe_plugin_entrypoint_symlink:index.js" to "入口文件路径不安全",
                "unsafe_plugin_entrypoint_escape:../escape.js" to "入口文件路径不安全",
                "unsafe_plugin_file_path:/etc/passwd" to "不安全的文件路径",
                "unsafe_plugin_file_segment:../secret.js" to "不安全的文件路径",
                "untrusted_remote_registry_origin:https://evil.test" to "来源地址不受信任",
                "untrusted_plugin_child_url:https://evil.test/a.js" to "来源地址不受信任",
                "forbidden_local_child_url:file:///tmp/a.js" to "来源地址不受信任",
                "local_source_forbidden_for_remote_policy" to "不允许通过远程安装本地路径插件",
                "untrusted_local_source_url:/tmp/plugin" to "受信任的插件仓库",
                "file_sha256_mismatch:index.js" to "摘要不匹配",
                "plugin_sha256_mismatch:entry.js" to "摘要不匹配",
                "checksum_mismatch:index.js" to "摘要不匹配",
                "plugin_digest_invalid:index.js" to "摘要不匹配",
                "download_exceeded_limit:10485760" to "体积超出安全限制",
                "plugin_total_size_exceeded:20971520" to "体积超出安全限制",
                "local_file_too_large:bundle.js" to "体积超出安全限制",
                "download_http_status:404" to "下载插件文件失败",
                "download_failed:connection reset" to "下载插件文件失败",
                "download_read_failed:eof" to "下载插件文件失败",
                "download_too_many_redirects" to "下载插件文件失败",
                "download_redirect_missing_location" to "下载插件文件失败",
                "invalid_registry_json:syntax error" to "目录清单格式无效",
                "invalid_registry_url:bad" to "目录清单格式无效",
                "invalid_source_url:bad" to "目录清单格式无效",
                "invalid_child_url:bad" to "目录清单格式无效",
                "invalid_remote_url:bad" to "目录清单格式无效",
                "missing_plugin_manifest" to "缺少有效清单或必需文件",
                "invalid_plugin_manifest:missing id" to "缺少有效清单或必需文件",
                "plugin_registry_missing_files:index.js" to "缺少有效清单或必需文件",
                "plugin_not_found:demo" to "未在目标电脑或目录中找到该插件",
                "unknown_plugin:demo" to "未在目标电脑或目录中找到该插件",
                "backup_existing_plugin:ebusy" to "插件目录失败",
                "activate_plugin_dir:eacces" to "插件目录失败",
                "remove_plugin_dir:ebusy" to "插件目录失败",
                "unsupported_plugin_action:repair" to "暂不支持此插件操作",
            )
        for ((rawCode, expectedSubstring) in cases) {
            val msg = describeGatewayError(GatewayException(400, rawCode))
            assertTrue("Expected '$expectedSubstring' for '$rawCode', got: $msg", msg.contains(expectedSubstring))
            assertFalse("Expected no raw prefix leak for '$rawCode', got: $msg", msg.contains(rawCode.substringBefore(':')))
            assertFalse("Expected non-fallback copy for '$rawCode', got: $msg", msg.contains("Gateway 返回错误"))
        }
    }

    @Test
    fun `describeGatewayError prioritizes rollback errors over primary error prefixes`() {
        val rollbackCases =
            listOf(
                "plugin_probe_failed:demo: timeout; rollback_restore_backup: permission denied",
                "plugin_probe_failed:demo: exit 1; rollback_move_failed_dir: resource busy",
                "save_state_failed: io error; rollback_restore_backup: eacces",
                "rollback_move_failed_dir: sharing violation",
                "rollback_restore_backup: backup missing",
            )
        for (rawCode in rollbackCases) {
            val msg = describeGatewayError(GatewayException(400, rawCode))
            assertTrue("Expected rollback copy for '$rawCode', got: $msg", msg.contains("自动回滚"))
            assertFalse("Expected no raw rollback code leak for '$rawCode', got: $msg", msg.contains("rollback_"))
        }
    }

    @Test
    fun `describeGatewayError preserves exact Gateway mappings and falls back for unknown non-plugin errors`() {
        assertEquals(null, translatePluginActionError("usage_digest_unavailable"))
        assertEquals(null, translatePluginActionError("download_failed_other:checksum"))
        assertEquals(
            "当前账号没有执行该操作的权限。",
            describeGatewayError(GatewayException(403, "plugin_permission_denied")),
        )
        assertEquals(
            "当前电脑正在执行另一项插件操作，请稍后重试。",
            describeGatewayError(GatewayException(503, "plugin_busy")),
        )
        assertEquals(
            "插件操作请求冲突，请刷新后重试。",
            describeGatewayError(GatewayException(409, "plugin_request_conflict")),
        )
        assertEquals(
            "电脑 Runner 离线，恢复连线后可继续。",
            describeGatewayError(GatewayException(503, "runner_offline")),
        )
        assertEquals(
            "本机 Runner 上未找到该智能体插件。",
            describeGatewayError(GatewayException(400, "plugin_not_found")),
        )
        assertEquals(
            "插件文件校验失败，已中止安装。",
            describeGatewayError(GatewayException(400, "plugin_sha256_mismatch")),
        )

        assertNull(translatePluginActionError(""))
        assertNull(translatePluginActionError("   "))
        assertNull(translatePluginActionError("custom_unknown_error:42"))
        assertEquals(
            "Gateway 返回错误（400 custom_unknown_error:42）。",
            describeGatewayError(GatewayException(400, "custom_unknown_error:42")),
        )
        assertEquals(
            "Gateway 暂时不可用，请稍后重试。",
            describeGatewayError(GatewayException(502, "custom_unknown_error")),
        )
    }
}
