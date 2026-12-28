# 项目规则 (AGENTS.md)

## 工作约定

- **协作与留痕**：开工先查 `git status --short` 保留其他会话改动；代码、配置或文档变更同步更新 `docs/CHANGELOG.md`。
- **分步授权**：本地测试、`git commit`、`git push` 与部署按用户授权分步执行；公开署名统一用 `Tanner`。
- **单一事实源**：`README.md` 放导航，本文件放约束，`docs/` 放协议与部署，`docs/CHANGELOG.md` 放历史，`MEMORY.md` 放偏好。
- **格式与纯净度**：UTF-8 无 BOM + 纯 LF（`\n`）+ 半角双引号 `""`；禁直角引号、相对时间词、内网 IP 或私有主机名。
- **安全红线**：禁提交凭据、私钥、Cookie、个人资料或运行数据库（`*.db`、`*-identity.json`）。
- **产物与收尾**：发版同步递增全仓版本（含 Android `versionCode`/`versionName`），安装包归档至 `Deliverables/AgentHub/` 并删旧包；GitHub Release 发布时由 `.github/workflows/release-checksums.yml` 自动校验已上传的 `AgentHub-<tag>-SHA256.txt`（要求纯 LF、小写 64 位 SHA-256、`LC_ALL=C` 排序且与二进制资产精确一致；缺失时自动生成并仅在条件 `publish` 任务中补传），随后在 `attest` 任务中为二进制产物签发 GitHub Artifact Attestations；历史版本补跑或复核可通过 `workflow_dispatch` 传入 `tag`（`vX.Y.Z`）手动触发；收尾清理临时进程。
- **Karpathy 四原则、奥卡姆剃刀与两步减法法**：动工前亮明假设、取舍与 Non-goals（**Think Before Coding**）；优先满足当前真实需求的最简实现、Fail Fast，禁为极低概率竞态或假想未来私自加抽象层、静默兜底、跨进程锁、墓碑状态机或无必要的同仓双轨兼容（**Simplicity First & 奥卡姆剃刀**）；只改直接相关代码，替换架构后删死代码并同步更新守卫脚本（**Surgical Changes**）；过商定门禁即停，不指望 one-pass 写出极简代码，大改动做通后对 `git diff` 专门跑一轮去冗余防御的减法审查（**Bounded Verification + 二次减法 Pass**）。

## 项目边界

- **核心拓扑**：官方 Agent 会话远程继续控制面。`agenthubd`（`crates/runner`）为本机唯一控制面（含 `:4200` 控制台、按需 `ui` WebView2 与原生托盘）；`services/api` 管鉴权与账本；`apps/web`（Vite 8 + Nginx）与 `apps/android`（Kotlin Compose）共用 Remote v3。
- **原生协议与单写者**：不自建推理循环，不代管 API Key。对接 Codex、Claude Code/Desktop、Antigravity（`agy`）与 ACP v1 插件；区分 `create`/`discover`/`resume`/`attach`/`preview`，`host_generation` 单写者隔离，转录收敛于 `crates/runner/src/conversation/`。
- **共享核心（SSOT）**：`packages/remote-core`（`@xiaoran7/agenthub-remote-core`，零依赖）承载协议、韧性 SSE、折叠、进度、预热、视口舞台、LaTeX 归一化与 ACP 校验，须与 `packages/contracts` 双向编译等价。
- **门禁与导航**：全仓源码须过 `python3 scripts/check-line-limits.py`（`<=800` 行）、`python3 scripts/check-repo-hygiene.py`（`npm run lint:hygiene`，校验 UTF-8 无 BOM、纯 LF 换行与 8 处清单版本同步）与 `npm run test:hygiene`（`python3 -m unittest scripts/test_check_repo_hygiene.py`）；Rust 跑 `cargo fmt/clippy/test`，Node 跑 `npm run format:check/typecheck/test`，Android 跑 `./gradlew testDebugUnitTest assembleDebug lintDebug`，容器镜像在仓库根目录跑 `docker build -f deploy/api.Dockerfile .` 与 `docker build -f deploy/web.Dockerfile .`。首次克隆后可执行 `npm run setup:hooks` 启用 `.githooks/pre-commit` 本地提交前守卫（对暂存文件强制执行 UTF-8 无 BOM 与 LF 校验，改动版本清单时校验全仓版本同步，并按暂存路径触发 `check-line-limits.py`、`npm run format:check` 与 `cargo fmt --all --check`；上述检查读取工作区文件，建议在干净工作区提交）。详见 [docs/README.md](docs/README.md) 与 [MEMORY.md](MEMORY.md)。
