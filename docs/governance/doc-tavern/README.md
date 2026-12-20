# Doc Tavern — 四角色对抗评审（精简版）

Doc Tavern 是**文档与结构可读性**的评审形式，不是第二套 CI：代码正确性、脚本行为、测试结果只信确定性门禁；任何「我觉得能跑」在酒馆里都不算证据。对照上游 Fermix 的 `docs/governance/doc-tavern/`（README / RUBRIC / SOP / personas）整理了本仓精简版。

## 双轨分治（硬边界）

| 轨道 | 判定内容 | 事实源 |
| --- | --- | --- |
| 确定性 CI | 代码对不对、脚本会不会红、扩展协议是否一致、构建能否通过 | `tools/verify-*.mjs`、`tools/*.test.mjs`、`.github/workflows/ci.yml` 的真实输出 |
| Doc Tavern | 文档是否与实际一致、结构是否可读、职责是否清晰、脚本/测试是否膨胀 | 仓库文件、CI 输出摘要、用户场景 |

- CI 红的 PR 不进酒馆评审；先修绿再说。
- 酒馆不能要求改代码正确性（那是 CI 的事），只能要求补证据、删冗余、改结构。
- **事实核查（一票否决）是全员义务**：每条结论都要能给出命令与输出摘要，事实不符直接 `blocked`。

## 四个固定角色（personas/）

| 角色 | 文件 | 看什么 | 一票否决触发 |
| --- | --- | --- | --- |
| Android 权限与路径安全红队 | `personas/01-android-security-red-team.md` | 权限模型/确认扩展、私有目录与路径校验、WebView↔Bridge、导出组件/Intent、供应链 pin | 把 fail-open 写成 fail-closed，或文档/改动引入越权、路径穿越、误导贴密钥 |
| 本地运行时 / ABI 专家 | `personas/02-runtime-abi-expert.md` | Node/Pi 本地运行时、usr.zip 解包/RPATH、JNI 与 ABI（Fermix `FMX1`、黄金头快照、arm64-v8a 符号）、targetSdk 约束 | ABI/兼容性陈述与快照、符号或实测矛盾，或破坏 targetSdk 28 前提 |
| 真实手机用户审稿人 | `personas/03-real-phone-user.md` | 真机步骤：能不能照着点、权限弹窗、键盘/底栏遮挡、离线与流量、存储 | 用户可见流程走不通，或术语没有白话解释导致误操作 |
| CI / 测试减熵评审员 | `personas/04-ci-test-entropy.md` | 门禁是否重复、测试是否按契约域组织、有没有按叙事堆文件/用例、文档漂移 | 没有输出非空「删 / 并 / 收口」清单，或新增文件 > 2 无收口理由 |

## 动态路由（默认）

每次只激活 **2–3 个最对口角色**；事实核查由在场角色共同执行（必做）。

- 改 `AGENTS.md` / `SECURITY.md` / 工作流 / 标签协议 → Android 权限与路径安全红队 + CI / 测试减熵评审员 + 本地运行时 / ABI 专家。
- 改 README / 用户文档 / 向导 → 真实手机用户审稿人 + CI / 测试减熵评审员。
- 改 Pi 扩展、本地运行时、JNI/ABI 相关 → 本地运行时 / ABI 专家 + CI / 测试减熵评审员 + Android 权限与路径安全红队。
- 架构级总纲或维护者指定 → 全量模式（四个角色全部到场）。

## 配套文档

- 量化放行标准：[`RUBRIC.md`](RUBRIC.md)
- 流程与归档：[`SOP.md`](SOP.md)
- 评审模板：[`review-template.md`](review-template.md)
- 角色检查表：[`personas/`](personas/)
