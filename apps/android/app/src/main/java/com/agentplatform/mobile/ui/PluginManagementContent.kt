package com.agentplatform.mobile.ui

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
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
import com.agentplatform.mobile.data.AgentPlugin
import com.agentplatform.mobile.data.HostDevice
import com.agentplatform.mobile.data.RunnerPluginSnapshot
import java.net.URI

/**
 * Shared plugin management content reused by both Settings and Host Detail.
 * Renders catalog refresh, custom registry URL settings, search & category filters,
 * Installed / Available Catalog sections, and inline per-plugin or global feedback.
 */
@Composable
internal fun PluginManagementContent(
    host: HostDevice?,
    snapshot: RunnerPluginSnapshot?,
    plugins: List<AgentPlugin>,
    gate: PluginHostGateState,
    actions: SettingsPluginActions,
    isLoadingPlugins: Boolean = false,
    modifier: Modifier = Modifier,
) {
    val activeRunnerId = host?.runnerId
    val isHostOnline = host?.online == true
    val pendingAction = actions.pendingAction

    var searchQuery by rememberSaveable(activeRunnerId) { mutableStateOf("") }
    var categoryFilter by rememberSaveable(activeRunnerId) { mutableStateOf(PluginCategoryFilter.ALL) }
    var registryExpanded by rememberSaveable(activeRunnerId) { mutableStateOf(false) }
    var registryInput by rememberSaveable(activeRunnerId, snapshot?.registryUrl) {
        mutableStateOf(snapshot?.registryUrl.orEmpty())
    }

    LaunchedEffect(activeRunnerId, snapshot?.registryUrl) {
        registryInput = snapshot?.registryUrl.orEmpty()
    }
    LaunchedEffect(actions.lastErrorAction) {
        if (actions.lastErrorAction == "set_registry") {
            registryExpanded = true
        }
    }

    val categoryCounts = remember(plugins) { countPluginsByCategory(plugins) }
    val filteredPlugins =
        remember(plugins, searchQuery, categoryFilter) {
            filterPlugins(plugins, searchQuery, categoryFilter)
        }
    val sections = remember(filteredPlugins) { partitionPlugins(filteredPlugins) }
    val hasActiveFilter = searchQuery.isNotBlank() || categoryFilter != PluginCategoryFilter.ALL

    val activeReceipt = actions.receipt
    val receiptPluginId = activeReceipt?.pluginId
    val receiptVisibleOnCard =
        receiptPluginId != null &&
            (sections.installed.any { it.id == receiptPluginId } ||
                sections.available.any { it.id == receiptPluginId })

    val isRegistryError = actions.error != null && actions.lastErrorAction == "set_registry"
    val isRegistryReceipt = activeReceipt != null && activeReceipt.action == "set_registry"
    val errorPluginId = actions.lastErrorPluginId
    val errorVisibleOnCard =
        errorPluginId != null &&
            (sections.installed.any { it.id == errorPluginId } ||
                sections.available.any { it.id == errorPluginId })

    Column(
        modifier = modifier.fillMaxWidth(),
        verticalArrangement = Arrangement.spacedBy(OrcaSpace.md),
    ) {
        if (host != null) {
            val refreshColor =
                if (gate.canRefreshCatalog) OrcaColors.accentBlue
                else MaterialTheme.colorScheme.onSurfaceVariant
            OrcaListGroup {
                OrcaRow(
                    title =
                        when {
                            pendingAction == "refresh_catalog" -> "正在刷新插件目录…"
                            !isHostOnline -> "刷新插件目录（当前电脑离线）"
                            else -> "刷新插件目录"
                        },
                    titleColor = refreshColor,
                    leading = { OrcaRefreshIcon(refreshColor, 18.dp) },
                    enabled = pendingAction == null && gate.canRefreshCatalog,
                    onClick = {
                        actions.run(
                            action = "refresh_catalog",
                            runnerId = activeRunnerId,
                            runnerOnline = gate.canRefreshCatalog,
                        )
                    },
                )
            }

            PluginRegistrySection(
                activeRegistryUrl = snapshot?.registryUrl,
                registryInput = registryInput,
                onRegistryInputChange = { next ->
                    registryInput = next
                    if (isRegistryError) actions.clearError()
                },
                expanded = registryExpanded,
                onToggleExpanded = { registryExpanded = !registryExpanded },
                canConfigure = gate.canRefreshCatalog,
                isSaving = pendingAction == "set_registry",
                busy = pendingAction != null,
                error = if (isRegistryError) actions.error else null,
                onDismissError = { actions.clearError() },
                receipt = if (isRegistryReceipt) activeReceipt?.message else null,
                onDismissReceipt = { actions.clearReceipt() },
                onSave = {
                    val trimmed = registryInput.trim()
                    if (trimmed.isNotEmpty()) {
                        actions.run(
                            action = "set_registry",
                            runnerId = activeRunnerId,
                            runnerOnline = gate.canRefreshCatalog,
                            registryUrl = trimmed,
                        )
                    }
                },
                onReset = {
                    registryInput = ""
                    actions.run(
                        action = "set_registry",
                        runnerId = activeRunnerId,
                        runnerOnline = gate.canRefreshCatalog,
                        registryUrl = null,
                    )
                },
            )
        }

        gate.readOnlyNotice?.let { notice ->
            OrcaInlineError(notice)
        }

        val topError =
            actions.error?.takeIf { !isRegistryError && !errorVisibleOnCard }
        if (topError != null) {
            OrcaInlineError(
                message = topError,
                onDismiss = { actions.clearError() },
            )
        }

        if (activeReceipt != null && !receiptVisibleOnCard && !isRegistryReceipt) {
            PluginInlineReceipt(
                message = activeReceipt.message,
                onDismiss = { actions.clearReceipt() },
            )
        }

        if (host == null) {
            OrcaSectionHeader("扩展插件")
            OrcaListGroup {
                OrcaRow(
                    title = "暂无已配对电脑",
                    subtitle = "配对并连接电脑端 Runner 后将自动同步可用插件",
                )
            }
            return@Column
        }

        if (isLoadingPlugins) {
            OrcaSectionHeader("扩展插件")
            OrcaListGroup {
                OrcaRow(title = "正在读取插件清单…")
            }
            return@Column
        }

        if (plugins.isEmpty()) {
            OrcaSectionHeader("扩展插件 (0)")
            OrcaListGroup {
                OrcaRow(
                    title = "暂无扩展插件",
                    subtitle =
                        if (isHostOnline) "刷新目录后可在这台电脑上直接安装与启停插件"
                        else "这台电脑当前离线且暂无已同步的扩展插件",
                )
            }
            return@Column
        }

        // Search bar and category filter chips above sections.
        Column(verticalArrangement = Arrangement.spacedBy(OrcaSpace.sm)) {
            OutlinedTextField(
                value = searchQuery,
                onValueChange = { searchQuery = it },
                modifier = Modifier.fillMaxWidth(),
                singleLine = true,
                textStyle = MaterialTheme.typography.bodyMedium,
                shape = RoundedCornerShape(OrcaRadius.input),
                placeholder = { Text("搜索插件名称、标识或说明…") },
                trailingIcon =
                    if (searchQuery.isEmpty()) null
                    else {
                        {
                            TextButton(onClick = { searchQuery = "" }) {
                                Text("清除")
                            }
                        }
                    },
            )
            FilterRow(
                options =
                    PluginCategoryFilter.entries.map { filter ->
                        filter to "${filter.label} (${categoryCounts[filter] ?: 0})"
                    },
                selected = categoryFilter,
                onSelect = { categoryFilter = it },
            )
        }

        if (filteredPlugins.isEmpty() && hasActiveFilter) {
            OrcaListGroup {
                OrcaRow(
                    title = "没有匹配的插件",
                    subtitle = "尝试调整搜索关键词或切换分类筛选",
                    trailing = {
                        OrcaTextAction(label = "清除筛选") {
                            searchQuery = ""
                            categoryFilter = PluginCategoryFilter.ALL
                        }
                    },
                )
            }
            return@Column
        }

        // Installed plugins section.
        PluginSectionList(
            header = "已安装插件 (${sections.installed.size})",
            emptyTitle = if (hasActiveFilter) "当前筛选下无已安装插件" else "暂无已安装插件",
            emptySubtitle =
                if (hasActiveFilter) "可清除筛选条件查看全部已安装插件"
                else "从下方可用插件目录安装后将显示在此处",
            plugins = sections.installed,
            activeRunnerId = activeRunnerId,
            gate = gate,
            actions = actions,
            activeReceipt = activeReceipt,
        )

        // Available catalog plugins section.
        PluginSectionList(
            header = "可用插件目录 (${sections.available.size})",
            emptyTitle = if (hasActiveFilter) "当前筛选下无可安装插件" else "暂无可安装插件",
            emptySubtitle =
                if (hasActiveFilter) "可清除筛选条件查看完整插件目录"
                else "所有目录中的插件均已安装，或可刷新插件目录获取更新",
            plugins = sections.available,
            activeRunnerId = activeRunnerId,
            gate = gate,
            actions = actions,
            activeReceipt = activeReceipt,
        )
    }
}

@Composable
private fun PluginRegistrySection(
    activeRegistryUrl: String?,
    registryInput: String,
    onRegistryInputChange: (String) -> Unit,
    expanded: Boolean,
    onToggleExpanded: () -> Unit,
    canConfigure: Boolean,
    isSaving: Boolean,
    busy: Boolean,
    error: String?,
    onDismissError: () -> Unit,
    receipt: String?,
    onDismissReceipt: () -> Unit,
    onSave: () -> Unit,
    onReset: () -> Unit,
) {
    val trimmedActive = activeRegistryUrl?.trim().orEmpty()
    val isCustom = trimmedActive.isNotEmpty() && trimmedActive != OFFICIAL_PLUGIN_REGISTRY_URL
    val summary =
        when {
            trimmedActive.isEmpty() || trimmedActive == OFFICIAL_PLUGIN_REGISTRY_URL -> "官方默认插件仓库"
            else -> {
                val host = runCatching { URI(trimmedActive).host }.getOrNull()
                if (!host.isNullOrBlank()) "自定义仓库 · $host" else "自定义插件仓库"
            }
        }

    OrcaCard {
        Column(
            modifier = Modifier.fillMaxWidth(),
            verticalArrangement = Arrangement.spacedBy(OrcaSpace.xs),
        ) {
            OrcaRow(
                title = "插件仓库地址",
                subtitle = summary,
                statusColor = if (isCustom) OrcaColors.accentAmber else OrcaColors.accentGreen,
                statusText = if (isCustom) "自定义源" else "官方源",
                trailing = {
                    OrcaTextAction(
                        label = if (expanded) "收起" else "配置",
                        onClick = onToggleExpanded,
                    )
                },
                onClick = onToggleExpanded,
            )

            if (expanded) {
                Column(
                    modifier =
                        Modifier
                            .fillMaxWidth()
                            .padding(start = OrcaSpace.rowH, end = OrcaSpace.rowH, bottom = OrcaSpace.md),
                    verticalArrangement = Arrangement.spacedBy(OrcaSpace.sm),
                ) {
                    OutlinedTextField(
                        value = registryInput,
                        onValueChange = onRegistryInputChange,
                        modifier = Modifier.fillMaxWidth(),
                        singleLine = true,
                        enabled = canConfigure && !busy,
                        textStyle = MaterialTheme.typography.bodySmall,
                        shape = RoundedCornerShape(OrcaRadius.input),
                        placeholder = { Text(OFFICIAL_PLUGIN_REGISTRY_URL) },
                    )
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(OrcaSpace.xs, Alignment.End),
                    ) {
                        OrcaTextAction(
                            label = "恢复默认",
                            enabled = canConfigure && !busy && (trimmedActive.isNotEmpty() || registryInput.isNotBlank()),
                            onClick = onReset,
                        )
                        OrcaTextAction(
                            label = if (isSaving) "保存中…" else "保存仓库",
                            enabled = canConfigure && !busy && registryInput.trim().isNotEmpty(),
                            onClick = onSave,
                        )
                    }
                }
            }

            if (error != null) {
                OrcaInlineError(
                    message = error,
                    onDismiss = onDismissError,
                    modifier =
                        Modifier.padding(
                            start = OrcaSpace.rowH,
                            end = OrcaSpace.rowH,
                            bottom = OrcaSpace.md,
                        ),
                )
            }
            if (receipt != null) {
                PluginInlineReceipt(
                    message = receipt,
                    onDismiss = onDismissReceipt,
                    modifier =
                        Modifier.padding(
                            start = OrcaSpace.rowH,
                            end = OrcaSpace.rowH,
                            bottom = OrcaSpace.md,
                        ),
                )
            }
        }
    }
}

@Composable
private fun PluginSectionList(
    header: String,
    emptyTitle: String,
    emptySubtitle: String,
    plugins: List<AgentPlugin>,
    activeRunnerId: String?,
    gate: PluginHostGateState,
    actions: SettingsPluginActions,
    activeReceipt: PluginActionReceipt?,
) {
    Column(verticalArrangement = Arrangement.spacedBy(OrcaSpace.xs)) {
        OrcaSectionHeader(header)
        OrcaListGroup {
            if (plugins.isEmpty()) {
                OrcaRow(title = emptyTitle, subtitle = emptySubtitle)
            } else {
                plugins.forEachIndexed { idx, plugin ->
                    if (idx > 0) OrcaRowDivider()
                    PluginRowCard(
                        plugin = plugin,
                        activeRunnerId = activeRunnerId,
                        gate = gate,
                        actions = actions,
                        pluginError = actions.pluginErrors[plugin.id],
                        pluginReceipt = activeReceipt?.takeIf { it.pluginId == plugin.id }?.message,
                    )
                }
            }
        }
    }
}

@Composable
private fun PluginRowCard(
    plugin: AgentPlugin,
    activeRunnerId: String?,
    gate: PluginHostGateState,
    actions: SettingsPluginActions,
    pluginError: String?,
    pluginReceipt: String?,
) {
    val pendingAction = actions.pendingAction
    val updating = pendingAction == plugin.id
    val rowGate = evaluatePluginRowGate(gate, plugin)
    val categoryTag = pluginCategoryLabel(plugin.category)
    val versionTag = "v${plugin.installedVersion ?: plugin.version}"
    val metaText = plugin.error?.takeIf { it.isNotBlank() } ?: "$categoryTag · $versionTag"

    OrcaRow(
        title = plugin.label,
        subtitle = plugin.description,
        meta = metaText,
        statusColor =
            when {
                !plugin.installed || !plugin.enabled -> OrcaColors.textMuted
                plugin.runtimeStatus == "downloading" -> OrcaColors.accentBlue
                plugin.runtimeStatus == "error" || !plugin.available || !plugin.error.isNullOrBlank() ->
                    OrcaColors.accentAmber
                else -> OrcaColors.accentGreen
            },
        statusText =
            when {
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
                actions.run(
                    action = "install",
                    runnerId = activeRunnerId,
                    plugin = plugin,
                    runnerOnline = gate.canMutatePlugins,
                )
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
                    runnerOnline = gate.canMutatePlugins,
                )
            }
            OrcaTextAction(
                label = "卸载",
                enabled = pendingAction == null && rowGate.canUninstall,
                color = MaterialTheme.colorScheme.error,
            ) {
                actions.requestUninstall(plugin, activeRunnerId, runnerOnline = gate.canMutatePlugins)
            }
        }
    }

    if (pluginError != null) {
        OrcaInlineError(
            message = pluginError,
            onDismiss = { actions.clearPluginError(plugin.id) },
            modifier = Modifier.padding(start = OrcaSpace.rowH, end = OrcaSpace.rowH, bottom = OrcaSpace.sm),
        )
    }

    if (pluginReceipt != null) {
        PluginInlineReceipt(
            message = pluginReceipt,
            onDismiss = { actions.clearReceipt() },
            modifier = Modifier.padding(start = OrcaSpace.rowH, end = OrcaSpace.rowH, bottom = OrcaSpace.sm),
        )
    }
}

@Composable
internal fun PluginInlineReceipt(
    message: String,
    modifier: Modifier = Modifier,
    onDismiss: (() -> Unit)? = null,
) {
    Surface(
        modifier = modifier.fillMaxWidth(),
        shape = RoundedCornerShape(14.dp),
        color = OrcaColors.accentGreen.copy(alpha = 0.10f),
        border = BorderStroke(1.dp, OrcaColors.accentGreen.copy(alpha = 0.36f)),
    ) {
        Row(
            modifier = Modifier.padding(horizontal = 14.dp, vertical = 10.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            OrcaStatusDot(OrcaColors.accentGreen, 6.dp)
            Text(
                text = message,
                style = MaterialTheme.typography.bodySmall,
                color = OrcaColors.accentGreen,
                modifier = Modifier.weight(1f),
            )
            if (onDismiss != null) {
                OrcaCompactBannerAction(
                    label = "关闭",
                    color = OrcaColors.accentGreen,
                    onClick = onDismiss,
                )
            }
        }
    }
}
