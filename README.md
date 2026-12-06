<p align="center">
  <a href="https://agenthub.tannerlab.xyz/">
    <img src="docs/screenshots/social-preview.png" alt="AgentHub — Self-Hosted Remote Control Plane for Official AI Coding Agents" width="100%" />
  </a>
</p>

<h1 align="center">AgentHub</h1>

<p align="center">
  <strong>Self-Hosted Remote Continuation &amp; Multi-Machine Control Plane for Official AI Coding Agents</strong><br />
  Continue <strong>Claude Code</strong>, <strong>OpenAI Codex</strong>, <strong>Google Antigravity (<code>agy</code>)</strong>, <strong>Claude Desktop</strong>, <strong>DeepSeek Harness</strong>, and SHA-256 verified <strong>ACP v1 Plugins</strong> (Gemini CLI, Grok Build, ZCode) from any desktop browser, mobile Web PWA, or native Android app — with <strong>zero inbound workstation ports</strong> and <strong>zero API keys uploaded</strong>.
</p>

<p align="center">
  <a href="https://agenthub.tannerlab.xyz/"><b>Official Website</b></a> •
  <a href="README.md"><b>English</b></a> •
  <a href="README_CN.md">简体中文</a> •
  <a href="https://github.com/xiaoran7/agenthub/releases">Releases &amp; APK</a> •
  <a href="https://github.com/xiaoran7/agenthub-plugins">ACP Plugins</a> •
  <a href="https://github.com/xiaoran7/agenthub/discussions">Discussions Q&amp;A</a> •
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

## Why AgentHub?

Vendor-locked remote features tie you to one AI provider's cloud relay, while raw `tmux` / mobile SSH crams 120-column ANSI streams onto a 6-inch screen where inspecting diffs or approving tool calls is painful.

**AgentHub** attaches directly to official CLI agent protocols without inventing another wrapper reasoning loop. A lightweight **single-binary Rust daemon** (`agenthub-runner`, `~13.5 MB` steady RSS) stays on your workstation and dials outbound over **Tailnet, LAN, or your self-hosted HTTPS Relay** — giving you structured streaming transcripts, redacted diffs, remote workspace browsing, cross-PC token & MCP analytics, and one-tap turn interrupts from any browser or Android phone.

| `~13.5 MB` Rust Runner | `~8.4 MiB` Web Front-Door | `0` Inbound Ports | `5 Native + ACP v1` Runtimes |
| :--- | :--- | :--- | :--- |
| Event-driven `:4200` local console, Win32 tray, `64 MiB` capped SQLite DB, `UsageIndexDb` ledger | Vite 8 static MPA + Nginx same-origin proxy with zero-parse SSE & SWR insights cache | Outbound-only TLS/WSS with Tailnet / LAN auto-failover & optional `tailscale serve` | Antigravity 2.0, Codex (`--codex-shared`), Claude Code, Claude Desktop, DeepSeek + ACP plugins |

---

## Real Multi-Surface Captures

<table>
  <tr>
    <td width="64%" valign="top">
      <img src="docs/screenshots/web-desktop-dark.png" alt="AgentHub Desktop Web Remote cockpit showing multi-host sessions, foldable thinking, and inline Rust diff" />
      <p align="center"><sub><strong>Web Remote Desktop (Forest Dark)</strong> — multi-host sessions, inline diffs &amp; foldable reasoning</sub></p>
    </td>
    <td width="36%" valign="top">
      <img src="docs/screenshots/android-antigravity-light.png" alt="AgentHub native Android app in Mint Light streaming a live Antigravity turn with path redaction" />
      <p align="center"><sub><strong>Native Android (Mint Light)</strong> — live Antigravity stream &amp; path redaction</sub></p>
    </td>
  </tr>
  <tr>
    <td colspan="2" valign="top">
      <img src="docs/screenshots/runner-usage.png" alt="AgentHub local :4200 console showing UsageIndexDb token spend, cache hit rate, model breakdown, and 53-week emerald heatmap" />
      <p align="center"><sub><strong>Local &amp; Remote Usage Ledger (<code>UsageIndexDb</code>)</strong> — multi-PC spend, net tokens, cache hit rate &amp; 53-week heatmap</sub></p>
    </td>
  </tr>
</table>

---

## How AgentHub Compares

| Capability | **AgentHub (MIT)** | Claude Code Remote Control | Happy / RunPane (OSS Relays) | tmux / zellij + Mobile SSH |
| :--- | :--- | :--- | :--- | :--- |
| **Supported Agents** | **5 native cores** (Claude Code, Codex, Antigravity 2.0, Claude Desktop, DeepSeek) + **SHA-256 ACP v1 plugins** (Gemini CLI, Grok Build, ZCode) | Claude Code only (Anthropic lock-in) | Multi-agent wrappers / ACP relays | Any CLI (raw terminal text only) |
| **Self-Hosted & Control** | **100% self-hosted**: 1 Docker Compose (built-in Node 22 SQLite, zero Postgres) or private `tailscale serve`, or local-only `:4200` | Proprietary Anthropic cloud relay | Hosted or self-hosted E2E relay | Self-hosted SSH / VPN required |
| **Workstation Ports & Failover** | **0 inbound ports**; outbound-only TLS/WSS with **Tailnet / LAN -> HTTPS Relay** auto-failover | 0 inbound ports (vendor cloud only) | Outbound relay connection | Requires SSH port or tunnel |
| **Desktop Coexistence** | **Zero-intrusion read-only `PREVIEW`**, explicit send-to-takeover with `host_generation` fencing, idle reclaim, `--codex-shared` | Single CLI link; stops if laptop sleeps | Background daemon | Shared PTY cursor/resize fights |
| **Mobile Diffs & Approvals** | Structured red/green `<=64 KiB` redacted diffs, multi-select cards, cross-PC **"Active Now"** inbox, `client_cmd_id` idempotency | Official Claude app UI | Companion mobile/web UI | Cramped 120-col ANSI text |
| **Multi-PC Usage & MCP Insights** | Built-in `UsageIndexDb` (spend, net tokens, cache hit rate, 53-week heatmap) + secret-scrubbed MCP/Skills/Hooks on mobile & web | Not included | Limited / external | None |
| **Footprint & Clients** | **`~13.5 MB` Rust runner** + `~8.4 MiB` Nginx Web PWA + native **Kotlin Compose Android** app | Official Claude apps | Mobile/Web apps (often Node/Electron host) | Terminal emulator |
| **Privacy & Secret Boundary** | **MIT**, zero telemetry, **zero API keys uploaded**, `ws-*` path redaction, `fs_guard` fence, lock-screen redaction | Closed source; transcripts via vendor | MIT, E2E relay | Full shell exposure |

---

## Supported Official Runtimes & ACP v1 Plugins

| Runtime | Integration Mode | Key Capabilities |
| :--- | :--- | :--- |
| **Claude Code** | Native Core | Session create/resume/discover, real-ID promotion, structured tool approvals, background task sync, usage ledger |
| **OpenAI Codex** | Native Core | Native `app-server` protocol, optional `--codex-shared` loopback hub (CLI + mobile share one daemon), 6.9x faster cold scans |
| **Google Antigravity 2.0 (`agy`)** | Native Core | Persistent `stream-json` + live daemon step streaming, model/effort switching, zero-intrusion live preview |
| **Claude Desktop** | Native Core | Local session discovery, transcript indexing & usage analytics |
| **DeepSeek Harness** | Native Core | Native harness execution & session tracking |
| **Gemini CLI / Grok Build / ZCode** | [ACP v1 Plugins](https://github.com/xiaoran7/agenthub-plugins) | SHA-256 verified JSON-RPC 2.0 stdio adapters (`~/.agenthub/plugins/`), installable/toggleable remotely from Android or Web |

---

## Architecture & Security Model

```text
Workstation(s): Antigravity 2.0 | OpenAI Codex (--codex-shared) | Claude Code | Claude Desktop | DeepSeek + ACP v1 Plugins
                                    ▲  (Official Native Protocols / ACP JSON-RPC 2.0)
                                    ▼
              agenthub-runner (Single-Binary Rust Daemon, ~13.5 MB RSS, 64 MiB Capped DB)
                ├─ Embedded :4200 Console (local-web.token) + Win32 Tray + On-Demand WebView2 UI
                ├─ Cold/Hot UsageIndexDb + Federated MCP/Skills/Hooks Collector (secret-scrubbed)
                └─ Outbound-Only TLS/WSS (Tailnet / LAN 4s fast-probe -> HTTPS Relay failover)
                                    │
                                    ▼
              Self-Hosted Gateway (@agent-pulse/api, Fastify / TypeScript, Built-in Node 22 SQLite)
                ├─ Ed25519 Device Auth, Team Role Policy & HttpOnly Cookie Sessions
                ├─ Bounded 20k-Event / 256 MiB Remote v3 Replay Store & Zero-Parse SSE
                └─ SQLite SWR Cache for Cross-PC Usage & MCP Insights (offline snapshot ready)
                                    │  (HTTPS / WSS / SSE)
                                    ▼
              Remote Surfaces: Static Web PWA (Vite 8 + Nginx ~8.4 MiB) & Native Android (Kotlin Compose)
```

- **Zero API Keys Uploaded**: Anthropic, OpenAI, Google, and local proxy tokens remain strictly inside official CLI runtimes on your workstation.
- **Opaque Paths & `fs_guard` Fence**: Local paths map to `ws-{display}-{hash16}` IDs; approval diffs cap at `<=64 KiB` with `[local_path_redacted]`; remote folder browsing blocks `.ssh`, `.gnupg`, `.aws`, `.kube`, `.agenthub`, system roots, and escaping symlinks.
- **Secret-Scrubbed Remote Insights**: MCP env/header secrets are stripped to key names only, URL credentials are scrubbed, and sensitive CLI flags are hidden before egress.
- **Idempotent Watermark Replay & Poison Quarantine**: Every remote write carries a durable `client_cmd_id`; reconnects replay strictly above `ack_watermark`; malformed provider frames are isolated automatically instead of wedging a workstation.

---

## Quick Start

### 1. Zero-Server Local Mode (Local Console, Usage Ledger & ACP Plugins)

Download the prebuilt Windows x64 Runner & signed Android APK (with SHA-256 manifests) from **[GitHub Releases](https://github.com/xiaoran7/agenthub/releases/latest)**, or compile from source with Rust 2024:

```bash
agenthub-runner web      # Token-protected local console at http://127.0.0.1:4200
agenthub-runner daemon   # Background headless session daemon & native tray (~13.5 MB RSS)
```

### 2. Self-Hosted Remote Stack (Docker Compose, Zero External Database)

Requires only Docker Compose — Gateway uses Node 22's built-in SQLite out of the box (PostgreSQL optional):

```bash
git clone https://github.com/xiaoran7/agenthub.git && cd agenthub
cp deploy/docker.env.selfhost.example deploy/docker.env
chmod 600 deploy/docker.env
# Generate a >=32-byte random secret with `openssl rand -base64 32` for AGENT_PULSE_LOGIN_RATE_LIMIT_SECRET
docker compose --env-file deploy/docker.env -f deploy/docker-compose.selfhost.yml up -d --build
```

### 3. Private Tailnet Deployment & Multi-Path Failover (Optional)

Keep even your self-hosted Gateway off the public internet using Tailscale Serve, or combine private Tailnet speed with public Relay fallback:

```bash
# On Gateway host inside your Tailnet:
tailscale serve --https=3443 http://127.0.0.1:3000

# On your workstation (prefers private Tailnet/LAN, falls back to Relay automatically):
agenthub-runner daemon --preferred-server https://your-gateway.ts.net:3443 --codex-shared
```

### 4. Build & Verify From Source (Node >= 22, Rust 2024)

```bash
npm ci
npm start --workspace @agent-pulse/api    # Gateway API (http://127.0.0.1:3001)
npm run dev --workspace @agent-pulse/web  # Vite Web UI (http://127.0.0.1:5173)
cargo run -p agenthub-runner -- daemon    # Local Rust Runner
```

Verification gates:

```bash
python3 scripts/check-line-limits.py
cargo fmt --all --check && cargo clippy --workspace --all-targets -- -D warnings && cargo test --workspace
npm run format:check && npm run typecheck && npm test
```

---

## Frequently Asked Questions

<details>
<summary><strong>Does viewing a running desktop session from my phone interrupt my workstation?</strong></summary>
<p>No. Every supported runtime opens in read-only <code>ConnectMode.PREVIEW</code> by default without stealing desktop focus. Single-writer takeover triggers only when you send a follow-up prompt, guarded by <code>host_generation</code> fencing and automatic idle reclaim (or use <code>--codex-shared</code> so desktop Codex CLI and mobile share one live daemon).</p>
</details>

<details>
<summary><strong>Do I need PostgreSQL or a public VPS to self-host AgentHub?</strong></summary>
<p>No external database is needed — the Docker Compose self-host stack runs on Node 22 built-in SQLite. If your devices share a Tailnet, you can expose the Gateway privately via <code>tailscale serve</code> with zero public ports. For local-only runtime discovery, ACP plugins, and usage analytics, <code>agenthub-runner web</code> needs no server at all.</p>
</details>

<details>
<summary><strong>Can I monitor multi-PC token spend, cache hit rates, and MCP servers remotely?</strong></summary>
<p>Yes. Remote Insights brings cross-PC and per-host spend, net tokens, subagent rollups, cache hit rates, 53-week heatmaps, and secret-scrubbed MCP / Skills / Hooks inventories directly to Android and Web — preloaded via Gateway SQLite SWR caching with offline snapshot fallback.</p>
</details>

<details>
<summary><strong>How do I add Gemini CLI, Grok Build, ZCode, or my own CLI agent?</strong></summary>
<p>Install SHA-256 verified ACP <code>protocolVersion: 1</code> plugins directly from the Android app, Web UI, or local <code>:4200</code> console via the official <a href="https://github.com/xiaoran7/agenthub-plugins">agenthub-plugins</a> registry — or drop in a zero-dependency JSON-RPC 2.0 stdio adapter following the manifest spec.</p>
</details>

More Q&A lives in **[GitHub Discussions](https://github.com/xiaoran7/agenthub/discussions)**.

---

## Ecosystem & Related Projects

- **[agenthub.tannerlab.xyz](https://agenthub.tannerlab.xyz/)**: Interactive promotional site, live approval demo & multi-surface screenshot gallery ([source](https://github.com/xiaoran7/agenthub-website)).
- **[agenthub-plugins](https://github.com/xiaoran7/agenthub-plugins)**: Official SHA-256 verified ACP v1 plugin registry (`gemini_cli`, `grok_build`, `zcode`).
- **[Agent-Nexus](https://github.com/xiaoran7/agent-nexus)**: Companion zero-overhead concurrency coordinator & Git worktree conflict guard when running multiple coding agents (Claude Code, Codex, Cursor) in parallel on the same repository.

## Documentation

- **[docs/README.md](docs/README.md)**: Documentation map & implementation status
- **[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)** / **[docs/PRD.md](docs/PRD.md)**: Three-tier topology, memory budget & product semantics
- **[docs/SYNC_PROTOCOL.md](docs/SYNC_PROTOCOL.md)**: IPC v2, Remote v3 WSS/SSE, watermarks & idempotent commands
- **[docs/DEPLOYMENT.md](docs/DEPLOYMENT.md)** / **[docs/PITFALLS.md](docs/PITFALLS.md)**: Self-hosted Docker / Systemd / Nginx / Tailscale setup & pitfalls
- **[llms.txt](llms.txt)** / **[llms-full.txt](llms-full.txt)** / **[docs/CHANGELOG.md](docs/CHANGELOG.md)**: LLM retrieval specs & full release history

## Upstream Attribution

| Upstream Project | License | Role in AgentHub |
| :--- | :--- | :--- |
| [yetone/magpie](https://github.com/yetone/magpie) | MIT, Copyright (c) 2026 yetone | Embedded `:4200` Web Console design tokens & layout, vendor icons, usage ledger rate-card parity, and federated Skill/MCP/Hook library model |
| [stablyai/orca](https://github.com/stablyai/orca) | Apache 2.0 / MIT | Native Android mobile companion ergonomics, terminal accessory row, and mission-control layout |

## License

Licensed under the [MIT License](LICENSE). Built by **Tanner**.
