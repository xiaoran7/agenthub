package com.agentplatform.mobile.ui

import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import com.agentplatform.mobile.AgentHubApplication
import com.agentplatform.mobile.BuildConfig
import com.agentplatform.mobile.notify.FcmPushManager
import com.agentplatform.mobile.notify.FcmStatus
import com.agentplatform.mobile.notify.NotificationSettings
import kotlinx.coroutines.launch

@Composable
internal fun FcmPushSettingsSection(
    settings: NotificationSettings,
    ensurePermissionThen: (() -> Unit) -> Unit,
    onUpdate: ((NotificationSettings) -> NotificationSettings) -> Unit,
) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val fcmState by FcmPushManager.state.collectAsState()
    var testing by remember { mutableStateOf(false) }
    var testNotice by remember { mutableStateOf<String?>(null) }

    Text(
        text = "消息推送",
        style = OrcaType.section,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
    )
    Spacer(Modifier.height(6.dp))
    OrcaListGroup {
        val statusPair: Pair<Color?, String?> =
            when (fcmState.status) {
                FcmStatus.REGISTERED -> OrcaColors.accentGreen to "已就绪"
                FcmStatus.SYNCING -> null to "同步中"
                FcmStatus.SERVER_DISABLED -> OrcaColors.accentAmber to "服务端未配置"
                FcmStatus.NOT_CONFIGURED -> OrcaColors.accentAmber to "未配置"
                FcmStatus.DISABLED -> null to null
                FcmStatus.ERROR -> OrcaColors.accentAmber to "连接异常"
            }
        OrcaSwitchRow(
            title = "系统推送",
            helpText = "通过系统推送通道直接唤醒提醒，不在通知栏保留常驻状态条，划掉应用后也可实时收到审批与完成通知。",
            checked = settings.fcmPushEnabled && BuildConfig.FCM_CONFIGURED,
            statusColor = statusPair.first,
            statusText = statusPair.second,
            onCheckedChange = { enabled ->
                testNotice = null
                if (!BuildConfig.FCM_CONFIGURED) {
                    testNotice = "当前安装包未启用系统推送。"
                    return@OrcaSwitchRow
                }
                if (enabled) {
                    ensurePermissionThen {
                        onUpdate { it.copy(fcmPushEnabled = true, backgroundMonitor = false, ntfyEnabled = false) }
                    }
                } else {
                    onUpdate { it.copy(fcmPushEnabled = false) }
                }
            },
        )
        if (BuildConfig.FCM_CONFIGURED && settings.fcmPushEnabled) {
            OrcaRowDivider()
            OrcaRow(
                title = if (testing) "正在发送测试推送…" else "发送测试推送",
                titleColor = if (testing) MaterialTheme.colorScheme.onSurfaceVariant else OrcaColors.accentBlue,
                enabled = !testing,
                onClick = {
                    ensurePermissionThen {
                        val app = context.applicationContext as? AgentHubApplication
                        val cfg = app?.controller?.state?.config
                        testing = true
                        testNotice = null
                        scope.launch {
                            testNotice = FcmPushManager.sendTestPush(context, cfg)
                            testing = false
                        }
                    }
                },
            )
            if (fcmState.status == FcmStatus.ERROR || fcmState.status == FcmStatus.SERVER_DISABLED) {
                OrcaRowDivider()
                OrcaRow(
                    title = "重新连接推送服务",
                    onClick = {
                        val app = context.applicationContext as? AgentHubApplication
                        FcmPushManager.syncRegistration(
                            context,
                            app?.controller?.state?.config,
                            settings,
                            force = true,
                        )
                        testNotice = "正在重新连接推送服务。"
                    },
                )
            }
        }
        val noticeText =
            testNotice
                ?: fcmState.detail?.takeIf { fcmState.status == FcmStatus.ERROR && it.isNotBlank() }
        if (!noticeText.isNullOrBlank()) {
            OrcaRowDivider()
            Text(
                text = noticeText,
                style = MaterialTheme.typography.bodySmall,
                color =
                    if (testNotice == null && fcmState.status == FcmStatus.ERROR) OrcaColors.accentAmber
                    else MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.fillMaxWidth().padding(horizontal = OrcaSpace.rowH, vertical = 10.dp),
            )
        }
    }
}
