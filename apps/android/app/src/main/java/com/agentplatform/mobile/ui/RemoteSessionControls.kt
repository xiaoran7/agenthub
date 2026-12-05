package com.agentplatform.mobile.ui

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.minimumInteractiveComponentSize
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.agentplatform.mobile.data.CatalogModel
import com.agentplatform.mobile.data.EffortLevel
import com.agentplatform.mobile.data.EngineKind
import com.agentplatform.mobile.data.PermissionMode
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

// =========================================================================
// Session empty-state hero card, settings sheet, & quick accessory keys
// =========================================================================

@Composable
internal fun SessionHeroCard(
    connected: Boolean,
    canReconnect: Boolean,
    onReconnect: () -> Unit,
    engine: EngineKind = EngineKind.CODEX,
    reportedProvider: String? = null,
    providerKnown: Boolean = true,
    readOnlyExternal: Boolean = false,
    runtimeLabel: String = "",
) {
    Column(
        modifier =
            Modifier
                .fillMaxWidth()
                .padding(vertical = OrcaSpace.xxl, horizontal = OrcaSpace.sm),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(OrcaSpace.md),
    ) {
        Surface(
            modifier = Modifier.size(58.dp),
            shape = RoundedCornerShape(18.dp),
            color =
                if (connected || readOnlyExternal) OrcaColors.accentBlue.copy(alpha = 0.10f)
                else MaterialTheme.colorScheme.surfaceVariant,
            border =
                BorderStroke(
                    1.dp,
                    if (connected || readOnlyExternal) OrcaColors.accentBlue.copy(alpha = 0.30f)
                    else MaterialTheme.colorScheme.outline,
                ),
        ) {
            Box(contentAlignment = Alignment.Center) {
                if (providerKnown) {
                    AgentBrandIcon(
                        engine = engine,
                        reportedProvider = reportedProvider ?: runtimeLabel,
                        size = 32.dp,
                    )
                } else {
                    AgentHubBrandMark(size = 34.dp)
                }
            }
        }
        Column(
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(OrcaSpace.xxs),
        ) {
            val agentTitle = runtimeLabel.takeIf { providerKnown && it.isNotBlank() }
            Text(
                text =
                    when {
                        readOnlyExternal -> "只读查看模式"
                        connected -> if (agentTitle != null) "$agentTitle 已就绪" else "工作台已就绪"
                        else -> "会话待续接"
                    },
                style = MaterialTheme.typography.titleMedium.copy(fontWeight = FontWeight.Bold),
                color = MaterialTheme.colorScheme.onSurface,
            )
            Text(
                text =
                    when {
                        readOnlyExternal -> "正在实时同步电脑端会话记录，当前外部会话不支持远程接管"
                        connected -> "向电脑端 ${agentTitle ?: "Agent"} 发送指令，执行输出将实时同步在此"
                        else -> "电脑在线时会自动续接最新记录，也可以直接发送消息恢复"
                    },
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.widthIn(max = 280.dp),
                textAlign = TextAlign.Center,
            )
        }
        if (!connected && !readOnlyExternal && canReconnect) {
            OrcaPrimaryButton(
                label = "立即续接会话",
                modifier = Modifier.widthIn(max = 240.dp),
                onClick = onReconnect,
            )
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun SessionSettingsSheet(
    modelOptions: List<CatalogModel>,
    model: String,
    onModelChange: (String) -> Unit,
    effort: EffortLevel,
    onEffortChange: (EffortLevel) -> Unit,
    permissionMode: PermissionMode,
    onPermissionModeChange: (PermissionMode) -> Unit,
    sessionIdText: String,
    enabled: Boolean,
    onRefreshModels: () -> Unit,
    onDismiss: () -> Unit,
) {
    val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)
    val scope = rememberCoroutineScope()
    val clipboard = LocalClipboardManager.current
    var copiedId by remember { mutableStateOf(false) }

    LaunchedEffect(copiedId) {
        if (copiedId) {
            delay(1800)
            copiedId = false
        }
    }

    ModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = sheetState,
        containerColor = MaterialTheme.colorScheme.surface,
        shape = RoundedCornerShape(topStart = OrcaRadius.card, topEnd = OrcaRadius.card),
        dragHandle = {
            Box(
                modifier =
                    Modifier
                        .padding(vertical = OrcaSpace.sm)
                        .width(36.dp)
                        .height(4.dp)
                        .background(
                            MaterialTheme.colorScheme.outlineVariant,
                            RoundedCornerShape(2.dp),
                        ),
            )
        },
    ) {
        Column(
            modifier =
                Modifier
                    .fillMaxWidth()
                    .verticalScroll(rememberScrollState())
                    .padding(horizontal = OrcaSpace.xl)
                    .padding(bottom = OrcaSpace.xl),
            verticalArrangement = Arrangement.spacedBy(OrcaSpace.lg),
        ) {
            Column {
                Text(
                    text = "会话配置",
                    style = MaterialTheme.typography.titleLarge,
                    color = MaterialTheme.colorScheme.onSurface,
                )
                Text(
                    text = "下一轮生效，随时可切回默认",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }

            // 1. Model choice (includes "默认" via ModelChoiceRow!)
            Column(verticalArrangement = Arrangement.spacedBy(OrcaSpace.xs)) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text(
                        text = "模型 (Model)",
                        style = OrcaType.section,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                    OrcaTextAction(label = "刷新列表", onClick = onRefreshModels)
                }
                ModelChoiceRow(
                    options = modelOptions,
                    selected = model,
                    onSelect = onModelChange,
                    enabled = enabled,
                )
            }

            // 2. Effort
            Column(verticalArrangement = Arrangement.spacedBy(OrcaSpace.xs)) {
                Text(
                    text = "思考强度 (Effort)",
                    style = OrcaType.section,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                FilterRow(
                    options = EffortLevel.entries.map { it to it.label },
                    selected = effort,
                    onSelect = onEffortChange,
                    enabled = enabled,
                )
            }

            // 3. Permission Mode
            Column(verticalArrangement = Arrangement.spacedBy(OrcaSpace.xs)) {
                Text(
                    text = "权限模式 (Permission)",
                    style = OrcaType.section,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                FilterRow(
                    options = PermissionMode.entries.map { it to it.label },
                    selected = permissionMode,
                    onSelect = onPermissionModeChange,
                    enabled = enabled,
                )
            }

            // 4. Session ID
            OrcaListGroup {
                OrcaRow(
                    title = "会话 ID",
                    subtitle = sessionIdText,
                    trailing = {
                        OrcaTextAction(if (copiedId) "已复制" else "复制") {
                            clipboard.setText(AnnotatedString(sessionIdText))
                            copiedId = true
                        }
                    },
                )
            }

            OrcaPrimaryButton(
                label = "完成配置",
                onClick = {
                    scope.launch {
                        runCatching { sheetState.hide() }
                        onDismiss()
                    }
                },
            )
        }
    }
}

private data class AccessoryKey(val label: String, val danger: Boolean = false)

private val ACCESSORY_KEYS =
    listOf(
        AccessoryKey("Esc"),
        AccessoryKey("Tab"),
        AccessoryKey("Ctrl+C", danger = true),
    )

private val ACCESSORY_MACROS =
    listOf(
        "继续",
        "git status",
        "运行测试",
        "git diff",
    )

@Composable
internal fun TerminalAccessoryBar(
    enabled: Boolean,
    onKey: (String) -> Unit,
    onMacro: (String) -> Unit,
) {
    Column {
        LazyRow(
            modifier = Modifier.fillMaxWidth(),
            contentPadding = PaddingValues(horizontal = OrcaSpace.lg),
            horizontalArrangement = Arrangement.spacedBy(OrcaSpace.xs),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            items(ACCESSORY_KEYS) { key ->
                KeyCap(label = key.label, enabled = enabled, danger = key.danger) {
                    onKey(key.label)
                }
            }
            item {
                Box(
                    Modifier
                        .width(1.dp)
                        .height(18.dp)
                        .background(MaterialTheme.colorScheme.outline),
                )
            }
            items(ACCESSORY_MACROS) { macro ->
                Surface(
                    onClick = { onMacro(macro) },
                    enabled = enabled,
                    modifier = Modifier.minimumInteractiveComponentSize(),
                    shape = RoundedCornerShape(OrcaRadius.button),
                    color = MaterialTheme.colorScheme.surface,
                    border = BorderStroke(1.dp, MaterialTheme.colorScheme.outline),
                ) {
                    Text(
                        text = macro,
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        modifier = Modifier.padding(horizontal = OrcaSpace.md, vertical = 7.dp),
                    )
                }
            }
        }
        Spacer(Modifier.height(OrcaSpace.xs))
    }
}
