# STATE — Pi Desktop

- 仓库：`/data/user/0/cc.codroid/files/home/workspace/.repo-pi`
- 分支：`feat/1.1.7-home`（PR #10）
- 版本：1.4.1 / versionCode 94
- 最近构建：`/sdcard/cccodroid/PiDesktop-1.4.1.apk`
  SHA-256 `3b97bfb27ac77885b2b50acd217a0d88efb89d5419032e7884124605c4858c6e`
- 构建源：`/data/user/0/cc.codroid/files/home/workspace/LiquidDock`
- 门禁：`node tools/verify-governance.mjs`、`tools/verify-permission-unit.mjs`、
  `tools/verify-subagent-unit.mjs`；APK 构建用 `./gradlew :pi-app:assembleRelease`
- 说明：构建源在 `LiquidDock/`，提交前用 rsync 同步 `pi-app/src/main` 到本仓库。
- 迭代：LEDGER 已完成 93 轮；BACKLOG 持续更新；STOP 文件不存在。
