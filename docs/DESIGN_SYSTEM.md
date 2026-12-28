# AgentHub 设计系统 (DESIGN_SYSTEM)

## 1. 双表面与色彩令牌（Qoder 青岚 / 森墨）
- **Web 状态文字**：会话徽标使用成对的 `--remote-badge-*` 前景和背景；洞察错误提示使用 `--remote-red` 与 `--remote-status-error-*`。警告渐变各停点在亮暗主题下都需满足 `4.5:1`，减少动态效果时去掉渐变并使用 `--remote-amber` 纯色文字。
- **Web 读屏反馈**：字段错误通过 `aria-invalid` 与 `aria-describedby` 关联当前输入框，通用错误不标记字段。复制成功和筛选结果复用根部 `role="status"`；筛选初次展示不播报，输入停止 280 毫秒后播报，隐藏或卸载时取消待播报消息。
- **跨端表面（`apps/web` & `apps/android`）**：桌面三栏、移动五栏底导 + 侧栏置顶 `"正在工作"` 队列；**本机表面（`:4200` & `tray_menu/`）**：沿用 [yetone/magpie](https://github.com/yetone/magpie) 原语与纯 Win32 GDI 托盘卡片。
- **令牌与无障碍**：青岚 Mint Light（背景 `#F7FAF8`、表面 `#FFFFFF`、主文 `#16221C`、强调 `#1F6A57` `6.2:1`）/ 森墨 Forest Dark（背景 `#0F1110`、表面 `#171A18`、主文 `#F4F5F3`、强调 `#8EE5A1` `13.2:1`），状态兼具颜色与文字，禁装饰 Emoji，数字 `tabular-nums`；Web 端通过 `--remote-on-danger`、`--remote-control-border`、`--cds-focus-ring-*` 与 `--a11y-target-min: 24px`（粗指针/移动端热区 `>=44px/dp`）配合单测守卫 WCAG 2.2 AA 对比度、焦点环、模态 Escape/IME 守卫与键盘 ARIA 导航。

## 2. 60 FPS 与拇指区人机工程
- 禁用 `background-attachment: fixed` 与滚动多层 `backdrop-filter`；动效仅绑 `transform`/`opacity`；流式采用 20%/80% 视口舞台、尾部增量折叠与单行动作 Text Shimmer。
- 新建入口置右下角胶囊 FAB；新建台（Android `LaunchScreen.kt` + Web `RemoteLaunchComposer.tsx`）采用引擎卡片与折叠高级项；审批/提问与急停统一置于底部拇指区。
