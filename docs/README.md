# AgentHub 文档索引

## 权威文档导航

- **产品与架构**：[PRD](PRD.md) · [ARCHITECTURE](ARCHITECTURE.md) · [DESIGN_SYSTEM](DESIGN_SYSTEM.md)
- **协议与传输**：[SYNC_PROTOCOL](SYNC_PROTOCOL.md) · [TRANSPORT_ARCHITECTURE](TRANSPORT_ARCHITECTURE.md)
- **部署与验收**：[DEPLOYMENT](DEPLOYMENT.md) · [PITFALLS](PITFALLS.md) · [M4_VALIDATION](M4_VALIDATION.md) · [ANDROID_VALIDATION](ANDROID_VALIDATION.md)
- **开源与历史**：[OPEN_SOURCE_GUIDE](OPEN_SOURCE_GUIDE.md)（[COMMUNITY_SUBMISSIONS](COMMUNITY_SUBMISSIONS.md) · [DISCUSSIONS_QA_SEEDS](DISCUSSIONS_QA_SEEDS.md) · [LAUNCH_COPYWRITING](LAUNCH_COPYWRITING.md)）· [CHANGELOG](CHANGELOG.md)

## 当前实现状态（v2.8.81）

| 模块 | 实现基线 |
| :--- | :--- |
| **Runner (`crates/runner`)** | Rust 单二进制（默认含可选 `desktop-ui` 托盘/WebView2，支持 `--no-default-features` / `--no-tray` 无头嵌入），`:4200` 控制台、`session_meta.db`、`UsageIndexDb` v5（含 `ttft_ms` 与实测解码速度） |
| **Adapters & Plugins** | Codex（`--codex-shared`、`/goal`、`turn/steer`）、Claude Code/Desktop、Antigravity 2.0（零 DOM ConnectRPC + `conversations/*.db`）+ 全引擎子代理只读预览 + SHA-256 ACP v1 插件 |
| **Remote Core & Contracts** | `@xiaoran7/agenthub-remote-core`（34 契约 + 24 核心单测）含子代理状态机、无状态早退折叠与实测速度格式化，与 Android 双向等价 |
| **Gateway (`services/api`)** | Fastify v3（185 单测）：Ed25519 验签、20k/256 MiB 回放、订阅者隔离 FCM 系统推送、`RemoteAuthCache` 即时角色失效、SQLite `json_each` 批量入库、跨端委派与归档 |
| **Web & Android** | Vite 8 + Nginx（185 单测，含 WCAG 2.2 AA 对比度/焦点管理/ARIA 导航/24px 目标尺寸守卫）与 Kotlin Compose（`versionCode = 218`），628 个生产文件 `<=800` 行 |
