package com.agentplatform.mobile.ui

import androidx.activity.compose.BackHandler
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInHorizontally
import androidx.compose.animation.slideOutHorizontally
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.displayCutout
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.ui.platform.LocalContext
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import com.agentplatform.mobile.notify.AgentNotifications
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.agentplatform.mobile.AppController
import com.agentplatform.mobile.BuildConfig
import com.agentplatform.mobile.data.AccountView
import com.agentplatform.mobile.data.AppConfig
import com.agentplatform.mobile.data.AppearanceTheme
import com.agentplatform.mobile.notify.formatMinuteOfDay

internal enum class SettingsRoute(val title: String) {
    ROOT("设置"),
    GATEWAY("连接与网关"),
    APPEARANCE("外观与个性化"),
    CHAT_DISPLAY("对话显示与交互"),
    NOTIFICATIONS("通知与免打扰"),
    PLUGINS("插件扩展"),
    PRIVACY("隐私与安全"),
}

private fun matchesSettingsFilter(query: String, vararg keywords: String): Boolean {
    val q = query.trim()
    if (q.isEmpty()) return true
    return keywords.any { it.contains(q, ignoreCase = true) }
}

private fun compactGatewayHost(base: String?): String {
    if (base.isNullOrBlank()) return "未配置"
    return base.removePrefix("https://").removePrefix("http://").trimEnd('/')
}

@Composable
fun SettingsScreen(
    controller: AppController,
    account: AccountView?,
    config: AppConfig?,
    appearance: AppearanceTheme,
    onBack: (() -> Unit)? = null,
    onOpenHosts: (() -> Unit)? = null,
) {
    var route by rememberSaveable { mutableStateOf(SettingsRoute.ROOT) }
    var searchQuery by rememberSaveable { mutableStateOf("") }
    var showThemePicker by rememberSaveable { mutableStateOf(false) }
    var showWallpaperSheet by rememberSaveable { mutableStateOf(false) }
    var showAppIconSheet by rememberSaveable { mutableStateOf(false) }
    var showAvatarSheet by rememberSaveable { mutableStateOf(false) }
    var showConnectionStatus by rememberSaveable { mutableStateOf(false) }
    var confirmLogout by rememberSaveable { mutableStateOf(false) }

    val pluginActions = remember(controller) { SettingsPluginActions(controller) }
    val prefs = controller.state.appearancePrefs
    val context = LocalContext.current
    val lifecycleOwner = LocalLifecycleOwner.current
    var osNotifEnabled by remember { mutableStateOf(AgentNotifications.hasNotificationPermission(context)) }
    DisposableEffect(lifecycleOwner, context) {
        val observer = LifecycleEventObserver { _, event ->
            if (event == Lifecycle.Event.ON_RESUME) {
                osNotifEnabled = AgentNotifications.hasNotificationPermission(context)
            }
        }
        lifecycleOwner.lifecycle.addObserver(observer)
        onDispose { lifecycleOwner.lifecycle.removeObserver(observer) }
    }
    val notifSettings = controller.state.notificationSettings
    val hosts = controller.state.snapshot.hosts
    val visibleHosts = hosts.count { !it.revoked }
    val onlineHosts = hosts.count { !it.revoked && it.online }
    val enabledPlugins = controller.state.plugins?.count { it.installed && it.enabled }

    BackHandler(enabled = route != SettingsRoute.ROOT) {
        route = SettingsRoute.ROOT
    }

    val headerBack: (() -> Unit)? =
        if (route != SettingsRoute.ROOT) {
            { route = SettingsRoute.ROOT }
        } else {
            onBack
        }

    Column(
        modifier =
            Modifier
                .fillMaxSize()
                .statusBarsPadding()
                .navigationBarsPadding()
                .windowInsetsPadding(WindowInsets.displayCutout.only(WindowInsetsSides.Horizontal)),
    ) {
        SettingsHeader(title = route.title, onBack = headerBack)

        AnimatedContent(
            targetState = route,
            modifier = Modifier.fillMaxWidth().weight(1f),
            transitionSpec = {
                val pushing = targetState != SettingsRoute.ROOT
                if (pushing) {
                    (slideInHorizontally(tween(220)) { it / 3 } + fadeIn(tween(180))) togetherWith
                        (slideOutHorizontally(tween(220)) { -it / 5 } + fadeOut(tween(150)))
                } else {
                    (slideInHorizontally(tween(220)) { -it / 3 } + fadeIn(tween(180))) togetherWith
                        (slideOutHorizontally(tween(220)) { it / 3 } + fadeOut(tween(150)))
                }
            },
            label = "settings_drill_down",
        ) { activeRoute ->
            when (activeRoute) {
                SettingsRoute.ROOT ->
                    SettingsRootIndex(
                        account = account,
                        config = config,
                        searchQuery = searchQuery,
                        onSearchQueryChange = { searchQuery = it },
                        onlineHosts = onlineHosts,
                        visibleHosts = visibleHosts,
                        themeLabel = prefs.theme.label,
                        themeSwatch = { OrcaThemeIcon(MaterialTheme.colorScheme.onSurface, 20.dp) },
                        notifSummary =
                            when {
                                !osNotifEnabled -> "未获系统权限"
                                notifSettings.quietHoursEnabled ->
                                    "免打扰 ${formatMinuteOfDay(notifSettings.quietFromMinute)}–${formatMinuteOfDay(notifSettings.quietUntilMinute)}"
                                BuildConfig.FCM_CONFIGURED && notifSettings.fcmPushEnabled && !notifSettings.backgroundMonitor -> "系统推送"
                                notifSettings.backgroundMonitor -> "后台守护"
                                notifSettings.notifyApprovals || notifSettings.notifyReplies -> "已开启"
                                else -> "已静默"
                            },
                        pluginSummary =
                            when {
                                enabledPlugins == null -> "管理"
                                enabledPlugins == 0 -> "未启用"
                                else -> "$enabledPlugins 个已启用"
                            },
                        onOpenHosts = onOpenHosts,
                        onEditAvatar = { showAvatarSheet = true },
                        onNavigate = { route = it },
                        onOpenConnectionStatus = { showConnectionStatus = true },
                        onRequestLogout = { confirmLogout = true },
                    )

                SettingsRoute.GATEWAY ->
                    SettingsGatewaySubScreen(
                        controller = controller,
                        config = config,
                        onOpenConnectionStatus = { showConnectionStatus = true },
                    )

                SettingsRoute.APPEARANCE ->
                    SettingsAppearanceSubScreen(
                        preferences = prefs,
                        identity = account?.displayName.orEmpty().ifBlank { account?.email.orEmpty() },
                        onOpenAvatar = { showAvatarSheet = true },
                        onOpenThemePicker = { showThemePicker = true },
                        onOpenWallpaper = { showWallpaperSheet = true },
                        onOpenAppIcon = { showAppIconSheet = true },
                        onUpdatePrefs = controller::updateAppearancePrefs,
                    )

                SettingsRoute.CHAT_DISPLAY ->
                    SettingsChatDisplaySubScreen(
                        preferences = prefs,
                        onUpdatePrefs = controller::updateAppearancePrefs,
                    )

                SettingsRoute.NOTIFICATIONS ->
                    SettingsNotificationsSubScreen(
                        settings = notifSettings,
                        onUpdate = controller::updateNotificationSettings,
                    )

                SettingsRoute.PLUGINS ->
                    SettingsPluginsSubScreen(
                        controller = controller,
                        actions = pluginActions,
                    )

                SettingsRoute.PRIVACY -> SettingsPrivacySubScreen()
            }
        }
    }

    if (showThemePicker) {
        SettingsThemePicker(
            appearance = appearance,
            onSelect = {
                controller.setAppearance(it)
                showThemePicker = false
            },
            onDismiss = { showThemePicker = false },
        )
    }

    if (showWallpaperSheet) {
        WallpaperSettingsSheet(
            preferences = prefs,
            onUpdate = controller::updateAppearancePrefs,
            onDismiss = { showWallpaperSheet = false },
        )
    }

    if (showAppIconSheet) {
        AppIconEditorSheet(
            currentIconId = prefs.iconId,
            onApply = { nextId -> controller.updateAppearancePrefs { it.copy(iconId = nextId) } },
            onDismiss = { showAppIconSheet = false },
        )
    }

    if (showAvatarSheet) {
        val identity = account?.displayName.orEmpty().trim().ifBlank { account?.email.orEmpty().trim() }
        AvatarEditorSheet(
            identity = identity,
            avatarVersion = prefs.avatarVersion,
            onVersionChange = { nextVer -> controller.updateAppearancePrefs { it.copy(avatarVersion = nextVer) } },
            onDismiss = { showAvatarSheet = false },
        )
    }

    if (showConnectionStatus) {
        ConnectionStatusSheet(
            controller = controller,
            onEditGateway = { route = SettingsRoute.GATEWAY },
            onDismiss = { showConnectionStatus = false },
        )
    }

    if (confirmLogout) {
        val label = account?.email?.takeIf { it.isNotBlank() } ?: account?.displayName
        LogoutConfirmSheet(
            accountLabel = label,
            onConfirm = {
                confirmLogout = false
                controller.logout()
            },
            onDismiss = { confirmLogout = false },
        )
    }
}

@Composable
private fun SettingsRootIndex(
    account: AccountView?,
    config: AppConfig?,
    searchQuery: String,
    onSearchQueryChange: (String) -> Unit,
    onlineHosts: Int,
    visibleHosts: Int,
    themeLabel: String,
    themeSwatch: @Composable () -> Unit,
    notifSummary: String,
    pluginSummary: String,
    onOpenHosts: (() -> Unit)?,
    onEditAvatar: () -> Unit,
    onNavigate: (SettingsRoute) -> Unit,
    onOpenConnectionStatus: () -> Unit,
    onRequestLogout: () -> Unit,
) {
    val showDevices = matchesSettingsFilter(searchQuery, "设备", "电脑", "hosts", "runner")
    val showGateway = matchesSettingsFilter(searchQuery, "连接", "网关", "服务器", "地址", "诊断", "gateway", "server")
    val showAppearance =
        matchesSettingsFilter(
            searchQuery,
            "外观", "主题", "纯黑", "oled", "光晕", "字体", "字号", "壁纸", "动态", "视频", "gif", "亚克力", "玻璃", "透明", "头像", "图标", "theme", "wallpaper", "acrylic", "glass", "avatar", "icon",
        )
    val showChatDisplay =
        matchesSettingsFilter(
            searchQuery,
            "对话", "显示", "工具", "代码", "换行", "常亮", "触感", "chat", "haptics",
        )
    val showNotifications =
        matchesSettingsFilter(
            searchQuery,
            "通知", "提醒", "免打扰", "审批", "推送", "后台", "ntfy", "notification", "quiet",
        )
    val showPlugins = matchesSettingsFilter(searchQuery, "插件", "扩展", "acp", "plugin")
    val showPrivacy = matchesSettingsFilter(searchQuery, "隐私", "安全", "存储", "凭据", "关于", "版本", "privacy")
    val showLogout = matchesSettingsFilter(searchQuery, "退出登录", "登出", "账号", "logout", "account")
    val anyMatched =
        showDevices || showGateway || showAppearance || showChatDisplay ||
            showNotifications || showPlugins || showPrivacy || showLogout

    Column(Modifier.fillMaxSize()) {
        SettingsSearchBar(
            query = searchQuery,
            onQueryChange = onSearchQueryChange,
            modifier = Modifier.padding(horizontal = 20.dp, vertical = 6.dp),
        )

        LazyColumn(
            modifier = Modifier.fillMaxWidth().weight(1f),
            contentPadding = PaddingValues(start = 20.dp, end = 20.dp, bottom = 28.dp),
        ) {
            if (searchQuery.isBlank()) {
                item(key = "profile") { SettingsProfile(account, onEditAvatar = onEditAvatar) }
            }

            if (showDevices || showGateway) {
                item(key = "device_and_connection") {
                    OrcaSectionHeader("设备与连接")
                    OrcaListGroup {
                        var hasPrev = false
                        if (showDevices) {
                            hasPrev = true
                            OrcaRow(
                                title = "设备管理",
                                modifier = Modifier.heightIn(min = 56.dp),
                                leading = { OrcaMonitorIcon(MaterialTheme.colorScheme.onSurface, 20.dp) },
                                trailing = {
                                    SettingsValue(if (visibleHosts == 0) "暂无设备" else "$onlineHosts/$visibleHosts 在线")
                                    if (onOpenHosts != null) {
                                        OrcaChevronRight(MaterialTheme.colorScheme.onSurfaceVariant)
                                    }
                                },
                                onClick = onOpenHosts,
                            )
                        }
                        if (showGateway) {
                            if (hasPrev) OrcaRowDivider()
                            OrcaRow(
                                title = "连接与网关",
                                modifier = Modifier.heightIn(min = 56.dp),
                                leading = { OrcaTerminalIcon(MaterialTheme.colorScheme.onSurface, 20.dp) },
                                trailing = {
                                    SettingsValue(compactGatewayHost(config?.gatewayBase))
                                    OrcaChevronRight(MaterialTheme.colorScheme.onSurfaceVariant)
                                },
                                onClick = { onNavigate(SettingsRoute.GATEWAY) },
                            )
                            OrcaRowDivider()
                            OrcaRow(
                                title = "检查网关与连接状态",
                                titleColor = OrcaColors.accentBlue,
                                modifier = Modifier.heightIn(min = 56.dp),
                                leading = { OrcaRefreshIcon(OrcaColors.accentBlue, 20.dp) },
                                onClick = onOpenConnectionStatus,
                            )
                        }
                    }
                }
            }

            if (showAppearance || showChatDisplay || showNotifications) {
                item(key = "personalization") {
                    OrcaSectionHeader("个性化与通知")
                    OrcaListGroup {
                        var hasPrev = false
                        if (showAppearance) {
                            hasPrev = true
                            OrcaRow(
                                title = "外观与个性化",
                                modifier = Modifier.heightIn(min = 56.dp),
                                leading = { themeSwatch() },
                                trailing = {
                                    SettingsValue(themeLabel)
                                    OrcaChevronRight(MaterialTheme.colorScheme.onSurfaceVariant)
                                },
                                onClick = { onNavigate(SettingsRoute.APPEARANCE) },
                            )
                        }
                        if (showChatDisplay) {
                            if (hasPrev) OrcaRowDivider()
                            hasPrev = true
                            OrcaRow(
                                title = "对话显示与交互",
                                modifier = Modifier.heightIn(min = 56.dp),
                                leading = { OrcaQueueIcon(MaterialTheme.colorScheme.onSurface, 18.dp) },
                                trailing = {
                                    OrcaChevronRight(MaterialTheme.colorScheme.onSurfaceVariant)
                                },
                                onClick = { onNavigate(SettingsRoute.CHAT_DISPLAY) },
                            )
                        }
                        if (showNotifications) {
                            if (hasPrev) OrcaRowDivider()
                            OrcaRow(
                                title = "通知与免打扰",
                                modifier = Modifier.heightIn(min = 56.dp),
                                leading = { OrcaBellIcon(MaterialTheme.colorScheme.onSurface, 20.dp) },
                                trailing = {
                                    SettingsValue(notifSummary)
                                    OrcaChevronRight(MaterialTheme.colorScheme.onSurfaceVariant)
                                },
                                onClick = { onNavigate(SettingsRoute.NOTIFICATIONS) },
                            )
                        }
                    }
                }
            }

            if (showPlugins || showPrivacy) {
                item(key = "extensions_and_privacy") {
                    OrcaSectionHeader("扩展与安全")
                    OrcaListGroup {
                        var hasPrev = false
                        if (showPlugins) {
                            hasPrev = true
                            OrcaRow(
                                title = "插件扩展",
                                modifier = Modifier.heightIn(min = 56.dp),
                                leading = { OrcaSettingsIcon(MaterialTheme.colorScheme.onSurface, 20.dp) },
                                trailing = {
                                    SettingsValue(pluginSummary)
                                    OrcaChevronRight(MaterialTheme.colorScheme.onSurfaceVariant)
                                },
                                onClick = { onNavigate(SettingsRoute.PLUGINS) },
                            )
                        }
                        if (showPrivacy) {
                            if (hasPrev) OrcaRowDivider()
                            OrcaRow(
                                title = "隐私与安全",
                                modifier = Modifier.heightIn(min = 56.dp),
                                leading = { OrcaShieldIcon(MaterialTheme.colorScheme.onSurface, 20.dp) },
                                trailing = { OrcaChevronRight(MaterialTheme.colorScheme.onSurfaceVariant) },
                                onClick = { onNavigate(SettingsRoute.PRIVACY) },
                            )
                        }
                    }
                }
            }

            if (showLogout) {
                item(key = "logout_action") {
                    Box(Modifier.padding(top = OrcaSpace.lg)) {
                        OrcaListGroup {
                            Box(
                                modifier =
                                    Modifier
                                        .fillMaxWidth()
                                        .heightIn(min = 56.dp)
                                        .clickable(onClick = onRequestLogout),
                                contentAlignment = Alignment.Center,
                            ) {
                                Text(
                                    text = "退出登录",
                                    style = MaterialTheme.typography.bodyLarge.copy(fontWeight = FontWeight.Medium),
                                    color = MaterialTheme.colorScheme.error,
                                )
                            }
                        }
                    }
                }
            }

            if (!anyMatched) {
                item(key = "no_match") {
                    Text(
                        text = "未找到包含「$searchQuery」的设置项",
                        style = MaterialTheme.typography.bodyMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        textAlign = TextAlign.Center,
                        modifier = Modifier.fillMaxWidth().padding(vertical = 36.dp),
                    )
                }
            }

            item(key = "version") {
                Text(
                    text = "AgentHub v${BuildConfig.VERSION_NAME} · ${BuildConfig.VERSION_CODE}",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    textAlign = TextAlign.Center,
                    modifier = Modifier.fillMaxWidth().padding(top = 24.dp, bottom = 8.dp),
                )
            }
        }
    }
}

@Composable
private fun SettingsHeader(
    title: String,
    onBack: (() -> Unit)?,
) {
    Box(
        modifier = Modifier.fillMaxWidth().heightIn(min = 56.dp).padding(horizontal = 16.dp),
        contentAlignment = Alignment.Center,
    ) {
        Text(
            text = title,
            style = MaterialTheme.typography.titleLarge,
            color = MaterialTheme.colorScheme.onSurface,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.semantics { heading() },
        )
        if (onBack != null) {
            ChatRoundAction(
                label = "返回",
                onClick = onBack,
                modifier = Modifier.align(Alignment.CenterStart),
            ) {
                OrcaBackChevron(MaterialTheme.colorScheme.onSurface, 17.dp)
            }
        }
    }
}

@Composable
private fun SettingsSearchBar(
    query: String,
    onQueryChange: (String) -> Unit,
    modifier: Modifier = Modifier,
) {
    Surface(
        modifier = modifier.fillMaxWidth(),
        shape = RoundedCornerShape(OrcaRadius.pill),
        color = OrcaColors.bgRaised,
        border = BorderStroke(1.dp, OrcaColors.borderSubtle),
    ) {
        Row(
            modifier = Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 10.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Box(Modifier.weight(1f)) {
                if (query.isEmpty()) {
                    Text(
                        text = "搜索设置",
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.7f),
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
                BasicTextField(
                    value = query,
                    onValueChange = onQueryChange,
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth(),
                    textStyle =
                        MaterialTheme.typography.bodyMedium.copy(
                            color = MaterialTheme.colorScheme.onSurface,
                        ),
                    cursorBrush = SolidColor(OrcaColors.accentBlue),
                )
            }
            if (query.isNotEmpty()) {
                Text(
                    text = "清除",
                    style = MaterialTheme.typography.labelSmall,
                    color = OrcaColors.accentBlue,
                    modifier = Modifier.clickable { onQueryChange("") },
                )
            }
        }
    }
}

internal fun settingsAccountDetails(account: AccountView?): String =
    account?.workspaceName?.trim()?.takeIf { it.isNotEmpty() }.orEmpty()

@Composable
private fun SettingsProfile(
    account: AccountView?,
    onEditAvatar: () -> Unit,
) {
    val displayName = account?.displayName.orEmpty().trim()
    val email = account?.email.orEmpty().trim()
    val identity = displayName.ifBlank { email }

    Column(
        modifier = Modifier.fillMaxWidth().padding(top = 12.dp, bottom = 8.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        UserAvatarCircle(
            identity = identity,
            size = 76.dp,
            showEditBadge = true,
            onClick = onEditAvatar,
            modifier = Modifier.padding(bottom = 4.dp),
        )
        Text(
            text = identity.ifEmpty { "账号资料暂不可用" },
            style = MaterialTheme.typography.titleLarge,
            color = MaterialTheme.colorScheme.onSurface,
            textAlign = TextAlign.Center,
            maxLines = 2,
            overflow = TextOverflow.Ellipsis,
        )
        if (email.isNotBlank() && email != identity) {
            Text(
                text = email,
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                textAlign = TextAlign.Center,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
            )
        }
        val accountDetails = settingsAccountDetails(account)
        if (accountDetails.isNotEmpty()) {
            Surface(shape = CircleShape, color = OrcaColors.bgRaised, modifier = Modifier.widthIn(max = 320.dp)) {
                Text(
                    text = accountDetails,
                    style = MaterialTheme.typography.labelMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    textAlign = TextAlign.Center,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.padding(horizontal = 12.dp, vertical = 4.dp),
                )
            }
        }
    }
}

@Composable
private fun SettingsValue(value: String) {
    Text(
        text = value,
        style = MaterialTheme.typography.bodyMedium,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
        maxLines = 1,
        overflow = TextOverflow.Ellipsis,
        modifier = Modifier.widthIn(max = 128.dp),
    )
}
