package com.agentplatform.mobile.ui

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Image
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawWithCache
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.agentplatform.mobile.R
import com.agentplatform.mobile.data.AppIconCategory
import com.agentplatform.mobile.data.AppIconManager
import com.agentplatform.mobile.data.AppIconPreset
import com.agentplatform.mobile.data.AppearanceStore
import com.agentplatform.mobile.data.findActivity
import com.agentplatform.mobile.notify.AgentNotifications

private enum class IconPreviewMask(val label: String, val shape: Shape) {
    SQUIRCLE("圆角", RoundedCornerShape(22.dp)),
    CIRCLE("圆形", CircleShape),
    SQUARE("方角", RoundedCornerShape(10.dp)),
}

/**
 * Interactive app icon background studio (learned from Kyllene): preview any
 * background color or geometric pattern behind AgentHub's 3D cube under
 * different Android launcher masks, then apply atomically via PackageManager.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun AppIconEditorSheet(
    currentIconId: String,
    onApply: (String) -> Unit,
    onDismiss: () -> Unit,
) {
    val context = LocalContext.current
    val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)
    var selectedId by remember(currentIconId) { mutableStateOf(currentIconId) }
    var mask by remember { mutableStateOf(IconPreviewMask.SQUIRCLE) }
    var applyError by remember { mutableStateOf<String?>(null) }
    val activeDesktopIconId = remember(context) { AppIconManager.currentActiveId(context) }
    var pendingDesktopIconId by remember(context) { mutableStateOf(AppearanceStore.loadPendingLauncherIconId(context)) }
    var restartPromptPresetId by remember { mutableStateOf<String?>(null) }
    val selectedPreset = remember(selectedId) { AppIconManager.presetById(selectedId) }
    val colorPresets = remember { AppIconManager.presets.filter { it.category == AppIconCategory.COLORS } }
    val patternPresets = remember { AppIconManager.presets.filter { it.category == AppIconCategory.PATTERNS } }

    ModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = sheetState,
        containerColor = OrcaColors.bgPanel,
        shape = RoundedCornerShape(topStart = 24.dp, topEnd = 24.dp),
    ) {
        LazyColumn(
            modifier = Modifier.fillMaxWidth().navigationBarsPadding(),
            contentPadding = PaddingValues(start = OrcaSpace.lg, end = OrcaSpace.lg, bottom = OrcaSpace.xl),
            verticalArrangement = Arrangement.spacedBy(OrcaSpace.md),
        ) {
            item {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(
                        text = "应用图标",
                        style = MaterialTheme.typography.titleMedium.copy(fontWeight = FontWeight.SemiBold),
                        color = MaterialTheme.colorScheme.onSurface,
                    )
                    OrcaHelpTip(text = "应用内图标与主题色立即生效；桌面图标在切回桌面或重启后切换；通知栏图标由系统固定使用默认图标。")
                }
            }

            // Live hero preview + launcher mask switcher
            item {
                val heroGlowColor =
                    if (selectedPreset.id == "pure_black") Color(0xFF9AA4AE)
                    else selectedPreset.secondaryColor
                Surface(
                    modifier = Modifier.fillMaxWidth(),
                    shape = RoundedCornerShape(20.dp),
                    color = OrcaColors.bgRaised,
                    border = BorderStroke(1.dp, OrcaColors.borderSubtle),
                ) {
                    Column(
                        modifier = Modifier.fillMaxWidth().padding(vertical = 20.dp, horizontal = 16.dp),
                        horizontalAlignment = Alignment.CenterHorizontally,
                        verticalArrangement = Arrangement.spacedBy(12.dp),
                    ) {
                        AppIconPreviewTile(
                            preset = selectedPreset,
                            size = 86.dp,
                            shape = mask.shape,
                            modifier = Modifier.accentGlow(heroGlowColor, alpha = 0.35f, radius = 20.dp),
                        )
                        Text(
                            text = selectedPreset.label,
                            style = MaterialTheme.typography.titleSmall.copy(fontWeight = FontWeight.SemiBold),
                            color = MaterialTheme.colorScheme.onSurface,
                        )
                        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            IconPreviewMask.entries.forEach { itemMask ->
                                val active = mask == itemMask
                                Surface(
                                    onClick = { mask = itemMask },
                                    shape = RoundedCornerShape(OrcaRadius.pill),
                                    color = if (active) OrcaColors.accentBlue.copy(alpha = 0.14f) else OrcaColors.bgPanel,
                                    border = BorderStroke(1.dp, if (active) OrcaColors.accentBlue else OrcaColors.borderSubtle),
                                ) {
                                    Text(
                                        text = itemMask.label,
                                        style = MaterialTheme.typography.labelSmall,
                                        color = if (active) OrcaColors.accentBlue else MaterialTheme.colorScheme.onSurfaceVariant,
                                        modifier = Modifier.padding(horizontal = 12.dp, vertical = 5.dp),
                                    )
                                }
                            }
                        }
                    }
                }
            }

            item {
                Text(
                    text = AppIconCategory.COLORS.label,
                    style = OrcaType.section,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                Spacer(Modifier.height(8.dp))
                IconPresetGrid(
                    presets = colorPresets,
                    selectedId = selectedId,
                    shape = mask.shape,
                    onPick = {
                        selectedId = it.id
                        applyError = null
                    },
                )
            }

            item {
                Text(
                    text = AppIconCategory.PATTERNS.label,
                    style = OrcaType.section,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                Spacer(Modifier.height(8.dp))
                IconPresetGrid(
                    presets = patternPresets,
                    selectedId = selectedId,
                    shape = mask.shape,
                    onPick = {
                        selectedId = it.id
                        applyError = null
                    },
                )
            }

            if (applyError != null) {
                item { OrcaInlineError(applyError.orEmpty()) }
            }

            val pendingPreset =
                pendingDesktopIconId
                    ?.takeIf { AppIconManager.shouldApplyDeferredLauncherIcon(activeDesktopIconId, it) }
                    ?.let(AppIconManager::presetById)
            if (pendingPreset != null) {
                item {
                    Surface(
                        modifier = Modifier.fillMaxWidth(),
                        shape = RoundedCornerShape(14.dp),
                        color = OrcaColors.accentBlue.copy(alpha = 0.10f),
                        border = BorderStroke(1.dp, OrcaColors.accentBlue.copy(alpha = 0.35f)),
                    ) {
                        Row(
                            modifier = Modifier.fillMaxWidth().padding(12.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(10.dp),
                        ) {
                            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                                Text(
                                    text = "桌面图标「${pendingPreset.label}」待生效",
                                    style = MaterialTheme.typography.labelLarge,
                                    color = MaterialTheme.colorScheme.onSurface,
                                )
                                Text(
                                    text = "切回桌面时将自动切换，也可以现在重启立即生效。",
                                    style = MaterialTheme.typography.bodySmall,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                )
                            }
                            OrcaSecondaryButton(
                                label = "立即重启",
                                fillWidth = false,
                                onClick = {
                                    val activity = context.findActivity()
                                    val ok =
                                        if (activity != null) {
                                            AppIconManager.applyIconAndRestart(activity, pendingPreset.id)
                                        } else {
                                            AppIconManager.applyPendingIconIfNeeded(context)
                                        }
                                    if (!ok) {
                                        applyError = "当前设备桌面暂不支持动态切换图标，请稍后重试。"
                                    }
                                },
                            )
                        }
                    }
                }
            }

            item {
                val changed = selectedId != currentIconId
                OrcaPrimaryButton(
                    label = if (changed) "应用「${selectedPreset.label}」图标" else "当前已使用该图标",
                    enabled = changed,
                    onClick = {
                        val needsDesktopSwitch =
                            AppIconManager.shouldApplyDeferredLauncherIcon(activeDesktopIconId, selectedId)
                        AppearanceStore.saveIconSelectionSync(
                            context = context,
                            iconId = selectedId,
                            pendingLauncherIconId = if (needsDesktopSwitch) selectedId else null,
                        )
                        onApply(selectedId)
                        AgentNotifications.refreshActiveNotifications(context, selectedId)
                        pendingDesktopIconId = if (needsDesktopSwitch) selectedId else null
                        if (needsDesktopSwitch) {
                            restartPromptPresetId = selectedId
                        } else {
                            onDismiss()
                        }
                    },
                )
            }
        }
    }

    val promptId = restartPromptPresetId
    if (promptId != null) {
        val promptPreset = AppIconManager.presetById(promptId)
        AlertDialog(
            onDismissRequest = {
                restartPromptPresetId = null
                onDismiss()
            },
            title = { Text("已切换为「${promptPreset.label}」") },
            text = {
                Text(
                    "应用内图标已更新。\n\n" +
                        "更换桌面图标需要重启应用，你可以切回桌面时自动切换，或现在立即重启。",
                )
            },
            confirmButton = {
                TextButton(
                    onClick = {
                        restartPromptPresetId = null
                        onDismiss()
                    },
                ) {
                    Text("切回桌面时生效")
                }
            },
            dismissButton = {
                TextButton(
                    onClick = {
                        restartPromptPresetId = null
                        val activity = context.findActivity()
                        val ok =
                            if (activity != null) {
                                AppIconManager.applyIconAndRestart(activity, promptPreset.id)
                            } else {
                                AppIconManager.applyPendingIconIfNeeded(context)
                            }
                        if (!ok) {
                            applyError = "当前设备桌面暂不支持动态切换图标，请稍后重试。"
                        }
                    },
                ) {
                    Text("立即重启")
                }
            },
        )
    }
}

@Composable
private fun IconPresetGrid(
    presets: List<AppIconPreset>,
    selectedId: String,
    shape: Shape,
    onPick: (AppIconPreset) -> Unit,
) {
    Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
        presets.chunked(3).forEach { rowItems ->
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                rowItems.forEach { preset ->
                    val active = preset.id == selectedId
                    Surface(
                        modifier =
                            Modifier
                                .weight(1f)
                                .clip(RoundedCornerShape(16.dp))
                                .clickable { onPick(preset) },
                        shape = RoundedCornerShape(16.dp),
                        color = if (active) OrcaColors.accentBlue.copy(alpha = 0.12f) else OrcaColors.bgRaised.copy(alpha = 0.6f),
                        border = BorderStroke(if (active) 1.5.dp else 1.dp, if (active) OrcaColors.accentBlue else OrcaColors.borderSubtle),
                    ) {
                        Column(
                            modifier = Modifier.padding(vertical = 12.dp, horizontal = 6.dp),
                            horizontalAlignment = Alignment.CenterHorizontally,
                            verticalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            AppIconPreviewTile(preset = preset, size = 50.dp, shape = shape)
                            Text(
                                text = preset.label,
                                style = MaterialTheme.typography.labelMedium,
                                color = if (active) OrcaColors.accentBlue else MaterialTheme.colorScheme.onSurface,
                                textAlign = TextAlign.Center,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                        }
                    }
                }
                repeat(3 - rowItems.size) { Spacer(Modifier.weight(1f)) }
            }
        }
    }
}

@Composable
internal fun AppIconPreviewTile(
    preset: AppIconPreset,
    size: Dp,
    modifier: Modifier = Modifier,
    shape: Shape = RoundedCornerShape(14.dp),
) {
    Box(
        modifier = modifier.size(size).clip(shape),
        contentAlignment = Alignment.Center,
    ) {
        Box(
            modifier =
                Modifier
                    .matchParentSize()
                    .drawWithCache {
                        val bgBrush = Brush.verticalGradient(listOf(preset.secondaryColor, preset.primaryColor))
                        val prismPath =
                            if (preset.patternKind == "prism") {
                                Path().apply {
                                    moveTo(0f, 0f)
                                    lineTo(this@drawWithCache.size.width * 0.72f, 0f)
                                    lineTo(this@drawWithCache.size.width * 0.25f, this@drawWithCache.size.height)
                                    lineTo(0f, this@drawWithCache.size.height)
                                    close()
                                }
                            } else {
                                null
                            }
                        val gridStrokePx = 1.dp.toPx()
                        val orbitOuter = Stroke(1.2.dp.toPx())
                        val orbitInner = Stroke(1.dp.toPx())
                        onDrawBehind {
                            drawRect(brush = bgBrush)
                            when (preset.patternKind) {
                                "grid" -> {
                                    val step = this.size.width / 5f
                                    for (i in 1..4) {
                                        drawLine(Color.White.copy(alpha = 0.14f), Offset(step * i, 0f), Offset(step * i, this.size.height), strokeWidth = gridStrokePx)
                                        drawLine(Color.White.copy(alpha = 0.14f), Offset(0f, step * i), Offset(this.size.width, step * i), strokeWidth = gridStrokePx)
                                    }
                                }
                                "orbit" -> {
                                    drawCircle(preset.secondaryColor.copy(alpha = 0.40f), radius = this.size.minDimension * 0.36f, style = orbitOuter)
                                    drawCircle(Color(0xFF73CD94).copy(alpha = 0.32f), radius = this.size.minDimension * 0.24f, style = orbitInner)
                                }
                                "prism" -> {
                                    if (prismPath != null) drawPath(prismPath, Color(0xFF3A8F6E).copy(alpha = 0.35f))
                                }
                            }
                        }
                    },
        )
        Image(
            painter = painterResource(id = R.drawable.ic_launcher_brand_foreground),
            contentDescription = null,
            contentScale = ContentScale.Fit,
            modifier = Modifier.size(size * 0.78f),
        )
    }
}
