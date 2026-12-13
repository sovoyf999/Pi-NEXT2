# AGENTS.md — Pi Desktop 工程护栏与 AI 协作契约

本文件面向在 `sovoyf999/pi-desktop` 仓库中工作的 **AI 编码代理与人类贡献者**，按 **Harness Engineering（硬门槛）+ OpenSSF 最佳实践（软指标）** 定义不可绕过的工程红线。

## 1. 仓库架构与高危信任边界

| 路径 | 职责 | 安全红线（修改时必须重点审计） |
| --- | --- | --- |
| `permission-extension.js` | Pi `tool_call` 权限确认扩展的唯一源码，运行时以 `usr/share/pi/pi-permission.js` 挂载 | 禁止弱化默认确认行为；必须保留超时拒绝语义；改动后同步更新 `usr.zip` 里的副本 |
| `pi-app/src/main/java/dev/pidesktop/PiService.java` | 前台服务、Pi RPC / PTY 进程拉起、环境变量注入 | 工具确认扩展应无条件挂载，不能随第三方 `extensions` 开关消失；后台任务不得静默关闭全部工具确认 |
| `pi-app/src/main/java/dev/pidesktop/MainActivity.java` | WebView、`AndroidBridge`、文件/会话/密钥桥接 | 所有文件与会话路径操作（含 `renameSession`、`readFile`/`saveFile`）必须用 `getCanonicalPath()` 校验目录前缀；不得泄露密钥到日志 |
| `pi-app/src/main/java/dev/pidesktop/RuntimeInstaller.java` | 首次启动解压 `assets/usr.zip` | 解压每个 ZipEntry 前必须做路径边界校验以防 Zip Slip |
| `pi-app/src/main/jni/pty.c` | `forkpty` / `execve` / `SIGWINCH` 原生层 | `forkpty` 子进程中仅调用 async-signal-safe 函数；任何改动必须通过 `clang -fsyntax-only -Wall -Wextra`，并重新生成 `jniLibs/arm64-v8a/libpty.so` |
| `pi-app/src/main/assets/app.js`, `index.html` | WebView 聊天与终端前端 | 渲染模型输出必须经过 `DOMPurify.sanitize(...)`；禁止引入 `eval` / 未转义 `innerHTML` 拼接不可信文本 |
| `pi-app/src/main/assets/pi-subagent.js` | 主 Agent 的 `subagent` 工具：并行拉起最多 3 个 Pi RPC 子进程 | 子进程以 `PI_APPROVE_TOOLS=0` 运行，主 Agent 的那一次 `subagent` 确认即覆盖整批；不得让子进程继承 UI 确认或递归加载本扩展 |
| `.github/workflows/*` | CI、CodeQL、OpenSSF Scorecard 门禁 | 顶层必须显式声明最小 `permissions`；所有第三方 Action 必须锁定 **40 位完整 Commit SHA** 并加 `persist-credentials: false` |

## 2. 每次提交前的强制验证命令（Deterministic Gates）

修改代码后，提交 PR 前必须全部跑通以下确定性检查，禁止跳步或仅凭肉眼放行：

```bash
node --check pi-app/src/main/assets/app.js
node --check pi-app/src/main/assets/extras.js
node --check pi-app/src/main/assets/miuix-settings.js
node --check pi-app/src/main/assets/glass-editor.js
node --check pi-app/src/main/assets/accent-wheel.js
node --check pi-app/src/main/assets/pi-permission.js
node --check permission-extension.js
node tools/verify-governance.mjs
gcc -fsyntax-only -Wall -Wextra \
  -I"$JAVA_HOME/include" -I"$JAVA_HOME/include/linux" pi-app/src/main/jni/pty.c
```

> **门禁范围声明**：以上是静态语法与供应链检查，云端 CI **不编译 Java、不打 APK**，因为
> `targetSdk 28`、Compose/Kotlin 与设备侧运行时需要真实的 Android SDK。涉及
> `pi-app/src/main/java/**` 或 `build.gradle.kts` 的改动，必须在本地跑一次
> `./gradlew :pi-app:assembleRelease` 并在 PR 描述里贴出结果。

`usr.zip` 不随仓库分发。本地构建前从 Release APK 取出，或使用自己的运行时包：

```bash
unzip -p PiDesktop-*.apk assets/usr.zip > pi-app/src/main/assets/usr.zip
```

## 3. 工作流与 OpenSSF 供应链纪律

1. **禁止直接向 `main` 推送大改动**：所有功能、修复和架构升级均应通过特性分支 + Pull Request 合入，确保 GitHub Actions CI、CodeQL 与 Scorecard 全绿。

   本节只是文字约定，**必须在仓库设置里落地才真正生效**。`Settings → Branches → Add branch protection rule`（或 `Rulesets`）需要同时开启：
   - `Restrict direct pushes` → 禁止 force push、禁止删除 `main`；
   - `Require a pull request before merging` → `Require review before merging` = 1，并勾选 `.github/CODEOWNERS`；
   - `Require status checks to succeed` → 加入 **`Harness & Static Gates`**、**`Analyze (javascript-typescript)`**、**`Analyze (java-kotlin)`**、**`Analyze (actions)`**；
   - `Block merges by new contributors`（本仓已接受过外部 bot fork 的 PR，建议开启）。

   注意：`tools/verify-governance.mjs` 与被测代码在同一棵树里，**任何 PR 都能改掉门禁本身**；没有 required checks + review 时，AGENTS.md 的红线只是装饰。
2. **源码与 Release 二进制严格一致**：发布任何 GitHub Release APK 前，必须先将对应版本源码（含 `versionCode` / `versionName` 与构建脚本）合入仓库，并在 Release 说明中附带每个 APK 的 **SHA-256 校验值**。当前基线：`versionCode 78 / versionName 1.1.6`。
3. **禁止向 Git 提交构建产物与敏感文件**：严禁提交 `.apk`、`.aab`、`.dex`、`.keystore`、`.jks`、`usr.zip` 或任何 API Key / Token。
   仅有两个带源码的例外：`gradle/wrapper/gradle-wrapper.jar`（Gradle 官方 wrapper）与
   `pi-app/src/main/jniLibs/arm64-v8a/libpty.so`（由同目录 `jni/pty.c` 编译，8 KB）。
4. **第三方依赖可追踪**：`pi-app/src/main/assets/` 下的 vendored 库（`marked.js`、`purify.js`、`xterm.js`）、
   Compose 依赖（backdrop/shapes）以及打包进运行时的组件（Node、bash、git、curl、jq、ripgrep、fd、Python、ffmpeg 等）
   必须在 `THIRD-PARTY.md` 中如实登记版本与许可证。
5. **Android 安全基线**：`targetSdk` 固定为 28 是硬约束——Android 10 起禁止从应用私有目录
   `exec()`，而本地 Node/Pi 运行时以应用 UID 执行。若未来改用系统可执行路径或拆分运行时，
   再评估提升 `targetSdk`。`android:usesCleartextTraffic="true"` 仅用于本地回环模型接口，
   改动网络配置前必须先确认没有远程明文流量。

## 4. 已确认的运行时风险（用户可见，修复前必须在 README/SECURITY 标注）

以下各条已对照当前源码核实，**不是猜测**：

1. **关掉「扩展」开关 = 关掉工具确认门禁**。`PiService.java` 的 TUI 与 RPC 两条路径都是
   `if (approveExt.isFile() && pref("extensions", true)) cmd.add("--extension", ...)`，同时 `addPiFlags()` 还会追加 `--no-extensions`。
   设置页里那个第三方扩展开关顺带卸载了安全门禁，且没有任何 UI 提示。
   → 修复方向：`pi-permission.js` 无条件挂载；挂载失败或文件缺失时必须向 UI 报“确认门禁不可用”，禁止静默降级。
2. **定时任务以 `PI_APPROVE_TOOLS=0` 运行**：`buildEnv()` 中为
   `"PI_APPROVE_TOOLS=" + (!backgroundRun && pref("approve_tools", true) ? "1" : "0")`。
   `backgroundRun` 是 service 级共享标志，后台任务在飞期间用户手开的同一个会话也不弹确认，直到 `agent_settled` / 进程退出才复位。
   → 修复方向：定时任务用独立进程 + 显式的“计划任务工具白名单”策略，不复用全局 `backgroundRun`。
3. **`permission-extension.js` 在 `event.toolName` 缺失时直接 `return`（fail-open）**。
   → 修复方向：未知工具名按拒绝处理，或在 UI 里显式提示。
4. **`pi-permission.js` 的副本在 `usr.zip` 内**：仓库根目录的 `permission-extension.js` 是唯一源码，
   运行时包里的 `share/pi/pi-permission.js` 必须与它保持一致（当前逐字节相同）。
   改扩展后必须重新打包运行时，否则设备上加载的仍是旧副本。
5. **`RuntimeInstaller.install` 的 Zip Slip 防护是 `name.contains("..")` 黑名单**，不是
   `getCanonicalPath()` 前缀校验；`MainActivity.safeWorkspaceFile` 已有 canonical 前缀校验范式，照抄即可。
   `assets/usr.zip` 解压无 hash 校验（来源是 APK 自身 assets，风险中低）。

## 5. 其他已知技术债（优先在后续 PR 中清零）

- [ ] 修复 `PiService.java` 中关闭 `extensions` 开关会顺带卸载 `pi-permission.js` 的逻辑耦合。
- [ ] 收紧 `PiService.java` 后台定时任务（`backgroundRun`）权限策略，避免静默设置 `PI_APPROVE_TOOLS=0` 全放行。
- [ ] 为 `MainActivity.renameSession` 和 `RuntimeInstaller.install` 补齐 `getCanonicalPath()` 边界校验。
- [ ] 把运行时打包脚本（Termux 依赖收集、RPATH 重定位、`usr.zip` 生成）整理进 `tools/`。当前已有
      `tools/check-runtime-pack.py` 做发布前校验，但生成过程仍依赖设备侧工具链。
- [ ] 在 `THIRD-PARTY.md` 补全当前 Compose / 玻璃材质依赖与 Python、ffmpeg 等组件清单。