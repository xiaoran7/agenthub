# AgentHub Remote 与本地 IPC 协议

## 1. 本地 IPC v2
- 4 字节小端长度前缀 JSON（`<=1 MiB`），Windows 用户 ACL + `PIPE_REJECT_REMOTE_CLIENTS` 管道，Unix `0600` Socket；先读 `snapshot + cursor` 再订阅增量，越界返 `snapshot_required`。

## 2. 设备验签与发现节流
- Remote v3 `ready.runner_version` 为可选字符串，长度 1 至 64，不含首尾空白或 ASCII 控制字符。设备列表和洞察按账号读取。启动时 `discovery` 为空且未报告版本可暂用旧值；完整发现快照未携带版本时清除旧值，避免客户端降级后沿用过期版本判断插件兼容性。
- Ed25519 出站 WSS，`connection_epoch` / `host_generation` 隔离新旧连接，`AGENTHUB_RUNNER_OFFLINE_GRACE_MS=6000` 防闪断。`clamp_ready_payload_limits` 限 `plugins <= 128`、`candidates <= 1024`（`<=960 KiB`），纯 token/时间戳跳变冷却 `120s`。

## 3. 身份权限与瘦列表投影
- Cookie 会话优先；团队 `member` 禁 `bypassPermissions`（含 `connect.initial_prompt.permission_mode`）、高权审批、启动或控制非原生插件/`acp` 无沙箱会话（仅允许原生 `codex`/`claude_code`/`claude_desktop`/`antigravity` 及既有只读 `preview` 边界，其余拒返 `workspace_permission_denied`），且禁读 `GET /v3/remote/plugins` 主机插件目录与路径（返 `plugin_permission_denied`）。`RUNNER_HELLO_LIST_FIELDS` 保留 `host_generation`、`device_name`、`workspaces`、`workspace_labels`、`pending_approvals`、`pending_questions`、`provider`、`plugins`、`available_agents`；完整目录走 `GET /v3/remote/runners/:runner/hello`。

## 4. 水位 ACK 与幂等回执
- 单调 `seq` 落盘回 `ack_seq`；写命令绑 `client_cmd_id`，回执透传 `binding`、`turn.id`、`approval_id`、`question_id`、`response_sent`、`detached` 及中断标记（`ok`、`interrupted`、`already_completed`、`stale_turn`），落盘同步脱水 SQLite 与 `RemoteStoreQueryCache` 附件 `data`。支持 `receipt_replay`、`replay_epoch`（过期返 `400 cursor_epoch_changed`）与 `codex_session_control`（`preview`/`take_control`/`release_control`）。

- `receipt_replay: true` 仅恢复命令回执，不是新的会话状态。网关写入事件流时保留该标记、命令编号和执行结果，去除 `receipt.result.binding`；客户端仍确认命令并请求详情对账，不得用重放绑定覆盖实时状态或重新创建已交还会话。

## 5. 零轮询 SSE、原子首发与桌面镜像
- 白名单事件含 `session_bound`、`thread/status/changed`、`turn/started|completed|plan/updated`、`item/*`、`approval_*`、`question_*`、`error`、`history/snapshot`。`/v3/remote/stream` 背压等 `drain`；`"connect_initial_prompt"` 支持原子建连首发；`net_wake.rs` + `live_watcher.rs` + `live_mirror.rs` 实现桌面零抢锁实时镜像。
- 网关通过 `hello_ack.prompt_suggestions = true` 声明支持 `turn/promptSuggestion/updated`。事件绑定会话，`raw.params` 只含来源 `turnId` 与 UTF-8 不超过 1024 字节的 `text`。不支持的网关仍接收同一序号，但不接收建议正文。客户端只展示最新已完成轮次的建议，不自动发送。

## 6. 插件同步与远端洞察
- `POST /v3/remote/runners/:runner/plugins/action` 强制公共 HTTPS 源与 SHA-256 校验并推 `event: plugins`。
- `"runner_insights"` 提供单机 `usage`/`capabilities` 与跨机 `usage/summary`（`SingleFlightCoalescer` 引用计数取消）；Runner 出口剥离 MCP 密钥值与敏感参数，Gateway `remote_runner_insights` 隔离 `${period}:summary` 与 `${period}` 并在换绑/撤销时清空。
