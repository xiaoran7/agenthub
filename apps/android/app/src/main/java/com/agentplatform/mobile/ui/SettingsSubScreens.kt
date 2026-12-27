package com.agentplatform.mobile.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import com.agentplatform.mobile.AppController
import com.agentplatform.mobile.BuildConfig
import com.agentplatform.mobile.data.AgentPlugin
import com.agentplatform.mobile.data.AppConfig
import com.agentplatform.mobile.data.AppearancePreferences
import com.agentplatform.mobile.notify.NotificationSettings

internal fun credentialLabel(config: AppConfig): String =
    when {
        config.sessionCookie.isNotBlank() -> "账号会话"
        config.accessToken.isNotBlank() -> "访问令牌"
        config.developmentUserId.isNotBlank() -> "本机开发身份"
        else -> "未配置"
    }

@Composable
internal fun SettingsGatewaySubScreen(
    controller: AppController,
    config: AppConfig?,
    onOpenConnectionStatus: () -> Unit,
) {
    var draft by rememberSaveable(config?.gatewayBase) { mutableStateOf(config?.gatewayBase.orEmpty()) }
    var fallbackDraft by rememberSaveable(config?.fallbackGatewayBase) {
        mutableStateOf(config?.fallbackGatewayBase.orEmpty())
    }
    var saveError by rememberSaveable { mutableStateOf<String?>(null) }
    var savedNotice by rememberSaveable { mutableStateOf<String?>(null) }

    LazyColumn(
        modifier = Modifier.fillMaxSize(),
        contentPadding = PaddingValues(start = 20.dp, end = 20.dp, top = 8.dp, bottom = 28.dp),
        verticalArrangement = Arrangement.spacedBy(OrcaSpace.md),
    ) {
        item(key = "diag_action") {
            OrcaSectionHeader("状态与诊断")
            OrcaListGroup {
                OrcaRow(
                    title = "检查网关与连接状态",
                    subtitle = config?.gatewayBase ?: "未配置服务端地址",
                    meta = config?.let { "鉴权方式 · ${credentialLabel(it)}" },
                    titleColor = OrcaColors.accentBlue,
                    leading = { OrcaRefreshIcon(OrcaColors.accentBlue, 20.dp) },
                    onClick = onOpenConnectionStatus,
                )
            }
        }

        item(key = "gateway_form") {
            OrcaSectionHeader("服务端地址", helpText = "优先走局域网或 Tailnet 直连，主地址不可达时自动切换至 HTTPS 备用地址；切换主地址后需重新登录。")
            OrcaListGroup {
                Column(
                    modifier = Modifier.fillMaxWidth().padding(OrcaSpace.rowH),
                    verticalArrangement = Arrangement.spacedBy(OrcaSpace.sm),
                ) {
                    GatewayField(
                        value = draft,
                        onValueChange = {
                            draft = it
                            savedNotice = null
                        },
                        label = "主地址",
                        placeholder = "https://gateway.example.com",
                    )
                    GatewayField(
                        value = fallbackDraft,
                        onValueChange = {
                            fallbackDraft = it
                            savedNotice = null
                        },
                        label = "备用地址",
                        placeholder = "可选，主地址不可达时自动切换",
                    )
                    val asyncError = controller.state.error
                    val effectiveError = saveError ?: asyncError
                    effectiveError?.let { OrcaInlineError(it) }
                    if (controller.state.authenticating) {
                        Text(
                            text = "正在验证 Gateway 连接…",
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    } else if (effectiveError == null && savedNotice != null) {
                        Text(
                            text = savedNotice!!,
                            style = MaterialTheme.typography.bodySmall,
                            color = OrcaColors.accentGreen,
                        )
                    }
                    Row(horizontalArrangement = Arrangement.spacedBy(OrcaSpace.sm)) {
                        OrcaSecondaryButton("重置", Modifier.weight(1f)) {
                            draft = config?.gatewayBase.orEmpty()
                            fallbackDraft = config?.fallbackGatewayBase.orEmpty()
                            saveError = null
                            savedNotice = null
                        }
                        OrcaPrimaryButton("保存", Modifier.weight(1f), enabled = draft.isNotBlank()) {
                            val next =
                                (config ?: AppConfig(gatewayBase = draft)).copy(
                                    gatewayBase = draft,
                                    fallbackGatewayBase = fallbackDraft,
                                )
                            saveError = controller.saveConfig(next)
                            if (saveError == null) {
                                savedNotice = "服务端地址已保存。"
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
internal fun SettingsAppearanceSubScreen(
    preferences: AppearancePreferences,
    identity: String,
    onOpenAvatar: () -> Unit,
    onOpenThemePicker: () -> Unit,
    onOpenWallpaper: () -> Unit,
    onOpenAppIcon: () -> Unit,
    onUpdatePrefs: ((AppearancePreferences) -> AppearancePreferences) -> Unit,
) {
    LazyColumn(
        modifier = Modifier.fillMaxSize(),
        contentPadding = PaddingValues(start = 20.dp, end = 20.dp, top = 4.dp, bottom = 28.dp),
    ) {
        item(key = "appearance_group") {
            SettingsAppearanceGroup(
                preferences = preferences,
                onOpenThemePicker = onOpenThemePicker,
                onOpenWallpaper = onOpenWallpaper,
                onOpenAppIcon = onOpenAppIcon,
                onUpdatePrefs = onUpdatePrefs,
                themeSwatch = { AppearanceSwatch(it) },
                identity = identity,
                onOpenAvatar = onOpenAvatar,
            )
        }
    }
}

@Composable
internal fun SettingsChatDisplaySubScreen(
    preferences: AppearancePreferences,
    onUpdatePrefs: ((AppearancePreferences) -> AppearancePreferences) -> Unit,
) {
    LazyColumn(
        modifier = Modifier.fillMaxSize(),
        contentPadding = PaddingValues(start = 20.dp, end = 20.dp, top = 4.dp, bottom = 28.dp),
    ) {
        item(key = "chat_display_group") {
            SettingsChatDisplayGroup(
                preferences = preferences,
                onUpdatePrefs = onUpdatePrefs,
            )
        }
    }
}

@Composable
internal fun SettingsNotificationsSubScreen(
    settings: NotificationSettings,
    onUpdate: ((NotificationSettings) -> NotificationSettings) -> Unit,
) {
    NotificationSettingsBody(
        settings = settings,
        onUpdate = onUpdate,
        showTitle = false,
        modifier = Modifier.fillMaxSize(),
    )
}

@Composable
internal fun SettingsPluginsSubScreen(
    controller: AppController,
    actions: SettingsPluginActions,
) {
    val plugins = controller.state.plugins
    val hosts = controller.state.snapshot.hosts
    val pluginRunners = controller.state.pluginRunners
    val hostGate = remember(hosts, pluginRunners) { resolveSettingsPluginHostGate(hosts, pluginRunners) }
    val pendingAction = actions.pendingAction
    var pendingUninstall by remember { mutableStateOf<Pair<AgentPlugin, String?>?>(null) }

    LaunchedEffect(controller) {
        controller.loadPlugins(force = false)
    }

    val onlineRunnerIds =
        remember(hosts) {
            hosts.filter { it.online && !it.revoked }.map { it.runnerId }.toSet()
        }
    var prevOnlineRunnerIds by remember { mutableStateOf(onlineRunnerIds) }
    LaunchedEffect(onlineRunnerIds) {
        val reconnected = onlineRunnerIds.any { it !in prevOnlineRunnerIds }
        prevOnlineRunnerIds = onlineRunnerIds
        if (reconnected) {
            actions.clearError()
            controller.loadPlugins(force = true)
        }
    }

    LaunchedEffect(pendingUninstall, hosts, pluginRunners) {
        val pending = pendingUninstall ?: return@LaunchedEffect
        val targetHost = resolvePluginTargetHost(pending.first, pending.second, hosts, pluginRunners)
        val targetSnapshot = targetHost?.let { h -> pluginRunners.firstOrNull { it.runnerId == h.runnerId } }
        if (!evaluatePluginHostGate(targetHost, targetSnapshot).canMutatePlugins) {
            pendingUninstall = null
        }
    }

    LazyColumn(
        modifier = Modifier.fillMaxSize(),
        contentPadding = PaddingValues(start = 20.dp, end = 20.dp, top = 8.dp, bottom = 28.dp),
        verticalArrangement = Arrangement.spacedBy(OrcaSpace.md),
    ) {
        item(key = "refresh_action") {
            val refreshEnabled = pendingAction == null && hostGate.canRefreshCatalog && hostGate.targetRunnerId != null
            val refreshColor =
                if (hostGate.canRefreshCatalog) OrcaColors.accentBlue
                else MaterialTheme.colorScheme.onSurfaceVariant
            OrcaListGroup {
                OrcaRow(
                    title = if (pendingAction == "refresh_catalog") "正在刷新插件目录…" else "刷新插件目录",
                    titleColor = refreshColor,
                    leading = { OrcaRefreshIcon(refreshColor, 18.dp) },
                    enabled = refreshEnabled,
                    onClick = { hostGate.targetRunnerId?.let { actions.run("refresh_catalog", it) } },
                )
            }
        }

        hostGate.readOnlyNotice?.let { notice ->
            item(key = "plugin_readonly_notice") {
                OrcaCard {
                    Text(
                        text = notice,
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        modifier = Modifier.fillMaxWidth().padding(horizontal = OrcaSpace.rowH, vertical = OrcaSpace.md),
                    )
                }
            }
        }

        actions.error?.let { err ->
            item(key = "plugin_err") { OrcaInlineError(err) }
        }

        item(key = "plugin_list") {
            OrcaSectionHeader("已发现插件")
            OrcaListGroup {
                when {
                    plugins == null -> OrcaRow(title = "正在读取插件清单…")
                    plugins.isEmpty() -> OrcaRow(title = "暂无扩展插件", subtitle = "连接电脑端 Runner 后将自动同步可用插件")
                    else -> plugins.forEachIndexed { idx, plugin ->
                        if (idx > 0) OrcaRowDivider()
                        val targetHost = resolvePluginTargetHost(plugin, hostGate.targetRunnerId, hosts, pluginRunners)
                        val targetSnapshot = targetHost?.let { h -> pluginRunners.firstOrNull { it.runnerId == h.runnerId } }
                        val rowGate = evaluatePluginRowGate(evaluatePluginHostGate(targetHost, targetSnapshot), plugin)
                        val runnerId = rowGate.targetRunnerId
                        val updating = pendingAction == plugin.id

                        OrcaRow(
                            title = plugin.label,
                            subtitle = plugin.description,
                            meta = plugin.error?.takeIf { it.isNotBlank() } ?: "v${plugin.installedVersion ?: plugin.version}",
                            statusColor = when {
                                !plugin.installed || !plugin.enabled -> OrcaColors.textMuted
                                plugin.runtimeStatus == "downloading" -> OrcaColors.accentBlue
                                plugin.runtimeStatus == "error" || !plugin.available || !plugin.error.isNullOrBlank() ->
                                    OrcaColors.accentAmber
                                else -> OrcaColors.accentGreen
                            },
                            statusText = when {
                                !plugin.installed -> "未安装"
                                !plugin.enabled -> "已停用"
                                plugin.runtimeStatus == "downloading" -> "正在下载"
                                plugin.runtimeStatus == "error" || !plugin.error.isNullOrBlank() -> "异常"
                                !plugin.available -> "缺少底层 CLI"
                                else -> "已启用"
                            },
                        )

                        Row(
                            modifier = Modifier.fillMaxWidth().padding(horizontal = OrcaSpace.rowH, vertical = 4.dp),
                            horizontalArrangement = Arrangement.spacedBy(OrcaSpace.xs, Alignment.End),
                        ) {
                            if (!plugin.installed) {
                                OrcaTextAction(
                                    label = if (updating) "处理中…" else "安装",
                                    enabled = pendingAction == null && rowGate.canInstall,
                                ) { actions.run("install", runnerId, plugin) }
                            } else {
                                OrcaTextAction(
                                    label = if (updating) "处理中…" else if (plugin.enabled) "停用" else "启用",
                                    enabled = pendingAction == null && rowGate.canToggle,
                                ) { actions.run("toggle", runnerId, plugin, !plugin.enabled) }
                                OrcaTextAction(
                                    label = "卸载",
                                    enabled = pendingAction == null && rowGate.canUninstall,
                                    color = MaterialTheme.colorScheme.error,
                                ) { pendingUninstall = plugin to runnerId }
                            }
                        }
                    }
                }
            }
        }
    }

    pendingUninstall?.let { (plugin, runnerId) ->
        UninstallPluginConfirmSheet(
            pluginLabel = plugin.label,
            onConfirm = {
                pendingUninstall = null
                actions.run("uninstall", runnerId, plugin)
            },
            onDismiss = { pendingUninstall = null },
        )
    }
}

@Composable
internal fun SettingsPrivacySubScreen() {
    LazyColumn(
        modifier = Modifier.fillMaxSize(),
        contentPadding = PaddingValues(start = 20.dp, end = 20.dp, top = 8.dp, bottom = 28.dp),
        verticalArrangement = Arrangement.spacedBy(OrcaSpace.md),
    ) {
        item(key = "storage") {
            OrcaSectionHeader("本机存储与安全")
            OrcaListGroup {
                Column(
                    modifier = Modifier.fillMaxWidth().padding(OrcaSpace.rowH),
                    verticalArrangement = Arrangement.spacedBy(OrcaSpace.md),
                ) {
                    SettingsInfo("凭据加密存放", "Android Keystore 加密保存账号会话与访问令牌。")
                    SettingsInfo("会话保存在内存", "打开会话时读取内容，退出会话后释放本机副本。")
                    SettingsInfo("任务在电脑上执行", "手机下发指令与审批，电脑执行命令并访问项目文件。")
                }
            }
        }
        item(key = "about") {
            OrcaSectionHeader("关于应用")
            OrcaListGroup {
                OrcaRow(
                    title = "客户端版本",
                    trailing = {
                        Text(
                            text = "v${BuildConfig.VERSION_NAME} · ${BuildConfig.VERSION_CODE}",
                            style = MaterialTheme.typography.bodyMedium,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    },
                )
            }
        }
    }
}

@Composable
private fun SettingsInfo(title: String, body: String) {
    Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
        Text(title, style = MaterialTheme.typography.titleSmall)
        Text(body, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
}
