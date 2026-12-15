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
node --check pi-app/src/main/assets/pi-subagent.js
node --check pi-app/src/main/assets/pi-memory.js
node --check permission-extension.js
node tools/verify-permission-unit.mjs
node tools/verify-subagent-unit.mjs
node tools/verify-governance.mjs
node tools/check-anti-tamper.mjs
node tools/verify-pr-governance.mjs
node tools/verify-webview-ui.mjs
node tools/verify-css-vars.mjs
node tools/verify-protocol.mjs
node tools/verify-governance.test.mjs
node tools/check-anti-tamper.test.mjs
node tools/verify-pr-governance.test.mjs
node tools/verify-permission-unit.test.mjs
node tools/verify-subagent-unit.test.mjs
node tools/verify-webview-ui.test.mjs
node tools/verify-css-vars.test.mjs
node tools/verify-protocol.test.mjs
gcc -fsyntax-only -Wall -Wextra \
  -I"$JAVA_HOME/include" -I"$JAVA_HOME/include/linux" pi-app/src/main/jni/pty.c
```

> **门禁范围声明**：云端 CI 现在会真的编译 Java/Kotlin（`android-build` job，JDK 21 +
> Android SDK + `assembleRelease`），所以 Java 侧的语法与资源链接错误能在 CI 里发现。
> 但仓库不含 `usr.zip`（131 MB，走 Release 分发），云端产物**不含运行时**，
> 只用于证明「源码能编译」；可发布的安装包仍须本地带运行时构建，并在 PR 里贴出 SHA-256。
>
> keystore 也不进仓库，所以 `signingConfigs` 是条件创建的：没有
> `pi-app/keystore/debug.keystore` 时不注册签名配置、build type 也不引用它，
> AGP 产出 `*-unsigned.apk`。云端产物一律未签名，不能直接安装。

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

   > **防篡改门禁**：`tools/verify-governance.mjs` 与被测代码同树，光靠分支保护挡不住
   > 「顺手把门禁改松」。`tools/check-anti-tamper.mjs` 因此把门禁脚本、工作流、`CODEOWNERS`、
   > 本文件与 `SECURITY.md`、以及权限扩展的两份副本按 SHA-256 冻结；改动它们需要维护者加
   > `allow-gate-edit` 标签。信任边界实现（`PiService.java`、`RuntimeInstaller.java`、
   > `pty.c`、`pi-subagent.js`、`pi-memory.js`）同样冻结，需要 `allow-core-edit`。
   > 两道校验：哈希比对 + 相对 base 的 git diff（只改哈希挡不住「同时改文件和清单」）。
   > 冻结基线在 `tools/frozen-manifest.json`，用 `node tools/check-anti-tamper.mjs --write` 更新
   > （该命令在 PR 上下文里要求已带标签）。

2. **PR 生命周期门禁**：`.github/workflows/pr-governance.yml` 由 `tools/verify-pr-governance.mjs`
   驱动，检查 Conventional 标题、正文是否写成实内容（剔除模板占位符后 ≥60 字符）、
   爆炸半径（>120 文件或 >12000 行要求拆分）、分支是否落后 base 过多、正文里有没有真凭据
   或指向外部粘贴站、以及改 `versionCode` 时三处文档与 CHANGELOG 是否同步。
   豁免标签：`large-pr-approved`（半径）、`stale-base-ok`（新鲜度）；标题/正文/凭据不可豁免。
3. **门禁自己必须有测试**：每个 `tools/*.mjs` 治理脚本都配一份 `.test.mjs`，
   在临时目录里真的制造违规、真的跑脚本、确认它会红。`verify-governance.mjs` 会机械校验
   这五对文件存在且 `ci.yml` 真的调用了它们——门禁静默失效比没有门禁更危险。
4. **源码与 Release 二进制严格一致**：发布任何 GitHub Release APK 前，必须先将对应版本源码（含 `versionCode` / `versionName` 与构建脚本）合入仓库，并在 Release 说明中附带每个 APK 的 **SHA-256 校验值**。当前基线：`versionCode 96 / versionName 1.4.3`。
5. **禁止向 Git 提交构建产物与敏感文件**：严禁提交 `.apk`、`.aab`、`.dex`、`.keystore`、`.jks`、`usr.zip` 或任何 API Key / Token。
   仅有两个带源码的例外：`gradle/wrapper/gradle-wrapper.jar`（Gradle 官方 wrapper）与
   `pi-app/src/main/jniLibs/arm64-v8a/libpty.so`（由同目录 `jni/pty.c` 编译，8 KB）。
6. **第三方依赖可追踪**：`pi-app/src/main/assets/` 下的 vendored 库（`marked.js`、`purify.js`、`xterm.js`）、
   Compose 依赖（backdrop/shapes）以及打包进运行时的组件（Node、bash、git、curl、jq、ripgrep、fd、Python、ffmpeg 等）
   必须在 `THIRD-PARTY.md` 中如实登记版本与许可证。
7. **Android 安全基线**：`targetSdk` 固定为 28 是硬约束——Android 10 起禁止从应用私有目录
   `exec()`，而本地 Node/Pi 运行时以应用 UID 执行。若未来改用系统可执行路径或拆分运行时，
   再评估提升 `targetSdk`。`android:usesCleartextTraffic="true"` 仅用于本地回环模型接口，
   改动网络配置前必须先确认没有远程明文流量。

## 4. 函数级单测红线（Qedium）

这是本仓库的测试契约，不是建议。任何 PR 违反其中一条，评审直接打回：

1. **安全边界必须有函数级单测**：权限判定（allow / deny / safe / 未知工具 / UI 通道断开）、后台任务策略、路径校验、子进程环境隔离，必须有可直接运行的 Node 断言；禁止只靠端到端或人工点按。
2. **扩展协议必须有直接单测**：`permission-extension.js` 与 `pi-subagent.js` 的注册门控、工具 schema、参数归一化、子进程参数/环境变量、结果截断，必须在不启动 Pi、不联网、不依赖 Android 的纯 Node 环境里覆盖；测试放 `tools/`，由 `.github/workflows/ci.yml` 的 **Unit gates** 步骤执行。
3. **每个修复必须带能复现的失败用例**：先写断言（旧代码应失败），再改实现；测试不得依赖真机、私有目录、网络或当前时间。新增逻辑如果没有对应断言，视为未完成。

当前已接入：

```bash
node tools/verify-permission-unit.mjs   # 12 个权限语义用例
node tools/verify-subagent-unit.mjs     # 8 个注册/参数/环境用例
```

## 5. 运行时风险：唯一事实源

运行时已知风险、影响与当前状态**只在 [`SECURITY.md`](SECURITY.md) 维护**。本文件不再重复风险清单；如果你发现新风险，先更新 SECURITY.md，再决定是否需要在下面的待办里加一行。

不可绕过的红线（修改以下行为必须先改 SECURITY.md 并说明理由）：

1. 工具确认扩展必须**无条件挂载**，不能随第三方扩展开关或 `--no-extensions` 消失。
2. 未知工具名、确认通道断开、超时：一律 **fail-closed**，不得静默放行。
3. 后台/定时任务不得以“全部放行”运行；必须使用拒绝或显式白名单。
4. 子代理只有在主 Agent 的 `subagent` 调用被用户确认后才可批量执行；子进程不得递归加载本扩展。
5. 任何文件/会话路径必须做 canonical 边界校验；任何密钥不得进入 WebView、日志或 Release 说明。

## 6. 待办（修完即删）

- [ ] 把运行时打包脚本（Termux 依赖收集、RPATH 重定位、`usr.zip` 生成）整理进 `tools/`；生成过程目前仍依赖设备侧工具链。
- [ ] 为 `searchSessions` 增加异步/分页，避免大历史同步扫描时前端卡顿。
- [x] ~~把扩展 npm 包与 MCP 的加载状态做成可诊断列表~~：1.3.0 起 `pi mcp list --json` 给出逐服务器状态/工具数/报错，应用内 MCP 面板展示并可看 `mcp.log`。
- [ ] 评估把 `targetSdk` 28 迁移到可执行私有目录的新方案；在此之前不要改。
