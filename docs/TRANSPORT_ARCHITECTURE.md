# AgentHub 多通道连接与 P2P 演进架构

本文档说明 AgentHub 在公网 HTTPS/WSS 中继之外的多传输路径支持（Tailnet / LAN 自动优选与回退）及后续去中心化 P2P 演进路线。

## 1. 当前已落地：多端点自动优选与回退（Tailnet / LAN -> Relay）

单一公网反代链路在跨国代理、CDN 边缘空闲超时（如 100s WS 中断）或移动网络切换时容易出现闪断。AgentHub 现已支持为同一套 Gateway 配置有序多端点：

### 1.1 Runner 侧（`crates/runner/src/remote_network/endpoints.rs`）
- 端点分类：`loopback`、`tailnet`（`100.64.0.0/10`、`fd7a:115c:a1e0::/48`、`*.ts.net`）、`lan`（RFC1918 / ULA / `*.local`）、`relay`（公网 TLS）。
- 优先级顺序：`preferred_gateways` → `gateway`（规范身份锚点，保持 `agenthub.db` 水位连续不触发 `IdentityMismatch`）→ `fallback_gateways`。
- 配置方式（二选一或叠加）：
  1. 在 `~/.agenthub/binding.json` 中追加可选数组字段：
     ```json
     {
       "gateway": "https://gateway.example.com",
       "preferred_gateways": ["https://gateway-node.tailnet.ts.net:3443"],
       "fallback_gateways": []
     }
     ```
  2. CLI / 环境变量：`--preferred-server`（`AGENTHUB_REMOTE_PREFERRED`）与 `--fallback-server`（`AGENTHUB_REMOTE_FALLBACKS`），逗号分隔。
- 故障转移与保活：
  - 当存在多个候选地址时，Tailnet / LAN 端点使用 4 秒快速建连超时，不通即在 200ms 内无感切至公网 Relay；
  - 每次健康会话断开后重置为首选路径，确保 Tailnet 恢复后自动切回低延迟通道；
  - 全通道开启 OS 级 TCP Keepalive（20s 空闲 / 5s 探测）与在途流控窗口（`<=16` 帧 / `<=4 MiB`），并通过 `:4200/api/status` 暴露 `remote_transport`、`remote_endpoint`、`remote_last_error`。

### 1.2 Gateway 侧 Tailscale Serve 零公网端口直连
在已加入同一 Tailnet 且启用 MagicDNS + HTTPS 证书的宿主机上，可直接将内嵌 Web/API 前门挂到 Tailnet 私有端口（不暴露公网、绕开 CDN 代理与 100s 断流）：
```bash
tailscale serve --bg --https=3443 http://127.0.0.1:3100
```
该端点同时承载静态 Web PWA、`/v3/remote/*` REST/SSE 与 `/v3/remote/ws` WebSocket，且走 WireGuard 端到端加密与 NAT 漫游保活。

### 1.3 Android 侧（`AppConfig.kt` + `GatewayEndpoints.kt`）
- `AppConfig` 放行 Tailnet（`100.64.0.0/10`、`*.ts.net`）与局域网（RFC1918、`*.local`）地址，同时保持公网强制 HTTPS 与 `developmentUserId` 仅限回环的安全边界。
- `fallbackGatewayBase` 与 `GatewayEndpointSelector` 在发生传输层 `IOException`（建连超时、断网、DNS 失败）时自动回退至备用网关，不因 4xx/5xx 业务错误误切，并在 60 秒后自动重探主端点。

## 2. 后续演进：无中继直连与原生 P2P

| 阶段 | 传输方式 | 核心组件 | 适用场景与边界 |
|---|---|---|---|
| **Phase 2** | **LAN / Tailnet 无中继直连 Runner（Direct Mode）** | Runner 可选 `--direct-listen`（仅允许绑定私网/Tailnet 网卡 + Ed25519/配对令牌鉴权）+ mDNS 局域网发现 | 零云服务器部署；手机与开发机同局域网或同 Tailnet 时直连开发机毫秒级同步 |
| **Phase 3A** | **原生 Rust P2P（`iroh`：QUIC + UDP 打洞 + DERP 兜底）** | Runner 引入 `iroh` Endpoint，直接复用现有 Ed25519 设备身份作为 NodeId；Android 通过 UniFFI/JNI 绑定 | 无需用户安装 Tailscale；原生支持 QUIC Connection Migration（Wi-Fi ↔ 5G 不断流） |
| **Phase 3B** | **WebRTC DataChannel（Gateway 仅做信令）** | Runner 集成 `webrtc-rs`，借由现有 Gateway 交换 SDP/ICE；浏览器端零插件点对点直连 | 面向纯浏览器 Web PWA 的大 Diff / 实时日志直传，节省云服务器出口带宽 |
