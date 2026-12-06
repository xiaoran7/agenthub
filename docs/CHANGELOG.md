# Changelog

## [Unreleased]

### Documentation & Ecosystem (SEO / GEO / AEO)
- Upgraded bilingual `README.md` / `README_CN.md` with dynamic GitHub release/CI/stars badges, multi-surface desktop/Android/usage screenshot gallery, an objective comparison matrix (AgentHub vs. Claude Code Remote Control / Happy / RunPane / tmux), and direct-answer AEO FAQ blocks.
- Expanded `llms.txt` and `llms-full.txt` to stay 100% synchronized with `https://agenthub.tannerlab.xyz/llms*.txt`, added `CITATION.cff`, updated `smithery.yaml` and `package.json` discovery metadata, and refreshed `docs/DISCUSSIONS_QA_SEEDS.md`, `docs/COMMUNITY_SUBMISSIONS.md`, and `docs/LAUNCH_COPYWRITING.md`.

## [2.8.39] - 2026-12-05

### Added
- **Unified Active Sessions Hub (`正在工作`, Android)**:
  - Added `ActiveSessionsScreen.kt` aggregating live **等待你处理** (with inline Approve/Decline), **正在运行** (attached sessions + desktop-running candidates), and **已接管待命** sessions across all online PCs with per-host filtering and 1-tap navigation.
  - Added `"正在工作"` drawer & side-rail entry with live badge counts plus a 1-tap live status strip (`ActiveSessionsQuickBar`) at the top of `SessionsScreen`.
- **Custom Profile Avatar, Acrylic Glass Style & Dynamic Wallpapers (Android)**:
  - Added `AvatarStore.kt` & `UserAvatarView.kt` (`UserAvatarCircle`, `AvatarEditorSheet`) supporting gallery avatar import (EXIF-upright 512px center square crop, local-only storage) and reset to default initial across Drawer footer and Settings profile.
  - Added app-wide **亚克力玻璃透明风格** (`acrylicGlass` / `LocalAcrylicGlass`) with frosted translucent cards, chat chrome, bubbles, composer dock, luminous rim borders, and API 31+ clipped backdrop blur.
  - Extended `WallpaperStore.kt`, `ChatWallpaperLayer.kt`, and `AnimatedWallpaperViews.kt` to support importing **GIF / animated WebP** (off-main-thread `ImageDecoder` / `AnimatedImageDrawable`) and **looping muted videos** (lifecycle-aware `TextureView` + `MediaPlayer` with center-crop matrix) alongside two built-in dynamic presets (`流光极光`, `微光星尘`).

### Fixed
- **Transcript Ghost Bubbles, Prompt Feedback & Auto-Release Timeout (Android & Runner)**:
  - Fixed `SessionTranscript.kt` (`appendUnansweredPrompts`) showing stale prior-generation or pre-snapshot accepted `send_prompt` commands as ghost bubbles on blank screens before history loads or pinned below newer replies.
  - Fixed `RemotePromptSupport.kt` (`shouldSettleOptimisticPrompt`) prematurely clearing optimistic `"发送中…"` bubbles on `accepted` receipts before the user message actually rendered during Codex MCP startup; extended `turnLive` across takeover/streaming user prompts and guarded `stageComposerPrompt` / `sendQueuedPrompt` against silent drops.
  - Fixed `RemoteComposerDock.kt` clipping the `"思考"` effort pill next to the wide `"接管并发送"` button on 360dp phones.
  - Raised Runner `BORROWED_IDLE_TIMEOUT` (`crates/runner/src/remote_host/session_control.rs`) from `45s` to `5m` so Codex sessions are not prematurely released between follow-up turns.
- **Cross-App Heads-Up Notifications & UI Polish (Android)**:
  - Upgraded reply notification channel to `agenthub_replies_v2` (`IMPORTANCE_HIGH`, vibration, `PRIORITY_HIGH`) with legacy channel cleanup, added background `thread/status/changed`, `turn/started`, `ready`, and snapshot transition tracking (filtering Codex transient MCP-boot `idle`), and added 1-tap `"通知与横幅设置"` / `"后台耗电设置"` buttons in `NotificationSettingsSheet.kt`.
  - Replaced `UsageOverviewScreen` top-right frozen gray sync pill with a symmetrical `36dp` `MobileRoundButton` refresh icon, removed outer clipped clickable shadows across round header buttons, and redesigned `WallpaperLivePreviewCard` (`WallpaperSettingsSheet.kt`) with fixed `206dp` height and airy spacing to eliminate cramped bubble overlap.

## [2.8.38] - 2026-12-05

### Changed
- **Open-Source Copy Cleanup (Android & Web)**:
  - Removed legacy billing `plan` (`free` / `pro` / `team`) suffix from Android Settings profile badge (`SettingsScreen.kt`), displaying only the workspace name, and narrowed `SettingsValue` width so `"连接与网关"` never truncates on standard phones.
  - Cleaned remaining SaaS subscription/plan wording in Web audit section subtitle, email verification success message, audit metadata chips, and account error labels (`AuditSettingsSection.tsx`, `VerifyEmailClient.tsx`, `settings-constants.tsx`, `account.ts`).
- **Android Button & Surface Cohesion**:
  - Disabled murky dark `BlurMaskFilter` `accentGlow` in light themes (`GlowEffects.kt`), removed `accentGlow` from selected engine cards and launch submit button, and switched selected engine cards (`LaunchPickerComponents.kt`) and brand badges (`ProviderGlyph.kt`) to crisp opaque composite surfaces.
  - Added unified `MobileHeaderPillButton` (`MobileNavigationSheet.kt`) matching `MobileRoundButton` height, pill geometry, and surface fill for Hosts (`生成绑定码`), Usage (`刷新`), and Launch (`高级/收起`) headers; unified Launch screen's back button to `MobileRoundButton`.
  - Upgraded `OrcaSecondaryButton` (`OrcaComponents.kt`), `OrcaFilterPill` (`OrcaExtras.kt`), drawer Settings button (`MobileNavigationSheet.kt`), and terminal macro chips (`RemoteSessionControls.kt`) from hollow transparent/muddy alpha fills to crisp opaque surfaces consistent with `SessionDeviceChip`.

## [2.8.37] - 2026-12-05
- **用量统计后台预加载与轻量总览汇总（Runner / Gateway / Android / Web）**：
  - Runner 建连网关（`NetworkEvent::Connected`）时自动在后台预热本地用量账本及常用周期（`7d` / `today`）缓存；新增远程查询快速路径（`60s` 内存缓存 + `15s` 后后台静默增量刷新，避免每次切页重新全盘遍历）；支持 `summary_only` 模式，总览查询直接跳过逐会话标题磁盘扫描与 `session_rows` 明细，热力图裁剪为实际展示的近 16 周（112 天），显著降低载荷与响应耗时。
  - Gateway `/v3/remote/usage/summary` 与单机用量接口新增 SQLite SWR 缓存（`60s` 内直接命中缓存、`10min` 内秒出旧快照并后台去重刷新、`force=1` 强制直连 Runner），总览响应剥离 `session_rows` 过程明细并聚合总指标。
  - Android 与 Web 将用量汇总缓存提升至全局控制器/模块层并随快照自动后台预加载（Web 预加载显式声明 `priority: "low"` 避免抢占会话带宽），切入用量页与单机详情页均可零等待复用缓存；多机场景下仅在所有设备均无可用数据时等待 `usage_indexing`，不再因单台冷索引阻塞整页展示。
- **登录卡住与全端状态机防卡死专项修复（Android / Web）**：
  - 修复 Android 冷启动恢复已保存凭据时直接闪现空密码登录表单、`AuthGate` 允许空密码误触 `400` 请求、登录成功但本机 Keystore 瞬态写入失败时丢弃有效会话把用户拦在登录页、以及 `login()` / `saveConfig()` / `probeSavedCredential()` 在异常或取消路径可能残留 `authenticating = true` 的问题；新增独立「正在恢复登录状态…」过渡态并提供切换账号逃生出口。
  - 修复 Android 登录后 `ModalNavigationDrawer` 在 `if/else` 树切换中销毁重建 `AnimatedContent` 造成登录跳转闪断/卡顿的问题；复用探测/登录阶段已验证的 Gateway 容灾节点（消除登录后重复等待失效主节点超时的 4–7 秒卡顿）并保留同主地址下的 `fallbackGatewayBase`；合并登录后并发 `refresh()` 风暴并在 `finally` 兜底清理 `loading = false`。
  - 全面排查并修复 Android 其余状态卡死隐患：`AppController.dispatch()` 与 `dispatchSessionLaunch()` 在会话 epoch 切换或取消时回调 `CancellationException` 确保 `launching` / `resumingCandidateKey` / `resolvingApprovalId` 永不永久卡锁；会话深链恢复页在刷新失败时提供错误提示与重试/返回按钮（不再无限转圈）；通知深链等待增加 `12s` 超时与错误早停；网关设置页实时反映异步校验状态与错误。
  - 修复 Web 登录门禁与首屏初始化隐患：为 `/v1/auth/me`、`/v1/auth/status` 及登录提交接入 `AbortSignal.timeout(12_000)` 防止代理卡死导致无限加载；首屏网络/超时失败时展示重试与登录入口而非静默踢回登录页；登录后若 `RemoteConsole` 立即返回 `401` 给出明确 Cookie/会话失效提示，并用 `ConsoleErrorBoundary` 兜底懒加载分块异常；登录表单按现代浏览器自动填充规范补齐 `autocomplete="username"`、`spellcheck="false"` 与 `enterkeyhint`。

### Fixed
- 修复 Runner 探测本机 Antigravity 桌面端 daemon 偶发误报 `antigravity_not_available` 的问题：优先按存活 PID 排序 `daemon/hub_*.json` 跳过僵尸描述文件，将单次探活超时由 500ms 放宽至 2000ms（连接超时 300ms），缩短失败负缓存至 1s，并在用户发起的 `thread/start`、`thread/resume`、`turn/start` 路径绕过负缓存并自动重试一次。
- 修复 Android 会话顶栏状态卡（连接重试/错误/续接条）因 `OrcaTextAction` 最小高度撑裂导致的上下不对称与字体杂乱问题，本地化常见网络重连提示并支持一键关闭错误条；对可自动续接会话改标"待续接 · 发消息自动继续"避免与可输入状态矛盾，同时增加状态条平滑过渡与防抖，消除多浮窗快速切换闪屏。
- 修复 Android 底部停止与排队按钮点击反馈弱、连点重复发送 `interrupt` 的问题：增加按压弹性缩放与触觉反馈，点击停止后按钮立即切为禁用加载态并在思考卡提示"正在停止当前执行…"，排队与发送操作先乐观更新界面消除落盘延迟。

### Changed
- 重构 Android 待发/发送中/失败消息展示：移除输入框上方浮窗式 `QueuedPromptBar`，统一直接渲染为对话流底部消息气泡并在气泡下方以单行小字标注状态（发送完成后自动隐藏，发送中显示"发送中…"，排队中显示"排队待发"及行内编辑/撤回，失败或 Runner 重启显示"未发送"及行内重试/编辑/删除）。
- Android 对话输入框升级为双层工具栏，将模型选择直接放进对话框内；当前会话离线、只读或未上报可选模型时自动锁定置灰并显示锁定图标。
- 移除 Android 会话页面四周动态边缘流光（`StreamingEdgeAura`），减少流式输出时的视觉干扰与重绘开销。

## [2.8.36] - 2026-12-04

### Performance
- Gateway Remote 存储新增持久化 `remote_resume_points` / `remote_runner_resume` 恢复点索引、`payload_bytes` 列与覆盖索引，以及按 owner 隔离的有界热事件环与零解析 SSE 帧广播路径（`streamFrames` / `eventsRawJson`），并消除 `/v3/remote/sessions` 的重复设备查询与全量 discovery 重扫描；`SqliteGatewayStore` 为 `sync_events` 增加表达式索引与预编译语句缓存。
- Runner 本地控制台（`:4200`）改用内核事件驱动 `poll`/`WSAPoll` 接收连接并启用 `TCP_NODELAY`、常驻工作线程池、小响应合并写出及缓冲行读取快路径，消除 `WouldBlock` 50ms 固定休眠。
- Runner `RemoteJournal` 切换 WAL + `synchronous=NORMAL`、引入内存影子水位与预编译语句缓存并节流 freelist 回收；`conversation` 新增单文件增量尾部解析、预编译 SIMD 元数据行快筛、`Arc` 共享缓存与 O(1) Codex 路径索引；`usage_ledger::digest` 改用零分配 `FxHasher` 桶聚合、单次桶汇总全局排行与整数日桶热力图；`claude_metadata` 增加会话 ID 反向索引与 SIMD 换行扫描。
- Web 端 `remote-transcript-fold`、`markdown-blocks` 与 `session-tree` 补齐流式增量前缀复用、`WeakMap` 命令回执键缓存、增量 Markdown 尾部切分、O(1) 插件前缀索引及快速自然序比较。

### Changed
- Codex 冷启动目录扫描对大型历史转录改用头尾分段解析（前 256 KiB 提早收敛元数据 + 尾 512 KiB 权威累计 token 计数），结合 SQLite `thread_turns` 覆盖索引与大体积 `.zst` 历史延迟扫描（保持元数据零正文泄露），冷扫读取量降低约 95%、中位耗时提速约 6.9 倍。
- Runner 本地事件库 `agenthub.db` 增加按会话去重 `history/snapshot`、O(1) 字节计数与 64 MiB 留存上限（支持最高 256 MiB 配置），启动时对历史膨胀库自动回填去重并执行增量回收与 WAL 截断，游标越界继续触发安全快照重建。
- Android 长回复流式渲染将每条长回复按确定性 16 行块平铺至 `LazyColumn`（生成中停用分块 `SelectionContainer`）、通过独立状态作用域隔离流式帧避免顶层页面重组，将 SSE 消费与事件窗口归并移至 `Dispatchers.Default`，并将光效进度读取延后至 `onDrawBehind`，显著降低流式阶段超期帧率与 P95 帧耗时。

### Fixed
- 修复 Runner 紧贴回合完成边界的 `interrupt` 竞态与陈旧 `turnId` 误杀：已结束原生回合的取消按幂等成功收敛并复位空闲态，Claude Code、Antigravity 与 ACP 拒绝以过期 `turnId` 中断新回合，且已完成结果优先于迟到取消标志；Android 取消请求发送失败时自动复位停止按钮状态。
- 修复 Runner 目录 `CatalogWorker` 长期持有空闲 `codex app-server` 子进程的问题，空闲 60 秒后自动释放并在下次查询时按需重建。
- 修复 Windows 托盘菜单退出与 Web `/api/shutdown` 退出未向托盘窗口投递 `WM_CLOSE` 并移除任务栏图标导致残留幽灵图标的问题。
- Android 锁屏脱敏通知为提问、回复、异常及外部推送补齐需要解锁后跳转原会话的 `PendingIntent` 入口（提问附带"解锁后处理"按钮）。

## [2.8.35] - 2026-12-04

### Fixed
- Runner 在释放尚未发言的独占 Codex 会话前，用原生接口保存会话。确认原生记录已写入后才卸载，可按同一 ID 唤起。
- Android 锁屏的脱敏审批通知提供解锁后进入原会话的入口。批准和拒绝仍受系统解锁及 App 锁定检查保护。

### Changed
- Android 在后台逐段更新会话正文、审批、提问、错误和用量，减少原始流帧触发的页面重组。
- Codex 目录扫描复用读取缓冲区并按原生事件头筛选记录，保留旧格式及压缩转录的索引能力。

## [2.8.34] - 2026-12-04

### Fixed
- Claude Code 自动发现支持版本目录下的构建哈希子目录，继续优先使用显式指定的二进制。
- Antigravity Desktop 接管读取目标会话的实时状态。原生回合完成后可立即续接，生成中或等待原生操作时继续阻止第二个写入者。
- Android 已建立的会话流连续 30 秒未收到数据时触发重连，并从已处理的游标继续读取。

### Changed
- Codex 会话目录保存稳定转录的摘要，Runner 重启后按文件指纹复用，改写后自动重新计算。
- Gateway 单 Runner 的事件回放同时受 20,000 条和 256 MiB 上限约束。裁掉的游标使用现有历史重同步机制，当前绑定和命令账本独立保留。

## [2.8.33] - 2026-12-03

### Fixed
- Web 的用量统计和能力页使用正确的 Gateway 路径，恢复加载用量、MCP、技能与钩子。
- 电脑首次整理历史用量时，Android 和 Web 显示进度状态并自动重试最多约六分钟。退出用量页会取消重试。用量查询共享一次后台扫描，会话标题使用现有目录和索引。
- Codex 目录增量解析近期追加的转录文件，保留跨增量的用量去重。文件被截断或替换时重新扫描。

## [2.8.32] - 2026-12-03

### Fixed
- Antigravity Desktop 只读预览直接读取当前会话的状态，避免依赖缓存的会话目录而漏掉原生增量。

## [2.8.31] - 2026-12-03

### Fixed
- Android 在进程重建后从系统通知打开原会话。登录恢复后校验会话可见性，退出账号后旧通知链接失效。
- Android 后台守护重连后补查待审批请求，锁屏时通过系统通知提醒，审批操作要求解锁。通知设置可打开 AgentHub 的系统应用设置，方便排查熄屏后系统限制后台运行的问题。
- Android 长回复使用圆角描边和渐变绘制边缘光效，减少硬件渲染缓存占用，保留思考折叠和滚动控制。
- Antigravity Desktop 只读预览在原生生成期间同步回复增量。Runner 在后台有界读取语言服务，完成后由原生转录校准历史。

## [2.8.30] - 2026-12-03

### Security
- Gateway 升级 `ws` 至 `8.23.1`，修复 WebSocket 自动回复导致的内存耗尽风险（`CVE-2026-48779`）。

## [2.8.29] - 2026-12-03

### Fixed
- Android 生成中的思考过程与历史思考摘要默认折叠，点击当前卡片可展开或收起。
- Android 打开长会话时定位到最新消息。浏览旧消息、跳到搜索结果或展开思考时保留阅读位置，点"回到最新"或滑到末尾后恢复跟随新内容。

## [2.8.28] - 2026-12-03

### Added
- Runner 支持 `AGENTHUB_MANAGED_PROCESS_IDLE_SECONDS`，默认空闲 600 秒回收可恢复的独占子进程，设置 `0` 关闭自动回收。Codex 写权约 45 秒归还，进程回收独立计时。生成中、待审批和待输入的会话继续运行。

### Fixed
- Antigravity Desktop 创建时记录原生会话 ID。CLI 迟到的 ID 与已有会话冲突时保留原绑定，关闭冲突会话的写权限。修复独立 `agy` 1.5.22 启动参数，桌面运行时经过探活后发布可启动能力。
- Claude Code 支持在 Android 上处理真实工具审批和单选、多选。Runner 续接前检查原生转录和活跃进程，保留正在写入的会话。Windows 可在已确认原生进程退出后恢复缺少终态的会话。
- Codex 宿主断开时先保留已收到的正文和终态，再释放相关绑定。发送及审批结果未知时保留原命令身份供对账。解绑空会话时解除原生订阅，保留共享宿主的其它会话。
- Android 新建和续接等待当前代次的原生绑定。首发、普通发言及附件先进入持久队列，崩溃或断线后用原命令 ID 对账。换代后的未确认内容可经用户确认继续发送。
- Android 在后台恢复 SSE 时沿用已投递游标并支持切换备用地址。订阅者处理较慢时保留正文和审批末帧。退出或登录过期后清除旧账号的会话通知。
- Gateway 在事件留存断档和数据回滚时通知 Android 与 Web 重建正文和待审批状态。Runner 保留未确认上传的事件和命令回执，Gateway 在回滚后补取原回执并校验当前绑定。
- Codex 用量账本对已知 JSONL 只读取追加部分，单会话预览直接查询指定原生 ID。Claude 目录扫描在 JSONL 上使用有界尾部读取及字节查找。
- Runner: 简化文件系统目录守卫的布尔返回值, 修复 `clippy::needless_bool` 门禁, 不改变受保护路径的判定。

## [2.8.27] - 2026-12-02

### Fixed
- **全局零侵入只读预览与跨 Agent 防误扰/防误接管加固（Runner / Android / Web）**：
  - **ACP 与插件 `thread/resume` 去副作用并补齐活跃态回报（`crates/runner/src/remote_host/multi_request_acp.rs`、`multi_request_plugin.rs`）**：移除 `thread/resume` 阶段提前拉起 ACP 子进程与调用 `session/load` 的行为，统一延迟至用户实际发送首条消息进入 `turn/start` 时按需拉起；`thread/read` 与 `thread/resume` 按 `acp_active_turns` 准确返回 `running`/`idle`。
  - **Claude Code / Claude Desktop 本地运行态探测（`crates/runner/src/collectors/claude.rs`、`multi_request_claude.rs`、`local_store_scanner.rs`）**：新增非侵入式 `is_claude_session_running` / `is_claude_jsonl_running`（覆盖全部 Claude/Desktop 根目录、15 秒修改窗口含轻微时钟前偏容错与末尾 JSONL 未闭环轮次判定，并在扫描热路径按 60 秒近活跃窗口门控避免多余磁盘 I/O），消除原先硬编码 `idle` 绕过忙碌会话护栏的缺陷，使运行中桌面端 Claude 会话被正确标记为 `running` / `resumable: false`。
  - **Android 与 Web 统一默认只读预览、全引擎发消息自动接管并移除静默自动续接（`apps/android/.../AgentPlatformApp.kt`、`RemoteScreen.kt`、`RemoteSessionSync.kt`、`RemoteSessionNavSupport.kt`、`RemoteChrome.kt`、`apps/web/src/components/remote/useRemoteLaunch.ts`、`apps/web/src/lib/remote-command-helpers.ts`）**：所有支持通用只读预览的引擎（Codex、Antigravity、Claude、ACP 及插件）点击打开历史会话统一默认以 `ConnectMode.PREVIEW` 零侵入查看，仅在用户主动发送消息时触发控制接管；同步放开 Web `deriveConsoleSessionFlags.canTakeControl` 至所有空闲 `universal_preview` 引擎（运行中/不可续接外部会话保持只读），Android 桌面端运行完成后自动解除 `readOnlyFallback` 恢复可续聊，并禁用 `shouldAutoReconnectSession` 静默回连。
- **修复用量统计离线误报、缓存命中率恒 100%、模型费率偏差、排行条倒挂、高消耗会话标题与热力图可读性（Runner / Contracts / API / Web / Android）**：
  - **离线状态真实提示（`apps/android/.../UsageOverviewScreen.kt`、`HostDetailScreen.kt`、`apps/web/.../RunnerInsightsPanel.tsx`、`RunnerInsightsUsageTab.tsx`）**：当没有任何电脑端提供用量快照（在线或有效缓存）时，不再展示后端空聚合产生的 `$0.00 / 0 Tokens / 0%`，改为明确展示"电脑未连接"离线状态卡片、设备列表与重试入口。
  - **修复缓存命中率分母与排行条单调排序（`apps/android/.../RemoteInsightsModels.kt`、`UsageVisualComponents.kt`、`apps/web/src/lib/remote-insights-client.ts`、`RunnerInsightsUsageTab.tsx`）**：将缓存命中率分母从 `max(input, cacheRead)` 修正为真实总提示词 `input + cacheRead + cacheWrite` 并保留 1 位小数（存在未命中或缓存写入时封顶 `99.9%`）；排行卡片按进度条同口径（费用/Token）单调降序排列并将非零最小条宽由 `4%` 调整为 `1.5%`，消除金额更高的项条宽反而更短的倒挂现象。
  - **对齐 Magpie 模型费率表与缓存写入计费（`crates/runner/src/usage_ledger/types.rs`、`index_db.rs`、`collector_*.rs`）**：将账本费率升级为与 Magpie `CostSplit` 一致（支持 `cache_write` 显式 0 费率与 GPT-6 `>272k` 长上下文分档、按去前缀裸模型名匹配避免代理前缀劫持）的 `ModelPrice`/`RateTier`，补齐 `gpt-6.2-astra`/`codex-astra-fast`、`gpt-6.2-sol`/`codex-business-fast`、`gemini-4-neon`/`argon`/`hydrogen`、`kimi-k3.1-pro`、`claude-opus-4-5..5-5`、`deepseek-v4` 等精确费率，并支持读取本机 Magpie `settings.json` 中的 `modelPrices` 与 `tiers` 覆盖；将 `USAGE_INDEX_SCHEMA_VERSION` 递增至 `3` 以自动重算历史冷账本。
  - **高消耗会话展示真实对话标题与工作区清洗（`crates/runner/src/collectors/antigravity/transcript.rs`、`usage_ledger/collector_extra.rs`、`remote_network/insights_commands.rs`、`packages/contracts/src/insights.ts`、`services/api/src/remote-insights-merge.ts`）**：Antigravity CWD 提取优先读取 `conversation_summaries.db`，并将 `Path` 归入父目录键、过滤 `.gemini/antigravity/brain/*` / `.user_uploaded/*` / 媒体与文档文件名，彻底消除把 `WORKSPACE_INDEX.md`、`media_*.png`、`transcript.jsonl` 当作工作区的污染；用量高消耗会话列表解析真实会话标题作为 `label`，并将工作区名拆分为可选 `workspace` 副标题展示。
  - **热力图对比度升级与 16 天 / 16 周（Web 20 周）切换（`apps/android/.../UsageVisualComponents.kt`、`apps/web/.../RunnerInsightsUsageTab.tsx`、`14-runner-insights.css`）**：修正活跃天数统计口径与当前展示窗口一致（不再在 16 周网格上显示全年总活跃天数），引入平方根感知映射的高对比度 5 档翠绿阶梯与图例（深色模式高活跃格采用高对比度深墨绿字色并补齐跨零点日期刷新与空档边框），并支持一键切换"近 16 天"（可点选查看单日详情）与"近 16 周 / 近 20 周"视图。
- **统一 Android 设置页矢量图标风格（Android）**：
  - 重绘 `OrcaRefreshIcon` 为对称双弧线框刷新图标，新增单色线框 `OrcaThemeIcon` 替换设置首页"外观与个性化"的灰绿渐变圆球，并将外观子页主题预览色标改为简洁双色平分圆（`apps/android/.../OrcaIcons.kt`、`SettingsScreen.kt`、`SettingsActionSheets.kt`）。

## [2.8.26] - 2026-12-01

### Fixed
- **彻底修复 Android 后台实时守护通知卡死"正在重新连接 Gateway…"及通知/SSE 链路竞态（Android）**：
  - **消除前台回切覆盖连接态与重复断连（`apps/android/.../notify/AgentMonitorService.kt`、`AgentNotifications.kt`、`NtfyPushListener.kt`）**：修复 `onStartCommand()` 在服务已运行时每次被 `sync()` 唤醒都以硬编码 `connected = false` 重写 `startForeground` 通知、且无条件断开健康 `ntfy` 长连接的缺陷；拆分 `ACTION_SYNC` 与首次前台提升路径，按真实 Gateway 与 `ntfy` 通道状态分别展示连接文案（仅在渲染文案变化时刷新通知，并启用 `setOnlyAlertOnce(true)` 与 `setShowWhen(false)` 消除伪时间戳跳动）；为 `NtfyPushListener` 补齐 `onConnected` 回调并在仅启用 `ntfy` 时停止误报 Gateway 重连。
  - **消除 `GatewayStreamHub` 订阅竞态并校验 SSE 响应类型（`apps/android/.../data/GatewayStreamHub.kt`、`AgentGateway.kt`）**：将连接状态改为带代次的 `MutableStateFlow` 并在 `channelFlow` 内以 `CoroutineStart.UNDISPATCHED` 先挂接订阅再启动长连循环，彻底消除 `Connected(true)` 被 `replay = 0` 的 `SharedFlow` 竞态丢弃或突发帧冲掉的风险；`AgentGateway.streamEvents` 校验 `text/event-stream` 响应头，避免 200 HTML 劫持页误判已连接。
  - **补齐冷启动/登录后守护同步与通知细节（`apps/android/.../AgentHubActivity.kt`、`ui/AgentPlatformApp.kt`、`notify/SessionNotificationMonitor.kt`）**：修复 `Activity.onStart()` 早于 `AppVisibility.onActivityStarted()` 导致回切时 `sync()` 被吞的生命周期先后序问题，在 `onResume()` 与 `AgentPlatformApp` 监听 `AppVisibility.visible` + `ui.signedIn` 自动拉起守护服务；前台 SSE 同步向 `SessionNotificationMonitor` 转发远端事件以即时展示应用内提醒，并忽略 `interrupted`/`cancelled` 轮次的"回复已完成"误报。

## [2.8.25] - 2026-12-01

### Fixed
- **修复运行中 Antigravity 会话在手机/Web 端空白不解析（Runner / Android / Web）**：
  - **Runner 准确标记运行中 Antigravity 候选不可直接接管（`crates/runner/src/remote_host/local_store_scanner.rs`）**：对本地桌面端正在执行的 Antigravity 会话输出 `resumable: false`，引导客户端直接通过只读实时镜像（`mode: "preview"`）拉取并同步 `transcript_full.jsonl` 历史与增量内容，避免触发 `external_session_not_resumable` 拒收后空白。
  - **Android 端修复预览直连、首轮拒收降级与乐观接管遮蔽（`apps/android/.../Models.kt`、`AgentPlatformApp.kt`、`RemoteSessionSync.kt`、`RemoteScreen.kt`）**：`DiscoveryCandidate` 解析 `execution_state`，打开运行中或不可接管候选时直接以 `ConnectMode.PREVIEW` 建连；修复 `evaluateRejectedCommands` 在首轮快照加载前丢弃 `latestCode`/`latestAction` 导致无法自动降级预览的缺陷；修正 `RemoteScreen` 中 `readOnlyFallback` 与乐观 `controlConnected` 的优先级，确保历史会话正常回放并显示只读态。
  - **Web 端补齐通用只读预览入口与自动回放（`apps/web/src/lib/remote-command-helpers.ts`、`RemoteConsole.tsx`、`RemoteSidebar.tsx`、`RemoteSessionTree.tsx`、`useRemoteLaunch.ts`、`useRemoteCommandDispatch.ts`）**：透传 `supportsUniversalPreview`，允许点击运行中/不可接管的 Antigravity/Claude 候选以 `mode: "preview"` 查看历史，并对已挂接但尚无消息的未接管会话自动补发只读历史拉取。
- **过滤 Codex 多代理协作加密载荷与内部控制信封（Runner）**：
  - **历史回放与实时投影双路清洗（`crates/runner/src/conversation/codex.rs`、`parser.rs`、`remote_journal/projection.rs`）**：识别 Codex 多代理 `agent_message` 协作信封（`Message Type:` / `Task name:` / `Sender:` / `Payload:`）与 `encrypted_content` 内容块，彻底丢弃 Fernet 密文（`gAAAAAB...`）与 `{{SECRET_...}}` 占位载荷，并将可读的子代理 `FINAL_ANSWER`/`MESSAGE` 折叠为带清洗后子代理名称（去除 `/root/` 前缀避免被误脱敏为`（本机路径已隐藏）`）的活动卡片；同步清洗 `followup_task` 等工具参数中的密文字段为`（加密协作载荷）`。
- **修复电脑端 Runner 上线后手机/Web 仍显示离线、洞察查询必超时及在线态恢复竞态（Runner / Gateway / Android / Web）**：
  - **Runner 补齐 `InsightsResponse` 高优先级出站投递（`crates/runner/src/remote_network/outbound_lanes.rs`、`network_loop.rs`）**：修复 `drain_prioritized_lanes()` 遗漏 `NetworkSend::InsightsResponse` 导致所有远端用量/能力响应帧被静默丢弃、客户端固定 15s/30s 超时的根因缺陷，并将 `outbound_lanes.rs` 与 `network_loop.rs` 的匹配收紧为穷举匹配，编译期杜绝新帧类型漏传。
  - **Gateway 实时推送按 owner 隔离的 `event: presence` SSE 并加固洞察/FS 代理（`services/api/src/presence.ts`、`remote-routes.ts`、`remote-query-routes.ts`、`remote-stream-helpers.ts`、`remote-insights.ts`、`remote-fs.ts`）**：为 `RunnerPresence` 增加状态变更订阅（覆盖上线、立即离线、优雅离线到期与设备撤销），在 `/v3/remote/stream` 实时下发仅对设备所属 `owner` 可见的 `event: presence` 帧；客户端断连（`client_disconnected`）直接短路免读离线缓存并以 `499` 收敛；`/v3/remote/usage/summary` 改为等待洞察 RPC 完成后重算实时 `online` 状态；`PendingInsightsCommandBroker` 与 `PendingFsCommandBroker` 新增按 `(owner, runner, generation)` 校验的 `rejectForConnection`，防止跨连接畸形帧误中止其他设备的在途请求。
  - **Android 实时在线态唤醒、竞态防护与失败快返（`apps/android/.../AgentPlatformApp.kt`、`AppController.kt`、`AgentGateway.kt`、`GatewayErrors.kt`、`HostDetailScreen.kt`、`UsageOverviewScreen.kt`、`SessionLogic.kt`）**：前台生命周期订阅复用 `GatewayStreamHub`，收到 `presence`/`ready` 立即唤醒列表刷新、收到 `plugins` 刷新插件缓存；`AppController.loadRunnerHello` 通过 `pollGeneration` 防护避免慢返回的旧 `/hello` 覆盖更新后的 `online` 状态，并在电脑由离线恢复上线时立即强制刷新 `/hello`；`AgentGateway` 停止对语义性 `502`/`503`/`504`（如 `runner_offline`、`insights_action_timeout` 等）翻倍重试；`HostDetailScreen` 与 `UsageOverviewScreen` 在电脑离线转在线边沿自动淘汰过期缓存并重拉数据；`SessionLogic` 区分"电脑离线"与"会话待续接"提示文案。
  - **Web 端实时在线态同步与洞察面板恢复（`apps/web/src/components/remote/useRemoteSync.ts`、`RunnerInsightsPanel.tsx`）**：订阅 `event: presence` SSE（仅对非空帧触发刷新避免与重连对账双拉），电脑离线转在线自动清错重拉当前洞察标签，并修正切换设备时 `capResp` 的 `stale`/`cached_at` 跨设备残留显示。

## [2.8.24] - 2026-11-30

### Added
- **手机端与 Web 端补齐 Runner 用量统计、MCP/技能/钩子能力清单与插件智能体总览（Remote Insights v1 全栈）**：
  - **共享契约与 Runner 按需洞察 RPC（`packages/contracts/src/insights.ts`、`crates/runner/src/remote_network/insights_commands.rs`、`network_loop.rs`、`network_events.rs`、`remote_runner.rs`）**：在 WS 握手声明 `"runner_insights"` 能力位，新增有界 `InsightsWorkerPool` 处理 `insights_command`（`usage` / `capabilities`）；远端用量裁剪全量 `recent` 逐条明细并保留完整 KPI、趋势、模型/Agent 排行、热力图与 Top 25 脱敏会话；能力清单在 Runner 出口强制脱敏 MCP `env`/`headers` 密钥值（仅暴露键名）、剥离 URL 凭据/查询参数并清洗敏感命令行参数与本机绝对路径。
  - **Gateway 洞察路由、离线快照缓存与多机汇总（`services/api/src/remote-insights.ts`、`remote-insights-merge.ts`、`remote-store.ts`、`remote-store-validation.ts`、`remote-routes.ts`、`remote-query-routes.ts`）**：新增 `/v3/remote/runners/:runner/usage`、`/v3/remote/runners/:runner/capabilities` 与跨设备聚合端点 `/v3/remote/usage/summary`（限 `owner`/`admin` 访问）；在 `RemoteContentStore` 新增 `remote_runner_insights` 持久化表（撤销设备时同步清理），电脑离线或查询失败时自动降级返回最近一次缓存并附带 `stale`、`stale_reason` 与 `cached_at`。
  - **Android 原生端电脑详情与用量总览（`apps/android/.../data/RemoteInsightsModels.kt`、`RemoteInsightsActions.kt`、`ui/UsageVisualComponents.kt`、`CapabilitiesContent.kt`、`HostDetailScreen.kt`、`UsageOverviewScreen.kt`、`HostsScreen.kt`、`MobileNavigationSheet.kt`、`AgentPlatformApp.kt`）**：侧边抽屉与平板导航栏新增一级 **用量统计** 页（支持多机汇总与单机筛选、各电脑消耗占比、Compose Canvas 趋势图、模型/Agent 排行、16 周活跃热力图、高消耗会话及离线缓存提示）；电脑管理卡片支持点击或点按 **用量与能力** 进入 **单机控制台 (`HostDetailScreen`)**，以三段 Tab 一屏查看该电脑的 **用量统计**、**插件与智能体**（原生引擎就绪态 + 已提升的本机 ACP 插件安装/启停/卸载）与 **MCP / 技能 / 钩子** 能力清单。
  - **Web 端电脑用量与能力洞察（`apps/web/src/lib/remote-insights-client.ts`、`apps/web/src/components/remote/RunnerInsightsPanel.tsx`、`RunnerInsightsUsageTab.tsx`、`RunnerInsightsCapabilitiesTab.tsx`、`14-runner-insights.css`、`RemoteSidebar.tsx`、`RemoteConsole.tsx`）**：侧边栏底部新增 **用量与能力** 入口，按需加载全屏自适应洞察控制台，桌面与移动浏览器均可切多机汇总/单机查看用量图表、20 周热力图、脱敏 MCP/技能/钩子清单与原生智能体/ACP 插件管理。

## [2.8.23] - 2026-11-30

### Fixed
- **用量账本与会话列表 Codex 去重、单价表修复与冷索引自动迁移（Runner）**：
  - **消除 Codex 压缩后双倍记账（`crates/runner/src/usage_ledger/collector_codex.rs`、`crates/runner/src/collectors/codex_rollout.rs`）**：将 `token_usage_record` 的 `thread_token_usage` 与 `event_msg.token_count` 的 `total_token_usage` 计数基线彻底解耦，并按单次调用 `usage` 指纹队列匹配消化紧随其后的 `token_count` 镜像事件，彻底解决会话经过 `compacted` 后累计值漂移导致后续每轮重复记账的问题；同时为 `collector_codex.rs` 的 `.jsonl.zst` 解压补齐 128 MiB 硬上限。
  - **修复 `rates()` 费率误匹配与单价对齐（`crates/runner/src/usage_ledger/types.rs`）**：引入分词边界匹配 `has_model_segment`，修复 `"gemini"` 因包含 `"mini"` 子串被误按廉价档计费（差 10 倍）的缺陷，以及 `deepseek-*-flash` 被通用 `flash` 截胡的缺陷；将 `gpt-6`/`gpt-5`/`codex` 缓存读取单价由旧 50% 修正为新一代 10% 档（`gpt-6.2-astra` 独立 5/30/0.5，`gpt-6`/`gpt-5`/`codex` 1.25/10/0.125，`gemini-4` 2.5/15/0.25）。
  - **模型路由前缀归一化与冷索引自动重建（`crates/runner/src/usage_ledger/types.rs`、`collector_magpie.rs`、`cache.rs`、`index_db.rs`）**：剥离 `cloud/` 与 `models/` 路由前缀避免同一模型在用量排行拆行；将 Magpie 网关日志与本地 rollout 的同 Token 去重时间窗放宽至 15 秒；递增 `usage_index.db` 的 `PRAGMA user_version = 2`，升级启动时自动重建旧冷索引消除历史重复与错价残留。

## [2.8.22] - 2026-11-30

### Fixed
- **全量会话计数对齐、子代理用量汇总与精准 Token 解析（Runner）**：
  - **Codex 归档与 `.jsonl.zst` 完整支持（`crates/runner/src/collectors/codex_rollout.rs`、`codex.rs`、`codex_enrich.rs`、`codex_context.rs`、`conversation/`、`remote_host/multi_request.rs`）**：移除 `state_5.sqlite` 的 `WHERE archived = 0` 过滤并补充扫描 `sessions/` 与 `archived_sessions/` 下的 `.jsonl` / `.jsonl.zst`（支持 128 MiB 上限的 `zstd` 流式解压、UTF-8 安全文件名解析、归档上下文索引兜底与历史会话回放）；读取 `~/.codex/session_index.jsonl` 标题，移除失效的旧版 JSON 缓存回退；区分 `input_tokens`、`cache_write_tokens`、`prompt_tokens`、`completion_tokens`、`cache_read_tokens` 与净消耗 `total_tokens`（`input + cache_write + completion`，不含缓存读取），并将本地 SQLite/磁盘历史线程合并进 `thread/list`；修正单列 `COALESCE`、`token_count` 归零重复计入及 `codex.rs`/`codex_enrich.rs` 归档文件 `mtime` 覆盖历史时间戳的问题。
  - **全引擎子代理用量折叠与 Claude 精准归类（`crates/runner/src/collectors/claude_metadata.rs`、`claude.rs`、`claude_subagent.rs`、`codex_enrich.rs`、`antigravity/mod.rs`、`usage_ledger/collector_claude.rs`）**：将 `claude_desktop` 判定收紧为精确匹配 `entrypoint == "claude-desktop"`（不再误归类 `claude-desktop-3p`）；递归扫描 Cowork 嵌套目录；将 Claude、Codex 与 Antigravity 子代理的 Token、请求数与最近活跃时间统一折叠并入父会话且在展示层默认隐藏子代理条目；保留有效标题或非零用量的会话，隔离原始用户首句标题与脱敏同步元数据。
  - **用量汇总口径对齐与 Gateway `ready` 帧载荷清洗（`crates/runner/src/web_server/dashboard_summary.rs`、`remote_host/session_host.rs`、`remote_network/agent_probe.rs`）**：修正 `dashboard_summary.rs` 将 `share_pct` 分母与 `usage_summary.total_tokens` 统一为净消耗总量（与各模型/Agent 条目及会话列表一致）；在 `session_host.rs` 与 `clamp_ready_payload_limits` 中对 `discovery.candidates` 执行按最近活跃度截断（`<= 1024` 条、`<= 960 KiB`）、剥离 `subagents`、清洗空 `workspace_path`/空 `model`/NUL 字节与 UTF-16 长度裁剪，防止违反 Gateway 契约触发断连。

### Changed
- **本地桌面控制台与云端 Web 端按 Agent 图标分类、去工作区分组与纯时间排序（`crates/runner/resources/`、`apps/web/`）**：
  - **本地控制台（`crates/runner/resources/dashboard.html`、`dashboard/`、`crates/runner/src/web_server/assets.rs`）**：在会话页顶部新增带品牌 SVG 图标与会话计数的 Agent 分类筛选条（全部 / Claude Code / Codex / Antigravity / 有记录的 Claude Desktop 与已装插件），彻底移除工作区折叠分组与子代理展开行及遗留死代码，改为纯按最近活跃时间倒序平铺；每行前置 Agent 品牌图标，次要信息展示精简目录名、净消耗 Token 与缓存命中量（悬停展示输入/缓存写/输出/缓存读明细）；修正筛选按钮 `dataset` 传参防 XSS、过期本地筛选状态自愈、切换标签清空多选与 `role="group"`/`aria-pressed` 语义；统一 "Claude Code" 显示名，并对首屏以下长列表行应用 `content-visibility: auto` + `contain-intrinsic-size`。
  - **云端 Web 端（`apps/web/src/components/remote/`、`apps/web/public/icons/`、`apps/web/src/lib/session-tree.ts`、`apps/web/src/components/RemoteConsole.tsx`）**：引入带 `onError` 降级与首屏即时加载的 `AgentBrandIcon` 组件与官方 SVG/PNG 图标资源；Agent 选择器新增"全部 Agent"视图、固定图标槽位与方向键/Home/End 菜单键盘导航，切回"全部 Agent"时保留当前会话；侧边栏搜索补齐模型名与完整目录路径匹配；侧边栏会话树移除工作区折叠分组改为跨工作区纯时间倒序列表，修复候选行 `<button>` 内非法 `<div>` 嵌套，每行展示 Agent 品牌图标、实时状态角标、精简目录标签、模型胶囊与净消耗 Token（悬停展示输入/缓存写/输出/缓存读明细），并对首屏以下行应用延迟渲染优化。

## [2.8.21] - 2026-11-29

### Fixed
- **全栈 Agent 兼容度与协议对齐（Runner / Projection / Web / Android）**：
  - **ACP 与插件协议对齐（`crates/runner/src/collectors/acp_app_server/`、`plugins/runtime.rs`、`remote_journal/projection.rs`）**：将 `initialize` 协议版本由字符串 `"1.0"` 对齐为 ACP 官方规范整型 `1`（修复 Gemini CLI `>= 0.68` 等标准 ACP Server `-32603` 校验失败）；补齐 `tool_call` / `tool_call_update` 状态机、`type` 保留与 `rawOutput` 透传，并在回合结束自动收敛未闭环工具；统一 `turn/completed` 的 `turn.status` 为字符串（同时在 `projection.rs` 兼容旧对象结构与 `commandExecution.output` 回退）；新增 `session/set_model` / `session/set_mode`、图片内容块透传、`effort` 透传、子进程 8 KiB stderr 脱敏捕获与 `query_plugin_history` 全类型工具回放；将 `protocol.rs` 拆分为 `tool_normalize.rs` + `protocol.rs`。
  - **Claude Code / Claude Desktop 生命周期与防吞字修复（`crates/runner/src/remote_host/`）**：修复 `thinking_delta` 错误标记已流式输出导致正文或工具后多步回复被吞的缺陷；实现 `promote_claude_real_session_id` 在首个真实 session ID 返回时原子迁移子进程、缓存 cwd/model、Desktop 标记、挂起工具与审批请求，彻底消除新建会话第二轮起丢失上下文的问题；完整解析 `user` 消息中的 `tool_result` 并按 Gateway 白名单回传 `commandExecution` / `fileChange` / `toolCall` 完成态与输出；拆出 `claude_tool_normalize.rs` 与 `multi_drain_claude_tests.rs`。
  - **通用 ACP / 插件 / Antigravity 健壮性（`crates/runner/src/remote_host/`）**：通用 ACP `thread/start` 透传 `model`/`permissionMode` 并正确标注 `provider: "acp"`，死进程后支持 `thread/resume`/`turn/start` 自动拉起与 `session/load` 恢复，退出时回收孤立审批请求；各非 Codex 引擎移除误回落到 `codex_request` 的分支并改为明确报错；修正 Antigravity 扫描器 `resumable` 不再将未运行会话盲标为可续接。
  - **Web 与 Android 跨 Agent 分类与模型隔离（`apps/web/`、`apps/android/`）**：Web `session-tree.ts` 与 Android `ModelCatalog.kt` 补齐 `acp_` / `zcode_` / `gemini_` / `grok_` 及官方插件别名识别（避免未水合插件列表时误归类为 `Codex`）；修复 Android `gemini_cli` 模型列表错误回落至 `zcode` 的跨引擎污染；补齐两端 `toolCall` 的 `toolName` 标签回退与状态文案，并为 Web 启动弹窗补齐 `grok_build` / `zcode` / `acp` 图标。

## [2.8.20] - 2026-11-29

### Fixed
- **Gateway 连接稳定性与防误登出（Android / Runner）**：Android `AgentGateway` 过滤 `__Host-` 安全 Cookie 与 `http://` 备选地址的静默降级、为幂等请求增加瞬态 IO / `502`/`503`/`504` 新连接自动重试与备选地址容灾，并将默认连接/SSE 超时提升至 15s/45s；`AppController` 统一 `handleSuspectedAuthExpired` 二次探针（覆盖列表刷新与远程会话 SSE/同步路径），避免单次 `401` 抖动误登出；`GatewayHealth` 限制探针响应体上限为 8 KiB 并标示被跳过的 HTTP 备选路径；Runner `network_loop` 将入站心跳超时提升至 55s、主路径回探间隔调整为 600s，消除 120s 周期性断链。
- **实时流式输出打通（Runner / Nginx / Android）**：重构 Antigravity daemon 轮询管线（`daemon_turn_stream.rs`），按步骤增量推送 `item/reasoning/delta`、`item/agentMessage/delta` 与工具 `item/started`，不再等待步骤完结后整段吐出；Web 容器 Nginx 为 `/v3/remote/stream` 补齐 `text/event-stream` 映射与显式 `gzip off` / `chunked_transfer_encoding on`。
- **品牌 Logo 统一替换**：全面移除 Android 旧版 `OrcaLogo` 鲸鳍图标与 Web 验证/重置密码页旧版三竖条 `.account-brand-mark`，统一替换为 AgentHub 品牌标识。

### Changed
- **设置层级导航与底部弹层重构（Android / Web）**：Android 与 Web 移动端设置页全面改为分层下钻导航（`SettingsRoute` / 移动端索引页与详情页分离）；将“退出登录”“检查网关与连接状态”“刷新插件目录”重构为简洁的直接操作列表项；将网关连接诊断、退出登录确认、卸载插件确认与退出远程托管确认统一改为底部弹层（`ModalBottomSheet` / Web 底部弹层，支持 `Escape` 隔离关闭、焦点管理与探针取消）。

## [2.8.19] - 2026-11-29

### Fixed
- **三端（Web 控制台 / 本地 Runner `:4200` / Android 原生端）视觉、UX 与无障碍全量修复（`apps/web/`, `crates/runner/`, `apps/android/`）**：
  - **Web 远程控制台**：
    - 在 `cds-tokens.css` 与 `tokens.css` 新增 `--cds-on-clay` / `--remote-on-terracotta` / `--on-primary` 语义前景（浅色 `#ffffff` / 深色 `#0b1710`）及缺失的表面/边框 token，统一修复深色模式下 12+ 主按钮与徽章白字配亮薄荷绿（`2.56:1` / `2.03:1`）不可读问题，并移除 `desktop-sidebar.css` 对深色反色的覆写。
    - 修复浅色模式下深色 Markdown 代码块复制按钮悬停隐身（`1.04:1` -> `14.8:1`）及代码选区黑字配黑底；优化宽表格细滚动条、列最小宽度与长路径换行。
    - 彻底清理 `styles/account.css` 与 `account-desktop.css` 残留的旧版洋红/靛蓝/陶土橙配色与 `AccountGate.tsx` 深色不可读内联灰字，调整全局 `:focus-visible` 顺序并补齐表单焦点环。
    - 修复侧边栏模型胶囊 `display: inline-flex` 导致 `text-overflow: ellipsis` 失效硬截断、窄桌面（`701px–1024px`）收起按钮出界裁切及账户栏挤压、浮层下拉与底部状态栏/只读吸顶横幅透底重叠，并将 `codex_app_server` 规范映射为 `Codex`。
    - 重构 `RemoteLaunchModal` 为固定顶/底操作栏 + 可滚动正文区，修复展开"更多选项"裁切底部按钮及 3 Agent 网格孤卡；提升 `.cds-select-menu` 层级至 `1300` 消除与目录浏览器的 `z-index` 冲突并减轻双层暗幕；修复移动侧栏与设置弹窗 `100vh` 裁切。
    - `RemoteTimeline` 新增尾部窗口化分段渲染（默认展示最新 80 组 + 一键加载更早/展开全部）并在加载态隔离过期错误提示，防止超大会话冻结标签页；`RemoteContextCapacity` 在只读态降噪避免误判为绿色加载圈；修复 `PluginSettingsSection` 三条矛盾文案与 `SettingsPage` 副标题漏项，并为 5 处 `<img>` 补充 `onError` 降级。
  - **本地 Runner `:4200` 控制台与解锁页**：
    - 重建层级阶梯（顶栏 `20` < 侧边栏 `30` < 下拉 `40` < 模态框 `.modal` `100` < 提示 `.toast` `120`），修复固定左侧边栏遮挡所有模态弹窗的层级倒挂。
    - 修复深色模式下用量筛选徽章与勾选框硬编码 `#fff` 落在 `#a5b4fc` 上的对比度失效（改用 `var(--accent-fg)`）；压深浅色 `--muted` 至 `#5f5f68`（`6.4:1`），补齐 `.view` 的 `scrollbar-gutter: stable`、舒适控件高度与 `100dvh`，移除重复文件头注释。
    - 重绘 `local_auth.rs` 本地控制台解锁页样式，对齐 AgentHub 森绿明暗双主题与清晰焦点环，消除浏览器默认亮橙描边与暗色下纯黑按钮问题。
  - **Android 原生端**：
    - `RemoteInterventionCards` 多选框对勾改用 `OrcaColors.onBright`（`ForestDark` 对比度由 `1.93:1` 提升至 `9.52:1`）；`Theme.kt` 深色方案 `onError` 改用深色前景 `#1A090B`（全暗色主题 `5.13:1–7.66:1`）；压深 `PaperPalette` 绿/琥珀色与 `MintLightPalette` 琥珀色，全部通过 WCAG AA `>= 4.5:1`。
    - 为全仓 20 处单行 `Text(..., maxLines = 1)` 补齐 `overflow = TextOverflow.Ellipsis`；抬升 `9.sp/10.sp/10.5.sp` 极小字号至 `11.sp`；为 `RemoteToolActivity` 的 `ConversationActivity` `rememberSaveable` 绑定 `activityKey` 防展开态串扰。

## [2.8.18] - 2026-11-29

### Fixed
- **Antigravity 非 Shell 工具调用透传与回合结束自动收敛（`crates/runner/`, `services/api/`）**：
  - `projection.rs` 与 `remote-event-validation.ts` 在 `item/started` 与 `item/completed` 中完整支持 `toolCall` / `mcpToolCall`（含 `name`/`tool`/`server`/`input`/`output`/`status` 有界投影），修复 `view_file`/`list_dir` 等非命令行工具事件被剥离为 `raw: null` 导致前端漏显的问题。
  - `collectors/antigravity/daemon_turn.rs` 扩展工具结果步识别并在回合结束时调用 `flush_pending_tool_calls` 兜底补发未闭合工具的 `item/completed`，杜绝工具卡片卡在 `running`。
- **Android 增量同步去冗余分页与工具完成态一致性（`apps/android/`）**：
  - `RemoteSessionSync.kt` 在 `fetchEventsPage` 返回少于页上限（`< 1000`）时立即终止分页并按页即时刷新 `onEventsUpdated`，消除末尾多余空轮询在弱网下导致的十余秒状态撕裂延迟。
  - `SessionTranscript.kt` 的 `visibleTranscript` 在权威会话态已离开运行中（`!turnActive`）时同步收敛残留 `ToolState.RUNNING` 视图状态，避免顶部「会话活动 · 执行中」与底部空闲发送按钮矛盾。

## [2.8.17] - 2026-11-28

### Fixed
- **全链路实机排查 16 项核心稳定性与交互缺陷修复（`services/api/`, `crates/runner/`, `apps/android/`, `apps/web/`）**：
  - **Gateway 与 Runner 协议投影严格对齐 + 出站毒丸自动隔离**：
    - `services/api/src/remote-event-validation.ts` 放行 `item/reasoning/*`、`item/commandExecution/outputDelta`、`item/fileChange/outputDelta` 增量事件、`item/completed` 的 `fileChange`/`reasoning` 类型及 `history/snapshot` 的 `truncated` 布尔标记与可空字段。
    - Runner `remote_journal/projection.rs` 将单字段文本上限从 `2 MiB` 对齐至 Gateway 的 `512 KiB`、`history/snapshot` 上限对齐至 `3 MiB` / `2000` 条、按字段精确裁剪 `item/started` / `item/completed` 并将数组形态的 `command`/`output` 规范化为字符串，避免触发 `1008 unsafe_provider_event`。
    - Runner `remote_journal/journal.rs` + `network_loop.rs` + `network_events.rs` 新增出站毒丸隔离机制（`quarantine_poison_outbox_frame`）：同一未确认 `seq` 连续触发 2 次 Gateway `Close(1008)` 策略拒绝时，先剥离非关键 `raw` 负载，仍失败则替换为合规占位事件保持 `seq` 严格连续，且永不丢弃 `receipt` 回执，杜绝单条异常事件永久卡死工作站。
  - **Android `LaunchScreen` 引擎切换失效与无障碍修复**：替换 `@Composable` 内局部函数引用（`::dispatchLaunch`、`::attachPicked`、`::clearDraftAndAttachments`）为显式 Lambda 并实时读取当前 `engineWire`，彻底修复界面选中 Antigravity 但实际仍下发 `agent_type: "codex"` 的缺陷；同时为发送按钮与输入框补齐 `contentDescription`。
  - **Android / Web 重复用户消息气泡去重**：双端 `appendUnansweredPrompts` 新增未认领实时 `userMessage` 计数对账，防止回执未到但 SSE 实时用户消息已落地时重复渲染 `pending:*` 气泡；Android `RemotePromptSupport` 修复首帧未 `seeded` 乐观气泡在 `seeded` 后被重复 rebase 滞留 90 秒的问题。
  - **远程目录浏览器盘符根目录支持与错误本地化**：Runner `fs_guard.rs` 拆分 `is_filesystem_root` / `is_forbidden_browse_dir` / `is_forbidden_workspace_dir`，允许只读浏览 `C:/`、`D:/`、`/` 及裸盘符 `D:`（仍严格隐藏系统敏感目录并禁止在根目录 `mkdir`/`select`）；Android `RemoteFolderBrowserSheet` 与 Web `RemoteFolderBrowserModal` 在根目录禁用「使用此目录 / 新建文件夹」并给出明确提示，Android 端通过 `describeFsFailure` 正确本地化 HTTP 400 的 FS 错误码。
  - **Provider 重试错误可见性**：Android `RemoteScreenHelpers`/`TurnFailureCard`/`AgentThinkingSkeleton` 与 Web `RemoteTimeline` 在 `turnFailure.retrying == true` 时实时展示琥珀色「连接重试中」提示，不再永久冻结在通用思考骨架屏。
  - **Android 会话列表新建/运行中会话置顶**：`SessionFeed.kt` 将在线受控的新建会话（`lastActivityAtMs == null`）与正在运行/等待确认的活跃会话归入「今天」并按活跃优先级置顶，不再沉底到「时间未知」。
  - **Antigravity 多轮对话隔离与工具流透传**：`multi_drain_antigravity.rs` 与 `multi_request_antigravity.rs` 为 `antigravity_msg` / `antigravity_reason` 附加 `:{turn_id}` 作用域，Android / Web 同步兼容旧版 Runner 的裸 ID 按轮次隔离；`projection.rs` 完整透传思考与工具增量输出。
  - **本机 Claude Code MSIX/托管安装识别对齐**：`device_name::find_claude_executable()` 复用 `agent_binary::claude_candidates()` 扫描托管与 MSIX 目录（无需拉起子进程），修复 `/api/dashboard` 与路由摘要误报 `claude_code.installed=false` 问题。
  - **Runner 故障转移后自动切回 Tailnet / LAN 主通道**：`network_loop.rs` 在回退至公网 Relay 后每 120 秒后台异步探测主路径 TCP 可达性，确认恢复且无在途数据帧时优雅切换回主通道。
  - **Antigravity 2.0 守护进程 `StartCascade` 协议兼容、默认模型注入与错误步透传**：`collectors/antigravity/daemon.rs` 与 `models.rs` 调用 ConnectRPC `StartCascade` 时显式携带 `"source": "CORTEX_TRAJECTORY_SOURCE_INTERACTIVE_CASCADE"`，且在用户未指定模型（默认）时自动从本机活跃模型目录解析默认枚举注入 `cascadeConfig.plannerConfig.requestedModel`（避免 `plan model not specified` 执行器失败）；`daemon_turn.rs` 捕获并上抛 `CORTEX_STEP_TYPE_ERROR_MESSAGE` 步骤详情，不再静默标记空完成。
  - **Android 瞬态轮询容错防误报设备离线**：`AppController.refresh()` 引入 `consecutiveRefreshFailures` 连续失败阈值（默认 3 次），避免移动端单次网络抖动即将在线 Runner 与所有会话瞬间标灰为「设备离线」并锁死输入框。
  - **已发现项目工作区新建会话授权对齐**：`remote_host/session_host_exec.rs` 在 `ConnectMode::Create` 路径中放行 Runner 通过 `ready.workspaces` 广播的合法不透明 `ws-*` 已发现工作区 ID（继续严格拒绝裸文件系统路径并保留 `is_forbidden_workspace_dir` 系统/根目录拦截），修复手机端与 Web 端目录选择器列出本地项目但点选新建却返回 `workspace_not_authorized` 的契约割裂。
  - **工作区授权即时响应与 Web 启动引擎对齐**：Android `RemoteFsActions.selectRemoteDir` 将新授权目录置顶并改为异步刷新 `hello`，`LaunchScreen` 默认选中最活跃工作区；Web `useRemoteLaunch.ts` 优先依据 Runner 上报的 `available_agents` 展示可启动引擎。

## [2.8.16] - 2026-11-28

### Fixed
- **修复 `v2.8.13` 协议校验回归导致的 WS 反复断连毒丸循环（`packages/contracts/`, `services/api/`, `crates/runner/`）**：
  - `packages/contracts/src/remote-bounds.ts` 的 `validateModelItem()` 放行有界深度（`<=4` 层、`<=32` 键、`<=64` 项、`<=512 KiB` 总预算）的嵌套模型元数据，兼容官方 `codex app-server` `model/list` 返回的 `supportedReasoningEfforts`、`serviceTiers` 与 `availableAccessPrograms`，不再拒绝合法 `ready` 帧返回 `1008 invalid_ready`。
  - Gateway `services/api/src/remote-routes.ts` 为所有 WS 建连、协议错误关闭（`1008`/`1009`/`1013`）、心跳超时（`1001`）与关闭码补充结构化日志，消除静默断连盲区。
  - Runner `remote_journal::commands` 新增未发送尾部 `ready` 原地合并（`enqueue_remote`）与重连按权威 `server_seq` 压缩冗余未确认 `ready`（`compact_unacked_ready_outbox`），严守 `seq == server_seq + 1` 连续水位不变量并杜绝离线积压数十 MiB 快照。
  - Runner `network_loop.rs` + `outbound_lanes.rs` 引入 `InFlightWindow` 在途帧数/字节流控窗口与每 tick 有界读写交替，修复 `Message::Ping` 刷新 `last_inbound_at`、开启 OS 级 TCP Keepalive（20s 空闲 / 5s 探测），并将协议关闭码、当前传输层与最近错误暴露至 `/api/status`。

### Added
- **多通道连接与 Tailnet / LAN 自动回退（`crates/runner/`, `apps/android/`, `docs/TRANSPORT_ARCHITECTURE.md`）**：
  - Runner 新增 `remote_network/endpoints.rs`、全局参数 `--preferred-server`（`AGENTHUB_REMOTE_PREFERRED`）/ `--fallback-server`（`AGENTHUB_REMOTE_FALLBACKS`）及 `binding.json` 的 `preferred_gateways` / `fallback_gateways` 支持，按 `Tailnet / LAN 优先（4s 快速探测） -> 公网 HTTPS Relay 兜底` 自动切换且保持 `remote_identity` 主网关兼容。
  - Android `AppConfig`、`SecureConfigStore`、`SettingsScreen` 与 `GatewayEndpointSelector` 放行私网/Tailnet（`100.64.0.0/10`、`.ts.net`、RFC1918、`.local`）安全地址，新增加密持久化的 `fallbackGatewayBase` 设置项、自动故障转移与 60s 主路径恢复探测。
  - 新增 `docs/TRANSPORT_ARCHITECTURE.md`，系统化记录多通道选路、Tailscale Serve 零公网端口直连与后续原生 Rust P2P（`iroh` QUIC / WebRTC）演进设计。

## [2.8.15] - 2026-11-28

### Fixed
- **Android 14–17 `AgentMonitorService` Cold-Start Foreground Service Race**:
  - Guard `AgentMonitorService.sync()` / `stop()` with an atomic `isStarting` / `isRunning` / `stopRequested` state machine so `Context.stopService()` is never invoked while a `ContextCompat.startForegroundService()` delivery is still pending `Service.startForeground()`, eliminating `ForegroundServiceDidNotStartInTimeException` on Android 17 (`V2405A`).
  - Keep `AgentMonitorService` undisturbed in `AgentHubActivity.onStart()` while saved credentials (`state.config != null`) are completing asynchronous `/v1/auth/me` verification, add `Service.onTimeout(startId, fgsType)` handling for `targetSdk 36`, and restrict background `RestartReceiver` FGS auto-starts to `ACTION_BOOT_COMPLETED` or visible sessions.

## [2.8.14] - 2026-11-28

- **Codex 共享 `app-server` 原生接入与丝滑归还控制（`crates/runner/`, `docs/DEPLOYMENT.md`）**：
  - 新增 `collectors/codex_shared.rs` 与全局参数 `--codex-shared`（`AGENTHUB_CODEX_SHARED=1`）/ `--codex-remote`（`AGENTHUB_CODEX_REMOTE`），支持连接或自动托管本机回环 WebSocket（`ws://127.0.0.1:<port>`，严格拦截非回环地址并以私有权限维护 `~/.agenthub/codex-shared.json`）及 Unix Socket（`codex app-server proxy`），使 Codex CLI 与 AgentHub 可共用同一 `app-server` 双向同步同一原生会话。
  - 优化 `session_control::request_codex_release` 共享模式判定：当连接共享 `app-server` 时，`thread/unsubscribe` 返回 `unsubscribed` / `notSubscribed` 即刻完成控制权归还（保留其他订阅客户端继续在线），独占 `stdio://` 模式维持原有 `notLoaded` 卸载确认语义。
- **Web 静态资源缓存修正（`deploy/nginx/agenthub-web.conf.template`, `scripts/test-web-proxy.sh`）**：移除 `/assets/` 路由 `Cache-Control: public, max-age=31536000, immutable` 上的 `always` 修饰符，确保仅 `200`/`304` 有效产物长期缓存而 `404` 缺失旧哈希块不再被浏览器或边缘缓存一年。

## [2.8.13] - 2026-11-28

- **全栈代码审查安全、并发与跨端契约加固（`crates/runner/`, `packages/contracts/`, `services/api/`, `apps/web/`, `apps/android/`, `deploy/`, `scripts/`, `.github/`）**：
  - **Runner 本机控制面与目录边界加固**：`:4200` 内嵌控制台引入实例级随机令牌（`0600`/SDDL `local-web.token`）与 `/auth/bootstrap` `HttpOnly; SameSite=Strict` 会话 Cookie 鉴权，无头 `remote-run` 默认关闭 `--web` 并禁用端口冲突静默顺延；抽离 `fs_guard` 全路径收口工作区敏感目录拦截（禁枚举/创建 `.ssh`、`.gnupg`、`.aws`、`.kube`、`.agenthub` 等目录及指向禁入目标的软链，动态适配非 C 盘 Windows 系统目录）；修复 `privacy::workspace_display_path_with_home` 跨 `to_lowercase()` UTF-8 字节切片 Panic；增强本地 IPC 瞬态断连恢复与 `Subscribe` 槽位限流；远端插件命令改为有界 `PluginWorkerPool` + `Mutex` 串行化、`claude_gateway` 公网强制 HTTPS、敏感配置统一原子私有权限落盘、`Outbox` 开启增量 `auto_vacuum` 并恢复 workspace 默认 `dead_code` 检查。
  - **Gateway API 与契约纵深防御**：修复 `POST /v1/auth/password-resets` 解构丢失 `this` 导致 `#send` 抛 `TypeError` 的故障及重发冲掉未过期重置链接问题；新增 `remote-member-policy` 与高权限会话持久化追踪，阻断团队 `member` 接管无沙箱会话或放行高危审批；补齐 `ready`（`models`/`discovery`/`plugins`）与 `event.raw` 体积上限、收紧 WS 帧上限至 `4 MiB` 并为 `runnerHelloCache` 增加 `64 MiB` 字节预算；为 `/v1/sync/batches` 与 `/v1/device-auth` 增加未来时间戳拦截并阻止旧包重放刷在线；SQLite 模式共享单一 `DatabaseSync` 连接、真实落盘订阅幂等账本与审计日志并补齐注册期 `max_devices` 校验；补齐 `/v1/stream` 背压重推、离线宽限到期通知、吊销设备会话隐藏、`PendingPluginCommandBroker` 并发上限、反代第 0 跳内网源校验与 Nginx `geo` 上游转发头隔离。
  - **Web / Android 双端体验与同步收敛**：移除 Web `useRemoteComposer` 附件能力启发式猜测以保障图片/二进制附件直传，补齐 Web 端 `RemoteFolderBrowserModal` 远程目录浏览/新建/授权组件，修复新建会话 `resumableFold` 增量缓存未命中及 SSE `: cursor` 游标回退/400 重同步；双端新增异步建连 `navigationEpoch` 守卫、Android `TurnSeed.targetSessionKey` 强绑定、退出托管确认弹窗及乐观气泡 `seeded` 守卫与超时对账；Android `AppController` 挂起函数统一收敛至 `Dispatchers.Main.immediate`，并提取进程级引用计数 `GatewayStreamHub` 复用单条 `/v3/remote/stream` 长连接。
  - **仓库卫生与 CI 门禁完善**：`scripts/check-line-limits.py` 纳入 `.html` 并将 `dashboard.html` 精简至 `<=800` 行；清理 Git 索引残留的历史旧压缩包、散落旧版 Release Notes 与私有测试路径，同步全仓元数据版本并加固自托管 CI `pull_request` 执行边界。

## [2.8.12] - 2026-11-27

- Android 和 Web 隐藏 Codex 助手回复末尾的内部记忆引用，适用于历史记录和流式回复。
- 连续的思考摘要和工具调用合并为可展开的会话活动，展开后按原顺序查看工具明细与摘要。

## [2.8.11] - 2026-11-27

- **全栈自研会话释放与空闲租约回收（`packages/contracts/`, `crates/runner/`, `services/api/`, `apps/web/`, `apps/android/`）**：
- **Android 移动端全栈体验修复、实机目录浏览器与 Kyllene 个性化/通知体系移植（`packages/contracts/`, `services/api/`, `crates/runner/`, `apps/web/`, `apps/android/`）**：
- **Runner 重启后镜像漏同步修复与移动端无缝续接优化（`crates/runner/`, `apps/android/`）**：

## [2.8.10] - 2026-11-26


- **Runner 冷启动秒连优化与服务端零闪烁引导合并（`crates/runner/`, `services/api/`）**：
  - **非阻塞冷启动建链**：`MultiProviderTransport::with_async_codex` 将交互式 `CodexAppServer` 进程启动移至后台线程（收到 Codex 指令时按需等待，事件循环零阻塞）；`remote_runner.rs` 跳过主线程同步 `models()` 与 `discover()` 阻塞，启动后立即入队轻量引导 `ready` 帧并拉起远端 WebSocket 建链，同时并行触发 `CatalogWorker` 后台全量扫描（并允许在无 Codex 环境下继续完成 Claude/Antigravity/插件发现）。
  - **失效内网网关探测缓存**：为 `claude_gateway::is_gateway_url_reachable` 增加 30 秒 TTL 缓存，避免历史失效私网/Tailnet 端口（如已退役的 `8317`）在启动探测期重复消耗 TCP 连接超时。
  - **服务端引导帧零闪烁合并**：`services/api/src/remote-store-ingest.ts` 在接收 `models`/`discovery` 为空的快速引导 `ready` 帧时，立即更新 `host_generation` 并沿用上一次已知的 `models`、`discovery`、`workspaces` 与 `workspace_labels`（同时同步写入内存 `runnerHelloCache`），待后台全量扫描到达后再无缝替换，避免重启瞬间移动端会话与目录列表闪空；新增 Rust 与 API 回归单测。

## [2.8.9] - 2026-11-25

- **Android 移动端全量体验与视觉打磨 + 跨端工作区路径语义化（`crates/runner/`, `packages/contracts/`, `services/api/`, `apps/web/`, `apps/android/`）**：

## [2.8.8] - 2026-11-25

- **全仓二次深度安全与稳定性加固（`packages/contracts/`, `services/api/`, `crates/runner/`, `apps/web/`, `apps/android/`, `deploy/`, `scripts/`, `.github/`）**：

## [2.8.7] - 2026-11-25

- **全仓代码审查 P0/P1/P2 安全、稳定性与跨端契约修复（`packages/contracts/`, `services/api/`, `crates/runner/`, `apps/web/`, `apps/android/`, `deploy/`, `scripts/`, `.github/`）**：

## [2.8.6] - 2026-11-25

- **全仓契约、API 服务与 Runner 模块化彻底解耦（`packages/contracts/`, `services/api/`, `crates/runner/`, `scripts/check-line-limits.py`）**：

## [2.8.5] - 2026-11-24

- **Android 审查修复**：恢复跨电脑的待处理队列并修正抽屉计数。接管回执等待期间可停止已运行的任务。工具事件更新时保留已打开的记录，滚动后恢复工具详情的展开状态。设备管理返回按钮的无障碍文案与实际操作一致，网关地址的校验提示随表单保留。

## [2.8.4] - 2026-11-23

- **Android 真机实测 UI/UX 修复与打磨（`apps/android/`）**：

## [2.8.3] - 2026-11-23

- **Qoder 移动端视觉语言与主题体系升级（`apps/web/`, `apps/android/`, `docs/DESIGN_SYSTEM.md`）**：

## [2.8.2] - 2026-11-23

- **低延迟实时流式远控与桌面会话零抢锁镜像（`crates/runner/`, `apps/web/`, `apps/android/`）**：

## [2.8.1] - 2026-11-22

- **插件生态安全加固与多端协同修复（代码审查 #2～#9）**：

## [2.8.0] - 2026-11-20

- **构建以本机 Runner 为权威源的 ACP 智能体插件生态（`crates/runner/`, `packages/contracts/`, `services/api/`, `apps/web/`, `apps/android/`）**：

## [2.7.17] - 2026-11-20

- 修复 Gateway 运行时依赖 Fastify 和 fast-uri，以及 Web 构建依赖 source-map-js 的高危漏洞。

## [2.7.16] - 2026-11-20

- Gateway 核验 Runner 声明的 Codex 会话控制能力，再派发只读预览、接管或归还指令。未升级的 Runner 可继续通过原有的显式恢复入口工作。

## [2.7.15] - 2026-11-20

- 固定 Web 容器中静态资源的读取权限，避免构建检出使用严格权限时导致 Nginx 健康探针返回 403。

## [2.7.14] - 2026-11-20

- 修正 Codex 历史会话提前占用桌面端写入锁的问题。浏览会话和 Runner 重启仅恢复历史或绑定记录。主动接管或首次发送才申请原生控制权，归还时等待 Codex 确认卸载。接管的会话空闲 45 秒后自动归还，执行或等待审批时保留控制。Web 和 Android 遇到原生写锁冲突时保留草稿。

## [2.7.13] - 2026-11-19

- 将运行期间的模型和会话目录查询移到独立的只读 App Server 工作线程，避免目录刷新阻塞回复片段、轮次完成事件和新命令。目录结果继续更新工作区映射和会话类型缓存，刷新失败时保留上次成功的目录。

## [2.7.12] - 2026-11-19

- 修复 Claude Desktop 和 Claude Code 连续发送消息时，新回复和思考片段追加到前一轮的问题。Runner 按轮次生成流式消息 ID，Web 按轮次还原旧 Runner 和历史记录中的固定 ID，使后续片段继续更新当前回复。

## [2.7.11] - 2026-11-19

- **修复远程控制台首次拉取与二次同步 Agent 数量及分类不一致的竞态问题（`services/api/src/`, `apps/web/src/`）**：

## [2.7.10] - 2026-11-19

- **托盘"配置"页去硬编码并改为客户端真实配置优先发现（`crates/runner/src/claude_gateway/`, `crates/runner/src/tray_menu/`, `crates/runner/src/usage_ledger/`）**：

## [2.7.9] - 2026-11-18

- 

## [2.7.8] - 2026-11-18

- **Google Antigravity (`antigravity`) 与 OpenAI Codex (`codex`) 全栈完整度全面对齐 Claude Desktop (`crates/runner`, `apps/web`, `apps/android`)**：

## [2.7.7] - 2026-11-18

- **移动端双轨全面升级：Mobile Web / PWA 自适应打磨与原生 Android 客户端全量对齐（`apps/web`、`apps/android`、`scripts`）**：

## [2.7.6] - 2026-11-18

- **Web 远程控制台与本机面板全链路交互优化（`apps/web`、`services/api`、`crates/runner`）**：

## [2.7.5] - 2026-11-18

- **全栈代码审查硬化与性能优化（`services/api`、`apps/web`、`crates/runner`、`deploy`、`scripts`）**：

## [2.7.4] - 2026-11-17

- **Antigravity 实时模型发现 (`crates/runner`)**：针对前端仅展示 3 个硬编码占位模型的问题，新增 `collectors/antigravity/models.rs`（`discover_live_antigravity_models`）从本地 daemon。

## [2.7.3] - 2026-11-16

- **Antigravity (`agy`) 实时双向接管与审查硬化 (`crates/runner`, `apps/web`)**：新增 `AntigravityProcessSession` 持久化 `stream-json` 通道、多运行根/Subagent 发现与能力生态扫描。

## [2.7.2] - 2026-11-14

- **隔离 WebView2 UI 子进程与纯 Win32 托盘升级 (`crates/runner`)**：剥离常驻浏览器进程，新增 `agenthub-runner ui` 按需子进程（`tray/webview_host.rs` + Job Object 连根回收。

## [2.7.1] - 2026-11-12

- **Usage Ledger 历史日志内存暴降治理 (`crates/runner`)**：针对 6GB+ 本地 JSONL 历史导致 `224 万` 小字符串分配与全量 `clone` 占满 `566.8 MB` 内存的根因。

## [2.7.0] - 2026-11-11

- **Web 层静态化重构：Next.js 16 迁至 Vite 8 + Nginx 同源反代 (`apps/web`, `deploy/`)**：移除常驻 Node SSR。

## [2.6.23] - 2026-11-11

- **全工作区巨石清零里程碑 (`crates/runner`, `scripts/check-line-limits.py`)**：将 `collectors`（7,352 行）、`remote_host`（4,435 行）、`usage_ledger`（4,300 行）、。

## [2.6.22] - 2026-11-11

- Web 侧栏顶部新增跨设备 `"要你处理"` 队列（`AttentionQueue.tsx` + `attentionEntries`），取 `execution_state` 与 `pending_approvals` 并集并校验 `control_connected`

## [2.6.21] - 2026-11-11

- Web 与 Android 统一将乐观提问确认改为绝对用户行数阈值（`neededUserRows`）与 1s 独立超龄清理循环；Android `AgentGateway.kt` 改为读到首行字节才判 SSE 存活，并拆出 `SessionSignals.kt` 保持单文件行数合规。

## [2.6.20] - 2026-11-10

- 修复 Android 输入法遮挡与双重导航栏留白（`adjustResize` + `ime.union(navigationBars)`），按行数基线保留重复文本提问的乐观气泡与首响应等待提示，收拢双端冗余停止按钮与参数胶囊文案。

## [2.6.19] - 2026-11-10

- Runner 路径脱敏改为局部替换 `[local_path_redacted]` 保留语句上下文；Web 上线即时乐观气泡与紧凑工具抽屉；Android 引入 `IncrementalTranscriptFold` 后台增量折叠消除主线程卡顿。

## [2.6.18] - 2026-11-10

- 修复 Android Material 3 默认亮色（Paper）配色层级并重构 `RemoteScreen` 对话卡片留白与视觉层次。

## [2.6.17] - 2026-11-10

- 修复 Runner 误将 Claude Desktop DPAPI 加密密文当作明文 Bearer 注入导致的远程调用 `401` 认证失败。

## [2.6.16] - 2026-11-09

- 补全 Codex 与 Antigravity 运行时网关成对环境注入，落地服务端插件能力门禁并将 Grok 解耦为可选插件，修复新旧字段兼容导致的重连循环。

## [2.6.15] - 2026-11-09

- Android 持久化记忆网关地址与登录邮箱，修复会话事件解析异常并补齐按需拉取 Runner `hello` 目录。

## [2.6.14] - 2026-11-09

- 修复网页端选择 `claude-*` 模型别名直连裸上游网关时的 `503` 路由失配，自动按上游真实可用模型目录映射。

## [2.6.13] - 2026-11-09

- 隔离 Runner 子进程继承的宿主环境冲突变量，修复网页端下发首轮提示词时的网关 `401` 鉴权污染。

## [2.6.12] - 2026-11-08

- Runner 向平台 `hello.models.agents.claude_code` 完整上报上游网关真实模型清单，解除仅显示少量本地别名的限制。

## [2.6.11] - 2026-11-08

- Runner 直连裸上游网关时保留客户端所选真实模型 ID，不再强制套用本地路由器专用的别名改写。

## [2.6.10] - 2026-11-08

- Android 自适应启动图标背景改为全透明图层以贴合系统桌面视觉，并统一 Prettier 代码格式门禁。

## [2.6.10] Windows Runner 构建记录（2026-11-08）

- 同步构建归档 Windows `agenthub-runner` `v2.6.10` Release 二进制，替换停留在旧版的桌面运行实例。

## [2.6.9] - 2026-11-07

- 统一 Android 启动图标、启动画面与单色主题层至与 Runner 托盘、Web 控制台同源的品牌图形资产。

## [2.6.8] - 2026-11-07

- **根治 `remote.db` 9GB 膨胀 (`services/api`)**：新增 `storableFrame()` 在 `ready` 帧入 `remote_events` 前剥离 440KB 级 `models`/`discovery` 大字段（保留。

## [2.6.7] - 2026-11-07

- `GET /v3/remote/sessions` 瘦身为轻量设备头（单设备响应从 `583 KB` 降至 `1.8 KB`，`-99.7%`），完整目录拆至按需端点 `GET /v3/remote/runners/:runner/hello`

## [2.6.6] - 2026-11-07

- Android 附件增加 8KB UTF-8 多字节字符边界嗅探防 UTF-16/Latin-1 乱码，合并 `ProviderKind` 与 `engineOfSession` 分类器并复用 `OrcaFilterPill`。

## [2.6.5] - 2026-11-07

- Android 修复 `TurnSeed` 跨会话串味为单次消费，补齐 SAF 空输入流与异常文件名报错提示及浅色主题底部导航栏深色图标。

## [2.6.4] - 2026-11-07

- Android 独立识别 `claude_desktop` 与 `gemini_cli` 模型目录，补齐首条指令失败反馈、实时 `detailState` 轮询节律、`readCapped` 流式长度预判与 SAF 句柄关闭。

## [2.6.3] - 2026-11-06

- Android 对齐模型/推理强度/权限选择、SAF 多附件上传、上下文容量环与三套高对比主题（石墨/午夜/纸墨）；将会话详情打开期间的全局列表轮询放宽至 `15~20s` 消除大包抢占导致的请求取消。

## [2.6.2] - 2026-11-06

- 清理 Android `minSdk=26` 下不可达的旧密度位图，合并 `mipmap-anydpi` 并补齐 Android 13 单色主题图标层。

## [2.6.1] - 2026-11-06

- 完成 Android v2.6.0 审查 15 项修复：修复全新安装登录校验死锁、单例缓存 `AgentGateway`、`seedResume` 快照首帧偏移、`EventWindow` 容量封顶、屏幕旋转 `Application` 级保活及密码移出 `savedState`。

## [2.6.0] - 2026-11-05

- **原生 Android 客户端整体重写 (`apps/android/`)**：全面迁移至 `@agent-pulse/contracts/remote` Remote v3 协议。

## [2.5.6] - 2026-11-05

- Runner 支持孤儿网关配置自动回退；Web 侧栏按活跃时间降序排列，引入会话级游标 `sessionCursor()`、`resumePoint` 复合索引与 `foldWithCache()` 尾部增量折叠（4 万事件归约降至毫秒级）。

## [2.5.5] - 2026-11-03

- 修复普通浏览器访问同名标题网页时误关 Runner 本地应用窗口的缺陷（绑定 `APP_WINDOW_PID` 精确匹配）；Windows 托盘监听 `TaskbarCreated`（穿透 UIPI）并增加冷启动挂载重试与退出 `NIM_DELETE` 清理。

## [2.5.4] - 2026-11-02

- 移植 `magpie` 句柄级变更探测与全客户端模型用量解析，将本地与远端链路统一为单节拍扫描加事件推送，升级自绘托盘交互防抖、品牌多色图标、多维用量筛选与 CSV 导出。

## [2.5.3] - 2026-10-20

- 修复多目录同名会话移入回收站时的覆盖冲突，`web_server.rs` 收紧 `Origin == http://{Host}` 同源校验，并为已完成子代理转录增加按长度与修改时间的缓存记忆。

## [2.5.2] - 2026-10-19

- 重建 9 帧高辨识度浅色六边形托盘图标（`16~256px`），将 Windows 托盘右键菜单升级为 `UpdateLayeredWindow` 自绘圆角亮色卡片并支持 `#settings/gateway` 哈希直达。

## [2.5.1] - 2026-10-19

- 内嵌控制台收敛为 `会话 / 智能体 / 用量 / 工作区` 四主视图加统一设置页，上线 `GET /api/usage/ledger` 逐请求去重账本与 53 周热力图，并嵌入 20 枚 `magpie` 厂商图标。

## [2.5.0] - 2026-10-19

- 对标上游 `magpie` 将设置弹窗重构为五分区独立视图 `#view-settings`，新增 Debug 构建磁盘静态资源热重载（`GET /api/dev/wait`）与单调递增视图切换防竞态保护。

## [2.4.99] - 2026-10-19

- 根除 `remote_host.rs` `events_queue` 可重入死锁，新增跨智能体 Skills/MCP/Hooks 联邦资料库（含零依赖 Codex TOML 解析）、上下文容量环与多选问答卡片。

## [2.4.98] - 2026-10-19

- 新增网关会话亲和卡片与 4 语言接入代码切换器、顶栏设置齿轮（`Ctrl+,`）、High-DPI Win32 托盘加载以及移动端可展开工具/思考手风琴卡片。

## [2.4.97] - 2026-10-19

- 修复 ZCode 子查询漏计与子代理汇总并将 9.8 万行聚合提速至 `0.39s`，补齐 Codex 缓存指标、5 行骨架屏与 Android `Orca` 视觉令牌统一。

## [2.4.96] - 2026-10-19

- 新增跨 Claude/Codex/ACP 的 `<=64 KiB` 路径脱敏审批 Diff 预览，落地通用 JSON-RPC 2.0 `acp_app_server.rs` 适配器与 `ChildJob` 进程树隔离。

## [2.4.95] - 2026-10-19

- 内嵌 Web 控制台引入 Shimmer 骨架屏、3 次轮询/15s 空状态宽限期与 12s 摘要缓存；Claude 转录改为全文件扫描并计入 `cache_read_input_tokens`，本地模式启动超时缩至 3s；Android 抽离 `OrcaComponents.kt`。

## [2.4.94] - 2026-10-18

- Android 引入对标 `stablyai/orca` 的多设备控制舱与虚拟终端按键行（`Esc`/`Tab`/`Ctrl-C`/方向键）；内嵌控制台补齐 `request_count`/`calls` 统计。

## [2.4.93] - 2026-10-18

- 完成开源工程治理、仓库社区标准文件、大模型检索索引（`llms.txt` / `llms-full.txt`）与宣发文档体系建设，全工作区自动化测试通过。

## [2.4.92] - 2026-10-18

- 将 `crates/runner/resources/dashboard.html` 内联的 1700 行脚本拆分为独立 `app.js` 并纳入语法检查，统一模型费率计算表消除三处重复计费逻辑。

## [2.4.91] - 2026-10-18

- 对标 magpie 桌面极简规范，移除内嵌控制台顶栏冗余应用图标、装饰性 Emoji 与外层大白框容器，统一页面呼吸感与留白。

## [2.4.90] - 2026-10-18

- 修复内嵌控制台 `#sideToggle` 侧边栏开关被外层容器遮挡失效的问题，合并双层顶栏并移除右上角重复关闭按钮。

## [2.4.89] - 2026-10-18

- 为内嵌控制台引入 View Transitions 页面切换、分组折叠缓动、弹窗进出场过渡、数字插值滚动与悬停微交互，同时支持 `prefers-reduced-motion` 降级。

## [2.4.88] - 2026-10-17

- 移除 Edge App 模式下的异色系统标题栏割裂感，统一内嵌控制台顶栏与主画布背景色，对齐 magpie 原生窗口视觉一体性。

## [2.4.87] - 2026-10-17

- 删除内嵌控制台顶栏与侧栏冗余分组小标题（工作台/洞察/系统），统一顶栏与内容区底色。

## [2.4.86] - 2026-10-17

- 内嵌控制台默认窗口尺寸收敛至 820×600（最小 640×460），修复侧边栏展开后切换按钮消失与图标方向错误，精简顶栏元素并放大字号。

## [2.4.85] - 2026-10-17

- 内嵌控制台默认窗口尺寸由 1240×820 收敛至 980×720（最小 720×520），并确保窗口首次启动时在屏幕正中央居中呈现。

## [2.4.84] - 2026-10-17

- 修复内嵌控制台侧边栏拖拽宽度（`--side-w-override`）与响应式断点冲突导致的分界线错位问题，实现主内容区自适应伸缩。

## [2.4.83] - 2026-10-17

- 修复内嵌控制台 `#sideToggle` 窄屏切换失效，优化顶栏排版、全局字号、卡片圆角与窗口默认尺寸调节。

## [2.4.82] - 2026-10-17

- 修复 `crates/runner/src/remote_host.rs` `discover()` 扫描超时或瞬态空结果覆盖既有非空会话缓存导致偶发显示 0 条历史会话的缺陷，并精修控制台界面排版。

## [2.4.81] - 2026-10-17

- 内部过渡版本号，扫描侧空洞修复直接并入 v2.4.82 发布。

## [2.4.80] - 2026-10-17

- `apps/web` 对齐 `agenthub-runner` 最新模型目录探测、多 Provider 分页与 Token 用量聚合契约，优化新建会话模型名称展示。

## [2.4.79] - 2026-10-17

- 修复 `crates/runner/src/remote_host.rs` `thread/list` 跨 Provider 分页边界截断与重复问题，确保多智能体会话合流排序与游标分页稳定。

## [2.4.78] - 2026-10-16

- 根治桌面工作目录残留 `agenthub.db` 与启动控制台黑框闪烁；将本机控制台重构为对标 magpie 的独立桌面窗口体验，统一顶栏底色与居中尺寸。

## [2.4.77] - 2026-10-15

- 对标 `yetone/magpie` 重构 `crates/runner/src/collectors/workspace.rs` 全局工作区深度发现、路径还原与模型真实用量聚合引擎。

## [2.4.76] - 2026-10-14

- 移除多租户商业化遗留组件（Telegram OAuth / 设备码流 / 团队账单），在 `services/api/src/sqlite-account-store.ts` 实现单机 SQLite 账户与会话持久化闭环。

## [2.4.73] - 2026-10-12

- 收敛本地开发辅助资产与 `.gitignore` 规则，解除本地索引与私有网络配置追踪，确保远端开源仓库零本地环境残留。

## [2.4.72] - 2026-10-10

- 跑通 Gateway + Web + Runner + Codex 真实自部署全链路（注册、绑定码、Ed25519 绑定、同源反代 `connect`/`create`/`send_input`/`interrupt`），修复联调发现的边界问题。

## [2.4.71] - 2026-10-10

- 重构 `apps/web/src/components/remote.css` 运行中工具卡片 Shimmer 与滚动容器，全面迁移至 `transform`/`opacity` GPU 合成层以保障 60 FPS 渲染。

## [2.4.70] - 2026-10-10

- 增强 `apps/web/src/server/gateway-proxy.ts` `isLoopbackOrContainerHost` 判定以放行 Docker Compose 容器内网反代，补齐 `deploy/` 容器化编排与健康检查。

## [2.4.69] - 2026-10-10

- 战略重心收敛至 Runner + Gateway + Web 自部署核心链路，移除重型 `apps/desktop`（Tauri）客户端并由 Runner 内嵌轻量控制台与 Web 端承接。

## [2.4.68] - 2026-10-08

- 根目录 `package.json`、`package-lock.json` 与部署编排配置统一由 `agent-pulse` 规范命名为 `agenthub`。

## [2.4.68] - 2026-10-07

- 新增 `ClaudeProcessSession` 将 Claude Code 驱动方式由单次 `--resume` 拉起升级为本地常驻 stdin/stdout 流式双向进程控制。

## [2.4.67] - 2026-10-06

- 清理 Web 端废弃的 17 个旧版监控工作台组件与冗余动画库依赖（`gsap`），收敛未引用导出并完成全端按钮交互审查。

## [2.4.66] - 2026-10-05

- 实现对话轮次中间思考与工具执行过程统一折叠收敛（Turn Process Grouping），突出展示每轮最终回复结论。

## [2.4.65] - 2026-10-05

- 实现连续工具调用分组折叠与分段展开（默认展示首屏 6 条，支持增量展开与一键回缩），防止海量工具调用撑爆会话视图。

## [2.4.64] - 2026-10-04

- 在 Rust 转录解析层过滤 `isApiErrorMessage` 与 `<synthetic>` 合成 429 报错气泡，修复连续用户重试输入被吞缺陷并优化系统错误警示条样式。

## [2.4.63] - 2026-10-04

- 补全 Claude Code 深度思考与上下文压缩流式状态遥测，实现发送期间输入框全生命周期锁定与回合碰撞/网络异常时的乐观消息自动回滚。

## [2.4.62] - 2026-10-04

- 实现同工作区会话状态吸收合并与 `realSessionId` 动态更新，修复侧边栏幽灵执行中会话分身及上游 429 配额耗尽导致的回合死锁。

## [2.4.61] - 2026-10-04

- 规范化 `NativeSessionHost` 会话内部前缀（`claude_` / `antigravity_` / `grok_` / `sess_`），根治宿主内存状态与磁盘观测前缀失配导致的同名会话分身。

## [2.4.60] - 2026-10-04

- 打通 CC Switch 活跃数据库路由与上游 `/v1/models` 实时模型探测，消除静态模型缓存阻断并在下拉展开或窗口切回时自动刷新。

## [2.4.59] - 2026-10-04

- 实现会话首条指令自适应智能命名、前缀规范化交叉索引、无转储残留僵尸会话淘汰与 LocalStorage 孤儿缓存自动清洗。

## [2.4.58] - 2026-10-02

- 修复已有会话续聊模型参数丢失与第三方网关 429 递归重试风暴，支持流式重试与配额耗尽状态在 UI 透明反馈。

## [2.4.57] - 2026-10-01

- 修复新建会话异步拉起瞬态路由假死、成功回合静默退出误报失败与多 Provider 绑定识别偏差，整合官方真实模型动态目录。

## [2.4.56] - 2026-10-01

- 新建会话跳过磁盘探测实现零延迟启动；补齐 ACP 工具特化渲染（提问交互、Web 搜索/抓取卡片、超长输出折叠）与通透白底品牌图标重绘。

## [2.4.55] - 2026-10-01

- 修复新建 Claude 会话误带未初始化随机 UUID 执行 `--resume` 导致的报错，支持无效参数自愈回退与侧边栏精简。

## [2.4.54] - 2026-09-29

- 新增 `WindowControls.tsx` 优化无边框窗口拖拽与标题栏控件，打通 Codex 动态模型发现并重构 Remote 工作区管理。

## [2.4.53] - 2026-09-29

- 移动端 UI 全面去 Demo 化并迁移至暖中性色视觉体系，完成多底色对比度排查与无障碍触控修复。

## [2.4.52] - 2026-09-28

- 对标 Claude Desktop 重构顶栏工具条（应用主菜单 `≡`、侧边栏折叠 `◫`、前进/后退导航）并升级进行中会话实时状态反馈。

## [2.4.51] - 2026-09-28

- 优化 `services/api/src/remote-store.ts` `commandHistory` 按会话列走复合索引查询，消除长时运行后的全表扫描放大点。

## [2.4.50] - 2026-09-28

- 过滤 `~/.claude/projects/**/*.jsonl` 中无实质消息的空会话文件，完成投产前性能优化与真实会话恢复边界修复。

## [2.4.49] - 2026-09-28

- 修正 `turn_state` 与 `execution_state` 对字符串与 JSON 状态对象的双格式解析，根治误报回合正在运行导致无法继续输入的问题。

## [2.4.48] - 2026-09-28

- 新增 `crates/runner/src/claude_gateway.rs` 自动探测 CC Switch / Claude-3p 本地网关配置与路由模型映射，支持开启路由时无缝接管会话。

## [2.4.47] - 2026-09-27

- 新增 `classifyTool` 多维工具分类（`terminal`/`file_edit`/`file_read`/`interactive`）、差异比对展示、交互式提问卡片与富上下文审批卡片。

## [2.4.46] - 2026-09-27

- 重构 `discover_claude_binary()` 为候选收集、版本探测与择优回退机制，避免使用旧版 CLI 恢复新版创建的会话。

## [2.4.45] - 2026-09-26

- 重写 `ContextCapacityPopover` 仅展示 Provider 实测上报的分类 Token 计数，新增思考强度控制与认证失败错误归类。

## [2.4.44] - 2026-09-26

- 移除 `sessionDisplayTitle` 将缺失标题回退为工作区目录名的冗余逻辑（统一回退为短 ID），并支持会话自定义重命名。

## [2.4.43] - 2026-09-26

- 修正远程连接状态指示灯逻辑：当 `snapshot.realtime_connected` 为真时正常亮绿灯（`online`），仅在降级轮询或断连时提示警告。

## [2.4.42] - 2026-09-26

- 侧边栏工作区目录优先按所含有效会话数降序排列（`b.totalCount - a.totalCount`），同数量按字母序平局决胜。

## [2.4.41] - 2026-09-26

- 自动过滤集成测试通过 `os.tmpdir()` 产生的临时工作区（`agenthub-native-*`、`agenthub-remote-*`），防止测试目录污染侧边栏。

## [2.4.40] - 2026-09-26

- 侧边栏工作区目录默认保持折叠（`collapsed`）并记忆展开状态（搜索时自动展开命中项），修复启动加载光圈样式缺陷。

## [2.4.39] - 2026-09-26

- 默认主题统一对齐为清爽亮色模式（`[data-theme="light"]`），修复读取中与会话空状态在浅色背景下的对比度问题。

## [2.4.38] - 2026-09-26

- 树状侧边栏引入会话级（默认前 8 条，单次增量 +16 条）与工作区级渐进分页加载，避免海量历史会话一次性渲染卡顿。

## [2.4.37] - 2026-09-26

- 清理测试遗留伪造设备名并将本机历史碎片设备 ID 统一归集至唯一本机节点，静默隐藏无会话空设备。

## [2.4.36] - 2026-09-26

- 侧边栏重构为设备 -> Agent -> 工作区 -> 会话 4 级文件夹层级树，支持各层级折叠记忆与设备在线状态指示。

## [2.4.35] - 2026-09-25

- 抽离纯函数 `session-tree.ts`（含 12 项单测）构建四层会话树与顶部面包屑导航，支持按发现元数据判定 Provider 与工作区分组。

## [2.4.34] - 2026-09-25

- Web 端在 Host 换代（`host_generation` 变更）后自动按新代次重连已选会话并触发有界历史回放。

## [2.4.33] - 2026-09-25

- Daemon 为缺少原生历史回放的 Provider 生成有界会话快照并沿远程事件链路下发，修复受控会话恢复后网页空白问题。

## [2.4.32] - 2026-09-25

- 加宽 Web 远程会话阅读区与输入框，输入框新增实测上下文容量入口，连续工具事件按组折叠展示并强化本机路径脱敏提示。

## [2.4.31] - 2026-09-25

- Web 登录页与远程续聊界面视觉对齐，侧栏采用设备/工作区/会话层级；修复账户测试固定过期日期断言失败问题。

## [2.4.30] - 2026-09-25

- 完成 Web Console 响应式抽屉与 Android Jetpack Compose 原生对话界面双端移动端 UI 重构与全端版本同步。

## [2.4.19] - 2026-09-19

- 修复 `load_session_conversation` 传入前缀化会话 ID（如 `claude_<uuid>`）未剥离前缀导致 Claude Code 历史会话解析为空的缺陷。

## [2.4.18] - 2026-09-19

- 将 Google Antigravity 与 xAI Grok Build 接入后端统一 Remote 控制流，支持真实全双工远程接管与流式事件同步。

## [2.4.17] - 2026-09-18

- 设置面板新增插件商城（Plugin Marketplace），将实验性 Agent 驱动收敛至插件中心按需启用。

## [2.4.16] - 2026-09-18

- 修复 ZCode app-server 无头模式启动时内存模型目录为空导致自定义模型历史会话恢复报错本机会话不可用的缺陷。

## [2.4.15] - 2026-09-17

- 完成三套主题语义化配色重构（37 个语义令牌 × 3 主题），消除侧边栏徽章、表格与代码块二重边框对比度问题。

## [2.4.1] - 2026-09-15

- 新增 `ZCodeAppServer`（`crates/runner/src/collectors.rs`）直驱 `zcode.cjs app-server`，实现 ZCode 全双工远程控制与流式输出。

## [2.3.6] - 2026-09-14

- Web 端根路径 `/` 移除旧版 `LegacyPanelPage` 监控大屏，默认直出 Remote Console 并接入 Runner 在线指示灯与设备绑定入口。

## [2.3.5] - 2026-09-12

- Web/Android 对齐 Remote 创建状态机（HTTP 202 `queued` 显示为等待绑定，待真实 binding 或 receipt 终态后再收敛），统一将 `ws-*` 作为不透明工作区 ID 展示。

## [2.3.4] - 2026-09-10

- 对齐 Web/Android v3 Remote 创建、恢复、续聊、审批与中断契约文档，明确 `queued -> accepted -> session-bound` 状态流转与 `ws-*` 隐私边界。

## [2.2.0] - 2026-09-02

- 新增 `list_agent_models` 从本机 Agent 实测会话聚合可用模型列表（去硬编码），并在会话 Composer 支持模型、权限与上下文附件配置。

## [2.1.0] - 2026-09-01

- 支持多 Agent 模型动态切换与记忆持久化，新增暗色 `SelectDropdown` 组件与会话右键快捷菜单。

## [2.0.8] - 2026-09-01

- 发布 AgentHub 2.0.8 Windows x64 安装包（MSI 与 NSIS Setup）。

## [2.0.7] - 2026-09-01

- 发布 AgentHub 2.0.7 Windows x64 安装包（MSI 与 NSIS Setup）。

## [2.0.6] - 2026-09-01

- 重构双栏低噪音工作台 UI，引入暖纸色主舞台、深色导航与 Provider 信号色体系，并发布 2.0.6 Windows x64 安装包。

## [2.0.5] - 2026-09-01

- 侧边栏按 Provider 供应商分组组织会话，支持快捷搜索、前后导航与工作台模式切换。

## [2.0.4] - 2026-09-01

- 登录界面新增重新打开授权网页与取消重登控制面板，解决误关浏览器授权页后客户端阻塞问题。

## [2.0.3] - 2026-09-01

- Windows 端改用原生 `ShellExecuteW` API（`shell32.dll`）直调默认浏览器，消除 `cmd`/`powershell` 子进程黑框闪烁。

## [2.0.2] - 2026-09-01

- 修复 Windows 下 `cmd /c start` 调起浏览器时 `&` 字符截断 OAuth URL 查询参数的缺陷。

## [2.0.1] - 2026-09-01

- 桌面端 Rust 实现 RFC 8252 §7.3 本地临时回环端口（`http://127.0.0.1:<port>/callback`）PKCE 静默登录，修复 `TgOAuthClient` 空环境变量回退。

## [2.0.0] - 2026-09-01

- 落地 AgentHub v2.0 统一多 Agent 远程控制平面全栈基线，在 `packages/contracts` 实现 v2 Frame Envelope（`seq`/`ack_seq`/`hub_session_id`/`cmd_id`/`is_replay`）与端到端同步链路。
