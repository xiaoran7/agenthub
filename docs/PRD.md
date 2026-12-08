# AgentHub 产品需求文档 (PRD)

## 1. 定义与组件边界
**AgentHub = 官方 AI 编程智能体的自部署远程继续与跨端控制面**（不自建推理循环，不存 API Key）：
- **`agenthubd` (`crates/runner`)**：托管官方 Runtime、`host_generation` 单写者锁、IPC v2、`:4200` 控制台与出站 WSS。
- **Gateway (`services/api`)**：账户/Ed25519 鉴权、`client_cmd_id` 幂等账本、`remote.db` 回放、SSE/WSS 与洞察缓存。
- **Web (`apps/web` + `remote-core`) & Android (`apps/android`)**：跨机待办、流式转录、脱敏 Diff 审批、多选问答、急停与多机洞察。

## 2. Session 语义与验收红线
- 区分 `create`、`discover`（只读元数据）、`resume`、`attach` 与默认只读 `preview`（仅发消息接管）；`hub_session_id` 跨端稳定。
- 红线：多轮保持同一 `provider_session_id`；写操作单次幂等且旧 `host_generation` 严拒；断网重连不丢历史；物理路径与 API Key 零外泄。
