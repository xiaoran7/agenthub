# Windows 一键接入包

将 `agenthub-runner.exe`、`Connect-AgentHub.cmd`、`Connect-AgentHub.ps1` 置于同一目录，双击 `Connect-AgentHub.cmd` 输入自部署服务器地址与 10 分钟一次性连接码即可绑定启动。

- 连接码通过环境变量 `AGENT_PLATFORM_BINDING_CODE` 注入，不落命令行审计日志；身份与状态存于 `%LOCALAPPDATA%\AgentHub`，后续启动自动复用。
- 自定义工作区与端口：
  ```powershell
  .\Connect-AgentHub.ps1 -ServerUrl https://agent.example.com -Workspace C:\Projects\demo -WebPort 4200
  ```
- 源码构建：`cargo build --release -p agenthub-runner`（产物 `target\release\agenthub-runner.exe`）。
