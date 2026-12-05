package com.agentplatform.mobile.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Slider
import androidx.compose.material3.SliderDefaults
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.agentplatform.mobile.data.AppIconManager
import com.agentplatform.mobile.data.AppearancePreferences
import com.agentplatform.mobile.data.AppearanceTheme
import com.agentplatform.mobile.data.TextSize
import kotlin.math.roundToInt

/**
 * Appearance, OLED Pure Black, Glow, Text Size slider, Chat Wallpaper,
 * App Icon Studio, Notifications, and Chat Display controls (learned from Kyllene).
 */
@Composable
internal fun SettingsAppearanceGroup(
    preferences: AppearancePreferences,
    onOpenThemePicker: () -> Unit,
    onOpenWallpaper: () -> Unit,
    onOpenAppIcon: () -> Unit,
    onUpdatePrefs: ((AppearancePreferences) -> AppearancePreferences) -> Unit,
    themeSwatch: @Composable (AppearanceTheme) -> Unit,
    identity: String = "",
    onOpenAvatar: (() -> Unit)? = null,
) {
    val activeIcon = AppIconManager.presetById(preferences.iconId)
    val isDarkEligible = !LocalAppearance.current.light || preferences.theme == AppearanceTheme.SYSTEM

    OrcaSectionHeader("外观与个性化")
    OrcaListGroup {
        if (onOpenAvatar != null) {
            OrcaRow(
                title = "自定义头像",
                subtitle = "上传相册照片作为个人头像，仅保存在本机",
                modifier = Modifier.heightIn(min = 56.dp),
                leading = {
                    UserAvatarCircle(
                        identity = identity,
                        size = 28.dp,
                        avatarVersion = preferences.avatarVersion,
                    )
                },
                trailing = {
                    Text(
                        text = if (preferences.avatarVersion > 0L) "已自定义" else "默认",
                        style = MaterialTheme.typography.bodyMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                    OrcaChevronRight(MaterialTheme.colorScheme.onSurfaceVariant)
                },
                onClick = onOpenAvatar,
            )
            OrcaRowDivider()
        }
        OrcaRow(
            title = "主题配色",
            modifier = Modifier.heightIn(min = 56.dp),
            leading = { themeSwatch(preferences.theme) },
            trailing = {
                Text(
                    text = preferences.theme.label,
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.widthIn(max = 140.dp),
                )
                OrcaChevronDown(MaterialTheme.colorScheme.onSurfaceVariant)
            },
            onClick = onOpenThemePicker,
        )
        OrcaRowDivider()
        OrcaSwitchRow(
            title = "纯黑模式（OLED）",
            subtitle =
                if (isDarkEligible) "深色主题下使用 #000000 纯黑底色，层次通透更省电"
                else "当前为浅色主题，切换至深色或跟随系统时自动生效",
            checked = preferences.pureBlack,
            onCheckedChange = { enabled -> onUpdatePrefs { it.copy(pureBlack = enabled) } },
        )
        OrcaRowDivider()
        OrcaSwitchRow(
            title = "亚克力玻璃风格",
            subtitle = "卡片、对话气泡与输入框呈现通透磨砂与高光描边",
            checked = preferences.acrylicGlass,
            onCheckedChange = { enabled -> onUpdatePrefs { it.copy(acrylicGlass = enabled) } },
        )
        OrcaRowDivider()
        OrcaSwitchRow(
            title = "光晕效果",
            subtitle = "开启页面环境微光与控件柔和光晕",
            checked = preferences.glowEnabled,
            onCheckedChange = { enabled -> onUpdatePrefs { it.copy(glowEnabled = enabled) } },
        )
        OrcaRowDivider()
        TextSizeSliderRow(
            selected = preferences.textSize,
            onSelect = { next -> onUpdatePrefs { it.copy(textSize = next) } },
        )
        OrcaRowDivider()
        OrcaRow(
            title = "对话背景与动态壁纸",
            subtitle = "支持静态渐变、动态流光及相册照片 / GIF / 短视频",
            modifier = Modifier.heightIn(min = 56.dp),
            trailing = {
                Text(
                    text = preferences.wallpaperPreset.label,
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.widthIn(max = 120.dp),
                )
                OrcaChevronRight(MaterialTheme.colorScheme.onSurfaceVariant)
            },
            onClick = onOpenWallpaper,
        )
        OrcaRowDivider()
        OrcaRow(
            title = "应用图标背景编辑",
            subtitle = "自定义桌面图标底色与几何纹理",
            modifier = Modifier.heightIn(min = 56.dp),
            leading = {
                AppIconPreviewTile(
                    preset = activeIcon,
                    size = 28.dp,
                    shape = RoundedCornerShape(7.dp),
                )
            },
            trailing = {
                Text(
                    text = activeIcon.label,
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.widthIn(max = 120.dp),
                )
                OrcaChevronRight(MaterialTheme.colorScheme.onSurfaceVariant)
            },
            onClick = onOpenAppIcon,
        )
    }
}

@Composable
internal fun SettingsChatDisplayGroup(
    preferences: AppearancePreferences,
    onUpdatePrefs: ((AppearancePreferences) -> AppearancePreferences) -> Unit,
) {
    OrcaSectionHeader("对话显示与交互")
    OrcaListGroup {
        OrcaSwitchRow(
            title = "显示工具调用记录",
            subtitle = "在消息流中展示命令执行与文件读写摘要卡片",
            checked = preferences.showToolActivity,
            onCheckedChange = { v -> onUpdatePrefs { it.copy(showToolActivity = v) } },
        )
        OrcaRowDivider()
        OrcaSwitchRow(
            title = "代码块自动换行",
            subtitle = "关闭后可横向滑动查看长代码行",
            checked = preferences.wrapCodeLines,
            onCheckedChange = { v -> onUpdatePrefs { it.copy(wrapCodeLines = v) } },
        )
        OrcaRowDivider()
        OrcaSwitchRow(
            title = "运行期间保持屏幕常亮",
            subtitle = "在查看正在运行的任务时防止手机自动熄屏",
            checked = preferences.keepScreenOnWhileRunning,
            onCheckedChange = { v -> onUpdatePrefs { it.copy(keepScreenOnWhileRunning = v) } },
        )
        OrcaRowDivider()
        OrcaSwitchRow(
            title = "触感反馈",
            subtitle = "发送消息、审批操作与收到悬浮提醒时给予轻触反馈",
            checked = preferences.hapticsEnabled,
            onCheckedChange = { v -> onUpdatePrefs { it.copy(hapticsEnabled = v) } },
        )
    }
}

@Composable
private fun TextSizeSliderRow(
    selected: TextSize,
    onSelect: (TextSize) -> Unit,
) {
    val stops = TextSize.entries
    val currentIndex = stops.indexOf(selected).coerceAtLeast(0)
    val baseDensity = LocalDensity.current

    Column(
        modifier = Modifier.fillMaxWidth().padding(horizontal = OrcaSpace.rowH, vertical = OrcaSpace.rowV),
        verticalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(
                text = "字体大小",
                style = MaterialTheme.typography.bodyLarge,
                color = MaterialTheme.colorScheme.onSurface,
            )
            Text(
                text = "${selected.label} · ${(selected.scale * 100).roundToInt()}%",
                style = MaterialTheme.typography.bodyMedium,
                color = OrcaColors.accentBlue,
            )
        }
        Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            CompositionLocalProvider(
                LocalDensity provides Density(density = baseDensity.density, fontScale = 1f),
            ) {
                Text(
                    text = "A",
                    fontSize = 13.sp,
                    fontWeight = FontWeight.Medium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
            Slider(
                value = currentIndex.toFloat(),
                onValueChange = { value ->
                    val idx = value.roundToInt().coerceIn(0, stops.lastIndex)
                    val target = stops[idx]
                    if (target != selected) onSelect(target)
                },
                valueRange = 0f..stops.lastIndex.toFloat(),
                steps = (stops.size - 2).coerceAtLeast(0),
                modifier = Modifier.weight(1f),
                colors =
                    SliderDefaults.colors(
                        thumbColor = OrcaColors.accentBlue,
                        activeTrackColor = OrcaColors.accentBlue,
                    ),
            )
            CompositionLocalProvider(
                LocalDensity provides Density(density = baseDensity.density, fontScale = 1f),
            ) {
                Text(
                    text = "A",
                    fontSize = 20.sp,
                    fontWeight = FontWeight.SemiBold,
                    color = MaterialTheme.colorScheme.onSurface,
                )
            }
        }
    }
}
