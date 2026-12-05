package com.agentplatform.mobile.ui

import android.Manifest
import android.content.ActivityNotFoundException
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import com.agentplatform.mobile.notify.AgentNotifications
import com.agentplatform.mobile.notify.NotificationSettings
import com.agentplatform.mobile.notify.formatMinuteOfDay
import com.agentplatform.mobile.notify.validateNtfyServer
import com.agentplatform.mobile.notify.validateNtfyToken
import com.agentplatform.mobile.notify.validateNtfyTopic

/**
 * Notification, quiet-hours, background monitor, and optional ntfy push sheet.
 */
@Composable
internal fun NotificationSettingsBody(
    settings: NotificationSettings,
    onUpdate: ((NotificationSettings) -> NotificationSettings) -> Unit,
    showTitle: Boolean = false,
    modifier: Modifier = Modifier,
) {
    val context = LocalContext.current
    val lifecycleOwner = LocalLifecycleOwner.current
    var hasPermission by remember { mutableStateOf(AgentNotifications.hasNotificationPermission(context)) }
    var headsUpReady by remember { mutableStateOf(AgentNotifications.channelHeadsUpReady(context)) }
    var testStatus by remember { mutableStateOf<String?>(null) }
    var pendingAction by remember { mutableStateOf<(() -> Unit)?>(null) }
    var backgroundSettingsUnavailable by remember { mutableStateOf(false) }

    // Buffered ntfy draft inputs so typing never starts FGS or subscribes to partial public topics.
    var ntfyServerDraft by remember(settings.ntfyServer) { mutableStateOf(settings.ntfyServer) }
    var ntfyTopicDraft by remember(settings.ntfyTopic) { mutableStateOf(settings.ntfyTopic) }
    var ntfyTokenDraft by remember(settings.ntfyToken) { mutableStateOf(settings.ntfyToken) }
    var ntfyValidationError by remember { mutableStateOf<String?>(null) }
    var ntfySavedNotice by remember { mutableStateOf<String?>(null) }

    DisposableEffect(lifecycleOwner) {
        val observer =
            LifecycleEventObserver { _, event ->
                if (event == Lifecycle.Event.ON_RESUME) {
                    hasPermission = AgentNotifications.hasNotificationPermission(context)
                    headsUpReady = AgentNotifications.channelHeadsUpReady(context)
                }
            }
        lifecycleOwner.lifecycle.addObserver(observer)
        onDispose { lifecycleOwner.lifecycle.removeObserver(observer) }
    }

    val permissionLauncher =
        rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
            hasPermission = granted || AgentNotifications.hasNotificationPermission(context)
            val followUp = pendingAction
            pendingAction = null
            if (hasPermission) {
                followUp?.invoke()
            } else {
                testStatus = "未授予系统通知权限，请在系统设置中允许 AgentHub 发送通知。"
            }
        }

    fun ensurePermissionThen(action: () -> Unit) {
        if (AgentNotifications.hasNotificationPermission(context)) {
            hasPermission = true
            action()
        } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            pendingAction = action
            permissionLauncher.launch(Manifest.permission.POST_NOTIFICATIONS)
        } else {
            action()
        }
    }

    LazyColumn(
        modifier = modifier,
        contentPadding = PaddingValues(start = 20.dp, end = 20.dp, top = 8.dp, bottom = 28.dp),
        verticalArrangement = Arrangement.spacedBy(OrcaSpace.md),
    ) {
        if (showTitle) {
            item {
                Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                    Text(
                        text = "通知与提醒",
                        style = MaterialTheme.typography.titleMedium.copy(fontWeight = FontWeight.SemiBold),
                        color = MaterialTheme.colorScheme.onSurface,
                    )
                    Text(
                        text = "支持在通知栏直接批准/拒绝操作与快速回复；当前正在查看的会话会自动静音。",
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
            }
        } else {
            item {
                Text(
                    text = "支持在通知栏直接批准/拒绝操作与快速回复；当前正在查看的会话会自动静音。",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        }

            if (!hasPermission) {
                item {
                    Surface(
                        modifier = Modifier.fillMaxWidth(),
                        shape = RoundedCornerShape(14.dp),
                        color = OrcaColors.accentAmber.copy(alpha = 0.12f),
                        border = BorderStroke(1.dp, OrcaColors.accentAmber.copy(alpha = 0.45f)),
                    ) {
                        Row(
                            modifier = Modifier.fillMaxWidth().padding(12.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(10.dp),
                        ) {
                            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                                Text(
                                    text = "尚未开启系统通知权限",
                                    style = MaterialTheme.typography.titleSmall,
                                    color = MaterialTheme.colorScheme.onSurface,
                                )
                                Text(
                                    text = "允许后可在锁屏和通知栏查看电脑端审批与回复提醒。",
                                    style = MaterialTheme.typography.bodySmall,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                )
                            }
                            OrcaSecondaryButton(
                                label = "授权",
                                fillWidth = false,
                                onClick = { ensurePermissionThen { testStatus = "通知权限已开启。" } },
                            )
                        }
                    }
                }
            }

            item {
                Text(
                    text = "提醒类型",
                    style = OrcaType.section,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                Spacer(Modifier.height(6.dp))
                OrcaListGroup {
                    OrcaSwitchRow(
                        title = "审批与提问请求",
                        subtitle = "电脑端等待授权放行或回答问题时高优先级提醒，支持解锁后直接批准",
                        checked = settings.notifyApprovals,
                        onCheckedChange = { enabled ->
                            if (enabled) ensurePermissionThen { onUpdate { it.copy(notifyApprovals = true) } }
                            else onUpdate { it.copy(notifyApprovals = false) }
                        },
                    )
                    OrcaRowDivider()
                    OrcaSwitchRow(
                        title = "任务完成与回复",
                        subtitle = "Agent 完成一轮任务后提醒，支持通知栏直接快速回复指令",
                        checked = settings.notifyReplies,
                        onCheckedChange = { enabled ->
                            if (enabled) ensurePermissionThen { onUpdate { it.copy(notifyReplies = true) } }
                            else onUpdate { it.copy(notifyReplies = false) }
                        },
                    )
                    OrcaRowDivider()
                    OrcaSwitchRow(
                        title = "执行异常与断线",
                        subtitle = "任务出错或连接中断时立即提醒",
                        checked = settings.notifyErrors,
                        onCheckedChange = { enabled ->
                            if (enabled) ensurePermissionThen { onUpdate { it.copy(notifyErrors = true) } }
                            else onUpdate { it.copy(notifyErrors = false) }
                        },
                    )
                    OrcaRowDivider()
                    OrcaSwitchRow(
                        title = "应用内顶部悬浮提醒",
                        subtitle = "停留在其他页面时，以轻量横幅提示其他会话动态",
                        checked = settings.inAppBanner,
                        onCheckedChange = { enabled -> onUpdate { it.copy(inAppBanner = enabled) } },
                    )
                    OrcaRowDivider()
                    OrcaSwitchRow(
                        title = "后台实时守护",
                        subtitle = "应用在后台时保持连接，接收审批与完成提醒",
                        checked = settings.backgroundMonitor,
                        onCheckedChange = { enabled ->
                            if (enabled) ensurePermissionThen { onUpdate { it.copy(backgroundMonitor = true) } }
                            else onUpdate { it.copy(backgroundMonitor = false) }
                        },
                    )
                    if (settings.backgroundMonitor) {
                        OrcaRowDivider()
                        Column(
                            modifier = Modifier.fillMaxWidth().padding(OrcaSpace.rowH),
                            verticalArrangement = Arrangement.spacedBy(OrcaSpace.sm),
                        ) {
                            Text(
                                text =
                                    if (!headsUpReady) {
                                        "系统当前限制了高优先级提醒：请在系统通知管理中开启「悬浮通知 / 横幅」「声音与震动」，并在耗电设置中允许后台运行。"
                                    } else {
                                        "若在刷视频等其他应用顶部未弹出横幅，请在系统通知管理中开启「悬浮通知 / 横幅」「锁屏通知」，并在耗电设置中允许后台运行。"
                                    },
                                style = MaterialTheme.typography.bodySmall,
                                color =
                                    if (!headsUpReady) OrcaColors.accentAmber
                                    else MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                            Row(horizontalArrangement = Arrangement.spacedBy(OrcaSpace.sm)) {
                                OrcaSecondaryButton(
                                    label = "通知与横幅设置",
                                    fillWidth = false,
                                    onClick = {
                                        val notifIntent = Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).apply {
                                            putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName)
                                        }
                                        val fallbackIntent = Intent(
                                            Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                                            Uri.fromParts("package", context.packageName, null),
                                        )
                                        try {
                                            context.startActivity(notifIntent)
                                        } catch (_: ActivityNotFoundException) {
                                            try {
                                                context.startActivity(fallbackIntent)
                                            } catch (_: ActivityNotFoundException) {
                                                backgroundSettingsUnavailable = true
                                            }
                                        }
                                    },
                                )
                                OrcaSecondaryButton(
                                    label = "后台耗电设置",
                                    fillWidth = false,
                                    onClick = {
                                        val intent = Intent(
                                            Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                                            Uri.fromParts("package", context.packageName, null),
                                        )
                                        try {
                                            context.startActivity(intent)
                                        } catch (_: ActivityNotFoundException) {
                                            backgroundSettingsUnavailable = true
                                        }
                                    },
                                )
                            }
                            if (backgroundSettingsUnavailable) {
                                OrcaInlineError("请在系统设置的应用列表中打开 AgentHub 的通知与耗电管理。")
                            }
                        }
                    }
                }
            }

            // Quiet hours
            item {
                Text(
                    text = "免打扰时段",
                    style = OrcaType.section,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                Spacer(Modifier.height(6.dp))
                OrcaListGroup {
                    OrcaSwitchRow(
                        title = "开启夜间免打扰",
                        subtitle =
                            if (settings.quietHoursEnabled) {
                                "每日 ${formatMinuteOfDay(settings.quietFromMinute)} – ${formatMinuteOfDay(settings.quietUntilMinute)} 暂停推送"
                            } else {
                                "在设定时间段内自动静默所有推送与悬浮提醒"
                            },
                        checked = settings.quietHoursEnabled,
                        onCheckedChange = { enabled -> onUpdate { it.copy(quietHoursEnabled = enabled) } },
                    )
                    if (settings.quietHoursEnabled) {
                        OrcaRowDivider()
                        Column(
                            modifier = Modifier.fillMaxWidth().padding(OrcaSpace.rowH),
                            verticalArrangement = Arrangement.spacedBy(10.dp),
                        ) {
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.spacedBy(8.dp),
                            ) {
                                QuietTimeStepper(
                                    label = "开始时间",
                                    minuteOfDay = settings.quietFromMinute,
                                    onDelta = { delta ->
                                        onUpdate { it.copy(quietFromMinute = (it.quietFromMinute + delta).mod(1440)) }
                                    },
                                    modifier = Modifier.weight(1f),
                                )
                                QuietTimeStepper(
                                    label = "结束时间",
                                    minuteOfDay = settings.quietUntilMinute,
                                    onDelta = { delta ->
                                        onUpdate { it.copy(quietUntilMinute = (it.quietUntilMinute + delta).mod(1440)) }
                                    },
                                    modifier = Modifier.weight(1f),
                                )
                            }
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.spacedBy(6.dp),
                            ) {
                                listOf(
                                    Triple("22:00–07:00", 22 * 60, 7 * 60),
                                    Triple("23:00–08:00", 23 * 60, 8 * 60),
                                    Triple("00:00–08:00", 0, 8 * 60),
                                ).forEach { (label, fromMin, untilMin) ->
                                    val active = settings.quietFromMinute == fromMin && settings.quietUntilMinute == untilMin
                                    Surface(
                                        onClick = {
                                            onUpdate { it.copy(quietFromMinute = fromMin, quietUntilMinute = untilMin) }
                                        },
                                        modifier = Modifier.weight(1f),
                                        shape = RoundedCornerShape(OrcaRadius.pill),
                                        color = if (active) OrcaColors.accentBlue.copy(alpha = 0.14f) else OrcaColors.bgRaised,
                                        border = BorderStroke(1.dp, if (active) OrcaColors.accentBlue else OrcaColors.borderSubtle),
                                    ) {
                                        Text(
                                            text = label,
                                            style = MaterialTheme.typography.labelSmall,
                                            color = if (active) OrcaColors.accentBlue else MaterialTheme.colorScheme.onSurfaceVariant,
                                            textAlign = TextAlign.Center,
                                            maxLines = 1,
                                            overflow = TextOverflow.Ellipsis,
                                            modifier = Modifier.padding(horizontal = 4.dp, vertical = 6.dp),
                                        )
                                    }
                                }
                            }
                        }
                    }
                }
            }

            // Optional ntfy listener (explicit Save & Connect — never triggers per keystroke)
            item {
                Text(
                    text = "第三方外部推送（ntfy，可选）",
                    style = OrcaType.section,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                Spacer(Modifier.height(6.dp))
                OrcaListGroup {
                    OrcaSwitchRow(
                        title = "启用 ntfy 频道订阅",
                        subtitle = "配合自建或 ntfy.sh 频道接收跨设备 Webhook 推送",
                        checked = settings.ntfyEnabled,
                        onCheckedChange = { enabled ->
                            ntfyValidationError = null
                            ntfySavedNotice = null
                            if (enabled) ensurePermissionThen { onUpdate { it.copy(ntfyEnabled = true) } }
                            else onUpdate { it.copy(ntfyEnabled = false) }
                        },
                    )
                    if (settings.ntfyEnabled) {
                        OrcaRowDivider()
                        Column(
                            modifier = Modifier.fillMaxWidth().padding(OrcaSpace.rowH),
                            verticalArrangement = Arrangement.spacedBy(OrcaSpace.sm),
                        ) {
                            GatewayField(
                                value = ntfyServerDraft,
                                onValueChange = {
                                    ntfyServerDraft = it
                                    ntfyValidationError = null
                                    ntfySavedNotice = null
                                },
                                label = "ntfy 服务地址（HTTPS）",
                                placeholder = "https://ntfy.sh",
                            )
                            GatewayField(
                                value = ntfyTopicDraft,
                                onValueChange = {
                                    ntfyTopicDraft = it
                                    ntfyValidationError = null
                                    ntfySavedNotice = null
                                },
                                label = "订阅主题（Topic）",
                                placeholder = "建议使用随机长主题名防碰撞",
                            )
                            GatewayField(
                                value = ntfyTokenDraft,
                                onValueChange = {
                                    ntfyTokenDraft = it
                                    ntfyValidationError = null
                                    ntfySavedNotice = null
                                },
                                label = "访问令牌（可选，加密存储）",
                                placeholder = "tk_...",
                                secret = true,
                            )
                            if (ntfyValidationError != null) {
                                OrcaInlineError(ntfyValidationError.orEmpty())
                            }
                            if (ntfySavedNotice != null) {
                                Text(
                                    text = ntfySavedNotice.orEmpty(),
                                    style = MaterialTheme.typography.bodySmall,
                                    color = OrcaColors.accentGreen,
                                )
                            }
                            OrcaSecondaryButton(
                                label = "保存并连接 ntfy",
                                modifier = Modifier.fillMaxWidth(),
                                onClick = {
                                    val err =
                                        validateNtfyServer(ntfyServerDraft)
                                            ?: validateNtfyTopic(ntfyTopicDraft)
                                            ?: validateNtfyToken(ntfyTokenDraft)
                                    if (err != null) {
                                        ntfyValidationError = err
                                        return@OrcaSecondaryButton
                                    }
                                    ntfyValidationError = null
                                    ensurePermissionThen {
                                        onUpdate {
                                            it.copy(
                                                ntfyEnabled = true,
                                                ntfyServer = ntfyServerDraft.trim().trimEnd('/'),
                                                ntfyTopic = ntfyTopicDraft.trim(),
                                                ntfyToken = ntfyTokenDraft.trim(),
                                            )
                                        }
                                        ntfySavedNotice = "配置已加密保存并开始订阅。"
                                    }
                                },
                            )
                        }
                    }
                }
            }

            // Test notification
            item {
                if (testStatus != null) {
                    Text(
                        text = testStatus.orEmpty(),
                        style = MaterialTheme.typography.bodySmall,
                        color = OrcaColors.accentBlue,
                        modifier = Modifier.padding(bottom = 6.dp),
                    )
                }
                OrcaPrimaryButton(
                    label = "发送测试通知",
                    modifier = Modifier.fillMaxWidth(),
                    onClick = {
                        ensurePermissionThen {
                            val ok = AgentNotifications.sendTestNotification(context)
                            testStatus =
                                if (ok) "测试通知已发出，请查看系统通知栏。"
                                else "发送失败，请检查系统通知权限是否已开启。"
                        }
                    },
                )
            }
        }
}

@Composable
private fun QuietTimeStepper(
    label: String,
    minuteOfDay: Int,
    onDelta: (Int) -> Unit,
    modifier: Modifier = Modifier,
) {
    Surface(
        modifier = modifier,
        shape = RoundedCornerShape(OrcaRadius.button),
        color = OrcaColors.bgRaised,
        border = BorderStroke(1.dp, OrcaColors.borderSubtle),
    ) {
        Column(
            modifier = Modifier.padding(horizontal = 8.dp, vertical = 8.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            Text(
                text = label,
                style = MaterialTheme.typography.labelSmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                Surface(
                    onClick = { onDelta(-30) },
                    shape = RoundedCornerShape(8.dp),
                    color = OrcaColors.bgPanel,
                    border = BorderStroke(1.dp, OrcaColors.borderSubtle),
                ) {
                    Text(
                        text = "−",
                        style = MaterialTheme.typography.labelLarge,
                        modifier = Modifier.padding(horizontal = 8.dp, vertical = 4.dp),
                    )
                }
                Text(
                    text = formatMinuteOfDay(minuteOfDay),
                    style = OrcaType.mono.copy(fontWeight = FontWeight.SemiBold),
                    color = MaterialTheme.colorScheme.onSurface,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    softWrap = false,
                )
                Surface(
                    onClick = { onDelta(30) },
                    shape = RoundedCornerShape(8.dp),
                    color = OrcaColors.bgPanel,
                    border = BorderStroke(1.dp, OrcaColors.borderSubtle),
                ) {
                    Text(
                        text = "+",
                        style = MaterialTheme.typography.labelLarge,
                        modifier = Modifier.padding(horizontal = 8.dp, vertical = 4.dp),
                    )
                }
            }
        }
    }
}
