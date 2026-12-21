# AGENTS.md — Pi-NEXT 工程护栏与 AI 协作契约

本文件面向在 `sovoyf999/Pi-NEXT2` 仓库中工作的 **AI 编码代理与人类贡献者**，按 **Harness Engineering（硬门槛）+ OpenSSF 最佳实践（软指标）** 定义不可绕过的工程红线。

## 1. 仓库架构与高危信任边界

| 路径 | 职责 | 安全红线（修改时必须重点审计） |
| --- | --- | --- |
| `permission-extension.js` | Pi `tool_call` 权限确认扩展的唯一源码，运行时以 `usr/share/pi/pi-permission.js` 挂载 | 禁止弱化默认确认行为；必须保留超时拒绝语义；改动后同步更新 `usr.tar.xz` 里的副本 |
| `pi-app/src/main/java/dev/pidesktop/PiService.java` | 前台服务、Pi RPC / PTY 进程拉起、环境变量注入 | 工具确认扩展应无条件挂载，不能随第三方 `extensions` 开关消失；后台任务不得静默关闭全部工具确认 |
| `pi-app/src/main/java/dev/pidesktop/MainActivity.java` | WebView、`AndroidBridge`、文件/会话/密钥桥接 | 所有文件与会话路径操作（含 `renameSession`、`readFile`/`saveFile`）必须用 `getCanonicalPath()` 校验目录前缀；不得泄露密钥到日志 |
| `pi-app/src/main/java/dev/pidesktop/RuntimeInstaller.kt` | 首次启动解压 `assets/usr.tar.xz` | 解压每个 ZipEntry 前必须做路径边界校验以防 Zip Slip |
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
node --check pi-app/src/main/assets/pi-governance.js
node --check permission-extension.js
node tools/verify-permission-unit.mjs
node tools/verify-subagent-unit.mjs
node tools/verify-governance-unit.mjs
node tools/governance-engine.test.mjs
node tools/governance-labels.test.mjs
node tools/sync-issue-checklist.test.mjs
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
node tools/verify-governance-unit.test.mjs
gcc -fsyntax-only -Wall -Wextra \
  -I"$JAVA_HOME/include" -I"$JAVA_HOME/include/linux" pi-app/src/main/jni/pty.c
```

> **门禁范围声明**：云端 CI 现在会真的编译 Java/Kotlin（`android-build` job，JDK 21 +
> Android SDK + `assembleRelease`），所以 Java 侧的语法与资源链接错误能在 CI 里发现。
> 但仓库不含 `usr.tar.xz`（131 MB，走 Release 分发），云端产物**不含运行时**，
> 只用于证明「源码能编译」；可发布的安装包仍须本地带运行时构建，并在 PR 里贴出 SHA-256。
>
> keystore 也不进仓库，所以 `signingConfigs` 是条件创建的：没有
> `pi-app/keystore/debug.keystore` 时不注册签名配置、build type 也不引用它，
> AGP 产出 `*-unsigned.apk`。云端产物一律未签名，不能直接安装。

`usr.tar.xz` 不随仓库分发。本地构建前从 Release APK 取出，或使用自己的运行时包：

```bash
unzip -p PiDesktop-*.apk assets/usr.tar.xz > pi-app/src/main/assets/usr.tar.xz
```

## 3. 工作流与 OpenSSF 供应链纪律

1. **禁止直接向 `main` 推送大改动**：所有功能、修复和架构升级均应通过特性分支 + Pull Request 合入，确保 GitHub Actions CI、CodeQL 与 Scorecard 全绿。

   本节只是文字约定，**必须在仓库设置里落地才真正生效**。`Settings → Branches → Add branch protection rule`（或 `Rulesets`）需要同时开启：
   - `Restrict direct pushes` → 禁止 force push、禁止删除 `main`；
   - `Require a pull request before merging` → `Require review before merging` = 1，并勾选 `.github/CODEOWNERS`；
   - `Require status checks to succeed` → 只锁两个聚合 job：**`ci-gate`** 与 **`codeql-gate`**。
     不要直接锁 `Harness & Static Gates` / `Analyze (<language>)` 等分片名——分片数量或语言矩阵一变，
     保护就会漏检或死锁。`ci-gate` 汇总 `route` / `verify` / `android-build`，`codeql-gate` 汇总 CodeQL 矩阵。
   - `Block merges by new contributors`（本仓已接受过外部 bot fork 的 PR，建议开启）。

   > **防篡改门禁**：`tools/verify-governance.mjs` 与被测代码同树，光靠分支保护挡不住
   > 「顺手把门禁改松」。`tools/check-anti-tamper.mjs` 因此把门禁脚本、工作流、`CODEOWNERS`、
   > 本文件与 `SECURITY.md`、以及权限扩展的两份副本按 SHA-256 冻结；改动它们需要维护者加
   > `allow-gate-edit` 标签。信任边界实现（`PiService.java`、`RuntimeInstaller.kt`、
   > `pty.c`、`pi-subagent.js`、`pi-memory.js`）同样冻结，需要 `allow-core-edit`。
   > 两道校验：哈希比对 + 相对 base 的 git diff（只改哈希挡不住「同时改文件和清单」）。
   > 冻结基线在 `tools/frozen-manifest.json`，用 `node tools/check-anti-tamper.mjs --write` 更新
   > （该命令在 PR 上下文里要求已带标签）。

2. **PR 生命周期门禁**：`.github/workflows/pr-governance.yml` 由 `scripts/pr_governance.py` 与
   `tools/verify-pr-governance.mjs` 驱动。元数据要求：英文 Conventional 标题、正文顶部
   `<details><summary>简体中文</summary>…</details>` 折叠中文摘要 + 英文 `## Summary` +
   `## Tracking`（`Closes #N` / `Refs: #N` / `Tracking: none`）+ `## Verification` 勾选清单；
   旧式 `## 简体中文` 标题会被拒绝。`verify-pr-governance.mjs` 另外检查正文是否写成实内容
   （剔除模板占位符后 ≥60 字符）、爆炸半径（>120 文件或 >12000 行要求拆分）、分支是否落后 base 过多、
   正文里有没有真凭据或指向外部粘贴站、以及改 `versionCode` 时三处文档与 CHANGELOG 是否同步。
   豁免标签：`large-pr-approved`（半径）、`stale-base-ok`（新鲜度）；标题/正文/凭据不可豁免。
2b. **CI 路径路由**：`scripts/ci_router.py` 把「可证明是纯文档」的 PR 放进轻量车道（跳过 Android 构建、
   真浏览器门禁与 TS/lint 步骤），任何未分类路径、路由自身输入（`scripts/`、`tools/`、`tests/`、
   `.github/workflows/`、构建脚本）与 `main` push / `merge_group` 一律 fail-closed 走全量。
   路由契约测试在 `tests/test_ci_router.py`。
3. **门禁自己必须有测试**：每个 `tools/*.mjs` 治理脚本都配一份 `.test.mjs`，
   在临时目录里真的制造违规、真的跑脚本、确认它会红。`verify-governance.mjs` 会机械校验
   这五对文件存在且 `ci.yml` 真的调用了它们——门禁静默失效比没有门禁更危险。
4. **源码与 Release 二进制严格一致**：发布任何 GitHub Release APK 前，必须先将对应版本源码（含 `versionCode` / `versionName` 与构建脚本）合入仓库，并在 Release 说明中附带每个 APK 的 **SHA-256 校验值**。当前基线：`versionCode 111 / versionName 0.2.1β`。
5. **禁止向 Git 提交构建产物与敏感文件**：严禁提交 `.apk`、`.aab`、`.dex`、`.keystore`、`.jks`、`usr.tar.xz` 或任何 API Key / Token。
   仅有三个带源码的例外：`gradle/wrapper/gradle-wrapper.jar`（Gradle 官方 wrapper）、
   `pi-app/src/main/jniLibs/arm64-v8a/libpty.so`（由同目录 `jni/pty.c` 编译，8 KB）与
   `pi-app/src/main/jniLibs/arm64-v8a/libfmx_rules.so`（由 Fermix 源 `jni/fmx_rules.fmx` 生成 C +
   `jni/fmx_rules_jni.c` JNI 胶水编译，黄金头快照由 `tests/fmx_abi_golden/fmx_rules.h` 锁定）。
6. **第三方依赖可追踪**：`pi-app/src/main/assets/` 下的 vendored 库（`marked.js`、`purify.js`、`xterm.js`）、
   Compose 依赖（backdrop/shapes）以及打包进运行时的组件（Node、bash、git、curl、jq、ripgrep、fd、Python、ffmpeg 等）
   必须在 `THIRD-PARTY.md` 中如实登记版本与许可证。
7. **Android 安全基线**：`targetSdk` 固定为 28 是硬约束——Android 10 起禁止从应用私有目录
   `exec()`，而本地 Node/Pi 运行时以应用 UID 执行。若未来改用系统可执行路径或拆分运行时，
   再评估提升 `targetSdk`。`android:usesCleartextTraffic="true"` 仅用于本地回环模型接口，
   改动网络配置前必须先确认没有远程明文流量。

## 4. 人机分权、多 Lane 并发与本地治理工作流

### 4.1 标签协议（GitHub 与本地同构）

| 类别 | 标签 | 规则 |
| --- | --- | --- |
| 权限切分 | `human:architecture` | 架构层：架构/红线/维护者保护标签（`PiService.java`、`RuntimeInstaller.kt`、`pty.c`、协议、权限模型）。**未同时挂载 `agent:ready` 时禁止任何 Agent 认领**；需人类拆成零歧义子任务并改挂 `agent:ready` |
| 权限切分 | `agent:ready` | 执行层：可被 Agent 认领的就绪任务（规格锁死、验收标准明确、零歧义） |
| 任务优先级 | `track:no-seed`（可选） | 与历史遗留代码解耦、优先认领的任务 |
| 破窗保护 | `stage0-break-glass`（可选） | 冻结核心路径的紧急破窗标签，**仅人工可加**，Agent 禁止自行添加或移除 |
| 并发车道 | `lane:agent-1` / `lane:agent-2` / `lane:agent-3` / `lane:agent-4` | 执行层 4 条并发泳道，默认按 2 账号 × 2 并发 Agent 配置；需要扩缩时同步增删 `lane:agent-N` 标签并调整 `scripts/sync_agent_labels.py` 的 `LANE_LABELS` |
| 状态 | `status:in-progress` / `status:blocked` | 正在推进 / 遇到依赖、规格歧义或门禁阻塞，等待人工介入 |
| 轨道隔离 | `track:docs-tests` | 纯文档、单测与脚本；**严禁触碰 `pi-app/` 核心源码与冻结配置** |

**架构层与执行层双分治**：`human:architecture` 定义「不能碰 / 需要人类拍板」的架构红线；`agent:ready` + `lane:agent-1..4` + `status:*` 是执行层的可调度单元。Agent 只能认领同时具备 `agent:ready`、非 `human:architecture`（或已同时挂 `agent:ready` 放行）、非 `status:blocked` 的 Issue，且一条 Issue 同一时刻只能被一条泳道锁定。

**开工第 1 步（原子认领）**：

```bash
gh issue edit <ISSUE_NUMBER> --remove-label agent:ready --add-label lane:agent-N --add-label status:in-progress
```

GitHub Actions 控制器 `scripts/sync_agent_labels.py`（工作流 `.github/workflows/sync-agent-labels.yml`）是兜底：监听 PR 事件与 Issue 评论 `/claim [lane:agent-N]`、`/blocked`、`/unclaim`，只允许修改 `status:in-progress`、`status:blocked`、`lane:agent-1..4` 六个白名单标签，绝不改 `human:architecture`、`agent:ready`、`stage0-break-glass`；互斥冲突或保护锁拒绝认领时会发去重诊断评论。令牌只用 Actions 注入的短时 `GITHUB_TOKEN`，不要求在 Agent 沙箱保存静态 PAT。

**阻塞回退**：遇到依赖、规格歧义或门禁阻塞时，把任务改挂 `status:blocked` 并在 Issue/PR 写明原因（例如 `/blocked` 或正文 `Status: blocked`），禁止绕过门禁、伪造通过或静默跳过；人工解除后重新 `/claim` 或恢复 `status:in-progress`。PR 关闭/合并或 `/unclaim` 时自动释放 `status:in-progress`、`status:blocked` 与对应 `lane:agent-N`。

**PR 交付纪律**：Agent 只能在独立分支 `agent/*`、`feat/*`、`fix/*`、`ci/*` 工作，严禁直推 `main` 或擅自合并 `main`；PR 标题使用英文 Conventional Commits，正文按 `.github/PULL_REQUEST_TEMPLATE.md` 写 `## 简体中文` 摘要、`## Summary`、`## Related Issues`、`## Verification` 勾选清单。任务统一用 GitHub Issue 管理，**禁止在仓库根目录创建 `TODO.md`**。

初始化标签：`node tools/governance-labels.mjs`（dry-run）/`node tools/governance-labels.mjs --apply --repo sovoyf999/Pi-NEXT2`，或 `python3 scripts/setup_agent_labels.py [--repo OWNER/REPO] [--apply]`。完整说明见 `docs/governance/LABELS.md`。Issue 模板默认带 `agent:ready`；涉及架构边界时必须改挂 `human:architecture`。PR 合入 `main` 后，`sync-issue-checklist.yml` 根据正文里的 `Check: #<Issue号> <关键词>` / `Done: #<Issue号> <关键词>` / `Checklist: #<Issue号> <关键词>` 勾选对应 Issue 未完成的 `- [ ]` 项。

### 4.2 Local 默认 + 可选 GitHub 模式

本地 Pi 客户端不绑定代码托管平台。环境变量 `PI_GOVERNANCE_MODE=local | github | auto` 控制模式，默认 `local`；`auto` 仅当目录存在 GitHub `origin` 且 `gh`/Token 可用时进入 `github`，否则降级 `local`。

- `local` 模式：`.pi/board.md` 是任务唯一事实源，支持 `[human:arch]`、`[agent:ready]`、`[lane:1..4]`、`[track:docs-tests]` 与 `- [ ]` 待办；无网络、无 `gh`、无真机依赖。
- 并发隔离：`tools/governance-engine.mjs lane acquire` 在 Git 仓库下分配 `git worktree` + `.pi/locks/lane-<n>.lock`；非 Git 目录用锁文件加路径白名单。`pi-subagent.js` 已为三条子任务接入车道。
- `github` 模式：可通过 `gh pr view` / `gh issue view` 读取任务（失败降级 REST），并强制检查未推送提交；禁止 Agent 无人值守 `gh pr merge`。
- 工具调用前硬护栏（对齐 `PreToolUse`）：拦截 `rm -rf /|~|$HOME`、`git reset --hard`、`git push --force`、直推 `origin main|master`（含 `HEAD:main` refspec）；未显式授权（`PI_GOVERNANCE_ALLOW_GATE_EDIT=1`）禁止修改门禁/冻结/工作流/钩子配置；`permission-extension.js` 的凭据拦截、fail-closed 与 `PI_SUBAGENT_CHILD` 只读限制保持不变。
- 回合收工门禁（对齐 `Stop` Hook）：`pi-governance.js` 在 `agent_before_settle` 执行确定性检查——认领任务仍有未勾选 `- [ ]`、本地门禁失败、git dirty（及 github 模式未推送）都会阻断结束并反馈下一条待办/退出码；`.pi/gate.json` 的 `loop_limit` 防死循环，超过上限归档为 blocked 并停止续轮。
- 审计归档：local 模式写入 `.pi/reviews/`（含 `audit.jsonl`）；github 模式生成可粘贴到 Discussions 的只读文本。

### 4.3 Doc Tavern 双轨分治

代码正确性只信确定性 CI；文档与结构可读性才走 Doc Tavern。默认动态路由：每次只激活 2–3 个最对口角色 + **必选事实核查官**（核对代码/脚本实测，一票否决），另有 CI/CD 与测试熵减官（强制输出删/并/收口清单）、普通安卓用户/新手视角、Android 安全与系统边界视角；架构级文档可用全量模式。规范与量化放行标准见 `docs/governance/doc-tavern/README.md`，模板见同目录 `review-template.md`。

## 5. 函数级单测红线（Qedium）

这是本仓库的测试契约，不是建议。任何 PR 违反其中一条，评审直接打回：

1. **安全边界必须有函数级单测**：权限判定（allow / deny / safe / 未知工具 / UI 通道断开）、后台任务策略、路径校验、子进程环境隔离，必须有可直接运行的 Node 断言；禁止只靠端到端或人工点按。
2. **扩展协议必须有直接单测**：`permission-extension.js` 与 `pi-subagent.js` 的注册门控、工具 schema、参数归一化、子进程参数/环境变量、结果截断，必须在不启动 Pi、不联网、不依赖 Android 的纯 Node 环境里覆盖；测试放 `tools/`，由 `.github/workflows/ci.yml` 的 **Unit gates** 步骤执行。
3. **契约级测试减熵（就地更新，不按叙事堆文件）**：测试按模块/函数/能力契约边界组织，一个契约域一份测试（`tools/<契约>.mjs` + `tools/<契约>.test.mjs` 成对）。
   - 修改既有行为时**就地**更新对应契约测试（在同一文件里改/并用例），禁止按「修复 / PR / Issue」叙事不断新增文件或在文件末尾堆历史回归用例；禁止 `fix-*.test.mjs`、`pr33-*.test.mjs`、`issue-123-*.test.mjs`、`edge-cases.test.mjs`、`regression-<日期>.mjs` 这类命名。
   - 文件/用例名只描述**契约行为**（如 `verify-fermix`、`governance-engine.test`）；只有确实新增独立契约能力才新建文件，跨模块端到端场景单独精简，避免重复跑同一矩阵。
   - 修复必须在对应契约测试里落一条能复现的断言（旧代码应失败）；测试不得依赖真机、私有目录、网络或当前时间。新增逻辑没有断言视为未完成。
   - 以上命名与配对规则由 `tools/verify-governance.mjs` 机械校验（`tools/*.test.mjs` 必须小写 kebab-case、无叙事词/编号、且存在同名 `tools/<契约>.mjs`）。

当前已接入：

```bash
node tools/verify-permission-unit.mjs   # 12 个权限语义用例
node tools/verify-subagent-unit.mjs     # 8 个注册/参数/环境用例
```

## 6. 运行时风险：唯一事实源

运行时已知风险、影响与当前状态**只在 [`SECURITY.md`](SECURITY.md) 维护**。本文件不再重复风险清单；如果你发现新风险，先更新 SECURITY.md，再决定是否需要在下面的待办里加一行。

不可绕过的红线（修改以下行为必须先改 SECURITY.md 并说明理由）：

1. 工具确认扩展必须**无条件挂载**，不能随第三方扩展开关或 `--no-extensions` 消失。
2. 未知工具名、确认通道断开、超时：一律 **fail-closed**，不得静默放行。
3. 后台/定时任务不得以“全部放行”运行；必须使用拒绝或显式白名单。
4. 子代理只有在主 Agent 的 `subagent` 调用被用户确认后才可批量执行；子进程不得递归加载本扩展。
5. 任何文件/会话路径必须做 canonical 边界校验；任何密钥不得进入 WebView、日志或 Release 说明。

## 7. 待办（修完即删）

- [ ] 把运行时打包脚本（Termux 依赖收集、RPATH 重定位、`usr.tar.xz` 生成）整理进 `tools/`；生成过程目前仍依赖设备侧工具链。
- [ ] 为 `searchSessions` 增加异步/分页，避免大历史同步扫描时前端卡顿。
- [x] ~~把扩展 npm 包与 MCP 的加载状态做成可诊断列表~~：1.3.0 起 `pi mcp list --json` 给出逐服务器状态/工具数/报错，应用内 MCP 面板展示并可看 `mcp.log`。
- [ ] 评估把 `targetSdk` 28 迁移到可执行私有目录的新方案；在此之前不要改。
