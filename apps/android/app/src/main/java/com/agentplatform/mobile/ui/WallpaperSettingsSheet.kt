package com.agentplatform.mobile.ui

import android.os.Build
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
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
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.agentplatform.mobile.data.AppearancePreferences
import com.agentplatform.mobile.data.ChatWallpaperPreset
import com.agentplatform.mobile.data.CustomWallpaperKind
import com.agentplatform.mobile.data.WallpaperBlur
import com.agentplatform.mobile.data.WallpaperStore
import com.agentplatform.mobile.data.WallpaperStrength
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/**
 * Interactive chat wallpaper & acrylic glass customization sheet:
 * airy miniature preview, Acrylic frosted-glass toggle, built-in static &
 * animated presets, and photo / GIF / video dynamic background import.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun WallpaperSettingsSheet(
    preferences: AppearancePreferences,
    onUpdate: ((AppearancePreferences) -> AppearancePreferences) -> Unit,
    onDismiss: () -> Unit,
) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val store = remember(context) { WallpaperStore(context) }
    val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)
    var savedMediaKind by remember { mutableStateOf<CustomWallpaperKind?>(null) }
    LaunchedEffect(preferences.wallpaperVersion) {
        savedMediaKind = withContext(Dispatchers.IO) { store.currentMedia()?.kind }
    }
    var busyImporting by remember { mutableStateOf(false) }
    var errorMessage by remember { mutableStateOf<String?>(null) }

    val mediaPicker =
        rememberLauncherForActivityResult(ActivityResultContracts.PickVisualMedia()) { uri ->
            if (uri == null) return@rememberLauncherForActivityResult
            busyImporting = true
            errorMessage = null
            scope.launch {
                val res = withContext(Dispatchers.IO) { store.importMediaFromUri(uri) }
                busyImporting = false
                res
                    .onSuccess { imported ->
                        savedMediaKind = imported.kind
                        onUpdate {
                            it.copy(
                                wallpaperPreset = ChatWallpaperPreset.CUSTOM_PHOTO,
                                wallpaperKind = imported.kind,
                                wallpaperVersion = imported.version,
                            )
                        }
                    }
                    .onFailure { err ->
                        errorMessage = err.message ?: "导入背景失败，请换一个图片或视频重试。"
                    }
            }
        }

    val builtinPresets =
        remember {
            ChatWallpaperPreset.entries.filter { it != ChatWallpaperPreset.CUSTOM_PHOTO }
        }

    ModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = sheetState,
        containerColor = OrcaColors.bgPanel,
        shape = RoundedCornerShape(topStart = 24.dp, topEnd = 24.dp),
    ) {
        LazyColumn(
            modifier = Modifier.fillMaxWidth().navigationBarsPadding(),
            contentPadding = PaddingValues(start = OrcaSpace.lg, end = OrcaSpace.lg, bottom = OrcaSpace.xl),
            verticalArrangement = Arrangement.spacedBy(16.dp),
        ) {
            item {
                Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    Text(
                        text = "对话背景与亚克力风格",
                        style = MaterialTheme.typography.titleMedium.copy(fontWeight = FontWeight.SemiBold),
                        color = MaterialTheme.colorScheme.onSurface,
                    )
                    Text(
                        text = "支持内置渐变、动态流光，或导入相册照片、GIF 动图与短视频，配合亚克力磨砂呈现通透层次。",
                        style = MaterialTheme.typography.bodySmall.copy(lineHeight = 19.sp),
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
            }

            // Airy, fixed-height miniature preview with real breathing room & live acrylic preview
            item {
                WallpaperLivePreviewCard(preferences = preferences)
            }

            // Live Acrylic Glass toggle right below preview for immediate visual feedback
            item {
                Surface(
                    modifier = Modifier.fillMaxWidth(),
                    shape = RoundedCornerShape(16.dp),
                    color = OrcaColors.bgRaised,
                    border = BorderStroke(1.dp, if (preferences.acrylicGlass) OrcaColors.accentBlue.copy(alpha = 0.45f) else OrcaColors.borderSubtle),
                ) {
                    Row(
                        modifier = Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 12.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(12.dp),
                    ) {
                        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                            Text(
                                text = "亚克力玻璃透明风格",
                                style = MaterialTheme.typography.bodyMedium.copy(fontWeight = FontWeight.Medium),
                                color = MaterialTheme.colorScheme.onSurface,
                            )
                            Text(
                                text = "消息气泡、输入框与卡片呈现通透磨砂与高光描边",
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                        }
                        Switch(
                            checked = preferences.acrylicGlass,
                            onCheckedChange = { enabled -> onUpdate { it.copy(acrylicGlass = enabled) } },
                        )
                    }
                }
            }

            if (errorMessage != null) {
                item { OrcaInlineError(errorMessage.orEmpty()) }
            }

            // Custom static / dynamic media picker controls
            item {
                val hasCustomMedia = savedMediaKind != null
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(OrcaSpace.sm),
                ) {
                    OrcaPrimaryButton(
                        label =
                            when {
                                busyImporting -> "正在导入背景…"
                                hasCustomMedia -> "更换照片 / 动态背景"
                                else -> "导入照片 / 动图 / 视频"
                            },
                        enabled = !busyImporting,
                        modifier = Modifier.weight(1f),
                        onClick = {
                            mediaPicker.launch(
                                PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageAndVideo),
                            )
                        },
                    )
                    if (hasCustomMedia) {
                        OrcaSecondaryButton(
                            label = "清除",
                            enabled = !busyImporting,
                            fillWidth = false,
                            onClick = {
                                scope.launch {
                                    withContext(Dispatchers.IO) { store.clear() }
                                    savedMediaKind = null
                                    onUpdate {
                                        it.copy(
                                            wallpaperPreset =
                                                if (it.wallpaperPreset == ChatWallpaperPreset.CUSTOM_PHOTO) {
                                                    ChatWallpaperPreset.NONE
                                                } else {
                                                    it.wallpaperPreset
                                                },
                                            wallpaperKind = CustomWallpaperKind.IMAGE,
                                            wallpaperVersion = 0L,
                                        )
                                    }
                                }
                            },
                        )
                    }
                }
                if (hasCustomMedia && preferences.wallpaperPreset != ChatWallpaperPreset.CUSTOM_PHOTO) {
                    Spacer(Modifier.height(8.dp))
                    OrcaSecondaryButton(
                        label = "重新启用已导入的${savedMediaKind?.label ?: "自定义背景"}",
                        modifier = Modifier.fillMaxWidth(),
                        onClick = {
                            onUpdate {
                                it.copy(
                                    wallpaperPreset = ChatWallpaperPreset.CUSTOM_PHOTO,
                                    wallpaperKind = savedMediaKind ?: CustomWallpaperKind.IMAGE,
                                )
                            }
                        },
                    )
                } else if (hasCustomMedia && preferences.wallpaperPreset == ChatWallpaperPreset.CUSTOM_PHOTO) {
                    Spacer(Modifier.height(6.dp))
                    Text(
                        text = "当前已启用：${savedMediaKind?.label ?: "自定义背景"}（静音循环，切后台自动暂停省电）",
                        style = MaterialTheme.typography.labelSmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
            }

            // Built-in static + dynamic preset cards
            item {
                Text(
                    text = "内置背景主题",
                    style = OrcaType.section,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                Spacer(Modifier.height(10.dp))
                Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    builtinPresets.chunked(3).forEach { rowPresets ->
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.spacedBy(10.dp),
                        ) {
                            rowPresets.forEach { preset ->
                                val active = preferences.wallpaperPreset == preset
                                Surface(
                                    modifier =
                                        Modifier
                                            .weight(1f)
                                            .clip(RoundedCornerShape(14.dp))
                                            .clickable {
                                                onUpdate { it.copy(wallpaperPreset = preset) }
                                            },
                                    shape = RoundedCornerShape(14.dp),
                                    color =
                                        if (active) OrcaColors.accentBlue.copy(alpha = 0.12f)
                                        else OrcaColors.bgRaised,
                                    border =
                                        BorderStroke(
                                            if (active) 1.5.dp else 1.dp,
                                            if (active) OrcaColors.accentBlue else OrcaColors.borderSubtle,
                                        ),
                                ) {
                                    Column(
                                        modifier = Modifier.padding(8.dp),
                                        horizontalAlignment = Alignment.CenterHorizontally,
                                        verticalArrangement = Arrangement.spacedBy(6.dp),
                                    ) {
                                        Box(
                                            modifier =
                                                Modifier
                                                    .fillMaxWidth()
                                                    .height(50.dp)
                                                    .clip(RoundedCornerShape(10.dp))
                                                    .background(MaterialTheme.colorScheme.background),
                                            contentAlignment = Alignment.Center,
                                        ) {
                                            if (preset != ChatWallpaperPreset.NONE) {
                                                PresetWallpaperCanvas(
                                                    preset = preset,
                                                    isLight = LocalAppearance.current.light,
                                                    modifier = Modifier.fillMaxSize(),
                                                )
                                            }
                                            if (preset.animated) {
                                                Surface(
                                                    modifier = Modifier.align(Alignment.TopEnd).padding(4.dp),
                                                    shape = RoundedCornerShape(OrcaRadius.pill),
                                                    color = Color.Black.copy(alpha = 0.44f),
                                                ) {
                                                    Text(
                                                        text = "动态",
                                                        style = MaterialTheme.typography.labelSmall.copy(fontSize = 9.sp),
                                                        color = Color.White,
                                                        modifier = Modifier.padding(horizontal = 5.dp, vertical = 1.dp),
                                                    )
                                                }
                                            }
                                            if (active) {
                                                Surface(
                                                    shape = RoundedCornerShape(OrcaRadius.pill),
                                                    color = OrcaColors.bgPanel.copy(alpha = 0.90f),
                                                ) {
                                                    Box(Modifier.padding(4.dp)) {
                                                        OrcaCheckIcon(OrcaColors.accentBlue, 12.dp)
                                                    }
                                                }
                                            }
                                        }
                                        Text(
                                            text = preset.label,
                                            style = MaterialTheme.typography.labelMedium,
                                            color =
                                                if (active) OrcaColors.accentBlue
                                                else MaterialTheme.colorScheme.onSurface,
                                            textAlign = TextAlign.Center,
                                            maxLines = 1,
                                            overflow = TextOverflow.Ellipsis,
                                        )
                                    }
                                }
                            }
                            repeat(3 - rowPresets.size) { Spacer(Modifier.weight(1f)) }
                        }
                    }
                }
            }

            if (preferences.wallpaperPreset != ChatWallpaperPreset.NONE) {
                item {
                    WallpaperSegmentGroup(
                        title = "背景显色强度",
                        options = WallpaperStrength.entries.map { it to it.label },
                        selected = preferences.wallpaperStrength,
                        onSelect = { next -> onUpdate { it.copy(wallpaperStrength = next) } },
                    )
                }
                item {
                    WallpaperSegmentGroup(
                        title = "背景柔和模糊",
                        options = WallpaperBlur.entries.map { it to it.label },
                        selected = preferences.wallpaperBlur,
                        onSelect = { next -> onUpdate { it.copy(wallpaperBlur = next) } },
                    )
                    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) {
                        Spacer(Modifier.height(4.dp))
                        Text(
                            text = "Android 11 及以下设备会自动以柔和半透遮罩替代实时高斯模糊。",
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun WallpaperLivePreviewCard(preferences: AppearancePreferences) {
    val isLight = LocalAppearance.current.light
    val acrylic = preferences.acrylicGlass
    val colors = MaterialTheme.colorScheme

    val userBg =
        if (acrylic) {
            OrcaColors.surfaceBright.copy(alpha = if (isLight) 0.78f else 0.72f)
        } else {
            OrcaColors.surfaceBright
        }
    val userBorder =
        if (acrylic) BorderStroke(1.dp, acrylicBorderColor()) else null

    val assistantBg =
        when {
            acrylic -> acrylicSurfaceColor(lightAlpha = 0.66f, darkAlpha = 0.54f)
            preferences.wallpaperPreset != ChatWallpaperPreset.NONE -> OrcaColors.bgPanel.copy(alpha = 0.90f)
            else -> OrcaColors.bgPanel
        }
    val assistantBorder =
        BorderStroke(1.dp, if (acrylic) acrylicBorderColor() else OrcaColors.borderSubtle)

    Surface(
        modifier = Modifier.fillMaxWidth().height(206.dp),
        shape = RoundedCornerShape(20.dp),
        color = colors.background,
        border = BorderStroke(1.dp, if (acrylic) acrylicBorderColor() else OrcaColors.borderSubtle),
    ) {
        Box(Modifier.fillMaxSize()) {
            ChatWallpaperLayer(
                preset = preferences.wallpaperPreset,
                strength = preferences.wallpaperStrength,
                blur = preferences.wallpaperBlur,
                version = preferences.wallpaperVersion,
                acrylicGlass = acrylic,
            )
            Column(
                modifier = Modifier.fillMaxSize().padding(horizontal = 20.dp, vertical = 22.dp),
                verticalArrangement = Arrangement.spacedBy(16.dp, Alignment.CenterVertically),
            ) {
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
                    Surface(
                        modifier = Modifier.widthIn(max = 228.dp),
                        shape = RoundedCornerShape(topStart = 18.dp, topEnd = 18.dp, bottomStart = 18.dp, bottomEnd = 6.dp),
                        color = userBg,
                        border = userBorder,
                    ) {
                        Text(
                            text = "帮我检查一下最新提交与单测",
                            style = MaterialTheme.typography.bodySmall.copy(lineHeight = 19.sp),
                            color = OrcaColors.onBright,
                            modifier = Modifier.padding(horizontal = 14.dp, vertical = 9.dp),
                        )
                    }
                }
                Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    Text(
                        text = "AgentHub",
                        style = MaterialTheme.typography.labelSmall,
                        color = colors.onSurfaceVariant,
                        modifier = Modifier.padding(start = 4.dp),
                    )
                    Surface(
                        modifier = Modifier.widthIn(max = 258.dp),
                        shape = RoundedCornerShape(topStart = 6.dp, topEnd = 18.dp, bottomStart = 18.dp, bottomEnd = 18.dp),
                        color = assistantBg,
                        border = assistantBorder,
                    ) {
                        Text(
                            text = "已拉取最新变更，全部单测通过，可以继续下一步。",
                            style = MaterialTheme.typography.bodySmall.copy(lineHeight = 20.sp),
                            color = colors.onSurface,
                            modifier = Modifier.padding(horizontal = 15.dp, vertical = 11.dp),
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun <T> WallpaperSegmentGroup(
    title: String,
    options: List<Pair<T, String>>,
    selected: T,
    onSelect: (T) -> Unit,
) {
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Text(
            text = title,
            style = OrcaType.section,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            options.forEach { (item, label) ->
                val active = item == selected
                Surface(
                    onClick = { onSelect(item) },
                    modifier = Modifier.weight(1f),
                    shape = RoundedCornerShape(OrcaRadius.button),
                    color = if (active) OrcaColors.accentBlue.copy(alpha = 0.14f) else OrcaColors.bgRaised,
                    border = BorderStroke(1.dp, if (active) OrcaColors.accentBlue else OrcaColors.borderSubtle),
                ) {
                    Text(
                        text = label,
                        style = MaterialTheme.typography.labelMedium.copy(
                            fontWeight = if (active) FontWeight.SemiBold else FontWeight.Medium,
                        ),
                        color = if (active) OrcaColors.accentBlue else MaterialTheme.colorScheme.onSurface,
                        textAlign = TextAlign.Center,
                        modifier = Modifier.padding(vertical = 10.dp),
                    )
                }
            }
        }
    }
}
