package com.agentplatform.mobile.ui

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.agentplatform.mobile.data.RemoteCapabilitiesSnapshot
import com.agentplatform.mobile.data.RemoteHookItem
import com.agentplatform.mobile.data.RemoteMcpServerItem
import com.agentplatform.mobile.data.RemoteSkillItem

private enum class CapSubTab(val label: String) {
    ALL("全部"),
    MCP("MCP"),
    SKILLS("技能"),
    HOOKS("钩子"),
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun CapabilitiesTabContent(
    capabilities: RemoteCapabilitiesSnapshot?,
    stale: Boolean,
    staleReason: String?,
    cachedAt: String?,
    loading: Boolean,
    error: String?,
    onRefresh: () -> Unit,
) {
    var subTab by rememberSaveable { mutableStateOf(CapSubTab.ALL) }
    var query by rememberSaveable { mutableStateOf("") }
    val q = query.trim().lowercase()

    val mcpList =
        remember(capabilities, q) {
            val items = capabilities?.mcpServers.orEmpty()
            if (q.isEmpty()) items
            else items.filter {
                it.name.lowercase().contains(q) ||
                    it.transport.lowercase().contains(q) ||
                    (it.command?.lowercase()?.contains(q) == true) ||
                    (it.url?.lowercase()?.contains(q) == true) ||
                    it.agents.any { a -> a.lowercase().contains(q) }
            }
        }
    val skillList =
        remember(capabilities, q) {
            val items = capabilities?.skills.orEmpty()
            if (q.isEmpty()) items
            else items.filter {
                it.name.lowercase().contains(q) ||
                    it.description.lowercase().contains(q) ||
                    it.agents.any { a -> a.lowercase().contains(q) }
            }
        }
    val hookList =
        remember(capabilities, q) {
            val items = capabilities?.hooks.orEmpty()
            if (q.isEmpty()) items
            else items.filter {
                it.name.lowercase().contains(q) ||
                    it.eventDisplay.lowercase().contains(q) ||
                    (it.matcher?.lowercase()?.contains(q) == true) ||
                    it.agents.any { a -> a.lowercase().contains(q) }
            }
        }

    Column(verticalArrangement = Arrangement.spacedBy(OrcaSpace.md)) {
        FilterRow(
            options =
                listOf(
                    CapSubTab.ALL to "全部",
                    CapSubTab.MCP to "MCP (${capabilities?.totalMcpServers ?: 0})",
                    CapSubTab.SKILLS to "技能 (${capabilities?.totalSkills ?: 0})",
                    CapSubTab.HOOKS to "钩子 (${capabilities?.totalHooks ?: 0})",
                ),
            selected = subTab,
            onSelect = { subTab = it },
        )

        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(OrcaSpace.sm),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Surface(
                modifier = Modifier.weight(1f),
                shape = RoundedCornerShape(OrcaRadius.tile),
                color = MaterialTheme.colorScheme.surface,
                border = BorderStroke(1.dp, MaterialTheme.colorScheme.outline),
            ) {
                Box(modifier = Modifier.padding(horizontal = OrcaSpace.md, vertical = 10.dp)) {
                    if (query.isEmpty()) {
                        Text(
                            text = "搜索 MCP / 技能 / 钩子…",
                            style = MaterialTheme.typography.bodyMedium,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                    BasicTextField(
                        value = query,
                        onValueChange = { query = it },
                        singleLine = true,
                        textStyle = MaterialTheme.typography.bodyMedium.copy(color = MaterialTheme.colorScheme.onSurface),
                        cursorBrush = SolidColor(OrcaColors.accentBlue),
                        modifier = Modifier.fillMaxWidth(),
                    )
                }
            }
            OrcaSecondaryButton(
                label = if (loading) "扫描中…" else "重新扫描",
                enabled = !loading,
                fillWidth = false,
                onClick = onRefresh,
            )
        }

        if (stale) {
            StaleCacheBanner(staleReason = staleReason, cachedAt = cachedAt)
        }
        error?.let { OrcaInlineError(it) }

        if (loading && capabilities == null) {
            OrcaCard {
                Text(
                    text = "正在扫描本机 MCP、技能与钩子…",
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.padding(OrcaSpace.lg),
                )
            }
            return
        }

        if (capabilities == null) {
            OrcaCard {
                Text(
                    text = "暂无能力清单数据，请确认电脑端 Runner 已升级并在线。",
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.padding(OrcaSpace.lg),
                )
            }
            return
        }

        if (subTab == CapSubTab.ALL || subTab == CapSubTab.MCP) {
            OrcaSectionHeader("MCP 服务 (${mcpList.size}) · 密钥值已脱敏")
            if (mcpList.isEmpty()) {
                EmptyCapCard("未发现匹配的 MCP 服务")
            } else {
                mcpList.forEach { mcp -> McpItemCard(mcp) }
            }
        }

        if (subTab == CapSubTab.ALL || subTab == CapSubTab.SKILLS) {
            OrcaSectionHeader("扩展技能 (${skillList.size})")
            if (skillList.isEmpty()) {
                EmptyCapCard("未发现匹配的扩展技能")
            } else {
                skillList.forEach { skill -> SkillItemCard(skill) }
            }
        }

        if (subTab == CapSubTab.ALL || subTab == CapSubTab.HOOKS) {
            OrcaSectionHeader("生命周期钩子 (${hookList.size})")
            if (hookList.isEmpty()) {
                EmptyCapCard("未发现匹配的生命周期钩子")
            } else {
                hookList.forEach { hook -> HookItemCard(hook) }
            }
        }
    }
}

@Composable
private fun EmptyCapCard(message: String) {
    OrcaCard {
        Text(
            text = message,
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier.padding(OrcaSpace.md),
        )
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun McpItemCard(mcp: RemoteMcpServerItem) {
    val statusColor =
        when (mcp.status) {
            "active" -> OrcaColors.accentGreen
            "error" -> OrcaColors.accentRed
            else -> OrcaColors.textMuted
        }
    val statusLabel =
        when (mcp.status) {
            "active" -> "已激活"
            "error" -> "异常"
            else -> "已配置"
        }
    OrcaCard {
        Column(
            modifier = Modifier.padding(OrcaSpace.md),
            verticalArrangement = Arrangement.spacedBy(OrcaSpace.xs),
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    text = mcp.name,
                    style = MaterialTheme.typography.titleMedium,
                    color = MaterialTheme.colorScheme.onSurface,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f).padding(end = OrcaSpace.sm),
                )
                Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    CompactTag(mcp.transport.uppercase(), accent = true)
                    StatusPill(label = statusLabel, color = statusColor)
                }
            }
            val endpoint =
                mcp.url ?: listOfNotNull(mcp.command).plus(mcp.args).joinToString(" ").takeIf { it.isNotBlank() }
            if (!endpoint.isNullOrBlank()) {
                Surface(
                    shape = RoundedCornerShape(8.dp),
                    color = MaterialTheme.colorScheme.surfaceVariant,
                ) {
                    Text(
                        text = endpoint,
                        style = OrcaType.mono,
                        color = MaterialTheme.colorScheme.onSurface,
                        modifier = Modifier.fillMaxWidth().padding(horizontal = 8.dp, vertical = 6.dp),
                    )
                }
            }
            if (mcp.envKeys.isNotEmpty() || mcp.headerKeys.isNotEmpty()) {
                FlowRow(
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                    verticalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    mcp.envKeys.forEach { CompactTag("ENV: $it", accent = true) }
                    mcp.headerKeys.forEach { CompactTag("HDR: $it", accent = true) }
                }
            }
            CapFooterTags(agents = mcp.agents, source = mcp.source)
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun SkillItemCard(skill: RemoteSkillItem) {
    OrcaCard {
        Column(
            modifier = Modifier.padding(OrcaSpace.md),
            verticalArrangement = Arrangement.spacedBy(OrcaSpace.xs),
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    text = skill.name,
                    style = MaterialTheme.typography.titleMedium,
                    color = MaterialTheme.colorScheme.onSurface,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f).padding(end = OrcaSpace.sm),
                )
                Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    if (skill.hasScripts) CompactTag("含脚本", accent = true)
                    CompactTag(if (skill.enabled) "已启用" else "已停用", accent = false)
                }
            }
            if (skill.description.isNotBlank()) {
                Text(
                    text = skill.description,
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    maxLines = 3,
                    overflow = TextOverflow.Ellipsis,
                )
            }
            CapFooterTags(agents = skill.agents, source = skill.source)
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun HookItemCard(hook: RemoteHookItem) {
    OrcaCard {
        Column(
            modifier = Modifier.padding(OrcaSpace.md),
            verticalArrangement = Arrangement.spacedBy(OrcaSpace.xs),
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    text = hook.name,
                    style = MaterialTheme.typography.titleMedium,
                    color = MaterialTheme.colorScheme.onSurface,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f).padding(end = OrcaSpace.sm),
                )
                CompactTag(hook.eventDisplay.ifBlank { hook.event }, accent = true)
            }
            hook.commandPreview?.takeIf { it.isNotBlank() }?.let { cmd ->
                Surface(
                    shape = RoundedCornerShape(8.dp),
                    color = MaterialTheme.colorScheme.surfaceVariant,
                ) {
                    Text(
                        text = cmd,
                        style = OrcaType.mono,
                        color = MaterialTheme.colorScheme.onSurface,
                        modifier = Modifier.fillMaxWidth().padding(horizontal = 8.dp, vertical = 6.dp),
                    )
                }
            }
            val extras = buildList {
                hook.matcher?.takeIf { it.isNotBlank() }?.let { add("matcher: $it") }
                addAll(hook.agents)
            }
            CapFooterTags(
                agents = extras,
                source = if (hook.timeoutSec > 0) "${hook.timeoutSec}s" else hook.source,
            )
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun CapFooterTags(agents: List<String>, source: String) {
    Row(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.SpaceBetween,
        verticalAlignment = Alignment.CenterVertically,
    ) {
        FlowRow(
            modifier = Modifier.weight(1f),
            horizontalArrangement = Arrangement.spacedBy(6.dp),
            verticalArrangement = Arrangement.spacedBy(4.dp),
        ) {
            agents.forEach { CompactTag(it, accent = false) }
        }
        if (source.isNotBlank()) {
            Text(
                text = source,
                style = OrcaType.mono,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
    }
}

@Composable
internal fun CompactTag(label: String, accent: Boolean) {
    val tint = if (accent) OrcaColors.accentBlue else MaterialTheme.colorScheme.onSurfaceVariant
    Surface(
        shape = RoundedCornerShape(OrcaRadius.pill),
        color =
            if (accent) OrcaColors.accentBlue.copy(alpha = 0.12f)
            else MaterialTheme.colorScheme.surfaceVariant,
        border = BorderStroke(1.dp, tint.copy(alpha = if (accent) 0.35f else 0.2f)),
    ) {
        Text(
            text = label,
            style = OrcaType.mono.copy(fontWeight = if (accent) FontWeight.SemiBold else FontWeight.Normal),
            color = tint,
            modifier = Modifier.padding(horizontal = 8.dp, vertical = 3.dp),
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
    }
}
