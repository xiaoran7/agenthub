# AgentHub 部署说明 (DEPLOYMENT)

Web 前门（Vite 8 + `nginx:1.29-alpine`）托管静态资源并同源反代 `/v1/*`、`/v3/remote/*`、`/health`、`/healthz`。

| 模式 | API 监听 | Web 监听 | 配置文件 |
| :--- | :--- | :--- | :--- |
| **极简自部署（Docker 共享网络）** | `127.0.0.1:3001` | `0.0.0.0:3000` | `deploy/docker-compose.selfhost.yml` |
| **生产容器（Docker Host 网络）** | `127.0.0.1:3101` | `127.0.0.1:3100` | `deploy/docker-compose.production.yml` |
| **裸机服务（Systemd + Nginx）** | `127.0.0.1:3001` | `127.0.0.1:3000` | `deploy/agent-pulse.env.example`、`deploy/systemd/` |

> **安全红线**：禁公网直露 API/数据库端口或开启 `AGENT_PLATFORM_ALLOW_DEVELOPMENT_AUTH=true`；启用单用户 `GATEWAY_ACCESS_TOKEN` 时须将 `3000` 端口绑至 `127.0.0.1`。

## 1. 极简自部署（内置 Node 22 SQLite）
```bash
cp deploy/docker.env.selfhost.example deploy/docker.env && chmod 600 deploy/docker.env
# 用 `openssl rand -base64 32` 填入 AGENT_PULSE_LOGIN_RATE_LIMIT_SECRET
docker compose --env-file deploy/docker.env -f deploy/docker-compose.selfhost.yml up -d --build
```

## 2. 生产与反代配置
- **PostgreSQL + `remote.db`**：配置 `AGENT_PLATFORM_DATABASE_URL`、`AGENTHUB_REMOTE_DATABASE`、`AGENT_PULSE_LOGIN_RATE_LIMIT_SECRET`、`AGENTHUB_RUNNER_OFFLINE_GRACE_MS=6000`（HttpOnly Cookie 鉴权，禁设 `GATEWAY_ACCESS_TOKEN`），启动 `docker-compose.production.yml` 或 `deploy/systemd/agent-pulse-{api,web}.service`。
- **反代与流式**：双层反代设 `AGENT_PULSE_TRUST_PROXY_HOPS=2`（或 `AGENT_PULSE_TRUST_PROXY_ADDRESSES`）；`/v1/stream`、`/v3/remote/stream`、`/v3/remote/runners/*/desktop/stream`（画面流）、`/v3/remote/media`、`/v3/remote/ws` 必开 `proxy_buffering off` 并透传 `Upgrade`/`Connection`/`X-Forwarded-Proto`；核验 `/health` `200`、匿名 `/v1/devices` `401` 及 `npm run test:proxy`。
- **弱网推流**：网关所在 Linux 主机建议启用 BBR（`net.core.default_qdisc=fq`、`net.ipv4.tcp_congestion_control=bbr`）。默认 CUBIC 会把随机丢包当作拥塞而大幅降速，桌面画面流受影响最明显。

## 3. Windows 自启与 `--codex-shared`
- `Startup` 快捷方式执行 `agenthub-runner.exe web --port 4200 --open-browser false --hide-console true`；`AGENTHUB_MANAGED_PROCESS_IDLE_SECONDS=600` 回收空闲独占进程。
- `--codex-shared`（`AGENTHUB_CODEX_SHARED=1`）在回环地址托管共享 `codex app-server`（`~/.agenthub/codex-shared.json`），支持桌面 CLI 与移动端同会话协同。
