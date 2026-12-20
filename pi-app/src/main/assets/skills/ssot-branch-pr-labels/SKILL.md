---
name: ssot-branch-pr-labels
description: "分支、PR 与标签体系：独立分支开发（严禁直推 main）、软硬 PR 拆分（硬 PR 放代码/CI，软 PR 放文档/模板）、英文 Conventional Commits（纯 CI 提速用 ci: 而非 perf:）、双语折叠 PR/Issue 格式（顶部 <details><summary>简体中文</summary>...</details> + 英文正文 + Closes #N / Refs: #N / Tracking: none）、四层正交 GitHub Labels（human:architecture / agent:ready、lane:agent-1..4、status:*、review:* / impact:*）。开分支、写 PR、设计或使用标签时使用。"
---

# 分支、PR 与标签体系

## 1. 分支与范围

- 只在从最新 `origin/main` 拉出的**独立分支**工作；严禁直推 `main`，未经授权不得代合。
- **软硬 PR 拆分**：
  - 硬 PR：业务逻辑、构建、验证门禁、依赖更新（需要严审）。
  - 软 PR：文档、模板、链接溯源、注释（低风险、可快速合入）。
- 一次审计同时涉及代码与文档时，优先拆开；不要把一个巨型 PR 当万能入口。

## 2. 提交与 PR 描述

- 标题用英文 Conventional Commits：`feat:` `fix:` `docs:` `ci:` `refactor:` `test:` `chore:`。
- **纯 CI 提速用 `ci:`，不要用 `perf:`**（`perf:` 留给运行时/产品性能，否则会触发不必要的性能回归套件）。
- PR 正文用双语折叠结构：

```markdown
<details>
<summary>简体中文</summary>

### 摘要
- 说明本 PR 解决的问题、核心改动及影响范围。

### 验证
- 列出实际执行的本地门禁命令与结果。

</details>

## Summary

- What changed and why.

## Tracking

Closes #N        <!-- 或 Refs: #N / Tracking: none，三选一 -->

## Verification

- [x] 本地 lint / 测试 / 门禁通过
- [ ] CI
```

- `Tracking` 只能写 `Closes #N`、`Refs: #N` 或 `Tracking: none`；**不要写成 `Tracking: #N`**。多个引用写成一条 `Refs: #N`，必要时另加 `## Related Issues`。
- 旧的 `## 简体中文` 标题格式已废弃（会破坏文档 SSOT，治理门禁应拒收）。

## 3. 四层正交 GitHub Labels

| 层 | 标签 | 用途 |
| --- | --- | --- |
| 主权切分 | `human:architecture` / `agent:ready` | 架构/高风险决策禁止 Agent 自动认领；规格锁死、验收明确才可认领 |
| 并发车道 | `lane:agent-1` … `lane:agent-4` | 独占执行槽位，正交隔离文件目录，避免多 Agent 互踩 |
| 运行状态 | `status:in-progress` / `status:blocked` | 标记实时状态，防重复认领 |
| 领域风险 | `review:security` / `review:ci` / `impact:breaking` | 表达真实风险；**不要用行数阈值**（如 `size:XL`）代替 |

## 4. Issue 与任务

- 任务追踪统一进 GitHub Issues，不在仓库根目录堆积过时 `TODO.md`。
- Agent 认领前先 `gh issue view`：确认 `agent:ready`、非 `human:architecture`、非 `status:blocked`。
- 每条 Issue 只占一条 lane；同目录依赖串行（Wave 1 → Wave 2），正交模块并行。

## 5. 合并纪律

- 交付前：CI 全绿、正文有真实验证、无未处理冲突。
- 自动合并仅限策略允许的低风险 PR；同仓自合入必须校验 `head.repo.full_name == github.repository`，策略脚本从默认分支 sparse-checkout，禁止 `pull_request_target`。
