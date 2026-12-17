<!--
标题必须是 Conventional Commits：feat/fix/docs/refactor/perf/test/build/ci/chore + 可选(scope) + ": " + 说明
例：fix(ui): 修复登录面板保存按钮被底栏遮挡

下面的每一节都要写实内容。PR Governance 门禁会拒绝空正文、占位符正文和 <40 字符的正文。
-->

## 动机

<!-- 为什么改。说清用户遇到的现象或工程上的缺口，不要只写“优化了一下”。 -->

## 做法

<!-- 怎么改的。关键取舍、放弃的方案、影响到的信任边界（权限/路径/进程/密钥）。 -->

## 验证

<!-- 贴命令与结果，不要只写“测试通过”。
     至少包含：node --check、相关 tools/verify-*.mjs、涉及 Java/Kotlin 时的 assembleRelease 结果。
     UI 改动请附截图或 jsdom 断言输出。 -->

## 风险与回滚

<!-- 可能影响什么、怎么回退。改到 AGENTS.md 红线区域时必须写。 -->

## 任务闭环（PR 合入后自动勾选）

<!-- 每条格式：Check: #Issue号 待办关键词；只勾选 Issue 中未完成的 - [ ] 项。
     不需要就删除本段。模板元数据里的自查框不会被脚本勾选。 -->
Check: #0 示例待办关键词

## 检查清单

- [ ] 标题符合 Conventional Commits
- [ ] 正文写清了动机、做法、验证（不是模板占位符）
- [ ] 已跑通 `node tools/verify-governance.mjs` 与 `node tools/check-anti-tamper.mjs`
- [ ] 改动涉及 `pi-app/src/main/java/**` 或 `build.gradle.kts` 时，本地跑过 `./gradlew :pi-app:assembleRelease`
- [ ] 没有提交 `.apk` / `.keystore` / `usr.zip` / API Key
- [ ] 改了 `versionCode` 时同步改了 `CHANGELOG.md`、`SECURITY.md`、`AGENTS.md`
- [ ] 若改动受保护文件（门禁、工作流、信任边界），已说明理由并请求维护者加对应标签
