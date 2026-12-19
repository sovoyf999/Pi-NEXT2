# 人机分权与多 Lane 并发标签协议

本仓库把「谁能做、在哪条车道做、做到哪一步」写成 Issue/PR 标签，Agent 只看标签，不靠猜。

## 四类核心标签

| 类别 | 标签 | 含义 |
|---|---|---|
| 权限切分 | `human:architecture` | 涉及 `PiService.java`、`RuntimeInstaller.kt`、`pty.c`、协议与权限模型等架构/信任边界议题；**禁止 Agent 自动认领**，需人类架构师先拆成零歧义的子任务并改挂 `agent:ready` |
| 权限切分 | `agent:ready` | 规格锁死、验收标准明确、零歧义；允许 Agent 认领 |
| 并发车道 | `lane:agent-1` / `lane:agent-2` / `lane:agent-3` / `lane:agent-4` | 四个并发槽位（默认 2 账号 × 2 并发 Agent）；同时只允许一个任务占一条车道 |
| 状态 | `status:in-progress` / `status:blocked` | 正在推进 / 被依赖或审批阻塞 |
| 轨道隔离 | `track:docs-tests` | 纯文档、单测与脚本任务；**严禁触碰 `pi-app/` 核心源码与冻结配置** |
| 优先/破窗 | `track:no-seed` / `stage0-break-glass` | 与遗留代码解耦优先认领 / 冻结核心路径紧急破窗（仅人工可加） |
| 领域风险 | `review:security` / `review:ci` | 触碰认证、权限、CI 工作流或安全边界 / 改 CI 路由、缓存或合并自动化 |
| 领域风险 | `impact:breaking` | 破坏性 API、ABI、schema 或行为变更 |

> 风险维度用 `review:*` / `impact:*` 表达真实风险，不再使用 `size:XL` 这类机械行数阈值标签。

现有门禁豁免标签 `allow-gate-edit`、`allow-core-edit`、`large-pr-approved`、`stale-base-ok` 继续保留，语义不变。

## 初始化

```bash
node tools/governance-labels.mjs                    # 打印 gh label create/edit 脚本，dry-run
node tools/governance-labels.mjs --apply --repo sovoyf999/pi-desktop
```

`--apply` 是唯一会调用 `gh` 的路径；脚本不读令牌、不上传数据。CI 的 `verify-governance-unit.mjs` 只用纯 Node 测标签集合与脚本生成。

## 认领规则

1. Agent 只能认领同时满足 `agent:ready`、非 `human:architecture`、`非 status:blocked` 的 Issue。
2. 每条 Issue 必须带恰好一条 `lane:agent-*`；本地 `.pi/board.md` 用 `[lane:1..4]` 表达同一语义。
3. `track:docs-tests` 的任务只能改 `docs/`、`tools/` 测试与文档；碰 `pi-app/` 或冻结文件会被硬护栏拦截。
4. 本地并发由 `tools/governance-engine.mjs lane acquire` 分配锁与 git worktree；非 Git 目录使用 `.pi/locks/lane-<n>.lock` 路径白名单锁。

## Issue 清单自动闭环

PR 正文可重复写：

```
Check: #123 标签说明
Check: #124 门禁接入 CI
```

`sync-issue-checklist.yml` 在 PR 合入 `main` 后执行 `tools/sync-issue-checklist.mjs`，按关键词勾选对应 Issue 中未完成的 `- [ ]` 项。模板 HTML 注释里的自查框会被跳过，避免把元数据勾掉。
