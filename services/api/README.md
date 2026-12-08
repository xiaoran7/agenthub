# AgentHub Gateway API (`@agent-pulse/api`)

Fastify Gateway 负责账户/Cookie 鉴权、Ed25519 设备验签、Remote v3 命令账本、有界事件回放与 SWR 洞察缓存；不执行 Agent，不存 Provider API Key。

## 启动与验证

```bash
npm ci
npm start --workspace @agent-pulse/api       # 默认 127.0.0.1:3001，内置 node:sqlite (./data/{gateway,remote}.db)
npm run migrate --workspace @agent-pulse/api # 可选：配置 AGENT_PLATFORM_DATABASE_URL 切换 PostgreSQL
npm run typecheck --workspace @agent-pulse/api && npm test --workspace @agent-pulse/api
```

## 路由概览

- `/v1/auth/*`、`/v1/devices/*`、`/v1/device-bindings`：单管理员初始化、会话登录、一次性绑定码与 Ed25519 设备管理；
- `/v3/remote/*`：托管会话、幂等命令（HTTP 202 入队）、零解析 SSE `/v3/remote/stream`、设备 WSS `/v3/remote/ws`、插件控制与远端洞察。

详见 [SYNC_PROTOCOL](../../docs/SYNC_PROTOCOL.md) 与 [DEPLOYMENT](../../docs/DEPLOYMENT.md)。
