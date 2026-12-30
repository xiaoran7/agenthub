package com.agentplatform.mobile.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.RadioButton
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
) {
    val visibleHosts =
        remember(controller.state.snapshot.hosts) {
            selectablePluginHosts(controller.state.snapshot.hosts)
        }
    var selectedRunnerId by rememberSaveable { mutableStateOf<String?>(null) }
    val selectedHost =
        remember(visibleHosts, selectedRunnerId) {
            resolveSelectedPluginHost(visibleHosts, selectedRunnerId)
        }
    val activeRunnerId = selectedHost?.runnerId
    val snapshot = controller.state.pluginRunners.firstOrNull { it.runnerId == activeRunnerId }
    val gate = evaluatePluginHostGate(selectedHost, snapshot)
    val isSelectedHostOnline = selectedHost?.online == true
    val actions = rememberWorkstationPluginActions(controller, activeRunnerId)
    val plugins =
        remember(activeRunnerId, controller.state.pluginRunners, selectedHost) {
            resolveRunnerPlugins(activeRunnerId, controller.state.pluginRunners, selectedHost)
        }
    val isLoadingPlugins = selectedHost != null && plugins.isEmpty() && controller.state.plugins == null
    val pendingAction = actions.pendingAction

    LaunchedEffect(controller) {
        controller.loadPlugins(force = false)
    }

    LaunchedEffect(activeRunnerId, isSelectedHostOnline, gate.canMutatePlugins) {
        actions.syncRunner(activeRunnerId, isSelectedHostOnline)
        if (!gate.canMutatePlugins) {
            actions.dismissInstall()
            actions.dismissUninstall()
        }
    }

    LazyColumn(
        modifier = Modifier.fillMaxSize(),
        contentPadding = PaddingValues(start = 20.dp, end = 20.dp, top = 8.dp, bottom = 28.dp),
        verticalArrangement = Arrangement.spacedBy(OrcaSpace.md),
    ) {
        if (visibleHosts.isNotEmpty()) {
            item(key = "host_picker") {
                OrcaSectionHeader("目标电脑")
                OrcaListGroup(modifier = Modifier.selectableGroup()) {
                    visibleHosts.forEachIndexed { idx, host ->
                        if (idx > 0) OrcaRowDivider()
                        val selected = host.runnerId == activeRunnerId
                        OrcaRow(
                            title = deviceLabel(host.runnerId, host.hello?.deviceName),
                            meta = host.runnerId.takeLast(8),
                            statusColor = if (host.online) OrcaColors.accentGreen else OrcaColors.textMuted,
                            statusText = if (host.online) "在线" else "离线",
                            trailing = {
                                RadioButton(
                                    selected = selected,
                                    onClick = null,
                                )
                            },
                            onClick = { selectedRunnerId = host.runnerId },
                        )
                    }
                }
            }
        }

        if (selectedHost != null) {
            item(key = "refresh_action") {
                OrcaListGroup {
                    OrcaRow(
                        title =
                            when {
                                pendingAction == "refresh_catalog" -> "正在刷新插件目录…"
                                !isSelectedHostOnline -> "刷新插件目录（当前电脑离线）"
                                else -> "刷新插件目录"
                            },
                        titleColor =
                            if (isSelectedHostOnline) OrcaColors.accentBlue
                            else MaterialTheme.colorScheme.onSurfaceVariant,
                        leading = {
                            OrcaRefreshIcon(
                                if (isSelectedHostOnline) OrcaColors.accentBlue
                                else MaterialTheme.colorScheme.onSurfaceVariant,
                                18.dp,
                            )
                        },
                        enabled = pendingAction == null && gate.canRefreshCatalog,
                        onClick = {
                            actions.run(
                                action = "refresh_catalog",
                                runnerId = activeRunnerId,
                                runnerOnline = isSelectedHostOnline,
                            )
                        },
                    )
                }
            }
        }

        gate.readOnlyNotice?.let { notice ->
            item(key = "plugin_readonly") { OrcaInlineError(notice) }
        }
        actions.error?.let { err ->
            item(key = "plugin_err") { OrcaInlineError(err) }
        }

        item(key = "plugin_list") {
            OrcaSectionHeader(
                if (selectedHost != null) "已发现插件 (${plugins.size})" else "已发现插件",
            )
            OrcaListGroup {
                when {
                    selectedHost == null ->
                        OrcaRow(
                            title = "暂无已配对电脑",
                            subtitle = "配对并连接电脑端 Runner 后将自动同步可用插件",
                        )
                    isLoadingPlugins -> OrcaRow(title = "正在读取插件清单…")
                    plugins.isEmpty() ->
                        OrcaRow(
                            title = "暂无扩展插件",
                            subtitle =
                                if (isSelectedHostOnline) "刷新目录后可在这台电脑上直接安装与启停插件"
                                else "这台电脑当前离线且暂无已同步的扩展插件",
                        )
                    else -> plugins.forEachIndexed { idx, plugin ->
                        if (idx > 0) OrcaRowDivider()
                        val updating = pendingAction == plugin.id
                        val rowGate = evaluatePluginRowGate(gate, plugin)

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
                                ) {
                                    actions.requestInstall(plugin, activeRunnerId, gate.canMutatePlugins)
                                }
                            } else {
                                OrcaTextAction(
                                    label = if (updating) "处理中…" else if (plugin.enabled) "停用" else "启用",
                                    enabled = pendingAction == null && rowGate.canToggle,
                                ) {
                                    actions.run(
                                        action = "toggle",
                                        runnerId = activeRunnerId,
                                        plugin = plugin,
                                        enabled = !plugin.enabled,
                                        runnerOnline = isSelectedHostOnline,
                                    )
                                }
                                OrcaTextAction(
                                    label = "卸载",
                                    enabled = pendingAction == null && rowGate.canUninstall,
                                    color = MaterialTheme.colorScheme.error,
                                ) {
                                    actions.requestUninstall(plugin, activeRunnerId, isSelectedHostOnline)
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    actions.pendingInstall?.let { target ->
        InstallPluginConfirmSheet(
            pluginLabel = target.plugin.label,
            onConfirm = { actions.confirmInstall(runnerOnline = gate.canMutatePlugins && target.runnerId == activeRunnerId) },
            onDismiss = { actions.dismissInstall() },
        )
    }

    actions.pendingUninstall?.let { target ->
        UninstallPluginConfirmSheet(
            pluginLabel = target.plugin.label,
            onConfirm = { actions.confirmUninstall(runnerOnline = gate.canMutatePlugins && target.runnerId == activeRunnerId) },
            onDismiss = { actions.dismissUninstall() },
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
