# AgentHub 系统架构

## 1. 总体拓扑

```text
开发机：agenthub-runner (agenthubd) ──► Codex (--codex-shared) / Claude / Antigravity 2.0 / ACP v1
  ├─ :4200 控制台 (local-web.token) + 按需 `ui` WebView2 + Win32 GDI 托盘
  └─ IPC v2 + RemoteJournal (64 MiB) + session_meta.db + UsageIndexDb v4 + 出站 TLS/WSS
        ▼
Gateway (@agent-pulse/api)：Ed25519 验签 | 6s 宽限 | PG/SQLite + remote.db | SWR 洞察缓存
        ▼
客户端：Web PWA (Vite 8 + Nginx ~8.4 MiB, @xiaoran7/agenthub-remote-core) & Android (Kotlin Compose)
```

## 2. 核心子系统职责

- **`agenthubd` (`crates/runner`)**：独占 `RemoteJournal` 与 `host_generation` 单写者锁，转录收敛于 `conversation/`。依托 `daemon_wire.rs` 零 DOM 投影、`session_meta.db`、`UsageIndexDb` v4、`LazySingleWorker` 与 `memory_trim.rs`，Windows `WorkingSetPrivate` `~1–4 MB`、Linux RSS `~13.5 MB`；592 个生产源码文件受 `check-line-limits.py`（`<=800` 行）守护。
- **本机控制台 (`127.0.0.1:4200`)**：`local-web.token`（`0600`/SDDL）种 `HttpOnly; SameSite=Strict` Cookie，内嵌资源与 20 枚厂商图标（源自 [yetone/magpie](https://github.com/yetone/magpie)），无头 `remote-run` 默认关闭 `--web`。
- **Adapters & ACP 插件**：5 大原生槽位（Codex、Claude Code/Desktop、Antigravity 2.0、DeepSeek）+ `~/.agenthub/plugins/` SHA-256 校验 ACP v1 插件（`agenthub/{probe,discover,models,history}`）。
- **Gateway、`remote-core` 与客户端**：`storableFrame()` 保留 `pending_approvals`/`pending_questions`（单机 20k/256 MiB），`RemoteStoreQueryCache` 回执同步脱水附件，`RunnerInsightsCache` 隔离 `${period}:summary` 并在换绑时清空；Web 消费 `@xiaoran7/agenthub-remote-core`，Android 采用零 DOM `FastJsonReader` 与 Keystore AES-256-GCM。

## 3. 安全边界

- `(owner_id, daemon_id, provider, provider_session_id) -> hub_session_id`；路径映射 `ws-{display}-{hash16}`，审批 Diff `<=64 KiB`（`[local_path_redacted]`），目录受 `fs_guard` 保护，API Key 永不出本机。
