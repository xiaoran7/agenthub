# AgentHub Remote 与本地 IPC 协议

本文定义 `agenthubd <-> 本地客户端`（IPC v2）与 `agenthubd <-> Gateway <-> Web/Android`（Remote v3）的通信契约。

## 1. 本地 IPC v2
- **传输帧**：4 字节小端长度前缀 JSON（单帧上限 `1 MiB`）；Windows 使用当前用户 ACL + `PIPE_REJECT_REMOTE_CLIENTS` 命名管道，Unix 使用 `0600` Domain Socket。
- **游标订阅**：必带 `protocol_version` 与 `request_id`；先读 `snapshot + cursor`（含 `pending_approvals`）再按游标订阅增量，越界返回 `snapshot_required`。本地命令复用同一 `RemoteJournal` 幂等账本，收据不伪造为远端收据。

## 2. 设备身份、代际隔离与结构化发现刷新
- **认证与 Fencing**：daemon 持 Ed25519 私钥建立出站 WSS；Gateway 仅从认证上下文解析 `workspace_owner_id`。新连接替换旧 socket 时做 `connection_epoch` / `host_generation` 隔离，旧 close 回调绝不误删新连接；`AGENTHUB_RUNNER_OFFLINE_GRACE_MS`（生产默认 `6000ms`）吸收瞬时闪断。
- **设备名与发现节流**：`ready.device_name` 限 `1..64` 非空字符（可通过 `agenthub-runner device name` 持久化至 `device.json`）。`evaluate_ready_publish` 对 `discovery.candidates` 做结构与状态指纹比对，纯 token/时间戳跳变引发的全量 `ready` 发布被节流至 `120s` 冷却，无 `hub_session_id` 的本地杂音通知在宿主轮询层直接过滤。

## 3. 控制台身份与瘦列表投影
- **身份解析**：Web/Android 请求优先解析会话 Cookie（`agent_pulse_session` / `__Host-agent_pulse_session`）对应的 `workspace_owner_id`，无账户自部署模式才回退 `x-user-id`；严禁客户端写死开发头。
- **列表与完整目录分离**：`GET /v3/remote/sessions` 仅返回轻量设备头（`host_generation`、`device_name`、`workspaces`、`pending_approvals`、`provider`）；完整 `models` 与 `discovery` 目录由 `GET /v3/remote/runners/:runner/hello` 按需拉取；`remote_events` 入库经 `storableFrame()` 剥离 `ready` 大字段但保留 `pending_approvals` 恢复锚点，单设备保留上限 `20,000` 条。

## 4. 持久水位 ACK 与幂等命令
- **连续水位**：数据帧含单调递增 `seq`（心跳/握手/ACK 不占号）；先落盘后发送，事务提交后回 `ack_seq`，同号同负载幂等忽略、异负载报冲突，越界返 `snapshot_required`。`/v3/remote/stream` 省略 `after` 时从尾部实时订阅（`?after=0` 保留重放），写缓冲满时异步等待 `drain` 不断流。
- **命令状态机**：写命令（`create_session`、`resume_session`、`attach_session`、`send_prompt`、`resolve_approval`、`interrupt_turn`、`set_remote_enabled`）携带 `client_cmd_id`（作用域 `owner + daemon`），流转为 `queued -> dispatched -> accepted -> completed | rejected | failed | indeterminate`。超时副作用命令绝不盲目重放。
- **回滚后对账**。支持 `receipt_replay` 的 Gateway 和 Runner 可补取已处理命令的原回执。该请求只读取已保存的结果，旧回执不更新当前绑定。每次打开 Gateway 内容存储会生成新的回放代次。会话详情返回 `replay_epoch`，SSE 返回 `X-AgentHub-Replay-Epoch`。历史及 SSE 请求携带过期的 `epoch` 时返回 `400 cursor_epoch_changed`，客户端重新加载会话数据。
- **历史续读位置**。会话详情的 `resume` 需要同时定位非空正文快照与携带待审批状态的 `ready` 帧。两者齐备时从较早位置前一条开始读取。缺少任一快照时，从留存记录的起点恢复。
- **审批与路径安全**：仅接受 `ws-{display}-{hash16}` 工作区标识；审批绑定 `session + turn + host_generation + approval_id`（缺失 `decision` 默认 fail-closed 拒绝），Diff 上限 `64 KiB` 且按 UTF-8 字符边界安全截断。

- **Codex 历史和控制**：Gateway 仅向在握手声明 `codex_session_control` 的 Runner 派发新版控制指令。`connect/preview` 使用 `thread/read` 校验原生会话和工作区，再读取本机已保存的历史。`connect/take_control` 和明确包含 `acquire_control: true` 的 `send_prompt` 才能恢复原生写入控制。Runner 重启时把历史绑定恢复为断开。`release_control` 或借用会话空闲后调用 `thread/unsubscribe`，会话在收到 `thread/closed` 或确认原生会话已卸载前为 `releasing_control`。执行中的回合、审批及提问会阻止归还。

## 5. 事件投影、零轮询 SSE 直消费与桌面实时镜像
- **白名单事件**：`session_bound`、`session_control_changed`、`execution_state_changed`、`turn_started`、`turn_completed`、`message_delta`、`message_completed`、`tool_started`、`tool_completed`、`approval_requested`、`approval_resolved`、`provider_error`、`history/snapshot`。
- **零轮询 SSE 直消费**：Gateway `/v3/remote/stream` 的 `event: remote` 帧已携带完整 `RemoteEvent` JSON（`cursor`、`runner_id`、`payload`）。Web（`remote-sse-sync.ts` + `requestAnimationFrame` 帧合并）与 Android（`SseLineParser` + `SessionSyncSignal`）在会话首屏完成后直接消费流式事件并原地更新会话 `binding`，省去每帧 2 次串行 HTTP GET；仅在收到 `receipt`、`ready`、`turn/completed`、未解析帧或游标断层时触发 HTTP 补偿校验。
- **Runner 低延迟出站与优先级车道**：`outbound_lanes.rs` 在严格保持 `Data` 帧连续单调 `seq` 的前提下，优先发送并合并 `Ack` 与 `Control` 帧；`network_loop.rs` 采用自适应读超时（活跃期 `4ms` / 空闲期 `20ms`），`remote_runner.rs` 改用 `events.recv_timeout(...)` 事件唤醒，消除固定 50ms 读阻塞与轮询睡眠。
- **桌面原生会话零抢锁实时镜像**：`live_mirror.rs` 通过 `load_session_conversation_if_changed` 对已绑定但当前无 Runner 独占回合的本地会话（含 Codex `Preview` 及共享桌面 Claude Code / Antigravity / 插件会话）做 `O(1)` 文件元数据变更检测（活跃期 `350ms` / 平稳期 `1000ms`），在桌面原生客户端写入新消息时免 `TakeControl` 实时推送 `history/snapshot` 与 `thread/tokenUsage/updated`。
- **收敛与 60 FPS 渲染**：`message_delta` 按 `turn/item/block` 聚合，`item/completed` 原位覆盖流式增量；Web `MarkdownView` 结合 `markdown-blocks.ts` 在流式阶段对已闭合 Markdown 块做 `React.memo` 冻结，仅重解析末尾活跃块；`settledConversationItems` 按已落盘用户消息绝对行数阈值退避乐观气泡，防重复文本误消或超时连坐清空。

## 6. Runner 权威插件状态同步 (Plugin Sync v2)
- **权威来源与持久化**：Runner 在 `ready.plugins` 上报本机已发现/已安装插件快照与 `registry_url`；Gateway 在 SQLite `RemoteContentStore` 的 `remote_runner_plugins` 表持久化（PostgreSQL 主库由迁移 `0018_dynamic_plugin_agent_types.sql` 放开 `agent_type` 校验），不保留写死默认列表。
- **双向控制中继与 SSE 推送**：Web/Android 通过 `POST /v3/remote/runners/:runner/plugins/action`（支持 `install`、`uninstall`、`toggle`、`refresh_catalog`、`set_registry`）下发 WebSocket `plugin_command`（远端禁用本地 `source_url` 并强制校验 HTTPS 公共源）；Runner 执行下载与 SHA-256 校验，先推 `downloading` 中间态 `plugin_state` 帧，再推带 `ok` 结果的最终 `plugin_state` 帧，同时 Gateway 向 `/v3/remote/stream` 推送 `event: plugins` 通知。Gateway 对离线目标返回 `503 runner_offline`，超时返回 `504 plugin_action_timeout`。

## 7. 按需 Runner 洞察与离线快照缓存 (Remote Insights v1)
- **能力声明与零膨胀握手**：Runner 在 WebSocket `hello.capabilities` 中声明 `"runner_insights"`，不将用量账本或 MCP/Skill/Hook 清单塞入 `ready` 帧，避免增大首屏握手载荷。
- **按需双向 RPC**：Gateway 新增 `PendingInsightsCommandBroker`（15s 超时、单 Runner 并发上限 8）与三条受 `owner`/`admin` RBAC 保护的端点：
  - `GET /v3/remote/runners/:runner/usage?period=today|7d|30d|all&force=0|1`
  - `GET /v3/remote/runners/:runner/capabilities?force=0|1`
  - `GET /v3/remote/usage/summary?period=today|7d|30d|all&force=0|1`（多机并行汇总 + 单机独立容错）
- **裁剪与出口强制脱敏**：Runner 在独立 `InsightsWorkerPool` 线程中执行查询；用量返回有界 `RemoteUsageDigest`（保留 KPI、时间序列、Model/Agent 排行、热力图与 Top 25 脱敏会话，省略全量 `recent` 明细）；能力清单在 Runner 出口强制剥离 MCP `env`/`headers` 的值（仅保留键名）、剥离 URL userinfo/query 并脱敏命令行敏感参数与本机完整路径。
- **离线快照降级**：Gateway 在 SQLite `remote_runner_insights` 表持久化最近一次成功的洞察快照（设备撤销时级联删除）；当目标 Runner 离线、版本较旧或查询超时，若存在缓存则自动降级返回 `200` 并标记 `stale: true`、`stale_reason` 与 `cached_at`。
