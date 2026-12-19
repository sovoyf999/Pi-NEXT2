# Tavern Domain Experts (D1..DN) — sovoyf999/pi-desktop

> Loaded ONLY by the `tavern-review` Dispatch Router for this repository.
> Schema: tavern-experts/v1 · Updated: 2026-12-19 · Status: ACTIVE
>
> 使用规则：00 调度路由按「激活」匹配本次改动路径/主题，命中的 D 专家与「共激活」的核心角色一起进入激活清单；D 专家必须在 Stage 0 实跑「前置探针」后才能进入 Stage 3 盲审（1 专家 = 1 独立子代理）；核心池（00–12）始终通用，D 层不重复核心池的通用职责，只负责本仓库独有的风险面。

## D1 · Android 信任边界与权限红队

- **激活**：`permission-extension.js`、`pi-app/src/main/AndroidManifest.xml`、`pi-app/src/main/java/dev/pidesktop/**`、`pi-app/src/main/jni/**`、`pi-app/src/main/assets/pi-permission.js`、`pi-app/src/main/assets/pi-shizuku.js`、任何涉及权限确认 / 路径校验 / 进程拉起 / 本地回环接口 / 导出组件的改动
- **共激活**：10（安全与供应链）、06（对抗红队）、04（领域老兵）、11（架构）
- **独占边界**：`tool_call` 权限确认扩展（两份副本一致性、超时拒绝语义、`PI_APPROVE_TOOLS` 语义）、`PiService` 的扩展挂载路径、`MainActivity` / `WebBridge` 的 `getCanonicalPath()` 路径校验与桥接暴露面、`RuntimeInstaller` 的 Zip Slip 防护、targetSdk 28 硬约束（应用私有目录 `exec()`）、Shizuku/priv 通道与本地回环 HTTP 的鉴权边界、敏感信息不落日志
- **前置探针（Stage 0）**：
  - `node tools/verify-permission-unit.mjs`（exit 0）
  - `node tools/verify-governance.mjs`（信任边界一致性与两副本）
  - `node tools/verify-webview-ui.mjs`（bridge 方法静态契约存在时）
  - `git diff --stat -- permission-extension.js pi-app/src/main/assets/pi-permission.js pi-app/src/main/java pi-app/src/main/jni`（改动面）
  - `grep -n "getCanonicalPath\|setAllowFileAccess\|setJavaScriptEnabled\|addJavascriptInterface" pi-app/src/main/java/dev/pidesktop/MainActivity.java pi-app/src/main/java/dev/pidesktop/WebBridge.java`（对照改动）
- **硬否决条件**：
  - 弱化或绕过默认工具确认、把 fail-closed 改成 fail-open、去掉超时拒绝语义；
  - `permission-extension.js` 与 `usr/share/pi/pi-permission.js`（或 `pi-app` 资产副本）不一致；
  - 文件/会话路径操作去掉 `getCanonicalPath()` 前缀校验或引入路径穿越；
  - 把密钥/令牌写进日志或仓库；提升 `targetSdk` 而无 ADR 与运行时迁移方案；
  - 任意导出的 Activity/Service/Provider 未做权限或输入校验。

## D2 · 本地运行时 / JNI / Fermix ABI 专家

- **激活**：`pi-app/src/main/jni/**`、`pi-app/src/main/jniLibs/**`、`pi-app/src/main/java/dev/pidesktop/RuntimeInstaller.kt`、`pi-app/src/main/java/dev/pidesktop/PiCli.kt`、`pi-app/src/main/java/dev/pidesktop/PiUpdater.kt`、`pi-app/src/main/java/dev/pidesktop/FmxRules.kt`、`tools/verify-fermix.mjs`、`tools/verify-fmx-abi.mjs`、`tools/verify-pi-runtime.mjs`、`tools/check-runtime-pack.py`、`tests/fmx_abi_golden/**`、`THIRD-PARTY.md`、`ssot/manifest.json` 的 `fermix` 段
- **共激活**：04（领域老兵）、05（生态集成）、11（架构）
- **独占边界**：Node/Pi 本地运行时打包与解包（`usr.zip`、RPATH、`libpty.so` / `libfmx_rules.so` arm64-v8a）、Fermix `FMX1` 黄金 ABI 头快照、JNI C 契约与 `gcc -fsyntax-only -Wall -Wextra`、targetSdk 28 下的 `exec()` 路径约束
- **前置探针（Stage 0）**：
  - `node tools/verify-fermix.mjs`；`node tools/verify-fmx-abi.mjs`；`node tools/verify-pi-runtime.mjs`（各自 exit 0）
  - `gcc -fsyntax-only -Wall -Wextra -I"$JAVA_HOME/include" -I"$JAVA_HOME/include/linux" pi-app/src/main/jni/pty.c pi-app/src/main/jni/fmx_rules_jni.c`（JNI 头可用时）
  - `python3 tools/check-runtime-pack.py --require-fermix <apk>`（有 APK 时）
  - `git diff --stat -- pi-app/src/main/jni pi-app/src/main/jniLibs tests/fmx_abi_golden THIRD-PARTY.md`
- **硬否决条件**：
  - ABI/兼容性陈述与黄金头快照、ELF 符号或实测矛盾；
  - 修改 `usr.zip` 布局 / RPATH / 解包逻辑而无迁移验证；
  - 改动 `pty.c` 未通过 `-Wall -Wextra` 语法检查，或在 `forkpty` 子进程调用非 async-signal-safe 函数；
  - 引入新 native 依赖 / 二进制未在 `THIRD-PARTY.md` 登记，或改动 `ssot/manifest.json` 的 pin 未同步消费方。

## D3 · WebView 前端契约与真机 UI 门禁专家

- **激活**：`pi-app/src/main/assets/**`（`app.js`、`app.css`、`index.html`、`ui-style.css`、`i18n-data.js`、`pi-*.js` 等）、`pi-app/src/main/java/dev/pidesktop/WebBridge.java`、`pi-app/src/main/java/dev/pidesktop/NativeDock.kt`、`pi-app/src/main/java/dev/pidesktop/ComposerGlass.kt`、`tools/verify-webview-ui.mjs`、`tools/verify-css-vars.mjs`、`tools/verify-ui-style.mjs`、`tools/verify-lint.mjs`、`tools/verify-keyboard-pos.mjs`、`tools/verify-protocol.mjs`
- **共激活**：09（UX/视觉与交互韧性）、05（生态集成）、11（架构）
- **独占边界**：WebView ↔ Bridge 契约（186 个 `@JavascriptInterface` 方法一一对应）、`DOMPurify` / `innerHTML` 的不可信文本安全、CSS 变量与 Miuix/Material 双风格 × 浅/深色、键盘/底栏/安全区布局、i18n 词典键完整性、TS 协议层与 `pi-protocol.js` 的打包新鲜度
- **前置探针（Stage 0）**：
  - `node tools/verify-webview-ui.mjs`；`node tools/verify-css-vars.mjs`；`node tools/verify-ui-style.mjs`；`node tools/verify-lint.mjs`；`node tools/verify-protocol.mjs`；`node tools/verify-keyboard-pos.mjs`（各自 exit 0，真实输出）
  - `git diff --stat -- pi-app/src/main/assets pi-app/src/main/java/dev/pidesktop/WebBridge.java`
  - 改动 UI 时附真视口截图（桌面 1440×900 + 手机 390×844 或项目实际尺寸）
- **硬否决条件**：
  - 页面 JS 调用了 Java 侧不存在的 bridge 方法（`verify-governance.mjs` 的桥接契约检查会红）；
  - 未转义不可信文本直接进 `innerHTML` / 引入 `eval`；
  - 双风格或浅/深色出现计算样式回归；
  - 只凭静态文本断言或 `scrollWidth <= clientWidth` 宣称 UI 通过，而无真实 chromium/真机实测证据；
  - 键盘遮挡 / 底栏遮挡类回归复发。

## D4 · 门禁、防篡改与 SSOT 治理专家

- **激活**：`tools/**`、`scripts/**`、`.github/**`、`AGENTS.md`、`SECURITY.md`、`ssot/**`、`docs/governance/**`、`tests/**`、`eslint.config.mjs`、`package.json`、`package-lock.json`
- **共激活**：07（元治理批评家）、08（工程熵增与依赖）、12（组织控制面）
- **独占边界**：`verify-*.mjs` 与同名 `.test.mjs` 自测对、`check-anti-tamper.mjs` + `frozen-manifest.json`（gate/core 标签）、`verify-governance.mjs`（README 统计 / 186 bridge / 依赖与版本单一源 / 契约测试命名）、`governance-labels.mjs` 与 `sync-agent-labels.py` 标签控制器、`pr_governance.py` 与 `verify-pr-governance.mjs`、`ssot/manifest.json`
- **前置探针（Stage 0）**：
  - `node tools/verify-governance.mjs`；`node tools/check-anti-tamper.mjs`（在 PR 上下文设 `GITHUB_BASE_SHA`；本地至少确认哈希比对）
  - `node tools/verify-governance-unit.mjs`；`node tools/verify-governance.test.mjs`；`node tools/check-anti-tamper.test.mjs`；`python3 -m unittest discover -s tests -v`
  - `node tools/verify-pr-governance.mjs`（PR 元数据可用时）
  - `git diff --stat -- tools scripts .github AGENTS.md ssot tests`
- **硬否决条件**：
  - 静默跳过 / `.skip` / `|| true` / 放宽断言 / 删门禁；
  - 改门禁不配自测，或自测被削弱；
  - 改冻结文件未刷新 `tools/frozen-manifest.json` 或未带 `allow-gate-edit` / `allow-core-edit` 标签；
  - README 统计数字与实测不一致、按 PR/Bug 编号新建测试文件（违反契约级测试纪律）；
  - workflow 使用 `pull_request_target` 或未锁 40 位 SHA 的 Action、权限扩大；
  - `ssot/manifest.json` 与消费方不一致。

## D5 · 双语折叠文档与 i18n 专家

- **激活**：`README.md`、`README.en.md`、`CHANGELOG.md`、`AGENTS.md`、`SECURITY.md`、`docs/**`、`.github/PULL_REQUEST_TEMPLATE.md`、`.github/ISSUE_TEMPLATE/**`、`pi-app/src/main/assets/i18n-data.js`、任何 `*.md`
- **共激活**：03（新手读者）、07（元治理）、08（工程熵增）
- **独占边界**：双语同步（README 结构/数字口径对等）、`<details><summary>简体中文</summary>` 折叠格式迁移、PR/Issue `Tracking:` 语法（`Closes #N` / `Refs: #N` / `Tracking: none`，禁 `Tracking: #N`）、`i18n-data.js` 8 语词典键补全与 UI 字符串接入、文档承诺与实测一致
- **前置探针（Stage 0）**：
  - `node tools/verify-governance.mjs`（README 统计校验）
  - `git diff --stat -- README.md README.en.md docs pi-app/src/main/assets/i18n-data.js`
  - `grep -n "^## 简体中文" README.md README.en.md docs -r`（旧式标题残留扫描）
  - `node -e "...i18n key parity..."` 或现有 `verify-governance.mjs` 的 i18n/统计段（按仓库实际脚本为准）
- **硬否决条件**：
  - 改中文 README 不改英文（或反之）导致结构/数字漂移；
  - 按新规则要求使用折叠格式后仍出现旧 `## 简体中文` 标题（H-PR-2 之后）；
  - `i18n-data.js` 新 key 缺语种、或新 UI 字符串未进 `tr()` / 词典、或词条残留未翻译英文；
  - 文档里的命令/数字/版本与实测（`ssot/manifest.json`、`verify-governance`）不符。

## D6 · 发布、APK 与供应链一致性专家

- **激活**：`.github/workflows/release.yml`、`.github/workflows/dependabot.yml`、`.github/workflows/scorecard.yml`、`pi-app/build.gradle.kts`、`build.gradle.kts`、`gradle/**`、`ssot/manifest.json`（`app` 段）、`CHANGELOG.md`、`THIRD-PARTY.md`、`docs/adr/**`、任何 `versionCode` / `versionName` / 依赖 / 锁定版本变更
- **共激活**：10（安全与供应链）、05（生态集成）、12（组织控制面）
- **独占边界**：`versionCode` / `versionName` 三处同步（`ssot/manifest.json`、`pi-app/build.gradle.kts`、README / CHANGELOG）、源码与 Release APK 一致（发布说明 SHA-256）、构建产物与密钥不入库、依赖许可证登记、Action SHA pin / 最小权限 / dependabot / scorecard 供应链项
- **前置探针（Stage 0）**：
  - `node tools/verify-governance.mjs`（版本单一源与依赖检查）
  - `grep -n "versionCode\|versionName" pi-app/build.gradle.kts ssot/manifest.json README.md README.en.md CHANGELOG.md | head -30`
  - `git diff --stat -- pi-app/build.gradle.kts build.gradle.kts gradle ssot .github/workflows CHANGELOG.md THIRD-PARTY.md`
  - `git ls-files | grep -E '\.(apk|aab|keystore|jks)$|usr\.zip'`（应为空）
  - `grep -rn "uses:" .github/workflows/ | grep -vE "@[0-9a-f]{40}"`（应为空）
- **硬否决条件**：
  - 版本号三处不一致，或改 `versionCode` 未同步 CHANGELOG / 文档；
  - 提交 APK / aab / keystore / usr.zip / 密钥；
  - 第三方依赖或二进制未在 `THIRD-PARTY.md` 登记；
  - Action 未锁 40 位 SHA 或权限扩大；
  - 发布说明缺 SHA-256 或与构建产物不符。
