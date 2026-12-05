package com.agentplatform.mobile.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.displayCutout
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.union
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.layout.size
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.agentplatform.mobile.AppController
import com.agentplatform.mobile.data.AppConfig

@Composable
internal fun AuthGate(controller: AppController) {
    val ui = controller.state
    var base by rememberSaveable { mutableStateOf(controller.savedGatewayBase) }
    var email by rememberSaveable { mutableStateOf(controller.savedEmail) }
    var password by remember { mutableStateOf("") }
    var token by remember { mutableStateOf(ui.config?.accessToken.orEmpty()) }
    var devUser by rememberSaveable { mutableStateOf(controller.savedDevUser) }
    var advanced by rememberSaveable { mutableStateOf(false) }

    Box(
        modifier =
            Modifier
                .fillMaxSize()
                .statusBarsPadding()
                .windowInsetsPadding(WindowInsets.ime.union(WindowInsets.navigationBars))
                .windowInsetsPadding(WindowInsets.displayCutout.only(WindowInsetsSides.Horizontal)),
        contentAlignment = Alignment.Center,
    ) {
        Column(
            modifier =
                Modifier
                    .widthIn(max = 460.dp)
                    .fillMaxWidth()
                    .verticalScroll(rememberScrollState())
                    .padding(horizontal = OrcaSpace.xl, vertical = OrcaSpace.xl),
            verticalArrangement = Arrangement.Center,
        ) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(OrcaSpace.sm),
            ) {
                AgentHubBrandMark(size = 34.dp)
                Text(
                    text = "AgentHub",
                    style = MaterialTheme.typography.headlineMedium,
                    color = MaterialTheme.colorScheme.onBackground,
                )
            }
            Text(
                text = "电脑执行，手机接着做。",
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.padding(top = OrcaSpace.xs, bottom = OrcaSpace.xl),
            )

            var showPassword by remember { mutableStateOf(false) }
            val canSubmitLogin =
                !ui.authenticating && base.isNotBlank() && email.isNotBlank() && password.isNotEmpty()
            val submitLogin: () -> Unit = {
                if (canSubmitLogin) {
                    controller.login(email = email, password = password, gatewayBase = base)
                }
            }

            if (ui.restoringSession) {
                OrcaCard {
                    Column(
                        modifier = Modifier.fillMaxWidth().padding(OrcaSpace.xl),
                        horizontalAlignment = Alignment.CenterHorizontally,
                        verticalArrangement = Arrangement.spacedBy(OrcaSpace.md),
                    ) {
                        CircularProgressIndicator(
                            modifier = Modifier.size(26.dp),
                            strokeWidth = 2.5.dp,
                            color = OrcaColors.accentBlue,
                        )
                        Text(
                            text = "正在恢复登录状态…",
                            style = MaterialTheme.typography.titleMedium,
                            color = MaterialTheme.colorScheme.onSurface,
                        )
                        val hostHint = ui.config?.gatewayBase.orEmpty()
                        if (hostHint.isNotBlank()) {
                            Text(
                                text = hostHint,
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                        }
                        OrcaTextAction(label = "切换账号或重新输入") {
                            controller.logout()
                        }
                    }
                }
            } else {
                OrcaCard {
                    Column(
                        modifier = Modifier.fillMaxWidth().padding(OrcaSpace.lg),
                        verticalArrangement = Arrangement.spacedBy(OrcaSpace.md),
                    ) {
                        GatewayField(
                            value = base,
                            onValueChange = { base = it },
                            label = "Gateway 地址",
                            placeholder = "https://gateway.example.com",
                            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri, imeAction = ImeAction.Next),
                        )
                        GatewayField(
                            value = email,
                            onValueChange = { email = it },
                            label = "邮箱",
                            placeholder = "you@example.com",
                            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Email, imeAction = ImeAction.Next),
                        )
                        GatewayField(
                            value = password,
                            onValueChange = { password = it },
                            label = "密码",
                            placeholder = "账号密码",
                            secret = !showPassword,
                            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password, imeAction = ImeAction.Done),
                            keyboardActions = KeyboardActions(onDone = { submitLogin() }),
                            trailingActionLabel = if (showPassword) "隐藏" else "显示",
                            onTrailingAction = { showPassword = !showPassword },
                        )
                        if (ui.error != null) {
                            Text(
                                text = ui.error,
                                style = MaterialTheme.typography.bodySmall,
                                color = OrcaColors.accentRed,
                            )
                        }
                        OrcaPrimaryButton(
                            label = if (ui.authenticating) "正在登录…" else "登录",
                            enabled = canSubmitLogin,
                            onClick = submitLogin,
                        )
                        if (ui.config?.hasCredential == true || ui.config?.developmentUserId?.isNotBlank() == true) {
                            OrcaTextAction(
                                label = if (ui.authenticating) "正在重新连接…" else "重试已保存的登录",
                                enabled = !ui.authenticating,
                            ) {
                                controller.signInWithSavedCredential()
                            }
                        }
                        OrcaTextAction(
                            label = if (advanced) "收起高级连接" else "改用访问令牌 / 本机开发",
                            enabled = !ui.authenticating,
                        ) { advanced = !advanced }
                        if (advanced) {
                            GatewayField(
                                value = token,
                                onValueChange = { token = it },
                                label = "访问令牌（单机部署）",
                                placeholder = "Bearer token",
                                secret = true,
                            )
                            GatewayField(
                                value = devUser,
                                onValueChange = { devUser = it },
                                label = "开发用户（仅本机回环）",
                                placeholder = "local-user",
                            )
                            OrcaSecondaryButton(
                                label = if (ui.authenticating) "正在连接…" else "用此凭据连接",
                                enabled = !ui.authenticating && base.isNotBlank(),
                            ) {
                                val error =
                                    controller.saveConfig(
                                        AppConfig(
                                            gatewayBase = base,
                                            accessToken = token,
                                            developmentUserId = devUser,
                                        ),
                                    )
                                if (error != null) {
                                    controller.reportError(error)
                                } else {
                                    controller.rememberServerAddress(
                                        gatewayBase = base,
                                        email = email,
                                        devUser = devUser,
                                    )
                                }
                            }
                        }
                    }
                }
            }

            Text(
                text = "凭据由 Android Keystore 加密保存，不写入日志，不参与备份。",
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.padding(top = OrcaSpace.md),
            )
        }
    }
}

@Composable
internal fun GatewayField(
    value: String,
    onValueChange: (String) -> Unit,
    label: String,
    placeholder: String,
    secret: Boolean = false,
    singleLine: Boolean = true,
    keyboardOptions: KeyboardOptions = KeyboardOptions.Default,
    keyboardActions: KeyboardActions = KeyboardActions.Default,
    trailingActionLabel: String? = null,
    onTrailingAction: (() -> Unit)? = null,
) {
    OutlinedTextField(
        value = value,
        onValueChange = onValueChange,
        modifier = Modifier.fillMaxWidth(),
        keyboardOptions = keyboardOptions,
        keyboardActions = keyboardActions,
        trailingIcon =
            if (trailingActionLabel != null && onTrailingAction != null) {
                {
                    OrcaTextAction(label = trailingActionLabel, onClick = onTrailingAction)
                }
            } else {
                null
            },
        label = {
            Text(
                text = label,
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        },
        placeholder = {
            Text(
                text = placeholder,
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.6f),
            )
        },
        singleLine = singleLine,
        textStyle =
            MaterialTheme.typography.bodyMedium.copy(
                fontFamily = if (secret) FontFamily.SansSerif else FontFamily.Default,
                color = MaterialTheme.colorScheme.onSurface,
            ),
        visualTransformation =
            if (secret) PasswordVisualTransformation() else VisualTransformation.None,
        shape = RoundedCornerShape(OrcaRadius.input),
        colors =
            OutlinedTextFieldDefaults.colors(
                focusedContainerColor = MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.35f),
                unfocusedContainerColor = Color.Transparent,
                focusedBorderColor = OrcaColors.accentBlue,
                unfocusedBorderColor = MaterialTheme.colorScheme.outline,
                cursorColor = OrcaColors.accentBlue,
            ),
    )
}

@Composable
internal fun ScreenHeader(
    title: String,
    subtitle: String,
    statusColor: Color,
    onBack: (() -> Unit)? = null,
    actions: @Composable () -> Unit = {},
) {
    Row(
        modifier =
            Modifier
                .fillMaxWidth()
                .padding(horizontal = OrcaSpace.sm, vertical = OrcaSpace.xs),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        if (onBack != null) {
            OrcaIconButton(onClick = onBack) {
                OrcaBackChevron(MaterialTheme.colorScheme.onSurface)
            }
        } else {
            Spacer(Modifier.width(OrcaSpace.sm))
        }
        Column(
            modifier = Modifier.weight(1f).padding(start = OrcaSpace.xs),
            verticalArrangement = Arrangement.spacedBy(OrcaSpace.xxs),
        ) {
            Text(
                text = title,
                style = MaterialTheme.typography.titleMedium,
                color = MaterialTheme.colorScheme.onSurface,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(OrcaSpace.xs),
            ) {
                OrcaStatusDot(statusColor, 5.dp)
                Text(
                    text = subtitle,
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
        }
        actions()
    }
}
