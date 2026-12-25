<p align="center">
  <a href="https://agenthub.tannerlab.xyz/?lang=zh"><img src="docs/screenshots/social-preview.png" alt="AgentHub" width="100%" /></a>
</p>

<h1 align="center">AgentHub</h1>

<p align="center">
  <strong>官方 AI 编程智能体的开源自部署远程续聊与跨端控制面</strong><br />
  在桌面浏览器、手机 PWA 或原生 Android 客户端继续 <strong>Claude Code</strong>、<strong>OpenAI Codex</strong>、<strong>Google Antigravity (<code>agy</code>)</strong>、<strong>Claude Desktop</strong>、<strong>DeepSeek</strong> 与 SHA-256 <strong>ACP v1 插件</strong>（Gemini CLI、Grok Build、ZCode）——<strong>开发机零入站端口</strong>，<strong>API Key 永不出本机</strong>。
</p>

<p align="center">
  <a href="https://agenthub.tannerlab.xyz/?lang=zh"><b>官方网站</b></a> •
  <a href="README.md">English</a> •
  <a href="README_CN.md"><b>简体中文</b></a> •
  <a href="https://github.com/xiaoran7/agenthub/releases">版本与 APK</a> •
  <a href="https://github.com/xiaoran7/agenthub-plugins">ACP 插件仓</a> •
  <a href="https://github.com/xiaoran7/agenthub/discussions">问答社区</a> •
  <a href="llms.txt">llms.txt</a>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/version-v2.8.81-176650?style=flat-square" alt="v2.8.81" />
  <img src="https://img.shields.io/badge/tests-1%2C350%20passing-10b981?style=flat-square" alt="1,350 passing tests" />
  <a href="LICENSE"><img src="https://img.shields.io/github/license/xiaoran7/agenthub?style=flat-square&color=64748b" alt="MIT" /></a>
  <img src="https://img.shields.io/badge/Rust-2024-f97316?style=flat-square" alt="Rust 2024" />
  <img src="https://img.shields.io/badge/Android-Compose-3ddc84?style=flat-square" alt="Android Compose" />
  <img src="https://img.shields.io/badge/Node-%3E%3D22-10b981?style=flat-square" alt="Node >=22" />
</p>

## 为什么选择 AgentHub？

如果你想在手机或另一台电脑的浏览器里查看开发机正在运行的编程会话、处理支持的工具审批与 Diff，再继续原会话，可以使用 AgentHub。

纯 Rust 单二进制守护进程 (`agenthub-runner`，Windows 稳态 `~1–4 MB` WorkingSet / Linux `~13.5 MB` RSS) 直连官方原生协议并经 **Tailnet、局域网或自部署 HTTPS Relay** 主动出站，替代厂商闭源云中继与 120 列手机 SSH / `tmux`。

<table>
  <tr>
    <td width="64%"><img src="docs/screenshots/web-desktop-dark.png" alt="Web 远程控制台" /></td>
    <td width="36%"><img src="docs/screenshots/android-antigravity-light.png" alt="原生 Android" /></td>
  </tr>
  <tr>
    <td colspan="2"><img src="docs/screenshots/runner-usage.png" alt="UsageIndexDb" /></td>
  </tr>
</table>

| 维度 | **AgentHub (MIT)** | Claude Code Remote | Happy / RunPane | tmux + SSH |
| :--- | :--- | :--- | :--- | :--- |
| **支持引擎** | 5 大原生核心 + SHA-256 ACP v1 插件 | 仅 Claude Code | 多引擎中继 | 纯文本终端 |
| **自部署** | Docker Compose（Node 22 SQLite）、`tailscale serve` 或 `:4200` | 厂商闭源云 | 托管/自部署 | SSH / VPN |
| **桌面协同** | 默认只读 `PREVIEW` 零抢焦点，`host_generation` 接管，`--codex-shared` | 单会话链接 | 后台守护 | 终端尺寸冲突 |
| **审批与洞察** | `<=64 KiB` 脱敏 Diff、跨机"正在工作"箱、`UsageIndexDb` 与脱敏 MCP | 官方客户端 | 移动/Web 端 | 120 列折行 |

## 架构拓扑与安全边界

```text
开发机 CLI (Claude Code | Codex --codex-shared | Antigravity 2.0 | Claude Desktop | DeepSeek + ACP v1)
  ↕ agenthub-runner (纯 Rust 单二进制, :4200 控制台, 64 MiB 事件库, UsageIndexDb, fs_guard)
  ↓ 主动出站 TLS/WSS（Tailnet/LAN 4s 快探 -> HTTPS Relay 回退）
Gateway (@agent-pulse/api, Node 22 SQLite / PG, Ed25519 验签, 2 万条回放, SWR 洞察缓存)
  ↓ Web PWA (Vite 8 + Nginx ~8.4 MiB, @xiaoran7/agenthub-remote-core) & 原生 Android (Compose)
```

- **API Key 永不上传**：凭据留存本机官方 CLI；路径映射为 `ws-{display}-{hash16}`，Diff 封顶 `<=64 KiB`（`[local_path_redacted]`）；`fs_guard` 拦截 `.ssh`/`.aws`/`.kube`/`.agenthub`；MCP 密钥仅暴露键名。

## 快速开始

### 1. 启动开发机 Runner

在 [GitHub Releases](https://github.com/xiaoran7/agenthub/releases) 下载 Windows x64 Runner 和所需的 Android APK，并通过随版本发布的 SHA-256 清单核验安装包。

在需要使用的工作目录启动：

```bash
agenthub-runner web
# 可选：与本机 Codex 共用 app-server
agenthub-runner web --codex-shared
```

`web` 命令已包含本机控制面与 4200 端口的嵌入式控制台，以上二选一即可。本机模式不需要远端网关；高级 `daemon` 子命令需显式指定 Codex 二进制、工作区和设备身份，详见 `agenthub-runner daemon --help`。

### 2. 在手机或浏览器远程连接

在网关主机部署自托管 Gateway 与 Web PWA（Node 22 SQLite），再使用一次性绑定码将开发机绑定到该网关，手机 Android 客户端或远端 Web 使用同一网关。

```bash
git clone https://github.com/xiaoran7/agenthub.git
cd agenthub
cp deploy/docker.env.selfhost.example deploy/docker.env
chmod 600 deploy/docker.env
# 启动前随机生成并配置 AGENT_PULSE_LOGIN_RATE_LIMIT_SECRET。
docker compose --env-file deploy/docker.env -f deploy/docker-compose.selfhost.yml up -d --build
```

HTTPS、私有网络与访问控制见 [部署说明](docs/DEPLOYMENT.md)。不要将 API 或数据库端口直接暴露到公网。

可选 Tailnet 私有路径：在网关主机配置 Tailscale Serve，再在已绑定的开发机指定首选网关。

```bash
tailscale serve --https=3443 http://127.0.0.1:3000
# 在已绑定的开发机：
agenthub-runner web --preferred-server https://your-gateway.ts.net:3443 --codex-shared
```

门禁核验（1,350 项自动化单测全绿：Rust 579 + Node/TS 386 + Android 385）：

```bash
python3 scripts/check-line-limits.py && npm run format:check && npm run typecheck && npm test
cargo fmt --all --check && cargo clippy --workspace --all-targets -- -D warnings && cargo test --workspace
```

## 关联生态项目

- [agenthub.tannerlab.xyz](https://agenthub.tannerlab.xyz/?lang=zh)（[源码仓](https://github.com/xiaoran7/agenthub-website)）• [agenthub-plugins](https://github.com/xiaoran7/agenthub-plugins)（`gemini_cli`、`grok_build`、`zcode`）• [Agent-Nexus](https://github.com/xiaoran7/agent-nexus)（多 Agent 并行防冲突网关）

## 文档导航

- [docs/README.md](docs/README.md) • [ARCHITECTURE.md](docs/ARCHITECTURE.md) • [PRD.md](docs/PRD.md) • [SYNC_PROTOCOL.md](docs/SYNC_PROTOCOL.md) • [TRANSPORT_ARCHITECTURE.md](docs/TRANSPORT_ARCHITECTURE.md) • [DEPLOYMENT.md](docs/DEPLOYMENT.md) • [PITFALLS.md](docs/PITFALLS.md) • [llms.txt](llms.txt) • [llms-full.txt](llms-full.txt) • [CHANGELOG.md](docs/CHANGELOG.md)

## 上游开源致谢（开源引用与上游溯源）

- [yetone/magpie](https://github.com/yetone/magpie)（MIT, Copyright (c) 2026 yetone）：`:4200` 控制台令牌与布局、厂商图标、用量费率模型与 Skill/MCP/Hook 能力架构。
- [stablyai/orca](https://github.com/stablyai/orca)（Apache 2.0 / MIT）：Android 移动端交互范式、终端辅助栏与指挥舱布局。

## 开源协议

基于 [MIT License](LICENSE) 开源，由 **Tanner** 维护。
