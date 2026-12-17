# Doc Tavern 操作流程（SOP）

## 1. 入口前置

- CI 必须全绿（门禁脚本的真实输出）；CI 红的 PR 不进酒馆评审。先修绿再说。
- 发起人在评审模板里写明本次路由（`dynamic` 2–3 个角色 / `full` 全量）与理由。

## 2. 角色分工

- 按 `README.md` 的四个角色从 `personas/` 取对应检查表；每条结论都给出文件:行号或「命令 + 输出摘要」。
- 事实核查由在场角色共同完成：抽查 ≥3 条关键陈述并贴实际输出摘要；任一不符 → `blocked`。
- 各角色只评审文档、结构、可读性与证据充分性；代码正确性由确定性门禁判定。

## 3. 结论与放行

- 按 `RUBRIC.md` 逐项核对；结论 `pass` / `conditional` / `blocked`，`conditional` 必须列出可验收的放行条件。
- CI / 测试减熵评审员的「删 / 并 / 收口」清单必须非空；没有清单不得放行。

## 4. 归档

- 本地模式：`node tools/governance-engine.mjs review "<标题>"` 或 `.pi/gate.json` 的 review 钩子写入 `.pi/reviews/`（含 `audit.jsonl` 审计行）。
- github 模式：生成可粘贴到 GitHub Discussions 的只读归档文本。
- 归档含：模式、角色、结论、事实核查摘要、发现、熵减清单、放行条件，并标注「只读归档；代码正确性由确定性 CI 判定」。
