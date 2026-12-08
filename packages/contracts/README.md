# AgentHub Contracts (`@agent-pulse/contracts`)

Runner、Gateway 与客户端共享的零依赖协议类型与白名单校验包：

- `src/index.ts`：v1 只读同步、Ed25519 设备派生与跨语言确定性验签。
- `src/remote.ts` / `src/insights.ts` / `src/plugins.ts`：Remote v3 命令、回执、`<=64 KiB` 脱敏 Diff、`ws-{display}-{hash16}` 工作区校验、插件与远端洞察契约。

```bash
npm run typecheck --workspace @agent-pulse/contracts
npm test --workspace @agent-pulse/contracts
```
