# AgentHub Launch & Multi-Platform Copywriting Kit

> Ready-to-publish engineering posts tailored to each community's norms (zero hype, concrete numbers, real architecture). Pair every social post with `docs/screenshots/social-preview.png` (1280x640) or `https://agenthub.tannerlab.xyz/`.

---

## 1. Hacker News (`Show HN`)

- **URL**: `https://github.com/xiaoran7/agenthub` (or `https://agenthub.tannerlab.xyz/`)
- **Title**:
  `Show HN: AgentHub – Self-hosted Rust + Android/PWA control plane for Claude Code, Codex, and Antigravity`
- **First Comment (Author Context)**:
  ```text
  Hi HN, I built AgentHub (MIT) because I kept leaving Claude Code, OpenAI Codex, and Antigravity running on two workstations and hated trying to read 120-column ANSI diffs or approve tool calls over mobile SSH / tmux.

  Instead of building another wrapper LLM agent or routing transcripts through a third-party cloud relay, AgentHub splits into three lightweight pieces:

  1. Single-binary Rust daemon (`agenthub-runner`, ~13.5 MB steady RSS): Speaks official protocols natively (Codex `app-server` with optional `--codex-shared`, Claude Code, Antigravity 2.0, Claude Desktop, DeepSeek) plus SHA-256 verified ACP v1 plugins (Gemini CLI, Grok Build, ZCode). Keeps all LLM API keys local and maps paths to opaque `ws-*` IDs before egress.
  2. Self-hosted Gateway (`@agent-pulse/api`): Runs from one Docker Compose stack using Node 22 built-in SQLite (no Postgres required) or privately over `tailscale serve` with zero public ports. Uses Ed25519 device auth, bounded 20k-event replay, and `client_cmd_id` idempotency so network drops never double-run commands.
  3. Static Web PWA (~8.4 MiB Nginx) + native Kotlin Jetpack Compose Android app: Opens live desktop turns in read-only `PREVIEW` without stealing focus, lets you review `<=64 KiB` redacted diffs or tap Approve/Deny from a cross-PC "Active Now" queue, browse workspaces behind Rust `fs_guard`, and inspect multi-PC token spend, cache hit rates, and secret-scrubbed MCP/Skills inventories.

  Interactive demo & screenshots: https://agenthub.tannerlab.xyz/
  Source & releases (Windows runner + signed Android APK): https://github.com/xiaoran7/agenthub

  Happy to answer questions on the Remote v3 sync protocol, `host_generation` single-writer fencing, or the cold/hot SQLite usage ledger.
  ```

---

## 2. Reddit (`r/ClaudeAI` / `r/codex` / `r/LocalLLaMA`)

- **Title**:
  `I built an open-source, self-hosted alternative to Claude Code Remote Control that works with Claude Code, Codex, Antigravity & Gemini CLI (Rust runner + Web PWA + native Android)`
- **Body**:
  ```markdown
  I run Claude Code and Codex across a desktop and a remote workstation. Mobile SSH + tmux works in a pinch, but reviewing diffs and tapping tool approvals on a 6-inch screen gets old fast — and vendor remote features lock you into one provider's cloud.

  So I open-sourced **AgentHub** (MIT): a self-hosted remote continuation and multi-machine control plane.

  **What makes it different:**
  - **Zero wrapper loop, official protocols**: Native support for Claude Code, OpenAI Codex (including `--codex-shared` so desktop CLI and mobile share one daemon), Antigravity 2.0, Claude Desktop, and DeepSeek — plus SHA-256 verified **ACP v1 plugins** (`gemini_cli`, `grok_build`, `zcode`).
  - **Zero-intrusion desktop preview**: Opening a running desktop turn from your phone starts in read-only `PREVIEW` without stealing desktop focus. Single-writer takeover triggers only when you send a prompt (`host_generation` fenced, auto-reclaimed when idle).
  - **Zero open workstation ports**: A `~13.5 MB` single-binary Rust daemon dials outbound over Tailnet, LAN, or your self-hosted HTTPS Relay (pure SQLite Docker Compose, or private `tailscale serve`).
  - **Privacy by default**: API keys never leave your workstation, local paths become opaque `ws-*` IDs, approval diffs cap at `<=64 KiB` with path redaction, and remote folder browsing is fenced by Rust `fs_guard`.
  - **Multi-PC Usage & MCP Insights on mobile**: Check combined spend, net tokens, prompt cache hit rate, 53-week heatmaps, and secret-scrubbed MCP/Skills/Hooks lists right from Android or Web.

  - Website & interactive approval demo: https://agenthub.tannerlab.xyz/
  - GitHub (MIT, prebuilt Runner + Android APK): https://github.com/xiaoran7/agenthub
  - ACP Plugins: https://github.com/xiaoran7/agenthub-plugins

  Would love feedback from anyone self-hosting coding agents over Tailscale or running multi-machine setups!
  ```

---

## 3. Reddit (`r/selfhosted`)

- **Title**:
  `AgentHub (MIT) – Self-hosted remote control plane for Claude Code, OpenAI Codex & local AI coding agents (Pure SQLite Docker Compose, Tailscale Serve ready, ~13.5 MB Rust runner + Android app)`
- **Body**:
  ```markdown
  Sharing **AgentHub** (MIT), a self-hosted control plane for monitoring and continuing local CLI AI coding agents from any browser or Android phone without opening workstation ports or sending API keys to a SaaS cloud.

  **Self-hosting highlights:**
  - **Zero external DB**: Single Docker Compose stack backed by Node 22 built-in SQLite (`~8.4 MiB` Nginx static Web PWA front-door).
  - **Tailscale-native multi-path failover**: Expose the gateway privately via `tailscale serve --https=3443 http://127.0.0.1:3000`, or set `--preferred-server` on the workstation runner + fallback URL on Android to switch smoothly between private Tailnet/LAN and public HTTPS Relay.
  - **Hardened trust boundary**: Ed25519 device auth, local `:4200` per-instance token auth, `fs_guard` remote folder sandbox (blocks `.ssh`, `.aws`, `.kube`, symlink escapes), lock-screen redacted notifications, and zero telemetry.

  Live overview: https://agenthub.tannerlab.xyz/
  Repo: https://github.com/xiaoran7/agenthub
  ```

---

## 4. V2EX（分享创造 / 程序员）

- **标题**：
  `开源了 AgentHub：给 Claude Code / Codex / Antigravity 做的自部署跨端控制面（13.5MB Rust 守护 + Web PWA + 原生 Android + Tailnet 容灾）`
- **正文**：
  ```markdown
  平时在主力机和云端开发机上同时开着 Claude Code、OpenAI Codex 和 Antigravity，一离开工位就非常尴尬：用手机 Termux / SSH 连 tmux 看 120 列终端输出太折磨，看 Diff 审批权限也很容易误点；而官方自带的 Remote 功能又绑定单一厂商云端。

  折腾了几个月，把 **AgentHub** 完整开源了（MIT 协议，零遥测，无任何订阅门槛）：

  - **网站与交互演示**：https://agenthub.tannerlab.xyz/?lang=zh
  - **GitHub 主仓（附 Windows Runner + Android APK）**：https://github.com/xiaoran7/agenthub
  - **ACP v1 插件仓（Gemini CLI / Grok Build / ZCode）**：https://github.com/xiaoran7/agenthub-plugins

  几个自己最在意的工程细节：
  1. **不造套壳推理循环，直接说官方原生协议**：原生 5 大核心（Claude Code、Codex 含 `--codex-shared` 共享活进程、Antigravity 2.0、Claude Desktop、DeepSeek），其余 CLI 智能体走 SHA-256 验签的 ACP v1 JSON-RPC 2.0 插件。
  2. **超轻量化**：开发机只跑一个纯 Rust 单二进制 `agenthub-runner`（稳态 ~13.5 MB RSS，内置 `:4200` 控制台与冷热分层 SQLite `UsageIndexDb`），Web 端是 Vite 8 纯静态产物 + Nginx（~8.4 MiB），手机端是 Kotlin Jetpack Compose 原生 App。
  3. **零入站端口 + Tailnet 自动回退**：开发机只主动出站 TLS/WSS，配合 `tailscale serve` 可以做到连网关都不开公网端口；支持私网 Tailnet/LAN 优先、离家自动回退公网 Relay。
  4. **不抢桌面焦点**：手机点开电脑上正在生成的会话默认以只读 `PREVIEW` 进入，只有发消息时才按 `host_generation` 代际隔离接管写权，空闲自动归还。
  5. **安全边界与多机用量洞察**：API Key 永不出本机、物理路径脱敏为 `ws-*`、审批 Diff 封顶 64 KiB、远程浏览目录受 Rust `fs_guard` 保护；手机上也能直接看多台电脑汇总的 Token 费用、缓存命中率、53 周热力图和脱敏后的 MCP/Skills 清单。

  部署只需要一条纯 SQLite Docker Compose（内置 Node 22 SQLite，不用装 Postgres），如果只想在本地看用量和控制台，直接 `agenthub-runner web` 零服务器就能跑。欢迎 V 友拍砖和提 Issue！
  ```

---

## 5. 知乎（回答/专栏 —— 高中文 AI 检索权重！）

- **推荐切入问题**：
  - 「离开电脑后，如何用手机远程操控 Claude Code / OpenAI Codex？」
  - 「Claude Code Remote Control 有哪些好用的开源自部署替代方案？」
  - 「如何统计多台电脑上 Claude Code、Codex 的 Token 消耗与缓存命中率？」
- **标题**：
  `离开工位还想掌控 Claude Code 和 Codex？我做了一套 13.5MB Rust + 原生 Android 的开源自部署控制面 AgentHub`
- **正文结构**（重点保留对比表与实拍图，知乎内容会被 Kimi / 豆包 / DeepSeek / 百度 / Google 高频引用）：
  1. 痛点拆解：为什么手机 SSH + tmux 与厂商闭源 Remote 都不够好用；
  2. 直接贴上 **AgentHub vs Claude Code Remote Control vs Happy/RunPane vs tmux SSH** 客观对比表；
  3. 架构图 + 4 大关键设计（纯 Rust 单二进制、零侵入 Preview + `host_generation` 防冲突、Tailscale Serve 零端口 + 多通道容灾、多机 `UsageIndexDb` 用量与 MCP 脱敏洞察）；
  4. 3 分钟 Docker Compose / `agenthub-runner web` 上手命令 + 官网 `https://agenthub.tannerlab.xyz/?lang=zh` 与 GitHub `https://github.com/xiaoran7/agenthub`。

---

## 6. X (Twitter) 英文首发帖（带 `social-preview.png`）

```text
Tired of reading 120-col Claude Code / Codex diffs over mobile SSH — or getting locked into a vendor cloud relay?

I open-sourced AgentHub (MIT): a self-hosted remote control plane for official AI coding agents.

- ~13.5 MB single-binary Rust runner (0 inbound ports)
- Claude Code, OpenAI Codex (--codex-shared), Antigravity 2.0, DeepSeek + SHA-256 ACP v1 plugins (Gemini CLI, Grok Build, ZCode)
- Zero-intrusion desktop live preview + one-tap redacted diff approvals
- Tailnet / LAN -> HTTPS Relay auto-failover (1 Docker Compose, built-in SQLite)
- Web PWA (~8.4 MiB Nginx) + native Kotlin Compose Android app
- Multi-PC token spend, 53-week heatmaps & secret-scrubbed MCP insights on your phone

Interactive demo: https://agenthub.tannerlab.xyz
GitHub: https://github.com/xiaoran7/agenthub
```

---

## 7. Dev.to / Hashnode 深度对比长文（专攻 Google & Perplexity 英文索引！）

- **Suggested Title**: `Self-Hosted Alternatives to Claude Code Remote Control: Designing a Zero-Port Rust + Android Control Plane for Official AI Coding Agents`
- **Canonical URL**: `https://agenthub.tannerlab.xyz/`
- **Tags**: `#claudecode`, `#ai`, `#rust`, `#selfhosted`, `#opensource`
- **Outline**:
  1. Why raw terminal streaming fails on mobile & why wrapper agents break official CLI fidelity
  2. Architecture deep-dive: outbound TLS/WSS, `ConnectMode.PREVIEW`, `host_generation` fencing, `client_cmd_id` idempotency, and `ws-*` path redaction
  3. Full comparison table (`AgentHub` vs `Claude Code Remote Control` vs `Happy` / `RunPane` vs `tmux` + SSH)
  4. Zero-Postgres Docker Compose + `tailscale serve` walkthrough
  5. Extending to Gemini CLI / Grok Build via SHA-256 verified ACP v1 plugins (`agenthub-plugins`)
