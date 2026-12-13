# STATE — Pi Desktop

- 仓库：`/data/user/0/cc.codroid/files/home/workspace/.repo-pi`
- 分支：`feat/1.1.7-home`（PR #10）
- 版本：1.1.8 / versionCode 80
- 最近构建：`/sdcard/cccodroid/PiDesktop-1.1.8.apk`
  SHA-256 `2721d63cbc93e24bce4e0abd7f35ef6c2ce22b36167e7801c6d57ddb388df4a7`
- 构建源：`/data/user/0/cc.codroid/files/home/workspace/LiquidDock`
- 门禁：`node tools/verify-governance.mjs`、`tools/verify-permission-unit.mjs`、
  `tools/verify-subagent-unit.mjs`；APK 构建用 `./gradlew :pi-app:assembleRelease`
- 说明：构建源在 `LiquidDock/`，提交前用 rsync 同步 `pi-app/src/main` 到本仓库。
- 迭代：LEDGER 已完成 28 轮；BACKLOG 持续更新；STOP 文件不存在。
