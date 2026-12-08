# 原生 Android 客户端验收记录

`apps/android` 为对齐 `@agent-pulse/contracts/remote` 的 Kotlin + Jetpack Compose 原生 Remote v3 客户端（Keystore AES-256-GCM 凭据保护、零 DOM `FastJsonReader`、增量转录折叠）。

## 关键验收基线

- **Remote v3 原生架构与全量单测（v2.6.0 ~ v2.8.59）**：`testDebugUnitTest`（`386` 项单测全绿，0 编译告警）覆盖 Cookie 会话、字节流解析、`EventWindow` 快照裁剪、`CommandLedger` 幂等键、四级会话树、近 10 会话预热、实时通知守护与多机用量洞察。
- **模拟器与真机注意事项**：`Medium_Phone`（API 36）跑通多轮续聊、Diff 审批、中断与 Animator `0x`/`10x` 校验；模拟器须装 `x86_64`/universal 包，真机用 `arm64-v8a`。
