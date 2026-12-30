# AgentHub 实现检查表 (PITFALLS)

## 1. 会话边界
- 声明 Runtime Remote 可用须经真实 CLI 验证创建/恢复、多轮、审批、提问与中断；严格区分只读 `discover`/`preview` 与受控 `create`/`resume`/`attach`，转录限 `conversation/` 单点解析，超时禁自动取消桌面任务。

## 2. 协议、缓存与权限红线
- 回执落盘须同步脱水 SQLite 与 `RemoteStoreQueryCache` 附件 `data`；`storableFrame()` 剥离 `ready` 大字段，而 `RUNNER_HELLO_LIST_FIELDS` 须同时保留 `pending_approvals` 与 `pending_questions`；`validateModelItem()` 放行有界嵌套对象防 `1008 invalid_ready` 死循环。
- Runner `projection.rs` 与 Gateway `remote-event-validation.ts` 保持 `512 KiB` 上限、回执白名单（含 `question_id` 与中断标记）及 `Close(1008)` 毒丸隔离同步；插件 `turn/interrupt` 必验 `turnId`。
- `remote_runner_insights` 隔离 `${period}:summary` 与 `${period}` 防覆盖 `session_rows`，换绑时清空；团队 `member` 同时拦截顶层与 `initial_prompt` 的 `"bypassPermissions"`；`SqliteAccountStore.createAccount` 仅在 `singleAdmin` 预置 `email_verified_at`。
- 目录浏览区分"只读浏览"与"新建/授权工作区"（禁选根目录）；Compose `@Composable` 禁直传局部函数引用 `::fn`；轮询设 3 次连续失败阈值防误判"设备离线"；`willRetry: true` 展示"连接重试中"；Antigravity `StartCascade` 必传非零 `source` 与 `requestedModel`。

## 3. 反代与跨平台进程
- Nginx 子 `location` 禁写局部 `proxy_set_header`，`NGINX_ENVSUBST_FILTER` 限 `^(GATEWAY_|WEB_)`，`/v3/remote/stream` 背压等 `drain`，验证/重置页配精确路由保 `#token`。
- Bash 的 `set -e` 不处理 `! grep` 的否定结果。检查模板中不应出现的内容时用 `if grep ...; then exit 1; fi`，防止下一条成功命令覆盖错误。
- Windows 子进程绑 `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`；Android 模拟器用 `x86_64`/universal 包，真机用 `arm64-v8a`。
