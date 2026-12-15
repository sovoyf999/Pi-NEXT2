# STATE — Pi Desktop

- 仓库：GitHub `sovoyf999/pi-desktop`（本地检出见 `.git/config`）
- 分支：`feat/1.1.7-home`（PR #10）
- 版本：1.4.3 / versionCode 96
- 最近构建：本地 `./gradlew :pi-app:assembleRelease` 出的 `PiDesktop-1.4.3.apk`
  SHA-256 `c01432e2cf9fa141bb3afc949c334a44202069841d64f6202e1d50c506d17441`
- 构建源：与仓库同树（`pi-app/` 即构建工程，无外部镜像目录）
- 门禁：`tools/verify-governance.mjs`、`tools/check-anti-tamper.mjs`、`tools/verify-pr-governance.mjs`、
  `tools/verify-permission-unit.mjs`、`tools/verify-subagent-unit.mjs`（各带 `.test.mjs` 自测）；
  APK 构建用 `./gradlew :pi-app:assembleRelease`
- 说明：仓库内 `pi-app/` 就是构建源，`./gradlew :pi-app:assembleRelease` 直接出包，不存在需要手工同步的第二份副本。
- 迭代：LEDGER 已完成 96 轮；BACKLOG 持续更新；STOP 文件不存在。
