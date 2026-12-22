package com.agentplatform.mobile.ui

import android.Manifest
import android.os.Build
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.app.NotificationManagerCompat
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import com.agentplatform.mobile.AgentHubApplication
import com.agentplatform.mobile.data.AppConfig
import com.agentplatform.mobile.data.findActivity
import com.agentplatform.mobile.notify.AgentMonitorService
import com.agentplatform.mobile.notify.AgentNotifications
import com.agentplatform.mobile.notify.FcmPushManager
import com.agentplatform.mobile.notify.NotificationChannelDiagnostics
import com.agentplatform.mobile.notify.NotificationPrefsStore
import com.agentplatform.mobile.notify.NotificationSettings
import com.agentplatform.mobile.notify.StartupProactivePermissionStep

/**
 * Proactively checks and requests notification permission, 1-tap battery optimization exemption,
 * and floating banner / ringtone readiness on startup and resume, while syncing
 * [AgentMonitorService] and [FcmPushManager].
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun SyncNotificationsAndPermissionEffect(
    signedIn: Boolean,
    config: AppConfig?,
    settings: NotificationSettings,
) {
    val context = LocalContext.current
    val lifecycleOwner = LocalLifecycleOwner.current
    val latestSignedIn by rememberUpdatedState(signedIn)
    val latestConfig by rememberUpdatedState(config)
    val latestSettings by rememberUpdatedState(settings)

    var requestedRuntimeThisLaunch by rememberSaveable { mutableStateOf(false) }
    var requestedBatteryThisLaunch by rememberSaveable { mutableStateOf(false) }
    var snoozedNotifThisLaunch by rememberSaveable { mutableStateOf(false) }
    var snoozedHeadsUpThisLaunch by rememberSaveable { mutableStateOf(false) }
    var promptedBeforeThisRequest by remember { mutableStateOf(false) }
    var activeStep by remember { mutableStateOf(StartupProactivePermissionStep.NONE) }
    var batteryIgnored by remember {
        mutableStateOf(NotificationChannelDiagnostics.isIgnoringBatteryOptimizations(context))
    }

    val store = remember(context) {
        (context.applicationContext as? AgentHubApplication)?.notificationPrefsStore
            ?: NotificationPrefsStore(context.applicationContext)
    }

    lateinit var evaluatePermissions: () -> Unit

    val permissionLauncher =
        rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
            if (granted) {
                store.setNotificationPermissionPermanentlyDenied(false)
                AgentNotifications.ensureChannels(context)
                if (latestSignedIn) {
                    AgentMonitorService.sync(context, latestSettings)
                    FcmPushManager.syncRegistration(context, latestConfig, latestSettings, force = true)
                }
            } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                val canAskAgain =
                    context.findActivity()
                        ?.shouldShowRequestPermissionRationale(Manifest.permission.POST_NOTIFICATIONS) == true
                if (promptedBeforeThisRequest && !canAskAgain) {
                    store.setNotificationPermissionPermanentlyDenied(true)
                }
            }
            evaluatePermissions()
        }

    evaluatePermissions = {
        AgentNotifications.ensureChannels(context)
        val hasRuntimePerm = AgentNotifications.hasNotificationPermission(context)
        val systemNotifEnabled = hasRuntimePerm &&
            runCatching { NotificationManagerCompat.from(context).areNotificationsEnabled() }.getOrDefault(true)
        if (hasRuntimePerm) {
            store.setNotificationPermissionPermanentlyDenied(false)
        }
        val headsUpNow = AgentNotifications.channelHeadsUpReady(context)
        val ignoredNow = NotificationChannelDiagnostics.isIgnoringBatteryOptimizations(context)
        batteryIgnored = ignoredNow
        val canShowRationale =
            Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
                context.findActivity()
                    ?.shouldShowRequestPermissionRationale(Manifest.permission.POST_NOTIFICATIONS) == true
        val alertsWanted =
            latestSettings.notifyApprovals ||
                latestSettings.notifyReplies ||
                latestSettings.notifyErrors ||
                latestSettings.fcmPushEnabled
        val next =
            NotificationChannelDiagnostics.resolveAgentHubProactivePermissionStep(
                sdkInt = Build.VERSION.SDK_INT,
                alertsWanted = alertsWanted,
                hasRuntimePermission = hasRuntimePerm,
                notificationsEnabled = systemNotifEnabled,
                headsUpReady = headsUpNow,
                batteryOptimizationIgnored = ignoredNow,
                permanentlyDenied = store.isNotificationPermissionPermanentlyDenied(),
                shouldShowRationale = canShowRationale,
                alreadyRequestedRuntimeThisLaunch = requestedRuntimeThisLaunch,
                alreadyRequestedBatteryThisLaunch = requestedBatteryThisLaunch,
                autoBatteryPromptedBefore = store.hasAutoPromptedBatteryOptimization(),
                isOemManualFloatRom = NotificationChannelDiagnostics.isOemRequiringManualFloatGrant(),
                oemFloatConfirmedV3 = store.isOemFloatConfirmedV3(),
                snoozedNotifThisLaunch = snoozedNotifThisLaunch,
                snoozedHeadsUpThisLaunch = snoozedHeadsUpThisLaunch,
            )
        when (next) {
            StartupProactivePermissionStep.REQUEST_RUNTIME_PERMISSION -> {
                activeStep = StartupProactivePermissionStep.NONE
                requestedRuntimeThisLaunch = true
                promptedBeforeThisRequest = store.hasPromptedNotificationPermission()
                store.markNotificationPermissionPrompted()
                permissionLauncher.launch(Manifest.permission.POST_NOTIFICATIONS)
            }
            StartupProactivePermissionStep.REQUEST_BATTERY_EXEMPTION -> {
                activeStep = StartupProactivePermissionStep.NONE
                requestedBatteryThisLaunch = true
                store.markAutoPromptedBatteryOptimization()
                NotificationChannelDiagnostics.requestIgnoreBatteryOptimizations(context)
            }
            StartupProactivePermissionStep.SHEET_ENABLE_NOTIFICATIONS,
            StartupProactivePermissionStep.SHEET_ENABLE_CHANNEL_HEADS_UP,
            StartupProactivePermissionStep.SHEET_CONFIRM_OEM_FLOAT,
            -> {
                activeStep = next
            }
            StartupProactivePermissionStep.NONE -> {
                activeStep = StartupProactivePermissionStep.NONE
            }
        }
    }

    DisposableEffect(lifecycleOwner) {
        val observer =
            LifecycleEventObserver { _, event ->
                if (event == Lifecycle.Event.ON_RESUME) {
                    evaluatePermissions()
                }
            }
        lifecycleOwner.lifecycle.addObserver(observer)
        if (lifecycleOwner.lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED)) {
            evaluatePermissions()
        }
        onDispose { lifecycleOwner.lifecycle.removeObserver(observer) }
    }

    LaunchedEffect(signedIn, config, settings) {
        if (!signedIn || config == null) return@LaunchedEffect
        AgentMonitorService.sync(context, settings)
        FcmPushManager.syncRegistration(context, config, settings)
    }

    if (activeStep == StartupProactivePermissionStep.SHEET_ENABLE_NOTIFICATIONS ||
        activeStep == StartupProactivePermissionStep.SHEET_ENABLE_CHANNEL_HEADS_UP ||
        activeStep == StartupProactivePermissionStep.SHEET_CONFIRM_OEM_FLOAT
    ) {
        val step = activeStep
        val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)
        val dismissSheet: () -> Unit = {
            when (step) {
                StartupProactivePermissionStep.SHEET_ENABLE_NOTIFICATIONS -> snoozedNotifThisLaunch = true
                StartupProactivePermissionStep.SHEET_ENABLE_CHANNEL_HEADS_UP,
                StartupProactivePermissionStep.SHEET_CONFIRM_OEM_FLOAT,
                -> snoozedHeadsUpThisLaunch = true
                else -> Unit
            }
            activeStep = StartupProactivePermissionStep.NONE
        }
        val title = when (step) {
            StartupProactivePermissionStep.SHEET_ENABLE_NOTIFICATIONS -> "开启消息与弹窗通知"
            StartupProactivePermissionStep.SHEET_ENABLE_CHANNEL_HEADS_UP -> "开启顶部横幅弹窗与铃声"
            else -> "开启顶部悬浮通知权限"
        }
        val body = when (step) {
            StartupProactivePermissionStep.SHEET_ENABLE_NOTIFICATIONS ->
                "当前系统未开启 AgentHub 通知权限，审批放行与回复完成将无法弹窗和响铃。点击下方按钮直达系统通知页，开启「允许通知」与「悬浮通知」。"
            StartupProactivePermissionStep.SHEET_ENABLE_CHANNEL_HEADS_UP ->
                "系统当前将通知渠道设为静默或无铃声，不会在顶部弹出横幅。点击下方按钮直达通知渠道，开启「悬浮通知」与提示音。"
            else ->
                "当前手机系统默认可能关闭侧载应用的「悬浮通知」。请前往系统通知页确认打开「悬浮通知」，确保收到审批与回复时顶部弹窗并响铃。"
        }
        val primaryLabel = when (step) {
            StartupProactivePermissionStep.SHEET_ENABLE_NOTIFICATIONS -> "去开启通知权限"
            StartupProactivePermissionStep.SHEET_ENABLE_CHANNEL_HEADS_UP -> "去开启弹窗与铃声"
            else -> "去开启悬浮通知"
        }
        val secondaryLabel = when (step) {
            StartupProactivePermissionStep.SHEET_CONFIRM_OEM_FLOAT -> "我已开启，不再提示"
            else -> "稍后"
        }

        ModalBottomSheet(
            onDismissRequest = dismissSheet,
            sheetState = sheetState,
            containerColor = MaterialTheme.colorScheme.surface,
            shape = RoundedCornerShape(topStart = 24.dp, topEnd = 24.dp),
        ) {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .navigationBarsPadding()
                    .padding(horizontal = 20.dp, vertical = 12.dp),
                verticalArrangement = Arrangement.spacedBy(14.dp),
            ) {
                Text(
                    text = title,
                    color = MaterialTheme.colorScheme.onSurface,
                    fontSize = 18.sp,
                    fontWeight = FontWeight.SemiBold,
                )
                Text(
                    text = body,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    fontSize = 15.sp,
                    lineHeight = 23.sp,
                )
                if (!batteryIgnored && step != StartupProactivePermissionStep.SHEET_ENABLE_NOTIFICATIONS) {
                    Surface(
                        modifier = Modifier
                            .fillMaxWidth()
                            .heightIn(min = 46.dp)
                            .clickable {
                                requestedBatteryThisLaunch = true
                                store.markAutoPromptedBatteryOptimization()
                                NotificationChannelDiagnostics.requestIgnoreBatteryOptimizations(context)
                            },
                        shape = RoundedCornerShape(12.dp),
                        color = MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.55f),
                        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
                    ) {
                        Row(
                            modifier = Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 12.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.SpaceBetween,
                        ) {
                            Text(
                                text = "同时放行后台省电限制",
                                color = MaterialTheme.colorScheme.onSurface,
                                fontSize = 14.5.sp,
                                fontWeight = FontWeight.Medium,
                            )
                            Text(
                                text = "去开启",
                                color = MaterialTheme.colorScheme.primary,
                                fontSize = 13.5.sp,
                                fontWeight = FontWeight.SemiBold,
                            )
                        }
                    }
                }
                Surface(
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(48.dp)
                        .clickable {
                            activeStep = StartupProactivePermissionStep.NONE
                            when (step) {
                                StartupProactivePermissionStep.SHEET_ENABLE_NOTIFICATIONS -> {
                                    NotificationChannelDiagnostics.openAppNotificationSettings(context)
                                }
                                StartupProactivePermissionStep.SHEET_ENABLE_CHANNEL_HEADS_UP -> {
                                    NotificationChannelDiagnostics.openAlertChannelOrAppSettings(context)
                                }
                                StartupProactivePermissionStep.SHEET_CONFIRM_OEM_FLOAT -> {
                                    store.setOemFloatConfirmedV3(true)
                                    NotificationChannelDiagnostics.openAppNotificationSettings(context)
                                }
                                else -> Unit
                            }
                        },
                    shape = RoundedCornerShape(12.dp),
                    color = MaterialTheme.colorScheme.primary,
                ) {
                    Box(contentAlignment = Alignment.Center) {
                        Text(
                            text = primaryLabel,
                            color = MaterialTheme.colorScheme.onPrimary,
                            fontSize = 15.5.sp,
                            fontWeight = FontWeight.SemiBold,
                        )
                    }
                }
                Surface(
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(44.dp)
                        .clickable {
                            if (step == StartupProactivePermissionStep.SHEET_CONFIRM_OEM_FLOAT) {
                                store.setOemFloatConfirmedV3(true)
                                activeStep = StartupProactivePermissionStep.NONE
                            } else {
                                dismissSheet()
                            }
                        },
                    shape = RoundedCornerShape(12.dp),
                    color = MaterialTheme.colorScheme.surface,
                    border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
                ) {
                    Box(contentAlignment = Alignment.Center) {
                        Text(
                            text = secondaryLabel,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            fontSize = 14.5.sp,
                            fontWeight = FontWeight.Medium,
                        )
                    }
                }
                Spacer(Modifier.height(6.dp))
            }
        }
    }
}
