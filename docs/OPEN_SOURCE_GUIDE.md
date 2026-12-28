# 开源仓库元数据与发布清单

## 1. 仓库标准元数据
- **Description**：`Remote Web console & mobile control plane for Claude Code, OpenAI Codex, and Antigravity. Continue sessions anywhere via PWA or Android.`
- **Topics**：`claude-code`, `openai-codex`, `ai-agent`, `agent-runner`, `session-manager`, `remote-control`, `web-ui`, `self-hosted`, `pwa`, `android`, `rust`, `typescript`

## 2. 物料与发布核对
- 收录清单见 [COMMUNITY_SUBMISSIONS.md](COMMUNITY_SUBMISSIONS.md)，问答种子见 [DISCUSSIONS_QA_SEEDS.md](DISCUSSIONS_QA_SEEDS.md)，多平台文案见 [LAUNCH_COPYWRITING.md](LAUNCH_COPYWRITING.md)。
- 发版前核对双语 `README*.md`、`llms*.txt`、上游署名（`yetone/magpie`、`stablyai/orca`）及全仓版本号一致。

## 3. GitHub Release 附件校验
- 先在草稿中上传全部附件，再发布 `vX.Y.Z` 标签。附件名仅用 ASCII 字母、数字、点、下划线和连字符，不能是 `.`、`..` 或 `-`。
- `AgentHub-<tag>-SHA256.txt` 必须逐个覆盖除清单和 `*.json` 元数据以外的全部附件。按文件名以 `LC_ALL=C` 升序排列，每行是 64 位小写 SHA-256、两个空格和文件名，使用 LF，每行末尾均有换行。请优先从可信构建结果生成清单。
- [Release Checksums](../.github/workflows/release-checksums.yml) 在发布后校验。仅缺失清单时补传，不覆盖已有清单；已有清单错序、内容不符、上传失败或附件发生变化均停止，不签发声明。手动补跑请从默认分支选择 `workflow_dispatch` 并填写已发布的 `tag`，同样可能补传清单和签发声明，不是只读操作。
- GitHub Artifact Attestation 的自定义类型为 `<仓库 URL>/attestations/release-checksums/v1`，只记录该标签、发布 ID 和清单摘要对应的附件校验结果。该流程不构建产物，不证明构建来源；自动补传的清单也不提供独立的来源保证。
