# AgentHub 多通道连接与 P2P 演进架构

## 1. 已落地：Tailnet / LAN -> HTTPS Relay 自动回退
- **Runner (`endpoints.rs`)**：按 `preferred_gateways`（`--preferred-server`）-> `gateway`（身份水位锚点）-> `fallback_gateways` 排序；私网 4s 快探不通 200ms 切公网 Relay，开 TCP Keepalive（20s/5s）与 `InFlightWindow`（`<=16` 帧/`4 MiB`），周期重探切回主路径。
- **Tailscale Serve & Android**：`tailscale serve --bg --https=3443 http://127.0.0.1:3100` 零公网端口直连；Android `GatewayEndpoints.kt` 遇 `IOException` 自动切 `fallbackGatewayBase` 并 60s 重探。

- **远程桌面画面通道 (`remote-desktop-stream.ts`)**：画面不走会话 WebSocket。网关经 `host_rpc` 下发一次性票据，Runner 另拨 `/v3/remote/media` 并以票据为首帧；观看端用长响应读取 `[u32 长度][u8 类型][u32 序号][u64 采集微秒][数据]` 记录，输入与确认走独立 `POST`。仍是现有自建网关中转，不引入第三方中继。

## 2. 演进路线
- **Phase 2**：LAN/Tailnet `--direct-listen` + mDNS 无中继直连；**Phase 3A**：`iroh` QUIC P2P（复用 Ed25519 NodeId，Wi-Fi/5G 连接迁移）；**Phase 3B**：WebRTC DataChannel 浏览器直传。
