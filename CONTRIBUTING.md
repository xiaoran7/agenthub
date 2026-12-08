# Contributing to AgentHub

## 1. Ground Rules

- **Control-Plane Scope**: AgentHub orchestrates official CLI coding agents (Claude Code, Codex, Antigravity, ACP v1) without adding a wrapper reasoning loop or storing LLM API keys.
- **Code Health & Attribution**: Keep production files `<=800` lines (`python3 scripts/check-line-limits.py`), preserve upstream MIT/Apache attributions in `README.md`, and log every change in `docs/CHANGELOG.md`.

## 2. Local Development (Node >= 22, Rust 2024)

```bash
npm ci
npm start --workspace @agent-pulse/api     # Gateway API (127.0.0.1:3001)
npm run dev --workspace @agent-pulse/web   # Vite Web UI (127.0.0.1:5173)
cargo run -p agenthub-runner -- daemon     # Local Rust Runner (:4200)
```

## 3. Verification Gates

```bash
python3 scripts/check-line-limits.py
cargo fmt --all --check && cargo clippy --workspace --all-targets -- -D warnings && cargo test --workspace
npm run format:check && npm run typecheck && npm test
```
