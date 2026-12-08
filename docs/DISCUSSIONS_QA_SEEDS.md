# GitHub Discussions Q&A Seeds

## 1. AgentHub vs. Claude Code Remote, Happy/RunPane & Mobile SSH
- **vs. Claude Code Remote**: Vendor-locked cloud relay; AgentHub (MIT) is self-hosted across 5 native cores + SHA-256 ACP v1 plugins (`gemini_cli`, `grok_build`, `zcode`).
- **vs. Relays & `tmux` SSH**: Single-binary Rust runner (`~1–4 MB` Windows WorkingSet / `~13.5 MB` Linux RSS), `~8.4 MiB` Web PWA, native Compose Android, read-only `PREVIEW`, `<=64 KiB` redacted diffs & `UsageIndexDb`/MCP insights.

## 2. Zero-Port Tailscale Serve + Pure SQLite Setup
`cp deploy/docker.env.selfhost.example deploy/docker.env && chmod 600 deploy/docker.env`, set `AGENT_PULSE_LOGIN_RATE_LIMIT_SECRET`, run `docker compose --env-file deploy/docker.env -f deploy/docker-compose.selfhost.yml up -d --build`, expose via `tailscale serve --https=3443 http://127.0.0.1:3000`, and start `agenthub-runner daemon --preferred-server https://your-gateway.ts.net:3443 --codex-shared`.

## 3. Multi-PC Usage, MCP Scrubbing & ACP Plugins
`UsageIndexDb` tracks spend, net tokens, cache hit rate & 53w heatmaps; MCP env/headers scrub to key names before egress with Gateway SQLite SWR fallback. Sessions open in read-only `PREVIEW` (`host_generation` takeover on send); pair with [Agent-Nexus](https://github.com/xiaoran7/agent-nexus) for worktree safety.

## 4. Live Discussions
`#1` Mobile continuation (`discussions/1`) • `#2` Outbound zero-port model (`discussions/2`) • `#3` Tool approvals (`discussions/3`).
