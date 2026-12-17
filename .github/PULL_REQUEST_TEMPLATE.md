<!--
PR 标题必须是英文 Conventional Commits：
  <type>(scope): <English description>
  例：fix(ui): keep the login save button above the dock
正文顶部先写原生中文摘要（## 简体中文），再写英文 Summary。
-->

## 简体中文

<!-- 用中文写清动机、做法、影响范围与验证结论。 -->

## Summary

<!-- English summary: motivation, approach, impact and verification. -->

## Related Issues

<!-- 必须至少引用一个同仓 Issue：Closes #123 / Refs #123 / Issue URL -->

## Verification

- [ ] 已运行相关单元测试与门禁并记录真实结果
- [ ] 改动涉及工作流时已核对 permissions / timeout-minutes / Action SHA pin / persist-credentials: false
- [ ] 未提交密钥、APK、keystore 或 usr.zip 等构建产物
- [ ] 若修改受保护文件，已在正文说明理由并标注所需标签
