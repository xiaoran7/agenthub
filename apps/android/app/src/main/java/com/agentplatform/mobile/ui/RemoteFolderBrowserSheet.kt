package com.agentplatform.mobile.ui

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.agentplatform.mobile.AppController
import com.agentplatform.mobile.data.FolderPath
import com.agentplatform.mobile.data.HostDevice
import com.agentplatform.mobile.data.RemoteDirListing
import com.agentplatform.mobile.data.describeFsError
import com.agentplatform.mobile.data.describeFsFailure
import com.agentplatform.mobile.listRemoteDirs
import com.agentplatform.mobile.mkdirRemoteDir
import com.agentplatform.mobile.selectRemoteDir
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/**
 * Unified workspace picker inspired by Kyllene: combines historical workspace
 * shortcuts with a live remote filesystem folder browser (`浏览文件夹` +
 * manual path entry + create folder + real-time directory authorization).
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun WorkspacePickerSheet(
    controller: AppController,
    host: HostDevice,
    hostDisplayName: String,
    workspaceChoices: List<LaunchSheetChoice>,
    selectedWorkspaceId: String,
    canSwitchHost: Boolean,
    onSwitchHost: () -> Unit,
    onSelectWorkspace: (String) -> Unit,
    onDismiss: () -> Unit,
) {
    val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)
    val scope = rememberCoroutineScope()
    var browsingRemote by remember(host.runnerId) { mutableStateOf(false) }
    var shortcutQuery by remember(host.runnerId) { mutableStateOf("") }

    // Remote browser state
    var manualPath by remember(host.runnerId) { mutableStateOf("") }
    var browsePath by remember(host.runnerId) { mutableStateOf<String?>(null) }
    var filterPrefix by remember(host.runnerId) { mutableStateOf("") }
    var listing by remember(host.runnerId) { mutableStateOf<RemoteDirListing?>(null) }
    var loadingDirs by remember(host.runnerId) { mutableStateOf(false) }
    var browseError by remember(host.runnerId) { mutableStateOf<String?>(null) }
    var selectingPath by remember(host.runnerId) { mutableStateOf(false) }
    var showMkdirDialog by remember { mutableStateOf(false) }
    var newFolderName by remember { mutableStateOf("") }
    var mkdirBusy by remember { mutableStateOf(false) }
    var mkdirError by remember { mutableStateOf<String?>(null) }
    var reloadToken by remember { mutableIntStateOf(0) }
    var requestSeq by remember(host.runnerId) { mutableIntStateOf(0) }

    fun dismissAnimated(after: (() -> Unit)? = null) {
        scope.launch {
            runCatching { sheetState.hide() }
            onDismiss()
            after?.invoke()
        }
    }

    LaunchedEffect(browsingRemote, host.runnerId, browsePath, filterPrefix, reloadToken) {
        if (!browsingRemote) return@LaunchedEffect
        if (filterPrefix.isNotEmpty()) delay(220)
        val seq = ++requestSeq
        loadingDirs = true
        browseError = null
        val res =
            controller.listRemoteDirs(
                runnerId = host.runnerId,
                path = browsePath,
                prefix = filterPrefix.takeIf { it.isNotBlank() },
            )
        if (seq != requestSeq) return@LaunchedEffect
        loadingDirs = false
        res
            .onSuccess { data ->
                if (data.ok) {
                    listing = data
                    manualPath = data.displayPath.ifBlank { data.currentPath }
                } else {
                    browseError = describeFsError(data.error, "无法读取该目录")
                }
            }
            .onFailure { failure ->
                browseError = describeFsFailure(failure, "无法读取该目录")
            }
    }

    fun commitRemotePath(targetPath: String) {
        val clean = targetPath.trim()
        if (clean.isEmpty() || selectingPath) return
        selectingPath = true
        browseError = null
        scope.launch {
            val res = controller.selectRemoteDir(host.runnerId, clean)
            selectingPath = false
            res
                .onSuccess { selected ->
                    if (selected.ok && selected.workspaceId.isNotBlank()) {
                        onSelectWorkspace(selected.workspaceId)
                        dismissAnimated()
                    } else {
                        browseError = describeFsError(selected.error, "无法选择该目录")
                    }
                }
                .onFailure { failure ->
                    browseError = describeFsFailure(failure, "无法选择该目录")
                }
        }
    }

    ModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = sheetState,
        containerColor = OrcaColors.bgPanel,
        contentColor = MaterialTheme.colorScheme.onSurface,
        shape = RoundedCornerShape(topStart = 24.dp, topEnd = 24.dp),
    ) {
        Column(
            modifier =
                Modifier
                    .fillMaxWidth()
                    .navigationBarsPadding()
                    .imePadding()
                    .padding(horizontal = OrcaSpace.lg)
                    .padding(bottom = OrcaSpace.lg),
            verticalArrangement = Arrangement.spacedBy(OrcaSpace.sm),
        ) {
            if (!browsingRemote) {
                ShortcutWorkspaceContent(
                    host = host,
                    hostDisplayName = hostDisplayName,
                    workspaceChoices = workspaceChoices,
                    selectedWorkspaceId = selectedWorkspaceId,
                    query = shortcutQuery,
                    onQueryChange = { shortcutQuery = it },
                    canSwitchHost = canSwitchHost,
                    onSwitchHost = { dismissAnimated(after = onSwitchHost) },
                    onBrowseRemote = {
                        browsePath = null
                        filterPrefix = ""
                        browsingRemote = true
                    },
                    onSelectWorkspace = { id ->
                        onSelectWorkspace(id)
                        dismissAnimated()
                    },
                )
            } else {
                RemoteFolderBrowserContent(
                    hostDisplayName = hostDisplayName,
                    listing = listing,
                    manualPath = manualPath,
                    onManualPathChange = { manualPath = it },
                    filterPrefix = filterPrefix,
                    onFilterPrefixChange = { filterPrefix = it },
                    loading = loadingDirs,
                    selecting = selectingPath,
                    error = browseError,
                    onBackToShortcuts = { browsingRemote = false },
                    onNavigate = { nextPath ->
                        filterPrefix = ""
                        browsePath = nextPath
                        reloadToken += 1
                    },
                    onRetry = { reloadToken += 1 },
                    onOpenMkdir = {
                        newFolderName = ""
                        mkdirError = null
                        showMkdirDialog = true
                    },
                    onUseCurrent = {
                        val target =
                            manualPath.trim().ifBlank { listing?.currentPath.orEmpty() }
                        commitRemotePath(target)
                    },
                )
            }
        }
    }

    if (showMkdirDialog) {
        val baseDir = listing?.currentPath.orEmpty().ifBlank { manualPath.trim() }
        AlertDialog(
            onDismissRequest = { if (!mkdirBusy) showMkdirDialog = false },
            title = { Text("新建文件夹") },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(OrcaSpace.xs)) {
                    Text(
                        text = "位置：${FolderPath.shortDisplay(baseDir, listing?.homePath)}",
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                    OutlinedTextField(
                        value = newFolderName,
                        onValueChange = {
                            newFolderName = it
                            mkdirError = null
                        },
                        label = { Text("文件夹名称") },
                        singleLine = true,
                        modifier = Modifier.fillMaxWidth(),
                    )
                    if (mkdirError != null) {
                        Text(
                            text = mkdirError!!,
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.error,
                        )
                    }
                }
            },
            confirmButton = {
                TextButton(
                    enabled = !mkdirBusy && baseDir.isNotBlank(),
                    onClick = {
                        val validation = FolderPath.validateNewFolderName(newFolderName)
                        if (validation != null) {
                            mkdirError = validation
                            return@TextButton
                        }
                        mkdirBusy = true
                        mkdirError = null
                        scope.launch {
                            val res =
                                controller.mkdirRemoteDir(
                                    runnerId = host.runnerId,
                                    path = baseDir,
                                    name = newFolderName.trim(),
                                )
                            mkdirBusy = false
                            res
                                .onSuccess { created ->
                                    if (created.ok) {
                                        showMkdirDialog = false
                                        filterPrefix = ""
                                        browsePath = created.createdPath ?: baseDir
                                        reloadToken += 1
                                    } else {
                                        mkdirError = describeFsError(created.error, "创建失败")
                                    }
                                }
                                .onFailure { mkdirError = describeFsFailure(it, "创建失败") }
                        }
                    },
                ) {
                    Text(if (mkdirBusy) "创建中…" else "创建")
                }
            },
            dismissButton = {
                TextButton(enabled = !mkdirBusy, onClick = { showMkdirDialog = false }) {
                    Text("取消")
                }
            },
        )
    }
}

@Composable
private fun ShortcutWorkspaceContent(
    host: HostDevice,
    hostDisplayName: String,
    workspaceChoices: List<LaunchSheetChoice>,
    selectedWorkspaceId: String,
    query: String,
    onQueryChange: (String) -> Unit,
    canSwitchHost: Boolean,
    onSwitchHost: () -> Unit,
    onBrowseRemote: () -> Unit,
    onSelectWorkspace: (String) -> Unit,
) {
    val filtered =
        remember(workspaceChoices, query) {
            val q = query.trim()
            if (q.isEmpty()) workspaceChoices
            else workspaceChoices.filter {
                it.title.contains(q, ignoreCase = true) ||
                    (it.subtitle?.contains(q, ignoreCase = true) == true)
            }
        }

    Row(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.SpaceBetween,
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text(
                text = "选择工作区目录",
                style = MaterialTheme.typography.titleMedium.copy(fontWeight = FontWeight.SemiBold),
                color = MaterialTheme.colorScheme.onSurface,
            )
            Text(
                text = "$hostDisplayName · ${if (host.online) "在线" else "离线"}",
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
        if (canSwitchHost) {
            OrcaTextAction(label = "切换电脑", onClick = onSwitchHost)
        }
    }

    // Primary Kyllene-style "浏览文件夹" entry button to browse the live PC filesystem
    val canBrowseFs = host.online && host.remoteFs
    Surface(
        onClick = onBrowseRemote,
        enabled = canBrowseFs,
        modifier = Modifier.fillMaxWidth(),
        shape = RoundedCornerShape(16.dp),
        color = OrcaColors.accentBlue.copy(alpha = if (canBrowseFs) 0.10f else 0.05f),
        border = BorderStroke(1.dp, OrcaColors.accentBlue.copy(alpha = if (canBrowseFs) 0.45f else 0.22f)),
    ) {
        Row(
            modifier = Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 12.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            FolderGlyphIcon(tint = if (canBrowseFs) OrcaColors.accentBlue else MaterialTheme.colorScheme.onSurfaceVariant, size = 20.dp)
            Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(1.dp)) {
                Text(
                    text = "浏览电脑上的文件夹",
                    style = MaterialTheme.typography.bodyMedium.copy(fontWeight = FontWeight.SemiBold),
                    color = if (canBrowseFs) OrcaColors.accentBlue else MaterialTheme.colorScheme.onSurfaceVariant,
                )
                Text(
                    text =
                        when {
                            !host.online -> "电脑离线，无法浏览实时目录"
                            !host.remoteFs -> "请先更新电脑端 AgentHub Runner 以启用目录浏览"
                            else -> "实时读取 $hostDisplayName 本地磁盘目录或新建文件夹"
                        },
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
            if (canBrowseFs) OrcaChevronRight(OrcaColors.accentBlue, 14.dp)
        }
    }

    if (workspaceChoices.isNotEmpty()) {
        Row(
            modifier = Modifier.fillMaxWidth().padding(top = 4.dp),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(
                text = "快捷方式（历史工作区）",
                style = OrcaType.section,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            Text(
                text = "${filtered.size}/${workspaceChoices.size}",
                style = MaterialTheme.typography.labelSmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
    }

    if (workspaceChoices.size > 6) {
        CompactSearchBar(
            value = query,
            onValueChange = onQueryChange,
            placeholder = "筛选历史目录…",
        )
    }

    if (filtered.isEmpty()) {
        Text(
            text =
                if (workspaceChoices.isEmpty()) "暂无历史工作区，点上方按钮浏览电脑文件夹。"
                else "没有匹配 \"$query\" 的历史目录",
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier.padding(vertical = OrcaSpace.md),
        )
    } else {
        LazyColumn(
            verticalArrangement = Arrangement.spacedBy(6.dp),
            modifier = Modifier.fillMaxWidth().heightIn(min = 60.dp, max = 340.dp),
        ) {
            items(filtered, key = { it.id }) { choice ->
                val active = choice.id == selectedWorkspaceId
                Surface(
                    modifier =
                        Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(OrcaRadius.tile))
                            .clickable(enabled = choice.enabled) { onSelectWorkspace(choice.id) },
                    shape = RoundedCornerShape(OrcaRadius.tile),
                    color =
                        if (active) OrcaColors.accentBlue.copy(alpha = 0.12f)
                        else OrcaColors.bgRaised.copy(alpha = 0.55f),
                    border =
                        BorderStroke(
                            1.dp,
                            if (active) OrcaColors.accentBlue.copy(alpha = 0.55f)
                            else OrcaColors.borderSubtle,
                        ),
                ) {
                    Row(
                        modifier = Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 11.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                        Column(
                            modifier = Modifier.weight(1f),
                            verticalArrangement = Arrangement.spacedBy(2.dp),
                        ) {
                            Text(
                                text = choice.title,
                                style =
                                    MaterialTheme.typography.bodyMedium.copy(
                                        fontWeight = if (active) FontWeight.SemiBold else FontWeight.Medium,
                                    ),
                                color = MaterialTheme.colorScheme.onSurface,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                            if (!choice.subtitle.isNullOrBlank()) {
                                Text(
                                    text = choice.subtitle,
                                    style = MaterialTheme.typography.bodySmall,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                )
                            }
                        }
                        if (!choice.badge.isNullOrBlank()) {
                            Surface(
                                shape = RoundedCornerShape(OrcaRadius.pill),
                                color = if (active) OrcaColors.accentBlue.copy(alpha = 0.14f) else OrcaColors.bgPanel,
                            ) {
                                Text(
                                    text = choice.badge,
                                    style = MaterialTheme.typography.labelSmall,
                                    color = if (active) OrcaColors.accentBlue else MaterialTheme.colorScheme.onSurfaceVariant,
                                    modifier = Modifier.padding(horizontal = 8.dp, vertical = 3.dp),
                                )
                            }
                        }
                        if (active) {
                            OrcaCheckIcon(tint = OrcaColors.accentBlue, size = 16.dp)
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun RemoteFolderBrowserContent(
    hostDisplayName: String,
    listing: RemoteDirListing?,
    manualPath: String,
    onManualPathChange: (String) -> Unit,
    filterPrefix: String,
    onFilterPrefixChange: (String) -> Unit,
    loading: Boolean,
    selecting: Boolean,
    error: String?,
    onBackToShortcuts: () -> Unit,
    onNavigate: (String) -> Unit,
    onRetry: () -> Unit,
    onOpenMkdir: () -> Unit,
    onUseCurrent: () -> Unit,
) {
    val targetPath = manualPath.ifBlank { listing?.currentPath.orEmpty() }
    val isRootDir = FolderPath.isFilesystemRoot(targetPath)
    Row(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.SpaceBetween,
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(6.dp),
            modifier = Modifier.weight(1f),
        ) {
            OrcaTextAction(label = "快捷方式", onClick = onBackToShortcuts)
            Text(
                text = "$hostDisplayName 文件夹",
                style = MaterialTheme.typography.titleMedium.copy(fontWeight = FontWeight.SemiBold),
                color = MaterialTheme.colorScheme.onSurface,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
        OrcaTextAction(
            label = "新建文件夹",
            enabled = !loading && error == null && listing?.ok == true && !isRootDir,
            onClick = onOpenMkdir,
        )
    }

    // Editable path box (matching Kyllene's "网关上的文件夹" field) + jump action
    Row(
        modifier = Modifier.fillMaxWidth(),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        Surface(
            modifier = Modifier.weight(1f),
            shape = RoundedCornerShape(14.dp),
            color = OrcaColors.bgRaised,
            border = BorderStroke(1.dp, OrcaColors.borderSubtle),
        ) {
            Box(modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 10.dp)) {
                if (manualPath.isEmpty()) {
                    Text(
                        text = "输入电脑路径，例如 D:/Projects",
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.7f),
                    )
                }
                BasicTextField(
                    value = manualPath,
                    onValueChange = onManualPathChange,
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth(),
                    textStyle = MaterialTheme.typography.bodySmall.copy(color = MaterialTheme.colorScheme.onSurface),
                    cursorBrush = SolidColor(OrcaColors.accentBlue),
                    keyboardOptions = KeyboardOptions(imeAction = ImeAction.Go),
                    keyboardActions = KeyboardActions(onGo = { if (manualPath.isNotBlank() && !loading) onNavigate(manualPath.trim()) }),
                )
            }
        }
        OrcaTextAction(
            label = "前往",
            enabled = manualPath.isNotBlank() && !loading,
            onClick = { onNavigate(manualPath.trim()) },
        )
    }

    // Quick root / parent / home navigation chips
    val roots = listing?.roots.orEmpty()
    val homePath = listing?.homePath
    val parentPath = listing?.parentPath
    val normCurrent = FolderPath.normalize(listing?.currentPath.orEmpty())
    LazyRow(
        horizontalArrangement = Arrangement.spacedBy(6.dp),
        contentPadding = PaddingValues(vertical = 2.dp),
    ) {
        if (!parentPath.isNullOrBlank()) {
            item(key = "nav_up") {
                NavQuickPill(label = "上一级", active = false, enabled = !loading) { onNavigate(parentPath) }
            }
        }
        if (!homePath.isNullOrBlank()) {
            item(key = "nav_home") {
                NavQuickPill(
                    label = "主目录",
                    active = normCurrent.equals(FolderPath.normalize(homePath), ignoreCase = true),
                    enabled = !loading,
                ) { onNavigate(homePath) }
            }
        }
        items(roots, key = { "root:$it" }) { root ->
            NavQuickPill(
                label = root.trimEnd('/').ifEmpty { "/" },
                active = normCurrent.equals(FolderPath.normalize(root), ignoreCase = true),
                enabled = !loading,
            ) { onNavigate(root) }
        }
    }

    CompactSearchBar(
        value = filterPrefix,
        onValueChange = onFilterPrefixChange,
        placeholder = "筛选当前目录子文件夹…",
    )

    if (error != null) {
        OrcaInlineError(error)
        OrcaTextAction(label = "重新加载", onClick = onRetry)
    }

    if (loading && listing == null) {
        Column(verticalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.padding(vertical = 8.dp)) {
            SkeletonRow()
            SkeletonRow()
        }
    } else {
        val entries = listing?.entries.orEmpty()
        if (entries.isEmpty() && error == null) {
            Text(
                text =
                    if (filterPrefix.isNotBlank()) "当前目录下没有匹配 \"$filterPrefix\" 的子文件夹"
                    else "此目录下没有子文件夹，可直接点击下方按钮使用当前目录。",
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.padding(vertical = OrcaSpace.md),
            )
        } else {
            LazyColumn(
                verticalArrangement = Arrangement.spacedBy(5.dp),
                modifier = Modifier.fillMaxWidth().heightIn(min = 80.dp, max = 280.dp),
            ) {
                items(entries, key = { it.path }) { entry ->
                    Surface(
                        modifier =
                            Modifier
                                .fillMaxWidth()
                                .clip(RoundedCornerShape(12.dp))
                                .clickable(enabled = !loading) { onNavigate(entry.path) },
                        shape = RoundedCornerShape(12.dp),
                        color = OrcaColors.bgRaised.copy(alpha = 0.55f),
                        border = BorderStroke(0.75.dp, OrcaColors.borderSubtle),
                    ) {
                        Row(
                            modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 10.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(10.dp),
                        ) {
                            FolderGlyphIcon(tint = MaterialTheme.colorScheme.onSurfaceVariant, size = 18.dp)
                            Text(
                                text = entry.name,
                                style = MaterialTheme.typography.bodyMedium,
                                color = MaterialTheme.colorScheme.onSurface,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                                modifier = Modifier.weight(1f),
                            )
                            OrcaChevronRight(MaterialTheme.colorScheme.onSurfaceVariant, 13.dp)
                        }
                    }
                }
                if (listing?.hasMore == true) {
                    item(key = "has_more") {
                        Text(
                            text = "目录项过多，仅展示前 ${entries.size} 项，可输入关键字筛选",
                            style = MaterialTheme.typography.labelSmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            modifier = Modifier.padding(horizontal = 4.dp, vertical = 4.dp),
                        )
                    }
                }
            }
        }
    }

    Spacer(Modifier.height(2.dp))
    val currentShort = FolderPath.shortDisplay(targetPath, homePath)
    OrcaPrimaryButton(
        label = when {
            selecting -> "正在授权目录…"
            isRootDir -> "请进入具体文件夹后再选择"
            currentShort.isNotBlank() -> "使用此目录（$currentShort）"
            else -> "使用此目录"
        },
        enabled = !selecting && !isRootDir && targetPath.isNotBlank(),
        onClick = onUseCurrent,
    )
}

@Composable
private fun NavQuickPill(label: String, active: Boolean, enabled: Boolean = true, onClick: () -> Unit) {
    Surface(
        onClick = onClick,
        enabled = enabled,
        shape = RoundedCornerShape(OrcaRadius.pill),
        color = if (active) OrcaColors.accentBlue.copy(alpha = 0.14f) else OrcaColors.bgRaised,
        border = BorderStroke(1.dp, if (active) OrcaColors.accentBlue.copy(alpha = 0.5f) else OrcaColors.borderSubtle),
    ) {
        Text(
            text = label,
            style = MaterialTheme.typography.labelMedium,
            color = if (active) OrcaColors.accentBlue else MaterialTheme.colorScheme.onSurface,
            modifier = Modifier.padding(horizontal = 11.dp, vertical = 6.dp),
        )
    }
}

@Composable
private fun CompactSearchBar(
    value: String,
    onValueChange: (String) -> Unit,
    placeholder: String,
) {
    Surface(
        modifier = Modifier.fillMaxWidth(),
        shape = RoundedCornerShape(OrcaRadius.pill),
        color = OrcaColors.bgRaised,
        border = BorderStroke(1.dp, OrcaColors.borderSubtle),
    ) {
        Row(
            modifier = Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 9.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Box(modifier = Modifier.weight(1f)) {
                if (value.isEmpty()) {
                    Text(
                        text = placeholder,
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.7f),
                    )
                }
                BasicTextField(
                    value = value,
                    onValueChange = onValueChange,
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth(),
                    textStyle = MaterialTheme.typography.bodyMedium.copy(color = MaterialTheme.colorScheme.onSurface),
                    cursorBrush = SolidColor(OrcaColors.accentBlue),
                )
            }
            if (value.isNotEmpty()) {
                Text(
                    text = "清除",
                    style = MaterialTheme.typography.labelSmall,
                    color = OrcaColors.accentBlue,
                    modifier = Modifier.clickable { onValueChange("") },
                )
            }
        }
    }
}

@Composable
internal fun FolderGlyphIcon(tint: Color, size: Dp = 18.dp) {
    Canvas(Modifier.size(size)) {
        val w = this.size.width
        val h = this.size.height
        val stroke = Stroke(width = 1.6.dp.toPx(), cap = StrokeCap.Round, join = StrokeJoin.Round)
        val path = Path().apply {
            moveTo(w * 0.12f, h * 0.28f); lineTo(w * 0.38f, h * 0.28f); lineTo(w * 0.48f, h * 0.38f)
            lineTo(w * 0.88f, h * 0.38f); lineTo(w * 0.88f, h * 0.80f); lineTo(w * 0.12f, h * 0.80f); close()
        }
        drawPath(path = path, color = tint, style = stroke)
    }
}
