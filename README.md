<p align="center">
  <a href="https://agenthub.tannerlab.xyz/"><img src="docs/screenshots/social-preview.png" alt="AgentHub" width="100%" /></a>
</p>

<h1 align="center">AgentHub</h1>

<p align="center">
  <strong>Self-Hosted Remote Continuation &amp; Multi-Machine Control Plane for Official AI Coding Agents</strong><br />
  Continue <strong>Claude Code</strong>, <strong>OpenAI Codex</strong>, <strong>Google Antigravity (<code>agy</code>)</strong>, <strong>Claude Desktop</strong>, <strong>DeepSeek</strong> &amp; SHA-256 <strong>ACP v1 Plugins</strong> (Gemini CLI, Grok Build, ZCode) from Web PWA or native Android — <strong>0 inbound ports</strong>, <strong>0 API keys uploaded</strong>.
</p>

<p align="center">
  <a href="https://agenthub.tannerlab.xyz/"><b>Website</b></a> •
  <a href="README.md"><b>English</b></a> •
  <a href="README_CN.md">简体中文</a> •
  <a href="https://github.com/xiaoran7/agenthub/releases">Releases &amp; APK</a> •
  <a href="https://github.com/xiaoran7/agenthub-plugins">ACP Plugins</a> •
  <a href="https://github.com/xiaoran7/agenthub/discussions">Discussions</a> •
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

## Why AgentHub?

Use AgentHub when you want to monitor a coding session running on your computer from a phone or another browser, review supported tool approvals and diffs, and continue the conversation without starting a separate agent session.

Single-binary Rust daemon (`agenthub-runner`, `~1–4 MB` Windows WorkingSet / `~13.5 MB` Linux RSS) speaks official CLI protocols directly and dials outbound over **Tailnet, LAN, or self-hosted HTTPS Relay** — replacing vendor-locked cloud relays and 120-column mobile SSH/`tmux`.

<table>
  <tr>
    <td width="64%"><img src="docs/screenshots/web-desktop-dark.png" alt="Web Remote" /></td>
    <td width="36%"><img src="docs/screenshots/android-antigravity-light.png" alt="Native Android" /></td>
  </tr>
  <tr>
    <td colspan="2"><img src="docs/screenshots/runner-usage.png" alt="UsageIndexDb" /></td>
  </tr>
</table>

| Capability | **AgentHub (MIT)** | Claude Code Remote | Happy / RunPane | tmux + SSH |
| :--- | :--- | :--- | :--- | :--- |
| **Agents** | 5 native cores + SHA-256 ACP v1 plugins | Claude Code only | Multi-agent relays | Raw ANSI CLI |
| **Hosting** | Docker Compose (Node 22 SQLite), `tailscale serve`, or `:4200` | Vendor cloud | Hosted/self-hosted | SSH / VPN |
| **Coexistence** | Read-only `PREVIEW`, `host_generation` takeover, `--codex-shared` | Single CLI link | Background daemon | PTY conflicts |
| **Diffs & Insights** | `<=64 KiB` redacted diffs, `UsageIndexDb` + scrubbed MCP list | Official app | Mobile/Web UI | 120-col text |

## Architecture & Security

```text
Workstation CLIs (Claude Code | Codex --codex-shared | Antigravity 2.0 | Claude Desktop | DeepSeek + ACP v1)
  ↕ agenthub-runner (Rust, :4200 Console, 64 MiB Journal, UsageIndexDb, fs_guard)
  ↓ Outbound TLS/WSS (Tailnet/LAN 4s probe -> HTTPS Relay)
Gateway (@agent-pulse/api, Node 22 SQLite / PG, Ed25519, 20k-Event Replay, SWR Insights)
  ↓ Web PWA (Vite 8 + Nginx ~8.4 MiB, @xiaoran7/agenthub-remote-core) & Native Android (Compose)
```

- **Zero API Keys Uploaded**: Credentials stay inside official local CLIs; paths map to `ws-{display}-{hash16}`; diffs cap at `<=64 KiB` (`[local_path_redacted]`); `fs_guard` blocks `.ssh`/`.aws`/`.kube`/`.agenthub`; MCP secrets scrub to key names.

## Quick Start

### 1. Run on a workstation

Download the Windows x64 Runner and, if needed, the Android APK from [GitHub Releases](https://github.com/xiaoran7/agenthub/releases). Check the published SHA-256 manifest for the release assets.

From the directory you want to work in, launch the Runner console:

```bash
agenthub-runner web
# Optional: use a shared local Codex app-server
agenthub-runner web --codex-shared
```

The `web` command starts the local control plane and embedded console on port 4200. Choose one command above, not both. A remote gateway is not required for this local mode. The standalone `daemon` subcommand is for advanced CLI use with an explicit Codex binary, workspace and device identity (see `agenthub-runner daemon --help`).

### 2. Connect remotely from a phone or browser

On your gateway host, deploy the self-hosted gateway and Web PWA (Node 22 SQLite), then bind each workstation to that gateway with a one-time binding code. Use the same gateway in the remote Web or Android client.

```bash
git clone https://github.com/xiaoran7/agenthub.git
cd agenthub
cp deploy/docker.env.selfhost.example deploy/docker.env
chmod 600 deploy/docker.env
# Set AGENT_PULSE_LOGIN_RATE_LIMIT_SECRET with a random secret before starting.
docker compose --env-file deploy/docker.env -f deploy/docker-compose.selfhost.yml up -d --build
```

See [Deployment](docs/DEPLOYMENT.md) for the HTTPS/private-network setup and access controls. Do not expose the API or database directly to the internet.

For an optional private Tailnet route, configure Tailscale Serve on the gateway host and select that gateway as a preferred route on the bound workstation:

```bash
tailscale serve --https=3443 http://127.0.0.1:3000
# On the bound workstation:
agenthub-runner web --preferred-server https://your-gateway.ts.net:3443 --codex-shared
```

Verification (1,350 passing tests: 579 Rust + 386 Node/TS + 385 Android):

```bash
python3 scripts/check-line-limits.py && npm run format:check && npm run typecheck && npm test
cargo fmt --all --check && cargo clippy --workspace --all-targets -- -D warnings && cargo test --workspace
```

## Ecosystem & Related Projects

- [agenthub.tannerlab.xyz](https://agenthub.tannerlab.xyz/) ([source](https://github.com/xiaoran7/agenthub-website)) • [agenthub-plugins](https://github.com/xiaoran7/agenthub-plugins) (`gemini_cli`, `grok_build`, `zcode`) • [Agent-Nexus](https://github.com/xiaoran7/agent-nexus) (multi-agent worktree conflict guard)

## Documentation

- [docs/README.md](docs/README.md) • [ARCHITECTURE.md](docs/ARCHITECTURE.md) • [PRD.md](docs/PRD.md) • [SYNC_PROTOCOL.md](docs/SYNC_PROTOCOL.md) • [TRANSPORT_ARCHITECTURE.md](docs/TRANSPORT_ARCHITECTURE.md) • [DEPLOYMENT.md](docs/DEPLOYMENT.md) • [PITFALLS.md](docs/PITFALLS.md) • [llms.txt](llms.txt) • [llms-full.txt](llms-full.txt) • [CHANGELOG.md](docs/CHANGELOG.md)

## Upstream Attribution

- [yetone/magpie](https://github.com/yetone/magpie) (MIT, Copyright (c) 2026 yetone): `:4200` console tokens/layout, vendor icons, usage rate-card parity & federated Skill/MCP/Hook model.
- [stablyai/orca](https://github.com/stablyai/orca) (Apache 2.0 / MIT): Native Android companion ergonomics & mission-control layout.

## License

Licensed under the [MIT License](LICENSE). Built by **Tanner**.
