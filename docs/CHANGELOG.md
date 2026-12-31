# Changelog

## [Unreleased]

- 加固 Remote v3 团队 `member` 权限边界，阻止无沙箱插件会话启动、接管与主机插件目录泄露：在 `services/api/src/remote-member-policy.ts` 定义原生受沙箱 Agent 白名单（`codex`/`claude_code`/`claude_desktop`/`antigravity`），`isExplicitlyPrivilegedCommand` 将任何白名单外非空 `connect.agent_type`（含已安装插件与原始 `acp`）视为特权会话，自动在 `enforceMemberCommandPolicy` 拒绝 `member` 启动（返回 `workspace_permission_denied`）并在 `recordPrivilegedCommandInSqlite` 登记所有者启动的插件会话；新增 `isPluginBackedSessionInSqlite` 并接入 `isPrivilegedSessionInSqlite` 与 `RemoteStoreQueryCache.isPrivilegedSession`，按 `acp_` 前缀、Runner 插件 `sessionPrefix`/`sessionPrefixes` 与 `discovery.candidates` 非原生 `provider` 元数据识别存量或发现的插件会话，禁止 `member` 对其执行 `resume`/`take_control`/`attach`/`send_prompt`/`answer_question`/`interrupt`/`release_control`/`detach_session`（保留未指定非原生 `agent_type` 时的只读 `preview` 边界）；将 `GET /v3/remote/plugins`（`services/api/src/remote-plugins.ts`）改为调用 `resolveActor` 并对 `member` 返回 `403 plugin_permission_denied` 以避免泄露主机 `binaryPath`/`registry_url`/`sourceUrl` 等路径，保留 `owner`/`admin` 完整能力，同步更新 `docs/SYNC_PROTOCOL.md` 并补齐单测（`services/api/test/remote-connect-initial-prompt.test.ts`, `services/api/test/plugins.test.ts`）。

- Runner 允许在本机 CLI 和控制台 API 查看、设置或清空插件工作区白名单，拒绝相对路径和无效目录。清空白名单会解除目录限制。

- 优化 Android 电脑列表（`HostsScreen`）的设备撤销确认与配对码生命周期：将 `HostCard` 撤销操作改为错误语义色并移除内联二次点击，点击后弹出 `OrcaDestructiveConfirmSheet` 展示目标电脑名称及"保留历史会话、可随时重新配对"说明；新增 `HostPairingLifecycle.kt` 解析 `DeviceBinding.expiresAt` 驱动配对码实时倒计时（缺失或无法解析时回退 10 分钟静态文案），倒计时归零后标记过期、禁用复制、停止轮询并提供"重新生成"入口；补充显式"关闭"操作，重新生成时立即重置已复制状态，配对码有效期内每 2 秒调用 `AppController.refresh()` 轮询新接入非撤销电脑，检测到新电脑后自动关闭配对卡片并展示带主机名的配对成功提示，同时补齐 `HostPairingLifecycleTest` 单元测试。
- 为 Android 插件管理补齐与 Web A6 对齐的 SemVer 客户端版本兼容性门禁：`Models.kt` 与 `SessionWireFastParser.kt` 解析 `HostHello.runnerVersion`（`"runner_version"`，并在 `mergeHostHello` 缺失或空白时保留缓存值）与 `AgentPlugin.minRunnerVersion`（`"minRunnerVersion"` / `"min_runner_version"`）；新增 `PluginCompatibility.kt`（`parseSemVer`、`compareSemVer`、`evaluatePluginCompatibility`）区分 `COMPATIBLE`、`INCOMPATIBLE`（返回含双版本号的中文升级提示）与 `UNKNOWN`（缺省或无法解析时保持非阻塞，由 Runner 服务端校验兜底）；`PluginHostGate.kt` 将 `runnerVersion` 透传至 `PluginHostGateState` 并在 `evaluatePluginRowGate` 禁用不兼容插件安装（已安装插件仍允许启停与卸载，切换电脑时自动重算）；`PluginManagementContent.kt` 将不可安装按钮文案标为 "版本不兼容" 并内联展示升级提示，`SettingsPlugins.kt` 在 `requestInstall` 前置拦截不兼容安装以阻止弹出 `InstallPluginConfirmSheet`，并补齐 JVM 单元测试（`apps/android/app/src/main/java/com/agentplatform/mobile/{data/Models,data/SessionWireFastParser,ui/PluginCompatibility,ui/PluginHostGate,ui/PluginManagementContent,ui/SettingsPlugins}.kt`, `apps/android/app/src/test/java/com/agentplatform/mobile/ui/{PluginCompatibilityTest,PluginHostGateTest,SettingsPluginsTest}.kt`）。
- 修复 `RemoteStoreQueryCache.onFrameCommitted` 在事件保留窗口裁剪（`prunedThrough`）时未驱逐陈旧 `sessionCursors` 与 `runnerNullCursors` 缓存项的问题：在写入新帧游标后，若 `prunedThrough !== undefined`，删除同 `(owner, runner)` 下缓存游标 `<= prunedThrough` 的 `runnerNullCursors` 与 `sessionCursors` 条目（保留新帧游标及其他 `(owner, runner)` 缓存），使 `getSessionCursor` 回源 SQLite 返回真实游标并恢复 `GET /v3/remote/sessions/:runner/:hub?include_events=1` 的单次往返契约，同步在 `services/api/test/remote-session-include-events.test.ts` 补齐双会话裁剪与 `hub IS NULL` 帧裁剪回归测试。
- 修复未种子化乐观提示在运行中首次 `history/snapshot` 到达时未能结算导致重复渲染用户消息与回合结束后卡住 90 秒工作态的问题：`packages/remote-core/src/remote-client-core.ts` 的 `hasCommandObservedPrompt` 在 `createdUnseeded && seeded && receipt.status === "accepted"` 下区分空闲与运行态——空闲态（`sessionIdle === true`）保持全量扫描 `userRows >= neededUserRows`，运行态（`sessionIdle !== true`）仅匹配位于最后一条 `assistant` 条目之后的未回复尾部用户行（含后接 `tool` 条目场景），从而保留重复短文本（如 `"继续"`）已被历史回复时的防误吞保护且不改变未落盘提示的 `neededUserRows` 重算与 `createdUnseeded` 清理流程，并在 `packages/remote-core/test/fold-edge-cases.test.ts` 与 `apps/web/test/remote-command-helpers.test.ts` 补齐运行中尾部结算、多条未种子化重算与重复短文本保护回归单测。
- CLI `agenthub plugin install` 默认停用首次安装的插件并新增 `--enable` 显式启用开关：`crates/runner/src/runner_cli/args.rs` 为 `PluginCommand::Install` 新增 `enable`（默认 `false`），`crates/runner/src/runner_cli/admin.rs` 改由 `install_plugin_with_option(..., enable.then_some(true))` 执行安装以在未传 `--enable` 重装时保留既有启用/停用状态，stdout 保持纯 JSON 输出不变，插件处于停用态时向 stderr 输出无沙箱宿主子进程运行提示与 `agenthub plugin enable <id>` 启用指引，并补齐 CLI 参数解析与安装状态保留单元测试。
- Runner 全量发现共享只读 Codex 标题、历史计数、rollout 路径和增强索引，压缩缓存本地线程页，按行转移会话与子代理数据，目录空闲后释放派生表。远端结构变更检测只借用参与比较的字段。候选数上限、排序、工作区校验与本地/远端路径隔离不变。
- 修复 Web 会话内查找栏（`RemoteFindInChatBar`）的焦点恢复、状态播报与高亮对比度问题：`useFindInSessionBar` 在关闭转打开时记录 `document.activeElement`（重复按 `Ctrl+F` 不覆写），关闭且焦点仍在查找栏内时优先恢复原焦点或回退至当前会话视图中的可聚焦控件，切换会话时清空记录且不跨会话抢焦；视觉计数 `.remote-find-counter` 改为 `aria-hidden="true"` 并移除 `role="status"`，新增 `formatFindInChatAnnouncement` 经 `StatusAnnouncer` 对输入防抖播报（280ms，以查询词、匹配总数与当前索引作为防抖身份，确保同查询结果数变化与导航后结果数更新均会重新播报，并在上一处/下一处导航时即时播报且仅抑制该次已播报结果）；在 `tokens.css` 与 `19-find-in-chat.css` 中将半透明高亮替换为亮/暗双主题不透明语义令牌（对比度均 >= 8.83:1）并补充 `@media (forced-colors: active)` 的 `Mark`/`MarkText` 规则，同步补齐对比度、状态播报与焦点管理回归单测。
- 修复 Web 远端控制台五个菜单的键盘 Tab 退出与内联操作后焦点丢失问题：在 `MenuPopover` 新增上下文（暴露 `closeMenu` 与 `closeAndRestoreFocus`）与共享按钮原语 `MenuPopoverItem`（强制 `type="button"` 与 `tabIndex={-1}`，支持 `restore`/`transfer`/`none` 三种关闭焦点策略并保留 render-prop 兼容），在 `useMenuKeyboard` 新增 `normalizeMenuItemsTabIndex` 防御性归一化，迁移 `RemoteHeaderMenu`、`RemoteSubagentSwitcher`、`RemoteSidebarSelectors`、`RemoteAttachMenu`、`RemoteComposer` 及 `RemoteConsole` 的设备/Agent 选择回调，并补齐无障碍与焦点恢复回归测试。
- Runner 批量查询插件元数据时，过期快照仍立即返回，后台按同一批次的最多四路顺序刷新。六个插件同时过期时不再启动六个探测进程，同一插件的并发请求仍共用一次探测。

- 优化 Runner 插件元数据刷新与本地存储扫描缓存：在 `crates/runner/src/plugins/runtime.rs` 为 `MetadataCacheState` 新增按 `(plugin_id, version, install_dir, epoch)` 隔离的单飞（single-flight）去重、30 秒缓存 TTL（含过期快照 stale-while-revalidate 后台单次刷新）及上限 4 并发的有界并行批量刷新辅助函数 `query_plugins_metadata_batch`，并接入 `PluginManager::{discover_all_sessions,collect_all_models,build_plugins_view}` 保持输出顺序确定性与代次失效防护；在 `crates/runner/src/remote_host/local_store_scanner.rs` 将 `LocalStoreCache.plugins_slice` 升级为含 `plugin_state_gen`、`scanned_at`、`has_running`、`digest`、`structural_digest` 与 `zst` 的 `PluginSlice`，在 `force_all` 为假、`state_generation()` 未变且位于活跃/空闲窗口内时直接复用插件切片并在变更或强制刷新时立即重扫，同步补齐并发单飞、stale-while-revalidate、并行发现与切片复用单元测试。
- Web 代理模板检查发现运行时变量被替换或占位符未展开时立即失败，避免后一项检查通过掩盖前一项失败。
- 修复 Web 容器 Nginx 模板环境变量过滤失效问题：将 `deploy/web.Dockerfile`、`.github/workflows/ci.yml`（Validate Web Proxy Config）、`scripts/test-web-proxy.sh` 与 `docs/PITFALLS.md` 中的 `ENVSUBST_FILTER` 更正为官方 `nginx:1.29-alpine` 入口脚本识别的 `NGINX_ENVSUBST_FILTER=^(GATEWAY_|WEB_)`；在 CI 与 `scripts/test-web-proxy.sh` 注入金丝雀环境变量 `scheme=canary_overwrite` 校验 `/etc/nginx/conf.d/default.conf` 保留字面量 `$scheme` 且无残留 `${...}` 占位符，并新增 `apps/web/test/web-dockerfile-contract.test.ts` 锁定 Dockerfile 过滤正则与模板占位符契约。
- 修复 Web 端 Runner 洞察热力图对比度与无障碍状态播报：在 `apps/web/src/styles/tokens.css` 为亮/暗双主题新增 5 级不透明语义热力图令牌（`--remote-heat-lv0-*` 至 `--remote-heat-lv4-*`），更新 `apps/web/src/components/remote/styles/14-runner-insights.css` 移除 `color-mix()` 与 `.ri-heat-tile-date` 的 `opacity: 0.78`，确保 5 级热力图数值与日期文本在双主题下均满足 WCAG 2.2 SC 1.4.3（>= 4.5:1）并保持 `lv-3`/`lv-4` 填充与边框区分；在 `useDebouncedFilterAnnouncement.ts` 新增 `formatCapabilitiesFilterAnnouncement` 并接入 `RunnerInsightsCapabilitiesTab.tsx` 实现 280ms 防抖能力筛选播报；在 `AuditSettingsSection.tsx` 接入 `useStatusAnnouncer` 播报用户切换审计范围时的加载、空态与已加载条数状态（不移动焦点、不重复播报错误），并补齐对比度与状态播报回归测试。
- 会话内查找仅在输入关键词、切换命中或命中锚点变化时重新定位。同一命中下的流式追加不再把已滚开的阅读位置拉回高亮处。
- Web 控制台新增客户端会话内查找栏 `RemoteFindInChatBar`（对齐 Android `FindInChatBar` 语义）：支持在已加载会话中通过 `Cmd/Ctrl+F`（仅在有活跃会话且无模态弹窗持有焦点时拦截，保留 `Cmd/Ctrl+Shift+F` 用于侧边栏会话搜索）、`RemoteHeaderMenu`（"在会话中查找"）与 `RemoteCommandPalette`（"在当前会话中查找"）打开；纯函数记忆化匹配器按大小写不敏感检索已加载 `itemGroups` 的消息文本、`answerText` 及工具/思考条目，支持 `Enter`/`Shift+Enter`/`Escape`（尊重 IME 组合态）、`current/total`（空时 `0/0`）循环跳转、命中折叠历史时自动经 `ensureAnchorVisibleCount` 展开并暂停自动跟随以 `alignContainerToAnchor` 对齐、仅自动展开包含当前激活命中的 `RemoteActivityGroup` 与匹配工具卡片、高亮匹配片段与激活态区分，并在切换会话时自动关闭清空（`apps/web/src/lib/transcript-find.ts`, `apps/web/src/components/HighlightText.tsx`, `apps/web/src/components/remote/RemoteFindInChatBar.tsx`, `apps/web/src/components/remote/RemoteTimeline.tsx`, `apps/web/src/components/remote/RemoteActivityGroup.tsx`, `apps/web/src/components/remote/RemoteHeaderMenu.tsx`, `apps/web/src/components/remote/RemoteCommandPalette.tsx`, `apps/web/src/components/remote/useRemoteSidebarState.ts`, `apps/web/test/transcript-find.test.ts`）。
- 抽取 Android 端共享插件管理组件 `PluginManagementContent`，供设置页插件管理（`SettingsPluginsSubScreen`）与主机详情页插件标签（`HostDetailTab.PLUGINS`）共同复用（保留设置页目标电脑选择器、主机详情原生智能体列表以及现有宿主/行级只读门禁与安装/卸载确认弹窗）；按"已安装插件"与"可用插件目录"分区展示并显示实时筛选数量，新增关键词搜索与类型筛选胶囊（全部/智能体/网关/工具），移除主机详情页中面向用户的 "ACP" 内部术语；扩展 `SettingsPluginActions` 记录按插件隔离的失败提示与操作成功回执并在对应插件卡片或反馈区就地展示，同时新增绑定 `RunnerPluginSnapshot.registryUrl` 的自定义插件仓库配置区，通过 `performPluginAction` 透传 `registryUrl` 以支持保存与恢复默认官方仓库，并补齐 JVM 单元测试（`apps/android/app/src/main/java/com/agentplatform/mobile/ui/{PluginManagementContent,SettingsPlugins,SettingsSubScreens,HostDetailScreen}.kt`, `apps/android/app/src/test/java/com/agentplatform/mobile/ui/SettingsPluginsTest.kt`）。
- 修正重复发送短消息后会话刚转空闲时新消息消失的问题。仅在还未建立历史基线时按快照内容核对，并跳过发送前已有的用户行；建立基线后仍按命令、轮次或新增用户行确认。
- 修复未种子化乐观提示在双会话切换与 `history/snapshot` 重连后卡住运行态并重复渲染的问题：`RemoteConsole.tsx` 将 `connect.initial_prompt` 新建会话首发的乐观提示标记为 `createdUnseeded: false`（保留 `neededUserRows: 1`），向 `useRemoteComposer` 透传 `items` 并向 `computeEffectiveConversationItems` 透传 `sessionIdle: !baseTurnExecuting`；`useRemoteComposer.ts` 对齐 `renderedItemIds` 与 `sessionIdle` 至 `rebaseOptimisticPromptsAfterSeed`、`pruneOptimisticPrompts` 及 `pendingOptimisticPrompts`；`packages/remote-core/src/remote-client-core.ts` 为 `rebaseOptimisticPromptsAfterSeed` 增加可选结算参数，在重算基线前过滤已观测落盘或非 `accepted` 回执提示，并在 `hasCommandObservedPrompt` 中支持 `seeded && sessionIdle && receipt === "accepted"` 下的快照用户行文本与图片数量匹配（运行中 `sessionIdle === false` 仍保护同名短文本不被误吞），同步补齐 `remote-core` 与 Web 双会话切换回归单测（`packages/remote-core/src/remote-client-core.ts`, `apps/web/src/components/RemoteConsole.tsx`, `apps/web/src/components/remote/useRemoteComposer.ts`, `apps/web/src/lib/remote-command-helpers.ts`, `packages/remote-core/test/fold-edge-cases.test.ts`, `apps/web/test/remote-command-helpers.test.ts`）。
- 修复 Web 端 Runner 洞察、设置与远程控制台的 WCAG 2.2 语义与无障碍命名问题：将 `RunnerInsightsUsageTab`（统计周期）与 `RunnerInsightsCapabilitiesTab`（能力分类）中无面板配对的 `role="tablist"` 替换为共享 `SegmentedToggleGroup`（`role="group"` + `aria-pressed`），并移除 `useRovingTablist` 的 `hasPanel` 选项以强制 `role="tab"` 始终配对 `aria-controls`；移除 `RunnerInsightsCapabilitiesTab` 电脑状态徽章上的 `aria-label="当前电脑"` 改为前置 `.sr-only` 文本以完整播报主机名与在线态；为设置页与远程控制台 12 处通用 `<div>`/`<span>` 补齐合规 ARIA 角色（`group`/`region`/`list`/`listitem`/`status`）或 `.sr-only` 文本，并更新无障碍回归单测。
- Web 远程控制台抽取共享 `MenuPopover` 菜单原语（含 `MenuPopoverHeader`、`MenuPopoverGroup`、`MenuPopoverSeparator`、`MenuPopoverEmpty`），统一设备/Agent 选择器、附件与快捷指令菜单、会话操作菜单和子代理切换器的 ARIA 名称、合法子角色归属与 `aria-controls` 关联，并为装饰性状态圆点与勾选图标补充 `aria-hidden="true"`，补齐 SSR 标记回归测试（`apps/web/src/components/MenuPopover.tsx`, `apps/web/src/components/remote/{RemoteSidebarSelectors,RemoteAttachMenu,RemoteComposer,RemoteHeaderMenu,RemoteSubagentSwitcher}.tsx`, `apps/web/test/{a11y-helpers,aria-hooks,status-announcer}.test.ts`）。
- Android 主机详情和设置共用 `PluginManagementContent` 与 `PluginActionConfirmHost`。插件行用 `resolvePluginRowPresentation` 统一六种状态、颜色及错误或分类版本提示，保留搜索、筛选和操作回执。刷新目录检查 `canRefreshCatalog`；安装、卸载确认同时检查 `canMutatePlugins` 和当前电脑 ID，避免切换电脑后误操作。补齐状态与权限的 JVM 测试。
- 修复 Web 远程启动选择器泄漏工具插件（`tool`）的问题：`apps/web/src/components/remote/useRemoteLaunch.ts` 的 `isLaunchablePlugin` 改为复用 `normalizePluginCategory(plugin.category) === "agent"`（移除仅排除网关的 `isGatewayPlugin`），在探测（含 `plugin:<id>` 条目）与回退两条路径统一过滤 `tool` 与 `gateway` 插件，同时保留旧版 `"acp"`/省略分类归入 `"agent"` 及 `capabilities?.launch !== false` 行为，并在 `apps/web/test/remote-launch-plugins.test.ts` 补齐回归单测。
- 收敛 `apps/web/src/components/remote/RemoteSessionTree.tsx` 中重复的空状态加号图标与会话行 JSX：抽取模块私有 `EmptyActionPlusIcon` 与 `SessionTreeRow` 辅助组件，统一活跃与候选会话的行壳层、元数据标签、复制会话 ID 按钮及 `SidebarSubagentBranch` 渲染，保持既有 DOM 结构、无障碍属性、`className` 与 `sessionsByKey` O(1) 查找不变，并在 `apps/web/test/remote-session-tree-index.test.ts` 补齐活跃行、候选行、复制态、元数据标签、子代理分支与空状态按钮静态标记回归测试。
- 修复 Runner 默认禁用内置 Magpie 发现后绕过 Claude Desktop 网关 10 秒缓存的问题：将 `CLAUDE_DESKTOP_GATEWAY_CACHE` 升级为按 `(BuiltinMagpieFallback, plugins::state_generation())` 分键并完整缓存 `ClaudeGatewayDiscoveryOutcome`（保留 `migration_hint` 与负结果），在 `discover_claude_desktop_gateway_outcome` 移除禁用态绕过守卫并抽离可测缓存读写辅助函数，同时在 `refresh_after_plugin_mutation` 补齐 `invalidate_claude_gateway_cache()` 失效调用与单元测试（`crates/runner/src/claude_gateway/{types,discovery,magpie_gate_tests}.rs`, `crates/runner/src/web_server/plugin_routes.rs`）。
- 加固 Runner 插件工作区白名单在会话回收、审批回执与会话发现路径上的边界校验：`set_allowed_workspaces` 在递增状态代次后同步失效目标插件运行时元数据缓存；`sweep_revoked_plugin_sessions_with_policy` 与 `handle_acp_respond_with_policy` 复用 `validate_workspace_cwd` 校验会话缓存工作区（白名单非空且缺失缓存工作区时按 fail-closed 拦截，审批回执返回 `plugin_workspace_forbidden` 并终止会话且不写入子进程）；`collect_secondary_metadata` 在写入快照前过滤受禁目录、越界目录及白名单非空时的空/`.`/缺失工作区会话，并补齐合成回归单测（`crates/runner/src/plugins/{mod,runtime,tests/metadata}.rs`, `crates/runner/src/remote_host/{plugin_auth,plugin_auth_tests}.rs`）。
- 合并 Runner 用量账本中重复的 `usage_records` 行解码与查询内字符串驻留逻辑：在 `crates/runner/src/usage_ledger/types.rs` 新增 `LocalInterner` 替换 `cold_rollup.rs` 与 `index_db.rs` 中四处重复的本地驻留闭包，在 `crates/runner/src/usage_ledger/index_db.rs` 定义共享 18 列投影常量 `USAGE_RECORD_COLUMNS` 与 `decode_usage_record_row` 供 `backfill_rollups_from_v3`、`query_recent_cold_records` 与 `UsageIndexDb::query_records_since` 复用，保持 `exclude_hot` 解码前跳过及全部查询与公开接口语义不变。
- 修复 Runner 删除本地会话调用 `forget_transcripts` 时清空已推送 `plugin_usage` 用量记录并重置 `generation`/`cache_epoch` 的问题：在 `crates/runner/src/usage_ledger/cache.rs` 中通过 `std::mem::take` 保留 `plugin_usage` 并单调递增 `generation` 与 `cache_epoch`（其余文件缓存与派生摘要照常清空），并在 `crates/runner/src/usage_ledger/magpie_parity_tests.rs` 补齐回归单测。
- Android 启动选择器与工作区目录选择器共用 `LaunchSheetChoiceCard` 和 `CompactSearchBar`：在 `LaunchPickerComponents.kt` 抽取两个 `internal` 组合项（统一禁用项标题 `0.5f` 透明度与副标题两行截断），并在 `LaunchOptionSheet` 与 `RemoteFolderBrowserSheet.kt` 复用，移除重复实现。
- 修复 Android 聊天会话 Agent 筛选菜单因工具或网关插件启用而误显示插件项的问题：仅已安装、已启用且具备聊天发现或启动能力的智能体插件计入 `enabledPluginIds` 与宿主 `hello` 筛选判定，已选中插件筛选时保留选项以便清除，并补齐单测。
- 本机控制台（`crates/runner/resources/dashboard/10-settings-and-plugins.js`）安装插件前改为先弹出 `askQuestion` 确认弹窗，展示插件名称、ID、版本、仓库来源、声明能力及无沙箱宿主子进程运行安全提示；移除安装请求中硬编码的 `enable_after: true` 以遵循 Runner 默认停用策略，更新安装成功提示并在 `crates/runner/src/web_server/tests.rs` 补充回归单测。
- 为 `GET /v3/remote/sessions/:runner/:hub` 新增可选查询参数 `include_events=1`（支持 `after`、`epoch`、`limit` 提示）：网关按会话 `resume_point` 与客户端代次自动计算起始游标并直接拼接事件原始 JSON 页，返回 `events`、`events_start_cursor`、`events_has_more`、`events_truncated`（未传 `include_events=1` 时保持既有响应不变）；Web、共享核心 `@xiaoran7/agenthub-remote-core` 与 Android 端在会话打开和预加载时单次请求获取详情与首页事件，并在多页、旧网关或 HTTP 413 / `response_too_large` / `payload_too_large` 场景自动回退至 `/v3/remote/events`（`services/api/src/remote-query-routes.ts`, `packages/remote-core/src/{remote-types,remote-sse-sync,remote-session-preload}.ts`, `apps/web/src/components/remote/useRemoteSync.ts`, `apps/android/app/src/main/java/com/agentplatform/mobile/{data/AgentGateway,data/RemoteEventModels,data/RemoteEventFastParser,data/SessionDetailFastParser,ui/RemoteSessionFetch,ui/RemoteSessionSync,ui/SessionPreloadCache}.kt`）。
- Android 插件安装新增确认底部弹窗（`InstallPluginConfirmSheet`），明确提示电脑 Runner 插件作为无沙箱宿主子进程运行、仅建议安装可信来源插件，且安装后默认保持停用状态；`SettingsPluginActions` 新增 `PendingPluginInstall` 确认态并在切换工作站、断线或失去写权限时自动关闭弹窗，同步补齐 JVM 单元测试（`apps/android/app/src/main/java/com/agentplatform/mobile/ui/{SettingsPlugins,SettingsActionSheets,HostDetailScreen,SettingsSubScreens}.kt`, `apps/android/app/src/test/java/com/agentplatform/mobile/ui/SettingsPluginsTest.kt`）。
- 读取目录期间禁用旧路径的搜索框，防止慢速跳转被上个目录的防抖请求取消。同目录搜索期间仍可继续修改关键词。
- Web 端目录浏览器（`RemoteFolderBrowserModal`）接入 220ms 防抖服务端前缀搜索并始终展示筛选输入框：通过 `URLSearchParams` 向 `/runners/:runner/fs/dirs` 透传 `path` 与 `prefix`，支持在超过 200 项的大目录中按关键字跨页检索以及在小目录中输入 `.` 发现隐藏目录；使用 `abortRef` 与 `loadSeqRef` 取消过期在途请求、保留同目录筛选词并在切换目录或新建文件夹时重置，新增无布局偏移的内联搜索中状态、`has_more` 关键字筛选引导与 `invalid_fs_prefix` 字段级 `FormFieldError` 绑定及 `aria-live="polite"` 播报，补齐 Web 单元测试。
- 修复 Web 远端控制台 `useRemoteCommandDispatch` 将 `submittingInterrupt` 存为全局布尔值导致跨会话串扰的问题：改为按会话键引用计数（`submittingInterruptBySession`）并与 `busyBySession` 共用计数更新辅助函数，切至其他运行中会话时不再禁用其"停止"按钮，切回原会话时仍保持"停止中…"直至请求在 `finally` 中结算并清理零计数键，同时补齐单元与 `RemoteComposer` 组件回归测试（`apps/web/src/components/remote/useRemoteCommandDispatch.ts`, `apps/web/test/remote-command-helpers.test.ts`）。
- 修复 `packages/remote-core` 在 `turn/completed` 携带 `binding: null` 或收到已接受的非重放 `detach_session` 回执时未清空待审批与待回答提示的问题：在 `RemoteEvent` 补齐可选 `hub_session_id`、可空 `event.binding` 与 `receipt.result.detached` 字段；`reducePendingApprovals` 与 `reducePendingQuestions` 在 `turn/completed` 上按 `native.binding?.hub_session_id ?? native.hub_session_id ?? envelope.hub_session_id` 匹配会话，并在收到 `receipt_replay !== true` 且 `status === "accepted"`、`result.detached === true` 的匹配会话回执时清空待处理提示；`trimSupersededEvents` 在历史快照压缩时同步保留已接受的非重放解绑回执以防提示复活，并补齐回归单测（`packages/remote-core/src/{remote-types,remote-fold-helpers}.ts`, `packages/remote-core/test/streaming-lineage-grouping.test.ts`）。
- 修复 Web 实时进度条在同会话临时回合键晋升为真实 `current_turn_id` 时重置计时器与折叠工具列表的问题：`apps/web/src/components/remote/RemoteLiveProgress.tsx` 新增导出 `buildActiveTurnKey`（按 `${sessionKey}:u:${latestUserTurnIndex}` 与 `${sessionKey}:t:${currentTurnId}` 编码）与 `isProvisionalTurnKeyPromotion`（从末尾校验同会话 `:u:<integer>` 到非空 `:t:<turnId>` 的晋升并兼容含冒号或空 `sessionKey`），替换失效的 `startsWith("u:")` 判定；`apps/web/src/components/remote/RemoteTimeline.tsx` 改用 `buildActiveTurnKey` 构造 `activeTurnKey`，并在 `apps/web/test/remote-activity-group.test.ts` 补齐单元测试。

- 修复 Web 插件操作回执未校验与抛错绕过本地化及卡片重试的问题：`sendPluginAction` 严格校验 HTTP 200 响应的布尔 `ok` 与 `plugins` 数组（非 JSON、缺省/非布尔 `ok` 或缺少 `plugins` 抛出 `ApiError(500, "invalid_response")`，`ok: false` 携带 `plugins` 时归一化返回、无 `plugins` 时按错误码或 `"invalid_response"` 抛出 `ApiError(400, ...)`）；`plugin-lifecycle-helpers.ts` 抽离已知插件错误匹配并导出 `resolvePluginActionErrorMessage` 与 `resolveSectionPluginActionError`（优先翻译 `runner_offline`、`plugin_permission_denied`、`unsupported_plugin_action`、`invalid_response` 等插件错误码，网关传输/鉴权错误回退 `describeApiError`）；`PluginSettingsSection.tsx` 收紧为 `res.ok !== true` 才判失败并在 `catch` 分支统一写入 `pluginFailures` 以保留插件卡片内联错误与重试入口，同时在目标卡片被筛选隐藏或目录刷新移除而未渲染时保留 section 级错误回退，同步补齐单测（`apps/web/src/lib/api.ts`, `apps/web/src/components/settings/plugin-lifecycle-helpers.ts`, `apps/web/src/components/PluginSettingsSection.tsx`, `apps/web/test/plugin-lifecycle.test.ts`）。
- API 的内容、插件和 Runner 在线状态通知按所有者分组；旧的全局订阅仍可接收通知，缺少所有者的在线事件由 SSE 端核对 Runner 归属。
- 优化 SQLite `sync_events` 批量写入与会话查询性能：在 `sync_events` 物化 `agent_type` 与 `agent_session_id` 列，移除与 `UNIQUE(device_id, sequence)` 重复的 `idx_sync_events_device_seq` 索引，并将 `idx_sync_events_session` 由 `json_extract` 表达式索引替换为列索引 `(device_id, agent_type, agent_session_id, sequence DESC)`；存量库首次升级时自动补列、按 `event_data` 一次性回填历史行并在重建列索引后清理旧索引，已完成迁移的库后续重启以已建列索引且无旧索引为完成标志，跳过 `UPDATE sync_events` 全表回填扫描以保持常数级启动开销（`services/api/src/store-schemas.ts`, `services/api/src/sqlite-store-helpers.ts`, `services/api/test/sqlite-stores.test.ts`, `services/api/test/sqlite-ingest-batch.test.ts`）。
- Web 会话状态、重试警告和 Runner 洞察错误提示统一使用亮暗主题配色。开启减少动态效果时清除警告文字的渐变背景，避免同色文字被遮住。
- Web 审批反馈、插件仓库与目录表单的错误提示关联到对应字段。复制成功和筛选结果由读屏器播报；隐藏侧栏时取消待播报结果，切换电脑后不再标记上一台电脑的错误。
- GitHub Release 发布后自动校验 SHA-256 清单，仅在缺失时补传。按发布 ID 复核附件后签发校验声明，不声明构建来源。补跑条件和清单格式见 [发布清单](OPEN_SOURCE_GUIDE.md)。
- 全链路透传 Runner 版本号（`runner_version`）至设备列表与洞察面板，激活 Web 插件市场前置 SemVer 兼容性门禁（零数据库迁移，兼容旧版 Runner）：Runner `remote_ready_payload_with_plugins` 在 Remote v3 `ready` 帧中发布 `"runner_version": env!("CARGO_PKG_VERSION")`；`packages/contracts` 与 `packages/remote-core` 在 `RemoteReady` / `parseRemoteReady` / `RemoteRunnerHello` 中新增可选 `runner_version`（校验非空去空白、<=64 字符、无控制字符）；API `RUNNER_HELLO_LIST_FIELDS` 在薄 `hello` 快照中保留 `runner_version`，`mergeBootstrapReadyHello` 在快速引导帧省略时沿用既有版本，`GET /v1/devices` 通过 `RemoteContentStore.runnerVersions` 按需暴露 `runner_version`；Web `RunnerInsightsPanel` 透传 `r.hello?.runner_version` 至 `DeviceRecord.runner_version`，使设置页与洞察插件页均可按真实客户端版本拦截不兼容安装与升级，并补齐四端单测。
- 修复非智能体（`gateway`/`tool`）插件在省略或部分声明 `capabilities` 时错误展示聊天能力的问题：`services/api/src/remote-plugins.ts` 中 `normalizeCapabilities` 改为按 `category` 区分缺省值（`agent` 保留历史默认 `discover`/`launch`/`resume`/`models`/`history` 为 `true`、`approvals` 为 `false`，`gateway` 与 `tool` 缺省全部为 `false` 并保留显式布尔值）；`apps/web/src/components/settings/plugin-lifecycle-helpers.ts` 复用 `plugin-catalog-model.ts` 导出的共享能力标签表与 `getPluginCapabilityChips` 严格 `=== true` 校验，确保安装/升级确认弹窗与卡片徽章一致并在无启用能力时显示 `未声明额外能力`，同时补齐 API 与 Web 回归单测。
- Web 插件管理页将客户端版本不足、启动入口缺失、安装限制和回滚失败等错误转为中文提示，避免在已知错误中展示原始路径与地址。
- Android 将插件安装和回滚错误翻译为中文；插件请求返回 HTTP 400 后刷新当前主机的目录，保留原失败原因。
- 清理 Android 端无用自动重连路径与零调用辅助函数：删除 `RemoteSessionSync.kt` 中恒返回 `false` 的 `shouldAutoReconnectSession`，删除 `RemoteScreen.kt` 中只写未读的 `autoReconnectKey` 状态、赋值及不可达 `LaunchedEffect` 并在 `RemoteAutoPreviewEffect` 上方保留只读预览策略说明（保持 `attaching`、`reconnectNow`、`reconnecting`、`onRetryConnection`、`onAcquire` 与 `RemoteAutoPreviewEffect` 不变），同时删除零调用的 `ToolActivityFormatter.fastToolTitle` 与 `AgentGateway.getJsonInternal`（保留 `postJsonInternal`）。

- Runner 默认关闭内置 Magpie 网关发现。请用 Claude CLI 环境变量、`~/.claude/settings.json` 或 cc-switch 配置路由；设置 `AGENTHUB_DISABLE_BUILTIN_MAGPIE_DISCOVERY=0` 可临时恢复旧发现方式。Magpie 插件只提供健康检查和模型发现。
- Claude Desktop 仅在本机有非空 Magpie 配置、内置发现已关闭且无可用路由时提示迁移。只检查文件元数据，提示不包含凭据。Desktop 和 CLI 回退成功时不提示。
- 启用 `gateway` 分类插件后不再提示迁移。网关插件提供的模型按 ID 去重后并入 Claude Code 和 Claude Desktop 目录，保留已有模型与路由优先级。
- 修复 `NativeSessionHost::mark_lost` 在宿主失活收敛会话时未清空 `current_turn_id` 导致内存快照与 SQLite `remote_sessions` 残留陈旧回合 ID 的问题：在 `crates/runner/src/remote_host/session_host_poll.rs` 的 `mark_lost` 循环中同步置 `binding.current_turn_id = None`，并在 `crates/runner/src/remote_journal/tests.rs` 的 `setup_dual_running_sessions` 与 `assert_both_sessions_converged` 补齐活跃回合前置校验与失活后清空断言。
- Runner 统一检查 Node 参数及其 `=` 写法，补齐短参数与含空白的环境变量测试；插件入口区分直接符号链接和经父目录越界的错误。先比较规范化路径，再为 Windows 启动简化已确认安全的路径。
- 加固 Runner 插件运行时参数、环境变量与入口路径安全校验：`is_forbidden_node_arg` 扩展拦截 `--env-file`、`--env-file-if-exists`、`--inspect`、`--inspect-brk`、`--inspect-port`、`--inspect-wait`、`-C`、`--conditions` 及对应 `=` 形式（含首尾空白修剪）；`is_forbidden_plugin_env_key` 补充大小写不敏感拦截 `NODE_PATH` 与 `SSL_KEYLOG_FILE`；新增共享入口包含校验 `resolve_contained_entrypoint`（校验相对路径、`fs::symlink_metadata` 拒绝符号链接与非普通文件、基于 `dunce::canonicalize` 确认解析目标位于 `install_dir` 内以兼容 Windows 路径）并统一接入 `validate_runtime_spec` 与 `resolve_runtime_command`，补齐合成回归单测（`crates/runner/src/plugins/{security,installer,runtime}.rs`, `crates/runner/src/plugins/tests/{security_cases,trust}.rs`）。
- Windows 托盘菜单共用 DIB 位图分配与释放逻辑。选择位图失败时回收句柄，读取绘制结果前完成 GDI 刷新。
- 抽取 `crates/runner/src/collectors/stdio_transport.rs` 无状态 `pub(crate)` 协议读取错误映射与同步 JSON-RPC 响应等待辅助函数（`map_protocol_read`、`recv_protocol_message`、`drain_protocol_messages`、`wait_for_jsonrpc_response`，支持 EOF 时按需附加 `StderrCapture::last_stderr()` 脱敏输出），重构 `AcpAppServer`（`acp_app_server/server.rs`）与 `CodexAppServer`（`codex_app_server.rs`）消除重复的请求等待循环与 `ProtocolRead` 匹配分支；保持 `"jsonrpc": "2.0"` 线缆帧差异、`AcpAppServer::drain_messages` 延迟终态错误语义、`CodexAppServer::drain_messages_into` EOF 前写入调用方缓冲区语义及所有公开签名不变，并补齐单元测试。
- 修复批量帧校验失败后旧代次动态工作区授权被提前清除的问题，改为提交后才移除。Runner 测试统一隔离 Magpie 开关与探测端口；插件吊销测试以扫描前后的代次区间验证实际快照，避免并行更新误报。
- 优化 `/v3/remote/ws` 远程帧写入吞吐并移除 `remote_events` 冗余索引：在 `services/api/src/remote-store-validation.ts` 移除与 `remote_event_owner_runner_hub_id` 重复的 `remote_event_session` 以及作为 `remote_event_runner_bytes` 前缀的 `remote_event_runner_id`，并在 `migrateRemoteStoreSchema`（`services/api/src/remote-store-ingest.ts`）中对存量库执行 `DROP INDEX IF EXISTS` 清理；抽离单帧事务写入逻辑至 `services/api/src/remote-store-ingest-frame.ts`，新增 `receiveRemoteFrameBatch` 与 `RemoteContentStore.receiveBatch`（单事务合并提交、`remote_runners.received` 事务末单次更新、事务内追踪事件容量/回执计数/`hello` 变更、提交后按序回放 `onFrameCommitted` 并单次通知，批量内兼容 `sequence_pruned` 且在校验/序列错误时完整回滚并失效缓存）；新增 `services/api/src/remote-ws-queue.ts` 将 `services/api/src/remote-routes.ts` 的逐条 Promise 链替换为有界 FIFO 队列（保持 128 帧 / 16 MiB / 单帧 4 MiB 限制与非 `data` 帧严格顺序），在 `deviceRevalidateMs > 0` 时将相邻排队 `data` 帧合并至最多 32 帧批量入库（`deviceRevalidateMs <= 0` 保持单帧复核），并补齐单元与 WebSocket 回归测试（`services/api/test/remote-perf-caches.test.ts`）。
- 合并 `crates/runner` 中 ACP 与 Claude 的工具条目 JSON 构造逻辑：在 `crates/runner/src/collectors/common.rs` 新增共享 `ToolItemFields` 与 `build_tool_item`，并将 `build_acp_started_item`、`build_acp_completed_item`（`crates/runner/src/collectors/acp_app_server/tool_normalize.rs`）与 `build_claude_tool_item`（`crates/runner/src/remote_host/claude_tool_normalize.rs`）委托至该统一辅助函数，严格保留 Gateway 允许列表字段映射（`fileChange` 省略 `input`、通用工具仅在 `name` 非空时同时输出 `name`/`tool`）、可选 `description`/`output` 及仅在 `running` 态输出 `background: true` 的行为，并补齐单元测试。
- 插件集成回归：统一清单分类、权限与安装确认。远端首次安装默认停用，Web 明确请求启用，升级沿用原状态；Android 按工作站隔离回执与卸载确认，拒绝无目标的切换。内置 Magpie 账本禁用和插件接管均停止内置采集。

- 收紧插件清单 v1 的 `category` 与 `capabilities` 契约校验：`packages/remote-core/src/protocol.ts` 新增导出 `PLUGIN_CATEGORIES`（`agent`/`gateway`/`tool`）、`PluginCategory`、`PLUGIN_CAPABILITY_KEYS`、`isValidPluginCategory` 与严格能力校验辅助函数，并将 `AgentPlugin.category` 收窄为 `PluginCategory`；`packages/remote-core/src/acp.ts` 在 `ACP_EXTENSION_METHODS` 补入 `agenthub/probe`，为 `AcpPluginManifest` 与 `validateAcpPluginManifest` 补齐可选 v1 字段（`category`、`capabilities`、`display_name`、`session_prefixes`、`aliases`、`min_runner_version`）并拒绝非法分类与未知或非布尔能力键；同步更新 `packages/contracts/src/{plugins,remote-bounds}.ts` 与 `services/api/src/remote-plugins.ts` 拒绝非法分类和未知能力键；`crates/runner/src/plugins/{types,installer,mod}.rs` 为新安装与注册表清单启用 `PluginCapabilities` 的 `#[serde(deny_unknown_fields)]` 并在反序列化及 `validate_staged_manifest` 中强制校验封闭分类集合（省略时保留 `agent` 与历史 ACP 能力默认），同时将持久化 `PluginStateFile`/`InstalledPluginRecord` 的存量状态读取与新安装校验解耦（读取旧 `state.json` 时宽容忽略未知能力字段并将非标准分类归一化为 `agent`，避免升级后整份状态文件报 `corrupt_plugin_state`）；更新 `apps/web/test/plugin-settings-offline-recovery.test.ts` 夹具分类为 `"agent"`，并在 TypeScript 与 Rust 补齐隔离契约与存量升级共存回归单测。
- 补齐跨 TypeScript（`@xiaoran7/agenthub-remote-core`、`@agent-pulse/contracts`）、Rust Runner、Web 与 Android 的 A1 插件兼容性隔离夹具与契约校验：在共享契约新增 `PluginCategory` 编译等价断言、`ACP_EXTENSION_METHODS` 收录 `"agenthub/probe"`、`validateAcpPluginManifest` 与 `validateRemotePluginsPayload` 校验合法分类与未知能力键；在 Rust Runner 为 `PluginCapabilities` 启用 `deny_unknown_fields`、在安装校验与出站前（`build_plugins_view`、`remote_ready_payload`、`clamp_ready_payload_limits`、`build_plugin_state_frame`、`probe_available_agents`）隔离非 `"agent" | "tool" | "gateway"` 的旧类别条目以免整帧 `ready`/`plugin_state` 被 API 拒收、允许 `gateway` 插件探测并从 `probe_available_agents` 排除、以 `capabilities.resume` 作为上限覆写发现会话的 `resumable`（即使插件显式返回 `resumable: true` 仍收敛为 `false`）并拒绝 `turn/start` 懒恢复，并在单测、本地回环 HTTP 注册表集成测试与 Gateway `ready` 端到端测试中覆盖遗留 ACP、旧类别隔离、只读 `tool`、非会话 `gateway` 与未知能力拒绝场景；在 Web（抽离 `resolveAvailableLaunchAgents` 纯函数并新增 `apps/web/test/remote-launch-plugins.test.ts`）与 Android（`ModelCatalog.kt` 与 `ModelCatalogTest.kt`）将插件启用状态与清单 `launch`/非 `gateway` 权限作为上限，确保旧探测仍标记 `launchable` 时已停用插件、`gateway` 与 `launch: false` `tool` 插件均不会进入新建会话选择器。
- 加固 Runner 本机插件仓库信任源校验与 Web 安装/升级无沙箱风险提示：`PluginManager::{refresh_registry_internal,load_registry_for_view,install_plugin_internal}` 与 `stage_from_registry_with_policy` 在未设置 `AGENTHUB_ALLOW_INSECURE_PLUGIN_REGISTRY=1` 时默认强制通过 `validate_trusted_remote_registry_url` 校验环境变量与持久化仓库地址及子文件来源，拒绝不受信任仓库且不再向视图返回过期或缓存的不受信任目录；本机 `install_plugin_internal` 与 `POST /api/plugins/install` 对非空 `source_url` 本地目录安装默认返回 `untrusted_local_source_url` 并在显式开启 `AGENTHUB_ALLOW_INSECURE_PLUGIN_REGISTRY=1` 时放行；Web 端 `getPluginInstallConfirmCopy` 补充插件以无沙箱宿主子进程运行、仅从受信任来源安装或升级的安全提示，`translatePluginActionError` 补充 `untrusted_local_source_url` 中文提示，并补齐 Runner 与 Web 回归单测（`crates/runner/src/plugins/{mod,installer,tests/trust}.rs`, `crates/runner/src/web_server/tests/icons.rs`, `apps/web/src/components/settings/plugin-lifecycle-helpers.ts`, `apps/web/test/plugin-lifecycle.test.ts`）。
- 加固 Runner 本机插件信任默认策略与图标路径隔离：`PluginManager::set_registry_url_internal` 对本机调用默认通过 `validate_trusted_remote_registry_url` 仅允许受信任 HTTPS 插件源，仅在显式开启 `AGENTHUB_ALLOW_INSECURE_PLUGIN_REGISTRY=1` 时放行 `http://`、`file://` 与本地路径；`POST /api/plugins/install` 将 `enable_after` 默认值改为 `false`（未显式传 `enable_after: true` 时不立即拉起 Node 探测）；`PluginStore::read_icon` 补充 `fs::symlink_metadata` 符号链接拒收与两端 `fs::canonicalize` 根目录包含校验，`PluginManager::read_icon` 校验 `plugin_id` 并改为仅通过 `get_enabled_plugin` 为已启用插件提供图标，同步补齐单元与 HTTP 路由回归测试（`crates/runner/src/plugins/{mod,store,tests}.rs`, `crates/runner/src/web_server/{plugin_routes,tests}.rs`）。
- 修复 Runner 远程插件 `install` 命令忽略 `cmd.enabled` 且重装覆写既有停用状态的问题：`handle_remote_command` 的 `install` 分支改为透传 `cmd.enabled`（远程首次安装默认停用），仅在最终记录 `enabled == true` 时触发实时探测与 `query_plugin_metadata`；`install_plugin_internal` 与 `/api/plugins/install` 支持 `enable_after: Option<bool>`，显式 `Some(v)` 按值写入，重装缺省时保留既有启用/停用状态，本地 HTTP 路由首次安装仍默认启用并保持控制台兼容；同步更新 Web 控制台 `PluginSettingsSection` 的 "安装并启用" 按钮显式发送 `enabled: true`（不改变重装缺省保留原状态语义），补齐 Rust 单元/热生命周期端到端测试及 Web/API 从请求体到响应快照的回归单测（`crates/runner/src/plugins/{mod,installer,tests}.rs`, `crates/runner/src/web_server/plugin_routes.rs`, `crates/runner/tests/plugin_ecosystem.rs`, `apps/web/src/components/PluginSettingsSection.tsx`, `apps/web/test/plugin-settings-offline-recovery.test.ts`, `services/api/test/plugins.test.ts`）。
- 修复插件停用/卸载时的并发元数据缓存回填竞态与自定义前缀会话的工具回收遗漏：`metadata_cache()` 新增按插件与全局失效代际（`plugin_epochs` / `global_epoch`），`query_plugin_metadata` 在探测前捕获目标插件当前失效代际并在失败与成功两条写入分支加锁校验代际一致后才写入缓存（避免无关插件变更或并行单测相互阻断），`toggle_plugin` 与 `uninstall_plugin` 在保存状态后立即递增状态代际再调用 `invalidate_runtime_cache(Some(plugin_id))` 阻断在途旧探测回填；`MultiProviderTransport::handle_drain` 回收死 ACP 会话时不再硬编码剥离 `acp_` 前缀，直接全量刷出 `dead_server.active_tools`（不依赖已卸载插件的磁盘查询）、统一重写 `params.threadId` 并准确更新 `had_acp_bg`，同时补齐并发缓存守卫、双插件隔离与卸载后重启不复活回归测试（`crates/runner/src/plugins/{runtime,mod,tests}.rs`, `crates/runner/src/remote_host/multi_drain.rs`, `crates/runner/tests/plugin_ecosystem.rs`）。
- 修复 Runner 插件升级覆盖可用旧版及状态持久化失败无法回滚的问题：在 `stage_from_registry_with_policy` 增加 `manifest.version` 与 `entry.version` 一致性校验，抽取 `crates/runner/src/plugins/transaction.rs` 将 `commit_staged_dir` 改造为持有唯一命名旧版备份目录的事务句柄（复用 `is_retryable_remove_err` 重试策略，仅在 `save_state` 与运行时探测成功后清理备份，失败时自动恢复旧版目录与 `state.json` 并失效缓存），并在本地与仓库两条升级路径中于目录切换前执行不污染 `metadata_cache` 的 ACP `initialize` + `agenthub/probe` 探测，同时补齐正常升级、崩溃回滚、切换后探测失败回滚、版本失配拒绝与 `save_state` 失败回滚回归单测（`crates/runner/src/plugins/{mod,installer,runtime,transaction,tests}.rs`）。
- 加固 Runner 插件读路径工作区守卫、显式 `thread/start` 工作区校验与可选按插件工作区白名单：`multi_request_plugin.rs` 的 `thread/read` 在写入 `acp_cached_cwds` 或返回线程元数据前强制执行 `validate_plugin_session_method` 与 `policy.validate_workspace_cwd`，`thread/start` 拒绝缺省、空白或 `"."` 的 `cwd`（返回 `workspace_cwd_required`）；`PluginManager::load_conversation` 与 `query_plugin_history` 在拉起插件子进程前通过共享守卫拦截 `gateway` 插件及被禁止或越界的工作区路径；`InstalledPluginRecord` 新增可选 `#[serde(default)] allowed_workspaces` 字段（兼容既有 `state.json` 并在升级时保留），新增 `PluginManager::set_allowed_workspaces` 写入时规范化校验并拒绝受禁宿主目录且递增状态代次；`PluginAuthPolicy::validate_workspace_cwd` 在保持全局 `is_forbidden_workspace_dir` 始终生效及空表向后兼容的前提下强制执行非空白名单的规范路径包含校验，并补齐基于合成临时路径的单元回归测试（`crates/runner/src/plugins/{types,security,mod,runtime,transaction}.rs`, `crates/runner/src/remote_host/{plugin_auth,plugin_auth_tests,multi_request_plugin}.rs`, `crates/runner/src/plugins/tests/security_cases.rs`）。
- 加固 Runner 宿主侧插件权限门禁与即时吊销通道：新增 `crates/runner/src/remote_host/plugin_auth.rs`（`PluginAuthPolicy` / `HostPluginAuthPolicy`）统一收敛插件启用状态、`PluginCapabilities` 与 `is_forbidden_workspace_dir` 校验；`toggle_plugin`（停用时）与 `uninstall_plugin` 递增 `state_generation` 后立即调用 `wake::notify()` 唤醒主循环，`MultiProviderTransport` 跟踪插件代次并在代次前进时立即回收已停用或已卸载插件的 ACP 子进程、按服务端实际持有的工具会话 ID 结算活动工具并回填外层 `threadId`、清理待决请求与回合终态；`multi_transport.rs` 在回传 `acp_req_*` 审批前经权限门禁 fail-closed 拦截并清理会话，`multi_drain.rs` 对未声明 `capabilities.approvals` 的插件自动拒绝 `session/request_permission` 且不入队、不透传，`multi_request_plugin.rs` 对 `thread/start`、`thread/resume` 与延迟 `turn/start` 强制校验 `capabilities.resume` 及工作区禁止路径，并补齐合成夹具与自定义前缀回归单测（`crates/runner/src/remote_host/{plugin_auth,plugin_auth_tests,multi_transport,multi_drain,multi_request_plugin}.rs`, `crates/runner/src/plugins/mod.rs`）。
- 修复 Runner 用量账本冷归档聚合路径重复计入 Magpie 网关记录的问题：在 `collector_magpie.rs` 抽离共享内存去重与冷库 SQLite 查重辅助函数，在 `index_db.rs` 新增 `idx_usage_records_dedup(agent, input, output, cache_read)` 复合索引与薄委托方法，令 `collect_hot_only_records()` 在保留热区/待删路径排除及空网关零额外查询的前提下对未命中热区的网关记录复核冷库，并在只读打开冷库失败时经 `gateway_cold_ok` 阻止缓存不完整摘要；同步替换 `cache.rs` 中重复去重循环并补齐隔离单测（`crates/runner/src/usage_ledger/{collector_magpie,index_db,cold_rollup_digest,cache,tests}.rs`）。
- Runner 热记录与冷归档共用摘要和热力图算法，修复负时间戳会话结束时间被误报为零的问题。
- 为 `crates/runner/src/usage_ledger` 补齐 A5 Magpie 用量账本解耦的第一阶段准备：新增单一所有权来源开关 `MagpieUsageSource`（默认 `Builtin`，保持内置 `collector_magpie.rs` 行为不变；切至 `Plugin` 时串行化禁用 `update_magpie_gateway_calls`、清空 `magpie_gateway` 缓存并同步跳过 `cache.rs` 与 `cold_rollup_digest.rs` 中的聚合路径以杜绝双轨并发采集），并新增基于隔离临时目录的合成 `usage.jsonl` 夹具语料库、离线口径一致性基线校验与切换回归单测（`crates/runner/src/usage_ledger/{collector_magpie,cache,cold_rollup_digest,mod,magpie_parity_tests}.rs`）。
- 为 Runner 内置 Magpie 用量账本新增显式宿主禁用门禁（环境变量 `AGENTHUB_DISABLE_MAGPIE_LEDGER` 与进程内原子开关 `set_magpie_ledger_disabled` / `is_magpie_ledger_disabled`，未设置时默认启用）：禁用时 `set_magpie_ledger_disabled(true)` 同步清空价格缓存并驱逐 `LedgerCache.magpie_gateway`、派生摘要/热力图与弱引用缓存（递增 `generation`），重新启用时失效 `walked_at` TTL 以便下次普通 `digest_cached` 自动重扫，`update_magpie_gateway_calls` 在任何文件系统探测前短路且 `walk_stores_if_needed(false)` 在 TTL 内发现禁用态残留网关缓存时自动绕过短路；将 `lookup_local_magpie_price` 与 `bare_model_key` 从 `types.rs` 抽离至 `collector_magpie.rs`，统一受同一宿主门禁控制并在禁用时回退内置费率，同时补齐隔离临时目录单测验证禁用零读取、TTL 内不手动刷新的 `digest_cached` 驱逐与重新启用以及 Claude/Codex 正常采集（`crates/runner/src/usage_ledger/{collector_magpie,cache,types,mod,tests}.rs`）。
- Runner 为 Magpie 用量插件准备批次校验、去重与来源切换边界；内置采集仍为默认来源，未启用插件传输。
- 完善 Web 插件管理安装/升级确认、版本升级提示、运行状态徽章与失败快照对账恢复，并在 Runner 远程安装/升级时保留已停用插件的停用状态：新增纯函数模块 `apps/web/src/components/settings/plugin-lifecycle-helpers.ts` 与 `PluginCatalogCard.tsx`，将可用目录 "安装并启用" 与已安装插件 "升级" 接入共享 `Confirm` 对话框（`danger={false}`），展示插件类型、目标版本/升级跨度、官方或自定义仓库来源与声明能力，并在目标电脑切换、离线或候选版本/来源/安装与启用状态变化时自动取消确认要求重新确认；`InstalledPluginCard` 按语义化版本顺序（`comparePluginVersions`）仅在目录 `version` 高于 `installedVersion` 时展示可升级版本与 "升级" 按钮（避免把降级误判为升级，忙碌或离线时禁用）；Runner `PluginManager::install_plugin_internal` 将 `enable_after` 改为 `Option<bool>`，在远程 `install` 命令未显式指定 `enabled` 时按重装前已有记录的 `enabled` 状态原子保留（新装仍默认启用，已停用插件升级后仍保持停用且不触发运行探测），同时尊重显式 `enabled` 参数，Web 侧对停用插件升级在确认文案、请求体与完成提示中同步体现保持停用；扩展 `getPluginBadgeState` 与 `.settings-plugin-badge` 区分 `running`、`idle`、`ready`、`downloading`、`disabled`、`error` 六类状态色与中文标签；`sendPluginAction` 在 HTTP 400 且响应体携带 `ok: false` 与 `plugins` 数组时直接返回已解析快照而不丢弃，`runAction` 始终同步对账插件快照并为失败插件卡片展示可读错误提示与定向 "重试" 按钮，其中安装与升级（及卸载）失败重试改为经 `resolvePluginFailureRetry` 以对账后的当前插件卡片重新发起确认弹窗并按当前版本生成确认与成功提示（不再直接重放旧缓存请求），补齐前后端回归单测（`crates/runner/src/plugins/{mod,tests}.rs`, `apps/web/src/lib/api.ts`, `apps/web/src/components/PluginSettingsSection.tsx`, `apps/web/src/components/settings/{plugin-lifecycle-helpers.ts,PluginCatalogCard.tsx}`, `apps/web/src/styles/settings-sections.css`, `apps/web/test/plugin-lifecycle.test.ts`）。
- 重构 Web 插件扩展面板并完善非智能体插件管理体验：将 `PluginSettingsSection.tsx` 拆分为 `apps/web/src/components/settings/{plugin-catalog-model.ts,PluginCatalogToolbar.tsx,PluginCardViews.tsx}`（保留既有导出符号与 `SettingsPage`/`RunnerInsightsPanel` 调用面）；新增关键词搜索与分段类型筛选（全部/智能体/网关/工具，归一化 `acp`/`agent`、`gateway`、`tool` 并展示数量），为已安装与可用目录卡片补齐类型徽章；将能力标签判定由 `!== false` 收紧为严格 `=== true` 并在两类卡片展示显式能力标签，避免网关与工具插件误显示聊天能力；更新分区说明与卸载确认对话框为按类型区分的中文文案；新增官方/第三方/待确认（快照缺失不背书）插件仓库与来源信任标识；为 `.settings-plugin-footer` 与 `.settings-plugin-badge` 补充 `flex-wrap: wrap`、`gap` 与 `white-space: nowrap` 修复 390px 窄屏徽章挤压换行，并补齐回归单测（`apps/web/src/components/PluginSettingsSection.tsx`, `apps/web/src/components/settings/{plugin-catalog-model.ts,PluginCatalogToolbar.tsx,PluginCardViews.tsx}`, `apps/web/src/styles/{globals,settings-sections,settings-plugins}.css`, `apps/web/test/{plugin-catalog-marketplace,destructive-confirm}.test.ts`）。
- 全链路透传插件兼容性与来源元信息（Runner、共享契约、Gateway API 与 Web）：`PluginView` 与 `AgentPlugin` 新增可选字段 `minRunnerVersion`、`author`、`license` 与 `homepage`，`build_plugins_view` 在目录项上以当前有效仓库地址填充 `sourceUrl` 并区分已安装版本清单与目录目标版本的 `minRunnerVersion`（已安装插件仅读取本机清单声明，不再回退目录目标版本）；`validateRemotePluginsPayload` 补充字段长度上限（保持 32 键对象上限），`normalizePluginItem` 兼容 camelCase/snake_case 并仅接受 `http://`/`https://` 的 `homepage`；Web 端新增 `plugin-compatibility.ts` 防御式 SemVer 比较与 `PluginCardMeta.tsx` 卡片组件，展示兼容状态徽章、不兼容安装拦截与升级提示及作者/协议/主页/来源信息，同时将 `PluginSettingsSection.tsx` 控制在 800 行以内并补齐三端单测。
- 清理 Android 端 `AgentMonitorService.stopForegroundSafely` 中在 `minSdk = 26` 下不可达的 `Build.VERSION_CODES.N` 判断与 `@Suppress("DEPRECATION") stopForeground(true)` 回退分支，改为在 `runCatching` 内直接调用 `stopForeground(STOP_FOREGROUND_REMOVE)`（`apps/android/app/src/main/java/com/agentplatform/mobile/notify/AgentMonitorService.kt`）。
- Android 活跃会话、用量概览、切换列表和危险操作确认共用 Orca 组件，保留各入口的返回、刷新与选择行为。
- 补齐 Android 端插件操作（`SettingsPluginActions`、`AppDevicePluginActions` 与 `AgentGateway.performPluginAction`）的隔离 JVM 单元测试与契约加固：在 `SettingsPlugins.kt` 抽取内部 `PluginActionDispatcher` 接缝（保留 `AppController` 构造重载与现有界面签名）、按 Runner 作用域隔离的 `syncRunner`/卸载确认态辅助方法（切电脑清理状态、丢弃滞后回调、断线关闭卸载确认、重连清错并强制刷新目录）与 `resolveSettingsPluginRunnerState`，并全部接入 `SettingsSubScreens.kt` 与 `HostDetailScreen.kt` 真实入口（移除重复本地 `pendingUninstall` 状态并在确认时校验最新在线态）；在 `AppDevicePluginActions.kt` 抽取纯 Kotlin 内部执行器 `executePerformPluginAction` / `executeTogglePlugin`（`AppController.kt` 保持 800 行不变）；在 `AgentGateway.performPluginAction` 中对 `ok: false` 与缺失 `plugins` 数组抛出 `GatewayException`，并在 `GatewayErrors.kt` 补齐 `plugin_busy` 中文错误映射；新增 `SettingsPluginsTest.kt`（含确认卸载时电脑已离线路径与多宿主在线态解析）、`AppDevicePluginActionsTest.kt` 并扩展 `AgentGatewayTest.kt` 回环 `ServerSocket` 用例。
- 加固 Android 插件管理回执校验、错误码映射与宿主能力门禁：抽离 `PluginActionReceipts.kt` 严格校验 `performPluginAction`（须返回 `ok: true` 与显式 `plugins` 数组）和 `togglePlugin`（拒绝 `ok: false` 或缺少目标插件）并在 `RemoteFsActions.kt`/`AppDevicePluginActions.kt` 移除本地伪造切换；在 `GatewayErrors.kt` 补齐 `plugin_busy`、`plugin_request_conflict`、`plugin_toggle_failed`、`invalid_plugin_action`、`invalid_plugin_id`、`invalid_plugin_registry_url` 与 `remote_source_url_unsupported` 中文提示并在 `GatewayEndpoints.kt` 将 `plugin_busy`/`plugin_request_conflict` 标记为不可重试；为 `HostDevice` 与 `SessionWireFastParser` 补充可选 `plugins_v2` 解析（缺省保持 `null` 兼容现有宿主），新增共享 `PluginHostGate.kt` 接入设置与主机详情插件页以在离线、已撤销、已移除或不支持宿主上禁用操作并展示只读提示，同时补齐断线关闭卸载确认与重连清错重载及 JVM 单测。
- 修复 Android 多工作站插件管理跨设备串扰与全局回退问题：在 `SettingsPlugins.kt` 新增工作站作用域状态管理与共享解析辅助函数（`selectablePluginHosts`、`resolveSelectedPluginHost`、`resolveRunnerPlugins`、`rememberWorkstationPluginActions`），`SettingsPluginActions` 按 `runnerId` 隔离 `pendingAction`/`error`/`pendingUninstall` 并通过单调递增代际令牌丢弃切机或过期请求的迟到回调，移除无作用域的 `controller.togglePlugin` 回退分支；`SettingsScreen.kt` 移除跨会话共享的 `SettingsPluginActions` 实例，`SettingsPluginsSubScreen` 新增非吊销工作站选择器（展示 `deviceLabel` 与在线状态，默认选中首个在线工作站并保持用户选择），与 `HostDetailScreen` 共同严格按 `runnerId` 从 `pluginRunners` 或 `host.hello?.plugins` 解析插件列表、移除全局 `controller.state.plugins` 回退并在离线时禁用安装、启停、卸载与目录刷新；清理 `AppDevicePluginActions.kt` 与 `RemoteFsActions.kt` 中跨工作站改写所有快照的 `togglePlugin`/`syncToggledPluginRunners`，并补齐 `WorkstationPluginStateTest.kt` 单元回归测试。
- Android 主机详情与设置统一插件操作生命周期，按宿主隔离结果；网关和工具插件缺省时不再拥有智能体能力。
- 修复 `DurableHost` 命令路径吞掉宿主失活事件且残留旧会话状态的问题：在 `crates/runner/src/remote_journal/durable_host.rs` 抽取共享 `host_lost` 载荷构造（含 `code` 与 `host_generation`），为 `handle_inbound_command`、`handle_inbound_command_and_poll` 与 `handle_local_command`（新增 `remote_enabled` 参数）补齐宿主由存活转为失活边沿触发时的全量 `self.host.sessions()` 收敛持久化与 `host_lost` 帧写入；在 `crates/runner/src/remote_journal/commands.rs` 新增 `finish_local_command_with_events`，使 `handle_local_command` 的本地回执、受影响会话与 `host_lost` 帧在同一 SQLite 事务内原子提交；将 `handle_inbound_command_and_poll` 中 `self.host.poll().unwrap_or_default()` 改为显式错误分支并在同一事务内原子落盘 `receipt` 与 `host_lost`；同步更新 `remote_runner.rs` 与 `remote_host.rs` 调用方并在 `crates/runner/src/remote_journal/tests.rs` 补齐双会话宿主失活与写入失败后幂等重放回归单测。
- 抽取 `crates/runner` 共享 ACP 请求辅助模块 `crates/runner/src/remote_host/multi_request_acp_shared.rs`：保留 `handle_acp_request` 与 `handle_plugin_request` 独立路由，在 `MultiProviderTransport` 上统一 `turn/start` 提示参数解析、回合派发与失败清理/`turn/started` 缓冲（按原生 ACP 与插件参数化 `set_session_model`/`set_session_mode` 与错误前缀）、过期回合中断守卫与 `session_cancel`（保留原生 ACP 无 `interrupted` 与插件含 `interrupted` 响应形态）、`thread/unsubscribe` 四表清理以及 `thread/read`/`thread/resume` 线程载荷构建，并补齐单元测试（`crates/runner/src/remote_host/{mod,multi_request_acp,multi_request_acp_shared,multi_request_plugin}.rs`）。
- 完成 Claude 网关发现解耦 Stage 1 准备与隔离对等夹具（`crates/runner/src/claude_gateway/{discovery,discovery_tests,mod}.rs`、`crates/runner/src/collectors/{claude_app_server,execution}.rs`）：在 `discovery.rs` 抽离可注入路径/连通性与模型拉取的回退解析（`BuiltinMagpieFallback`、`ClaudeGatewayDiscoveryOutcome`、`resolve_claude_desktop_fallback_in`、`discover_magpie_provider_in`、`discover_claude_settings_env_in`）与统一调用点入口 `apply_claude_gateway_for_client`，在 A1/A3/P2 合并前继续保持内置 `discover_magpie_provider` 回退与非 Magpie 网关（CC Switch、`claude-settings`）及原生 Claude 会话行为不变，`has_local_magpie_config_in` 仅通过文件元数据探测本地非空 `providers.json` 而不打开或读取文件内容及任何 Magpie API Key，并补齐覆盖自定义 `anthropic` 地址、本机 `http://127.0.0.1:3425/v1` 回退、端点不可达与缺失插件迁移提示的隔离对等单测。
- 在 Runner、Android 与 Web 三端强制执行插件分类（`category`）与能力（`capabilities`）门禁，消除非会话类 `gateway` 插件与只读 `tool` 插件的泄漏面：Runner `probe_available_agents`（`crates/runner/src/remote_network/agent_probe.rs`）与本地仪表盘汇总（`crates/runner/src/web_server/dashboard_summary.rs`）排除 `category == "gateway"` 插件并为插件条目输出 `category` 字段；`query_plugin_metadata`（`crates/runner/src/plugins/runtime.rs`）对所有已启用插件无条件执行 `agenthub/probe`（含 `discover: false` 且 `launch: false` 的网关插件）并将 `resumable_default` 收紧为 `snapshot.available.unwrap_or(true) && record.manifest.capabilities.resume`；`handle_plugin_request`（`crates/runner/src/remote_host/multi_request_plugin.rs`）在 `thread/start`、`thread/resume` 与 `turn/start` 拒绝 `gateway` 插件，并在 `turn/start` 拒绝同时缺少 `launch`/`resume` 或对非活跃会话缺少 `resume` 的插件；Android `ModelCatalog.kt`（`launchableAgents` 与 `resolveAvailableAgents`）与 Web `useRemoteLaunch.ts` 同步排除 `gateway` 插件并严格校验 `launch` 能力，同时保持 `PluginCapabilities::default()` 不变以兼容既有 `agent` 插件，并补齐三端隔离夹具单测。
- CI 新增并行 `docker-checks` 任务（`.github/workflows/ci.yml`）：以锁定完整 40 位 SHA 的 `actions/checkout` 与 `actions/cache` 配合原生 `docker buildx` 从仓库根目录构建 `deploy/api.Dockerfile` 与 `deploy/web.Dockerfile`（`--load` 不推送仓库，按镜像独立缓存构建层），符合仓库 GitHub Actions 允许列表策略；启动临时容器对 API `/health` 与 Web `/manifest.webmanifest` 执行带 `--max-time 2` 超时的 HTTP 200 冒烟探测并在退出时强制清理容器；同步在 `AGENTS.md` 门禁清单补齐两个 Dockerfile 的本地构建命令。
- 扩展 CI `android-checks` 任务（`.github/workflows/ci.yml`）在单元测试基础上同步执行 `assembleDebug` 与 `lintDebug`，并在失败时通过 SHA 锁定的 `actions/upload-artifact` 上传 `lint-results-debug.*` 报告；同步更新 `AGENTS.md` 中的 Android 本地门禁命令。
- 为第三方 ACP 插件子进程实施严格环境变量白名单隔离（宿主边界凭据控制）：`AcpAppServer::start_with_options` 在插件隔离模式（`inject_gateway_env == false`，由 `spawn_plugin_server` 调用）下先执行 `Command::env_clear()`，仅按需透传宿主机最小 OS 白名单（`PATH`、`HOME`、`USERPROFILE`、`SYSTEMROOT`、`COMSPEC`、`TEMP`、`TMP`、`LANG`、`LC_*`，以及仅对 Node 进程透传 `NODE_PATH`）后再注入经校验的清单 `runtime.env`，同时保持官方非插件 `AcpAppServer::start` 既有环境继承不变；扩展 `is_forbidden_plugin_env_key` 大小写不敏感地拒绝 `NODE_TLS_REJECT_UNAUTHORIZED`、`NODE_EXTRA_CA_CERTS`、`SSL_CERT_FILE`、`SSL_CERT_DIR`、`HTTP_PROXY`、`HTTPS_PROXY`、`ALL_PROXY`、`NO_PROXY` 及任意 `AGENTHUB_*` 前缀，并更新与补齐合成环境变量单元测试（`crates/runner/src/collectors/acp_app_server/server.rs`, `crates/runner/src/plugins/security.rs`, `crates/runner/src/plugins/tests.rs`）。
- 在 Runner 插件安装器中实现零依赖 SemVer 2.0.0 `min_runner_version` 最低版本门禁：在 `crates/runner/src/plugins/types.rs` 新增确定性 SemVer 解析器与 `validate_min_runner_version`（支持 `MAJOR.MINOR.PATCH`、可选前导 `v`/`V` 前缀以与 Web 端版本解析保持一致、预发布优先级与 `+build` 语法校验，拒绝非法格式返回 `invalid_min_runner_version:<raw>`、版本不足返回 `runner_version_too_old: requires >= <required>, current <current>`、非法当前版本按 `invalid_runner_version:<current>` fail-closed 拦截）；在 `crates/runner/src/plugins/installer.rs` 的 `stage_from_registry_with_policy`（暂存下载前 fail-fast）与 `validate_staged_manifest`（覆盖仓库与本地目录安装）接入校验，并在 `crates/runner/src/plugins/tests.rs` 与 `crates/runner/tests/plugin_ecosystem.rs` 补齐单元测试与端到端回归测试。
- 修复 Claude Desktop 网关发现（`discover_claude_desktop_gateway_uncached`）与上游模型目录发现（`discover_active_upstream`）的回退优先级：将显式 `~/.claude/settings.json` 置于只读 Magpie 回退之前，避免隐式 Magpie 配置遮蔽用户显式配置；抽取内部 `DesktopDiscoveryContext`、`discover_claude_desktop_gateway_with` 与路径注入辅助函数并保留既有公开签名，补齐隔离临时目录单测（`crates/runner/src/claude_gateway/{discovery,tests}.rs`, `crates/runner/src/model_catalog/{discovery,tests}.rs`）。
- 为内置 Magpie 网关发现新增显式关闭开关 `AGENTHUB_DISABLE_BUILTIN_MAGPIE_DISCOVERY`（未设置时保持默认启用）与只读静态迁移提示 `MagpieMigrationNotice`：开启关闭门禁后，`discover_claude_desktop_gateway_uncached` 与 `discover_magpie_provider` 立即返回 `None`，不扫描 `~/.config/magpie/providers.json` 或 `%APPDATA%/magpie/providers.json`、不探测 `http://127.0.0.1:3425/v1`，也不读取或代管任何 API Key；环境变量、`configLibrary`、`host-creds`、`cc-switch`、`~/.claude/settings.json` 与原生会话保持不变；当关闭内置发现且未解析到其他网关时，`model_catalog` 在 `discover_active_upstream` 与 `agent_model_catalogs` 仅记录一次静态迁移提示，并补齐隔离临时目录单测（`crates/runner/src/claude_gateway/{discovery,mod,magpie_gate_tests}.rs`, `crates/runner/src/model_catalog/{discovery,static_catalogs,tests}.rs`）。
- 修复 Web 端共享输入框容器 `.remote-composer-card`（覆盖会话聊天 `RemoteComposer` 与新建启动 `RemoteLaunchComposer`）键盘聚焦无可见焦点环的问题（WCAG 2.2 SC 2.4.7 / SC 1.4.11，消除 Failure F78）：移除 `desktop-content.css` 中重复的 `.remote-composer-card`/`:focus-within` 及 `!important` 文本域轮廓屏蔽覆写；在 `07-composer-base.css` 新增 `.remote-composer-card:has(.remote-composer-input-wrapper textarea:focus-visible)` 容器焦点环（使用 `--cds-focus-ring-*` 令牌）与 `@media (forced-colors: active)` 高对比度兜底，并将内部 `textarea` 轮廓屏蔽收敛至 `@supports selector(:has(*))` 内以保留不支持 `:has()` 浏览器的回退焦点环；扩展 `apps/web/test/css-contrast.test.ts` 校验 `--cds-focus-ring-color` 亮/暗双主题对比度及样式层叠守卫（`apps/web/src/components/remote/styles/{07-composer-base,desktop-content}.css`, `apps/web/test/css-contrast.test.ts`）。
- 统一 Web 端语义徽章与代码块复制按钮的亮/暗双主题对比度令牌，确保默认、悬停与选中态均满足 WCAG 2.2 AA 文本（>= 4.5:1）与非文本边框（>= 3.0:1）对比度：在 `cds-tokens.css` 与 `tokens.css` 新增配对不透明背景、前景与边框令牌（`--cds-tag-*`、`--remote-code-header-*`、`--remote-code-copy-*`、`--remote-diff-badge-bg`、`--remote-badge-*`、`--remote-tool-running-*`）；将 `.remote-code-copy-btn` 移出通用按钮覆写并移除 `09-markdown.css`/`desktop-content.css` 中的硬编码 `#cbd5e1`/`#f8fafc` 与 `!important` 颜色锁；将审批差异徽章（`.remote-approval-diff-badge`、`.remote-diff-stat-add`/`.remote-diff-stat-del`）、Provider 选择标签（`.cds-select-tag`）、命令面板标签（`.remote-palette-tag`，移除 `color-mix()`）及运行中工具状态徽章（`.remote-tool-status.running`）迁移至配对语义令牌；扩展 `apps/web/test/css-contrast.test.ts` 补齐令牌对校验及按 `remote.css` 层叠顺序执行的组件样式表亮/暗主题对比度回归审计（`apps/web/src/components/cds-tokens.css`, `apps/web/src/styles/tokens.css`, `apps/web/src/components/remote/styles/{01-sidebar-shell,05-tool-cards,06-interventions,09-markdown,11-controls-responsive,15-ux-overhaul,desktop-content,desktop-sidebar}.css`, `apps/web/test/css-contrast.test.ts`）。
- 新增 `npm run test:hygiene` 脚本（`python3 -m unittest scripts/test_check_repo_hygiene.py`），在 CI `node-checks` 中于 `Check Repo Hygiene` 后自动运行仓库卫生检查脚本的 16 项单元测试，并同步更新 `AGENTS.md` 门禁清单（`package.json`, `.github/workflows/ci.yml`, `AGENTS.md`）。
- 为 SQLite `sync_events` 表新增覆盖索引 `idx_sync_events_observed_at(observed_at, device_id, sequence)`，将 `pruneSqliteExpiredData` 定期清理查询由全表扫描（`SCAN e`）优化为索引范围检索（`USING COVERING INDEX idx_sync_events_observed_at`），显著降低大数据量下的同步清理阻塞耗时，并补齐执行计划、清理语义与存量库自动建索引回归单测（`services/api/src/store-schemas.ts`, `services/api/test/sqlite-stores.test.ts`）。
- 抽取 `crates/runner` stream-json 会话共享进程传输 `StreamJsonProcess` 与 `validate_resume_session_id`（`crates/runner/src/collectors/stream_json_process.rs`）：统一子进程启动、管道与 `ChildJob` 绑定、60ms 启动探测、非阻塞消息排空、异常退出状态与脱敏 stderr 格式化及 `Drop` 清理；重构 `AntigravityProcessSession`（`crates/runner/src/collectors/antigravity/process.rs`）与 `ClaudeProcessSession`（`crates/runner/src/collectors/claude_app_server.rs`）内嵌该传输层，完整保留既有公开接口、错误变体、中文退出文案、`interrupt()` 副作用顺序及启动探测语义，并补充单元测试。
- Windows Runner 识别 Antigravity 桌面版自带的后台服务。没有独立 agy 且桌面服务离线时，新建、续接或发送才按需启动，退出时仅清理 Runner 自己启动的进程。
- Runner 透传 Claude Code 和 Codex 的原生下一条提示词建议，以及 Osmat ACP 的建议。建议绑定来源轮次，不进入对话正文。旧网关不接收建议正文，仍保持同步序号。
- 优化 Runner 会话发现和主循环目录更新。每轮只解析一次 Windows 系统目录，每批只读取一次已启用插件，逐条保留路径校验和插件前缀匹配。
- 修复 Runner 启动时一次回收全部 SQLite 空闲页，导致大日志库长期停留在 `daemon_starting` 的问题。每次打开最多回收 512 页，余量沿用运行时分批回收。事件保留规则不变。
- 修复本地状态探测排在会话读写之后导致宿主误判离线的问题。状态由主循环刷新，连接标志实时读取，主循环超过 25 秒没有进展或已退出时返回错误。
- 远端会话列表和详情统一校验设备、归属和宿主代次。离线或失效连接不再显示运行、等待输入、等待审批或交还中的旧状态，保留终态。
- 统一 Web 控制台全局快捷键注册表与面向用户的中文文案：新增 `apps/web/src/lib/console-shortcuts.ts` 集中定义并校验 `Ctrl+K`（快速切换命令面板）、`Ctrl+Shift+F`（展开侧边栏/抽屉并聚焦会话搜索）与 `Ctrl+B`（桌面收起/展开侧边栏），移除 `useRemoteSidebarState.ts` 中 `Ctrl+K` 内不可达的侧边栏搜索兜底，并在 `RemoteHeader.tsx`、`RemoteSidebar.tsx` 与 `remote-ux-helpers.ts` 统一从注册表渲染提示与 `<kbd>`；将 `PluginSettingsSection.tsx`、`DevicesSettingsSection.tsx`、`RemoteSidebarSelectors.tsx` 与 `RunnerInsightsUsageTab.tsx` 的未命名设备回退文案收敛至共享 `getDeviceLabel`（统一为 `电脑 · <shortId>`）；清理插件、设备、用量、连接设置、连接状态检测弹窗及退出远程托管确认对话框中的 `Runner`、`ACP`、`CLI`、`Cookie`、`/v1`、`/v3`、`x-user-id`、`Gateway 网关` 与 `历史候选` 等内部工程术语（连接状态检测异常仍保留 `HTTP ${res.status}` 诊断状态码），更新 `destructive-confirm.test.ts` 与 `plugin-settings-offline-recovery.test.ts` 并补齐 `console-shortcuts-and-copy.test.ts` 回归单测。
- 修复 Web 端七处 WCAG 2.2 Level A 无障碍缺陷（SC 4.1.2 / SC 1.3.1 / SC 2.1.1）：`ThinkingAccordion` 为非内嵌切换按钮接入 `getDisclosureAriaProps`，在 `.cds-thinking-body` 绑定 `id`、`aria-hidden={!isOpen}` 与 `inert={!isOpen}`，并在 `cds-tokens.css` 为折叠态 `.cds-thinking-body-inner` 补充 `visibility: hidden` 延时过渡；`AccountGate` 将 `<label htmlFor="account-password">` 移出 `.account-password-wrap` 置于 `.account-field` 同级以消除 `<label>` 内嵌切换按钮，并同步扩展 `account.css` 与 `account-desktop.css` 标签选择器；`AttentionQueue`、`RemoteSidebar`（保留静态 `aria-label="搜索会话"`）与 `RemoteFolderBrowserModal` 接入 `getDisclosureAriaProps` 与 `useId()` 目标关联；`RemoteFolderBrowserModal` 目录快捷按钮与 `RemoteHeader` 当前面包屑分别接入 `getCurrentItemAriaProps(..., "location")` 与 `getCurrentItemAriaProps(..., "page")`；`RemoteQuestionCard` 改为 `.remote-option-card` 容器包裹 `.remote-option-btn` 与同级 `ScrollableCodeRegion`（`as="pre"`、`label="选项预览"`）并同步调整 `06-interventions.css`、`desktop-content.css` 与 `10-mobile-layout.css` 选中/悬停样式，更新并扩展 `scrollable-code-region.test.ts` 与 `a11y-helpers.test.ts`。
- 新增共享无障碍滚动容器 `ScrollableCodeRegion`（`role="region"`、`aria-label`、`tabIndex={0}`、可选 `id` 透传以兼容披露控件 `aria-controls` 关联，以及 `.remote-scrollable-region`），解决 Web 远程控制台六处限高/横向溢出代码与差异面板无法通过键盘滚动的问题（WCAG 2.2 SC 2.1.1 / SC 2.4.7）：接入 `MarkdownView`（`.remote-code-pre`，语言感知标签）、`RemoteToolCard`（`.remote-option-preview`、`.remote-tool-output`）、`RemoteTurnDiffRollup`（`.remote-diff-rollup-body`，按文件路径命名）与 `RemoteApprovalCard`（`.remote-approval-command-box` 与 `.remote-approval-diff-body`），保持 `RemoteQuestionCard` 按钮内 `<pre className="remote-option-preview">` 非聚焦避免嵌套交互控件；在 `15-ux-overhaul.css` 补充使用 `--cds-focus-ring-*` 令牌的内缩 `:focus-visible` 焦点环（防 `overflow: hidden` 父容器裁切）及 `@media (forced-colors: active)` 高对比度兜底，并补齐单测（`apps/web/src/components/remote/{ScrollableCodeRegion,RemoteTurnDiffRollup,RemoteApprovalCard}.tsx`, `apps/web/src/components/{MarkdownView,RemoteToolCard}.tsx`, `apps/web/src/components/remote/styles/15-ux-overhaul.css`, `apps/web/test/scrollable-code-region.test.ts`）。
- 批量审查整合 14 项改进（`#55`、`#60`–`#70`、`#72`、`#73`）：
  - **Web 无障碍、交互与架构（`#55`、`#60`、`#64`、`#72`、`#73`）**：接入共享 `useRovingRadiogroup` 与 `useMenuKeyboard`（`Tab`/`focusout` 无抢焦退出与剪贴板焦点归位）并加固 `RemoteContextCapacity` 隐藏态监听清理（`#55`）；抽离侧边栏步进焦点交接辅助函数并补齐 AST CSS 层叠回归断言（`#60`）；抽取 `ConsoleEntryShell` 统一 `PanelPage` 与 `RemotePage` 入口骨架与登出流（`#64`）；为插件管理补齐离线 Runner 全操作禁用门禁、`SectionErrorBanner` 分离重试与 `InstalledPluginCard`/`getPluginBadgeState` 简洁徽章（`#72`）；新增共享 `aria-state.ts` 辅助函数为会话树、子代理分支与审批差异折叠补齐 `aria-current`/`aria-controls` 语义（`#73`）。
  - **Gateway API 与 Remote v3 代际隔离（`#61`、`#63`、`#69`）**：`syncPrivilegedBindingsInSqlite` 改用预加载 `hubToNative` 映射与 `nativeCounts` 引用计数消除逐条查询并在同 provider 重绑时驱逐旧 `native`（`#61`）；新增 `remote_commands_runner_receipt_seq` 部分索引与内存 `runnerReceiptedCounts` 计数避免高频全表 `COUNT(*)`（`#63`）；Runner `host_lost` 帧携带 `host_generation`，Gateway 丢弃过期代的 `ready`/`host_lost` 且跳过无效队列推进与 FCM 推送（`#69`）。
  - **Runner 性能与去重重构（`#62`、`#65`、`#66`）**：`enforce_projected_frame_cap` 复用已序列化 JSON 并按字节增量剥离快照图片（`#62`）；抽离共享 `streaming_turn.rs` 统一 Antigravity 与 Claude 的流式回退与 `turn/interrupt` 处理（`#65`）；合并 `digest.rs` 与 `cold_rollup_digest.rs` 聚合器至 `digest_agg.rs`（`#66`）。
  - **CI、卫生门禁与 Android v35（`#67`、`#68`、`#70`）**：移除 CI fork 跳过条件并加固 `persist-credentials: false`（`#67`）；新增零依赖 `scripts/check-repo-hygiene.py`（UTF-8 无 BOM、纯 LF 与 8 处清单版本同步）并接入 CI 与 pre-commit（`#68`）；新增 Android API 35 `values-v35`/`values-night-v35` 主题移除已弃用 `statusBarColor`/`navigationBarColor`（`#70`）。

- 修复桌面侧边栏步进缩放按钮 `.remote-sidebar-resize-btn` 的样式层叠回归：在 `desktop-sidebar.css` 两处 `.remote-console :where(button:not(...))` 排除列表同步补入 `.remote-sidebar-resize-btn`，恢复 WCAG 1.4.11 `var(--remote-control-border)` 边框对比度与不透明悬停背景；在 `01-sidebar-shell.css` 为 `.remote-sidebar-resize-controls` 补充 `pointer-events: none`（按钮显式 `pointer-events: auto`）避免 4px 缝隙拦截拖拽；`RemoteSidebar.tsx` 边界焦点交接传 `{ preventScroll: true }`，并补齐 CSS 层叠回归单测（`apps/web/src/components/remote/styles/{desktop-sidebar,01-sidebar-shell}.css`, `apps/web/src/components/remote/RemoteSidebar.tsx`, `apps/web/test/css-contrast.test.ts`）。
- 修复 Web 端共享选择器 `Select` 与命令面板 `RemoteCommandPalette` 的无障碍语义与移动端模态焦点管理：将 `Select` 的 `id`、`role="listbox"`、`aria-label` 与 `aria-activedescendant` 下沉至 `.cds-select-options-scroll`，使移动端头部关闭按钮、筛选输入框与空态提示（`role="status"`）移出 `listbox` 且 `aria-controls` 精确指向同级选项列表；移动端底部抽屉补充 `role="dialog"`、`aria-modal="true"`、`aria-labelledby` 并接入共享 `useDialogFocus`（默认将初始焦点置于当前活动选项而非头部关闭按钮，方向键/`Home`/`End` 同步移动选项焦点以保持 `Enter`/`Space` 与可视高亮一致，同时为 `.cds-select-sheet-backdrop` 标记 `data-dialog-inert-ignore="true"` 以在后台 `#root` 置为 `inert` 时保留遮罩点击关闭，且与父级 `SettingsPage` 模态嵌套共用引用计数）；为 `RemoteCommandPalette` 每个 `.remote-palette-section` 补充 `role="group"` 与指向 `.remote-palette-section-title` 的 `aria-labelledby`，并在无结果时将 `.remote-palette-empty` 以 `role="status"` 渲染在 `listbox` 之外，补齐无障碍单测（`apps/web/src/components/Select.tsx`, `apps/web/src/components/remote/RemoteCommandPalette.tsx`, `apps/web/test/select-palette-a11y.test.ts`）。
- 为 Web 端桌面侧边栏分隔条补齐单点步进缩放按钮（满足 WCAG 2.2 SC 2.5.7 Dragging Movements 与 SC 2.5.8 Target Size Minimum）：`sidebar-resizer.ts` 新增纯函数 `stepSidebarWidth` 并从 `useSidebarResizer` 暴露 `narrowSidebar`/`widenSidebar` 回调，经 `useRemoteSidebarState` 与 `RemoteConsole` 透传至 `RemoteSidebar`；在桌面展开态将拖拽分隔条与同级 `role="group"` 按钮组（`aria-label="调窄侧边栏"` / `aria-label="加宽侧边栏"`，独立于 `role="separator"` 与侧边栏顶栏）并列呈现，触及最小/最大宽度时禁用对应按钮并在聚焦态交接焦点至兄弟按钮，样式接入 `--a11y-target-min`（24×24px）且移动端隐藏，补齐单测与目标尺寸守护（`apps/web/src/lib/sidebar-resizer.ts`, `apps/web/src/components/RemoteConsole.tsx`, `apps/web/src/components/remote/{useRemoteSidebarState.ts,RemoteSidebar.tsx}`, `apps/web/src/components/remote/styles/{01-sidebar-shell,10-mobile-layout}.css`, `apps/web/test/{aria-hooks,a11y-helpers,css-target-size}.test.ts`）。
- 完善英文/中文 README 与 `llms.txt`/`llms-full.txt` 的首次使用入口：明确 Release 下载、SHA-256 核验、本机 `web` 已启动 daemon、远端网关绑定与自托管安全配置；移除无法顺序执行的 `web && daemon` 示例。

- 新增远程桌面推流通道（`services/api/src/remote-desktop-stream.ts`）：`GET /v3/remote/runners/:runner/desktop/stream` 以长响应持续下发带长度前缀的视频记录，`POST .../desktop/stream/:stream` 批量回传确认、画质配置与鼠标键盘输入，带 `id` 的输入由 Runner 回报执行结果；Runner 凭一次性票据另开 `/v3/remote/media` WebSocket 承载画面，不再与会话事件共用连接。观看端积压超过 512 KiB 时丢弃增量帧并请求关键帧，每 15 秒复核访问权限，设备吊销立即断流；带会话 Cookie 的浏览器打开画面流时，与写操作一样校验 `Origin`/`Referer`；未声明 `desktop_stream` 能力的 Runner 返回 `501`。
- Windows Runner 新增 `desktop_stream`（`crates/runner/src/remote_network/desktop_stream/`）：整屏以 DXGI Desktop Duplication 截取、GPU 缩放并转 NV12，经 Media Foundation 编码 H.264（硬件编码器优先，微软软件编码器兜底；`mfplat.dll` 运行时加载，缺失时返回 `h264_encoder_unavailable`）；单窗口、RDP 与旋转屏走 GDI 逐像素比对，不再抽样判断画面是否变化。按确认延迟自适应码率与分辨率，拥塞时在编码前跳帧；鼠标键盘经画面连接直达，断线时自动释放仍按住的鼠标键。`windows` crate 改为 Windows 目标常驻依赖。
- 优化 Windows 桌面推流在 GPU 无法转换时的 CPU 缩放（`desktop_stream/convert.rs`、`capture_win.rs`）：先整行累加再按列平均，并复用回读纹理，缩放结果不变，1600×1200 缩到 1280 宽的读取加转换由约 18 毫秒降到约 11 毫秒。
- 修复微软软件 H.264 编码器在画面复杂、目标码率过低时输出反而数倍超出目标（`desktop_stream/encode_win.rs`）：发现持续超发时提高给编码器的码率并重建一次，画面变简单后逐步回到请求值；长时间低码率后再次累积超发时也会重建，重建无效则不再重复；硬件编码器不受影响。帧率改变时同样重建编码器，不再沿用旧帧率的媒体类型与时间戳。编码器初始化中途失败时也会关闭，不再占用显卡的编码会话。确认链路没有排队前只允许约 96 KB 在途，排队超过 0.5 秒时码率直接减半，减少慢网络上的积压；光标闪烁等 200 kbps 以下的更新不再当成运动；放大重发后编码器逐步补清画面的流量也不算运动。编码占用超过 90% 的可用时间（扣除截图耗时，等待屏幕刷新仍算空闲）才缩小画面，且只缩到编码上限；占用降下来后（包括只有光标闪烁时）按余量恢复，编码仍吃紧的低流量运动不会让它反复放大。
- 改善 Windows 桌面推流的弱网流畅度（`desktop_stream/rate.rs`）：降低分辨率的等待由 4 秒缩短为 1 秒；放大后链路承受不住时，下次放大的等待逐次加倍，最长 32 秒；目标码率低于 400 kbps 时改用 480 宽，并同时降到 30 帧/秒。画面安静 3 秒后（只有光标闪烁也算）放大重发一次，避免弱网过后小字一直模糊；每次安静只重发一次，等待时间不随运动时的放大失败而延长，重发后恢复原码率，再次运动时不会压垮慢链路。
- 修复单测 `a_publish_reaches_every_subscriber_with_a_newer_version` 偶发失败：其他并行单测在同一总线上先发布时，不再误判为版本未更新（`crates/runner/src/live.rs`）。
- 修复单窗口推流时目标窗口无响应会卡住推流线程、无法松开鼠标键或断开（`desktop_stream/background.rs`、`capture_win.rs`、`gdi_win.rs`）：GDI 截图移到独立线程，截图没有返回时仍能处理输入和断线；窗口 100 毫秒内没有回应时跳过这次截取，保留上一帧画面。
- 修复网关再次索取命令编号冲突的拒绝回执时 Runner 断开远程连接（`remote_journal/commands.rs`）：现在按序号重发同一条拒绝回执。
- 回放命令回执时保留重放标记、命令编号与结果，但不重放旧会话绑定。Web 收到重放回执仍对账，不恢复已交还的控制权。
- 新增受版本控制的 `.githooks/pre-commit` 本地提交前守卫脚本与 `npm run setup:hooks` 激活脚本，并在 `AGENTS.md` 补充启用说明与干净工作区提交提示；以 `git -c core.quotepath=false` 读取暂存路径，按需触发 `scripts/check-line-limits.py`（依次探测可用 Python 3：`python3`/`python`/`py -3`，兼容 Windows 商店占位别名）、`npm run format:check` 与 `cargo fmt --all --check`，缺少所需工具链时直接报错阻断提交（`.githooks/pre-commit`, `package.json`, `AGENTS.md`）。
- 抽取 Web 远程输入框共享附件列表、附加菜单与剪贴板粘贴辅助模块：新增无状态 `RemoteAttachmentList`（`apps/web/src/components/remote/RemoteAttachmentList.tsx`）、支持 `extraMenuItems` 插槽的 `RemoteAttachMenu`（`apps/web/src/components/remote/RemoteAttachMenu.tsx`，统一 `useMenuKeyboard` 与三项主菜单图标/ARIA 语义）及共享 `remote-clipboard.ts`（统一 `image/*` MIME `+` 后缀安全解析与可选 8192 字符 `.txt` 转换/聚焦/文案参数）；重构 `RemoteComposer.tsx`、`RemoteLaunchComposer.tsx`（保留 `pasteFromLaunchClipboard` 与 `LaunchClipboardPasteDeps` 导出）及 `useRemoteComposer.ts` 消除约 240 行重复实现，并更新 `apps/web/test/aria-hooks.test.ts` 的共享菜单 ARIA 断言与剪贴板单测。
- 远端历史含图片、命令只剩附件标签时，按图片名、数量和正文匹配同一轮次的用户消息，避免重复显示。
- 清理 `apps/web/src/lib/` 下 13 个纯 re-export 兼容垫片（`remote-transcript-events.ts`、`markdown-math.ts`、`markdown-blocks.ts`、`chat-viewport-stage.ts`、`thinking-content.ts`、`remote-transcript-fold.ts`、`remote-types.ts`、`remote-session-preload.ts`、`remote-insights-client.ts`、`remote-sse-sync.ts`、`stream.ts`、`remote-session-state.ts`、`remote.ts`，共 145 行）：将 `apps/web/src/` 与 `apps/web/test/` 中 58 个文件的导入统一迁移至 `@xiaoran7/agenthub-remote-core/{chat-ux,fold,cache,transport}` 及 `remote-client.ts`（`remoteRequest`），保留承载 Web 专属逻辑的 `remote-client.ts` 与 `session-tree-helpers.ts`，消除同仓双轨重导出漂移风险。
- Web 与 Android 的"拒绝并提意见"按真实命令编号等待 Runner 的 `resolve_approval` 接受回执，网关 HTTP 202 仅表示入队。未确认时保留意见，避免抢发或重复提交；回合失败后也能发送已确认的反馈。Web 跟进发送失败时保留附件和重试状态；Android 队列不可用时可复制、重试或追加到现有草稿，高风险审批仍需二次确认。不改变线协议。
- 成功交还远端会话时，同步移除该会话的待审批和待提问；旧代次或已有更新命令的重放回执不清理新状态。
- 为 Web 与 Android 高风险或含代码变更的审批请求补齐会话内完整审查门禁：新增共享判定规则（`apps/web/src/lib/approval-review.ts`、`apps/android/app/src/main/java/com/agentplatform/mobile/data/ApprovalReviewPolicy.kt`），当 `risk_level`/`riskLevel === "high"`、`diff` 非空或后台推送缺失风险元数据时要求进入会话审查；Web 端 `AttentionQueue.tsx` 为每条待审批项展示与 `RemoteApprovalCard.tsx` 一致的风险徽章，对需完整审查项将行内 "批准" 替换为跳转会话的 "查看详情" 按钮并保留 "拒绝" 与低风险无差异项的一键批准；Android 端 `AttentionQueueCard`（覆盖 `ActiveSessionsScreen`、`AgentHubScreens` 与 `QuickSessionSwitcherSheet`）同时展示 `toolName` 与风险徽章并对需完整审查项路由至会话详情；会话内 `ApprovalCard` 并排展示 `toolName` 与风险徽章、对高风险或含差异项默认展开详情与 `DiffPreview` 并为高风险批准增加两步确认；`AgentNotifications.postApproval` 接收 `riskLevel`/`hasDiff`（由 `SessionNotificationMonitor` 透传，`FcmPushManager` 在缺失风险元数据时按 fail-closed 处理），在需完整审查时于标题标注高风险、移除通知栏行内 "批准放行" 并提供跳转会话的 "查看详情" 动作，补齐 Web 与 Android 回归单测。
- 统一 Web 控制台高危操作二次确认与插件卸载视觉隔离：在 `RemotePage` 与 `PanelPage` 中将侧边栏 "退出" 按钮接入 `LogoutConfirmBottomSheet`（与设置页保持一致，且不增加 `RemoteConsole.tsx` 行数）；在 `AccountSettingsSection` 中为单条会话 "撤销" 与 "撤销其他会话" 接入共享 `Confirm` 对话框，按当前会话、其他单条会话与批量其余会话（含数量）展示差异化中文提示并传递在途 `busy` 状态；在 `PluginSettingsSection` 中为插件 "卸载" 接入同时冻结目标 Runner（`runnerId`、`runnerLabel`、`pluginId`、`pluginName`）的共享 `Confirm` 对话框与在途 `busy` 保护，确认执行严格绑定已捕获 Runner 且在实时在线状态刷新切换/失效时自动取消并提示重新确认，并通过 `.settings-plugin-actions` / `.settings-plugin-danger-zone` 分隔线与留白将 "卸载" 与 "停用/启用" 按钮视觉隔离，补齐回归单测（`apps/web/src/pages/{RemotePage,PanelPage}.tsx`, `apps/web/src/components/settings/AccountSettingsSection.tsx`, `apps/web/src/components/PluginSettingsSection.tsx`, `apps/web/src/styles/settings-sections.css`, `apps/web/test/destructive-confirm.test.ts`）。
- Web 交还、恢复和新建会话统一核对导航代次。切走又返回、并发连接或失败后的延迟刷新，不再清掉用户后来选中的会话。
- 统一 Web 端桌面侧边栏收起态 `inert`/`aria-hidden`/`visibility: hidden` 与焦点交接，并补齐账户头像上传控件 `:focus-visible` 焦点环：`RemoteSidebar` 按 `isSidebarHidden = isMobile ? !mobileDrawerOpen : sidebarCollapsed` 统一设置 `<aside id="remote-sidebar">` 的 `aria-hidden` 与 `inert`、`01-sidebar-shell.css` 为 `.remote-sidebar.collapsed` 补充 `visibility: hidden`；桌面端收起/展开按钮与移动端菜单按钮补齐 `aria-controls="remote-sidebar"` 与 `aria-expanded` 披露语义；`useRemoteSidebarState` 通过 `collapseSidebarBtnRef`/`expandSidebarBtnRef` 在桌面用户主动切换时经 `requestAnimationFrame` 交接焦点（且不干扰初始 `localStorage` 收起态挂载、`Ctrl+K` 搜索聚焦与移动端 `useDialogFocus`）；`settings-layout.css` 新增 `#accountAvatarInput:focus-visible + .account-avatar-input-label` 2px 焦点环及 `@media (forced-colors: active)` 兜底，并补齐无障碍单测（`apps/web/src/components/remote/{RemoteSidebar,RemoteHeader,useRemoteSidebarState}.ts*`, `apps/web/src/components/RemoteConsole.tsx`, `apps/web/src/components/remote/styles/{01-sidebar-shell,desktop-sidebar}.css`, `apps/web/src/styles/settings-layout.css`, `apps/web/test/a11y-helpers.test.ts`）。
- 修复宿主失活（`host_lost`）或离线断连后时间线活动组仍停留在运行中状态的问题：从 `packages/remote-core/src/remote-transcript-events.ts` 拆出 `remote-transcript-settle.ts` 收口辅助模块，在 `foldEventsInto` 处理顶层 `host_lost` 帧以清空当前轮次、闭合未结束 `<thinking>` 并将全部运行中工具（含后台命令）收敛为 `failed` 与中断说明（保留普通 `turn/completed` 对后台任务的延续语义）；在 `RemoteTimeline.tsx` 中结合 `session.online` 与 `connected || isReadOnlyExternal` 门控活跃思考、流式消息及活动组/工具卡片运行态（保留只读外部实时观看），在 `RemoteActivityGroup.tsx` 与 `RemoteToolCard.tsx` 新增 `allowLiveRunning` 属性并统一将离线未结算运行态及未闭合思考项展示为 `state-unknown`（"状态未知"）以区分已确认完成（不修改原始工具或思考状态，`05-tool-cards.css` 补充 `.remote-tool-status.unknown` 样式），同步补齐 `remote-core` 与 `apps/web` 折叠/展开及 `RemoteTimeline` 调用侧回归单测。
- 工作站离线时，Web 隐藏后台任务与实时计划动画；宿主失活后结束自动重试并清空旧计划，保留失败原因。
- 优化 Web 端折叠活动分组渲染性能：`RemoteActivityGroup` 改为仅在 `open === true` 时按需挂载 `div.remote-activity-group-body` 及其内部 `RemoteToolCard` / `ThinkingAccordion`，折叠态仍保留 `<summary>` 摘要文案、运行状态徽章、实时工具提示与外部 `RemoteTurnDiffRollup`，消除会话初次加载与切会话重挂载时对隐藏工具卡的同步解析与 DOM 开销，并新增回归单测（`apps/web/src/components/remote/RemoteActivityGroup.tsx`, `apps/web/test/remote-activity-group.test.ts`）。
- 移除 `apps/web/src/components/remote/useRemoteAuxiliarySync.ts` 中重复注册的无防抖 `document` `visibilitychange` 监听与未使用的 `refreshSessionDetail` 参数，由 `useRemoteSync` 统一以 500 ms 防抖协调切回标签页时的刷新；在 `packages/remote-core/src/stream.ts` 为 `onChange` 补充可选 `StreamChangeMeta`（仅在携带正数 `after` 游标重连成功时标记 `replayableReconnect: true`），`useRemoteSync` 仅对该类可回放重连启用 `createWakeReconnectGuard` 去重（活跃 SSE 健康时跳过详情请求，有游标 stale 重连时 `/v3/remote/sessions` 与 `/v3/remote/sessions/:runner/:hub` 各仅发 1 次；`after=0` 空游标重建、HTTP `400` 重置、游标回退、SSE 掉线及唤醒 HTTP 失败仍保留补偿校准），补齐回归单测（`packages/remote-core/src/stream.ts`, `apps/web/src/lib/stream.ts`, `apps/web/src/components/remote/{useRemoteAuxiliarySync,useRemoteSync}.ts`, `apps/web/test/{remote-visibility-sync,stream}.test.ts`）。
- 统一洞察面板（`RunnerInsightsPanel`）电脑范围选择器并消除嵌入插件页重复下拉框与回弹缺陷：在 `capabilities` 与 `plugins` 单电脑标签页隐藏顶栏 `全部电脑汇总` 选项并将 `<select>` 绑定到实际展示的 `effectiveSingleRunner`（无可用电脑时禁用并提示 `暂无可用电脑`），切回 `usage` 标签页自动恢复 `全部电脑汇总` 且已选定的单台电脑在标签页间保持同步；新增 `reconcileInsightsRunnerScope` 在电脑列表变化时仅协调已失效的显式选择（保留用户主动选择的 `all`，空列表时回退至 `all`），避免移除/吊销已选电脑后跨页选择与用量取数不一致；在 `RunnerInsightsCapabilitiesTab` 顶栏展示当前查看电脑名称与在线/离线状态（无电脑时展示 `未选择电脑`）；为 `PluginSettingsSection` 补充受控模式（`controlledRunnerId` / `hideRunnerPicker`）隐藏嵌入态重复的 `目标电脑` 下拉框并保留 `刷新目录` 与离线禁用提示，同时修复非受控模式下 `preferredRunnerId` 同步逻辑避免用户切换电脑时被强行弹回，保持独立 `SettingsPage` 体验不变；抽离 `apps/web/src/components/settings/plugin-settings-helpers.ts` 保持单文件低于 800 行，并补齐 `apps/web/test/runner-insights-scope.test.ts` 回归单测。
- 补齐 Runner 洞察用量页分段切换与图表数据表无障碍支持：新增共享 `SegmentedToggleGroup`（`role="group"`、`aria-label`、`aria-pressed`）替换 `RunnerInsightsUsageTab` 内消耗趋势指标与活跃热力图时间范围切换按钮（保留统计周期与能力分类既有 `role="tablist"`），移除 16 天/20 周热力图容器的 `role="img"` 改为 `role="region"` 并通过 `aria-describedby` 关联随 `period`/`metric`/`heatRange` 动态更新的文字摘要；为趋势图与热力图卡片新增键盘可展开的语义化 `<table>`（含 `<caption>`、`<th scope="col">`、`<th scope="row">` 与限高滚动容器）及标准/高对比模式 `:focus-visible` 焦点环，并补充无障碍单测（`apps/web/src/components/remote/{SegmentedToggleGroup,RunnerInsightsChartTable,RunnerInsightsUsageTab}.tsx`, `apps/web/src/components/remote/styles/14-runner-insights-a11y.css`, `apps/web/src/components/remote.css`, `apps/web/test/runner-insights-a11y.test.ts`）。
- 优化 GitHub Actions CI（`.github/workflows/ci.yml`）：新增顶层 `concurrency` 配置以在 PR 推送新提交时自动取消旧运行（`main` 分支 `push` 保持不取消）；在 `rust-checks` 中安装 `gcc-mingw-w64-x86-64` 并直接强制执行 `cargo check --workspace --target x86_64-pc-windows-gnu`；在 `android-checks` 中将 `actions/setup-java` 升级至锁定 SHA 的 v5 并启用内置 `cache: "gradle"` 缓存 Gradle 依赖与 Wrapper，符合仓库 GitHub Actions 允许列表策略。
- 清理 `crates/runner` 未使用的遗留一次性会话启动接口 `run_agent_session_start_streaming` 及其单测断言块，并将 `crates/runner/src/collectors/mod.rs` 中的 `pub use execution::*;` 收紧为显式导出（保留 `NO_TURN_TIMEOUT` 与 `run_agent_session_turn_streaming` 对外导出及内部辅助项），避免通配符重导出掩盖 `dead_code` 告警并降低 `execution.rs` 行数（`crates/runner/src/collectors/{execution,mod,tests}.rs`）。
- 抽取 `crates/runner` 交互式采集器共享 stdio 传输辅助模块 `crates/runner/src/collectors/stdio_transport.rs`（`pub(crate)`）：统一 stdout 有界 JSON 行读取（支持 ACP 跳过非 `{` 行选项并调用 `remote_host::wake::notify`）、stdin JSON 行写入 `write_json_line` 与带 8192 字节 UTF-8 截断、路径脱敏及 512 字符上限的 `StderrCapture`，替换 `claude_app_server.rs`、`antigravity/process.rs`、`acp_app_server/server.rs` 与 `codex_app_server.rs` 中的重复实现，移除 `read_protocol` 与 `read_acp_protocol`，保持所有公开接口、错误语义、WebSocket 帧写入与 `Drop` 清理顺序不变，并补齐单元测试。
- 为 Web 远程控制台懒加载弹窗补齐加载骨架与局部错误隔离：新增共享 `LazyModalShell` 组件及样式（`apps/web/src/components/remote/LazyModalShell.tsx`、`apps/web/src/components/remote/styles/18-lazy-modal-shell.css`），将 `RemoteConsoleModals` 中的 `SettingsPage` 与 `RunnerInsightsPanel` 统一包裹在弹窗级 `ErrorBoundary` 与 `Suspense` 骨架内；加载态提供可随时通过关闭按钮或 `Escape`（含 IME 组合态守卫）取消的 `role="dialog"` / `role="status"` 骨架屏，分包加载失败或渲染异常均隔离在弹窗 `role="alert"` 恢复卡片内而不触发整页 `ConsoleErrorBoundary`、保持当前会话与未发送草稿不丢失，提供重建 `React.lazy` 导入的"重试加载"、"关闭"（重置边界状态）与"刷新页面"兜底，并补齐单测（`apps/web/test/lazy-modal-shell.test.ts`）。
- 修复鉴权入口与设置页请求失败时的加载态卡死与无重试死胡同：`AccountGate` 将隐式 `boolean | undefined` 替换为显式 `loading | error | ready` 状态机（新增 `AccountBootstrapState.tsx`），`fetchAuthStatus` 失败时展示带 `role="alert"` 与重试按钮的异常面板而不再回退至登录表单；新增共享 `SectionErrorBanner` 组件与样式并在 `AccountSettingsSection`、`AuditSettingsSection`、`DevicesSettingsSection` 与 `SettingsPage` 中于 `finally` 清理加载态、停止吞掉 `fetchDevices` 异常、忽略过期响应并提供就地重试，同时保留设备列表已有数据时的静默后台轮询，补齐单测（`apps/web/src/components/{AccountGate,AccountBootstrapState,SettingsPage}.tsx`, `apps/web/src/components/settings/{SectionErrorBanner,AccountSettingsSection,AuditSettingsSection,DevicesSettingsSection}.tsx`, `apps/web/src/styles/{account,globals,section-error-banner}.css`, `apps/web/test/auth-settings-error-recovery.test.ts`）。
- 消除 Web 端首次配对电脑的欢迎页与侧边栏死胡同：为 `SettingsPage` 新增可选 `initialSection`（直达目标分区并在移动端直接进入 `"detail"` 视图），新增 `useSettingsModal` 支持首屏 `?settings=<section>`（如 `?settings=devices`）直链打开并使全链 `onOpenSettings` 支持可选目标分区（默认 `"appearance"`，同时将 `RemoteConsole.tsx` 控制在 800 行以内）；`RemoteWelcome` 区分零已配对设备（展示首次配对引导卡片与 `"配对电脑"` 主按钮替代禁用输入框）与已配对均离线（展示离线恢复提示与 `"查看设备状态"` 快捷入口）；`RemoteSidebarSelectors` 空设备菜单补齐可键盘导航的 `"配对电脑"` `menuitem`，`RemoteSessionTree` 零设备空态替换为配对文案与 `"配对电脑"` 按钮，并补充回归单测（`apps/web/src/components/{SettingsPage,RemoteConsole}.tsx`, `apps/web/src/components/remote/{useSettingsModal.ts,RemoteConsoleModals.tsx,RemoteSidebar.tsx,RemoteSidebarSelectors.tsx,RemoteSessionTree.tsx,RemoteWelcome.tsx}`, `apps/web/src/components/remote/styles/{01-sidebar-shell,17-inline-launch}.css`, `apps/web/test/device-pairing-deeplink.test.ts`）。
- 抽取通用 `PendingRpcBroker<TResult, TMeta>`（`services/api/src/pending-rpc-broker.ts`）统一管理在途 Runner RPC 映射、O(1) `runnerCounts` 并发计数、`timer.unref?.()` 超时回收与同步/异步错误模式，将 `PendingFsCommandBroker`、`PendingHostRpcBroker`、`PendingInsightsCommandBroker` 与 `PendingPluginCommandBroker` 重构为薄门面并完整保留既有构造签名、错误码、静默/拒绝取消及领域校验语义，同步补齐单测（`services/api/src/{pending-rpc-broker,remote-fs,remote-host-rpc,remote-insights-cache,remote-plugins}.ts`, `services/api/test/pending-rpc-broker.test.ts`）。
- 安全依赖更新（`#10`）：锁定 `rustls` 0.23.49 与 `rustls-webpki` 0.103.17。回环证书测试显式指定工作区已有的 ring 后端和默认安全协议，仅在该测试记录 ring 提供器的弃用提示，不改变生产连接。
- 安全依赖更新（`#9`、`#11`）：升级 `semver` `7.8.5 -> 7.8.6` 与 `cookie` `0.18.1 -> 0.18.4`。
- 修复 `crates/runner` 两处并行单测共享全局缓存的竞态：`web_server::dashboard::build_cached_dashboard_payload_with_store_ready` 改为接收显式 `cache` 引用，使 `dashboard_cache_clears_ghost_sessions_once_store_is_ready_and_empty` 使用局部隔离缓存而不再被其他并行路由测试的 `invalidate_dashboard_summary_cache()` 清空；`claude_gateway::tests` 中共享 `UPSTREAM_MODELS_CACHE` 的两条单测改用模块级互斥锁串行执行，避免并发清缓存导致偶发命中失败。
- 修复 `crates/runner/src/conversation/loader.rs` 中 `codex_path_index` / `claude_path_index` 在并发访问不同根目录时因缓存根目录被切换但 `fresh_index == true` 而跳过磁盘回退扫描的竞态，消除并行单测下偶发返回空转录的问题。
- 优化 `@xiaoran7/agenthub-remote-core` 流式工具增量折叠性能：在 `ConversationFold` 新增 `toolAliasesById`（于 `buildConversationItems` 初始化并在 `continueFold` 延续），在 `foldEventsInto` 经 `runningToolsByTurn`/`runningToolsByCmd` 绑定次级 ID 时登记别名键；将 `mutableItem` 克隆冻结工具项时的全量 `fold.byId` 线性扫描（O(M)）替换为按 `toolAliasesById` 精确更新（O(k)，仅当 `fold.byId.get(aliasKey) === target` 时替换以防误覆写复用键），并将纯事件条目解析辅助抽离至 `remote-transcript-item-helpers.ts` 保持源码行数低于 800 行上限，补齐流式输出增量、别名跨克隆查找与非全表扫描回归单测（`packages/remote-core/src/{remote-transcript-events,remote-transcript-fold,remote-transcript-item-helpers}.ts`, `packages/remote-core/test/fold-edge-cases.test.ts`）。
- 优化 `@xiaoran7/agenthub-remote-core` 实时流式合并、折叠前缀校验与会话分组性能：新增内部 `remote-event-lineage.ts` 模块以 `WeakMap` 为每次 `mergeMonotonicEvents` 结果挂载不可变且严格限深（`MAX_LINEAGE_HOPS = 64`）、不持有历史事件/消息强引用的 `AppendLink`/`ItemPrefixLink` 血缘链（不跨调用复用节点，天然隔离 React StrictMode 双调分支），在严格递增且无非空 `history/snapshot` 时走 O(batch) 单调追加快路径并跳过 `seenCursors` 与 `trimSupersededEvents` 全量扫描；在 `foldWithCache` 与 `resumableFold` 中以共享 `isVerifiedEventPrefix` 替代全量线性前缀扫描并辅以 O(1) 边界哨兵校验；为 `groupConversationItems` 增加按 `ConversationItem` 引用校验文本的单条解析缓存、`WeakMap` 同引用直接复用与按血缘槽位去重更新的已完成分组前缀复用，并始终通过 `.slice()` 返回新外层数组防调用方污染缓存，补齐 StrictMode、边界哨兵、血缘深度/零滞留快照与同引用重渲染回归单测（`packages/remote-core/src/{remote-event-lineage,remote-session-state,remote-fold-helpers,remote-transcript-fold}.ts`, `packages/remote-core/test/streaming-lineage-grouping.test.ts`）。
- 在内存中透传 `history/snapshot` 判定标记与已解析帧对象并消除重复 `JSON.parse`：`receiveRemoteFrame` 将 `isNonEmptyHistorySnapshot` 与 `storable` 经 `FrameCommitNotification` 传入 `RemoteStoreHotCache.onFrameCommitted`，令 `OwnerEventRing.readRawEventJsonsPage` 与实时 SSE 紧凑帧格式化实现 0 次 `JSON.parse`（且不在环形缓冲中滞留解析树）；同时重构 `collapseSupersededSnapshotRows` 与 `formatSseRemoteFrameForPayload` 令 SQLite 回退路径每条候选快照最多解析 1 次，补齐解析次数与输出等价回归单测（`services/api/src/{remote-store-ingest,remote-store-cache,remote-store-events-page}.ts`, `services/api/test/remote-snapshot-parse-once.test.ts`）。
- 补齐 Web 端前景提醒聚焦暂停与异步状态实时播报：`RemoteInAppToast` 拆分独立常驻 `.sr-only` `role="status" aria-live="polite" aria-atomic="true"` 摘要播报区并在聚焦/悬停时暂停 6 秒自动关闭（`onBlur` 校验 `currentTarget.contains(relatedTarget)` 且清空后复位状态），`GatewayStatusSheet` 状态卡片补齐 `role="status" aria-live="polite" aria-atomic="true"`，`RemoteFolderBrowserModal` 仅在非空目录分支挂载 `role="listbox"` 并在列表外保留常驻 `.sr-only` polite 状态区（同步收紧 `.remote-fs-more-note` 内边距与 `.remote-fs-modal .sr-only` 规则），同时补充无障碍单测（`apps/web/src/components/remote/{RemoteInAppToast,RemoteFolderBrowserModal}.tsx`, `apps/web/src/components/remote/styles/{13-folder-browser,15-ux-overhaul}.css`, `apps/web/src/components/SettingsActionSheets.tsx`, `apps/web/test/a11y-helpers.test.ts`）。
- 补齐远程控制台剩余控件的共享键盘导航与 ARIA 语义：新增共享 `useListboxNavigation` Hook（`apps/web/src/lib/useListboxNavigation.ts`，支持 `selectedIndex` 解耦与同帧 `resetKey` 重置），重构 `RemoteFolderBrowserModal` 目录列表为合法 `role="listbox"` + `role="option"` 漫游焦点、将空态/截断提示移出并收紧 `.remote-fs-more-note` 间距且由常驻 polite `role="status"` 播报；为 `RemoteSubagentSwitcher` 与 `RemoteComposer` 接入 `useMenuKeyboard`、移除重复 Escape 监听、补齐 `menuitemradio`/`aria-checked`、菜单分组语义、`.sr-only` 运行计数与 `role="separator"`；为 `RemoteQuestionCard` 多选选项组补齐 `role="group"`、`aria-labelledby` 与 `aria-pressed`，并在 `apps/web/test/aria-hooks.test.ts` 补齐单测。
- 补齐 Web 端剩余六处紧凑交互按钮的 `24px` 最小目标尺寸令牌 `--a11y-target-min`（WCAG 2.2 SC 2.5.8），覆盖顶栏面包屑（保留单行省略截断）、侧边栏子代理展开与子代理行、子代理横幅返回按钮、工具/审批/差异卡片复制按钮及命令面板关闭按钮，抽取共享 CSS 测试解析辅助模块 `apps/web/test/css-parse-helpers.ts`，并新增覆盖跨文件与 `@media` 覆写守护的回归测试 `apps/web/test/css-target-size.test.ts`（`apps/web/src/components/remote/styles/{02-session-tree,03-header-notices,05-tool-cards,15-ux-overhaul}.css`, `apps/web/test/{css-parse-helpers,css-contrast.test,css-target-size.test}.ts`）。
- 修复远端会话终态清理遗漏：在 `services/api/src/remote-store-ingest.ts` 中为无 `binding` 的 `turn/completed` 补齐 `idle` 与 `current_turn_id = null` 落库、`host_lost` 同步清空 `current_turn_id`、以及未落库且同代的 `detach_session` 回执在 `receipt_replay = true` 时执行解绑（同时保留已取代指令与跨代/重连守卫，避免重放旧解绑回执误删新绑定）；在 `services/api/src/remote-query-routes.ts` 将离线 Runner 会话投影为非运行态（`execution_state: "unknown"`、`current_turn_id: null`）；在 `packages/remote-core/src/{remote-transcript-events,remote-transcript-fold,remote-sse-sync}.ts` 修复 `turn/completed` 后滞后 `activeTurnId` 导致的粘性 `turnActive` 并为归属当前会话的 `session_detached` 触发详情对账；在 `crates/runner/src/remote_host/live_mirror.rs` 未变指纹快速路径中继续调用 `maybe_emit_mirror_status_event` 使静止镜像会话及时退出 `Running`。
- 修复 `@xiaoran7/agenthub-remote-core` 活跃轮次断线重连时 `history/snapshot` 折叠与重叠 `turn/started` 重复追加用户消息并遮蔽实时工具进度的问题：在 `ConversationFold` 记录快照归属轮次 `historyTurnId`（仅保留显式非空 `binding.current_turn_id`，缺省 `binding` 或空闲快照记为 `null`）及已认领快照用户索引 `claimedSnapshotUserIndices`，并在 `message-images.ts` 新增共享 `formatCommandPromptContent` 与 `findAndClaimSnapshotUser` 辅助函数；仅在快照存在与当前轮次匹配的显式 `historyTurnId` 时，于 `appendUnansweredPrompts` 与 `foldEventsInto` 的 `turn/started` 分支对快照尾部用户提示去重（`turn/completed` 后自动失效，缺 `binding`/空闲快照及新轮次同文案提示不受影响），恢复 `collectCurrentTurnToolsFromItems` 与 `resolveLiveActivityLabelFromItems` 对运行中工具的可见性，并补齐回归单测（`packages/remote-core/src/{message-images,remote-transcript-events,remote-transcript-fold}.ts`, `packages/remote-core/test/fold-edge-cases.test.ts`）。
- 修复历史快照折叠索引、原子 `connect.initial_prompt` 渲染与 Runner 已连接会话 `Connect` 守卫：`foldHistoryInto` 为携带原始 `id` 的 `history/snapshot` 条目保留规范 ID 并登记到 `fold.byId`（无上游 `id` 或重复 ID 仍保持带作用域的防碰撞合成 ID），使重叠的 `item/agentMessage/delta` 与 `item/completed` 就地更新而不重复追加或残留 `running` 工具卡；`turn/started` 同时支持 `send_prompt` 与 `connect.initial_prompt` 且在已有 `user:${turnId}` 时去重；Runner 已连接会话再次收到 `Connect` 时按 `ExecutionState` 返回真实状态、回合执行中不再重排 `history/snapshot`，并在空闲时正常派发 `initial_prompt`（忙碌时拒绝为 `session_busy_or_unknown`），补齐 `remote-core` 与 `runner` 回归单测（`packages/remote-core/src/{remote-transcript-fold,remote-transcript-events,fold}.ts`, `packages/remote-core/test/fold-edge-cases.test.ts`, `crates/runner/src/remote_host/{types,session_host,session_host_exec}.rs`, `crates/runner/tests/remote_host.rs`）。
- 修复 Web 端非贴底阅读时同代际 `history/snapshot` 条目缩减导致首个可见消息跳锚的问题：`useRemoteSync.ts` 新增非空 `history/snapshot` 游标跟踪并在 `poll`、`preSeedEvents` 与 `liveBatcher` 三条合并路径收到新的同代际非空快照时递增 `snapshotEpoch`；`RemoteTimeline.tsx` 与 `timeline-anchor.ts` 抽离锚点装配逻辑并在 `snapshotEpoch` 变化或非贴底存在折叠历史且分组数缩减时通过 `useLayoutEffect` 对齐 `scrollTop`，同时在原锚点键被快照移除时安全清理并重采当前可见锚点（保持贴底自动跟随不变），补齐回归单测（`apps/web/src/components/remote/{useRemoteSync.ts,RemoteTimeline.tsx}`, `apps/web/src/lib/timeline-anchor.ts`, `apps/web/test/{timeline-anchor,remote-snapshot-epoch}.test.ts`）。
- 保留 Web 端非贴底浏览时的首条可见消息锚点：在 `RemoteConsole` 中维护按会话缓存的锚点快照（`anchorItemKey`/`offsetTop`/`visibleCount`/`isPinnedBottom`），切会话重挂载时于 `useLayoutEffect` 精确恢复；在 `RemoteTimeline` 非贴底流式追加时冻结顶部 80 组滑窗淘汰，点击"加载更早"/"展开全部"前采集首条可见项并在 `useLayoutEffect` 补偿 `scrollTop`；在 `useRemoteSync` 收到 `409 cursor_epoch_changed` 时保留现有事件画布并后台从游标 `0` 重拉后原子替换重对齐锚点，不回归贴底自动跟随，补齐单测（`apps/web/src/lib/timeline-anchor.ts`, `apps/web/src/components/{RemoteConsole,RemoteMessageCard,RemoteToolCard}.tsx`, `apps/web/src/components/remote/{RemoteTimeline,RemoteActivityGroup,useChatViewportStage,useRemoteSync}.ts*`, `apps/web/test/timeline-anchor.test.ts`）。
- 修复 Remote v3 Runner 切代（`gen-1` → `gen-2`）时的旧代事件入库、已取代指令迟到回执断连循环与快照代际覆盖问题：Gateway 在入库和 SSE 广播前丢弃非 `activeGeneration` 的旧代 `event` 并推进接收水位，在 `supersedeStaleCommandsInSqlite` 中以有界墓碑表 `remote_superseded_commands`（含幂等建表迁移与切主清理）保留被取代指令元数据并对迟到回执返回幂等确认（避免触发 `unknown_command_receipt` / WS 1008 循环）；`@xiaoran7/agenthub-remote-core` 的 `upsertSnapshotSessions` 增加 `host_generation` 变更判定并拦截与当前 Runner `hello.host_generation` 不匹配的旧代覆盖；Runner `begin_inbound_command` 按幂等规则处理跨代 `client_cmd_id` 重放并保护既有持久化回执不被覆盖，补齐三端回归单测（`services/api/src/{remote-store-ingest,remote-store-bounds,remote-store-validation,remote-store-cache,remote-store-query-cache}.ts`, `packages/remote-core/src/remote-sse-sync.ts`, `crates/runner/src/remote_journal/commands.rs`, `services/api/test/remote-generation-convergence.test.ts`, `packages/remote-core/test/remote-core.test.ts`, `crates/runner/src/remote_journal/tests.rs`）。
- Web 检测到游标回退、`replay_epoch` 变化或 `409 cursor_epoch_changed` 时，统一清空旧批次、预缓冲和快照游标。恢复中的 SSE 只触发合并对账，不再让旧绑定覆盖新时间线。首次加载仍保留同代预缓冲及快照阅读锚点；回归见 `apps/web/test/remote-epoch-recovery.test.ts`。
- 加固会话退出焦点守卫与直连 SSE 会话归属校验：`RemoteConsole` 的 `handleDetachSession` 改为在发起异步 `detach_session` 前记录 `targetKey`，回调完成时仅当 `selectedRef.current === targetKey` 才清空当前选中会话，避免用户在退出在途切换至其他会话时被抢走焦点；`@xiaoran7/agenthub-remote-core` 的 `parseDirectSseBatch` 对 `event` 与 `receipt` 帧改为按顶层 `hub_session_id` 回退 `binding.hub_session_id` / `result.binding.hub_session_id` 校验并默认拒收缺失或失配帧，防止同 Runner 跨会话帧与绑定状态泄漏，并补齐双端回归单测（`apps/web/src/components/RemoteConsole.tsx`, `apps/web/src/lib/remote-command-helpers.ts`, `packages/remote-core/src/remote-sse-sync.ts`, `apps/web/test/remote-command-helpers.test.ts`, `packages/remote-core/test/remote-core.test.ts`）。

## [2.8.81] - 2026-12-23

- 完善 Web 端 ARIA 控件与键盘交互：新增 `useMenuKeyboard`、`useRovingTablist` 与 `sidebar-resizer` 共享模块，为下拉菜单（`Select`、`RemoteHeaderMenu`、`RemoteSidebarSelectors`）、洞察与能力分页（`RunnerInsightsPanel`、`RunnerInsightsUsageTab`、`RunnerInsightsCapabilitiesTab`）、命令面板（`RemoteCommandPalette`）和可拖拽侧边栏分隔条补齐方向键/Home/End/Escape 导航、IME 守卫与语义 ARIA 属性，并新增 `apps/web/test/aria-hooks.test.ts` 单测。
- 补齐 Web 端共享焦点环令牌、模态焦点管理与 Escape 关闭：定义 `--cds-focus-ring-*` 与 `--remote-focus-ring-*` 令牌，为侧边栏选择器、搜索框、命令面板、目录浏览器与洞察搜索框恢复贴合圆角的 `:focus-visible` 焦点环（含 Forced Colors 兜底）；扩展 `useDialogFocus` 支持 `onEscape`、IME 组合态守卫、顶层模态栈与保留外部原有 `inert` 状态的祖先级兄弟遍历，接入 `RunnerInsightsPanel`、移动端抽屉与 `SettingsPage`/`SettingsActionSheets`，补充行为单测（`apps/web/src/lib/dialog-focus.ts`, `apps/web/src/components/{SettingsPage,SettingsActionSheets}.tsx`, `apps/web/src/components/remote/{RunnerInsightsPanel,RemoteSidebar,useRemoteSidebarState}.ts*`, `apps/web/test/dialog-focus-behavior.test.ts`）。
- Web 无障碍合规加固：新增共享 `SkipLink` 与 `FormFieldError` 辅助组件，在控制台侧边栏前提供聚焦可见的跳至主内容链接（指向 `tabIndex={-1}` 的 `<main id="remote-main-content">`），将登录/初始化/错误兜底页主标题升为 `<h1>` 并保持视觉样式一致，移除洞察弹窗内重复 `<main>` 地标，并为登录、密码重置、账户改密与连接设置表单补齐 `aria-invalid`/`aria-describedby` 与 `role="alert"` 绑定，补齐辅助单测（`apps/web/src/components/{SkipLink,FormFieldError,RemoteConsole,ConsoleEntryGuard,AccountGate,ResetPasswordClient,SettingsPage}.tsx`, `apps/web/src/components/remote/RunnerInsightsPanel.tsx`, `apps/web/src/components/settings/{AccountSettingsSection,AppearanceAndAppSections}.tsx`, `apps/web/test/a11y-helpers.test.ts`）。
- 引入浅/深双主题对比度配对语义令牌（`--remote-on-danger`、`--remote-control-border`，调优浅色 `--remote-amber`/`--remote-red` 与深色 `--remote-muted`/`--cds-text-muted`），移除 `ConsoleEntryGuard` 次级按钮内联 `opacity: 0.8` 改用 `.account-submit-secondary`，统一危险按钮与表单/控制台交互控件边框语义令牌，并新增 `apps/web/test/css-contrast.test.ts` 自动校验 WCAG 2.2 AA 对比度阈值。
- 在 `RemoteSessionTree` 中使用 `useMemo` 构建 `sessionsByKey` `Map` 替代渲染循环内的 `sessions.find(...)` 线性扫描，降低侧边栏会话查找复杂度，补齐索引单测（`apps/web/src/components/remote/RemoteSessionTree.tsx`, `apps/web/test/remote-session-tree-index.test.ts`）。
- Web 端紧凑控件统一接入 `24px` 最小指针目标令牌 `--a11y-target-min`（WCAG 2.2 SC 2.5.8），覆盖附件移除、搜索清空、会话操作、提示/错误关闭、消息复制及思考复制按钮，保留 `.copied` 自适应宽度与粗指针热区扩展（`apps/web/src/components/cds-tokens.css`, `apps/web/src/components/remote/styles/{01-sidebar-shell,02-session-tree,03-header-notices,04-timeline-messages,08-composer-popovers}.css`）。
- 优化 `SqliteGatewayStore.ingestBatch`：下沉批量入库至 `ingestSqliteBatch`（降低 `sqlite-store.ts` 行数），全量通过 `cachedSqliteStmt` 缓存预编译语句，以 `json_each(?)` 合并 `sync_events` 批量查询并按主键点查 `sync_sessions` 标量列，在 SQLite/PostgreSQL 间统一复用 `store-schemas.ts` 的 `bestSessionEvents` 并删除 `postgres-helpers.ts` 重复实现，补充查询计数与执行计划单测（`services/api/src/{sqlite-store,sqlite-store-helpers,store-schemas,postgres-helpers}.ts`, `services/api/src/postgres/pg-device-ingest.ts`, `services/api/test/sqlite-ingest-batch.test.ts`）。
- 按订阅者隔离 FCM 推送令牌并在移除成员时自动清理：为 `remote_fcm_tokens` 增加 `subscriber_user_id` 列及幂等迁移，按订阅者隔离 16 令牌配额与测试推送，统一各接口 `registered_devices` 为调用方自身设备数（`owner`/`admin` 在 `GET /status` 额外返回 `workspace_registered_devices`），拦截成员覆盖或注销他人已归属令牌，并在 `DELETE /v1/team/members/:userId` 清理被移除成员令牌；存量未归属旧令牌支持首次 `/register` 归属迁移、`/unregister` 清理及 `deleteUnattributedForOwner` 按需清理（`services/api/src/{remote-fcm-store,remote-fcm-routes,remote-fcm,remote-auth-cache,remote-routes}.ts`, `services/api/src/routes/team-billing-routes.ts`, `services/api/test/remote-fcm.test.ts`）。
- 为 `@xiaoran7/agenthub-remote-core` 的 `settledConversationItems` 增加无状态早退优化：在 `commands` 为空或无等待回合启动的命令时直接返回原 `items`，仅存在 `receipt === null` 命令时跳过 `events` 扫描，并补齐覆盖早退、混合命令与快照重置的单测（`packages/remote-core/src/remote-transcript-fold.ts`, `packages/remote-core/test/remote-core.test.ts`）。
- `PATCH /v1/team/members/:userId` 更新成员角色成功后立即调用 `invalidateSessionCache()` 仅刷新 `RemoteAuthCache` 会话角色缓存（避免唤醒全站 SSE 流重验），并在 `RemoteAuthCache.resolveActor()` 加入 `sessionEpoch` 计数防止并发在途查询将旧角色回填进缓存，补齐回归单测（`services/api/src/{remote-auth-cache,remote-routes}.ts`, `services/api/src/routes/team-billing-routes.ts`, `services/api/test/remote-perf-caches.test.ts`）。
- 对齐公开仓 CI（锁定 Action SHA、PostgreSQL TCP 就绪探测），整理 Rust/文档格式并拆分 `projection_bounds.rs` 满足 800 行门禁；同步 `README`、`llms*.txt` 与 `CITATION.cff` 至 `v2.8.80` 并清理测试夹具中的真实设备/尾网标识。

## [2.8.80] - 2026-12-18

- 按仓库格式规范整理现有文件，将委派回执校验移回存储校验模块。

- 委派长回复游标停在未完整返回的片段之前，下页可继续读取。单条超过预算的回复明确标记截断。

- 归档标记只接受当前账号实际拥有的工作站，拒绝其他账号或已移交设备的会话键。

- 修复委派任务在重新接入或预览会话后重复返回上一条答复的问题。历史快照只推进读取游标，实时镜像仍可返回新的助手消息。

- 委派回复接口可按 `commandId` 查询排队、接单和失败状态。工作站在建立会话前拒绝任务时也能读到对应错误码。

- 同账号工作站按会话游标提供已完成的助手答复、ACP 文字片段与运行状态，供跨端委派读取进展。

- Remote v3 会话快照为所有者和管理员提供账号内的归档标记。桌面和手机可通过 `POST /v3/remote/archives` 按键归档或恢复工作站会话，包括尚未绑定的候选会话。

## [2.8.79] - 2026-12-17

- 外部 CLI 启动参数保留模型声明的 Ultra 和持续档位。
- 工作站预览、网关事件校验和共享客户端按字节处理图片，取消单条 6 张的截断。大图按可用空间生成缩略图，原图仍交给执行端。
- 工作站 Web 的新建、跟进和队列编辑取消 16 件截断。单件 6 MiB，编码后的附件合计最多 10 MiB，超出时保留原草稿。

## [2.8.78] - 2026-12-17

- 工作站和网关按指令字节数校验附件，允许同一轮发送超过 16 张小图。保留单条请求的 10 MiB 传输上限和历史预览预算。

## [2.8.77] - 2026-12-17

- 网关按会话持久化待发消息。工作站上报就绪且无进行中的任务、审批、问题或未确认指令后，按序投递。拒绝和结果未明的消息留在队首，支持取回编辑和取消。
- 远程文字草稿支持主动保存和版本冲突检测，不同步未发送的附件。
- 工作区所有者和管理员可以在已绑定会话保存模型、思考强度和审批偏好。同一会话的设置随会话列表同步，不影响当前运行中的任务。
- Windows 工作站可应用户请求在系统浏览器打开本机网页。网关和工作站分别校验协议及回环地址，不开放端口。

## [2.8.76] - 2026-12-15

- 网关按工作站握手中的 `codex_turn_steer` 能力放行即时补充。旧工作站在指令入库前收到升级提示，避免反复断线和重投。带图补充按指令编号保留预览。
- 任务结束或工作站失联时取消相应的延迟审批提醒，保留其他会话和其他轮次的提醒。
- 本机发现接口使用与工作站上线时相同的 Agent 探测结果。直连客户端可读取可用性、启动能力和不可用原因。
- 手机审批推送按用户、工作站和审批编号合并，自动解决的短时请求不再发出横幅。
- 工作区成员在普通会话补充消息时沿用当前轮次权限，受限会话仍拒绝该操作。
- 受控 Codex 会话支持在 `send_prompt` 中指定 `expected_turn_id`，通过 `turn/steer` 向当前轮补充消息。轮次已切换或会话未受控时拒绝，普通发消息仍保留忙碌检查。

## [2.8.75] - 2026-12-13

- Codex 中断后只终止本线程、本轮仍在执行的命令。进程终止未获确认时返回 `codex_command_stop_unconfirmed`，保留其他会话的控制权。
- Codex 续发按所选模式同步设置 `sandboxPolicy` 与 `approvalPolicy`，从跳过审批切回自动时恢复工作区限制和按需确认。
- 实时回复和历史快照保留 `commentary`、`final_answer`，历史消息携带原生回合编号。网关按白名单校验，升级时先更新 API 再更新 Runner。
- 原生三轮接续测试使用系统分配的临时控制台端口，避免与正在运行的工作站争用端口。

## [2.8.74] - 2026-12-12

- 会话文件列表按已验证目录和条目名返回相对路径，修复点击文件时误用工作区编号的问题。上级目录、绝对路径和敏感文件仍由工作站拦截。
- 文件权限、二进制预览和路径错误返回对应的业务错误码，避免代理替换 502 响应而丢失原因。

## [2.8.73] - 2026-12-12

- 远程事件保留最终回复的轮次和实测工作时长，网关只接收非负安全整数。升级时先更新网关再更新 Runner。
- Windows 单窗口操控检查实际焦点、遮挡和系统输入回执，失焦时停止输入。审批按原生可用项选择拒绝或取消。
- 工作站文件列表与限长文本预览按绑定会话解析根目录，限制所有者和管理员，阻止越界、链接和敏感路径。
- Codex 完整读取和增量追加都会把 `task_complete.duration_ms` 附到该轮最终回复，供 Osmat 在历史会话中显示实际用时。未结束或已中断的回合不推算耗时。
- Codex 历史会话按消息内的图片数量分配预览空间。超过预算的内嵌 PNG、JPEG、WebP 在本机缩放为 JPEG 预览，保留原始日志、图片顺序及传输上限。
- 全量和增量读取时，只有压缩记录与尚未结束回合的最后回复正文吻合才移除交接摘要，保留同名标题、已完成回复及后续消息。

## [2.8.72] - 2026-12-12

### Added
- **远端原生命令**：Codex `/goal` 通过 App Server 管理同一线程的持久目标。ACP 会话转发实际公布的命令，Runner 只接受已公布的命令名。Gateway 在现有握手中声明目录事件支持，旧 Gateway 继续接收原序号与会话状态。

### Changed
- 新建会话省略提供方时，`/goal` 沿用默认 Codex。设置目标后直接复用该次请求的线程绑定。
- Codex 发现与只读镜像按线程日志的开始、完成和中断事件同步状态。长工具输出和独立 App Server 的目录合并均保留实际运行态。Windows 持续写入的文件可能保留旧修改时间，判定过期时同步核对日志内的活动时间。
- **工程规范补充（`AGENTS.md`）**：补充 Karpathy 四原则、奥卡姆剃刀与"先做通再对 `git diff` 做一轮减法审查"两步法约束，明确防过度防御、Fail Fast 与同步清理死代码/守卫脚本红线。

## [2.8.71] - 2026-12-10
### Added
- **Runner 原生无托盘/无 WebView2 嵌入模式（`crates/runner/Cargo.toml`, `crates/runner/build.rs`, `crates/runner/src/{lib,main,daemon,device_name}.rs`, `runner_cli/{args,helpers}.rs`, `tray/{mod,non_windows,theme,tests}.rs`, `tray_menu/mod.rs`, `web_server/{types,server,tests}.rs`）**：将 Windows 托盘图标与 WebView2 控制台拆为默认开启的可选 Cargo feature `desktop-ui`（含 `webview2-com`/`windows` 可选依赖及 `OSMAT_RUNNER_ICON` 自定义图标支持），使用 `--no-default-features` 即可编出零托盘、零 WebView2 的纯无头嵌入式 Runner（如 `osmat-runner`）；同时在运行时新增全局 `--no-tray`（`AGENTHUB_NO_TRAY`）/ `OSMAT_EMBEDDED_RUNNER` 与 `OSMAT_RUNNER_HOME` 原生支持，保持独立 `agenthub-runner` 默认体验 100% 向后兼容。
- **Android 启动期主动权限申请与底部引导弹层（`ProactivePermissionEffect.kt`, `NotificationChannelDiagnostics.kt`, `NotificationPrefs.kt`, `NotificationSettingsSheet.kt`, `AndroidManifest.xml`）**：补齐 `REQUEST_IGNORE_BATTERY_OPTIMIZATIONS` 权限声明与启动/恢复期主动权限分级编排；系统通知未开或曾被拒绝时不再静默放弃，直接滑出底部弹层直达系统通知页；通知就绪后自动弹出系统原生一键"忽略电池优化"授权框，并在渠道被静默降级或处于 vivo/小米/OPPO/华为等默认关闭侧载"悬浮通知"的系统时主动弹出底部引导弹层一键开启悬浮通知与铃声（`versionCode = 208`）。

## [2.8.70] - 2026-12-10
### Fixed
- **修复 Android 横幅悬浮弹窗与通知铃声静默问题（`AgentNotifications.kt`, `NotificationChannelDiagnostics.kt`, `FcmPushManager.kt`, `AgentHubApplication.kt`, `NotificationSettingsSheet.kt`, `AndroidManifest.xml`, `services/api/src/remote-fcm.ts`）**：将审批、回复、异常通知渠道轮换为 `agenthub_{requests,replies,errors}_v3`（清理旧通道）并显式绑定系统默认提示音与 `AudioAttributes(USAGE_NOTIFICATION, CONTENT_TYPE_SONIFICATION)`、振动波形与呼吸灯，通知构建升级为 `PRIORITY_MAX` + `CATEGORY_MESSAGE`；禁用 Android 10+ GMS 通知代理劫持（`setNotificationDelegationEnabled(false)` 与 Manifest 元数据），Gateway FCM 回归纯 `data` 高优载荷以保留原生交互按钮、去重、撤回与渠道降级提示音兜底；在通知设置页常显"横幅弹窗与铃声设置"及 OEM"后台耗电与自启动"直达入口。

## [2.8.69] - 2026-12-09
### Added & Fixed
- **打通 Antigravity 会话库（`conversations/*.db`）Protobuf 采集与全端实测解码速度/TTFT 统计（`crates/runner/src/usage_ledger/{collector_antigravity_db,collector_extra,collector_magpie,types,digest,digest_agg,cold_rollup,cold_rollup_digest,index_db,tests}.rs`, `insights_commands.rs`, `resources/dashboard/{06-usage-core,07-usage-charts}.js`, `packages/{contracts,remote-core}`, `services/api/src/remote-insights-merge.ts`, `apps/web`, `apps/android`）**：新增只读 WAL 安全的 `collector_antigravity_db.rs`，直接解析 `~/.gemini/antigravity(-insiders|-cli)/conversations/<id>.db` 中明文 `CortexStepMetadata`（`created_at` / `viewable_at` / `finished_generating_at`、`cache_write`、`response_id` 跨步合并）与 `gen_metadata` 模型名（自动剥离单字母 Gemini 部署后缀，保留 `-xhigh` 等变体，且 `.db`+`.db-wal` 联合指纹防漏刷，缺失 `.db` 时回退 `transcript*.jsonl`）；同步在 `collector_magpie.rs` 补采网关 `ttft_ms`，于 `Timing` 与 `usage_index.db`（Schema v4 -> v5 无损升级：新增 `ttft_ms` 与 `decode_*` 列，仅清旧 `source="other"` 触发 Antigravity 重建而完整保留 `claude`/`codex` 历史）区分实测解码速度（`decode_window >= 100ms`）与整轮下限速度（`floor_ms`），并全链路同步至控制台图表/KPI、API 多机聚合、`@xiaoran7/agenthub-remote-core`（新增 `formatOutputSpeed`）、Web 与 Android。
- **全仓测试套件贡献度审计与精简重构（`services/api/test`, `apps/web/test`, `packages/remote-core/test`, `apps/android/app/src/test`, `crates/runner`）**：按贡献度评分清理低价值、重复、僵死及源码字符串匹配单测，并将 API/Web/Android 全部 20 个历史补丁桶文件迁移合并至规范领域套件（共享核心用例归位至 `packages/remote-core/test/`，同步清理 3 处失效的 Rust `#[cfg(test)]` 影子辅助函数并保留 `v2.8.64` CSS 变量完整性护栏），净减 4,632 行测试与辅助代码（-7.3%）、16 个测试文件/内联模块与 129 条冗余用例，零生产逻辑改动，全栈 TS/Rust/Android 验证与行数门禁全部通过（1,267 passed / 0 failed / 9 env-gated skipped）。
- **跨端移动节点中继与 Runner 远程操控非敏会话通告（`remote-cross-device-routes.ts`, `remote-query-routes.ts`, `remote-routes.ts`, `remote-cross-device.test.ts`）**：新增严格按账号隔离的 `/v3/remote/mobile-nodes/{heartbeat,poll,result,invoke}` 移动节点中继接口（支持 45s TTL 自动过期、白名单动作校验与关停清理），以及 `/v3/remote/runners/:runner/remote-control/{announce,session}` 非敏远程操控元数据通告与查询接口（硬禁第三方公共中继且绝不接收或存储明文 PIN），供 Osmat 等客户端直接复用统一平台账号与 Runner 通道；并补齐团队工作区 `owner/admin` 角色门禁、`1kb.ren`/`iroh.link`/内嵌凭据/伪造内网域名过滤、调用断连队列清理与 `?wait_ms=` 长轮询支持。
## [2.8.68] - 2026-12-08
### Added & Fixed
- **全引擎子代理只读实时预览与会话切换架构（`crates/runner`, `packages/remote-core`, `apps/android`, `apps/web`）**：在 Runner 侧打通 Antigravity（含父工作区继承与 daemon 直探）、Claude Code/Desktop（复合只读 ID `claude_sub_<parent>__<sub_id>` 直读 `subagents/(workflows/*/)?agent-*.jsonl` 并拒绝 `resume`）、Codex（含活跃状态标记与 `thread/read` 本地回退）及 ACP 插件的子代理发现与预览链路；移除 `agent_probe.rs` 对 `subagents` 的一刀切删除，改由 `subagent_wire.rs` 按运行中优先、单会话最多 16 项、描述 120 字符与 960 KiB 预算优先剥离旧空闲子代理的方式安全下发；在 `@xiaoran7/agenthub-remote-core` 新增 `subagents` 单一真相源模块并同步 Android/Web：Android 右上角切换会话弹窗置顶"本会话 · 子代理"家族分区（支持主会话与多级子代理秒切、顶栏子代理上下文返回条、消息流 `查看子代理` 直跳及顶层列表去重防污染），Web 侧边栏与顶栏同步提供子代理树展开、切换浮层与只读上下文条。
- **消除升级 FCM 后遗留 `ntfy` / 后台守护触发的常驻通知条（`NotificationPrefs.kt`, `FcmPushSettingsSection.kt`, `AgentHubActivity.kt`, `FcmPushTest.kt`）**：修复非 FCM 构建保存设置时误锁死迁移标志的缺陷，新增一次性零常驻 v2 迁移在启用 FCM 的构建上自动关闭历史遗留的 `backgroundMonitor` 与 `ntfyEnabled`（保留已填 ntfy 凭据供手动复开），打开"系统推送"时同步关停两项备选前台守护通道并在网络恢复时自动补注册 FCM（`versionCode = 205`）。
- **消除后台监控线程初始化 AppController 隐患（SessionNotificationMonitor.kt, FcmPushTest.kt）**：将 SessionNotificationMonitor.isCurrentConfig 由访问 `app.controller.state.config` 改为读取线程安全的 `app.secureConfigStore.load()`，避免进程被回收后由后台监控服务冷拉起时在 IO 线程触发主线程 AppController 初始化；在 FcmPushTest 补充 `notify/` 目录静态护栏单测。
## [2.8.67] - 2026-12-08
### Fixed
- **新增 Android 启动自动请求通知权限并修复冷登录漏注册 FCM 与后台深链线程隐患（`NotificationPrefs.kt`, `NotificationSettingsSheet.kt`, `AgentPlatformApp.kt`, `AgentNotifications.kt`, `FcmPushTest.kt`）**：解除 `SyncNotificationsAndPermissionEffect` 对 `signedIn` 的前置阻塞，冷启动待 `Activity` 进入 `RESUMED` 后即自动弹出 Android 13+ 系统通知授权框（已授权不复弹、首次拒绝可重试、永久拒绝自动退避且设置页点「授权」直达系统通知开关）；补齐异步冷登录及授权回调中的 `FcmPushManager.syncRegistration` 触发，避免首次登录停留在未注册状态；将 `AgentNotifications.buildOpenSessionIntent` 改为直接从线程安全的 `secureConfigStore` 读取配置，杜绝后台进程被 FCM 冷唤醒时在非主线程初始化 `AppController`（Android 16 模拟器全链路实测通过，`versionCode = 204`）。
## [2.8.66] - 2026-12-08
### Changed
- **按 `ui-design` 规范精简 Android 通知、图标与设置页信息密度（`OrcaComponents.kt`, `FcmPushSettingsSection.kt`, `FcmPushManager.kt`, `AgentNotifications.kt`, `NotificationSettingsSheet.kt`, `AppIconScreen.kt`, `SettingsAppearanceSection.kt`, `WallpaperSettingsSheet.kt`, `SettingsScreen.kt`, `SettingsSubScreens.kt`）**：新增渐进披露内联帮助组件 `OrcaHelpTip`（点击 `?` 弹出轻量说明浮窗）并扩展 `OrcaSectionHeader`/`OrcaSwitchRow` 支持可选 `?` 提示与右侧实时状态点；全面清除通知、图标、外观、壁纸、网关设置中的括号附注（`（...）`）、"状态："前缀、内部配置名与大段冗余副标题说明，将系统推送测试、后台跳转及本地测试通知统一收敛为干净的直达列表行并按「消息推送 / 提醒内容 / 免打扰 / 备选通道」重构信息层级（`versionCode = 203`）。
## [2.8.65] - 2026-12-08
### Added & Fixed
- **全链路接入 Google FCM 系统推送（零常驻通知栏，类似微信唤醒）（`services/api/src/{remote-fcm-store,remote-fcm,remote-fcm-routes,remote-routes,remote-store,server}.ts`, `apps/android/.../notify/{FcmPushManager,AgentFcmMessagingService,NotificationPrefs,SessionNotificationMonitor}.kt`, `ui/{FcmPushSettingsSection,NotificationSettingsSheet,SettingsScreen}.kt`）**：服务端零新增第三方依赖（纯 `node:crypto` RS256 JWT + OAuth2 令牌缓存 + FCM HTTP v1 `HIGH` 优先级 data-only 推送），在 `remote.db` 新增 `remote_fcm_tokens` 表与 `/v3/remote/push/fcm/{status,register,unregister,test}` 接口，覆盖审批请求/消除、提问请求/消除、回合完成（含摘要预览）、桌面会话空闲与异常提醒并自动剔除 `UNREGISTERED` 失效令牌；Android 端按需条件启用 `google-services` 插件与 `BuildConfig.FCM_CONFIGURED`，启用 FCM 后自动关闭传统前台常驻守护条，并与实时 SSE 共享 `NotificationDedupRegistry` 去重且保留锁屏脱敏、免打扰、当前会话静音、一键批准与快速回复（`versionCode = 202`）。
- **代码审查全量收口（`apps/web/src/lib/remote-types.ts`, `crates/runner/src/remote_host/antigravity_preview.rs`, `collectors/antigravity/daemon_turn.rs`, `conversation/images.rs`, `AgentNotifications.kt`）**：补全 `MessageImage` 类型重导出使全仓 `npm run typecheck` 恢复全绿；修复 Antigravity 活跃会话从 `GetAllCascadeTrajectories` 缺席时未回正 `idle` 的边界；消除 `is_active_step_status` 重复大写堆分配；修复 `images.rs` 3 处 Rust 1.99 `clippy::chunks_exact_to_as_chunks` 使 `cargo clippy -D warnings` 零警告通过；将旧 `ah_conv_*` 快捷方式清理改为进程级一次性后台异步执行并收窄 `buildOpenSessionIntent` 可见性。
## [2.8.64] - 2026-12-08
### Fixed
- **修复 Runner 控制台图表配色误删、单位斜体、表单输入框漏匹配及 Web 悬空 CSS 变量，补齐静态护栏单测（`crates/runner/resources/dashboard/{01-tokens-and-primitives.css,03-settings-and-motion.css,06-usage-core.js}`, `crates/runner/resources/dashboard.html`, `crates/runner/src/web_server/tests.rs`, `apps/web/src/components/remote/styles/{04-timeline-messages.css,16-live-progress.css}`, `apps/web/test/css-tokens-integrity.test.ts`）**：恢复因 `0ac9a99` 静态死代码清理误删的浅/深色 7 色序列变量 `--c1`..`--c7`（消除趋势图 SVG 黑柱与排行色点/进度条透明失效），将 `06-usage-core.js` 动态 `var(--c${i + 1})` 改为带十六进制兜底的静态 `LED_PALETTE` 数组；补全 `.led-strip .v .u` 正体单位样式（修复 `342M` 的 `M` 斜体）与 `:root`/`html.dark` 显式 `color-scheme`；修正 MCP 注册弹窗 `class="input"` 拼写与 `.editor input[type="url"]` 样式漏匹配；清理 Web 端未定义的 `--remote-accent`/`--cds-accent`/`--cds-border-subtle` 引用，并新增 Runner + Web 双端 CSS 变量与动态类名完整性单测防止同类回归。
## [2.8.63] - 2026-12-08
### Fixed
- **根治 Antigravity 长会话压缩后永久卡死 `running`（`crates/runner/src/collectors/antigravity/{daemon_turn,daemon_wire,tests}.rs`）**：将 `TrajectoryStepScanWire::is_running_non_daemon` 从否定排除改为正向活跃状态白名单（`is_active_step_status`，仅匹配 `RUNNING`/`GENERATING`/`PENDING`/`WAITING`/`QUEUED`/`IN_PROGRESS`），并向 `is_terminal_step_status` 补齐 `CLEARED`/`COMPACTED`/`COMPLETED`，彻底杜绝上下文压缩生成的 `CORTEX_STEP_STATUS_CLEARED` 历史步骤导致预览、忙检测与远控回合收尾永久滞留运行态。
- **回归标准 Android 通知图标布局，根除白底大圆叠深色角标（`apps/android/.../notify/{AgentNotifications,NotificationIconRenderer}.kt`, `AgentHubActivity.kt`, `AppIconManager.kt`, `AppIconScreen.kt`, `NotificationIconSyncTest.kt`）**：移除 `ConversationShortcutSync.kt` 与 `MessagingStyle`/会话快捷方式包装，全部通知（含常驻守护与提醒）回归干净的标准圆角矩形系统通知样式且不附带右侧 `largeIcon` 缩略图；并在启动与刷新通知时自动清理旧版残留 `ah_conv_*` 动态/长驻快捷方式（`versionCode = 200`）。
## [2.8.62] - 2026-12-08
### Security & Fixed
- **Runner 图片链路安全加固、预算隔离与协议闭环（`conversation/{images,parser,scanner,incremental,loader,antigravity}.rs`, `privacy.rs`, `prompt_attachments.rs`, `session_host_{exec,poll}.rs`, `projection.rs`, `acp_app_server/*`, `antigravity/daemon_*`）**：本地图片预览强制规范化目录白名单、拒绝符号链接/UNC/`..`/SVG/伪造魔数并限制单次流式读取上限，仅在 `</USER_REQUEST>` 尾段解析上传元数据；`privacy.rs` 仅放行严格校验的位图 base64 杜绝绕过脱敏；历史/快照文本预算与图片预算分离（尾部优先 `900 KiB`，实时帧限 `400 KiB` 适配 Android `512 KiB` SSE），发送带图消息始终补发 `item/completed userMessage`（附 `turnId`）对冲 Gateway 脱水；修复 ACP 原始 JSON-RPC `raw_id` 回传、Antigravity `daemon_turn` 全退出路径 `flush_emitted_waiting`、流式读取 `trajectoryId` 零 DOM 膨胀、多选/跳过问答映射与 `serverRequest/resolved` 状态回正。
- **Gateway API、`remote-core` 与 Web 端严谨校验及图片/排版修复（`remote-event-validation.ts`, `message-images.ts`, `remote-transcript-{events,fold}.ts`, `remote-fold-helpers.ts`, `live-progress.ts`, `MarkdownView.tsx`, `RemoteMessageImages.tsx`, `RemoteLiveProgress.tsx`, `remote-model-options.ts`, `useRemoteLaunch.ts`, `RemoteConsole.tsx`）**：Gateway 放行 `item/completed` `turnId` 并对内嵌图片实施位图 MIME 白名单、严格 base64 校验及快照累计字节封顶；`remote-core` 支持脱水附件实时图片回填、重复 `[附件: ...]` 清理、纯图多条去重隔离及 `background=false` 保护；Web 端支持 `>180 KiB` 上传图前端自适应压缩、灯箱接入 `useDialogFocus` 焦点陷阱与安全区样式、`MarkdownView` 按 CommonMark 围栏规则剥离单/多行独立 HTML 注释，并修复中段 `u:N -> turnId` 计时重置。
- **Android 端流式缓存、绑定同步、助手图片与交互打磨（`FastJsonReader.kt`, `MessageImageModels.kt`, `ChatMessageImages.kt`, `TranscriptBlockLayout.kt`, `SessionTranscript*.kt`, `RemotePromptSupport.kt`, `RemoteScreen.kt`, `RemoteSessionSync.kt`, `SessionPreloadCache.kt`, `AppController.kt`, `RemoteChrome.kt`, `RemoteTopBar.kt`, `RemoteTranscriptScroll.kt`, `RemoteInterventionCards.kt`）**：修复流式分片传输 `<!-- GOAL_COMPLETE -->` 污染增量块缓存；修复预加载/HTTP 轮询 `detailBinding` 时间戳死锁并在实时 SSE 变更时推进 `lastUpdatedAt`；补全助手消息图片渲染（`AssistantImagesRow`）与 `>180 KiB` 相册大图 JPEG 压缩；优化 `inSampleSize`、灯箱缩放边界与切换态清理、退出登录清空图片缓存、消除 80dp 底部恢复跟随死区并拆出 `RemoteTopBar.kt` 保持全仓 0 行限违规（`versionCode = 199`）。
## [2.8.61] - 2026-12-08
### Fixed
- **修复 Antigravity 交互答复 `409 control_response_failed` 与多引擎提问协议（`daemon_actions.rs`, `daemon_turn_stream.rs`, `multi_transport.rs`, `GatewayErrors.kt`, `remote-client-core.ts`）**：`HandleCascadeUserInteraction` 改用真实 `trajectory.trajectoryId` 与精确 `AskQuestionEntry`（`question`/`options`/`selectedOptionIds`/`writeInResponse`），仅在明确拒绝/取消时置 `cancelled: true` 并补全 `filePermission`/`approvalInteraction`/`mcp`/`openBrowserUrl` 分支与桌面端已处理后的 `serverRequest/resolved` 消卡；Codex `requestUserInput` 严格发送 `{"answers": ...}`，Claude 多选改逗号拼接，ACP `acp_req_` 转发非审批问答；双端补齐 `control_response_failed`/`pending_request_not_found`/`invalid_daemon_request_id` 中文友好提示。
- **修复后台回前台滞留 `Thinking 53m`、工具重复行、`[local_path_redacted]` 滞留与 ACP 伪后台（`daemon_turn_stream.rs`, `conversation/{antigravity,parser}.rs`, `acp_app_server/{protocol,tool_normalize}.rs`, `RemoteSessionSync.kt`, `RemoteScreen.kt`, `RemoteChrome.kt`, `RemoteTranscriptScroll.kt`, `LiveTurnProgress.kt`, `RemoteLiveProgress.tsx`, `live-progress.ts`）**：移除 Antigravity 普通运行态工具误标 `background: true`，补全 `argumentsJson` 解析及文件工具安全基名；修复 ACP 终态 `tool_call_update` 被回显 `run_in_background` 翻回永久运行态；Android `runRemoteSessionStream` 监听 `AppVisibility.visible` 回前台立即对账并防过旧 `detailBinding` 遮蔽新快照；双端按 `activeTurnKey` 重置耗时、待输入隐藏流光、前景/后台并存时前缀 `后台 ·` 并对同文案去重、过滤 `[local_path_redacted]` 占位符，并修复空舞台占位区误触发「回到最新 ↓」按钮。
- **打通全链路聊天内嵌图片渲染与 UI 细节打磨（`conversation/images.rs`, `privacy.rs`, `projection.rs`, `remote-event-validation.ts`, `message-images.ts`, `RemoteMessageImages.tsx`, `MessageImageModels.kt`, `ChatMessageImages.kt`, `MarkdownView.tsx`, `TranscriptBlockLayout.kt`, `RemoteComposerDock.kt`, `RemoteInterventionCards.kt`）**：Antigravity/Claude/Codex 历史与实时消息及手机/网页首发图片附件端到端携带受控内嵌图片（单条最多 6 张、快照尾部优先 `900 KiB` 预算，隐私脱敏绕过图片 base64），双端支持缩略图网格与点击全屏缩放灯箱；顺带收窄停止态模型胶囊防截断思考强度芯片、放宽提问卡片限高至 `380.dp` 并标注总项数、剥离正文独立 `<!-- ... -->` 注释行（`versionCode = 198`）。
## [2.8.60] - 2026-12-08
### Fixed
- **根治移动端自动登录卡死、僵尸重试与登出 `415`（`AgentGateway.kt`, `GatewayEndpoints.kt`, `AppController.kt`, `AuthGateScreen.kt`）**：引入 `RequestCancellation` + `withCancellableGatewayCall`，协程取消时立即在 IO 线程断开底层 socket 并在重试前中止，彻底消除切换账号后的僵尸 Attempt 2；收紧 `GET /v1/auth/me` 首轮读超时（`5.5s`）并在慢恢复时提供快捷 `"重新连接"`；修复 `POST /v1/auth/logout` 传空体触发 Fastify `415`（改为发送 `{}`）。
- **消除会话加载卡死、256 KiB 快照洪泛与预加载抢带宽（Android / Web / Remote Core / Gateway / Runner — `SessionPreloadCache.kt`, `RemoteSessionSync.kt`, `GatewayErrors.kt`, `RemoteEventTailFastScanner.kt`, `MarkdownMath.kt`, `remote-sse-sync.ts`, `remote-session-preload.ts`, `useRemoteSync.ts`, `remote-store-events-page.ts`, `remote-store-cache.ts`, `live_mirror.rs`）**：双端等待 `/hello` 返回时间戳后再预加载，Android 预加载并发降至 `1` 且进入未缓存会话时立即取消全部在途预加载；双端增量补拉领先 `detail.resume` 时直跳最新快照，Android 首轮未 seed 失败即显错、允许未 seed 前消费 SSE 快照并在 `seedResume` 提前止步省去多余空往返；提升 Android `SseLineParser` 上限至 `512 KiB`、`RemoteEventTailFastScanner` 回溯窗扩至 `2048 B` 并解析 `has_more`，消除 `MarkdownMath` `O(N²)`；Gateway 在 SQLite/热环分页中折叠同会话被覆盖的 `>= 4 KiB` 旧快照并将 `> 32 KiB` SSE 快照轻量化为 `history/snapshot_updated` 通知；Runner `live_mirror.rs` 为活跃快照引入按引擎冷却（Antigravity `15s` / 大会话 `10s` / 小会话 `4s`），全量回归单测与架构行数检查全绿（`versionCode = 197`）。
## [2.8.59] - 2026-12-08
### Fixed
- **根除 Android / 国产系统通知栏图标左右不一致（`ConversationShortcutSync.kt`, `AgentNotifications.kt`, `NotificationIconRenderer.kt`, `AppIconManager.kt`, `AppIconScreen.kt`）**：废弃导致澎湃 OS / ColorOS / OriginOS 右侧出现重复小缩略图而左侧仍锁死安装包默认绿底图标的普通通知 `setLargeIcon` 方案，全面升级为 Android 11+ 原生会话通知快捷方式（`ShortcutInfoCompat` 长效动态快捷方式 + `NotificationCompat.MessagingStyle` + `setShortcutId`），使通知卡片左侧主图标位直接渲染用户所选图标预设且右侧零冗余缩略图；切换图标时按预设轮换快捷方式 ID、清理旧预设/旧 `<activity-alias>` 缓存并静默热刷通知栏在显通知，修正延迟切桌面别名在 `applyIcon` 成功前误清 `pendingLauncherIconId` 的时序缺陷（Android 386 项单测与 `lintDebug` 全绿，`versionCode = 196`）。
## [2.8.58] - 2026-12-08
### Fixed
- **跨端提问回执与待办契约闭环（`projection.rs`, `remote-event-validation.ts`, `remote-store-validation.ts`, `session-tree.ts`, `LiveBindingSync.kt`, `SessionNotificationMonitor.kt`）**：补齐 `projected_remote_receipt`/`parseRemoteReceipt` 的 `question_id` 与中断标记、`RUNNER_HELLO_LIST_FIELDS` 的 `pending_questions` 及 Web `groupPendingQuestions` 待办聚合；修正 `RemoteTimeline` 分页键为 `hub_session_id`，补齐 Android JSON 回退清理、回执销通知与 `ActiveSessionsScreen` `canApprove`/`canDecline` 门控。
- **Gateway 权限护栏、洞察缓存隔离与 SQLite 邮箱审计（`remote-member-policy.ts`, `remote-insights.ts`, `remote-store-query-cache.ts`, `sqlite-account-store.ts`）**：拦截 `member` 借 `connect.initial_prompt` 传 `bypassPermissions`；隔离 `${period}:summary` 缓存键防剥离 `session_rows` 并升级引用计数 `SingleFlightCoalescer`；回执入库脱水热缓存附件、换绑清空 `remote_runner_insights`；`SqliteAccountStore.createAccount` 仅对 `singleAdmin` 预置验证并补齐邮箱审计。
- **共享核心、Runner 边界与全仓文档瘦身（`packages/remote-core`, `crates/runner`, `apps/web`, `apps/android`, `docs/*`）**：修复 `buildCommandAttemptKey` 首发附件压缩、`foldWithCache` 16 路 LRU、`createRafBatcher` 惰性监听、插件 `turn/interrupt` `turnId` 守卫、`ready.plugins` 128 截断、`:4200` 改名清缓存、双端零费排行回退 Tokens 及控制字节/`inline` 告警；全仓对齐 `2.8.58`（`versionCode = 195`），精简 33 份文档（Rust 579 + Node/TS 386 + Android 385 共 1,350 项单测全绿）。
## [2.8.57] - 2026-12-07
### Fixed
- **首屏 `/hello` 热刷新节流隔离（`AppDevicePluginActions.kt`, `runner-hello-sync.ts`, `RemoteInAppToast.tsx`）**：按 `(controllerIdentity, sessionEpoch, runnerId)` 隔离节流键并以 `CoroutineStart.LAZY` 消除竞态；修复提醒关闭按钮内边距与空标题回退（`SessionTreeTest` 验证）。
## [2.8.56] - 2026-12-07
### Added
- **跨机"正在工作"中枢与 `@xiaoran7/agenthub-remote-core`（`packages/remote-core/`, `apps/web/`, `apps/android/`）**：抽离零依赖无头核心并与 `contracts` 双向编译同构；上线 `ready` `1.5s` 热刷新、桌面运行候选置顶与内联新建台 `RemoteLaunchComposer.tsx`。
## [2.8.55] - 2026-12-07
### Fixed
- **Antigravity 新建项目绑定（`antigravity/{config,daemon,daemon_actions}.rs`）**：新增 `resolve_antigravity_project_for_workspace`，优先调 `CreateConversation` 绑定 `projectId`（盘符编码 `%3A`）防落入 "Outside of Project"。
## [2.8.54] - 2026-12-07
### Fixed
- **后台 SSE 保活与完成通知（`GatewayStreamHub.kt`, `SessionNotificationMonitor.kt`, `stream.ts`）**：启用 `notifyForegroundResumed(20s)` 与 Web `28s` 看门狗 + Web Locks，先订 SSE 再拉快照；修复后台工具未清漏报完成通知，切图标改退后台生效。
## [2.8.53] - 2026-12-07
### Performance
- **Runner 内存与空闲 I/O 百倍压降（`memory_trim.rs`, `meta_disk_cache.rs`, `daemon_wire.rs`）**：采用零 DOM 投影、`session_meta.db` 缓存、zstd 分片指纹与周期内存回收，Windows `WorkingSetPrivate` 降至 `0.82–2.23 MB`，空闲 CPU `<0.5%`。
## [2.8.52] - 2026-12-07
- 阻止待发消息提前计时或串入上轮工具（`resolveCurrentTurnScopeBlocks`）。
## [2.8.51] - 2026-12-07
- 新增近 10 活跃会话后台双并发预热。
## [2.8.50] - 2026-12-07
- 重绘单色立方体通知图标并同步 9 套 `AppIconPreset` 至 Android 8 类通知。
## [2.8.49] - 2026-12-07
- 打通 Claude/Codex/ACP 后台任务存活、子代理运行态聚合、`turn/plan/updated` 与正文时序分段。
## [2.8.48] - 2026-12-06
- 修复 Antigravity 后台步骤运行期误跳 `idle`。
## [2.8.47] - 2026-12-06
- 上线 20%/80% 聊天视口动态舞台与 SVG 微动效。
## [2.8.46] - 2026-12-06
- 用量"费用 / Tokens / 调用"指标切换器全局联动重排各维度排行。
## [2.8.45] - 2026-12-06
- 消除后台步骤阻塞尾部回复。
## [2.8.44] - 2026-12-06
- 修复 Android `MobileBottomBar` `.clip` 裁切未读角标问题。
## [2.8.43] - 2026-12-06
- 修复 Android R8 冷启动 `AgentPlatformApp` 提前返回导致的槽表崩溃。
## [2.8.42] - 2026-12-06
- 引入 `MAX_EVENTS_PAGE_BYTES` 分页、`hello.pending_approvals` 写透同步与 Claude `session_id` 轮中晋升。
## [2.8.41] - 2026-12-06
- 上线五栏底导、`Ctrl/Cmd+K` 命令面板与拇指区审批坞。
## [2.8.40] - 2026-12-06
- 上线 Android 零 DOM `FastJsonReader`、`connect_initial_prompt` 原子首发与目录监听唤醒。
## [2.8.39] - 2026-12-05
- Android 新增"正在工作"页、自定义头像、亚克力玻璃与动态壁纸。
## [2.8.38] - 2026-12-05
- 清理双端残留商业套餐字样。
## [2.8.37] - 2026-12-05
- 用量新增 `summary_only` 与 SQLite SWR 缓存。
## [2.8.36] - 2026-12-04
- Gateway 新增恢复点索引与零解析 SSE。
## [2.8.35] - 2026-12-04
- 空独占 Codex 释放前先保存。
## [2.8.34] - 2026-12-04
- 支持构建哈希目录发现 Claude、Antigravity 实时接管校验与 Gateway 20k/256 MiB 双上限回放。
## [2.8.33] - 2026-12-03
- 修复 Web 洞察路由路径。
## [2.8.32] - 2026-12-03
- Antigravity Desktop 只读预览直读实时状态。
## [2.8.31] - 2026-12-03
- Android 支持进程重建后通知深链恢复、重连补查锁屏审批及 Antigravity 生成期实时预览校准。
## [2.8.30] - 2026-12-03
- Gateway 升级 `ws` 至 `8.23.1` 修复 `CVE-2026-48779`。
## [2.8.29] - 2026-12-03
- Android 默认折叠思考摘要。
## [2.8.28] - 2026-12-03
- 新增 600s 空闲子进程回收、Android 持久队列跨代对账与 Gateway `receipt_replay`。
## [2.8.27] - 2026-12-02
- 全引擎默认 `ConnectMode.PREVIEW` 打开。
## [2.8.26] - 2026-12-01
- 修复 `AgentMonitorService` 误刷重连通知与 `GatewayStreamHub` 订阅丢帧竞态。
## [2.8.25] - 2026-12-01
- 修复运行中 Antigravity 预览空白。
## [2.8.24] - 2026-11-30
- 上线 Remote Insights v1：按需输出有界用量与脱敏 MCP/技能/钩子清单及离线缓存降级。
## [2.8.23] - 2026-11-30
- 消除 Codex `compacted` 双倍记账。
## [2.8.22] - 2026-11-30
- 支持 Codex `.jsonl.zst` 归档扫描与子代理用量合并。
## [2.8.21] - 2026-11-29
- ACP `initialize` 对齐整型 `1`。
## [2.8.20] - 2026-11-29
- 加固 Android 瞬态重试与二次 `401` 探针。
## [2.8.19] - 2026-11-29
- 修复三端 WCAG AA 对比度、`:4200` 弹窗层级与 `RemoteTimeline` 80 组窗口化渲染。
## [2.8.18] - 2026-11-29
- 补齐 `toolCall`/`mcpToolCall` 投影与回合结束自动闭合。
## [2.8.17] - 2026-11-28
- 对齐 `512 KiB` 投影与 `Close(1008)` 毒丸隔离。
## [2.8.16] - 2026-11-28
- 放行嵌套模型元数据修复 `1008 invalid_ready`。
## [2.8.15] - 2026-11-28
- `AgentMonitorService` 引入原子状态机。
## [2.8.14] - 2026-11-28
- 新增 `--codex-shared` 共享 `codex app-server` 模式并修正 Nginx `/assets/` `404` 缓存头。
## [2.8.13] - 2026-11-28
- `:4200` 引入 `local-web.token` 与 `fs_guard`。
## [2.8.12] - 2026-11-27
- Android 和 Web 隐藏 Codex 助手回复末尾的内部记忆引用。
## [2.8.11] - 2026-11-27
- 上线控制权释放与空闲回收、远程目录浏览器、Android 通知守护及重启镜像同步。
## [2.8.10] - 2026-11-26
- 后台异步启动 `CodexAppServer` 并先发引导 `ready` 帧。
## [2.8.9] - 2026-11-25
- 打磨 Android 排版并将 `ws-{display}-{hash16}` 工作区标签同步至跨端目录。
## [2.8.8] - 2026-11-25
- 收紧反代信任跳数、WS 载荷边界、SQLite 锁超时与异常恢复。
## [2.8.7] - 2026-11-25
- 修复并发锁序、跨代回执校验与客户端状态同步缺陷。
## [2.8.6] - 2026-11-25
- 解耦 `contracts`、`api` 与 `runner` 大模块并建立 `check-line-limits.py` 门禁。
## [2.8.5] - 2026-11-24
- 恢复 Android 跨机待办队列计数并保留滚动中工具展开态。
## [2.8.4] - 2026-11-23
- 修复 Android 真机键盘避让、长文本折行与顶栏热区。
## [2.8.3] - 2026-11-23
- 升级双端至 Qoder 青岚 / 森墨视觉令牌体系。
## [2.8.2] - 2026-11-23
- 引入 `outbound_lanes.rs` 优先级车道与 `live_mirror.rs` 桌面实时镜像。
## [2.8.1] - 2026-11-22
- 加固 ACP 插件公共 HTTPS 源、SHA-256 校验与 SSE 广播。
## [2.8.0] - 2026-11-20
- 构建以 Runner 为权威源的 ACP v1 插件生态（`~/.agenthub/plugins/`）。
## [2.7.17] - 2026-11-20
- 修复 Gateway 运行时依赖 Fastify 和 fast-uri。
## [2.7.16] - 2026-11-20
- Gateway 核验 Runner 声明的 Codex 会话控制能力。
## [2.7.15] - 2026-11-20
- 固定 Web 容器中静态资源的读取权限。
## [2.7.14] - 2026-11-20
- Codex 浏览仅恢复历史不抢写锁。
## [2.7.13] - 2026-11-19
- 目录查询移至独立只读线程。
## [2.7.12] - 2026-11-19
- 按轮次生成 Claude 流式消息 ID。
## [2.7.11] - 2026-11-19
- 修复首屏快照与 `/hello` 同步间 Agent 数量跳变竞态。
## [2.7.10] - 2026-11-19
- 托盘配置页去硬编码，改为从本机真实配置动态探测。
## [2.7.9] - 2026-11-18
- 同步跨端版本号与发布构建元数据。
## [2.7.8] - 2026-11-18
- Antigravity 与 Codex 远程控制与用量完整度对齐 Claude Desktop。
## [2.7.7] - 2026-11-18
- 完成 Mobile Web / PWA 窄屏自适应与原生 Android 对齐。
## [2.7.6] - 2026-11-18
- 优化 Web 控制台与 `:4200` 面板会话切换与快捷键交互。
## [2.7.5] - 2026-11-18
- 完成 Gateway、Web 与 Runner 审查硬化与索引提速。
## [2.7.4] - 2026-11-17
- 新增 `discover_live_antigravity_models` 实时探测本机模型列表。
## [2.7.3] - 2026-11-16
- 新增 `AntigravityProcessSession` 持久化 `stream-json` 双向接管。
## [2.7.2] - 2026-11-14
- 新增按需 `agenthub-runner ui` WebView2 子进程与纯 Win32 GDI 托盘。
## [2.7.1] - 2026-11-12
- 引入 `Arc<str>` 驻留池与 `UsageIndexDb` 冷热分层 SQLite 账本。
## [2.7.0] - 2026-11-11
- `apps/web` 迁至 Vite 8 静态产物 + `nginx:1.29-alpine` 同源反代。
## [2.6.23] - 2026-11-11
- 拆解六大单体 Rust 文件为 24 个子模块。
## [2.6.22] - 2026-11-11
- Web 侧栏新增跨机"要你处理"置顶队列（`AttentionQueue.tsx`）。
## [2.6.21] - 2026-11-11
- 双端乐观气泡改按用户行数阈值退避。
## [2.6.20] - 2026-11-10
- 修复 Android 输入法遮挡与双重导航栏留白。
## [2.6.19] - 2026-11-10
- 路径局部替换 `[local_path_redacted]`。
## [2.6.18] - 2026-11-10
- 修复 Android Material 3 默认亮色（Paper）配色层级并重构 `RemoteScreen` 对话卡片留白与视觉层次。
## [2.6.17] - 2026-11-10
- 修复 Runner 误将 Claude Desktop DPAPI 加密密文当作明文 Bearer 注入导致的远程调用 `401` 认证失败。
## [2.6.16] - 2026-11-09
- 补全 Codex 与 Antigravity 运行时网关成对环境注入。
## [2.6.15] - 2026-11-09
- Android 持久化记忆网关地址与登录邮箱。
## [2.6.14] - 2026-11-09
- 修复网页端选择 `claude-*` 模型别名直连裸上游网关时的 `503` 路由失配。
## [2.6.13] - 2026-11-09
- 隔离 Runner 子进程继承的宿主环境冲突变量。
## [2.6.12] - 2026-11-08
- Runner 向平台 `hello.models.agents.claude_code` 完整上报上游网关真实模型清单。
## [2.6.11] - 2026-11-08
- Runner 直连裸上游网关时保留客户端所选真实模型 ID。
## [2.6.10] - 2026-11-08
- Android 自适应启动图标背景改为全透明图层以贴合系统桌面视觉。
## [2.6.10] Windows Runner 构建记录（2026-11-08）
- 同步构建归档 Windows `agenthub-runner` `v2.6.10` Release 二进制。
## [2.6.9] - 2026-11-07
- 统一 Android 启动图标、启动画面与单色主题层至与 Runner 托盘、Web 控制台同源的品牌图形资产。
## [2.6.8] - 2026-11-07
- `storableFrame()` 剥离 `ready` 大字段。
## [2.6.7] - 2026-11-07
- `GET /v3/remote/sessions` 瘦身为轻量头。
## [2.6.6] - 2026-11-07
- Android 附件增加 8KB UTF-8 多字节字符边界嗅探防 UTF-16/Latin-1 乱码。
## [2.6.5] - 2026-11-07
- Android 修复 `TurnSeed` 跨会话串味为单次消费。
## [2.6.4] - 2026-11-07
- Android 独立识别 `claude_desktop` 与 `gemini_cli` 模型目录。
## [2.6.3] - 2026-11-06
- Android 对齐模型/推理强度/权限选择、SAF 多附件上传、上下文容量环与三套高对比主题（石墨/午夜/纸墨）。
## [2.6.2] - 2026-11-06
- 清理 Android `minSdk=26` 下不可达的旧密度位图。
## [2.6.1] - 2026-11-06
- 完成 Android v2.6.0 审查 15 项修复：修复全新安装登录校验死锁、单例缓存 `AgentGateway`、`seedResume` 快照首帧偏移、`EventWindow` 容量封顶、屏幕旋转 `Application` 级保活及密码移出 `savedState`。
## [2.6.0] - 2026-11-05
- **原生 Android 客户端整体重写 (`apps/android/`)**：全面迁移至 `@agent-pulse/contracts/remote` Remote v3 协议。
## [2.5.6] - 2026-11-05
- Runner 支持孤儿网关配置自动回退。
## [2.5.5] - 2026-11-03
- 修复普通浏览器访问同名标题网页时误关 Runner 本地应用窗口的缺陷。
## [2.5.4] - 2026-11-02
- 移植 `magpie` 句柄级变更探测与全客户端模型用量解析。
## [2.5.3] - 2026-10-20
- 修复多目录同名会话移入回收站时的覆盖冲突。
## [2.5.2] - 2026-10-19
- 重建 9 帧高辨识度浅色六边形托盘图标。
## [2.5.1] - 2026-10-19
- 内嵌控制台收敛为 `会话 / 智能体 / 用量 / 工作区` 四主视图加统一设置页。
## [2.5.0] - 2026-10-19
- 对标上游 `magpie` 将设置弹窗重构为五分区独立视图 `#view-settings`。
## [2.4.99] - 2026-10-19
- 根除 `remote_host.rs` `events_queue` 可重入死锁。
## [2.4.98] - 2026-10-19
- 新增网关会话亲和卡片与 4 语言接入代码切换器、顶栏设置齿轮（`Ctrl+,`）、High-DPI Win32 托盘加载以及移动端可展开工具/思考手风琴卡片。
## [2.4.97] - 2026-10-19
- 修复 ZCode 子查询漏计与子代理汇总并将 9.8 万行聚合提速至 `0.39s`。
## [2.4.96] - 2026-10-19
- 新增跨 Claude/Codex/ACP 的 `<=64 KiB` 路径脱敏审批 Diff 预览。
## [2.4.95] - 2026-10-19
- 内嵌 Web 控制台引入 Shimmer 骨架屏、3 次轮询/15s 空状态宽限期与 12s 摘要缓存。
## [2.4.94] - 2026-10-18
- Android 引入对标 `stablyai/orca` 的多设备控制舱与虚拟终端按键行。
## [2.4.93] - 2026-10-18
- 完成开源工程治理、仓库社区标准文件、大模型检索索引与宣发文档体系建设。
## [2.4.92] - 2026-10-18
- 将 `crates/runner/resources/dashboard.html` 内联的 1700 行脚本拆分为独立 `app.js` 并纳入语法检查。
## [2.4.91] - 2026-10-18
- 对标 magpie 桌面极简规范。
## [2.4.90] - 2026-10-18
- 修复内嵌控制台 `#sideToggle` 侧边栏开关被外层容器遮挡失效的问题。
## [2.4.89] - 2026-10-18
- 为内嵌控制台引入 View Transitions 页面切换、分组折叠缓动、弹窗进出场过渡、数字插值滚动与悬停微交互。
## [2.4.88] - 2026-10-17
- 移除 Edge App 模式下的异色系统标题栏割裂感。
## [2.4.87] - 2026-10-17
- 删除内嵌控制台顶栏与侧栏冗余分组小标题（工作台/洞察/系统）。
## [2.4.86] - 2026-10-17
- 内嵌控制台默认窗口尺寸收敛至 820×600。
## [2.4.85] - 2026-10-17
- 内嵌控制台默认窗口尺寸由 1240×820 收敛至 980×720。
## [2.4.84] - 2026-10-17
- 修复内嵌控制台侧边栏拖拽宽度与响应式断点冲突导致的分界线错位问题。
## [2.4.83] - 2026-10-17
- 修复内嵌控制台 `#sideToggle` 窄屏切换失效。
## [2.4.82] - 2026-10-17
- 修复 `remote_host.rs` `discover()` 扫描超时或瞬态空结果覆盖既有非空会话缓存导致偶发显示 0 条历史会话的缺陷。
## [2.4.81] - 2026-10-17
- 内部过渡版本号，扫描侧空洞修复直接并入 v2.4.82 发布。
## [2.4.80] - 2026-10-17
- `apps/web` 对齐 `agenthub-runner` 最新模型目录探测、多 Provider 分页与 Token 用量聚合契约。
## [2.4.79] - 2026-10-17
- 修复 `remote_host.rs` `thread/list` 跨 Provider 分页边界截断与重复问题。
## [2.4.78] - 2026-10-16
- 根治桌面工作目录残留 `agenthub.db` 与启动控制台黑框闪烁。
## [2.4.77] - 2026-10-15
- 对标 `yetone/magpie` 重构 `crates/runner/src/collectors/workspace.rs` 全局工作区深度发现、路径还原与模型真实用量聚合引擎。
## [2.4.76] - 2026-10-14
- 移除多租户商业化遗留组件。
## [2.4.73] - 2026-10-12
- 收敛本地开发辅助资产与 `.gitignore` 规则。
## [2.4.72] - 2026-10-10
- 跑通 Gateway + Web + Runner + Codex 真实自部署全链路。
## [2.4.71] - 2026-10-10
- 重构 `remote.css` 运行中工具卡片 Shimmer 与滚动容器。
## [2.4.70] - 2026-10-10
- 增强 `apps/web/src/server/gateway-proxy.ts` `isLoopbackOrContainerHost` 判定以放行 Docker Compose 容器内网反代。
## [2.4.69] - 2026-10-10
- 战略重心收敛至 Runner + Gateway + Web 自部署核心链路。
## [2.4.68] - 2026-10-08
- 根目录 `package.json`、`package-lock.json` 与部署编排配置统一由 `agent-pulse` 规范命名为 `agenthub`。
## [2.4.68] - 2026-10-07
- 新增 `ClaudeProcessSession` 将 Claude Code 驱动方式由单次 `--resume` 拉起升级为本地常驻 stdin/stdout 流式双向进程控制。
## [2.4.67] - 2026-10-06
- 清理 Web 端废弃的 17 个旧版监控工作台组件与冗余动画库依赖（`gsap`）。
## [2.4.66] - 2026-10-05
- 实现对话轮次中间思考与工具执行过程统一折叠收敛。
## [2.4.65] - 2026-10-05
- 实现连续工具调用分组折叠与分段展开。
## [2.4.64] - 2026-10-04
- 在 Rust 转录解析层过滤 `isApiErrorMessage` 与 `<synthetic>` 合成 429 报错气泡。
## [2.4.63] - 2026-10-04
- 补全 Claude Code 深度思考与上下文压缩流式状态遥测。
## [2.4.62] - 2026-10-04
- 实现同工作区会话状态吸收合并与 `realSessionId` 动态更新。
## [2.4.61] - 2026-10-04
- 规范化 `NativeSessionHost` 会话内部前缀。
## [2.4.60] - 2026-10-04
- 打通 CC Switch 活跃数据库路由与上游 `/v1/models` 实时模型探测。
## [2.4.59] - 2026-10-04
- 实现会话首条指令自适应智能命名、前缀规范化交叉索引、无转储残留僵尸会话淘汰与 LocalStorage 孤儿缓存自动清洗。
## [2.4.58] - 2026-10-02
- 修复已有会话续聊模型参数丢失与第三方网关 429 递归重试风暴。
## [2.4.57] - 2026-10-01
- 修复新建会话异步拉起瞬态路由假死、成功回合静默退出误报失败与多 Provider 绑定识别偏差。
## [2.4.56] - 2026-10-01
- 新建会话跳过磁盘探测实现零延迟启动。
## [2.4.55] - 2026-10-01
- 修复新建 Claude 会话误带未初始化随机 UUID 执行 `--resume` 导致的报错。
## [2.4.54] - 2026-09-29
- 新增 `WindowControls.tsx` 优化无边框窗口拖拽与标题栏控件。
## [2.4.53] - 2026-09-29
- 移动端 UI 全面去 Demo 化并迁移至暖中性色视觉体系。
## [2.4.52] - 2026-09-28
- 对标 Claude Desktop 重构顶栏工具条并升级进行中会话实时状态反馈。
## [2.4.51] - 2026-09-28
- 优化 `remote-store.ts` `commandHistory` 按会话列走复合索引查询。
## [2.4.50] - 2026-09-28
- 过滤 `~/.claude/projects/**/*.jsonl` 中无实质消息的空会话文件。
## [2.4.49] - 2026-09-28
- 修正 `turn_state` 与 `execution_state` 对字符串与 JSON 状态对象的双格式解析。
## [2.4.48] - 2026-09-28
- 新增 `claude_gateway.rs` 自动探测 CC Switch / Claude-3p 本地网关配置与路由模型映射。
## [2.4.47] - 2026-09-27
- 新增 `classifyTool` 多维工具分类、差异比对展示、交互式提问卡片与富上下文审批卡片。
## [2.4.46] - 2026-09-27
- 重构 `discover_claude_binary()` 为候选收集、版本探测与择优回退机制。
## [2.4.45] - 2026-09-26
- 重写 `ContextCapacityPopover` 仅展示 Provider 实测上报的分类 Token 计数。
## [2.4.44] - 2026-09-26
- 移除 `sessionDisplayTitle` 将缺失标题回退为工作区目录名的冗余逻辑（统一回退为短 ID）。
## [2.4.43] - 2026-09-26
- 修正远程连接状态指示灯逻辑：当 `snapshot.realtime_connected` 为真时正常亮绿灯（`online`）。
## [2.4.42] - 2026-09-26
- 侧边栏工作区目录优先按所含有效会话数降序排列。
## [2.4.41] - 2026-09-26
- 自动过滤集成测试通过 `os.tmpdir()` 产生的临时工作区。
## [2.4.40] - 2026-09-26
- 侧边栏工作区目录默认保持折叠并记忆展开状态。
## [2.4.39] - 2026-09-26
- 默认主题统一对齐为清爽亮色模式。
## [2.4.38] - 2026-09-26
- 树状侧边栏引入会话级与工作区级渐进分页加载。
## [2.4.37] - 2026-09-26
- 清理测试遗留伪造设备名并将本机历史碎片设备 ID 统一归集至唯一本机节点。
## [2.4.36] - 2026-09-26
- 侧边栏重构为设备 -> Agent -> 工作区 -> 会话 4 级文件夹层级树。
## [2.4.35] - 2026-09-25
- 抽离纯函数 `session-tree.ts`（含 12 项单测）构建四层会话树与顶部面包屑导航。
## [2.4.34] - 2026-09-25
- Web 端在 Host 换代后自动按新代次重连已选会话并触发有界历史回放。
## [2.4.33] - 2026-09-25
- Daemon 为缺少原生历史回放的 Provider 生成有界会话快照并沿远程事件链路下发。
## [2.4.32] - 2026-09-25
- 加宽 Web 远程会话阅读区与输入框。
## [2.4.31] - 2026-09-25
- Web 登录页与远程续聊界面视觉对齐。
## [2.4.30] - 2026-09-25
- 完成 Web Console 响应式抽屉与 Android Jetpack Compose 原生对话界面双端移动端 UI 重构与全端版本同步。
## [2.4.19] - 2026-09-19
- 修复 `load_session_conversation` 传入前缀化会话 ID未剥离前缀导致 Claude Code 历史会话解析为空的缺陷。
## [2.4.18] - 2026-09-19
- 将 Google Antigravity 与 xAI Grok Build 接入后端统一 Remote 控制流。
## [2.4.17] - 2026-09-18
- 设置面板新增插件商城。
## [2.4.16] - 2026-09-18
- 修复 ZCode app-server 无头模式启动时内存模型目录为空导致自定义模型历史会话恢复报错本机会话不可用的缺陷。
## [2.4.15] - 2026-09-17
- 完成三套主题语义化配色重构。
## [2.4.1] - 2026-09-15
- 新增 `ZCodeAppServer`直驱 `zcode.cjs app-server`。
## [2.3.6] - 2026-09-14
- Web 端根路径 `/` 移除旧版 `LegacyPanelPage` 监控大屏。
## [2.3.5] - 2026-09-12
- Web/Android 对齐 Remote 创建状态机。
## [2.3.4] - 2026-09-10
- 对齐 Web/Android v3 Remote 创建、恢复、续聊、审批与中断契约文档。
## [2.2.0] - 2026-09-02
- 新增 `list_agent_models` 从本机 Agent 实测会话聚合可用模型列表（去硬编码）。
## [2.1.0] - 2026-09-01
- 支持多 Agent 模型动态切换与记忆持久化。
## [2.0.8] - 2026-09-01
- 发布 AgentHub 2.0.8 Windows x64 安装包。
## [2.0.7] - 2026-09-01
- 发布 AgentHub 2.0.7 Windows x64 安装包。
## [2.0.6] - 2026-09-01
- 重构双栏低噪音工作台 UI。
## [2.0.5] - 2026-09-01
- 侧边栏按 Provider 供应商分组组织会话。
## [2.0.4] - 2026-09-01
- 登录界面新增重新打开授权网页与取消重登控制面板。
## [2.0.3] - 2026-09-01
- Windows 端改用原生 `ShellExecuteW` API直调默认浏览器。
## [2.0.2] - 2026-09-01
- 修复 Windows 下 `cmd /c start` 调起浏览器时 `&` 字符截断 OAuth URL 查询参数的缺陷。
## [2.0.1] - 2026-09-01
- 桌面端 Rust 实现 RFC 8252 §7.3 本地临时回环端口PKCE 静默登录。
## [2.0.0] - 2026-09-01
- 落地 AgentHub v2.0 统一多 Agent 远程控制平面全栈基线。
