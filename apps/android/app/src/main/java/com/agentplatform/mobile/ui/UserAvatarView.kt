package com.agentplatform.mobile.ui

import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.compositeOver
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.agentplatform.mobile.data.AvatarStore
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/**
 * Reusable circular user avatar that renders the user's custom gallery photo
 * when configured, falling back to a soft brand-tinted initial badge.
 */
@Composable
internal fun UserAvatarCircle(
    identity: String,
    size: Dp,
    modifier: Modifier = Modifier,
    avatarVersion: Long = LocalAvatarVersion.current,
    showEditBadge: Boolean = false,
    contentDesc: String = "更换头像",
    onClick: (() -> Unit)? = null,
) {
    val context = LocalContext.current
    val store = remember(context) { AvatarStore(context) }
    val customBitmap =
        produceState<ImageBitmap?>(initialValue = null, avatarVersion) {
            value =
                if (avatarVersion > 0L) {
                    withContext(Dispatchers.IO) { store.loadImageBitmap(avatarVersion) }
                } else {
                    null
                }
        }.value

    val isLight = LocalAppearance.current.light
    val colors = MaterialTheme.colorScheme
    val fallbackBg =
        OrcaColors.accentBlue
            .copy(alpha = if (isLight) 0.11f else 0.22f)
            .compositeOver(colors.surface)

    val clickMod =
        if (onClick != null) {
            Modifier
                .clip(CircleShape)
                .clickable(role = Role.Button, onClick = onClick)
                .semantics { contentDescription = contentDesc }
        } else {
            Modifier
        }

    Box(modifier = modifier.size(size), contentAlignment = Alignment.Center) {
        Surface(
            modifier = Modifier.fillMaxSize().then(clickMod),
            shape = CircleShape,
            color = fallbackBg,
            border =
                if (customBitmap != null) {
                    BorderStroke(1.dp, if (LocalAcrylicGlass.current) acrylicBorderColor() else OrcaColors.borderSubtle)
                } else {
                    null
                },
        ) {
            Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                if (customBitmap != null) {
                    Image(
                        bitmap = customBitmap,
                        contentDescription = null,
                        contentScale = ContentScale.Crop,
                        modifier = Modifier.fillMaxSize(),
                    )
                } else if (identity.isNotBlank()) {
                    val initial = String(Character.toChars(identity.codePointAt(0))).uppercase()
                    val fontSize = (size.value * 0.42f).sp
                    Text(
                        text = initial,
                        style = MaterialTheme.typography.titleMedium.copy(
                            fontSize = fontSize,
                            fontWeight = FontWeight.SemiBold,
                        ),
                        color = OrcaColors.accentBlue,
                    )
                } else {
                    AgentHubBrandMark(size = size * 0.56f)
                }
            }
        }
        if (showEditBadge) {
            Surface(
                modifier = Modifier.align(Alignment.BottomEnd).size(24.dp),
                shape = CircleShape,
                color = colors.primary,
                border = BorderStroke(2.dp, colors.background),
            ) {
                Box(contentAlignment = Alignment.Center) {
                    OrcaPlusIcon(tint = colors.onPrimary, size = 12.dp)
                }
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun AvatarEditorSheet(
    identity: String,
    avatarVersion: Long,
    onVersionChange: (Long) -> Unit,
    onDismiss: () -> Unit,
) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val store = remember(context) { AvatarStore(context) }
    val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)
    var hasAvatar by remember(avatarVersion) { mutableStateOf(avatarVersion > 0L) }
    var busy by remember { mutableStateOf(false) }
    var errorMessage by remember { mutableStateOf<String?>(null) }

    LaunchedEffect(avatarVersion) {
        hasAvatar = withContext(Dispatchers.IO) { store.exists() }
    }

    val picker =
        rememberLauncherForActivityResult(ActivityResultContracts.PickVisualMedia()) { uri ->
            if (uri == null) return@rememberLauncherForActivityResult
            busy = true
            errorMessage = null
            scope.launch {
                val res = withContext(Dispatchers.IO) { store.importFromUri(uri) }
                busy = false
                res
                    .onSuccess { ver ->
                        hasAvatar = true
                        onVersionChange(ver)
                    }
                    .onFailure { err ->
                        errorMessage = err.message ?: "导入头像失败，请换一张图片重试。"
                    }
            }
        }

    ModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = sheetState,
        containerColor = OrcaColors.bgPanel,
        shape = RoundedCornerShape(topStart = 24.dp, topEnd = 24.dp),
    ) {
        Column(
            modifier =
                Modifier
                    .fillMaxWidth()
                    .navigationBarsPadding()
                    .padding(start = OrcaSpace.lg, end = OrcaSpace.lg, bottom = OrcaSpace.xl),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(16.dp),
        ) {
            Column(
                modifier = Modifier.fillMaxWidth(),
                verticalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                Text(
                    text = "自定义头像",
                    style = MaterialTheme.typography.titleMedium.copy(fontWeight = FontWeight.SemiBold),
                    color = MaterialTheme.colorScheme.onSurface,
                )
                Text(
                    text = "从手机相册挑选照片作为侧边栏与个人页头像，自动居中裁剪并仅保存在本机。",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }

            Box(
                modifier =
                    Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(18.dp))
                        .background(MaterialTheme.colorScheme.background)
                        .padding(vertical = 26.dp),
                contentAlignment = Alignment.Center,
            ) {
                UserAvatarCircle(
                    identity = identity,
                    size = 96.dp,
                    avatarVersion = avatarVersion,
                )
            }

            if (errorMessage != null) {
                OrcaInlineError(errorMessage.orEmpty())
            }

            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(OrcaSpace.sm),
            ) {
                OrcaPrimaryButton(
                    label =
                        when {
                            busy -> "正在保存头像…"
                            hasAvatar -> "更换相册头像"
                            else -> "从相册选择头像"
                        },
                    enabled = !busy,
                    modifier = Modifier.weight(1f),
                    onClick = {
                        picker.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly))
                    },
                )
                if (hasAvatar) {
                    OrcaSecondaryButton(
                        label = "恢复默认",
                        enabled = !busy,
                        fillWidth = false,
                        onClick = {
                            scope.launch {
                                withContext(Dispatchers.IO) { store.clear() }
                                hasAvatar = false
                                onVersionChange(0L)
                            }
                        },
                    )
                }
            }
            Spacer(Modifier.height(2.dp))
        }
    }
}
