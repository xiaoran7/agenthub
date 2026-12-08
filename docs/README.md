# AgentHub 文档索引

## 权威文档导航

- **产品与架构**：[PRD](PRD.md) · [ARCHITECTURE](ARCHITECTURE.md) · [DESIGN_SYSTEM](DESIGN_SYSTEM.md)
- **协议与传输**：[SYNC_PROTOCOL](SYNC_PROTOCOL.md) · [TRANSPORT_ARCHITECTURE](TRANSPORT_ARCHITECTURE.md)
- **部署与验收**：[DEPLOYMENT](DEPLOYMENT.md) · [PITFALLS](PITFALLS.md) · [M4_VALIDATION](M4_VALIDATION.md) · [ANDROID_VALIDATION](ANDROID_VALIDATION.md)
- **开源与历史**：[OPEN_SOURCE_GUIDE](OPEN_SOURCE_GUIDE.md)（[COMMUNITY_SUBMISSIONS](COMMUNITY_SUBMISSIONS.md) · [DISCUSSIONS_QA_SEEDS](DISCUSSIONS_QA_SEEDS.md) · [LAUNCH_COPYWRITING](LAUNCH_COPYWRITING.md)）· [CHANGELOG](CHANGELOG.md)

## 当前实现状态（v2.8.59）

| 模块 | 实现基线 |
| :--- | :--- |
| **Runner (`crates/runner`)** | Rust 单二进制（Windows `~1–4 MB` WorkingSet / Linux `~13.5 MB` RSS，579 单测），`:4200` 控制台、按需 `ui` WebView2、Win32 托盘、`session_meta.db`、`UsageIndexDb` v4 |
| **Adapters & Plugins** | Codex（`--codex-shared`）、Claude Code/Desktop、Antigravity 2.0（零 DOM ConnectRPC）+ SHA-256 ACP v1 插件 |
| **Remote Core & Contracts** | `@xiaoran7/agenthub-remote-core`（12 单测）与 `@agent-pulse/contracts`（33 单测）双向编译等价 |
| **Gateway (`services/api`)** | Fastify v3（156 单测）：Ed25519 验签、20k/256 MiB 回放、`RemoteStoreQueryCache`、`:summary` 隔离 `RunnerInsightsCache` |
| **Web & Android** | Vite 8 + Nginx（185 单测，`~8.4 MiB`）与 Kotlin Compose（`versionCode = 196`，385 单测），592 个生产文件 `<=800` 行 |
