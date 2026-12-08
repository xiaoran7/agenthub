package com.agentplatform.mobile.ui

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.width
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.foundation.layout.defaultMinSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.agentplatform.mobile.data.EffortLevel
import com.agentplatform.mobile.data.PermissionMode
import com.agentplatform.mobile.data.RemoteAttachment

@Composable
internal fun LaunchFloatingComposer(
    prompt: String,
    onPromptChange: (String) -> Unit,
    placeholderText: String,
    workspace: String,
    modelDisplay: String,
    modelSelected: Boolean,
    effort: EffortLevel,
    permissionMode: PermissionMode,
    attachments: List<RemoteAttachment>,
    submitting: Boolean,
    attaching: Boolean,
    canSubmit: Boolean,
    onOpenAttach: () -> Unit,
    onOpenWorkspace: () -> Unit,
    onOpenModel: () -> Unit,
    onOpenEffort: () -> Unit,
    onOpenPermission: () -> Unit,
    onSubmit: () -> Unit,
) {
    Surface(
        modifier =
            Modifier
                .fillMaxWidth()
                .padding(horizontal = OrcaSpace.md, vertical = OrcaSpace.sm),
        shape = RoundedCornerShape(24.dp),
        color = OrcaColors.bgPanel,
        border =
            BorderStroke(
                1.dp,
                if (canSubmit) OrcaColors.accentBlue.copy(alpha = 0.5f)
                else OrcaColors.borderStrong,
            ),
        shadowElevation = 4.dp,
    ) {
        Column(
            modifier =
                Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 12.dp, vertical = 10.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Box(
                modifier = Modifier.fillMaxWidth().defaultMinSize(minHeight = 40.dp).padding(horizontal = 2.dp),
                contentAlignment = Alignment.CenterStart,
            ) {
                if (prompt.isEmpty()) {
                    Text(
                        text = placeholderText,
                        style = MaterialTheme.typography.bodyMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.68f),
                    )
                }
                BasicTextField(
                    value = prompt,
                    onValueChange = onPromptChange,
                    enabled = !submitting,
                    modifier =
                        Modifier
                            .fillMaxWidth()
                            .semantics { contentDescription = "任务输入框" },
                    textStyle =
                        MaterialTheme.typography.bodyMedium.copy(
                            color = MaterialTheme.colorScheme.onSurface,
                            fontSize = 15.sp,
                            lineHeight = 22.sp,
                        ),
                    cursorBrush = SolidColor(OrcaColors.accentBlue),
                    maxLines = 5,
                    keyboardOptions = KeyboardOptions(imeAction = ImeAction.Send),
                    keyboardActions = KeyboardActions(onSend = { onSubmit() }),
                )
            }
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                Surface(
                    onClick = onOpenAttach,
                    enabled = !submitting && !attaching,
                    modifier =
                        Modifier
                            .size(38.dp)
                            .semantics { contentDescription = "添加附件" },
                    shape = CircleShape,
                    color =
                        if (attachments.isNotEmpty()) OrcaColors.accentBlue.copy(alpha = 0.14f)
                        else OrcaColors.bgRaised,
                    border =
                        BorderStroke(
                            1.dp,
                            if (attachments.isNotEmpty()) OrcaColors.accentBlue.copy(alpha = 0.5f)
                            else OrcaColors.borderSubtle,
                        ),
                ) {
                    Box(contentAlignment = Alignment.Center) {
                        OrcaPlusIcon(
                            tint =
                                if (attachments.isNotEmpty()) OrcaColors.accentBlue
                                else MaterialTheme.colorScheme.onSurface,
                            size = 17.dp,
                        )
                    }
                }
                Box(
                    modifier = Modifier.weight(1f),
                    contentAlignment = Alignment.CenterStart,
                ) {
                    LazyRow(
                        modifier = Modifier.fillMaxWidth(),
                        contentPadding = PaddingValues(end = 14.dp),
                        horizontalArrangement = Arrangement.spacedBy(5.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        item(key = "chip_ws") {
                            LaunchDockChip(
                                label = "目录",
                                value =
                                    workspace.ifBlank { "选择" }.let {
                                        if (workspace.isBlank()) it else workspaceLabel(it)
                                    },
                                highlighted = workspace.isBlank(),
                                onClick = onOpenWorkspace,
                            )
                        }
                        item(key = "chip_model") {
                            LaunchDockChip(
                                label = "模型",
                                value = modelDisplay,
                                highlighted = modelSelected,
                                onClick = onOpenModel,
                            )
                        }
                        item(key = "chip_effort") {
                            LaunchDockChip(
                                label = "思考",
                                value = effort.label,
                                highlighted = effort != EffortLevel.DEFAULT,
                                onClick = onOpenEffort,
                            )
                        }
                        item(key = "chip_perm") {
                            LaunchDockChip(
                                label = "权限",
                                value = permissionMode.label,
                                highlighted = permissionMode != PermissionMode.DEFAULT,
                                onClick = onOpenPermission,
                            )
                        }
                    }
                    Box(
                        modifier =
                            Modifier
                                .align(Alignment.CenterEnd)
                                .width(16.dp)
                                .height(34.dp)
                                .background(
                                    Brush.horizontalGradient(
                                        listOf(Color.Transparent, OrcaColors.bgPanel),
                                    ),
                                ),
                    )
                }
                Box(
                    modifier =
                        Modifier
                            .size(38.dp)
                            .background(
                                if (canSubmit) OrcaColors.surfaceBright
                                else MaterialTheme.colorScheme.surfaceVariant,
                                CircleShape,
                            )
                            .clip(CircleShape)
                            .semantics { contentDescription = "发送任务" }
                            .clickable(enabled = canSubmit) { onSubmit() },
                    contentAlignment = Alignment.Center,
                ) {
                    if (submitting || attaching) {
                        CircularProgressIndicator(
                            modifier = Modifier.size(16.dp),
                            strokeWidth = 1.6.dp,
                            color = OrcaColors.onBright,
                        )
                    } else {
                        OrcaSendIcon(
                            tint =
                                if (canSubmit) OrcaColors.onBright
                                else MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.5f),
                        )
                    }
                }
            }
        }
    }
}
