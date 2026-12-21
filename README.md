# Pi-NEXT

<img src="pi-app/src/main/res/drawable/icon.png" width="96" align="right" alt="Pi-NEXT 图标">

**把一台安卓设备变成可以随身携带的本地 AI 工作站。**

Pi-NEXT 在手机上直接运行官方 [Pi](https://pi.dev) 编码 agent。运行时、文件、会话、密钥全部在
设备本地：agent 在应用私有工作区里读写文件、执行命令、跑构建、处理媒体，模型只负责思考，
工具调用都在手机上真实执行。不依赖远程开发机，不上传你的文件。

[English](README.en.md) · [更新日志](CHANGELOG.md) · [安全边界](SECURITY.md) · [第三方组件](THIRD-PARTY.md)

[![Release](https://img.shields.io/github/v/release/sovoyf999/Pi-NEXT2?label=release)](https://github.com/sovoyf999/Pi-NEXT2/releases/latest)
[![License](https://img.shields.io/github/license/sovoyf999/Pi-NEXT2)](LICENSE)
![Android 8+](https://img.shields.io/badge/Android-8%2B%20arm64-3ddc84)
![Pi](https://img.shields.io/badge/Pi-1.9.x-111111)

> 徽章上的 `1.9.x` 只是文档里的范围说明。**应用界面上显示的 Pi 运行时版本是从安装包里实时读取的**
> （`bridge.appInfo()`），升级运行时不需要改界面代码；`tools/verify-governance.mjs` 会拒绝
> 任何在 `assets/` 里写死 `Pi x.y.z` 的改动。

---

## 目录

- [它解决什么问题](#它解决什么问题)
- [快速开始](#快速开始)
- [功能](#功能)
- [使用技巧](#使用技巧)
- [架构](#架构)
- [构建](#构建)
- [验证](#验证)
- [隐私与安全](#隐私与安全)
- [已知限制](#已知限制)
- [第三方组件](#第三方组件)
- [许可证](#许可证)

---

## 它解决什么问题

手机上的 agent 通常只是远程服务的遥控器：文件在云端、命令在别人的机器上、断网就停摆。
Pi-NEXT 反过来——运行时、文件、会话、密钥全部在设备本地，模型只负责思考，工具调用都在手机上
真实执行。

适合这些场景：

- 在通勤、旅行、床上，用一部手机改代码、查日志、跑脚本；
- 把手机当作一台随时可用的 Linux 小机器，随手写 Python、转码、处理文档；
- 给不方便开电脑的场合留一个完整的编码助手；
- 用多个会话并行处理不同任务，像桌面上开多个编辑器窗口一样。

---

## 快速开始

1. 从 [Releases](https://github.com/sovoyf999/Pi-NEXT2/releases/latest) 下载 APK 并安装
   （arm64-v8a，Android 8 以上）。
2. 首次启动会展开本地运行时（约 335 MB 解压后），界面上有进度提示，等它完成。
   首次启动会有一个五步向导：本地优先 → 模型接口 → 权限 → 常用库（必装基础库装完才能进入主界面）→ 完成。
3. 打开右上角菜单 → 登录，选择账号登录，或填入你自己的 API Key / 自定义兼容接口。
4. 在输入框里描述你要做的事，例如「把工作区里的 CSV 合并成一份」。
5. agent 需要执行命令或改文件时，会弹出确认卡片；你可以逐条确认，也可以在设置里调整权限等级。

| 项 | 值 |
| --- | --- |
| 包名 | `dev.pidesktop` |
| 签名 | 调试签名侧载包（不在 Google Play） |
| ABI | 仅 `arm64-v8a` |
| `minSdk` / `targetSdk` / `compileSdk` | 26 / 28 / 37 |
| APK 体积 | 约 95 MB（内含 `assets/usr.tar.xz` 运行时） |
| 运行时解压后 | 约 335 MB，写入应用私有目录 `files/usr` |
| root | 不需要 |

`targetSdk` 固定为 28 是**有意的**：Android 10 起禁止从应用私有目录 `exec()`，而本地 Node / Pi
运行时必须以应用身份从 `files/usr` 执行。`lint { disable += "ExpiredTargetSdkVersion" }` 由此而来。

---

## 功能

### 聊天与任务

- 流式回答、思考块、工具调用卡片、Markdown 渲染、代码高亮、代码块与表格一键复制；
- 工具名与意图中文化；本轮结束后自动收起思考与工具组；工具组按时间线分段，
  只显示最近 8 步，早期步骤可一键展开；
- 工具卡默认折叠，参数体独立滚动并自带「回到输出底部」按钮；
- 对任意回答重新生成，或追加意见继续追问；
- 图片附件、通用文件导入、系统语音输入；
- 朗读回复（Android TTS），长文按引擎上限分段串行播报；
- 会话整体复制 / 分享为 Markdown（超长会话 180k 字符处截断，避开 Binder 事务上限）；
- 接收其它应用分享的 `text/plain` 直接进输入框；
- 斜杠菜单：`/compact` `/context` `/cost` `/usage` `/new` `/model` `/settings` `/files`
  `/outline` `/notices` `/storage` `/skills` `/reload` `/help`，以及 `~/.pi/agent/prompts`
  里的模板和 `/skill:name`；
- 后台完成时推送系统通知；崩溃 / 被杀后重新打开，会扫描 `toolCall` / `toolResult` 配对并提示
  哪些工具没跑完。

### 会话与并行

- 会话新建 / 切换 / 重命名 / 删除 / 搜索 / 置顶 / 导出；长按 460ms 打开菜单；
- 最多 5 个槽位，设置里可把并行上限调到 1–5（默认 1）；
- **切换会话不打断任务**：当前槽在跑时，改用空闲槽显示目标会话，原槽留在后台继续流式输出；
  切回正在跑的会话直接切回原槽，不重载；
- 后台会话结束时 toast + 通知中心提醒；后台会话需要确认工具调用时也会提醒；
- 空闲后台槽在离开时自动释放进程；
- 子代理模式（默认开启）：主 agent 把任务拆给最多 3 个子代理并行执行，再汇总结果；
  每个子代理可单独停止。

### 排队与插入

- 运行中发送消息有两种方式，输入框上是两枚带图标的开关：
  - **插入当前轮**（`steeringMode`）：直接投递给正在跑的 agent；
  - **排队下一轮**（`followUpMode`）：只在待发条里显示，本轮结束后自动依次发送。
- 待发条支持逐条立即发送 / 撤销、全部清除；排队消息不会提前插进上一轮打乱问答顺序；
- 发送失败会把文字与附件放回输入框或队列，不会丢消息。

### 本地工作区

- 文件浏览、预览、编辑、新建、分享、删除（二次确认，拒绝工作区根目录与符号链接逃逸）；
- 面包屑导航，目录优先、中文名称排序；
- 项目切换：不同子目录各自一套文件和终端；
- 每条回复的操作行里有「产出文件」，自动收集本轮写过的**交付物**（PDF / Office / 图片 / ZIP / APK），
  源码不计入；产物在入列、渲染、点击前都会校验文件存在；
- 原生 ZIP：列条目、解压到工作区（拒绝 `..` / 绝对路径 / 越界，单包 300 MB 上限）；
- PDF 逐页预览（`PdfRenderer`，缩放上限 4x，加密 PDF 报错）；
- `.apk` 预览页带安装按钮（FileProvider 授权 + 系统安装确认）；
- 大文件零拷贝分享（`ACTION_SEND`，单个上限 2 GB）；
- **大文件流式导入**：原生选择器把文件流式拷进工作区，不读进内存、不做 base64，1 GB 视频也能导入；
- 视频 / 音频 / 大图通过本地回环 `MediaServer` 按 `Range` 流式播放，可拖动进度；
  导入视频时抽 6 帧交给模型，让它「看得见」视频内容。

### 终端

- 真正的 bash（JNI `forkpty` + xterm.js），以及 Pi 的 TUI 模式，可随时切换；
- 终端和工作区跟随当前项目目录。

### 模型与接口

- 多提供商、自定义接口（地址、协议 `openai-completions` / `openai-responses` /
  `anthropic-messages`、认证方式 `Bearer` 或 `x-api-key`、密钥、多个模型 ID、上下文窗口）；
- **接口「自动获取」**：按协议 `GET /models`，把返回的 ID 和上下文窗口一次填进来，
  最多 500 个，不用逐个手输；
- **选择模型**界面：搜索（模型名 / ID / 接口名）、按接口分组、上下文 / 可思考 / 费用元信息、
  当前模型高亮、默认模型标记；
- 思考强度五档：默认 / 低 / 高 / 最大 / 关闭；
- 顶部实时显示今日用量与会话用量，可识别 `128k`、`1m` 这类缩写；
- 上下文占用进度条；压缩参数交给 Pi 原生 compaction（`reserveTokens` / `keepRecentTokens`）。

### 扩展、MCP 与技能

- **MCP 服务器管理器**：用 `pi mcp list --json` 真连每台服务器，显示状态、工具数与报错；
  增删改、启停、`exposure` 配置、OAuth 登录、日志查看；
- **技能面板**：列出 / 新建 / 编辑 / 删除 `~/.pi/agent/skills` 下的 `SKILL.md`，
  frontmatter 支持 `disable-model-invocation` 并保留未知键；
- **扩展隔离**（默认开启）：`--no-extensions` + 显式加载内置扩展，避免第三方插件与子代理冲突；
- **长期记忆** `MEMORY.md`：跨会话注入偏好、事实与项目约定（上限 16000 字符），
  设置 → 提示词 → 长期记忆可编辑，留空即关闭。

### 组件库（Termux 扩展包）

- 组件库面板：Termux 官方 aarch64 包，分「必装基础库 55 个」与「可选工具 171 个」
  （21 个模块：命令行增强、终端编辑器、压缩与归档、网络与同步、文档与数据、C++/安卓/GPU、
  音视频、Go/Node/Rust/Python/JVM/PHP/Erlang/Lisp/现代/复古语言、Haskell）；
- 必装基础库没装齐时欢迎页第 4 步锁住，不允许进入主界面；装齐自动放行；
- 一键安装（整组 / 全部 / 单包）、卸载、检查更新（按清单版本差异先卸再装）；
- **下载源可切换**：默认清华源，另含中科大 / 北外 / 南大 / 中科院软件所 / 南科大，
  可逐个测速（ms + KB/s）后选最快的；
- 并发预取（4 连接）+ 原子改名，后台前台服务保活（关窗口/切后台/息屏继续装）；
  `.deb` 的 `data.tar.xz` 用纯 Java XZ 解压（不依赖 Python）；
- SHA-256 先校验后落盘，安装文件清单登记支持完整卸载。

### 用量与预算

- 用量面板：本会话 tokens、缓存与花费；历史用量从会话 JSONL 统计（14 天图表、按模型、Top 会话）；
- 导出 CSV（每日与按模型两张表），走系统分享面板；
- 每日用量上限（关 / 20M / 50M / 100M / 200M）：发送前检查，80% 提醒，达到后拦截；
- partial WakeLock：发送时获取、结束释放，上限 30 分钟，避免熄屏时长任务被限流。

### 存储与备份

- 存储统计与清理：工作区 / 会话 / 缓存 / 日志 / 临时文件 / 附件分类，每类独立时间预算；
- 导出备份：ZIP 打包 `workspace` / `sessions` / `AGENTS.md` / `MEMORY.md` / `skills` /
  `prompts` / `extensions`，**排除 API Key 与 `auth.json`**。

### 更新

- 设置 → 检查更新：显示应用版本与 `versionCode`、内置 Pi 运行时版本（都从安装包里读，不写死）、
  GitHub 最新 Release 与更新日志；
- 一键下载到工作区 `downloads/` 并交给系统安装器；下载有进度条与字节数；
- 「自动检查」开关可关；启动时静默检查一次。

### 安全

- 权限等级：全部拒绝 / 安全放行 / 逐项确认 / 全部放行；
- 工具确认总开关，bash、读取、编辑、写入可逐项控制；
- `read` 工具拒绝 `auth.json`、`models.json`、`.env`、`.ssh/id_*`；
- 子代理只自动放行只读工具，写 / 命令需确认，没有 UI 可确认时 **fail-closed**；
- FileProvider 只暴露 `workspace`；
- 所有密钥、会话、日志都在应用私有存储里，没有遥测。

### 外观

- 浅色 / 深色 / 跟随系统；强调色预设 + 色相轮盘 + HEX + 不透明度；
- 液态玻璃面板（模糊、透镜、颜色、不透明度可调）；
- 聊天字号 12–22px、界面缩放三档、紧凑模式、回车键行为；设置首页搜索会同时检索一级分类和二级页里的所有条目，点结果直接跳到对应设置。

---

## 使用技巧

- **长任务**：直接让它跑，切到别的会话或退出应用，完成后会收到通知。
- **并行任务**：设置里把并行会话数调到 2 以上，顶栏会出现槽位；用右上角「+」开新槽。
  运行中切换会话不会打断原来那一轮。
- **子代理**：让主 agent 把调研、改代码、跑测试拆成 2–3 个独立子任务；
  它会用 `subagent` 工具并行执行，再把结果汇总给你。不需要时可在设置里关掉。
- **改代码**：先在项目里选好目录，让 agent 读取文件、提出修改，确认卡片里能看到具体的命令和路径
  （编辑 / 写入的确认卡会显示真实的旧文本与新内容）。
- **省 token**：用 Pi 原生压缩，`reserveTokens` 与 `keepRecentTokens` 按你的对话长度调；
  长对话会自动摘要，不会一直吃满上下文。
- **查历史**：抽屉里按时间分组，搜索框可搜标题；长按会话可置顶 / 重命名 / 导出 / 删除。
- **装机必备**：Node/npm、Python/pip、ffmpeg、git、rg、fd 都在本地，agent 可以直接
  `npm install` / `pip install`，不用另装运行时。
- **大文件**：1 GB 视频可以直接拖进对话；导入后模型能收到抽出的 6 帧。

---

## 架构

```
pi-app/src/main
├─ java/dev/pidesktop/
│  ├─ MainActivity.java      全屏 WebView + AndroidBridge
│  ├─ WebBridge.java         桥接契约（203 个 @JavascriptInterface 方法），逐个委托给 MainActivity
│  ├─ PiService.java         前台服务，最多 5 个独立 RPC 会话槽 + PTY
│  ├─ MediaServer.kt       回环 HTTP，按 Range 提供工作区媒体
│  ├─ TermuxPackages.kt    Termux 扩展包安装器（.deb 解包 / 等长前缀重写 / 镜像源测速）
│  ├─ RuntimeInstaller.kt  assets/usr.tar.xz → files/usr（STAMP 门控）
│  ├─ OAuthActivity.kt     Pi 账号登录
│  ├─ PiCli.kt             pi 命令行包装
│  ├─ ScheduleReceiver.kt  定时任务（AlarmManager）
│  ├─ BootReceiver.kt      开机恢复定时
│  ├─ NativeDock.kt          原生液态玻璃底栏（Compose）
│  ├─ ComposerGlass.kt       原生玻璃输入框
│  ├─ DockStyle.kt           底栏样式
│  └─ Pty.java               JNI 声明
├─ jni/pty.c                 forkpty + execve + TIOCSWINSZ + SIGWINCH
│                             （tools/build-jni.sh 编成 armv9.2-a+nosve：要 dotprod/i8mm/bf16，
│                              但内核没开 SVE，带 SVE 会 SIGILL）
└─ assets/
   ├─ index.html app.js app.css      聊天界面（约 14.9k 行 JS / 6.7k 行 CSS）
   ├─ miuix-settings.js/.css          设置页
   ├─ extras.js glass-editor.js accent-wheel.js
   ├─ pi-permission.js                工具确认扩展（Pi 侧）
   ├─ pi-taskdir.js                   任务目录命名扩展（name_task_dir）
   ├─ pi-subagent.js                  子代理扩展
   ├─ pi-memory.js                    长期记忆扩展
   ├─ pi-discipline.js                工作纪律扩展（提示词 + 改前必读 + 循环提示）
   ├─ pi-shizuku.js                   Shizuku 特权命令扩展（privileged_exec）
   ├─ pi-websearch.js                 免密钥联网搜索扩展（web_search）
   ├─ xterm.js marked.js purify.js   第三方库（随包内联）
   ├─ fonts/ OFL 字体
   └─ usr.tar.xz                        本地运行时（不入库，见「构建」）
```

- **聊天**：WebView ⇄ `AndroidBridge` ⇄ `PiService.RpcSession` ⇄ `pi --mode rpc`（JSONL），
  输出按约 16ms 批量投递；
- **终端**：xterm.js ⇄ PTY ⇄ Pi TUI 或 `bash -l`；
- **工具确认**：Pi `tool_call` ⇄ 扩展 `ctx.ui.confirm` ⇄ `extension_ui_request` ⇄ 应用确认卡 ⇄
  `extension_ui_response`。该扩展在 TUI 与 RPC 两条拉起路径上都强制挂载，不受「扩展」开关控制；
- **运行时**：Node 26 + Pi 1.9.x + bash/git/curl/jq/rg/fd/Python 3.14/ffmpeg，首次启动解压。

### 应用私有路径

| 用途 | 路径 |
| --- | --- |
| HOME | `files/home` |
| 工作区 | `files/home/workspace` |
| Pi 配置 | `files/home/.pi/agent`（`auth.json`、`models.json`、`mcp.json`、`extensions/`、`skills/`、`MEMORY.md`、`AGENTS.md`） |
| 会话 | `files/home/.pi/chat-sessions` |
| 运行时 | `files/usr` |
| 日志 | `files/home/.pi/pi-ui.log`、`pi-rpc.log` |

---

## 构建

需要 JDK 21 与 Android SDK 37（`compileSdk 37`），Gradle 9.5。

仓库**不包含** `pi-app/src/main/assets/usr.tar.xz`（约 78 MB，内含 Node、Pi、npm/npx、bash、git、
Python/pip、ffmpeg 等，解压后约 335 MB）——它通过 Releases 分发，不进 Git。可以从任一 Release 的
APK 里取出：

```sh
unzip -p PiDesktop-*.apk assets/usr.tar.xz > pi-app/src/main/assets/usr.tar.xz
python3 tools/check-runtime-pack.py pi-app/src/main/assets/usr.tar.xz
```

`check-runtime-pack.py` 会校验必需的可执行文件是否齐全、条目名不能逃出解压目录、归档不是空的；
退出码 0 才可以发布。

签名密钥不入库（`.gitignore` 排除 `*.jks` / `*.keystore` / `*.apk` / `*.aab`）。本地没有
`pi-app/keystore/debug.keystore` 时 release 产物为未签名包；需要可安装的包时先生成调试签名：

```sh
keytool -genkeypair -keystore pi-app/keystore/debug.keystore -alias androiddebugkey \
  -storepass android -keypass android -keyalg RSA -keysize 2048 -validity 10000
./gradlew :pi-app:assembleRelease
# → pi-app/build/outputs/apk/release/pi-app-release.apk
```

本机实测的构建命令（跳过 lint vital，约 1 分钟）：

```sh
./gradlew :pi-app:assembleRelease -x lintVitalAnalyzeRelease -x lintVitalRelease --no-daemon
```

---

## 验证

```sh
# 语法：与 CI 同一份清单（界面脚本 + Pi 扩展）
for f in app extras miuix-settings glass-editor accent-wheel ui-style pi-permission pi-subagent pi-memory pi-ask pi-todo pi-plan pi-protocol pi-discipline pi-governance pi-webfetch pi-shizuku pi-websearch; do
  node --check "pi-app/src/main/assets/$f.js"
done
node --check permission-extension.js

# 门禁
node tools/verify-permission-unit.mjs     # 23 例
node tools/verify-subagent-unit.mjs       # 8 例
node tools/verify-webfetch-unit.mjs       # 9 例（webfetch 抓取 + web_search 搜索）
node tools/verify-backup-unit.mjs         # 9 例（PIBK1 加密备份：往返/篡改/交叉验证）
node tools/verify-git-unit.mjs            # 8 例（Git 面板：porcelain 解析/真实仓库闭环/执行层点名）
node tools/verify-quota-unit.mjs            # 6 例（套餐预设/额度接口白名单/余额解析）
node tools/verify-schedule-unit.mjs         # 8 例（定时任务：多日/去重/忙碌跳过/崩溃补跑）
node tools/verify-office-unit.mjs           # 7 例（OOXML/XXE/PDF 工具/runtime 脚本）
node tools/verify-path-unit.mjs            # 7 例（字面路径/压缩炸弹/本地接口来源）
node tools/verify-browser-unit.mjs          # 7 例（会话导出转义/浏览器协议白名单/选取接线）
node tools/verify-system-unit.mjs           # 7 例（命令白名单/内存判读/耗电估算标注）
node tools/verify-component-unit.mjs      # 10 例（可选组件安装与文档转换）
node tools/verify-governance-unit.mjs     # 6 例（本地治理扩展与硬护栏）
node tools/verify-ask-unit.mjs            # 9 例（ask_user 提问工具）
node tools/verify-pi-runtime.mjs          # Pi 运行时独立更新：页面/前端/桥/原生四环
node tools/verify-keyboard-pos.mjs        # 键盘弹起时 composer 位置（真实 chromium 跑三种布局）
node tools/verify-i18n.mjs               # 八种界面语言键集对齐 + 语言选择有国旗
node tools/verify-app-ts.mjs             # app.ts 类型检查 + app.js 产物漂移核对
node tools/verify-accent-ink.mjs         # 强调色上的文字色（切换颜色不闪、对比度达标）
node tools/governance-engine.test.mjs    # 本地看板/车道/收工门禁
node tools/governance-labels.test.mjs    # 人机分权标签协议
node tools/sync-issue-checklist.test.mjs # Issue 清单闭环
node tools/verify-governance.mjs          # 静态治理门禁
node tools/check-anti-tamper.mjs          # 防篡改 / 核心冻结
node tools/verify-pr-governance.mjs       # PR 生命周期（需 PR 上下文，本地跳过远端部分）
node tools/verify-webview-ui.mjs          # 真跑页面：headless chromium + 假 bridge
node tools/verify-css-vars.mjs           # CSS 计算样式快照：主题/变量重排回归
node tools/verify-protocol.mjs           # TS 协议层 bundle：IIFE / 无 eval / 无 import-export
node tools/verify-lint.mjs               # ESLint 四条基础规则 + tsc --checkJs
node tools/verify-ui-style.mjs           # Miuix / Material 两套风格 × 浅色深色 实测
node tools/verify-fermix.mjs             # Fermix 接入：构建脚本/兼容头/pin/合规登记
node tools/verify-fmx-abi.mjs           # Fermix JNI 试点：黄金 ABI 头快照 + 宿主契约测试（ASan/UBSan）
node tools/verify-doc-tavern.mjs         # Doc Tavern 四角色评审套件：角色档案/评分标准/流程/模板齐全
node tools/verify-builtin-skills.mjs     # 内置技能：6 个 SKILL.md 的 frontmatter、播种逻辑与提示词指向
node tools/verify-session-index.mjs      # 会话搜索索引：中文两字命中/增量不重读/内存预算（kotlinc 真跑）
node tools/verify-16kb.mjs               # 16 KB 页对齐：jniLibs + usr.tar.xz + APK 里每个 PT_LOAD
node tools/verify-live-updates.mjs       # 长任务进度胶囊：前端/bridge/通知三环 + 结束必须收掉
node tools/verify-preview-dock.mjs        # 预览返回后底栏必须恢复（真 chromium 走开/关）
node tools/verify-think-split.mjs         # 思考按段拆卡：思考→工具→思考 顺序 + 摘要只计本段
node tools/verify-version-update.mjs      # 「有没有新版」判定：旧序列 tag 不得把用户降级（kotlinc 真跑）

# 门禁自测：证明上面十二个在失效时真的会红，而不是永远打印 OK
node tools/verify-governance.test.mjs
node tools/check-anti-tamper.test.mjs
node tools/verify-pr-governance.test.mjs
node tools/verify-permission-unit.test.mjs
node tools/verify-subagent-unit.test.mjs
node tools/verify-ask-unit.test.mjs
node tools/verify-pi-runtime.test.mjs
node tools/verify-keyboard-pos.test.mjs
node tools/verify-webview-ui.test.mjs
node tools/verify-css-vars.test.mjs
node tools/verify-protocol.test.mjs
node tools/verify-lint.test.mjs
node tools/verify-16kb.test.mjs
node tools/verify-session-index.test.mjs
node tools/verify-live-updates.test.mjs
node tools/verify-preview-dock.test.mjs
node tools/verify-think-split.test.mjs
node tools/verify-version-update.test.mjs
node tools/verify-ui-style.test.mjs
node tools/verify-governance-unit.test.mjs
node tools/verify-webfetch-unit.test.mjs
node tools/verify-backup-unit.test.mjs
node tools/verify-git-unit.test.mjs
node tools/verify-quota-unit.test.mjs
node tools/verify-office-unit.test.mjs
node tools/verify-path-unit.test.mjs
node tools/verify-browser-unit.test.mjs
node tools/verify-system-unit.test.mjs
node tools/verify-component-unit.test.mjs
node tools/verify-schedule-unit.test.mjs
```

### `tools/verify-governance.mjs` 检查的 7 组

1. **治理文件与版本一致**：必需文件齐全；`versionCode` 单调递增、`versionName` 不落后于基线；
   `SECURITY.md` / `AGENTS.md` 的版本基线与 `build.gradle.kts` 逐字一致；当前版本在
   `CHANGELOG.md` 里有自己的段落且 `versionCode` 相同；`permission-extension.js` 与
   `assets/pi-permission.js` 逐字节一致；两个函数级单测存在并被 CI 调用；**每个门禁都必须
   有 `.test.mjs` 自测，且 `ci.yml` 必须真的跑它**。
   **文档漂移**也归这一组，逐条机械对齐两份 README：每道门禁都要在验证章节出现、引用的
   `tools/*.mjs` 必须真实存在、架构图里的 JS 行数与 `@JavascriptInterface` 数量必须和代码
   算出来的相等（中英文两种写法各配一条正则，全角半角括号都覆盖）、目录必须与二级标题
   一一对应、CI 表必须列全 `.github/workflows/` 下每一条工作流、`assets/` 里每个脚本都必须
   出现在 CI 的 `node --check` 清单里。写进文档才算数，写在代码里的检查不会自己跑到纸上。
2. **workflow 供应链**：Action 全部锁 40 位 Commit SHA，且注释了对应 tag（用
   `git ls-remote --tags` 反查核对）；顶层 `permissions:` 与 `timeout-minutes` 必须声明；
   禁止 `pull_request_target`；checkout step 必须 `persist-credentials: false`。
3. **二进制与密钥库**：仓库不跟踪 `.apk` / `.zip` / `.pyc` / `.keystore` 等（Gradle wrapper JAR
   与 `libpty.so` 是两个带源码的例外）；wrapper JAR 的 SHA-256 与官方发行版一致，且锁定
   Gradle 9.5.0。
4. **信任边界**：工具确认扩展在 `PiService` 的 TUI 与 RPC 两条拉起路径上都挂载，且不受
   `extensions` 开关控制。
5. **版本来源唯一性**：`assets/` 里不允许写死 `Pi x.y.z`，运行时版本只能来自 `bridge.appInfo()`。
6. **桥接契约反向抽取**：页面调用的每个 `bridge.*` 方法，Java 侧必须有 `@JavascriptInterface`。
7. **路径不拼进 CSS 选择器**：`querySelector('[x="' + 变量 + '"]')` 这类写法直接红——
   路径里的反斜杠会拼出坏选择器，轻则查不到、重则抛 `SyntaxError`。

第 5、6、7 条都做过负向验证：注入探针后门禁如期变红并指出行号，不是只会打印「通过」的空检查。

### 另外两道门禁

- **`tools/check-anti-tamper.mjs`** —— 23 个受保护文件分两组冻结：`gate`（门禁脚本、workflows、
  `CODEOWNERS`、`AGENTS.md`、`SECURITY.md`、权限扩展）与 `core`（`PiService`、
  `RuntimeInstaller`、`pty.c`、子代理与记忆扩展）。只比哈希不够——改文件再改清单就自洽了，
  所以在 PR 上下文里同时跑 `git diff --name-only base...HEAD`：受保护路径出现在 diff 里就
  必须带 `allow-gate-edit` / `allow-core-edit` 标签。
- **`tools/verify-pr-governance.mjs`** —— PR 标题符合 Conventional Commits、正文有实质内容
  （剔除占位符后 ≥60 字）、爆炸半径不超过 120 文件 / 12000 行、不落后 base 超过 25 个提交、
  不含密钥与粘贴站链接、改 `versionCode` 必须同步 `SECURITY.md` / `AGENTS.md` / `CHANGELOG.md`。
- **`tools/verify-webview-ui.mjs`** —— 前五道门禁全是静态文本检查，没有一条会真正执行
  `app.js`。这一道把 `assets/` 复制到临时目录，从 `WebBridge.java` 的
  `@JavascriptInterface` **自动生成**假 bridge（Java 加方法这里自动跟上，不手写），注入探针，
  再用 headless chromium 跑页面，断言：没有未捕获错误、没有脚本被 CORS 挡、6 个必需元素在、
  7 个 Java 侧回调在、bridge 真的被调用过。约 2 秒。
  两个刻意的选择：**不开** `--allow-file-access-from-files`（Android WebView 的
  `setAllowFileAccessFromFileURLs` 默认 false，开了这个 flag 会让 ES module 在本地跑通、
  在真机上炸，正好骗过 TS 迁移最危险的那个方向）；断言「渲染出了东西」而不只是「没报错」
  （只断言没报错的话，脚本静默提前 return 也能过）。本机没装 chromium 时打印 SKIP 并返回 0。
- **`tools/verify-css-vars.mjs`** —— app.css 里有 106 个全局变量，且同一个变量会在
  `body.light` / `body.dark` / `#dock` 等处反复覆盖；光看文本无法知道最终生效值。这一道
  用 headless chromium 真跑页面，在 light/dark 两套主题下采样关键元素的 `getComputedStyle`，
  与 `tools/css-vars-baseline.json` 逐项比对。改 CSS 结构、合并 `:root`、调变量都必须先让
  快照一致，防止「语法过了但主题悄悄换了色」。本机没装 chromium 时打印 SKIP 并返回 0。
- **`tools/verify-protocol.mjs`** —— TS 协议层（`tools/ts/`）用 esbuild 打成单文件 IIFE
  `pi-protocol.js`。这道门禁静态检查 bundle：不含 `import`/`export`（file:// 下会被 CORS 挡）、
  不含 `eval`/`new Function`（CSP 无 unsafe-eval）、确实挂载 `window.piProtocol`。CI 里还会
  `tsc` 严格类型检查、重新打包并与提交的 bundle 比对（改了 TS 忘了重新打包就红）、跑 17 项
  归约/分帧单测。

### CI

`.github/workflows/` 下九条工作流，触发条件各不相同：

| 工作流 | 何时跑 | 管什么 |
| --- | --- | --- |
| `ci.yml` | push / PR 到 `main` | 先由 `scripts/ci_router.py` 分流（纯文档 PR 走 Fast-Path，未知路径与 `main` push 一律 fail-closed 走全量）；代码对不对：脚本语法、单测、门禁自测、`gcc -fsyntax-only`、actionlint、治理门禁、防篡改门禁；`android-build` 真跑 `assembleRelease`（JDK 21 + `platforms;android-37.2` + `build-tools;37.0.0`）；末尾 `ci-gate` 聚合全部结果 |
| `codeql.yml` | push / PR 到 `main`，外加每周一 | CodeQL 扫描（javascript-typescript / java-kotlin / python / actions 四种语言，`build-mode: none`），末尾 `codeql-gate` 聚合成一个必需检查 |
| `pr-governance.yml` | PR 事件（开、改、同步、重开、打标签、转正式） | 这个 PR 该不该进（英文 Conventional 标题、中文摘要 + Summary、Verification 勾选清单、关联 Issue、半径、新鲜度、外发） |
| `release.yml` | 发布 Release 时 | 校验 tag 的提交是 `origin/main` 的祖先、Release 说明含 SHA-256 与当前 `versionName` |
| `scorecard.yml` | push 到 `main`、每周一、分支保护规则变更 | OpenSSF Scorecard 打分，结果进 Security 页 |
| `sync-issue-checklist.yml` | PR 合入 `main` 后 | 根据 PR 正文 `Check:` / `Done:` / `Checklist:` 指令勾选对应 Issue 的未完成 `- [ ]` 待办 |
| `sync-agent-labels.yml` | PR 六类事件与 Issue 评论 | 4-Lane 互斥认领与标签控制器：白名单标签、互斥锁、保护锁、`/claim` `/blocked` `/unclaim`，只检出默认分支控制器脚本 |
| `pr-cleanup.yml` | PR 合并关闭后 | 自动删除临时分支，跳过 `main`、`release/*`、`spike/*` 与 fork 分支 |
| `ci-refresh-open-prs.yml` | 门禁/工作流升级合入 `main` 后 | 按老化防饥饿 + Docs/Leaf 优先顺序，对落后的同仓 Open PR 分批调用 update-branch 刷新检查 |
| `pr-auto-merge.yml` | PR 生命周期事件 | 零 zizmor 同仓自动合并门禁：仅从默认分支读取 `scripts/auto_merge_policy.py`，对低风险同仓 PR 启用/撤销 squash auto-merge |

云端 `android-build` 不含 `usr.tar.xz`（78 MB 走 Release 分发），keystore 也不进仓库，所以产物
是**未签名、不含运行时**的编译验证包，不能直接安装；可发布的安装包仍须本地构建。

依赖要从 Google / Maven Central / Plugin Portal 现拉，一次网络抖动就能让整轮变红（实测过一次：
Kotlin 插件报「找不到」，而该版本在仓库里明明是 200）。`assembleRelease` 幂等，所以失败后自动
重试一次，且重试必须带 `--refresh-dependencies`——Gradle 会把「某模块不存在」这个结论也缓存
下来，不刷新的话第二次 7 秒就返回同样的错，而真正走网络的构建要 2 分半，等于根本没重试。
只有重试仍失败且日志命中依赖解析特征时才判定为网络问题，编译错误照常只报编译错误。

---

## 隐私与安全

- 文件、会话、API Key、日志全部在应用私有存储；没有统计、没有遥测。
- 联网只发生在：你配置的模型接口、检查更新、你主动执行的包安装。
- 检查更新只读公开的 `releases/latest`，不上传任何本机信息；下载只接受 `https://` 且主机名在
  GitHub 发布域名白名单内，**每一跳重定向都重新校验**（最多 5 跳）。
- 侧载调试签名，请从本仓库 Releases 获取。应用不校验 APK 签名，签名不符时由 Android 拒绝覆盖安装。
- 完整信任边界与威胁模型见 [SECURITY.md](SECURITY.md)。

---

## 已知限制

- 首次启动解压约 335 MB；运行时换了 `STAMP` 会重新解压。
- 定时任务用 `AlarmManager` 每日触发并在重启后恢复，电池优化可能让它延迟几分钟。
- 只打包 `arm64-v8a`。
- 工作区在应用私有目录；`/sdcard` 只用于把文件交给你（例如备份包、下载的 APK）。
- 不做 Android 10+ 的 `exec()` 绕行：`targetSdk 28` 是刻意的取舍，代价是部分新版系统行为
  （如分区存储新语义）按旧版规则处理。

---

## 第三方组件

Pi 为 AGPL-3.0-or-later 许可。运行时包含 Node.js、bash、git（GPLv2）、curl（MIT）、jq（MIT）、ripgrep、fd、
Python、ffmpeg 及依赖。界面包含 xterm.js（MIT）、marked（MIT）、DOMPurify
（Apache-2.0 / MPL-2.0）、miuix（Apache-2.0，设置页设计参数来源）与 OFL 字体。
详见 [THIRD-PARTY.md](THIRD-PARTY.md)、`assets/licenses/` 与 `assets/fonts/`。

## 许可证

原创代码自 v1.7.0 起使用 [AGPL-3.0-or-later](LICENSE)（v1.6.0 及更早版本为 MIT）；版权与迁移说明见 [NOTICE.md](NOTICE.md)。
v1.7.0 开发线先以 GPL-3.0-or-later 发布，现已改为 AGPL：第 13 条把 copyleft 延伸到
通过网络与本程序交互的用户，正对应「本机运行时向其他应用/设备开放 HTTP/RPC 端点」的形态；
同时仍可合法并入 GPL-3.0 的 KernelSU-Style-UI-Kit 设计参考与 miuix（Apache-2.0）设置页参数。
第三方组件保留各自许可证。
