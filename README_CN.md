<p align="center">
  <a href="https://agenthub.tannerlab.xyz/?lang=zh">
    <img src="docs/screenshots/social-preview.png" alt="AgentHub — 官方 AI 编程智能体的开源自部署远程控制面" width="100%" />
  </a>
</p>

<h1 align="center">AgentHub</h1>

<p align="center">
  <strong>官方 AI 编程智能体的开源自部署远程续聊与跨端控制面</strong><br />
  随时在桌面浏览器、手机 Web PWA 或原生 Android 客户端继续 <strong>Claude Code</strong>、<strong>OpenAI Codex</strong>、<strong>Google Antigravity (<code>agy</code>)</strong>、<strong>Claude Desktop</strong>、<strong>DeepSeek Harness</strong> 与经 SHA-256 校验的 <strong>ACP v1 插件</strong>（Gemini CLI、Grok Build、ZCode）会话——<strong>开发机零入站端口</strong>，<strong>API Key 永不出本机</strong>。
</p>

<p align="center">
  <a href="https://agenthub.tannerlab.xyz/?lang=zh"><b>官方网站</b></a> •
  <a href="README.md">English</a> •
  <a href="README_CN.md"><b>简体中文</b></a> •
  <a href="https://github.com/xiaoran7/agenthub/releases">版本与 APK 下载</a> •
  <a href="https://github.com/xiaoran7/agenthub-plugins">ACP 插件仓</a> •
  <a href="https://github.com/xiaoran7/agenthub/discussions">问答社区</a> •
  <a href="llms.txt">llms.txt</a>
</p>

<p align="center">
  <a href="https://github.com/xiaoran7/agenthub/releases"><img src="https://img.shields.io/github/v/release/xiaoran7/agenthub?style=flat-square&color=176650" alt="Latest Release" /></a>
  <a href="https://github.com/xiaoran7/agenthub/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/xiaoran7/agenthub/ci.yml?style=flat-square&label=CI" alt="CI Status" /></a>
  <a href="https://github.com/xiaoran7/agenthub/stargazers"><img src="https://img.shields.io/github/stars/xiaoran7/agenthub?style=flat-square&color=10b981" alt="GitHub Stars" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/github/license/xiaoran7/agenthub?style=flat-square&color=64748b" alt="MIT License" /></a>
  <a href="llms.txt"><img src="https://img.shields.io/badge/llms.txt-ready-8b5cf6?style=flat-square" alt="llms.txt" /></a>
  <img src="https://img.shields.io/badge/Rust-2024-f97316?style=flat-square" alt="Rust 2024" />
  <img src="https://img.shields.io/badge/Android-Kotlin%20Compose-3ddc84?style=flat-square" alt="Android Kotlin Compose" />
  <img src="https://img.shields.io/badge/Node-%3E%3D22-10b981?style=flat-square" alt="Node >=22" />
</p>

---

## 为什么选择 AgentHub？

厂商自带的远程功能把你锁死在单一生态和闭源云中继里；而用手机 SSH / `tmux` / Termux 盯 120 列原始终端流，不仅看代码 Diff 吃力，确认工具审批也很容易误操作。

**AgentHub** 不重复造推理循环，而是通过官方原生协议直接托管开发机上的 CLI 智能体。常驻仅约 `13.5 MB` 内存的**纯 Rust 单二进制守护进程** (`agenthub-runner`) 经 **Tailnet、局域网或自部署 HTTPS Relay** 主动出站，让你在任意浏览器或 Android 手机上零侵入预览桌面实时会话、审批脱敏红绿 Diff、远程浏览目录、查看多机 Token 花费与 MCP 清单，或一键急停。

| 约 `13.5 MB` Rust Runner | 约 `8.4 MiB` 静态 Web 前门 | `0` 开发机入站端口 | `5 原生 + ACP v1` 生态 |
| :--- | :--- | :--- | :--- |
| 事件驱动 `:4200` 控制台、原生 Win32 托盘、64 MiB 封顶事件库、`UsageIndexDb` 账本 | Vite 8 静态产物 + Nginx 同源反代，零解析 SSE 与 SWR 远端洞察缓存 | 仅主动出站 TLS/WSS，支持 Tailnet / 局域网自动容灾与 `tailscale serve` | Antigravity 2.0、Codex (`--codex-shared`)、Claude Code、Claude Desktop、DeepSeek 与校验插件 |

---

## 多端实拍

<table>
  <tr>
    <td width="64%" valign="top">
      <img src="docs/screenshots/web-desktop-dark.png" alt="AgentHub 桌面 Web 远程控制台，展示多机会话列表、可折叠思考与行内 Rust 代码 Diff" />
      <p align="center"><sub><strong>Web 桌面远程控制台（森墨深色）</strong> — 多机会话、行内代码 Diff 与折叠推理过程</sub></p>
    </td>
    <td width="36%" valign="top">
      <img src="docs/screenshots/android-antigravity-light.png" alt="AgentHub 原生 Android 客户端青岚浅色主题，展示 Antigravity 实时流与本机路径脱敏" />
      <p align="center"><sub><strong>原生 Android（青岚浅色）</strong> — Antigravity 实时流与路径脱敏</sub></p>
    </td>
  </tr>
  <tr>
    <td colspan="2" valign="top">
      <img src="docs/screenshots/runner-usage.png" alt="AgentHub 本机 :4200 控制台 UsageIndexDb 用量分析视图，展示调用量、Token、费用、缓存命中率与 53 周热力图" />
      <p align="center"><sub><strong>本机与远程多机用量账本（<code>UsageIndexDb</code>）</strong> — 费用、净 Token、缓存命中率与 53 周翠绿热力图</sub></p>
    </td>
  </tr>
</table>

---

## 方案对比

| 对比维度 | **AgentHub (MIT)** | Claude Code Remote Control | Happy / RunPane (开源中继) | tmux / zellij + 手机 SSH |
| :--- | :--- | :--- | :--- | :--- |
| **支持智能体** | **5 大原生核心**（Claude Code、Codex、Antigravity 2.0、Claude Desktop、DeepSeek）+ **SHA-256 ACP v1 插件**（Gemini CLI、Grok Build、ZCode） | 仅 Claude Code（绑定 Anthropic） | 多智能体包装器 / ACP 中继 | 任意命令行（仅原始文本流） |
| **自部署与数据主权** | **100% 自部署**：单条 Docker Compose（内置 Node 22 SQLite，零外部库）或私有 `tailscale serve`，支持纯本机 `:4200` | 闭源官方云中继 | 托管或自部署端到端中继 | 需自建 SSH 入口或 VPN |
| **开发机端口与容灾** | **0 入站端口**；纯主动出站 TLS/WSS，支持 **Tailnet / 局域网 -> 公网 HTTPS Relay** 自动无缝回退 | 0 入站端口（仅走官方云） | 出站连接中继 | 需暴露 SSH 端口或穿透隧道 |
| **桌面与手机协同** | 默认只读**零侵入 `PREVIEW`**，发消息按 `host_generation` 接管写权，空闲自动回收，支持 `--codex-shared` | 单会话链接，电脑休眠即断 | 后台守护进程 | 共享终端易光标与尺寸打架 |
| **移动端 Diff 与审批** | 结构化红绿脱敏 Diff（`<=64 KiB`）、多选卡片、跨机 **"正在工作"** 审批箱与 `client_cmd_id` 幂等 | 官方 Claude App / Web | 配套移动端 / Web 界面 | 6 寸屏硬挤 120 列折行 |
| **多机用量与 MCP 洞察** | 内置 `UsageIndexDb`（费用、净 Token、缓存命中率、53 周热力图）+ 脱敏 MCP/技能/钩子清单直达手机与 Web | 未提供 | 有限或外部工具 | 无 |
| **客户端与内存占用** | **约 `13.5 MB` Rust Runner** + 约 `8.4 MiB` Nginx Web PWA + **Kotlin Compose 原生 Android** | 官方 Claude 客户端 | 移动端 / Web（宿主常为 Node/Electron） | 终端模拟器 |
| **隐私边界与协议** | **MIT 开源**、零遥测、**API Key 永不出本机**、`ws-*` 路径脱敏、`fs_guard` 目录围栏、锁屏脱敏提醒 | 闭源，转录经厂商服务器 | MIT，加密中继 | 暴露完整 Shell 权限 |

---

## 支持的官方运行时与 ACP v1 插件

| 运行时 | 接入方式 | 核心能力 |
| :--- | :--- | :--- |
| **Claude Code** | 原生核心 | 会话创建/续聊/发现、真实 ID 晋升、结构化工具审批、后台任务同步与用量统计 |
| **OpenAI Codex** | 原生核心 | 原生 `app-server` 协议、可选 `--codex-shared` 本机共享中枢（CLI 与手机共用活进程）、6.9 倍冷扫提速 |
| **Google Antigravity 2.0 (`agy`)** | 原生核心 | 持久化 `stream-json` 与守护进程实时步进流、模型/思考强度切换、零侵入实时预览 |
| **Claude Desktop** | 原生核心 | 本机会话发现、转录索引与用量统计 |
| **DeepSeek Harness** | 原生核心 | 原生 Harness 执行与会话跟踪 |
| **Gemini CLI / Grok Build / ZCode** | [ACP v1 插件仓](https://github.com/xiaoran7/agenthub-plugins) | SHA-256 校验 JSON-RPC 2.0 stdio 适配器（`~/.agenthub/plugins/`），支持在 Android 或 Web 远程安装启停 |

---

## 架构拓扑与安全边界

```text
开发机：Antigravity 2.0 | OpenAI Codex (--codex-shared) | Claude Code | Claude Desktop | DeepSeek + ACP v1 插件
                                    ▲  (官方原生协议 / ACP JSON-RPC 2.0)
                                    ▼
              agenthub-runner (纯 Rust 单二进制守护进程, ~13.5 MB RSS, 64 MiB 封顶事件库)
                ├─ 内嵌 :4200 控制台 (local-web.token) + Win32 托盘 + 按需隔离 WebView2 UI
                ├─ 冷热分层 UsageIndexDb + 联邦 MCP/Skills/Hooks 采集器（出站前自动脱敏）
                └─ 主动出站 TLS/WSS（Tailnet / 局域网 4s 快速探活 -> 公网 HTTPS Relay 回退）
                                    │
                                    ▼
              自部署 Gateway (@agent-pulse/api, Fastify / TypeScript, 内置 Node 22 SQLite)
                ├─ Ed25519 设备验签、团队角色护栏与 HttpOnly Cookie 会话
                ├─ 有界 2 万条 / 256 MiB Remote v3 事件回放库与零解析 SSE 广播
                └─ SQLite SWR 远端洞察缓存（电脑离线仍可查最近用量与 MCP 快照）
                                    │  (HTTPS / WSS / SSE)
                                    ▼
              跨端界面：静态 Web PWA (Vite 8 + Nginx ~8.4 MiB) 与原生 Android (Kotlin Compose)
```

- **API Key 永不上传**：Anthropic、OpenAI、Google 及本地代理凭据仅留在开发机官方运行时内部。
- **路径脱敏与 `fs_guard` 围栏**：物理路径映射为 `ws-{display}-{hash16}`，审批 Diff 封顶 `<=64 KiB` 并替换为 `[local_path_redacted]`；远程目录浏览由 `fs_guard` 拦截 `.ssh`、`.gnupg`、`.aws`、`.kube`、`.agenthub`、系统根目录与越界符号链接。
- **远端洞察密钥清洗**：MCP 环境变量与请求头仅保留键名、URL 凭据与敏感命令行参数出站前强制清洗。
- **水位线幂等与毒帧隔离**：每次写操作绑定 `client_cmd_id`，断线重连仅补发 `ack_watermark` 之后帧，异常协议帧自动隔离不阻塞整机。

---

## 快速开始

### 1. 零服务器本机模式（本机控制台、用量账本与 ACP 插件）

前往 **[GitHub Releases](https://github.com/xiaoran7/agenthub/releases/latest)** 下载预编译 Windows x64 Runner 与签名 Android APK（附完整 SHA-256 校验清单），或使用 Rust 2024 源码编译：

```bash
agenthub-runner web      # 启动带令牌保护的 :4200 本机控制台
agenthub-runner daemon   # 后台守护与系统托盘常驻（约 13.5 MB 内存）
```

### 2. 三步自部署全栈远程控制面（Docker Compose 纯 SQLite）

无需外接数据库，内置 Node 22 SQLite 开箱即用（PostgreSQL 可选）：

```bash
git clone https://github.com/xiaoran7/agenthub.git && cd agenthub
cp deploy/docker.env.selfhost.example deploy/docker.env
chmod 600 deploy/docker.env
# 用 `openssl rand -base64 32` 生成 >=32 字节密钥填入 AGENT_PULSE_LOGIN_RATE_LIMIT_SECRET
docker compose --env-file deploy/docker.env -f deploy/docker-compose.selfhost.yml up -d --build
```

### 3. 零公网端口 Tailscale Serve 与多通道容灾（可选）

```bash
# 在 Tailnet 内网关机执行：
tailscale serve --https=3443 http://127.0.0.1:3000

# 在开发机启动 Runner（优先直连私网 Tailnet/LAN，切网自动回退公网 Relay）：
agenthub-runner daemon --preferred-server https://your-gateway.ts.net:3443 --codex-shared
```

### 4. 源码构建与自动化门禁（Node >= 22, Rust 2024）

```bash
npm ci
npm start --workspace @agent-pulse/api    # Gateway API (http://127.0.0.1:3001)
npm run dev --workspace @agent-pulse/web  # Vite Web UI (http://127.0.0.1:5173)
cargo run -p agenthub-runner -- daemon    # 本机 Rust Runner
```

验证门禁：

```bash
python3 scripts/check-line-limits.py
cargo fmt --all --check && cargo clippy --workspace --all-targets -- -D warnings && cargo test --workspace
npm run format:check && npm run typecheck && npm test
```

---

## 常见问题

<details>
<summary><strong>手机打开电脑正在运行的会话，会打断桌面的任务或抢焦点吗？</strong></summary>
<p>不会。所有支持的引擎默认以只读 <code>ConnectMode.PREVIEW</code> 打开桌面实时会话，绝不抢焦点；仅当你发送后续指令时才会通过 <code>host_generation</code> 代际隔离接管写权，空闲自动归还，或开启 <code>--codex-shared</code> 让桌面 Codex CLI 与手机共用同一活进程。</p>
</details>

<details>
<summary><strong>自部署一定要装 PostgreSQL 或买公网服务器吗？</strong></summary>
<p>不需要外部数据库，Docker Compose 默认使用 Node 22 内置 SQLite。若所有设备都在同一 Tailnet 内，直接用 <code>tailscale serve</code> 即可零公网端口直连；只用本机控制台、ACP 插件和用量账本，运行 <code>agenthub-runner web</code> 无需任何服务器。</p>
</details>

<details>
<summary><strong>能在手机上查看多台电脑的 Token 费用、缓存命中率和 MCP 配置吗？</strong></summary>
<p>可以。Remote Insights 把多机与单机费用、净 Token、子代理汇总、缓存命中率、53 周热力图及脱敏后的 MCP/Skills/Hooks 清单直接呈现在 Android 和 Web 端，经网关 SQLite SWR 预加载并在离线时自动回退最近快照。</p>
</details>

更多架构与排障问答请访问 **[GitHub Discussions](https://github.com/xiaoran7/agenthub/discussions)**。

---

## 关联生态项目

- **[agenthub.tannerlab.xyz](https://agenthub.tannerlab.xyz/?lang=zh)**：官方网站、可交互审批演示与多端高清画廊（[源码仓](https://github.com/xiaoran7/agenthub-website)）。
- **[agenthub-plugins](https://github.com/xiaoran7/agenthub-plugins)**：官方 SHA-256 校验 ACP v1 插件注册表（`gemini_cli`、`grok_build`、`zcode`）。
- **[Agent-Nexus](https://github.com/xiaoran7/agent-nexus)**：姊妹开源项目——面向 Claude Code、Codex、Cursor 多 Agent 并行开发场景的零负担文件冲突协调与 Git Worktree 防撞车网关。

## 文档导航

- **[docs/README.md](docs/README.md)**：文档总览与模块实现状态
- **[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)** / **[docs/PRD.md](docs/PRD.md)**：三层拓扑、内存基线与产品语义
- **[docs/SYNC_PROTOCOL.md](docs/SYNC_PROTOCOL.md)**：IPC v2、Remote v3 WSS/SSE、水位线与幂等契约
- **[docs/DEPLOYMENT.md](docs/DEPLOYMENT.md)** / **[docs/PITFALLS.md](docs/PITFALLS.md)**：Docker / Systemd / Nginx / Tailscale 自部署与踩坑清单
- **[llms.txt](llms.txt)** / **[llms-full.txt](llms-full.txt)** / **[docs/CHANGELOG.md](docs/CHANGELOG.md)**：大模型检索规范与完整更新日志

## 上游开源致谢

| 上游项目 | 开源协议 | 在 AgentHub 中的角色 |
| :--- | :--- | :--- |
| [yetone/magpie](https://github.com/yetone/magpie) | MIT, Copyright (c) 2026 yetone | 本机 `:4200` 控制台视觉令牌与布局、厂商图标、用量费率模型与联邦 Skill/MCP/Hook 能力架构 |
| [stablyai/orca](https://github.com/stablyai/orca) | Apache 2.0 / MIT | Android 移动端交互范式、终端辅助栏与指挥舱布局 |

## 开源协议

基于 [MIT License](LICENSE) 开源。由 **Tanner** 维护。
