package com.agentplatform.mobile.ui

import android.Manifest
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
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
import com.agentplatform.mobile.AgentHubApplication
import com.agentplatform.mobile.notify.AgentMonitorService
import com.agentplatform.mobile.notify.AgentNotifications
import com.agentplatform.mobile.data.findActivity
import com.agentplatform.mobile.notify.FcmPushManager
import com.agentplatform.mobile.notify.NotificationChannelDiagnostics
import com.agentplatform.mobile.notify.NotificationPrefsStore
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
    var batteryIgnored by remember { mutableStateOf(NotificationChannelDiagnostics.isIgnoringBatteryOptimizations(context)) }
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
                    batteryIgnored = NotificationChannelDiagnostics.isIgnoringBatteryOptimizations(context)
                }
            }
        lifecycleOwner.lifecycle.addObserver(observer)
        onDispose { lifecycleOwner.lifecycle.removeObserver(observer) }
    }

    var settingsPromptedBefore by remember { mutableStateOf(false) }

    fun openSystemNotificationSettings() {
        val notifIntent = Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).apply {
            putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName)
        }
        val fallbackIntent = Intent(
            Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
            Uri.fromParts("package", context.packageName, null),
        )
        runCatching { context.startActivity(notifIntent) }
            .onFailure { runCatching { context.startActivity(fallbackIntent) } }
    }

    val permissionLauncher =
        rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
            hasPermission = granted || AgentNotifications.hasNotificationPermission(context)
            val app = context.applicationContext as? AgentHubApplication
            val store = app?.notificationPrefsStore ?: NotificationPrefsStore(context.applicationContext)
            val followUp = pendingAction
            pendingAction = null
            if (hasPermission) {
                store.setNotificationPermissionPermanentlyDenied(false)
                AgentNotifications.ensureChannels(context)
                AgentMonitorService.sync(context, settings)
                if (app?.controller?.state?.signedIn == true) {
                    FcmPushManager.syncRegistration(context, app.controller.state.config, settings, force = true)
                }
                followUp?.invoke()
            } else {
                val canAskAgain =
                    Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
                        context.findActivity()
                            ?.shouldShowRequestPermissionRationale(Manifest.permission.POST_NOTIFICATIONS) == true
                if (settingsPromptedBefore && !canAskAgain) {
                    store.setNotificationPermissionPermanentlyDenied(true)
                }
                testStatus = "未授予系统通知权限，请在系统设置中允许 AgentHub 发送通知。"
            }
        }

    fun ensurePermissionThen(action: () -> Unit) {
        if (AgentNotifications.hasNotificationPermission(context)) {
            hasPermission = true
            action()
        } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            val store =
                (context.applicationContext as? AgentHubApplication)?.notificationPrefsStore
                    ?: NotificationPrefsStore(context.applicationContext)
            val canShowRationale =
                context.findActivity()
                    ?.shouldShowRequestPermissionRationale(Manifest.permission.POST_NOTIFICATIONS) == true
            if (store.isNotificationPermissionPermanentlyDenied() && !canShowRationale) {
                openSystemNotificationSettings()
                testStatus = "请在系统设置中开启通知权限后返回。"
                return
            }
            pendingAction = action
            settingsPromptedBefore = store.hasPromptedNotificationPermission()
            store.markNotificationPermissionPrompted()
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
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(
                        text = "通知与提醒",
                        style = MaterialTheme.typography.titleMedium.copy(fontWeight = FontWeight.SemiBold),
                        color = MaterialTheme.colorScheme.onSurface,
                    )
                    OrcaHelpTip(text = "支持在通知栏直接批准或快速回复；当前正在查看的会话会自动静音。")
                }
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
                            Text(
                                text = "尚未开启系统通知权限",
                                style = MaterialTheme.typography.titleSmall,
                                color = MaterialTheme.colorScheme.onSurface,
                                modifier = Modifier.weight(1f),
                            )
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
                FcmPushSettingsSection(
                    settings = settings,
                    ensurePermissionThen = ::ensurePermissionThen,
                    onUpdate = onUpdate,
                )
            }

            item {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(
                        text = "横幅与后台权限",
                        style = OrcaType.section,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                    OrcaHelpTip(text = "国产系统侧载应用可能默认关闭悬浮通知或设为静默，点击直达系统设置开启悬浮通知、响铃及允许后台高耗电与自启动。")
                }
                Spacer(Modifier.height(6.dp))
                OrcaListGroup {
                    OrcaRow(
                        title = "横幅弹窗与铃声设置",
                        statusColor = if (hasPermission && !headsUpReady) OrcaColors.accentAmber else null,
                        statusText = if (hasPermission && !headsUpReady) "静默中 · 去开启" else "悬浮通知与提示音",
                        onClick = {
                            if (!NotificationChannelDiagnostics.openAlertChannelOrAppSettings(context)) {
                                backgroundSettingsUnavailable = true
                            }
                        },
                    )
                    OrcaRowDivider()
                    OrcaRow(
                        title = "忽略电池优化",
                        statusColor = if (!batteryIgnored) OrcaColors.accentAmber else null,
                        statusText = if (batteryIgnored) "已放行" else "去开启",
                        onClick = {
                            if (!NotificationChannelDiagnostics.requestIgnoreBatteryOptimizations(context)) {
                                backgroundSettingsUnavailable = true
                            }
                        },
                    )
                    OrcaRowDivider()
                    OrcaRow(
                        title = "后台耗电与自启动",
                        onClick = {
                            if (!NotificationChannelDiagnostics.openOemBackgroundPowerSettings(context)) {
                                backgroundSettingsUnavailable = true
                            }
                        },
                    )
                    if (backgroundSettingsUnavailable) {
                        OrcaRowDivider()
                        Box(Modifier.padding(horizontal = OrcaSpace.rowH, vertical = 8.dp)) {
                            OrcaInlineError("请在系统设置中打开 AgentHub 的悬浮通知、响铃与后台耗电权限。")
                        }
                    }
                }
            }

            item {
                Text(
                    text = "提醒内容",
                    style = OrcaType.section,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                Spacer(Modifier.height(6.dp))
                OrcaListGroup {
                    OrcaSwitchRow(
                        title = "审批与提问",
                        helpText = "电脑端等待授权放行或回答问题时高优先级提醒，支持在通知栏直接批准。",
                        checked = settings.notifyApprovals,
                        onCheckedChange = { enabled ->
                            if (enabled) ensurePermissionThen { onUpdate { it.copy(notifyApprovals = true) } }
                            else onUpdate { it.copy(notifyApprovals = false) }
                        },
                    )
                    OrcaRowDivider()
                    OrcaSwitchRow(
                        title = "任务完成",
                        helpText = "任务完成后提醒，支持在通知栏直接快速回复；正在查看的会话会自动静音。",
                        checked = settings.notifyReplies,
                        onCheckedChange = { enabled ->
                            if (enabled) ensurePermissionThen { onUpdate { it.copy(notifyReplies = true) } }
                            else onUpdate { it.copy(notifyReplies = false) }
                        },
                    )
                    OrcaRowDivider()
                    OrcaSwitchRow(
                        title = "执行异常",
                        checked = settings.notifyErrors,
                        onCheckedChange = { enabled ->
                            if (enabled) ensurePermissionThen { onUpdate { it.copy(notifyErrors = true) } }
                            else onUpdate { it.copy(notifyErrors = false) }
                        },
                    )
                    OrcaRowDivider()
                    OrcaSwitchRow(
                        title = "应用内横幅",
                        checked = settings.inAppBanner,
                        onCheckedChange = { enabled -> onUpdate { it.copy(inAppBanner = enabled) } },
                    )
                }
            }

            // Quiet hours
            item {
                Text(
                    text = "免打扰",
                    style = OrcaType.section,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                Spacer(Modifier.height(6.dp))
                OrcaListGroup {
                    OrcaSwitchRow(
                        title = "夜间免打扰",
                        statusText =
                            if (settings.quietHoursEnabled) {
                                "${formatMinuteOfDay(settings.quietFromMinute)}–${formatMinuteOfDay(settings.quietUntilMinute)}"
                            } else {
                                null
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

            // Fallback delivery channels
            item {
                Text(
                    text = "备选通道",
                    style = OrcaType.section,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                Spacer(Modifier.height(6.dp))
                OrcaListGroup {
                    OrcaSwitchRow(
                        title = "后台常驻守护",
                        helpText = "无法使用系统推送时的备选方案，会在通知栏保留常驻状态条以维持后台连接。",
                        checked = settings.backgroundMonitor,
                        onCheckedChange = { enabled ->
                            if (enabled) ensurePermissionThen { onUpdate { it.copy(backgroundMonitor = true) } }
                            else onUpdate { it.copy(backgroundMonitor = false) }
                        },
                    )

                    OrcaRowDivider()
                    OrcaSwitchRow(
                        title = "ntfy 频道订阅",
                        helpText = "订阅自建或公共 ntfy 频道，接收跨设备外部推送。",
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
                                label = "服务地址",
                                placeholder = "https://ntfy.sh",
                            )
                            GatewayField(
                                value = ntfyTopicDraft,
                                onValueChange = {
                                    ntfyTopicDraft = it
                                    ntfyValidationError = null
                                    ntfySavedNotice = null
                                },
                                label = "订阅主题",
                                placeholder = "建议使用随机长主题名防碰撞",
                            )
                            GatewayField(
                                value = ntfyTokenDraft,
                                onValueChange = {
                                    ntfyTokenDraft = it
                                    ntfyValidationError = null
                                    ntfySavedNotice = null
                                },
                                label = "访问令牌",
                                placeholder = "可选，加密存储",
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
                                label = "保存并连接",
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

            // Local test notification direct-action row
            item {
                OrcaListGroup {
                    OrcaRow(
                        title = "发送本地测试通知",
                        titleColor = OrcaColors.accentBlue,
                        onClick = {
                            ensurePermissionThen {
                                val ok = AgentNotifications.sendTestNotification(context)
                                testStatus =
                                    if (ok) "测试通知已发出。"
                                    else "发送失败，请检查系统通知权限。"
                            }
                        },
                    )
                    if (testStatus != null) {
                        OrcaRowDivider()
                        Text(
                            text = testStatus.orEmpty(),
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            modifier = Modifier.fillMaxWidth().padding(horizontal = OrcaSpace.rowH, vertical = 10.dp),
                        )
                    }
                }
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

