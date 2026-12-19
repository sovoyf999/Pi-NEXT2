---
name: ssot-ci-concurrency
description: "CI/CD 与并发调度：Docs Fast-Path 与未知路径 Fail-Closed 路径路由、Aggregator-Only 分支保护（只锁聚合 job，不锁分片名）、第三方 Action 锁 40 位 Commit SHA + 最小权限 permissions: contents: read、同仓自合入禁 pull_request_target、避开 SC2153 环境变量大小写冲突与 ${{ env.HOME }} 陷阱、大缓存命中跳过重复校验、正交多车道连续 Agent 队列。改 CI/workflow、调分支保护、排查 Actions 或并行任务时使用。"
---

# CI/CD 与并发调度

## 1. 路径路由：Docs Fast-Path + 未知路径 Fail-Closed

- 纯文档变更（`docs/`、README、CHANGELOG、模板、LICENSE）跳过重型构建/E2E，只跑轻量 lint/治理检查。
- **未知路径一律 fail-closed 跑全量**；绝不用宽 allowlist 把运行时代码、构建脚本、路由配置悄悄放走。
- 路由逻辑必须有单元测试：① 纯文档 PR ② 代码 PR ③ 未知路径 ④ `main` push / `merge_group` ⑤ 路由自身或构建脚本改动 → 全量。
- 路由脚本放在受保护路径里（改它等于改「谁不用被检查」）。

## 2. Aggregator-Only 分支保护

- 分支保护/Ruleset **只锁聚合 job**（如 `ci-gate`、`codeql-gate`、`e2e-gate`），不锁具体分片名。
- 聚合 job 用 `needs: [...]` + `if: always()`，显式检查每个 needs 的 result：
  - `success` → 通过；
  - `skipped` → 只有在路由判定「文档车道」等合法原因时才算通过；
  - `failure` / `cancelled` / 未知 → 一律 Fail。
- 分片数从 2 → 4 → 8 时只改 matrix，不动分支保护。

## 3. 供应链与权限

- 所有第三方 Action 锁定完整 **40 位 Commit SHA**（可带版本注释）。
- 顶层显式 `permissions: contents: read`，按 job 最小化授权；checkout 加 `persist-credentials: false`。
- 禁止 `pull_request_target` 执行不受信任代码；同仓自动合并用 `pull_request` + head repo 校验 + 从默认分支 sparse-checkout 策略脚本。
- 控制面脚本优先零依赖（Python 标准库 / 原生 Node），Workflow YAML 只做薄 I/O 胶水，方便本地直接跑单测。

## 4. 已知陷阱

- **`SC2153`**：同一步骤里 `env:` 大写变量（如 `TARGET_SHA`）与 bash 小写局部变量同名，`actionlint` 内嵌 shellcheck 会报「疑似拼写错误」。改局部变量名，不要 `# shellcheck disable`。
- **`${{ env.HOME }}`** 在 workflow/job 级 `env:` 块里是空值；路径一律在 `run:` 里从 `$HOME` 派生。
- **缓存命中门控**：大工具链/二进制的下载、解压、SHA-256 校验放在 `if: steps.<cache>.outputs.cache-hit != 'true'` 内；key 绑锁文件/内容哈希（内容寻址即不可变）。
- **纯 CI 提速 PR 标题用 `ci:`**，别用 `perf:`。
- 云端/受限沙箱**不要跑本地无头 Chromium**（会挂死）；E2E 用 CI runner 的系统 Chrome（Playwright `channel: 'chrome'`）或真实浏览器预览。

## 5. 正交多车道连续 Agent 队列

- 1 Issue = 1 分支 = 1 PR；每条 lane 给一段有序的多 Issue 队列，开完一个 PR 立刻继续下一个，整队完成再汇总。
- 每个 lane prompt 写清**允许路径**与**禁止路径**；同文件依赖在同 lane 内串行，不跨 lane 并行。
- 估算工作量并按快慢搭配（重活 + 轻活组合），让各 lane 大致同时收尾。
- 避免同时给多个打开中的 Issue 打同一个 `lane:agent-N`（Agent 按标签自动认领时会抢）；只标当前 wave，或用队列 prompt 指定顺序 + `status:in-progress` 逐条认领。
