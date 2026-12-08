# Milestone 4 安全与稳定性验收基线

## 1. 自动化安全与可靠性矩阵

| 验收维度 | 自动化验证证据 | 状态 |
| :--- | :--- | :--- |
| **隐私与白名单脱敏** | 含物理路径与敏感键的 Claude/Codex/ACP 载荷经 Outbox/DTO 过滤零泄漏 | 通过 |
| **断网重放与水位幂等** | SQLite Outbox 跨重启保留序列，连续 ACK 后归零，`storableFrame` 重放零冲突 | 通过 |
| **多设备并发与租户隔离** | 12 台 Ed25519 设备并发 3000 会话（PostgreSQL 18.4），双 owner 隔离、软撤销返 `403` | 通过 |
| **同源反代与 TLS CA** | `scripts/test-web-proxy.sh` 13 项容器实测通过；rustls 严格拒连未知自签证书并保留 Outbox | 通过 |

## 2. 真实 Runtime 与多视口实测

- Runner 配合真实 Codex、Claude Code、Antigravity（`agy`）与 ACP 跑通创建、恢复、多轮、Diff 审批、多选问答、中断及 Gateway 重启水位回放；Web PWA 在 `390x844` 与 `320x568` 视口验证零横向溢出与 `44px` 触控热区。
