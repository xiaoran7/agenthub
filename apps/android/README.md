# AgentHub Android (`apps/android`)

Kotlin + Jetpack Compose 原生 Remote v3 客户端（v2.8.59，`versionCode = 196`），对齐 `@agent-pulse/contracts/remote`，支持零 DOM 字节流解析、增量转录折叠、Diff 审批、多选问答、多机用量洞察与 Keystore AES-256-GCM 凭据保护。

## 构建与验证

```powershell
.\gradlew.bat testDebugUnitTest lintDebug assembleDebug
.\gradlew.bat --stop
adb reverse tcp:3001 tcp:3001
```
