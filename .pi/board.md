# Pi Desktop 本地任务看板（local 唯一事实源）

标签语义见 `docs/governance/LABELS.md`。Agent 只能认领 `[agent:ready]`、`[lane:1..3]`，且不能同时认领 `[human:architecture]`。勾选子任务请由 `tools/governance-engine.mjs` 执行，别手改门禁。

- [ ] [agent:ready] [lane:1] [track:docs-tests] 本地治理工作流文档与标签协议
  - [x] 编写 docs/governance/LABELS.md
  - [ ] 补齐 Doc Tavern 角色与放行标准
  - [ ] README 双语文案同步
- [ ] [human:architecture] [lane:2] 评估未来 targetSdk 迁移方案
  - [ ] 架构师写出可执行选项后再拆成 agent:ready 子任务
